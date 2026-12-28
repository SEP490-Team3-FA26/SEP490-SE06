import { Controller, Post, Get, Put, Delete, Body, Param, Req, Inject, OnModuleInit, UseGuards, HttpException, HttpStatus } from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../utils/security/object-id.validator';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../core/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuditLogAction } from '../../core/decorators/audit-log.decorator';
import { CreateVoucherDto, UpdateVoucherDto } from '../../dto/admin-director/voucher.dto';

@ApiTags('🎟️ Vouchers')
@Controller('api/vouchers')
@ApiBearerAuth()
export class VoucherController implements OnModuleInit {
  // Bộ giới hạn tần suất theo IP/user cho luồng Guest chỉ đọc (chống dò mã voucher)
  private readonly guestRateLimits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    @Inject('ORDER_SERVICE') private readonly orderClient: ClientKafka,
  ) {}

  private checkGuestRateLimit(req: any, bucket: string, maxRequests: number, windowMs = 60_000): void {
    const now = Date.now();
    if (this.guestRateLimits.size > 2000) {
      for (const [key, entry] of this.guestRateLimits.entries()) {
        if (now >= entry.resetAt) this.guestRateLimits.delete(key);
      }
    }
    const clientIp =
      String(req?.headers?.['cf-connecting-ip'] || req?.headers?.['x-forwarded-for'] || req?.ip || 'unknown')
        .split(',')[0]
        .trim();
    const actor = req?.user?.sub ? `u:${req.user.sub}` : `ip:${clientIp}`;
    const key = `${bucket}:${actor}`;
    const entry = this.guestRateLimits.get(key);
    if (entry && now < entry.resetAt) {
      if (entry.count >= maxRequests) {
        throw new HttpException(
          'Bạn thao tác kiểm tra voucher quá nhanh. Vui lòng thử lại sau ít phút.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      entry.count += 1;
    } else {
      this.guestRateLimits.set(key, { count: 1, resetAt: now + windowMs });
    }
  }

  async onModuleInit() {
    await subscribeToKafkaTopics(this.orderClient, [
      'vouchers.create',
      'vouchers.update',
      'vouchers.delete',
      'vouchers.list',
      'vouchers.validate',
      'vouchers.claim',
      'vouchers.audit.flags',
      'voucher.event.rule_update',
    ]);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'marketing')
  @ApiOperation({ summary: 'Tạo voucher khuyến mãi mới' })
  @AuditLogAction({
    actionCode: 'VOUCHER_CREATE',
    actionName: 'Tạo Voucher khuyến mãi',
    module: 'Voucher',
    eventType: 'CREATE',
    entityType: 'Voucher',
  })
  async createVoucher(@Body() data: CreateVoucherDto) {
    return await sendKafkaMessage(this.orderClient, 'vouchers.create', data);
  }

  // Thiết lập quy tắc Voucher theo điều kiện (Mua X tặng Y)
  @Post('advanced-rules')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'marketing', 'director')
  @AuditLogAction({
    actionCode: 'VOUCHER_ADVANCED_RULES_CREATE',
    actionName: 'Thiết lập quy tắc Voucher nâng cao (Mua X tặng Y)',
    module: 'Voucher',
    eventType: 'CREATE',
    entityType: 'Voucher',
  })
  @ApiOperation({ summary: 'Tạo mã giảm giá theo điều kiện (Mua X tặng Y)' })
  async createAdvancedRules(@Body() data: any) {
    return await sendKafkaMessage(this.orderClient, 'voucher.event.rule_update', data);
  }

  @Get()
  // Cho phép khách vãng lai xem danh mục voucher công khai kèm rate-limit chống spam
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Lấy danh sách voucher khuyến mãi' })
  async listVouchers(@Req() req?: any) {
    this.checkGuestRateLimit(req, 'list', 30);
    return await sendKafkaMessage(this.orderClient, 'vouchers.list', {});
  }

  // 🛡️ Kiểm soát truy cập: Chỉ Quản trị viên (admin) hoặc Giám đốc (director) mới được xem danh sách kiểm toán nghi vấn
  @Get('audit-flags')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director')
  @ApiOperation({ summary: 'Lấy danh sách đơn hàng bị gắn cờ kiểm toán voucher (Chỉ Admin / Giám đốc)' })
  async getVoucherAuditFlags() {
    return await sendKafkaMessage(this.orderClient, 'vouchers.audit.flags', {});
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'marketing')
  @ApiOperation({ summary: 'Cập nhật voucher khuyến mãi' })
  @AuditLogAction({
    actionCode: 'VOUCHER_UPDATE',
    actionName: 'Cập nhật Voucher khuyến mãi',
    module: 'Voucher',
    eventType: 'UPDATE',
    entityType: 'Voucher',
  })
  async updateVoucher(@Param('id') id: string, @Body() payload: UpdateVoucherDto) {
    assertValidObjectId(id, 'Mã voucher');
    return await sendKafkaMessage(this.orderClient, 'vouchers.update', { id, payload });
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'marketing')
  @ApiOperation({ summary: 'Xóa voucher khuyến mãi' })
  @AuditLogAction({
    actionCode: 'VOUCHER_DELETE',
    actionName: 'Xóa Voucher khuyến mãi',
    module: 'Voucher',
    eventType: 'DELETE',
    entityType: 'Voucher',
  })
  async deleteVoucher(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã voucher');
    return await sendKafkaMessage(this.orderClient, 'vouchers.delete', { id });
  }

  @Post('validate')
  // Cho phép khách vãng lai kiểm tra/xem trước giảm giá ở giỏ hàng (chỉ đọc, không trừ lượt dùng) kèm rate-limit chống dò mã
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Kiểm tra và tính toán giảm giá của Voucher (Đơn hàng, Mua X tặng Y)' })
  async validateVoucher(
    @Body() data: { code: string; subtotal: number; items?: any[]; branchId?: string },
    @Req() req?: any,
  ) {
    this.checkGuestRateLimit(req, 'validate', 20);
    return await sendKafkaMessage(this.orderClient, 'vouchers.validate', data);
  }

}
