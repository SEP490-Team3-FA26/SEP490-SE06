# Đặc tả Bảo mật & Giao thức IoT ESP32-S3 ↔ Backend ABC Pharmacy (v5.0 Zero-Trust)

> **Tài liệu kiến trúc đầy đủ & sổ tay vận hành:** Xem chi tiết tại [IOT_SECURITY_ARCHITECTURE.md](file:///c:/Users/PhucHe/Downloads/JS/wdp/WDP301/esp32-s3-sensor/IOT_SECURITY_ARCHITECTURE.md).  
> **Lưu ý nâng cấp v5.0:** Toàn bộ cơ chế cũ (Captive Portal cổng 80, WPA2 cố định, khóa đối xứng HMAC / `reveal-secret` / `rotate-secret`, Raw WebSocket Upgrade, NTP UDP plaintext và Split-Brain DB) đã được loại bỏ hoàn toàn.

---

## 1. Kiến trúc Bảo mật End-to-End (Zero-Trust PKI + MQTTS mTLS)

1. **Nạp Wi-Fi bằng BLE Provisioning (`WiFiProv` `SECURITY_1`)**:
   - Tương thích trực tiếp ứng dụng chính chủ **ESP BLE Provisioning** (iOS/Android), dùng trao đổi khóa **Curve25519 + AES-256-CTR** cùng mã **PoP ngẫu nhiên theo từng mạch** (sinh từ hardware TRNG `esp_fill_random`, lưu NVS, tên dịch vụ `PROV_<6-hex-MAC>`).
   - Giải phóng hoàn toàn bộ nhớ BLE sau khi cài đặt + mTLS thành công; chỉ mở lại khi nhấn giữ nút vật lý `BOOT` (`GPIO 0`) 5 giây để factory reset NVS.
2. **Internal PKI (ECDSA P-256) & Windowed CSR Enrollment**:
   - Đồng bộ RTC **duy nhất qua HTTPS `HEAD https://abcpharmacy.store/health` header `Date`** (xác thực `ROOT_CA_BUNDLE` Cloudflare, không dùng `setInsecure()`, không dùng NTP UDP 123).
   - Sinh cặp khóa **ECDSA P-256** ngay trên chip ESP32-S3 — **Private Key không bao giờ rời khỏi chip**.
   - Vòng đời thiết bị 4 trạng thái: `AWAITING_ENROLL` (15 phút) → `PENDING_APPROVAL` → `ACTIVE` → `REVOKED` (chứng chỉ đã vào CRL không bao giờ tái kích hoạt, bắt buộc `reopen-enroll`).
   - Admin IT đối chiếu **SPKI Fingerprint** (`SHA-256(SubjectPublicKeyInfo DER)` lấy 8 byte đầu → 16 hex viết hoa `XXXX-XXXX-XXXX-XXXX`) trước khi ký X.509v3 Client Certificate (`CN=deviceId`, hiệu lực 180 ngày).
   - **Quy tắc A6 chống brick NVS:** ESP32 chỉ ghi Wi-Fi, Private Key, Client Cert và Internal Root CA vào NVS **sau khi** bắt tay MQTTS mTLS thành công.
3. **Truyền tải MQTTS + mTLS (`Eclipse Mosquitto 2.x`)**:
   - External ESP32-S3: `mqtts://mqtt.abcpharmacy.store:8883` (Cloudflare DNS Only / Grey Cloud, `tls_version tlsv1.2`, `require_certificate true`, `use_identity_as_username true`).
   - Internal API Gateway: `mqtts://mosquitto:8884` (nội bộ Docker network `wdp301-network`, chứng chỉ `CN=api-gateway`).
   - **CN-based ACL (`%u = X.509 CN`)**: mỗi thiết bị chỉ được `write` vào `abcpharmacy/devices/%u/telemetry` & `/status` và chỉ được `read` `abcpharmacy/devices/%u/cmd`; duy nhất `api-gateway` có `readwrite abcpharmacy/devices/#`.
   - **Thu hồi 2 lớp:** Redis `0ms` (`iot:revoked:<deviceId>` + Pub/Sub `iot:device:control` xóa cache đa replica) kết hợp **RFC 5280 CRL** (`crl.pem`, `nextUpdate = 365 ngày`, tự làm mới mỗi 24h, Mosquitto tự `SIGHUP` reload trong `<= 5s`).
4. **Single Source of Truth & Stateless Alerting**:
   - Chỉ `api-gateway` sở hữu collection `sensor_stations` và thực thi RBAC / Facility Isolation (fail-closed, zero IDOR/BOLA).
   - Kafka `sensor.telemetry.ingest` mang theo `stationMeta` đã xác thực sang `inventory-service` (chỉ lưu time-series `sensor_telemetries`).
   - Cảnh báo GSP & báo động hỏa hoạn (`≥ fireThreshold`, mặc định `50.0°C`) dùng **Redis Cooldown (`30s`) & Redis Debounce (`60s`)**, định tuyến hỏa hoạn chính xác tới phòng quản lý cơ sở (`warehouse` hoặc `branch-manager-<targetId>`).
5. **Signed HTTPS OTA + Anti-Rollback**:
   - Ký offline bằng `scripts/sign-firmware.mjs` (ECDSA P-256 + SHA-256 + Base64 ASN.1 DER), xác thực bằng `OTA_SIGNING_PUBKEY_PEM` (`include/OtaSigningKey.h`).
   - Từ chối URL non-HTTPS và từ chối hạ cấp phiên bản (`<= FIRMWARE_VERSION`); chỉ gọi `esp_ota_mark_app_valid_cancel_rollback()` khi kết nối MQTTS mTLS thành công sau reboot.

---

## 2. Hợp đồng API & MQTT Topics

### 2.1 Public Enrollment & Time Sync (Qua Nginx `abcpharmacy.store`)

| Endpoint | Giới hạn Nginx | Request / Response |
|---|---|---|
| `HEAD /health` | Không ghi access log | `200 OK` + RFC 7231 `Date` header cho RTC sync |
| `POST /api/sensor/enroll/request` | `32KB`, `1r/s` (`burst=10`), `5 conn`, HTTP `429` | Body: `{ deviceId, csrPem, fwVersion? }` → `{ status: "PENDING_APPROVAL", deviceId, fingerprint }` |
| `GET /api/sensor/enroll/status?deviceId=&fingerprint=` | `32KB`, `1r/s` (`burst=10`), `5 conn`, HTTP `429` | `{ status: "PENDING_APPROVAL" }` \| `{ status: "ACTIVE", certPem, caCertPem, mqttUri, config: { v, tempMin, tempMax, humMax, fireThreshold } }` \| `{ status: "REJECTED" }` |

### 2.2 Admin IT Endpoints (`JWT + @Roles('admin')`)

- `GET /api/sensor/admin/devices` — Danh sách trạm & trạng thái chứng chỉ X.509 / LWT online.
- `POST /api/sensor/admin/devices` — Cấp phát trạm ở trạng thái `AWAITING_ENROLL` (cửa sổ 15 phút).
- `PATCH /api/sensor/admin/devices/:deviceId` — Cập nhật cơ sở/ngưỡng GSP (tự đẩy MQTT retained `cmd`).
- `POST /api/sensor/admin/devices/:deviceId/approve-enroll` — Ký X.509 Client Cert từ CSR chờ duyệt (`ACTIVE`).
- `POST /api/sensor/admin/devices/:deviceId/reopen-enroll` — Thu hồi cert cũ vào CRL (nếu có) và mở cửa sổ 15 phút mới.
- `POST /api/sensor/admin/devices/:deviceId/revoke` — Thu hồi vĩnh viễn vào CRL + Redis 0ms + gửi lệnh `/cmd` `revoked`.
- `POST /api/sensor/admin/devices/:deviceId/ota` — Gửi lệnh Signed HTTPS OTA `{ version, url, sha256, signature }`.
- `DELETE /api/sensor/admin/devices/:deviceId` — Thu hồi cert vào CRL trước rồi xóa trạm.

### 2.3 MQTT Topics & Payload

- **`abcpharmacy/devices/<deviceId>/telemetry`** (ESP32 → Gateway, QoS 1, `retain=false`):
  - Đơn: `{ "device_id", "batch": false, "count": 1, "timestamp", "seq", "metrics": { "temperature", "humidity", "dew_point", "vpd" }, "diagnostics": { "chip_temp", "cpu_load", "cpu0", "cpu1", "free_heap", "uptime_sec", "wifi_rssi" }, "status": { "alert", "sensor_valid" } }`
  - Lô: `{ "device_id", "batch": true, "count": N, "records": [ ... ] }`
  - Chống Replay: `seq` tăng dần trong Redis (`iot:seq:<deviceId>`), tự reset khi nhận phiên mTLS mới (`status` `online: true` không retained); biên vật lý `-40..125°C`, `0..100%RH`; tối đa `100` bản ghi/lô; Mosquitto `max_packet_size = 131072`, `max_inflight_messages = 20`.
- **`abcpharmacy/devices/<deviceId>/status`** (ESP32/LWT → Gateway, QoS 1, `retain=true`):
  - Online: `{"online":true,"fw_version":"5.0.0","ip":"..."}`
  - LWT Offline: `{"online":false,"reason":"lwt_disconnect"}`
- **`abcpharmacy/devices/<deviceId>/cmd`** (Gateway → ESP32, QoS 1):
  - Config (`retain=true`): `{"type":"config","v":1,"tempMin":15,"tempMax":30,"humMax":70,"fireThreshold":50}`
  - OTA (`retain=false`): `{"type":"ota","version":"5.0.1","url":"https://...","sha256":"<64-hex>","signature":"<base64-der>"}`
  - Revoked (`retain=true`): `{"type":"revoked","reason":"..."}`
