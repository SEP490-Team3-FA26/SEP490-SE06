import { Logger } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { BranchService } from '../../apps/user-service/src/branch.service';

/**
 * Helper tạo query chain giống Mongoose Query (.sort/.lean/.exec) phục vụ Unit Test
 */
function createChain(result: any) {
  return {
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
}

describe('BranchService - Real-time Alerts & Stats Mapping', () => {
  let loggerWarnSpy: jest.SpyInstance;

  beforeAll(() => {
    loggerWarnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    loggerWarnSpy?.mockRestore();
  });

  function buildService(opts: {
    branches?: any[];
    employeeCounts?: any[];
    kafkaStats?: any;
    kafkaShouldFail?: boolean;
    foundBranchDoc?: any;
  }) {
    const branchModel: any = {
      find: jest.fn().mockReturnValue(createChain(opts.branches ?? [])),
      findOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(opts.foundBranchDoc ?? null),
      }),
    };

    const userModel: any = {
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(opts.employeeCounts ?? []),
      }),
    };

    const inventoryClient: any = {
      send: jest.fn().mockImplementation(() =>
        opts.kafkaShouldFail
          ? throwError(() => new Error('Kafka timeout'))
          : of(opts.kafkaStats ?? {})
      ),
    };

    return new BranchService(branchModel, userModel, undefined, inventoryClient);
  }

  // =========================================================================
  // 1. [Normal Values] - Luồng nghiệp vụ chuẩn
  // =========================================================================
  describe('[Normal Values]', () => {
    it('nên map đúng alerts (low_stock & expiring) và stats từ inventory-service cho từng chi nhánh', async () => {
      const mockAlerts = [
        { id: 1, type: 'low_stock', item: 'Paracetamol 500mg', current: 10, min: 50, time: '20:00 05/12/2026' },
        { id: 2, type: 'expiring', item: 'Amoxicillin (Lô LOT-01)', expiryDate: '20/12/2026', time: '20:00 05/12/2026' },
      ];

      const service = buildService({
        branches: [
          {
            _id: '65f1a2b3c4d5e6f7a8b9c0d1',
            branchCode: 'BR-001',
            name: 'Chi nhánh Hải Châu',
            stats: { employees: 0, totalStock: 0, lowStock: 0, expiring: 0 },
            alerts: [],
          },
        ],
        employeeCounts: [{ _id: 'BR-001', count: 5 }],
        kafkaStats: {
          'BR-001': {
            totalStock: 1200,
            expiringCount: 1,
            lowStockCount: 1,
            alerts: mockAlerts,
          },
        },
      });

      const res = await service.findAll();
      expect(res).toHaveLength(1);
      expect(res[0].stats).toEqual({
        employees: 5,
        totalStock: 1200,
        lowStock: 1,
        expiring: 1,
      });
      expect(res[0].alerts).toEqual(mockAlerts);
    });

    it('handleLowStockAlert nên tìm chi nhánh theo branchCode và lưu cảnh báo mới vào đầu mảng', async () => {
      const saveMock = jest.fn().mockResolvedValue(true);
      const branchDoc = {
        _id: '65f1a2b3c4d5e6f7a8b9c0d1',
        branchCode: 'BR-001',
        alerts: [],
        stats: { employees: 2, totalStock: 100, lowStock: 0, expiring: 0 },
        save: saveMock,
      };

      const service = buildService({ foundBranchDoc: branchDoc });
      await service.handleLowStockAlert({
        branchId: 'BR-001',
        medicineId: 'med-1',
        medicineName: 'Panadol Extra',
        currentStock: 5,
        minStock: 20,
        timestamp: new Date().toISOString(),
      });

      expect(branchDoc.alerts).toHaveLength(1);
      expect(branchDoc.alerts[0]).toMatchObject({
        type: 'low_stock',
        item: 'Panadol Extra',
        current: 5,
        min: 20,
      });
      expect(branchDoc.stats.lowStock).toBe(1);
      expect(saveMock).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 2. [Boundary Values] - Giá trị biên
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('nên trả về mảng rỗng ngay khi không có chi nhánh nào trong DB', async () => {
      const service = buildService({ branches: [] });
      const res = await service.findAll();
      expect(res).toEqual([]);
    });

    it('nên giữ tối đa 50 alerts khi nhận nhiều cảnh báo liên tiếp trong handleLowStockAlert', async () => {
      const existingAlerts = Array.from({ length: 50 }, (_, idx) => ({
        id: idx + 1,
        type: 'low_stock',
        item: `Thuốc ${idx + 1}`,
        current: 1,
        min: 10,
        time: 'Trước đó',
      }));
      const branchDoc = {
        _id: '65f1a2b3c4d5e6f7a8b9c0d1',
        branchCode: 'BR-001',
        alerts: existingAlerts,
        stats: { employees: 1, totalStock: 50, lowStock: 50, expiring: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      const service = buildService({ foundBranchDoc: branchDoc });
      await service.handleLowStockAlert({
        branchId: '65f1a2b3c4d5e6f7a8b9c0d1',
        medicineId: 'med-51',
        medicineName: 'Thuốc Mới Nhất',
        currentStock: 0,
        minStock: 10,
        timestamp: new Date().toISOString(),
      });

      expect(branchDoc.alerts).toHaveLength(50);
      expect(branchDoc.alerts[0].item).toBe('Thuốc Mới Nhất');
    });
  });

  // =========================================================================
  // 3. [Abnormal Values] - Dữ liệu dị thường & Lỗi RPC
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('nên fallback về alerts lưu trong DB khi Kafka RPC inventory-service bị lỗi', async () => {
      const dbAlerts = [{ id: 99, type: 'low_stock', item: 'Alert cũ từ DB', current: 2, min: 10, time: 'Cũ' }];
      const service = buildService({
        branches: [
          {
            _id: '65f1a2b3c4d5e6f7a8b9c0d1',
            branchCode: 'BR-002',
            name: 'Chi nhánh Sơn Trà',
            stats: { employees: 0, totalStock: 0, lowStock: 1, expiring: 0 },
            alerts: dbAlerts,
          },
        ],
        kafkaShouldFail: true,
      });

      const res = await service.findAll();
      expect(res).toHaveLength(1);
      expect(res[0].alerts).toEqual(dbAlerts);
      expect(res[0].stats.lowStock).toBe(1);
    });

    it('handleLowStockAlert không được throw lỗi khi không tìm thấy chi nhánh', async () => {
      const service = buildService({ foundBranchDoc: null });
      await expect(
        service.handleLowStockAlert({
          branchId: 'INVALID_BRANCH',
          medicineId: 'med-1',
          medicineName: 'Thuốc X',
          currentStock: 1,
          minStock: 10,
          timestamp: new Date().toISOString(),
        })
      ).resolves.toBeUndefined();
    });
  });
});
