import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { MedicineService } from '../../../apps/inventory-service/src/medicine/medicine.service';

/**
 * Helper tạo query chain giống Mongoose Query (.select/.sort/.limit/.lean/.exec)
 */
function createChain(result: any) {
  return {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
}

describe('MedicineService.getBatchStatsForBranches - Branch Alerts', () => {
  let loggerErrorSpy: jest.SpyInstance;

  beforeAll(() => {
    loggerErrorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => {
    loggerErrorSpy?.mockRestore();
  });

  function buildMedicineService(opts: {
    stockAgg?: any[];
    medStockAgg?: any[];
    expiringBatches?: any[];
    medicines?: any[];
    shouldThrow?: boolean;
  }) {
    let aggCall = 0;
    const batchModel: any = {
      aggregate: jest.fn().mockImplementation(() => ({
        exec: opts.shouldThrow
          ? jest.fn().mockRejectedValue(new Error('DB connection lost'))
          : jest.fn().mockImplementation(() => {
              aggCall += 1;
              return Promise.resolve(aggCall === 1 ? (opts.stockAgg ?? []) : (opts.medStockAgg ?? []));
            }),
      })),
      find: jest.fn().mockReturnValue(createChain(opts.expiringBatches ?? [])),
    };

    const medicineModel: any = {
      find: jest.fn().mockReturnValue(createChain(opts.medicines ?? [])),
    };

    const emptyModel: any = {};
    return new MedicineService(
      medicineModel,
      batchModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel
    );
  }

  // =========================================================================
  // 1. [Normal Values] - Luồng nghiệp vụ chuẩn
  // =========================================================================
  describe('[Normal Values]', () => {
    it('nên trả về đầy đủ totalStock, expiringCount, lowStockCount và alerts (low_stock + expiring)', async () => {
      const med1Id = new Types.ObjectId().toString();
      const med2Id = new Types.ObjectId().toString();

      const service = buildMedicineService({
        stockAgg: [{ _id: 'BR-001', totalStock: 120, expiringCount: 1 }],
        medStockAgg: [
          { _id: { branchId: 'BR-001', medicineId: med1Id }, currentStock: 12 },
          { _id: { branchId: 'BR-001', medicineId: med2Id }, currentStock: 108 },
        ],
        expiringBatches: [
          {
            _id: new Types.ObjectId().toString(),
            branchId: 'BR-001',
            medicineId: med2Id,
            batchNo: 'LOT-2026',
            expDate: new Date('2026-12-25T00:00:00Z'),
          },
        ],
        medicines: [
          { _id: med1Id, name: 'Efferalgan 500mg', safetyStock: 30 },
          { _id: med2Id, name: 'Vitamin C 1000mg', safetyStock: 50 },
        ],
      });

      const res = await service.getBatchStatsForBranches(['BR-001']);
      expect(res['BR-001'].totalStock).toBe(120);
      expect(res['BR-001'].expiringCount).toBe(1);
      expect(res['BR-001'].lowStockCount).toBe(1);
      expect(res['BR-001'].alerts).toHaveLength(2);

      const lowAlert = res['BR-001'].alerts.find((a) => a.type === 'low_stock');
      const expAlert = res['BR-001'].alerts.find((a) => a.type === 'expiring');

      expect(lowAlert).toMatchObject({
        type: 'low_stock',
        item: 'Efferalgan 500mg',
        current: 12,
        min: 30,
      });
      expect(expAlert).toMatchObject({
        type: 'expiring',
        item: 'Vitamin C 1000mg (Lô LOT-2026)',
      });
    });
  });

  // =========================================================================
  // 2. [Boundary Values] - Giá trị biên & giới hạn Kafka payload
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('nên trả về object rỗng khi danh sách branchCodes rỗng', async () => {
      const service = buildMedicineService({});
      const res = await service.getBatchStatsForBranches([]);
      expect(res).toEqual({});
    });

    it('nên giới hạn tối đa 10 low_stock và 10 expiring alerts cho mỗi chi nhánh để chống tràn tải Kafka', async () => {
      const medIds = Array.from({ length: 15 }, () => new Types.ObjectId().toString());
      const medStockAgg = medIds.map((id) => ({
        _id: { branchId: 'BR-001', medicineId: id },
        currentStock: 1,
      }));
      const expiringBatches = medIds.map((id, i) => ({
        _id: new Types.ObjectId().toString(),
        branchId: 'BR-001',
        medicineId: id,
        batchNo: `LOT-${i}`,
        expDate: new Date('2026-12-20T00:00:00Z'),
      }));
      const medicines = medIds.map((id, i) => ({
        _id: id,
        name: `Thuốc ${i + 1}`,
        safetyStock: 50,
      }));

      const service = buildMedicineService({
        stockAgg: [{ _id: 'BR-001', totalStock: 15, expiringCount: 15 }],
        medStockAgg,
        expiringBatches,
        medicines,
      });

      const res = await service.getBatchStatsForBranches(['BR-001']);
      expect(res['BR-001'].lowStockCount).toBe(15);
      expect(res['BR-001'].alerts.filter((a) => a.type === 'low_stock')).toHaveLength(10);
      expect(res['BR-001'].alerts.filter((a) => a.type === 'expiring')).toHaveLength(10);
      expect(res['BR-001'].alerts).toHaveLength(20);
    });
  });

  // =========================================================================
  // 3. [Abnormal Values] - Dữ liệu dị thường & Lỗi DB
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('nên trả về thống kê mặc định an toàn khi truy vấn MongoDB gặp lỗi', async () => {
      const service = buildMedicineService({ shouldThrow: true });
      const res = await service.getBatchStatsForBranches(['BR-001']);
      expect(res['BR-001']).toEqual({
        totalStock: 0,
        expiringCount: 0,
        lowStockCount: 0,
        alerts: [],
      });
    });
  });
});
