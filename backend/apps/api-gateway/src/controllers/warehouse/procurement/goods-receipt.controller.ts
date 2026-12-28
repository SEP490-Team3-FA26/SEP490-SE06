import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  OnModuleInit,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ClientKafka } from '@nestjs/microservices';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../../utils/security/object-id.validator';
import { bumpWarehouseMapCacheVersion } from '../../../utils/cache/warehouse-map-cache.helper';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../core/guards/roles.guard';
import { Roles } from '../../../core/decorators/roles.decorator';
import { SavePoInspectionDto } from '../../../dto/warehouse/po-inspection.dto';
import { AuditLogAction } from '../../../core/decorators/audit-log.decorator';
import { AppWebsocketGateway } from '../../../modules/websocket/websocket.gateway';
import { NotificationService } from '../../../modules/notification/notification.service';
import {
  callInternalVisionCountBoxes,
  fetchInspectionRecordFromAi,
  processWithRoboflowDirectly,
  resolveInspectionImage,
} from './goods-receipt/grn-ai-vision.helper';
import {
  broadcastMobileAiCountToWeb,
  emitPoInspectionEvent,
  PO_INSPECTION_CACHE_TTL_MS,
  syncPoPhotoResultToCacheAndSse,
} from './goods-receipt/po-mobile-sync.helper';

const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

@ApiTags('📥 Goods Receipts (GRN)')
@ApiBearerAuth()
@Controller('api/goods-receipts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'director', 'head_branch', 'warehouse')
export class GoodsReceiptController implements OnModuleInit {
  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly websocketGateway: AppWebsocketGateway,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly notificationService: NotificationService,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.grn.create',
      'inventory.grn.list',
      'inventory.grn.get_by_id',
      'inventory.grn.submit_inspection',
      'inventory.grn.approve',
      'inventory.grn.reject',
      'inventory.grn.update',
      'inventory.inspection.create',
      'inventory.inspection.verify_item',
      'inventory.inspection.submit',
      'inventory.inspection.list',
    ]);
  }

  // =========================================================================
  // 1. NGHIỆP VỤ PHIẾU NHẬP KHO (GRN CRUD & PHÊ DUYỆT QUA KAFKA)
  // =========================================================================

  @Post()
  @AuditLogAction({
    actionCode: 'GRN_CREATE',
    actionName: 'Tạo phiếu nhập kho',
    module: 'Inventory',
    eventType: 'CREATE',
    entityType: 'GoodsReceiptNote',
  })
  async createGoodsReceiptNote(@Body() data: any) {
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.grn.create', data);
    const grnData = result.data || result;

    // Phát thông báo realtime và lưu DB cho admin/warehouse/chi nhánh liên quan
    if (this.websocketGateway.server && grnData) {
      const notificationPayload = {
        type: 'GRN_COMPLETED',
        grnId: grnData._id || grnData.id,
        poId: grnData.poId,
        itemsCount: grnData.items?.length || 0,
        totalAmount: grnData.totalAmount || 0,
        receivedBy: data.receivedBy || grnData.receivedBy || 'Kho',
        message: `Đã nhập kho thành công ${grnData.items?.length || 0} loại thuốc`,
        timestamp: new Date().toISOString(),
      };

      this.websocketGateway.server.to('admin').emit('grn_completed_notification', notificationPayload);
      this.websocketGateway.server.to('warehouse').emit('grn_completed_notification', notificationPayload);

      const targetRooms = ['admin', 'warehouse'];
      if (grnData.linkedPrId || data.branchId) {
        const branchId = data.branchId || grnData.branchId;
        if (branchId) {
          this.websocketGateway.server.to(`branch-${branchId}`).emit('grn_completed_notification', {
            ...notificationPayload,
            message: `Hàng đã nhập kho: ${grnData.items?.length || 0} loại thuốc`,
          });
          targetRooms.push(`branch-${branchId}`);
        }
      }

      this.notificationService
        .create({
          type: 'GRN_COMPLETED',
          targetRooms,
          message: notificationPayload.message,
          grnId: notificationPayload.grnId,
          poId: notificationPayload.poId,
          itemsCount: notificationPayload.itemsCount,
          totalAmount: notificationPayload.totalAmount,
          receivedBy: notificationPayload.receivedBy,
        })
        .catch((err) => console.error('Failed to persist GRN_COMPLETED notification:', err));
    }

    // Xóa cache báo cáo mùa vụ khi phát sinh nhập kho mới
    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const branch = data.branchId || grnData?.branchId || 'all';
      await this.cacheManager.del(`reports:seasonal-analysis:${branch}:${currentMonth}`);
      await this.cacheManager.del(`reports:seasonal-analysis:all:${currentMonth}`);
    } catch (err) {
      console.error('Lỗi xóa cache trong GoodsReceiptController:', err);
    }

    return result;
  }

  @Patch(':id')
  @AuditLogAction({
    actionCode: 'GRN_UPDATE',
    actionName: 'Cập nhật phiếu nhập kho',
    module: 'Inventory',
    eventType: 'UPDATE',
    entityType: 'GoodsReceiptNote',
  })
  async updateGoodsReceiptNote(@Param('id') id: string, @Body() data: any) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    return await sendKafkaMessage(this.inventoryClient, 'inventory.grn.update', { id, ...data });
  }

  @Get()
  // Cho phép branch & pharmacist chỉ đọc danh sách GRN phục vụ màn hình đồng bộ GPP (mọi tác vụ ghi vẫn khóa chặt)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  async listGoodsReceiptNotes(
    @Query('status') status?: string,
    @Query('limit') limit?: number,
    @Query('page') page?: number,
  ) {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.grn.list', {
      status,
      limit: limit ? Number(limit) : undefined,
      page: page ? Number(page) : undefined,
    });
  }

  @Get(':id')
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist')
  async getGoodsReceiptNoteById(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    return await sendKafkaMessage(this.inventoryClient, 'inventory.grn.get_by_id', { id });
  }

  @Post(':id/submit-inspection')
  @AuditLogAction({
    actionCode: 'GRN_SUBMIT_INSPECTION',
    actionName: 'Nộp biên bản kiểm tra nhập kho',
    module: 'Inventory',
    eventType: 'APPROVE',
    entityType: 'GoodsReceiptNote',
  })
  async submitGoodsReceiptInspection(@Param('id') id: string) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    return await sendKafkaMessage(this.inventoryClient, 'inventory.grn.submit_inspection', { id });
  }

  @Post(':id/approve')
  @AuditLogAction({
    actionCode: 'GRN_APPROVE',
    actionName: 'Phê duyệt phiếu nhập kho',
    module: 'Inventory',
    eventType: 'APPROVE',
    entityType: 'GoodsReceiptNote',
  })
  async approveGoodsReceiptNote(
    @Param('id') id: string,
    @Body() data: { discrepancyReason?: string },
  ) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.grn.approve', {
      id,
      discrepancyReason: data.discrepancyReason,
    });

    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const grnData = result?.data || result;
      const branch = grnData?.branchId || 'all';
      await this.cacheManager.del(`reports:seasonal-analysis:${branch}:${currentMonth}`);
      await this.cacheManager.del(`reports:seasonal-analysis:all:${currentMonth}`);
      await bumpWarehouseMapCacheVersion(this.cacheManager);
    } catch (err) {
      console.error('Lỗi xóa cache trong GoodsReceiptController:', err);
    }

    return result;
  }

  @Post(':id/reject')
  @AuditLogAction({
    actionCode: 'GRN_REJECT',
    actionName: 'Từ chối phiếu nhập kho',
    module: 'Inventory',
    eventType: 'REJECT',
    entityType: 'GoodsReceiptNote',
  })
  async rejectGoodsReceiptNote(
    @Param('id') id: string,
    @Body() data: { action: string; reason: string },
  ) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    return await sendKafkaMessage(this.inventoryClient, 'inventory.grn.reject', {
      id,
      action: data.action,
      reason: data.reason,
    });
  }

  // =========================================================================
  // 2. NGHIỆP VỤ AI VISION ĐẾM HỘP THUỐC (Tách logic sang grn-ai-vision.helper)
  // =========================================================================

  @Get(':id/items/:itemId/inspection')
  async getInspectionRecord(@Param('id') id: string, @Param('itemId') itemId: string) {
    // Không ép ObjectId vì APK Mobile cũ gửi mã dạng "GRN-PO-..."
    return await fetchInspectionRecordFromAi(id, itemId);
  }

  // Ủy quyền sang grn-ai-vision.helper để giữ gọn controller và tương thích unit test
  private processWithRoboflowDirectly(fileBuffer: Buffer) {
    return processWithRoboflowDirectly(fileBuffer);
  }

  @Post('vision/count-boxes')
  @UseGuards(RolesGuard)
  @Roles('warehouse', 'admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async countBoxes(@UploadedFile() file?: Express.Multer.File) {
    if (!file?.size || !ALLOWED_IMAGE_MIME_TYPES.includes(file.mimetype)) {
      throw new BadRequestException('Vui lòng tải ảnh JPEG, PNG hoặc WEBP hợp lệ.');
    }

    try {
      const internalResult = await callInternalVisionCountBoxes(
        file.buffer,
        file.mimetype,
        file.originalname,
        8000,
      );
      if (internalResult) return internalResult;
    } catch (_) {
      // AI Service nội bộ offline -> kích hoạt Self-Healing gọi trực tiếp Roboflow Cloud
    }

    try {
      return await this.processWithRoboflowDirectly(file.buffer);
    } catch (err: any) {
      throw new ServiceUnavailableException(
        err?.message || 'Không thể kết nối đến máy chủ AI Vision kiểm đếm.',
      );
    }
  }

  @Post(':id/items/:itemId/inspection')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('file'))
  async inspectReceiptItem(
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('imageUrl') imageUrl?: string,
    @Body('imageBase64') imageBase64?: string,
    @Body('expectedMedicineName') expectedMedicineName?: string,
  ) {
    // Không ép ObjectId vì APK Mobile cũ gửi mã dạng "GRN-PO-..."
    const { fileBuffer, fileMimetype, fileName } = await resolveInspectionImage({
      file,
      imageUrl,
      imageBase64,
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 35000);
    try {
      const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
      const formData = new FormData();
      if (fileBuffer) {
        formData.append('file', new Blob([new Uint8Array(fileBuffer)], { type: fileMimetype }), fileName);
      }
      if (expectedMedicineName && typeof expectedMedicineName === 'string' && expectedMedicineName.trim()) {
        formData.append('expectedMedicineName', expectedMedicineName.trim());
      }

      const response = await fetch(
        `${aiUrl}/api/ai/receipts/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/inspection`,
        {
          method: 'POST',
          headers: {
            'X-Internal-Token': process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '',
          },
          body: formData,
          signal: controller.signal,
        },
      );

      if (response.ok) {
        const aiResult = await response.json();
        await broadcastMobileAiCountToWeb(this.cacheManager, this.websocketGateway, {
          receiptOrPoId: id,
          itemId,
          medicineName: expectedMedicineName,
          result: aiResult,
          fileBuffer,
          fileMimetype,
        });
        return aiResult;
      }
      const errBody = await response.json().catch(() => null);
      if (errBody?.detail) {
        throw new Error(errBody.detail);
      }
    } catch (e: any) {
      // Self-Healing: Fallback gọi trực tiếp Roboflow khi AI Service timeout/offline
      try {
        if (fileBuffer) {
          const directRes = await this.processWithRoboflowDirectly(fileBuffer);
          const formattedResult = {
            success: true,
            aiCount: directRes.detectedCount,
            detectedCount: directRes.detectedCount,
            confidence: directRes.confidence,
            difference: null,
            matchPo: null,
            isExpectedMedicine: null,
            detectedMedicineName: null,
            batchNo: null,
            expDate: null,
            boxes: directRes.boxes,
            annotatedImage: directRes.annotatedImage,
            source: 'ROBOFLOW_DIRECT_NMS',
          };
          await broadcastMobileAiCountToWeb(this.cacheManager, this.websocketGateway, {
            receiptOrPoId: id,
            itemId,
            medicineName: expectedMedicineName,
            result: formattedResult,
            fileBuffer,
            fileMimetype,
          });
          return formattedResult;
        }
      } catch (_) {}
      return { success: false, message: e?.message || 'Failed to process AI inspection.' };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // =========================================================================
  // 3. NGHIỆP VỤ BIÊN BẢN KIỂM TRA (KAFKA)
  // =========================================================================

  @Post('inspections')
  async createInspectionRecord(@Body() data: any) {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.inspection.create', data);
  }

  @Post('inspections/verify')
  async verifyInspectionItem(@Body() data: any) {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.inspection.verify_item', data);
  }

  @Post('inspections/submit')
  async submitInspectionReport(@Body() data: any) {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.inspection.submit', data);
  }

  @Post('approve')
  async approveGoodsReceipt(@Body() data: any) {
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.grn.approve', data);
    await bumpWarehouseMapCacheVersion(this.cacheManager);
    return result;
  }

  @Get('inspections/all')
  async listInspectionRecords() {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.inspection.list', {});
  }

  // =========================================================================
  // 4. ĐỒNG BỘ KIỂM ĐẾM PO MOBILE -> WEB SSE (Tách logic sang po-mobile-sync.helper)
  // =========================================================================

  @Post('po-inspections/:poId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('warehouse', 'admin')
  async savePoMobileInspection(@Param('poId') poId: string, @Body() dto: SavePoInspectionDto) {
    const cleanPoId = String(poId || '').trim();
    await this.cacheManager.set(`po_inspection:${cleanPoId}`, dto, PO_INSPECTION_CACHE_TTL_MS);
    this.websocketGateway?.server?.emit?.(`po_inspection_updated:${cleanPoId}`, dto);
    emitPoInspectionEvent(this.websocketGateway, 'po_inspection_updated', {
      ...dto,
      poId: cleanPoId,
    });
    return {
      success: true,
      message: 'Đã lưu kết quả kiểm đếm PO vào máy chủ thành công',
      data: dto,
    };
  }

  @Post('po-inspections/:poId/photo')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('warehouse', 'admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async uploadPoMobilePhotoAndCount(
    @Param('poId') poId: string,
    @UploadedFile() file?: Express.Multer.File,
    @Body('medicineId') medicineId?: string,
    @Body('itemId') itemId?: string,
    @Body('medicineName') medicineName?: string,
  ) {
    const cleanPoId = String(poId || '').trim();
    if (!cleanPoId) {
      throw new BadRequestException('Mã đơn PO không hợp lệ.');
    }
    if (!file?.size || !ALLOWED_IMAGE_MIME_TYPES.includes(file.mimetype)) {
      throw new BadRequestException('Vui lòng chụp hoặc tải ảnh JPEG, PNG, WEBP hợp lệ.');
    }

    let countResult: any = null;
    try {
      countResult = await callInternalVisionCountBoxes(
        file.buffer,
        file.mimetype,
        file.originalname || 'mobile_photo.jpg',
        10000,
      );
    } catch (_) {
      // Fallback sang Roboflow Cloud bên dưới
    }

    if (!countResult) {
      try {
        countResult = await this.processWithRoboflowDirectly(file.buffer);
      } catch (_) {
        countResult = null;
      }
    }

    const { eventPayload, detectedCount } = await syncPoPhotoResultToCacheAndSse(
      this.cacheManager,
      this.websocketGateway,
      {
        poId: cleanPoId,
        fileBuffer: file.buffer,
        fileMimetype: file.mimetype,
        medicineId,
        itemId,
        medicineName,
        countResult,
      },
    );

    return {
      success: true,
      message:
        detectedCount !== undefined
          ? `Đã gửi ảnh lên máy tính và AI đếm được ${detectedCount} hộp!`
          : 'Đã gửi ảnh lên máy tính! Vui lòng kiểm tra trên Web.',
      ...eventPayload,
    };
  }

  @Get('po-inspections/:poId/photo')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('warehouse', 'admin')
  async getPoMobileInspectionPhoto(@Param('poId') poId: string) {
    const cleanPoId = String(poId || '').trim();
    const data = await this.cacheManager.get(`po_inspection_photo:${cleanPoId}`);
    if (!data) {
      return { success: false, message: 'Chưa có ảnh kiểm đếm Mobile cho đơn PO này.' };
    }
    return { success: true, data };
  }

  @Get('po-inspections/:poId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('warehouse', 'admin')
  async getPoMobileInspection(@Param('poId') poId: string) {
    const data = await this.cacheManager.get(`po_inspection:${String(poId || '').trim()}`);
    if (!data) {
      return { success: false, message: 'Chưa có dữ liệu kiểm đếm Mobile cho đơn PO này.' };
    }
    return { success: true, data };
  }
}
