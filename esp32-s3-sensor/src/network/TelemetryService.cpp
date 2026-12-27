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
      rtcSynced(false),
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
      lastPubAckMsgId(-1),
      settingsMutex(nullptr),
      otaMutex(nullptr),
      telemetryQueue(nullptr),
      telemetryTaskHandle(nullptr),
      psramBuffer(nullptr),
      psramCount(0),
      psramAvailable(false) {}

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
    // Khoi tao RTC tu moc lon nhat giua (last_epoch trong NVS, thoi diem build firmware)
    // de mbedTLS CONFIG_MBEDTLS_HAVE_TIME_DATE=y xac thuc duoc cert 90 ngay cua Cloudflare
    if (time(nullptr) < 1700000000) {
        time_t seedEpoch = this->storage.loadLastKnownEpoch();
        time_t compileEpoch = PkiEnrollmentService::getCompileTimeEpoch();
        if (compileEpoch > seedEpoch) {
            seedEpoch = compileEpoch;
        }
        struct timeval tv = { .tv_sec = seedEpoch, .tv_usec = 0 };
        settimeofday(&tv, nullptr);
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
            if (this->mqttEventGroup) {
                xEventGroupClearBits(this->mqttEventGroup, MQTT_BIT_CONNECTED);
            }
            Serial.println("[MQTTS-mTLS] Da ngat ket noi khoi broker.");
            break;

        case MQTT_EVENT_PUBLISHED:
            this->lastPubAckMsgId = event->msg_id;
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

                // Phat hien Mosquitto CRL tu choi chung chi bi thu hoi (mbedTLS MBEDTLS_ERR_SSL_FATAL_ALERT_MESSAGE = 0x7780)
                // khi thiet bi dang offline luc Admin bam Revoke -> ngung spam handshake moi 5s & bat den bao do
                int stackErr = event->error_handle->esp_tls_stack_err;
                bool isTlsFatalAlert = (stackErr == 0x7780 || stackErr == -0x7780);
                if (this->enrolledMode && isTlsFatalAlert) {
                    if (this->consecutiveTlsErrors < 255) {
                        this->consecutiveTlsErrors++;
                    }
                    if (this->consecutiveTlsErrors >= 3) {
                        Serial.println("[MQTT-SEC] Chung chi mTLS bi Broker tu choi lien tiep (CRL/Revoked) -> Ngung spam reconnect! Giu nut BOOT 5s de Enroll lai.");
                        this->revokedState = true;
                        this->stopMqttRequested = true;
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
    cfg.out_buffer_size = 8192;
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

void TelemetryService::runEnrollmentStep() {
    static uint32_t lastActionMs = 0;
    static uint32_t lastBannerMs = 0;
    static uint32_t backoffUntilMs = 0;
    static bool wifiAdopted = false;

    if (backoffUntilMs != 0 && static_cast<int32_t>(millis() - backoffUntilMs) < 0) {
        return;
    }
    backoffUntilMs = 0;

    // Don dep wifi_prov_mgr an toan ben ngoai event callback sau khi BLE Provisioning ket thuc
    this->bleProv.processPendingDeinit();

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
        lastActionMs = 0;
    }

    if (!this->wifiService.isConnected()) {
        return;
    }

    // 2. Dong bo RTC qua HTTPS HEAD /health Date header truoc khi tao/xac thuc TLS Cert
    if (!this->rtcSynced) {
        if (millis() - lastActionMs < 3000 && lastActionMs != 0) return;
        lastActionMs = millis();
        if (PkiEnrollmentService::syncTimeViaHttpsDate(TIME_SYNC_URL)) {
            this->storage.saveLastKnownEpoch(time(nullptr));
            this->rtcSynced = true;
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
        this->lastMtlsEnrollRetryMs = 0;
    }

    // 6. A6 RULE: Chi ghi Wi-Fi + Private Key + Cert + Root CA vao NVS SAU KHI MQTTS mTLS handshake thanh cong!
    if (this->lastMtlsEnrollRetryMs != 0 && (millis() - this->lastMtlsEnrollRetryMs < 5000)) {
        return;
    }
    this->lastMtlsEnrollRetryMs = millis();

    Serial.println("[PKI-ENROLL] Dang kiem thu MQTTS mTLS handshake bang chung chi trong RAM (A6 Rule)...");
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
            this->hasApprovedBundle = false;
            this->pkiEnroll.clearRamSecrets();
            this->bleProv.shutdownBle();
            this->enrolledMode = true;
            Serial.println("[ZERO-TRUST] HOAN TAT ENROLLMENT! BLE da tat, MQTTS mTLS dang hoat dong toan phan.");
        } else {
            Serial.println("[PKI-ENROLL] LOI: Commit NVS that bai! Dung ket noi de thu lai.");
            this->stopAndDestroyMqttClient();
        }
    } else {
        Serial.println("[PKI-ENROLL] MQTTS mTLS handshake THAT BAI -> Giu nguyen cert trong RAM & thu lai sau 5s (A6 Rule)!");
        this->stopAndDestroyMqttClient();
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
                Serial.println("[MQTT-SEC] Da xoa chung chi bi thu hoi khoi NVS (khoi dong lai se vao BLE Provisioning).");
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

        // 5. Da Enroll: Khi co Wi-Fi -> dong bo RTC qua HTTPS /health & khoi dong MQTTS mTLS tu NVS
        if (this->wifiService.isConnected()) {
            if (!this->rtcSynced) {
                if (lastTimeSyncRetryMs == 0 || (millis() - lastTimeSyncRetryMs >= 5000)) {
                    lastTimeSyncRetryMs = millis();
                    if (PkiEnrollmentService::syncTimeViaHttpsDate(TIME_SYNC_URL)) {
                        this->storage.saveLastKnownEpoch(time(nullptr));
                        this->rtcSynced = true;
                    }
                }
            }

            if (this->rtcSynced && this->mqttClient == nullptr) {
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

bool TelemetryService::publishMqttQos1(const String &topic, const String &payload, int retain, uint32_t ackTimeoutMs) {
    if (!this->mqttClient || !this->mqttConnected) {
        return false;
    }

    if (this->mqttEventGroup) {
        xEventGroupClearBits(this->mqttEventGroup, MQTT_BIT_PUBLISHED);
    }
    this->lastPubAckMsgId = -1;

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

    uint32_t start = millis();
    while (millis() - start < ackTimeoutMs) {
        if (!this->mqttConnected) return false;
        if (this->lastPubAckMsgId == msgId) return true;
        xEventGroupWaitBits(this->mqttEventGroup, MQTT_BIT_PUBLISHED, pdTRUE, pdFALSE, pdMS_TO_TICKS(50));
        if (this->lastPubAckMsgId == msgId) return true;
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

bool TelemetryService::isEnrolledAndActive() const {
    return this->enrolledMode && !this->revokedState;
}

size_t TelemetryService::getFlashBacklogCount() {
    if (!this->littleFsMounted) return 0;
    struct stat st;
    if (stat("/littlefs/telemetry_offline.bin", &st) == 0 && st.st_size >= static_cast<off_t>(sizeof(TelemetryRecord))) {
        return static_cast<size_t>(st.st_size) / sizeof(TelemetryRecord);
    }
    return 0;
}

size_t TelemetryService::getPsramBufferCount() const {
    return this->psramCount;
}

void TelemetryService::pruneOldRecordsFromFlash(size_t recordsToRemove) {
    if (!this->littleFsMounted) return;
    TelemetryFsGuard fsGuard;
    struct stat st;
    if (stat("/littlefs/telemetry_offline.bin", &st) != 0 || st.st_size == 0) return;

    File f = LittleFS.open(OFFLINE_FILE, "rb");
    if (!f) return;

    size_t totalRecords = f.size() / sizeof(TelemetryRecord);
    if (totalRecords <= recordsToRemove) {
        f.close();
        LittleFS.remove(OFFLINE_FILE);
        return;
    }

    f.seek(recordsToRemove * sizeof(TelemetryRecord), SeekSet);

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
        Serial.printf("[Telemetry-FIFO] Da cat bo %u ban ghi cu nhat de duy tri Flash an toan.\n",
                      (unsigned int)recordsToRemove);
    } else {
        f.close();
    }
}

bool TelemetryService::appendRecordToFlash(const TelemetryRecord &rec) {
    if (!this->littleFsMounted) return false;
    TelemetryFsGuard fsGuard;

    size_t currentCount = this->getFlashBacklogCount();
    size_t freeBytes = LittleFS.totalBytes() - LittleFS.usedBytes();
    if (currentCount >= MAX_OFFLINE_RECORDS || freeBytes < 300000) {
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

    size_t currentCount = this->getFlashBacklogCount();
    size_t freeBytes = LittleFS.totalBytes() - LittleFS.usedBytes();
    if (currentCount + this->psramCount > MAX_OFFLINE_RECORDS || freeBytes < 300000) {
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
    TelemetryFsGuard fsGuard;
    struct stat st;
    if (stat("/littlefs/telemetry_offline.bin", &st) != 0 || st.st_size == 0) return true;

    File f = LittleFS.open(OFFLINE_FILE, "rb");
    if (!f) return false;

    size_t totalRecords = f.size() / sizeof(TelemetryRecord);
    if (totalRecords == 0) {
        f.close();
        LittleFS.remove(OFFLINE_FILE);
        return true;
    }

    size_t recordsToRead = (totalRecords > BATCH_CHUNK_SIZE) ? BATCH_CHUNK_SIZE : totalRecords;
    TelemetryRecord *chunk = static_cast<TelemetryRecord *>(malloc(recordsToRead * sizeof(TelemetryRecord)));
    if (!chunk) {
        f.close();
        return false;
    }
    size_t actualRead = f.read(reinterpret_cast<uint8_t *>(chunk),
                               recordsToRead * sizeof(TelemetryRecord)) / sizeof(TelemetryRecord);
    if (actualRead == 0) {
        free(chunk);
        f.close();
        return false;
    }

    String json;
    json.reserve(actualRead * 280 + 120);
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

    // Gui batch qua MQTTS QoS 1 va doi PUBACK truoc khi xoa tren Flash
    bool pubOk = this->publishMqttQos1(this->topicTelemetry, json, 0, 3000);
    if (!pubOk) {
        f.close();
        return false;
    }

    Serial.printf("[Batch-MQTT] Da gui bu thanh cong %u ban ghi offline qua MQTTS QoS 1!\n",
                  (unsigned int)actualRead);

    size_t remainingRecords = totalRecords - actualRead;
    if (remainingRecords == 0) {
        f.close();
        LittleFS.remove(OFFLINE_FILE);
        Serial.println("[Batch-MQTT] Da xa sach toan bo du lieu offline tren LittleFS!");
    } else {
        const char *TEMP_FILE = "/telemetry_temp.bin";
        File tempFile = LittleFS.open(TEMP_FILE, "wb");
        if (tempFile) {
            uint8_t buffer[256];
            while (f.available()) {
                size_t n = f.read(buffer, sizeof(buffer));
                tempFile.write(buffer, n);
            }
            tempFile.close();
            f.close();
            LittleFS.remove(OFFLINE_FILE);
            LittleFS.rename(TEMP_FILE, OFFLINE_FILE);
        } else {
            f.close();
        }
    }
    return true;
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

    // Co ket noi MQTTS: Xa backlog co gioi han moi nhip (toi da 2 batch thuong / 4 batch khi co canh bao)
    // de giu thu tu don dieu (boot, seq) ma KHONG chan vong lap hang phut lam rot ban tin chay realtime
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
    String payload;
    payload.reserve(380);
    payload = "{";
    payload += "\"device_id\":\"" + this->activeDeviceId + "\",";
    payload += "\"batch\":false,";
    payload += "\"count\":1,";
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
