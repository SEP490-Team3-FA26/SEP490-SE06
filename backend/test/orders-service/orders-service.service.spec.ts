import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { OrdersServiceService } from '../../apps/orders-service/src/orders-service.service';
import { Order } from '../../apps/orders-service/src/orders/order.schema';
import { Voucher } from '../../apps/orders-service/src/vouchers/schemas/voucher.schema';
import { Expense } from '../../apps/orders-service/src/finance/schemas/expense.schema';
import { PaymentWebhookLog } from '../../apps/orders-service/src/payments/schemas/payment-webhook-log.schema';
import { PaymentReconciliation } from '../../apps/orders-service/src/payments/schemas/payment-reconciliation.schema';
import { PaymentVoucher } from '../../apps/orders-service/src/finance/schemas/payment-voucher.schema';
import { MarketingCampaign } from '../../apps/orders-service/src/vouchers/schemas/marketing-campaign.schema';

// Bộ kiểm thử đơn vị cho phân trang và giới hạn kích thước gói tin Kafka trong OrdersServiceService
describe('OrdersServiceService - Pagination & Kafka Ceiling', () => {
  let service: OrdersServiceService;
  let mockOrderModel: any;
  let mockSalesCollection: any;

  // Hàm tạo chuỗi query mock của Mongoose (find -> sort -> skip -> limit -> lean -> exec)
  const createFindChain = (result: any[]) => {
    const chain: any = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(result),
    };
    return chain;
  };

  beforeEach(async () => {
    mockSalesCollection = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        toArray: jest.fn().mockResolvedValue([]),
      }),
    };

    mockOrderModel = {
      find: jest.fn().mockReturnValue(createFindChain([])),
      countDocuments: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      }),
      db: {
        collection: jest.fn().mockReturnValue(mockSalesCollection),
      },
    };

    const emptyModel = {};
    const mockKafkaClient = {
      emit: jest.fn(),
      send: jest.fn(),
      subscribeToResponseOf: jest.fn(),
      connect: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersServiceService,
        { provide: getModelToken(Order.name), useValue: mockOrderModel },
        { provide: getModelToken(Voucher.name), useValue: emptyModel },
        { provide: getModelToken(Expense.name), useValue: emptyModel },
        { provide: getModelToken(PaymentWebhookLog.name), useValue: emptyModel },
        { provide: getModelToken(PaymentReconciliation.name), useValue: emptyModel },
        { provide: getModelToken(PaymentVoucher.name), useValue: emptyModel },
        { provide: getModelToken(MarketingCampaign.name), useValue: emptyModel },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => `mock-${key}`),
          },
        },
        { provide: 'INVENTORY_SERVICE', useValue: mockKafkaClient },
        { provide: 'USER_SERVICE', useValue: mockKafkaClient },
        { provide: 'AUTH_SERVICE', useValue: mockKafkaClient },
      ],
    }).compile();

    service = module.get<OrdersServiceService>(OrdersServiceService);
  });

  // =========================================================================
  // 1. [Normal Values] - Luồng nghiệp vụ chuẩn
  // =========================================================================
  describe('[Normal Values]', () => {
    it('nên trả về danh sách đơn hàng có phân trang mặc định (page=1, limit=20) và dùng lean()', async () => {
      const sampleOrders = [{ orderCode: 1001, totalAmount: 150000 }];
      const chain = createFindChain(sampleOrders);
      mockOrderModel.find.mockReturnValue(chain);
      mockOrderModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(45),
      });

      const res = await service.listOrders();

      expect(mockOrderModel.find).toHaveBeenCalledWith({});
      expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(20);
      expect(chain.lean).toHaveBeenCalled();
      expect(res).toEqual({
        data: sampleOrders,
        total: 45,
        page: 1,
        limit: 20,
        totalPages: 3,
      });
    });

    it('nên lọc đúng theo branchId và paymentStatus khi truyền tham số hợp lệ', async () => {
      const chain = createFindChain([]);
      mockOrderModel.find.mockReturnValue(chain);
      mockOrderModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });

      await service.listOrders({
        page: 2,
        limit: 15,
        branchId: 'BR-001',
        paymentStatus: 'PAID',
      });

      expect(mockOrderModel.find).toHaveBeenCalledWith({
        branchId: 'BR-001',
        paymentStatus: 'PAID',
      });
      expect(chain.skip).toHaveBeenCalledWith(15);
      expect(chain.limit).toHaveBeenCalledWith(15);
    });
  });

  // =========================================================================
  // 2. [Boundary Values] - Giá trị biên & trần chống tràn tải Kafka
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('nên ép trần limit tối đa là 100 khi client truyền limit > 100', async () => {
      const chain = createFindChain([]);
      mockOrderModel.find.mockReturnValue(chain);
      mockOrderModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(500),
      });

      const res = await service.listOrders({ page: 1, limit: 9999 });

      expect(chain.limit).toHaveBeenCalledWith(100);
      expect(res.limit).toBe(100);
      expect(res.totalPages).toBe(5);
    });

    it('nên chấp nhận giá trị biên nhỏ nhất page=1 và limit=1', async () => {
      const chain = createFindChain([{ orderCode: 2002 }]);
      mockOrderModel.find.mockReturnValue(chain);
      mockOrderModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });

      const res = await service.listOrders({ page: 1, limit: 1 });

      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(1);
      expect(res.totalPages).toBe(1);
    });

    it('nên áp dụng giới hạn limit(100) cho getMyOrders để tránh tràn gói tin Kafka', async () => {
      const chain = createFindChain([]);
      mockOrderModel.find.mockReturnValue(chain);

      await service.getMyOrders('user-123', 'Nguyen Van A', '0912345678');

      expect(chain.limit).toHaveBeenCalledWith(100);
      expect(mockSalesCollection.find().limit).toHaveBeenCalledWith(100);
    });
  });

  // =========================================================================
  // 3. [Abnormal Values] - Dữ liệu dị thường, âm, NaN, rỗng
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('nên fallback về page=1 và limit=20 khi truyền số âm, 0 hoặc NaN', async () => {
      const chain = createFindChain([]);
      mockOrderModel.find.mockReturnValue(chain);
      mockOrderModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });

      const res = await service.listOrders({
        page: -5,
        limit: Number.NaN,
        branchId: '   ',
        paymentStatus: '',
      });

      expect(mockOrderModel.find).toHaveBeenCalledWith({});
      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(20);
      expect(res.page).toBe(1);
      expect(res.limit).toBe(20);
      expect(res.totalPages).toBe(1);
    });

    it('nên trả về mảng rỗng khi getMyOrders nhận userId rỗng', async () => {
      const res = await service.getMyOrders('   ');
      expect(res).toEqual([]);
      expect(mockOrderModel.find).not.toHaveBeenCalled();
    });
  });
});
