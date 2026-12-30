# API Gateway

Cổng giao tiếp duy nhất cho Frontend Web & Mobile (REST `/api/...`, Socket.IO, SSE), chịu trách nhiệm xác thực JWT/RBAC, rate limiting, cache Redis, security headers và điều phối request sang các microservice qua **Kafka**.

## Cấu trúc thư mục (`src/`)

```text
src/
├── main.ts                  # Bootstrap Express, CORS allowlist, ValidationPipe, security headers, Swagger (dev)
├── app.module.ts            # Root module nạp Kafka clients, controllers & sub-modules
│
├── controllers/             # REST endpoints phân theo nhóm vai trò (Bounded Context)
│   ├── admin-director/      # Quản trị, báo cáo BI, voucher, nhân sự
│   ├── branch/              # Nghiệp vụ chi nhánh
│   ├── customer/            # Đơn hàng, giỏ hàng, phản hồi, gợi ý, đơn thuốc AI
│   ├── pharmacist/          # Nghiệp vụ dược sĩ tại quầy
│   ├── public/              # Endpoint công khai (image proxy, RFQ portal, newsletter webhook)
│   └── warehouse/           # Kho GSP, kiểm kê, điều phối, mua hàng (PR/PO/GRN/RFQ), IoT
│
├── dto/                     # DTO class-validator (whitelist + forbidNonWhitelisted) theo nhóm vai trò
│   ├── admin-director/
│   ├── branch/
│   ├── customer/
│   ├── public/
│   └── warehouse/
│
├── core/                    # Thành phần bảo mật & hạ tầng lõi
│   ├── decorators/          # @Roles, @AuditLogAction...
│   ├── guards/              # JwtAuthGuard, OptionalJwtAuthGuard, RolesGuard
│   ├── interceptors/        # Audit log, logging interceptor
│   ├── processors/          # AuditFallbackProcessor (Redis fallback queue / DLQ)
│   └── strategies/          # Passport JWT strategy
│
├── modules/                 # Các module chức năng độc lập
│   ├── ai-clinical/         # Phiên dịch quầy thuốc realtime & AI lâm sàng
│   ├── metrics/             # Endpoint Prometheus /metrics (Bearer / x-metrics-token)
│   ├── notification/        # Thông báo in-app & IoT MQTT/PKI
│   ├── redis/               # Kết nối Redis
│   ├── storage/             # Lưu trữ ảnh/file (Cloudinary/MinIO)
│   └── websocket/           # Socket.IO gateway & SSE realtime
│
└── utils/                   # Tiện ích dùng chung
    ├── cache/               # Helper Redis cache
    ├── kafka/               # sendKafkaMessage, subscribeToKafkaTopics
    ├── media/               # Tối ưu ảnh & chống SSRF cho image-proxy
    ├── report/              # Helper xuất báo cáo
    └── security/            # nosql-sanitize, validation helper
```

## Kiểm thử

Toàn bộ bài test đặt tại `backend/test/api-gateway/`:

```bash
cd backend
npx tsc --noEmit -p apps/api-gateway/tsconfig.app.json
npx jest test/api-gateway/ --runInBand
```
