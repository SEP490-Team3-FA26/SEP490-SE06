# Review Use Case Diagrams — `Report3_Software_Requirement_Specification.pdf`

**Phạm vi kiểm tra:** Mục `2.2.1 Diagram(s)` (Trang 6–16, Figure 1 → Figure 12).

---

## 1. Bảng Tổng Hợp 12 Diagram

| Figure | Trang | Tên Diagram | Trạng thái | Lỗi chính & Điểm cần sửa |
| :--- | :---: | :--- | :--- | :--- |
| **Figure 1** | 6 | System Context Diagram *(chưa review chi tiết)* | Chưa review hình | Mới ghi nhận dùng actor **`Warehouse Keeper`** (chưa đồng bộ với `Inventory Manager` ở bảng UC / `Warehouse Staff` ở các hình sau). |
| **Figure 2** | 8 | Use Case Diagram For Authentication | Cần chỉnh nhẹ | `Admin` và `Branch Manager` thiếu nối vào Sign In/Out, Reset Password, Profile; thiếu actor `Inventory Manager`; thừa 3 UC hệ thống (`Back Up`, `Restore`, `Configure Thresholds`); lệch tên UC với bảng UC; dây nối chéo nhau. |
| **Figure 3** | 9 | Use Case Diagram For Medicine Catalog | Cần chỉnh nhẹ | Actor ghi `Warehouse Staff` (lệch với `Inventory Manager`); dây nối 2 bên đan chéo nhiều; nhãn `<<include>>`/`<<extend>>` hơi khít. |
| **Figure 4** | 10 | Use Case Diagram For Counter Sale | Cần sửa layout + logic | **Logic:** `Customer` bị nối nhầm với `Reconcile Shift Cash & Close Register` và `Void Counter Sales Order`. **Layout:** Dây nối cắt xuyên qua nhiều oval. |
| **Figure 5** | 11 | Use Case Diagram For Online Sales | Cần chỉnh nhẹ | Một số dây từ `Customer` (`Confirm Order Delivery Handover`, `Submit Online Return Request`) cắt ngang qua các oval khác; nhãn hơi khít. |
| **Figure 6** | 12 | Use Case Diagram For AI Clinical Assistant, Digital health and Consultation Module | Cần chỉnh nhẹ | Dây nối từ `Customer` và `Pharmacist` cắt qua các oval; lỗi viết hoa nhỏ ở caption (`Digital health` → `Digital Health`). |
| **Figure 7** | 13 | Use Case Diagram For Warehouse Operation and Inventory Control | Cần chỉnh nhẹ | **Nghiệp vụ:** Ghi **`FIFO`** thay vì **`FEFO`** (`Dispatch Stock Following FIFO Rule`). Actor ghi `Warehouse Staff`; `Visualize 2D Warehouse Storage Map <<include>> Assign Warehouse Shelf Locations` bị ngược nghĩa; dây cắt qua oval; caption `Operation` vs tiêu đề `Operations`. |
| **Figure 8** | 14 | Use Case Diagram For Procurement and Supplier Managerment | Cần chỉnh nhẹ | **Chính tả caption:** `Managerment` → **`Management`**. Actor `Warehouse Staff` bị nối nhầm vào `Set Partner Credit Limit` (nên là `Admin`/`Branch Manager`); dây nối cắt qua nhiều oval. |
| **Figure 9** | 14 | Use Case Diagram For Multi-Branch Chain Governance | Cần chỉnh nhẹ | **Lỗi UML:** `Recommend Inter-Branch Stock Balancing` **bị cô lập** (không nối với actor nào). Dây của `Admin` cắt qua oval; hình hơi nhỏ do ghép chung trang 14. |
| **Figure 10** | 15 | Use Case Diagram For AI Demand and Smart Replenishment | Gần đạt | Đường nối sạch đẹp nhất (không cắt oval). Chỉ cần đổi `Warehouse Staff` → **`Inventory Manager`**. |
| **Figure 11** | 15 | Use Case Diagram For Marketing Campaigns, Promotion and Customer Engagement | Cần chỉnh nhẹ | Dây của `Admin` và `Branch Manager` cắt chéo bên trái; nhãn `<<include>>`/`<<extend>>` hơi khít; caption ghi `Promotion` vs tiêu đề hình `Promotions`. |
| **Figure 12** | 16 | Use Case Diagram For Finance Management and Reporting | Cần chỉnh nhẹ | **Phân nhóm:** `Monitor Storage Temperature & Humidity` (IoT kho GSP) đặt nhầm vào Finance (nên chuyển về Figure 7). Dây của `Admin` và `Branch Manager` cắt ngang oval; nhãn `<<extend>>` hơi sát; tên caption vs tiêu đề hình hơi lệch. |

---

## 2. Các Lỗi Chung Cần Sửa Đồng Bộ Toàn Bộ Tài Liệu

1. **Thống nhất tên Actor:** Các hình Figure 3, 7, 8, 10 đang dùng **`Warehouse Staff`** (và Figure 1 dùng `Warehouse Keeper`), trong khi bảng UC và Section 2.1 dùng **`Inventory Manager`**. Cần thống nhất về **`Inventory Manager`**.
2. **Đường nối cắt ngang qua hình oval Use Case:** Xuất hiện nhiều ở Figure 4, 5, 6, 7, 8, 9, 12. Cần bẻ góc dây (orthogonal/waypoint) đi vòng ra ngoài thay vì đâm xuyên qua các oval khác.
3. **Nhãn `<<include>>` / `<<extend>>` hơi sát:** Ở Figure 3, 5, 6, 11, 12 nên nới nhẹ khoảng cách dọc giữa các oval để nhãn dễ đọc hơn.

---

## 3. Chi Tiết Cần Sửa Từng Hình (Figure 2 → Figure 12)

### Figure 2 – Use Case Diagram For Authentication (Trang 8)
- **Điểm đạt:** Chữ rõ nét, mũi tên `Register Customer Account <<include>> Verify Account via OTP` đúng chiều UML.
- **Cần sửa:**
  - Nối `Admin` và `Branch Manager` vào `Sign In to System`, `Reset Forgotten Password`, `Maintain Personal Profile`, `Sign Out of System`.
  - Bổ sung actor `Inventory Manager`.
  - Gỡ/chuyển 3 UC không thuộc Authentication (`Back Up System Data`, `Restore System Data`, `Configure Operational Thresholds & Alerts`).
  - Đồng bộ tên UC với bảng UC (`Register Customer Account` vs `UC-01 Register Account`, `Verify Account via OTP` vs `UC-03 Verify Email`).
  - Gỡ chéo dây nối ở cả hai bên.

### Figure 3 – Use Case Diagram For Medicine Catalog (Trang 9)
- **Điểm đạt:** Chiều `<<include>>` / `<<extend>>` quanh `Assign Barcode to Medicine` đúng chuẩn UML.
- **Cần sửa:**
  - Đổi `Warehouse Staff` → `Inventory Manager`.
  - Sắp xếp lại dây nối hai bên cho đỡ đan chéo và tăng khoảng cách cho nhãn `<<include>>` / `<<extend>>`.

### Figure 4 – Use Case Diagram For Counter Sale (Trang 10)
- **Cần sửa (Ưu tiên):**
  - **Sửa logic:** Gỡ liên kết của `Customer` khỏi `Reconcile Shift Cash & Close Register` (chốt ca/kết tiền quầy) và `Void Counter Sales Order` (hủy hóa đơn tại quầy).
  - **Sửa layout:** Vẽ lại dây nối của `Pharmacist` và `Customer` để không cắt xuyên qua hàng loạt oval (`Complete Retail Checkout & Receipt`, `Redeem Promotional Voucher`, `Issue Tiered Wholesale Invoice`, `Accrue Customer Loyalty Points`).

### Figure 5 – Use Case Diagram For Online Sales (Trang 11)
- **Điểm đạt:** Chiều `<<extend>>` và `<<include>>` đúng chuẩn UML.
- **Cần sửa:** Đi lại dây cho `Customer` (`Confirm Order Delivery Handover` đang cắt qua `Select Medicines for Online Order` & `Adjust Shopping Cart Items`; `Submit Online Return Request` đang cắt qua `Pay Online Order via VietQR` & `Track Online Order Status`).

### Figure 6 – Use Case Diagram For AI Clinical Assistant, Digital health and Consultation Module (Trang 12)
- **Điểm đạt:** Chiều `<<include>>` đúng chuẩn UML.
- **Cần sửa:**
  - Đi lại dây cho `Customer` (`Submit Service Complaint`, `Review Past Consultation Advice`) và `Pharmacist` (`Digitize Prescription Image`) để không cắt qua oval.
  - Sửa viết hoa caption: `Digital health` → `Digital Health`.

### Figure 7 – Use Case Diagram For Warehouse Operation and Inventory Control (Trang 13)
- **Cần sửa:**
  - **Sửa nghiệp vụ dược:** Đổi `Dispatch Stock Following FIFO Rule` → **`FEFO`** (hết hạn trước xuất trước theo quy định nhà thuốc & SRS).
  - Đổi `Warehouse Staff` → `Inventory Manager`.
  - Xem lại quan hệ `Visualize 2D Warehouse Storage Map <<include>> Assign Warehouse Shelf Locations` (đang ngược ngữ nghĩa: gán vị trí kệ mới nên include/extend từ xem sơ đồ kho).
  - Sửa caption `Operation` → `Operations` cho khớp tiêu đề trong hình, đồng thời tránh dây cắt qua oval.

### Figure 8 – Use Case Diagram For Procurement and Supplier Managerment (Trang 14, nửa trên)
- **Cần sửa:**
  - **Sửa chính tả caption:** `Managerment` → **`Management`**.
  - Đổi `Warehouse Staff` → `Inventory Manager`.
  - Gỡ liên kết `Warehouse Staff` → `Set Partner Credit Limit` (hạn mức công nợ nhà cung cấp thuộc quyền `Admin` / `Branch Manager`).
  - Gỡ chéo dây (đặc biệt dây tới `Set Partner Credit Limit` và `Review Supplier Payable Balances`).

### Figure 9 – Use Case Diagram For Multi-Branch Chain Governance (Trang 14, nửa dưới)
- **Cần sửa:**
  - **Sửa lỗi UML:** `Recommend Inter-Branch Stock Balancing` đang **không nối với actor nào** — cần nối với `Admin` hoặc `Branch Manager`.
  - Đi lại dây của `Admin` tránh cắt qua oval; cân nhắc tách sang trang riêng để hình to rõ hơn.

### Figure 10 – Use Case Diagram For AI Demand and Smart Replenishment (Trang 15, nửa trên)
- **Điểm đạt:** Bố cục dây nối sạch đẹp nhất trong toàn bộ 10 Use Case Diagram, chiều `<<extend>>` chuẩn UML.
- **Cần sửa:** Chỉ cần đổi `Warehouse Staff` → `Inventory Manager`.

### Figure 11 – Use Case Diagram For Marketing Campaigns, Promotion and Customer Engagement (Trang 15, nửa dưới)
- **Điểm đạt:** Chiều `<<extend>>` / `<<include>>` đúng chuẩn UML.
- **Cần sửa:**
  - Gỡ chéo dây bên trái (`Admin` và `Branch Manager`), nới khoảng cách nhãn `<<include>>` / `<<extend>>`.
  - Sửa caption `Promotion` → `Promotions` cho khớp tiêu đề trong hình.

### Figure 12 – Use Case Diagram For Finance Management and Reporting (Trang 16)
- **Điểm đạt:** Chữ rõ nét, chiều `Export Financial Statements <<extend>> Monitor Chain-Wide Revenue` đúng chuẩn UML.
- **Cần sửa:**
  - **Chuyển đúng module:** Gỡ `Monitor Storage Temperature & Humidity` khỏi hình này và chuyển sang **Figure 7 (Warehouse Operations)**.
  - Đi lại dây của `Admin` và `Branch Manager` để không cắt qua oval (`Monitor Chain-Wide Revenue`, `Review Supplier & Partner Payables`, `Evaluate Staff Sales Performance`, `Audit Branch Cash Transactions`).
  - Nới nhẹ khoảng cách dọc cho nhãn `<<extend>>` và đồng bộ tên caption (`Finance Management and Reporting`) với tiêu đề trong hình (`Financial Operations and Reporting Module`).
