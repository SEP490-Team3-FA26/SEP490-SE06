import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  UseGuards,
  Inject,
  Optional,
  OnModuleInit,
  Query,
  Request,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';

const ALLOWED_EMPLOYEE_ROLES = [
  'admin',
  'director',
  'head_branch',
  'warehouse',
  'branch',
  'pharmacist',
  'moh_inspector',
];
const GLOBAL_EMPLOYEE_SCOPES = new Set(['admin', 'director', 'head_branch']);

@ApiTags('🛡️ Admin & Branch Employee Management')
@Controller('api/admin/employees')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'branch', 'director')
@ApiBearerAuth()
export class AdminEmployeeController implements OnModuleInit {
  constructor(
    @Inject('USER_SERVICE') private readonly kafkaClient: ClientKafka,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.kafkaClient, [
      'user.admin.employee.create',
      'user.admin.employee.list',
      'user.admin.employee.get',
      'user.admin.employee.update',
      'user.admin.employee.ban_unban',
      'user.admin.employee.delete',
      'user.admin.employee.approve',
      'user.admin.employee.lookup',
      'user.admin.employee.transfer.create',
      'user.admin.employee.transfer.list',
      'user.admin.employee.transfer.respond',
    ]);
  }

  @Get()
  @Roles('admin', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy danh sách nhân viên' })
  async listEmployees(@Query() query: any, @Request() req: any) {
    const reqRole = String(req.user?.role || '').toLowerCase();
    const safePage = Math.max(1, Number(query?.page) || 1);
    const safeLimit = Math.min(Math.max(1, Number(query?.limit) || 20), 100);
    const filter: any = {
      page: safePage,
      limit: safeLimit,
      requesterRole: reqRole,
    };

    // Chỉ chấp nhận các vai trò nhân sự hợp lệ, chặn truy vấn rò rỉ dữ liệu khách hàng (role=user)
    if (query?.role !== undefined && query?.role !== '' && query?.role !== 'all') {
      const requestedRole = String(query.role).toLowerCase().trim();
      if (!ALLOWED_EMPLOYEE_ROLES.includes(requestedRole)) {
        throw new BadRequestException('Vai trò nhân viên không hợp lệ');
      }
      filter.role = requestedRole;
    }

    // Dược sĩ và quản lý chi nhánh luôn bị khóa trong phạm vi chi nhánh từ JWT, không cho dùng unassigned=true
    if (!GLOBAL_EMPLOYEE_SCOPES.has(reqRole)) {
      filter.branchId = req.user?.branchId;
    } else if (query?.unassigned === 'true' || query?.unassigned === true) {
      filter.unassigned = true;
    } else if (query?.branchId) {
      filter.branchId = query.branchId;
    }

    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.list', filter);
  }

  @Get('lookup')
  @Roles('admin', 'branch')
  @ApiOperation({ summary: 'Tra cứu nhân viên theo email hoặc số điện thoại' })
  async lookupEmployees(@Query('query') query: string) {
    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.lookup', { query });
  }

  @Get('transfer-requests')
  @Roles('admin', 'branch', 'pharmacist', 'director')
  @ApiOperation({ summary: 'Lấy danh sách yêu cầu điều chuyển nhân sự' })
  async listTransferRequests(@Query('status') status: string, @Request() req: any) {
    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.transfer.list', {
      userId: req.user?.sub || req.user?._id,
      role: req.user?.role,
      branchId: req.user?.branchId,
      status,
    });
  }

  @Get('transfers')
  @Roles('admin', 'branch', 'pharmacist', 'director')
  @ApiOperation({ summary: 'Alias lấy danh sách yêu cầu điều chuyển nhân sự' })
  async listTransfersAlias(@Query('status') status: string, @Request() req: any) {
    return await this.listTransferRequests(status, req);
  }

  @Post('transfer-requests')
  @Roles('branch')
  @ApiOperation({ summary: 'Tạo yêu cầu điều chuyển nhân sự vào chi nhánh' })
  async createTransferRequest(@Body() body: { employeeId: string; note?: string }, @Request() req: any) {
    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.transfer.create', {
      employeeId: body.employeeId,
      note: body.note,
      requesterId: req.user?.sub || req.user?._id,
      requesterName: req.user?.fullName || req.user?.name || 'Quản lý cơ sở',
      requesterBranchId: req.user?.branchId,
    });
  }

  @Put('transfer-requests/:id/respond')
  @Roles('admin', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Phản hồi yêu cầu điều chuyển nhân sự' })
  async respondTransferRequest(
    @Param('id') id: string,
    @Body() body: { action: 'approve' | 'reject'; responseNote?: string; scheduleResolution?: 'cancel_upcoming_shifts' | 'defer' },
    @Request() req: any,
  ) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID yêu cầu điều chuyển không hợp lệ');
    }
    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.transfer.respond', {
      requestId: id,
      userId: req.user?.sub || req.user?._id,
      role: req.user?.role,
      branchId: req.user?.branchId,
      action: body.action,
      responseNote: body.responseNote,
      scheduleResolution: body.scheduleResolution,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lấy thông tin chi tiết nhân viên' })
  async getEmployee(@Param('id') id: string, @Request() req: any) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID nhân viên không hợp lệ');
    }
    // Chặn quản lý chi nhánh xem chi tiết nhân sự thuộc chi nhánh khác
    const employee: any = await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.get', { id });
    const reqRole = String(req?.user?.role || '').toLowerCase();
    if (reqRole === 'branch' && employee?.branchId && req?.user?.branchId && employee.branchId !== req.user.branchId) {
      throw new ForbiddenException('Bạn chỉ có quyền xem nhân viên thuộc chi nhánh của mình');
    }
    return employee;
  }

  @Post()
  @ApiOperation({ summary: 'Tạo tài khoản nhân viên mới' })
  async createEmployee(@Body() data: any, @Request() req: any) {
    const reqRole = String(req.user?.role || '').toLowerCase();
    // Chỉ admin được tạo tài khoản có quyền admin/director; director không được tự tạo admin
    const targetRole = String(data?.role || '').toLowerCase();
    if (reqRole !== 'admin' && ['admin', 'director'].includes(targetRole)) {
      throw new ForbiddenException('Bạn không có quyền tạo tài khoản admin hoặc director');
    }
    const payload = {
      email: data?.email,
      phone: data?.phone,
      fullName: data?.fullName,
      password: data?.password,
      role: reqRole === 'branch' ? 'pharmacist' : data?.role,
      branchId: reqRole === 'branch' ? req.user?.branchId : data?.branchId,
      requesterRole: reqRole,
      requesterBranchId: req.user?.branchId,
    };
    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.create', payload);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Cập nhật thông tin nhân viên' })
  async updateEmployee(@Param('id') id: string, @Body() data: any, @Request() req: any) {
    const reqRole = String(req.user?.role || '').toLowerCase();
    const targetRole = String(data?.role || '').toLowerCase();
    if (reqRole !== 'admin' && ['admin', 'director'].includes(targetRole)) {
      throw new ForbiddenException('Bạn không có quyền gán vai trò admin hoặc director');
    }
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID nhân viên không hợp lệ');
    }
    const payload = {
      id,
      fullName: data?.fullName,
      phone: data?.phone,
      password: data?.password,
      role: reqRole === 'branch' ? 'pharmacist' : data?.role,
      branchId: reqRole === 'branch' ? req.user?.branchId : data?.branchId,
      requesterRole: reqRole,
      requesterBranchId: req.user?.branchId,
    };
    const result: any = await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.update', payload);
    // Đánh dấu thu hồi phiên cũ trong Redis nếu có thay đổi vai trò hoặc chi nhánh
    if (this.cacheManager && result && !result.error && (data?.role !== undefined || data?.branchId !== undefined)) {
      await this.cacheManager.set(
        `auth:user_state:${id}`,
        { isActive: result.isActive !== false, revokedBefore: Math.floor(Date.now() / 1000) },
        24 * 60 * 60 * 1000,
      );
    }
    return result;
  }

  @Put(':id/ban')
  @ApiOperation({ summary: 'Ban / Unban nhân viên' })
  async toggleBanEmployee(@Param('id') id: string, @Request() req: any) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID nhân viên không hợp lệ');
    }
    const result: any = await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.ban_unban', {
      id,
      requesterRole: req.user?.role,
      requesterBranchId: req.user?.branchId,
    });
    // Cập nhật ngay trạng thái khóa/mở khóa vào Redis để chặn JWT cũ tức thì
    if (this.cacheManager && result && !result.error && typeof result.isActive === 'boolean') {
      await this.cacheManager.set(
        `auth:user_state:${id}`,
        {
          isActive: result.isActive,
          revokedBefore: result.isActive ? 0 : Math.floor(Date.now() / 1000),
        },
        24 * 60 * 60 * 1000,
      );
    }
    return result;
  }

  @Delete(':id')
  @Roles('admin')
  @ApiOperation({ summary: 'Xóa tài khoản nhân viên (chỉ Admin)' })
  async deleteEmployee(@Param('id') id: string, @Request() req: any) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID nhân viên không hợp lệ');
    }
    const result: any = await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.delete', {
      id,
      requesterRole: req.user?.role,
      requesterBranchId: req.user?.branchId,
    });
    // Đánh dấu tài khoản đã bị xóa vào Redis để chặn JWT cũ tức thì
    if (this.cacheManager && result && !result.error && result.success) {
      await this.cacheManager.set(
        `auth:user_state:${id}`,
        { isActive: false, deleted: true, revokedBefore: Math.floor(Date.now() / 1000) },
        24 * 60 * 60 * 1000,
      );
    }
    return result;
  }

  @Put(':id/approve')
  @Roles('admin')
  @ApiOperation({ summary: 'Phê duyệt / Từ chối tài khoản nhân viên (chỉ Admin)' })
  async approveEmployee(@Param('id') id: string, @Body() body: { action: 'approve' | 'reject' }, @Request() req: any) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID nhân viên không hợp lệ');
    }
    return await sendKafkaMessage(this.kafkaClient, 'user.admin.employee.approve', {
      id,
      action: body.action,
      requesterRole: req.user?.role,
    });
  }
}
