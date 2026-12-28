#include "Config.h"
#include "drivers/Alarm.h"
#include "drivers/RgbController.h"
#include "drivers/SHT31Sensor.h"
#include "drivers/PowerManager.h"
#include "network/StorageManager.h"
#include "network/BleProvisioningService.h"
#include "network/WiFiService.h"
#include "network/TelemetryService.h"
#include <Arduino.h>
#include <LittleFS.h>
#include <esp_freertos_hooks.h>
#include <esp_timer.h>
#include <math.h>

// Khoi tao cac module Zero-Trust IoT v5.0.0
SHT31Sensor sensor;
AlarmController alarmSystem(PIN_BUZZER, PIN_LED);
RgbController rgbLed(PIN_RGB_LED);
StorageManager storage;
PowerManager powerManager;
SensorSettings sensorSettings;
BleProvisioningService bleProv(storage);
WiFiService wifiService(storage);
TelemetryService telemetry(wifiService, storage, bleProv, sensorSettings);

// Bien quan ly thoi gian (Non-blocking)
uint32_t lastReadTime = 0;
uint32_t lastTelemetryTime = 0;

volatile float currentTemperature = 0.0f;
volatile float currentHumidity = 0.0f;
volatile bool hasValidData = false;

// Bo do tai CPU Dual-Core chuan FreeRTOS tick (tranh lech do wake-up ngat & tranh race ghi 0 cheo core)
static volatile uint32_t g_idleTicksCore0 = 0;
static volatile uint32_t g_idleTicksCore1 = 0;
static uint32_t g_prevIdleTicks0 = 0;
static uint32_t g_prevIdleTicks1 = 0;
static uint32_t g_lastCpuSampleMs = 0;
static float g_cpuLoadCore0 = 0.0f;
static float g_cpuLoadCore1 = 0.0f;
static float g_cpuLoadTotal = 0.0f;

static bool cpuIdleHookCore0() {
  static TickType_t lastTick0 = 0;
  TickType_t nowTick = xTaskGetTickCount();
  if (nowTick != lastTick0) {
    lastTick0 = nowTick;
    g_idleTicksCore0++;
  }
  return true; // Giu nguyen lenh waiti 0 tiet kiem dien
}

static bool cpuIdleHookCore1() {
  static TickType_t lastTick1 = 0;
  TickType_t nowTick = xTaskGetTickCount();
  if (nowTick != lastTick1) {
    lastTick1 = nowTick;
    g_idleTicksCore1++;
  }
  return true; // Giu nguyen lenh waiti 0 tiet kiem dien
}

static void initCpuLoadMonitor() {
  esp_register_freertos_idle_hook_for_cpu(cpuIdleHookCore0, 0);
#ifndef CONFIG_FREERTOS_UNICORE
  esp_register_freertos_idle_hook_for_cpu(cpuIdleHookCore1, 1);
#endif
  g_prevIdleTicks0 = g_idleTicksCore0;
  g_prevIdleTicks1 = g_idleTicksCore1;
  g_lastCpuSampleMs = millis();
}

static void sampleCpuLoadIfDue(uint32_t nowMs) {
  uint32_t dt = nowMs - g_lastCpuSampleMs;
  if (dt < 1000) return;
  g_lastCpuSampleMs = nowMs;

  uint32_t cur0 = g_idleTicksCore0;
  uint32_t cur1 = g_idleTicksCore1;
  uint32_t delta0 = cur0 - g_prevIdleTicks0;
  uint32_t delta1 = cur1 - g_prevIdleTicks1;
  g_prevIdleTicks0 = cur0;
  g_prevIdleTicks1 = cur1;

  float expectedTicks = (static_cast<float>(dt) * static_cast<float>(configTICK_RATE_HZ)) / 1000.0f;
  if (expectedTicks < 1.0f) expectedTicks = 1.0f;

  float idleRatio0 = static_cast<float>(delta0) / expectedTicks;
  if (idleRatio0 > 1.0f) idleRatio0 = 1.0f;
  float rawLoad0 = (1.0f - idleRatio0) * 100.0f;

  float idleRatio1 = static_cast<float>(delta1) / expectedTicks;
  if (idleRatio1 > 1.0f) idleRatio1 = 1.0f;
  float rawLoad1 = (1.0f - idleRatio1) * 100.0f;

  g_cpuLoadCore0 = g_cpuLoadCore0 * 0.4f + rawLoad0 * 0.6f;
  g_cpuLoadCore1 = g_cpuLoadCore1 * 0.4f + rawLoad1 * 0.6f;
  g_cpuLoadTotal = (g_cpuLoadCore0 + g_cpuLoadCore1) * 0.5f;
}

// Khoi tao LittleFS tap trung voi co che bao ve Watchdog khi format
static void initLittleFS() {
  Serial.print("[LittleFS] Dang mount phan vung 'littlefs'... ");
  if (!LittleFS.begin(false, "/littlefs", 10, LITTLEFS_PARTITION_LABEL)) {
    Serial.println("\n[LittleFS] Phan vung chua duoc dinh dang -> Dang format LittleFS...");

    disableLoopWDT();
#ifndef CONFIG_FREERTOS_UNICORE
    disableCore1WDT();
#endif
    disableCore0WDT();

    bool formatOk = LittleFS.format();

    enableCore0WDT();
#ifndef CONFIG_FREERTOS_UNICORE
    enableCore1WDT();
#endif
    enableLoopWDT();

    if (formatOk && LittleFS.begin(false, "/littlefs", 10, LITTLEFS_PARTITION_LABEL)) {
      Serial.println("[LittleFS] Format va mount thanh cong!");
      Serial.printf("[LittleFS] Dung luong tong: %u KB | Da dung: %u KB\n",
                    (unsigned int)(LittleFS.totalBytes() / 1024),
                    (unsigned int)(LittleFS.usedBytes() / 1024));
    } else {
      Serial.println("[LOI] Format hoac mount LittleFS that bai!");
    }
  } else {
    Serial.println("OK.");
    Serial.printf("[LittleFS] Dung luong tong: %u KB | Da dung: %u KB\n",
                  (unsigned int)(LittleFS.totalBytes() / 1024),
                  (unsigned int)(LittleFS.usedBytes() / 1024));
  }
}

void setup() {
  Serial.begin(SERIAL_BAUD_RATE);
  delay(500);
  Serial.println("\n==================================================================");
  Serial.printf("   ABC PHARMACY ESP32-S3 ZERO-TRUST GSP MONITOR (FW v%s)\n", FIRMWARE_VERSION);
  Serial.println("   BLE Security 1 | On-Chip ECDSA P-256 | MQTTS mTLS | Signed OTA");
  Serial.println("==================================================================");

  // 1. Khoi tao phan cung co ban
  pinMode(PIN_BOOT, INPUT_PULLUP);
  alarmSystem.init();
  rgbLed.init();
  rgbLed.setOff();

  // 2. Khoi tao va tai cau hinh tu Flash NVS
  storage.init();
  storage.loadSensorSettings(sensorSettings);

  uint8_t savedMode = RGB_MODE_OFF, savedR = 255, savedG = 0, savedB = 0, savedBright = 220, savedSpeed = 50;
  storage.loadLedConfig(savedMode, savedR, savedG, savedB, savedBright, savedSpeed);
  rgbLed.applyConfig(savedMode, savedR, savedG, savedB, savedBright, savedSpeed);

  // 3. Khoi tao LittleFS Flash tap trung
  initLittleFS();

  // 4. Khoi tao cam bien SHT31
  if (!sensor.init(PIN_SDA, PIN_SCL, SHT31_I2C_ADDR)) {
    Serial.println("[LOI] Khong tim thay cam bien SHT31! Kiem tra day I2C (SDA=8, SCL=9).");
  } else {
    Serial.println("[OK] Cam bien SHT31 da san sang.");
  }

  // 6. Khoi tao Power Manager, CPU Monitor & Kiem tra trang thai Zero-Trust Enrollment
  powerManager.init();
  initCpuLoadMonitor();
  String deviceId = wifiService.getDeviceId();
  Serial.printf("[SYSTEM] Hardware Device ID: %s\n", deviceId.c_str());

  bool alreadyEnrolled = storage.isEnrolled() &&
                         storage.hasMtlsCredentials() &&
                         storage.hasWifiCredentials();

  if (alreadyEnrolled) {
    // Da co chung chi X.509 & Wi-Fi da xac thuc -> Tat han BLE giai phong RAM & ket noi STA
    bleProv.shutdownBle();
    wifiService.connectSavedStation();
  } else {
    // Chua Enroll -> Chi mo BLE Provisioning Security 1 (KHONG SoftAP, KHONG port 80!)
    wifiService.setBleProvisioningMode();
    bleProv.beginProvisioning(true);
  }

  // 7. Khoi tao TelemetryService (Native MQTTS mTLS + 2-Way CMD + Signed OTA + Enrollment)
  telemetry.init(alreadyEnrolled);

  // 8. FreeRTOS Task tren Core 0 cho LED RGB trang thai van hanh:
  // - Chay / Revoked / loi TLS -> nhay DO gap 200ms
  // - Chua ket noi server MQTT / BLE / loi cam bien SHT31 -> nhay VANG CAM 500ms
  // - Dang hoat dong tot -> TAT HAN LED
  xTaskCreatePinnedToCore(
    [](void *pvParameters) {
      (void)pvParameters;
      while (true) {
        bool criticalAlert = alarmSystem.isAlarming() || telemetry.isRevoked() || telemetry.isTlsAlertBlocked();
        bool hasIssue = !telemetry.isMqttConnected() || !hasValidData;
        rgbLed.updateStatusLed(criticalAlert, hasIssue);
        vTaskDelay(pdMS_TO_TICKS(10));
      }
    },
    "LedTaskCore0",
    3072,
    NULL,
    1,
    NULL,
    0
  );
}

void loop() {
  wifiService.loop();

  uint32_t currentMillis = millis();
  sampleCpuLoadIfDue(currentMillis);
  SensorSettings activeCfg = telemetry.getSettingsSnapshot();

  // 1. Doc cam bien SHT31 dinh ky (non-blocking)
  if (currentMillis - lastReadTime >= activeCfg.readIntervalSec * 1000UL) {
    lastReadTime = currentMillis;

    float t = 0.0f;
    float h = 0.0f;

    if (sensor.read(t, h)) {
      currentTemperature = t;
      currentHumidity = h;
      hasValidData = true;

      // Nguong bao dong tai cho (coi + LED do): CHI kich hoat khi vuot nguong bao chay (>= fireThreshold)
      float alarmTempThreshold = (activeCfg.fireThreshold > 0.0f) ? activeCfg.fireThreshold : activeCfg.tempMax;
      bool isLocalAlarm = (t >= alarmTempThreshold);
      if (isLocalAlarm) {
        alarmSystem.trigger();
      } else {
        alarmSystem.silence();
      }

      static uint32_t lastSensorPrintMs = 0;
      if (isLocalAlarm || (currentMillis - lastSensorPrintMs >= 10000)) {
        lastSensorPrintMs = currentMillis;
        Serial.printf("[Sensor] T: %.2f *C | H: %.2f %% | Chip: %.1f *C | GSP(%.1f..%.1f) Fire(>=%.1f) H(>%.1f) -> %s\n",
                      t, h, temperatureRead(),
                      activeCfg.tempMin, activeCfg.tempMax, alarmTempThreshold, activeCfg.humMax,
                      isLocalAlarm ? "[CANH BAO]" : "[BINH THUONG]");
      }
    } else {
      hasValidData = false;
      Serial.println("[Sensor] Loi doc du lieu tu cam bien SHT31!");
      alarmSystem.silence();
    }
  }

  // 2. Day ban tin Telemetry vao FreeRTOS Queue cho IoTSecNetTask (MQTTS mTLS)
  if (currentMillis - lastTelemetryTime >= activeCfg.sendIntervalSec * 1000UL) {
    lastTelemetryTime = currentMillis;

    if (hasValidData && telemetry.isEnrolledAndActive()) {
      TelemetryPayload payload;
      payload.temperature = currentTemperature;
      payload.humidity = currentHumidity;

      float a = 17.27f;
      float b = 237.7f;
      float safeH = (currentHumidity > 1.0f) ? currentHumidity : 1.0f;
      float alpha = ((a * currentTemperature) / (b + currentTemperature)) + logf(safeH / 100.0f);
      payload.dewPoint = (b * alpha) / (a - alpha);

      float vpSat = 0.61078f * expf((17.27f * currentTemperature) / (currentTemperature + 237.3f));
      float vpd = vpSat * (1.0f - (currentHumidity / 100.0f));
      payload.vpd = (vpd < 0.0f) ? 0.0f : vpd;

      payload.chipTemp = temperatureRead();
      payload.cpuLoad = g_cpuLoadTotal;
      payload.cpu0 = g_cpuLoadCore0;
      payload.cpu1 = g_cpuLoadCore1;
      payload.freeHeap = ESP.getFreeHeap();
      payload.uptimeSec = static_cast<uint32_t>(esp_timer_get_time() / 1000000ULL);
      payload.wifiRssi = WiFi.RSSI();
      float alarmTempThreshold = (activeCfg.fireThreshold > 0.0f) ? activeCfg.fireThreshold : activeCfg.tempMax;
      // Dong nhat toan tu voi Backend: bao chay dung >=, vi pham GSP (tempMax/tempMin/humMax) dung > / <
      payload.isAlert = (currentTemperature >= alarmTempThreshold ||
                         currentTemperature > activeCfg.tempMax ||
                         currentTemperature < activeCfg.tempMin ||
                         currentHumidity > activeCfg.humMax);
      payload.sensorValid = hasValidData;

      telemetry.pushPayload(payload);
    }
  }

  // 3. Kiem tra nhan giu nut BOOT (GPIO 0) 5 giay de Factory Reset toan bo NVS & vao lai BLE Provisioning
  static uint32_t bootPressStartTime = 0;
  static bool bootWasPressed = false;

  if (digitalRead(PIN_BOOT) == LOW) {
    if (!bootWasPressed) {
      bootWasPressed = true;
      bootPressStartTime = currentMillis;
      Serial.println("[SYSTEM] Dang nhan nut BOOT... Giu 5 giay de Factory Reset (NVS + Certs + PoP).");
    } else if (currentMillis - bootPressStartTime >= BOOT_HOLD_RESET_MS) {
      Serial.println("[SYSTEM] XAC NHAN: Da giu nut BOOT du 5 giay!");
      Serial.println("[SYSTEM] Dang xoa sach NVS (Wi-Fi, ECDSA Private Key, X.509 Cert, Root CA) & LittleFS backlog...");

      digitalWrite(PIN_BUZZER, HIGH);
      digitalWrite(PIN_LED, HIGH);
      delay(500);
      digitalWrite(PIN_BUZZER, LOW);
      digitalWrite(PIN_LED, LOW);

      storage.factoryReset();
      rgbLed.setOff();
      WiFi.disconnect(true, true);
      delay(300);

      Serial.println("[SYSTEM] Khoi dong lai vao che do BLE Provisioning (ESP BLE Provisioning)...");
      ESP.restart();
    }
  } else if (bootWasPressed) {
    bootWasPressed = false;
    if (currentMillis - bootPressStartTime < BOOT_HOLD_RESET_MS) {
      Serial.println("[SYSTEM] Da tha nut BOOT truoc 5 giay -> Huy Factory Reset.");
    }
  }

  // Nhuong CPU Core 1 cho IDLE1 tranh busy-spin ~96% gay nong chip va sai lech cam bien SHT31
  vTaskDelay(pdMS_TO_TICKS(10));
}
