import { Controller, Post, Get, Body, Param, Query, Inject, OnModuleInit, UseGuards, Req, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { ClientKafka, RpcException } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { bumpWarehouseMapCacheVersion } from '../../utils/cache/warehouse-map-cache.helper';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../core/decorators/audit-log.decorator';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';

@ApiTags('🛒 POS Sales')
@ApiBearerAuth()
@Controller('api/sales')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'branch', 'pharmacist', 'warehouse')
export class SalesController implements OnModuleInit {
  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    @Inject('USER_SERVICE') private readonly userClient: ClientKafka,
    @Inject('ORDER_SERVICE') private readonly orderClient: ClientKafka,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.sale.create',
      'inventory.sale.list',
      'inventory.sale.get',
      'inventory.sale.return',
      'inventory.sale.exchange',
    ]);
    await subscribeToKafkaTopics(this.userClient, [
      'hr.attendance.verify_active_shift',
    ]);
    await subscribeToKafkaTopics(this.orderClient, [
      'vouchers.claim',
    ]);
  }

  @Post()
  @AuditLogAction({
    actionCode: 'SALES_CREATE',
    actionName: 'Bán lẻ thuốc tại quầy',
    module: 'Sales',
    eventType: 'CREATE',
    entityType: 'SalesOrder',
  })
  async createSalesOrder(@Body() data: any, @Req() req: any) {
    if (req.user) {
      // Ghi đè tuyệt đối từ JWT claims để chống Parameter Tampering / trục lợi hoa hồng (T-SEC-02)
      data.soldBy = req.user.fullName || data.soldBy;
      data.pharmacistId = req.user.sub;
      if (['pharmacist', 'branch'].includes(req.user.role) && req.user.branchId) {
        data.branchId = req.user.branchId;
      }
    }

    // Chốt chặn ca trực và điểm danh cho Dược sĩ (POS Shift Guard)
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

    if (data.type === 'PRESCRIPTION') {
      if (!req.user?.sub) {
        throw new RpcException({ message: 'Chỉ dược sĩ đã đăng nhập mới được duyệt đơn kê đơn', statusCode: 403 });
      }
      data.approvedBy = req.user.sub;
      data.approvedAt = new Date().toISOString();
    }

    // 🛡️ Kiểm toán & Trừ lượt dùng Voucher nguyên tử nếu quầy có áp dụng mã giảm giá
    if (data.voucherCode) {
      try {
        const claimRes: any = await sendKafkaMessage(this.orderClient, 'vouchers.claim', { code: data.voucherCode });
        if (claimRes && claimRes.success === false) {
          throw new BadRequestException(claimRes.message || 'Mã giảm giá đã hết lượt dùng hoặc không hợp lệ');
        }
      } catch (claimErr: any) {
        throw new BadRequestException(claimErr.message || 'Không thể áp dụng mã giảm giá lúc này');
      }
    }

    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.sale.create', data);
    
    // Evict seasonal analysis cache on sales changes
    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const branch = data.branchId || 'all';
      await this.cacheManager.del(`reports:seasonal-analysis:${branch}:${currentMonth}`);
      await this.cacheManager.del(`reports:seasonal-analysis:all:${currentMonth}`);
      if (!data.branchId || data.branchId === 'CENTRAL_WH') {
        await bumpWarehouseMapCacheVersion(this.cacheManager);
      }
      console.log(`🗑️ [Cache Evict] Evicted seasonal analysis cache for branch ${branch}`);
    } catch (err) {
      console.error('Lỗi xóa cache trong SalesController:', err);
    }

    return result;
  }

  @Get()
  async listSalesOrders(@Query('search') search?: string, @Query('type') type?: string, @Req() req?: any) {
    const role = String(req?.user?.role || '').toLowerCase();
    // Khóa phạm vi chi nhánh cho nhân sự tuyến cơ sở để tránh xem chéo đơn chi nhánh khác
    const branchId = ['branch', 'pharmacist'].includes(role) ? req?.user?.branchId : undefined;
    return await sendKafkaMessage(this.inventoryClient, 'inventory.sale.list', { search, type, branchId });
  }

  @Get(':id')
  async getSalesOrderById(@Param('id') id: string, @Req() req?: any) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID hóa đơn bán hàng không hợp lệ');
    }
    const order: any = await sendKafkaMessage(this.inventoryClient, 'inventory.sale.get', { id });
    const role = String(req?.user?.role || '').toLowerCase();
    if (['branch', 'pharmacist'].includes(role) && order?.branchId && req?.user?.branchId && order.branchId !== req.user.branchId) {
      throw new ForbiddenException('Bạn không có quyền xem hóa đơn của chi nhánh khác');
    }
    return order;
  }

  @Post('return')
  async processReturn(@Body() data: any, @Req() req: any) {
    const role = String(req?.user?.role || '').toLowerCase();
    if (['branch', 'pharmacist'].includes(role) && req?.user?.branchId) {
      data.branchId = req.user.branchId;
    }
    if (req.user?.fullName && !data.soldBy) data.soldBy = req.user.fullName;
    return await sendKafkaMessage(this.inventoryClient, 'inventory.sale.return', data);
  }

  @Post('exchange')
  async processExchange(@Body() data: any, @Req() req: any) {
    const role = String(req?.user?.role || '').toLowerCase();
    if (['branch', 'pharmacist'].includes(role) && req?.user?.branchId) {
      data.branchId = req.user.branchId;
    }
    if (req.user?.fullName && !data.soldBy) data.soldBy = req.user.fullName;
    return await sendKafkaMessage(this.inventoryClient, 'inventory.sale.exchange', data);
  }
}
