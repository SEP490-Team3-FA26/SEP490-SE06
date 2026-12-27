#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include "StorageManager.h"

enum WiFiState {
    WIFI_IDLE = 0,
    WIFI_CONNECTING,
    WIFI_CONNECTED,
    WIFI_BLE_PROVISIONING
};

class WiFiService {
public:
    explicit WiFiService(StorageManager &storage);

    // Khoi dong Wi-Fi STA tu thong tin da luu trong NVS (chi dung khi da hoan tat Enrollment)
    void connectSavedStation();

    // Danh dau Wi-Fi dang duoc quan ly boi BLE Provisioning (khong phat SoftAP!)
    void setBleProvisioningMode();

    // Chuyen sang che do STA sau khi BLE Provisioning ket noi Wi-Fi thanh cong
    void adoptProvisionedConnection(const String &ssid, const String &password);

    void loop();

    bool isConnected() const;
    String getIP() const;
    String getSSID() const;
    String getPassword() const;
    String getDeviceId();

private:
    StorageManager &storage;
    WiFiState state;
    uint32_t connectStartTime;
    uint32_t lastReconnectAttempt;
    String currentSSID;
    String currentPass;
    String cachedDeviceId;
};
