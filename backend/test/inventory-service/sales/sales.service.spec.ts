import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { RpcException } from '@nestjs/microservices';
import { SalesService } from '../../../apps/inventory-service/src/sales/sales.service';
import { SalesOrder } from '../../../apps/inventory-service/src/sales/schemas/sales-order.schema';
import { Prescription } from '../../../apps/inventory-service/src/sales/schemas/prescription.schema';
import { Medicine } from '../../../apps/inventory-service/src/medicine/schemas/medicine.schema';
import { MedicineBatch } from '../../../apps/inventory-service/src/medicine/schemas/medicine-batch.schema';
import { BranchInventory } from '../../../apps/inventory-service/src/medicine/schemas/branch-inventory.schema';
import { BranchStockBalance } from '../../../apps/inventory-service/src/medicine/schemas/branch-stock-balance.schema';
import { InventoryTransaction } from '../../../apps/inventory-service/src/purchase/schemas/inventory-transaction.schema';
import { PricingService } from '../../../apps/inventory-service/src/pricing/pricing.service';
import { NationalPharmaService } from '../../../apps/inventory-service/src/sales/national-pharma.service';
import { buildRetailDosageInstruction, resolveBaseUnitLabel } from '../../../apps/inventory-service/src/sales/unit-pricing';

// Bộ kiểm thử đơn vị cho SalesService.getRevenueReportData
describe('SalesService - getRevenueReportData', () => {
  let service: SalesService;
  let mockSaleModel: any;

  const createQueryChain = (result: any[]) => ({
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  });

  beforeEach(async () => {
    mockSaleModel = {
      find: jest.fn().mockReturnValue(createQueryChain([])),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SalesService,
        { provide: getModelToken(SalesOrder.name), useValue: mockSaleModel },
        { provide: getModelToken(Prescription.name), useValue: {} },
        { provide: getModelToken(Medicine.name), useValue: {} },
        { provide: getModelToken(MedicineBatch.name), useValue: {} },
        { provide: getModelToken(BranchInventory.name), useValue: {} },
        { provide: getModelToken(BranchStockBalance.name), useValue: {} },
        { provide: getModelToken(InventoryTransaction.name), useValue: {} },
        { provide: PricingService, useValue: {} },
        { provide: NationalPharmaService, useValue: {} },
        { provide: 'KAFKA_CLIENT', useValue: { connect: jest.fn() } },
      ],
    }).compile();

    service = module.get<SalesService>(SalesService);
  });

  // 1. Nhóm giá trị chuẩn (Normal Values)
  describe('[Normal Values]', () => {
    it('Tính tổng doanh thu và trả về danh sách đơn hàng khi summaryOnly = false', async () => {
      const sampleOrders = [
        {
          _id: '65f000000000000000000001',
          orderCode: 1001,
          patientName: 'Nguyen Van A',
          patientPhone: '0901234567',
          type: 'RETAIL',
          paymentMethod: 'CASH',
          soldBy: 'NV01',
          createdAt: new Date('2026-05-10T08:00:00Z'),
          branchId: 'BR01',
          totalAmount: 200000,
          returns: [{ items: [{ quantity: 1, price: 50000 }] }],
          exchanges: [],
        },
        {
          _id: '65f000000000000000000002',
          orderCode: 1002,
          patientName: 'Tran Thi B',
          patientPhone: '0909876543',
          type: 'RETAIL',
          paymentMethod: 'QR_PAY',
          soldBy: 'NV02',
          createdAt: new Date('2026-05-11T09:00:00Z'),
          branchId: 'BR02',
          totalAmount: 300000,
          returns: [],
          exchanges: [],
        },
      ];

      mockSaleModel.find.mockReturnValue(createQueryChain(sampleOrders));

      const result = await service.getRevenueReportData('all', 'month', '2026-05-15', false);

      expect(result.summary.totalOrders).toBe(2);
      expect(result.summary.totalGrossRevenue).toBe(500000);
      expect(result.summary.totalReturnedAmount).toBe(50000);
      expect(result.summary.netRevenue).toBe(450000);
      expect(result.orders).toHaveLength(2);
      expect(result.orders[0].net).toBe(150000);
    });

    it('Trả về orders rỗng nhưng giữ nguyên summary chính xác khi summaryOnly = true', async () => {
      const sampleOrders = [
        {
          _id: '65f000000000000000000003',
          totalAmount: 120000,
          paymentMethod: 'CARD',
          returns: [],
          exchanges: [],
        },
      ];

      mockSaleModel.find.mockReturnValue(createQueryChain(sampleOrders));

      const result = await service.getRevenueReportData('all', 'month', '2026-05-15', true);

      expect(result.summary.totalOrders).toBe(1);
      expect(result.summary.netRevenue).toBe(120000);
      expect(result.orders).toEqual([]);
    });
  });

  // 2. Nhóm giá trị biên (Boundary Values)
  describe('[Boundary Values]', () => {
    it('Trả về 0 đơn hàng và doanh thu 0 khi không có giao dịch trong kỳ', async () => {
      mockSaleModel.find.mockReturnValue(createQueryChain([]));

      const result = await service.getRevenueReportData('BR01', 'day', '2026-05-15', true);

      expect(result.summary.totalOrders).toBe(0);
      expect(result.summary.netRevenue).toBe(0);
      expect(result.orders).toEqual([]);
    });

    it('Giới hạn tối đa 500 đơn hàng chi tiết qua Kafka để tránh tràn tải 1MB', async () => {
      const manyOrders = Array.from({ length: 650 }, (_, idx) => ({
        _id: `65f00000000000000000${String(idx).padStart(4, '0')}`,
        orderCode: 2000 + idx,
        totalAmount: 10000,
        paymentMethod: 'CASH',
        returns: [],
        exchanges: [],
      }));

      mockSaleModel.find.mockReturnValue(createQueryChain(manyOrders));

      const result = await service.getRevenueReportData('all', 'month', '2026-05-15', false);

      expect(result.summary.totalOrders).toBe(650);
      expect(result.summary.netRevenue).toBe(6500000);
      expect(result.orders).toHaveLength(500);
    });
  });

  // 3. Nhóm giá trị dị thường / lỗi (Abnormal Values)
  describe('[Abnormal Values]', () => {
    it('Ném RpcException kèm statusCode 400 khi period không hợp lệ', async () => {
      await expect(
        service.getRevenueReportData('all', 'invalid_period', '2026-05-15'),
      ).rejects.toThrow(RpcException);

      try {
        await service.getRevenueReportData('all', 'invalid_period', '2026-05-15');
      } catch (err: any) {
        expect(err.getError()).toEqual(
          expect.objectContaining({ statusCode: 400 }),
        );
      }
    });
  });
});

// Bộ kiểm thử đơn vị cho quy đổi đơn vị tồn kho POS, nhãn lỗi và hướng dẫn sử dụng cao dán
describe('SalesService - Unit Conversion & Branch Inventory Parity (POS)', () => {
  const createSortExecChain = (result: any) => ({
    sort: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(result),
    }),
  });

  const buildSalesServiceForCheckout = (overrides: {
    medicine: any;
    branchInvs?: any[];
    balanceDoc?: any;
    legacyBatches?: any[];
  }) => {
    const mockMedicineModel: any = {
      findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(overrides.medicine) }),
      findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(overrides.medicine) }),
      updateOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    const mockBranchInvModel: any = {
      find: jest.fn().mockReturnValue(createSortExecChain(overrides.branchInvs ?? [])),
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          ...(overrides.branchInvs?.[0] || {}),
          stock: Math.max(0, (overrides.branchInvs?.[0]?.stock || 0) - 30),
        }),
      }),
    };
    const mockBatchModel: any = {
      find: jest.fn().mockImplementation((filter: any) => {
        // Phục vụ truy vấn remaining CENTRAL_WH sau khi trừ tồn hoặc truy vấn FIFO chính
        if (filter && filter.expDate) {
          return createSortExecChain(overrides.legacyBatches ?? []);
        }
        return {
          lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        };
      }),
    };
    const mockBalanceModel: any = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(overrides.balanceDoc ?? null),
        }),
      }),
      findOneAndUpdate: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };

    const mockSaleSave = jest.fn().mockImplementation(function (this: any) {
      return Promise.resolve({ _id: 'sale-1', ...this });
    });
    const MockSaleModel: any = jest.fn().mockImplementation((doc: any) => ({
      ...doc,
      save: mockSaleSave,
    }));
    const MockTxnModel: any = jest.fn().mockImplementation((doc: any) => ({
      ...doc,
      save: jest.fn().mockResolvedValue(doc),
    }));

    const svc = new SalesService(
      MockSaleModel,
      {} as any,
      mockMedicineModel,
      mockBatchModel,
      mockBranchInvModel,
      mockBalanceModel,
      { resolvePrice: jest.fn().mockResolvedValue(65000) } as any,
      { syncSalesOrder: jest.fn().mockResolvedValue({ syncStatus: 'SYNCED' }) } as any,
      MockTxnModel,
      { connect: jest.fn(), emit: jest.fn() } as any,
    );

    return { svc, mockBranchInvModel, mockBatchModel, mockBalanceModel };
  };

  describe('[Normal Values] Quy đổi đơn vị, hiển thị nhãn cơ sở và hướng dẫn dán ngoài da', () => {
    it('Trích xuất đúng đơn vị cơ sở từ tên đóng gói và sinh hướng dẫn dán cho Cao dán dù dosage_form ghi Viên nén', () => {
      const med = {
        name: 'Cao dán Salonpas Diclofenac Patch Hisamitsu (15 gói x 2 miếng)',
        dosage_form: 'Viên nén',
        unit: 'Hộp',
      };
      const baseUnit = { unitName: 'Hộp 15 Gói (30 Miếng)', exchangeValue: 30, isBaseUnit: true };

      expect(resolveBaseUnitLabel(med, baseUnit)).toBe('Miếng');
      expect(
        buildRetailDosageInstruction({
          medicine: med,
          selectedUnit: baseUnit,
          timesPerDay: 2,
          durationDays: 7,
          baseUnitName: 'Miếng',
        }),
      ).toContain('Dán ngoài da');
    });

    it('Báo lỗi thiếu tồn kho hiển thị đúng đơn vị quy đổi Miếng thay vì Hộp khi vượt tồn chi nhánh', async () => {
      const med = {
        _id: '6a21a9a84f7acd1b57259761',
        name: 'Cao dán Salonpas Diclofenac Patch',
        unit: 'Hộp',
        price: 65000,
        dosage_form: 'Viên nén',
        units: [
          { unitName: 'Hộp 15 Gói (30 Miếng)', exchangeValue: 30, price: 65000, isBaseUnit: true },
        ],
      };
      const { svc } = buildSalesServiceForCheckout({
        medicine: med,
        branchInvs: [
          {
            _id: 'inv-1',
            branchId: 'BR-001',
            medicineId: med._id,
            batchNo: 'LOT-2611-8835',
            stock: 20,
            status: 'ACTIVE',
            expDate: new Date(Date.now() + 86400000 * 90),
          },
        ],
      });

      await expect(
        svc.createSalesOrder({
          branchId: 'BR-001',
          type: 'RETAIL',
          paymentMethod: 'CASH',
          items: [
            {
              medicineId: med._id,
              name: med.name,
              unit: 'Hộp 15 Gói (30 Miếng)',
              quantity: 10,
            },
          ],
        }),
      ).rejects.toThrow(/10 Hộp 15 Gói \(30 Miếng\) = 300 Miếng.*Khả dụng: 20 Miếng/);
    });
  });

  describe('[Boundary Values] Chặn rò rỉ lô legacy khi branch_stock_balances bằng 0', () => {
    it('Không fallback sang medicinebatches cũ khi chi nhánh BR-001 có số dư bằng 0 trong branch_stock_balances', async () => {
      const med = {
        _id: '6a21a9a84f7acd1b57259761',
        name: 'Cao dán Salonpas Diclofenac Patch',
        unit: 'Hộp',
        price: 65000,
        units: [{ unitName: 'Hộp 15 Gói (30 Miếng)', exchangeValue: 30, price: 65000, isBaseUnit: true }],
      };
      const { svc, mockBatchModel } = buildSalesServiceForCheckout({
        medicine: med,
        branchInvs: [],
        balanceDoc: { branchId: 'BR-001', medicineId: med._id, totalStock: 0 },
        legacyBatches: [{ _id: 'old-1', batchNo: 'B007', stock: 3000, status: 'ACTIVE', expDate: new Date(Date.now() + 86400000 * 60) }],
      });

      await expect(
        svc.createSalesOrder({
          branchId: 'BR-001',
          type: 'RETAIL',
          paymentMethod: 'CASH',
          items: [{ medicineId: med._id, name: med.name, unit: 'Hộp 15 Gói (30 Miếng)', quantity: 1 }],
        }),
      ).rejects.toThrow(/Chi nhánh BR-001 không có tồn kho khả dụng/);
      expect(mockBatchModel.find).not.toHaveBeenCalled();
    });
  });

  describe('[Abnormal Values] Nhập số lượng âm, số lẻ thập phân hoặc thiếu đơn vị cơ sở', () => {
    it('Ném RpcException khi quantity không phải số nguyên dương và resolveBaseUnitLabel fallback an toàn', async () => {
      expect(resolveBaseUnitLabel({ name: 'Thuốc A' }, { unitName: 'Hộp lớn', exchangeValue: 10 })).toBe(
        'đơn vị cơ sở',
      );

      const med = {
        _id: '6a21a9a84f7acd1b57259761',
        name: 'Thuốc A',
        unit: 'Hộp',
        price: 50000,
        units: [{ unitName: 'Hộp', exchangeValue: 10, price: 50000, isBaseUnit: true }],
      };
      const { svc } = buildSalesServiceForCheckout({
        medicine: med,
        branchInvs: [
          {
            _id: 'inv-2',
            branchId: 'BR-001',
            medicineId: med._id,
            batchNo: 'LOT-01',
            stock: 100,
            status: 'ACTIVE',
            expDate: new Date(Date.now() + 86400000 * 60),
          },
        ],
      });

      await expect(
        svc.createSalesOrder({
          branchId: 'BR-001',
          type: 'RETAIL',
          paymentMethod: 'CASH',
          items: [{ medicineId: med._id, name: med.name, unit: 'Hộp', quantity: -2 }],
        }),
      ).rejects.toThrow(/phải là số nguyên dương/);
    });
  });
});

// Bộ kiểm thử chuẩn hóa mã lỗi RpcException cho processReturn & processExchange (FE-03 UC-28)
describe('SalesService - processReturn & processExchange (Standardized RpcException)', () => {
  const buildReturnService = (orderDoc: any, batchDoc: any = null) => {
    const mockSaleModel: any = {
      findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(orderDoc) }),
    };
    const mockBranchInvModel: any = {
      findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(batchDoc) }),
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(batchDoc ? [batchDoc] : []) }),
      }),
    };
    const mockMedicineModel: any = {
      findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      updateOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    const mockKafka: any = { connect: jest.fn(), emit: jest.fn() };

    const svc = new SalesService(
      mockSaleModel,
      {} as any,
      mockMedicineModel,
      {} as any,
      mockBranchInvModel,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      mockKafka,
    );

    return { svc, mockBranchInvModel, mockMedicineModel, mockKafka };
  };

  describe('[Normal Values]', () => {
    it('Hoàn tồn đúng số lượng cơ sở khi lý do CHANGE_OF_MIND và ghi nhận returns', async () => {
      const order: any = {
        _id: '65f0000000000000000000aa',
        branchId: 'BR-001',
        items: [
          {
            medicineId: '65f000000000000000000001',
            name: 'Paracetamol 500mg',
            unit: 'Vỉ',
            price: 10000,
            quantity: 2,
            exchangeValue: 10,
            returnedQuantity: 0,
            batches: [{ batchNo: 'LOT-01', quantity: 20 }],
          },
        ],
        returns: [],
        markModified: jest.fn(),
        save: jest.fn().mockResolvedValue(true),
      };
      const dbBatch = { stock: 5, status: 'ACTIVE', expDate: new Date(Date.now() + 86400000 * 120), save: jest.fn().mockResolvedValue(true) };
      const { svc, mockMedicineModel, mockKafka } = buildReturnService(order, dbBatch);

      const res = await svc.processReturn({
        salesOrderId: order._id,
        branchId: 'BR-001',
        role: 'pharmacist',
        soldBy: 'DS. Lan',
        items: [{ medicineId: '65f000000000000000000001', quantity: 1, reason: 'CHANGE_OF_MIND' }],
      });

      expect(res.success).toBe(true);
      expect(dbBatch.stock).toBe(15);
      expect(mockMedicineModel.updateOne).toHaveBeenCalledWith(
        { _id: '65f000000000000000000001' },
        { $inc: { stock: 10 } },
      );
      expect(mockKafka.emit).toHaveBeenCalledWith(
        'broadcast.inventory_updated',
        expect.objectContaining({ event: 'RETURN_COMPLETED', branchId: 'BR-001' }),
      );
    });
  });

  describe('[Boundary Values]', () => {
    it('Cho phép trả đúng toàn bộ số lượng đã mua (currentReturned + returnQuantity === quantity)', async () => {
      const order: any = {
        _id: '65f0000000000000000000ab',
        branchId: 'BR-001',
        items: [
          {
            medicineId: '65f000000000000000000002',
            name: 'Vitamin C',
            unit: 'Hộp',
            price: 30000,
            quantity: 2,
            exchangeValue: 1,
            returnedQuantity: 1,
            batches: [],
          },
        ],
        returns: [],
        markModified: jest.fn(),
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = buildReturnService(order);

      const res = await svc.processReturn({
        salesOrderId: order._id,
        branchId: 'BR-001',
        role: 'pharmacist',
        items: [{ medicineId: '65f000000000000000000002', quantity: 1, reason: 'DAMAGED' }],
      });

      expect(res.success).toBe(true);
      expect(order.items[0].returnedQuantity).toBe(2);
    });
  });

  describe('[Abnormal Values]', () => {
    it('Ném RpcException kèm statusCode 400 khi trả vượt số lượng đã mua, không hợp lệ hoặc không có trong hóa đơn', async () => {
      const order: any = {
        _id: '65f0000000000000000000ac',
        branchId: 'BR-001',
        items: [
          {
            medicineId: '65f000000000000000000003',
            name: 'Amoxicillin',
            unit: 'Hộp',
            price: 45000,
            quantity: 2,
            returnedQuantity: 0,
            batches: [],
          },
        ],
        returns: [],
      };
      const { svc } = buildReturnService(order);

      // 1. Vượt quá số lượng đã mua
      await expect(
        svc.processReturn({
          salesOrderId: order._id,
          branchId: 'BR-001',
          role: 'pharmacist',
          items: [{ medicineId: '65f000000000000000000003', quantity: 3, reason: 'CHANGE_OF_MIND' }],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 400 } });

      // 2. Số lượng <= 0
      await expect(
        svc.processReturn({
          salesOrderId: order._id,
          branchId: 'BR-001',
          role: 'pharmacist',
          items: [{ medicineId: '65f000000000000000000003', quantity: 0, reason: 'CHANGE_OF_MIND' }],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 400 } });

      // 3. Sản phẩm không nằm trong hóa đơn gốc
      await expect(
        svc.processReturn({
          salesOrderId: order._id,
          branchId: 'BR-001',
          role: 'pharmacist',
          items: [{ medicineId: '65f000000000000000009999', quantity: 1, reason: 'CHANGE_OF_MIND' }],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 400 } });
    });

    it('Chặn trả hàng chéo chi nhánh (statusCode 403) và không tìm thấy hóa đơn (statusCode 404)', async () => {
      const order: any = { _id: '65f0000000000000000000ad', branchId: 'BR-001', items: [] };
      const { svc } = buildReturnService(order);

      await expect(
        svc.processReturn({
          salesOrderId: order._id,
          branchId: 'BR-002',
          role: 'pharmacist',
          items: [],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });

      const { svc: svcMissing } = buildReturnService(null);
      await expect(
        svcMissing.processReturn({
          salesOrderId: '65f0000000000000000000ff',
          branchId: 'BR-001',
          role: 'pharmacist',
          items: [],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 404 } });
    });

    it('processExchange ném RpcException kèm statusCode 400 khi trả vượt số lượng và 404 khi thiếu thuốc mới', async () => {
      const order: any = {
        _id: '65f0000000000000000000ae',
        branchId: 'BR-001',
        items: [
          {
            medicineId: '65f000000000000000000004',
            name: 'Cetirizine',
            unit: 'Hộp',
            price: 25000,
            quantity: 1,
            returnedQuantity: 0,
            batches: [],
          },
        ],
      };
      const { svc } = buildReturnService(order);

      await expect(
        svc.processExchange({
          salesOrderId: order._id,
          branchId: 'BR-001',
          role: 'pharmacist',
          returnedItems: [{ medicineId: '65f000000000000000000004', quantity: 2, reason: 'CHANGE_OF_MIND' }],
          newItems: [],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 400 } });

      await expect(
        svc.processExchange({
          salesOrderId: order._id,
          branchId: 'BR-001',
          role: 'pharmacist',
          returnedItems: [],
          newItems: [{ medicineId: '65f000000000000000009998', quantity: 1 }],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 404 } });
    });
  });
});
