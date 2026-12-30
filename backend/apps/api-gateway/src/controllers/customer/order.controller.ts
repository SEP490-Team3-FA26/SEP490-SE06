import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  Inject,
  OnModuleInit,
  Req,
  UseGuards,
  Query,
  Res,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ClientKafka, RpcException } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { OptionalJwtAuthGuard } from '../../core/guards/optional-jwt-auth.guard';
import { CreateOrderDto, CreatePayOSLinkDto } from '../../dto/customer/create-order.dto';
import {
  PayOSWebhookDto,
  ManualOverridePaymentDto,
  ReconciliationQueryDto,
  ResolveDiscrepancyDto,
} from '../../dto/admin-director/payment-reconciliation.dto';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';

@ApiTags('🛒 Orders & Payment Reconciliation')
@Controller('api/orders')
export class OrderController implements OnModuleInit {
  constructor(
    @Inject('ORDER_SERVICE') private readonly orderClient: ClientKafka,
    @Inject('USER_SERVICE') private readonly userClient: ClientKafka,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
  ) {}

  // Tránh reset() toàn bộ Redis làm sập hiệu năng trang chủ và mất session của user
  private async clearMedicineCache() {
    // Để TTL tự nhiên (2 phút) của Redis xử lý hoặc evict có chọn lọc
  }

  async onModuleInit() {
    await subscribeToKafkaTopics(this.orderClient, [
      'orders.create',
      'orders.check',
      'orders.list',
      'orders.my-orders',
      'orders.payment.webhook_received',
      'orders.reconciliation.manual_override',
      'orders.reconciliation.get_discrepancies',
      'orders.reconciliation.summary',
      'orders.reconciliation.resolve',
    ]);
    await subscribeToKafkaTopics(this.userClient, [
      'hr.attendance.verify_active_shift',
    ]);
  }

  private validateRedirectUrl(rawUrl?: string, fieldName = 'returnUrl') {
    if (!rawUrl) return;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new BadRequestException(`${fieldName} không phải URL hợp lệ`);
    }
    const allowedOrigins = new Set([
      'https://abcpharmacy.store',
      'https://www.abcpharmacy.store',
      ...(process.env.CORS_ALLOWED_ORIGINS || '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ]);
    const isDevLocal =
      process.env.NODE_ENV !== 'production' &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(parsed.origin);
    if (!allowedOrigins.has(parsed.origin) && !isDevLocal) {
      throw new BadRequestException(`${fieldName} không thuộc danh sách tên miền được phép`);
    }
  }

  @Post()
  @ApiBearerAuth()
  // Bắt buộc đăng nhập JWT mới được đặt hàng (chặn spam đơn ảo & giữ tồn kho trái phép)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Tạo đơn hàng mới' })
  async createOrder(@Body() data: CreateOrderDto, @Req() req: any) {
    if (req.user?.role === 'pharmacist') {
      const shiftVerification: any = await sendKafkaMessage(this.userClient, 'hr.attendance.verify_active_shift', {
        pharmacistId: req.user.sub,
        pharmacistEmail: req.user.email,
        branchId: req.user.branchId || data.branchId,
      });
      if (!shiftVerification?.allowed) {
        throw new ForbiddenException(
          shiftVerification?.reason ||
            'Dược sĩ chưa đến ca làm việc hoặc chưa điểm danh ca trực hôm nay qua ứng dụng di động. Không thể thực hiện bán hàng!',
        );
      }
    }

    // Chặn khách vãng lai/user thường giả mạo đơn tại quầy (RETAIL/WHOLESALE) hoặc trả tiền mặt để trừ kho trực tiếp
    const callerRole = String(req.user?.role || '').toLowerCase();
    const isOrderStaff = ['pharmacist', 'admin', 'director', 'head_branch', 'branch', 'warehouse'].includes(callerRole);
    if (!isOrderStaff) {
      if (data.type === 'PRESCRIPTION') {
        throw new ForbiddenException('Chỉ dược sĩ/quản trị viên đã đăng nhập mới được tạo đơn kê đơn');
      }
      if (data.type && data.type !== 'ONLINE') {
        throw new ForbiddenException('Khách hàng chỉ được phép tạo đơn đặt mua trực tuyến (ONLINE)');
      }
      if (data.paymentMethod && data.paymentMethod !== 'QR_PAY') {
        throw new ForbiddenException('Đơn đặt mua trực tuyến bắt buộc thanh toán qua PayOS (QR_PAY)');
      }
      data.type = 'ONLINE';
      data.paymentMethod = 'QR_PAY';
      // Chặn user thường dùng SĐT người khác để trừ điểm loyalty trái phép
      if (data.patientPhone && req.user?.phone && data.patientPhone.trim() !== String(req.user.phone).trim()) {
        throw new ForbiddenException('Không được phép sử dụng số điện thoại của người khác cho đơn đặt hàng trực tuyến');
      }
      if (req.user?.phone) {
        data.patientPhone = String(req.user.phone).trim();
      } else if (data.redeemedPoints && data.redeemedPoints > 0) {
        throw new ForbiddenException('Tài khoản chưa liên kết số điện thoại để quy đổi điểm thưởng');
      }
    }
    this.validateRedirectUrl(data.returnUrl, 'returnUrl');
    this.validateRedirectUrl(data.cancelUrl, 'cancelUrl');
    if (data.type === 'PRESCRIPTION' && !['pharmacist', 'admin', 'director', 'head_branch'].includes(callerRole)) {
      throw new ForbiddenException('Chỉ dược sĩ có thẩm quyền mới được duyệt đơn kê đơn');
    }
    if (req.user) {
      const isStaff = ['pharmacist', 'admin', 'director', 'warehouse'].includes(req.user.role);
      if (!isStaff && req.user.sub) data.userId = req.user.sub;
      if (data.type === 'ONLINE') {
        // Đơn mua hàng online luôn xuất kho từ Kho Tổng (CENTRAL_WH)
        data.branchId = 'CENTRAL_WH';
      } else if (req.user.role === 'pharmacist') {
        if (req.user.branchId) data.branchId = req.user.branchId;
        (data as any).soldBy = req.user.fullName;
        (data as any).pharmacistId = req.user.sub;
      } else if (req.user.branchId && !data.branchId) {
        data.branchId = req.user.branchId;
      }
      if (data.type === 'PRESCRIPTION') {
        data.approvedBy = req.user.sub;
        data.approvedAt = new Date().toISOString();
      }
    }
    if (data.type === 'ONLINE') {
      data.branchId = 'CENTRAL_WH';
    }
    const headerIdempotencyKey =
      req.headers?.['idempotency-key'] ||
      req.headers?.['x-idempotency-key'] ||
      (data as any)?.idempotencyKey;
    if (headerIdempotencyKey && typeof headerIdempotencyKey === 'string' && headerIdempotencyKey.trim()) {
      (data as any).idempotencyKey = headerIdempotencyKey.trim();
    }
    const result = await sendKafkaMessage(this.orderClient, 'orders.create', { ...data });
    await this.clearMedicineCache();
    return result;
  }

  @Get('check/:orderCode')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Kiểm tra trạng thái thanh toán đơn hàng tức thời (tự che thông tin cá nhân nếu chưa đăng nhập)' })
  async checkOrderPayment(@Param('orderCode') orderCode: string, @Req() req?: any) {
    const result: any = await sendKafkaMessage(this.orderClient, 'orders.check', { orderCode: Number(orderCode) });
    if (result?.success || result?.status === 'PAID') {
      await this.clearMedicineCache();
    }
    const role = String(req?.user?.role || '').toLowerCase();
    const isStaff = ['admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist'].includes(role);
    const order = result?.order;
    const isOwner = Boolean(req?.user?.sub && order?.userId && String(order.userId) === String(req.user.sub));
    if (order && !isStaff && !isOwner) {
      const safeOrder = { ...(order._doc || order) };
      if (typeof safeOrder.patientPhone === 'string' && safeOrder.patientPhone.length >= 4) {
        safeOrder.patientPhone = `***${safeOrder.patientPhone.slice(-3)}`;
      }
      if (typeof safeOrder.patientName === 'string' && safeOrder.patientName.trim()) {
        safeOrder.patientName = `${safeOrder.patientName.trim().slice(0, 1)}***`;
      }
      delete safeOrder.shippingAddress;
      return { ...result, order: safeOrder };
    }
    return result;
  }

  // =========================================================================
  // 1. WEBHOOK THANH TOÁN (PAYOS / NGÂN HÀNG) - IDEMPOTENT 24H
  // =========================================================================
  @Post('webhook/payos')
  @ApiOperation({ summary: 'Tiếp nhận webhook thanh toán tự động với khóa chống lặp Idempotency 24h' })
  async handlePayOSWebhook(@Body() body: PayOSWebhookDto) {
    // Signature verification and idempotency are handled in orders-service so an
    // invalid request cannot poison the gateway Redis lock before verification.
    const result = await sendKafkaMessage(this.orderClient, 'orders.payment.webhook_received', body);
    await this.clearMedicineCache();
    return result;
  }

  // =========================================================================
  // 2. POS EMERGENCY OVERRIDE (DƯỢC SĨ XÁC NHẬN KHẨN CẤP KHI MẤT MẠNG)
  // =========================================================================
  @Post('reconciliation/override')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Dược sĩ xác nhận thanh toán khẩn cấp tại quầy khi mạng đối tác gặp sự cố' })
  async manualOverridePayment(@Body() body: ManualOverridePaymentDto, @Req() req: any) {
    const cashierId = req.user?.sub || req.user?.id || 'POS-CASHIER';
    const result = await sendKafkaMessage(this.orderClient, 'orders.reconciliation.manual_override', {
      ...body,
      notes: body.notes || body.overrideReason,
      cashierId,
    });
    await this.clearMedicineCache();
    return result;
  }

  // =========================================================================
  // 3. KẾ TOÁN: TRUY VẤN DANH SÁCH CHÊNH LỆCH ĐỐI SOÁT
  // =========================================================================
  @Get('reconciliation/discrepancies')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Lấy danh sách các đơn hàng sai lệch đối soát (Thừa, Thiếu, Khẩn cấp, Mồ côi)' })
  async getReconciliationDiscrepancies(@Query() query: ReconciliationQueryDto, @Req() req?: any) {
    const role = String(req?.user?.role || '').toLowerCase();
    const scopedQuery = role === 'branch' && req?.user?.branchId ? { ...query, branchId: req.user.branchId } : query;
    return await sendKafkaMessage(this.orderClient, 'orders.reconciliation.get_discrepancies', scopedQuery);
  }

  // =========================================================================
  // 4. BAN GIÁM ĐỐC / KẾ TOÁN: BÁO CÁO TỔNG QUAN ĐỐI SOÁT
  // =========================================================================
  @Get('reconciliation/summary')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Báo cáo tỷ lệ khớp và tổng hợp dòng tiền đối soát theo chi nhánh' })
  async getReconciliationSummary(@Query() query: ReconciliationQueryDto, @Req() req?: any) {
    const role = String(req?.user?.role || '').toLowerCase();
    const scopedQuery = role === 'branch' && req?.user?.branchId ? { ...query, branchId: req.user.branchId } : query;
    return await sendKafkaMessage(this.orderClient, 'orders.reconciliation.summary', scopedQuery);
  }

  // =========================================================================
  // 5. KẾ TOÁN: XỬ LÝ BIÊN BẢN CHÊNH LỆCH
  // =========================================================================
  @Patch('reconciliation/:id/resolve')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Kế toán xử lý giải trình và khép lại biên bản sai lệch đối soát' })
  async resolveDiscrepancy(
    @Param('id') id: string,
    @Body() body: ResolveDiscrepancyDto,
    @Req() req: any,
  ) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID biên bản đối soát không hợp lệ');
    }
    // Ưu tiên định danh ID từ JWT để đối soát người tạo/người đóng và kèm scope chi nhánh
    const resolvedBy = req.user?.sub || req.user?.id || req.user?.name || req.user?.email || 'Accountant';
    return await sendKafkaMessage(this.orderClient, 'orders.reconciliation.resolve', {
      id,
      resolutionNotes: body.resolutionNotes,
      resolvedBy,
      branchId: req.user?.branchId,
      role: req.user?.role,
    });
  }

  @Get('payos-callback')
  async payosCallback(@Query() query: any, @Res() res: any) {
    // Chỉ chấp nhận orderCode dạng số để chống reflected XSS khi render HTML và redirect deep link
    const rawOrderCode = String(query.orderCode ?? '').trim();
    const orderCode = /^\d{1,20}$/.test(rawOrderCode) ? rawOrderCode : '';
    let isSuccess = false;
    let message = 'Đang kiểm tra trạng thái thanh toán...';

    if (orderCode) {
      try {
        const checkResult = await sendKafkaMessage(this.orderClient, 'orders.check', { orderCode: Number(orderCode) });
        if (checkResult?.status === 'PAID' || checkResult?.order?.paymentStatus === 'PAID') {
          isSuccess = true;
          message = 'Thanh toán thành công! Đơn hàng đã được hệ thống xác nhận và cập nhật tồn kho.';
        } else if (checkResult?.status === 'CANCELLED' || query.cancel === 'true') {
          message = 'Thanh toán đã bị hủy hoặc chưa hoàn tất.';
        }
      } catch (err: any) {
        console.error('Error during PayOS callback check:', err);
      }
    }

    const html = `
    <!DOCTYPE html>
    <html lang="vi">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Trạng thái thanh toán</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f0f2f5; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 16px; }
        .card { background: white; border-radius: 24px; box-shadow: 0 12px 36px rgba(0,0,0,0.1); padding: 36px 28px; text-align: center; max-width: 400px; width: 100%; box-sizing: border-box; }
        .icon { width: 80px; height: 80px; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 24px; font-size: 40px; font-weight: bold; }
        .success-icon { background-color: #e8f5e9; color: #2e7d32; }
        .cancel-icon { background-color: #ffebee; color: #c62828; }
        h2 { margin: 0 0 12px; color: #0d47a1; font-size: 22px; font-weight: 800; }
        p { color: #546e7a; font-size: 14px; line-height: 1.6; margin: 0 0 24px; }
        .order-badge { font-weight: bold; color: #0d47a1; background: #e3f2fd; padding: 6px 16px; border-radius: 20px; font-size: 14px; display: inline-block; margin-bottom: 20px; }
        .btn { display: block; width: 100%; padding: 16px 0; background: #0d47a1; color: white; border-radius: 14px; text-decoration: none; font-weight: bold; font-size: 16px; box-shadow: 0 4px 14px rgba(13,71,161,0.35); box-sizing: border-box; }
        .btn:active { transform: scale(0.98); }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="icon ${isSuccess ? 'success-icon' : 'cancel-icon'}">${isSuccess ? '✓' : '✕'}</div>
        <h2>${isSuccess ? 'Thanh toán thành công!' : 'Thanh toán chưa hoàn tất'}</h2>
        ${orderCode ? `<div class="order-badge">Đơn hàng #${orderCode}</div>` : ''}
        <p>${message}</p>
        <a href="wdp301://checkout?orderCode=${orderCode || ''}&status=${isSuccess ? 'PAID' : 'CANCELLED'}" class="btn">Đóng & Quay lại ứng dụng</a>
      </div>
      <script>
        function returnToApp() {
          window.location.href = 'wdp301://checkout?orderCode=${orderCode || ''}&status=${isSuccess ? 'PAID' : 'CANCELLED'}';
        }
        setTimeout(returnToApp, 600);
      </script>
    </body>
    </html>
    `;

    return res.type('text/html').send(html);
  }

  @Post('payos-link')
  @ApiBearerAuth()
  // Bắt buộc đăng nhập JWT mới được tạo link thanh toán PayOS
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Tạo link thanh toán PayOS' })
  async createPayOSLink(@Body() data: CreatePayOSLinkDto, @Req() req: any) {
    if (req.user?.role === 'pharmacist') {
      const shiftVerification: any = await sendKafkaMessage(this.userClient, 'hr.attendance.verify_active_shift', {
        pharmacistId: req.user.sub,
        pharmacistEmail: req.user.email,
        branchId: req.user.branchId || data.branchId,
      });
      if (!shiftVerification?.allowed) {
        throw new ForbiddenException(
          shiftVerification?.reason ||
            'Dược sĩ chưa đến ca làm việc hoặc chưa điểm danh ca trực hôm nay qua ứng dụng di động. Không thể thực hiện bán hàng!',
        );
      }
    }

    // Kiểm tra quyền tạo đơn kê đơn và ngăn khách thường tạo đơn tại quầy
    const linkCallerRole = String(req.user?.role || '').toLowerCase();
    const isLinkStaff = ['pharmacist', 'admin', 'director', 'head_branch', 'branch', 'warehouse'].includes(linkCallerRole);
    if (!isLinkStaff) {
      if (data.type === 'PRESCRIPTION') {
        throw new ForbiddenException('Chỉ dược sĩ/quản trị viên đã đăng nhập mới được tạo đơn kê đơn');
      }
      if (data.type && data.type !== 'ONLINE') {
        throw new ForbiddenException('Khách hàng chỉ được phép tạo link thanh toán cho đơn ONLINE');
      }
      data.type = 'ONLINE';
      data.branchId = 'CENTRAL_WH';
      if (data.patientPhone && req.user?.phone && data.patientPhone.trim() !== String(req.user.phone).trim()) {
        throw new ForbiddenException('Không được phép sử dụng số điện thoại của người khác khi tạo link thanh toán');
      }
      if (req.user?.phone) {
        data.patientPhone = String(req.user.phone).trim();
      } else if (data.redeemedPoints && data.redeemedPoints > 0) {
        throw new ForbiddenException('Tài khoản chưa liên kết số điện thoại để quy đổi điểm thưởng');
      }
    }
    this.validateRedirectUrl(data.returnUrl, 'returnUrl');
    this.validateRedirectUrl(data.cancelUrl, 'cancelUrl');
    if (data.type === 'PRESCRIPTION' && !['pharmacist', 'admin', 'director', 'head_branch'].includes(linkCallerRole)) {
      throw new ForbiddenException('Chỉ dược sĩ có thẩm quyền mới được duyệt đơn kê đơn');
    }
    if (req.user) {
      const isStaff = ['pharmacist', 'admin', 'director', 'warehouse'].includes(req.user.role);
      if (!isStaff && req.user.sub) data.userId = req.user.sub;
      if (req.user.role === 'pharmacist') {
        if (req.user.branchId) data.branchId = req.user.branchId;
        (data as any).soldBy = req.user.fullName;
        (data as any).pharmacistId = req.user.sub;
      } else if (req.user.branchId && !data.branchId) {
        data.branchId = req.user.branchId;
      }
      if (data.type === 'PRESCRIPTION') {
        data.approvedBy = req.user.sub;
        data.approvedAt = new Date().toISOString();
      }
    }
    return await sendKafkaMessage(this.orderClient, 'orders.create', {
      ...data,
      paymentMethod: 'QR_PAY',
      userId: data.userId || (req.user && !['pharmacist', 'admin', 'director', 'warehouse'].includes(req.user.role) ? req.user.sub : undefined),
    });
  }

  @Get()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Danh sách đơn hàng (Phân trang chống tràn tải Kafka)' })
  async listOrders(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
    @Query('paymentStatus') paymentStatus?: string,
    @Req() req?: any,
  ) {
    // Khóa branchId theo chi nhánh của nhân viên/quản lý chi nhánh để chống xem đơn chi nhánh khác
    const role = String(req?.user?.role || '').toLowerCase();
    const effectiveBranchId =
      ['branch', 'pharmacist'].includes(role) && req?.user?.branchId
        ? String(req.user.branchId)
        : branchId?.trim();
    // Chuẩn hóa tham số phân trang trước khi gửi qua Kafka
    const parsedPage = page !== undefined ? Number(page) : 1;
    const parsedLimit = limit !== undefined ? Number(limit) : 20;
    return await sendKafkaMessage(this.orderClient, 'orders.list', {
      page: Number.isFinite(parsedPage) && parsedPage > 0 ? Math.floor(parsedPage) : 1,
      limit:
        Number.isFinite(parsedLimit) && parsedLimit > 0
          ? Math.min(Math.floor(parsedLimit), 100)
          : 20,
      ...(effectiveBranchId ? { branchId: effectiveBranchId } : {}),
      ...(paymentStatus ? { paymentStatus: paymentStatus.trim() } : {}),
    });
  }

  @Get('my-orders')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Danh sách đơn hàng của khách hàng hiện tại (Cache-Aside Redis)' })
  async getMyOrders(@Req() req: any, @Query('phone') phone?: string) {
    const userId = req.user?.sub;
    if (!userId) {
      throw new RpcException({ message: 'Không xác định được tài khoản đăng nhập', statusCode: 401 });
    }

    const fullName = req.user?.fullName || '';
    const callerRole = String(req.user?.role || '').toLowerCase();
    const isStaff = ['admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist'].includes(callerRole);
    // Chống IDOR: khách hàng thường không được tự truyền SĐT người khác để xem trộm đơn hàng
    if (!isStaff && phone && String(phone).trim() && String(phone).trim() !== String(req.user?.phone || '').trim()) {
      throw new ForbiddenException('Bạn không có quyền xem đơn hàng của số điện thoại khác.');
    }
    const userPhone = isStaff ? (phone || req.user?.phone || '') : (req.user?.phone || '');
    const cacheKey = 'orders:my:' + userId + ':' + userPhone;

    // Kiểm tra Cache Redis trước (Cache Hit)
    if (this.cacheManager) {
      const cached = await this.cacheManager.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const result = await sendKafkaMessage(this.orderClient, 'orders.my-orders', { userId, fullName, phone: userPhone });

    // Lưu vào Cache Redis với TTL 30 giây để tối ưu tốc độ phản hồi cho trang web/app
    if (this.cacheManager && result) {
      await this.cacheManager.set(cacheKey, result, 30000);
    }

    return result;
  }
}
