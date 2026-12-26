# Đặc tả Bảo mật & Giao thức IoT ESP32-S3 ↔ Backend ABC Pharmacy (v4.1)

## 1. Kiến trúc Bảo mật End-to-End (5 Lớp)

1. **Transport Security (TLS 1.2/1.3 + Root CA Bundle + RFC 6455 Accept Verification)**:
   - Firmware ESP32-S3 **không** dùng `setInsecure()` và **từ chối `http://` cleartext** trên bản production.
   - Xác thực chứng chỉ máy chủ bằng `ROOT_CA_BUNDLE` (`include/RootCA.h`: GlobalSign Root CA + GTS Root R4 cross-signed + GTS Root R4 self-signed + **ISRG Root X1 / Let's Encrypt**).
   - Sinh `Sec-WebSocket-Key` (16-byte Base64) và WebSocket Masking Key (4-byte/frame) bằng TRNG phần cứng `esp_fill_random()`, đồng thời xác minh nghiêm ngặt phản hồi `HTTP/1.1 101` và `Sec-WebSocket-Accept = Base64(SHA1(key + GUID))`.
2. **Per-Device Provisioning & Fail-Closed HMAC-SHA256 (Domain-Separated) + Anti-Replay**:
   - Chỉ **Admin IT (`admin`)** mới được cấp phát trạm ESP32 (`POST /api/sensor/admin/devices`), gán cơ sở (`WAREHOUSE` hoặc `BRANCH`), cấu hình ngưỡng GSP & báo cháy (mặc định **50.0°C**), xoay vòng khóa (`rotate-secret`) hoặc thu hồi tức thời (`revoke`). Mọi thao tác quản trị được ghi vào `AuditLog` (đã redaction `deviceSecret`) và đồng bộ sang `inventory-service` qua Kafka (`sensor.station.synced` / `sensor.station.deleted`) để chống split-brain DB.
   - Khóa bí mật 256-bit riêng của từng thiết bị được mã hóa **AES-256-GCM** bằng khóa dẫn xuất **HKDF-SHA256** từ `IOT_MASTER_KEY` độc lập (Fail-Closed ở production nếu thiếu `IOT_MASTER_KEY` ≥ 32 ký tự).
   - Mọi kết nối WebSocket Upgrade và HTTP POST đều **Fail-Closed 100%** với 4 header bắt buộc:
     - `X-Device-ID`: Mã phần cứng `ESP32S3_<MAC>` (`^[A-Za-z0-9_-]{4,32}$`)
     - `X-Timestamp`: Unix Epoch đồng bộ NTP (chấp nhận sai lệch tối đa `±90s`)
     - `X-Nonce`: Chuỗi ngẫu nhiên 32 ký tự hex (lưu Redis `SET NX EX 180`, chặn Replay Attack)
     - `X-Signature`: `HMAC-SHA256(deviceSecret, "${domain}.${deviceId}.${timestamp}.${nonce}.${bodyHash}")` (so sánh hằng thời gian `crypto.timingSafeEqual`):
       - WebSocket Upgrade: `domain = "WS"`, `bodyHash = ""`
       - HTTP POST: `domain = "POST"`, `bodyHash = SHA-256(rawBody)`
3. **Local Portal & Firmware Hardening (ESP32-S3)**:
   - AP cấu hình bảo vệ WPA2-PSK (`ESP32-S3-GSP` / `AbcIot@2026`).
   - Web Portal cổng 80 giữ lại trên LAN nhưng khóa toàn bộ route bằng **HTTP Basic Auth** (mật khẩu lưu dạng **Salted Iterated SHA-256** gắn eFuse MAC, khóa 60s sau 5 lần sai chống Brute-Force) + **CSRF Protection** (`Origin`/`Host` + `X-CSRF-Token` ngẫu nhiên mỗi phiên boot trên mọi `POST`).
   - Không bao giờ xuất mật khẩu Wi-Fi hay `Device Secret` ra HTML; chống DOM XSS; bảo vệ NVS bằng FreeRTOS Mutex (`StorageManager`); khóa sửa RTC trên `GET /api/history`; vô hiệu hóa `StressTester` ở bản production; nút `BOOT` reset giữ **5 giây**.
4. **Facility Isolation (Zero IDOR/BOLA) & Realtime Scoping**:
   - API `GET /api/sensor/latest`, `history`, `stations` kiểm tra Fail-Closed theo `req.user` (`role`, `branchId`).
   - Realtime `sensor:telemetry` chỉ phát vào phòng sở hữu (`warehouse` / `branch-<id>`) + `admin`, không broadcast toàn cục.
5. **Định tuyến Cuộc gọi Báo động Hỏa hoạn (≥ 50°C)**:
   - Khi nhiệt độ ≥ `fireThreshold` (mặc định `50.0°C`), Backend bắn FCM `FIRE_EMERGENCY` và Socket.IO `fire:emergency` **CHỈ** tới phòng Quản lý đúng cơ sở đó (`warehouse` hoặc `branch-manager-<targetId>`, không gọi nhầm máy Dược sĩ hay chi nhánh khác).

## 2. Giới hạn Bảo vệ DoS & Kiểm tra Vật lý

- Nhiệt độ hợp lệ: `-40°C` đến `125°C`; Độ ẩm hợp lệ: `0%` đến `100%`.
- Tối đa `100` bản ghi/gói batch (kiểm tra `maxTemp` của toàn bộ batch), tối đa `5` frame/giây/socket (tuần tự hóa xử lý frame), tối đa `2` kết nối WebSocket/`deviceId`, bộ đệm khung tối đa `256KB`.
- Nginx `location ~ ^/api/sensors?$`: tin cậy `CF-Connecting-IP` từ Cloudflare, bật `access_log`, giới hạn `10r/s` (`burst=20`) và `10` kết nối đồng thời/IP.
