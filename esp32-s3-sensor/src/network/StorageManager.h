#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include "Config.h"

// Bo chung chi PKI + mTLS + cau hinh nhan duoc khi Enroll thanh cong (luu RAM truoc khi verify mTLS)
struct EnrollmentBundle {
    String deviceId;
    String wifiSsid;
    String wifiPass;
    String clientKeyPem;
    String clientCertPem;
    String caCertPem;
    String mqttUri;
    SensorSettings config;
    bool hasConfig = false;
};

class StorageManager {
public:
    StorageManager();

    bool init();

    // Quan ly ma PoP (Proof of Possession) ngau nhien duy nhat cho tung chip (BLE Security 1)
    String getOrCreateBlePop();

    // Kiem tra trang thai da hoan tat Zero-Trust Enrollment & mTLS verification chua
    bool isEnrolled();

    // Doc / Ghi thong tin Wi-Fi STA (chi ghi vao NVS sau khi mTLS xac minh thanh cong - A6 rule)
    bool hasWifiCredentials();
    void loadWifiCredentials(String &ssid, String &password);

    // Doc chung chi X.509 mTLS (Client Key, Client Cert, Internal Root CA, MQTT URI) tu NVS
    bool hasMtlsCredentials();
    bool loadMtlsCredentials(String &clientKeyPem, String &clientCertPem, String &caCertPem, String &mqttUri);

    // Luu nguyen bo Wi-Fi + PKI mTLS + Config vao NVS CHI SAU KHI mTLS handshake thanh cong (A6 rule)
    bool commitEnrollment(const EnrollmentBundle &bundle);

    // Doc/Ghi cau hinh LED RGB
    void loadLedConfig(uint8_t &mode, uint8_t &r, uint8_t &g, uint8_t &b, uint8_t &brightness, uint8_t &speed);
    void saveLedConfig(uint8_t mode, uint8_t r, uint8_t g, uint8_t b, uint8_t brightness, uint8_t speed);

    // Doc/Ghi cau hinh nguong canh bao GSP/Hoa hoan va phien ban config (2-way MQTT sync)
    void loadSensorSettings(SensorSettings &settings);
    void saveSensorSettings(const SensorSettings &settings);

    // Xoa sach toan bo NVS (Wi-Fi, Certs, Private Key, PoP, Config) khi giu nut BOOT 5 giay
    void factoryReset();

    // Kiem tra giao thuc URL nghiem ngat (chong ha cap cleartext)
    static bool isAllowedHttpsUrl(const String &url);
    static bool isAllowedMqttsUrl(const String &url);

    // Mutex dong bo truy cap LittleFS giua Core 0 (TelemetryService) va Core 1 (DataLogger)
    static void lockFs();
    static void unlockFs();

private:
    SemaphoreHandle_t nvsMutex;
    static SemaphoreHandle_t fsMutex;
    static constexpr const char *NS_CFG = "iot_cfg";
    static constexpr const char *NS_PKI = "iot_pki";

    void lockNvs();
    void unlockNvs();
};
