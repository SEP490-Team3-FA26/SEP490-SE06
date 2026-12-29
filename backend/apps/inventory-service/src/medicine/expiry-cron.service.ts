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
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { MedicineBatch } from './schemas/medicine-batch.schema';
import { BranchInventory } from './schemas/branch-inventory.schema';

// Hằng số ngưỡng ngày cảnh báo theo đặc tả Report 3 SRS (Mục 3.1.4 #1)
export const RED_ALERT_DAYS = 90; // < 3 tháng: tự động khóa (QUARANTINED) và chặn bán POS
export const YELLOW_ALERT_DAYS = 180; // < 6 tháng: cảnh báo vàng đề xuất giảm giá / đẩy bán
const MAX_SAMPLE_CODES = 50; // Trần danh sách mã lô phát qua Kafka chống vượt ngưỡng 1MB
const EXPIRY_CRON_LOCK_KEY_PREFIX = 'expiry:cron:lock:';
const EXPIRY_CRON_LOCK_TTL_MS = 10 * 60 * 1000; // 10 phút
const BRANCH_ID_ROOM_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const RELEASE_LOCK_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export interface ExpiryScanOptions {
  now?: Date;
  lockNearExpiry?: boolean;
  branchId?: string;
  isScheduled?: boolean;
}

export interface BranchExpiryAlert {
  expiredCount: number;
  redLockedCount: number;
  yellowAlertCount: number;
  sampleExpiredBatches: string[];
  sampleRedBatches: string[];
  sampleYellowBatches: string[];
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
  byBranch: Record<string, BranchExpiryAlert>;
  skipped?: boolean;
  skipReason?: string;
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
  // Theo dõi các scope đang chạy song song (global vs branchId cụ thể) để tránh xung đột chéo
  private readonly activeScanScopes = new Set<string>();
  private redisClient: Redis | null = null;

  constructor(
    @InjectModel(MedicineBatch.name)
    private readonly batchModel: Model<MedicineBatch>,
    @InjectModel(BranchInventory.name)
    private readonly branchInventoryModel: Model<BranchInventory>,
    @Optional()
    @Inject('EXPIRY_KAFKA_CLIENT')
    private readonly kafkaClient?: ClientKafka,
  ) {}

  private getRedisClient(): Redis | null {
    if (!process.env.REDIS_HOST) return null;
    if (!this.redisClient) {
      this.redisClient = new Redis({
        host: process.env.REDIS_HOST,
        port: Number(process.env.REDIS_PORT || 6379),
        password: process.env.REDIS_PASSWORD || undefined,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      });
      this.redisClient.on('error', (err) => {
        this.logger.warn(`[ExpiryCron] Lỗi kết nối Redis lock: ${err?.message}`);
      });
    }
    return this.redisClient;
  }

  private async acquireDistributedLock(
    lockKey: string,
    lockToken: string,
  ): Promise<'acquired' | 'busy' | 'unavailable'> {
    const redis = this.getRedisClient();
    if (!redis) return 'unavailable';
    try {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      const res = await redis.set(
        lockKey,
        lockToken,
        'PX',
        EXPIRY_CRON_LOCK_TTL_MS,
        'NX',
      );
      return res === 'OK' ? 'acquired' : 'busy';
    } catch (err: any) {
      this.logger.warn(
        `[ExpiryCron] Không thể chiếm khóa Redis distributed lock (${err?.message}).`,
      );
      return 'unavailable';
    }
  }

  private async releaseDistributedLock(lockKey: string, lockToken: string): Promise<void> {
    if (!this.redisClient) return;
    try {
      await this.redisClient.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken);
    } catch (err: any) {
      this.logger.warn(`[ExpiryCron] Không thể giải phóng Redis lock: ${err?.message}`);
    }
  }

  onModuleInit(): void {
    // Chạy lúc 00:00 mỗi ngày theo múi giờ Việt Nam (GMT+7); bắt lỗi tránh unhandled rejection làm crash service
    this.cronTask = cron.schedule(
      '0 0 * * *',
      () => {
        void this.runExpiryScan({ isScheduled: true }).catch((err: any) => {
          this.logger.error(
            `[ExpiryCron] Lỗi chưa được bắt trong lượt quét tự động: ${err?.message || err}`,
          );
        });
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
    if (this.redisClient) {
      this.redisClient.disconnect();
      this.redisClient = null;
    }
  }

  /**
   * Thực thi 1 lượt quét hạn dùng trên cả Kho tổng (MedicineBatch) và các Chi nhánh (BranchInventory).
   * Có khóa nội bộ tiến trình + Redis distributed lock để an toàn khi chạy đa replica.
   */
  async runExpiryScan(options: ExpiryScanOptions = {}): Promise<ExpiryScanResult> {
    const now = options.now instanceof Date && !Number.isNaN(options.now.getTime())
      ? options.now
      : new Date();
    const lockNearExpiry = options.lockNearExpiry !== false;
    const branchId = typeof options.branchId === 'string' && options.branchId.trim()
      ? options.branchId.trim()
      : undefined;

    const buildSkipped = (reason: string): ExpiryScanResult => ({
      scannedAt: now.toISOString(),
      lockNearExpiry,
      branchFilter: branchId || null,
      expiredCount: 0,
      redLockedCount: 0,
      yellowAlertCount: 0,
      centralExpiredCount: 0,
      branchExpiredCount: 0,
      centralRedLockedCount: 0,
      branchRedLockedCount: 0,
      affectedBranchIds: [],
      sampleExpiredBatches: [],
      sampleRedBatches: [],
      sampleYellowBatches: [],
      byBranch: {},
      skipped: true,
      skipReason: reason,
    });

    const lockScope = branchId && BRANCH_ID_ROOM_REGEX.test(branchId) ? branchId : 'global';
    // Chặn chạy chồng: global xung đột mọi branch; branch chỉ xung đột với chính nó hoặc global
    const hasConflict =
      this.activeScanScopes.has(lockScope) ||
      this.activeScanScopes.has('global') ||
      (lockScope === 'global' && this.activeScanScopes.size > 0);
    if (hasConflict) {
      this.logger.warn(`[ExpiryCron] Bỏ qua lượt quét ${lockScope} vì scope xung đột đang chạy.`);
      return buildSkipped('IN_PROCESS_LOCK_BUSY');
    }

    // Chiếm khóa nội bộ đồng bộ TRƯỚC khi await Redis để chặn race condition giữa 2 lời gọi song song
    this.activeScanScopes.add(lockScope);
    const lockKey = `${EXPIRY_CRON_LOCK_KEY_PREFIX}${lockScope}`;
    const lockToken = randomUUID();
    let lockState: 'acquired' | 'busy' | 'unavailable' = 'unavailable';
    try {
      // Nếu quét branch đơn lẻ khi replica khác đang giữ khóa global thì bỏ qua để tránh ghi đè
      const redis = this.getRedisClient();
      if (lockScope !== 'global' && redis) {
        try {
          if (redis.status === 'wait') await redis.connect();
          const globalHeld = await redis.exists(`${EXPIRY_CRON_LOCK_KEY_PREFIX}global`);
          if (globalHeld === 1) {
            this.logger.warn(`[ExpiryCron] Bỏ qua quét ${lockScope} vì replica khác đang chạy cron global.`);
            return buildSkipped('DISTRIBUTED_LOCK_BUSY');
          }
        } catch {}
      }
      lockState = await this.acquireDistributedLock(lockKey, lockToken);
      if (lockState === 'busy') {
        this.logger.warn(`[ExpiryCron] Bỏ qua lượt quét vì replica khác đang giữ khóa ${lockKey}.`);
        return buildSkipped('DISTRIBUTED_LOCK_BUSY');
      }
      // Fail-closed cho cron định kỳ trên production khi Redis distributed lock không khả dụng
      if (
        options.isScheduled &&
        process.env.NODE_ENV === 'production' &&
        lockState === 'unavailable'
      ) {
        this.logger.error(
          '[ExpiryCron] Bỏ qua cron định kỳ trên production vì không thể kết nối Redis distributed lock (Fail-Closed).',
        );
        return buildSkipped('DISTRIBUTED_LOCK_UNAVAILABLE');
      }

      const redCutoff = new Date(now.getTime() + RED_ALERT_DAYS * 24 * 60 * 60 * 1000);
      const yellowCutoff = new Date(now.getTime() + YELLOW_ALERT_DAYS * 24 * 60 * 60 * 1000);

      // Tính cả lô đã mở nắp (openedStock > 0) khi stock === 0 để không bỏ sót thuốc lẻ hết hạn
      const baseFilter: Record<string, any> = {
        status: 'ACTIVE',
        $or: [{ stock: { $gt: 0 } }, { openedStock: { $gt: 0 } }],
        ...(branchId ? { branchId } : {}),
      };

      // 1. Truy vấn các lô thuộc diện xử lý (chỉ lấy trường cần thiết + giới hạn trần .lean())
      const expiredFilter = { ...baseFilter, expDate: { $lte: now } };
      const redFilter = { ...baseFilter, expDate: { $gt: now, $lte: redCutoff } };
      const yellowFilter = { ...baseFilter, expDate: { $gt: redCutoff, $lte: yellowCutoff } };

      const getDistinctBranches = async (model: Model<any>, filter: Record<string, any>): Promise<string[]> => {
        if (typeof model.distinct !== 'function') return [];
        const res = await model.distinct('branchId', filter).exec();
        return Array.isArray(res) ? res.map((b) => String(b || '').trim()).filter(Boolean) : [];
      };

      const [
        centralExpiredSamples,
        branchExpiredSamples,
        centralRedSamples,
        branchRedSamples,
        centralYellowSamples,
        branchYellowSamples,
        centralYellowCount,
        branchYellowCount,
        centralExpBranches,
        branchExpBranches,
        centralRedBranches,
        branchRedBranches,
        centralYellowBranches,
        branchYellowBranches,
      ] = await Promise.all([
        this.batchModel.find(expiredFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.branchInventoryModel.find(expiredFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.batchModel.find(redFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.branchInventoryModel.find(redFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.batchModel.find(yellowFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.branchInventoryModel.find(yellowFilter).select('batchNo branchId').limit(MAX_SAMPLE_CODES).lean().exec(),
        this.batchModel.countDocuments(yellowFilter).exec(),
        this.branchInventoryModel.countDocuments(yellowFilter).exec(),
        getDistinctBranches(this.batchModel, expiredFilter),
        getDistinctBranches(this.branchInventoryModel, expiredFilter),
        lockNearExpiry ? getDistinctBranches(this.batchModel, redFilter) : Promise.resolve([]),
        lockNearExpiry ? getDistinctBranches(this.branchInventoryModel, redFilter) : Promise.resolve([]),
        getDistinctBranches(this.batchModel, yellowFilter),
        getDistinctBranches(this.branchInventoryModel, yellowFilter),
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

      // Gom riêng mã lô & số lượng theo TỪNG branchId (tách riêng CENTRAL_WH) để chống rò rỉ chéo chi nhánh
      const byBranch: Record<string, BranchExpiryAlert> = {};
      const ensureBucket = (rawBranch: string): BranchExpiryAlert => {
        const key = String(rawBranch || 'CENTRAL_WH').trim() || 'CENTRAL_WH';
        if (!byBranch[key]) {
          byBranch[key] = {
            expiredCount: 0,
            redLockedCount: 0,
            yellowAlertCount: 0,
            sampleExpiredBatches: [],
            sampleRedBatches: [],
            sampleYellowBatches: [],
          };
        }
        return byBranch[key];
      };
      const pushUniqueSample = (arr: string[], batchNo: any) => {
        const code = String(batchNo || '').trim();
        if (code && arr.length < MAX_SAMPLE_CODES && !arr.includes(code)) {
          arr.push(code);
        }
      };

      const affectedBranchSet = new Set<string>([
        ...centralExpBranches,
        ...branchExpBranches,
        ...centralRedBranches,
        ...branchRedBranches,
        ...centralYellowBranches,
        ...branchYellowBranches,
      ]);

      // Ưu tiên $group aggregation theo branchId để số đếm chính xác tuyệt đối (không bị cắt ở 50 bản ghi mẫu)
      const aggregateByBranch = async (
        model: Model<any>,
        filter: Record<string, any>,
      ): Promise<Array<{ branchId: string; count: number; samples: string[] }> | null> => {
        if (typeof model.aggregate !== 'function') return null;
        const rows = await model
          .aggregate([
            { $match: filter },
            {
              $group: {
                _id: { $ifNull: ['$branchId', 'CENTRAL_WH'] },
                count: { $sum: 1 },
                samples: { $push: '$batchNo' },
              },
            },
            {
              $project: {
                _id: 0,
                branchId: '$_id',
                count: 1,
                samples: { $slice: ['$samples', MAX_SAMPLE_CODES] },
              },
            },
          ])
          .exec();
        return Array.isArray(rows) ? rows : [];
      };

      const [centralExpAgg, branchExpAgg, centralRedAgg, branchRedAgg, centralYelAgg, branchYelAgg] =
        await Promise.all([
          aggregateByBranch(this.batchModel, expiredFilter),
          aggregateByBranch(this.branchInventoryModel, expiredFilter),
          lockNearExpiry ? aggregateByBranch(this.batchModel, redFilter) : Promise.resolve([]),
          lockNearExpiry ? aggregateByBranch(this.branchInventoryModel, redFilter) : Promise.resolve([]),
          aggregateByBranch(this.batchModel, yellowFilter),
          aggregateByBranch(this.branchInventoryModel, yellowFilter),
        ]);

      const mergeAgg = (
        rowsList: Array<{ branchId: string; count: number; samples: string[] }>,
        field: 'expiredCount' | 'redLockedCount' | 'yellowAlertCount',
        sampleField: 'sampleExpiredBatches' | 'sampleRedBatches' | 'sampleYellowBatches',
      ) => {
        for (const r of rowsList) {
          const bId = String(r?.branchId || 'CENTRAL_WH').trim() || 'CENTRAL_WH';
          affectedBranchSet.add(bId);
          const bucket = ensureBucket(bId);
          bucket[field] += Number(r?.count || 0);
          for (const code of Array.isArray(r?.samples) ? r.samples : []) {
            pushUniqueSample(bucket[sampleField], code);
          }
        }
      };

      if (centralExpAgg !== null && branchExpAgg !== null) {
        mergeAgg([...centralExpAgg, ...branchExpAgg], 'expiredCount', 'sampleExpiredBatches');
      } else {
        for (const row of [...(centralExpiredSamples as any[]), ...(branchExpiredSamples as any[])]) {
          const bId = String(row?.branchId || 'CENTRAL_WH').trim() || 'CENTRAL_WH';
          affectedBranchSet.add(bId);
          const bucket = ensureBucket(bId);
          bucket.expiredCount += 1;
          pushUniqueSample(bucket.sampleExpiredBatches, row?.batchNo);
        }
      }

      if (lockNearExpiry) {
        if (centralRedAgg !== null && branchRedAgg !== null) {
          mergeAgg([...centralRedAgg, ...branchRedAgg], 'redLockedCount', 'sampleRedBatches');
        } else {
          for (const row of [...(centralRedSamples as any[]), ...(branchRedSamples as any[])]) {
            const bId = String(row?.branchId || 'CENTRAL_WH').trim() || 'CENTRAL_WH';
            affectedBranchSet.add(bId);
            const bucket = ensureBucket(bId);
            bucket.redLockedCount += 1;
            pushUniqueSample(bucket.sampleRedBatches, row?.batchNo);
          }
        }
      }

      if (centralYelAgg !== null && branchYelAgg !== null) {
        mergeAgg([...centralYelAgg, ...branchYelAgg], 'yellowAlertCount', 'sampleYellowBatches');
      } else {
        for (const row of [...(centralYellowSamples as any[]), ...(branchYellowSamples as any[])]) {
          const bId = String(row?.branchId || 'CENTRAL_WH').trim() || 'CENTRAL_WH';
          affectedBranchSet.add(bId);
          const bucket = ensureBucket(bId);
          bucket.yellowAlertCount += 1;
          pushUniqueSample(bucket.sampleYellowBatches, row?.batchNo);
        }
      }
      // Đảm bảo mọi chi nhánh từ distinct() đều có mặt dù vượt quá 50 bản ghi mẫu
      for (const bId of affectedBranchSet) {
        if (BRANCH_ID_ROOM_REGEX.test(bId)) {
          ensureBucket(bId);
        }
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
        affectedBranchIds: Array.from(affectedBranchSet).filter((b) => BRANCH_ID_ROOM_REGEX.test(b)),
        sampleExpiredBatches: collectCodes(centralExpiredSamples as any[], branchExpiredSamples as any[]),
        sampleRedBatches: collectCodes(centralRedSamples as any[], branchRedSamples as any[]),
        sampleYellowBatches: collectCodes(centralYellowSamples as any[], branchYellowSamples as any[]),
        byBranch,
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
          affectedBranchIds: result.affectedBranchIds,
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
    } finally {
      this.activeScanScopes.delete(lockScope);
      if (lockState === 'acquired') {
        await this.releaseDistributedLock(lockKey, lockToken);
      }
    }
  }
}
