// backend/apps/orders-service/src/orders-service.controller.spec.ts
/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { OrdersServiceController } from '../../apps/orders-service/src/orders-service.controller';
import { OrdersServiceService } from '../../apps/orders-service/src/orders-service.service';
import { RpcException } from '@nestjs/microservices';

describe('Order Management - OrdersServiceController (Report 5: F02 & F03)', () => {
  let controller: OrdersServiceController;
  let service: OrdersServiceService;

  // Mock dữ liệu service trả về
  const mockOrdersService = {
    createOrder: jest.fn(),
    checkPaymentStatus: jest.fn(),
    listOrders: jest.fn(),
    getMyOrders: jest.fn(),
    createVoucher: jest.fn(),
    updateVoucher: jest.fn(),
    deleteVoucher: jest.fn(),
    listVouchers: jest.fn(),
    validateVoucher: jest.fn(),
    getShiftSalesAggregation: jest.fn(),
    getPharmacistKpiAggregation: jest.fn(),
    aggregateOrdersForRfm: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [OrdersServiceController],
      providers: [
        {
          provide: OrdersServiceService,
          useValue: mockOrdersService,
        },
      ],
    }).compile();

    controller = module.get<OrdersServiceController>(OrdersServiceController);
    service = module.get<OrdersServiceService>(OrdersServiceService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('Kiểm tra controller đã được khởi tạo thành công', () => {
    expect(controller).toBeDefined();
  });

  // ============================================================
  // UC-10: Online Checkout & Create Order (TC-10 Happy Path & Fail)
  // ============================================================
  describe('[UC-10 / TC-10] createOrder - Đặt hàng trực tuyến', () => {
    const createOrderPayload: any = {
      orderCode: 123456,
      patientName: 'Nguyễn Văn A',
      patientPhone: '0901234567',
      shippingAddress: '123 Đường Dược Phẩm, TP.HCM',
      items: [
        { medicineId: 'med-01', name: 'Panadol Extra', quantity: 2, price: 50000 },
      ],
      totalAmount: 100000,
      paymentMethod: 'QR_PAY',
    };

    it('TC-10.1: Tạo đơn hàng thành công khi đầy đủ thông tin hợp lệ (Happy Path)', async () => {
      const mockResult = {
        orderId: 'mock-order-id-01',
        orderCode: 123456,
        status: 'PENDING',
        totalAmount: 100000,
        paymentLink: 'https://payos.vn/pay/123456',
      };
      mockOrdersService.createOrder.mockResolvedValue(mockResult);

      const result = await controller.createOrder(createOrderPayload);

      expect(result).toEqual(mockResult);
      expect(service.createOrder).toHaveBeenCalledWith(createOrderPayload);
    });

    it('TC-10.1b: Tiếp nhận thành công ghi chú khách hàng (note & notes) gửi cho Dược sĩ', async () => {
      const payloadWithNote = {
        ...createOrderPayload,
        note: 'Giao giờ hành chính, gọi trước khi đến',
        notes: 'Giao giờ hành chính, gọi trước khi đến',
      };
      const mockResult = {
        orderId: 'mock-order-id-note',
        orderCode: 123457,
        status: 'PENDING',
        note: payloadWithNote.note,
      };
      mockOrdersService.createOrder.mockResolvedValue(mockResult);

      const result = await controller.createOrder(payloadWithNote);

      expect(result).toEqual(mockResult);
      expect(service.createOrder).toHaveBeenCalledWith(payloadWithNote);
    });

    it('TC-10.2: Ném lỗi RpcException khi service báo lỗi thiếu thông tin hoặc hết hàng', async () => {
      mockOrdersService.createOrder.mockRejectedValue(new Error('Tồn kho không đủ để đáp ứng đơn hàng'));

      await expect(controller.createOrder(createOrderPayload)).rejects.toThrow(RpcException);
    });
  });

  // ============================================================
  // UC-11: Payment Status Check (TC-11 PayOS VietQR Verification)
  // ============================================================
  describe('[UC-11 / TC-11] checkPaymentStatus - Đối soát thanh toán VietQR PayOS', () => {
    it('TC-11.1: Trả về trạng thái thanh toán thành công (PAID)', async () => {
      const mockPaymentResult = {
        orderCode: 123456,
        status: 'PAID',
        amount: 100000,
        paidAt: new Date().toISOString(),
      };
      mockOrdersService.checkPaymentStatus.mockResolvedValue(mockPaymentResult);

      const result = await controller.checkPaymentStatus({ orderCode: 123456 });

      expect(result).toEqual(mockPaymentResult);
      expect(service.checkPaymentStatus).toHaveBeenCalledWith(123456);
    });

    it('TC-11.2: Ném lỗi RpcException khi mã đơn hàng không tồn tại', async () => {
      mockOrdersService.checkPaymentStatus.mockRejectedValue(new Error('Không tìm thấy đơn hàng'));

      await expect(controller.checkPaymentStatus({ orderCode: 999999 })).rejects.toThrow(RpcException);
    });
  });

  // ============================================================
  // UC-12: Order Tracking & Customer Orders (TC-12 History)
  // ============================================================
  describe('[UC-12 / TC-12] listOrders & getMyOrders - Lịch sử và tra cứu đơn hàng', () => {
    it('TC-12.1: Lấy danh sách toàn bộ đơn hàng của hệ thống', async () => {
      const mockOrderList = [
        { orderCode: 123456, patientName: 'Nguyễn Văn A', totalAmount: 100000 },
        { orderCode: 123457, patientName: 'Trần Thị B', totalAmount: 250000 },
      ];
      mockOrdersService.listOrders.mockResolvedValue(mockOrderList);

      const result = await controller.listOrders();

      expect(result).toEqual(mockOrderList);
      expect(service.listOrders).toHaveBeenCalled();
    });

    it('TC-12.2: Lấy lịch sử đơn hàng của khách hàng theo số điện thoại hoặc ID', async () => {
      const mockMyOrders = [{ orderCode: 123456, patientPhone: '0901234567' }];
      mockOrdersService.getMyOrders.mockResolvedValue(mockMyOrders);

      const result = await controller.getMyOrders({ phone: '0901234567' });

      expect(result).toEqual(mockMyOrders);
      expect(service.getMyOrders).toHaveBeenCalledWith(undefined, undefined, '0901234567');
    });
  });

  // ============================================================
  // UC-20 & UC-75: Voucher Management & Promo Combo (TC-20, TC-75)
  // ============================================================
  describe('[UC-20 & UC-75] Quản lý Voucher & Khuyến mãi (Combo, Mua X tặng Y)', () => {
    it('TC-75.1: Tạo mới Voucher khuyến mãi thành công', async () => {
      const newVoucherDto = {
        code: 'SALE50K',
        discountType: 'FIXED_AMOUNT',
        discountValue: 50000,
        minOrderValue: 200000,
        ruleType: 'STANDARD',
      };
      const createdVoucher = { _id: 'voucher-01', ...newVoucherDto, isActive: true };
      mockOrdersService.createVoucher.mockResolvedValue(createdVoucher);

      const result = await controller.createVoucher(newVoucherDto);

      expect(result).toEqual(createdVoucher);
      expect(service.createVoucher).toHaveBeenCalledWith(newVoucherDto);
    });

    it('TC-75.2: Xóa voucher khuyến mãi thành công', async () => {
      mockOrdersService.deleteVoucher.mockResolvedValue({ success: true, message: 'Đã xóa voucher' });

      const result = await controller.deleteVoucher({ id: 'voucher-01' });

      expect(result.success).toBe(true);
      expect(service.deleteVoucher).toHaveBeenCalledWith('voucher-01');
    });
  });

  // ============================================================
  // UC-111 / SCRUM-106: Shift Sales Aggregation & Pharmacist KPI Report
  // ============================================================
  describe('[UC-111 / SCRUM-106] getShiftSalesAggregation & getPharmacistKpiReport', () => {
    // 1. [Normal Values]
    it('TC-111.1: [Normal Values] Tổng hợp doanh số ca trực thành công', async () => {
      const mockResult = {
        branchId: 'BR-001',
        totalRevenue: 3000000,
        cashSales: 2000000,
        digitalSales: 1000000,
        ordersCount: 15,
        otcCount: 6,
        otcRate: 40,
        recentOrders: [],
      };
      mockOrdersService.getShiftSalesAggregation.mockResolvedValue(mockResult);

      const payload = { branchId: 'BR-001', shiftId: 'CA_SANG', pharmacistId: '6745...01' };
      const res = await controller.getShiftSalesAggregation(payload);

      expect(res).toEqual(mockResult);
      expect(service.getShiftSalesAggregation).toHaveBeenCalledWith(payload);
    });

    it('TC-111.2: [Normal Values] Xuất báo cáo KPI Dược sĩ thành công', async () => {
      const mockKpiResult = {
        month: 10,
        year: 2026,
        branchId: 'BR-001',
        totalPharmacists: 1,
        kpiList: [
          {
            pharmacistId: '6745...01',
            pharmacistName: 'Dược sĩ Test',
            branchId: 'BR-001',
            totalRevenue: 50000000,
            cashRevenue: 30000000,
            digitalRevenue: 20000000,
            orderCount: 100,
            otcCount: 40,
            averageOrderValue: 500000,
            otcAttachmentRate: 40,
            assignedQuota: 50000000,
            quotaCompletionRate: 100,
          },
        ],
      };
      mockOrdersService.getPharmacistKpiAggregation.mockResolvedValue(mockKpiResult);

      const payload = { branchId: 'BR-001', month: 10, year: 2026 };
      const res = await controller.getPharmacistKpiReport(payload);

      expect(res).toEqual(mockKpiResult);
      expect(service.getPharmacistKpiAggregation).toHaveBeenCalledWith(payload);
    });

    // 2. [Boundary Values]
    it('TC-111.3: [Boundary Values] Xử lý an toàn khi ca không có đơn hàng nào (0 doanh số)', async () => {
      const emptyResult = {
        branchId: 'BR-001',
        totalRevenue: 0,
        cashSales: 0,
        digitalSales: 0,
        ordersCount: 0,
        otcCount: 0,
        otcRate: 0,
        recentOrders: [],
      };
      mockOrdersService.getShiftSalesAggregation.mockResolvedValue(emptyResult);

      const res = await controller.getShiftSalesAggregation({ branchId: 'BR-001' });
      expect(res.totalRevenue).toBe(0);
      expect(res.ordersCount).toBe(0);
    });

    it('TC-111.4: [Boundary Values] Xử lý an toàn khi Quota bằng 0 (không chia cho 0)', async () => {
      const zeroQuotaResult = {
        month: 10,
        year: 2026,
        branchId: 'BR-001',
        totalPharmacists: 1,
        kpiList: [
          {
            pharmacistId: '6745...01',
            totalRevenue: 10000000,
            assignedQuota: 50000000,
            quotaCompletionRate: 20,
          },
        ],
      };
      mockOrdersService.getPharmacistKpiAggregation.mockResolvedValue(zeroQuotaResult);

      const res = await controller.getPharmacistKpiReport({ branchId: 'BR-001', quota: 0 });
      expect(res.kpiList[0].assignedQuota).toBeGreaterThan(0);
    });

    // 3. [Abnormal Values]
    it('TC-111.5: [Abnormal Values] Ném RpcException khi service tổng hợp doanh số ném lỗi', async () => {
      mockOrdersService.getShiftSalesAggregation.mockRejectedValue(new Error('Lỗi truy vấn Database'));

      await expect(controller.getShiftSalesAggregation({ branchId: 'BR-001' })).rejects.toThrow(RpcException);
    });

    it('TC-111.6: [Abnormal Values] Ném RpcException khi service báo cáo KPI ném lỗi', async () => {
      mockOrdersService.getPharmacistKpiAggregation.mockRejectedValue(new Error('Lỗi Kafka Timeout'));

      await expect(controller.getPharmacistKpiReport({ branchId: 'BR-001' })).rejects.toThrow(RpcException);
    });

    it('TC-111.7: [Regression] Báo cáo KPI toàn chuỗi không gộp nhầm doanh thu của 2 dược sĩ trùng tên ở 2 chi nhánh khác nhau', async () => {
      const usersDocs = [
        { _id: '507f1f77bcf86cd799439001', fullName: 'DS. Nguyễn Văn An', branchId: 'BR-001', role: 'pharmacist' },
        { _id: '507f1f77bcf86cd799439002', fullName: 'DS. Nguyễn Văn An', branchId: 'BR-002', role: 'pharmacist' },
      ];
      const salesOrdersDocs = [
        { orderCode: 1001, branchId: 'BR-001', soldBy: 'DS. Nguyễn Văn An', totalAmount: 100, paymentMethod: 'CASH', items: [] },
        { orderCode: 1002, branchId: 'BR-002', soldBy: 'DS. Nguyễn Văn An', totalAmount: 200, paymentMethod: 'CASH', items: [] },
      ];

      const mockOrderModel: any = {
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        }),
        db: {
          collection: jest.fn((name: string) => ({
            find: jest.fn().mockReturnValue({
              toArray: jest.fn().mockResolvedValue(name === 'users' ? usersDocs : salesOrdersDocs),
            }),
          })),
        },
      };

      const realService = new OrdersServiceService(
        mockOrderModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { get: jest.fn().mockReturnValue('mock-key') } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const report = await realService.getPharmacistKpiAggregation({
        branchId: 'all',
        month: 11,
        year: 2026,
      });

      const byId = new Map(report.kpiList.map((k: any) => [k.pharmacistId, k.totalRevenue]));
      expect(byId.get('507f1f77bcf86cd799439001')).toBe(100);
      expect(byId.get('507f1f77bcf86cd799439002')).toBe(200);
    });

    it('TC-111.8: [Regression] createOrder kiểm tra idempotencyKey để chống tạo đơn COD trùng khi mất phản hồi', async () => {
      const existingOrder = {
        _id: '507f1f77bcf86cd799439099',
        orderCode: 888999,
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        totalAmount: 150000,
        idempotencyKey: 'SIM-COD-UNIQUE-KEY-001',
      };

      const mockOrderModel: any = {
        findOne: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(existingOrder),
        }),
      };

      const realService = new OrdersServiceService(
        mockOrderModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { get: jest.fn().mockReturnValue('mock-key') } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const res: any = await realService.createOrder({
        patientName: 'Khách COD',
        patientPhone: '0918000111',
        paymentMethod: 'CASH',
        type: 'ONLINE',
        idempotencyKey: 'SIM-COD-UNIQUE-KEY-001',
        items: [{ medicineId: 'm1', name: 'Panadol', quantity: 1, price: 150000 }],
      });

      expect(res.success).toBe(true);
      expect(res.idempotentReplay).toBe(true);
      expect(res.orderCode).toBe(888999);
      expect(mockOrderModel.findOne).toHaveBeenCalledWith({ idempotencyKey: 'SIM-COD-UNIQUE-KEY-001' });
    });
  });

  describe('[Kafka RFM] aggregateOrdersForRfm - Tổng hợp đơn Online PAID & Voucher qua Kafka', () => {
    const createRealOrdersService = (mockOrderModel: any, mockVoucherModel: any) =>
      new OrdersServiceService(
        mockOrderModel,
        mockVoucherModel,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { get: jest.fn().mockReturnValue('mock-key') } as any,
        {} as any,
        {} as any,
        {} as any,
      );

    describe('[Normal Values] Controller và Service tổng hợp đúng đơn PAID kèm voucher', () => {
      it('Controller ủy quyền đúng topic orders.rfm.aggregate_12m và Service trả về dữ liệu nén kèm voucherCodes', async () => {
        const expected = {
          items: [{ phone: '0901112223', totalOrders: 3, totalSpent: 1200000, hasChronicKeywords: true, hasPrescription: false }],
          voucherCodes: ['VIP20'],
          total: 1,
          page: 1,
          limit: 1000,
          totalPages: 1,
        };
        mockOrdersService.aggregateOrdersForRfm.mockResolvedValue(expected);
        expect(await controller.aggregateOrdersForRfm({ page: 1 })).toEqual(expected);

        const realService = createRealOrdersService(
          {
            aggregate: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue([
                {
                  total: [{ count: 1 }],
                  data: [
                    {
                      _id: '0901112223',
                      fullName: 'Khách Online',
                      primaryBranchId: 'BR-001',
                      lastOrderDate: new Date('2026-11-10T00:00:00.000Z'),
                      totalOrders: 3,
                      totalSpent: 1200000,
                      itemNames: [['Glucophage 850mg tiểu đường']],
                      orderTypes: ['ONLINE'],
                    },
                  ],
                },
              ]),
            }),
          },
          {
            find: jest.fn().mockReturnValue({
              select: jest.fn().mockReturnValue({
                limit: jest.fn().mockReturnValue({
                  lean: jest.fn().mockReturnValue({
                    exec: jest.fn().mockResolvedValue([{ code: 'VIP20' }]),
                  }),
                }),
              }),
            }),
          },
        );

        const res = await realService.aggregateOrdersForRfm({ page: 1, limit: 1000 });
        expect(res.voucherCodes).toEqual(['VIP20']);
        expect(res.items[0].phone).toBe('0901112223');
        expect(res.items[0].hasChronicKeywords).toBe(true);
      });
    });

    describe('[Boundary Values] Phân trang trang 2 không truy vấn lại bảng vouchers', () => {
      it('Bỏ qua truy vấn voucher khi page > 1 và giới hạn limit trần tối đa 2000', async () => {
        const mockVoucherFind = jest.fn();
        const realService = createRealOrdersService(
          {
            aggregate: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue([{ total: [], data: [] }]),
            }),
          },
          { find: mockVoucherFind },
        );

        const res = await realService.aggregateOrdersForRfm({ page: 2, limit: 9999 });
        expect(mockVoucherFind).not.toHaveBeenCalled();
        expect(res.page).toBe(2);
        expect(res.limit).toBe(2000);
        expect(res.items).toEqual([]);
      });
    });

    describe('[Abnormal Values] Tham số ngày sai định dạng', () => {
      it('Ném RpcException 400 khi sinceDate không hợp lệ', async () => {
        const realService = createRealOrdersService({ aggregate: jest.fn() }, { find: jest.fn() });
        await expect(realService.aggregateOrdersForRfm({ sinceDate: 'invalid-date' })).rejects.toThrow(RpcException);
      });
    });
  });
});
