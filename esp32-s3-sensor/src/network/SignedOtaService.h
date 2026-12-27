#pragma once
#include <Arduino.h>
#include "Config.h"

struct SignedOtaRequest {
    String version;
    String url;
    String sha256Hex;
    String signatureBase64;
};

class SignedOtaService {
public:
    // So sanh SemVer (major.minor.patch): tra ve >0 neu a > b, 0 neu bang, <0 neu a < b
    static int compareSemver(const String &a, const String &b);

    // Thuc thi Signed HTTPS OTA:
    //  1. Tu choi URL khong phai https:// va version <= FIRMWARE_VERSION (anti-downgrade)
    //  2. Tai stream qua HTTPS (xac thuc ROOT_CA_BUNDLE) vao phan vung OTA du phong, tinh SHA-256 tung khoi
    //  3. Doi chieu SHA-256 + xac minh chu ky ECDSA P-256 bang OTA_SIGNING_PUBKEY_PEM
    //  4. Chi khi CA HAI dat -> esp_ota_end() + esp_ota_set_boot_partition() + esp_restart()
    //     Neu sai chu ky/hash -> esp_ota_abort() huy bo ngay ban tai do!
    static bool performSignedOta(const SignedOtaRequest &req);

private:
    static bool parseSemver(const String &ver, int &major, int &minor, int &patch, String &preRelease);
    static bool hexToBytes(const String &hex, uint8_t *out, size_t expectedLen);
};
