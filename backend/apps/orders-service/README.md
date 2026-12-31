# Orders Service

Microservice quản lý đơn hàng, thanh toán PayOS, voucher/khuyến mãi và chi phí tài chính (giao tiếp qua **Kafka** + **MongoDB**).

## Cấu trúc thư mục (`src/`)

```text
src/
├── main.ts                      # Khởi tạo NestJS Kafka microservice
├── orders-service.module.ts     # Root module khai báo Mongoose schemas & providers
├── orders-service.controller.ts # Lắng nghe Kafka @MessagePattern / @EventPattern
├── orders-service.service.ts    # Xử lý nghiệp vụ chính của service
│
├── orders/                      # Đơn hàng (POS / Online / Rx)
│   ├── order.schema.ts          # Schema MongoDB đơn hàng
│   └── create-order.dto.ts      # DTO validate dữ liệu tạo đơn
│
├── payments/                    # Thanh toán PayOS, webhook & đối soát
│   └── schemas/                 # payment-reconciliation, payment-webhook-log
│
├── vouchers/                    # Voucher & chiến dịch khuyến mãi
│   └── schemas/                 # voucher, marketing-campaign
│
├── finance/                     # Chi phí & phiếu chi tài chính
│   └── schemas/                 # expense, payment-voucher
│
└── common/                      # Tiện ích dùng chung nội bộ service
    ├── kafka-errors.ts          # Helper ném RpcException kèm statusCode chuẩn
    ├── order-code.util.ts       # Sinh mã đơn CSPRNG & che số điện thoại (mask PII)
    └── index.ts                 # Barrel re-export
```

## Kiểm thử

Toàn bộ bài test đặt tại `backend/test/orders-service/`:

```bash
cd backend
npx tsc --noEmit -p apps/orders-service/tsconfig.app.json
npx jest test/orders-service/ --runInBand
```
