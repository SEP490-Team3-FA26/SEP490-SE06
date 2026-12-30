import { Test, TestingModule } from '@nestjs/testing';
import { SalesController } from '../../../apps/inventory-service/src/sales/sales.controller';
import { SalesService } from '../../../apps/inventory-service/src/sales/sales.service';
import { RpcException } from '@nestjs/microservices';

describe('SalesController', () => {
  let controller: SalesController;
  let service: SalesService;

  const mockSalesService = {
    getPrescriptionByCode: jest.fn(),
    listPrescriptions: jest.fn(),
    createSalesOrder: jest.fn(),
    listSalesOrders: jest.fn(),
    getSalesOrderById: jest.fn(),
    processReturn: jest.fn(),
    processExchange: jest.fn(),
    getStaffSalesRevenue: jest.fn(),
    aggregateSalesOrdersForRfm: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SalesController],
      providers: [
        {
          provide: SalesService,
          useValue: mockSalesService,
        },
      ],
    }).compile();

    controller = module.get<SalesController>(SalesController);
    service = module.get<SalesService>(SalesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getPrescriptionByCode', () => {
    it('should return prescription detail on success', async () => {
      const mockResult = { prescriptionCode: 'PRX-01', patientName: 'John Doe' };
      mockSalesService.getPrescriptionByCode.mockResolvedValue(mockResult);

      const result = await controller.getPrescriptionByCode({ code: 'PRX-01' });
      expect(result).toBe(mockResult);
      expect(service.getPrescriptionByCode).toHaveBeenCalledWith('PRX-01', undefined);
    });

    it('should throw RpcException if service throws error', async () => {
      mockSalesService.getPrescriptionByCode.mockRejectedValue(new Error('DB error'));
      await expect(controller.getPrescriptionByCode({ code: 'PRX-01' })).rejects.toThrow(RpcException);
    });
  });

  describe('listPrescriptions', () => {
    it('should return list of prescriptions', async () => {
      const mockResult = [{ prescriptionCode: 'PRX-01' }];
      mockSalesService.listPrescriptions.mockResolvedValue(mockResult);

      const result = await controller.listPrescriptions();
      expect(result).toBe(mockResult);
      expect(service.listPrescriptions).toHaveBeenCalled();
    });
  });

  describe('createSalesOrder', () => {
    it('should create sales order and deduct stock', async () => {
      const mockResult = { success: true, message: 'Deduct success' };
      mockSalesService.createSalesOrder.mockResolvedValue(mockResult);

      const payload = { type: 'RETAIL', items: [] };
      const result = await controller.createSalesOrder(payload);
      expect(result).toBe(mockResult);
      expect(service.createSalesOrder).toHaveBeenCalledWith(payload);
    });
  });

  describe('listSalesOrders', () => {
    it('should return list of sales orders matching query', async () => {
      const mockResult = [{ _id: 'order-1', patientPhone: '09999999' }];
      mockSalesService.listSalesOrders.mockResolvedValue(mockResult);

      const result = await controller.listSalesOrders({ search: '09999999', branchId: 'BR-001', role: 'branch' });
      expect(result).toBe(mockResult);
      expect(service.listSalesOrders).toHaveBeenCalledWith('09999999', undefined, 'BR-001', 'branch');
    });
  });

  describe('getSalesOrderById', () => {
    it('should fetch sales order by database ID', async () => {
      const mockResult = { _id: 'order-1', totalAmount: 15000 };
      mockSalesService.getSalesOrderById.mockResolvedValue(mockResult);

      const result = await controller.getSalesOrderById({ id: 'order-1' });
      expect(result).toBe(mockResult);
      expect(service.getSalesOrderById).toHaveBeenCalledWith('order-1');
    });
  });

  describe('processReturn', () => {
    it('should return items and update inventory selected batches', async () => {
      const mockResult = { success: true, message: 'Returned items successfully' };
      mockSalesService.processReturn.mockResolvedValue(mockResult);

      const payload = { salesOrderId: 'order-1', items: [] };
      const result = await controller.processReturn(payload);
      expect(result).toBe(mockResult);
      expect(service.processReturn).toHaveBeenCalledWith(payload);
    });
  });

  describe('processExchange', () => {
    it('should execute exchange new items and return old items', async () => {
      const mockResult = { success: true, message: 'Exchanged successfully' };
      mockSalesService.processExchange.mockResolvedValue(mockResult);

      const payload = { salesOrderId: 'order-1', returnedItems: [], newItems: [] };
      const result = await controller.processExchange(payload);
      expect(result).toBe(mockResult);
      expect(service.processExchange).toHaveBeenCalledWith(payload);
    });
  });

  describe('Kafka Cross-Service Endpoints (Payroll Revenue & POS RFM Aggregation)', () => {
    const createRealSalesService = (mockSaleAggregate: jest.Mock) =>
      new SalesService(
        { aggregate: mockSaleAggregate } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

    describe('[Normal Values] Controller & Service luồng chuẩn', () => {
      it('Controller ủy quyền đúng cho getStaffSalesRevenue và aggregateSalesOrdersForRfm', async () => {
        const revResult = { 'emp-1': 50000000 };
        const rfmResult = { items: [{ phone: '0901234567', totalOrders: 2, totalSpent: 300000 }], total: 1, page: 1, limit: 1000, totalPages: 1 };
        mockSalesService.getStaffSalesRevenue.mockResolvedValue(revResult);
        mockSalesService.aggregateSalesOrdersForRfm.mockResolvedValue(rfmResult);

        expect(await controller.getStaffSalesRevenue({ branchId: 'BR-001', employees: [] })).toEqual(revResult);
        expect(await controller.aggregateSalesOrdersForRfm({ page: 1, limit: 1000 })).toEqual(rfmResult);
      });

      it('SalesService.getStaffSalesRevenue tách chính xác doanh số theo pharmacistId và soldBy duy nhất không trùng lắp', async () => {
        const mockAgg = jest
          .fn()
          .mockReturnValueOnce({ exec: jest.fn().mockResolvedValue([{ _id: 'emp-1', revenue: 30000000 }]) })
          .mockReturnValueOnce({ exec: jest.fn().mockResolvedValue([{ _id: 'Dược sĩ An', revenue: 20000000 }, { _id: 'Dược sĩ Trùng', revenue: 10000000 }]) });
        const realService = createRealSalesService(mockAgg);

        const res = await realService.getStaffSalesRevenue({
          branchId: 'BR-001',
          startDate: '2026-10-01T00:00:00.000Z',
          endDate: '2026-10-31T23:59:59.999Z',
          employees: [
            { empId: 'emp-1', fullName: 'Dược sĩ An', isUniqueNameInBranch: true },
            { empId: 'emp-2', fullName: 'Dược sĩ Trùng', isUniqueNameInBranch: false },
          ],
        });

        expect(res['emp-1']).toBe(50000000);
        expect(res['emp-2']).toBe(0);
      });

      it('SalesService.aggregateSalesOrdersForRfm nén cờ hasChronicKeywords & hasPrescription giữ payload < 1MB', async () => {
        const mockAgg = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([
            {
              total: [{ count: 1 }],
              data: [
                {
                  _id: '0909888777',
                  fullName: 'Bệnh Nhân Tim Mạch',
                  primaryBranchId: 'BR-001',
                  lastOrderDate: new Date('2026-11-01T10:00:00.000Z'),
                  totalOrders: 3,
                  totalSpent: 900000,
                  itemNames: [['Thuốc huyết áp Amlodipine 5mg']],
                  orderTypes: ['PRESCRIPTION'],
                },
              ],
            },
          ]),
        });
        const realService = createRealSalesService(mockAgg);

        const res = await realService.aggregateSalesOrdersForRfm({ page: 1, limit: 1000 });
        expect(res.total).toBe(1);
        expect(res.items[0].phone).toBe('0909888777');
        expect(res.items[0].hasChronicKeywords).toBe(true);
        expect(res.items[0].hasPrescription).toBe(true);
        expect((res.items[0] as any).itemNames).toBeUndefined();
      });
    });

    describe('[Boundary Values] Danh sách nhân viên rỗng hoặc trang RFM trống', () => {
      it('Trả về {} ngay khi danh sách employees rỗng và trả items rỗng khi không có đơn POS', async () => {
        const mockAgg = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([{ total: [], data: [] }]),
        });
        const realService = createRealSalesService(mockAgg);

        const revRes = await realService.getStaffSalesRevenue({
          branchId: 'BR-001',
          startDate: '2026-10-01T00:00:00.000Z',
          endDate: '2026-10-31T23:59:59.999Z',
          employees: [],
        });
        expect(revRes).toEqual({});
        expect(mockAgg).not.toHaveBeenCalled();

        const rfmRes = await realService.aggregateSalesOrdersForRfm({ page: 1, limit: 500 });
        expect(rfmRes.items).toEqual([]);
        expect(rfmRes.totalPages).toBe(1);
      });
    });

    describe('[Abnormal Values] Tham số sai định dạng ném RpcException chuẩn 400', () => {
      it('Ném RpcException khi thiếu branchId, ngày bắt đầu > ngày kết thúc hoặc sinceDate sai định dạng', async () => {
        const realService = createRealSalesService(jest.fn());

        await expect(
          realService.getStaffSalesRevenue({
            branchId: '',
            startDate: '2026-10-01',
            endDate: '2026-10-31',
            employees: [{ empId: 'e1', fullName: 'A' }],
          }),
        ).rejects.toThrow(RpcException);

        await expect(
          realService.getStaffSalesRevenue({
            branchId: 'BR-001',
            startDate: '2026-10-31',
            endDate: '2026-10-01',
            employees: [{ empId: 'e1', fullName: 'A' }],
          }),
        ).rejects.toThrow(RpcException);

        await expect(
          realService.aggregateSalesOrdersForRfm({ sinceDate: 'not-a-valid-date' }),
        ).rejects.toThrow(RpcException);
      });
    });
  });
});
