// purchase-location-sync.spec.ts - Kiểm thử luồng tự động gán vị trí kho (MAIN đã quy hoạch / RESERVE cho thuốc mới)
// Tuân thủ 100% Test-Coupled Mandate: phân chia đầy đủ 3 nhóm [Normal Values], [Boundary Values], [Abnormal Values]
// Chú thích mã nguồn: Tiếng Việt 100% theo quy chuẩn dự án WDP301/SEP490

import { RpcException } from '@nestjs/microservices';
import { PurchaseService } from '../../../apps/inventory-service/src/purchase/purchase.service';

describe('PurchaseService - Tự Động Phân Bổ Vị Trí Kho (MAIN Quy Hoạch & RESERVE Trống)', () => {
  // Helper tạo mock Mongoose Query hỗ trợ .session().select().limit().lean().exec()
  const mockQuery = (result: any) => {
    const q: any = {
      session: jest.fn(() => q),
      select: jest.fn(() => q),
      limit: jest.fn(() => q),
      lean: jest.fn(() => q),
      exec: jest.fn().mockResolvedValue(result),
    };
    return q;
  };

  const buildService = (deps: {
    medicine?: any;
    plannedLoc?: any;
    ownerLoc?: any;
    otherBatch?: any;
    reserveBatches?: any[];
    oldMainCount?: number;
  }) => {
    const svc = Object.create(PurchaseService.prototype);
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    (svc as any).medicineModel = {
      findById: jest.fn().mockReturnValue(mockQuery(deps.medicine ?? { _id: 'med-1', name: 'Thuốc A', unit: 'Hộp', category: 'Kháng sinh' })),
    };
    (svc as any).locationModel = {
      findOne: jest.fn().mockImplementation((filter: any) => {
        if (filter && 'medicineId' in filter) {
          return mockQuery(deps.plannedLoc ?? null);
        }
        return mockQuery(deps.ownerLoc ?? null);
      }),
    };
    (svc as any).batchModel = {
      find: jest.fn().mockReturnValue(mockQuery(deps.reserveBatches ?? [])),
      findOne: jest.fn().mockReturnValue(mockQuery(deps.otherBatch ?? null)),
      countDocuments: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(deps.oldMainCount ?? 0),
      }),
    };
    return svc;
  };

  // =========================================================================
  // 1. [Normal Values]: Luồng nghiệp vụ chuẩn, thành công
  // =========================================================================
  describe('[Normal Values] - Phân bổ đúng ô MAIN riêng hoặc ô trống RESERVE cho thuốc mới', () => {
    it('N1: Khi thuốc đã có ô quy hoạch MAIN và không truyền location -> trả đúng ô MAIN quy hoạch', async () => {
      const svc = buildService({
        plannedLoc: {
          medicineId: '6a21ae443f850e1d8be5e8fc',
          zone: 'B',
          rack: 'B2',
          shelf: 2,
          bin: 4,
        },
      });

      const resolved = await (svc as any).resolvePutawayLocationAndSync('6a21ae443f850e1d8be5e8fc', null, null);

      expect(resolved).toEqual({
        zone: 'B',
        rack: 'B2',
        shelf: 2,
        bin: 4,
        slotType: 'MAIN',
      });
    });

    it('N2: Khi thuốc chưa có vị trí quy hoạch và không truyền location -> tự xếp vào ô trống Kệ Dự Trữ RESERVE (không gán bừa A-A1-T1-B1)', async () => {
      const svc = buildService({
        plannedLoc: null,
        reserveBatches: [],
      });

      const resolved = await (svc as any).resolvePutawayLocationAndSync('med-unmapped-01', null, null);

      expect(resolved).toEqual({
        zone: 'RESERVE',
        rack: 'RES4',
        shelf: 1,
        bin: 1,
        slotType: 'RESERVE',
      });
      expect(resolved.zone).not.toBe('A');
    });
  });

  // =========================================================================
  // 2. [Boundary Values]: Giá trị biên trên Kệ Dự Trữ và chọn tay ô RESERVE
  // =========================================================================
  describe('[Boundary Values] - Chọn ô trống tiếp theo khi RES4-T1-B1 đã có lô & biên 0/160 ô', () => {
    it('B1: Khi ô RES4-T1-B1 đã chứa hàng -> thuốc mới chưa có vị trí tự chọn ô trống tiếp theo RES4-T1-B2', async () => {
      const svc = buildService({
        plannedLoc: null,
        reserveBatches: [
          { location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1 } },
        ],
      });

      const resolved = await (svc as any).resolvePutawayLocationAndSync('med-unmapped-02', null, null);

      expect(resolved).toEqual({
        zone: 'RESERVE',
        rack: 'RES4',
        shelf: 1,
        bin: 2,
        slotType: 'RESERVE',
      });
    });

    it('B2: Khi truyền trực tiếp tọa độ Kệ Dự Trữ RESERVE -> giữ nguyên tọa độ RESERVE mà không chặn sở hữu MAIN', async () => {
      const svc = buildService({
        ownerLoc: { medicineId: 'other-med', medicineName: 'Thuốc Khác' },
      });

      const resolved = await (svc as any).resolvePutawayLocationAndSync(
        'med-unmapped-03',
        { zone: 'RESERVE', rack: 'RES2', shelf: 3, bin: 5, slotType: 'RESERVE' },
        null,
      );

      expect(resolved).toEqual({
        zone: 'RESERVE',
        rack: 'RES2',
        shelf: 3,
        bin: 5,
        slotType: 'RESERVE',
      });
    });
  });

  // =========================================================================
  // 3. [Abnormal Values]: Chặn đè ô A-A1-T1-B1 hoặc ô MAIN của thuốc khác
  // =========================================================================
  describe('[Abnormal Values] - Chặn xung đột ô MAIN với thuốc khác (HTTP 409)', () => {
    it('A1: Truyền tọa độ MAIN A-A1-T1-B1 đã quy hoạch cho thuốc khác -> ném RpcException 409', async () => {
      const svc = buildService({
        plannedLoc: null,
        ownerLoc: {
          medicineId: 'other-med-id',
          medicineName: 'Paracetamol 500mg',
        },
      });

      await expect(
        (svc as any).resolvePutawayLocationAndSync(
          'new-med-id',
          { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          null,
        ),
      ).rejects.toThrow(RpcException);

      try {
        await (svc as any).resolvePutawayLocationAndSync(
          'new-med-id',
          { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          null,
        );
      } catch (err: any) {
        expect(err.getError()).toMatchObject({ statusCode: 409 });
      }
    });

    it('A2: Truyền tọa độ MAIN đang có lô tồn thực tế của thuốc khác dù chưa có record MedicineLocation -> ném RpcException 409', async () => {
      const svc = buildService({
        plannedLoc: null,
        ownerLoc: null,
        otherBatch: { _id: 'batch-other', medicineId: 'other-med-id', stock: 30 },
      });

      try {
        await (svc as any).resolvePutawayLocationAndSync(
          'new-med-id',
          { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          null,
        );
        fail('Phải ném lỗi 409 khi ô MAIN đích đang có tồn kho của thuốc khác');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 409 });
      }
    });

    it('A3: Thuốc vẫn còn tồn tại ô MAIN cũ nhưng cố truyền ô MAIN mới -> ném RpcException 409', async () => {
      const svc = buildService({
        plannedLoc: { medicineId: 'med-1', zone: 'A', rack: 'A2', shelf: 1, bin: 3 },
        oldMainCount: 15,
      });

      try {
        await (svc as any).resolvePutawayLocationAndSync(
          'med-1',
          { zone: 'C', rack: 'C1', shelf: 1, bin: 1, slotType: 'MAIN' },
          null,
        );
        fail('Phải ném lỗi 409 khi thuốc vẫn còn tồn ở ô MAIN cũ');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 409 });
      }
    });
  });
});
