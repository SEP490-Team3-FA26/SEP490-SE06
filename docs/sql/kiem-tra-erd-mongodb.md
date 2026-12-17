# Báo Cáo Đối Soát Sơ Đồ Cơ Sở Dữ Liệu MongoDB (ERD) Với Codebase Thực Tế

> **Phạm vi đối soát:** So sánh bản vẽ Mermaid ERD (7 MongoDB instances `127.0.0.1:27018–27024`) với cấu hình kết nối và toàn bộ Mongoose Schemas / Python DB clients trong dự án (`backend/apps/*`, `backend/.env`, `docker-compose.mongo.example.yml`, `backend/scripts/migrate-mongo-cloud-to-vps.js`).

## Kết luận tổng quan

Kiến trúc phân tách **7 MongoDB instances độc lập** theo microservice (`wdp301_auth`, `wdp301_user`, `wdp301_orders`, `wdp301_inventory`, `wdp301_supplier`, `wdp301_gateway`, `wdp301_national_pharma`) hoàn toàn **đúng với hạ tầng hiện tại**.

Tuy nhiên, bản vẽ Mermaid ERD **chưa khớp hoàn toàn với codebase thực tế** do được sinh từ dữ liệu document live trên database (dẫn đến lẫn các bảng/field legacy cũ, sót các collection/field mới chưa có dữ liệu mẫu, và một số đường nối quan hệ bị sai hoặc thiếu).

---

## 1. Sai vị trí Collection giữa các Database (Microservice Ownership)

* **`salesorders` bị vẽ nhầm vào `wdp301_orders`:**
  * Thực tế schema `SalesOrder` (`collection: 'salesorders'`) nằm trong `inventory-service` tại `backend/apps/inventory-service/src/sales/schemas/sales-order.schema.ts` và được `backend/scripts/migrate-mongo-cloud-to-vps.js` phân vào **`wdp301_inventory`**.
  * `backend/apps/orders-service/src/orders-service.module.ts` **không** đăng ký `SalesOrder`. Các lời gọi `this.orderModel.db.collection('salesorders')` trong `orders-service.service.ts` là code legacy từ giai đoạn dùng chung 1 database `WDP201`.
* **`users` chỉ vẽ ở `wdp301_auth`, thiếu ở `wdp301_user`:**
  * Thực tế cả `auth-service` (`backend/apps/auth-service/src/auth/auth-ms.module.ts`) và `user-service` (`backend/apps/user-service/src/user-service.module.ts`) đều đăng ký `User` schema (`users`), và `migrate-mongo-cloud-to-vps.js` nhân bản `users` sang **cả `wdp301_auth` lẫn `wdp301_user`**.
  * Do thiếu `users` bên `wdp301_user`, các bảng HR & khách hàng (`attendances`, `payrolls`, `leave_requests`, `shift_handovers`, `staffcertificates`, `emaildeliverylogs`...) trên sơ đồ đang thiếu bảng gốc để trỏ khóa ngoại (`FK`).
* **`sensor_stations` xuất hiện ở cả `wdp301_inventory` và `wdp301_gateway`:**
  * Đúng với code hiện tại vì có 2 file schema dùng chung tên collection `sensor_stations`:
    * `backend/apps/inventory-service/src/telemetry/schemas/sensor-station.schema.ts` (lưu dữ liệu trạm, `lastSeenAt`, `lastMetrics` ở `wdp301_inventory`).
    * `backend/apps/api-gateway/src/notification/schemas/sensor-station.schema.ts` (tạo collection rỗng `empty_collection` ở `wdp301_gateway`).
  * Vì dữ liệu trạm thực tế nằm bên `wdp301_inventory`, đường nối `sensor_stations ||--o{ iot_alerts` tại `wdp301_gateway` thực chất là liên kết chéo DB sang `wdp301_inventory`.
* **`chat_sessions` (đang vẽ ở `wdp301_gateway`):**
  * Trong `migrate-mongo-cloud-to-vps.js`, `chat_sessions` được quy hoạch vào `wdp301_gateway`.
  * Tuy nhiên trong code thực tế, `backend/apps/ai-service/routers/prescription.py` (`get_chat_sessions_collection()`) gọi `get_mongo_db()` từ `backend/apps/ai-service/services/db_service.py`, đang ưu tiên kết nối qua `MONGODB_INVENTORY_URI || MONGODB_URI`.

---

## 2. Collection CÓ trong code nhưng BỊ THIẾU trong sơ đồ (và ngược lại)

Mặc dù tiêu đề ghi chú *"75 collections"*, sơ đồ Mermaid chỉ hiển thị **60 bảng** (59 tên collection duy nhất) và **thiếu 5 collection đang có `@Schema` và đăng ký `MongooseModule.forFeature` trong code**:

* **Thiếu trong `wdp301_orders` (4 collections)** — đã đăng ký tại `backend/apps/orders-service/src/orders-service.module.ts`:
  1. `expenses` (`backend/apps/orders-service/src/schemas/expense.schema.ts`)
  2. `payment_vouchers` (`backend/apps/orders-service/src/schemas/payment-voucher.schema.ts`)
  3. `payment_reconciliations` (`backend/apps/orders-service/src/schemas/payment-reconciliation.schema.ts`)
  4. `payment_webhook_logs` (`backend/apps/orders-service/src/schemas/payment-webhook-log.schema.ts`)
* **Thiếu trong `wdp301_inventory` (1 collection)** — đã đăng ký tại `backend/apps/inventory-service/src/medicine/medicine.module.ts`:
  5. `search_histories` (`backend/apps/inventory-service/src/medicine/schemas/search-history.schema.ts`)
* **Collection dư (legacy) trên sơ đồ:**
  * `quotas` (`wdp301_inventory`): Hiện **không còn file `@Schema` hay logic nghiệp vụ nào sử dụng** trong `backend/` (chỉ còn sót trong các script migrate cũ).
* **Lưu ý các bảng song song / tài liệu cũ:**
  * `inspectionrecords` (NestJS `inventory-service`, `inspection-record.schema.ts`) và `inspection_records` (Python `ai-service`, `routers/prescription.py`) đang thực sự tồn tại song song trong codebase.
  * Tài liệu `docs/sql/dbDiagram.md` hiện có trong repo là thiết kế MySQL cũ, đã lỗi thời so với kiến trúc MongoDB hiện tại.

---

## 3. Các quan hệ (`erDiagram`) vẽ SAI hoặc THIẾU

* **Quan hệ vẽ sai:**
  * `prescriptions ||--o{ product_reviews : "orderId"` (tại `wdp301_inventory`): **Sai bảng đích.** Trong `backend/apps/inventory-service/src/medicine/schemas/product-review.schema.ts`, `orderId` / `orderCode` liên kết tới đơn hàng đã mua (`orders` / `salesorders`), không liên quan tới `prescriptions`. Đồng thời sơ đồ đang thiếu liên kết `medicines ||--o{ product_reviews : "medicineId"`.
  * `orders ||--o{ salesorders : "orderCode"` (tại `wdp301_orders`): `salesorders` thuộc `wdp301_inventory` và được tạo độc lập cho bán lẻ tại quầy (POS), chỉ dùng chung `orderCode` khi đồng bộ trừ kho từ đơn online.
  * `marketingcampaigns ||--o{ vouchers : "voucherCodes"` (tại `wdp301_orders`): Trong schema, `voucherCodes: string[]` là mảng mã nằm trên `marketingcampaigns`, còn `vouchers` không chứa khóa ngoại trỏ về `marketingcampaigns`.
* **Quan hệ nội bộ bị thiếu trong cùng DB:**
  * **`wdp301_inventory`:** Thiếu `prescriptions ||--o{ salesorders : "prescriptionId"` (`sales-order.schema.ts`), `purchaserequisitions ||--o{ purchaseorders : "linkedPrIds / linkedPoId"`, và các liên kết từ `medicines` tới `product_reviews`, `inventorychecks`, `goodsreceiptnotes`, `purchaseorders`, `purchaserequisitions`, `stocktransfers`, `dispatchorders`.
  * **`wdp301_orders`:** Khi bổ sung 4 bảng còn thiếu, có thêm `orders ||--o{ payment_reconciliations : "orderId"` (`ref: 'Order'`) và liên kết logic `orders ||--o{ payment_webhook_logs : "orderCode"`.
  * **`wdp301_user`:** Thiếu liên kết từ `branches` tới `branch_feedbacks`, `customer_segments`, `staff_notifications`; và khi bổ sung `users` vào `wdp301_user`, các bảng `attendances`, `payrolls`, `leave_requests`, `shift_handovers`, `shift_swap_requests`, `staffcertificates`, `staff_transfer_requests`, `carts`, `wishlists`, `emaildeliverylogs` đều trỏ `FK` về `users`.
* **Quan hệ chéo DB (Cross-Database References) chưa được thể hiện:**
  * `medicines.supplierId`, `purchaseorders.supplierId`, `requestforquotations.awardedSupplierId` (`wdp301_inventory`) → `suppliers._id` (`wdp301_supplier`).
  * `branchId` ở nhiều collection thuộc `wdp301_inventory`, `wdp301_orders`, `wdp301_gateway` → `branches._id` (`wdp301_user`).

---

## 4. Sai lệch chi tiết về Fields (Schema Code vs Dữ liệu Live)

Do quét trực tiếp từ dữ liệu document live, nhiều bảng trên sơ đồ vừa bị **dư field legacy không còn trong schema**, vừa **thiếu field mới đã định nghĩa trong Mongoose Schema**:

| Collection | Thiếu so với Schema trong code | Dư (legacy / không có trong Schema) | File Schema đối chiếu |
| :--- | :--- | :--- | :--- |
| `users` | `avatarUrl`, `googleId` | `department` | `backend/apps/auth-service/src/auth/user.schema.ts` |
| `medicines` | `brand`, `country`, `old_registration_number`, `strength` | `link`, `luu_y`, `bao_quan`, `source`, `baseUnit`, `boxCapacity`, `subUnit`, `aliases`, `batchNo`, `importer_address`, `nationalDrugId`, `nationalLastUpdateTime`, `prices`, `is_prescription`, `requires_consultation`, `batches`, `genericName`, `originalId` | `backend/apps/inventory-service/src/medicine/schemas/medicine.schema.ts` |
| `vouchers` | `comboCondition` | `endDate`, `maxDiscountAmount`, `minOrderAmount`, `name` | `backend/apps/orders-service/src/schemas/voucher.schema.ts` |
| `orders` | `aiAuditCode`, `consultationId`, `pharmacistApprovedBy`, `flagReason`, `approvedBy`, `approvedAt` | — | `backend/apps/orders-service/src/schemas/order.schema.ts` |
| `salesorders` | `voucherCode`, `flagReason`, `immutableHash`, `traceabilityId` | — | `backend/apps/inventory-service/src/sales/schemas/sales-order.schema.ts` |
| `purchaserequisitions` | `rejectionReason`, `linkedPoId`, `warehouseSubmittedBy`, `warehouseSubmittedAt`, `aiConfidence`, `aiReason`, `aiAnalysisVersion` | — | `backend/apps/inventory-service/src/purchase/schemas/purchase-requisition.schema.ts` |
| `goodsreceiptnotes` | `vatInvoiceNumber`, `supplierName` | — | `backend/apps/inventory-service/src/purchase/schemas/goods-receipt-note.schema.ts` |
| `medicinebatches` | `expiryDiscountPrice` | — | `backend/apps/inventory-service/src/medicine/schemas/medicine-batch.schema.ts` |
| `branch_inventories` | `expiryDiscountPrice` | — | `backend/apps/inventory-service/src/medicine/schemas/branch-inventory.schema.ts` |
| `medicinelocations` | — | `currentStock` | `backend/apps/inventory-service/src/medicine/schemas/medicine-location.schema.ts` |
| `emailcampaigns` | `promotionId`, `promotionStartDate` | — | `backend/apps/user-service/src/schemas/email-campaign.schema.ts` |
| `branches` | `gppIssueDate`, `activatedAt`, `activatedBy` | — | `backend/apps/user-service/src/schemas/branch.schema.ts` |
| `iot_alerts` | `acknowledgedBy`, `acknowledgedAt`, `resolvedAt` | — | `backend/apps/api-gateway/src/notification/schemas/iot-alert.schema.ts` |
| `notifications` | `rejectionReason` | — | `backend/apps/api-gateway/src/notification/notification.schema.ts` |
| `consultation_audio_records` | `orderCode` | — | `backend/apps/api-gateway/src/ai-clinical/schemas/consultation-audio-record.schema.ts` |
| `prescription_ocr_logs` | `orderCode` | — | `backend/apps/api-gateway/src/ai-clinical/schemas/prescription-ocr-log.schema.ts` |
