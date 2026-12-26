#pragma once
#include <Arduino.h>

// ==========================================
// CAU HINH PHAN CUNG (HARDWARE PINOUT)
// ==========================================
constexpr uint8_t PIN_SDA = 8;
constexpr uint8_t PIN_SCL = 9;
constexpr uint8_t PIN_BUZZER = 10;
constexpr uint8_t PIN_LED = 13;
constexpr uint8_t PIN_RGB_LED = 48; // LED RGB WS2812 tren bo YD-ESP32-S3
constexpr uint8_t PIN_BOOT = 0;     // Nut BOOT mac dinh tren bo ESP32-S3
constexpr uint32_t BOOT_HOLD_RESET_MS = 5000; // Nhan giu 5 giay de xoa cau hinh (chong cham nham / can thiep nhanh)

// ==========================================
// CAU HINH CAM BIEN SHT31 (I2C)
// ==========================================
constexpr uint8_t SHT31_I2C_ADDR = 0x44;

// ==========================================
// NGUONG CANH BAO CHUAN GSP & HOA HOAN
// ==========================================
constexpr float TEMP_ALERT_THRESHOLD = 30.0f; // Nhiet do vuot 30 *C -> canh bao GSP
constexpr float HUM_ALERT_THRESHOLD = 70.0f;  // Do am vuot 70 %RH -> canh bao GSP
constexpr float FIRE_ALERT_THRESHOLD = 50.0f; // Nhiet do >= 50 *C -> bao dong hoa hoan khan cap

// ==========================================
// CHU KY HOAT DONG (TIMING)
// ==========================================
constexpr uint32_t SENSOR_READ_INTERVAL_MS = 1000;
constexpr uint32_t TELEMETRY_INTERVAL_MS = 1000;
constexpr uint32_t SERIAL_BAUD_RATE = 115200;

// Tat Stress Test CPU tren ban Production de loai bo nguy co ep nong chip / DoS tu xa
#ifndef ENABLE_STRESS_TEST
#define ENABLE_STRESS_TEST 0
#endif

// ==========================================
// CAU TRUC DU LIEU CAU HINH CAM BIEN DONG
// ==========================================
struct SensorSettings {
  float tempAlert = TEMP_ALERT_THRESHOLD;
  float humAlert = HUM_ALERT_THRESHOLD;
  uint32_t readIntervalSec = 1;
  uint32_t sendIntervalSec = 1;
};

// ==========================================
// BAO MAT ACCESS POINT & LOCAL WEB PORTAL
// ==========================================
constexpr const char *AP_SSID_DEFAULT = "ESP32-S3-GSP";
constexpr const char *AP_PASSWORD_DEFAULT = "AbcIot@2026"; // Mat khau WPA2-PSK bat buoc (khong phat Wi-Fi mo)
constexpr const char *PORTAL_AUTH_USER = "admin";
constexpr const char *PORTAL_DEFAULT_PASS = "AbcIot@2026"; // Mat khau mac dinh Basic Auth (luu dang SHA-256 trong NVS, co the doi qua Portal)
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 15000;

// ==========================================
// CAU HINH BACKEND TELEMETRY (HTTPS + TLS CA VERIFICATION + HMAC-SHA256)
// ==========================================
constexpr const char *DEFAULT_BACKEND_URL = "https://abcpharmacy.store/api/sensor";

// ==========================================
// CAU HINH TEN MIEN NOI BO (mDNS)
// ==========================================
constexpr const char *MDNS_HOSTNAME = "esp"; // Truy cap qua http://esp.local (co xac thuc HTTP Basic Auth)
