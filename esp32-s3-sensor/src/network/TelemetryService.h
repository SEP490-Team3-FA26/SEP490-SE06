#pragma once
#include <Arduino.h>
#include <FS.h>
#include <LittleFS.h>
#include <mqtt_client.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <freertos/semphr.h>
#include <freertos/event_groups.h>
#include "Config.h"
#include "WiFiService.h"
#include "StorageManager.h"
#include "BleProvisioningService.h"
#include "PkiEnrollmentService.h"
#include "SignedOtaService.h"

// Cau truc ban ghi nhi phan luu truc tiep tren Flash LittleFS (52 bytes)
struct TelemetryRecord {
    uint32_t boot;
    uint32_t seq;
    uint32_t timestamp;
    float temperature;
    float humidity;
    float dewPoint;
    float vpd;
    float chipTemp;
    float cpuLoad;
    float cpu0;
    float cpu1;
    uint32_t freeHeap;
    uint32_t uptimeSec;
    int16_t wifiRssi;
    bool isAlert;
    bool sensorValid;
};

struct TelemetryPayload {
    uint32_t seq = 0;
    uint32_t timestamp = 0;
    float temperature = 0.0f;
    float humidity = 0.0f;
    float dewPoint = 0.0f;
    float vpd = 0.0f;
    float chipTemp = 0.0f;
    float cpuLoad = 0.0f;
    float cpu0 = 0.0f;
    float cpu1 = 0.0f;
    uint32_t freeHeap = 0;
    uint32_t uptimeSec = 0;
    int wifiRssi = 0;
    bool isAlert = false;
    bool sensorValid = true;
};

class TelemetryService {
public:
    static constexpr const char *OFFLINE_FILE = "/telemetry_offline.bin";
    static constexpr const char *OFFLINE_IDX_FILE = "/telemetry_idx.bin";
    static constexpr size_t MAX_OFFLINE_RECORDS = 3600; // 1 gio mat mang @ 1Hz tren Flash
    static constexpr size_t BATCH_CHUNK_SIZE = 15;      // Moi batch MQTT gui 15 ban ghi (~5KB, an toan trong 10KB buffer)
    static constexpr size_t PSRAM_BUFFER_CAPACITY = 60; // Gom 60 mau tren PSRAM truoc khi flush LittleFS

    TelemetryService(WiFiService &wifiService,
                     StorageManager &storage,
                     BleProvisioningService &bleProv,
                     SensorSettings &sharedSettings);
    ~TelemetryService();

    // Khoi tao service & FreeRTOS Task tren Core 0
    // alreadyEnrolled = true: ket noi thang MQTTS mTLS tu NVS
    // alreadyEnrolled = false: cho BLE Provisioning -> PKI CSR Enrollment -> verify mTLS -> commit NVS
    void init(bool alreadyEnrolled);

    // Day payload vao FreeRTOS Queue phi chan (Non-blocking), goi tu Core 1
    bool pushPayload(const TelemetryPayload &data);

    // Lay ban sao an toan da luong cua SensorSettings (Core 1 doc)
    SensorSettings getSettingsSnapshot();

    String getDeviceId();
    uint32_t getSequenceNumber() const;
    size_t getFlashBacklogCount();
    size_t getPsramBufferCount() const;
    bool isMqttConnected() const;
    bool isRevoked() const;
    bool isTlsAlertBlocked() const;
    bool isEnrolledAndActive() const;

private:
    WiFiService &wifiService;
    StorageManager &storage;
    BleProvisioningService &bleProv;
    SensorSettings &sharedSettings;
    PkiEnrollmentService pkiEnroll;

    uint32_t bootCount;
    uint32_t packetSeq;
    String cachedDeviceId;
    bool littleFsMounted;
    volatile bool enrolledMode;
    volatile bool mqttConnected;
    volatile bool revokedState;
    volatile bool stopMqttRequested;
    volatile bool clearCertsOnRevoke;
    volatile bool otaRollbackConfirmed;
    uint8_t consecutiveTlsErrors;
    uint32_t tlsBackoffUntilMs;
    volatile bool tlsAlertBlocked;
    volatile bool enrollMtlsFatalAlert;
    uint8_t mtlsEnrollAttempts;
    bool rtcSynced;
    uint32_t lastRtcSyncMs;
    uint32_t lastFireFlashFlushMs;

    // Giu nguyen bo chung chi da duoc Admin duyet trong RAM de retry mTLS handshake
    // ma khong phai poll lai /enroll/status (tranh het cua so 60s CERT_DELIVERY_WINDOW_MS)
    bool hasApprovedBundle;
    EnrollmentBundle approvedBundle;
    uint32_t lastMtlsEnrollRetryMs;

    // Native ESP-IDF MQTT client + luu giu PEM strings on dinh trong suot vong doi client
    esp_mqtt_client_handle_t mqttClient;
    String activeMqttUri;
    String activeCaCertPem;
    String activeClientCertPem;
    String activeClientKeyPem;
    String activeDeviceId;
    String topicTelemetry;
    String topicStatus;
    String topicCmd;
    String lwtMessage;

    // Bo dem ghep manh MQTT_EVENT_DATA cho lenh cmd lon
    String cmdRxBuffer;
    bool cmdRxTopicValid;

    // Hang doi lenh OTA de thuc thi ben ngoai MQTT event callback
    volatile bool pendingOtaFlag;
    SignedOtaRequest pendingOtaJob;

    // Dong bo trang thai ket noi & PUBACK QoS 1 (ring buffer chong ghi de msgId xen ngang)
    static constexpr size_t PUBACK_RING_SIZE = 8;
    EventGroupHandle_t mqttEventGroup;
    int recentPubAckIds[PUBACK_RING_SIZE];
    uint8_t recentPubAckHead;
    portMUX_TYPE pubAckMux;
    SemaphoreHandle_t settingsMutex;
    SemaphoreHandle_t otaMutex;

    // FreeRTOS Task & Queue tren Core 0
    QueueHandle_t telemetryQueue;
    TaskHandle_t telemetryTaskHandle;
    static void telemetryTaskStatic(void *pvParameters);
    void telemetryTaskLoop();

    // PSRAM Circular Buffer chong mon Flash
    TelemetryRecord *psramBuffer;
    size_t psramCount;
    bool psramAvailable;
    size_t flashReadOffsetRecords;

    void clearApprovedBundleRam();
    size_t getFlashTotalRecordsRaw();
    size_t loadFlashReadOffset();
    void saveFlashReadOffset(size_t offsetRecords);

    // Quan ly vong doi Enrollment & MQTTS mTLS
    void runEnrollmentStep();
    bool startMqttClient(const String &mqttUri,
                         const String &caCertPem,
                         const String &clientCertPem,
                         const String &clientKeyPem);
    void stopAndDestroyMqttClient();
    bool waitForMqttConnected(uint32_t timeoutMs);

    // Event handler native ESP-IDF MQTT
    static void mqttEventHandlerStatic(void *handler_args,
                                       esp_event_base_t base,
                                       int32_t event_id,
                                       void *event_data);
    void handleMqttEvent(esp_mqtt_event_handle_t event);
    void handleCommandPayload(const String &jsonPayload);

    // Publish QoS 1 + doi PUBACK (an toan cho offline batch)
    void recordPubAck(int msgId);
    bool consumePubAck(int msgId);
    void clearPubAckRing();
    bool publishMqttQos1(const String &topic, const String &payload, int retain, uint32_t ackTimeoutMs);
    String buildTelemetryJson(const TelemetryPayload &data, bool fireOverride) const;

    // PSRAM & LittleFS offline backlog
    bool appendRecordToBuffer(const TelemetryRecord &rec);
    bool flushPsramToFlash();
    bool appendRecordToFlash(const TelemetryRecord &rec);
    void pruneOldRecordsFromFlash(size_t recordsToRemove);
    bool flushBatchFromFlash();
    void processPayloadInternal(TelemetryPayload data);
};
