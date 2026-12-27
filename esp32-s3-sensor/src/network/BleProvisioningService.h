#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiProv.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include "StorageManager.h"

enum BleProvState {
    BLE_PROV_IDLE = 0,
    BLE_PROV_ADVERTISING,
    BLE_PROV_WIFI_CONNECTED,
    BLE_PROV_FAILED,
    BLE_PROV_SHUTDOWN
};

class BleProvisioningService {
public:
    explicit BleProvisioningService(StorageManager &storage);
    ~BleProvisioningService();

    // Bat dau che do BLE Provisioning (Security 1: Curve25519 + AES-256-CTR + per-device PoP)
    // Tuong thich 100% voi ung dung chinh hang "ESP BLE Provisioning" cua Espressif
    void beginProvisioning(bool resetExistingWifi = true);

    // Tat hoan toan BLE va giai phong toan bo BT RAM sau khi Wi-Fi + X.509 mTLS thanh cong
    // (hoac ngay khi boot neu thiet bi da hoan tat Zero-Trust Enrollment)
    void shutdownBle();

    // Don dep wifi_prov_mgr ben ngoai event callback sau khi ARDUINO_EVENT_PROV_END ket thuc
    // hoac khi tu choi mang Wi-Fi Open / mat khau yeu
    void processPendingDeinit();

    // In lai QR JSON payload tren Serial theo dinh dang chuan Espressif
    void printQrPayload() const;

    BleProvState getState() const;
    bool isWifiProvisioned() const;
    bool needsRestartAfterReject() const;
    String getProvisionedSsid() const;
    String getProvisionedPassword() const;
    String getServiceName() const;
    String getPop() const;

private:
    StorageManager &storage;
    mutable SemaphoreHandle_t credMutex;
    volatile BleProvState state;
    volatile bool provActive;
    volatile bool provDeinitPending;
    volatile bool provStopPending;
    volatile bool rejectedWeakCred;
    bool bleReleased;
    bool eventRegistered;
    wifi_event_id_t wifiEventId;
    String serviceName;
    String pop;
    String recvSsid;
    String recvPassword;

    static BleProvisioningService *instance;
    static void onSysProvEvent(arduino_event_t *sys_event);
    void handleProvEvent(arduino_event_t *sys_event);
    static String buildServiceNameFromMac();
};
