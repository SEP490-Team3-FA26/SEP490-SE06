import { Controller, Post, Get, Param, Body, Query, Req, Inject, Logger, OnModuleInit, Optional, UseGuards, ForbiddenException } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { ClientKafka } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../../utils/security/object-id.validator';
import { bumpWarehouseMapCacheVersion } from '../../../utils/cache/warehouse-map-cache.helper';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../core/guards/roles.guard';
import { Roles } from '../../../core/decorators/roles.decorator';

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
    console.log(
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

  @Get('recommend')
  async recommendStockTransfer(
    @Query('medicineId') medicineId: string,
    @Query('toBranchId') toBranchId: string,
    @Query('quantity') quantity: number,
    @Req() req: any,
  ) {
    // Ràng buộc phạm vi chi nhánh (fail-closed): branch/pharmacist luôn bị ép dùng req.user.branchId làm toBranchId
    const role = String(req?.user?.role || '').toLowerCase();
    let effectiveToBranchId = toBranchId;
    if (role === 'branch' || role === 'pharmacist') {
      const userBranchId = String(req?.user?.branchId || req?.user?.branch_id || '').trim();
      if (!userBranchId) {
        throw new ForbiddenException(
          'Tài khoản chi nhánh/dược sĩ chưa được gán branchId hợp lệ để đề xuất chuyển kho',
        );
      }
      effectiveToBranchId = userBranchId;
    }

    return await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.recommend', {
      medicineId,
      toBranchId: effectiveToBranchId,
      quantity: Number(quantity),
    });
  }

  @Post()
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  async createStockTransfer(
    @Body() data: { prId: string; shippedBy: string; fromBranchId?: string },
    @Req() req: any,
  ) {
    const shippedBy = req.user?.fullName || req.user?.sub || data.shippedBy;
    const fromBranchId = String(req.user?.role || '').toLowerCase() === 'branch' ? req.user?.branchId : data.fromBranchId;
    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.create', {
      ...data,
      shippedBy,
      fromBranchId,
    });
    if (!fromBranchId || fromBranchId === 'CENTRAL_WH') {
      await bumpWarehouseMapCacheVersion(this.cacheManager);
    }
    return res;
  }

  @Post('direct')
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  async createDirectStockTransfer(
    @Body() data: {
      fromBranchId: string;
      toBranchId: string;
      toBranchName: string;
      shippedBy: string;
      items: { medicineId: string; medicineName: string; quantity: number; unit?: string }[];
    },
    @Req() req: any,
  ) {
    const shippedBy = req.user?.fullName || req.user?.sub || data.shippedBy;
    const fromBranchId = String(req.user?.role || '').toLowerCase() === 'branch' ? req.user?.branchId : data.fromBranchId;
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
        ...data,
        fromBranchId,
        shippedBy,
        traceId,
      });
      if (!data.fromBranchId || data.fromBranchId === 'CENTRAL_WH') {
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
  async confirmStockTransferReceipt(
    @Param('id') id: string,
    @Body() body: { receivedBy: string; inspectionItems?: { medicineId: string; batchNo: string; actualQuantity: number }[]; inspectionNote?: string },
  ) {
    assertValidObjectId(id, 'Mã phiếu chuyển kho');
    const traceId = randomUUID();
    const context = {
      traceId,
      route: 'POST /api/stock-transfers/:id/receive',
      transferId: id,
      receivedBy: body.receivedBy,
    };

    this.logTransfer('RECEIVE_REQUEST', context);

    try {
      const result = await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.receive', {
        transferId: id,
        receivedBy: body.receivedBy,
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

  @Get()
  async listStockTransfers(
    @Query('status') status?: string,
    @Query('toBranchId') toBranchId?: string,
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Req() req?: any,
  ) {
    // Ràng buộc phạm vi chi nhánh (fail-closed): branch/pharmacist chỉ được xem phiếu chuyển kho đến đúng chi nhánh mình
    const role = String(req?.user?.role || '').toLowerCase();
    let effectiveToBranchId = toBranchId;
    if (role === 'branch' || role === 'pharmacist') {
      const userBranchId = String(req?.user?.branchId || req?.user?.branch_id || '').trim();
      if (!userBranchId) {
        throw new ForbiddenException(
          'Tài khoản chi nhánh/dược sĩ chưa được gán branchId hợp lệ để xem danh sách phiếu chuyển kho',
        );
      }
      effectiveToBranchId = userBranchId;
    }

    return await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.list', {
      status,
      toBranchId: effectiveToBranchId,
      limit: limit ? Number(limit) : undefined,
      page: page ? Number(page) : undefined,
    });
  }

  @Get(':id')
  async getStockTransferById(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã phiếu chuyển kho');
    return await sendKafkaMessage(this.inventoryClient, 'inventory.transfer.get_by_id', { id });
  }
}
