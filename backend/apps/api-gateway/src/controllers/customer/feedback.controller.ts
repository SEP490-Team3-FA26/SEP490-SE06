import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Inject,
  OnModuleInit,
  UseGuards,
  Req,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../core/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import {
  CreateFeedbackDto,
  ResolveFeedbackDto,
  BranchFeedbackQueryDto,
} from '../../dto/customer/feedback.dto';

@ApiTags('⭐ Customer Experience & Branch Feedback')
@Controller('api/feedbacks')
export class FeedbackController implements OnModuleInit {
  private readonly CHAIN_SUMMARY_CACHE_KEY = 'feedback:chain_summary';
  private readonly CHAIN_SUMMARY_TTL = 15 * 60 * 1000; // 15 phút (ms)

  constructor(
    @Inject('USER_SERVICE') private readonly userClient: ClientKafka,
    @Inject('ORDER_SERVICE') private readonly orderClient: ClientKafka,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.userClient, [
      'user.feedback.create',
      'user.feedback.get_by_branch',
      'user.feedback.resolve',
      'user.feedback.chain_summary',
      'user.feedback.get_by_customer',
      'user.feedback.staff_performance',
      'user.feedback.branch_performance',
    ]);
    await subscribeToKafkaTopics(this.orderClient, ['orders.check']);
  }

  // =========================================================================
  // 1. PUBLIC: Tra cứu thông tin đơn hàng từ mã QR hóa đơn để mở Form Đánh Giá
  // =========================================================================
  @Get('lookup/:orderCode')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Tra cứu thông tin đơn hàng từ mã QR trên hóa đơn (tự che SĐT/tên nếu chưa đăng nhập)' })
  async lookupOrderForFeedback(@Param('orderCode') orderCode: string, @Req() req?: any) {
    let orderInfo: any = null;
    try {
      const numCode = Number(orderCode);
      if (!isNaN(numCode)) {
        orderInfo = await sendKafkaMessage(this.orderClient, 'orders.check', { orderCode: numCode });
      }
    } catch (e: any) {
      // Bỏ qua lỗi nếu không tìm thấy đơn, vẫn cho phép form hoạt động
    }

    const orderData = orderInfo?.order || orderInfo || {};
    const role = String(req?.user?.role || '').toLowerCase();
    const isStaff = ['admin', 'director', 'head_branch', 'branch', 'pharmacist'].includes(role);
    const isOwner = Boolean(req?.user?.sub && orderData.userId && String(orderData.userId) === String(req.user.sub));
    const rawPhone = String(orderData.patientPhone || orderData.phone || '');
    const rawName = String(orderData.patientName || orderData.customerName || '');
    const maskedPhone = (!isStaff && !isOwner && rawPhone.length >= 4) ? `***${rawPhone.slice(-3)}` : rawPhone;
    const maskedName = (!isStaff && !isOwner && rawName.trim()) ? `${rawName.trim().slice(0, 1)}***` : rawName;

    return {
      orderCode,
      branchId: orderData.branchId || 'BR-001',
      branchName: orderData.branchName || 'Chi nhánh ABC Pharmacy',
      customerPhone: maskedPhone,
      customerName: maskedName,
      pharmacistName: orderData.pharmacistName || orderData.staffName || 'Dược sĩ phụ trách',
      totalAmount: orderData.totalAmount || 0,
      createdAt: orderData.createdAt || new Date(),
    };
  }

  // =========================================================================
  // 2. PUBLIC/CUSTOMER: Gửi đánh giá dịch vụ, tích điểm Loyalty & nhận Voucher
  // =========================================================================
  @Post()
  @ApiOperation({ summary: 'Khách hàng gửi đánh giá trải nghiệm tại chi nhánh' })
  async submitFeedback(@Body() dto: CreateFeedbackDto) {
    const result = await sendKafkaMessage(this.userClient, 'user.feedback.create', dto);
    // Invalidate báo cáo CSAT chuỗi trong Redis Cache để dữ liệu luôn phản ánh mới nhất
    await this.cacheManager.del(this.CHAIN_SUMMARY_CACHE_KEY);
    return result;
  }

  @Get('customer/:phone')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Lấy danh sách phản hồi của khách hàng theo số điện thoại (yêu cầu đăng nhập đúng chủ SĐT hoặc nhân sự)' })
  async getFeedbacksByCustomerPhone(@Param('phone') phone: string, @Req() req: any) {
    const role = String(req?.user?.role || '').toLowerCase();
    const isStaff = ['admin', 'director', 'head_branch', 'branch', 'pharmacist'].includes(role);
    if (!isStaff && String(req?.user?.phone || '') !== String(phone || '')) {
      throw new ForbiddenException('Bạn không có quyền xem phản hồi của số điện thoại khác.');
    }
    return await sendKafkaMessage(this.userClient, 'user.feedback.get_by_customer', { customerPhone: phone });
  }

  // =========================================================================
  // 3. TRƯỞNG CHI NHÁNH / ADMIN: Lấy danh sách phản hồi & CSAT của chi nhánh
  // =========================================================================
  @Get('branch/:branchId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy danh sách phản hồi & CSAT của chi nhánh' })
  async getFeedbacksByBranch(
    @Param('branchId') branchId: string,
    @Query() query: BranchFeedbackQueryDto,
    @Req() req?: any,
  ) {
    const role = String(req?.user?.role || '').toLowerCase();
    if (['branch', 'pharmacist'].includes(role) && req?.user?.branchId && req.user.branchId !== branchId) {
      throw new ForbiddenException('Bạn không có quyền xem phản hồi của chi nhánh khác');
    }
    return await sendKafkaMessage(this.userClient, 'user.feedback.get_by_branch', {
      branchId,
      status: query.status,
      rating: query.rating,
      page: query.page || 1,
      limit: query.limit || 20,
    });
  }

  // =========================================================================
  // 4. TRƯỞNG CHI NHÁNH: Đóng phiếu xử lý khiếu nại (1-2 sao) trong SLA 24h
  // =========================================================================
  @Patch(':id/resolve')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Trưởng chi nhánh cập nhật biên bản giải quyết khiếu nại' })
  async resolveFeedback(
    @Param('id') id: string,
    @Body() dto: ResolveFeedbackDto,
    @Req() req: any,
  ) {
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException('ID phản hồi không hợp lệ');
    }
    const resolutionData = {
      ...dto,
      handledBy: req.user?.sub || req.user?.id || 'branch-manager',
      handledByName: req.user?.name || req.user?.email || 'Trưởng chi nhánh',
    };
    const result = await sendKafkaMessage(this.userClient, 'user.feedback.resolve', {
      id,
      resolution: resolutionData,
    });
    // Invalidate cache sau khi giải quyết khiếu nại
    await this.cacheManager.del(this.CHAIN_SUMMARY_CACHE_KEY);
    return result;
  }

  // =========================================================================
  // 5. ADMIN / BAN GIÁM ĐỐC: Báo cáo xếp hạng CSAT toàn chuỗi (Redis Cache-Aside)
  // =========================================================================
  @Get('analytics/chain-summary')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Báo cáo xếp hạng mức độ hài lòng CSAT toàn chuỗi (Redis Cache)' })
  async getChainFeedbackSummary() {
    // 1. Kiểm tra cache
    const cachedData = await this.cacheManager.get(this.CHAIN_SUMMARY_CACHE_KEY);
    if (cachedData) {
      return cachedData;
    }

    // 2. Cache miss -> Lấy dữ liệu qua Kafka
    const summary = await sendKafkaMessage(this.userClient, 'user.feedback.chain_summary', {});
    if (summary) {
      await this.cacheManager.set(this.CHAIN_SUMMARY_CACHE_KEY, summary, this.CHAIN_SUMMARY_TTL);
    }
    return summary;
  }

  // =========================================================================
  // 6. BÁO CÁO HIỆU SUẤT DƯỢC SĨ BÁN HÀNG: Top 5* & Cảnh báo 1-2*
  // =========================================================================
  @Get('analytics/staff-performance')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Báo cáo hiệu suất nhân viên bán hàng: Top 5 sao & nhân viên có tỷ lệ 1-2 sao' })
  async getStaffPerformance(
    @Query('branchId') branchId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Req() req?: any,
  ) {
    const role = String(req?.user?.role || '').toLowerCase();
    // Khóa phạm vi chi nhánh cho vai trò branch để chống xem chéo dữ liệu chi nhánh khác
    const scopedBranchId = role === 'branch' ? req?.user?.branchId : branchId;
    return await sendKafkaMessage(this.userClient, 'user.feedback.staff_performance', {
      branchId: scopedBranchId,
      startDate,
      endDate,
    });
  }

  // =========================================================================
  // 7. BÁO CÁO HIỆU SUẤT TỪNG CHI NHÁNH & CHẤT LƯỢNG PHỤC VỤ (Kèm dữ liệu mua bán)
  // =========================================================================
  @Get('analytics/branch-performance')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'branch')
  @ApiOperation({ summary: 'Báo cáo hiệu suất từng chi nhánh: Xếp hạng chất lượng phục vụ tốt/xấu kèm dữ liệu mua bán' })
  async getBranchPerformance(
    @Query('branchId') branchId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Req() req?: any,
  ) {
    const role = String(req?.user?.role || '').toLowerCase();
    const scopedBranchId = role === 'branch' ? req?.user?.branchId : branchId;
    return await sendKafkaMessage(this.userClient, 'user.feedback.branch_performance', {
      branchId: scopedBranchId,
      startDate,
      endDate,
    });
  }
}
