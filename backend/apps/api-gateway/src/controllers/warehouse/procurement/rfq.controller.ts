import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Query,
  Inject,
  OnModuleInit,
  UseGuards,
  Req,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../../utils/security/object-id.validator';
import { AppWebsocketGateway } from '../../../modules/websocket/websocket.gateway';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../core/guards/roles.guard';
import { Roles } from '../../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../../core/decorators/audit-log.decorator';
import {
  AwardRfqDto,
  CreateRfqDto,
  pickWhitelistedRfqQuotation,
  SubmitRfqQuoteDto,
} from '../../../dto/warehouse/submit-rfq-quote.dto';

@ApiTags('📦 RFQ - Yêu cầu báo giá NCC')
@ApiBearerAuth()
@Controller(['api/rfqs', 'api/rfq'])
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'warehouse')
export class RfqController implements OnModuleInit {
  // Giới hạn tần suất nộp báo giá chống spam (tối đa 15 lượt/60 giây/người dùng)
  private readonly quoteRateLimits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly websocketGateway: AppWebsocketGateway,
  ) {}

  private enforceQuoteRateLimit(userId: string) {
    const now = Date.now();
    if (this.quoteRateLimits.size > 200) {
      for (const [k, v] of this.quoteRateLimits.entries()) {
        if (now > v.resetAt) this.quoteRateLimits.delete(k);
      }
      while (this.quoteRateLimits.size > 1000) {
        const oldestKey = this.quoteRateLimits.keys().next().value;
        if (!oldestKey) break;
        this.quoteRateLimits.delete(oldestKey);
      }
    }
    const entry = this.quoteRateLimits.get(userId);
    if (!entry || now > entry.resetAt) {
      this.quoteRateLimits.set(userId, { count: 1, resetAt: now + 60_000 });
      return;
    }
    if (entry.count >= 15) {
      throw new HttpException(
        'Bạn đã gửi quá nhiều báo giá trong 1 phút. Vui lòng thử lại sau.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    entry.count += 1;
  }

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.rfq.create',
      'inventory.rfq.list',
      'inventory.rfq.get_by_id',
      'inventory.rfq.send',
      'inventory.rfq.submit_quote',
      'inventory.rfq.award',
    ]);
  }

  @Post()
  @ApiOperation({ summary: 'Tạo Yêu cầu báo giá (RFQ) mới' })
  @AuditLogAction({
    actionCode: 'RFQ_CREATE',
    actionName: 'Tạo Yêu cầu báo giá NCC',
    module: 'Procurement',
    eventType: 'CREATE',
    entityType: 'RequestForQuotation',
  })
  async createRfq(@Body() body: CreateRfqDto, @Req() req: any) {
    // Chỉ giữ các trường hợp lệ theo DTO (chống Mass Assignment)
    const payload = {
      title: body.title,
      deadline: body.deadline,
      minShelfLifeMonths: body.minShelfLifeMonths,
      requiredPaymentTermDays: body.requiredPaymentTermDays,
      items: Array.isArray(body.items)
        ? body.items.map((it) => ({
            medicineId: it.medicineId,
            medicineName: it.medicineName,
            sku: it.sku,
            unit: it.unit,
            quantityRequested: Number(it.quantityRequested),
            targetPrice: it.targetPrice !== undefined ? Number(it.targetPrice) : undefined,
            nationalDrugCode: it.nationalDrugCode,
            declaredPrice: it.declaredPrice !== undefined ? Number(it.declaredPrice) : undefined,
            gppCompliant: it.gppCompliant,
            notes: it.notes,
          }))
        : [],
      targetSuppliers: Array.isArray(body.targetSuppliers)
        ? body.targetSuppliers.map((s) => ({
            supplierId: s.supplierId,
            supplierName: s.supplierName,
            email: s.email,
            phone: s.phone,
            salesRepName: s.salesRepName,
            salesRepPhone: s.salesRepPhone,
          }))
        : [],
      notes: body.notes,
      createdBy: req.user?.sub || req.user?.id || req.user?._id || 'ADMIN',
      createdByName: req.user?.fullName || req.user?.name || req.user?.username || 'Quản lý thu mua',
      branchId: req.user?.branchId || 'CENTRAL_WH',
    };
    return await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.create', payload);
  }

  /**
   * Chuẩn hóa phạm vi quyền RFQ từ JWT (Fail-Closed: không coi role rỗng là global)
   */
  private resolveRfqScope(req?: any): { isGlobal: boolean; userBranch: string } {
    const user = req?.user || {};
    const role = String(user.role || '').trim().toLowerCase();
    const userBranch = String(user.branchId || '').trim();
    if (!role) {
      throw new ForbiddenException('Không xác định được vai trò người dùng để truy cập RFQ');
    }
    const isGlobal =
      ['admin', 'director'].includes(role) ||
      (['warehouse', 'warehouse_manager'].includes(role) && userBranch === 'CENTRAL_WH');
    if (!isGlobal && !userBranch) {
      throw new ForbiddenException('Tài khoản chưa được gán chi nhánh để thao tác RFQ');
    }
    return { isGlobal, userBranch };
  }

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách RFQ' })
  async listRfqs(
    @Query('status') status?: string,
    @Query('branchId') branchId?: string,
    @Req() req?: any,
  ) {
    const { isGlobal, userBranch } = this.resolveRfqScope(req);
    const cleanedQueryBranch = branchId?.trim() || undefined;
    const effectiveBranchId = isGlobal ? cleanedQueryBranch : userBranch;
    return await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.list', {
      status,
      branchId: effectiveBranchId,
    });
  }

  /**
   * Kiểm tra quyền chi nhánh trên RFQ (Fail-Closed: chặn IDOR khi rfq.branchId thiếu hoặc lệch)
   */
  private assertBranchMatches(rfq: any, req?: any) {
    const { isGlobal, userBranch } = this.resolveRfqScope(req);
    if (isGlobal) {
      return;
    }
    const rfqBranch = String(rfq?.branchId || '').trim();
    if (!rfqBranch || rfqBranch !== userBranch) {
      throw new ForbiddenException('Bạn không có quyền truy cập hoặc thao tác RFQ của chi nhánh khác');
    }
  }

  private async loadAndAuthorizeRfq(id: string, req?: any) {
    const { isGlobal } = this.resolveRfqScope(req);
    if (isGlobal) {
      return null;
    }
    const rfq = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.get_by_id', id);
    this.assertBranchMatches(rfq, req);
    return rfq;
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lấy chi tiết RFQ và ma trận so sánh bảng báo giá' })
  async getRfqById(@Param('id') id: string, @Req() req?: any) {
    assertValidObjectId(id, 'ID RFQ');
    const rfq = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.get_by_id', id);
    this.assertBranchMatches(rfq, req);
    return rfq;
  }

  @Post(':id/send')
  @ApiOperation({ summary: 'Gửi RFQ đồng loạt qua email/portal cho các NCC' })
  @AuditLogAction({
    actionCode: 'RFQ_SEND_BULK',
    actionName: 'Gửi RFQ hàng loạt cho NCC',
    module: 'Procurement',
    eventType: 'UPDATE',
    entityType: 'RequestForQuotation',
  })
  async sendRfq(@Param('id') id: string, @Req() req?: any) {
    assertValidObjectId(id, 'ID RFQ');
    await this.loadAndAuthorizeRfq(id, req);
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.send', id);
    if (this.websocketGateway?.server) {
      this.websocketGateway.server.to('admin').emit('rfq_sent', { rfqId: id });
    }
    return result;
  }

  @Post(':id/quotations')
  @ApiOperation({ summary: 'Nộp/nhập bảng chào giá của Nhà cung cấp' })
  @AuditLogAction({
    actionCode: 'RFQ_SUBMIT_QUOTE',
    actionName: 'Ghi nhận báo giá NCC',
    module: 'Procurement',
    eventType: 'CREATE',
    entityType: 'SupplierQuotation',
  })
  async submitQuotation(
    @Param('id') id: string,
    @Body() quotationDto: SubmitRfqQuoteDto,
    @Req() req?: any,
  ) {
    assertValidObjectId(id, 'ID RFQ');
    const userId = String(req?.user?.sub || req?.user?.id || req?.user?._id || 'staff');
    this.enforceQuoteRateLimit(userId);
    await this.loadAndAuthorizeRfq(id, req);
    const sanitizedQuotation = pickWhitelistedRfqQuotation(quotationDto);
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.submit_quote', {
      id,
      quotation: sanitizedQuotation,
    });
    if (this.websocketGateway?.server) {
      const payload = {
        rfqId: id,
        supplierId: sanitizedQuotation.supplierId,
        timestamp: new Date(),
      };
      this.websocketGateway.server.to('admin').emit('rfq_quote_submitted', payload);
      this.websocketGateway.server.to('warehouse').emit('rfq_quote_submitted', payload);
    }
    return result;
  }

  @Post(':id/award')
  @ApiOperation({ summary: 'Chọn thầu NCC và tự động phát hành đơn đặt hàng PO' })
  @AuditLogAction({
    actionCode: 'RFQ_AWARD',
    actionName: 'Chọn thầu RFQ & Sinh PO tự động',
    module: 'Procurement',
    eventType: 'UPDATE',
    entityType: 'RequestForQuotation',
  })
  async awardRfq(
    @Param('id') id: string,
    @Body() body: AwardRfqDto,
    @Req() req: any,
  ) {
    assertValidObjectId(id, 'ID RFQ');
    await this.loadAndAuthorizeRfq(id, req);
    const awardPayload = {
      quotationId: body.quotationId,
      supplierId: body.supplierId,
      reason: body.reason,
      adjustToMoq: body.adjustToMoq,
      createdBy: req.user?.sub || req.user?.id || req.user?._id || 'ADMIN',
    };
    // Tắt retry cho thao tác tạo PO không idempotent
    const result = await sendKafkaMessage(
      this.inventoryClient,
      'inventory.rfq.award',
      {
        id,
        award: awardPayload,
      },
      { retries: 0 },
    );

    if (this.websocketGateway?.server) {
      this.websocketGateway.server.to('admin').emit('rfq_awarded', {
        rfqId: id,
        poId: result?.po?._id,
      });
    }
    return result;
  }
}
