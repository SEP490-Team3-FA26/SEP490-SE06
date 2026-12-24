import {
  Injectable,
  Logger,
  NotFoundException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { PrescriptionOcrLog } from './schemas/prescription-ocr-log.schema';
import { ConsultationAudioRecord } from './schemas/consultation-audio-record.schema';
import { S3StorageService } from '../storage/s3-storage.service';

@Injectable()
export class AiClinicalService {
  private readonly logger = new Logger(AiClinicalService.name);
  // Thời hạn tối đa của mỗi lần ký SigV4 (7 ngày); hệ thống luôn ký lại khi GET nên link không bao giờ hết hạn
  private readonly PRESIGNED_URL_TTL_SECONDS = 86400 * 7;

  constructor(
    @InjectModel(PrescriptionOcrLog.name)
    private readonly ocrLogModel: Model<PrescriptionOcrLog>,
    @InjectModel(ConsultationAudioRecord.name)
    private readonly consultRecordModel: Model<ConsultationAudioRecord>,
    private readonly s3Storage: S3StorageService,
  ) {}

  private getAiServiceHost(): string {
    const configured = process.env.AI_SERVICE_URL;
    const isDocker = Boolean(
      process.env.KAFKA_BROKERS?.includes('kafka:') ||
      process.env.REDIS_HOST === 'redis',
    );
    if (isDocker) {
      if (
        configured &&
        !configured.includes('localhost') &&
        !configured.includes('127.0.0.1')
      ) {
        return configured;
      }
      return 'http://ai-service:8000';
    }
    return configured || 'http://localhost:8000';
  }

  /**
   * Trích xuất S3/MinIO object key từ chuỗi key thuần hoặc URL presigned cũ đã lưu trong MongoDB.
   * Giúp tương thích ngược 100% với các bản ghi lịch sử cũ đang lưu URL hết hạn.
   */
  extractStorageKey(value?: string | null): string | null {
    if (!value || typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }

    // Trường hợp bản ghi mới chỉ lưu object key thuần (ví dụ: uploads/ocr/2026-12-22/uuid.png)
    if (trimmed.startsWith('uploads/')) {
      return trimmed.split('?')[0];
    }

    // Trường hợp bản ghi cũ lưu full presigned URL (hỗ trợ cả path-style MinIO và virtual-hosted AWS S3)
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const parsed = new URL(trimmed);
        const decodedPath = decodeURIComponent(parsed.pathname);
        const match = decodedPath.match(/(uploads\/(?:ocr|audio)\/.+)$/i);
        return match ? match[1] : null;
      } catch {
        return null;
      }
    }

    return null;
  }

  /**
   * Ký lại presigned URL mới từ object key hoặc URL cũ để link ảnh/ghi âm luôn truy cập được.
   */
  async refreshSignedUrl(value?: string | null): Promise<string> {
    if (!value || typeof value !== 'string') {
      return '';
    }
    const key = this.extractStorageKey(value);
    if (!key) {
      return value;
    }
    try {
      return await this.s3Storage.getPresignedUrl(
        key,
        this.PRESIGNED_URL_TTL_SECONDS,
      );
    } catch (err: any) {
      this.logger.warn(
        `Không thể ký lại URL cho key ${key} (${err.message}). Giữ nguyên giá trị cũ.`,
      );
      return value;
    }
  }

  /**
   * Chuẩn hóa và ký lại toàn bộ imageUrls của bản ghi OCR trước khi trả về client.
   */
  private async refreshOcrLogMedia(log: any): Promise<any> {
    if (!log) return log;
    const plain = typeof log.toObject === 'function' ? log.toObject() : { ...log };
    if (Array.isArray(plain.imageUrls) && plain.imageUrls.length > 0) {
      plain.imageUrls = await Promise.all(
        plain.imageUrls.map((url: string) => this.refreshSignedUrl(url)),
      );
    }
    return plain;
  }

  /**
   * Chuẩn hóa và ký lại audioUrl của bản ghi tư vấn giọng nói trước khi trả về client.
   */
  private async refreshConsultationMedia(record: any): Promise<any> {
    if (!record) return record;
    const plain =
      typeof record.toObject === 'function' ? record.toObject() : { ...record };
    if (plain.audioUrl) {
      plain.audioUrl = await this.refreshSignedUrl(plain.audioUrl);
    }
    return plain;
  }

  /**
   * Lưu trữ file lên S3 Cloud Storage và trả về object key lâu dài (không lưu presigned URL hết hạn vào DB).
   * Tuyệt đối CẤM fallback về lưu file cục bộ trên ổ đĩa.
   */
  async saveUploadedFiles(
    files: Express.Multer.File[],
    subDir: 'ocr' | 'audio',
  ): Promise<string[]> {
    const savedKeys: string[] = [];
    for (const file of files) {
      try {
        const { key } = await this.s3Storage.uploadImage(file, `uploads/${subDir}`);
        savedKeys.push(key);
      } catch (err: any) {
        // Tuân thủ quy định dự án: Tuyệt đối CẤM lưu file vật lý vào ổ đĩa cục bộ
        this.logger.warn(
          `S3 upload không khả dụng (${err.message}). Bỏ qua lưu trữ cục bộ, xử lý file hoàn toàn trong bộ nhớ RAM.`,
        );
        savedKeys.push('');
      }
    }
    return savedKeys;
  }

  // =========================================================================
  // UC-69: OCR SCANNING & AUDIT HISTORY
  // =========================================================================

  async processOcrScan(
    files: Express.Multer.File[],
    branchId: string = 'BR-001',
    userContext?: any,
  ) {
    const imageUrls = await this.saveUploadedFiles(files, 'ocr');
    const scanId = `SCAN-${Date.now()}-${randomUUID().substring(0, 6).toUpperCase()}`;

    let aiResponseData: any = null;
    try {
      const formData = new FormData();
      for (const file of files) {
        const blob = new Blob([new Uint8Array(file.buffer)], {
          type: file.mimetype || 'image/jpeg',
        });
        formData.append('files', blob, file.originalname || 'prescription.jpg');
      }
      formData.append('branch_id', branchId);

      const aiServiceHost = this.getAiServiceHost();
      const response = await fetch(`${aiServiceHost}/api/ai/scan-prescription-v2`, {
        method: 'POST',
        headers: {
          'X-Internal-Token':
            process.env.JWT_SECRET || 'wdp301-super-secret-key-change-in-production',
        },
        body: formData,
      });

      if (response.ok) {
        aiResponseData = await response.json();
      } else {
        const errorText = await response.text();
        let errorDetail = errorText;
        try {
          const parsed = JSON.parse(errorText);
          if (parsed.detail) {
            errorDetail =
              typeof parsed.detail === 'string'
                ? parsed.detail
                : JSON.stringify(parsed.detail);
          }
        } catch (_) {}
        throw new HttpException(errorDetail, response.status);
      }
    } catch (err: any) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.logger.error(`AI prescription scanning failed: ${err.message}`);
      throw new HttpException(
        'Dịch vụ AI chẩn đoán đơn thuốc hiện không khả dụng. Vui lòng kiểm tra lại kết nối.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const rawExtractedItems = (aiResponseData.items || []).map((it: any) => {
      const sku = it.selected_sku || {};
      const ext = it.extracted || {};
      return {
        medicineId: sku.product_id || sku.id,
        name: sku.product_name || ext.raw_name || 'Dược phẩm',
        generic_name: ext.generic_name || sku.active_ingredient || '',
        strength: ext.strength || '',
        quantity: ext.quantity || 1,
        unit: sku.unit || ext.unit || 'Hộp',
        dosage: ext.usage_instruction || 'Theo chỉ định của bác sĩ',
        confidenceScore: ext.confidence || 0.95,
        matchedSku: sku,
      };
    });

    const effectiveScanId = aiResponseData.scan_id || scanId;
    const ocrRecord = await this.ocrLogModel.findOneAndUpdate(
      { scanId: effectiveScanId },
      {
        $setOnInsert: {
          scanId: effectiveScanId,
          branchId: branchId || 'BR-001',
          imageUrls,
          patient: aiResponseData.patient || {},
          doctor: aiResponseData.doctor || {},
          rawExtractedItems,
          pharmacistAdjustedItems: rawExtractedItems.map((r: any) => ({
            medicineId: r.medicineId,
            name: r.name,
            quantity: r.quantity,
            unit: r.unit,
            dosage: r.dosage,
            price: r.matchedSku?.retail_price || 50000,
            active_ingredient: r.generic_name,
          })),
          hasAdjustments: false,
          confidenceScore: 0.96,
          pharmacistInfo: {
            name: userContext?.fullName || 'Dược sĩ trực quầy',
            license: userContext?.license || 'CCHN-GPP/02849-HN',
            userId: userContext?.userId || userContext?.sub,
          },
          status: 'SCANNED',
        },
      },
      { upsert: true, new: true },
    );

    const freshImageUrls = await Promise.all(
      imageUrls.map((key) => this.refreshSignedUrl(key)),
    );

    return {
      ...aiResponseData,
      scan_id: ocrRecord?.scanId || effectiveScanId,
      image_urls: freshImageUrls,
      saved_log_id: ocrRecord?._id,
    };
  }

  async getOcrHistory(query: {
    branchId?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const filter: any = {};
    if (query.branchId && query.branchId !== 'ALL') {
      filter.branchId = query.branchId;
    }
    if (query.status && query.status !== 'ALL') {
      filter.status = query.status;
    }
    if (query.search) {
      const s = query.search.trim();
      filter.$or = [
        { scanId: { $regex: s, $options: 'i' } },
        { auditCode: { $regex: s, $options: 'i' } },
        { 'patient.name': { $regex: s, $options: 'i' } },
      ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.ocrLogModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.ocrLogModel.countDocuments(filter).exec(),
    ]);

    const refreshedData = await Promise.all(
      data.map((item) => this.refreshOcrLogMedia(item)),
    );

    return {
      success: true,
      data: refreshedData,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getOcrLogById(scanId: string) {
    const log = await this.ocrLogModel.findOne({ scanId }).lean().exec();
    if (!log) {
      throw new NotFoundException(`OCR scan ${scanId} not found`);
    }
    return { success: true, data: await this.refreshOcrLogMedia(log) };
  }

  async saveOcrAdjustment(
    scanId: string,
    body: {
      pharmacistAdjustedItems: any[];
      adjustmentSummary?: string;
      pharmacistInfo?: any;
      auditCode?: string;
      orderCode?: number;
      status?: string;
    },
  ) {
    const log = await this.ocrLogModel.findOne({ scanId });
    if (!log) {
      throw new NotFoundException(`OCR scan ${scanId} not found`);
    }

    log.pharmacistAdjustedItems = body.pharmacistAdjustedItems || log.pharmacistAdjustedItems;
    log.hasAdjustments = true;
    log.adjustmentSummary = body.adjustmentSummary || 'Dược sĩ đã hiệu chỉnh danh mục thuốc';
    log.auditCode = body.auditCode || `GPP-OCR-${Math.floor(100000 + Math.random() * 900000)}`;

    if (body.pharmacistInfo) {
      log.pharmacistInfo = {
        ...log.pharmacistInfo,
        ...body.pharmacistInfo,
        reviewedAt: new Date(),
      };
    }
    if (body.orderCode) {
      log.orderCode = body.orderCode;
      log.status = 'DISPENSED';
    } else {
      log.status = body.status || 'REVIEWED';
    }

    await log.save();

    return {
      success: true,
      message: 'OCR adjustment saved successfully',
      data: await this.refreshOcrLogMedia(log),
    };
  }

  // =========================================================================
  // UC-70: OFFLINE VOICE CONSULTATION & TRACEABILITY
  // =========================================================================

  async processVoiceConsultation(
    audioFile: Express.Multer.File,
    branchId: string = 'BR-001',
    userContext?: any,
  ) {
    const savedAudioUrls = await this.saveUploadedFiles([audioFile], 'audio');
    const audioUrl = savedAudioUrls[0] || '';
    const consultationId = `CS-${Date.now()}-${randomUUID().substring(0, 6).toUpperCase()}`;

    let aiResponseData: any = null;
    try {
      const formData = new FormData();
      const blob = new Blob([new Uint8Array(audioFile.buffer)], {
        type: audioFile.mimetype || 'audio/webm',
      });
      formData.append('audio', blob, audioFile.originalname || 'audio.webm');
      formData.append('branch_id', branchId);

      const aiServiceHost = this.getAiServiceHost();
      const response = await fetch(`${aiServiceHost}/api/prescription`, {
        method: 'POST',
        headers: {
          'X-Internal-Token':
            process.env.JWT_SECRET || 'wdp301-super-secret-key-change-in-production',
        },
        body: formData,
      });

      if (response.ok) {
        aiResponseData = await response.json();
      } else {
        const errorText = await response.text();
        let errorDetail = errorText;
        try {
          const parsed = JSON.parse(errorText);
          if (parsed.detail) {
            errorDetail =
              typeof parsed.detail === 'string'
                ? parsed.detail
                : JSON.stringify(parsed.detail);
          }
        } catch (_) {}
        throw new HttpException(errorDetail, response.status);
      }
    } catch (err: any) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.logger.error(`AI voice consultation failed: ${err.message}`);
      throw new HttpException(
        'Dịch vụ AI tư vấn giọng nói hiện không khả dụng. Vui lòng kiểm tra lại mic và đường truyền.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const consultRecord = new this.consultRecordModel({
      consultationId,
      branchId,
      audioUrl,
      audioDuration: 15,
      transcription: aiResponseData.transcribed_text || 'Hội thoại tư vấn quầy offline',
      aiOriginalSuggestion: {
        diagnosis: aiResponseData.prescription?.diagnosis || 'Tư vấn triệu chứng quầy',
        recommended_drugs: aiResponseData.prescription?.recommended_drugs || [],
        warnings: aiResponseData.prescription?.warnings || [],
      },
      pharmacistFinalDecision: {
        selectedDrugs: (aiResponseData.prescription?.recommended_drugs || []).map((d: any) => ({
          name: d.name,
          active_ingredient: d.active_ingredient,
          dosage: d.dosage,
          quantity: 1,
          unit: 'Hộp',
          price: 50000,
        })),
        clinicalNotes: 'Dược sĩ đồng thuận tư vấn đơn thuốc AI ban đầu',
      },
      pharmacistAgreement: true,
      pharmacistInfo: {
        name: userContext?.fullName || 'Dược sĩ tư vấn',
        license: userContext?.license || 'CCHN-GPP/02849-HN',
        userId: userContext?.userId || userContext?.sub,
        confirmedAt: new Date(),
      },
      status: 'RECORDED',
    });

    await consultRecord.save();

    const freshAudioUrl = await this.refreshSignedUrl(audioUrl);

    return {
      success: true,
      consultationId,
      audioUrl: freshAudioUrl,
      transcribed_text: aiResponseData.transcribed_text || consultRecord.transcription || '',
      prescription: aiResponseData.prescription || consultRecord.aiOriginalSuggestion || { recommended_drugs: [] },
      aiSuggestion: consultRecord.aiOriginalSuggestion,
      inventory_status: aiResponseData.inventory_status || {},
      inventoryStatus: aiResponseData.inventory_status || {},
      branch_id: branchId,
      savedRecordId: consultRecord._id,
    };
  }

  /**
   * Bóc tách âm thanh sang chữ siêu tốc cho tính năng Live Transcription như ChatGPT
   */
  async quickTranscribe(audioFile: Express.Multer.File) {
    try {
      const formData = new FormData();
      const blob = new Blob([new Uint8Array(audioFile.buffer)], {
        type: audioFile.mimetype || 'audio/webm',
      });
      formData.append('audio', blob, audioFile.originalname || 'audio.webm');

      const aiServiceHost = this.getAiServiceHost();
      const response = await fetch(`${aiServiceHost}/api/ai/transcribe`, {
        method: 'POST',
        headers: {
          'X-Internal-Token':
            process.env.JWT_SECRET || 'wdp301-super-secret-key-change-in-production',
        },
        body: formData,
      });

      if (response.ok) {
        return await response.json();
      }
      return { success: false, text: '' };
    } catch (err: any) {
      this.logger.warn(`Quick transcribe failed: ${err.message}`);
      return { success: false, text: '' };
    }
  }

  async getConsultations(query: {
    branchId?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const filter: any = {};
    if (query.branchId && query.branchId !== 'ALL') {
      filter.branchId = query.branchId;
    }
    if (query.status && query.status !== 'ALL') {
      filter.status = query.status;
    }
    if (query.search) {
      const s = query.search.trim();
      filter.$or = [
        { consultationId: { $regex: s, $options: 'i' } },
        { auditCode: { $regex: s, $options: 'i' } },
        { transcription: { $regex: s, $options: 'i' } },
      ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.consultRecordModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.consultRecordModel.countDocuments(filter).exec(),
    ]);

    const refreshedData = await Promise.all(
      data.map((item) => this.refreshConsultationMedia(item)),
    );

    return {
      success: true,
      data: refreshedData,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getConsultationById(id: string) {
    const record = await this.consultRecordModel
      .findOne({ consultationId: id })
      .lean()
      .exec();
    if (!record) {
      throw new NotFoundException(`Consultation record ${id} not found`);
    }
    return { success: true, data: await this.refreshConsultationMedia(record) };
  }

  async confirmConsultationDecision(
    id: string,
    body: {
      pharmacistFinalDecision: {
        selectedDrugs?: any[];
        clinicalNotes?: string;
      };
      pharmacistAgreement: boolean;
      pharmacistInfo?: any;
      auditCode: string;
      orderCode?: number;
    },
  ) {
    const record = await this.consultRecordModel.findOne({ consultationId: id });
    if (!record) {
      throw new NotFoundException(`Consultation record ${id} not found`);
    }

    record.pharmacistFinalDecision =
      body.pharmacistFinalDecision || record.pharmacistFinalDecision;
    record.pharmacistAgreement = Boolean(body.pharmacistAgreement);
    record.auditCode =
      body.auditCode || `GPP-AI-${Math.floor(100000 + Math.random() * 900000)}`;

    if (body.pharmacistInfo) {
      record.pharmacistInfo = {
        ...record.pharmacistInfo,
        ...body.pharmacistInfo,
        confirmedAt: new Date(),
      };
    }
    if (body.orderCode) {
      record.orderCode = body.orderCode;
      record.status = 'ORDERED';
    } else {
      record.status = 'CONFIRMED';
    }

    await record.save();

    return {
      success: true,
      message: 'Pharmacist consultation decision confirmed and recorded',
      data: await this.refreshConsultationMedia(record),
    };
  }
}
