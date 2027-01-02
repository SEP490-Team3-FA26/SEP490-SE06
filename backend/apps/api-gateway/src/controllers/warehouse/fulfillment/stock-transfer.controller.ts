import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Query,
  Req,
  Inject,
  Logger,
  OnModuleInit,
  Optional,
  UseGuards,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ClientKafka } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../../utils/security/object-id.validator';
import { bumpWarehouseMapCacheVersion } from '../../../utils/cache/warehouse-map-cache.helper';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../core/guards/roles.guard';
import { Roles } from '../../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../../core/decorators/audit-log.decorator';
import {
  CreateDirectStockTransferDto,
  CreateStockTransferDto,
  ReceiveStockTransferDto,
} from '../../../dto/warehouse/stock-transfer.dto';

@ApiTags('🚚 Stock Transfers')
@ApiBearerAuth()
@Controller('api/stock-transfers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
export class StockTransferController implements OnModuleInit {
  private readonly logger = new Logger(StockTransferController.name);

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
  ) {}

  private logTransfer(event: string, payload: Record<string, unknown>) {
    this.logger.log(
      `[STOCK_TRANSFER] ${JSON.stringify({
        source: StockTransferController.name,
        event,
        ...payload,
      })}`,
    );
  }

  private logTransferError(event: string, payload: Record<string, unknown>, error: any) {
    this.logger.error(
      `[STOCK_TRANSFER] ${JSON.stringify({
        source: StockTransferController.name,
        event,
        ...payload,
        error: error?.message || String(error),
      })}`,
      error?.stack,
    );
  }

  /**
   * Trích xuất và bắt buộc branchId hợp lệ cho tài khoản thuộc phạm vi chi nhánh (fail-closed)
   */
  private getRequiredBranchId(req: any, actionDescription: string): string {
    const userBranchId = String(req?.user?.branchId || req?.user?.branch_id || '').trim();
    if (!userBranchId) {
      throw new ForbiddenException(
        `Tài khoản chưa được gán branchId hợp lệ để ${actionDescription}`,
      );
    }
    return userBranchId;
  }

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.transfer.create',
      'inventory.transfer.create_direct',
      'inventory.transfer.recommend',
      'inventory.transfer.receive',
      'inventory.transfer.list',
      'inventory.transfer.get_by_id',
    ]);
  }

  // =========================================================================
  // NHÓM READ (Đặt route tĩnh 'recommend' trước route động ':id')
  // =========================================================================

  @Get('recommend')
  @ApiOperation({ summary: 'Gợi ý điều chuyển tồn kho liên chi nhánh' })
  async recommendStockTransfer(
    @Query('medicineId') medicineId: string,
    @Query('toBranchId') toBranchId: string,
    @Query('quantity') quantity: number,
    @Req() req: any,
  ) {
    // Kiểm tra định dạng ObjectId 24 ký tự cho mã thuốc và số lượng nguyên dương (> 0)
    assertValidObjectId(medicineId, 'Mã thuốc');
    const rawQty = quantity === undefined || quantity === null ? '' : String(quantity).trim();
    const parsedQty = Number(rawQty);
    if (!rawQty || !Number.isInteger(parsedQty) || parsedQty <= 0) {
      throw new BadRequestException('Số lượng điều phối phải là số nguyên lớn hơn 0');
    }

    // Ràng buộc phạm vi chi nhánh (fail-closed): branch/pharmacist luôn bị ép dùng req.user.branchId làm toBranchId
    const role = String(req?.user?.role || '').toLowerCase();
    const effectiveToBranchId =
      role === 'branch' || role === 'pharmacist'
        ? this.getRequiredBranchId(req, 'đề xuất chuyển kho')
        : toBranchId;

    return await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.recommend', {
      medicineId,
      toBranchId: effectiveToBranchId,
      quantity: parsedQty,
    });
  }

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách phiếu chuyển kho (có phân trang)' })
  async listStockTransfers(
    @Query('status') status?: string,
    @Query('toBranchId') toBranchId?: string,
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Req() req?: any,
  ) {
    // Ràng buộc phạm vi chi nhánh (fail-closed): branch/pharmacist chỉ được xem phiếu chuyển kho đến đúng chi nhánh mình
    const role = String(req?.user?.role || '').toLowerCase();
    const effectiveToBranchId =
      role === 'branch' || role === 'pharmacist'
        ? this.getRequiredBranchId(req, 'xem danh sách phiếu chuyển kho')
        : toBranchId;

    return await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.list', {
      status,
      toBranchId: effectiveToBranchId,
      limit: limit ? Number(limit) : undefined,
      page: page ? Number(page) : undefined,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiết phiếu chuyển kho theo ID' })
  async getStockTransferById(@Param('id') id: string, @Req() req?: any) {
    assertValidObjectId(id, 'Mã phiếu chuyển kho');
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.get_by_id', { id });

    // Chặn truy cập chéo chi nhánh (IDOR) đối với tài khoản branch / pharmacist
    const role = String(req?.user?.role || '').toLowerCase();
    if (role === 'branch' || role === 'pharmacist') {
      const userBranchId = this.getRequiredBranchId(req, 'xem chi tiết phiếu chuyển kho');
      const record = result?.data ?? result;
      if (
        record &&
        record.fromBranchId !== userBranchId &&
        record.toBranchId !== userBranchId
      ) {
        throw new ForbiddenException('Bạn không có quyền xem phiếu chuyển kho của chi nhánh khác');
      }
    }

    return result;
  }

  // =========================================================================
  // NHÓM WRITE (Đặt route tĩnh 'direct' trước route động ':id/receive')
  // =========================================================================

  @Post()
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  @ApiOperation({ summary: 'Tạo phiếu chuyển kho từ đề xuất nhập hàng (PR)' })
  @AuditLogAction({
    actionCode: 'STOCK_TRANSFER_CREATE',
    actionName: 'Tạo phiếu chuyển kho từ PR',
    module: 'Inventory',
    eventType: 'CREATE',
    entityType: 'StockTransfer',
  })
  async createStockTransfer(
    @Body() data: CreateStockTransferDto,
    @Req() req: any,
  ) {
    const shippedBy = req.user?.fullName || req.user?.sub || data.shippedBy;
    const fromBranchId = data.fromBranchId;
    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.create', {
      prId: data.prId,
      shippedBy,
      fromBranchId,
    });
    if (!fromBranchId || fromBranchId === 'CENTRAL_WH') {
      await bumpWarehouseMapCacheVersion(this.cacheManager);
    }
    return res;
  }

  @Post('direct')
  // Cho phép chi nhánh (branch) tạo chuyển kho trực tiếp từ chính chi nhánh mình (fail-closed theo req.user.branchId)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch')
  @ApiOperation({ summary: 'Tạo phiếu chuyển kho trực tiếp liên chi nhánh / kho tổng' })
  @AuditLogAction({
    actionCode: 'STOCK_TRANSFER_CREATE_DIRECT',
    actionName: 'Tạo phiếu chuyển kho trực tiếp',
    module: 'Inventory',
    eventType: 'CREATE',
    entityType: 'StockTransfer',
  })
  async createDirectStockTransfer(
    @Body() data: CreateDirectStockTransferDto,
    @Req() req: any,
  ) {
    const role = String(req?.user?.role || '').toLowerCase();
    const shippedBy = req.user?.fullName || req.user?.sub || data.shippedBy;
    const fromBranchId =
      role === 'branch'
        ? this.getRequiredBranchId(req, 'chuyển kho trực tiếp')
        : data.fromBranchId;

    const traceId = randomUUID();
    const totalQuantity = (data.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const context = {
      traceId,
      route: 'POST /api/stock-transfers/direct',
      fromBranchId,
      toBranchId: data.toBranchId,
      itemCount: data.items?.length || 0,
      totalQuantity,
      shippedBy,
    };

    this.logTransfer('DIRECT_REQUEST', context);

    try {
      const result = await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.create_direct', {
        fromBranchId,
        toBranchId: data.toBranchId,
        toBranchName: data.toBranchName,
        shippedBy,
        items: data.items,
        traceId,
      });
      // Dùng fromBranchId đã chuẩn hóa thay vì data.fromBranchId thô từ client
      if (!fromBranchId || fromBranchId === 'CENTRAL_WH') {
        await bumpWarehouseMapCacheVersion(this.cacheManager);
      }
      this.logTransfer('DIRECT_RESPONSE', {
        ...context,
        success: result?.success,
        transferId: result?.data?._id,
        transferCode: result?.data?.transferCode,
        status: result?.data?.status,
      });
      return result;
    } catch (error) {
      this.logTransferError('DIRECT_ERROR', context, error);
      throw error;
    }
  }

  @Post(':id/receive')
  @ApiOperation({ summary: 'Xác nhận nhận hàng chuyển kho tại chi nhánh đích' })
  @AuditLogAction({
    actionCode: 'STOCK_TRANSFER_RECEIVE',
    actionName: 'Xác nhận nhận hàng chuyển kho',
    module: 'Inventory',
    eventType: 'UPDATE',
    entityType: 'StockTransfer',
  })
  async confirmStockTransferReceipt(
    @Param('id') id: string,
    @Body() body: ReceiveStockTransferDto,
    @Req() req: any,
  ) {
    assertValidObjectId(id, 'Mã phiếu chuyển kho');
    // Luôn ưu tiên danh tính người nhận từ JWT đã xác thực thay vì tin body.receivedBy
    const receivedBy = req.user?.fullName || req.user?.sub || body.receivedBy;
    const traceId = randomUUID();
    const context = {
      traceId,
      route: 'POST /api/stock-transfers/:id/receive',
      transferId: id,
      receivedBy,
    };

    this.logTransfer('RECEIVE_REQUEST', context);

    try {
      const result = await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.receive', {
        transferId: id,
        receivedBy,
        callerBranchId: req.user?.branchId,
        callerRole: req.user?.role,
        inspectionItems: body.inspectionItems,
        inspectionNote: body.inspectionNote,
        traceId,
      });
      this.logTransfer('RECEIVE_RESPONSE', {
        ...context,
        success: result?.success,
        transferCode: result?.data?.transferCode,
        status: result?.data?.status,
      });
      return result;
    } catch (error) {
      this.logTransferError('RECEIVE_ERROR', context, error);
      throw error;
    }
  }
}
