# Kiến Trúc Bảo Mật IoT Zero-Trust — ABC Pharmacy (ESP32-S3 GSP Telemetry)

> **Phiên bản kiến trúc:** 5.0 (Zero-Trust PKI / X.509 mTLS / Signed HTTPS OTA)  
> **Hệ thống:** ABC Pharmacy (`abcpharmacy.store`) — Giám sát Nhiệt độ, Độ ẩm & An toàn Kho thuốc đạt chuẩn GSP  
> **Phạm vi:** Firmware ESP32-S3 N16R8, Eclipse Mosquitto 2.x mTLS Broker, NestJS API Gateway, Inventory Service, Nginx Reverse Proxy, Cloudflare DNS & Admin IT Portal.

---

## 1. Tổng Quan Kiến Trúc Zero-Trust IoT

Kiến trúc mới loại bỏ hoàn toàn mô hình mật khẩu chia sẻ (PSK/HMAC đối xứng), Captive Portal HTTP mở cổng 80 và Raw WebSocket tự viết, chuyển sang chuẩn công nghiệp **Zero-Trust PKI + MQTTS mTLS + BLE Provisioning + Signed HTTPS OTA**.

```mermaid
flowchart TB
    subgraph FIELD["Trạm Cảm Biến GSP tại Kho / Chi Nhánh (ESP32-S3 N16R8)"]
        BLE["1. BLE Provisioning<br/>WiFiProv SECURITY_1<br/>(Curve25519 + AES-256-CTR + Per-device PoP)"]
        CHIP["2. On-Chip Keygen<br/>ECDSA P-256 (TRNG)<br/>Private Key KHÔNG rời chip"]
        SHT["Cảm biến SHT31 (I2C)<br/>+ PSRAM Buffer + LittleFS Backlog"]
        OTA["Signed HTTPS OTA<br/>Xác thực SHA-256 + ECDSA P-256<br/>+ Anti-Rollback (ota_0 / ota_1)"]
    end

    subgraph EDGE["Biên Mạng (Cloudflare & VPS Firewall)"]
        CF_PROXY["Cloudflare Proxy (Orange Cloud)<br/>abcpharmacy.store:443 (HTTPS + WAF)"]
        CF_DNS["Cloudflare DNS Only (Grey Cloud)<br/>mqtt.abcpharmacy.store:8883 (TCP/TLS)"]
        NGINX["Nginx Reverse Proxy<br/>/health (HTTPS Date)<br/>/api/sensor/enroll/* (32KB, 1r/s, 429)<br/>/api/* (REST + Socket.IO/SSE)"]
    end

    subgraph VPS["Docker Production Network (wdp301-network)"]
        MOSQ["Eclipse Mosquitto 2.x (64MB RAM)<br/>:8883 External mTLS (ESP32, acl.external.conf)<br/>:8884 Internal mTLS (api-gateway, acl.internal.conf)<br/>Per-Listener ACL + LWT + Active-Session CRL Enforcer"]
        PKI_PRIV[("Volume iot_pki (Private)<br/>CHỈ api-gateway (:rw) /app/iot-pki<br/>ca.key, gateway.key (0600, uid 1000)")]
        PKI_BRK[("Volume iot_pki_broker (Broker)<br/>api-gateway (:rw) /app/iot-pki-broker<br/>mosquitto (:ro) /mosquitto/certs<br/>ca.crt, server.crt/key (0640), crl.pem")]
        GW["API Gateway (Single Source of Truth)<br/>IotPkiService + IotDeviceService + IotMqttService<br/>RBAC & Branch Isolation"]
        REDIS[("Redis 7<br/>0ms Revoke (iot:revoked:*)<br/>Anti-Replay (iot:seq:*)<br/>Alert Cooldown/Debounce<br/>Pub/Sub Cache Invalidation")]
        KAFKA["Apache Kafka<br/>sensor.telemetry.ingest<br/>(kèm verified stationMeta)"]
        INV["Inventory Service<br/>Lưu time-series sensor_telemetries"]
        MONGO[("MongoDB<br/>Gateway: sensor_stations<br/>Inventory: sensor_telemetries")]
    end

    subgraph ADMIN["Admin IT & Vận Hành"]
        WEB["Admin Web Portal<br/>Duyệt CSR Fingerprint / Revoke / OTA"]
        APP["App Chính Chủ<br/>ESP BLE Provisioning (iOS/Android)"]
        SIGNER["Máy Build Offline<br/>scripts/sign-firmware.mjs"]
    end

    APP -. "Quét QR PoP qua BLE" .-> BLE
    BLE --> CHIP
    CHIP -- "HEAD /health (RTC) + POST/GET /api/sensor/enroll/*" --> CF_PROXY --> NGINX --> GW
    SHT -- "MQTTS + mTLS (Client Cert CN=deviceId)" --> CF_DNS --> MOSQ
    MOSQ <-- "MQTTS + mTLS :8884 (CN=api-gateway)" --> GW
    PKI_PRIV -. ":rw (isolated)" .-> GW
    PKI_BRK -. ":rw" .-> GW
    PKI_BRK -. ":ro" .-> MOSQ
    GW <--> REDIS
    GW <--> MONGO
    GW --> KAFKA --> INV --> MONGO
    WEB -- "HTTPS + JWT (role: admin)" --> CF_PROXY
    SIGNER -. "Manifest {version, url, sha256, signature}" .-> WEB
    GW -- "MQTT retained /cmd (config | ota | revoked)" --> MOSQ --> OTA
    OTA -- "HTTPS Download + Root CA Verify" --> CF_PROXY
```

### Bảng Đối Chiếu Nâng Cấp Bảo Mật (Loại Bỏ Toàn Bộ Lỗ Hổng Cũ)

| Bề mặt tấn công cũ (ĐÃ XÓA BỎ) | Nguy cơ bảo mật | Giải pháp Zero-Trust v5.0 thay thế |
|---|---|---|
| Captive Portal HTTP cổng 80 + DNS Hijack + WPA2 cố định (`abccamon`) | Lộ mật khẩu Wi-Fi plaintext, tấn công Evil Twin, mật khẩu tĩnh dùng chung mọi thiết bị | **BLE Provisioning (`WiFiProv` `SECURITY_1`)** với mã PoP ngẫu nhiên riêng từng mạch (Curve25519 + AES-256-CTR), tương thích app chính chủ Espressif; tắt hẳn BLE sau khi cài đặt |
| Khóa đối xứng HMAC (`reveal-secret`, `rotate-secret`, `IOT_MASTER_KEY`, QR chứa secret) | Rò rỉ 1 khóa hoặc lộ DB dẫn đến giả mạo thiết bị; không có chứng cứ mật mã bất đối xứng | **Internal PKI ECDSA P-256 + X.509 mTLS**: Private Key sinh trên chip ESP32, không bao giờ xuất khỏi chip; Admin IT chỉ duyệt **SPKI Fingerprint** |
| Raw WebSocket Upgrade parser tự viết trên Express (`POST /api/sensor`, `activeDeviceSockets`) | Rủi ro parser bug, quản lý kết nối không ổn định khi scale nhiều replica Gateway | **Eclipse Mosquitto 2.x** chuyên dụng cổng 8883 (mTLS + CN-based ACL + LWT + QoS 1) |
| Đồng bộ thời gian qua NTP UDP cổng 123 (`pool.ntp.org` / `configTime`) | Plaintext không xác thực — kẻ tấn công MITM có thể tua ngược đồng hồ để dùng lại chứng chỉ đã hết hạn | **HTTPS `Date` Header Sync** qua `HEAD https://abcpharmacy.store/health` đã xác thực chuỗi Root CA Cloudflare |
| Split-Brain Database (`sensor_stations` đồng bộ chéo giữa Gateway và Inventory) | Lệch trạng thái thu hồi hoặc ngưỡng cảnh báo giữa 2 microservice | **Single Source of Truth tại API Gateway**: chỉ Gateway quản lý `sensor_stations`; Kafka mang theo `stationMeta` đã xác thực sang Inventory |
| Trạng thái cảnh báo lưu trên RAM (`Map` cục bộ `consecutiveViolations`, `lastPushTimeMap`) | Mất trạng thái khi restart, bắn trùng cảnh báo khi chạy nhiều replica | **Redis Cooldown (`SET ... EX 30 NX`) & Redis Debounce (`INCR ... EX 60`)** phi trạng thái (stateless) |
| CORS Wildcard (`callback(null, true)`) | Cho phép website độc hại gọi API kèm credentials | **Strict CORS Whitelist** qua `CORS_ORIGINS=https://abcpharmacy.store,https://www.abcpharmacy.store` |
| Cập nhật firmware thủ công qua USB / OTA không ký số | Nguy cơ nạp firmware giả mạo (trojan) | **Signed HTTPS OTA** (ECDSA P-256 ASN.1 DER + SHA-256 + Anti-Rollback `ota_0`/`ota_1`) |

---

## 2. Internal PKI (ECDSA P-256) & Chống Deadlock Khởi Động

### 2.1 Cấu Trúc Kho Chứng Chỉ Tách Biệt (`iot_pki` & `iot_pki_broker` Volumes)

Hệ thống tách hoàn toàn khóa bí mật CA/Gateway khỏi chứng chỉ của Broker thành 2 Docker named volumes độc lập theo nguyên tắc đặc quyền tối thiểu (**Least Privilege**), kết hợp user non-root `node` (`uid 1000`, supplementary group `mosquitto` `gid 1883`):
- **`iot_pki` (Private Volume — CHỈ `api-gateway`):** gắn `:rw` tại `/app/iot-pki` (`IOT_PKI_DIR=/app/iot-pki`, `1000:1000`, `chmod 700`). Container `mosquitto` **tuyệt đối không mount volume này**, nên `ca.key` và `gateway.key` không thể bị lộ ngay cả khi broker bị xâm nhập.
- **`iot_pki_broker` (Broker Volume):** `api-gateway` gắn `:rw` tại `/app/iot-pki-broker` (`IOT_PKI_BROKER_DIR=/app/iot-pki-broker`, `1000:1883`, `chmod 750`); `mosquitto` gắn **Chỉ đọc (`:ro`)** tại `/mosquitto/certs`.

| Tập tin | Volume | Chmod / Owner | Mục đích & Chuẩn kỹ thuật |
|---|---|---:|---|
| `ca.crt` | `iot_pki` & `iot_pki_broker` | `0644` | Chứng chỉ **ABC Pharmacy IoT Root CA** (ECDSA P-256, hiệu lực 10 năm, `CA:TRUE, pathlen:0`, `keyCertSign, cRLSign`) |
| `ca.key` | **CHỈ `iot_pki`** | `0600` (`1000:1000`) | Khóa bí mật Root CA. **Không bao giờ mount vào Mosquitto** |
| `gateway.crt` | **CHỈ `iot_pki`** | `0644` (`1000:1000`) | Chứng chỉ Client mTLS của API Gateway (`CN=api-gateway`, `clientAuth`, 3 năm) |
| `gateway.key` | **CHỈ `iot_pki`** | `0600` (`1000:1000`) | Khóa bí mật Client mTLS của API Gateway. **Không bao giờ mount vào Mosquitto** |
| `server.crt` | `iot_pki_broker` | `0644` | Chứng chỉ máy chủ Mosquitto (ECDSA P-256, 3 năm, `serverAuth`, SAN: `DNS:mqtt.abcpharmacy.store, DNS:mosquitto, DNS:localhost, IP:127.0.0.1`) |
| `server.key` | `iot_pki_broker` | `0640` (`1000:1883`) | Khóa bí mật TLS của Mosquitto — chỉ đọc bởi `api-gateway` (`uid 1000`) và group `mosquitto` (`gid 1883`), **không world-readable** |
| `crl.pem` | `iot_pki_broker` | `0644` | Danh sách thu hồi chứng chỉ chuẩn **RFC 5280 X.509 CRL** (ghi qua file tạm rồi `rename` nguyên tử) |
| `crl.revoked.sha256` | `iot_pki_broker` | `0644` | Dấu vân tay SHA-256 danh sách serial bị thu hồi để phân biệt thu hồi mới (restart broker cắt phiên sống) với gia hạn `nextUpdate` 24h (`SIGHUP` zero-downtime) |

### 2.2 Cơ Chế Chống Chicken-and-Egg Deadlock Khi Triển Khai Mới

Khi triển khai mới trên VPS sạch (`docker compose -f docker-compose.prod.yml up -d`), `mosquitto` không thể tự ghi vào volume `:ro`, còn `api-gateway` cần kết nối tới `mosquitto`. Hệ thống giải quyết triệt để vòng lặp phụ thuộc bằng 4 lớp phối hợp:

1. **One-shot init container `iot-pki-init`** chuẩn hóa quyền sở hữu `1000:1000` (`700`) cho `iot_pki` và `1000:1883` (`750`) cho `iot_pki_broker` trước khi `api-gateway` và `mosquitto` khởi động.
2. **Không khai báo `depends_on` vòng tròn** giữa `api-gateway` và `mosquitto` trong `docker-compose.prod.yml`.
3. **`IotPkiService` trong `api-gateway`** tự động kiểm tra `/app/iot-pki` & `/app/iot-pki-broker` lúc khởi động (dùng pure Node.js WebCrypto) và tạo đủ các tập tin PKI nếu chưa tồn tại (tuyệt đối không ghi đè chứng chỉ đã có). Đồng thời `IotMqttService` tự thử kết nối lại (`reconnectPeriod: 5000`) nếu Mosquitto chưa sẵn sàng.
4. **`backend/docker/mosquitto/entrypoint.sh`** kiểm tra đủ 5 tập tin bắt buộc (`ca.crt`, `server.crt`, `server.key`, `crl.pem`, `crl.revoked.sha256`) trước khi khởi chạy `/usr/sbin/mosquitto`:
   - Nếu chưa có, script chờ sạch sẽ mỗi 1 giây (không crash-loop container).
   - Sau khi khởi động, vòng lặp nền nhẹ (< 1MB RAM) kiểm tra mỗi **5 giây**:
     - Nếu `crl.revoked.sha256` thay đổi (có thiết bị mới bị thu hồi) → **restart gọn Mosquitto (~200ms)** để cắt đứt ngay lập tức phiên TCP/mTLS đang sống của thiết bị bị mất cắp.
     - Nếu chỉ `crl.pem` (gia hạn `nextUpdate` định kỳ 24h) hoặc `server.crt` thay đổi → gửi **`SIGHUP` zero-downtime**.

> **Tùy chọn Pre-Bootstrap Offline (OpenSSL):** Quản trị viên có thể chủ động tạo trước bộ PKI vào 2 Docker volumes bằng script [init-pki.sh](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/init-pki.sh):
> ```bash
> docker volume create wdp301_iot_pki && docker volume create wdp301_iot_pki_broker
> docker run --rm \
>   -v wdp301_iot_pki:/pki \
>   -v wdp301_iot_pki_broker:/pki-broker \
>   -e IOT_PKI_BROKER_DIR=/pki-broker \
>   -v "$PWD/backend/docker/mosquitto/init-pki.sh:/init-pki.sh:ro" \
>   alpine:3.20 sh -c "apk add --no-cache openssl && sh /init-pki.sh /pki"
> ```

---

## 3. Nạp Wi-Fi Bảo Mật: BLE Provisioning (`WiFiProv` `SECURITY_1`)

- **Giao thức:** Espressif Unified Provisioning (`WIFI_PROV_SCHEME_BLE`, `WIFI_PROV_SECURITY_1`) sử dụng trao đổi khóa **Curve25519 (X25519)** kết hợp mã hóa **AES-256-CTR** được bảo vệ bởi **Proof of Possession (PoP)**.
- **Ứng dụng tương thích:** Ứng dụng chính chủ **ESP BLE Provisioning** của Espressif trên iOS App Store và Google Play.
- **Định danh & Mã PoP duy nhất cho từng mạch:**
  - Tên dịch vụ BLE: `PROV_<6-ky-tu-cuoi-MAC>` (ví dụ `PROV_A1B2C3`).
  - Mã `PoP`: chuỗi ngẫu nhiên 10 ký tự alphanumeric sinh bởi bộ tạo số ngẫu nhiên phần cứng (`esp_fill_random`), lưu ở namespace NVS riêng `iot_factory` (được bảo toàn qua Factory Reset để khớp tem QR in trên vỏ thiết bị; với profile `esp32s3_prod_hardened`, PoP phải được nạp sẵn vào phân vùng NVS tại nhà máy bằng `nvs_partition_gen.py` trước khi khóa eFuse vì Serial bị ẩn PoP).
  - Mạch bản `esp32s3_dev` in ra Serial chuỗi JSON QR chuẩn Espressif để kỹ thuật viên quét bằng app:
    ```json
    {"ver":"v1","name":"PROV_A1B2C3","pop":"K9M4P7X2Q8","transport":"ble"}
    ```
- **Thu hồi bề mặt tấn công sau cài đặt:**
  - Ngay khi kết nối Wi-Fi và hoàn tất bắt tay MQTTS mTLS thành công, firmware giải phóng hoàn toàn bộ nhớ BLE (`WIFI_PROV_SCHEME_HANDLER_FREE_BTDM`), đóng hẳn BLE quảng bá.
  - Để cấu hình lại Wi-Fi hoặc cấp lại thiết bị, nhân viên phải **thao tác vật lý** nhấn giữ nút `BOOT` (`GPIO 0`) trong **5 giây** để xóa NVS (Wi-Fi, Private Key, Certs, Config) cùng toàn bộ backlog LittleFS (`/telemetry_offline.bin`, `/history.bin`) tránh rò rỉ dữ liệu giữa các cơ sở, giữ nguyên `iot_factory` (PoP) & `iot_mono` (`boot_cnt`), rồi quay về chế độ BLE Provisioning.

---

## 4. Vòng Đời Thiết Bị & Đăng Ký Chứng Chỉ Có Cửa Sổ Thời Gian (Windowed CSR)

### 4.1 Máy Trạng Thái 4 Giai Đoạn (Device Lifecycle State Machine)

```mermaid
stateDiagram-v2
    [*] --> AWAITING_ENROLL: Admin IT tạo trạm mới<br/>(POST /api/sensor/admin/devices)<br/>Cửa sổ 15 phút
    AWAITING_ENROLL --> PENDING_APPROVAL: ESP32 gửi CSR hợp lệ<br/>(POST /api/sensor/enroll/request)<br/>trong thời hạn 15 phút
    AWAITING_ENROLL --> AWAITING_ENROLL: Hết hạn 15 phút -> Admin bấm<br/>reopen-enroll mở lại cửa sổ
    PENDING_APPROVAL --> ACTIVE: Admin IT đối chiếu SPKI Fingerprint<br/>& duyệt (POST .../approve-enroll)<br/>Ký X.509 Client Cert (180 ngày)
    ACTIVE --> REVOKED: Admin IT thu hồi khẩn cấp<br/>(POST .../revoke)<br/>Ghi CRL + Redis 0ms + gửi /cmd revoked
    ACTIVE --> AWAITING_ENROLL: Admin IT bấm reopen-enroll<br/>(thu hồi cert cũ vào CRL + mở cửa sổ 15p)
    REVOKED --> AWAITING_ENROLL: Admin IT bấm reopen-enroll<br/>(KHÔNG tái kích hoạt cert đã vào CRL)
```

> **Quy tắc bất biến:** Chứng chỉ X.509 đã bị đưa vào CRL (`REVOKED`) **không bao giờ được kích hoạt lại**. Mọi trường hợp muốn đưa mạch trở lại hoạt động đều phải chạy `POST /api/sensor/admin/devices/:deviceId/reopen-enroll` để thiết bị sinh cặp khóa ECDSA mới và xin cấp chứng chỉ mới.

### 4.2 Luồng Bắt Tay Chi Tiết (Enrollment Sequence)

```mermaid
sequenceDiagram
    actor Admin as Admin IT (Web Portal)
    participant GW as API Gateway (IotPkiService)
    participant ESP as ESP32-S3 (mạch mới)
    participant MOSQ as Mosquitto mTLS (:8883)

    Admin->>GW: POST /api/sensor/admin/devices (deviceId, cơ sở, ngưỡng GSP)
    GW-->>Admin: 201 { status: "AWAITING_ENROLL", enrollExpiresAt: +15p }

    Note over ESP: 1. Nạp Wi-Fi qua BLE Provisioning<br/>2. HEAD https://abcpharmacy.store/health -> Đồng bộ RTC<br/>3. Sinh cặp khóa ECDSA P-256 trên chip (RAM)<br/>4. Tạo PKCS#10 CSR (CN=deviceId) & in SPKI Fingerprint ra Serial

    ESP->>GW: POST /api/sensor/enroll/request { deviceId, csrPem, fwVersion }
    GW->>GW: Kiểm tra AWAITING_ENROLL & hạn 15p<br/>Xác thực chữ ký CSR & tính SPKI Fingerprint
    GW-->>ESP: 200 { status: "PENDING_APPROVAL", deviceId, fingerprint }

    Admin->>GW: GET /api/sensor/admin/devices (hiển thị pendingFingerprint)
    Note over Admin: Đối chiếu XXXX-XXXX-XXXX-XXXX<br/>giữa Serial/tem mạch và màn hình Admin
    Admin->>GW: POST /api/sensor/admin/devices/:deviceId/approve-enroll
    GW->>GW: Ký X.509v3 Client Cert (CN=deviceId, 180 ngày)<br/>Chuyển status -> ACTIVE

    loop Poll mỗi 5 giây
        ESP->>GW: GET /api/sensor/enroll/status?deviceId=...&fingerprint=...
    end
    GW-->>ESP: 200 { status: "ACTIVE", certPem, caCertPem, mqttUri, config }

    Note over ESP: Quy tắc A6: Chưa ghi NVS vội! Giữ cert & key trên RAM
    ESP->>MOSQ: MQTTS + mTLS Handshake (certPem + clientKeyPem + caCertPem)
    MOSQ-->>ESP: CONNACK (Thành công)
    Note over ESP: Chỉ lưu Wi-Fi + Key + Cert + CA vào NVS<br/>SAU KHI mTLS kết nối thành công!
```

### 4.3 Chuẩn Tính SPKI Fingerprint (Khớp Tuyệt Đối Giữa Firmware & Backend)

- **Đầu vào:** Chuỗi byte DER của trường `SubjectPublicKeyInfo` (SPKI) thuộc khóa công khai ECDSA P-256 trong CSR (trên ESP32 lấy từ `mbedtls_pk_write_pubkey_der`, trên Node.js lấy từ SPKI DER của `IotPkiService`).
- **Thuật toán:** `SHA-256(spki_der)` -> lấy **8 byte đầu tiên** (16 ký tự hex viết hoa) -> phân nhóm 4 ký tự bằng dấu gạch ngang:
  ```
  Ví dụ: A1B2-C3D4-E5F6-7890
  ```
- **So khớp phía Backend:** Chấp nhận chuỗi có hoặc không có dấu `-`, không phân biệt hoa/thường sau khi chuẩn hóa về 16 ký tự hex viết hoa.

### 4.4 Hợp Đồng HTTP Enroll & Admin API

| Method & Endpoint | Phân quyền | Request / Response chính |
|---|---|---|
| `POST /api/sensor/enroll/request` | Public (Nginx rate-limit `1r/s`, `burst=10`, `32KB`, `429`) | Body: `{ deviceId, csrPem, fwVersion? }` → `{ status: "PENDING_APPROVAL", deviceId, fingerprint }` |
| `GET /api/sensor/enroll/status` | Public (Nginx rate-limit `1r/s`, `burst=10`, `429`) | Query: `?deviceId=&fingerprint=` → `{ status: "PENDING_APPROVAL" }` hoặc `{ status: "ACTIVE", certPem, caCertPem, mqttUri, config: { v, tempMin, tempMax, humMax, fireThreshold } }` (cấp tối đa trong cửa sổ **60 giây** từ lần giao đầu tiên và xóa `certPem` khỏi DB ngay khi thiết bị online mTLS) hoặc `{ status: "REJECTED" }` |
| `GET /api/sensor/admin/devices` | JWT + `@Roles('admin')` | Danh sách toàn bộ trạm, trạng thái PKI, `pendingFingerprint`, `pendingCandidateFingerprints` (tối đa 5 ứng viên CSR chống Enrollment Squatting), `certSerial`, `certFingerprint`, `certExpiresAt`, `online`, `fwVersion` |
| `POST /api/sensor/admin/devices` | JWT + `@Roles('admin')` | Tạo trạm mới ở trạng thái `AWAITING_ENROLL` (15 phút), không trả về secret |
| `PATCH /api/sensor/admin/devices/:deviceId` | JWT + `@Roles('admin')` | Cập nhật cơ sở/ngưỡng GSP -> tăng `configVersion` -> tự đẩy MQTT retained `cmd` |
| `POST /api/sensor/admin/devices/:deviceId/approve-enroll` | JWT + `@Roles('admin')` | Body bắt buộc `{ fingerprint }` (đối chiếu constant-time với ứng viên CSR) -> Ký X.509 Client Cert -> `ACTIVE` |
| `POST /api/sensor/admin/devices/:deviceId/reopen-enroll` | JWT + `@Roles('admin')` | Thu hồi cert cũ vào CRL (nếu có) -> mở lại cửa sổ `AWAITING_ENROLL` 15 phút |
| `POST /api/sensor/admin/devices/:deviceId/revoke` | JWT + `@Roles('admin')` | Ghi `certSerial` vào CRL + set Redis `iot:revoked:<deviceId>` + bắn `/cmd` `revoked` -> `REVOKED` |
| `POST /api/sensor/admin/devices/:deviceId/ota` | JWT + `@Roles('admin')` | Body: `{ version, url, sha256, signature }` -> phát lệnh Signed OTA qua MQTT `/cmd` |
| `DELETE /api/sensor/admin/devices/:deviceId` | JWT + `@Roles('admin')` | Thu hồi chứng chỉ vào CRL trước rồi xóa bản ghi trạm |

---

## 5. Kiến Trúc MQTTS + mTLS (Mosquitto 2.x), ACL, LWT & Thu Hồi 2 Lớp

### 5.1 Cấu Hình Listener & ACL

Cấu hình chuẩn hóa tại [mosquitto.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/mosquitto.conf), [acl.external.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/acl.external.conf) và [acl.internal.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/acl.internal.conf):

- **Không có listener plaintext** (không mở cổng 1883); `allow_anonymous false`; tối thiểu `tls_version tlsv1.2`; `require_certificate true`; `use_identity_as_username true`.
- **Giới hạn tài nguyên chống DoS:** `max_packet_size 32768` (32KB), `message_size_limit 32768`, `max_inflight_messages 20`, `max_queued_messages 100`, `max_keepalive 60`, `per_listener_settings true`, bộ nhớ container giới hạn `64m`, chỉ bật cipher AEAD + PFS (`ECDHE-ECDSA-AES128-GCM-SHA256`, ...).
- **Hai Listener tách biệt hoàn toàn ACL (`per_listener_settings true`):**
  - **Cổng `8883` (External — `acl.external.conf`):** Publish ra host (`8883:8883`) cho các trạm ESP32-S3 kết nối tới `mqtts://mqtt.abcpharmacy.store:8883` (`max_connections 100`). **Không có luật `user api-gateway` trên cổng 8883**.
  - **Cổng `8884` (Internal Docker Network — `acl.internal.conf`):** Chỉ nội bộ mạng `wdp301-network`, không mở ra host (`max_connections 10`); `api-gateway` kết nối `mqtts://mosquitto:8884` bằng chứng chỉ `gateway.crt` (`CN=api-gateway`).
- **Quy tắc ACL theo Common Name (`%u = X.509 CN`):**
  ```text
  # acl.external.conf (Listener 8883 - ESP32-S3 ONLY)
  pattern write abcpharmacy/devices/%u/telemetry
  pattern write abcpharmacy/devices/%u/status
  pattern read  abcpharmacy/devices/%u/cmd

  # acl.internal.conf (Listener 8884 - API Gateway ONLY)
  user api-gateway
  topic readwrite abcpharmacy/devices/#
  ```
  Đảm bảo cô lập tuyệt đối giữa các thiết bị: thiết bị `ESP32S3_AAA` không thể đọc hay giả mạo dữ liệu của `ESP32S3_BBB`, và không thể tự xuất bản vào `/cmd`.

### 5.2 Quy Ước Topic, LWT & Lệnh Điều Khiển 2 Chiều (`/cmd`)

| Topic | Hướng | QoS / Retain | Cấu trúc JSON |
|---|---|---|---|
| `abcpharmacy/devices/<deviceId>/telemetry` | ESP32 → Gateway | QoS 1 / `retain=false` | **Bản tin đơn:** `{ "device_id": "<id>", "batch": false, "count": 1, "timestamp": <epoch>, "boot": <uint32>, "seq": <uint32>, "metrics": { "temperature": 24.5, "humidity": 55.0, "dew_point": 14.9, "vpd": 1.38 }, "diagnostics": { "chip_temp": 38.2, "cpu_load": 12.4, "cpu0": 10.1, "cpu1": 14.7, "free_heap": 182400, "uptime_sec": 3600, "wifi_rssi": -58 }, "status": { "alert": false, "sensor_valid": true } }`<br/>**Bản tin lô (flush offline backlog):** `{ "device_id": "<id>", "batch": true, "count": N, "records": [ { "timestamp", "boot", "seq", "metrics": { ... }, "diagnostics": { ... }, "status": { ... } }, ... ] }` *(Gateway luôn lấy `deviceId` từ topic, từ chối gói `retain=true` và từ chối nếu `device_id` trong payload lệch)* |
| `abcpharmacy/devices/<deviceId>/status` | ESP32 → Gateway (LWT) | QoS 1 / **`retain=true`** | Online: `{"online":true,"fw_version":"5.0.0","ip":"..."}`<br/>LWT (Broker tự phát khi mất kết nối): `{"online":false,"reason":"lwt_disconnect"}` |
| `abcpharmacy/devices/<deviceId>/cmd` | Gateway → ESP32 | QoS 1 / Theo loại lệnh | **Config (`retain=true`):** `{"type":"config","v":2,"tempMin":15,"tempMax":30,"humMax":70,"fireThreshold":50}`<br/>**OTA (`retain=false`):** `{"type":"ota","version":"5.0.1","url":"https://...","sha256":"<64-hex>","signature":"<base64-der>"}`<br/>**Revoked (`retain=false`):** `{"type":"revoked","reason":"..."}` *(không retain để tránh khóa nhầm mạch sau khi Re-enroll; mạch offline bị chặn trực tiếp bằng CRL ở tầng TLS)* |

### 5.3 Phòng Thủ Thu Hồi Chứng Chỉ 2 Lớp (0ms Redis + RFC 5280 CRL + Active Session Sever)

Khi Admin IT nhấn **Thu hồi (Revoke)** một thiết bị bị mất hoặc nghi ngờ bị xâm nhập:
1. **Lớp 1 — Chặn 0ms tại tầng Ứng dụng (`API Gateway` + `Redis`):**
   - Đặt khóa bền vững `iot:revoked:<deviceId> = 1` trong Redis (không đặt TTL, Redis chạy `volatile-lru` nên không bao giờ bị evict) và phát sự kiện Redis Pub/Sub `iot:device:control` để toàn bộ replica API Gateway xóa `stationCache` trong `< 10ms`. Khi Redis mất kết nối, Gateway tự chuyển sang **fail-closed** (`bypassCache: true`, đọc thẳng MongoDB).
   - Mọi bản tin telemetry rơi vào từ thời điểm này đều bị `IotMqttService` hủy bỏ ngay lập tức, không đẩy vào Kafka/Socket.IO.
   - Đồng thời gửi lệnh `{"type":"revoked","reason":"..."}` (`retain=false`) xuống `/cmd` yêu cầu thiết bị đang kết nối xóa cert khỏi NVS, ngắt MQTT và bật đèn báo đỏ.
2. **Lớp 2 — Cắt phiên đang sống & chặn TLS Handshake (`Mosquitto CRL`):**
   - `IotPkiService` bổ sung `certSerial` vào danh sách thu hồi vĩnh viễn và ghi lại nguyên tử (`rename`) hai tập tin `/app/iot-pki-broker/crl.pem` (`nextUpdate = 365 ngày`, tự gia hạn mỗi 24 giờ) và `/app/iot-pki-broker/crl.revoked.sha256`.
   - Tiến trình giám sát trong `entrypoint.sh` phát hiện `crl.revoked.sha256` thay đổi trong vòng **<= 5 giây** và **restart gọn Mosquitto (~200ms)** để cắt đứt ngay socket TCP/mTLS đang sống của thiết bị bị thu hồi (vì `SIGHUP` trên Mosquitto 2.x chỉ chặn handshake mới).
   - Mọi kết nối TLS mới dùng chứng chỉ đó bị Mosquitto từ chối ngay tại tầng mật mã OpenSSL (X.509 Certificate Revoked); ESP32 tự dừng spam reconnect sau 3 lần TLS Fatal Alert liên tiếp và nháy LED cảnh báo.

### 5.4 Chống Replay Attack & Kiến Trúc Single Source of Truth

- **Anti-Replay nguyên tử `(boot, seq)`:** `IotMqttService` kiểm tra cặp số thứ tự đơn điệu tăng `(boot, seq)` bằng **Redis Lua Script nguyên tử** (`iot:seq:<deviceId>`, không đặt TTL) chống TOCTOU Race Condition, kết hợp kiểm tra biên vật lý (`-40°C <= temp <= 125°C`, `0% <= hum <= 100%`) và gắn mốc thời gian máy chủ. Thiết bị lưu `boot_cnt` đơn điệu trong namespace NVS `iot_mono` (không bị xóa khi reboot hay Factory Reset) và **tuyệt đối không cho phép `/status` reset `iot:seq`**. Với offline batch, Lua script `ATOMIC_ADVANCE_BATCH_SEQ_LUA` khử trùng lặp cục bộ các bản ghi đầu batch khi PUBACK timeout mà vẫn giữ chặt tính đơn điệu.
- **Cảnh báo GSP đa chiều & cô lập cơ sở:** `evaluateTemperatureAlerts` giám sát đủ 4 ngưỡng: hỏa hoạn (`temp >= fireThreshold`, kích hoạt ngay với Redis Cooldown `SET ... EX 30 NX`), quá nhiệt (`temp > tempMax`), quá lạnh (`temp < tempMin`) và quá ẩm (`hum > humMax`) với Redis Debounce `INCR ... EX 60` (>= 3 mẫu liên tiếp, hỗ trợ cả đơn lẻ và batch mới trong cửa sổ 5 phút gần nhất).
- **Single Source of Truth (Xóa bỏ Split-Brain):**
  - Chỉ `api-gateway` sở hữu và ghi collection `sensor_stations`.
  - Mọi truy vấn từ người dùng (`GET /api/sensor/stations`, `latest`, `history`) đều được Gateway kiểm tra RBAC + Branch Isolation (`resolveAuthorizedStation`, fail-closed) trước khi truy vấn dữ liệu chuỗi thời gian từ `inventory-service`.
  - Khi phát sự kiện Kafka `sensor.telemetry.ingest`, Gateway đính kèm trực tiếp `stationMeta: { targetType, targetId, tempMin, tempMax, humMax, fireThreshold }` để `inventory-service` lưu trực tiếp vào `sensor_telemetries` mà không cần duy trì bản sao `sensor_stations`.
- **Stateless Alerting (Redis + Bounded Local Fallback):**
  - Debounce vi phạm liên tiếp: `INCR iot:alert:viol:<deviceId>` kèm `EX 60`.
  - Cooldown đẩy thông báo (Push/Socket/Notification): `SET iot:alert:cd:<deviceId> 1 EX 30 NX`.
  - Khi Redis tạm gián đoạn, tự fallback sang bounded Map giới hạn cứng (không fail-open).

---

## 6. Đồng Bộ Thời Gian RTC Qua HTTPS `Date` Header

Thay vì dùng NTP UDP cổng 123 (dễ bị giả mạo trên mạng LAN/ISP), ESP32-S3 đồng bộ đồng hồ hệ thống trước khi thực hiện X.509/mTLS bằng một yêu cầu nhẹ:
1. Gửi `HEAD https://abcpharmacy.store/health` qua `WiFiClientSecure` đã nạp `ROOT_CA_BUNDLE` (GlobalSign Root CA, GTS Root R4, ISRG Root X1 — **tuyệt đối không dùng `setInsecure()`**).
2. Nginx trả về tức thời `200 OK` (không tải body SPA) kèm header chuẩn RFC 7231: `Date: Sun, 27 Dec 2026 03:55:00 GMT`.
3. Firmware phân tích chuỗi thời gian UTC và nạp vào RTC (`settimeofday`), đảm bảo xác thực thời hạn chứng chỉ X.509 (`NotBefore` / `NotAfter`) chính xác và miễn nhiễm giả mạo thời gian plaintext.

---

## 7. Cập Nhật Firmware Có Chữ Ký Số (Signed HTTPS OTA + Anti-Rollback)

### 7.1 Hợp Đồng Mật Mã OTA

- **Thuật toán:** ECDSA P-256 (`prime256v1`) + SHA-256.
- **Khóa công khai nhúng trong firmware:** [OtaSigningKey.h](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/esp32-s3-sensor/include/OtaSigningKey.h) định nghĩa hằng số `static const char OTA_SIGNING_PUBKEY_PEM[]` (SPKI PEM).
- **Khóa bí mật ký bản phát hành:** Lưu **offline hoàn toàn** trên máy của Release Engineer / Admin IT (tuyệt đối không lưu trên VPS, không commit vào Git; `.gitignore` đã chặn `*.pem`).
- **Định dạng chữ ký ràng buộc phiên bản (Version-Bound Anti-Downgrade):** `signature` là chuỗi **Base64 của chữ ký ECDSA-SHA256 mã hóa ASN.1 DER** ký trên chuỗi manifest chuẩn hóa `ABC_OTA_V1\n<version>\n<sha256_lowercase_hex>\n`; `sha256` là chuỗi 64 ký tự hex viết thường băm trên toàn bộ `.bin`. Định dạng này tương thích 1:1 giữa Node.js `crypto.sign('sha256', signingPayload, { key, dsaEncoding: 'der' })`, xác minh phía Gateway (`IOT_OTA_SIGNING_PUBKEY_PEM`, fail-closed trên Production), và ESP-IDF `mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, manifestHash32, 32, derSig, derLen)` ngay **trước khi tải `.bin`** (chống mòn Flash từ lệnh giả mạo và chống hạ cấp Mix-and-Match).

### 7.2 Bảng Phân Vùng 16MB & Cơ Chế Anti-Rollback

File `esp32-s3-sensor/partitions_16mb_ota.csv` chia Flash 16MB thành:
- `nvs`: lưu Wi-Fi, khóa/chứng chỉ mTLS, ngưỡng GSP, PoP.
- `nvs_keys`: lưu khóa mã hóa NVS (cho chế độ Production Hardened).
- `otadata`: con trỏ phân vùng boot hiện hành và trạng thái kiểm chứng OTA.
- `ota_0` (4MB) & `ota_1` (4MB): hai khe ứng dụng luân phiên.
- `littlefs` (~7.5MB): lưu bộ đệm ngoại tuyến `telemetry_offline.bin`.

**Quy trình kiểm chứng an toàn khi nhận lệnh `/cmd` `type: "ota"`:**
1. Từ chối ngay nếu `url` không bắt đầu bằng `https://` hoặc `version <= FIRMWARE_VERSION`.
2. Tải trực tuyến qua HTTPS đã xác thực `ROOT_CA_BUNDLE` và ghi từng khối vào phân vùng OTA không hoạt động (`esp_ota_begin` / `esp_ota_write`), đồng thời tính `SHA-256` tăng dần.
3. Sau khi tải xong: kiểm tra `SHA-256` thực tế khớp 100% trường `sha256` **VÀ** gọi `mbedtls_pk_verify` xác thực chữ ký `signature` bằng `OTA_SIGNING_PUBKEY_PEM`. Nếu sai bất kỳ 1 bit nào → `esp_ota_abort()`, xóa ảnh lỗi và giữ nguyên firmware cũ.
4. Nếu hợp lệ → `esp_ota_end()` → `esp_ota_set_boot_partition()` → `esp_restart()`.
5. Sau khi khởi động vào phân vùng mới, firmware chỉ gọi `esp_ota_mark_app_valid_cancel_rollback()` khi kết nối Wi-Fi + MQTTS mTLS (`MQTT_EVENT_CONNECTED`) thành công. Nếu bản mới bị crash hoặc lỗi mạng trước khi kết nối được broker, bootloader ESP32 tự động **rollback về phân vùng ổn định trước đó**.

### 7.3 Hướng Dẫn Sử Dụng Công Cụ Ký Offline (`scripts/sign-firmware.mjs`)

Công cụ [sign-firmware.mjs](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/scripts/sign-firmware.mjs) sử dụng hoàn toàn thư viện chuẩn `node:crypto` (không cần cài đặt `npm install`):

```bash
# Bước 1 (chỉ làm 1 lần khi thiết lập khóa phát hành Production):
# Sinh cặp khóa ECDSA P-256 offline vào thư mục an toàn & xuất header public key cho ESP32
node scripts/sign-firmware.mjs keygen \
  --out-dir .ota-keys \
  --header esp32-s3-sensor/include/OtaSigningKey.h

# (Tùy chọn) Xuất lại header từ public key sẵn có:
node scripts/sign-firmware.mjs export-header \
  --pub .ota-keys/ota-signing-public.pem \
  --out esp32-s3-sensor/include/OtaSigningKey.h

# Bước 2: Build firmware .bin mới (tăng FIRMWARE_VERSION trong Config.h) và tải file .bin lên HTTPS storage (MinIO/CDN)
# Sau đó ký file .bin để tạo JSON manifest dán vào modal OTA của Admin IT:
node scripts/sign-firmware.mjs sign \
  --bin esp32-s3-sensor/.pio/build/esp32s3_dev/firmware.bin \
  --key .ota-keys/ota-signing-private.pem \
  --version 5.0.1 \
  --url https://abcpharmacy.store/wdp-report/ota/esp32s3-5.0.1.bin \
  --out ota-5.0.1.manifest.json

# Bước 3: Kiểm tra độc lập chữ ký đối chiếu trực tiếp với file OtaSigningKey.h trong mã nguồn
node scripts/sign-firmware.mjs verify \
  --bin esp32-s3-sensor/.pio/build/esp32s3_dev/firmware.bin \
  --pub esp32-s3-sensor/include/OtaSigningKey.h \
  --manifest ota-5.0.1.manifest.json
```

---

## 8. Hồ Sơ Khóa Cứng Phần Cứng Production (Hardware Lock Profile)

Khi chuyển từ giai đoạn phát triển (`[env:esp32s3_dev]`) sang sản xuất hàng loạt tại các kho thuốc GSP, sử dụng hồ sơ `[env:esp32s3_prod_hardened]` kết hợp `esp32-s3-sensor/sdkconfig.prod.defaults` để chống trích xuất flash/khóa vật lý khi kẻ gian tiếp cận trực tiếp bo mạch:

| Tính năng phần cứng | Cấu hình ESP-IDF (`sdkconfig.prod.defaults`) | Tác dụng bảo mật |
|---|---|---|
| **Secure Boot v2** | `CONFIG_SECURE_BOOT=y`, `CONFIG_SECURE_BOOT_V2_ENABLED=y` | ROM bootloader chỉ chạy bootloader & app được ký bằng khóa phần cứng gắn digest trong eFuse |
| **Flash Encryption (Release)** | `CONFIG_SECURE_FLASH_ENC_ENABLED=y`, `CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE=y`, XTS-AES-256 | Mã hóa toàn bộ nội dung Flash (code + dữ liệu), đọc chip trực tiếp qua SPI/UART chỉ thu được dữ liệu rác |
| **NVS Encryption** | `CONFIG_NVS_ENCRYPTION=y` + phân vùng `nvs_keys` | Mã hóa riêng phân vùng NVS chứa Private Key ECDSA của thiết bị, mật khẩu Wi-Fi và PoP |
| **Anti-Rollback** | `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`, `CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK=y` | Ghi phiên bản bảo mật tối thiểu vào eFuse, chặn hạ cấp về firmware cũ có lỗ hổng |
| **Khóa gỡ lỗi phần cứng** | Vô hiệu hóa JTAG, USB-JTAG, UART ROM Download Mode (`SECURITY_DOWNLOAD_MODE`) | Chặn tuyệt đối trích xuất RAM/Flash qua cổng USB/JTAG ngoài thực địa |

> **CẢNH BÁO QUAN TRỌNG:** Việc đốt eFuse cho Secure Boot v2 và Flash Encryption Release Mode là **VĨNH VIỄN VÀ KHÔNG THỂ ĐẢO NGƯỢC**. Chỉ thực hiện trên mạch thương mại sau khi đã kiểm thử đầy đủ vòng đời BLE Provisioning → CSR Enroll → MQTTS mTLS → Signed OTA thành công 100% trên bản `esp32s3_dev`.

---

## 9. Cấu Hình Cloudflare DNS, Nginx & VPS Firewall

### 9.1 Bảng Bản Ghi Cloudflare DNS (`abcpharmacy.store`)

| Loại | Tên (Name) | Giá trị (Target) | Chế độ Proxy Cloudflare | Ghi chú kỹ thuật |
|---|---|---|---|---|
| `A` | `abcpharmacy.store` | `<IP_VPS_PRODUCTION>` | **Proxied (Orange Cloud)** | Web UI, REST API, SSE/Socket.IO, HTTPS Date `/health`, CSR Enroll `/api/sensor/enroll/*` |
| `A` | `www` | `<IP_VPS_PRODUCTION>` | **Proxied (Orange Cloud)** | Trùng origin với tên miền chính |
| `A` | `mqtt` (`mqtt.abcpharmacy.store`) | `<IP_VPS_PRODUCTION>` | **DNS Only (Grey Cloud)** | **BẮT BUỘC Grey Cloud** — Cloudflare Proxy mặc định không hỗ trợ giao thức raw TCP/MQTTS cổng 8883 (chỉ trừ gói Enterprise Spectrum) |

### 9.2 Quy Tắc Tường Lửa VPS (UFW / Security Group)

| Cổng | Giao thức | Nguồn cho phép | Mục đích |
|---|---|---|---|
| `22` | TCP | IP quản trị Admin IT | SSH quản trị VPS |
| `80`, `443` | TCP | **Chỉ dải IP Cloudflare** | Nginx Frontend/API (cấu hình `nginx.frontend.conf` đã có `default_server` trả `444` chặn truy cập thẳng qua IP VPS) |
| `8883` | TCP | `0.0.0.0/0` (hoặc IP WAN các chi nhánh nếu dùng IP tĩnh) | Mosquitto MQTTS + mTLS (xác thực bắt buộc bằng Client Cert + CRL) |
| `8884`, `1883`, `4000`, `6379`, `9092`, `27017` | TCP | **DENY (Chặn tuyệt đối từ Internet)** | Chỉ giao tiếp nội bộ trong Docker bridge `wdp301-network` |

### 9.3 Bảo Vệ Tầng Nginx (`backend/docker/nginx.frontend.conf`)

- `location = /health`: phản hồi `200 OK` kèm header `Date` tức thời cho ESP32-S3 đồng bộ RTC qua HTTPS.
- `location ~ ^/api/sensors?/enroll/`:
  - `client_max_body_size 32k;` (chặn payload CSR phình to gây DoS CPU phân tích ASN.1).
  - `limit_req zone=iot_enroll_req burst=10 nodelay;` (`rate=1r/s` theo IP thật từ `CF-Connecting-IP`, trả HTTP `429`).
  - `limit_conn iot_enroll_conn 5;` (tối đa 5 kết nối đồng thời/IP, trả HTTP `429`).
  - Tắt header WebSocket Upgrade, giới hạn timeout 30s (HTTPS REST thuần).

---

## 10. Sổ Tay Vận Hành & Xử Lý Sự Cố (Operational Runbook)

### 10.1 Checklist Triển Khai Lần Đầu Trên VPS Production

1. Tạo bản ghi DNS `mqtt.abcpharmacy.store` → `<IP_VPS>` ở chế độ **DNS Only (Grey Cloud)** trên Cloudflare.
2. Mở cổng `8883/TCP` trên tường lửa VPS (`sudo ufw allow 8883/tcp`).
3. Kiểm tra biến môi trường `backend/.env` trên VPS (nếu cần ghi đè giá trị mặc định trong `docker-compose.prod.yml`):
   ```env
   IOT_MQTT_URL=mqtts://mosquitto:8884
   IOT_PKI_DIR=/app/iot-pki
   IOT_PKI_BROKER_DIR=/app/iot-pki-broker
   IOT_MQTT_PUBLIC_URI=mqtts://mqtt.abcpharmacy.store:8883
   IOT_OTA_ALLOWED_HOSTS=abcpharmacy.store,www.abcpharmacy.store
   IOT_OTA_SIGNING_PUBKEY_PEM="-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"
   CORS_ORIGINS=https://abcpharmacy.store,https://www.abcpharmacy.store
   ```
4. Triển khai stack:
   ```bash
   docker compose -f docker-compose.prod.yml up -d iot-pki-init mosquitto api-gateway frontend
   ```
5. Xác minh tự động khởi tạo PKI & kết nối Mosquitto thành công (không deadlock):
   ```bash
   docker logs --tail 50 wdp301-mosquitto
   docker logs --tail 50 wdp301-gateway
   docker exec wdp301-gateway ls -la /app/iot-pki /app/iot-pki-broker
   ```
   Kết quả kỳ vọng:
   - `/app/iot-pki` (`700`, `1000:1000`) chứa `ca.crt`, `ca.key` (`0600`), `gateway.crt`, `gateway.key` (`0600`).
   - `/app/iot-pki-broker` (`750`, `1000:1883`) chứa `ca.crt`, `server.crt`, `server.key` (`0640`), `crl.pem`, `crl.revoked.sha256` (tuyệt đối không có `ca.key` hay `gateway.key`).
   - `wdp301-mosquitto` báo `Opening ipv4 listen socket on port 8883` và `8884`, và ghi nhận `New client connected ... as api-gateway`.

### 10.2 Quy Trình Đưa 1 Trạm ESP32-S3 Mới Vào Hoạt Động

1. **Admin IT (Web Portal → Quản lý IoT):** Nhấn **Thêm trạm mới**, nhập `deviceId` (ví dụ `ESP32S3_AABBCCDDEEFF`), chọn Kho/Chi nhánh và ngưỡng GSP (`tempMin`, `tempMax`, `humMax`, `fireThreshold`) → trạm ở trạng thái `AWAITING_ENROLL` (hiệu lực 15 phút).
2. **Kỹ thuật viên tại cơ sở:**
   - Cấp nguồn ESP32-S3, mở ứng dụng **ESP BLE Provisioning**, quét mã QR PoP in trên Serial/nhãn mạch để nạp SSID & mật khẩu Wi-Fi.
   - Chờ mạch kết nối Wi-Fi, tự đồng bộ RTC qua HTTPS, sinh khóa ECDSA P-256 trên chip và gửi CSR lên hệ thống.
   - Đọc mã **SPKI Fingerprint** (`XXXX-XXXX-XXXX-XXXX`) trên Serial/tem báo lại cho Admin IT.
3. **Admin IT:** Trên bảng thiết bị xuất hiện trạng thái `PENDING_APPROVAL` cùng `pendingFingerprint`. Đối chiếu khớp 100% từng ký tự → nhấn **Duyệt & Cấp Cert X.509**.
4. **Tự động hoàn tất:** Trong vòng 5 giây, ESP32 nhận chứng chỉ X.509, bắt tay MQTTS mTLS tới `mqtt.abcpharmacy.store:8883`, lưu cấu hình vào NVS, tắt hẳn BLE và bắt đầu đẩy telemetry thời gian thực.

### 10.3 Quy Trình Thu Hồi Khẩn Cấp & Cấp Lại Chứng Chỉ

- **Mất trộm / nghi ngờ rò rỉ mạch:** Admin IT nhấn **Thu hồi (Revoke)** → hệ thống chặn dữ liệu trong `0ms` (Redis), phát lệnh `/cmd` `revoked`, và cập nhật `crl.pem` (Mosquitto reload tự động trong `<= 5s`).
- **Cần đưa mạch hoạt động trở lại (hoặc chứng chỉ sắp hết hạn 180 ngày):**
  1. Admin IT nhấn **Cấp lại chứng chỉ (Re-enroll)** (`POST .../reopen-enroll`) để thu hồi cert cũ vào CRL và mở lại cửa sổ `AWAITING_ENROLL` 15 phút.
  2. Kỹ thuật viên nhấn giữ nút `BOOT` (`GPIO 0`) 5 giây trên mạch để xóa NVS cũ và nạp lại Wi-Fi qua BLE Provisioning → sinh khóa mới → duyệt Fingerprint mới.

### 10.4 Lệnh Chẩn Đoán Nhanh (Troubleshooting)

```bash
# 1. Kiểm tra TLS + yêu cầu Client Certificate (mTLS) từ bên ngoài vào cổng 8883
openssl s_client -connect mqtt.abcpharmacy.store:8883 -servername mqtt.abcpharmacy.store </dev/null

# 2. Xem danh sách Serial chứng chỉ đang bị thu hồi trong CRL
docker exec wdp301-gateway openssl crl -in /app/iot-pki/crl.pem -text -noout

# 3. Kiểm tra Mosquitto có nạp lại CRL khi file thay đổi hay không
docker logs --tail 30 wdp301-mosquitto | grep -E "SIGHUP|Reloading|error"

# 4. Kiểm tra Nginx trả Header Date chuẩn RFC 7231 cho HTTPS RTC Sync
curl -I https://abcpharmacy.store/health

# 5. Kiểm tra rate-limit enroll endpoint (gửi quá ngưỡng phải trả 429)
for i in $(seq 1 15); do
  curl -s -o /dev/null -w "%{http_code} " "https://abcpharmacy.store/api/sensor/enroll/status?deviceId=TEST&fingerprint=0000"
done
echo ""
```

---

## 11. Danh Mục Tập Tin Hạ Tầng & Công Cụ Liên Quan

- [docker-compose.prod.yml](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/docker-compose.prod.yml) — Dịch vụ `mosquitto`, volume `iot_pki`, cấu hình env cho `api-gateway`.
- [mosquitto.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/mosquitto.conf) — Cấu hình Mosquitto 2.x mTLS (cổng 8883 & 8884).
- [acl.external.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/acl.external.conf) & [acl.internal.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/acl.internal.conf) — Phân quyền cô lập per-listener (port 8883 chỉ cho ESP32 theo X.509 CN `%u`, port 8884 nội bộ cho `user api-gateway`).
- [entrypoint.sh](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/entrypoint.sh) — Chống deadlock khởi động + tự động `SIGHUP` reload CRL mỗi 5 giây.
- [init-pki.sh](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/mosquitto/init-pki.sh) — Script OpenSSL tùy chọn tạo sẵn bộ PKI offline trước khi deploy.
- [nginx.frontend.conf](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/backend/docker/nginx.frontend.conf) — Endpoint `/health` cho RTC sync & rate-limit nghiêm ngặt cho `/api/sensor/enroll/*`.
- [sign-firmware.mjs](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/scripts/sign-firmware.mjs) — Công cụ CLI Node.js offline sinh khóa ECDSA P-256, xuất `OtaSigningKey.h`, ký và kiểm chứng bản firmware OTA.
