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
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka.helper';
import { AppWebsocketGateway } from '../../modules/websocket/websocket.gateway';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../core/decorators/audit-log.decorator';

@ApiTags('📦 RFQ - Yêu cầu báo giá NCC')
@ApiBearerAuth()
@Controller(['api/rfqs', 'api/rfq'])
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'warehouse')
export class RfqController implements OnModuleInit {
  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly websocketGateway: AppWebsocketGateway,
  ) {}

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
  async createRfq(@Body() body: any, @Req() req: any) {
    const payload = {
      ...body,
      createdBy: req.user?.id || req.user?._id || 'ADMIN',
      createdByName: req.user?.name || req.user?.username || 'Quản lý thu mua',
      branchId: req.user?.branchId || 'CENTRAL_WH',
    };
    return await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.create', payload);
  }

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách RFQ' })
  async listRfqs(@Query('status') status?: string, @Query('branchId') branchId?: string) {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.list', {
      status,
      branchId,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lấy chi tiết RFQ và ma trận so sánh bảng báo giá' })
  async getRfqById(@Param('id') id: string) {
    if (!id || id === 'undefined' || id === 'null' || !id.trim()) {
      throw new BadRequestException('ID RFQ không hợp lệ');
    }
    return await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.get_by_id', id);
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
  async sendRfq(@Param('id') id: string) {
    if (!id || id === 'undefined' || id === 'null' || !id.trim()) {
      throw new BadRequestException('ID RFQ không hợp lệ');
    }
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
  async submitQuotation(@Param('id') id: string, @Body() quotationDto: any) {
    if (!id || id === 'undefined' || id === 'null' || !id.trim()) {
      throw new BadRequestException('ID RFQ không hợp lệ');
    }
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.submit_quote', {
      id,
      quotation: quotationDto,
    });
    if (this.websocketGateway?.server) {
      this.websocketGateway.server.emit('rfq_quote_submitted', {
        rfqId: id,
        supplierId: quotationDto.supplierId,
        timestamp: new Date(),
      });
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
    @Body() body: { quotationId: string; supplierId: string; reason?: string; adjustToMoq?: boolean },
    @Req() req: any,
  ) {
    if (!id || id === 'undefined' || id === 'null' || !id.trim()) {
      throw new BadRequestException('ID RFQ không hợp lệ');
    }
    const awardPayload = {
      ...body,
      createdBy: req.user?.id || req.user?._id || 'ADMIN',
    };
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.award', {
      id,
      award: awardPayload,
    });

    if (this.websocketGateway?.server) {
      this.websocketGateway.server.to('admin').emit('rfq_awarded', {
        rfqId: id,
        poId: result?.po?._id,
      });
    }
    return result;
  }
}
