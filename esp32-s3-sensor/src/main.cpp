#include "Config.h"
#include "drivers/Alarm.h"
#include "drivers/RgbController.h"
#include "drivers/SHT31Sensor.h"
#include "drivers/StressTester.h"
#include "drivers/DataLogger.h"
#include "drivers/PowerManager.h"
#include "network/CaptivePortal.h"
#include "network/StorageManager.h"
#include "network/TelemetryService.h"
#include "network/WiFiService.h"
#include <Arduino.h>
#include <LittleFS.h>
#include <math.h>

// Khoi tao cac module
SHT31Sensor sensor;
AlarmController alarmSystem(PIN_BUZZER, PIN_LED);
RgbController rgbLed(PIN_RGB_LED);
StorageManager storage;
PowerManager powerManager;
SensorSettings sensorSettings;
WiFiService wifiService(storage);
CaptivePortal portal(wifiService, storage, rgbLed, sensorSettings, powerManager);
TelemetryService telemetry(wifiService, storage);

// Bien quan ly thoi gian (Non-blocking)
uint32_t lastReadTime = 0;
uint32_t lastTelemetryTime = 0;
uint32_t lastLogTime = 0;

float currentTemperature = 0.0f;
float currentHumidity = 0.0f;
bool hasValidData = false;

// Khoi tao LittleFS tap trung voi co che bao ve Watchdog khi format
static void initLittleFS() {
  Serial.print("[LittleFS] Dang mount he thong tep Flash... ");
  if (!LittleFS.begin(false)) {
    Serial.println("\n[LittleFS] Phat hien phan vung LittleFS chua duoc dinh dang hoac bi loi (-84)!");
    Serial.println("[LittleFS] Dang format lai Flash LittleFS (co the mat 5-10 giay, vui long cho)...");

    // Vo hieu hoa watchdog tam thoi de tranh Task Watchdog reset chip trong khi format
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

    if (formatOk && LittleFS.begin(false)) {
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
  Serial.println("\n========================================");
  Serial.println("   ESP32-S3 ENVIRONMENT MONITOR SYSTEM  ");
  Serial.println("========================================");

  // 1. Khoi tao phan cung co ban
  pinMode(PIN_BOOT, INPUT_PULLUP);
  alarmSystem.init();
  rgbLed.init();
  rgbLed.setPurpleBreathing(); // Mac dinh Mau Tim Cyber Breathing

  // 2. Khoi tao va tai cau hinh tu Flash NVS
  storage.init();
  storage.loadSensorSettings(sensorSettings.tempAlert, sensorSettings.humAlert,
                             sensorSettings.readIntervalSec, sensorSettings.sendIntervalSec);

  uint8_t savedMode = 2, savedR = 168, savedG = 85, savedB = 247, savedBright = 220, savedSpeed = 50;
  storage.loadLedConfig(savedMode, savedR, savedG, savedB, savedBright, savedSpeed);
  rgbLed.applyConfig(savedMode, savedR, savedG, savedB, savedBright, savedSpeed);

  // 3. Khoi tao LittleFS Flash tap trung
  initLittleFS();

  // 4. Khoi tao DataLogger (Circular Ring Buffer 1440 diem & Flash LittleFS)
  DataLogger::getInstance().init();

  // 5. Khoi tao cam bien SHT31
  if (!sensor.init(PIN_SDA, PIN_SCL, SHT31_I2C_ADDR)) {
    Serial.println("[LOI] Khong tim thay cam bien SHT31! Vui long kiem tra day I2C (SDA=8, SCL=9).");
  } else {
    Serial.println("[OK] Cam bien SHT31 da san sang.");
  }

  // 6. Khoi tao dich vu mang WiFi va Web Portal
  powerManager.init();
  wifiService.init();
  portal.init();
  telemetry.init();
  StressTester::getInstance().init();

  // 6. Khoi tao FreeRTOS Task tren Core 0 cho LED RGB (100 FPS muot tuyet doi)
  xTaskCreatePinnedToCore(
    [](void *pvParameters) {
      while (true) {
        rgbLed.update(currentTemperature, currentHumidity, alarmSystem.isAlarming());
        vTaskDelay(pdMS_TO_TICKS(10)); // Tan so lam tuoi 100 Hz co dinh (chu ky 10ms)
      }
    },
    "LedTaskCore0",
    3072,
    NULL,
    1,
    NULL,
    0 // Ghim vao Core 0
  );
}

void loop() {
  // 1. Xu ly cac tac vu mang, Stress Test va DataLogger
  wifiService.loop();
  portal.loop();
  StressTester::getInstance().loop();
  DataLogger::getInstance().loop();

  uint32_t currentMillis = millis();

  // 2. Doc cam bien dinh ky (theo chu ky nguoi dung cai dat, non-blocking)
  if (currentMillis - lastReadTime >= sensorSettings.readIntervalSec * 1000) {
    lastReadTime = currentMillis;

    float t = 0.0f;
    float h = 0.0f;

    if (sensor.read(t, h)) {
      currentTemperature = t;
      currentHumidity = h;
      hasValidData = true;

      // Luu diem do vao Ring Buffer dinh ky moi 60 giay (1 diem/phut)
      if (currentMillis - lastLogTime >= 60000 || lastLogTime == 0) {
        lastLogTime = currentMillis;
        DataLogger::getInstance().addPoint(currentTemperature, currentHumidity);
      }

      bool isAlert = (t > sensorSettings.tempAlert || h > sensorSettings.humAlert);
      if (isAlert) {
        alarmSystem.trigger();
      } else {
        alarmSystem.silence();
      }

      // Chi in log Sensor dinh ky moi 10 giay (hoac khi co canh bao) de tranh tran Serial
      static uint32_t lastSensorPrintMs = 0;
      if (isAlert || (currentMillis - lastSensorPrintMs >= 10000) || StressTester::getInstance().isRunning()) {
        lastSensorPrintMs = currentMillis;
        Serial.printf("[Sensor] Nhiet do: %.2f *C | Do am: %.2f %% | Chip: %.1f *C | CPU: %.1f%% -> %s\n",
                      t, h, StressTester::getInstance().getChipTemperature(),
                      StressTester::getInstance().getCpuLoad(),
                      isAlert ? "[CANH BAO]" : "[BINH THUONG]");
      }
      portal.updateSensorData(currentTemperature, currentHumidity, true);
    } else {
      hasValidData = false;
      Serial.println("[Sensor] Loi doc du lieu tu cam bien SHT31!");
      alarmSystem.silence();
      portal.updateSensorData(0.0f, 0.0f, false);
    }
  }

  // 3. Gui du lieu len Backend API dinh ky (theo chu ky nguoi dung cai dat)
  if (currentMillis - lastTelemetryTime >= sensorSettings.sendIntervalSec * 1000) {
    lastTelemetryTime = currentMillis;

    if (hasValidData) {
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

      payload.chipTemp = StressTester::getInstance().getChipTemperature();
      payload.cpuLoad = StressTester::getInstance().getCpuLoad();
      payload.cpu0 = StressTester::getInstance().getCpuLoadCore0();
      payload.cpu1 = StressTester::getInstance().getCpuLoadCore1();
      payload.freeHeap = ESP.getFreeHeap();
      payload.uptimeSec = currentMillis / 1000;
      payload.wifiRssi = WiFi.RSSI();
      payload.isAlert = (currentTemperature > sensorSettings.tempAlert || currentHumidity > sensorSettings.humAlert);
      payload.sensorValid = hasValidData;

      // Day vao FreeRTOS Queue khong chan (Core 1 hoan toan khong bi block boi HTTP)
      telemetry.pushPayload(payload);
    }
  }

  // 4. Kiem tra nhan giu nut BOOT (GPIO 0) de xoa cau hinh WiFi
  static uint32_t bootPressStartTime = 0;
  static bool bootWasPressed = false;

  if (digitalRead(PIN_BOOT) == LOW) {
    if (!bootWasPressed) {
      bootWasPressed = true;
      bootPressStartTime = currentMillis;
      Serial.println("[SYSTEM] Dang nhan nut BOOT... Giu 5 giay de xoa cau hinh.");
    } else if (currentMillis - bootPressStartTime >= BOOT_HOLD_RESET_MS) {
      Serial.println("[SYSTEM] XAC NHAN: Da giu nut BOOT du 5 giay!");
      Serial.println("[SYSTEM] Dang xoa cau hinh WiFi & Device Secret trong Flash (NVS)...");

      // Coi bip va LED bat sang bao hieu
      digitalWrite(PIN_BUZZER, HIGH);
      digitalWrite(PIN_LED, HIGH);
      delay(500);
      digitalWrite(PIN_BUZZER, LOW);
      digitalWrite(PIN_LED, LOW);

      storage.clear();
      storage.saveLedConfig(RGB_MODE_BREATHING, 168, 85, 247, 220, 50);
      storage.saveSensorSettings(TEMP_ALERT_THRESHOLD, HUM_ALERT_THRESHOLD, 1, 5);
      rgbLed.setPurpleBreathing();
      WiFi.disconnect(true, true);
      delay(300);

      Serial.println("[SYSTEM] Khoi dong lai chip de phat Access Point...");
      ESP.restart();
    }
  } else {
    if (bootWasPressed) {
      bootWasPressed = false;
      if (currentMillis - bootPressStartTime < BOOT_HOLD_RESET_MS) {
        Serial.println("[SYSTEM] Da tha nut BOOT truoc 5 giay -> Huy bo xoa cau hinh.");
      }
    }
  }
}
