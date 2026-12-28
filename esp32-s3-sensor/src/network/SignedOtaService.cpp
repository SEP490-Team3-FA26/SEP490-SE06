#include "SignedOtaService.h"
#include "RootCA.h"
#include "OtaSigningKey.h"
#include "StorageManager.h"

#if defined(FW_ENV_PROD_HARDENED) && defined(OTA_SIGNING_KEY_IS_DEV_PLACEHOLDER)
#error "PRODUCTION BUILD BLOCKED: Hay thay OtaSigningKey.h bang khoa Production that bang scripts/sign-firmware.mjs export-header!"
#endif

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_system.h>
#include <mbedtls/sha256.h>
#include <mbedtls/base64.h>
#include <mbedtls/pk.h>

static constexpr uint32_t OTA_TOTAL_TIMEOUT_MS = 180000UL; // Toi da 3 phut cho toan bo qua trinh tai OTA (chong treo task)

bool SignedOtaService::parseSemver(const String &ver, int &major, int &minor, int &patch, String &preRelease) {
    String clean = ver;
    clean.trim();
    if (clean.startsWith("v") || clean.startsWith("V")) {
        clean = clean.substring(1);
    }
    int d1 = clean.indexOf('.');
    if (d1 <= 0) return false;
    int d2 = clean.indexOf('.', d1 + 1);
    if (d2 <= d1 + 1) return false;

    String sMaj = clean.substring(0, d1);
    String sMin = clean.substring(d1 + 1, d2);
    String sPat = clean.substring(d2 + 1);
    preRelease = "";
    int dash = sPat.indexOf('-');
    if (dash >= 0) {
        preRelease = sPat.substring(dash + 1);
        sPat = sPat.substring(0, dash);
    }

    auto isAllDigits = [](const String &s) -> bool {
        if (s.length() == 0) return false;
        for (size_t i = 0; i < s.length(); i++) {
            if (!isDigit(s.charAt(i))) return false;
        }
        return true;
    };

    if (!isAllDigits(sMaj) || !isAllDigits(sMin) || !isAllDigits(sPat)) {
        return false;
    }

    major = sMaj.toInt();
    minor = sMin.toInt();
    patch = sPat.toInt();
    return true;
}

int SignedOtaService::compareSemver(const String &a, const String &b) {
    int aMaj = 0, aMin = 0, aPat = 0;
    int bMaj = 0, bMin = 0, bPat = 0;
    String aPre, bPre;
    if (!parseSemver(a, aMaj, aMin, aPat, aPre) || !parseSemver(b, bMaj, bMin, bPat, bPre)) {
        return -1; // Fail-closed neu phien ban khong hop le
    }
    if (aMaj != bMaj) return (aMaj > bMaj) ? 1 : -1;
    if (aMin != bMin) return (aMin > bMin) ? 1 : -1;
    if (aPat != bPat) return (aPat > bPat) ? 1 : -1;
    // SemVer 2.0.0: ban release (preRelease rong) > ban pre-release (co hau to -alpha/-rc1)
    if (aPre.length() == 0 && bPre.length() > 0) return 1;
    if (aPre.length() > 0 && bPre.length() == 0) return -1;
    if (aPre != bPre) return (aPre > bPre) ? 1 : -1;
    return 0;
}

bool SignedOtaService::hexToBytes(const String &hex, uint8_t *out, size_t expectedLen) {
    if (hex.length() != expectedLen * 2) return false;
    auto hexVal = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (size_t i = 0; i < expectedLen; i++) {
        int hi = hexVal(hex.charAt(i * 2));
        int lo = hexVal(hex.charAt(i * 2 + 1));
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

bool SignedOtaService::performSignedOta(const SignedOtaRequest &req) {
    Serial.println("==================================================================");
    Serial.printf("[OTA-SEC] Nhan lenh Signed HTTPS OTA -> Phien ban dich: %s (Hien tai: %s)\n",
                  req.version.c_str(), FIRMWARE_VERSION);

    // 1. Bat buoc URL phai la HTTPS thuoc ten mien OTA allowlist (chan MITM va domain tuy y)
    if (!StorageManager::isAllowedOtaHttpsUrl(req.url)) {
        Serial.printf("[OTA-SEC] TU CHOI: URL khong thuoc domain OTA cho phep (%s)\n", req.url.c_str());
        return false;
    }

    // 2. Anti-Downgrade: chi chap nhan version > FIRMWARE_VERSION
    String cleanVersion = req.version;
    cleanVersion.trim();
    if (compareSemver(cleanVersion, String(FIRMWARE_VERSION)) <= 0) {
        Serial.printf("[OTA-SEC] TU CHOI: Phien ban %s <= hien tai %s (Chong ha cap Anti-Downgrade)!\n",
                      cleanVersion.c_str(), FIRMWARE_VERSION);
        return false;
    }

    // 3. Kiem tra dinh dang SHA-256 (64 hex) va giai ma Base64 chu ky ASN.1 DER ECDSA P-256
    String cleanShaLower = req.sha256Hex;
    cleanShaLower.trim();
    cleanShaLower.toLowerCase();
    uint8_t expectedHash[32];
    if (!hexToBytes(cleanShaLower, expectedHash, sizeof(expectedHash))) {
        Serial.println("[OTA-SEC] TU CHOI: Dinh dang SHA-256 khong hop le (yeu cau 64 ky tu hex)!");
        return false;
    }

    uint8_t derSig[128];
    size_t derSigLen = 0;
    int b64Ret = mbedtls_base64_decode(
        derSig, sizeof(derSig), &derSigLen,
        reinterpret_cast<const unsigned char *>(req.signatureBase64.c_str()),
        req.signatureBase64.length()
    );
    if (b64Ret != 0 || derSigLen < 64 || derSigLen > sizeof(derSig)) {
        Serial.println("[OTA-SEC] TU CHOI: Chu ky Base64 DER ECDSA khong hop le!");
        return false;
    }

    // 4. Nap Public Key ECDSA P-256 va XAC MINH CHU KY RANG BUOC (version + sha256) TRUOC KHI TAI!
    // Chu ky ky tren chuoi chuan: "ABC_OTA_V1\n<version>\n<sha256_lowercase_hex>\n"
    // -> Chong Mix-and-Match ha cap bang version gia va chong mon Flash tu lenh gia mao!
    mbedtls_pk_context pubKey;
    mbedtls_pk_init(&pubKey);
    int pkRet = mbedtls_pk_parse_public_key(
        &pubKey,
        reinterpret_cast<const unsigned char *>(OTA_SIGNING_PUBKEY_PEM),
        strlen(OTA_SIGNING_PUBKEY_PEM) + 1
    );
    if (pkRet != 0 ||
        mbedtls_pk_get_type(&pubKey) != MBEDTLS_PK_ECKEY ||
        mbedtls_pk_ec(pubKey)->grp.id != MBEDTLS_ECP_DP_SECP256R1) {
        Serial.printf("[OTA-SEC] LOI: OTA_SIGNING_PUBKEY_PEM khong phai ECDSA P-256 hop le (-0x%04X)!\n", (unsigned int)(-pkRet));
        mbedtls_pk_free(&pubKey);
        return false;
    }

    String signingPayload = "ABC_OTA_V1\n" + cleanVersion + "\n" + cleanShaLower + "\n";
    uint8_t manifestHash[32];
    mbedtls_sha256_context manifestShaCtx;
    mbedtls_sha256_init(&manifestShaCtx);
    mbedtls_sha256_starts_ret(&manifestShaCtx, 0);
    mbedtls_sha256_update_ret(
        &manifestShaCtx,
        reinterpret_cast<const unsigned char *>(signingPayload.c_str()),
        signingPayload.length()
    );
    mbedtls_sha256_finish_ret(&manifestShaCtx, manifestHash);
    mbedtls_sha256_free(&manifestShaCtx);

    int preVerifyRet = mbedtls_pk_verify(
        &pubKey, MBEDTLS_MD_SHA256,
        manifestHash, sizeof(manifestHash),
        derSig, derSigLen
    );
    mbedtls_pk_free(&pubKey);
    if (preVerifyRet != 0) {
        Serial.printf("[OTA-SEC] CANH BAO BAO MAT: Chu ky ECDSA P-256 (version+sha256) KHONG HOP LE (-0x%04X)! Tu choi truoc khi tai!\n",
                      (unsigned int)(-preVerifyRet));
        return false;
    }
    Serial.println("[OTA-SEC] Xac minh chu ky ECDSA P-256 rang buoc phien ban THANH CONG!");

    // 5. Tim phan vung OTA du phong (ota_0 / ota_1)
    const esp_partition_t *updatePartition = esp_ota_get_next_update_partition(nullptr);
    if (!updatePartition) {
        Serial.println("[OTA-SEC] LOI: Khong tim thay phan vung OTA du phong!");
        return false;
    }

    // 6. Mo ket noi HTTPS da xac thuc ROOT_CA_BUNDLE (xu ly redirect HTTPS allowlist toi da 3 lan)
    String currentUrl = req.url;
    WiFiClientSecure client;
    client.setCACert(ROOT_CA_BUNDLE);
    HTTPClient http;
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    http.setTimeout(15000);

    int httpCode = -1;
    const char *headerKeys[] = {"Location"};
    for (int redirectCount = 0; redirectCount < 4; redirectCount++) {
        if (!StorageManager::isAllowedOtaHttpsUrl(currentUrl)) {
            Serial.println("[OTA-SEC] TU CHOI: Redirect ra ngoai domain OTA allowlist!");
            return false;
        }
        if (!http.begin(client, currentUrl)) {
            Serial.println("[OTA-SEC] LOI: Khong the khoi tao HTTPSClient!");
            return false;
        }
        http.collectHeaders(headerKeys, 1);
        http.addHeader("Accept-Encoding", "identity");
        http.addHeader("User-Agent", String("ESP32-S3-SignedOTA/") + FIRMWARE_VERSION);
        httpCode = http.GET();

        if (httpCode == 301 || httpCode == 302 || httpCode == 307 || httpCode == 308) {
            String nextLoc = http.header("Location");
            nextLoc.trim();
            http.end();
            // Ho tro relative redirect cung origin (vd: Location: /firmware/v5.0.1.bin)
            if (nextLoc.startsWith("/")) {
                int schemeEnd = currentUrl.indexOf("://");
                int pathStart = (schemeEnd >= 0) ? currentUrl.indexOf('/', schemeEnd + 3) : -1;
                String origin = (pathStart >= 0) ? currentUrl.substring(0, pathStart) : currentUrl;
                nextLoc = origin + nextLoc;
            }
            if (!StorageManager::isAllowedOtaHttpsUrl(nextLoc)) {
                Serial.printf("[OTA-SEC] TU CHOI redirect ra ngoai domain OTA allowlist: %s\n", nextLoc.c_str());
                return false;
            }
            currentUrl = nextLoc;
            continue;
        }
        break;
    }

    if (httpCode != 200) {
        Serial.printf("[OTA-SEC] LOI tai firmware HTTPS (HTTP %d)!\n", httpCode);
        http.end();
        return false;
    }

    int contentLength = http.getSize();
    if (contentLength <= 0 || static_cast<size_t>(contentLength) > updatePartition->size) {
        Serial.printf("[OTA-SEC] TU CHOI: Kich thuoc firmware (%d bytes) khong hop le (Max: %u bytes)!\n",
                      contentLength, (unsigned int)updatePartition->size);
        http.end();
        return false;
    }

    Serial.printf("[OTA-SEC] Dang tai %d bytes vao phan vung '%s' (offset 0x%06X)...\n",
                  contentLength, updatePartition->label, (unsigned int)updatePartition->address);

    esp_ota_handle_t otaHandle = 0;
    esp_err_t err = esp_ota_begin(updatePartition, static_cast<size_t>(contentLength), &otaHandle);
    if (err != ESP_OK) {
        Serial.printf("[OTA-SEC] LOI esp_ota_begin: %s\n", esp_err_to_name(err));
        http.end();
        return false;
    }

    uint8_t *buf = static_cast<uint8_t *>(malloc(4096));
    if (!buf) {
        Serial.println("[OTA-SEC] LOI: Khong du RAM cap phat buffer 4KB!");
        esp_ota_abort(otaHandle);
        http.end();
        return false;
    }

    mbedtls_sha256_context shaCtx;
    mbedtls_sha256_init(&shaCtx);
    mbedtls_sha256_starts_ret(&shaCtx, 0);

    WiFiClient *stream = http.getStreamPtr();
    size_t totalRead = 0;
    bool streamOk = true;
    uint32_t otaStartMs = millis();
    uint32_t lastDataMs = otaStartMs;

    while (totalRead < static_cast<size_t>(contentLength)) {
        if (millis() - otaStartMs > OTA_TOTAL_TIMEOUT_MS) {
            Serial.println("[OTA-SEC] LOI: Qua thoi han tong 3 phut khi tai OTA (chong treo task)!");
            streamOk = false;
            break;
        }
        size_t avail = stream->available();
        if (avail > 0) {
            size_t toRead = (avail > 4096) ? 4096 : avail;
            size_t remaining = static_cast<size_t>(contentLength) - totalRead;
            if (toRead > remaining) toRead = remaining;

            int bytesRead = stream->readBytes(buf, toRead);
            if (bytesRead <= 0) {
                streamOk = false;
                break;
            }
            lastDataMs = millis();

            mbedtls_sha256_update_ret(&shaCtx, buf, static_cast<size_t>(bytesRead));
            err = esp_ota_write(otaHandle, buf, static_cast<size_t>(bytesRead));
            if (err != ESP_OK) {
                Serial.printf("[OTA-SEC] LOI esp_ota_write: %s\n", esp_err_to_name(err));
                streamOk = false;
                break;
            }
            totalRead += static_cast<size_t>(bytesRead);
        } else {
            if (!http.connected() || (millis() - lastDataMs > 15000)) {
                Serial.println("[OTA-SEC] LOI: Ngat ket noi hoac timeout trong luc tai OTA!");
                streamOk = false;
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(5));
        }
    }

    free(buf);
    http.end();

    uint8_t computedHash[32];
    mbedtls_sha256_finish_ret(&shaCtx, computedHash);
    mbedtls_sha256_free(&shaCtx);

    if (!streamOk || totalRead != static_cast<size_t>(contentLength)) {
        Serial.printf("[OTA-SEC] HUY BO OTA: Du lieu khong tron ven (%u/%d bytes)!\n",
                      (unsigned int)totalRead, contentLength);
        esp_ota_abort(otaHandle);
        return false;
    }

    // 7. Kiem tra SHA-256 (so sanh constant-time)
    uint8_t hashDiff = 0;
    for (int i = 0; i < 32; i++) {
        hashDiff |= (computedHash[i] ^ expectedHash[i]);
    }
    if (hashDiff != 0) {
        Serial.println("[OTA-SEC] CANH BAO BAO MAT: SHA-256 KHONG KHOP! Huy bo va xoa ban tai do!");
        esp_ota_abort(otaHandle);
        return false;
    }
    Serial.println("[OTA-SEC] SHA-256 khop 100% voi chu ky ECDSA P-256 da xac thuc! Hoan tat phan vung OTA...");

    // 8. Finalize image va kiem tra them app_desc neu binary co gan SemVer
    err = esp_ota_end(otaHandle);
    if (err != ESP_OK) {
        Serial.printf("[OTA-SEC] LOI esp_ota_end: %s\n", esp_err_to_name(err));
        return false;
    }

    esp_app_desc_t newAppDesc;
    if (esp_ota_get_partition_description(updatePartition, &newAppDesc) == ESP_OK) {
        String embeddedVer = String(newAppDesc.version);
#ifdef FW_ENV_PROD_HARDENED
        int dMaj = 0, dMin = 0, dPat = 0;
        String dPre;
        if (parseSemver(embeddedVer, dMaj, dMin, dPat, dPre)) {
            if (compareSemver(embeddedVer, String(FIRMWARE_VERSION)) <= 0) {
                Serial.printf("[OTA-SEC] CANH BAO BAO MAT: Phien ban nhung trong binary (%s) <= hien tai (%s) -> TU CHOI BOOT!\n",
                              embeddedVer.c_str(), FIRMWARE_VERSION);
                return false;
            }
        }
#else
        // Tren Arduino-ESP32 dev profile, app_desc.version mac dinh mang version core/IDF (khong phai FIRMWARE_VERSION);
        // Anti-Downgrade da duoc xac minh mat ma hoc o buoc 2 & 4 bang chu ky ECDSA rang buoc (version + sha256).
        Serial.printf("[OTA-SEC] Binary app_desc.version='%s' (Manifest da ky ECDSA: v%s)\n",
                      embeddedVer.c_str(), cleanVersion.c_str());
#endif
    }

    err = esp_ota_set_boot_partition(updatePartition);
    if (err != ESP_OK) {
        Serial.printf("[OTA-SEC] LOI esp_ota_set_boot_partition: %s\n", esp_err_to_name(err));
        return false;
    }

    Serial.printf("[OTA-SEC] Cap nhat firmware %s thanh cong! Dang khoi dong lai vao phan vung '%s'...\n",
                  cleanVersion.c_str(), updatePartition->label);
    Serial.println("==================================================================");
    vTaskDelay(pdMS_TO_TICKS(500));
    esp_restart();
    return true;
}
