#include "BleProvisioningService.h"
#include <esp_bt.h>
#include <esp_system.h>
#include <esp_wifi.h>
#include <wifi_provisioning/manager.h>

BleProvisioningService *BleProvisioningService::instance = nullptr;

BleProvisioningService::BleProvisioningService(StorageManager &storage)
    : storage(storage),
      state(BLE_PROV_IDLE),
      provActive(false),
      bleReleased(false),
      serviceName(""),
      pop(""),
      recvSsid(""),
      recvPassword("") {}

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
            // Luu tam SSID & Password tren RAM (CHUA ghi vao StorageManager NVS cho den khi mTLS verify OK - A6 rule)
            char ssidBuf[33] = {0};
            char passBuf[65] = {0};
            memcpy(ssidBuf, sys_event->event_info.prov_cred_recv.ssid, 32);
            memcpy(passBuf, sys_event->event_info.prov_cred_recv.password, 64);
            this->recvSsid = String(ssidBuf);
            this->recvPassword = String(passBuf);
            Serial.printf("[BLE-PROV] Da nhan thong tin Wi-Fi qua kenh ma hoa BLE (SSID: %s). Dang thu ket noi...\n",
                          this->recvSsid.c_str());
            break;
        }

        case ARDUINO_EVENT_PROV_CRED_FAIL:
            Serial.printf("[BLE-PROV] Ket noi Wi-Fi that bai (Reason: %d)!\n",
                          (int)sys_event->event_info.prov_fail_reason);
            if (sys_event->event_info.prov_fail_reason == WIFI_PROV_STA_AUTH_ERROR) {
                Serial.println("[BLE-PROV] -> Sai mat khau Wi-Fi! Vui long kiem tra lai hoac giu nut BOOT 5s de thu lai.");
            } else {
                Serial.println("[BLE-PROV] -> Khong tim thay mang Wi-Fi (AP not found)!");
            }
            this->state = BLE_PROV_FAILED;
            break;

        case ARDUINO_EVENT_PROV_CRED_SUCCESS:
            Serial.println("[BLE-PROV] Ket noi Wi-Fi thanh cong! Chuan bi buoc X.509 CSR Enrollment & mTLS...");
            this->state = BLE_PROV_WIFI_CONNECTED;
            break;

        case ARDUINO_EVENT_PROV_END:
            Serial.println("[BLE-PROV] Ket thuc phien BLE Provisioning (WIFI_PROV_SCHEME_HANDLER_FREE_BTDM).");
            this->provActive = false;
            wifi_prov_mgr_deinit();
            break;

        case ARDUINO_EVENT_WIFI_STA_GOT_IP:
            if (this->state == BLE_PROV_ADVERTISING || this->state == BLE_PROV_IDLE) {
                this->state = BLE_PROV_WIFI_CONNECTED;
            }
            break;

        default:
            break;
    }
}

void BleProvisioningService::beginProvisioning(bool resetExistingWifi) {
    BleProvisioningService::instance = this;
    this->serviceName = buildServiceNameFromMac();
    this->pop = this->storage.getOrCreateBlePop();
    this->recvSsid = "";
    this->recvPassword = "";
    this->provActive = true;
    this->state = BLE_PROV_ADVERTISING;

    WiFi.onEvent(BleProvisioningService::onSysProvEvent);

    // Kich hoat BLE Provisioning chinh hang Espressif:
    // - Transport: BLE (khong phat SoftAP, khong mo cong HTTP 80!)
    // - Handler: WIFI_PROV_SCHEME_HANDLER_FREE_BTDM (tu dong giai phong BT RAM sau khi provision)
    // - Security: WIFI_PROV_SECURITY_1 (Curve25519 ECDH + AES-256-CTR + random per-device PoP)
    WiFiProv.beginProvision(
        WIFI_PROV_SCHEME_BLE,
        WIFI_PROV_SCHEME_HANDLER_FREE_BTDM,
        WIFI_PROV_SECURITY_1,
        this->pop.c_str(),
        this->serviceName.c_str(),
        NULL,
        NULL,
        resetExistingWifi
    );
}

void BleProvisioningService::printQrPayload() const {
    char qrJson[160];
    snprintf(qrJson, sizeof(qrJson),
             "{\"ver\":\"v1\",\"name\":\"%s\",\"pop\":\"%s\",\"transport\":\"ble\"}",
             this->serviceName.c_str(), this->pop.c_str());

    Serial.println("==================================================================");
    Serial.println("[BLE-PROV] CHUA CAP CHUNG CHI X.509 -> CHE DO BLE PROVISIONING");
    Serial.println("[BLE-PROV] Mo app 'ESP BLE Provisioning' (Espressif) -> Quet ma QR:");
    Serial.printf("[BLE-QR] %s\n", qrJson);
    Serial.printf("[BLE-PROV] Service Name : %s\n", this->serviceName.c_str());
    Serial.printf("[BLE-PROV] PoP (TRNG)   : %s\n", this->pop.c_str());
    Serial.println("[BLE-PROV] (Hoac giu nut BOOT 5 giay de Factory Reset toan bo NVS)");
    Serial.println("==================================================================");
}

void BleProvisioningService::shutdownBle() {
    if (this->bleReleased) {
        this->state = BLE_PROV_SHUTDOWN;
        return;
    }

    if (this->provActive) {
        wifi_prov_mgr_stop_provisioning();
        wifi_prov_mgr_deinit();
        this->provActive = false;
    }

    esp_bt_controller_status_t btStatus = esp_bt_controller_get_status();
    if (btStatus == ESP_BT_CONTROLLER_STATUS_ENABLED) {
        esp_bt_controller_disable();
    }
    if (btStatus != ESP_BT_CONTROLLER_STATUS_IDLE) {
        esp_bt_controller_deinit();
    }

    // Giai phong toan bo RAM bo dieu khien Bluetooth (khong cho phep ket noi BLE sau khi da enroll)
    esp_err_t memErr = esp_bt_controller_mem_release(ESP_BT_MODE_BTDM);
    if (memErr == ESP_OK) {
        Serial.println("[BLE-SEC] Da tat hoan toan BLE va giai phong toan bo BT RAM!");
    } else {
        Serial.println("[BLE-SEC] BLE da duoc tat va giai phong bo nho.");
    }

    this->bleReleased = true;
    this->state = BLE_PROV_SHUTDOWN;
}

BleProvState BleProvisioningService::getState() const {
    return this->state;
}

bool BleProvisioningService::isWifiProvisioned() const {
    return this->state == BLE_PROV_WIFI_CONNECTED && WiFi.status() == WL_CONNECTED;
}

String BleProvisioningService::getProvisionedSsid() const {
    if (this->recvSsid.length() > 0) {
        return this->recvSsid;
    }
    return WiFi.SSID();
}

String BleProvisioningService::getProvisionedPassword() const {
    if (this->recvPassword.length() > 0) {
        return this->recvPassword;
    }
    return WiFi.psk();
}

String BleProvisioningService::getServiceName() const {
    return this->serviceName;
}

String BleProvisioningService::getPop() const {
    return this->pop;
}
