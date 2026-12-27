import { BadRequestException, ForbiddenException, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test, TestingModule } from '@nestjs/testing';
import { of } from 'rxjs';
import { Types } from 'mongoose';
import { MedicineController } from '../../../apps/api-gateway/src/controllers/warehouse/inventory/medicine.controller';
import { RolesGuard } from '../../../apps/api-gateway/src/core/guards/roles.guard';

/**
 * Bộ kiểm thử bảo vệ phân quyền RBAC, cache TTL ngắn và kiểm định đầu vào
 * cho các API sơ đồ kho tổng trên MedicineController (ATK-03, ATK-06).
 *
 * Phân chia đầy đủ 3 nhóm giá trị chuẩn:
 * 1. [Normal Values]: Nhân viên kho/quản lý gọi hợp lệ, nhận Cache-Aside TTL 15 giây.
 * 2. [Boundary Values]: Giá trị biên shelf (1, 4), bin (1, 10) và ObjectId 24 hex hợp lệ.
 * 3. [Abnormal Values]: Chặn role CUSTOMER (HTTP 403) và chặn shelf=abc/bin=xyz/ObjectId giả (HTTP 400).
 */
describe('MedicineController - Warehouse Map Security & Validation (ATK-03 & ATK-06)', () => {
  let controller: MedicineController;
  let rolesGuard: RolesGuard;
  const reflector = new Reflector();

  const mockInventoryClient = {
    emit: jest.fn(),
    send: jest.fn(),
    subscribeToResponseOf: jest.fn(),
    connect: jest.fn().mockResolvedValue(null),
  };

  const mockCacheManager = {
    get: jest.fn(),
    set: jest.fn(),
    del: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [MedicineController],
      providers: [
        { provide: 'INVENTORY_SERVICE', useValue: mockInventoryClient },
        { provide: CACHE_MANAGER, useValue: mockCacheManager },
      ],
    }).compile();

    controller = module.get<MedicineController>(MedicineController);
    rolesGuard = new RolesGuard(reflector);
  });

  const buildMockExecutionContext = (
    handlerName: keyof MedicineController,
    role: string,
  ): ExecutionContext =>
    ({
      getType: () => 'http',
      getHandler: () => MedicineController.prototype[handlerName],
      getClass: () => MedicineController,
      switchToHttp: () => ({
        getRequest: () => ({ user: { userId: 'u1', role } }),
      }),
    }) as unknown as ExecutionContext;

  // =========================================================================
  // 1. NHÓM GIÁ TRỊ CHUẨN (Normal Values)
  // =========================================================================
  describe('[Normal Values] Nhân viên nội bộ đọc sơ đồ kho & Cache-Aside TTL 15 giây', () => {
    it('cho phép WAREHOUSE và ADMIN truy cập các endpoint sơ đồ kho và tìm kiếm kho tổng', () => {
      const endpoints: (keyof MedicineController)[] = [
        'getWarehouseMap',
        'getShelfDetail',
        'warehouseSearch',
        'getShelfLayout',
        'getReserveBatches',
        'getBinDetail',
      ];

      for (const ep of endpoints) {
        expect(rolesGuard.canActivate(buildMockExecutionContext(ep, 'warehouse'))).toBe(true);
        expect(rolesGuard.canActivate(buildMockExecutionContext(ep, 'admin'))).toBe(true);
        expect(rolesGuard.canActivate(buildMockExecutionContext(ep, 'pharmacist'))).toBe(true);
      }
    });

    it('ATK-03: getWarehouseMap lưu Redis cache với TTL rút ngắn còn 15000ms (15 giây)', async () => {
      mockCacheManager.get
        .mockResolvedValueOnce(1796226000000) // version
        .mockResolvedValueOnce(null); // miss cache dữ liệu
      const fakeMap = [{ zone: 'A', shelves: [] }];
      mockInventoryClient.send.mockReturnValue(of(fakeMap));

      const result = await controller.getWarehouseMap();
      expect(result).toEqual(fakeMap);
      expect(mockCacheManager.set).toHaveBeenCalledWith(
        'medicines:warehouse-map:v1796226000000',
        fakeMap,
        15000,
      );
    });
  });

  // =========================================================================
  // 2. NHÓM GIÁ TRỊ BIÊN (Boundary Values)
  // =========================================================================
  describe('[Boundary Values] Giá trị biên tọa độ shelf 1..4, bin 1..10 và ObjectId 24 hex', () => {
    it('chấp nhận biên shelf=1,4 và bin=1,10 và đẩy payload đã chuẩn hóa tới inventory-service', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockInventoryClient.send.mockReturnValue(of({ batches: [] }));

      await expect(controller.getBinDetail('a', 'a1', 1, 1)).resolves.toEqual({ batches: [] });
      await expect(controller.getBinDetail('RESERVE', 'RES1', 4, 10)).resolves.toEqual({ batches: [] });
      expect(mockInventoryClient.send).toHaveBeenLastCalledWith('inventory.medicine.bin.detail', {
        zone: 'RESERVE',
        rack: 'RES1',
        shelf: 4,
        bin: 10,
      });

      const validId = new Types.ObjectId().toString();
      const res = await controller.assignMedicineLocation({
        medicineId: validId,
        zone: 'A',
        rack: 'A1',
        shelf: 4,
        bin: 10,
      });
      expect(res.status).toBe('Accepted');
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 3. NHÓM GIÁ TRỊ DỊ THƯỜNG (Abnormal Values)
  // =========================================================================
  describe('[Abnormal Values] Chặn CUSTOMER (403) và chặn NaN / ObjectId sai định dạng trước Kafka (400)', () => {
    it('ATK-06: từ chối token CUSTOMER trên toàn bộ API sơ đồ kho tổng với ForbiddenException', () => {
      const protectedEndpoints: (keyof MedicineController)[] = [
        'getWarehouseMap',
        'getShelfDetail',
        'warehouseSearch',
        'getShelfLayout',
        'getReserveBatches',
        'getBinDetail',
      ];

      for (const ep of protectedEndpoints) {
        expect(() =>
          rolesGuard.canActivate(buildMockExecutionContext(ep, 'CUSTOMER')),
        ).toThrow(ForbiddenException);
      }
    });

    it('ATK-06: ném BadRequestException (400) khi shelf=abc, bin=xyz hoặc rỗng để tránh NaN -> HTTP 500', async () => {
      await expect(
        controller.getShelfDetail('A', 'A1', 'abc' as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.getBinDetail('A', 'A1', 1, 'xyz' as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.getBinDetail('A', 'A1', 0, 5),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(controller.warehouseSearch('   ')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockInventoryClient.send).not.toHaveBeenCalled();
    });

    it('ATK-06: chặn medicineId / batchId / tọa độ sai định dạng trước khi gọi emit() qua Kafka', async () => {
      await expect(
        controller.assignMedicineLocation({
          medicineId: 'not-an-object-id',
          zone: 'A',
          rack: 'A1',
          shelf: 1,
          bin: 1,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.quarantineBatch('invalid-batch-id', { reason: 'Hỏng' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.relocateBin({
          fromLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 1 },
          toLocation: { zone: 'A', rack: 'A1', shelf: 'bad' as any, bin: 2 },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.relocateBin({
          fromLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 1 },
          toLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 2 },
          batchId: 'fake-id',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
    });
  });

  describe('Dropdown & Làm tươi tồn kho Kho Tổng (getMedicinesDropdown)', () => {
    it('[Normal Values] trả dữ liệu từ Redis cache nếu đã có cho CENTRAL_WH', async () => {
      const cachedList = [{ id: 'm1', name: 'Paracetamol', stock: 120 }];
      mockCacheManager.get.mockResolvedValueOnce(cachedList);

      const res = await controller.getMedicinesDropdown('CENTRAL_WH');
      expect(res).toEqual(cachedList);
      expect(mockCacheManager.get).toHaveBeenCalledWith('medicines:dropdown:CENTRAL_WH');
      expect(mockInventoryClient.send).not.toHaveBeenCalled();
    });

    it('[Boundary Values] refresh="true" bỏ qua Redis cache cũ và nạp dữ liệu mới từ Kafka', async () => {
      const freshList = [{ id: 'm1', name: 'Paracetamol', stock: 95 }];
      mockInventoryClient.send.mockReturnValueOnce(of(freshList));

      const res = await controller.getMedicinesDropdown('CENTRAL_WH', 'true');
      expect(res).toEqual(freshList);
      expect(mockCacheManager.get).not.toHaveBeenCalled();
      expect(mockInventoryClient.send).toHaveBeenCalledWith('inventory.medicine.dropdown_list', {
        branchId: 'CENTRAL_WH',
      });
      expect(mockCacheManager.set).toHaveBeenCalledWith(
        'medicines:dropdown:CENTRAL_WH',
        freshList,
        300000,
      );
    });

    it('[Abnormal Values] tự động fallback sang Kafka nếu Redis cacheManager.get bị lỗi', async () => {
      const freshList = [{ id: 'm2', name: 'Vitamin C', stock: 10 }];
      mockCacheManager.get.mockRejectedValueOnce(new Error('Redis disconnected'));
      mockInventoryClient.send.mockReturnValueOnce(of(freshList));

      const res = await controller.getMedicinesDropdown('CENTRAL_WH');
      expect(res).toEqual(freshList);
      expect(mockInventoryClient.send).toHaveBeenCalledWith('inventory.medicine.dropdown_list', {
        branchId: 'CENTRAL_WH',
      });
    });
  });
});
