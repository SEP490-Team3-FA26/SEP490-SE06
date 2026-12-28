#include "TelemetryService.h"
#include <WiFi.h>
#include <time.h>
#include <sys/time.h>
#include <sys/stat.h>
#include <esp_ota_ops.h>
#include <mbedtls/platform_util.h>
#include <cJSON.h>

static constexpr EventBits_t MQTT_BIT_CONNECTED = BIT0;
static constexpr EventBits_t MQTT_BIT_PUBLISHED = BIT1;
static constexpr EventBits_t MQTT_BIT_ERROR     = BIT2;

struct TelemetryFsGuard {
    TelemetryFsGuard() { StorageManager::lockFs(); }
    ~TelemetryFsGuard() { StorageManager::unlockFs(); }
};

TelemetryService::TelemetryService(WiFiService &wifiService,
                                   StorageManager &storage,
                                   BleProvisioningService &bleProv,
                                   SensorSettings &sharedSettings)
    : wifiService(wifiService),
      storage(storage),
      bleProv(bleProv),
      sharedSettings(sharedSettings),
      bootCount(1),
      packetSeq(0),
      cachedDeviceId(""),
      littleFsMounted(false),
      enrolledMode(false),
      mqttConnected(false),
      revokedState(false),
      stopMqttRequested(false),
      clearCertsOnRevoke(false),
      otaRollbackConfirmed(false),
      consecutiveTlsErrors(0),
      tlsBackoffUntilMs(0),
      tlsAlertBlocked(false),
      enrollMtlsFatalAlert(false),
      mtlsEnrollAttempts(0),
      rtcSynced(false),
      lastRtcSyncMs(0),
      lastFireFlashFlushMs(0),
      hasApprovedBundle(false),
      lastMtlsEnrollRetryMs(0),
      mqttClient(nullptr),
      activeMqttUri(""),
      activeCaCertPem(""),
      activeClientCertPem(""),
      activeClientKeyPem(""),
      activeDeviceId(""),
      topicTelemetry(""),
      topicStatus(""),
      topicCmd(""),
      lwtMessage("{\"online\":false,\"reason\":\"lwt_disconnect\"}"),
      cmdRxBuffer(""),
      cmdRxTopicValid(false),
      pendingOtaFlag(false),
      mqttEventGroup(nullptr),
      recentPubAckHead(0),
      pubAckMux(portMUX_INITIALIZER_UNLOCKED),
      settingsMutex(nullptr),
      otaMutex(nullptr),
      telemetryQueue(nullptr),
      telemetryTaskHandle(nullptr),
      psramBuffer(nullptr),
      psramCount(0),
      psramAvailable(false),
      flashReadOffsetRecords(0) {
    for (size_t i = 0; i < PUBACK_RING_SIZE; i++) {
        this->recentPubAckIds[i] = -1;
    }
}

TelemetryService::~TelemetryService() {
    this->stopAndDestroyMqttClient();
    if (this->telemetryTaskHandle != nullptr) {
        vTaskDelete(this->telemetryTaskHandle);
        this->telemetryTaskHandle = nullptr;
    }
    if (this->telemetryQueue != nullptr) {
        vQueueDelete(this->telemetryQueue);
        this->telemetryQueue = nullptr;
    }
    if (this->psramBuffer != nullptr) {
        free(this->psramBuffer);
        this->psramBuffer = nullptr;
    }
    if (this->mqttEventGroup != nullptr) {
        vEventGroupDelete(this->mqttEventGroup);
        this->mqttEventGroup = nullptr;
    }
    if (this->settingsMutex != nullptr) {
        vSemaphoreDelete(this->settingsMutex);
        this->settingsMutex = nullptr;
    }
    if (this->otaMutex != nullptr) {
        vSemaphoreDelete(this->otaMutex);
        this->otaMutex = nullptr;
    }
}

void TelemetryService::init(bool alreadyEnrolled) {
    this->enrolledMode = alreadyEnrolled;
    this->bootCount = this->storage.incrementBootCount();
    // Khoi tao RTC tu last_epoch da sync that qua TLS trong NVS (neu co).
    // Chi fallback sang __DATE__ o ban FW_ENV_PROD_HARDENED (CI dong bo NTP chuan);
    // o ban DEV khong nap __DATE__ truoc khi sync HTTPS /health de tranh may build lech ngay ve tuong lai gay BADCERT_EXPIRED!
    if (time(nullptr) < 1735689600) {
        time_t seedEpoch = this->storage.loadLastKnownEpoch();
#ifdef FW_ENV_PROD_HARDENED
        time_t buildEpoch = PkiEnrollmentService::getCompileTimeEpoch();
        if (buildEpoch > seedEpoch) {
            seedEpoch = buildEpoch;
        }
#endif
        if (seedEpoch >= 1735689600) {
            struct timeval tv = { .tv_sec = seedEpoch, .tv_usec = 0 };
            settimeofday(&tv, nullptr);
        }
    }
    this->cachedDeviceId = this->wifiService.getDeviceId();
    this->activeDeviceId = this->cachedDeviceId;
    this->topicTelemetry = "abcpharmacy/devices/" + this->activeDeviceId + "/telemetry";
    this->topicStatus    = "abcpharmacy/devices/" + this->activeDeviceId + "/status";
    this->topicCmd       = "abcpharmacy/devices/" + this->activeDeviceId + "/cmd";

    if (!this->settingsMutex) this->settingsMutex = xSemaphoreCreateMutex();
    if (!this->otaMutex) this->otaMutex = xSemaphoreCreateMutex();
    if (!this->mqttEventGroup) this->mqttEventGroup = xEventGroupCreate();

    // 1. Mount LittleFS tren phan vung 'littlefs' (giu bootCount tang don dieu chong replay qua reboot)
    this->littleFsMounted = LittleFS.begin(false, "/littlefs", 10, LITTLEFS_PARTITION_LABEL);
    if (this->littleFsMounted) {
        size_t totalRaw = this->getFlashTotalRecordsRaw();
        size_t savedOffset = this->loadFlashReadOffset();
        if (totalRaw == 0 || savedOffset >= totalRaw) {
            if (totalRaw > 0) LittleFS.remove(OFFLINE_FILE);
            if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
            this->flashReadOffsetRecords = 0;
        } else {
            this->flashReadOffsetRecords = savedOffset;
        }
        size_t count = this->getFlashBacklogCount();
        Serial.printf("[Telemetry-Flash] LittleFS san sang (Backlog offline: %u ban ghi, bootCount=%u).\n",
                      (unsigned int)count, (unsigned int)this->bootCount);
    } else {
        Serial.println("[Telemetry-Flash] CANH BAO: LittleFS chua duoc mount!");
    }

    // 2. Cap phat PSRAM Circular Buffer chong mon Flash
#if defined(BOARD_HAS_PSRAM)
    if (psramFound()) {
        this->psramBuffer = static_cast<TelemetryRecord *>(
            ps_malloc(sizeof(TelemetryRecord) * PSRAM_BUFFER_CAPACITY));
        if (this->psramBuffer) {
            this->psramAvailable = true;
            Serial.printf("[Telemetry-PSRAM] Da cap phat Circular Buffer %u mau (%u bytes) tren PSRAM.\n",
                          (unsigned int)PSRAM_BUFFER_CAPACITY,
                          (unsigned int)(sizeof(TelemetryRecord) * PSRAM_BUFFER_CAPACITY));
        }
    }
#endif
    if (!this->psramBuffer) {
        this->psramBuffer = static_cast<TelemetryRecord *>(
            malloc(sizeof(TelemetryRecord) * PSRAM_BUFFER_CAPACITY));
        if (this->psramBuffer) {
            Serial.printf("[Telemetry-RAM] Da cap phat bo dem SRAM %u mau (%u bytes).\n",
                          (unsigned int)PSRAM_BUFFER_CAPACITY,
                          (unsigned int)(sizeof(TelemetryRecord) * PSRAM_BUFFER_CAPACITY));
        }
    }
    this->psramCount = 0;

    Serial.printf("[Telemetry-SEC] Device ID: %s | Firmware: %s | Mode: %s\n",
                  this->activeDeviceId.c_str(),
                  FIRMWARE_VERSION,
                  alreadyEnrolled ? "ENROLLED (MQTTS mTLS)" : "UNPROVISIONED (BLE -> CSR Enrollment)");

    // 3. Khoi tao FreeRTOS Queue & Task tren Core 0 (Stack 16384B an toan cho mbedTLS ECDSA + CSR + HTTPS + OTA)
    this->telemetryQueue = xQueueCreate(32, sizeof(TelemetryPayload));
    if (this->telemetryQueue) {
        BaseType_t ok = xTaskCreatePinnedToCore(
            TelemetryService::telemetryTaskStatic,
            "IoTSecNetTask",
            16384,
            this,
            2,
            &this->telemetryTaskHandle,
            0
        );
        if (ok == pdPASS) {
            Serial.println("[Telemetry-RTOS] IoTSecNetTask khoi tao tren Core 0 (Stack: 16384B).");
        } else {
            Serial.println("[Telemetry-RTOS] LOI: Khong the tao IoTSecNetTask!");
        }
    }
}

void TelemetryService::telemetryTaskStatic(void *pvParameters) {
    TelemetryService *svc = static_cast<TelemetryService *>(pvParameters);
    svc->telemetryTaskLoop();
}

void TelemetryService::mqttEventHandlerStatic(void *handler_args,
                                              esp_event_base_t base,
                                              int32_t event_id,
                                              void *event_data) {
    (void)base;
    (void)event_id;
    TelemetryService *svc = static_cast<TelemetryService *>(handler_args);
    if (svc != nullptr && event_data != nullptr) {
        svc->handleMqttEvent(static_cast<esp_mqtt_event_handle_t>(event_data));
    }
}

void TelemetryService::handleMqttEvent(esp_mqtt_event_handle_t event) {
    switch (event->event_id) {
        case MQTT_EVENT_CONNECTED: {
            this->mqttConnected = true;
            this->consecutiveTlsErrors = 0;
            this->tlsBackoffUntilMs = 0;
            this->tlsAlertBlocked = false;
            this->enrollMtlsFatalAlert = false;
            if (this->mqttEventGroup) {
                xEventGroupSetBits(this->mqttEventGroup, MQTT_BIT_CONNECTED);
            }
            Serial.printf("[MQTTS-mTLS] KET NOI THANH CONG toi %s (Device: %s)!\n",
                          this->activeMqttUri.c_str(), this->activeDeviceId.c_str());

            // Xac nhan firmware boot on dinh voi bootloader (huy bo co che OTA rollback)
            if (!this->otaRollbackConfirmed) {
                esp_err_t otaErr = esp_ota_mark_app_valid_cancel_rollback();
                if (otaErr == ESP_OK) {
                    Serial.println("[OTA-ROLLBACK] Da xac nhan app hop le (esp_ota_mark_app_valid_cancel_rollback OK).");
                }
                this->otaRollbackConfirmed = true;
            }

            // Dang ky kenh lenh dieu khien 2 chieu (config / ota / revoked)
            int subId = esp_mqtt_client_subscribe(this->mqttClient, this->topicCmd.c_str(), 1);
            Serial.printf("[MQTTS-mTLS] Subscribed '%s' (QoS 1, msg_id=%d)\n",
                          this->topicCmd.c_str(), subId);

            // Publish trang thai online (retain = 1)
            char statusJson[160];
            snprintf(statusJson, sizeof(statusJson),
                     "{\"online\":true,\"fw_version\":\"%s\",\"ip\":\"%s\"}",
                     FIRMWARE_VERSION, WiFi.localIP().toString().c_str());
            esp_mqtt_client_publish(this->mqttClient, this->topicStatus.c_str(),
                                    statusJson, strlen(statusJson), 1, 1);
            break;
        }

        case MQTT_EVENT_DISCONNECTED:
            this->mqttConnected = false;
            this->clearPubAckRing();
            if (this->mqttEventGroup) {
                xEventGroupClearBits(this->mqttEventGroup, MQTT_BIT_CONNECTED);
            }
            Serial.println("[MQTTS-mTLS] Da ngat ket noi khoi broker.");
            break;

        case MQTT_EVENT_PUBLISHED:
            this->recordPubAck(event->msg_id);
            if (this->mqttEventGroup) {
                xEventGroupSetBits(this->mqttEventGroup, MQTT_BIT_PUBLISHED);
            }
            break;

        case MQTT_EVENT_DATA: {
            static constexpr size_t MAX_CMD_BYTES = 4096;
            if (event->current_data_offset == 0) {
                this->cmdRxBuffer = "";
                this->cmdRxTopicValid = (event->topic != nullptr &&
                                         event->topic_len == static_cast<int>(this->topicCmd.length()) &&
                                         memcmp(event->topic, this->topicCmd.c_str(), this->topicCmd.length()) == 0);
                if (!this->cmdRxTopicValid) {
                    Serial.println("[MQTT-CMD] CANH BAO: Bo qua message tu topic khong khop topicCmd!");
                    break;
                }
                if (event->total_data_len > 0 && static_cast<size_t>(event->total_data_len) <= MAX_CMD_BYTES) {
                    this->cmdRxBuffer.reserve(static_cast<size_t>(event->total_data_len) + 1);
                }
            }

            if (!this->cmdRxTopicValid) {
                break;
            }

            if (event->data != nullptr && event->data_len > 0) {
                if (this->cmdRxBuffer.length() + static_cast<size_t>(event->data_len) <= MAX_CMD_BYTES) {
                    for (int i = 0; i < event->data_len; i++) {
                        this->cmdRxBuffer += event->data[i];
                    }
                } else {
                    Serial.println("[MQTT-CMD] CANH BAO: Payload cmd vuot qua 4KB -> Bo qua!");
                    this->cmdRxBuffer = "";
                    this->cmdRxTopicValid = false;
                    break;
                }
            }

            if (event->current_data_offset + event->data_len >= event->total_data_len &&
                this->cmdRxBuffer.length() > 0) {
                String completedPayload = this->cmdRxBuffer;
                this->cmdRxBuffer = "";
                this->cmdRxTopicValid = false;
                this->handleCommandPayload(completedPayload);
            }
            break;
        }

        case MQTT_EVENT_ERROR:
            if (this->mqttEventGroup) {
                xEventGroupSetBits(this->mqttEventGroup, MQTT_BIT_ERROR);
            }
            if (event->error_handle) {
                Serial.printf("[MQTTS-mTLS] LOI MQTT (type=%d, tls_err=0x%x, stack_err=0x%x, cert_flags=0x%x, rc=%d)\n",
                              (int)event->error_handle->error_type,
                              (unsigned int)event->error_handle->esp_tls_last_esp_err,
                              (unsigned int)event->error_handle->esp_tls_stack_err,
                              (unsigned int)event->error_handle->esp_tls_cert_verify_flags,
                              (int)event->error_handle->connect_return_code);

                // Phat hien TLS Fatal Alert tu Broker (mbedTLS MBEDTLS_ERR_SSL_FATAL_ALERT_MESSAGE = 0x7780):
                // - Trong luc Enroll: danh dau ngay de huy retry cert chet trong RAM.
                // - Khi da Enroll: khong khoa cung vinh vien revokedState (vi 0x7780 cung co the la loi tam thoi khi broker restart/xoay cert)
                //   ma chuyen sang cooldown 5 phut de chong spam handshake ma van giu ghi nhan backlog GSP va tu phuc hoi khi broker khoi phuc!
                int stackErr = event->error_handle->esp_tls_stack_err;
                bool isTlsFatalAlert = (stackErr == 0x7780 || stackErr == -0x7780);
                if (isTlsFatalAlert) {
                    if (!this->enrolledMode && this->hasApprovedBundle) {
                        this->enrollMtlsFatalAlert = true;
                    } else if (this->enrolledMode) {
                        if (this->consecutiveTlsErrors < 255) {
                            this->consecutiveTlsErrors++;
                        }
                        if (this->consecutiveTlsErrors >= 3) {
                            static constexpr uint32_t TLS_FATAL_COOLDOWN_MS = 300000UL; // 5 phut
                            Serial.println("[MQTT-SEC] Broker tu choi TLS 3 lan lien tiep (CRL/TLS alert) -> Nhay LED canh bao & tam nghi 5 phut (giu ghi backlog GSP; neu bi thu hoi hay giu nut BOOT 5s).");
                            this->consecutiveTlsErrors = 0;
                            this->tlsAlertBlocked = true;
                            this->tlsBackoffUntilMs = millis() + TLS_FATAL_COOLDOWN_MS;
                            this->stopMqttRequested = true;
                        }
                    }
                }
            }
            break;

        default:
            break;
    }
}

void TelemetryService::handleCommandPayload(const String &jsonPayload) {
    cJSON *root = cJSON_Parse(jsonPayload.c_str());
    if (!root) {
        Serial.println("[MQTT-CMD] LOI: Khong parse duoc JSON lenh cmd!");
        return;
    }

    const cJSON *typeItem = cJSON_GetObjectItemCaseSensitive(root, "type");
    if (!cJSON_IsString(typeItem)) {
        cJSON_Delete(root);
        return;
    }

    const char *cmdType = typeItem->valuestring;

    if (strcmp(cmdType, "config") == 0) {
        const cJSON *vItem    = cJSON_GetObjectItemCaseSensitive(root, "v");
        const cJSON *tMinItem = cJSON_GetObjectItemCaseSensitive(root, "tempMin");
        const cJSON *tMaxItem = cJSON_GetObjectItemCaseSensitive(root, "tempMax");
        const cJSON *hMaxItem = cJSON_GetObjectItemCaseSensitive(root, "humMax");
        const cJSON *fireItem = cJSON_GetObjectItemCaseSensitive(root, "fireThreshold");

        if (cJSON_IsNumber(vItem)) {
            uint32_t newVer = static_cast<uint32_t>(vItem->valuedouble);
            SensorSettings updated = this->getSettingsSnapshot();

            // Chong downgrade cau hinh: chi ap dung khi phien ban tang nghiem ngat (newVer > configVersion)
            if (newVer > updated.configVersion) {
                if (cJSON_IsNumber(tMinItem)) {
                    float val = static_cast<float>(tMinItem->valuedouble);
                    if (val >= -20.0f && val <= 50.0f) updated.tempMin = val;
                }
                if (cJSON_IsNumber(tMaxItem)) {
                    float val = static_cast<float>(tMaxItem->valuedouble);
                    if (val >= 0.0f && val <= 80.0f) updated.tempMax = val;
                }
                if (cJSON_IsNumber(hMaxItem)) {
                    float val = static_cast<float>(hMaxItem->valuedouble);
                    if (val >= 10.0f && val <= 100.0f) updated.humMax = val;
                }
                if (cJSON_IsNumber(fireItem)) {
                    float val = static_cast<float>(fireItem->valuedouble);
                    if (val >= 35.0f && val <= 100.0f) updated.fireThreshold = val;
                }

                // Kiem tra rang buoc cheo de tranh cau hinh sai lam kich hoat coi lien tuc hoac vo hieu bao chay
                if (updated.tempMin < updated.tempMax &&
                    updated.fireThreshold > updated.tempMax &&
                    updated.fireThreshold <= 100.0f) {
                    updated.configVersion = newVer;
                    if (this->settingsMutex) xSemaphoreTake(this->settingsMutex, portMAX_DELAY);
                    this->sharedSettings = updated;
                    if (this->settingsMutex) xSemaphoreGive(this->settingsMutex);

                    this->storage.saveSensorSettings(updated);
                    Serial.printf("[MQTT-CMD] Dong bo cau hinh v%u thanh cong (tempMin=%.1f, tempMax=%.1f, humMax=%.1f, fire=%.1f) -> Da luu NVS!\n",
                                  (unsigned int)updated.configVersion,
                                  updated.tempMin, updated.tempMax, updated.humMax, updated.fireThreshold);
                } else {
                    Serial.println("[MQTT-CMD] TU CHOI cau hinh khong hop le (vi pham rang buoc tempMin < tempMax < fireThreshold <= 100)!");
                }
            }
        }
    } else if (strcmp(cmdType, "ota") == 0) {
        const cJSON *verItem = cJSON_GetObjectItemCaseSensitive(root, "version");
        const cJSON *urlItem = cJSON_GetObjectItemCaseSensitive(root, "url");
        const cJSON *shaItem = cJSON_GetObjectItemCaseSensitive(root, "sha256");
        const cJSON *sigItem = cJSON_GetObjectItemCaseSensitive(root, "signature");

        if (cJSON_IsString(verItem) && cJSON_IsString(urlItem) &&
            cJSON_IsString(shaItem) && cJSON_IsString(sigItem)) {
            if (this->otaMutex) xSemaphoreTake(this->otaMutex, portMAX_DELAY);
            this->pendingOtaJob.version = String(verItem->valuestring);
            this->pendingOtaJob.url = String(urlItem->valuestring);
            this->pendingOtaJob.sha256Hex = String(shaItem->valuestring);
            this->pendingOtaJob.signatureBase64 = String(sigItem->valuestring);
            this->pendingOtaFlag = true;
            if (this->otaMutex) xSemaphoreGive(this->otaMutex);
            Serial.printf("[MQTT-CMD] Da tiep nhan lenh Signed OTA phien ban %s -> Chuyen sang SignedOtaService!\n",
                          verItem->valuestring);
        } else {
            Serial.println("[MQTT-CMD] Bo qua lenh OTA thieu truong bat buoc (version/url/sha256/signature)!");
        }
    } else if (strcmp(cmdType, "revoked") == 0) {
        const cJSON *reasonItem = cJSON_GetObjectItemCaseSensitive(root, "reason");
        const char *reason = cJSON_IsString(reasonItem) ? reasonItem->valuestring : "certificate_revoked";
        Serial.println("==================================================================");
        Serial.printf("[MQTT-SEC] THIET BI DA BI THU HOI CHUNG CHI (REVOKED): %s\n", reason);
        Serial.println("[MQTT-SEC] Ngung ket noi MQTT (khong spam reconnect). Giu nut BOOT 5s de Factory Reset & Enroll lai!");
        Serial.println("==================================================================");
        this->revokedState = true;
        this->clearCertsOnRevoke = true;
        this->stopMqttRequested = true; // Dung client & xoa cert NVS tu TelemetryTask (khong goi trong event callback!)
    }

    cJSON_Delete(root);
}

bool TelemetryService::startMqttClient(const String &mqttUri,
                                       const String &caCertPem,
                                       const String &clientCertPem,
                                       const String &clientKeyPem) {
    if (!StorageManager::isAllowedMqttsUrl(mqttUri) ||
        caCertPem.length() < 200 ||
        clientCertPem.length() < 200 ||
        clientKeyPem.length() < 100) {
        Serial.println("[MQTTS-mTLS] LOI: Thong so chung chi mTLS hoac URI mqtts:// khong hop le!");
        return false;
    }

    this->stopAndDestroyMqttClient();

    // Sao chep vao thanh vien on dinh trong suot vong doi esp_mqtt_client
    this->activeMqttUri = mqttUri;
    this->activeCaCertPem = caCertPem;
    this->activeClientCertPem = clientCertPem;
    this->activeClientKeyPem = clientKeyPem;

    this->clearPubAckRing();
    if (this->mqttEventGroup) {
        xEventGroupClearBits(this->mqttEventGroup, MQTT_BIT_CONNECTED | MQTT_BIT_PUBLISHED | MQTT_BIT_ERROR);
    }

    esp_mqtt_client_config_t cfg = {};
    cfg.uri = this->activeMqttUri.c_str();
    cfg.client_id = this->activeDeviceId.c_str();
    cfg.cert_pem = this->activeCaCertPem.c_str();
    cfg.client_cert_pem = this->activeClientCertPem.c_str();
    cfg.client_key_pem = this->activeClientKeyPem.c_str();
    cfg.lwt_topic = this->topicStatus.c_str();
    cfg.lwt_msg = this->lwtMessage.c_str();
    cfg.lwt_msg_len = this->lwtMessage.length();
    cfg.lwt_qos = 1;
    cfg.lwt_retain = 1;
    cfg.keepalive = 30;
    cfg.buffer_size = 4096;
    cfg.out_buffer_size = 10240;
    cfg.task_stack = 8192;
    cfg.reconnect_timeout_ms = 5000;
    cfg.network_timeout_ms = 10000;
    cfg.skip_cert_common_name_check = false;
    cfg.disable_auto_reconnect = false;
    cfg.protocol_ver = MQTT_PROTOCOL_V_3_1_1;

    this->mqttClient = esp_mqtt_client_init(&cfg);
    if (!this->mqttClient) {
        Serial.println("[MQTTS-mTLS] LOI: esp_mqtt_client_init that bai!");
        return false;
    }

    esp_mqtt_client_register_event(this->mqttClient, MQTT_EVENT_ANY,
                                   TelemetryService::mqttEventHandlerStatic, this);

    esp_err_t err = esp_mqtt_client_start(this->mqttClient);
    if (err != ESP_OK) {
        Serial.printf("[MQTTS-mTLS] LOI: esp_mqtt_client_start tra ve %s\n", esp_err_to_name(err));
        esp_mqtt_client_destroy(this->mqttClient);
        this->mqttClient = nullptr;
        return false;
    }

    Serial.printf("[MQTTS-mTLS] Dang khoi tao ket noi mTLS toi %s...\n", this->activeMqttUri.c_str());
    return true;
}

void TelemetryService::stopAndDestroyMqttClient() {
    this->mqttConnected = false;
    if (this->mqttClient != nullptr) {
        esp_mqtt_client_stop(this->mqttClient);
        esp_mqtt_client_destroy(this->mqttClient);
        this->mqttClient = nullptr;
    }
    // Zeroize Private Key PEM tren Heap ngay khi huy client MQTT
    if (this->activeClientKeyPem.length() > 0) {
        mbedtls_platform_zeroize(
            const_cast<char *>(this->activeClientKeyPem.c_str()),
            this->activeClientKeyPem.length()
        );
        this->activeClientKeyPem = "";
    }
    this->clearPubAckRing();
    if (this->mqttEventGroup) {
        xEventGroupClearBits(this->mqttEventGroup, MQTT_BIT_CONNECTED | MQTT_BIT_PUBLISHED | MQTT_BIT_ERROR);
    }
}

bool TelemetryService::waitForMqttConnected(uint32_t timeoutMs) {
    if (!this->mqttEventGroup) return false;
    EventBits_t bits = xEventGroupWaitBits(
        this->mqttEventGroup,
        MQTT_BIT_CONNECTED,
        pdFALSE,
        pdTRUE,
        pdMS_TO_TICKS(timeoutMs)
    );
    return (bits & MQTT_BIT_CONNECTED) != 0;
}

void TelemetryService::clearApprovedBundleRam() {
    if (this->approvedBundle.clientKeyPem.length() > 0) {
        mbedtls_platform_zeroize(
            const_cast<char *>(this->approvedBundle.clientKeyPem.c_str()),
            this->approvedBundle.clientKeyPem.length()
        );
        this->approvedBundle.clientKeyPem = "";
    }
    if (this->approvedBundle.wifiPass.length() > 0) {
        mbedtls_platform_zeroize(
            const_cast<char *>(this->approvedBundle.wifiPass.c_str()),
            this->approvedBundle.wifiPass.length()
        );
        this->approvedBundle.wifiPass = "";
    }
    this->approvedBundle.clientCertPem = "";
    this->approvedBundle.caCertPem = "";
    this->approvedBundle.mqttUri = "";
    this->approvedBundle.deviceId = "";
    this->approvedBundle.wifiSsid = "";
    this->approvedBundle.hasConfig = false;
    this->hasApprovedBundle = false;
    this->mtlsEnrollAttempts = 0;
    this->enrollMtlsFatalAlert = false;
}

void TelemetryService::runEnrollmentStep() {
    static uint32_t lastActionMs = 0;
    static uint32_t lastBannerMs = 0;
    static uint32_t backoffUntilMs = 0;
    static bool wifiAdopted = false;
    static uint32_t wifiAdoptedAtMs = 0;
    static uint32_t wifiDisconnectedSinceMs = 0;

    static constexpr uint32_t ENROLL_WIFI_DISCONNECT_TIMEOUT_MS = 60000UL;
    static constexpr uint32_t ENROLL_RTC_STALL_TIMEOUT_MS = 90000UL;

    if (backoffUntilMs != 0 && static_cast<int32_t>(millis() - backoffUntilMs) < 0) {
        return;
    }
    backoffUntilMs = 0;

    // Don dep wifi_prov_mgr an toan ben ngoai event callback sau khi BLE Provisioning ket thuc
    this->bleProv.processPendingDeinit();

    // Neu nguoi dung nap nham mang Wi-Fi Open / mat khau yeu:
    // Khoi dong lai sach (ESP.restart) de vao lai BLE Provisioning on dinh (tranh loi Bluedroid re-init)
    if (!wifiAdopted && this->bleProv.needsRestartAfterReject()) {
        Serial.println("[BLE-SEC] Khoi dong lai mach vao BLE Provisioning sach sau khi tu choi mang Wi-Fi yeu...");
        WiFi.disconnect(true, true);
        vTaskDelay(pdMS_TO_TICKS(1000));
        ESP.restart();
        return;
    }

    // 1. Cho BLE Provisioning hoan tat ket noi Wi-Fi
    if (!wifiAdopted) {
        if (!this->bleProv.isWifiProvisioned()) {
            return;
        }
        String provSsid = this->bleProv.getProvisionedSsid();
        String provPass = this->bleProv.getProvisionedPassword();
        this->wifiService.adoptProvisionedConnection(provSsid, provPass);
        if (provPass.length() > 0) {
            mbedtls_platform_zeroize(const_cast<char *>(provPass.c_str()), provPass.length());
            provPass = "";
        }
        wifiAdopted = true;
        wifiAdoptedAtMs = millis();
        wifiDisconnectedSinceMs = 0;
        lastActionMs = 0;
    }

    if (!this->wifiService.isConnected()) {
        if (!this->hasApprovedBundle) {
            if (wifiDisconnectedSinceMs == 0) {
                wifiDisconnectedSinceMs = millis();
            } else if (millis() - wifiDisconnectedSinceMs >= ENROLL_WIFI_DISCONNECT_TIMEOUT_MS) {
                Serial.println("[BLE-PROV] Mat ket noi Wi-Fi qua 60s trong luc Enroll -> Khoi dong lai vao BLE Provisioning de nap lai Wi-Fi...");
                this->pkiEnroll.clearRamSecrets();
                WiFi.disconnect(true, true);
                vTaskDelay(pdMS_TO_TICKS(500));
                ESP.restart();
            }
        }
        return;
    }
    wifiDisconnectedSinceMs = 0;

    // 2. Dong bo RTC qua HTTPS HEAD /health Date header truoc khi tao/xac thuc TLS Cert
    if (!this->rtcSynced) {
        if (millis() - wifiAdoptedAtMs >= ENROLL_RTC_STALL_TIMEOUT_MS) {
            Serial.println("[RTC-HTTPS] Khong dong bo duoc RTC qua HTTPS sau 90s (Wi-Fi khong co Internet / chan cong 443) -> Khoi dong lai vao BLE Provisioning!");
            this->pkiEnroll.clearRamSecrets();
            WiFi.disconnect(true, true);
            vTaskDelay(pdMS_TO_TICKS(500));
            ESP.restart();
            return;
        }
        if (millis() - lastActionMs < 3000 && lastActionMs != 0) return;
        lastActionMs = millis();
        if (PkiEnrollmentService::syncTimeViaHttpsDate(TIME_SYNC_URL, false)) {
            this->storage.saveLastKnownEpoch(time(nullptr));
            this->rtcSynced = true;
            this->lastRtcSyncMs = millis();
            lastActionMs = 0;
        } else {
            return;
        }
    }

    // 3..5. Chi sinh khoa & poll /enroll/status neu chua nhan duoc bundle chung chi da duyet
    if (!this->hasApprovedBundle) {
        if (!this->pkiEnroll.hasKeypair()) {
            if (!this->pkiEnroll.generateKeypairAndCsr(this->activeDeviceId)) {
                lastActionMs = millis();
                vTaskDelay(pdMS_TO_TICKS(3000));
                return;
            }
            lastBannerMs = millis();
            lastActionMs = 0;
        }

        if (!this->pkiEnroll.isRequestSubmitted()) {
            if (lastActionMs != 0 && (millis() - lastActionMs < 10000)) return;
            lastActionMs = millis();
            if (!this->pkiEnroll.submitEnrollmentRequest(this->activeDeviceId)) {
                Serial.println("[PKI-ENROLL] Se tu dong thu gui lai CSR sau 10 giay (hay tao thiet bi / mo cua so tren Admin IT)...");
                return;
            }
            lastActionMs = millis();
            return;
        }

        if (millis() - lastActionMs < ENROLL_POLL_INTERVAL_MS) {
            return;
        }
        lastActionMs = millis();

        EnrollmentBundle bundle;
        EnrollPollStatus pollSt = this->pkiEnroll.pollEnrollmentStatus(this->activeDeviceId, bundle);
        if (pollSt == ENROLL_POLL_PENDING) {
            if (millis() - lastBannerMs >= 30000) {
                lastBannerMs = millis();
                this->pkiEnroll.printFingerprintBanner(this->activeDeviceId);
            }
            return;
        }

        if (pollSt == ENROLL_POLL_REJECTED) {
            Serial.println("[PKI-ENROLL] CSR bi tu choi -> Xoa khoa tam RAM, cho 15 giay truoc khi thu lai...");
            this->pkiEnroll.clearRamSecrets();
            backoffUntilMs = millis() + 15000;
            lastActionMs = 0;
            return;
        }

        if (pollSt != ENROLL_POLL_APPROVED) {
            return;
        }

        // Giu bundle hop le trong RAM cua TelemetryService de retry mTLS neu broker/mang tam gian doan
        // (khong vut bo de tranh het han cua so 60s CERT_DELIVERY_WINDOW_MS tren Gateway)
        this->approvedBundle.deviceId = bundle.deviceId;
        this->approvedBundle.wifiSsid = this->wifiService.getSSID();
        this->approvedBundle.wifiPass = this->wifiService.getPassword();
        this->approvedBundle.clientKeyPem = bundle.clientKeyPem;
        this->approvedBundle.clientCertPem = bundle.clientCertPem;
        this->approvedBundle.caCertPem = bundle.caCertPem;
        this->approvedBundle.mqttUri = bundle.mqttUri;
        this->approvedBundle.config = bundle.config;
        this->approvedBundle.hasConfig = bundle.hasConfig;
        this->hasApprovedBundle = true;
        this->mtlsEnrollAttempts = 0;
        this->enrollMtlsFatalAlert = false;
        this->lastMtlsEnrollRetryMs = 0;
    }

    // 6. A6 RULE: Chi ghi Wi-Fi + Private Key + Cert + Root CA vao NVS SAU KHI MQTTS mTLS handshake thanh cong!
    // Gioi han toi da 10 lan thu (~50s) hoac huy ngay neu broker tra TLS Fatal Alert de tranh ket vong lap vo han voi cert chet.
    static constexpr uint8_t MAX_MTLS_ENROLL_ATTEMPTS = 10;
    if (this->lastMtlsEnrollRetryMs != 0 && (millis() - this->lastMtlsEnrollRetryMs < 5000)) {
        return;
    }
    this->lastMtlsEnrollRetryMs = millis();
    this->enrollMtlsFatalAlert = false;
    this->mtlsEnrollAttempts++;

    Serial.printf("[PKI-ENROLL] Dang kiem thu MQTTS mTLS handshake bang chung chi trong RAM (lan %u/%u - A6 Rule)...\n",
                  (unsigned int)this->mtlsEnrollAttempts,
                  (unsigned int)MAX_MTLS_ENROLL_ATTEMPTS);
    if (this->startMqttClient(this->approvedBundle.mqttUri,
                              this->approvedBundle.caCertPem,
                              this->approvedBundle.clientCertPem,
                              this->approvedBundle.clientKeyPem) &&
        this->waitForMqttConnected(15000)) {
        Serial.println("[PKI-ENROLL] XAC MINH MQTTS mTLS THANH CONG! Tien hanh commit vao Flash NVS...");

        if (this->storage.commitEnrollment(this->approvedBundle)) {
            if (this->approvedBundle.hasConfig) {
                if (this->settingsMutex) xSemaphoreTake(this->settingsMutex, portMAX_DELAY);
                this->sharedSettings.configVersion = this->approvedBundle.config.configVersion;
                this->sharedSettings.tempMin = this->approvedBundle.config.tempMin;
                this->sharedSettings.tempMax = this->approvedBundle.config.tempMax;
                this->sharedSettings.humMax = this->approvedBundle.config.humMax;
                this->sharedSettings.fireThreshold = this->approvedBundle.config.fireThreshold;
                if (this->settingsMutex) xSemaphoreGive(this->settingsMutex);
            }

            // Zeroize khoa tam trong approvedBundle RAM, PkiEnrollmentService va tat han BLE!
            this->clearApprovedBundleRam();
            this->pkiEnroll.clearRamSecrets();
            this->bleProv.shutdownBle();
            this->enrolledMode = true;
            Serial.println("[ZERO-TRUST] HOAN TAT ENROLLMENT! BLE da tat, MQTTS mTLS dang hoat dong toan phan.");
        } else {
            Serial.println("[PKI-ENROLL] LOI: Commit NVS that bai! Dung ket noi de thu lai.");
            this->stopAndDestroyMqttClient();
        }
    } else {
        this->stopAndDestroyMqttClient();
        if (this->enrollMtlsFatalAlert || this->mtlsEnrollAttempts >= MAX_MTLS_ENROLL_ATTEMPTS) {
            Serial.println("[PKI-ENROLL] MQTTS mTLS bi tu choi hoac vuot so lan thu toi da -> Huy cert tam trong RAM, cho 15s de Enroll lai!");
            this->clearApprovedBundleRam();
            this->pkiEnroll.clearRamSecrets();
            backoffUntilMs = millis() + 15000;
            lastActionMs = 0;
        } else {
            Serial.println("[PKI-ENROLL] MQTTS mTLS handshake THAT BAI -> Giu nguyen cert trong RAM & thu lai sau 5s (A6 Rule)!");
        }
    }
}

void TelemetryService::telemetryTaskLoop() {
    TelemetryPayload payload;
    uint32_t lastTimeSyncRetryMs = 0;
    uint32_t lastMqttStartAttemptMs = 0;

    while (true) {
        // 1. Xu ly yeu cau dung MQTT khi nhan lenh REVOKED (an toan ngoai MQTT callback)
        if (this->stopMqttRequested) {
            this->stopMqttRequested = false;
            this->stopAndDestroyMqttClient();
            if (this->clearCertsOnRevoke) {
                this->clearCertsOnRevoke = false;
                this->storage.clearMtlsCredentials();
                if (this->settingsMutex) xSemaphoreTake(this->settingsMutex, portMAX_DELAY);
                this->sharedSettings.configVersion = 0;
                if (this->settingsMutex) xSemaphoreGive(this->settingsMutex);
                Serial.println("[MQTT-SEC] Da xoa chung chi bi thu hoi & reset cfg_ver trong NVS (khoi dong lai se vao BLE Provisioning).");
            }
        }

        // 2. Xu ly yeu cau Signed HTTPS OTA (chay doc lap ngoai MQTT event loop)
        if (this->pendingOtaFlag && !this->revokedState && this->wifiService.isConnected()) {
            SignedOtaRequest job;
            if (this->otaMutex) xSemaphoreTake(this->otaMutex, portMAX_DELAY);
            job = this->pendingOtaJob;
            this->pendingOtaFlag = false;
            if (this->otaMutex) xSemaphoreGive(this->otaMutex);

            // Tam dung MQTT trong luc tai OTA de tiet kiem RAM cho TLS HTTPS + SHA-256 + ECDSA
            bool hadMqtt = (this->mqttClient != nullptr);
            this->stopAndDestroyMqttClient();
            bool otaOk = SignedOtaService::performSignedOta(job);
            if (!otaOk && hadMqtt && this->enrolledMode && !this->revokedState) {
                Serial.println("[OTA-SEC] OTA that bai hoac bi tu choi -> Khoi phuc lai ket noi MQTTS mTLS...");
                lastMqttStartAttemptMs = 0;
            }
        }

        // 3. Neu chua Enroll -> Chay state machine BLE -> HTTPS Date -> Keygen/CSR -> Poll -> Verify mTLS -> Commit NVS
        if (!this->enrolledMode) {
            this->runEnrollmentStep();
            // Van rut queue de tranh tran queue trong luc chua enroll
            xQueueReceive(this->telemetryQueue, &payload, pdMS_TO_TICKS(100));
            vTaskDelay(pdMS_TO_TICKS(20));
            continue;
        }

        // 4. Neu da bi REVOKED -> Khong spam reconnect MQTT, chi tieu thu queue & cho Factory Reset (BOOT 5s)
        if (this->revokedState) {
            xQueueReceive(this->telemetryQueue, &payload, pdMS_TO_TICKS(200));
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }

        // 5. Da Enroll: Khi co Wi-Fi -> dong bo RTC qua HTTPS /health (va re-sync dinh ky 6 gio) & khoi dong MQTTS mTLS tu NVS
        if (this->wifiService.isConnected()) {
            static constexpr uint32_t RTC_RESYNC_INTERVAL_MS = 6UL * 3600UL * 1000UL; // 6 gio
            static constexpr uint32_t RTC_RESYNC_RETRY_MS = 15UL * 60UL * 1000UL;    // Thu lai sau 15 phut neu loi
            if (!this->rtcSynced) {
                if (lastTimeSyncRetryMs == 0 || (millis() - lastTimeSyncRetryMs >= 5000)) {
                    lastTimeSyncRetryMs = millis();
                    if (PkiEnrollmentService::syncTimeViaHttpsDate(TIME_SYNC_URL, false)) {
                        this->storage.saveLastKnownEpoch(time(nullptr));
                        this->rtcSynced = true;
                        this->lastRtcSyncMs = millis();
                    }
                }
            } else if (!this->pendingOtaFlag &&
                       (millis() - this->lastRtcSyncMs >= RTC_RESYNC_INTERVAL_MS)) {
                if (PkiEnrollmentService::syncTimeViaHttpsDate(TIME_SYNC_URL, true)) {
                    this->storage.saveLastKnownEpoch(time(nullptr));
                    this->lastRtcSyncMs = millis();
                } else {
                    // Lui moc thoi gian de thu lai sau 15 phut, tranh spam HTTPS /health moi vong lap
                    this->lastRtcSyncMs = millis() - (RTC_RESYNC_INTERVAL_MS - RTC_RESYNC_RETRY_MS);
                }
            }

            bool inTlsCooldown = (this->tlsBackoffUntilMs != 0 &&
                                  static_cast<int32_t>(millis() - this->tlsBackoffUntilMs) < 0);
            if (!inTlsCooldown && this->tlsBackoffUntilMs != 0) {
                this->tlsBackoffUntilMs = 0;
            }
            if (this->rtcSynced && this->mqttClient == nullptr && !inTlsCooldown) {
                if (lastMqttStartAttemptMs == 0 || (millis() - lastMqttStartAttemptMs >= 5000)) {
                    lastMqttStartAttemptMs = millis();
                    String keyPem, certPem, caPem, uri;
                    if (this->storage.loadMtlsCredentials(keyPem, certPem, caPem, uri)) {
                        this->startMqttClient(uri, caPem, certPem, keyPem);
                    } else {
                        Serial.println("[MQTTS-mTLS] LOI: Khong doc duoc chung chi mTLS tu NVS! Giu nut BOOT 5s de Enroll lai.");
                    }
                    if (keyPem.length() > 0) {
                        mbedtls_platform_zeroize(
                            const_cast<char *>(keyPem.c_str()),
                            keyPem.length()
                        );
                        keyPem = "";
                    }
                }
            }
        }

        // 6. Nhan va xu ly ban tin Telemetry tu Core 1
        if (xQueueReceive(this->telemetryQueue, &payload, pdMS_TO_TICKS(100)) == pdTRUE) {
            this->processPayloadInternal(payload);
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}

void TelemetryService::recordPubAck(int msgId) {
    if (msgId < 0) return;
    portENTER_CRITICAL(&this->pubAckMux);
    this->recentPubAckIds[this->recentPubAckHead] = msgId;
    this->recentPubAckHead = static_cast<uint8_t>((this->recentPubAckHead + 1) % PUBACK_RING_SIZE);
    portEXIT_CRITICAL(&this->pubAckMux);
}

bool TelemetryService::consumePubAck(int msgId) {
    if (msgId < 0) return false;
    bool matched = false;
    portENTER_CRITICAL(&this->pubAckMux);
    for (size_t i = 0; i < PUBACK_RING_SIZE; i++) {
        if (this->recentPubAckIds[i] == msgId) {
            this->recentPubAckIds[i] = -1;
            matched = true;
            break;
        }
    }
    portEXIT_CRITICAL(&this->pubAckMux);
    return matched;
}

void TelemetryService::clearPubAckRing() {
    portENTER_CRITICAL(&this->pubAckMux);
    for (size_t i = 0; i < PUBACK_RING_SIZE; i++) {
        this->recentPubAckIds[i] = -1;
    }
    this->recentPubAckHead = 0;
    portEXIT_CRITICAL(&this->pubAckMux);
}

bool TelemetryService::publishMqttQos1(const String &topic, const String &payload, int retain, uint32_t ackTimeoutMs) {
    if (!this->mqttClient || !this->mqttConnected) {
        return false;
    }

    if (this->mqttEventGroup) {
        xEventGroupClearBits(this->mqttEventGroup, MQTT_BIT_PUBLISHED);
    }

    int msgId = esp_mqtt_client_publish(
        this->mqttClient,
        topic.c_str(),
        payload.c_str(),
        payload.length(),
        1, // QoS 1
        retain
    );
    if (msgId < 0) {
        return false;
    }

    if (ackTimeoutMs == 0) {
        return true;
    }

    if (this->consumePubAck(msgId)) {
        return true;
    }

    uint32_t start = millis();
    while (millis() - start < ackTimeoutMs) {
        if (!this->mqttConnected) return false;
        if (this->consumePubAck(msgId)) return true;
        xEventGroupWaitBits(this->mqttEventGroup, MQTT_BIT_PUBLISHED, pdTRUE, pdFALSE, pdMS_TO_TICKS(50));
        if (this->consumePubAck(msgId)) return true;
    }
    return false;
}

bool TelemetryService::pushPayload(const TelemetryPayload &data) {
    if (!this->telemetryQueue) return false;
    return xQueueSend(this->telemetryQueue, &data, 0) == pdTRUE;
}

SensorSettings TelemetryService::getSettingsSnapshot() {
    SensorSettings copy;
    if (this->settingsMutex) xSemaphoreTake(this->settingsMutex, portMAX_DELAY);
    copy = this->sharedSettings;
    if (this->settingsMutex) xSemaphoreGive(this->settingsMutex);
    return copy;
}

String TelemetryService::getDeviceId() {
    return this->activeDeviceId;
}

uint32_t TelemetryService::getSequenceNumber() const {
    return this->packetSeq;
}

bool TelemetryService::isMqttConnected() const {
    return this->mqttConnected;
}

bool TelemetryService::isRevoked() const {
    return this->revokedState;
}

bool TelemetryService::isTlsAlertBlocked() const {
    return this->tlsAlertBlocked;
}

bool TelemetryService::isEnrolledAndActive() const {
    return this->enrolledMode && !this->revokedState;
}

size_t TelemetryService::getFlashTotalRecordsRaw() {
    if (!this->littleFsMounted) return 0;
    struct stat st;
    if (stat("/littlefs/telemetry_offline.bin", &st) == 0 && st.st_size >= static_cast<off_t>(sizeof(TelemetryRecord))) {
        return static_cast<size_t>(st.st_size) / sizeof(TelemetryRecord);
    }
    return 0;
}

size_t TelemetryService::loadFlashReadOffset() {
    if (!this->littleFsMounted) return 0;
    TelemetryFsGuard fsGuard;
    if (!LittleFS.exists(OFFLINE_IDX_FILE)) return 0;
    File idxFile = LittleFS.open(OFFLINE_IDX_FILE, "rb");
    if (!idxFile) return 0;
    uint32_t offsetVal = 0;
    size_t readLen = idxFile.read(reinterpret_cast<uint8_t *>(&offsetVal), sizeof(offsetVal));
    idxFile.close();
    return (readLen == sizeof(offsetVal)) ? static_cast<size_t>(offsetVal) : 0;
}

void TelemetryService::saveFlashReadOffset(size_t offsetRecords) {
    if (!this->littleFsMounted) return;
    TelemetryFsGuard fsGuard;
    uint32_t val = static_cast<uint32_t>(offsetRecords);
    File idxFile = LittleFS.open(OFFLINE_IDX_FILE, "wb");
    if (idxFile) {
        idxFile.write(reinterpret_cast<const uint8_t *>(&val), sizeof(val));
        idxFile.close();
    }
}

size_t TelemetryService::getFlashBacklogCount() {
    size_t total = this->getFlashTotalRecordsRaw();
    if (total <= this->flashReadOffsetRecords) {
        return 0;
    }
    return total - this->flashReadOffsetRecords;
}

size_t TelemetryService::getPsramBufferCount() const {
    return this->psramCount;
}

void TelemetryService::pruneOldRecordsFromFlash(size_t recordsToRemove) {
    if (!this->littleFsMounted) return;
    TelemetryFsGuard fsGuard;
    struct stat st;
    if (stat("/littlefs/telemetry_offline.bin", &st) != 0 || st.st_size == 0) {
        this->flashReadOffsetRecords = 0;
        if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
        return;
    }

    File f = LittleFS.open(OFFLINE_FILE, "rb");
    if (!f) return;

    size_t totalRecords = f.size() / sizeof(TelemetryRecord);
    // Uu tien bo cac ban ghi da gui (flashReadOffsetRecords) truoc, sau do moi cat them ban ghi cu neu van day
    size_t dropCount = this->flashReadOffsetRecords;
    if (totalRecords - dropCount + recordsToRemove > MAX_OFFLINE_RECORDS || dropCount == 0) {
        dropCount += recordsToRemove;
    }
    if (totalRecords <= dropCount) {
        f.close();
        LittleFS.remove(OFFLINE_FILE);
        if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
        this->flashReadOffsetRecords = 0;
        return;
    }

    f.seek(dropCount * sizeof(TelemetryRecord), SeekSet);

    const char *TEMP_FILE = "/telemetry_fifo.bin";
    File temp = LittleFS.open(TEMP_FILE, "wb");
    if (temp) {
        uint8_t buf[256];
        while (f.available()) {
            size_t n = f.read(buf, sizeof(buf));
            temp.write(buf, n);
        }
        temp.close();
        f.close();
        LittleFS.remove(OFFLINE_FILE);
        LittleFS.rename(TEMP_FILE, OFFLINE_FILE);
        if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
        this->flashReadOffsetRecords = 0;
        Serial.printf("[Telemetry-FIFO] Da don %u ban ghi cu/da gui de duy tri Flash an toan.\n",
                      (unsigned int)dropCount);
    } else {
        f.close();
    }
}

bool TelemetryService::appendRecordToFlash(const TelemetryRecord &rec) {
    if (!this->littleFsMounted) return false;
    TelemetryFsGuard fsGuard;

    size_t totalRawCount = this->getFlashTotalRecordsRaw();
    size_t freeBytes = LittleFS.totalBytes() - LittleFS.usedBytes();
    if (totalRawCount >= MAX_OFFLINE_RECORDS || freeBytes < 300000) {
        this->pruneOldRecordsFromFlash(100);
    }

    File f = LittleFS.open(OFFLINE_FILE, "ab");
    if (!f) return false;
    size_t written = f.write(reinterpret_cast<const uint8_t *>(&rec), sizeof(TelemetryRecord));
    f.close();
    return written == sizeof(TelemetryRecord);
}

bool TelemetryService::flushPsramToFlash() {
    if (!this->littleFsMounted || !this->psramBuffer || this->psramCount == 0) {
        return false;
    }
    TelemetryFsGuard fsGuard;

    size_t totalRawCount = this->getFlashTotalRecordsRaw();
    size_t freeBytes = LittleFS.totalBytes() - LittleFS.usedBytes();
    if (totalRawCount + this->psramCount > MAX_OFFLINE_RECORDS || freeBytes < 300000) {
        this->pruneOldRecordsFromFlash(this->psramCount + 50);
    }

    File f = LittleFS.open(OFFLINE_FILE, "ab");
    if (!f) return false;

    size_t bytesToWrite = this->psramCount * sizeof(TelemetryRecord);
    size_t written = f.write(reinterpret_cast<const uint8_t *>(this->psramBuffer), bytesToWrite);
    f.close();

    if (written == bytesToWrite) {
        Serial.printf("[Telemetry-PSRAM] Da flush %u mau tu PSRAM xuong LittleFS.\n",
                      (unsigned int)this->psramCount);
        this->psramCount = 0;
        return true;
    }
    return false;
}

bool TelemetryService::appendRecordToBuffer(const TelemetryRecord &rec) {
    if (!this->psramBuffer) {
        return this->appendRecordToFlash(rec);
    }
    if (this->psramCount < PSRAM_BUFFER_CAPACITY) {
        this->psramBuffer[this->psramCount++] = rec;
    }
    if (this->psramCount >= PSRAM_BUFFER_CAPACITY) {
        return this->flushPsramToFlash();
    }
    return true;
}

bool TelemetryService::flushBatchFromFlash() {
    if (!this->littleFsMounted || !this->mqttConnected) return false;

    TelemetryRecord *chunk = nullptr;
    size_t actualRead = 0;

    // 1. Giu fsMutex CHI trong luc doc chunk tu Flash -> nha ngay truoc khi goi mang 3s
    {
        TelemetryFsGuard fsGuard;
        struct stat st;
        if (stat("/littlefs/telemetry_offline.bin", &st) != 0 || st.st_size == 0) {
            this->flashReadOffsetRecords = 0;
            if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
            return true;
        }

        File f = LittleFS.open(OFFLINE_FILE, "rb");
        if (!f) return false;

        size_t totalRecords = f.size() / sizeof(TelemetryRecord);
        if (totalRecords <= this->flashReadOffsetRecords) {
            f.close();
            LittleFS.remove(OFFLINE_FILE);
            if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
            this->flashReadOffsetRecords = 0;
            return true;
        }

        size_t unreadRecords = totalRecords - this->flashReadOffsetRecords;
        size_t recordsToRead = (unreadRecords > BATCH_CHUNK_SIZE) ? BATCH_CHUNK_SIZE : unreadRecords;
        chunk = static_cast<TelemetryRecord *>(malloc(recordsToRead * sizeof(TelemetryRecord)));
        if (!chunk) {
            f.close();
            return false;
        }
        f.seek(this->flashReadOffsetRecords * sizeof(TelemetryRecord), SeekSet);
        actualRead = f.read(reinterpret_cast<uint8_t *>(chunk),
                            recordsToRead * sizeof(TelemetryRecord)) / sizeof(TelemetryRecord);
        f.close();
    }

    if (actualRead == 0) {
        free(chunk);
        return false;
    }

    String json;
    json.reserve(actualRead * 320 + 128);
    json = "{";
    json += "\"device_id\":\"" + this->activeDeviceId + "\",";
    json += "\"batch\":true,";
    json += "\"count\":" + String(actualRead) + ",";
    json += "\"records\":[";

    for (size_t i = 0; i < actualRead; i++) {
        if (i > 0) json += ",";
        json += "{";
        json += "\"timestamp\":" + String(chunk[i].timestamp) + ",";
        json += "\"boot\":" + String(chunk[i].boot) + ",";
        json += "\"seq\":" + String(chunk[i].seq) + ",";
        json += "\"metrics\":{";
        json += "\"temperature\":" + String(chunk[i].temperature, 2) + ",";
        json += "\"humidity\":" + String(chunk[i].humidity, 2) + ",";
        json += "\"dew_point\":" + String(chunk[i].dewPoint, 2) + ",";
        json += "\"vpd\":" + String(chunk[i].vpd, 2);
        json += "},";
        json += "\"diagnostics\":{";
        json += "\"chip_temp\":" + String(chunk[i].chipTemp, 1) + ",";
        json += "\"cpu_load\":" + String(chunk[i].cpuLoad, 1) + ",";
        json += "\"cpu0\":" + String(chunk[i].cpu0, 1) + ",";
        json += "\"cpu1\":" + String(chunk[i].cpu1, 1) + ",";
        json += "\"free_heap\":" + String(chunk[i].freeHeap) + ",";
        json += "\"uptime_sec\":" + String(chunk[i].uptimeSec) + ",";
        json += "\"wifi_rssi\":" + String(chunk[i].wifiRssi);
        json += "},";
        json += "\"status\":{";
        json += "\"alert\":" + String(chunk[i].isAlert ? "true" : "false") + ",";
        json += "\"sensor_valid\":" + String(chunk[i].sensorValid ? "true" : "false");
        json += "}";
        json += "}";
    }
    json += "]}";
    free(chunk);

    // 2. Gui batch qua MQTTS QoS 1 va doi PUBACK BEN NGOAI fsMutex
    bool pubOk = this->publishMqttQos1(this->topicTelemetry, json, 0, 3000);
    if (!pubOk) {
        return false;
    }

    Serial.printf("[Batch-MQTT] Da gui bu thanh cong %u ban ghi offline qua MQTTS QoS 1!\n",
                  (unsigned int)actualRead);

    // 3. Tien con tro doc O(1) thay vi copy lai toan bo file Flash (tranh mon Flash O(N^2))
    {
        TelemetryFsGuard fsGuard;
        this->flashReadOffsetRecords += actualRead;
        size_t totalRecordsNow = this->getFlashTotalRecordsRaw();
        if (totalRecordsNow <= this->flashReadOffsetRecords) {
            LittleFS.remove(OFFLINE_FILE);
            if (LittleFS.exists(OFFLINE_IDX_FILE)) LittleFS.remove(OFFLINE_IDX_FILE);
            this->flashReadOffsetRecords = 0;
            Serial.println("[Batch-MQTT] Da xa sach toan bo du lieu offline tren LittleFS!");
        } else {
            this->saveFlashReadOffset(this->flashReadOffsetRecords);
        }
    }
    return true;
}

String TelemetryService::buildTelemetryJson(const TelemetryPayload &data, bool fireOverride) const {
    String payload;
    payload.reserve(410);
    payload = "{";
    payload += "\"device_id\":\"" + this->activeDeviceId + "\",";
    payload += "\"batch\":false,";
    payload += "\"count\":1,";
    if (fireOverride) {
        payload += "\"fire_override\":true,";
    }
    payload += "\"timestamp\":" + String(data.timestamp) + ",";
    payload += "\"boot\":" + String(this->bootCount) + ",";
    payload += "\"seq\":" + String(data.seq) + ",";
    payload += "\"metrics\":{";
    payload += "\"temperature\":" + String(data.temperature, 2) + ",";
    payload += "\"humidity\":" + String(data.humidity, 2) + ",";
    payload += "\"dew_point\":" + String(data.dewPoint, 2) + ",";
    payload += "\"vpd\":" + String(data.vpd, 2);
    payload += "},";
    payload += "\"diagnostics\":{";
    payload += "\"chip_temp\":" + String(data.chipTemp, 1) + ",";
    payload += "\"cpu_load\":" + String(data.cpuLoad, 1) + ",";
    payload += "\"cpu0\":" + String(data.cpu0, 1) + ",";
    payload += "\"cpu1\":" + String(data.cpu1, 1) + ",";
    payload += "\"free_heap\":" + String(data.freeHeap) + ",";
    payload += "\"uptime_sec\":" + String(data.uptimeSec) + ",";
    payload += "\"wifi_rssi\":" + String(data.wifiRssi);
    payload += "},";
    payload += "\"status\":{";
    payload += "\"alert\":" + String(data.isAlert ? "true" : "false") + ",";
    payload += "\"sensor_valid\":" + String(data.sensorValid ? "true" : "false");
    payload += "}";
    payload += "}";
    return payload;
}

void TelemetryService::processPayloadInternal(TelemetryPayload data) {
    this->packetSeq++;
    data.seq = this->packetSeq;

    time_t nowEpoch = time(nullptr);
    data.timestamp = (nowEpoch >= 1700000000) ? static_cast<uint32_t>(nowEpoch) : 0;

    TelemetryRecord rec;
    rec.boot = this->bootCount;
    rec.seq = data.seq;
    rec.timestamp = data.timestamp;
    rec.temperature = data.temperature;
    rec.humidity = data.humidity;
    rec.dewPoint = data.dewPoint;
    rec.vpd = data.vpd;
    rec.chipTemp = data.chipTemp;
    rec.cpuLoad = data.cpuLoad;
    rec.cpu0 = data.cpu0;
    rec.cpu1 = data.cpu1;
    rec.freeHeap = data.freeHeap;
    rec.uptimeSec = data.uptimeSec;
    rec.wifiRssi = static_cast<int16_t>(data.wifiRssi);
    rec.isAlert = data.isAlert;
    rec.sensorValid = data.sensorValid;

    // Neu mat Wi-Fi hoac chua ket noi MQTTS mTLS -> luu vao PSRAM Circular Buffer -> Flash LittleFS
    if (!this->wifiService.isConnected() || !this->mqttConnected) {
        this->appendRecordToBuffer(rec);
        if (data.seq % 10 == 1) {
            Serial.printf("[Telemetry-Offline] Luu goi #%u vao PSRAM Buffer (%u/%u, Flash: %u)\n",
                          (unsigned int)data.seq,
                          (unsigned int)this->psramCount,
                          (unsigned int)PSRAM_BUFFER_CAPACITY,
                          (unsigned int)this->getFlashBacklogCount());
        }
        return;
    }

    // Uu tien tuyet doi cho BAO CHAY KHAN CAP (>= fireThreshold):
    // Gui ngay goi `fire_override: true` (0s) de Gateway bao dong chay qua kenh anti-replay rieng (`iot:fire_seq`)
    // MA VAN BAO TOAN TOAN BO BACKLOG OFFLINE GSP (khong xoa Flash/PSRAM) de xa tuan tu o cac nhip tiep theo!
    SensorSettings curCfg = this->getSettingsSnapshot();
    float fireLimit = (curCfg.fireThreshold > 0.0f) ? curCfg.fireThreshold : FIRE_ALERT_THRESHOLD;
    bool isFireNow = (data.temperature >= fireLimit);

    if (isFireNow && (this->psramCount > 0 || this->getFlashBacklogCount() > 0)) {
        static constexpr uint32_t FIRE_FLASH_FLUSH_INTERVAL_MS = 5000UL;
        Serial.println("[FIRE-PRIORITY] Phat hien HOA HOAN khi dang co backlog -> Gui bao chay uu tien 0s va tiep tuc xa backlog tuan tu!");
        String firePayload = this->buildTelemetryJson(data, true);
        this->publishMqttQos1(this->topicTelemetry, firePayload, 0, 2000);
        // Luu ban ghi vao buffer va chi flush PSRAM xuong Flash toi da moi 5s (hoac mau chay dau tien) de chong mon Flash 1Hz
        this->appendRecordToBuffer(rec);
        uint32_t nowMs = millis();
        if (this->psramCount > 0 &&
            (this->lastFireFlashFlushMs == 0 || (nowMs - this->lastFireFlashFlushMs >= FIRE_FLASH_FLUSH_INTERVAL_MS))) {
            if (this->flushPsramToFlash()) {
                this->lastFireFlashFlushMs = nowMs;
            }
        }
        // Van xa toi da 2 batch backlog trong cung nhip de tranh doi backlog trong suot thoi gian chay
        size_t fireFlushed = 0;
        while (this->getFlashBacklogCount() > 0 && fireFlushed < 2) {
            if (this->stopMqttRequested || this->revokedState || !this->mqttConnected) {
                break;
            }
            if (!this->flushBatchFromFlash()) {
                break;
            }
            fireFlushed++;
            vTaskDelay(pdMS_TO_TICKS(5));
        }
        return;
    }
    if (!isFireNow) {
        this->lastFireFlashFlushMs = 0;
    }

    // Co ket noi MQTTS: Xa backlog co gioi han moi nhip (toi da 2 batch thuong / 4 batch khi co canh bao GSP)
    // de giu thu tu don dieu (boot, seq) ma KHONG chan vong lap hang phut
    if (this->psramCount > 0) {
        this->flushPsramToFlash();
    }
    const size_t maxBatchesThisTick = data.isAlert ? 4 : 2;
    size_t flushedBatches = 0;
    while (this->getFlashBacklogCount() > 0 && flushedBatches < maxBatchesThisTick) {
        if (this->stopMqttRequested || this->revokedState) {
            return;
        }
        if (!this->flushBatchFromFlash()) {
            this->appendRecordToBuffer(rec);
            return;
        }
        flushedBatches++;
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    if (this->getFlashBacklogCount() > 0) {
        // Van con backlog cu hon -> giu ban ghi hien tai vao buffer theo dung thu tu monotonic (boot, seq)
        this->appendRecordToBuffer(rec);
        return;
    }

    // Dong goi Telemetry JSON va gui qua MQTTS QoS 1
    String payload = this->buildTelemetryJson(data, false);

    if (this->publishMqttQos1(this->topicTelemetry, payload, 0, 2000)) {
        if (data.seq % 10 == 1 || data.isAlert) {
            Serial.printf("[MQTTS-PUB] #%u | T: %.2f*C | H: %.2f%% | RSSI: %d dBm -> PUBACK OK\n",
                          (unsigned int)data.seq, data.temperature, data.humidity, data.wifiRssi);
        }
    } else {
        this->appendRecordToBuffer(rec);
        Serial.printf("[MQTTS-PUB] Gui goi #%u that bai -> Luu tam PSRAM Buffer (%u/%u, Flash: %u)\n",
                      (unsigned int)data.seq,
                      (unsigned int)this->psramCount,
                      (unsigned int)PSRAM_BUFFER_CAPACITY,
                      (unsigned int)this->getFlashBacklogCount());
    }
}
