import {
  Controller,
  Get,
  Post,
  Put,
  Query,
  UseInterceptors,
  Param,
  Req,
  Body,
  Patch,
  Inject,
  OnModuleInit,
  HttpCode,
  HttpException,
  HttpStatus,
  ForbiddenException,
  UseGuards,
  Optional,
  BadRequestException,
} from "@nestjs/common";
import { ClientKafka } from "@nestjs/microservices";
import {
  sendKafkaMessage,
  subscribeToKafkaTopics,
} from "../../../utils/kafka/kafka.helper";
import {
  bumpWarehouseMapCacheVersion,
  getWarehouseMapCacheVersion,
} from "../../../utils/cache/warehouse-map-cache.helper";
import { getInventoryStatsWithCache } from "../../../utils/cache/inventory-stats-cache.helper";
import { assertValidObjectId } from "../../../utils/security/object-id.validator";
import {
  ApiTags,
  ApiOperation,
  ApiQuery,
  ApiBearerAuth,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../../core/guards/jwt-auth.guard";
import { RolesGuard } from "../../../core/guards/roles.guard";
import { Roles } from "../../../core/decorators/roles.decorator";
import {
  CACHE_MANAGER,
  CacheInterceptor,
  CacheTTL,
} from "@nestjs/cache-manager";
import { Cache } from "cache-manager";
import { AuditLogAction } from "../../../core/decorators/audit-log.decorator";
import { RunExpiryScanDto } from "../../../dto/warehouse/run-expiry-scan.dto";

// Nhóm vai trò nội bộ được phép truy cập sơ đồ kho tổng và tìm kiếm vị trí kệ (chặn tuyệt đối CUSTOMER)
const WAREHOUSE_READ_ROLES = [
  "admin",
  "director",
  "warehouse",
  "warehouse_manager",
  "warehouse_staff",
  "manager",
  "pharmacist",
  "head_branch",
  "branch",
] as const;

// Giữ TTL ngắn (15 giây) để giảm rủi ro cache dữ liệu cũ khi consumer Kafka bị trễ > 1s
const WAREHOUSE_MAP_CACHE_TTL_MS = 15000;

@ApiTags("💊 Medicines")
@Controller("api/medicines")
export class MedicineController implements OnModuleInit {
  private readonly objectIdRegex = /^[0-9a-fA-F]{24}$/;
  // Bộ đếm rate limit chống spam kích hoạt quét hạn dùng thủ công (tối đa 3 lượt/60 giây/người dùng)
  private readonly expiryScanRateLimits = new Map<string, { count: number; resetAt: number }>();

  /**
   * Kiểm tra định dạng MongoDB ObjectId 24 ký tự hex trước khi đẩy qua Kafka.
   */
  private validateObjectId(value: string, fieldName: string): string {
    const trimmed = String(value || "").trim();
    if (!this.objectIdRegex.test(trimmed)) {
      throw new BadRequestException(
        `${fieldName} không đúng định dạng ObjectId 24 ký tự hex.`,
      );
    }
    return trimmed;
  }

  /**
   * Chuẩn hóa và kiểm tra tọa độ kệ kho hợp lệ (zone, rack, optional shelf/bin) để chặn NaN hoặc chuỗi dị thường.
   */
  private validateWarehouseCoordinate(
    input: {
      zone?: string;
      rack?: string;
      shelf?: number | string;
      bin?: number | string;
    },
    options: { requireShelf?: boolean; requireBin?: boolean; allowReserve?: boolean } = {},
  ): { zone: string; rack: string; shelf?: number; bin?: number } {
    const zone = String(input?.zone || "").trim().toUpperCase();
    const rack = String(input?.rack || "").trim().toUpperCase();

    const validZones = options.allowReserve !== false
      ? /^(?:[A-F]|RESERVE)$/
      : /^[A-F]$/;
    if (!validZones.test(zone)) {
      throw new BadRequestException("Khu vực kho (zone) không hợp lệ.");
    }

    const validRack = zone === "RESERVE" ? /^RES[1-9]\d*$/ : /^[A-F][1-4]$/;
    if (!validRack.test(rack)) {
      throw new BadRequestException("Mã kệ (rack) không hợp lệ với khu vực kho.");
    }

    const parsed: { zone: string; rack: string; shelf?: number; bin?: number } = { zone, rack };

    if (options.requireShelf || input?.shelf !== undefined) {
      const shelfNum = Number(input?.shelf);
      if (
        input?.shelf === undefined ||
        input?.shelf === null ||
        String(input.shelf).trim() === "" ||
        !Number.isInteger(shelfNum) ||
        shelfNum < 1 ||
        shelfNum > 4
      ) {
        throw new BadRequestException("Số tầng kệ (shelf) phải là số nguyên từ 1 đến 4.");
      }
      parsed.shelf = shelfNum;
    }

    if (options.requireBin || input?.bin !== undefined) {
      const binNum = Number(input?.bin);
      if (
        input?.bin === undefined ||
        input?.bin === null ||
        String(input.bin).trim() === "" ||
        !Number.isInteger(binNum) ||
        binNum < 1 ||
        binNum > 10
      ) {
        throw new BadRequestException("Số thùng (bin) phải là số nguyên từ 1 đến 10.");
      }
      parsed.bin = binNum;
    }

    return parsed;
  }
  constructor(
    @Inject("INVENTORY_SERVICE") private readonly inventoryClient: ClientKafka,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
  ) {}

  async onModuleInit() {
    // Đăng ký đầy đủ các reply topic cho ClientKafka trước khi nhận request
    await subscribeToKafkaTopics(this.inventoryClient, [
      "inventory.medicine.list",
      "inventory.medicine.get_by_id",
      "inventory.medicine.stats",
      "inventory.medicine.dropdown_list",
      "inventory.medicine.expiration_report",
      "inventory.medicine.low_stock_report",
      "inventory.medicine.get_filters",
      "inventory.medicine.branch_list",
      "inventory.medicine.branch_search",
      "inventory.medicine.create",
      "inventory.medicine.update",
      "inventory.medicine.handle_expiration_action",
      "inventory.medicine.get_by_barcode",
      "inventory.medicine.generate_barcode",
      "inventory.medicine.subcategory_counts",
      "inventory.medicine.get_alternatives",
      "inventory.medicine.warehouse_map",
      "inventory.medicine.warehouse_search",
      "inventory.medicine.infinite_scroll",
      "inventory.medicine.safe_stock_chain",
      "inventory.medicine.expiry_scan",
    ]);
  }

  // Helper xóa cache liên quan đến danh mục thuốc, dropdown, thống kê và sơ đồ kho khi có thay đổi dữ liệu
  private async invalidateMedicineCaches() {
    if (!this.cacheManager) return;
    try {
      await Promise.all([
        this.cacheManager.del("medicines:dropdown:all"),
        this.cacheManager.del("medicines:dropdown:CENTRAL_WH"),
        this.cacheManager.del("medicines:stats:all"),
        this.cacheManager.del("medicines:stats:CENTRAL_WH"),
        this.cacheManager.del("medicines:expiration_report:all"),
        this.cacheManager.del("medicines:expiration_report:CENTRAL_WH"),
        this.cacheManager.del("medicines:filters:all"),
        bumpWarehouseMapCacheVersion(this.cacheManager),
      ]);
    } catch (e) {}
  }

  @Get("filters")
  @ApiOperation({ summary: "Lấy danh sách các bộ lọc có sẵn" })
  async getFilters() {
    const cacheKey = "medicines:filters:all";
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    try {
      const result = await sendKafkaMessage(
        this.inventoryClient,
        "inventory.medicine.get_filters",
        {},
      );
      if (this.cacheManager && result) {
        try {
          await this.cacheManager.set(cacheKey, result, 3600000); // Cache 1 giờ
        } catch (e) {}
      }
      return result;
    } catch (error) {
      return {
        categories: [
          "Kháng sinh",
          "Hạ sốt & Giảm đau",
          "Tim mạch",
          "Tiêu hóa",
          "Thực phẩm chức năng",
          "Vật tư y tế",
        ],
        classifications: ["PRESCRIPTION", "NON_PRESCRIPTION", "SUPPLEMENT"],
      };
    }
  }

  @Get("stats")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Lấy thống kê tồn kho" })
  @ApiQuery({ name: "branchId", required: false, type: String })
  async getStats(@Query("branchId") branchId?: string) {
    return getInventoryStatsWithCache({
      inventoryClient: this.inventoryClient,
      cacheManager: this.cacheManager,
      branchId,
    });
  }

  // Hỗ trợ cả 2 endpoint báo cáo hết hạn và cảnh báo hết hạn
  @Get(["expiration-report", "expiration-alerts"])
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Lấy báo cáo hết hạn của các lô hàng" })
  @ApiQuery({ name: "branchId", required: false, type: String })
  async getExpirationReport(@Query("branchId") branchId?: string) {
    const cacheKey = `medicines:expiration_report:${branchId || "all"}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.expiration_report",
      { branchId },
    );

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, 60000); // Cache 60 giây
      } catch (e) {}
    }

    return result;
  }

  @Post("expiry-scan/run")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "director", "head_branch", "warehouse", "warehouse_manager")
  @AuditLogAction({
    actionCode: "INVENTORY_EXPIRY_SCAN_RUN",
    actionName: "Kích hoạt quét & tự động khóa lô thuốc hết hạn/cận hạn",
    module: "Inventory",
    eventType: "UPDATE",
    entityType: "MedicineBatch",
  })
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Kích hoạt thủ công cronjob quét hạn dùng (khóa EXPIRED & Đỏ < 3T QUARANTINED)",
  })
  async triggerExpiryScan(
    @Body() body?: RunExpiryScanDto,
    @Req() req?: any,
  ) {
    const user = req?.user || {};
    const userId = String(user.sub || user.id || user._id || "anonymous");
    const now = Date.now();
    // Dọn dẹp định kỳ các entry hết hạn để tránh rò rỉ bộ nhớ RAM
    if (this.expiryScanRateLimits.size > 200) {
      for (const [key, item] of this.expiryScanRateLimits.entries()) {
        if (now > item.resetAt) this.expiryScanRateLimits.delete(key);
      }
      while (this.expiryScanRateLimits.size > 1000) {
        const oldestKey = this.expiryScanRateLimits.keys().next().value;
        if (!oldestKey) break;
        this.expiryScanRateLimits.delete(oldestKey);
      }
    }
    const rlEntry = this.expiryScanRateLimits.get(userId);
    if (!rlEntry || now > rlEntry.resetAt) {
      this.expiryScanRateLimits.set(userId, { count: 1, resetAt: now + 60_000 });
    } else if (rlEntry.count >= 3) {
      throw new HttpException(
        "Bạn chỉ được kích hoạt quét hạn dùng tối đa 3 lần mỗi phút. Vui lòng thử lại sau.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    } else {
      rlEntry.count += 1;
    }

    // Khóa phạm vi chi nhánh theo JWT (chặn quét vượt chi nhánh trái phép)
    const role = String(user.role || "").toLowerCase();
    const userBranch = String(user.branchId || "").trim();
    const requestedBranch = body?.branchId ? String(body.branchId).trim() : undefined;
    const isGlobalRole = ["admin", "director", "head_branch"].includes(role);
    const isCentralWarehouse =
      ["warehouse", "warehouse_manager"].includes(role) &&
      (!userBranch || userBranch === "CENTRAL_WH");

    let effectiveBranchId: string | undefined;
    if (isGlobalRole || isCentralWarehouse) {
      effectiveBranchId = requestedBranch;
    } else {
      if (!userBranch) {
        throw new ForbiddenException(
          "Tài khoản chưa được gán chi nhánh để kích hoạt quét hạn dùng",
        );
      }
      if (requestedBranch && requestedBranch !== userBranch) {
        throw new ForbiddenException(
          "Bạn không có quyền kích hoạt quét hạn dùng cho chi nhánh khác",
        );
      }
      effectiveBranchId = userBranch;
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.expiry_scan",
      {
        lockNearExpiry: body?.lockNearExpiry !== false,
        branchId: effectiveBranchId,
      },
    );
    await this.invalidateMedicineCaches();
    return result;
  }

  // Hỗ trợ cả 2 alias endpoint để đảm bảo tương thích ngược 100%
  @Post(["expiration-action", "handle-expiration"])
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "director", "warehouse", "warehouse_manager", "head_branch", "branch")
  @AuditLogAction({
    actionCode: 'INVENTORY_EXPIRATION_ACTION',
    actionName: 'Xử lý lô cận hạn hoặc hết hạn',
    module: 'Inventory',
    eventType: 'UPDATE',
    entityType: 'MedicineBatch',
  })
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      "Xử lý đề xuất xử lý thuốc sắp hết hạn (Xuất hủy, Trả NCC, Giảm giá)",
  })
  async handleExpirationAction(
    @Req() req: { user: { fullName?: string; email: string; branchId?: string } },
    @Body()
    body: {
      batchId?: string;
      medicineId?: string;
      batchNo?: string;
      action: "DISPOSE" | "RETURN_SUPPLIER" | "DISCOUNT";
      quantity: number;
      notes?: string;
      discountPrice?: number;
      performedBy?: string;
      branchId?: string;
    },
  ) {
    const effectiveBranchId = body.branchId || req.user?.branchId || 'CENTRAL_WH';
    const res = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.handle_expiration_action",
      {
        ...body,
        branchId: effectiveBranchId,
        performedBy: body.performedBy || req.user?.fullName || req.user?.email,
      },
    );

    // Xóa cache khi có thao tác xuất hủy/giảm giá/trả NCC
    await this.invalidateMedicineCaches();

    return res;
  }

  @Get("low-stock-report")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Lấy báo cáo các loại thuốc sắp hết hàng hoặc hết hàng",
  })
  @ApiQuery({ name: "branchId", required: false, type: String })
  async getLowStockReport(@Query("branchId") branchId?: string) {
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.low_stock_report",
      { branchId },
    );
  }

  @Get("dropdown")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Lấy danh sách tối giản của các loại thuốc phục vụ cho dropdown",
  })
  @ApiQuery({ name: "branchId", required: false, type: String })
  @ApiQuery({ name: "refresh", required: false, type: String })
  async getMedicinesDropdown(
    @Query("branchId") branchId?: string,
    @Query("refresh") refresh?: string,
  ) {
    const cacheKey = `medicines:dropdown:${branchId || "all"}`;
    const skipCache = refresh === "true";
    if (this.cacheManager && !skipCache) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.dropdown_list",
      { branchId },
    );

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, 300000); // Cache 5 phút
      } catch (e) {}
    }

    return result;
  }

  @Get("infinite-scroll")
  @ApiOperation({
    summary: "Lấy danh sách thuốc cuộn vô tận cho Mobile (Infinite Scroll / Keyset Pagination 2000+ sản phẩm)",
  })
  @ApiQuery({ name: "cursor", required: false, type: String, description: "ID con trỏ cho trang kế tiếp" })
  @ApiQuery({ name: "page", required: false, type: Number, description: "Số trang" })
  @ApiQuery({ name: "limit", required: false, type: Number, description: "Số lượng mỗi lần cuộn (mặc định 20, tối đa 100)" })
  @ApiQuery({ name: "search", required: false, type: String, description: "Từ khóa tìm kiếm" })
  @ApiQuery({ name: "category", required: false, type: String, description: "Danh mục thuốc" })
  @ApiQuery({ name: "branchId", required: false, type: String, description: "ID chi nhánh hoặc CENTRAL_WH" })
  @ApiQuery({ name: "since", required: false, type: String, description: "Mốc thời gian delta sync (tùy chọn)" })
  @ApiQuery({ name: "otcOnly", required: false, type: Boolean, description: "Chỉ lấy thuốc không kê đơn OTC cho khách hàng (GPP standard)" })
  async getMedicinesInfiniteScroll(
    @Query("cursor") cursor?: string,
    @Query("page") page = 1,
    @Query("limit") limit = 20,
    @Query("search") search?: string,
    @Query("category") category?: string,
    @Query("branchId") branchId?: string,
    @Query("since") since?: string,
    @Query("otcOnly") otcOnly?: string,
  ) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const safePage = Math.max(Number(page) || 1, 1);
    const cacheKey = `medicines:infinite-scroll:${branchId || "all"}:${cursor || "none"}:${safePage}:${safeLimit}:${search || ""}:${category || ""}:${otcOnly || "all"}`;

    // Cache-aside Redis cho trang đầu tiên nếu không tìm kiếm
    const isFirstPageDefault = safePage === 1 && !cursor && !search && !since;
    if (isFirstPageDefault && this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.infinite_scroll",
      { cursor, page: safePage, limit: safeLimit, search, category, branchId, since, otcOnly },
    );

    if (isFirstPageDefault && this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, 120000); // Cache 2 phút cho trang đầu
      } catch (e) {}
    }

    return result;
  }

  @Get("warehouse-map")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Lấy sơ đồ kho tổng quan 2D/3D (Cache-Aside Redis 15 giây)" })
  async getWarehouseMap() {
    const ver = await getWarehouseMapCacheVersion(this.cacheManager);
    const cacheKey = `medicines:warehouse-map:v${ver}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.warehouse_map",
      {},
    );

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, WAREHOUSE_MAP_CACHE_TTL_MS); // Cache 15 giây (15,000 ms)
      } catch (e) {}
    }

    return result;
  }

  @Get("shelf-detail")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Lấy chi tiết danh sách thuốc trong một tầng kệ (Cache-Aside Redis 15 giây)" })
  @ApiQuery({ name: "zone", required: true, type: String })
  @ApiQuery({ name: "rack", required: true, type: String })
  @ApiQuery({ name: "shelf", required: true, type: Number })
  async getShelfDetail(
    @Query("zone") zone: string,
    @Query("rack") rack: string,
    @Query("shelf") shelf: number,
  ) {
    const coord = this.validateWarehouseCoordinate(
      { zone, rack, shelf },
      { requireShelf: true, allowReserve: true },
    );
    const ver = await getWarehouseMapCacheVersion(this.cacheManager);
    const cacheKey = `medicines:shelf-detail:v${ver}:${coord.zone}:${coord.rack}:${coord.shelf}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.shelf_detail",
      { zone: coord.zone, rack: coord.rack, shelf: coord.shelf },
    );

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, WAREHOUSE_MAP_CACHE_TTL_MS); // Cache 15 giây (15,000 ms)
      } catch (e) {}
    }

    return result;
  }

  @Get("warehouse-search")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Tìm kiếm nhanh thuốc và lấy vị trí trong kho tổng",
  })
  @ApiQuery({ name: "q", required: true, type: String })
  async warehouseSearch(@Query("q") q: string) {
    const trimmedQuery = String(q || "").trim();
    if (!trimmedQuery) {
      throw new BadRequestException("Từ khóa tìm kiếm (q) không được để trống.");
    }
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.warehouse_search",
      { q: trimmedQuery },
    );
  }

  @Post("sync-locations")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN", "PHARMACIST", "WAREHOUSE", "admin", "warehouse")
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Đồng bộ vị trí cho các lô thuốc cũ chưa có vị trí",
  })
  async syncLocations() {
    const res = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.sync_locations",
      {},
    );
    await bumpWarehouseMapCacheVersion(this.cacheManager);
    return res;
  }

  // Tồn kho thời gian thực toàn chuỗi + Thuật toán tồn kho an toàn
  @Get("safe-stock-chain")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Xem tồn kho thời gian thực toàn chuỗi + phân tích an toàn",
  })
  @ApiQuery({
    name: "serviceLevel",
    required: false,
    type: Number,
    description: "Mức phục vụ: 0.90/0.95/0.98/0.99",
    example: 0.95,
  })
  @ApiQuery({
    name: "periodDays",
    required: false,
    type: Number,
    description: "Kỳ phân tích (ngày)",
    example: 30,
  })
  @ApiQuery({
    name: "branchId",
    required: false,
    type: String,
    description: "Lọc theo chi nhánh",
  })
  @ApiQuery({ name: "page", required: false, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  async getSafeStockChain(
    @Query("serviceLevel") serviceLevel?: number,
    @Query("periodDays") periodDays?: number,
    @Query("branchId") branchId?: string,
    @Query("page") page = 1,
    @Query("limit") limit = 20,
  ) {
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.safe_stock_chain",
      {
        serviceLevel: serviceLevel ? Number(serviceLevel) : 0.95,
        periodDays: periodDays ? Number(periodDays) : 30,
        branchId: branchId || undefined,
        page: Number(page),
        limit: Number(limit),
      },
    );
  }

  // Phát hiện bất thường tồn kho (Z-Score / 3-Sigma Thống Kê Thuần Túy)
  @Get("anomaly-detection")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Phát hiện bất thường tồn kho bằng Z-Score / 3-Sigma",
  })
  @ApiQuery({
    name: "periodDays",
    required: false,
    type: Number,
    description: "Kỳ phân tích (ngày)",
    example: 60,
  })
  @ApiQuery({
    name: "zScoreThreshold",
    required: false,
    type: Number,
    description: "Ngưỡng Z-Score (mặc định: 3)",
    example: 3,
  })
  async getAnomalyDetection(
    @Query("periodDays") periodDays?: number,
    @Query("zScoreThreshold") zScoreThreshold?: number,
  ) {
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.detect_anomalies",
      {
        periodDays: periodDays ? Number(periodDays) : 60,
        zScoreThreshold: zScoreThreshold ? Number(zScoreThreshold) : 3,
      },
    );
  }

  // =========================================================================
  // API CHUYÊN BIỆT: TÌM KIẾM DƯỢC PHẨM TẠI CHI NHÁNH (Dedicated Branch Search)
  // GET /api/medicines/branch/:branchId/search?search=...
  // =========================================================================
  @Get("branch/:branchId/search")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "API chuyên biệt tìm kiếm dược phẩm theo chi nhánh (Bảo đảm chuẩn xác 100% tồn kho chi nhánh)",
  })
  @ApiQuery({ name: "search", required: true, type: String, description: "Từ khóa tìm kiếm (tên thuốc, hoạt chất, barcode, sku...)" })
  @ApiQuery({ name: "page", required: false, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "branchStockOnly", required: false, type: Boolean })
  @ApiQuery({ name: "category", required: false, type: String })
  @ApiQuery({ name: "classification", required: false, type: String })
  @ApiQuery({ name: "minPrice", required: false, type: Number })
  @ApiQuery({ name: "maxPrice", required: false, type: Number })
  async searchBranchMedicines(
    @Param("branchId") branchId: string,
    @Query("search") search = "",
    @Query("page") page = 1,
    @Query("limit") limit = 10,
    @Query("branchStockOnly") branchStockOnly?: boolean,
    @Query("category") category = "",
    @Query("classification") classification = "",
    @Query("minPrice") minPrice?: number,
    @Query("maxPrice") maxPrice?: number,
    @Req() req?: any,
  ) {
    const role = String(req?.user?.role || '').toLowerCase();
    // Fail-closed: chặn luôn branch/pharmacist nếu token chưa được gán branchId
    if (['branch', 'pharmacist'].includes(role) && (!req?.user?.branchId || req.user.branchId !== branchId)) {
      throw new ForbiddenException('Bạn không có quyền xem tồn kho của chi nhánh khác');
    }
    const safePage = Math.max(Number(page) || 1, 1);
    const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 100);
    const trimmedSearch = (search || "").trim();

    // Cache-Aside Redis cho tìm kiếm chi nhánh (TTL: 60s)
    const cacheKey = `medicines:branch-search:${branchId}:${trimmedSearch}:${safePage}:${safeLimit}:${branchStockOnly || false}:${category}:${classification}:${minPrice || ""}:${maxPrice || ""}`;
    if (this.cacheManager && trimmedSearch) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) {
          return cached;
        }
      } catch (e) {
        // Fallback gọi sang Kafka nếu lỗi cache
      }
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.branch_search",
      {
        branchId,
        search: trimmedSearch,
        page: safePage,
        limit: safeLimit,
        branchStockOnly: branchStockOnly === true || String(branchStockOnly) === "true",
        category,
        classification,
        minPrice: minPrice ? Number(minPrice) : undefined,
        maxPrice: maxPrice ? Number(maxPrice) : undefined,
      },
    );

    if (this.cacheManager && trimmedSearch && result) {
      try {
        await this.cacheManager.set(cacheKey, result, 60000); // 60 giây
      } catch (e) {
        // Bỏ qua lỗi ghi cache
      }
    }

    return result;
  }

  @Get("branch/:branchId")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Lấy danh sách thuốc và tồn kho riêng của chi nhánh",
  })
  @ApiQuery({ name: "page", required: false, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "search", required: false, type: String })
  @ApiQuery({ name: "category", required: false, type: String })
  @ApiQuery({ name: "classification", required: false, type: String })
  @ApiQuery({ name: "targetGroup", required: false, type: String })
  @ApiQuery({ name: "minPrice", required: false, type: Number })
  @ApiQuery({ name: "maxPrice", required: false, type: Number })
  @ApiQuery({ name: "flavour", required: false, type: String })
  @ApiQuery({ name: "country", required: false, type: String })
  @ApiQuery({ name: "brand", required: false, type: String })
  @ApiQuery({ name: "indication", required: false, type: String })
  @ApiQuery({ name: "brandOrigin", required: false, type: String })
  @ApiQuery({ name: "branchStockOnly", required: false, type: Boolean })
  async getBranchMedicines(
    @Param("branchId") branchId: string,
    @Query("page") page = 1,
    @Query("limit") limit = 10,
    @Query("search") search = "",
    @Query("category") category = "",
    @Query("classification") classification = "",
    @Query("targetGroup") targetGroup = "",
    @Query("minPrice") minPrice?: number,
    @Query("maxPrice") maxPrice?: number,
    @Query("flavour") flavour = "",
    @Query("country") country = "",
    @Query("brand") brand = "",
    @Query("indication") indication = "",
    @Query("brandOrigin") brandOrigin = "",
    @Query("branchStockOnly") branchStockOnly?: boolean,
    @Req() req?: any,
  ) {
    const role = String(req?.user?.role || '').toLowerCase();
    // Fail-closed: chặn luôn branch/pharmacist nếu token chưa được gán branchId
    if (['branch', 'pharmacist'].includes(role) && (!req?.user?.branchId || req.user.branchId !== branchId)) {
      throw new ForbiddenException('Bạn không có quyền xem tồn kho của chi nhánh khác');
    }
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.branch_list",
      {
        branchId,
        branchStockOnly,
        page: Math.max(Number(page) || 1, 1),
        limit: Math.min(Math.max(Number(limit) || 10, 1), 100),
        search,
        category,
        classification,
        targetGroup,
        minPrice: minPrice ? Number(minPrice) : undefined,
        maxPrice: maxPrice ? Number(maxPrice) : undefined,
        flavour,
        country,
        brand,
        indication,
        brandOrigin,
      },
    );
  }


  // ============================================================
  // WAREHOUSE MAP - So do kho 4 cap: Khu -> Ke -> Tang -> Thung
  // ============================================================

  // GET /api/medicines/shelf-layout?zone=A&rack=A1
  @Get('shelf-layout')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Lấy layout kệ kho (4 Tầng x 10 Thùng) với thông tin thuốc và tồn kho (Cache-Aside Redis 15 giây)' })
  async getShelfLayout(
    @Query('zone') zone: string,
    @Query('rack') rack: string,
  ) {
    const coord = this.validateWarehouseCoordinate(
      { zone, rack },
      { allowReserve: true },
    );
    const ver = await getWarehouseMapCacheVersion(this.cacheManager);
    const cacheKey = `medicines:shelf-layout:v${ver}:${coord.zone}:${coord.rack}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.medicine.shelf.layout', {
      zone: coord.zone,
      rack: coord.rack,
    });

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, WAREHOUSE_MAP_CACHE_TTL_MS); // Cache 15 giây (15,000 ms)
      } catch (e) {}
    }

    return result;
  }

  // GET /api/medicines/reserve-batches?branchId=CENTRAL_WH
  @Get('reserve-batches')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Lấy danh sách lô đang ở Khu Dự Trữ (FEFO sorted) (Cache-Aside Redis 15 giây)' })
  async getReserveBatches(@Query('branchId') branchId: string = 'CENTRAL_WH') {
    const normalizedBranchId = String(branchId || 'CENTRAL_WH').trim() || 'CENTRAL_WH';
    const ver = await getWarehouseMapCacheVersion(this.cacheManager);
    const cacheKey = `medicines:reserve-batches:v${ver}:${normalizedBranchId}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.medicine.reserve.list', {
      branchId: normalizedBranchId,
    });

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, WAREHOUSE_MAP_CACHE_TTL_MS); // Cache 15 giây (15,000 ms)
      } catch (e) {}
    }

    return result;
  }

  // GET /api/medicines/bin-detail?zone=A&rack=A1&shelf=3&bin=2
  @Get('bin-detail')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...WAREHOUSE_READ_ROLES)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Chi tiết thùng thuốc: lô MAIN + lô RESERVE (xuất trước theo FEFO) (Cache-Aside Redis 15 giây)' })
  async getBinDetail(
    @Query('zone') zone: string,
    @Query('rack') rack: string,
    @Query('shelf') shelf: number,
    @Query('bin') bin: number,
  ) {
    const coord = this.validateWarehouseCoordinate(
      { zone, rack, shelf, bin },
      { requireShelf: true, requireBin: true, allowReserve: true },
    );
    const ver = await getWarehouseMapCacheVersion(this.cacheManager);
    const cacheKey = `medicines:bin-detail:v${ver}:${coord.zone}:${coord.rack}:${coord.shelf}:${coord.bin}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) return cached;
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      'inventory.medicine.bin.detail',
      { zone: coord.zone, rack: coord.rack, shelf: coord.shelf, bin: coord.bin }
    );

    if (this.cacheManager && result) {
      try {
        await this.cacheManager.set(cacheKey, result, WAREHOUSE_MAP_CACHE_TTL_MS); // Cache 15 giây (15,000 ms)
      } catch (e) {}
    }

    return result;
  }

  // POST /api/medicines/assign-location
  @Post('assign-location')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'DIRECTOR', 'MANAGER', 'WAREHOUSE', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Gán thuốc vào vị trí thùng cố định trong kho (async Kafka + Evict Cache)' })
  async assignMedicineLocation(@Body() dto: {
    medicineId: string; zone: string; rack: string; shelf: number; bin: number; maxCapacity?: number;
  }) {
    const medicineId = this.validateObjectId(dto?.medicineId, 'medicineId');
    const coord = this.validateWarehouseCoordinate(
      { zone: dto?.zone, rack: dto?.rack, shelf: dto?.shelf, bin: dto?.bin },
      { requireShelf: true, requireBin: true, allowReserve: false },
    );
    if (dto?.maxCapacity !== undefined) {
      const cap = Number(dto.maxCapacity);
      if (!Number.isFinite(cap) || cap <= 0) {
        throw new BadRequestException('Sức chứa tối đa (maxCapacity) phải là số dương.');
      }
    }

    this.inventoryClient.emit('inventory.medicine.event.location_assign', JSON.stringify({
      ...dto,
      medicineId,
      zone: coord.zone,
      rack: coord.rack,
      shelf: coord.shelf,
      bin: coord.bin,
    }));
    await bumpWarehouseMapCacheVersion(this.cacheManager, true);
    return { status: 'Accepted', message: 'Đã gán thuốc vào vị trí thùng trong kho.' };
  }

  // PATCH /api/medicines/batches/:batchId/quarantine
  @Patch('batches/:batchId/quarantine')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'DIRECTOR', 'MANAGER', 'WAREHOUSE', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Khóa lô thuốc (QUARANTINED) - không được xuất bán (async Kafka + Evict Cache)' })
  async quarantineBatch(
    @Param('batchId') batchId: string,
    @Body() body?: { reason?: string },
  ) {
    const validBatchId = this.validateObjectId(batchId, 'batchId');
    this.inventoryClient.emit('inventory.medicine.event.quarantine', JSON.stringify({ batchId: validBatchId, reason: body?.reason }));
    await bumpWarehouseMapCacheVersion(this.cacheManager, true);
    return { status: 'Accepted', message: 'Lô thuốc đã được gửi yêu cầu cách ly (QUARANTINED).' };
  }

  // POST /api/medicines/relocate-bin
  @Post('relocate-bin')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'DIRECTOR', 'MANAGER', 'WAREHOUSE', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Chuyển ô / Dồn kho thuốc giữa các thùng trong kho (async Kafka + Evict Cache)' })
  async relocateBin(@Body() dto: {
    fromLocation: { zone: string; rack: string; shelf: number; bin: number };
    toLocation: { zone: string; rack: string; shelf: number; bin: number };
    batchId?: string;
    reason?: string;
  }) {
    if (!dto?.fromLocation || !dto?.toLocation) {
      throw new BadRequestException('Thiếu thông tin tọa độ fromLocation hoặc toLocation.');
    }
    const fromLocation = this.validateWarehouseCoordinate(dto.fromLocation, {
      requireShelf: true,
      requireBin: true,
      allowReserve: true,
    });
    const toLocation = this.validateWarehouseCoordinate(dto.toLocation, {
      requireShelf: true,
      requireBin: true,
      allowReserve: true,
    });
    const validBatchId =
      dto.batchId !== undefined && String(dto.batchId).trim() !== ''
        ? this.validateObjectId(dto.batchId, 'batchId')
        : undefined;

    this.inventoryClient.emit('inventory.medicine.event.relocate_bin', JSON.stringify({
      ...dto,
      fromLocation,
      toLocation,
      ...(validBatchId ? { batchId: validBatchId } : {}),
    }));
    await bumpWarehouseMapCacheVersion(this.cacheManager, true);
    return { status: 'Accepted', message: 'Yêu cầu chuyển ô / dồn kho đã được gửi xử lý ngầm.' };
  }

  @Get("barcode/:barcode")
  @ApiOperation({
    summary:
      "Tra cứu thuốc siêu tốc bằng Barcode/Mã vạch và lấy Lô FEFO của chi nhánh",
  })
  @ApiQuery({ name: "branchId", required: false, type: String })
  async getMedicineByBarcode(
    @Param("barcode") barcode: string,
    @Query("branchId") branchId?: string,
  ) {
    const cacheKey = `medicine:barcode:${barcode}:${branchId || "ALL"}`;
    if (this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) {
          return cached;
        }
      } catch (e) {}
    }

    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.get_by_barcode",
      {
        barcode,
        branchId,
      },
    );

    if (result && result.found && this.cacheManager) {
      try {
        await this.cacheManager.set(cacheKey, result, 1800000); // 30 phút TTL
      } catch (e) {}
    }

    return result;
  }

  @Post(":id/generate-barcode")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "director", "head_branch", "warehouse", "warehouse_manager", "branch", "pharmacist")
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Tự động sinh mã EAN-13 chuẩn Việt Nam và cập nhật cho thuốc",
  })
  async generateBarcode(@Param("id") id: string) {
    assertValidObjectId(id, "Mã thuốc");
    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.generate_barcode",
      { id },
    );
    if (result && result.barcode && this.cacheManager) {
      try {
        await this.cacheManager.del(`medicine:barcode:${result.barcode}:ALL`);
      } catch (e) {}
    }
    return result;
  }

  @Get("categories")
  @ApiOperation({ summary: "Lấy danh mục phân loại thuốc công khai" })
  async getCategories() {
    const filters: any = await this.getFilters();
    return filters?.categories || [];
  }

  @Get(":id")
  @ApiOperation({ summary: "Lấy chi tiết 1 loại thuốc" })
  async getMedicineById(@Param("id") id: string) {
    // Kiểm tra định dạng ObjectId hợp lệ để tránh rơi nhầm các route chưa định nghĩa
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException(
        `Mã thuốc "${id}" không hợp lệ (phải là MongoDB ObjectId 24 ký tự)`,
      );
    }
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.get_by_id",
      { id },
    );
  }

  @Get(":id/alternatives")
  @ApiOperation({ summary: "Tìm các loại thuốc thay thế" })
  @ApiQuery({ name: "branchId", required: true, type: String })
  async getAlternatives(
    @Param("id") id: string,
    @Query("branchId") branchId: string,
  ) {
    assertValidObjectId(id, "Mã thuốc");
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.get_alternatives",
      { medicineId: id, branchId },
    );
  }

  @Patch(":id/status")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "director", "head_branch", "warehouse", "warehouse_manager", "branch")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Cập nhật trạng thái / tồn kho của thuốc" })
  @AuditLogAction({
    actionCode: "MEDICINE_STATUS_UPDATE",
    actionName: "Cập nhật trạng thái thuốc",
    module: "Inventory",
    eventType: "UPDATE",
    entityType: "Medicine",
  })
  async updateMedicineStatus(
    @Param("id") id: string,
    @Body("status") status: string,
    @Body("stock") stock?: number,
  ) {
    assertValidObjectId(id, "Mã thuốc");
    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.update_status",
      { id, status, stock },
    );
    await this.invalidateMedicineCaches();
    return result;
  }

  @Patch(":id/price-tiers")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "director", "head_branch", "warehouse", "warehouse_manager")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Cập nhật bảng giá sỉ bậc thang của thuốc" })
  @AuditLogAction({
    actionCode: "MEDICINE_PRICE_TIERS_UPDATE",
    actionName: "Cập nhật giá sỉ thuốc",
    module: "Inventory",
    eventType: "UPDATE",
    entityType: "Medicine",
  })
  async updateMedicinePriceTiers(
    @Param("id") id: string,
    @Body("priceTiers") priceTiers: { minQuantity: number; price: number }[],
  ) {
    assertValidObjectId(id, "Mã thuốc");
    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.update_price_tiers",
      { id, priceTiers },
    );
    await this.invalidateMedicineCaches();
    return result;
  }

  @Patch(":id/price")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Cập nhật giá bán chung của thuốc" })
  async updateMedicinePrice(
    @Param("id") id: string,
    @Body("price") price: number,
  ) {
    assertValidObjectId(id, "Mã thuốc");
    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.update_price",
      { id, price },
    );
    await this.invalidateMedicineCaches();
    return result;
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "head_branch", "warehouse")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Tạo mới dược phẩm (SKU)" })
  @AuditLogAction({
    actionCode: "MEDICINE_CREATE",
    actionName: "Tạo mới dược phẩm",
    module: "Inventory",
    eventType: "CREATE",
    entityType: "Medicine",
  })
  async createMedicine(@Body() body: any) {
    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.create",
      body,
    );
    // Xóa cache dropdown, stats và filters khi tạo thuốc mới
    await this.invalidateMedicineCaches();
    return result;
  }

  @Put(":id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("admin", "head_branch", "warehouse")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Cập nhật thông tin dược phẩm (SKU)" })
  @AuditLogAction({
    actionCode: "MEDICINE_UPDATE",
    actionName: "Cập nhật thông tin dược phẩm",
    module: "Inventory",
    eventType: "UPDATE",
    entityType: "Medicine",
  })
  async updateMedicine(@Param("id") id: string, @Body() body: any) {
    assertValidObjectId(id, "Mã thuốc");
    const result = await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.update",
      { id, updateData: body },
    );
    // Xóa cache dropdown, stats và filters khi cập nhật thuốc
    await this.invalidateMedicineCaches();
    return result;
  }

  @Post("subcategories-count")
  @ApiOperation({ summary: "Đếm số lượng thuốc thực tế theo danh mục con trực tiếp từ MongoDB" })
  async getSubCategoryCounts(
    @Body() body: { category?: string; items: { id: string; searchKeyword?: string; categoryValue?: string }[] },
  ) {
    return await sendKafkaMessage(
      this.inventoryClient,
      "inventory.medicine.subcategory_counts",
      body,
    );
  }

  @Get()
  @ApiOperation({
    summary: "Lấy danh sách thuốc (kết nối Mongoose & Vector DB)",
  })
  @ApiQuery({ name: "page", required: false, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "search", required: false, type: String })
  @ApiQuery({ name: "category", required: false, type: String })
  @ApiQuery({ name: "classification", required: false, type: String })
  @ApiQuery({ name: "drug_classification", required: false, type: String })
  @ApiQuery({ name: "targetGroup", required: false, type: String })
  @ApiQuery({ name: "minPrice", required: false, type: Number })
  @ApiQuery({ name: "maxPrice", required: false, type: Number })
  @ApiQuery({ name: "flavour", required: false, type: String })
  @ApiQuery({ name: "country", required: false, type: String })
  @ApiQuery({ name: "brand", required: false, type: String })
  @ApiQuery({ name: "indication", required: false, type: String })
  @ApiQuery({ name: "brandOrigin", required: false, type: String })
  @ApiQuery({ name: "branchId", required: false, type: String })
  @ApiQuery({ name: "bypassAiSearch", required: false, type: Boolean })
  @ApiQuery({ name: "directDb", required: false, type: Boolean })
  async getMedicines(
    @Query("page") page = 1,
    @Query("limit") limit = 10,
    @Query("search") search = "",
    @Query("category") category = "",
    @Query("classification") classification = "",
    @Query("drug_classification") drugClassification = "",
    @Query("targetGroup") targetGroup = "",
    @Query("minPrice") minPrice?: number,
    @Query("maxPrice") maxPrice?: number,
    @Query("flavour") flavour = "",
    @Query("country") country = "",
    @Query("brand") brand = "",
    @Query("indication") indication = "",
    @Query("brandOrigin") brandOrigin = "",
    @Query("branchId") branchId = "",
    @Query("bypassAiSearch") bypassAiSearch?: string | boolean,
    @Query("directDb") directDb?: string | boolean,
  ) {
    const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 100);
    const safePage = Math.max(Number(page) || 1, 1);
    const effectiveClassification = classification || drugClassification || "";
    const isDirectDb = bypassAiSearch === true || bypassAiSearch === "true" || directDb === true || directDb === "true";
    const cacheKey = `medicines:list:${safePage}:${safeLimit}:${search}:${category}:${effectiveClassification}:${targetGroup}:${minPrice || ""}:${maxPrice || ""}:${flavour}:${country}:${brand}:${indication}:${brandOrigin}:${branchId}:${isDirectDb}`;

    // 1. Kiểm tra cache Redis (Nếu không yêu cầu directDb / bypassAiSearch)
    if (!isDirectDb && this.cacheManager) {
      try {
        const cached = await this.cacheManager.get(cacheKey);
        if (cached) {
          return cached;
        }
      } catch (e) {}
    }

    // 2. Cache Miss hoặc Direct DB: Gọi sang Microservice qua Kafka
    try {
      const result = await sendKafkaMessage(
        this.inventoryClient,
        "inventory.medicine.list",
        {
          page: safePage,
          limit: safeLimit,
          search,
          category,
          classification: effectiveClassification,
          targetGroup,
          minPrice: minPrice ? Number(minPrice) : undefined,
          maxPrice: maxPrice ? Number(maxPrice) : undefined,
          flavour,
          country,
          brand,
          indication,
          brandOrigin,
          branchId,
          bypassAiSearch: isDirectDb,
        },
      );

      // 3. Ghi kết quả vào Redis Cache (Landing page mặc định: 10 phút, còn lại: 2 phút)
      if (!isDirectDb && this.cacheManager && result) {
        try {
          const isLandingDefault = safePage === 1 && safeLimit <= 12 && !search && !category;
          const ttl = isLandingDefault ? 600000 : 120000;
          await this.cacheManager.set(cacheKey, result, ttl);
        } catch (e) {}
      }

      return result;
    } catch (error) {
      return {
        data: [],
        total: 0,
        page: Number(page),
        limit: Number(limit),
        totalPages: 0,
      };
    }
  }
}
