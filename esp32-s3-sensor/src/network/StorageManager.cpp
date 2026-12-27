#include "StorageManager.h"
#include <esp_system.h>
#include <esp_wifi.h>
#include <wifi_provisioning/manager.h>

SemaphoreHandle_t StorageManager::fsMutex = nullptr;

StorageManager::StorageManager() : nvsMutex(nullptr) {}

void StorageManager::lockNvs() {
    if (!this->nvsMutex) {
        this->nvsMutex = xSemaphoreCreateMutex();
    }
    if (this->nvsMutex) {
        xSemaphoreTake(this->nvsMutex, portMAX_DELAY);
    }
}

void StorageManager::unlockNvs() {
    if (this->nvsMutex) {
        xSemaphoreGive(this->nvsMutex);
    }
}

void StorageManager::lockFs() {
    if (!fsMutex) {
        fsMutex = xSemaphoreCreateRecursiveMutex();
    }
    if (fsMutex) {
        xSemaphoreTakeRecursive(fsMutex, portMAX_DELAY);
    }
}

void StorageManager::unlockFs() {
    if (fsMutex) {
        xSemaphoreGiveRecursive(fsMutex);
    }
}

bool StorageManager::isAllowedHttpsUrl(const String &url) {
    return url.startsWith("https://") && url.length() > 10;
}

bool StorageManager::isAllowedMqttsUrl(const String &url) {
    return url.startsWith("mqtts://") && url.length() > 10;
}

bool StorageManager::init() {
    if (!this->nvsMutex) {
        this->nvsMutex = xSemaphoreCreateMutex();
    }
    if (!fsMutex) {
        fsMutex = xSemaphoreCreateRecursiveMutex();
    }

    this->lockNvs();
    Preferences pCfg;
    bool ok1 = pCfg.begin(NS_CFG, false);
    if (ok1) pCfg.end();

    Preferences pPki;
    bool ok2 = pPki.begin(NS_PKI, false);
    if (ok2) pPki.end();
    this->unlockNvs();
    return ok1 && ok2;
}

String StorageManager::getOrCreateBlePop() {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, false);
    String pop = p.isKey("ble_pop") ? p.getString("ble_pop", "") : "";
    if (pop.length() < 8) {
        // Sinh ma PoP 10 ky tu ngau nhien tu Hardware TRNG (khong bao gio hardcode!)
        // Loai bo cac ky tu de nham lan (0/O, 1/I/L)
        static const char ALPHABET[] = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
        const size_t alphabetLen = sizeof(ALPHABET) - 1;
        uint8_t rnd[10];
        esp_fill_random(rnd, sizeof(rnd));
        char buf[11];
        for (size_t i = 0; i < 10; i++) {
            buf[i] = ALPHABET[rnd[i] % alphabetLen];
        }
        buf[10] = '\0';
        pop = String(buf);
        p.putString("ble_pop", pop);
    }
    p.end();
    this->unlockNvs();
    return pop;
}

bool StorageManager::isEnrolled() {
    this->lockNvs();
    Preferences p;
    p.begin(NS_PKI, true);
    bool enrolled = p.isKey("enrolled") ? p.getBool("enrolled", false) : false;
    p.end();
    this->unlockNvs();
    return enrolled;
}

bool StorageManager::hasWifiCredentials() {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, true);
    bool has = p.isKey("wifi_ssid") && p.getString("wifi_ssid", "").length() > 0;
    p.end();
    this->unlockNvs();
    return has;
}

void StorageManager::loadWifiCredentials(String &ssid, String &password) {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, true);
    ssid = p.isKey("wifi_ssid") ? p.getString("wifi_ssid", "") : "";
    password = p.isKey("wifi_pass") ? p.getString("wifi_pass", "") : "";
    p.end();
    this->unlockNvs();
}

bool StorageManager::hasMtlsCredentials() {
    this->lockNvs();
    Preferences p;
    p.begin(NS_PKI, true);
    bool ok = p.isKey("client_key") && p.isKey("client_cert") && p.isKey("ca_cert");
    if (ok) {
        ok = (p.getString("client_key", "").length() > 100) &&
             (p.getString("client_cert", "").length() > 200) &&
             (p.getString("ca_cert", "").length() > 200);
    }
    p.end();
    this->unlockNvs();
    return ok;
}

bool StorageManager::loadMtlsCredentials(String &clientKeyPem, String &clientCertPem, String &caCertPem, String &mqttUri) {
    this->lockNvs();
    Preferences p;
    p.begin(NS_PKI, true);
    clientKeyPem = p.isKey("client_key") ? p.getString("client_key", "") : "";
    clientCertPem = p.isKey("client_cert") ? p.getString("client_cert", "") : "";
    caCertPem = p.isKey("ca_cert") ? p.getString("ca_cert", "") : "";
    mqttUri = p.isKey("mqtt_uri") ? p.getString("mqtt_uri", DEFAULT_MQTT_URI) : DEFAULT_MQTT_URI;
    p.end();
    this->unlockNvs();

    if (!isAllowedMqttsUrl(mqttUri)) {
        mqttUri = DEFAULT_MQTT_URI;
    }

    return clientKeyPem.length() > 100 && clientCertPem.length() > 200 && caCertPem.length() > 200;
}

bool StorageManager::commitEnrollment(const EnrollmentBundle &bundle) {
    if (bundle.wifiSsid.length() == 0 ||
        bundle.clientKeyPem.length() < 100 ||
        bundle.clientCertPem.length() < 200 ||
        bundle.caCertPem.length() < 200 ||
        !isAllowedMqttsUrl(bundle.mqttUri)) {
        Serial.println("[NVS-SEC] Tu choi commitEnrollment: du lieu Wi-Fi hoac chung chi PKI khong hop le!");
        return false;
    }

    this->lockNvs();

    Preferences pCfg;
    bool okCfg = pCfg.begin(NS_CFG, false);
    if (okCfg) {
        pCfg.putString("wifi_ssid", bundle.wifiSsid);
        pCfg.putString("wifi_pass", bundle.wifiPass);
        if (bundle.hasConfig) {
            pCfg.putUInt("cfg_ver", bundle.config.configVersion);
            pCfg.putFloat("cfg_tmin", bundle.config.tempMin);
            pCfg.putFloat("cfg_tmax", bundle.config.tempMax);
            pCfg.putFloat("cfg_hmax", bundle.config.humMax);
            pCfg.putFloat("cfg_fire", bundle.config.fireThreshold);
        }
        pCfg.end();
    }

    Preferences pPki;
    bool okPki = pPki.begin(NS_PKI, false);
    if (okPki) {
        size_t w1 = pPki.putString("client_key", bundle.clientKeyPem);
        size_t w2 = pPki.putString("client_cert", bundle.clientCertPem);
        size_t w3 = pPki.putString("ca_cert", bundle.caCertPem);
        size_t w4 = pPki.putString("mqtt_uri", bundle.mqttUri);
        bool allWritten = (w1 > 0 && w2 > 0 && w3 > 0 && w4 > 0);
        pPki.putBool("enrolled", allWritten);
        pPki.end();
        okPki = allWritten;
    }

    this->unlockNvs();

    if (okCfg && okPki) {
        Serial.println("[NVS-SEC] Da luu an toan Wi-Fi + ECDSA Private Key + X.509 Cert + Root CA vao Flash NVS!");
        return true;
    }

    Serial.println("[NVS-SEC] LOI: Khong the ghi tron ven du lieu PKI vao NVS!");
    return false;
}

void StorageManager::loadLedConfig(uint8_t &mode, uint8_t &r, uint8_t &g, uint8_t &b, uint8_t &brightness, uint8_t &speed) {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, true);
    mode = p.isKey("led_mode_v2") ? p.getUChar("led_mode_v2", 0) : 0;
    r = p.isKey("led_r") ? p.getUChar("led_r", 255) : 255;
    g = p.isKey("led_g") ? p.getUChar("led_g", 0) : 0;
    b = p.isKey("led_b") ? p.getUChar("led_b", 0) : 0;
    brightness = p.isKey("led_bright") ? p.getUChar("led_bright", 220) : 220;
    speed = p.isKey("led_speed") ? p.getUChar("led_speed", 50) : 50;
    p.end();
    this->unlockNvs();
}

void StorageManager::saveLedConfig(uint8_t mode, uint8_t r, uint8_t g, uint8_t b, uint8_t brightness, uint8_t speed) {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, false);
    p.putUChar("led_mode_v2", mode);
    p.putUChar("led_r", r);
    p.putUChar("led_g", g);
    p.putUChar("led_b", b);
    p.putUChar("led_bright", brightness);
    p.putUChar("led_speed", speed);
    p.end();
    this->unlockNvs();
}

void StorageManager::loadSensorSettings(SensorSettings &settings) {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, true);
    settings.configVersion = p.isKey("cfg_ver") ? p.getUInt("cfg_ver", 0) : 0;
    settings.tempMin = p.isKey("cfg_tmin") ? p.getFloat("cfg_tmin", TEMP_MIN_DEFAULT) : TEMP_MIN_DEFAULT;
    settings.tempMax = p.isKey("cfg_tmax") ? p.getFloat("cfg_tmax", TEMP_MAX_DEFAULT) : TEMP_MAX_DEFAULT;
    settings.humMax = p.isKey("cfg_hmax") ? p.getFloat("cfg_hmax", HUM_ALERT_THRESHOLD) : HUM_ALERT_THRESHOLD;
    settings.fireThreshold = p.isKey("cfg_fire") ? p.getFloat("cfg_fire", FIRE_ALERT_THRESHOLD) : FIRE_ALERT_THRESHOLD;
    settings.readIntervalSec = p.isKey("cfg_r_sec") ? p.getUInt("cfg_r_sec", 1) : 1;
    settings.sendIntervalSec = p.isKey("cfg_s_sec") ? p.getUInt("cfg_s_sec", 1) : 1;
    p.end();
    this->unlockNvs();

    if (settings.readIntervalSec < 1) settings.readIntervalSec = 1;
    if (settings.sendIntervalSec < 1) settings.sendIntervalSec = 1;
}

void StorageManager::saveSensorSettings(const SensorSettings &settings) {
    this->lockNvs();
    Preferences p;
    p.begin(NS_CFG, false);
    p.putUInt("cfg_ver", settings.configVersion);
    p.putFloat("cfg_tmin", settings.tempMin);
    p.putFloat("cfg_tmax", settings.tempMax);
    p.putFloat("cfg_hmax", settings.humMax);
    p.putFloat("cfg_fire", settings.fireThreshold);
    p.putUInt("cfg_r_sec", settings.readIntervalSec);
    p.putUInt("cfg_s_sec", settings.sendIntervalSec);
    p.end();
    this->unlockNvs();
}

void StorageManager::factoryReset() {
    this->lockNvs();

    // Xoa sach cau hinh ung dung + PoP + Wi-Fi
    Preferences pCfg;
    if (pCfg.begin(NS_CFG, false)) {
        pCfg.clear();
        pCfg.end();
    }

    // Xoa sach Private Key, Client Cert, Root CA, MQTT URI
    Preferences pPki;
    if (pPki.begin(NS_PKI, false)) {
        pPki.clear();
        pPki.end();
    }

    // Xoa namespace cu (neu nang cap tu firmware v4.x)
    Preferences pLegacy;
    if (pLegacy.begin("wifi_cfg", false)) {
        pLegacy.clear();
        pLegacy.end();
    }

    this->unlockNvs();

    // Reset WiFiProv provisioning state + Wi-Fi driver NVS credentials
    wifi_prov_mgr_reset_provisioning();
    esp_wifi_restore();
}
