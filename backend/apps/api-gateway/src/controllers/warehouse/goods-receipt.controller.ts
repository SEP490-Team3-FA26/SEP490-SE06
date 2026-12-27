import { BadGatewayException, BadRequestException, Controller, Post, Patch, Get, Param, Body, Query, Inject, OnModuleInit, ServiceUnavailableException, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { ClientKafka } from '@nestjs/microservices';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { assertValidObjectId } from '../../utils/security/object-id.validator';
import { bumpWarehouseMapCacheVersion } from '../../utils/cache/warehouse-map-cache.helper';
import { filterAndDeduplicatePredictions } from '../../utils/media/vision-nms.helper';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { SavePoInspectionDto } from '../../dto/warehouse/po-inspection.dto';
import { AuditLogAction } from '../../core/decorators/audit-log.decorator';
import { AppWebsocketGateway } from '../../modules/websocket/websocket.gateway';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { NotificationService } from '../../modules/notification/notification.service';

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
  ) { }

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

    // Handle nested response
    const grnData = result.data || result;

    // Emit notification to admin and warehouse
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

      console.log('📥 Emitting GRN completed notification:', notificationPayload);
      this.websocketGateway.server.to('admin').emit('grn_completed_notification', notificationPayload);
      this.websocketGateway.server.to('warehouse').emit('grn_completed_notification', notificationPayload);

      // Persist to DB - target rooms: admin + warehouse + branch (if applicable)
      const targetRooms = ['admin', 'warehouse'];

      // Also notify the branch that requested (if linked to PR)
      if (grnData.linkedPrId || data.branchId) {
        const branchId = data.branchId || grnData.branchId;
        if (branchId) {
          const branchNotification = {
            ...notificationPayload,
            message: `Hàng đã nhập kho: ${grnData.items?.length || 0} loại thuốc`,
          };
          this.websocketGateway.server.to(`branch-${branchId}`).emit('grn_completed_notification', branchNotification);
          targetRooms.push(`branch-${branchId}`);
        }
      }

      this.notificationService.create({
        type: 'GRN_COMPLETED',
        targetRooms,
        message: notificationPayload.message,
        grnId: notificationPayload.grnId,
        poId: notificationPayload.poId,
        itemsCount: notificationPayload.itemsCount,
        totalAmount: notificationPayload.totalAmount,
        receivedBy: notificationPayload.receivedBy,
      }).catch(err => console.error('Failed to persist GRN_COMPLETED notification:', err));
    }

    // Evict seasonal analysis cache on inventory updates
    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const branch = data.branchId || (grnData && grnData.branchId) || 'all';
      await this.cacheManager.del(`reports:seasonal-analysis:${branch}:${currentMonth}`);
      await this.cacheManager.del(`reports:seasonal-analysis:all:${currentMonth}`);
      console.log(`🗑️ [Cache Evict] Evicted seasonal analysis cache on GRN create for branch ${branch}`);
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
  async approveGoodsReceiptNote(@Param('id') id: string, @Body() data: { discrepancyReason?: string }) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    const result = await sendKafkaMessage(this.inventoryClient, 'inventory.grn.approve', { id, discrepancyReason: data.discrepancyReason });

    // Evict cache on approval
    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      // Evict all since GRN approval impacts multi-branch/HQ status or specific branch
      const grnData = result?.data || result;
      const branch = (grnData && grnData.branchId) || 'all';
      await this.cacheManager.del(`reports:seasonal-analysis:${branch}:${currentMonth}`);
      await this.cacheManager.del(`reports:seasonal-analysis:all:${currentMonth}`);
      await bumpWarehouseMapCacheVersion(this.cacheManager);
      console.log(`🗑️ [Cache Evict] Evicted seasonal analysis & warehouse map cache on GRN approval for branch ${branch}`);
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
  async rejectGoodsReceiptNote(@Param('id') id: string, @Body() data: { action: string; reason: string }) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    return await sendKafkaMessage(this.inventoryClient, 'inventory.grn.reject', { id, action: data.action, reason: data.reason });
  }

  @Get(':id/items/:itemId/inspection')
  async getInspectionRecord(@Param('id') id: string, @Param('itemId') itemId: string) {
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

      const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
      const response = await fetch(`${aiUrl}/api/ai/receipts/${id}/items/${itemId}/inspection`, {
        headers: {
          'X-Internal-Token': process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '',
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        return await response.json();
      }
      return { success: false, message: 'Inspection record not found or error occurred.' };
    } catch (e) {
      return { success: false, message: 'Failed to fetch inspection record.' };
    }
  }

  // =========================================================================
  // Bóc tách kết quả nhận diện hộp thuốc từ Roboflow Serverless Workflow
  // =========================================================================
  private parseRoboflowResult(result: any) {
    const outputs = result?.outputs || [];
    for (const out of outputs) {
      let annotatedImgB64 = '';
      if (out.annotated_image && typeof out.annotated_image === 'object') {
        annotatedImgB64 = out.annotated_image.value || '';
      }

      for (const [key, val] of Object.entries(out)) {
        if (val && typeof val === 'object' && Array.isArray((val as any).predictions)) {
          // Áp dụng bộ lọc độ tin cậy & thuật toán NMS (IoU >= 0.45) chống đếm trùng hộp thuốc
          const rawPreds = (val as any).predictions;
          const preds = filterAndDeduplicatePredictions(rawPreds, 0.35, 0.45, 0.75);
          const count = preds.length;
          const confs = preds.map((p: any) => p.confidence).filter((c: any) => typeof c === 'number');
          const avgConf = confs.length ? (confs.reduce((a: number, b: number) => a + b, 0) / confs.length) * 100 : 0;

          const imgMeta = (val as any).image || {};
          const imgW = Number(imgMeta.width) || 1000;
          const imgH = Number(imgMeta.height) || 1000;

          const boxes = preds.map((p: any, idx: number) => {
            const x = Number(p.x) || 0;
            const y = Number(p.y) || 0;
            const w = Number(p.width) || 0;
            const h = Number(p.height) || 0;
            const confidence = p.confidence;
            const confText = typeof confidence === 'number' ? ` • ${Math.round(confidence * 1000) / 10}%` : '';
            const label = `Hộp ${idx + 1}${confText}`;

            const left = Math.max(0, Math.round((((x - w / 2) / imgW) * 100) * 100) / 100);
            const top = Math.max(0, Math.round((((y - h / 2) / imgH) * 100) * 100) / 100);
            const widthPct = Math.min(100, Math.round(((w / imgW) * 100) * 100) / 100);
            const heightPct = Math.min(100, Math.round(((h / imgH) * 100) * 100) / 100);

            return { top, left, width: widthPct, height: heightPct, label };
          });

          return {
            success: true,
            detectedCount: count,
            confidence: Math.round(avgConf * 10) / 10,
            boxes,
            annotatedImage: annotatedImgB64 ? (annotatedImgB64.startsWith('data:') ? annotatedImgB64 : `data:image/jpeg;base64,${annotatedImgB64}`) : '',
            predictions: preds,
          };
        }
      }
    }
    return {
      success: true,
      detectedCount: 0,
      confidence: 0,
      boxes: [],
      annotatedImage: '',
      predictions: [],
    };
  }

  // Phân tích hình ảnh kiện hàng trực tiếp qua Roboflow Vision Cloud (Self-Healing Fallback)
  private async processWithRoboflowDirectly(fileBuffer: Buffer) {
    const roboflowApiKey = process.env.ROBOFLOW_API_KEY?.trim();
    if (!roboflowApiKey) {
      throw new BadGatewayException('Thiếu cấu hình ROBOFLOW_API_KEY trên máy chủ');
    }
    const base64Image = fileBuffer.toString('base64');
    const roboflowUrl = 'https://serverless.roboflow.com/infer/workflows/thanh-le-truong/general-segmentation-api-13';

    const response = await fetch(roboflowUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: roboflowApiKey,
        inputs: {
          image: { type: 'base64', value: base64Image },
          classes: ['Medicine'],
        },
      }),
      signal: AbortSignal.timeout(25000),
    });

    if (!response.ok) {
      throw new BadGatewayException(`Dịch vụ Roboflow Vision phản hồi lỗi HTTP ${response.status}`);
    }

    const result = await response.json();
    return this.parseRoboflowResult(result);
  }

  // Nhận diện và đếm số lượng hộp thuốc kiện hàng qua Roboflow Computer Vision (Hỗ trợ Self-Healing)
  @Post('vision/count-boxes')
  @UseGuards(RolesGuard)
  @Roles('warehouse', 'admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async countBoxes(@UploadedFile() file?: Express.Multer.File) {
    if (!file?.size || !['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw new BadRequestException('Vui lòng tải ảnh JPEG, PNG hoặc WEBP hợp lệ.');
    }

    // 1. Ưu tiên gọi Microservice AI nội bộ nếu có kết nối
    const internalToken = process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '';
    const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';

    try {
      const formData = new FormData();
      formData.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname);
      const response = await fetch(aiUrl + '/api/ai/vision/count-boxes', {
        method: 'POST',
        headers: { 'X-Internal-Token': internalToken },
        body: formData,
        signal: AbortSignal.timeout(8000), // 8s timeout cho AI Service nội bộ
      });

      if (response.ok) {
        return await response.json();
      }
    } catch (_) {
      // AI Service nội bộ offline hoặc không phản hồi -> Kích hoạt cơ chế Self-Healing gọi trực tiếp Roboflow Cloud
    }

    // 2. Cơ chế Self-Healing: Gọi trực tiếp Roboflow Vision Cloud bảo đảm hoạt động 100% thời gian
    try {
      return await this.processWithRoboflowDirectly(file.buffer);
    } catch (err: any) {
      throw new ServiceUnavailableException(err?.message || 'Không thể kết nối đến máy chủ AI Vision kiểm đếm.');
    }
  }

  // Helper nội bộ: Phát kết quả AI kiểm đếm từ Mobile/APK thẳng lên Web qua SSE & lưu Redis dự phòng
  private async broadcastMobileAiCountToWeb(params: {
    receiptOrPoId: string;
    itemId: string;
    medicineName?: string;
    result: any;
    fileBuffer?: Buffer;
    fileMimetype?: string;
  }) {
    try {
      const rawId = String(params.receiptOrPoId || '').trim();
      if (!rawId) return;
      const detectedCount = typeof params.result?.aiCount === 'number'
        ? params.result.aiCount
        : (typeof params.result?.detectedCount === 'number' ? Number(params.result.detectedCount) : undefined);

      // Bóc poCode nếu APK truyền dạng "GRN-PO-RFQ-20261206-0001"
      const extractedPoCode = rawId.replace(/^GRN-/i, '').trim();
      const imageDataUrl = params.fileBuffer && params.fileBuffer.length <= 2.5 * 1024 * 1024
        ? `data:${params.fileMimetype || 'image/jpeg'};base64,${params.fileBuffer.toString('base64')}`
        : undefined;

      const rawEventPayload = {
        poId: rawId,
        poCode: extractedPoCode || rawId,
        medicineId: params.itemId || '',
        itemId: params.itemId || '',
        medicineName: params.medicineName || '',
        detectedCount,
        confidence: params.result?.confidence ?? undefined,
        boxes: Array.isArray(params.result?.boxes) ? params.result.boxes : [],
        annotatedImage: params.result?.annotatedImage || undefined,
        imageDataUrl,
        uploadedAt: new Date().toISOString(),
      };

      const hasPhoto = Boolean(rawEventPayload.annotatedImage || rawEventPayload.imageDataUrl);
      // Gói SSE gọn (< 2KB) để không bị Nginx/Cloudflare cắt/treo kết nối; ảnh lớn lưu riêng trong Redis để Web tải qua HTTP
      const ssePayload = {
        poId: rawEventPayload.poId,
        poCode: rawEventPayload.poCode,
        medicineId: rawEventPayload.medicineId,
        itemId: rawEventPayload.itemId,
        medicineName: rawEventPayload.medicineName,
        detectedCount: rawEventPayload.detectedCount,
        confidence: rawEventPayload.confidence,
        boxes: rawEventPayload.boxes,
        hasPhoto,
        uploadedAt: rawEventPayload.uploadedAt,
      };

      // Lưu cache Redis theo cả key gốc lẫn poCode để Web kéo được dù SSE rớt hoặc mở modal sau
      const keysToSave = [...new Set([`po_inspection:${rawId}`, `po_inspection:${extractedPoCode}`])];
      if (hasPhoto) {
        const photoKeys = [...new Set([`po_inspection_photo:${rawId}`, `po_inspection_photo:${extractedPoCode}`])];
        for (const pKey of photoKeys) {
          await this.cacheManager.set(pKey, rawEventPayload, 86400000);
        }
      }
      if (detectedCount !== undefined && (rawEventPayload.medicineId || rawEventPayload.medicineName)) {
        for (const key of keysToSave) {
          const existing: any = (await this.cacheManager.get(key)) || { poId: extractedPoCode, status: 'INSPECTING', items: [] };
          const items = Array.isArray(existing.items) ? [...existing.items] : [];
          const idx = items.findIndex((it: any) =>
            (rawEventPayload.medicineId && String(it._id || it.medicineId) === String(rawEventPayload.medicineId)) ||
            (rawEventPayload.medicineName && String(it.medicineName || '').trim().toLowerCase() === rawEventPayload.medicineName.trim().toLowerCase())
          );
          if (idx >= 0) {
            items[idx] = { ...items[idx], actualQty: detectedCount, aiCountedQty: detectedCount };
          } else {
            items.push({
              _id: rawEventPayload.medicineId,
              medicineId: rawEventPayload.medicineId,
              medicineName: rawEventPayload.medicineName,
              actualQty: detectedCount,
              aiCountedQty: detectedCount,
            });
          }
          await this.cacheManager.set(
            key,
            { ...existing, poId: extractedPoCode, poCode: extractedPoCode, items, lastPhotoAt: rawEventPayload.uploadedAt },
            86400000,
          );
        }
      }

      const server = this.websocketGateway?.server;
      if (typeof server?.to === 'function') {
        server.to('warehouse').emit('po_inspection_photo', ssePayload);
        server.to('admin').emit('po_inspection_photo', ssePayload);
      } else {
        server?.emit?.('po_inspection_photo', ssePayload);
      }
    } catch (_) {
      // Không làm gián đoạn phản hồi trả về cho Mobile nếu bước phát SSE gặp lỗi
    }
  }

  // Chuyển tiếp hình ảnh chụp kiện hàng sang AI Service để nhận diện và đếm số lượng (kèm Self-Healing cho Mobile)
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
    assertValidObjectId(id, 'Mã phiếu nhập kho');
    let fileBuffer = file?.buffer;
    let fileMimetype = file?.mimetype || 'image/jpeg';
    let fileName = file?.originalname || 'package.jpg';

    // Hỗ trợ phân tích ảnh dạng Base64 gửi từ Mobile Client
    if (!fileBuffer && imageBase64 && typeof imageBase64 === 'string') {
      try {
        const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
        fileBuffer = Buffer.from(cleanBase64, 'base64');
        fileMimetype = 'image/jpeg';
        fileName = 'inspection.jpg';
      } catch (b64Err) {
        console.warn('Lỗi giải mã base64 ảnh kiểm định:', b64Err);
      }
    }

    // Hỗ trợ phân tích ảnh mẫu từ remote URL khi mobile gửi đường dẫn ảnh
    if (!fileBuffer && imageUrl && typeof imageUrl === 'string' && imageUrl.startsWith('http')) {
      try {
        const imgFetch = await fetch(imageUrl);
        if (imgFetch.ok) {
          const arrBuf = await imgFetch.arrayBuffer();
          fileBuffer = Buffer.from(arrBuf);
          fileMimetype = imgFetch.headers.get('content-type') || 'image/jpeg';
          fileName = imageUrl.split('/').pop()?.split('?')[0] || 'package.jpg';
        }
      } catch (fetchErr) {
        console.warn('Lỗi tải ảnh remote cho kiểm định AI:', fetchErr);
      }
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 35000); // 35s timeout cho xử lý thị giác máy tính

      const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
      const formData = new FormData();
      if (fileBuffer) {
        const blob = new Blob([new Uint8Array(fileBuffer)], {
          type: fileMimetype,
        });
        formData.append('file', blob, fileName);
      }
      if (expectedMedicineName && typeof expectedMedicineName === 'string' && expectedMedicineName.trim()) {
        formData.append('expectedMedicineName', expectedMedicineName.trim());
      }

      const response = await fetch(`${aiUrl}/api/ai/receipts/${id}/items/${itemId}/inspection`, {
        method: 'POST',
        headers: {
          'X-Internal-Token': process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '',
        },
        body: formData,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        const aiResult = await response.json();
        await this.broadcastMobileAiCountToWeb({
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
      // Cơ chế Self-Healing: Khi AI Service không phản hồi hoặc timeout, tự động phân tích qua Roboflow trực tiếp (đã áp dụng NMS)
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
          await this.broadcastMobileAiCountToWeb({
            receiptOrPoId: id,
            itemId,
            medicineName: expectedMedicineName,
            result: formattedResult,
            fileBuffer,
            fileMimetype,
          });
          return formattedResult;
        }
      } catch (_) { }
      return { success: false, message: e?.message || 'Failed to process AI inspection.' };
    }
  }

  // Inspection Endpoints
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

  // Đồng bộ kết quả kiểm đếm Mobile cho đơn PO (Lưu trữ Redis Server & phát SSE/WebSocket tên cố định đa thiết bị)
  @Post('po-inspections/:poId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('warehouse', 'admin')
  async savePoMobileInspection(@Param('poId') poId: string, @Body() dto: SavePoInspectionDto) {
    const cleanPoId = String(poId || '').trim();
    const key = `po_inspection:${cleanPoId}`;
    // Lưu nguyên dto để giữ tương thích 100% với contract cũ (và test suite CI)
    await this.cacheManager.set(key, dto, 86400000); // 24 giờ
    // Phát cả event động (tương thích cũ) lẫn event tên cố định (để EventSource/SSE trình duyệt bắt realtime)
    const server = this.websocketGateway?.server;
    const eventPayload = { ...dto, poId: cleanPoId };
    server?.emit?.(`po_inspection_updated:${cleanPoId}`, dto);
    if (typeof server?.to === 'function') {
      server.to('warehouse').emit('po_inspection_updated', eventPayload);
      server.to('admin').emit('po_inspection_updated', eventPayload);
    }
    return { success: true, message: 'Đã lưu kết quả kiểm đếm PO vào máy chủ thành công', data: dto };
  }

  // Tiếp nhận ảnh chụp trực tiếp từ Mobile -> chạy AI đếm hộp -> đẩy thẳng lên Web qua SSE realtime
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
    if (!file?.size || !['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw new BadRequestException('Vui lòng chụp hoặc tải ảnh JPEG, PNG, WEBP hợp lệ.');
    }

    // 1. Chạy AI đếm hộp (ưu tiên ai-service nội bộ -> fallback Roboflow Cloud trực tiếp)
    let countResult: any = null;
    const internalToken = process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '';
    const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
    try {
      const formData = new FormData();
      formData.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname || 'mobile_photo.jpg');
      const response = await fetch(aiUrl + '/api/ai/vision/count-boxes', {
        method: 'POST',
        headers: { 'X-Internal-Token': internalToken },
        body: formData,
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) {
        countResult = await response.json();
      }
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

    // 2. Tạo DataURL gọn để Web hiển thị ngay ảnh gốc nếu chưa có annotatedImage (tránh lỗi vượt quá dung lượng gói SSE)
    const imageBase64 = file.buffer.length <= 2.5 * 1024 * 1024
      ? `data:${file.mimetype};base64,${file.buffer.toString('base64')}`
      : undefined;

    const detectedCount = countResult && Number.isFinite(Number(countResult.detectedCount))
      ? Number(countResult.detectedCount)
      : undefined;

    const eventPayload = {
      poId: cleanPoId,
      medicineId: medicineId || itemId || '',
      itemId: itemId || medicineId || '',
      medicineName: medicineName || '',
      detectedCount,
      confidence: countResult?.confidence ?? undefined,
      boxes: Array.isArray(countResult?.boxes) ? countResult.boxes : [],
      annotatedImage: countResult?.annotatedImage || undefined,
      imageDataUrl: imageBase64,
      uploadedAt: new Date().toISOString(),
    };

    // 3. Gộp kết quả đếm mới nhất vào cache Redis po_inspection:${poId} để Web mở sau vẫn kéo được số lượng
    if (detectedCount !== undefined && eventPayload.medicineId) {
      const key = `po_inspection:${cleanPoId}`;
      const existing: any = (await this.cacheManager.get(key)) || { poId: cleanPoId, status: 'INSPECTING', items: [] };
      const items = Array.isArray(existing.items) ? [...existing.items] : [];
      const targetId = String(eventPayload.medicineId);
      const idx = items.findIndex((it: any) => String(it._id || it.medicineId) === targetId);
      if (idx >= 0) {
        items[idx] = { ...items[idx], actualQty: detectedCount, aiCountedQty: detectedCount };
      } else {
        items.push({
          _id: targetId,
          medicineId: targetId,
          medicineName: eventPayload.medicineName,
          actualQty: detectedCount,
          aiCountedQty: detectedCount,
        });
      }
      await this.cacheManager.set(key, { ...existing, poId: cleanPoId, items, updatedAt: eventPayload.uploadedAt }, 86400000);
    }

    // 4. Lưu ảnh riêng trong Redis & chỉ phát gói SSE gọn (< 2KB) để không bị Nginx/Cloudflare drop
    const hasPhoto = Boolean(eventPayload.annotatedImage || eventPayload.imageDataUrl);
    if (hasPhoto) {
      await this.cacheManager.set(`po_inspection_photo:${cleanPoId}`, eventPayload, 86400000);
    }
    const ssePayload = {
      poId: eventPayload.poId,
      medicineId: eventPayload.medicineId,
      itemId: eventPayload.itemId,
      medicineName: eventPayload.medicineName,
      detectedCount: eventPayload.detectedCount,
      confidence: eventPayload.confidence,
      boxes: eventPayload.boxes,
      hasPhoto,
      uploadedAt: eventPayload.uploadedAt,
    };
    const server = this.websocketGateway?.server;
    if (typeof server?.to === 'function') {
      server.to('warehouse').emit('po_inspection_photo', ssePayload);
      server.to('admin').emit('po_inspection_photo', ssePayload);
    } else {
      server?.emit?.('po_inspection_photo', ssePayload);
    }

    return {
      success: true,
      message: detectedCount !== undefined
        ? `Đã gửi ảnh lên máy tính và AI đếm được ${detectedCount} hộp!`
        : 'Đã gửi ảnh lên máy tính! Vui lòng kiểm tra trên Web.',
      ...eventPayload,
    };
  }

  // Lấy ảnh + kết quả AI kiểm đếm gần nhất từ Mobile cho đơn PO qua HTTP thường (tránh nhét base64 lớn vào SSE)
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

  // Lấy kết quả kiểm đếm Mobile cho đơn PO từ máy tính kho
  @Get('po-inspections/:poId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('warehouse', 'admin')
  async getPoMobileInspection(@Param('poId') poId: string) {
    const key = `po_inspection:${String(poId || '').trim()}`;
    const data = await this.cacheManager.get(key);
    if (!data) {
      return { success: false, message: 'Chưa có dữ liệu kiểm đếm Mobile cho đơn PO này.' };
    }
    return { success: true, data };
  }
}
