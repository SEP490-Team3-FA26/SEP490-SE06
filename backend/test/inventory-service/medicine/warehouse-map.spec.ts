import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { MedicineService } from '../../../apps/inventory-service/src/medicine/medicine.service';
import {
  DEFAULT_BIN_CAPACITY,
  LOW_STOCK_RATIO,
  findAvailableBinOrReserve,
  pickLeastLoadedReserveSlot,
  resolveCategoryZone,
  syncBinLocationsStatus,
} from '../../../apps/inventory-service/src/medicine/warehouse-location.helper';

/**
 * Helper tạo query chain giống Mongoose Query (.select/.lean/.session/.exec) phục vụ Unit Test
 */
function createChain(result: any) {
  const chain: any = {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    session: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
  return chain;
}

describe('Warehouse Location Helper & MedicineService Map APIs', () => {
  let loggerErrorSpy: jest.SpyInstance;

  // Tắt log ERROR đỏ của NestJS Logger khi chạy các test case cố tình truyền dữ liệu sai
  beforeAll(() => {
    loggerErrorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => {
    loggerErrorSpy?.mockRestore();
  });
  // =========================================================================
  // 1. NHÓM GIÁ TRỊ CHUẨN (Normal Values)
  // =========================================================================
  describe('[Normal Values] Chuẩn hóa Zone GSP, đồng bộ trạng thái thùng và sơ đồ kho', () => {
    it('resolveCategoryZone ánh xạ đúng nhóm dược lý về phân khu A..F', () => {
      // Kiểm tra ánh xạ chuẩn theo từng nhóm thuốc
      expect(resolveCategoryZone('Kháng sinh')).toBe('A');
      expect(resolveCategoryZone('Thuốc hạ sốt & Giảm đau')).toBe('B');
      expect(resolveCategoryZone('Tim mạch - Huyết áp')).toBe('C');
      expect(resolveCategoryZone('Thuốc tiêu hóa dạ dày')).toBe('D');
      expect(resolveCategoryZone('Vitamin & Thực phẩm chức năng')).toBe('E');
      expect(resolveCategoryZone('Dụng cụ & Vật tư y tế')).toBe('F');
    });

    it('syncBinLocationsStatus cập nhật OCCUPIED khi còn tồn kho và EMPTY khi hết tồn tại CENTRAL_WH', async () => {
      const updateOneExec = jest.fn().mockResolvedValue({ modifiedCount: 1 });
      const batchModel: any = {
        find: jest
          .fn()
          .mockReturnValueOnce(createChain([{ stock: 120 }]))
          .mockReturnValueOnce(createChain([])),
      };
      const locationModel: any = {
        updateOne: jest.fn().mockReturnValue({
          session: jest.fn().mockReturnThis(),
          exec: updateOneExec,
        }),
      };

      await syncBinLocationsStatus(batchModel, locationModel, [
        { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
        { zone: 'A', rack: 'A1', shelf: 1, bin: 2, slotType: 'MAIN' },
      ]);

      expect(locationModel.updateOne).toHaveBeenNthCalledWith(
        1,
        { zone: 'A', rack: 'A1', shelf: 1, bin: 1 },
        { $set: { binStatus: 'OCCUPIED' } },
      );
      expect(locationModel.updateOne).toHaveBeenNthCalledWith(
        2,
        { zone: 'A', rack: 'A1', shelf: 1, bin: 2 },
        { $set: { binStatus: 'EMPTY' } },
      );
    });

    it('getWarehouseMap tách đúng hàng MAIN và RESERVE, giữ nguyên QUARANTINED và trả alias Mobile', async () => {
      const medA = new Types.ObjectId().toString();
      const medRes = new Types.ObjectId().toString();
      const batchModel: any = {
        aggregate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([
            {
              zone: 'A',
              racks: [
                {
                  rack: 'A1',
                  shelves: [
                    {
                      shelf: 1,
                      totalStock: 100,
                      activeStock: 100,
                      expiredStock: 0,
                      nearExpiryStock: 0,
                      quarantinedStock: 0,
                      batchCount: 1,
                      expiredBatchCount: 0,
                      nearExpiryBatchCount: 0,
                      quarantinedBatchCount: 0,
                      lowStockBatchCount: 0,
                      medicineIds: [medA],
                    },
                  ],
                },
              ],
            },
            {
              zone: 'RESERVE',
              racks: [
                {
                  rack: 'RES4',
                  shelves: [
                    {
                      shelf: 1,
                      totalStock: 50,
                      activeStock: 0,
                      expiredStock: 0,
                      nearExpiryStock: 0,
                      quarantinedStock: 50,
                      batchCount: 1,
                      expiredBatchCount: 0,
                      nearExpiryBatchCount: 0,
                      quarantinedBatchCount: 1,
                      lowStockBatchCount: 0,
                      medicineIds: [medRes],
                    },
                  ],
                },
              ],
            },
          ]),
        }),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            { zone: 'A', rack: 'A1', shelf: 1, bin: 1, medicineId: medA, medicineCategory: 'Kháng sinh' },
            { zone: 'B', rack: 'B1', shelf: 1, bin: 1, medicineId: medRes, medicineCategory: 'Giảm đau' },
          ]),
        ),
      };
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            { _id: medA, category: 'Kháng sinh' },
            { _id: medRes, category: 'Giảm đau' },
          ]),
        ),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const res = await service.getWarehouseMap();
      // Đủ 6 khu A..F + 1 khu RESERVE
      expect(res.zones).toHaveLength(7);
      const zoneA = res.zones.find((z: any) => z.zone === 'A');
      const zoneRes = res.zones.find((z: any) => z.zone === 'RESERVE');

      // Kiểm tra dữ liệu Zone A và alias tương thích Mobile
      expect(zoneA?.zoneId).toBe('A');
      expect(zoneA?.racks?.[0]?.rackId).toBe('A1');
      expect(zoneA?.racks?.[0]?.shelves?.[0]?.totalStock).toBe(100);
      expect(zoneA?.racks?.[0]?.shelves?.[0]?.categories).toContain('Kháng sinh');

      // Kiểm tra trạng thái cách ly trên Khu Dự Trữ
      const res4 = zoneRes?.racks?.find((r: any) => r.rack === 'RES4');
      expect(res4?.shelves?.[0]?.status).toBe('QUARANTINED');
      expect(res4?.shelves?.[0]?.hasQuarantined).toBe(true);
    });

    it('getShelfDetail tách biệt nhiều thuốc cùng nằm trong một thùng Khu Dự Trữ (RESERVE)', async () => {
      const med1 = new Types.ObjectId();
      const med2 = new Types.ObjectId();
      const batchModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            {
              _id: new Types.ObjectId(),
              medicineId: med1,
              batchNo: 'LOT-RES-1',
              stock: 80,
              expDate: new Date('2028-05-01'),
              status: 'ACTIVE',
              location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' },
            },
            {
              _id: new Types.ObjectId(),
              medicineId: med2,
              batchNo: 'LOT-RES-2',
              stock: 60,
              expDate: new Date('2028-09-01'),
              status: 'QUARANTINED',
              location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' },
            },
          ]),
        ),
      };
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            { _id: med1, name: 'Thuốc Dự Trữ A', category: 'Kháng sinh', unit: 'Hộp', price: 10000 },
            { _id: med2, name: 'Thuốc Dự Trữ B', category: 'Giảm đau', unit: 'Vỉ', price: 5000 },
          ]),
        ),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        { find: jest.fn().mockReturnValue(createChain([])) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const items = await service.getShelfDetail('RESERVE', 'RES4', 1);
      // Phải tách thành 2 dòng độc lập dù cùng bin=1 tại RESERVE
      expect(items).toHaveLength(2);
      expect(items.map((x: any) => x.medicineName).sort()).toEqual(['Thuốc Dự Trữ A', 'Thuốc Dự Trữ B']);
      const quarantinedItem = items.find((x: any) => x.medicineName === 'Thuốc Dự Trữ B');
      expect(quarantinedItem?.status).toBe('QUARANTINED');
    });

    it('warehouseSearch cộng gộp cả tồn kho ở MAIN và RESERVE khi thuốc phân tán ở cả hai khu', async () => {
      const medId = new Types.ObjectId();
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([{ _id: medId, name: 'Paracetamol 500mg', sku: 'PARA-500', unit: 'Hộp', category: 'Giảm đau' }]),
        ),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([{ medicineId: medId, zone: 'B', rack: 'B1', shelf: 1, bin: 2 }]),
        ),
      };
      const batchModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            {
              medicineId: medId,
              stock: 50,
              expDate: new Date('2028-01-01'),
              location: { zone: 'B', rack: 'B1', shelf: 1, bin: 2, slotType: 'MAIN' },
            },
            {
              medicineId: medId,
              stock: 150,
              expDate: new Date('2028-02-01'),
              location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' },
            },
          ]),
        ),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const results = await service.warehouseSearch('Para');
      expect(results).toHaveLength(1);
      expect(results[0].stock).toBe(200);
      expect(results[0].mainStock).toBe(50);
      expect(results[0].reserveStock).toBe(150);
      expect(results[0].targetId).toBe('bin-B-B1-1-2');
    });
  });

  // =========================================================================
  // 2. NHÓM GIÁ TRỊ BIÊN (Boundary Values)
  // =========================================================================
  describe('[Boundary Values] Kịch bản kho đầy 960/960 ô và ngưỡng tồn kho thấp', () => {
    it('findAvailableBinOrReserve trả về ô ở RESERVE khi toàn bộ 960 ô MAIN đều đã có chủ', async () => {
      // Sinh toàn bộ 960 tọa độ MAIN A..F đều đã bị chiếm
      const planned960: any[] = [];
      for (const z of ['A', 'B', 'C', 'D', 'E', 'F']) {
        for (let r = 1; r <= 4; r++) {
          for (let s = 1; s <= 4; s++) {
            for (let b = 1; b <= 10; b++) {
              planned960.push({ zone: z, rack: `${z}${r}`, shelf: s, bin: b });
            }
          }
        }
      }

      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain(planned960)),
      };
      const batchModel: any = {
        find: jest
          .fn()
          .mockReturnValueOnce(createChain([]))
          .mockReturnValueOnce(
            createChain([{ location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1 } }]),
          ),
      };

      const slot = await findAvailableBinOrReserve(batchModel, locationModel, 'Kháng sinh');
      expect(slot.zone).toBe('RESERVE');
      expect(slot.slotType).toBe('RESERVE');
      // Vì RES4:1:1 đã có 1 lô, ô ít tải tiếp theo ở RES4 là RES4-T1-B2
      expect(slot.rack).toBe('RES4');
      expect(slot.bin).toBe(2);
    });

    it('pickLeastLoadedReserveSlot trả về RES4-T1-B1 khi Khu Dự Trữ hoàn toàn trống (0 lô)', async () => {
      const batchModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };
      const slot = await pickLeastLoadedReserveSlot(batchModel);
      expect(slot).toEqual({ zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' });
    });

    it('getShelfLayout áp dụng đúng ngưỡng LOW_STOCK_RATIO (20% sức chứa = 40 đơn vị)', async () => {
      const threshold = Math.round(DEFAULT_BIN_CAPACITY * LOW_STOCK_RATIO); // 40
      const batchModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            {
              medicineId: 'm1',
              stock: threshold - 1, // 39 -> LOW_STOCK
              expDate: new Date('2029-01-01'),
              status: 'ACTIVE',
              location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
            },
            {
              medicineId: 'm2',
              stock: threshold, // 40 -> NORMAL
              expDate: new Date('2029-01-01'),
              status: 'ACTIVE',
              location: { zone: 'A', rack: 'A1', shelf: 1, bin: 2, slotType: 'MAIN' },
            },
          ]),
        ),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const layout = await service.getShelfLayout({ zone: 'A', rack: 'A1' });
      const shelf1 = layout.find((s: any) => s.shelfNo === 1);
      expect(shelf1?.bins.find((b: any) => b.binNo === 1)?.status).toBe('LOW_STOCK');
      expect(shelf1?.bins.find((b: any) => b.binNo === 2)?.status).toBe('NORMAL');
    });
  });

  // =========================================================================
  // 3. NHÓM GIÁ TRỊ DỊ THƯỜNG (Abnormal Values)
  // =========================================================================
  describe('[Abnormal Values] Chặn gán sai vào RESERVE và chặn dời đè ô của thuốc khác', () => {
    it('assignMedicineLocation ném RpcException 400 nếu cố gán vị trí cố định vào RESERVE', async () => {
      const service = new MedicineService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.assignMedicineLocation({
          medicineId: new Types.ObjectId().toString(),
          zone: 'RESERVE',
          rack: 'RES1',
          shelf: 1,
          bin: 1,
        }),
      ).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 400 }),
      });
    });

    it('assignMedicineLocation ném RpcException 409 nếu ô đích đang chứa lô của thuốc khác', async () => {
      const medId = new Types.ObjectId().toString();
      const otherMedId = new Types.ObjectId().toString();

      const medicineModel: any = {
        findById: jest.fn().mockReturnValue(createChain({ _id: medId, name: 'Thuốc A', unit: 'Hộp' })),
      };
      const batchModel: any = {
        findOne: jest.fn().mockReturnValue(createChain({ _id: 'b1', medicineId: otherMedId, stock: 25 })),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.assignMedicineLocation({
          medicineId: medId,
          zone: 'A',
          rack: 'A1',
          shelf: 1,
          bin: 5,
        }),
      ).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 409 }),
      });
    });

    it('relocateBin từ chối dời vào ô đã quy hoạch cho thuốc khác trong MedicineLocation', async () => {
      const med1 = new Types.ObjectId().toString();
      const med2 = new Types.ObjectId().toString();

      const batchModel: any = {
        find: jest.fn().mockReturnValue(
          createChain([
            {
              _id: new Types.ObjectId(),
              medicineId: med1,
              batchNo: 'LOT-1',
              stock: 30,
              location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1 },
            },
          ]),
        ),
        findOne: jest.fn().mockReturnValue(createChain(null)),
      };
      const locationModel: any = {
        findOne: jest.fn().mockReturnValue(
          createChain({
            medicineId: med2,
            medicineName: 'Thuốc Đang Chiếm Ô B2',
            zone: 'B',
            rack: 'B1',
            shelf: 1,
            bin: 2,
          }),
        ),
      };

      const service = new MedicineService(
        {} as any,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.relocateBin({
          fromLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 1 },
          toLocation: { zone: 'B', rack: 'B1', shelf: 1, bin: 2 },
        }),
      ).rejects.toThrow(/đã được quy hoạch cố định/);
    });

    it('relocateBin chặn statusCode 409 khi chuyển từ RESERVE sang ô MAIN mới nhưng ô MAIN cũ vẫn còn hàng', async () => {
      const med1 = new Types.ObjectId().toString();

      const batchModel: any = {
        find: jest
          .fn()
          // sourceBatches ở RESERVE
          .mockReturnValueOnce(
            createChain([
              {
                _id: new Types.ObjectId(),
                medicineId: med1,
                batchNo: 'LOT-RES-1',
                stock: 50,
                location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1, slotType: 'RESERVE' },
              },
            ]),
          )
          // targetBatches ở C-C1-1-3 (trống)
          .mockReturnValueOnce(createChain([])),
        countDocuments: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(1), // Ô MAIN cũ A-A1-1-1 vẫn đang còn lô tồn kho
        }),
      };

      const locationModel: any = {
        findOne: jest
          .fn()
          // plannedSourceOwner: thuốc med1 đã có ô A-A1-1-1
          .mockReturnValueOnce(
            createChain({
              medicineId: med1,
              medicineName: 'Thuốc A1',
              zone: 'A',
              rack: 'A1',
              shelf: 1,
              bin: 1,
            }),
          )
          // plannedTargetOwner: ô C-C1-1-3 đang chưa quy hoạch
          .mockReturnValueOnce(createChain(null)),
      };

      const service = new MedicineService(
        {} as any,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.relocateBin({
          fromLocation: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1 },
          toLocation: { zone: 'C', rack: 'C1', shelf: 1, bin: 3 },
        }),
      ).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 409 }),
      });
    });

    it('getShelfLayout trả về status QUARANTINED khi ô chỉ chứa lô đang bị cách ly', async () => {
      const batchModel: any = {
        find: jest
          .fn()
          .mockReturnValueOnce(
            createChain([
              {
                medicineId: 'm-q',
                stock: 90,
                expDate: new Date('2029-01-01'),
                status: 'QUARANTINED',
                location: { zone: 'A', rack: 'A1', shelf: 2, bin: 3, slotType: 'MAIN' },
              },
            ]),
          )
          .mockReturnValueOnce(createChain([])),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(createChain([{ _id: 'm-q', name: 'Thuốc Cách Ly', unit: 'Hộp' }])),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const layout = await service.getShelfLayout({ zone: 'A', rack: 'A1' });
      const shelf2 = layout.find((s: any) => s.shelfNo === 2);
      const bin3 = shelf2?.bins.find((b: any) => b.binNo === 3);
      expect(bin3?.status).toBe('QUARANTINED');
      expect(bin3?.hasQuarantined).toBe(true);
      expect(bin3?.currentStock).toBe(0);
    });

    it('ATK-02: assignMedicineLocation ném RpcException 409 nếu ô MAIN cũ của thuốc vẫn còn tồn kho > 0', async () => {
      const medId = new Types.ObjectId().toString();
      const medicineModel: any = {
        findById: jest.fn().mockReturnValue(createChain({ _id: medId, name: 'Thuốc Tồn Kệ Cũ', unit: 'Hộp' })),
      };
      const batchModel: any = {
        findOne: jest.fn().mockReturnValue(createChain(null)),
        countDocuments: jest.fn().mockReturnValue({
          session: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue(2),
        }),
        find: jest.fn().mockReturnValue(createChain([])),
      };
      const locationModel: any = {
        findOne: jest.fn().mockReturnValue(
          createChain({
            medicineId: medId,
            zone: 'A',
            rack: 'A1',
            shelf: 1,
            bin: 1,
          }),
        ),
        findOneAndUpdate: jest.fn(),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.assignMedicineLocation({
          medicineId: medId,
          zone: 'B',
          rack: 'B1',
          shelf: 2,
          bin: 3,
        }),
      ).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 409 }),
      });
      expect(locationModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('ATK-05: getShelfLayout không để lô EXPIRED/QUARANTINED che lấp cảnh báo LOW_STOCK của lô khả dụng', async () => {
      const threshold = Math.round(DEFAULT_BIN_CAPACITY * LOW_STOCK_RATIO); // 40 với capacity 200
      const batchModel: any = {
        find: jest
          .fn()
          .mockReturnValueOnce(
            createChain([
              {
                medicineId: 'm-mix',
                stock: threshold - 20, // 20 khả dụng -> LOW_STOCK (< 40)
                expDate: new Date('2029-01-01'),
                status: 'ACTIVE',
                location: { zone: 'A', rack: 'A1', shelf: 1, bin: 4, slotType: 'MAIN' },
              },
              {
                medicineId: 'm-mix',
                stock: 150, // 150 hết hạn không được cộng vào tồn khả dụng
                expDate: new Date('2020-01-01'),
                status: 'ACTIVE',
                location: { zone: 'A', rack: 'A1', shelf: 1, bin: 4, slotType: 'MAIN' },
              },
              {
                medicineId: 'm-mix',
                stock: 80, // 80 cách ly cũng không được cộng vào tồn khả dụng
                expDate: new Date('2029-01-01'),
                status: 'QUARANTINED',
                location: { zone: 'A', rack: 'A1', shelf: 1, bin: 4, slotType: 'MAIN' },
              },
            ]),
          )
          .mockReturnValueOnce(createChain([])),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(createChain([{ _id: 'm-mix', name: 'Thuốc Hỗn Hợp', unit: 'Hộp' }])),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const layout = await service.getShelfLayout({ zone: 'A', rack: 'A1' });
      const shelf1 = layout.find((s: any) => s.shelfNo === 1);
      const bin4 = shelf1?.bins.find((b: any) => b.binNo === 4);
      expect(bin4?.currentStock).toBe(threshold - 20);
      expect(bin4?.physicalStock).toBe(threshold - 20 + 230);
      expect(bin4?.status).toBe('LOW_STOCK');
    });

    it('ATK-05: warehouseSearch loại trừ tồn EXPIRED, QUARANTINED và DISPOSED khỏi stock/mainStock/reserveStock', async () => {
      const medId = new Types.ObjectId();
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          { _id: medId, name: 'Amoxicillin 500mg', sku: 'AMX500', category: 'Kháng sinh', unit: 'Hộp' },
        ])),
      };
      const batchModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          {
            medicineId: medId,
            stock: 30,
            status: 'ACTIVE',
            expDate: new Date('2029-01-01'),
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
          {
            medicineId: medId,
            stock: 100,
            status: 'ACTIVE',
            expDate: new Date('2020-01-01'), // hết hạn
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
          {
            medicineId: medId,
            stock: 50,
            status: 'QUARANTINED', // cách ly
            expDate: new Date('2029-01-01'),
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1, slotType: 'RESERVE' },
          },
          {
            medicineId: medId,
            stock: 20,
            status: 'ACTIVE',
            expDate: new Date('2029-06-01'),
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 2, slotType: 'RESERVE' },
          },
        ])),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const results = await service.warehouseSearch('Amoxicillin');
      expect(results).toHaveLength(1);
      expect(results[0].mainStock).toBe(30);
      expect(results[0].reserveStock).toBe(20);
      expect(results[0].stock).toBe(50);
      expect(results[0].reserveLocations).toHaveLength(1);
      expect(results[0].reserveLocations[0].targetId).toBe('bin-RESERVE-RES1-1-2');
    });

    it('[Normal Values] warehouseSearch trả danh sách reserveLocations sắp theo FEFO khi thuốc nằm ở cả MAIN và RESERVE', async () => {
      const medId = new Types.ObjectId();
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          { _id: medId, name: 'Febuxotid VK 40', sku: 'MED-E5E8EB', category: 'Thuốc trị gout', unit: 'Hộp' },
        ])),
      };
      const batchModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          {
            medicineId: medId,
            stock: 93,
            status: 'ACTIVE',
            expDate: new Date('2029-05-01'),
            location: { zone: 'A', rack: 'A1', shelf: 2, bin: 1, slotType: 'MAIN' },
          },
          {
            medicineId: medId,
            stock: 705,
            status: 'ACTIVE',
            expDate: new Date('2028-11-10'),
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 2, slotType: 'RESERVE' },
          },
          {
            medicineId: medId,
            stock: 283,
            status: 'ACTIVE',
            expDate: new Date('2028-11-09'), // cận date hơn -> đứng đầu reserveLocations
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 2, bin: 1, slotType: 'RESERVE' },
          },
        ])),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain([])),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const results = await service.warehouseSearch('Febuxotid');
      expect(results).toHaveLength(1);
      expect(results[0].mainStock).toBe(93);
      expect(results[0].reserveStock).toBe(988);
      expect(results[0].stock).toBe(1081);
      expect(results[0].reserveLocations).toHaveLength(2);
      expect(results[0].reserveLocations[0]).toMatchObject({
        rack: 'RES1',
        shelf: 2,
        bin: 1,
        stock: 283,
        targetId: 'bin-RESERVE-RES1-2-1',
      });
      expect(results[0].reserveLocations[1]).toMatchObject({
        rack: 'RES1',
        shelf: 1,
        bin: 2,
        stock: 705,
        targetId: 'bin-RESERVE-RES1-1-2',
      });
    });

    it('[Boundary Values] warehouseSearch vẫn trả tồn và vị trí RESERVE khi ô MAIN cố định tạm hết hàng (0 lô MAIN)', async () => {
      const medId = new Types.ObjectId();
      const medicineModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          { _id: medId, name: 'Thuốc Hết Kệ Chính', sku: 'MED-ZERO-MAIN', category: 'Kháng sinh', unit: 'Hộp' },
        ])),
      };
      const batchModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          {
            medicineId: medId,
            stock: 150,
            status: 'ACTIVE',
            expDate: new Date('2029-01-01'),
            location: { zone: 'RESERVE', rack: 'RES2', shelf: 3, bin: 4, slotType: 'RESERVE' },
          },
        ])),
      };
      const locationModel: any = {
        find: jest.fn().mockReturnValue(createChain([
          { medicineId: medId.toString(), zone: 'A', rack: 'A2', shelf: 1, bin: 5, unit: 'Hộp' },
        ])),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const results = await service.warehouseSearch('MED-ZERO-MAIN');
      expect(results).toHaveLength(1);
      expect(results[0].mainStock).toBe(0);
      expect(results[0].reserveStock).toBe(150);
      expect(results[0].stock).toBe(150);
      expect(results[0].status).toBe('ACTIVE');
      expect(results[0].reserveLocations[0].targetId).toBe('bin-RESERVE-RES2-3-4');
    });

    it('ATK-01: relocateBin khóa MedicineLocation TRƯỚC khi gọi updateMany để chống race condition trên standalone MongoDB', async () => {
      const medId = new Types.ObjectId().toString();
      const callOrder: string[] = [];

      const batchModel: any = {
        db: {
          transaction: jest.fn().mockRejectedValue(new Error('Transaction numbers are only allowed on a replica set member')),
        },
        find: jest.fn().mockReturnValue(createChain([
          {
            _id: new Types.ObjectId(),
            medicineId: medId,
            stock: 40,
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1, slotType: 'RESERVE' },
          },
        ])),
        findOne: jest.fn().mockReturnValue(createChain(null)),
        countDocuments: jest.fn().mockReturnValue({
          session: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue(0),
        }),
        updateMany: jest.fn().mockImplementation(() => {
          callOrder.push('batch.updateMany');
          return createChain({ modifiedCount: 1 });
        }),
      };

      const locationModel: any = {
        findOne: jest.fn().mockReturnValue(createChain(null)),
        findOneAndUpdate: jest.fn().mockImplementation(() => {
          callOrder.push('location.findOneAndUpdate');
          return createChain({ medicineId: medId, zone: 'A', rack: 'A1', shelf: 1, bin: 2 });
        }),
        updateOne: jest.fn().mockReturnValue(createChain({ modifiedCount: 1 })),
      };

      const medicineModel: any = {
        findById: jest.fn().mockReturnValue(createChain({ _id: medId, name: 'Thuốc A', unit: 'Hộp' })),
      };

      const service = new MedicineService(
        medicineModel,
        batchModel,
        locationModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await service.relocateBin({
        fromLocation: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1 },
        toLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 2 },
      });

      expect(callOrder[0]).toBe('location.findOneAndUpdate');
      expect(callOrder[1]).toBe('batch.updateMany');
    });
  });
});
