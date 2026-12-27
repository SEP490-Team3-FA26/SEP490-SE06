import { Controller, Get, Post, Put, Body, Param, Req, Inject, OnModuleInit, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { ClientKafka } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../../utils/security/object-id.validator';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../core/guards/roles.guard';
import { Roles } from '../../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../../core/decorators/audit-log.decorator';

@ApiTags('💳 Supplier Credit & Debt')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'warehouse')
export class SupplierCreditController implements OnModuleInit {
  constructor(
    @Inject('SUPPLIER_SERVICE') private readonly supplierClient: ClientKafka,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.supplierClient, [
      'supplier.credit.check_limit',
      'supplier.credit.update_limit',
      'supplier.credit.record_grn',
      'supplier.credit.record_payment',
      'supplier.credit.debt_detail',
      'supplier.credit.debt_summary',
      'supplier.credit.debt_overdue',
      'supplier.credit.debt_aging',
    ]);
  }

  @Get('api/supplier-credit/summary')
  async getDebtSummary() {
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.debt_summary', {});
  }

  @Get('api/supplier-credit/overdue')
  async getOverdueDebts() {
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.debt_overdue', {});
  }

  @Post('api/supplier-credit/check-limit')
  async checkCreditLimit(@Body() data: { supplierId: string; amount: number }) {
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.check_limit', data);
  }

  @Get('api/suppliers/:id/credit')
  async getSupplierDebtDetail(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.debt_detail', { supplierId: id });
  }

  @Put('api/suppliers/:id/credit-limit')
  @Roles('admin', 'director', 'head_branch')
  @AuditLogAction({
    actionCode: 'SUPPLIER_CREDIT_LIMIT_UPDATE',
    actionName: 'Cập nhật hạn mức công nợ NCC',
    module: 'Supplier',
    eventType: 'UPDATE',
    entityType: 'SupplierCredit',
  })
  async updateCreditLimit(
    @Param('id') id: string,
    @Body() data: { creditLimit?: number; paymentTermDays?: number },
  ) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.update_limit', {
      supplierId: id,
      ...data,
    });
  }

  @Post('api/suppliers/:id/payment')
  @Roles('admin', 'director', 'head_branch')
  @AuditLogAction({
    actionCode: 'SUPPLIER_PAYMENT_RECORD',
    actionName: 'Ghi nhận thanh toán công nợ NCC',
    module: 'Supplier',
    eventType: 'CREATE',
    entityType: 'SupplierCreditTransaction',
  })
  async recordPayment(
    @Param('id') id: string,
    @Body() data: { amount: number; paymentMethod: string; notes?: string; performedBy?: string },
    @Req() req: any,
  ) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.record_payment', {
      supplierId: id,
      ...data,
      performedBy: req.user?.sub || req.user?.id,
    });
  }

  @Get('api/suppliers/:id/aging')
  async getSupplierAging(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.credit.debt_aging', { supplierId: id });
  }
}
