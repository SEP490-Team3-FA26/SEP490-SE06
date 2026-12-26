#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

class StorageManager {
public:
    StorageManager();

    bool init();

    // Doc / Ghi cau hinh Wi-Fi va Backend URL (Thread-safe qua FreeRTOS Mutex)
    void loadCredentials(String &ssid, String &password, String &username, bool &isEnterprise, String &backendUrl);
    void saveCredentials(const String &ssid, const String &password, const String &username, bool isEnterprise, const String &backendUrl);

    // Doc / Ghi Device Secret (HMAC-SHA256 Key do Admin IT cap phat)
    String loadDeviceSecret();
    void saveDeviceSecret(const String &secret);
    bool hasDeviceSecret();

    // Doc / Ghi mat khau quan tri Web Portal (Salted + Iterated SHA-256)
    String loadPortalPassHash();
    void savePortalPassword(const String &plainPassword);
    bool verifyPortalPassword(const String &plainPassword);

    // Doc/Ghi cau hinh LED RGB
    void loadLedConfig(uint8_t &mode, uint8_t &r, uint8_t &g, uint8_t &b, uint8_t &brightness, uint8_t &speed);
    void saveLedConfig(uint8_t mode, uint8_t r, uint8_t g, uint8_t b, uint8_t brightness, uint8_t speed);

    // Doc/Ghi cau hinh nguong canh bao va chu ky cam bien
    void loadSensorSettings(float &tempAlert, float &humAlert, uint32_t &readIntervalSec, uint32_t &sendIntervalSec);
    void saveSensorSettings(float tempAlert, float humAlert, uint32_t readIntervalSec, uint32_t sendIntervalSec);

    // Kiem tra da tung luu WiFi chua
    bool hasCredentials();

    // Xoa toan bo cau hinh (Reset ve mac dinh)
    void clear();

    static String hashPortalPassword(const String &plainPassword);
    static bool isAllowedBackendUrl(const String &url);

    // Mutex dong bo truy cap LittleFS giua Core 0 (TelemetryService) va Core 1 (DataLogger)
    static void lockFs();
    static void unlockFs();

private:
    SemaphoreHandle_t nvsMutex;
    static SemaphoreHandle_t fsMutex;
    const char* NAMESPACE = "wifi_cfg";

    void lockNvs();
    void unlockNvs();
};
