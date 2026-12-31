# Inventory Service

Microservice quản lý dược phẩm (SKU/GS1), tồn kho theo lô GSP, mua hàng (PR/PO/GRN/RFQ), điều phối chuyển kho, định giá chi nhánh, báo cáo kho và dữ liệu cảm biến IoT (giao tiếp qua **Kafka** + **MongoDB**).

## Cấu trúc thư mục (`src/`)

```text
src/
├── main.ts                      # Khởi tạo NestJS Kafka microservice
├── inventory-service.module.ts  # Root module nạp toàn bộ sub-modules
│
├── medicine/                    # Dược phẩm, tồn kho chi nhánh, quét hạn dùng (expiry cron)
├── purchase/                    # Hạn mức, nhà cung cấp GDP, PR, PO, GRN, RFQ
├── dispatch/                    # Điều phối & xuất/chuyển kho liên chi nhánh
├── sales/                       # Trừ/giữ/hoàn tồn kho khi bán hàng
├── pricing/                     # Bảng giá theo chi nhánh
├── reports/                     # Báo cáo tồn kho & tổng hợp xuất/nhập
├── telemetry/                   # Dữ liệu cảm biến nhiệt độ/độ ẩm kho GSP (IoT)
└── national-pharma/             # Tích hợp dữ liệu dược quốc gia
```

Mỗi module nghiệp vụ tự chứa `*.controller.ts`, `*.service.ts` và thư mục `schemas/` riêng (riêng `national-pharma/` không có `schemas/`).

## Kiểm thử

Toàn bộ bài test đặt tại `backend/test/inventory-service/` (gồm cả `e2e/` và `reports/test-reports.ts`):

```bash
cd backend
npx tsc --noEmit -p apps/inventory-service/tsconfig.app.json
npx jest test/inventory-service/ --runInBand
```
