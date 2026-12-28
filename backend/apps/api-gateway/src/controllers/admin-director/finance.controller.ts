import { Controller, Get, Post, Query, Body, Inject, OnModuleInit, UseGuards, Req } from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { ApiTags, ApiOperation, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../core/decorators/audit-log.decorator';

@ApiTags('💰 Finance & Cash Flow')
@Controller('api/finance')
export class FinanceController implements OnModuleInit {
  constructor(
    @Inject('ORDER_SERVICE') private readonly ordersClient: ClientKafka,
  ) { }

  async onModuleInit() {
    await subscribeToKafkaTopics(this.ordersClient, [
      'finance.expense.create',
      'finance.expense.list',
      'finance.cashflow.summary',
      'finance.payment_voucher.create',
      'finance.payment_voucher.list',
    ]);
  }

  @Post('expenses')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'head_branch')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create operational fixed expense record' })
  @AuditLogAction({
    actionCode: 'FINANCE_EXPENSE_CREATE',
    actionName: 'Create fixed expense',
    module: 'Finance',
    eventType: 'CREATE',
    entityType: 'Expense',
  })
  async createExpense(@Body() body: any) {
    return await sendKafkaMessage(this.ordersClient, 'finance.expense.create', body);
  }

  @Get('expenses')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch', 'accountant')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get list of fixed expenses' })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'category', required: false, type: String })
  @ApiQuery({ name: 'year', required: false, type: String })
  async getExpenses(
    @Req() req: any,
    @Query('branchId') branchId?: string,
    @Query('category') category?: string,
    @Query('year') year?: string,
  ) {
    const role = String(req.user?.role || '').toLowerCase();
    const effectiveBranchId = role === 'branch' ? req.user?.branchId : branchId;
    return await sendKafkaMessage(this.ordersClient, 'finance.expense.list', {
      branchId: effectiveBranchId,
      category,
      year,
    });
  }

  @Get('cashflow')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch', 'accountant')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Consolidated cash flow and drawer analysis by shift, day, or month' })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'year', required: false, type: String })
  @ApiQuery({ name: 'viewType', required: false, type: String })
  @ApiQuery({ name: 'date', required: false, type: String })
  async getCashFlowSummary(
    @Req() req: any,
    @Query('branchId') branchId?: string,
    @Query('year') year?: string,
    @Query('viewType') viewType?: string,
    @Query('date') date?: string,
  ) {
    const role = String(req.user?.role || '').toLowerCase();
    const effectiveBranchId = role === 'branch' ? req.user?.branchId : branchId;
    return await sendKafkaMessage(this.ordersClient, 'finance.cashflow.summary', {
      branchId: effectiveBranchId,
      year,
      viewType,
      date,
    });
  }

  @Get('daily-summary')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch', 'accountant')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Thống kê tài chính & dòng tiền hàng ngày (Daily Summary)' })
  async getDailySummary(
    @Req() req: any,
    @Query('branchId') branchId?: string,
    @Query('date') date?: string,
  ) {
    const role = String(req.user?.role || '').toLowerCase();
    const effectiveBranchId = role === 'branch' ? req.user?.branchId : branchId;
    const today = date || new Date().toISOString().split('T')[0];
    return await sendKafkaMessage(this.ordersClient, 'finance.cashflow.summary', {
      branchId: effectiveBranchId,
      viewType: 'day',
      date: today,
    });
  }

  @Post('payment-vouchers')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'head_branch', 'branch', 'accountant')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create supplier and partner payment voucher' })
  @AuditLogAction({
    actionCode: 'FINANCE_PAYMENT_VOUCHER_CREATE',
    actionName: 'Create payment voucher',
    module: 'Finance',
    eventType: 'CREATE',
    entityType: 'PaymentVoucher',
  })
  async createPaymentVoucher(@Body() body: any, @Req() req: any) {
    const user = req.user || {};
    const role = String(user.role || '').toLowerCase();
    const payload = {
      ...body,
      branchId: role === 'branch' ? user.branchId : body?.branchId,
      createdBy: user.sub || user.userId || user.id,
      createdByName: user.fullName || user.username || 'Staff',
    };
    return await sendKafkaMessage(this.ordersClient, 'finance.payment_voucher.create', payload);
  }

  @Get('payment-vouchers')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch', 'accountant')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get list of supplier and partner payment vouchers' })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'recipientType', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'startDate', required: false, type: String })
  @ApiQuery({ name: 'endDate', required: false, type: String })
  async getPaymentVouchers(
    @Req() req: any,
    @Query('branchId') branchId?: string,
    @Query('recipientType') recipientType?: string,
    @Query('status') status?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const role = String(req.user?.role || '').toLowerCase();
    const effectiveBranchId = role === 'branch' ? req.user?.branchId : branchId;
    return await sendKafkaMessage(this.ordersClient, 'finance.payment_voucher.list', {
      branchId: effectiveBranchId,
      recipientType,
      status,
      startDate,
      endDate,
    });
  }
}
