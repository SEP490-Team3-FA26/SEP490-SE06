#include "PkiEnrollmentService.h"
#include "RootCA.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <sys/time.h>
#include <lwip/sockets.h>
#include <esp_system.h>
#include <cJSON.h>
#include <mbedtls/pk.h>
#include <mbedtls/ecp.h>
#include <mbedtls/x509_csr.h>
#include <mbedtls/x509_crt.h>
#include <mbedtls/oid.h>
#include <mbedtls/sha256.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/error.h>
#include <mbedtls/net_sockets.h>
#include <mbedtls/ssl.h>

PkiEnrollmentService::PkiEnrollmentService()
    : ramClientKeyPem(""),
      ramCsrPem(""),
      spkiFingerprint(""),
      requestSubmitted(false) {}

PkiEnrollmentService::~PkiEnrollmentService() {
    this->clearRamSecrets();
}

void PkiEnrollmentService::clearRamSecrets() {
    // Dung mbedtls_platform_zeroize de chong compiler Dead Store Elimination khi xoa Private Key tren Heap
    if (this->ramClientKeyPem.length() > 0) {
        mbedtls_platform_zeroize(
            const_cast<char *>(this->ramClientKeyPem.c_str()),
            this->ramClientKeyPem.length()
        );
    }
    this->ramClientKeyPem = "";
    this->ramCsrPem = "";
    this->spkiFingerprint = "";
    this->requestSubmitted = false;
}

int PkiEnrollmentService::espHwRng(void *ctx, unsigned char *buf, size_t len) {
    (void)ctx;
    if (buf == nullptr || len == 0) return 0;
    esp_fill_random(buf, len);
    return 0;
}

int64_t PkiEnrollmentService::daysFromCivil(int y, unsigned m, unsigned d) {
    y -= (m <= 2);
    const int era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = static_cast<unsigned>(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return static_cast<int64_t>(era) * 146097 + static_cast<int64_t>(doe) - 719468;
}

time_t PkiEnrollmentService::parseHttpDateHeader(const String &dateStr) {
    char wkday[12] = {0};
    char monStr[8] = {0};
    int day = 0, year = 0, hour = 0, minute = 0, sec = 0;
    if (sscanf(dateStr.c_str(), "%11[^,], %d %3s %d %d:%d:%d",
               wkday, &day, monStr, &year, &hour, &minute, &sec) != 7) {
        return 0;
    }
    static const char *MONTHS[12] = {
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
    };
    unsigned month = 0;
    for (unsigned i = 0; i < 12; i++) {
        if (strncasecmp(monStr, MONTHS[i], 3) == 0) {
            month = i + 1;
            break;
        }
    }
    if (month == 0 || day < 1 || day > 31 || year < 2024 ||
        hour < 0 || hour > 23 || minute < 0 || minute > 59 || sec < 0 || sec > 60) {
        return 0;
    }
    int64_t epoch = daysFromCivil(year, month, static_cast<unsigned>(day)) * 86400LL
                    + static_cast<int64_t>(hour) * 3600LL
                    + static_cast<int64_t>(minute) * 60LL
                    + static_cast<int64_t>(sec);
    return static_cast<time_t>(epoch);
}

bool PkiEnrollmentService::parseHttpsUrl(const String &url, String &host, uint16_t &port, String &path) {
    if (!url.startsWith("https://")) {
        return false;
    }
    String rest = url.substring(8);
    int slashIdx = rest.indexOf('/');
    String hostPort = (slashIdx >= 0) ? rest.substring(0, slashIdx) : rest;
    path = (slashIdx >= 0) ? rest.substring(slashIdx) : "/";

    port = 443;
    int colonIdx = hostPort.indexOf(':');
    if (colonIdx >= 0) {
        host = hostPort.substring(0, colonIdx);
        port = static_cast<uint16_t>(hostPort.substring(colonIdx + 1).toInt());
    } else {
        host = hostPort;
    }
    return host.length() > 0 && port > 0;
}

time_t PkiEnrollmentService::getCompileTimeEpoch() {
    static const char *MONTHS[12] = {
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
    };
    char monStr[8] = {0};
    int day = 1, year = 2026;
    int hour = 0, minute = 0, sec = 0;
    if (sscanf(__DATE__, "%3s %d %d", monStr, &day, &year) != 3) {
        return 1767225600; // 2026-01-01 fallback
    }
    sscanf(__TIME__, "%d:%d:%d", &hour, &minute, &sec);
    unsigned month = 1;
    for (unsigned i = 0; i < 12; i++) {
        if (strncasecmp(monStr, MONTHS[i], 3) == 0) {
            month = i + 1;
            break;
        }
    }
    if (year < 2026) return 1767225600;
    int64_t epoch = daysFromCivil(year, month, static_cast<unsigned>(day)) * 86400LL
                    + static_cast<int64_t>(hour) * 3600LL
                    + static_cast<int64_t>(minute) * 60LL
                    + static_cast<int64_t>(sec);
    return (epoch >= 1767225600LL) ? static_cast<time_t>(epoch) : 1767225600;
}

static int verifyCertIgnoreFutureOnly(void *data, mbedtls_x509_crt *crt, int depth, uint32_t *flags) {
    (void)data;
    (void)crt;
    (void)depth;
    if (flags != nullptr) {
        // Chi bo qua co BADCERT_FUTURE trong buoc bootstrap RTC khi mach tat nguon > 90 ngay
        // (dong ho chip cham hon cert Cloudflare moi xoay); TUYET DOI KHONG bo qua BADCERT_EXPIRED,
        // NOT_TRUSTED hay CN_MISMATCH de chong MITM dung chung chi het han gia mao gio!
        *flags &= ~MBEDTLS_X509_BADCERT_FUTURE;
    }
    return 0;
}

time_t PkiEnrollmentService::fetchDateViaMbedTlsTimeBootstrap(const String &host, uint16_t port, const String &path) {
    mbedtls_net_context serverFd;
    mbedtls_ssl_context ssl;
    mbedtls_ssl_config conf;
    mbedtls_x509_crt cacert;

    mbedtls_net_init(&serverFd);
    mbedtls_ssl_init(&ssl);
    mbedtls_ssl_config_init(&conf);
    mbedtls_x509_crt_init(&cacert);

    time_t parsedEpoch = 0;
    char portStr[8];
    snprintf(portStr, sizeof(portStr), "%u", static_cast<unsigned int>(port));

    do {
        int ret = mbedtls_x509_crt_parse(
            &cacert,
            reinterpret_cast<const unsigned char *>(ROOT_CA_BUNDLE),
            strlen(ROOT_CA_BUNDLE) + 1
        );
        if (ret < 0) {
            Serial.printf("[RTC-HTTPS] LOI parse ROOT_CA_BUNDLE (-0x%04X)\n", (unsigned int)(-ret));
            break;
        }

        ret = mbedtls_net_connect(&serverFd, host.c_str(), portStr, MBEDTLS_NET_PROTO_TCP);
        if (ret != 0) {
            Serial.printf("[RTC-HTTPS] Fallback connect TCP that bai (-0x%04X)\n", (unsigned int)(-ret));
            break;
        }
        struct timeval sockTimeout = { .tv_sec = 5, .tv_usec = 0 };
        setsockopt(serverFd.fd, SOL_SOCKET, SO_RCVTIMEO, &sockTimeout, sizeof(sockTimeout));
        setsockopt(serverFd.fd, SOL_SOCKET, SO_SNDTIMEO, &sockTimeout, sizeof(sockTimeout));

        ret = mbedtls_ssl_config_defaults(&conf, MBEDTLS_SSL_IS_CLIENT,
                                          MBEDTLS_SSL_TRANSPORT_STREAM,
                                          MBEDTLS_SSL_PRESET_DEFAULT);
        if (ret != 0) break;

        mbedtls_ssl_conf_min_version(&conf, MBEDTLS_SSL_MAJOR_VERSION_3, MBEDTLS_SSL_MINOR_VERSION_3);
        mbedtls_ssl_conf_authmode(&conf, MBEDTLS_SSL_VERIFY_REQUIRED);
        mbedtls_ssl_conf_ca_chain(&conf, &cacert, nullptr);
        mbedtls_ssl_conf_verify(&conf, verifyCertIgnoreFutureOnly, nullptr);
        mbedtls_ssl_conf_rng(&conf, PkiEnrollmentService::espHwRng, nullptr);
        mbedtls_ssl_conf_read_timeout(&conf, 5000);

        ret = mbedtls_ssl_setup(&ssl, &conf);
        if (ret != 0) break;

        ret = mbedtls_ssl_set_hostname(&ssl, host.c_str());
        if (ret != 0) break;

        mbedtls_ssl_set_bio(&ssl, &serverFd, mbedtls_net_send, mbedtls_net_recv, mbedtls_net_recv_timeout);

        while ((ret = mbedtls_ssl_handshake(&ssl)) != 0) {
            if (ret != MBEDTLS_ERR_SSL_WANT_READ && ret != MBEDTLS_ERR_SSL_WANT_WRITE) {
                Serial.printf("[RTC-HTTPS] Fallback TLS handshake that bai (-0x%04X)\n", (unsigned int)(-ret));
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(5));
        }
        if (ret != 0) break;

        uint32_t verifyFlags = mbedtls_ssl_get_verify_result(&ssl);
        if (verifyFlags != 0) {
            Serial.printf("[RTC-HTTPS] Fallback TU CHOI: verifyFlags=0x%x (Root CA / CN khong hop le!)\n",
                          (unsigned int)verifyFlags);
            break;
        }

        String hostHeader = (port == 443) ? host : (host + ":" + String(port));
        char reqBuf[256];
        int reqLen = snprintf(
            reqBuf, sizeof(reqBuf),
            "HEAD %s HTTP/1.1\r\nHost: %s\r\nUser-Agent: ESP32-S3-ZeroTrust/%s\r\nConnection: close\r\n\r\n",
            path.c_str(), hostHeader.c_str(), FIRMWARE_VERSION
        );
        if (reqLen <= 0 || reqLen >= static_cast<int>(sizeof(reqBuf))) break;

        size_t sent = 0;
        while (sent < static_cast<size_t>(reqLen)) {
            ret = mbedtls_ssl_write(&ssl, reinterpret_cast<const unsigned char *>(reqBuf) + sent,
                                    static_cast<size_t>(reqLen) - sent);
            if (ret > 0) {
                sent += static_cast<size_t>(ret);
            } else if (ret != MBEDTLS_ERR_SSL_WANT_WRITE && ret != MBEDTLS_ERR_SSL_WANT_READ) {
                break;
            }
        }
        if (sent < static_cast<size_t>(reqLen)) break;

        char respBuf[2048];
        size_t totalRead = 0;
        while (totalRead < sizeof(respBuf) - 1) {
            ret = mbedtls_ssl_read(&ssl, reinterpret_cast<unsigned char *>(respBuf) + totalRead,
                                   sizeof(respBuf) - 1 - totalRead);
            if (ret > 0) {
                totalRead += static_cast<size_t>(ret);
                respBuf[totalRead] = '\0';
                if (strstr(respBuf, "\r\n\r\n") != nullptr) break;
            } else if (ret == MBEDTLS_ERR_SSL_WANT_READ || ret == MBEDTLS_ERR_SSL_WANT_WRITE) {
                vTaskDelay(pdMS_TO_TICKS(5));
            } else {
                break;
            }
        }
        respBuf[totalRead] = '\0';

        if (totalRead > 0) {
            String respStr(respBuf);
            int lineStart = 0;
            bool statusChecked = false;
            bool statusOk = false;
            while (lineStart < static_cast<int>(respStr.length())) {
                int lineEnd = respStr.indexOf('\n', lineStart);
                String line = (lineEnd >= 0) ? respStr.substring(lineStart, lineEnd) : respStr.substring(lineStart);
                line.trim();
                if (line.length() == 0) break;
                if (!statusChecked) {
                    statusChecked = true;
                    if (line.startsWith("HTTP/1.") && line.indexOf(" 200") > 0) {
                        statusOk = true;
                    } else {
                        break;
                    }
                } else {
                    String lower = line;
                    lower.toLowerCase();
                    if (lower.startsWith("date:")) {
                        String dateVal = line.substring(5);
                        dateVal.trim();
                        parsedEpoch = parseHttpDateHeader(dateVal);
                        break;
                    }
                }
                if (lineEnd < 0) break;
                lineStart = lineEnd + 1;
            }
            if (!statusOk) parsedEpoch = 0;
        }
        mbedtls_ssl_close_notify(&ssl);
    } while (false);

    mbedtls_x509_crt_free(&cacert);
    mbedtls_ssl_free(&ssl);
    mbedtls_ssl_config_free(&conf);
    mbedtls_net_free(&serverFd);
    return parsedEpoch;
}

bool PkiEnrollmentService::syncTimeViaHttpsDate(const char *healthUrl, bool enforceMonotonic) {
    if (WiFi.status() != WL_CONNECTED || healthUrl == nullptr) {
        return false;
    }

    String host, path;
    uint16_t port = 443;
    if (!parseHttpsUrl(String(healthUrl), host, port, path)) {
        Serial.println("[RTC-HTTPS] LOI: URL dong bo gio bat buoc phai la https://!");
        return false;
    }

    static constexpr time_t MIN_VALID_RTC_EPOCH = 1735689600; // 2025-01-01T00:00:00Z
    time_t parsedEpoch = 0;
    bool httpStatusOk = false;

    // Neu RTC da co moc gio hop le (>= 2025), dung strict TLS truoc;
    // neu RTC chua tung sync (< 2025, lan boot dau tien), chay thang bootstrap TLS (xac thuc du Root CA + CN/SAN, bo qua BADCERT_FUTURE)
    if (time(nullptr) >= MIN_VALID_RTC_EPOCH) {
        WiFiClientSecure client;
        client.setCACert(ROOT_CA_BUNDLE);
        client.setTimeout(5);

        if (client.connect(host.c_str(), port, 5000)) {
            String hostHeader = (port == 443) ? host : (host + ":" + String(port));
            client.printf(
                "HEAD %s HTTP/1.1\r\n"
                "Host: %s\r\n"
                "User-Agent: ESP32-S3-ZeroTrust/%s\r\n"
                "Connection: close\r\n\r\n",
                path.c_str(), hostHeader.c_str(), FIRMWARE_VERSION
            );

            uint32_t waitStart = millis();
            while (!client.available() && client.connected() && (millis() - waitStart < 4000)) {
                vTaskDelay(pdMS_TO_TICKS(10));
            }

            bool statusLineChecked = false;
            uint32_t readDeadline = millis() + 4000;
            while ((client.connected() || client.available()) && millis() < readDeadline) {
                if (!client.available()) {
                    vTaskDelay(pdMS_TO_TICKS(5));
                    continue;
                }
                String line = client.readStringUntil('\n');
                line.trim();
                if (line.length() == 0) break;
                if (!statusLineChecked) {
                    statusLineChecked = true;
                    // Bat buoc HTTP/1.x 200 OK truoc khi tin tuong header Date (tranh trang loi/proxy 5xx)
                    if (line.startsWith("HTTP/1.") && line.indexOf(" 200") > 0) {
                        httpStatusOk = true;
                    } else {
                        Serial.printf("[RTC-HTTPS] Tu choi dong bo gio: trang thai HTTP khong hop le (%s)\n", line.c_str());
                        break;
                    }
                    continue;
                }
                String lower = line;
                lower.toLowerCase();
                if (lower.startsWith("date:")) {
                    String dateVal = line.substring(5);
                    dateVal.trim();
                    parsedEpoch = parseHttpDateHeader(dateVal);
                    break;
                }
            }
            client.stop();
        }
    }

    if (!httpStatusOk || parsedEpoch < MIN_VALID_RTC_EPOCH) {
        // Bootstrap an toan cho lan khoi dong dau hoac mach tat nguon > 90 ngay va Cloudflare xoay cert:
        // van xac thuc du chu ky Root CA + CN/SAN + het han (KHONG bo qua BADCERT_EXPIRED),
        // chi bo qua co BADCERT_FUTURE cho rieng buoc HEAD /health
        Serial.printf("[RTC-HTTPS] Bootstrap RTC qua TLS toi %s:%u (xac thuc Root CA + CN)...\n",
                      host.c_str(), port);
        parsedEpoch = fetchDateViaMbedTlsTimeBootstrap(host, port, path);
        httpStatusOk = (parsedEpoch >= MIN_VALID_RTC_EPOCH);
    }

    time_t minFloor = getCompileTimeEpoch();
    if (httpStatusOk && parsedEpoch >= MIN_VALID_RTC_EPOCH) {
        if (parsedEpoch + 86400 < minFloor) {
#ifdef FW_ENV_PROD_HARDENED
            Serial.printf("[RTC-HTTPS] CANH BAO: Tu choi moc gio cu hon thoi diem build (%lld < %lld)!\n",
                          (long long)parsedEpoch, (long long)minFloor);
            return false;
#else
            // O moi truong dev, neu dong ho may build bi dat sai ve tuong lai, van tin tuong header Date
            // da xac thuc TLS Root CA cua Cloudflare de tranh ket dong bo RTC vinh vien.
            Serial.printf("[RTC-HTTPS] LUU Y: Dong ho may build (%lld) nhanh hon gio server TLS (%lld) -> Dung gio server TLS.\n",
                          (long long)minFloor, (long long)parsedEpoch);
#endif
        }
        time_t curEpoch = time(nullptr);
        if (enforceMonotonic && curEpoch >= MIN_VALID_RTC_EPOCH && parsedEpoch + 300 < curEpoch) {
            Serial.printf("[RTC-HTTPS] CANH BAO: Tu choi giat lui dong ho (%lld < %lld)!\n",
                          (long long)parsedEpoch, (long long)curEpoch);
            return false;
        }
        struct timeval tv;
        tv.tv_sec = parsedEpoch;
        tv.tv_usec = 0;
        settimeofday(&tv, nullptr);
        Serial.printf("[RTC-HTTPS] Dong bo RTC thanh cong qua TLS HEAD /health (Epoch: %lld)\n",
                      (long long)parsedEpoch);
        return true;
    }

    Serial.println("[RTC-HTTPS] Khong doc duoc header Date hop le tu /health!");
    return false;
}

bool PkiEnrollmentService::generateKeypairAndCsr(const String &deviceId) {
    this->clearRamSecrets();

    Serial.println("[PKI] Dang sinh cap khoa ECDSA P-256 truc tiep tren chip (Hardware TRNG)...");

    mbedtls_pk_context pk;
    mbedtls_x509write_csr csr;
    mbedtls_pk_init(&pk);
    mbedtls_x509write_csr_init(&csr);

    bool ok = false;
    unsigned char keyPemBuf[1024];
    unsigned char pubDerBuf[256];
    unsigned char csrPemBuf[2048];
    memset(keyPemBuf, 0, sizeof(keyPemBuf));
    memset(pubDerBuf, 0, sizeof(pubDerBuf));
    memset(csrPemBuf, 0, sizeof(csrPemBuf));

    do {
        int ret = mbedtls_pk_setup(&pk, mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY));
        if (ret != 0) {
            Serial.printf("[PKI] LOI mbedtls_pk_setup: -0x%04X\n", (unsigned int)(-ret));
            break;
        }

        ret = mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, mbedtls_pk_ec(pk),
                                  PkiEnrollmentService::espHwRng, nullptr);
        if (ret != 0) {
            Serial.printf("[PKI] LOI mbedtls_ecp_gen_key(SECP256R1): -0x%04X\n", (unsigned int)(-ret));
            break;
        }

        // 1. Xuat Private Key PEM vao RAM (tuyet doi khong bao gio gui ra ngoai!)
        ret = mbedtls_pk_write_key_pem(&pk, keyPemBuf, sizeof(keyPemBuf));
        if (ret != 0) {
            Serial.printf("[PKI] LOI mbedtls_pk_write_key_pem: -0x%04X\n", (unsigned int)(-ret));
            break;
        }

        // 2. Xuat SubjectPublicKeyInfo (SPKI) DER -> tinh SHA-256 -> Fingerprint XXXX-XXXX-XXXX-XXXX
        // Luu y: mbedtls_pk_write_pubkey_der ghi du lieu o CUOI buffer!
        int derLen = mbedtls_pk_write_pubkey_der(&pk, pubDerBuf, sizeof(pubDerBuf));
        if (derLen <= 0) {
            Serial.printf("[PKI] LOI mbedtls_pk_write_pubkey_der: -0x%04X\n", (unsigned int)(-derLen));
            break;
        }
        const unsigned char *spkiDer = pubDerBuf + sizeof(pubDerBuf) - static_cast<size_t>(derLen);

        unsigned char hash[32];
        mbedtls_sha256_context shaCtx;
        mbedtls_sha256_init(&shaCtx);
        mbedtls_sha256_starts_ret(&shaCtx, 0);
        mbedtls_sha256_update_ret(&shaCtx, spkiDer, static_cast<size_t>(derLen));
        mbedtls_sha256_finish_ret(&shaCtx, hash);
        mbedtls_sha256_free(&shaCtx);

        char fpBuf[24];
        snprintf(fpBuf, sizeof(fpBuf), "%02X%02X-%02X%02X-%02X%02X-%02X%02X",
                 hash[0], hash[1], hash[2], hash[3],
                 hash[4], hash[5], hash[6], hash[7]);

        // 3. Tao PKCS#10 X.509 CSR PEM (CN=<deviceId>) ky bang SHA-256 + ECDSA
        mbedtls_x509write_csr_set_md_alg(&csr, MBEDTLS_MD_SHA256);
        mbedtls_x509write_csr_set_key(&csr, &pk);

        String subject = "CN=" + deviceId;
        ret = mbedtls_x509write_csr_set_subject_name(&csr, subject.c_str());
        if (ret != 0) {
            Serial.printf("[PKI] LOI mbedtls_x509write_csr_set_subject_name: -0x%04X\n", (unsigned int)(-ret));
            break;
        }

        ret = mbedtls_x509write_csr_pem(&csr, csrPemBuf, sizeof(csrPemBuf),
                                        PkiEnrollmentService::espHwRng, nullptr);
        if (ret != 0) {
            Serial.printf("[PKI] LOI mbedtls_x509write_csr_pem: -0x%04X\n", (unsigned int)(-ret));
            break;
        }

        this->ramClientKeyPem = String(reinterpret_cast<const char *>(keyPemBuf));
        this->ramCsrPem = String(reinterpret_cast<const char *>(csrPemBuf));
        this->spkiFingerprint = String(fpBuf);
        ok = true;
    } while (false);

    // Xoa sach buffer tam tren stack bang mbedtls_platform_zeroize (khong bi compiler toi uu bo qua)
    mbedtls_platform_zeroize(keyPemBuf, sizeof(keyPemBuf));
    mbedtls_platform_zeroize(pubDerBuf, sizeof(pubDerBuf));
    mbedtls_platform_zeroize(csrPemBuf, sizeof(csrPemBuf));
    mbedtls_x509write_csr_free(&csr);
    mbedtls_pk_free(&pk);

    if (ok) {
        this->printFingerprintBanner(deviceId);
    }
    return ok;
}

void PkiEnrollmentService::printFingerprintBanner(const String &deviceId) const {
    Serial.println("==================================================================");
    Serial.println("[PKI-ENROLL] DA SINH KHOA ECDSA P-256 & X.509 CSR TREN CHIP");
    Serial.printf("[PKI-ENROLL] Device ID   : %s\n", deviceId.c_str());
    Serial.printf("[PKI-ENROLL] Fingerprint : %s\n", this->spkiFingerprint.c_str());
    Serial.println("[PKI-ENROLL] Admin IT doi chieu ma Fingerprint tren trang quan tri");
    Serial.println("[PKI-ENROLL] va bam 'Duyet & Cap Cert X.509' de kich hoat thiet bi.");
    Serial.println("==================================================================");
}

bool PkiEnrollmentService::submitEnrollmentRequest(const String &deviceId) {
    if (!this->hasKeypair() || WiFi.status() != WL_CONNECTED) {
        return false;
    }

    String url = String(ENROLL_BASE_URL) + "/enroll/request";
    if (!StorageManager::isAllowedHttpsUrl(url)) {
        return false;
    }

    cJSON *root = cJSON_CreateObject();
    if (!root) return false;
    cJSON_AddStringToObject(root, "deviceId", deviceId.c_str());
    cJSON_AddStringToObject(root, "csrPem", this->ramCsrPem.c_str());
    cJSON_AddStringToObject(root, "fwVersion", FIRMWARE_VERSION);
    char *bodyStr = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!bodyStr) return false;

    WiFiClientSecure client;
    client.setCACert(ROOT_CA_BUNDLE);
    HTTPClient http;
    http.setTimeout(10000);

    bool submitted = false;
    if (http.begin(client, url)) {
        http.addHeader("Content-Type", "application/json");
        http.addHeader("User-Agent", String("ESP32-S3-ZeroTrust/") + FIRMWARE_VERSION);

        int code = http.POST(reinterpret_cast<uint8_t *>(bodyStr), strlen(bodyStr));
        String resp = http.getString();
        http.end();

        if (code == 200 || code == 201) {
            cJSON *json = cJSON_Parse(resp.c_str());
            if (json) {
                const cJSON *st = cJSON_GetObjectItemCaseSensitive(json, "status");
                const cJSON *srvFp = cJSON_GetObjectItemCaseSensitive(json, "fingerprint");
                if (cJSON_IsString(st) && strcmp(st->valuestring, "PENDING_APPROVAL") == 0) {
                    if (cJSON_IsString(srvFp) &&
                        strcasecmp(srvFp->valuestring, this->spkiFingerprint.c_str()) != 0) {
                        Serial.printf("[PKI-ENROLL] CANH BAO: Server fingerprint (%s) khac local (%s)!\n",
                                      srvFp->valuestring, this->spkiFingerprint.c_str());
                    } else {
                        Serial.printf("[PKI-ENROLL] Da gui CSR thanh cong! Trang thai: PENDING_APPROVAL (FP: %s)\n",
                                      this->spkiFingerprint.c_str());
                        this->requestSubmitted = true;
                        submitted = true;
                    }
                }
                cJSON_Delete(json);
            }
        } else {
            Serial.printf("[PKI-ENROLL] POST /enroll/request that bai (HTTP %d): %s\n",
                          code, resp.c_str());
        }
    } else {
        Serial.println("[PKI-ENROLL] LOI: Khong the mo ket noi HTTPS toi /enroll/request!");
    }

    cJSON_free(bodyStr);
    return submitted;
}

EnrollPollStatus PkiEnrollmentService::pollEnrollmentStatus(const String &deviceId, EnrollmentBundle &outBundle) {
    if (!this->hasKeypair() || WiFi.status() != WL_CONNECTED) {
        return ENROLL_POLL_ERROR;
    }

    String url = String(ENROLL_BASE_URL) + "/enroll/status?deviceId=" + deviceId +
                 "&fingerprint=" + this->spkiFingerprint;
    if (!StorageManager::isAllowedHttpsUrl(url)) {
        return ENROLL_POLL_ERROR;
    }

    WiFiClientSecure client;
    client.setCACert(ROOT_CA_BUNDLE);
    HTTPClient http;
    http.setTimeout(10000);

    if (!http.begin(client, url)) {
        return ENROLL_POLL_ERROR;
    }
    http.addHeader("User-Agent", String("ESP32-S3-ZeroTrust/") + FIRMWARE_VERSION);

    int code = http.GET();
    String resp = http.getString();
    http.end();

    if (code != 200) {
        Serial.printf("[PKI-ENROLL] Poll /enroll/status tra ve HTTP %d\n", code);
        return ENROLL_POLL_ERROR;
    }

    cJSON *json = cJSON_Parse(resp.c_str());
    if (!json) {
        Serial.println("[PKI-ENROLL] LOI: Phan hoi JSON /enroll/status khong hop le!");
        return ENROLL_POLL_ERROR;
    }

    EnrollPollStatus result = ENROLL_POLL_ERROR;
    const cJSON *st = cJSON_GetObjectItemCaseSensitive(json, "status");
    if (cJSON_IsString(st)) {
        if (strcmp(st->valuestring, "PENDING_APPROVAL") == 0) {
            result = ENROLL_POLL_PENDING;
        } else if (strcmp(st->valuestring, "REJECTED") == 0) {
            Serial.println("[PKI-ENROLL] Yeu cau dang ky bi tu choi hoac cua so het han (REJECTED).");
            result = ENROLL_POLL_REJECTED;
        } else if (strcmp(st->valuestring, "ACTIVE") == 0) {
            const cJSON *certPem = cJSON_GetObjectItemCaseSensitive(json, "certPem");
            const cJSON *caCertPem = cJSON_GetObjectItemCaseSensitive(json, "caCertPem");
            const cJSON *mqttUri = cJSON_GetObjectItemCaseSensitive(json, "mqttUri");
            const cJSON *cfg = cJSON_GetObjectItemCaseSensitive(json, "config");

            if (cJSON_IsString(certPem) && cJSON_IsString(caCertPem)) {
                String certStr = String(certPem->valuestring);
                String caStr = String(caCertPem->valuestring);
                String uriStr = (cJSON_IsString(mqttUri) && strlen(mqttUri->valuestring) > 0)
                                    ? String(mqttUri->valuestring)
                                    : String(DEFAULT_MQTT_URI);

                if (certStr.indexOf("BEGIN CERTIFICATE") >= 0 &&
                    caStr.indexOf("BEGIN CERTIFICATE") >= 0 &&
                    StorageManager::isAllowedMqttsUrl(uriStr)) {
                    // Xac minh mat ma hoc chung chi X.509 & chuoi tin cay Internal CA tra ve:
                    // 1. Parse ca certPem va caCertPem bang mbedTLS
                    // 2. Xac thuc chuoi ky mbedtls_x509_crt_verify(clientCert, internalCA)
                    // 3. SPKI Fingerprint cua cert KHOP TUYET DOI voi cap khoa ECDSA sinh tren chip
                    // 4. Common Name (CN) trong Subject KHOP TUYET DOI voi deviceId
                    bool certVerified = false;
                    mbedtls_x509_crt parsedCrt;
                    mbedtls_x509_crt parsedCa;
                    mbedtls_x509_crt_init(&parsedCrt);
                    mbedtls_x509_crt_init(&parsedCa);
                    int parseRet = mbedtls_x509_crt_parse(
                        &parsedCrt,
                        reinterpret_cast<const unsigned char *>(certStr.c_str()),
                        certStr.length() + 1
                    );
                    int parseCaRet = mbedtls_x509_crt_parse(
                        &parsedCa,
                        reinterpret_cast<const unsigned char *>(caStr.c_str()),
                        caStr.length() + 1
                    );
                    if (parseRet == 0 && parseCaRet == 0) {
                        uint32_t verifyFlags = 0;
                        int chainRet = mbedtls_x509_crt_verify(
                            &parsedCrt, &parsedCa, nullptr, nullptr, &verifyFlags, nullptr, nullptr
                        );
                        if (chainRet != 0) {
                            Serial.printf("[PKI-ENROLL] TU CHOI: Client cert KHONG duoc ky hop le boi Internal CA (ret=-0x%04X, flags=0x%x)!\n",
                                          (unsigned int)(-chainRet), (unsigned int)verifyFlags);
                        } else {
                            unsigned char crtPubDer[256];
                            int crtDerLen = mbedtls_pk_write_pubkey_der(&parsedCrt.pk, crtPubDer, sizeof(crtPubDer));
                            if (crtDerLen > 0) {
                                const unsigned char *crtSpki = crtPubDer + sizeof(crtPubDer) - static_cast<size_t>(crtDerLen);
                                unsigned char crtHash[32];
                                mbedtls_sha256_context shaCtx;
                                mbedtls_sha256_init(&shaCtx);
                                mbedtls_sha256_starts_ret(&shaCtx, 0);
                                mbedtls_sha256_update_ret(&shaCtx, crtSpki, static_cast<size_t>(crtDerLen));
                                mbedtls_sha256_finish_ret(&shaCtx, crtHash);
                                mbedtls_sha256_free(&shaCtx);

                                char crtFp[24];
                                snprintf(crtFp, sizeof(crtFp), "%02X%02X-%02X%02X-%02X%02X-%02X%02X",
                                         crtHash[0], crtHash[1], crtHash[2], crtHash[3],
                                         crtHash[4], crtHash[5], crtHash[6], crtHash[7]);

                                bool fpMatched = (strcasecmp(crtFp, this->spkiFingerprint.c_str()) == 0);
                                bool cnMatched = false;
                                for (const mbedtls_x509_name *name = &parsedCrt.subject; name != nullptr; name = name->next) {
                                    if (MBEDTLS_OID_CMP(MBEDTLS_OID_AT_CN, &name->oid) == 0) {
                                        if (name->val.len == deviceId.length() &&
                                            memcmp(name->val.p, deviceId.c_str(), name->val.len) == 0) {
                                            cnMatched = true;
                                            break;
                                        }
                                    }
                                }
                                certVerified = fpMatched && cnMatched;
                                if (!certVerified) {
                                    Serial.printf("[PKI-ENROLL] TU CHOI: Cert tra ve khong khop key/CN tren chip (fpOk=%d, cnOk=%d)!\n",
                                                  fpMatched ? 1 : 0, cnMatched ? 1 : 0);
                                }
                            }
                            mbedtls_platform_zeroize(crtPubDer, sizeof(crtPubDer));
                        }
                    } else {
                        Serial.printf("[PKI-ENROLL] TU CHOI: Khong parse duoc X.509 certPem/caCertPem (-0x%04X / -0x%04X)!\n",
                                      (unsigned int)(-parseRet), (unsigned int)(-parseCaRet));
                    }
                    mbedtls_x509_crt_free(&parsedCa);
                    mbedtls_x509_crt_free(&parsedCrt);

                    if (!certVerified) {
                        cJSON_Delete(json);
                        return ENROLL_POLL_ERROR;
                    }

                    outBundle.deviceId = deviceId;
                    outBundle.clientKeyPem = this->ramClientKeyPem;
                    outBundle.clientCertPem = certStr;
                    outBundle.caCertPem = caStr;
                    outBundle.mqttUri = uriStr;
                    outBundle.hasConfig = false;

                    if (cJSON_IsObject(cfg)) {
                        const cJSON *v = cJSON_GetObjectItemCaseSensitive(cfg, "v");
                        const cJSON *tMin = cJSON_GetObjectItemCaseSensitive(cfg, "tempMin");
                        const cJSON *tMax = cJSON_GetObjectItemCaseSensitive(cfg, "tempMax");
                        const cJSON *hMax = cJSON_GetObjectItemCaseSensitive(cfg, "humMax");
                        const cJSON *fire = cJSON_GetObjectItemCaseSensitive(cfg, "fireThreshold");
                        if (cJSON_IsNumber(v)) outBundle.config.configVersion = static_cast<uint32_t>(v->valuedouble);
                        if (cJSON_IsNumber(tMin)) outBundle.config.tempMin = static_cast<float>(tMin->valuedouble);
                        if (cJSON_IsNumber(tMax)) outBundle.config.tempMax = static_cast<float>(tMax->valuedouble);
                        if (cJSON_IsNumber(hMax)) outBundle.config.humMax = static_cast<float>(hMax->valuedouble);
                        if (cJSON_IsNumber(fire)) outBundle.config.fireThreshold = static_cast<float>(fire->valuedouble);
                        outBundle.hasConfig = true;
                    }

                    Serial.printf("[PKI-ENROLL] DA DUOC ADMIN DUYET! Nhan Cert X.509 + Root CA (MQTT: %s)\n",
                                  outBundle.mqttUri.c_str());
                    result = ENROLL_POLL_APPROVED;
                } else {
                    Serial.println("[PKI-ENROLL] LOI: Chung chi X.509 hoac mqttUri khong hop le!");
                    result = ENROLL_POLL_ERROR;
                }
            } else {
                Serial.println("[PKI-ENROLL] LOI: Thieu certPem hoac caCertPem trong phan hoi ACTIVE!");
                result = ENROLL_POLL_ERROR;
            }
        }
    }

    cJSON_Delete(json);
    return result;
}

bool PkiEnrollmentService::hasKeypair() const {
    return this->ramClientKeyPem.length() > 100 &&
           this->ramCsrPem.length() > 100 &&
           this->spkiFingerprint.length() == 19;
}

bool PkiEnrollmentService::isRequestSubmitted() const {
    return this->requestSubmitted;
}

String PkiEnrollmentService::getFingerprint() const {
    return this->spkiFingerprint;
}
