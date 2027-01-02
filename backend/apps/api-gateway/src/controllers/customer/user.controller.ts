import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Param,
  Body,
  UseGuards,
  Request,
  Inject,
  OnModuleInit,
  HttpException,
  ForbiddenException,
  BadRequestException,
  Query,
  Res,
  HttpStatus,
  Sse,
  MessageEvent,
} from "@nestjs/common";
import { ClientKafka, EventPattern, Payload } from "@nestjs/microservices";
import {
  sendKafkaMessage,
  subscribeToKafkaTopics,
} from "../../utils/kafka/kafka.helper";
import { JwtAuthGuard } from "../../core/guards/jwt-auth.guard";
import { RolesGuard } from "../../core/guards/roles.guard";
import { Roles } from "../../core/decorators/roles.decorator";
import { AuditLogAction } from "../../core/decorators/audit-log.decorator";
import { ApiTags, ApiBearerAuth, ApiOperation } from "@nestjs/swagger";
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { UpdateProfileDto } from "../../dto/customer/update-profile.dto";
import { Cache } from 'cache-manager';
import * as path from "path";
import * as fs from "fs";
import { Subject, Observable } from "rxjs";
import { filter, map } from "rxjs/operators";

@ApiTags("👤 User Profile")
@Controller("api/users")
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class UserController implements OnModuleInit {
  private readonly auditSubject = new Subject<any>();

  constructor(
    @Inject("USER_SERVICE") private readonly kafkaClient: ClientKafka,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.kafkaClient, [
      "user.edit_profile",
      "user.change_avatar",
      "user.cart.get",
      "user.cart.add",
      "user.cart.update",
      "user.cart.delete",
      "user.cart.clear",
      "user.wishlist.get",
      "user.wishlist.add",
      "user.wishlist.remove",
      "user.wishlist.clear",
      "user.loyalty.get",
      "user.loyalty.lookup",
      "user.loyalty.update_points",
      "user.audit.list",
      "user.audit.export",
      "user.audit.export_status",
      "user.rfm.get_by_phone",
      "user.rfm.overview",
      "user.rfm.recalculate",
      "user.rfm.at_risk_list",
      "user.clinical_profile.get",
      "user.clinical_profile.update",
    ]);
  }

  @Put("profile")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Chỉnh sửa thông tin hồ sơ" })
  async editProfile(
    @Request() req,
    @Body() data: UpdateProfileDto,
  ) {
    // Luôn đặt userId từ JWT sau khi map rõ ràng từng trường để chống IDOR & Mass Assignment
    const result = await sendKafkaMessage(this.kafkaClient, "user.edit_profile", {
      fullName: data.fullName,
      phone: data.phone,
      address: data.address,
      userId: req.user.sub,
    });

    // Chỉ xóa cache profile và session trong Redis khi cập nhật thành công
    if (result && !result.error) {
      await this.cacheManager.del(`auth:profile:${req.user.sub}`);
      if (req.user.email) {
        await this.cacheManager.del(`auth:session:${req.user.email}`);
      }
    }

    return result;
  }

  @Post("avatar")
  @ApiOperation({ summary: "Cập nhật ảnh đại diện (avatar URL)" })
  async changeAvatar(@Request() req, @Body() data: { avatarUrl: string }) {
    return await sendKafkaMessage(this.kafkaClient, "user.change_avatar", {
      userId: req.user.sub,
      avatarUrl: data.avatarUrl,
    });
  }

  // --- CART REST ENDPOINTS ---

  @Get("cart")
  @ApiOperation({ summary: "Lấy thông tin giỏ hàng của user" })
  async getCart(@Request() req) {
    return await sendKafkaMessage(this.kafkaClient, "user.cart.get", {
      userId: req.user.sub,
    });
  }

  @Post("cart")
  @ApiOperation({ summary: "Thêm sản phẩm vào giỏ hàng" })
  async addToCart(
    @Request() req,
    @Body() data: { medicineId: string; quantity?: number },
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.cart.add", {
      userId: req.user.sub,
      medicineId: data.medicineId,
      quantity: data.quantity || 1,
    });
  }

  @Put("cart/:medicineId")
  @ApiOperation({ summary: "Cập nhật số lượng của sản phẩm trong giỏ hàng" })
  async updateCartItem(
    @Request() req,
    @Param("medicineId") medicineId: string,
    @Body("quantity") quantity: number,
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.cart.update", {
      userId: req.user.sub,
      medicineId,
      quantity,
    });
  }

  @Delete("cart/:medicineId")
  @ApiOperation({ summary: "Xóa sản phẩm khỏi giỏ hàng" })
  async deleteCartItem(
    @Request() req,
    @Param("medicineId") medicineId: string,
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.cart.delete", {
      userId: req.user.sub,
      medicineId,
    });
  }

  @Post("cart/clear")
  @ApiOperation({ summary: "Dọn sạch giỏ hàng" })
  async clearCart(@Request() req) {
    return await sendKafkaMessage(this.kafkaClient, "user.cart.clear", {
      userId: req.user.sub,
    });
  }

  // --- WISHLIST REST ENDPOINTS (Quản lý sản phẩm yêu thích) ---

  @Get("wishlist")
  @ApiOperation({ summary: "Lấy danh sách sản phẩm yêu thích của khách hàng" })
  async getWishlist(@Request() req) {
    return await sendKafkaMessage(this.kafkaClient, "user.wishlist.get", {
      userId: req.user.sub,
    });
  }

  @Post("wishlist")
  @ApiOperation({ summary: "Thêm sản phẩm vào danh sách yêu thích" })
  async addToWishlist(
    @Request() req,
    @Body() data: { medicineId: string },
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.wishlist.add", {
      userId: req.user.sub,
      medicineId: data.medicineId,
    });
  }

  @Delete("wishlist/:medicineId")
  @ApiOperation({ summary: "Xóa sản phẩm khỏi danh sách yêu thích" })
  async removeFromWishlist(
    @Request() req,
    @Param("medicineId") medicineId: string,
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.wishlist.remove", {
      userId: req.user.sub,
      medicineId,
    });
  }

  @Post("wishlist/clear")
  @ApiOperation({ summary: "Dọn sạch danh sách sản phẩm yêu thích" })
  async clearWishlist(@Request() req) {
    return await sendKafkaMessage(this.kafkaClient, "user.wishlist.clear", {
      userId: req.user.sub,
    });
  }

  @Get("loyalty")
  @ApiOperation({ summary: "Lấy thông tin tích điểm khách hàng thân thiết" })
  async getLoyalty(@Request() req) {
    return await sendKafkaMessage(this.kafkaClient, "user.loyalty.get", {
      userId: req.user.sub,
    });
  }

  @Get("loyalty/lookup")
  @ApiOperation({
    summary: "Tra cứu thông tin tích điểm của khách hàng bằng số điện thoại",
  })
  async lookupLoyalty(
    @Request() req,
    @Body("phone") bodyPhone?: string,
    @Param("phone") paramPhone?: string,
    @Request() queryReq?: any,
  ) {
    // Check both query param and body
    const phone = String(req.query?.phone || bodyPhone || paramPhone || '').trim();
    const role = String(req.user?.role || '').toLowerCase();
    const isStaff = ['admin', 'director', 'head_branch', 'branch', 'pharmacist'].includes(role);
    // Chặn khách hàng thường tra cứu điểm thưởng của số điện thoại người khác (IDOR)
    if (!isStaff && String(req.user?.phone || '').trim() !== phone) {
      throw new ForbiddenException("Bạn không có quyền tra cứu điểm tích lũy của số điện thoại khác");
    }
    return await sendKafkaMessage(this.kafkaClient, "user.loyalty.lookup", {
      phone,
    });
  }

  @Get("clinical-safety/me")
  @ApiOperation({
    summary: "Người dùng tự xem hồ sơ bệnh án, tiền sử dị ứng & bệnh nền của mình",
  })
  async getMyClinicalSafety(@Request() req) {
    return await sendKafkaMessage(this.kafkaClient, "user.clinical_profile.get", {
      userId: req.user.sub,
    });
  }

  @Put("clinical-safety/me")
  @AuditLogAction({
    actionCode: "CLINICAL_PROFILE_SELF_UPDATE",
    actionName: "Khách hàng tự cập nhật hồ sơ y khoa",
    module: "Customer",
    eventType: "UPDATE",
    severity: "INFO",
    entityType: "ClinicalProfile",
  })
  @ApiOperation({
    summary: "Người dùng tự cập nhật hồ sơ bệnh án, tiền sử dị ứng & bệnh nền (hoàn thành Onboarding)",
  })
  async updateMyClinicalSafety(
    @Request() req,
    @Body()
    body: {
      allergies?: string[];
      allergicMedicines?: string[];
      allergicIngredients?: string[];
      chronicConditions?: string[];
      bloodType?: string;
      medicalNotes?: string;
      hasCompletedHealthOnboarding?: boolean;
      reason?: string;
    },
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.clinical_profile.update", {
      userId: req.user.sub,
      allergies: body.allergies,
      allergicMedicines: body.allergicMedicines,
      allergicIngredients: body.allergicIngredients,
      chronicConditions: body.chronicConditions,
      bloodType: body.bloodType,
      medicalNotes: body.medicalNotes,
      hasCompletedHealthOnboarding: body.hasCompletedHealthOnboarding ?? true,
      source: "CUSTOMER_SELF",
      reason: body.reason || "Khách hàng tự cập nhật hồ sơ y khoa",
      updatedBy: {
        userId: req.user?.sub,
        name: req.user?.fullName || req.user?.email || "Khách hàng",
        role: req.user?.role || "user",
        branchId: req.user?.branchId,
      },
    });
  }

  @Get("clinical-safety/:phone")
  @UseGuards(RolesGuard)
  @Roles('pharmacist', 'branch', 'head_branch', 'director', 'admin')
  @AuditLogAction({
    actionCode: "CLINICAL_PROFILE_READ",
    actionName: "Xem hồ sơ y khoa khách hàng",
    module: "Customer",
    eventType: "READ",
    severity: "INFO",
    recordRead: true,
    entityType: "ClinicalProfile",
  })
  @ApiOperation({
    summary: "Dược sĩ tra cứu hồ sơ bệnh án & tiền sử dị ứng của khách hàng qua SĐT (MongoDB)",
  })
  async getClinicalSafety(@Param("phone") phone: string) {
    return await sendKafkaMessage(this.kafkaClient, "user.clinical_profile.get", {
      phone: phone?.trim(),
    });
  }

  @Put("clinical-safety/:phone")
  @UseGuards(RolesGuard)
  @Roles('pharmacist', 'branch', 'head_branch', 'director', 'admin')
  @AuditLogAction({
    actionCode: "CLINICAL_PROFILE_PHARMACIST_UPDATE",
    actionName: "Dược sĩ cập nhật hồ sơ y khoa khách hàng",
    module: "Customer",
    eventType: "UPDATE",
    severity: "WARNING",
    entityType: "ClinicalProfile",
  })
  @ApiOperation({
    summary: "Dược sĩ cập nhật bổ sung hồ sơ bệnh án cho khách hàng tại quầy POS (MongoDB)",
  })
  async updateClinicalSafety(
    @Request() req,
    @Param("phone") phone: string,
    @Body()
    body: {
      allergies?: string[];
      allergicMedicines?: string[];
      allergicIngredients?: string[];
      chronicConditions?: string[];
      bloodType?: string;
      medicalNotes?: string;
      reason?: string;
    },
  ) {
    return await sendKafkaMessage(this.kafkaClient, "user.clinical_profile.update", {
      phone: phone?.trim(),
      allergies: body.allergies,
      allergicMedicines: body.allergicMedicines,
      allergicIngredients: body.allergicIngredients,
      chronicConditions: body.chronicConditions,
      bloodType: body.bloodType,
      medicalNotes: body.medicalNotes,
      hasCompletedHealthOnboarding: true,
      source: "PHARMACIST_COUNTER",
      reason: body.reason || "Dược sĩ bổ sung/cập nhật khi tư vấn tại quầy",
      updatedBy: {
        userId: req.user?.sub,
        name: req.user?.fullName || req.user?.email || "Dược sĩ",
        role: req.user?.role || "pharmacist",
        branchId: req.user?.branchId,
      },
    });
  }

  // --- AUDIT LOG ENDPOINTS ---

  @Get("audit-logs")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch")
  @ApiOperation({
    summary: "Truy vấn danh sách Audit Log (Phân quyền theo Scope)",
  })
  async getAuditLogs(
    @Request() req,
    @Query("page") page?: number,
    @Query("limit") limit?: number,
    @Query("search") search?: string,
    @Query("role") role?: string,
    @Query("module") moduleFilter?: string,
    @Query("eventType") eventType?: string,
    @Query("severity") severity?: string,
    @Query("status") status?: string,
    @Query("afterEventId") afterEventId?: string,
  ) {
    const user = req.user;
    let allowedModules = moduleFilter;

    // Scope-based RBAC check
    if (
      user.role === "admin" ||
      user.role === "head_branch" ||
      user.role === "director" ||
      user.role === "moh_inspector"
    ) {
      // Allowed to view all, no restrictions
    } else if (user.role === "warehouse") {
      // Restricted to Inventory and Purchase modules
      allowedModules = "Inventory,Purchase";
    } else {
      throw new HttpException(
        "Bạn không có quyền truy cập nhật ký hệ thống",
        HttpStatus.FORBIDDEN,
      );
    }

    return await sendKafkaMessage(this.kafkaClient, "user.audit.list", {
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 50,
      search: search || "",
      role: role || "",
      module: allowedModules || "",
      eventType: eventType || "",
      severity: severity || "",
      status: status || "",
      afterEventId: afterEventId || "",
    });
  }

  @Post("audit-logs/export")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch")
  @ApiOperation({ summary: "Yêu cầu tải xuất Audit Logs dạng nền (.csv.gz)" })
  async exportAuditLogs(
    @Request() req,
    @Body()
    filter: {
      search?: string;
      role?: string;
      module?: string;
      eventType?: string;
      severity?: string;
      status?: string;
    },
  ) {
    const user = req.user;
    let allowedModules = filter.module;

    if (
      user.role === "admin" ||
      user.role === "head_branch" ||
      user.role === "director" ||
      user.role === "moh_inspector"
    ) {
      // Allowed
    } else if (user.role === "warehouse") {
      allowedModules = "Inventory,Purchase";
    } else {
      throw new HttpException(
        "Bạn không có quyền xuất nhật ký hệ thống",
        HttpStatus.FORBIDDEN,
      );
    }

    return await sendKafkaMessage(this.kafkaClient, "user.audit.export", {
      search: filter.search || "",
      role: filter.role || "",
      module: allowedModules || "",
      eventType: filter.eventType || "",
      severity: filter.severity || "",
      status: filter.status || "",
    });
  }

  @Get("audit-logs/export-status/:jobId")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch")
  @ApiOperation({ summary: "Kiểm tra trạng thái tiến trình xuất file" })
  async getExportStatus(@Param("jobId") jobId: string) {
    return await sendKafkaMessage(
      this.kafkaClient,
      "user.audit.export_status",
      { jobId },
    );
  }

  @Get("audit-logs/download/:filename")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch")
  @ApiOperation({ summary: "Tải xuống tệp Audit Log nén Gzip" })
  async downloadAuditLog(@Param("filename") filename: string, @Res() res) {
    // Chống path traversal bằng basename và kiểm tra tiền tố thư mục temp
    const safeFilename = path.basename(String(filename || ""));
    if (!safeFilename || safeFilename !== filename || !/^[A-Za-z0-9._-]+$/.test(safeFilename)) {
      throw new BadRequestException("Tên tệp không hợp lệ");
    }
    const tempDir = path.resolve(process.cwd(), "temp");
    const filePath = path.resolve(tempDir, safeFilename);
    if (!filePath.startsWith(tempDir + path.sep)) {
      throw new BadRequestException("Đường dẫn tệp không hợp lệ");
    }

    if (!fs.existsSync(filePath)) {
      throw new HttpException(
        "Tệp không tồn tại hoặc đã hết hạn",
        HttpStatus.NOT_FOUND,
      );
    }

    res.setHeader("Content-Type", "application/x-gzip");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);

    const fileStream = fs.createReadStream(filePath);
    fileStream.pipe(res);
  }

  @Sse("audit-logs/stream")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "head_branch", "director", "warehouse")
  @ApiOperation({
    summary:
      "Kênh truyền dữ liệu nhật ký hệ thống thời gian thực (HTTP Streaming)",
  })
  auditLogStream(@Request() req): Observable<MessageEvent> {
    const user = req.user;

    return this.auditSubject.asObservable().pipe(
      filter((log) => {
        // Scope-based Permission Filter
        if (
          user.role === "admin" ||
          user.role === "head_branch" ||
          user.role === "director"
        ) {
          return true;
        }
        if (user.role === "warehouse") {
          // Warehouse can only view Inventory and Purchase modules
          return log.module === "Inventory" || log.module === "Purchase";
        }
        return false;
      }),
      map(
        (log) =>
          ({
            data: log,
          }) as MessageEvent,
      ),
    );
  }

  @EventPattern("audit.persisted")
  handleAuditPersisted(@Payload() logs: any[]) {
    if (Array.isArray(logs)) {
      for (const log of logs) {
        this.auditSubject.next(log);
      }
    } else if (logs) {
      this.auditSubject.next(logs);
    }
  }

  // =========================================================================
  // RFM CUSTOMER SEGMENTATION
  // =========================================================================

  @Get("rfm/customer/:phone")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch", "branch", "pharmacist", "marketing")
  @ApiOperation({ summary: "Tra cứu phân khúc RFM & đề xuất voucher của khách hàng" })
  async getCustomerRFM(@Param("phone") phone: string) {
    const cacheKey = `rfm:customer:${phone}`;
    const cached = await this.cacheManager.get(cacheKey);
    if (cached) return cached;

    const data = await sendKafkaMessage(this.kafkaClient, "user.rfm.get_by_phone", { phone });
    if (data) {
      await this.cacheManager.set(cacheKey, data, 86400 * 1000); // 24h
    }
    return data;
  }

  @Get("rfm/overview")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch", "branch", "marketing")
  @ApiOperation({ summary: "Báo cáo ma trận phân nhóm RFM toàn chuỗi / chi nhánh" })
  async getRFMOverview(@Request() req, @Query("branchId") branchId?: string) {
    // Ràng buộc phạm vi chi nhánh (fail-closed): tài khoản branch/pharmacist chỉ được xem báo cáo RFM của đúng chi nhánh mình
    const role = String(req?.user?.role || "").toLowerCase();
    let effectiveBranchId = branchId;
    if (role === "branch" || role === "pharmacist") {
      const userBranchId = String(req?.user?.branchId || req?.user?.branch_id || "").trim();
      if (!userBranchId) {
        throw new ForbiddenException(
          "Tài khoản chi nhánh/dược sĩ chưa được gán branchId hợp lệ để xem báo cáo RFM",
        );
      }
      effectiveBranchId = userBranchId;
    }

    const cacheKey = `rfm:overview:${effectiveBranchId || 'chain'}`;
    const cached = await this.cacheManager.get(cacheKey);
    if (cached) return cached;

    const data = await sendKafkaMessage(this.kafkaClient, "user.rfm.overview", {
      branchId: effectiveBranchId,
    });
    if (data) {
      await this.cacheManager.set(cacheKey, data, 3600 * 1000); // 1h
    }
    return data;
  }

  @Post("rfm/recalculate")
  @UseGuards(RolesGuard)
  @Roles("admin", "director")
  @ApiOperation({ summary: "Kích hoạt tính toán lại phân cụm RFM khách hàng" })
  async recalculateRFM() {
    const res = await sendKafkaMessage(this.kafkaClient, "user.rfm.recalculate", {});
    // Xóa cache overview để dữ liệu mới hiển thị ngay lập tức
    if (this.cacheManager) {
      try {
        await Promise.all([
          this.cacheManager.del("rfm:overview:chain"),
          this.cacheManager.del("rfm:overview:all"),
          this.cacheManager.del("rfm:overview:BR-001"),
          this.cacheManager.del("rfm:overview:CENTRAL_WH"),
        ]);
      } catch (e) {}
    }
    return res;
  }

  @Get("rfm/at-risk")
  @UseGuards(RolesGuard)
  @Roles("admin", "director", "head_branch", "branch", "pharmacist", "marketing")
  @ApiOperation({ summary: "Danh sách khách hàng có nguy cơ rời bỏ cần chăm sóc" })
  async getAtRiskCustomers(
    @Request() req,
    @Query("branchId") branchId?: string,
    @Query("limit") limit?: string,
  ) {
    // Ràng buộc phạm vi chi nhánh (fail-closed): tài khoản branch/pharmacist chỉ được xem khách hàng có nguy cơ rời bỏ của đúng chi nhánh mình
    const role = String(req?.user?.role || "").toLowerCase();
    let effectiveBranchId = branchId;
    if (role === "branch" || role === "pharmacist") {
      const userBranchId = String(req?.user?.branchId || req?.user?.branch_id || "").trim();
      if (!userBranchId) {
        throw new ForbiddenException(
          "Tài khoản chi nhánh/dược sĩ chưa được gán branchId hợp lệ để xem danh sách khách hàng nguy cơ rời bỏ",
        );
      }
      effectiveBranchId = userBranchId;
    }

    return await sendKafkaMessage(this.kafkaClient, "user.rfm.at_risk_list", {
      branchId: effectiveBranchId,
      limit: limit ? Number(limit) : 50,
    });
  }
}
