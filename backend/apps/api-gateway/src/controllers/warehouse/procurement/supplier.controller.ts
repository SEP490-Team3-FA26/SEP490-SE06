import { Controller, Get, Post, Put, Delete, Body, Param, Inject, OnModuleInit, UseGuards } from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../../utils/security/object-id.validator';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../core/guards/roles.guard';
import { Roles } from '../../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../../core/decorators/audit-log.decorator';
import { CreateSupplierDto, UpdateSupplierDto } from '../../../dto/warehouse/supplier.dto';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

@ApiTags('🏢 Suppliers')
@ApiBearerAuth()
@Controller('api/suppliers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'warehouse', 'branch')
export class SupplierController implements OnModuleInit {
  constructor(
    @Inject('SUPPLIER_SERVICE') private readonly supplierClient: ClientKafka,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.supplierClient, [
      'supplier.get_all',
      'supplier.get_by_id',
      'supplier.create',
      'supplier.update',
      'supplier.delete',
    ]);
  }

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách tất cả nhà cung cấp GDP' })
  async getAllSuppliers() {
    return await sendKafkaMessage(this.supplierClient, 'supplier.get_all', {});
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lấy thông tin chi tiết nhà cung cấp theo ID' })
  async getSupplierById(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.get_by_id', { id });
  }

  @Post()
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  @ApiOperation({ summary: 'Tạo nhà cung cấp mới' })
  @AuditLogAction({
    actionCode: 'SUPPLIER_CREATE',
    actionName: 'Tạo nhà cung cấp',
    module: 'Supplier',
    eventType: 'CREATE',
    entityType: 'Supplier',
  })
  async createSupplier(@Body() data: CreateSupplierDto) {
    return await sendKafkaMessage(this.supplierClient, 'supplier.create', data);
  }

  @Put(':id')
  @Roles('admin', 'director', 'head_branch', 'warehouse')
  @ApiOperation({ summary: 'Cập nhật thông tin nhà cung cấp' })
  @AuditLogAction({
    actionCode: 'SUPPLIER_UPDATE',
    actionName: 'Cập nhật nhà cung cấp',
    module: 'Supplier',
    eventType: 'UPDATE',
    entityType: 'Supplier',
  })
  async updateSupplier(@Param('id') id: string, @Body() data: UpdateSupplierDto) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.update', { id, data });
  }

  @Delete(':id')
  @Roles('admin', 'director', 'head_branch')
  @ApiOperation({ summary: 'Xóa nhà cung cấp' })
  @AuditLogAction({
    actionCode: 'SUPPLIER_DELETE',
    actionName: 'Xóa nhà cung cấp',
    module: 'Supplier',
    eventType: 'DELETE',
    entityType: 'Supplier',
  })
  async deleteSupplier(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã nhà cung cấp');
    return await sendKafkaMessage(this.supplierClient, 'supplier.delete', { id });
  }
}
