---
trigger: always_on
---

comment code bằng tiếng việt

- **Quy tắc Bắt Buộc Viết Git Commit Bằng Tiếng Anh, Nghiêm Cấm Commit Bằng Tiếng Việt (English-Only Git Commit Policy):**
  + Toàn bộ thông điệp commit (`git commit -m "..."`) **BẮT BUỘC PHẢI VIẾT BẰNG TIẾNG ANH 100%** theo chuẩn Conventional Commits (ví dụ: `feat(warehouse): ...`, `fix(admin): ...`, `refactor(purchase): ...`, `test(api-gateway): ...`).
  + Tuyệt đối **CẤM** viết commit message bằng Tiếng Việt (kể cả Tiếng Việt có dấu hay không dấu).
  + Lưu ý phân biệt rõ ràng: Chú thích mã nguồn (code comments) viết bằng Tiếng Việt, nhưng thông điệp commit trên Git bắt buộc 100% bằng Tiếng Anh.

- **Quy tắc Kẹp Bài Test Bắt Buộc Khi Viết Code Mới (Test-Coupled Mandate):**
  + Khi viết bất kỳ hàm, Service (`*.service.ts`) hoặc Controller (`*.controller.ts`) mới nào, **BẮT BUỘC PHẢI VIẾT KÈM FILE TEST (`*.spec.ts`) TƯƠNG ỨNG NGAY TRONG CÙNG LƯỢT PHÁT TRIỂN / COMMIT**.
  + **Vị trí đặt file test Backend (Bắt buộc):** Toàn bộ file test backend (`*.spec.ts`, `*.test.ts`) **BẮT BUỘC đặt trong `backend/test/<service>/...`** (tương ứng cấu trúc service/module). Tuyệt đối **CẤM** viết hoặc đặt file kiểm thử bên trong `backend/apps/` (`backend/apps/*/src/**`).
  + Tuyệt đối không commit mã nguồn nghiệp vụ mới mà thiếu bài test (Chính sách Zero Untested Code).
  + Mọi bài test kẹp vào phải phân chia rõ ràng đủ 3 nhóm giá trị chuẩn Guideline:
    1. `[Normal Values]`: Luồng nghiệp vụ chuẩn, thành công.
    2. `[Boundary Values]`: Giá trị biên, tối thiểu, tối đa, 0, 1 đơn vị, race-condition, idempotency chống trùng lặp.
    3. `[Abnormal Values]`: Dữ liệu dị thường, rỗng, sai định dạng, tấn công giả mạo, ngoại lệ.

- **Quy tắc Điểm Dừng Bắt Buộc - Chỉ Dừng Ở `git status`, Cấm Tự Động Push Code (Manual Push Only Policy):**
  + Agent / AI **TUYỆT ĐỐI CẤM** tự ý chạy lệnh `git push` dưới bất kỳ hình thức nào (kể cả push thông thường, `git push origin <branch>`, hay `git push --force`).
  + Sau khi hoàn tất viết code, refactor và chạy kiểm thử thành công, Agent **BẮT BUỘC CHỈ DỪNG LẠI Ở `git status`**.
  + Mọi thao tác đẩy code lên remote repository (GitHub) **HOÀN TOÀN ĐỂ DEVELOPER TRONG TEAM KIỂM TRA LẦN CUỐI VÀ THỰC HIỆN BẰNG TAY (MANUAL PUSH)**.

- **Quy tắc Nghiêm Cấm Force-Push (Zero Force-Push Policy):**
  + Tuyệt đối **CẤM** sử dụng các lệnh force-push (`git push --force`, `git push -f`, `git push --force-with-lease`) lên bất kỳ nhánh nào trên remote repository (kể cả nhánh cá nhân, feature, fix hay nhánh chính).
  + Mọi sửa đổi, cập nhật mã nguồn, refactor hoặc hotfix sau khi đã push bắt buộc phải tạo commit mới bổ sung bình thường (`git commit -m "..."`), không được ghi đè lịch sử commit bằng `git commit --amend` kèm `git push --force`.
  + Bảo toàn tính toàn vẹn của lịch sử Git, tránh gây xung đột mã nguồn hoặc làm mất code của các thành viên khác trong nhóm.

- **Quy tắc Bắt Buộc Phân Trang & Chặn Tràn Tải Kafka 1MB (Mandatory Pagination & Kafka Payload Ceiling):**
  + Tuyệt đối **CẤM** viết các hàm query danh sách dạng `findAll()` hoặc `.find().exec()` quét sạch toàn bộ collection mà không có `.limit()` và `.lean()`.
  + Mọi API trả danh sách (Dược phẩm, Đơn hàng, Phiếu nhập kho GRN, Đơn đặt hàng PO, Đề xuất PR, Chuyển kho...) bắt buộc phải hỗ trợ phân trang (`page`, `limit` mặc định 20, trần tối đa 100).
  + Đảm bảo gói tin JSON phản hồi qua Kafka broker luôn < 1MB, triệt tiêu hoàn toàn nguy cơ broker drop message gây lỗi `HTTP 504 Gateway Timeout`.

- **Quy tắc Bắt Buộc Đánh Index Sắp Xếp (Mandatory Sort Index Policy):**
  + Mọi trường dùng để `.sort()` trong MongoDB (đặc biệt là `{ createdAt: -1 }`, `{ status: 1 }`, `{ timestamp: -1 }`) bắt buộc phải được khai báo Index trong Mongoose Schema (`@Prop({ index: true })` hoặc `schema.index(...)`).
  + Tuyệt đối **CẤM** gọi lệnh `createIndex` runtime trực tiếp trong luồng xử lý request/service làm nghẽn kết nối database.

- **Quy tắc Thứ Tự Định Tuyến & Kiểm Định ObjectId (Route Ordering & ObjectId Validation):**
  + Toàn bộ các route tĩnh (`@Get('categories')`, `@Get('payroll/current')`, `@Get('filters')`) **BẮT BUỘC PHẢI KHAI BÁO TRƯỚC** các route có tham số động (`@Get(':id')`).
  + Route `@Get(':id')` bắt buộc phải có kiểm tra định dạng MongoDB ObjectId 24 ký tự (`!/^[0-9a-fA-F]{24}$/.test(id)`) và ném `BadRequestException` (HTTP 400), tuyệt đối không để lọt chuỗi sai định dạng vào Mongoose `findById` gây crash `CastError` (HTTP 500).

- **Quy tắc Chuẩn Hóa Mã Lỗi RpcException (Standardized RpcException Payload):**
  + Khi microservice ném lỗi nghiệp vụ qua Kafka bằng `new RpcException(...)`, **BẮT BUỘC PHẢI ĐÍNH KÈM `statusCode`** (ví dụ: `statusCode: 404` khi không tìm thấy thực thể, `statusCode: 400` khi dữ liệu sai, `statusCode: 409` khi conflict dữ liệu).
  + Tuyệt đối không chỉ ném `{ message }` thiếu `statusCode` khiến Gateway mặc định fallback thành HTTP 500 Internal Server Error.

- **Quy tắc Bảo Mật Toàn Diện - Mặc Định Khóa & Fail-Closed (Comprehensive Security & Zero-Trust Policy):**
  + **1. Mặc định khóa (Default-Deny Auth & RBAC):**
    - Mọi endpoint ghi (`POST`, `PUT`, `PATCH`, `DELETE`) và mọi `GET` trả dữ liệu nội bộ, cá nhân, tài chính, y tế, báo cáo **BẮT BUỘC** gắn `@UseGuards(JwtAuthGuard, RolesGuard)` kèm `@Roles(...)` ở cấp class hoặc method (nếu là thao tác tự phục vụ của chính khách hàng như giỏ hàng, hồ sơ cá nhân, đặt đơn online thì tối thiểu bắt buộc `@UseGuards(JwtAuthGuard)`).
    - **KHÔNG BAO GIỜ** coi việc "UI đã ẩn nút hoặc redirect login" là biện pháp bảo mật — mọi ràng buộc phải được cưỡng chế tại Backend API Gateway.
    - **TUYỆT ĐỐI CẤM** gỡ `JwtAuthGuard` để chuyển sang `OptionalJwtAuthGuard` vì tiện test hoặc tiện gọi từ Mobile. `OptionalJwtAuthGuard` chỉ được phép dùng cho luồng Guest thực sự được duyệt nghiệp vụ (ví dụ xem thông tin công khai có che PII); **CẤM** dùng `OptionalJwtAuthGuard` cho các API tạo/sửa đơn hàng, tạo link thanh toán, cộng/trừ điểm Loyalty, dùng voucher, upload file, quản trị kho/nhân sự/tài chính.
    - Khi viết `@UseGuards(...)` ở method con trong class đã có `@UseGuards(JwtAuthGuard, RolesGuard)`, **phải giữ nguyên `RolesGuard` và khai báo `@Roles(...)` hẹp hơn hoặc tương đương**, tránh vô tình mở rộng quyền.
  + **2. Chống IDOR / BOLA & Mass Assignment (Chỉ tin danh tính từ JWT):**
    - Với người dùng không phải nhân sự có thẩm quyền, **TUYỆT ĐỐI CẤM** tin `userId`, `ownerId`, `patientPhone`, `email`, `branchId`, `role`, `soldBy`, `approvedBy` gửi lên từ `@Body()`, `@Query()`, hay `@Param()`. Bắt buộc lấy trực tiếp và **luôn ghi đè** từ `req.user` (đã xác thực JWT).
    - Mọi thao tác đọc/sửa/xóa tài nguyên cá nhân (đơn hàng, giỏ hàng, wishlist, feedback, review, thông báo, `pushToken`, lịch sử tìm kiếm, hồ sơ y tế) **bắt buộc** đối soát quyền sở hữu (`resource.userId === req.user.sub` hoặc đúng phạm vi `branchId` đối với nhân sự).
    - **Tính toán phía Server (Server-Side Integrity):** Giá bán, tạm tính, chiết khấu thành viên, giảm giá voucher, điểm thưởng/tiêu điểm Loyalty, tổng thanh toán **bắt buộc** được server truy vấn và tính lại từ DB; khi cộng điểm hoặc phát voucher từ hành vi như Feedback phải đối soát bản ghi đơn hàng có thật, hợp lệ và thuộc đúng người gửi.
    - **DTO Whitelisting:** Mọi `@Body()`, `@Query()` phải dùng class DTO có `class-validator` (`whitelist: true`, `forbidNonWhitelisted: true`). Tuyệt đối **CẤM** dùng `@Body() body: any` rồi spread thẳng `{ ...body }` vào Mongoose `create()`/`updateOne()` (chống Mass Assignment tự gán `role: 'admin'`, `paymentStatus: 'PAID'`, v.v.).
  + **3. Fail-Closed cho Webhook, IoT & Giao tiếp nội bộ:**
    - Mọi endpoint **Webhook bên thứ ba** (PayOS, Resend/Svix, ngân hàng...) **bắt buộc** xác thực chữ ký mật mã (HMAC/Svix/SDK verify) trên raw body bằng so sánh hằng thời gian (`crypto.timingSafeEqual`) và chống phát lại (Idempotency theo `transactionId`/`eventId` + cửa sổ thời gian).
    - Mọi endpoint **IoT / Thiết bị / Bridge** (`sensor`, `pos-scanner-bridge`, internal endpoints) **bắt buộc** xác thực API key (`X-Device-Key`, `X-Internal-Token`) hoặc token phiên ký ngắn hạn.
    - **Nguyên tắc Fail-Closed bất biến:** **CẤM** viết kiểu fail-open `if (process.env.SECRET_KEY) { verify(); }` (chưa set env thì cho qua). Nếu thiếu biến môi trường secret hoặc thiếu/sai chữ ký, **BẮT BUỘC từ chối ngay (`401 Unauthorized` hoặc `503 Service Unavailable`)**.
    - **Zero Backdoor / Secret Hygiene:** Cấm hardcode fallback secret ở production; các endpoint debug/demo (`demo-token`, `test-push`, `test-iot-alert`) phải mặc định **tắt/chặn 403** ở production và chỉ bật rõ ràng bằng cờ env (`ENABLE_DEMO_TOKEN=true`) ở dev hoặc khóa chặt RBAC `admin`.
  + **4. Chống Injection, XSS, SSRF, Path Traversal & Lộ PII:**
    - **NoSQL Injection & ReDoS:** Không truyền object chưa làm sạch từ client vào filter MongoDB (`$ne`, `$gt`, `$where`, `$regex`); bắt buộc escape ký tự đặc biệt trước khi tạo regex tìm kiếm.
    - **XSS & Open Redirect:** Không nội suy trực tiếp input chưa escape vào HTML response (callback, email template); mọi URL chuyển hướng do client truyền (`returnUrl`, `cancelUrl`, `redirect`) bắt buộc kiểm tra theo **allowlist domain/scheme hợp lệ**.
    - **SSRF & Path Traversal:** Cấm `fetch(url)` trực tiếp từ input người dùng nếu chưa qua allowlist host/protocol và chặn IP nội bộ (`127.0.0.1`, `localhost`, `169.254.169.254`, `10.x`, `172.16-31.x`, `192.168.x`); mọi thao tác file phải dùng `path.basename` và xác nhận `resolvedPath.startsWith(allowedDir)`.
    - **Upload File An toàn:** Kiểm tra allowlist MIME type + phần mở rộng + giới hạn dung lượng (`limits.fileSize`), chặn file thực thi/HTML/SVG nguy hiểm; phân quyền rõ cho endpoint upload S3/Cloudinary.
    - **Bảo vệ Bí mật & PII:** Cấm commit `.env`, API keys, mật khẩu, private keys; cấm log hoặc trả về `password`, `salt`, `refreshToken`, `twoFactorSecret`, stack trace. Với endpoint tra cứu công khai có chủ đích (như quét QR hóa đơn), **bắt buộc mask PII** (che tên, SĐT, xóa địa chỉ).
  + **5. Chống Spam, Brute-Force & Đốt Quota (Rate Limiting & Timeout):**
    - Các API public hoặc tốn chi phí cao (`login`, `register`, `forgot-password`, `reset-password`, `verify-email`, `2fa`, `biometrics`, AI `scan`/`chat`/`transcribe`/`symptom-consult`, `orders`, `vouchers/validate`, `rfq-portal/:token`, `pos-scanner-bridge`, `reviews/:id/helpful`) **bắt buộc** áp dụng rate limiting (ưu tiên Redis counter), timeout (`AbortController`) và giới hạn kích thước request.
    - Token **Magic Link** công khai (`rfq-portal/:token`) phải sinh bằng CSPRNG đủ mạnh (`>= 32` bytes), có hạn dùng (`deadline`), và khóa dùng 1 lần sau khi nộp.
  + **6. Bảo mật Realtime (WebSocket/SSE), CORS & Frontend/Mobile:**
    - **Socket.IO / SSE:** Xác thực JWT khi handshake trước khi cho phép join room (`admin`, `warehouse`, `branch-{branchId}`, `user-{userId}`); không broadcast dữ liệu nhạy cảm/PII ra toàn cục (`server.emit`).
    - **CORS & Security Headers:** Ở môi trường production **cấm** cấu hình CORS mở rộng phản hồi mọi origin kèm `credentials: true`; phải khai báo allowlist origin cụ thể và bật security headers (`helmet`).
    - **Frontend & Mobile:** Cấm dùng `dangerouslySetInnerHTML` với nội dung chưa sanitize; cấm lưu secrets/API key quản trị trong mã nguồn client.
  + **7. Bảo mật Nghiệp vụ Y tế (GPP/Rx), Audit Log & Kiểm thử Bảo mật:**
    - Chặn tuyệt đối mua thuốc kê đơn (Rx) qua luồng trực tuyến (`ONLINE`); mọi đơn `PRESCRIPTION` / `RETAIL` phải có dược sĩ đăng nhập và xác thực ca trực hợp lệ (`verify_active_shift`).
    - Mọi hành động nhạy cảm (đổi quyền, ban/approve nhân sự, sửa giá/kho, `override` thanh toán, xuất báo cáo/audit-log, duyệt đơn kê đơn) **bắt buộc** gắn `@AuditLogAction(...)`.
    - **Security Test Mandate:** Trong mục `[Abnormal Values]` của file `*.spec.ts` đi kèm mọi Controller/API mới hoặc sửa đổi, **bắt buộc** có test chứng minh: không có token → `401`, sai role / IDOR tài nguyên người khác → `403`, thiếu/sai webhook signature hoặc device key (kể cả khi chưa set env) → `401`/`503`, dữ liệu giả mạo/injection → `400` hoặc bị chặn.
    - **Supply Chain Hygiene:** Không tự ý cài package lạ; kiểm tra `git status` để chắc chắn không lọt `.env` hay credentials trước khi commit.

