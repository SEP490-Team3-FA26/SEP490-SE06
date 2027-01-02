# Báo Cáo Tiến Độ Sau Buổi Họp Review (`WDP301 / SEP490`)

- **Ngày báo cáo:** `02/01/2027` | **Review với mentor:** `08–09/01/2027` | **Dự kiến bảo vệ lại:** Tuần 3–4 tháng `01/2027` (chờ lịch Khảo thí)

## 1. Tóm tắt số lượng
Trên **9 hạng mục chốt xử lý** *(tạm gác 1 ý chưa rõ câu hỏi: "tránh trùng lặp khi chi nhánh yêu cầu nhập thuốc")*:
- ✅ **Đã xong:** **6 / 9**
- ⏳ **Dang dở:** **3 / 9**
- ❌ **Chưa đụng vào:** **0 / 9**

## 2. Chi tiết trạng thái & dự kiến hoàn tất

| # | Hạng mục | Trạng thái | Thực trạng ngắn gọn | Dự kiến xong |
| :-: | :--- | :---: | :--- | :---: |
| 1 | **Bảo mật IoT (Pairing)** | ✅ Xong | Zero-Trust PKI/mTLS (`enroll/request` → Admin `approve-enroll` → CRL `revoke`), chặn giả mạo & báo cháy giả. | Xong |
| 2 | **Bọc quyền ~100 API** | ✅ Xong | Đã gắn `JwtAuthGuard` + `RolesGuard` + `@Roles(...)`, khóa IDOR/Mass Assignment từ JWT. | Xong |
| 3 | **Đóng cổng bot & OWASP Top 10** | ✅ Xong | Đã khóa bypass/fail-open (webhook, magic-link, Socket/SSE JWT, `/api/medicines/stats`), và merge thêm PR `#369` siết bảo mật password/OTP/OAuth. | Xong |
| 4 | **i18n tiếng Anh** | ✅ Xong | Khoanh vùng **Customer Portal** (khách du lịch/expat) — đủ 13 namespace `en`/`vi`; nội bộ giữ tiếng Việt. | Xong |
| 5 | **Cronjob lô hết hạn** | ✅ Xong | `ExpiryCronService` tự đánh dấu DB (`EXPIRED` / `QUARANTINED <90d`), khóa POS, có luồng hủy/trả NCC/khuyến mãi kèm Audit Log. | Xong |
| 6 | **AI dịch real-time đa ngôn ngữ** | ⏳ Dang dở | Đã có `/pharmacist/live-translator` (2 chiều text/voice, nút `Xoay 180°`, TTS). Còn bổ sung/test `zh`, `ko`, `ja` (fallback code mới khai `vi`, `en`). | `05/01/2027` |
| 7 | **Rà nút chết & Report 4/5/6/7** | ⏳ Dang dở | Đã làm sạch **140/140 file `.tsx`** (0 nút chết/route sai ở `Branches`, `SupplyChainDashboard`, `Inventory`, `Landing`; 8/8 unit tests PASS), sạch `Report5` (`FE-03`/`FE-04`), thêm `UC-91`, sửa `PayOS QR`/`FEFO`/POS. Còn `Report4` cũ, boilerplate `FE-02/05/06`, và rà nốt `Report6/7`. | `07/01/2027` |
| 8 | **NCC giao sai vs giao thiếu** | ⏳ Dang dở | Duyệt PO đã có `PAID` / `CREDIT` / `Hủy`; GRN đã có `PARTIAL_RECEIVED` & `Từ chối/Hủy phiên`. Còn tách rõ UI/demo: *giao sai → hủy đơn* vs *giao thiếu → nhận phần đủ + nợ hàng*. | `07/01/2027` |
| 9 | **Sửa dữ liệu `init batch`** | ✅ Xong | Đã bỏ sinh `INIT-BATCH`/`INIT-<sku>` (`medicine.service.ts` + `LotTracking.tsx`), sửa ưu tiên `MONGODB_INVENTORY_URI`, và migrate sạch **trên VPS `wdp301_inventory`**: `1,659 medicinebatches` + `74 branch_inventories` + `1,022 inventorytransactions` (`TX-DISPOSE-...`) + `74 stocktransfers` + `6 inventorychecks` (backup `/root/batch-backups/` 1.6 MB; quét lại **31/31 collection còn 0 bản ghi `INIT`**). | Xong |

> *Ghi chú ý tạm gác:* **"Tránh trùng lặp khi chi nhánh yêu cầu nhập thuốc (PR)"** — note buổi họp chưa rõ ý câu hỏi nên nhóm chưa đưa vào kế hoạch fix; hiện đã có chống trùng mã đơn (`E11000`) và trùng phiên GRN Web–Mobile.

## 3. Cần anh review trong buổi họp `08–09/01/2027`
- **#8 (NCC giao sai/thiếu):** xem cách nối 3 nút duyệt PO hiện có với 2 tình huống nhận hàng GRN đã đủ chặt chưa.
- **#6 (AI dịch real-time):** test trực tiếp `Anh / Trung / Hàn / Nhật ↔ Việt` và UX xoay `180°`.
- **#1 & #3 (IoT Pairing & OWASP Top 10):** phản biện thử để nhóm trả lời chắc bản chất khi bảo vệ lại.
