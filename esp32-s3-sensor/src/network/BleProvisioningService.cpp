#include "BleProvisioningService.h"
#include <esp_bt.h>
#include <esp_bt_main.h>
#include <esp_system.h>
#include <esp_wifi.h>
#include <mbedtls/platform_util.h>
#include <wifi_provisioning/manager.h>

static bool isConnectedApSecureWpa2OrHigher() {
    wifi_ap_record_t apInfo = {};
    if (esp_wifi_sta_get_ap_info(&apInfo) != ESP_OK) {
        return false;
    }
    return (apInfo.authmode != WIFI_AUTH_OPEN &&
            apInfo.authmode != WIFI_AUTH_WEP &&
            apInfo.authmode != WIFI_AUTH_WPA_PSK &&
            apInfo.authmode >= WIFI_AUTH_WPA2_PSK);
}

static void teardownBleStack(bool releaseMem) {
    // Bat buoc tat Bluedroid host stack TRUOC khi disable/deinit BT controller de tranh panic/ESP_ERR_INVALID_STATE
    esp_bluedroid_status_t bdStatus = esp_bluedroid_get_status();
    if (bdStatus == ESP_BLUEDROID_STATUS_ENABLED) {
        esp_bluedroid_disable();
        bdStatus = esp_bluedroid_get_status();
    }
    if (bdStatus != ESP_BLUEDROID_STATUS_UNINITIALIZED) {
        esp_bluedroid_deinit();
    }

    esp_bt_controller_status_t btStatus = esp_bt_controller_get_status();
    if (btStatus == ESP_BT_CONTROLLER_STATUS_ENABLED) {
        esp_bt_controller_disable();
        btStatus = esp_bt_controller_get_status();
    }
    if (btStatus != ESP_BT_CONTROLLER_STATUS_IDLE) {
        esp_bt_controller_deinit();
    }

    if (releaseMem) {
#if defined(CONFIG_IDF_TARGET_ESP32S3) || defined(CONFIG_IDF_TARGET_ESP32C3)
        esp_err_t memErr = esp_bt_controller_mem_release(ESP_BT_MODE_BLE);
#else
        esp_err_t memErr = esp_bt_controller_mem_release(ESP_BT_MODE_BTDM);
#endif
        if (memErr == ESP_OK) {
            Serial.println("[BLE-SEC] Da tat hoan toan Bluedroid + BLE va giai phong toan bo BT RAM!");
        } else {
            Serial.println("[BLE-SEC] Bluedroid + BLE da duoc tat va giai phong bo nho.");
        }
    }
}

BleProvisioningService *BleProvisioningService::instance = nullptr;

BleProvisioningService::BleProvisioningService(StorageManager &storage)
    : storage(storage),
      credMutex(nullptr),
      state(BLE_PROV_IDLE),
      provActive(false),
      provDeinitPending(false),
      provStopPending(false),
      rejectedWeakCred(false),
      bleReleased(false),
      eventRegistered(false),
      wifiEventId(0),
      serviceName(""),
      pop(""),
      recvSsid(""),
      recvPassword("") {}

BleProvisioningService::~BleProvisioningService() {
    if (this->eventRegistered) {
        WiFi.removeEvent(this->wifiEventId);
        this->eventRegistered = false;
    }
    if (this->credMutex != nullptr) {
        vSemaphoreDelete(this->credMutex);
        this->credMutex = nullptr;
    }
}

String BleProvisioningService::buildServiceNameFromMac() {
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    char nameBuf[16];
    snprintf(nameBuf, sizeof(nameBuf), "PROV_%02X%02X%02X", mac[3], mac[4], mac[5]);
    return String(nameBuf);
}

void BleProvisioningService::onSysProvEvent(arduino_event_t *sys_event) {
    if (BleProvisioningService::instance != nullptr && sys_event != nullptr) {
        BleProvisioningService::instance->handleProvEvent(sys_event);
    }
}

void BleProvisioningService::handleProvEvent(arduino_event_t *sys_event) {
    switch (sys_event->event_id) {
        case ARDUINO_EVENT_PROV_START:
            Serial.println("[BLE-PROV] Dich vu BLE Provisioning da khoi dong (Security 1: Curve25519 + AES-256-CTR).");
            this->state = BLE_PROV_ADVERTISING;
            this->printQrPayload();
            break;

        case ARDUINO_EVENT_PROV_CRED_RECV: {
            // Luu tam SSID & Password tren RAM co mutex bao ve (CHUA ghi vao StorageManager NVS - A6 rule)
            char ssidBuf[33] = {0};
            char passBuf[65] = {0};
            memcpy(ssidBuf, sys_event->event_info.prov_cred_recv.ssid, 32);
            memcpy(passBuf, sys_event->event_info.prov_cred_recv.password, 64);
            size_t passLen = strlen(passBuf);
            if (passLen < 8) {
                Serial.println("[BLE-SEC] TU CHOI mang Wi-Fi Open / mat khau < 8 ky tu! Bat buoc WPA2/WPA3.");
                if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
                this->recvSsid = "";
                if (this->recvPassword.length() > 0) {
                    mbedtls_platform_zeroize(const_cast<char *>(this->recvPassword.c_str()), this->recvPassword.length());
                    this->recvPassword = "";
                }
                if (this->credMutex) xSemaphoreGive(this->credMutex);
                this->rejectedWeakCred = true;
                this->state = BLE_PROV_FAILED;
                // Khong goi wifi_prov_mgr_reset_sm_state_on_failure() truc tiep trong CRED_RECV de tranh xung dot state machine;
                // danh dau provStopPending de TelemetryTask dung & mo lai BLE an toan ben ngoai callback.
                this->provStopPending = true;
                esp_wifi_disconnect();
            } else {
                this->rejectedWeakCred = false;
                if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
                this->recvSsid = String(ssidBuf);
                this->recvPassword = String(passBuf);
                if (this->credMutex) xSemaphoreGive(this->credMutex);
                Serial.printf("[BLE-PROV] Da nhan thong tin Wi-Fi WPA2/WPA3 qua kenh ma hoa BLE (SSID: %s). Dang thu ket noi...\n",
                              ssidBuf);
            }
            mbedtls_platform_zeroize(passBuf, sizeof(passBuf));
            break;
        }

        case ARDUINO_EVENT_PROV_CRED_FAIL:
            Serial.printf("[BLE-PROV] Ket noi Wi-Fi that bai (Reason: %d)!\n",
                          (int)sys_event->event_info.prov_fail_reason);
            if (sys_event->event_info.prov_fail_reason == WIFI_PROV_STA_AUTH_ERROR) {
                Serial.println("[BLE-PROV] -> Sai mat khau Wi-Fi! Cho phep nhap lai ngay tren app ESP BLE Provisioning...");
            } else {
                Serial.println("[BLE-PROV] -> Khong tim thay mang Wi-Fi (AP not found)! Cho phep chon lai tren app...");
            }
            if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
            this->recvSsid = "";
            if (this->recvPassword.length() > 0) {
                mbedtls_platform_zeroize(const_cast<char *>(this->recvPassword.c_str()), this->recvPassword.length());
                this->recvPassword = "";
            }
            if (this->credMutex) xSemaphoreGive(this->credMutex);
            this->state = BLE_PROV_FAILED;
            // Reset state machine de nguoi dung co the gui lai thong tin Wi-Fi ngay ma khong can reboot mach
            if (!this->rejectedWeakCred) {
                wifi_prov_mgr_reset_sm_state_on_failure();
            }
            break;

        case ARDUINO_EVENT_PROV_CRED_SUCCESS: {
            bool hasValidPass = false;
            if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
            hasValidPass = (this->recvPassword.length() >= 8);
            if (this->credMutex) xSemaphoreGive(this->credMutex);
            bool secureAp = isConnectedApSecureWpa2OrHigher();
            if (this->rejectedWeakCred || !hasValidPass || !secureAp) {
                Serial.println("[BLE-SEC] TU CHOI mang Wi-Fi Open/WEP/WPA1 hoac mat khau yeu (Evil Twin protection) -> Ngat ket noi!");
                if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
                this->recvSsid = "";
                if (this->recvPassword.length() > 0) {
                    mbedtls_platform_zeroize(const_cast<char *>(this->recvPassword.c_str()), this->recvPassword.length());
                    this->recvPassword = "";
                }
                if (this->credMutex) xSemaphoreGive(this->credMutex);
                this->rejectedWeakCred = true;
                esp_wifi_disconnect();
                this->state = BLE_PROV_FAILED;
                this->provStopPending = true;
                break;
            }
            Serial.println("[BLE-PROV] Ket noi Wi-Fi WPA2/WPA3 thanh cong! Chuan bi buoc X.509 CSR Enrollment & mTLS...");
            this->state = BLE_PROV_WIFI_CONNECTED;
            break;
        }

        case ARDUINO_EVENT_PROV_END:
            Serial.println("[BLE-PROV] Ket thuc phien BLE Provisioning.");
            // Khong goi wifi_prov_mgr_deinit() truc tiep ben trong event callback de tranh deadlock/double-deinit;
            // danh dau co de TelemetryTask goi processPendingDeinit() an toan ben ngoai callback.
            this->provActive = false;
            this->provDeinitPending = true;
            break;

        case ARDUINO_EVENT_WIFI_STA_GOT_IP: {
            bool hasValidPass = false;
            if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
            hasValidPass = (this->recvPassword.length() >= 8);
            if (this->credMutex) xSemaphoreGive(this->credMutex);
            if (!this->rejectedWeakCred && hasValidPass && isConnectedApSecureWpa2OrHigher() &&
                (this->state == BLE_PROV_ADVERTISING || this->state == BLE_PROV_IDLE)) {
                this->state = BLE_PROV_WIFI_CONNECTED;
            }
            break;
        }

        default:
            break;
    }
}

void BleProvisioningService::beginProvisioning(bool resetExistingWifi) {
    if (!this->credMutex) {
        this->credMutex = xSemaphoreCreateMutex();
    }
    BleProvisioningService::instance = this;
    this->serviceName = buildServiceNameFromMac();
    this->pop = this->storage.getOrCreateBlePop();
    if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
    this->recvSsid = "";
    this->recvPassword = "";
    if (this->credMutex) xSemaphoreGive(this->credMutex);
    this->provActive = true;
    this->provDeinitPending = false;
    this->provStopPending = false;
    this->rejectedWeakCred = false;
    this->state = BLE_PROV_ADVERTISING;

    // Chi dang ky WiFi.onEvent 1 lan duy nhat de tranh nhan doi callback khi restart BLE sau loi Wi-Fi yeu
    if (!this->eventRegistered) {
        this->wifiEventId = WiFi.onEvent(BleProvisioningService::onSysProvEvent);
        this->eventRegistered = true;
    }
    // Khoi dong san Wi-Fi STA (esp_wifi_start) + Modem Sleep truoc BLE Provisioning de chia khe song 2.4GHz (RF Coexistence)
    // giup app ESP BLE Prov quet duoc Wi-Fi 2.4GHz on dinh ngay lan dau va sau khi Factory Reset
    // Ep bao mat toi thieu WPA2-PSK (A6 rule: chi commit Wi-Fi vao NVS sau khi mTLS OK)
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(WIFI_PS_MIN_MODEM);
    WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);

    // Kich hoat BLE Provisioning chinh hang Espressif:
    // - Transport: BLE (khong phat SoftAP, khong mo cong HTTP 80!)
    // - Handler: WIFI_PROV_SCHEME_HANDLER_NONE (khong giai phong som BT RAM neu nguoi dung nap nham Wi-Fi Open/yeu;
    //   shutdownBle() se chu dong tat BLE & giai phong toan bo BT RAM ngay sau khi mTLS verify thanh cong!)
    // - Security: WIFI_PROV_SECURITY_1 (Curve25519 ECDH + AES-256-CTR + random per-device PoP)
    WiFiProv.beginProvision(
        WIFI_PROV_SCHEME_BLE,
        WIFI_PROV_SCHEME_HANDLER_NONE,
        WIFI_PROV_SECURITY_1,
        this->pop.c_str(),
        this->serviceName.c_str(),
        NULL,
        NULL,
        resetExistingWifi
    );

    // Bat buoc goi SAU WiFiProv.beginProvision() vi resetExistingWifi=true co the goi esp_wifi_restore()
    // reset storage ve FLASH va power-save; dat lai WIFI_STORAGE_RAM (A6 rule) + WIFI_PS_MIN_MODEM (BLE+Wi-Fi coex)
    esp_wifi_set_storage(WIFI_STORAGE_RAM);
    WiFi.setSleep(WIFI_PS_MIN_MODEM);
}

void BleProvisioningService::printQrPayload() const {
    Serial.println("==================================================================");
    Serial.println("[BLE-PROV] CHUA CAP CHUNG CHI X.509 -> CHE DO BLE PROVISIONING");
    Serial.printf("[BLE-PROV] Service Name : %s\n", this->serviceName.c_str());
#ifndef FW_ENV_PROD_HARDENED
    char qrJson[160];
    snprintf(qrJson, sizeof(qrJson),
             "{\"ver\":\"v1\",\"name\":\"%s\",\"pop\":\"%s\",\"transport\":\"ble\"}",
             this->serviceName.c_str(), this->pop.c_str());
    Serial.println("[BLE-PROV] Mo app 'ESP BLE Provisioning' (Espressif) -> Quet ma QR:");
    Serial.printf("[BLE-QR] %s\n", qrJson);
    Serial.printf("[BLE-PROV] PoP (TRNG)   : %s\n", this->pop.c_str());
#else
    // Bao mat Production: TUYET DOI KHONG in ma bi mat PoP ra cong USB/UART Serial!
    // Dung ma QR/PoP duoc in tem tai nha may truoc khi khoa thiet bi.
    Serial.println("[BLE-PROV] Production Hardened: An ma PoP tren Serial (quet tem QR tren vo thiet bi).");
#endif
    Serial.println("[BLE-PROV] (Hoac giu nut BOOT 5 giay de Factory Reset toan bo NVS)");
    Serial.println("==================================================================");
}

void BleProvisioningService::processPendingDeinit() {
    if (this->provStopPending) {
        this->provStopPending = false;
        if (this->provActive) {
            wifi_prov_mgr_stop_provisioning();
            wifi_prov_mgr_deinit();
            this->provActive = false;
            this->provDeinitPending = false;
        }
        // Ha sach Bluedroid + BT controller (KHONG mem_release) de co the beginProvisioning() lai khong dinh ESP_ERR_INVALID_STATE
        teardownBleStack(false);
    }
    if (this->provDeinitPending) {
        this->provDeinitPending = false;
        wifi_prov_mgr_deinit();
    }
}

void BleProvisioningService::shutdownBle() {
    if (this->eventRegistered) {
        WiFi.removeEvent(this->wifiEventId);
        this->eventRegistered = false;
    }
    if (this->bleReleased) {
        this->state = BLE_PROV_SHUTDOWN;
        return;
    }

    this->provStopPending = false;
    if (this->provActive) {
        wifi_prov_mgr_stop_provisioning();
        wifi_prov_mgr_deinit();
        this->provActive = false;
        this->provDeinitPending = false;
    } else if (this->provDeinitPending) {
        this->provDeinitPending = false;
        wifi_prov_mgr_deinit();
    }

    // Tat tuan tu Bluedroid -> BT Controller -> Giai phong toan bo BLE RAM (khong cho phep ket noi BLE sau khi da enroll)
    teardownBleStack(true);

    // Zeroize PoP & Wi-Fi password tren Heap sau khi tat BLE
    if (this->pop.length() > 0) {
        mbedtls_platform_zeroize(const_cast<char *>(this->pop.c_str()), this->pop.length());
        this->pop = "";
    }
    if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
    if (this->recvPassword.length() > 0) {
        mbedtls_platform_zeroize(const_cast<char *>(this->recvPassword.c_str()), this->recvPassword.length());
        this->recvPassword = "";
    }
    this->recvSsid = "";
    if (this->credMutex) xSemaphoreGive(this->credMutex);

    this->bleReleased = true;
    this->state = BLE_PROV_SHUTDOWN;
}

BleProvState BleProvisioningService::getState() const {
    return this->state;
}

bool BleProvisioningService::isWifiProvisioned() const {
    return this->state == BLE_PROV_WIFI_CONNECTED && WiFi.status() == WL_CONNECTED;
}

bool BleProvisioningService::needsRestartAfterReject() const {
    return this->rejectedWeakCred && !this->provActive && !this->bleReleased;
}

String BleProvisioningService::getProvisionedSsid() const {
    String copy;
    if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
    copy = this->recvSsid;
    if (this->credMutex) xSemaphoreGive(this->credMutex);
    if (copy.length() > 0) {
        return copy;
    }
    return WiFi.SSID();
}

String BleProvisioningService::getProvisionedPassword() const {
    String copy;
    if (this->credMutex) xSemaphoreTake(this->credMutex, portMAX_DELAY);
    copy = this->recvPassword;
    if (this->credMutex) xSemaphoreGive(this->credMutex);
    if (copy.length() > 0) {
        return copy;
    }
    return WiFi.psk();
}

String BleProvisioningService::getServiceName() const {
    return this->serviceName;
}

String BleProvisioningService::getPop() const {
    return this->pop;
}
