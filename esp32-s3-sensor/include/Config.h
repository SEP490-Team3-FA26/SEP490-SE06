#pragma once
#include <Arduino.h>

// =========================================================================
// THONG TIN PHIEN BAN FIRMWARE (ZERO-TRUST PKI + MQTTS mTLS + SIGNED OTA)
// =========================================================================
constexpr const char *FIRMWARE_VERSION = "5.0.0";

// =========================================================================
// CAU HINH PHAN CUNG (HARDWARE PINOUT - ESP32-S3 N16R8)
// =========================================================================
constexpr uint8_t PIN_SDA = 8;
constexpr uint8_t PIN_SCL = 9;
constexpr uint8_t PIN_BUZZER = 10;
constexpr uint8_t PIN_LED = 13;
constexpr uint8_t PIN_RGB_LED = 48;            // LED RGB WS2812 tren bo YD-ESP32-S3
constexpr uint8_t PIN_BOOT = 0;                // Nut BOOT mac dinh tren bo ESP32-S3
constexpr uint32_t BOOT_HOLD_RESET_MS = 5000;  // Nhan giu 5 giay de Factory Reset (NVS + Certs + PoP)

// =========================================================================
// CAU HINH CAM BIEN SHT31 (I2C) & LITTLEFS PARTITION
// =========================================================================
constexpr uint8_t SHT31_I2C_ADDR = 0x44;
constexpr const char *LITTLEFS_PARTITION_LABEL = "littlefs";

// =========================================================================
// NGUONG CANH BAO GSP / HOA HOAN MAC DINH (CO THE DONG BO 2 CHIEU QUA MQTT)
// =========================================================================
constexpr float TEMP_MIN_DEFAULT = 10.0f;       // Nhiet do toi thieu GSP (*C)
constexpr float TEMP_MAX_DEFAULT = 30.0f;       // Nhiet do toi da GSP (*C)
constexpr float HUM_ALERT_THRESHOLD = 90.0f;    // Do am vuot nguong -> canh bao (%RH, khop Backend/Frontend 90%)
constexpr float FIRE_ALERT_THRESHOLD = 50.0f;   // Nhiet do >= 50 *C -> bao dong hoa hoan (coi + LED do)

// =========================================================================
// CHU KY HOAT DONG (TIMING)
// =========================================================================
constexpr uint32_t SENSOR_READ_INTERVAL_MS = 1000;
constexpr uint32_t TELEMETRY_INTERVAL_MS = 1000;
constexpr uint32_t SERIAL_BAUD_RATE = 115200;
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 20000;
constexpr uint32_t ENROLL_POLL_INTERVAL_MS = 5000;

// =========================================================================
// CAU TRUC DU LIEU CAU HINH CAM BIEN DONG (DONG BO 2 CHIEU QUA MQTT CMD)
// =========================================================================
struct SensorSettings {
  uint32_t configVersion = 0; // 0 = chua dong bo tu Server; nhan v=1 se cap nhat ngay
  float tempMin = TEMP_MIN_DEFAULT;
  float tempMax = TEMP_MAX_DEFAULT;
  float humMax = HUM_ALERT_THRESHOLD;
  float fireThreshold = FIRE_ALERT_THRESHOLD;
  uint32_t readIntervalSec = 1;
  uint32_t sendIntervalSec = 1;
};

// =========================================================================
// CAU HINH ENDPOINT ZERO-TRUST (HTTPS ENROLL + HTTPS DATE SYNC + MQTTS mTLS)
// Tuyet doi khong dung HTTP cleartext, SoftAP Captive Portal, hay NTP UDP!
// =========================================================================
constexpr const char *ENROLL_BASE_URL = "https://abcpharmacy.store/api/sensor";
constexpr const char *TIME_SYNC_URL = "https://abcpharmacy.store/health";
constexpr const char *DEFAULT_MQTT_URI = "mqtts://mqtt.abcpharmacy.store:8883";
constexpr const char *OTA_ALLOWED_HOST = "abcpharmacy.store";
constexpr const char *MQTT_ALLOWED_HOST = "mqtt.abcpharmacy.store";
