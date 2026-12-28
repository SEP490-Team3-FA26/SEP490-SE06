#pragma once
#include <Arduino.h>
#include "Config.h"
#include "StorageManager.h"

enum EnrollPollStatus {
    ENROLL_POLL_PENDING = 0,
    ENROLL_POLL_APPROVED,
    ENROLL_POLL_REJECTED,
    ENROLL_POLL_ERROR
};

class PkiEnrollmentService {
public:
    PkiEnrollmentService();
    ~PkiEnrollmentService();

    // Moc thoi gian compile (__DATE__/__TIME__) lam san RTC tranh loi BADCERT_FUTURE voi cert 90 ngay
    static time_t getCompileTimeEpoch();

    // Dong bo RTC duy nhat qua HTTPS HEAD /health Date header (xac thuc Root CA, KHONG dung NTP UDP!)
    // enforceMonotonic=true khi da sync truoc do de chan giat lui dong ho; false o lan sync dau sau boot
    static bool syncTimeViaHttpsDate(const char *healthUrl = TIME_SYNC_URL, bool enforceMonotonic = false);

    // Sinh cap khoa ECDSA P-256 truc tiep tren chip (TRNG) + CSR PKCS#10 (CN=<deviceId>) + SPKI Fingerprint
    // Private key chi giu trong RAM (KHONG bao gio roi khoi chip, KHONG luu NVS truoc khi mTLS verify OK)
    bool generateKeypairAndCsr(const String &deviceId);

    // Gui CSR len Backend: POST https://abcpharmacy.store/api/sensor/enroll/request
    bool submitEnrollmentRequest(const String &deviceId);

    // Kiem tra trang thai duyet cua Admin IT: GET /enroll/status?deviceId=...&fingerprint=...
    EnrollPollStatus pollEnrollmentStatus(const String &deviceId, EnrollmentBundle &outBundle);

    // Xoa sach private key va trang thai tam trong RAM
    void clearRamSecrets();

    bool hasKeypair() const;
    bool isRequestSubmitted() const;
    String getFingerprint() const;
    void printFingerprintBanner(const String &deviceId) const;

private:
    String ramClientKeyPem;
    String ramCsrPem;
    String spkiFingerprint;
    bool requestSubmitted;

    static int espHwRng(void *ctx, unsigned char *buf, size_t len);
    static int64_t daysFromCivil(int y, unsigned m, unsigned d);
    static time_t parseHttpDateHeader(const String &dateStr);
    static bool parseHttpsUrl(const String &url, String &host, uint16_t &port, String &path);
    static time_t fetchDateViaMbedTlsTimeBootstrap(const String &host, uint16_t port, const String &path);
};
