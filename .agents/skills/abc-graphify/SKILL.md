---
name: abc-graphify
description: "Quy trình chuẩn sử dụng Graphify MCP để bảo trì, truy vết phụ thuộc, đánh giá vùng ảnh hưởng (change impact), tìm test liên quan, và rà soát bảo mật/RBAC cho codebase WDP301/SEP490 (repo SEP490-Team3-FA26/SEP490-SE06). Kích hoạt khi gõ /abc-graphify hoặc khi hỏi về callers, dependencies, impact analysis, kiến trúc end-to-end, hoặc kiểm tra độ ảnh hưởng trước khi sửa/refactor."
---

# Quy Trình Bảo Trì & Truy Vết Codebase Với Graphify (`/abc-graphify`)
### Repository: `SEP490-Team3-FA26/SEP490-SE06` (default branch: `demo`)
### MCP Server: `graphify_graphify`

> [!IMPORTANT]
> **Nguyên tắc vàng (Remote Index vs Local Code):**
> - Graphify index theo **commit đã push lên GitHub** (không tự chứa thay đổi local chưa push).
> - **Gói Free:** Code nguồn (TS/JS/Python...) được index đầy đủ 100%, nhưng với tài liệu (`docs/*.md`) chỉ index `README.md`.
> - **Trước khi chỉnh sửa bất kỳ file nào**, luôn đọc trực tiếp file local bằng `read_file` để đảm bảo chính xác tuyệt đối.
> - Tuân thủ quy chuẩn dự án (`.agents/rules/sep.md`, `.agents/rules/trienkhaitaskmoi.md`): comment code bằng tiếng Việt, kẹp unit test 3 nhóm giá trị (`[Normal Values]`, `[Boundary Values]`, `[Abnormal Values]`), và chỉ dừng ở `git status` (cấm tự động `git push`).

---

## 1. Khi nào dùng Graphify vs đọc trực tiếp Local

| Tình huống | Nên dùng |
| :--- | :--- |
| Truy vết **ai gọi hàm/class này** (callers) trên toàn repo | **Graphify** (`graphify_callers`) |
| Đánh giá **vùng ảnh hưởng & test liên quan** trước khi sửa/refactor | **Graphify** (`graphify_impact`, `graphify_tests_for`) |
| Vẽ / giải thích **luồng request end-to-end** (FE/Mobile → Gateway → Kafka → Service) | **Graphify** (`graphify_trace`, `graphify_explore`) |
| Tìm file trung tâm dễ gây regression khi sửa | **Graphify** (`graphify_rank_files`) |
| Lưu / tra lại quyết định kiến trúc của team | **Graphify** (`remember` / `recall`) |
| Đọc nội dung file đang sửa, kiểm tra diff/chưa push, đọc `docs/*.md` | **Local** (`read_file` / `run_command`) |

---

## 2. Quy Trình 4 Bước Khi Bảo Trì / Refactor Một Tính Năng

### Bước 1: Kiểm tra trạng thái & xác định độ tươi của graph
- Gọi `graph_stats` với `repository_id: "SEP490-Team3-FA26/SEP490-SE06"` nếu nghi ngờ graph chưa cập nhật sau khi push.
- Nếu cần tìm repo khác hoặc kiểm tra kết nối, gọi `list_repositories`.

### Bước 2: Định vị Symbol & Vùng Ảnh Hưởng (trước khi sửa)
1. `graphify_find` — định vị đúng hàm/class/controller/service mục tiêu.
2. `graphify_callers` — liệt kê toàn bộ nơi đang gọi symbol đó (tránh breaking change ở Frontend/Mobile/Gateway).
3. `graphify_impact` — xác định toàn bộ file/module bị ảnh hưởng dây chuyền.
4. `graphify_tests_for` — lấy danh sách file unit/integration test cần chạy lại hoặc bổ sung (tuân thủ *Test-Coupled Mandate*).

### Bước 3: Đối chiếu Code Local & Chỉnh Sửa An Toàn
1. Đọc trực tiếp file local bị ảnh hưởng bằng `read_file` (vì code local có thể mới hơn commit trên Graphify).
2. Thực hiện chỉnh sửa tối thiểu, đúng phạm vi; viết code comments bằng tiếng Việt.
3. Kẹp/cập nhật unit test đủ 3 nhóm: `[Normal Values]`, `[Boundary Values]`, `[Abnormal Values]`.

### Bước 4: Kiểm Chứng & Ghi Nhận Tri Thức (Tuỳ chọn)
1. Chạy type-check (`npx tsc --noEmit -p apps/api-gateway/tsconfig.app.json`) và `jest` đúng các file test lấy từ `graphify_tests_for`.
2. Nếu phát hiện quyết định kiến trúc hoặc bẫy kỹ thuật quan trọng cho team, lưu vào Graphify Memory bằng `remember`.
3. Dừng lại ở `git status` (tuyệt đối không tự động `git push`).

---

## 3. Bảng Tra Nhanh Các Tool `graphify_graphify`

| Tool | Công dụng chính |
| :--- | :--- |
| `list_repositories` | Kiểm tra repo kết nối, trạng thái `ready`, capabilities |
| `graph_stats` | Xem số node/edge/community, commit SHA & tuổi của index |
| `graphify_find` | Tìm nhanh function, class, controller, service |
| `graphify_callers` | Ai gọi hàm/class này? (dùng trước khi đổi chữ ký hàm/route/guard) |
| `graphify_impact` | Đổi symbol/file này sẽ ảnh hưởng đến những đâu? |
| `graphify_tests_for` | File test nào đang cover symbol/file này? |
| `graphify_trace` | Lần theo luồng gọi giữa 2 điểm (VD: Frontend → Gateway → Microservice) |
| `graphify_file_neighbors` | Xem các file liên kết trực tiếp quanh 1 file |
| `graphify_imports_exports` | Kiểm tra dependency import/export của module |
| `graphify_patterns` | Tìm coding pattern lặp lại trong repo (guard, cache, Kafka helper...) |
| `graphify_rank_files` | Xếp hạng file kết nối nhiều nhất (hotspot cần cẩn trọng khi sửa) |
| `recall` / `remember` | Đọc / ghi ghi chú kiến trúc vào Memory của team |

---

## 4. Checklist Bảo Mật & Swagger Khi Rà Soát API Gateway Bằng Graphify

Khi dùng `/abc-graphify` để audit hoặc bảo trì `backend/apps/api-gateway`:
1. Kiểm tra `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(...)` tường minh (lưu ý `RolesGuard` chỉ chặn khi có `@Roles`).
2. Xác nhận **Swagger UI** đồng bộ với guard:
   - Có `@ApiTags(...)` để không rơi vào nhóm `default`.
   - Có `@ApiBearerAuth()` trên class (nếu toàn bộ route yêu cầu JWT) hoặc trên từng method private (nếu controller trộn public & private như `prescription`, `order`, `feedback`, `medicine`).
3. Truy vết caller trên `frontend/` & `mobile/` bằng `graphify_callers` trước khi siết quyền một route (tránh khóa nhầm route đang phục vụ khách hàng như `GET /api/branches` hoặc `OptionalJwtAuthGuard`).
4. Đối chiếu microservice phía sau qua `graphify_trace` để phát hiện gọi HTTP trực tiếp lệch chuẩn Kafka-only.

---

## 5. Mẫu Câu Lệnh Nhanh Cho Developer
- *"/abc-graphify sửa `sendKafkaMessage` ảnh hưởng những file và test nào?"*
- *"/abc-graphify truy vết luồng `PrescriptionController` sang `ai-service` và `inventory-service`."*
- *"/abc-graphify tìm các hotspot nhiều kết nối nhất trong `api-gateway` trước khi refactor."*
- *"/abc-graphify kiểm tra caller của `GET /api/branches` ở web và mobile trước khi đổi `@Roles`."*
