import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { PurchaseOrderController } from './purchase-order.controller';
import { PrescriptionController } from './prescription.controller';
import { RecommendationController } from './recommendation.controller';
import { FeedbackController } from './feedback.controller';
import { ProductReviewController } from './product-review.controller';
import { OrderController } from './order.controller';
import { InventoryTransactionController } from './inventory-transaction.controller';
import { MarketingCampaignController } from './marketing-campaign.controller';
import { PurchaseRequisitionController } from './purchase-requisition.controller';
import { RfqController } from './rfq.controller';
import { StockTransferController } from './stock-transfer.controller';
import { SupplierController } from './supplier.controller';
import { SupplierCreditController } from './supplier-credit.controller';
import { SensorController } from './sensor.controller';
import { SalesController } from './sales.controller';
import { GoodsReceiptController } from './goods-receipt.controller';
import { ReportController } from './report.controller';
import { PricingGatewayController } from './pricing.controller';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { HttpStatus } from '@nestjs/common';
import { of } from 'rxjs';

describe('API Gateway P0/P1 Auth Hardening', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe('AuthController.demoToken (P0)', () => {
    const createAuthCtrl = () => {
      const jwtService = { sign: jest.fn().mockReturnValue('signed-dev-jwt') };
      const ctrl = Object.create(AuthController.prototype) as AuthController;
      (ctrl as any).jwtService = jwtService;
      return { ctrl, jwtService };
    };

    it('[Normal Values] cho phép demoToken khi môi trường dev và bật rõ ENABLE_DEMO_TOKEN=true', async () => {
      process.env = { ...originalEnv, NODE_ENV: 'development', ENABLE_DEMO_TOKEN: 'true' };
      const { ctrl, jwtService } = createAuthCtrl();
      const res = await ctrl.demoToken('pharmacist');
      expect(jwtService.sign).toHaveBeenCalledTimes(1);
      expect(res.access_token).toBe('signed-dev-jwt');
    });

    it('[Boundary Values] mặc định không có cờ ENABLE_DEMO_TOKEN phải từ chối 403', async () => {
      process.env = { ...originalEnv, NODE_ENV: 'development' };
      delete process.env.ENABLE_DEMO_TOKEN;
      const { ctrl } = createAuthCtrl();
      await expect(ctrl.demoToken('admin')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('[Abnormal Values] môi trường production dù bật ENABLE_DEMO_TOKEN=true vẫn phải chặn 403', async () => {
      process.env = { ...originalEnv, NODE_ENV: 'production', ENABLE_DEMO_TOKEN: 'true' };
      const { ctrl } = createAuthCtrl();
      await expect(ctrl.demoToken('admin')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('Metadata guards cho PurchaseOrderController & PrescriptionController (P1)', () => {
    it('[Normal Values] GET PO và GET đơn thuốc bắt buộc JwtAuthGuard (PO có thêm RolesGuard)', () => {
      const poListGuards = Reflect.getMetadata('__guards__', PurchaseOrderController.prototype.listPurchaseOrders);
      const poDetailGuards = Reflect.getMetadata('__guards__', PurchaseOrderController.prototype.getPurchaseOrderById);
      const rxListGuards = Reflect.getMetadata('__guards__', PrescriptionController.prototype.listPrescriptions);
      const rxDetailGuards = Reflect.getMetadata('__guards__', PrescriptionController.prototype.getPrescriptionByCode);

      expect(poListGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(poDetailGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(rxListGuards).toEqual(expect.arrayContaining([JwtAuthGuard]));
      expect(rxDetailGuards).toEqual(expect.arrayContaining([JwtAuthGuard]));
    });
  });

  describe('RecommendationController - bảo vệ lịch sử tìm kiếm cá nhân', () => {
    const createRecCtrl = () => {
      const inventoryClient = {
        send: jest.fn().mockReturnValue(of(['paracetamol'])),
        emit: jest.fn(),
      };
      return {
        ctrl: new RecommendationController(inventoryClient as any),
        inventoryClient,
      };
    };

    it('[Normal Values] cho phép ẩn danh khi chỉ dùng deviceId và cho phép chủ tài khoản xem/xóa đúng SĐT của mình', async () => {
      const { ctrl, inventoryClient } = createRecCtrl();
      const anonRes = await ctrl.getRecentSearches({}, undefined, undefined, 'device-abc');
      expect(anonRes).toEqual(['paracetamol']);

      const ownerReq = { user: { sub: 'u1', role: 'user', phone: '0912345678' } };
      await ctrl.clearRecentSearches(ownerReq, { phone: '0912345678' });
      expect(inventoryClient.emit).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] nhân sự (pharmacist/admin) được phép tra cứu hỗ trợ khách hàng', async () => {
      const { ctrl } = createRecCtrl();
      const staffReq = { user: { sub: 'p1', role: 'pharmacist', phone: '0900000001' } };
      const res = await ctrl.getRecentSearches(staffReq, '0987654321');
      expect(res).toEqual(['paracetamol']);
    });

    it('[Abnormal Values] chặn 401 khi ẩn danh truyền phone và chặn 403 khi user thường xem/xóa SĐT người khác', async () => {
      const { ctrl } = createRecCtrl();
      await expect(ctrl.getRecentSearches({}, '0987654321')).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        ctrl.clearRecentSearches({ user: { sub: 'u1', role: 'user', phone: '0911111111' } }, { phone: '0999999999' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('FeedbackController & ProductReviewController - bảo vệ tra cứu theo SĐT', () => {
    it('[Normal Values] chủ SĐT hoặc admin được phép xem phản hồi & đánh giá của mình', async () => {
      const userClient = { send: jest.fn().mockReturnValue(of([])) };
      const invClient = { send: jest.fn().mockReturnValue(of([])) };
      const fbCtrl = new FeedbackController(userClient as any, {} as any, {} as any);
      const prCtrl = new ProductReviewController(invClient as any, {} as any, {} as any);

      await expect(
        fbCtrl.getFeedbacksByCustomerPhone('0912345678', { user: { role: 'user', phone: '0912345678' } }),
      ).resolves.toEqual([]);
      await expect(
        prCtrl.getCustomerReviews('0912345678', { user: { role: 'admin', phone: '0900000000' } }),
      ).resolves.toEqual([]);
    });

    it('[Abnormal Values] khách hàng thường tra cứu SĐT của người khác bị chặn 403', async () => {
      const fbCtrl = new FeedbackController({ send: jest.fn() } as any, {} as any, {} as any);
      const prCtrl = new ProductReviewController({ send: jest.fn() } as any, {} as any, {} as any);

      await expect(
        fbCtrl.getFeedbacksByCustomerPhone('0999999999', { user: { role: 'user', phone: '0911111111' } }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        prCtrl.getCustomerReviews('0999999999', { user: { role: 'user', phone: '0911111111' } }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('[Boundary Values] GET /lookup/:orderCode che SĐT/tên khi ẩn danh, giữ nguyên cho chủ đơn', async () => {
      const orderClient = {
        send: jest.fn().mockReturnValue(of({
          order: { orderCode: 123, userId: 'u1', patientPhone: '0912345678', patientName: 'Nguyễn Văn A' },
        })),
      };
      const fbCtrl = new FeedbackController({} as any, orderClient as any, {} as any);
      const anonLookup = await fbCtrl.lookupOrderForFeedback('123', {});
      expect(anonLookup.customerPhone).toBe('***678');
      expect(anonLookup.customerName).toBe('N***');

      const ownerLookup = await fbCtrl.lookupOrderForFeedback('123', { user: { sub: 'u1', role: 'user' } });
      expect(ownerLookup.customerPhone).toBe('0912345678');
      expect(ownerLookup.customerName).toBe('Nguyễn Văn A');
    });

    it('[Normal Values] POST review và upload ảnh bắt buộc JwtAuthGuard', () => {
      const createGuards = Reflect.getMetadata('__guards__', ProductReviewController.prototype.createReview);
      const uploadGuards = Reflect.getMetadata('__guards__', ProductReviewController.prototype.uploadReviewImage);
      expect(createGuards).toEqual(expect.arrayContaining([JwtAuthGuard]));
      expect(uploadGuards).toEqual(expect.arrayContaining([JwtAuthGuard]));
    });
  });

  describe('RolesGuard trên 7 controller nội bộ & đối soát thanh toán OrderController', () => {
    it('[Normal Values] cả 7 controller nội bộ đều gắn JwtAuthGuard + RolesGuard', () => {
      for (const Ctrl of [
        InventoryTransactionController,
        MarketingCampaignController,
        PurchaseRequisitionController,
        RfqController,
        StockTransferController,
        SupplierController,
        SupplierCreditController,
        SalesController,
        GoodsReceiptController,
        ReportController,
        PricingGatewayController,
      ]) {
        const guards = Reflect.getMetadata('__guards__', Ctrl);
        expect(guards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      }
    });

    it('[Normal Values] 4 route đối soát tiền trong OrderController đều gắn JwtAuthGuard + RolesGuard', () => {
      for (const method of [
        OrderController.prototype.manualOverridePayment,
        OrderController.prototype.getReconciliationDiscrepancies,
        OrderController.prototype.getReconciliationSummary,
        OrderController.prototype.resolveDiscrepancy,
      ]) {
        const guards = Reflect.getMetadata('__guards__', method);
        expect(guards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      }
    });

    it('[Boundary Values] GET /orders/check/:orderCode tự che SĐT/tên/địa chỉ khi chưa đăng nhập', async () => {
      const orderClient = {
        send: jest.fn().mockReturnValue(of({
          status: 'PAID',
          order: {
            userId: 'u-owner',
            patientPhone: '0987654321',
            patientName: 'Trần Thị B',
            shippingAddress: '123 Lê Lợi',
          },
        })),
      };
      const ctrl = new OrderController(orderClient as any, {} as any);
      const anonRes: any = await ctrl.checkOrderPayment('999', {});
      expect(anonRes.order.patientPhone).toBe('***321');
      expect(anonRes.order.patientName).toBe('T***');
      expect(anonRes.order.shippingAddress).toBeUndefined();
    });
  });

  describe('SensorController - xác thực X-Device-Key khi cấu hình SENSOR_INGEST_KEY', () => {
    it('[Abnormal Values] chặn 401 khi SENSOR_INGEST_KEY được bật mà thiết bị gửi thiếu hoặc sai key', async () => {
      process.env = { ...originalEnv, SENSOR_INGEST_KEY: 'super-sensor-key-123' };
      const ctrl = Object.create(SensorController.prototype) as SensorController;
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const res: any = { status: statusMock };

      await ctrl.ingestTelemetry(
        { headers: { 'x-device-key': 'wrong-key' } } as any,
        res,
        'ESP32_001',
        'false',
        'false',
        { device_id: 'ESP32_001' } as any,
      );
      expect(statusMock).toHaveBeenCalledWith(HttpStatus.UNAUTHORIZED);
    });
  });
});
