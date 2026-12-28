#include "WiFiService.h"
#include "Config.h"
#include <esp_system.h>
#include <esp_wifi.h>

WiFiService::WiFiService(StorageManager &storage)
    : storage(storage),
      state(WIFI_IDLE),
      connectStartTime(0),
      lastReconnectAttempt(0),
      currentSSID(""),
      currentPass(""),
      cachedDeviceId("") {}

String WiFiService::getDeviceId() {
    if (this->cachedDeviceId.length() == 0) {
        uint8_t mac[6] = {0};
        esp_read_mac(mac, ESP_MAC_WIFI_STA);
        char id[24];
        snprintf(id, sizeof(id), "ESP32S3_%02X%02X%02X%02X%02X%02X",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        this->cachedDeviceId = String(id);
    }
    return this->cachedDeviceId;
}

void WiFiService::connectSavedStation() {
    this->storage.loadWifiCredentials(this->currentSSID, this->currentPass);
    if (this->currentSSID.length() == 0) {
        Serial.println("[WiFi] Khong co SSID trong NVS.");
        this->state = WIFI_IDLE;
        return;
    }

    if (this->currentPass.length() < 8) {
        Serial.println("[WiFi-SEC] TU CHOI ket noi mang Wi-Fi Open / mat khau yeu (<8 ky tu). Yeu cau bat buoc WPA2/WPA3!");
        this->state = WIFI_IDLE;
        return;
    }

    // Luon chi chay STA va ep bao mat toi thieu WPA2-PSK (chan Evil Twin / Open AP)
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);
    WiFi.setAutoReconnect(true);

    Serial.printf("[WiFi] Dang ket noi STA (WPA2/WPA3) toi '%s'...\n", this->currentSSID.c_str());
    WiFi.begin(this->currentSSID.c_str(), this->currentPass.c_str());

    this->connectStartTime = millis();
    this->lastReconnectAttempt = millis();
    this->state = WIFI_CONNECTING;
}

void WiFiService::setBleProvisioningMode() {
    this->state = WIFI_BLE_PROVISIONING;
}

void WiFiService::adoptProvisionedConnection(const String &ssid, const String &password) {
    this->currentSSID = ssid;
    this->currentPass = password;
    this->state = WIFI_CONNECTED;
    this->lastReconnectAttempt = millis();
    Serial.printf("[WiFi] Da tiep nhan ket noi STA tu BLE Provisioning (SSID: %s | IP: %s)\n",
                  this->currentSSID.c_str(), WiFi.localIP().toString().c_str());
}

void WiFiService::loop() {
    if (this->state == WIFI_CONNECTING) {
        wl_status_t st = WiFi.status();
        if (st == WL_CONNECTED) {
            this->state = WIFI_CONNECTED;
            Serial.println("==================================================");
            Serial.printf("[WiFi] KET NOI STA THANH CONG! IP: %s | RSSI: %d dBm\n",
                          WiFi.localIP().toString().c_str(), WiFi.RSSI());
            Serial.println("[WiFi-SEC] Khong dung NTP UDP plaintext -> Dong bo RTC qua HTTPS /health Date header.");
            Serial.println("==================================================");
        } else if (st == WL_CONNECT_FAILED || st == WL_NO_SSID_AVAIL ||
                   (millis() - this->connectStartTime > WIFI_CONNECT_TIMEOUT_MS)) {
            Serial.println("[WiFi] Ket noi STA tam thoi that bai -> Tu dong thu ket noi lai sau 10s (Giu nut BOOT 5s de Factory Reset).");
            this->state = WIFI_CONNECTED;
            this->lastReconnectAttempt = millis();
        }
    } else if (this->state == WIFI_CONNECTED) {
        if (WiFi.status() != WL_CONNECTED) {
            if (millis() - this->lastReconnectAttempt >= 10000) {
                this->lastReconnectAttempt = millis();
                Serial.println("[WiFi] Mat ket noi STA, dang thu ket noi lai...");
                if (this->currentSSID.length() > 0 && this->currentPass.length() >= 8) {
                    WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);
                    WiFi.begin(this->currentSSID.c_str(), this->currentPass.c_str());
                } else {
                    Serial.println("[WiFi-SEC] Bo qua reconnect: thieu mat khau WPA2/WPA3 hop le.");
                }
            }
        }
    }
}

bool WiFiService::isConnected() const {
    return WiFi.status() == WL_CONNECTED;
}

String WiFiService::getIP() const {
    if (WiFi.status() == WL_CONNECTED) {
        return WiFi.localIP().toString();
    }
    return "0.0.0.0";
}

String WiFiService::getSSID() const {
    if (this->currentSSID.length() > 0) return this->currentSSID;
    return WiFi.SSID();
}

String WiFiService::getPassword() const {
    return this->currentPass;
}
