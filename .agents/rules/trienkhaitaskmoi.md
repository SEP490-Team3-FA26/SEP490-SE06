---
trigger: always_on
---
# Hướng Dẫn Phát Triển Toàn Diện (Fullstack Implementation Playbook) - v2.0

## Kiến Trúc Microservices: API Gateway + Kafka + Redis + MongoDB + React 19 Web + Expo Mobile


> [!CAUTION]
> **Quy định bất biến:**
>
> 1. Tuyệt đối **không** được gọi API HTTP trực tiếp giữa các microservice nội bộ, mọi giao tiếp liên dịch vụ **bắt buộc** phải đi qua **Kafka**.
> 2. Frontend Web và Mobile tuyệt đối **không** kết nối trực tiếp vào Database hoặc Microservice, mọi HTTP request **bắt buộc** phải đi qua **API Gateway** (`/api/...`).
> 3. Nắm vững bản chất **Event-Driven qua Kafka**: Các tác vụ Ghi (Create, Update, Delete) trả về **HTTP 202 ACCEPTED** - không được giả định là đã ghi xong vào DB ngay trong mili-giây đầu tiên.
> 4. **Ngôn ngữ chú thích mã nguồn (Code Comments):** Toàn bộ code comments (`//`, `/* */`, JSDoc) **viết bằng Tiếng Việt 100%** theo quy chuẩn dự án WDP301/SEP490 để toàn bộ đội ngũ dễ dàng đọc hiểu, chuyển giao và đối soát nghiệp vụ y tế.
> 5. **Quy tắc Kẹp Bài Test Bắt Buộc (Test-Coupled Mandate):** Tuyệt đối **không** được commit mã nguồn mới (Service, Controller, hàm nghiệp vụ mới) mà không có file test đi kèm (`*.spec.ts` hoặc `*.test.ts`). **Toàn bộ file test Backend BẮT BUỘC đặt trong `backend/test/<service>/...`; tuyệt đối CẤM viết hoặc đặt file kiểm thử bên trong `backend/apps/` (`backend/apps/*/src/**`).** Mọi bài test kẹp vào bắt buộc phải phân loại đầy đủ 3 nhóm giá trị chuẩn: `[Normal Values]`, `[Boundary Values]`, `[Abnormal Values]`. Vi phạm quy tắc này sẽ bị chặn ngay tại cổng kiểm tra Test Rules của CI/CD.
> 6. **Cấm sử dụng thông báo của Google & OS (No Google / OS / Browser Notifications):** Tuyệt đối **không** được sử dụng thông báo của Google (Google Notifications, FCM) hay thông báo của hệ điều hành / trình duyệt (`Notification.requestPermission()`, Web Notification API, native OS push). Mọi thông báo trong hệ thống **bắt buộc** phải sử dụng thông báo nội bộ trong ứng dụng (In-app Notifications qua Socket.IO, Toast, Dropdown thông báo).
> 7. **Điểm dừng bắt buộc & Tuyệt đối cấm tự động Push code (Stop at git status / Manual Push Only):** Agent tuyệt đối **không** được tự ý chạy lệnh `git push` dưới bất kỳ hình thức nào (bao gồm cả `git push` thông thường và force-push `git push --force`). Sau khi hoàn thành code, kẹp test và kiểm tra chất lượng đạt 100%, Agent **bắt buộc chỉ dừng lại ở lệnh `git status`**. Quyền quyết định kiểm tra lần cuối và đẩy code lên GitHub hoàn toàn thuộc về lập trình viên trong đội ngũ thực hiện bằng tay (Manual Push).
> 8. **Tuyệt đối nghiêm cấm Force-Push (Zero Force-Push Policy):** Tuyệt đối **không** được thực hiện force-push (`git push --force`, `git push -f`, `git push --force-with-lease`) trên bất kỳ nhánh nào. Mọi sửa đổi, cập nhật, refactor hoặc hotfix sau khi đã push lên remote bắt buộc phải tạo commit bổ sung mới thông thường (`git commit -m`), bảo toàn 100% lịch sử Git và tránh xung đột mã nguồn của cả đội ngũ.
> 9. **Quy tắc Bắt Buộc Phân Trang & Chặn Tràn Tải Kafka 1MB (Mandatory Pagination & Kafka 1MB Ceiling):** Tuyệt đối **CẤM** viết các hàm query danh sách dạng `findAll()`, `.find().exec()` quét sạch toàn bộ collection mà không có `.limit()` và `.lean()`. Mọi API `Read All` danh sách (PR, PO, GRN, Chuyển kho, Thuốc, Đơn hàng...) bắt buộc phải hỗ trợ phân trang (`page`, `limit` mặc định 20, trần tối đa 100). Đảm bảo gói tin JSON phản hồi qua Kafka broker luôn < 1MB, triệt tiêu 100% nguy cơ broker drop message gây lỗi `HTTP 504 Gateway Timeout`.
> 10. **Quy tắc Bắt Buộc Khai Báo Index Sắp Xếp (Mandatory Sort Index Policy):** Mọi trường dùng để `.sort()` trong MongoDB (như `{ createdAt: -1 }`, `{ status: 1 }`, `{ timestamp: -1 }`) bắt buộc phải được đánh Index trong Mongoose Schema (`@Prop({ index: true })` hoặc `schema.index(...)`). Tuyệt đối **CẤM** gọi lệnh `createIndex` runtime trực tiếp trong luồng xử lý request.
> 11. **Quy tắc Thứ Tự Định Tuyến & Kiểm Định ObjectId (Route Ordering & ObjectId Guard):** Toàn bộ các route tĩnh (`@Get('categories')`, `@Get('payroll/current')`, `@Get('filters')`) **BẮT BUỘC PHẢI KHAI BÁO TRƯỚC** các route có tham số động (`@Get(':id')`). Route `@Get(':id')` bắt buộc phải có Regex validation kiểm tra ObjectId 24 ký tự (`!/^[0-9a-fA-F]{24}$/.test(id)`) và ném `BadRequestException` (HTTP 400), tuyệt đối không để lọt chuỗi sai định dạng vào Mongoose `findById` gây crash `CastError` (HTTP 500).
> 12. **Quy tắc Chuẩn Hóa Mã Lỗi RpcException (Standardized RpcException Payload):** Khi microservice ném lỗi nghiệp vụ qua Kafka bằng `new RpcException(...)`, **BẮT BUỘC PHẢI ĐÍNH KÈM `statusCode`** (ví dụ: `statusCode: 404` khi không tìm thấy, `statusCode: 400` khi dữ liệu sai, `statusCode: 409` khi conflict dữ liệu), tuyệt đối không chỉ ném `{ message }` làm Gateway fallback thành HTTP 500.
> 13. **Quy tắc Bắt Buộc Viết Git Commit Bằng Tiếng Anh, Nghiêm Cấm Commit Bằng Tiếng Việt (English-Only Git Commit Policy):** Toàn bộ commit message (`git commit -m "..."`) **bắt buộc phải viết bằng Tiếng Anh 100%** theo chuẩn Conventional Commits (ví dụ: `feat(...)`, `fix(...)`, `refactor(...)`, `test(...)`, `docs(...)`). Tuyệt đối **CẤM** viết commit message bằng Tiếng Việt (kể cả có dấu hay không dấu). Lưu ý phân biệt: Code comments (`//`, `/* */`) viết bằng Tiếng Việt, nhưng Git commit messages bắt buộc 100% bằng Tiếng Anh.
> 14. **Quy tắc Bảo Mật Mặc Định Khóa & Fail-Closed (Default-Deny Auth/RBAC & Fail-Closed Policy):**
>     - **Mọi API Gateway Controller mới** mặc định **BẮT BUỘC** gắn `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(...)` (chỉ dùng riêng `@UseGuards(JwtAuthGuard)` cho API tự phục vụ của chính user đang đăng nhập). **Không** được coi việc UI chặn login là bảo mật thay cho Backend.
>     - **Cấm** dùng `OptionalJwtAuthGuard` cho mọi API thay đổi dữ liệu tiền tệ, đơn hàng, thanh toán, điểm Loyalty, voucher, upload file, nhân sự, kho bãi, tài chính.
>     - **Chống IDOR & Mass Assignment:** Cấm tin `userId`, `phone`, `email`, `branchId`, `role` từ `@Body()`/`@Query()`/`@Param()` khi caller không phải nhân sự có thẩm quyền — luôn ghi đè từ `req.user`. Mọi `@Body()` nhạy cảm phải dùng DTO `class-validator` (`whitelist: true`, `forbidNonWhitelisted: true`); cấm spread thẳng `@Body() any` vào DB. Mọi giá tiền, chiết khấu, điểm thưởng phải tính lại trên server.
>     - **Fail-Closed cho Webhook & IoT:** Mọi webhook (PayOS, Resend/Svix...) và ingest IoT/Bridge (`sensor`, `pos-scanner-bridge`) **bắt buộc** verify chữ ký/API key bằng `crypto.timingSafeEqual` và idempotency chống replay; **tuyệt đối CẤM** viết kiểu `if (process.env.KEY) { verify(); }` — thiếu env secret phải từ chối `401`/`503`.
>     - **OWASP & Realtime Hygiene:** Chống NoSQL Injection, XSS (escape HTML callback/email), Open Redirect (allowlist `returnUrl`/`cancelUrl`), SSRF (chặn IP nội bộ), Path Traversal (`path.basename` + kiểm tra prefix), validate MIME/size khi upload file, rate-limit cho API public/AI tốn quota, xác thực JWT handshake cho Socket.IO/SSE, cấm CORS wildcard kèm `credentials: true` ở production, cấm hardcode secrets hoặc lộ PII/password/token trong response & log.
>     - **Security Tests bắt buộc:** Trong file `*.spec.ts` đi kèm, nhóm `[Abnormal Values]` phải test tối thiểu: thiếu token (`401`), sai role/IDOR (`403`), thiếu/sai secret/signature kể cả khi env rỗng (`401`/`503`), payload dị thường (`400`). Chi tiết đầy đủ xem tại `.agents/rules/sep.md`.

---

## 1. Hệ Thống Quy Ước Đặt Tên & Phân Nhóm API (API Grouping & Naming Standards)

Hệ thống API được phân nhóm theo **Domain-Driven Bounded Context** để đảm bảo tính module hóa cao, bảo trì dễ dàng và không xung đột định tuyến.

### 1.1. Phân Nhóm Endpoint REST API (API Gateway)

Mọi API Endpoint đều có cấu trúc:

```
/api/<group>/[sub-resource]/[:id]/[action]
```

| Nhóm Domain (Group)                 | Tiền tố (Prefix)                                                                                             | Trách nhiệm nghiệp vụ                                                                                                                  | Danh sách Endpoints chính                                                                                                                                                                                                                                        |
| :----------------------------------- | :------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **🔐 Auth & Identity**         | `/api/auth`                                                                                                  | Đăng nhập, đăng ký, refresh token, đổi mật khẩu, profile cá nhân                                                               | `POST /api/auth/loginPOST /api/auth/register``GET /api/auth/profilePUT /api/auth/profile``POST /api/auth/change-password`                                                                                                                                        |
| **👥 User & HR**               | `/api/users/api/admin/employees`                                                                             | Quản lý người dùng, nhân sự chi nhánh, phân quyền RBAC, nhật ký Audit                                                          | `GET /api/admin/employeesPOST /api/admin/employees``PUT /api/admin/employees/:id/banPUT /api/admin/employees/:id/approve``GET /api/users/audit-logs`                                                                                                             |
| **🏢 Branch & Facility**       | `/api/branches`                                                                                              | Quản lý danh sách chi nhánh, cơ sở bán lẻ trong chuỗi nhà thuốc                                                                 | `GET /api/branchesPOST /api/branches``PUT /api/branches/:idDELETE /api/branches/:id`                                                                                                                                                                             |
| **💊 Inventory & Pharmacy**    | `/api/medicines/api/inventory-checks``/api/stock-transfers/api/sensors`                                      | Dược phẩm (SKU), tra cứu Barcode GS1, sơ đồ kho GSP, kiểm kê kho, chuyển kho liên chi nhánh, telemetry IoT                     | `GET /api/medicinesGET /api/medicines/barcode/:barcode``POST /api/medicinesPUT /api/medicines/:id``POST /api/inventory-checksPOST /api/inventory-checks/:id/complete``GET /api/stock-transfersPOST /api/stock-transfers/:id/receive``GET /api/sensors/telemetry` |
| **📦 Procurement (Mua hàng)** | `/api/quotas/api/suppliers``/api/purchase-requisitions/api/purchase-orders``/api/goods-receipts/api/pricing` | Hạn mức ngân sách, nhà cung cấp GDP, đơn đề xuất (PR), đặt hàng NCC (PO), nghiệm thu nhập kho (GRN), bảng giá chi nhánh | `GET /api/quotas/summaryPOST /api/quotas``GET /api/suppliersPOST /api/suppliers``POST /api/purchase-requisitionsPOST /api/purchase-orders/auto-route``POST /api/goods-receipts/:id/approveGET /api/pricing/:branchId`                                            |
| **🛒 Sales & Customer**        | `/api/orders/api/sales``/api/vouchers/api/users/cart``/api/prescriptions`                                    | Đơn hàng bán lẻ/online, cổng PayOS VietQR, voucher khuyến mãi, giỏ hàng, tư vấn toa thuốc AI                                  | `POST /api/ordersPOST /api/orders/payos-link``GET /api/orders/check/:orderCodeGET /api/orders/my-orders``GET /api/vouchersPOST /api/vouchers/validate``POST /api/prescriptions/symptom-consult`                                                                  |
| **📊 Reports & BI**            | `/api/reports/api/finance`                                                                                   | Thống kê doanh thu toàn chuỗi, dự báo nhu cầu (AI Forecast), tài chính, anomaly detection                                         | `GET /api/reports/dashboard/summaryGET /api/reports/seasonal-analysis``GET /api/reports/ai-forecastGET /api/finance/daily-summary`                                                                                                                               |
| **🔔 Notifications**           | `/api/notifications`                                                                                         | Quản lý thông báo người dùng theo role và chi nhánh                                                                               | `GET /api/notifications/mePATCH /api/notifications/:id/read``PATCH /api/notifications/mark-all-readGET /api/notifications/unread-count`                                                                                                                          |

### 1.2. Quy Chuẩn HTTP Method & Mã Trạng Thái

| HTTP Method | Thao tác CRUD                     | Mã HTTP Gateway              | Ý nghĩa & Cách Frontend xử lý                                                                                                              |
| :---------- | :--------------------------------- | :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`     | **Read One / Read All**      | `200 OK`                    | Nhận trực tiếp dữ liệu (từ Redis Cache hoặc Database). Hiển thị ngay lên giao diện.                                                  |
| `POST`    | **Create (Đồng bộ)**      | `201 Created` / `200 OK`  | Nhận về thực thể vừa tạo (chỉ áp dụng cho API nghiệp vụ khép kín, tính tiền, xác thực).                                        |
| `POST`    | **Create (Bất đồng bộ)** | `202 Accepted`              | Gateway đẩy sự kiện vào Kafka. Trả về `{ status: 'Accepted', message: '...' }`. Cập nhật Optimistic UI hoặc báo Toast tiếp nhận. |
| `PUT`     | **Update (Bất đồng bộ)** | `202 Accepted` / `200 OK` | Gateway đẩy sự kiện cập nhật vào Kafka và xóa Redis Cache. Frontend thông báo thành công và re-fetch sau 500ms - 1s.              |
| `PATCH`   | **Update Trạng thái**      | `200 OK`                    | Dùng khi cập nhật một phần hoặc chuyển đổi trạng thái (`/read`, `/approve`, `/status`).                                        |
| `DELETE`  | **Delete (Bất đồng bộ)** | `202 Accepted` / `200 OK` | Gateway đẩy sự kiện xóa vào Kafka và xóa Redis Cache. Xóa tạm trên UI và re-fetch.                                                  |

### 1.3. Quy Chuẩn Đặt Tên Topic Kafka (Message-Driven Standards)

Topic Kafka tuân thủ cấu trúc phân nhóm Domain-Driven:

* **Đối với sự kiện một chiều (Event-Driven - dùng `emit()`):**
  - Mẫu: `<entity>.event.<action>` hoặc `<domain>.<entity>.event.<action>`
  - Ví dụ: `product.event.create`, `quota.event.create`, `quota.event.update`, `quota.event.delete`, `auth.event.logout`, `sensor.telemetry.ingest`
* **Đối với yêu cầu trả về dữ liệu (Request-Response - dùng `send()`):**
  - Mẫu: `<domain>.<entity>.<action>`
  - Ví dụ: `product.get.by.id`, `product.get.all`, `inventory.medicine.list`, `supplier.get_all`, `supplier.get_by_id`, `orders.create`, `user.branch.list`
* **Phân nhóm tiền tố theo Microservices (Bounded Context):**
  - `inventory.*` : `inventory-service` lắng nghe và xử lý.
  - `user.*` : `user-service` lắng nghe và xử lý.
  - `supplier.*` : `supplier-service` lắng nghe và xử lý.
  - `orders.*` : `orders-service` lắng nghe và xử lý.
  - `auth.*` : `auth-service` lắng nghe và xử lý.
  - `ai.*` : `ai-service` lắng nghe và xử lý.
  - `quota.*` : Service Hạn mức ngân sách xử lý.

### 1.4. Quy Chuẩn Phân Nhóm Thư Mục Services Phía Frontend & Mobile

Cấu trúc thư mục Services trên cả Web (`frontend/src/services/`) và Mobile (`mobile/src/services/`) ánh xạ 1-1 với Bounded Context:

```
src/services/
├── core/                  # HTTP Client, Axios instance, Interceptors, Base config
│   └── api.ts
├── auth/                  # Authentication, Profile, Session
│   └── auth.service.ts
├── admin/                 # Quản trị nhân viên, phân quyền, chi nhánh
│   ├── branch.service.ts
│   └── employee.service.ts
├── inventory/             # Dược phẩm, Sơ đồ kho, Kiểm kê, Chuyển kho, IoT
│   ├── medicine.service.ts
│   ├── inventoryCheck.service.ts
│   ├── stockTransfer.service.ts
│   ├── pricing.service.ts
│   └── sensorTelemetry.service.ts
├── purchase/              # Hạn mức ngân sách, Nhà cung cấp, PR, PO, GRN
│   ├── quota.service.ts
│   ├── supplier.service.ts
│   ├── purchaseRequisition.service.ts
│   ├── purchaseOrder.service.ts
│   └── goodsReceipt.service.ts
├── sales/                 # Đơn hàng, Giỏ hàng, Voucher, Đơn thuốc AI
│   ├── order.service.ts
│   ├── cart.service.ts
│   ├── voucher.service.ts
│   └── prescription.service.ts
├── report/                # Báo cáo doanh thu, Tồn kho an toàn, Dự báo
│   └── report.service.ts
└── notification/          # Thông báo in-app, Socket.IO listeners
    └── notification.service.ts
```

### 1.5. Quy Chuẩn Socket.IO Realtime Events

* **Phân nhóm phòng (Rooms):** `user-{userId}`, `branch-{branchId}`, `admin`, `warehouse`.
* **Sự kiện nghiệp vụ chuẩn:**
  - `pr_updated`, `new_pr_notification`, `pr_approved_notification`, `pr_rejected_notification`
  - `new_po_notification`
  - `grn_completed_notification`
  - `sensor:telemetry`, `sensor:alert`

---

## 2. Luồng Giao Tiếp Chuẩn Cho Các Tác Vụ (CRUD Protocols)

| Tác vụ (Operation)                  | Giao thức truyền thông                                    | Cơ chế Cache (Redis)                                                              |
| :------------------------------------ | :----------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| **Create (Tạo mới)**          | Event-Driven (Gateway `emit` -> Kafka -> Microservice)     | Chủ động cập nhật cache hoặc đợi đọc lần đầu.                          |
| **Read One (Đọc chi tiết)**  | Request-Response (Gateway `send` -> Kafka -> Microservice) | **Cache-Aside:** Kiểm tra Redis trước. Nếu Miss, gọi DB rồi lưu Redis. |
| **Read All (Đọc danh sách)** | Request-Response (Gateway `send` -> Kafka -> Microservice) | Query DB trực tiếp qua Kafka hoặc Cache ngắn hạn (TTL ngắn).                  |
| **Update (Cập nhật)**         | Event-Driven (Gateway `emit` -> Kafka -> Microservice)     | **Cache Eviction:** Xóa hoặc ghi đè cache cũ trên Redis ngay lập tức. |
| **Delete (Xóa)**               | Event-Driven (Gateway `emit` -> Kafka -> Microservice)     | **Cache Eviction:** Xóa hẳn key cache tương ứng khỏi Redis.             |

---

## 3. Mã Nguồn Mẫu Chuẩn Hóa Phía Backend (Entity: `Product`)

Dưới đây là mã nguồn quy chuẩn cho một Entity tên là `Product`. Dev Team có thể thay thế cụm từ `Product` bằng bất kỳ Entity nào khác (`Order`, `User`, `Voucher`, `Quota`...).

### 3.1. Controller API Gateway (`apps/api-gateway/src/controllers/product.controller.ts`)

```typescript
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Inject,
  OnModuleInit,
  HttpStatus,
  HttpCode,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../common/kafka.helper';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from '../decorators/roles.decorator';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

@ApiTags('📦 Products')
@ApiBearerAuth()
@Controller('api/products')
@UseGuards(JwtAuthGuard, RolesGuard) // Mặc định khóa toàn bộ Controller (Default-Deny)
export class ProductController implements OnModuleInit {
  private readonly CACHE_TTL = 3600000; // 1 giờ (mili-giây)

  constructor(
    @Inject('KAFKA_SERVICE') private readonly kafkaClient: ClientKafka,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.kafkaClient, [
      'product.get.by.id',
      'product.get.all',
    ]);
  }

  // ==========================================
  // CREATE - Bất đồng bộ (Event-Driven + RBAC + DTO)
  // ==========================================
  @Post()
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Tạo sản phẩm mới (Async Kafka Event)' })
  async createProduct(@Body() dto: CreateProductDto) {
    // Khai báo CreateProductDto bằng class-validator để chặn Mass Assignment
    this.kafkaClient.emit('product.event.create', JSON.stringify(dto));
    return {
      status: 'Accepted',
      message: 'Sự kiện tạo sản phẩm đã được gửi vào hàng đợi Kafka để xử lý!',
    };
  }

  // ==========================================
  // READ ALL - Đặt trước route động ':id' và bắt buộc phân trang
  // ==========================================
  @Get()
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy danh sách sản phẩm (Bắt buộc phân trang)' })
  async getAllProducts(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(Math.max(1, Number(limit) || 20), 100);
    return await sendKafkaMessage(this.kafkaClient, 'product.get.all', {
      page: safePage,
      limit: safeLimit,
    });
  }

  // ==========================================
  // READ ONE - Đồng bộ + Kiểm định ObjectId + Cache Layer
  // ==========================================
  @Get(':id')
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy chi tiết sản phẩm (Cache-Aside)' })
  async getProductById(@Param('id') id: string) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('Định dạng ID không hợp lệ (yêu cầu ObjectId 24 ký tự hex).');
    }

    const cacheKey = `product:${id}`;

    const cachedData = await this.cacheManager.get(cacheKey);
    if (cachedData) {
      console.log(`⚡ [Cache Hit] Lấy sản phẩm ${id} từ Redis`);
      return cachedData;
    }

    console.log(`❌ [Cache Miss] Lấy sản phẩm ${id} qua Kafka -> Database`);
    const product = await sendKafkaMessage(this.kafkaClient, 'product.get.by.id', id);

    if (product) {
      await this.cacheManager.set(cacheKey, product, this.CACHE_TTL);
    }
    return product;
  }

  // ==========================================
  // UPDATE - Bất đồng bộ (Event-Driven + RBAC + Evict Cache)
  // ==========================================
  @Put(':id')
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Cập nhật sản phẩm (Async Kafka Event + Evict Cache)' })
  async updateProduct(@Param('id') id: string, @Body() dto: UpdateProductDto) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('Định dạng ID không hợp lệ.');
    }
    const payload = { id, data: dto };
    this.kafkaClient.emit('product.event.update', JSON.stringify(payload));
    await this.cacheManager.del(`product:${id}`);

    return {
      status: 'Accepted',
      message: 'Yêu cầu cập nhật sản phẩm đang được xử lý ngầm!',
    };
  }

  // ==========================================
  // DELETE - Bất đồng bộ (Event-Driven + RBAC + Evict Cache)
  // ==========================================
  @Delete(':id')
  @Roles('admin', 'director')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Xóa sản phẩm (Async Kafka Event + Evict Cache)' })
  async deleteProduct(@Param('id') id: string) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('Định dạng ID không hợp lệ.');
    }
    this.kafkaClient.emit('product.event.delete', id);
    await this.cacheManager.del(`product:${id}`);

    return {
      status: 'Accepted',
      message: 'Yêu cầu xóa sản phẩm đã được tiếp nhận!',
    };
  }
}
```

---

### 3.2. Controller Microservice (`apps/products-service/src/product-ms.controller.ts`)

```typescript
import { Controller } from '@nestjs/common';
import { MessagePattern, EventPattern, Payload } from '@nestjs/microservices';
import { ProductMsService } from './product-ms.service';

@Controller()
export class ProductMsController {
  constructor(private readonly productService: ProductMsService) {}

  // =========================================================================
  // CONSUME EVENTS (Các tác vụ Ghi - Dùng EventPattern của cơ chế emit())
  // =========================================================================
  @EventPattern('product.event.create')
  async handleProductCreate(@Payload() data: string) {
    const dto = JSON.parse(data);
    await this.productService.create(dto);
    console.log('✅ [Microservice] Đã tạo thành công sản phẩm mới trong Database!');
  }

  @EventPattern('product.event.update')
  async handleProductUpdate(@Payload() payload: string) {
    const { id, data } = JSON.parse(payload);
    await this.productService.update(id, data);
    console.log(`✅ [Microservice] Đã cập nhật thành công sản phẩm ${id} trong Database!`);
  }

  @EventPattern('product.event.delete')
  async handleProductDelete(@Payload() id: string) {
    await this.productService.delete(id);
    console.log(`✅ [Microservice] Đã xóa thành công sản phẩm ${id} khỏi Database!`);
  }

  // =========================================================================
  // CONSUME MESSAGES (Các tác vụ Đọc - Dùng MessagePattern của cơ chế send())
  // =========================================================================
  @MessagePattern('product.get.by.id')
  async getProductById(@Payload() id: string) {
    return this.productService.findById(id);
  }

  @MessagePattern('product.get.all')
  async getAllProducts(@Payload() query: any) {
    return this.productService.findAll(query);
  }
}
```

---

### 3.3. Service Microservice (`apps/products-service/src/product-ms.service.ts`)

```typescript
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Product, ProductDocument } from './product.schema';

@Injectable()
export class ProductMsService {
  constructor(
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
  ) {}

  async create(data: any): Promise<Product> {
    const newProduct = new this.productModel(data);
    return newProduct.save();
  }

  async findById(id: string): Promise<Product> {
    const product = await this.productModel.findById(id).exec();
    if (!product) {
      throw new NotFoundException(`Product với ID ${id} không tồn tại!`);
    }
    return product;
  }

  // ==========================================
  // READ ALL - Phân trang bắt buộc & .lean() để bảo vệ Kafka Payload < 1MB
  // ==========================================
  async findAll(query: any = {}): Promise<Product[]> {
    const limit = Math.min(Math.max(1, Number(query?.limit) || 20), 100);
    const skip = Math.max(0, (Number(query?.page || 1) - 1) * limit);
    return this.productModel
      .find()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
  }

  async update(id: string, data: any): Promise<Product> {
    const updatedProduct = await this.productModel
      .findByIdAndUpdate(id, { $set: data }, { new: true })
      .exec();
    if (!updatedProduct) {
      throw new NotFoundException(`Không tìm thấy sản phẩm ${id} để cập nhật!`);
    }
    return updatedProduct;
  }

  async delete(id: string): Promise<void> {
    const result = await this.productModel.findByIdAndDelete(id).exec();
    if (!result) {
      throw new NotFoundException(`Không tìm thấy sản phẩm ${id} để xóa!`);
    }
  }
}
```

---

## 4. Mã Nguồn Mẫu Chuẩn Hóa Phía Frontend & Mobile

Dưới đây là cấu trúc mẫu 3 tầng hoàn chỉnh cho Frontend: **Service -> Custom Hook -> Component UI**.

### 4.1. Tầng 1: Service Layer (`src/services/inventory/product.service.ts`)

```typescript
import api from '../core/api';

export interface ProductData {
  _id?: string;
  id?: string;
  name: string;
  price: number;
  stock: number;
  category: string;
  sku?: string;
}

export interface AsyncAcceptedResponse {
  status: string;
  message: string;
}

export const productService = {
  async getProducts(params?: { search?: string; category?: string; page?: number; limit?: number }) {
    const response = await api.get('/api/products', { params });
    return response.data;
  },

  async getProductById(id: string): Promise<ProductData> {
    const response = await api.get(`/api/products/${id}`);
    return response.data;
  },

  async createProduct(data: Omit<ProductData, '_id' | 'id'>): Promise<AsyncAcceptedResponse> {
    const response = await api.post('/api/products', data);
    return response.data;
  },

  async updateProduct(id: string, data: Partial<ProductData>): Promise<AsyncAcceptedResponse> {
    const response = await api.put(`/api/products/${id}`, data);
    return response.data;
  },

  async deleteProduct(id: string): Promise<AsyncAcceptedResponse> {
    const response = await api.delete(`/api/products/${id}`);
    return response.data;
  },
};
```

---

### 4.2. Tầng 2: Custom Hook (`src/hooks/useProductManagement.ts`)

```typescript
import { useState, useEffect, useCallback } from 'react';
import { productService, ProductData } from '../services/inventory/product.service';

export function useProductManagement() {
  const [products, setProducts] = useState<ProductData[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadProducts = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await productService.getProducts();
      setProducts(Array.isArray(data) ? data : data?.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Lỗi khi tải danh mục sản phẩm');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  // Xử lý Lưu (Tạo mới hoặc Cập nhật) với Delayed Re-fetch an toàn
  const saveProduct = async (payload: Partial<ProductData>, id?: string) => {
    try {
      setSubmitting(true);
      if (id) {
        await productService.updateProduct(id, payload);
      } else {
        await productService.createProduct(payload as any);
      }
      // Đợi Kafka Consumer ghi DB và làm tươi Redis (1 giây) trước khi re-fetch
      setTimeout(() => {
        loadProducts();
      }, 1000);
      return { success: true };
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Lỗi khi lưu sản phẩm';
      return { success: false, error: msg };
    } finally {
      setSubmitting(false);
    }
  };

  // Xử lý Xóa với Optimistic UI (Ẩn ngay trên giao diện)
  const deleteProduct = async (id: string) => {
    const previousProducts = [...products];
    setProducts((prev) => prev.filter((p) => (p._id || p.id) !== id));

    try {
      await productService.deleteProduct(id);
      setTimeout(() => loadProducts(), 1000);
      return { success: true };
    } catch (err: any) {
      setProducts(previousProducts); // Rollback nếu lỗi
      const msg = err.response?.data?.message || err.message || 'Lỗi khi xóa sản phẩm';
      return { success: false, error: msg };
    }
  };

  return {
    products,
    loading,
    submitting,
    error,
    refresh: loadProducts,
    saveProduct,
    deleteProduct,
  };
}
```

---

### 4.3. Tầng 3: UI Component Mẫu (`src/components/inventory/ProductList.tsx`)

```tsx
import React, { useState } from 'react';
import { useProductManagement } from '../../hooks/useProductManagement';

export const ProductList: React.FC = () => {
  const { products, loading, submitting, saveProduct, deleteProduct } = useProductManagement();
  const [name, setName] = useState('');
  const [price, setPrice] = useState(0);

  const handleCreate = async () => {
    if (!name.trim()) return alert('Vui lòng nhập tên sản phẩm');
    const res = await saveProduct({ name, price, stock: 100, category: 'Kháng sinh' });
    if (res.success) {
      setName('');
      setPrice(0);
      alert('Sự kiện tạo sản phẩm đã được gửi vào hàng đợi Kafka để xử lý!');
    } else {
      alert(res.error);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Bạn có chắc chắn muốn xóa sản phẩm này không?')) return;
    const res = await deleteProduct(id);
    if (!res.success) alert(res.error);
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-slate-800">Quản Lý Dược Phẩm (Playbook v2.0)</h1>

      {/* Form Tạo Mới */}
      <div className="flex gap-4 bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
        <input
          type="text"
          placeholder="Tên dược phẩm..."
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="flex-1 px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500"
        />
        <input
          type="number"
          placeholder="Giá..."
          value={price || ''}
          onChange={(e) => setPrice(Number(e.target.value))}
          className="w-32 px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={handleCreate}
          disabled={submitting}
          className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg disabled:opacity-50"
        >
          {submitting ? 'Đang gửi...' : 'Thêm Dược Phẩm'}
        </button>
      </div>

      {/* Danh sách sản phẩm */}
      {loading ? (
        <div className="text-center py-10 text-slate-500">Đang tải dữ liệu từ Redis Cache / Kafka...</div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
          {products.map((p) => {
            const pid = p._id || p.id || '';
            return (
              <div key={pid} className="flex justify-between items-center p-4 hover:bg-slate-50">
                <div>
                  <div className="font-semibold text-slate-800">{p.name}</div>
                  <div className="text-sm text-slate-500">{p.price.toLocaleString('vi-VN')} ₫ | Kho: {p.stock}</div>
                </div>
                <button
                  onClick={() => handleDelete(pid)}
                  className="px-3 py-1.5 text-rose-600 hover:bg-rose-50 rounded-lg text-sm font-medium"
                >
                  Xóa
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
```

---

## 5. Các Quy Tắc An Toàn Dành Cho Dev Team (Fullstack Safety Rules)

### 5.1. Quy Tắc Phía Backend

> [!WARNING]
> **1. Quy tắc nhất quán Cache (Cache Consistency):**
> Luôn luôn thực hiện xóa Cache (`cacheManager.del`) ngay tại API Gateway khi phát ra sự kiện `Update` hoặc `Delete`. Việc giữ lại cache cũ sẽ khiến Client đọc phải thông tin sai lệch (Stale Data).

> [!IMPORTANT]
> **2. Ép kiểu dữ liệu qua Kafka:**
> Kafka chỉ truyền dữ liệu ở dạng chuỗi (String/Buffer). Khi phát ra sự kiện (`emit` / `send`), hãy luôn sử dụng `JSON.stringify(payload)`. Phía Microservice nhận vào cần parse ngược lại `JSON.parse(data)` để sử dụng.

> [!CAUTION]
> **3. Bảo Mật Tầng API Gateway & Microservice (Security Gate Checklist):**
> - **Default-Deny Auth/RBAC:** Mọi endpoint ghi và endpoint nội bộ/cá nhân bắt buộc gắn `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(...)`. Tuyệt đối không dùng `OptionalJwtAuthGuard` cho tạo đơn hàng, tạo link thanh toán, cộng/trừ điểm Loyalty, voucher, upload file hoặc tác vụ quản trị.
> - **Chống IDOR & Mass Assignment:** Luôn lấy `userId`/`phone`/`branchId`/`role` từ `req.user` thay vì tin payload client; kiểm tra quyền sở hữu tài nguyên; validate mọi `@Body()`/`@Query()` bằng DTO `class-validator` (`whitelist: true`, `forbidNonWhitelisted: true`); tính lại toàn bộ tiền/chiết khấu/điểm trên server.
> - **Fail-Closed Webhook & IoT:** Bắt buộc verify chữ ký mật mã (`crypto.timingSafeEqual`) và chống replay cho webhook (PayOS, Resend/Svix); bắt buộc API key/token phiên cho IoT & Bridge (`sensor`, `pos-scanner-bridge`); **thiếu env secret phải từ chối `401`/`503`**, cấm fail-open.
> - **OWASP & Realtime:** Chống NoSQL Injection (`$ne`, `$gt`, `$where`, ReDoS), XSS (escape HTML), Open Redirect (allowlist `returnUrl`/`cancelUrl`), SSRF (chặn IP nội bộ), Path Traversal, giới hạn MIME/dung lượng upload, rate-limit API public/AI (ưu tiên Redis), xác thực JWT handshake Socket.IO/SSE, cấm CORS wildcard kèm `credentials: true` ở production.
> - **Secrets, Backdoor & Audit:** Cấm hardcode secrets, cấm để lộ `password`/`token`/PII trong response & log, khóa chặt route demo/test ở production, gắn `@AuditLogAction(...)` cho thao tác nhạy cảm và viết security test (`401`/`403`/`400`/`503`) trong `[Abnormal Values]`.

### 5.2. Quy Tắc Phía Frontend & Mobile

> [!WARNING]
> **1. Chuẩn hóa Định dạng Khóa ID (`_id` vs `id`):**
> Database MongoDB sử dụng trường `_id`, tuy nhiên một số endpoint có thể alias thành `id`. Trong code TypeScript, luôn truy xuất theo chuẩn an toàn:
> `const entityId = item._id || item.id;`

> [!IMPORTANT]
> **2. Chống Double-Click (Debounce & Submit Guard):**
> Vì các tác vụ Ghi bắn event vào Kafka (`emit`), nếu người dùng click liên tiếp nhiều lần sẽ tạo ra nhiều sự kiện nhân bản trong hàng đợi Kafka.
> **Bắt buộc:** Luôn khóa nút bấm (`disabled={submitting}`) ngay khi request được kích hoạt.

> [!TIP]
> **3. Không ép buộc UI đợi ID từ HTTP 202:**
> Khi gọi `POST /api/...` trả về `202 Accepted`, response **không chứa** `_id` của bản ghi mới. Không được viết code logic phụ thuộc vào `res.data._id` ngay lập tức. Hãy thông báo Toast thành công và re-fetch danh sách sau 1s hoặc lắng nghe qua WebSocket.

> [!CAUTION]
> **4. Cấm sử dụng thông báo của Google & OS/Trình duyệt:**
> Tuyệt đối không dùng Notification API của trình duyệt/hệ điều hành (`Notification.requestPermission()`, `new Notification()`, Web Push) hay các dịch vụ thông báo từ Google. Mọi thông báo hiển thị tới người dùng phải là thông báo nội bộ ứng dụng (In-app Notifications, Toast, Dropdown thông báo) thông qua kết nối Socket.IO thời gian thực.
