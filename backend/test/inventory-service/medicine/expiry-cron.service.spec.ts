jest.mock(
  'node-cron',
  () => ({ schedule: jest.fn(() => ({ stop: jest.fn() })) }),
  { virtual: true },
);

import { ExpiryCronService, RED_ALERT_DAYS, YELLOW_ALERT_DAYS } from '../../../apps/inventory-service/src/medicine/expiry-cron.service';

describe('ExpiryCronService (Cronjob Quét & Tự Động Khóa Lô Thuốc Hết Hạn)', () => {
  const createMockModel = (opts?: {
    expiredSamples?: any[];
    redSamples?: any[];
    yellowSamples?: any[];
    yellowCount?: number;
    expiredModified?: number;
    redModified?: number;
  }) => {
    let findCall = 0;
    const sampleBuckets = [
      opts?.expiredSamples || [],
      opts?.redSamples || [],
      opts?.yellowSamples || [],
    ];
    let updateCall = 0;
    const modifiedBuckets = [opts?.expiredModified ?? 0, opts?.redModified ?? 0];

    return {
      find: jest.fn(() => {
        const rows = sampleBuckets[findCall++] || [];
        return {
          select: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue(rows),
        };
      }),
      countDocuments: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue(opts?.yellowCount ?? 0),
      })),
      updateMany: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue({ modifiedCount: modifiedBuckets[updateCall++] ?? 0 }),
      })),
    };
  };

  describe('[Normal Values] Luồng quét & khóa lô hết hạn chuẩn hằng ngày', () => {
    it('TC-EXP-NORM-01: khóa EXPIRED, khóa Đỏ(<3T) QUARANTINED, đếm Vàng(<6T) và phát cảnh báo Kafka', async () => {
      const centralModel = createMockModel({
        expiredSamples: [{ batchNo: 'LOT-EXP-01', branchId: 'CENTRAL_WH' }],
        redSamples: [{ batchNo: 'LOT-RED-01', branchId: 'CENTRAL_WH' }],
        yellowSamples: [{ batchNo: 'LOT-YEL-01', branchId: 'CENTRAL_WH' }],
        yellowCount: 3,
        expiredModified: 1,
        redModified: 2,
      });
      const branchModel = createMockModel({
        expiredSamples: [{ batchNo: 'LOT-BR-EXP', branchId: 'BR-001' }],
        redSamples: [{ batchNo: 'LOT-BR-RED', branchId: 'BR-002' }],
        yellowSamples: [],
        yellowCount: 1,
        expiredModified: 1,
        redModified: 1,
      });
      const kafkaClient = { emit: jest.fn() };
      const service = new ExpiryCronService(
        centralModel as any,
        branchModel as any,
        kafkaClient as any,
      );

      const now = new Date('2026-12-28T00:00:00.000Z');
      const res = await service.runExpiryScan({ now });

      expect(res.expiredCount).toBe(2);
      expect(res.redLockedCount).toBe(3);
      expect(res.yellowAlertCount).toBe(4);
      expect(res.affectedBranchIds).toEqual(expect.arrayContaining(['CENTRAL_WH', 'BR-001', 'BR-002']));
      // Xác minh dữ liệu cô lập theo từng chi nhánh (chống rò rỉ batchNo chéo chi nhánh)
      expect(res.byBranch['BR-001'].sampleExpiredBatches).toEqual(['LOT-BR-EXP']);
      expect(res.byBranch['BR-001'].sampleRedBatches).toEqual([]);
      expect(res.byBranch['BR-002'].sampleRedBatches).toEqual(['LOT-BR-RED']);
      expect(res.byBranch['CENTRAL_WH'].sampleExpiredBatches).toEqual(['LOT-EXP-01']);
      expect(centralModel.updateMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ status: 'ACTIVE', $or: [{ stock: { $gt: 0 } }, { openedStock: { $gt: 0 } }] }),
        { $set: { status: 'EXPIRED' } },
      );
      expect(centralModel.updateMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ status: 'ACTIVE', $or: [{ stock: { $gt: 0 } }, { openedStock: { $gt: 0 } }] }),
        { $set: { status: 'QUARANTINED' } },
      );
      expect(kafkaClient.emit).toHaveBeenCalledWith('notification.expiry_scan_alert', res);
      expect(kafkaClient.emit).toHaveBeenCalledWith(
        'broadcast.inventory_updated',
        expect.objectContaining({ source: 'EXPIRY_CRON', expiredCount: 2, redLockedCount: 3 }),
      );
    });
  });

  describe('[Boundary Values] Giá trị biên ngày 90/180 và tắt lockNearExpiry', () => {
    it('TC-EXP-BOUND-01: khi lockNearExpiry=false chỉ khóa EXPIRED, không chuyển lô <3T sang QUARANTINED', async () => {
      const centralModel = createMockModel({ expiredModified: 1, yellowCount: 2 });
      const branchModel = createMockModel({ expiredModified: 0, yellowCount: 0 });
      const kafkaClient = { emit: jest.fn() };
      const service = new ExpiryCronService(
        centralModel as any,
        branchModel as any,
        kafkaClient as any,
      );

      const res = await service.runExpiryScan({
        now: new Date('2026-12-28T00:00:00.000Z'),
        lockNearExpiry: false,
        branchId: 'BR-001',
      });

      expect(res.expiredCount).toBe(1);
      expect(res.redLockedCount).toBe(0);
      expect(res.branchFilter).toBe('BR-001');
      expect(centralModel.updateMany).toHaveBeenCalledTimes(1);
      expect(branchModel.updateMany).toHaveBeenCalledTimes(1);
    });

    it('TC-EXP-BOUND-02: không phát Kafka khi toàn bộ kho an toàn (0 hết hạn, 0 đỏ, 0 vàng)', async () => {
      const centralModel = createMockModel({ expiredModified: 0, redModified: 0, yellowCount: 0 });
      const branchModel = createMockModel({ expiredModified: 0, redModified: 0, yellowCount: 0 });
      const kafkaClient = { emit: jest.fn() };
      const service = new ExpiryCronService(
        centralModel as any,
        branchModel as any,
        kafkaClient as any,
      );

      const res = await service.runExpiryScan();
      expect(res.expiredCount).toBe(0);
      expect(res.redLockedCount).toBe(0);
      expect(res.yellowAlertCount).toBe(0);
      expect(kafkaClient.emit).not.toHaveBeenCalled();
      expect(RED_ALERT_DAYS).toBe(90);
      expect(YELLOW_ALERT_DAYS).toBe(180);
    });
  });

  describe('[Abnormal Values] Xử lý lỗi DB và tham số thời gian sai', () => {
    it('TC-EXP-ABN-01: ném lỗi rõ ràng khi MongoDB updateMany thất bại', async () => {
      const centralModel = createMockModel();
      centralModel.updateMany.mockReturnValue({
        exec: jest.fn().mockRejectedValue(new Error('MongoDB connection lost')),
      });
      const branchModel = createMockModel();
      const service = new ExpiryCronService(centralModel as any, branchModel as any);

      await expect(service.runExpiryScan()).rejects.toThrow('MongoDB connection lost');
    });

    it('TC-EXP-ABN-02: tự fallback sang thời gian hiện tại nếu truyền Invalid Date', async () => {
      const centralModel = createMockModel();
      const branchModel = createMockModel();
      const service = new ExpiryCronService(centralModel as any, branchModel as any);

      const res = await service.runExpiryScan({ now: new Date('invalid-date') });
      expect(Number.isNaN(Date.parse(res.scannedAt))).toBe(false);
    });

    it('TC-EXP-ABN-03: bỏ qua lượt quét chồng khi khóa nội bộ đang bận và bắt lỗi trong cron callback', async () => {
      const centralModel = createMockModel();
      const branchModel = createMockModel();
      let releaseFirst!: () => void;
      const blockingPromise = new Promise<any[]>((resolve) => {
        releaseFirst = () => resolve([]);
      });
      centralModel.find.mockImplementationOnce(() => ({
        select: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn(() => blockingPromise),
      }));

      const service = new ExpiryCronService(centralModel as any, branchModel as any);
      const firstRun = service.runExpiryScan();
      const secondRun = await service.runExpiryScan();
      expect(secondRun.skipped).toBe(true);
      expect(secondRun.skipReason).toBe('IN_PROCESS_LOCK_BUSY');

      releaseFirst();
      await firstRun;

      // Xác minh callback cron.schedule có .catch() không gây unhandledRejection
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const cron = require('node-cron');
      cron.schedule.mockClear();
      jest.spyOn(service, 'runExpiryScan').mockRejectedValueOnce(new Error('DB crash'));
      service.onModuleInit();
      const scheduledCallback = cron.schedule.mock.calls[0][1];
      expect(() => scheduledCallback()).not.toThrow();
      await new Promise((r) => setImmediate(r));
    });

    it('TC-EXP-ABN-04: cron định kỳ trên production fail-closed khi thiếu Redis distributed lock', async () => {
      const origEnv = process.env.NODE_ENV;
      const origRedis = process.env.REDIS_HOST;
      process.env.NODE_ENV = 'production';
      delete process.env.REDIS_HOST;

      const centralModel = createMockModel();
      const branchModel = createMockModel();
      const service = new ExpiryCronService(centralModel as any, branchModel as any);
      const res = await service.runExpiryScan({ isScheduled: true });

      expect(res.skipped).toBe(true);
      expect(res.skipReason).toBe('DISTRIBUTED_LOCK_UNAVAILABLE');
      expect(centralModel.updateMany).not.toHaveBeenCalled();

      process.env.NODE_ENV = origEnv;
      if (origRedis) process.env.REDIS_HOST = origRedis;
    });

    it('TC-EXP-BOUND-03: ưu tiên $group aggregation đếm chính xác vượt trần 50 mẫu và cho phép BR-001/BR-002 chạy song song', async () => {
      let aggCall = 0;
      const centralModel: any = createMockModel();
      const branchModel: any = createMockModel();
      branchModel.aggregate = jest.fn(() => {
        const res = aggCall === 0 ? [{ branchId: 'BR-099', count: 120, samples: ['LOT-99'] }] : [];
        aggCall += 1;
        return { exec: jest.fn().mockResolvedValue(res) };
      });
      centralModel.aggregate = jest.fn(() => ({ exec: jest.fn().mockResolvedValue([]) }));

      const service = new ExpiryCronService(centralModel as any, branchModel as any);
      const res = await service.runExpiryScan();
      expect(res.byBranch['BR-099'].expiredCount).toBe(120);
      expect(res.byBranch['BR-099'].sampleExpiredBatches).toEqual(['LOT-99']);
    });
  });
});
