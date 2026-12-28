import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientKafka } from '@nestjs/microservices';
import { Model } from 'mongoose';
import * as cron from 'node-cron';
import { MedicineBatch } from './schemas/medicine-batch.schema';
import { BranchInventory } from './schemas/branch-inventory.schema';

// Hằng số ngưỡng ngày cảnh báo theo đặc tả Report 3 SRS (Mục 3.1.4 #1)
export const RED_ALERT_DAYS = 90; // < 3 tháng: tự động khóa (QUARANTINED) và chặn bán POS
export const YELLOW_ALERT_DAYS = 180; // < 6 tháng: cảnh báo vàng đề xuất giảm giá / đẩy bán
const MAX_SAMPLE_CODES = 50; // Trần danh sách mã lô phát qua Kafka chống vượt ngưỡng 1MB

export interface ExpiryScanOptions {
  now?: Date;
  lockNearExpiry?: boolean;
  branchId?: string;
}

export interface ExpiryScanResult {
  scannedAt: string;
  lockNearExpiry: boolean;
  branchFilter: string | null;
  expiredCount: number;
  redLockedCount: number;
  yellowAlertCount: number;
  centralExpiredCount: number;
  branchExpiredCount: number;
  centralRedLockedCount: number;
  branchRedLockedCount: number;
  affectedBranchIds: string[];
  sampleExpiredBatches: string[];
  sampleRedBatches: string[];
  sampleYellowBatches: string[];
}

/**
 * Cronjob định kỳ hằng ngày (00:00 giờ Việt Nam) tự động quét hạn dùng toàn chuỗi:
 * - Đã hết hạn (expDate <= hôm nay): tự động chuyển status -> EXPIRED (chặn xuất/bán tuyệt đối).
 * - Cảnh báo Đỏ (< 3 tháng): tự động khóa status -> QUARANTINED (chặn bán POS, chờ xử lý).
 * - Cảnh báo Vàng (< 6 tháng): giữ ACTIVE, tổng hợp gửi cảnh báo đẩy khuyến mãi/giảm giá.
 *
 * Chú thích mã nguồn bằng Tiếng Việt theo quy chuẩn dự án WDP301/SEP490.
 */
@Injectable()
export class ExpiryCronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExpiryCronService.name);
  private cronTask: cron.ScheduledTask | null = null;

  constructor(
    @InjectModel(MedicineBatch.name)
    private readonly batchModel: Model<MedicineBatch>,
    @InjectModel(BranchInventory.name)
    private readonly branchInventoryModel: Model<BranchInventory>,
    @Optional()
    @Inject('EXPIRY_KAFKA_CLIENT')
    private readonly kafkaClient?: ClientKafka,
  ) {}

  onModuleInit(): void {
    // Chạy lúc 00:00 mỗi ngày theo múi giờ Việt Nam (GMT+7)
    this.cronTask = cron.schedule(
      '0 0 * * *',
      () => {
        void this.runExpiryScan();
      },
      { timezone: 'Asia/Ho_Chi_Minh' },
    );
    this.logger.log(
      '⏰ [ExpiryCron] Đã kích hoạt lịch quét & tự động khóa lô thuốc hết hạn hằng ngày (00:00 GMT+7).',
    );
  }

  onModuleDestroy(): void {
    if (this.cronTask) {
      this.cronTask.stop();
      this.cronTask = null;
    }
  }

  /**
   * Thực thi 1 lượt quét hạn dùng trên cả Kho tổng (MedicineBatch) và các Chi nhánh (BranchInventory).
   * Có thể gọi tự động qua cronjob hoặc kích hoạt thủ công qua API Gateway để demo / kiểm tra đột xuất.
   */
  async runExpiryScan(options: ExpiryScanOptions = {}): Promise<ExpiryScanResult> {
    const now = options.now instanceof Date && !Number.isNaN(options.now.getTime())
      ? options.now
      : new Date();
    const lockNearExpiry = options.lockNearExpiry !== false;
    const branchId = typeof options.branchId === 'string' && options.branchId.trim()
      ? options.branchId.trim()
      : undefined;

    const redCutoff = new Date(now.getTime() + RED_ALERT_DAYS * 24 * 60 * 60 * 1000);
    const yellowCutoff = new Date(now.getTime() + YELLOW_ALERT_DAYS * 24 * 60 * 60 * 1000);

    const baseFilter: Record<string, any> = {
      status: 'ACTIVE',
      stock: { $gt: 0 },
      ...(branchId ? { branchId } : {}),
    };

    try {
      // 1. Truy vấn các lô thuộc diện xử lý (chỉ lấy trường cần thiết + giới hạn trần .lean())
      const expiredFilter = { ...baseFilter, expDate: { $lte: now } };
      const redFilter = { ...baseFilter, expDate: { $gt: now, $lte: redCutoff } };
      const yellowFilter = { ...baseFilter, expDate: { $gt: redCutoff, $lte: yellowCutoff } };

      const [
        centralExpiredSamples,
        branchExpiredSamples,
        centralRedSamples,
        branchRedSamples,
        centralYellowSamples,
        branchYellowSamples,
        centralYellowCount,
        branchYellowCount,
      ] = await Promise.all([
        this.batchModel.find(expiredFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.branchInventoryModel.find(expiredFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.batchModel.find(redFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.branchInventoryModel.find(redFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.batchModel.find(yellowFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.branchInventoryModel.find(yellowFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.batchModel.countDocuments(yellowFilter).exec(),
        this.branchInventoryModel.countDocuments(yellowFilter).exec(),
      ]);

      // 2. Tự động khóa các lô ĐÃ HẾT HẠN (ACTIVE -> EXPIRED)
      const [centralExpiredRes, branchExpiredRes] = await Promise.all([
        this.batchModel.updateMany(expiredFilter, { $set: { status: 'EXPIRED' } }).exec(),
        this.branchInventoryModel.updateMany(expiredFilter, { $set: { status: 'EXPIRED' } }).exec(),
      ]);

      // 3. Tự động khóa các lô CẢNH BÁO ĐỎ < 3 tháng (ACTIVE -> QUARANTINED) nếu bật lockNearExpiry
      let centralRedLockedCount = 0;
      let branchRedLockedCount = 0;
      if (lockNearExpiry) {
        const [centralRedRes, branchRedRes] = await Promise.all([
          this.batchModel.updateMany(redFilter, { $set: { status: 'QUARANTINED' } }).exec(),
          this.branchInventoryModel.updateMany(redFilter, { $set: { status: 'QUARANTINED' } }).exec(),
        ]);
        centralRedLockedCount = Number(centralRedRes?.modifiedCount || 0);
        branchRedLockedCount = Number(branchRedRes?.modifiedCount || 0);
      }

      const centralExpiredCount = Number(centralExpiredRes?.modifiedCount || 0);
      const branchExpiredCount = Number(branchExpiredRes?.modifiedCount || 0);
      const expiredCount = centralExpiredCount + branchExpiredCount;
      const redLockedCount = centralRedLockedCount + branchRedLockedCount;
      const yellowAlertCount = Number(centralYellowCount || 0) + Number(branchYellowCount || 0);

      const affectedBranchSet = new Set<string>();
      for (const row of [
        ...centralExpiredSamples,
        ...branchExpiredSamples,
        ...(lockNearExpiry ? centralRedSamples : []),
        ...(lockNearExpiry ? branchRedSamples : []),
        ...centralYellowSamples,
        ...branchYellowSamples,
      ] as any[]) {
        if (row?.branchId) affectedBranchSet.add(String(row.branchId));
      }

      const collectCodes = (rowsA: any[], rowsB: any[]) =>
        Array.from(
          new Set(
            [...rowsA, ...rowsB]
              .map((r) => String(r?.batchNo || '').trim())
              .filter(Boolean),
          ),
        ).slice(0, MAX_SAMPLE_CODES);

      const result: ExpiryScanResult = {
        scannedAt: now.toISOString(),
        lockNearExpiry,
        branchFilter: branchId || null,
        expiredCount,
        redLockedCount,
        yellowAlertCount,
        centralExpiredCount,
        branchExpiredCount,
        centralRedLockedCount,
        branchRedLockedCount,
        affectedBranchIds: Array.from(affectedBranchSet),
        sampleExpiredBatches: collectCodes(centralExpiredSamples as any[], branchExpiredSamples as any[]),
        sampleRedBatches: collectCodes(centralRedSamples as any[], branchRedSamples as any[]),
        sampleYellowBatches: collectCodes(centralYellowSamples as any[], branchYellowSamples as any[]),
      };

      // 4. Phát cảnh báo nội bộ qua Kafka (chỉ khi có phát sinh lô hết hạn / cận hạn)
      if (this.kafkaClient && (expiredCount > 0 || redLockedCount > 0 || yellowAlertCount > 0)) {
        this.kafkaClient.emit('notification.expiry_scan_alert', result);
      }
      if (this.kafkaClient && (expiredCount > 0 || redLockedCount > 0)) {
        this.kafkaClient.emit('broadcast.inventory_updated', {
          source: 'EXPIRY_CRON',
          expiredCount,
          redLockedCount,
          scannedAt: result.scannedAt,
        });
      }

      this.logger.log(
        `✅ [ExpiryCron] Hoàn tất quét hạn dùng: khóa EXPIRED=${expiredCount}, khóa Đỏ(<3T) QUARANTINED=${redLockedCount}, cảnh báo Vàng(<6T)=${yellowAlertCount}`,
      );
      return result;
    } catch (error: any) {
      this.logger.error(`[ExpiryCron] Lỗi quét hạn dùng tự động: ${error?.message}`);
      throw error;
    }
  }
}
