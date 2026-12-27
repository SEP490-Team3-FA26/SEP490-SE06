#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include <time.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <mbedtls/platform_util.h>
#include "Config.h"

// Bo chung chi PKI + mTLS + cau hinh nhan duoc khi Enroll thanh cong (luu RAM truoc khi verify mTLS)
// Tu dong zeroize khoa bi mat (clientKeyPem, wifiPass) khi huy de khong de sot tren Heap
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

    ~EnrollmentBundle() {
        if (clientKeyPem.length() > 0) {
            mbedtls_platform_zeroize(const_cast<char *>(clientKeyPem.c_str()), clientKeyPem.length());
            clientKeyPem = "";
        }
        if (wifiPass.length() > 0) {
            mbedtls_platform_zeroize(const_cast<char *>(wifiPass.c_str()), wifiPass.length());
            wifiPass = "";
        }
    }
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

    // Xoa chung chi mTLS da bi thu hoi (iot_pki) khi nhan lenh REVOKED de reboot khong ket noi lai bang cert cu
    void clearMtlsCredentials();

    // Xoa sach NVS (Wi-Fi, Certs, Private Key, Config) + LittleFS backlog khi giu nut BOOT 5 giay (giu PoP nha may & boot_cnt)
    void factoryReset();

    // Bo dem so lan khoi dong don dieu & moc thoi gian RTC (luu o namespace rieng KHONG bi xoa khi Factory Reset)
    uint32_t incrementBootCount();
    time_t loadLastKnownEpoch();
    void saveLastKnownEpoch(time_t epoch);

    // Kiem tra giao thuc & ten mien URL nghiem ngat (chong ha cap cleartext va domain gia mao)
    static bool isAllowedHttpsUrl(const String &url);
    static bool isAllowedOtaHttpsUrl(const String &url);
    static bool isAllowedMqttsUrl(const String &url);

    // Mutex dong bo truy cap LittleFS giua Core 0 (TelemetryService) va Core 1 (DataLogger)
    static void lockFs();
    static void unlockFs();

private:
    SemaphoreHandle_t nvsMutex;
    static SemaphoreHandle_t fsMutex;
    static constexpr const char *NS_CFG = "iot_cfg";
    static constexpr const char *NS_PKI = "iot_pki";
    // Namespace bao toan qua Factory Reset:
    // - iot_factory: luu PoP BLE co dinh theo tem QR nha may (tranh brick vinh vien o ban Production Hardened)
    // - iot_mono: luu boot_cnt & last_epoch tang don dieu (chong reset Anti-Replay khi Factory Reset)
    static constexpr const char *NS_FACTORY = "iot_factory";
    static constexpr const char *NS_MONO = "iot_mono";

    void lockNvs();
    void unlockNvs();
};
