/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { RpcException } from '@nestjs/microservices';
import { MedicineService } from '../../../apps/inventory-service/src/medicine/medicine.service';
import { Medicine } from '../../../apps/inventory-service/src/medicine/schemas/medicine.schema';
import { MedicineBatch } from '../../../apps/inventory-service/src/medicine/schemas/medicine-batch.schema';
import { MedicineLocation } from '../../../apps/inventory-service/src/medicine/schemas/medicine-location.schema';
import { BranchInventory } from '../../../apps/inventory-service/src/medicine/schemas/branch-inventory.schema';
import { BranchStockBalance } from '../../../apps/inventory-service/src/medicine/schemas/branch-stock-balance.schema';
import { InventoryCheck } from '../../../apps/inventory-service/src/medicine/schemas/inventory-check.schema';
import { InventoryTransaction } from '../../../apps/inventory-service/src/purchase/schemas/inventory-transaction.schema';
import { NationalPharmaService } from '../../../apps/inventory-service/src/national-pharma/national-pharma.service';

/**
 * =========================================================================
 * BỘ KIỂM THỬ TỐI ƯU HÓA THỐNG KÊ TỒN KHO & BÁO CÁO (CHỐNG OOM / 504)
 * Đầy đủ 3 nhóm giá trị chuẩn: [Normal Values], [Boundary Values], [Abnormal Values]
 * =========================================================================
 */
describe('Kiểm thử Tối ưu Thống kê & Báo cáo Tồn kho (MedicineService)', () => {
  let service: MedicineService;

  const mockMedicineModel: any = {
    find: jest.fn(),
    findOne: jest.fn(),
  };

  const mockBatchModel: any = {
    aggregate: jest.fn(),
    find: jest.fn(),
  };

  const mockBranchInvModel: any = {
    find: jest.fn(),
  };

  const mockBalanceModel: any = {
    findOne: jest.fn(),
  };

  const createQueryChain = (resolvedValue: any) => ({
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(resolvedValue),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MedicineService,
        { provide: getModelToken(Medicine.name), useValue: mockMedicineModel },
        { provide: getModelToken(MedicineBatch.name), useValue: mockBatchModel },
        { provide: getModelToken(MedicineLocation.name), useValue: {} },
        { provide: getModelToken(BranchInventory.name), useValue: mockBranchInvModel },
        { provide: getModelToken(BranchStockBalance.name), useValue: mockBalanceModel },
        { provide: getModelToken(InventoryCheck.name), useValue: {} },
        { provide: getModelToken(InventoryTransaction.name), useValue: {} },
        { provide: NationalPharmaService, useValue: { syncTransaction: jest.fn() } },
        { provide: 'KAFKA_SERVICE', useValue: { emit: jest.fn() } },
      ],
    }).compile();

    service = module.get<MedicineService>(MedicineService);
    jest.clearAllMocks();
  });

  describe('1. [Normal Values] Tính toán thống kê & báo cáo chuẩn xác bằng Aggregation', () => {
    it('[Normal Values] TC-01: getInventoryStats tính đúng tổng tồn kho, giá trị, sắp hết hàng và hết hàng qua $facet', async () => {
      mockMedicineModel.find.mockReturnValueOnce(
        createQueryChain([
          { _id: 'med-1', price: 10000 },
          { _id: 'med-2', price: 20000 },
          { _id: 'med-3', price: 50000 },
        ]),
      );

      mockBatchModel.aggregate.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue([
          {
            activeByMed: [
              { _id: 'med-1', stock: 30 },  // lowStock (<= 50)
              { _id: 'med-2', stock: 100 }, // bình thường
            ],
            expiryStats: [{ expiredCount: 2, soonToExpireCount: 5 }],
          },
        ]),
      });

      const stats = await service.getInventoryStats('CENTRAL_WH');

      expect(stats.totalMedicines).toBe(3);
      expect(stats.totalStock).toBe(130);
      expect(stats.totalValue).toBe(30 * 10000 + 100 * 20000);
      expect(stats.lowStockCount).toBe(1);
      expect(stats.outOfStockCount).toBe(1); // med-3 không có tồn
      expect(stats.expiredCount).toBe(2);
      expect(stats.soonToExpireCount).toBe(5);
      expect(mockBatchModel.aggregate).toHaveBeenCalledTimes(1);
    });

    it('[Normal Values] TC-02: getLowStockReport dùng aggregate gom tổng tồn và trả danh sách thuốc sắp hết hàng', async () => {
      mockBatchModel.aggregate.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue([
          { _id: 'med-1', totalStock: 5 },
          { _id: 'med-2', totalStock: 200 },
        ]),
      });

      mockMedicineModel.find.mockReturnValueOnce(
        createQueryChain([
          { _id: 'med-1', name: 'Paracetamol', safetyStock: 20, price: 15000, unit: 'Hộp' },
          { _id: 'med-2', name: 'Vitamin C', safetyStock: 50, price: 30000, unit: 'Lọ' },
        ]),
      );

      mockBatchModel.find.mockReturnValueOnce(
        createQueryChain([
          { medicineId: 'med-1', batchNo: 'B01', expDate: new Date('2027-01-01'), stock: 5, status: 'ACTIVE' },
        ]),
      );

      const report = await service.getLowStockReport('all');

      expect(report).toHaveLength(1);
      expect(report[0].id).toBe('med-1');
      expect(report[0].stock).toBe(5);
      expect(report[0].batches).toHaveLength(1);
    });
  });

  describe('2. [Boundary Values] Giá trị biên: Kho rỗng hoặc vượt trần giới hạn bản ghi', () => {
    it('[Boundary Values] TC-03: getInventoryStats khi kho hoàn toàn rỗng (0 thuốc, 0 lô)', async () => {
      mockMedicineModel.find.mockReturnValueOnce(createQueryChain([]));
      mockBatchModel.aggregate.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue([]),
      });

      const stats = await service.getInventoryStats();

      expect(stats).toEqual({
        totalMedicines: 0,
        totalStock: 0,
        totalValue: 0,
        lowStockCount: 0,
        outOfStockCount: 0,
        expiredCount: 0,
        soonToExpireCount: 0,
      });
    });

    it('[Boundary Values] TC-04: getLowStockReport giới hạn tối đa 200 thuốc sắp hết hàng để tránh tràn gói tin Kafka 1MB', async () => {
      const manyMeds = Array.from({ length: 250 }, (_, i) => ({
        _id: `med-${i}`,
        name: `Thuốc ${i}`,
        safetyStock: 10,
      }));

      mockBatchModel.aggregate.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue([]),
      });
      mockMedicineModel.find.mockReturnValueOnce(createQueryChain(manyMeds));
      mockBatchModel.find.mockReturnValueOnce(createQueryChain([]));

      const report = await service.getLowStockReport();

      expect(report).toHaveLength(200);
    });

    it('[Boundary Values] TC-05: getExpirationReport áp dụng sort theo hạn dùng và limit(500) chống tràn RAM', async () => {
      const chain = createQueryChain([]);
      mockBatchModel.find.mockReturnValueOnce(chain);
      mockMedicineModel.find.mockReturnValueOnce(createQueryChain([]));

      const report = await service.getExpirationReport('all');

      expect(report).toEqual([]);
      expect(chain.sort).toHaveBeenCalledWith({ expDate: 1 });
      expect(chain.limit).toHaveBeenCalledWith(500);
    });
  });

  describe('3. [Abnormal Values] Lỗi truy vấn CSDL ném RpcException chuẩn hóa', () => {
    it('[Abnormal Values] TC-06: getInventoryStats ném RpcException kèm statusCode 500 khi MongoDB gặp sự cố', async () => {
      mockMedicineModel.find.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockRejectedValue(new Error('Mongo connection timeout')),
      });
      mockBatchModel.aggregate.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue([]),
      });

      await expect(service.getInventoryStats()).rejects.toThrow(RpcException);
    });

    it('[Abnormal Values] TC-07: getLowStockReport ném RpcException khi aggregation lỗi', async () => {
      mockBatchModel.aggregate.mockReturnValueOnce({
        exec: jest.fn().mockRejectedValue(new Error('Aggregation memory limit exceeded')),
      });
      mockMedicineModel.find.mockReturnValueOnce(createQueryChain([]));

      await expect(service.getLowStockReport('BR-001')).rejects.toThrow(RpcException);
    });
  });

  describe('4. Kiểm thử getMedicinesDropdown đồng bộ Kho Tổng & RFQ', () => {
    it('[Normal Values] TC-08: getMedicinesDropdown("CENTRAL_WH") trả đủ stock Kho Tổng, SKU fallback, hoạt chất và giá trần GPP', async () => {
      mockMedicineModel.find.mockReturnValueOnce(
        createQueryChain([
          {
            _id: '507f1f77bcf86cd799439011',
            name: 'Paracetamol 500mg',
            unit: 'Hộp',
            price: 45000,
            declaredPrice: 40000,
            active_ingredient: 'Paracetamol',
            category: 'Giảm đau - Hạ sốt',
            safetyStock: 50,
            reorderPoint: 100,
            registration_number: 'VD-12345-20',
          },
          {
            _id: '507f1f77bcf86cd799439022',
            name: 'Amoxicillin 500mg',
            sku: 'AMX-500',
            barcode: '8930001234567',
            unit: 'Hộp',
            price: 60000,
            active_ingredient: 'Amoxicillin',
          },
        ]),
      );

      mockBatchModel.find.mockReturnValueOnce(
        createQueryChain([
          { medicineId: '507f1f77bcf86cd799439011', batchNo: 'B01', stock: 80, status: 'ACTIVE', branchId: 'CENTRAL_WH' },
          { medicineId: '507f1f77bcf86cd799439011', batchNo: 'B02', stock: 40, status: 'ACTIVE', branchId: '' },
          { medicineId: '507f1f77bcf86cd799439022', batchNo: 'B03', stock: 10, status: 'EXPIRED', branchId: 'CENTRAL_WH' },
        ]),
      );

      const list = await service.getMedicinesDropdown('CENTRAL_WH');

      expect(mockBatchModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          branchId: { $in: ['CENTRAL_WH', null, ''] },
          stock: { $gt: 0 },
        }),
      );
      expect(list).toHaveLength(2);
      expect(list[0]).toMatchObject({
        id: '507f1f77bcf86cd799439011',
        sku: '439011',
        active_ingredient: 'Paracetamol',
        activeIngredient: 'Paracetamol',
        ingredient: 'Paracetamol',
        stock: 120,
        minStock: 50,
        reorderPoint: 100,
        declaredPrice: 40000,
        status: 'In Stock',
      });
      expect(list[1]).toMatchObject({
        id: '507f1f77bcf86cd799439022',
        sku: 'AMX-500',
        barcode: '8930001234567',
        stock: 0,
        minStock: 50,
        status: 'Out of Stock',
      });
    });

    it('[Boundary Values] TC-09: Lô cũ không có status vẫn được tính tồn kho hợp lệ và danh sách rỗng trả []', async () => {
      mockMedicineModel.find.mockReturnValueOnce(
        createQueryChain([{ _id: '507f1f77bcf86cd799439033', name: 'Vitamin C', price: 25000 }]),
      );
      mockBatchModel.find.mockReturnValueOnce(
        createQueryChain([{ medicineId: '507f1f77bcf86cd799439033', batchNo: 'LEG-01', stock: 15, branchId: 'CENTRAL_WH' }]),
      );

      const resWithLegacy = await service.getMedicinesDropdown('CENTRAL_WH');
      expect(resWithLegacy[0].stock).toBe(15);
      expect(resWithLegacy[0].status).toBe('In Stock');

      mockMedicineModel.find.mockReturnValueOnce(createQueryChain([]));
      mockBatchModel.find.mockReturnValueOnce(createQueryChain([]));
      const emptyRes = await service.getMedicinesDropdown('CENTRAL_WH');
      expect(emptyRes).toEqual([]);
    });

    it('[Abnormal Values] TC-10: Ném RpcException khi truy vấn danh mục thuốc thất bại', async () => {
      mockMedicineModel.find.mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockRejectedValue(new Error('DB connection lost')),
      });
      mockBatchModel.find.mockReturnValueOnce(createQueryChain([]));

      await expect(service.getMedicinesDropdown('CENTRAL_WH')).rejects.toThrow(RpcException);
    });
  });

  describe('5. Kiểm thử getByBarcode đồng bộ kho chi nhánh & FEFO với SalesService', () => {
    it('[Normal Values] TC-11: Quét mã tại BR-001 ưu tiên branch_inventories, gán đúng stock chi nhánh và khớp đơn vị UPC-A/EAN-13', async () => {
      const futureExp = new Date(Date.now() + 86400000 * 90);
      mockMedicineModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: '6a21a9a84f7acd1b57259761',
            name: 'Cao dán Salonpas',
            stock: 11562, // Tồn toàn chuỗi không được rò rỉ về POS
            units: [
              { unitName: 'Hộp 15 Gói (30 Miếng)', exchangeValue: 30, barcode: '0499100185800' },
            ],
          }),
        }),
      });
      mockBranchInvModel.find.mockReturnValueOnce(
        createQueryChain([
          { batchNo: 'LOT-REAL-01', stock: 20, status: 'ACTIVE', expDate: futureExp, branchId: 'BR-001' },
        ]),
      );
      mockBalanceModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({ totalStock: 20 }) }),
      });

      const res = await service.getByBarcode('499100185800', 'BR-001');

      expect(res.found).toBe(true);
      expect(res.totalBranchStock).toBe(20);
      expect(res.medicine.stock).toBe(20);
      expect(res.fefoBatch?.batchNo).toBe('LOT-REAL-01');
      expect(res.matchedUnit?.unitName).toBe('Hộp 15 Gói (30 Miếng)');
      expect(mockBatchModel.find).not.toHaveBeenCalled();
    });

    it('[Boundary Values] TC-12: Chi nhánh hết hàng (totalStock=0) không rò rỉ lô legacy và CENTRAL_WH trừ đúng reservedQty', async () => {
      // Trường hợp 1: BR-001 hết hàng theo branch_stock_balances
      mockMedicineModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ _id: '6a21a9a84f7acd1b57259761', name: 'Thuốc Test', stock: 500 }),
        }),
      });
      mockBranchInvModel.find.mockReturnValueOnce(createQueryChain([]));
      mockBalanceModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({ totalStock: 0 }) }),
      });

      const emptyRes = await service.getByBarcode('8935001701125', 'BR-001');
      expect(emptyRes.totalBranchStock).toBe(0);
      expect(emptyRes.fefoBatch).toBeNull();
      expect(mockBatchModel.find).not.toHaveBeenCalled();

      // Trường hợp 2: Kho Tổng CENTRAL_WH trừ phần reservedQty
      const futureExp = new Date(Date.now() + 86400000 * 60);
      mockMedicineModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ _id: '6a21a9a84f7acd1b57259761', name: 'Thuốc Kho Tổng', stock: 100 }),
        }),
      });
      mockBatchModel.find.mockReturnValueOnce(
        createQueryChain([
          { batchNo: 'WH-01', stock: 50, reservedQty: 30, status: 'ACTIVE', expDate: futureExp, branchId: 'CENTRAL_WH' },
        ]),
      );

      const whRes = await service.getByBarcode('8935001701125', 'CENTRAL_WH');
      expect(whRes.totalBranchStock).toBe(20);
      expect(whRes.medicine.stock).toBe(20);
    });

    it('[Abnormal Values] TC-13: Mã vạch rỗng ném RpcException và mã không tồn tại trả về found=false', async () => {
      await expect(service.getByBarcode('   ', 'BR-001')).rejects.toThrow(RpcException);

      mockMedicineModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      });
      const notFound = await service.getByBarcode('9999999999999', 'BR-001');
      expect(notFound.found).toBe(false);
    });
  });
});
