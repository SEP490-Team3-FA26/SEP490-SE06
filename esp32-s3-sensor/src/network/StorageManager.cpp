#include "StorageManager.h"
#include "Config.h"
#include <mbedtls/sha256.h>
#include <esp_mac.h>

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

// Kiem tra URL Backend hop le: Production bat buoc https:// (chong ha cap cleartext http://)
bool StorageManager::isAllowedBackendUrl(const String &url) {
    if (url.startsWith("https://")) return true;
#ifdef ALLOW_INSECURE_HTTP
    if (url.startsWith("http://")) return true;
#endif
    return false;
}

// Bam mat khau Portal bang Salted Iterated SHA-256 (salt gan voi eFuse MAC phan cung, 1000 vong)
String StorageManager::hashPortalPassword(const String &plainPassword) {
    uint64_t efuseMac = ESP.getEfuseMac();
    char saltBuf[32];
    snprintf(saltBuf, sizeof(saltBuf), "abc-iot-%012llx:", (unsigned long long)(efuseMac & 0xFFFFFFFFFFFFULL));

    uint8_t digest[32];
    String initial = String(saltBuf) + plainPassword;

    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    mbedtls_sha256_starts(&ctx, 0);
    mbedtls_sha256_update(&ctx, reinterpret_cast<const unsigned char *>(initial.c_str()), initial.length());
    mbedtls_sha256_finish(&ctx, digest);

    // Key stretching 1000 vong SHA-256 de lam cham brute-force
    for (int iter = 0; iter < 1000; iter++) {
        mbedtls_sha256_starts(&ctx, 0);
        mbedtls_sha256_update(&ctx, digest, 32);
        mbedtls_sha256_update(&ctx, reinterpret_cast<const unsigned char *>(saltBuf), strlen(saltBuf));
        mbedtls_sha256_finish(&ctx, digest);
    }
    mbedtls_sha256_free(&ctx);

    char hex[65];
    for (int i = 0; i < 32; i++) {
        snprintf(hex + i * 2, 3, "%02x", digest[i]);
    }
    hex[64] = '\0';
    return String(hex);
}

bool StorageManager::init() {
    if (!this->nvsMutex) {
        this->nvsMutex = xSemaphoreCreateMutex();
    }
    if (!fsMutex) {
        fsMutex = xSemaphoreCreateRecursiveMutex();
    }

    this->lockNvs();
    Preferences p;
    bool ok = p.begin(this->NAMESPACE, false);
    if (ok) {
        if (!p.isKey("portal_hash_v2") || p.getString("portal_hash_v2", "").length() != 64) {
            p.putString("portal_hash_v2", StorageManager::hashPortalPassword(String(PORTAL_DEFAULT_PASS)));
        }
        p.end();
    }
    this->unlockNvs();
    return ok;
}

void StorageManager::loadCredentials(String &ssid, String &password, String &username, bool &isEnterprise, String &backendUrl) {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, true);
    ssid = p.isKey("ssid") ? p.getString("ssid", "") : "";
    password = p.isKey("password") ? p.getString("password", "") : "";
    username = p.isKey("username") ? p.getString("username", "") : "";
    isEnterprise = p.isKey("is_ent") ? p.getBool("is_ent", false) : false;
    backendUrl = p.isKey("backend") ? p.getString("backend", DEFAULT_BACKEND_URL) : DEFAULT_BACKEND_URL;
    if (!StorageManager::isAllowedBackendUrl(backendUrl)) {
        backendUrl = DEFAULT_BACKEND_URL;
    }
    p.end();
    this->unlockNvs();
}

void StorageManager::saveCredentials(const String &ssid, const String &password, const String &username, bool isEnterprise, const String &backendUrl) {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, false);
    p.putString("ssid", ssid);
    p.putString("password", password);
    p.putString("username", username);
    p.putBool("is_ent", isEnterprise);
    if (StorageManager::isAllowedBackendUrl(backendUrl)) {
        p.putString("backend", backendUrl);
    }
    p.end();
    this->unlockNvs();
}

String StorageManager::loadDeviceSecret() {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, true);
    String secret = p.isKey("dev_secret") ? p.getString("dev_secret", "") : "";
    p.end();
    this->unlockNvs();
    secret.trim();
    return secret;
}

void StorageManager::saveDeviceSecret(const String &secret) {
    String clean = secret;
    clean.trim();
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, false);
    p.putString("dev_secret", clean);
    p.end();
    this->unlockNvs();
}

bool StorageManager::hasDeviceSecret() {
    return this->loadDeviceSecret().length() >= 16;
}

String StorageManager::loadPortalPassHash() {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, true);
    String hash = p.isKey("portal_hash_v2") ? p.getString("portal_hash_v2", "") : "";
    p.end();
    this->unlockNvs();
    if (hash.length() != 64) {
        return StorageManager::hashPortalPassword(String(PORTAL_DEFAULT_PASS));
    }
    return hash;
}

void StorageManager::savePortalPassword(const String &plainPassword) {
    if (plainPassword.length() < 8) return;
    String nextHash = StorageManager::hashPortalPassword(plainPassword);
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, false);
    p.putString("portal_hash_v2", nextHash);
    p.end();
    this->unlockNvs();
}

bool StorageManager::verifyPortalPassword(const String &plainPassword) {
    String expected = this->loadPortalPassHash();
    String provided = StorageManager::hashPortalPassword(plainPassword);
    if (expected.length() != 64 || provided.length() != 64) return false;

    uint8_t diff = 0;
    for (int i = 0; i < 64; i++) {
        diff |= (uint8_t)(expected[i] ^ provided[i]);
    }
    return diff == 0;
}

void StorageManager::loadLedConfig(uint8_t &mode, uint8_t &r, uint8_t &g, uint8_t &b, uint8_t &brightness, uint8_t &speed) {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, true);
    mode = p.isKey("led_mode") ? p.getUChar("led_mode", 2) : 2;
    r = p.isKey("led_r") ? p.getUChar("led_r", 168) : 168;
    g = p.isKey("led_g") ? p.getUChar("led_g", 85) : 85;
    b = p.isKey("led_b") ? p.getUChar("led_b", 247) : 247;
    brightness = p.isKey("led_bright") ? p.getUChar("led_bright", 220) : 220;
    speed = p.isKey("led_speed") ? p.getUChar("led_speed", 50) : 50;
    p.end();
    this->unlockNvs();
}

void StorageManager::saveLedConfig(uint8_t mode, uint8_t r, uint8_t g, uint8_t b, uint8_t brightness, uint8_t speed) {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, false);
    p.putUChar("led_mode", mode);
    p.putUChar("led_r", r);
    p.putUChar("led_g", g);
    p.putUChar("led_b", b);
    p.putUChar("led_bright", brightness);
    p.putUChar("led_speed", speed);
    p.end();
    this->unlockNvs();
}

void StorageManager::loadSensorSettings(float &tempAlert, float &humAlert, uint32_t &readIntervalSec, uint32_t &sendIntervalSec) {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, true);
    tempAlert = p.isKey("cfg_t_alert") ? p.getFloat("cfg_t_alert", TEMP_ALERT_THRESHOLD) : TEMP_ALERT_THRESHOLD;
    humAlert = p.isKey("cfg_h_alert") ? p.getFloat("cfg_h_alert", HUM_ALERT_THRESHOLD) : HUM_ALERT_THRESHOLD;
    readIntervalSec = p.isKey("cfg_r_sec") ? p.getUInt("cfg_r_sec", 1) : 1;
    sendIntervalSec = p.isKey("cfg_s_sec") ? p.getUInt("cfg_s_sec", 1) : 1;
    p.end();
    this->unlockNvs();
}

void StorageManager::saveSensorSettings(float tempAlert, float humAlert, uint32_t readIntervalSec, uint32_t sendIntervalSec) {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, false);
    p.putFloat("cfg_t_alert", tempAlert);
    p.putFloat("cfg_h_alert", humAlert);
    p.putUInt("cfg_r_sec", readIntervalSec);
    p.putUInt("cfg_s_sec", sendIntervalSec);
    p.end();
    this->unlockNvs();
}

bool StorageManager::hasCredentials() {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, true);
    bool has = p.isKey("ssid") && (p.getString("ssid", "").length() > 0);
    p.end();
    this->unlockNvs();
    return has;
}

void StorageManager::clear() {
    this->lockNvs();
    Preferences p;
    p.begin(this->NAMESPACE, false);
    p.clear();
    p.putString("portal_hash_v2", StorageManager::hashPortalPassword(String(PORTAL_DEFAULT_PASS)));
    p.end();
    this->unlockNvs();
}
