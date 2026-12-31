/// <reference types="jest" />
import { RpcException } from '@nestjs/microservices';
import { OrdersServiceService } from '../../apps/orders-service/src/orders-service.service';

/**
 * =========================================================================
 * BÀI KIỂM THỬ: ORDERS MARKETING CAMPAIGN — CHUẨN HÓA RpcException 404
 * Đảm bảo getMarketingCampaignById & addCampaignCost trả statusCode 404
 * thay vì chuỗi lỗi mặc định 500 trên API Gateway (Issue #359).
 * =========================================================================
 */
describe('OrdersServiceService - Marketing Campaign RpcException 404 Suite', () => {
  const MISSING_ID = '6ad649a21133361120f1bb67';

  const makeService = (campaignModel: any) => {
    const svc = Object.create(OrdersServiceService.prototype);
    svc.campaignModel = campaignModel;
    return svc as OrdersServiceService;
  };

  describe('[Normal Values] Trả dữ liệu chiến dịch khi tồn tại', () => {
    it('getMarketingCampaignById trả về chiến dịch khi tìm thấy', async () => {
      const fakeCamp = { _id: MISSING_ID, code: 'CMP-001', title: 'Sale' };
      const svc = makeService({
        findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(fakeCamp) }),
      });

      const res = await svc.getMarketingCampaignById(MISSING_ID);
      expect(res).toEqual(fakeCamp);
    });
  });

  describe('[Boundary Values] Bảo toàn statusCode khi có ngoại lệ DB', () => {
    it('getMarketingCampaignById trả statusCode 500 có cấu trúc khi MongoDB throw lỗi thật', async () => {
      const svc = makeService({
        findById: jest.fn().mockReturnValue({ exec: jest.fn().mockRejectedValue(new Error('DB down')) }),
      });

      await expect(svc.getMarketingCampaignById(MISSING_ID)).rejects.toThrow(RpcException);
      try {
        await svc.getMarketingCampaignById(MISSING_ID);
      } catch (err: any) {
        expect(err.getError()).toEqual({ statusCode: 500, message: 'DB down' });
      }
    });
  });

  describe('[Abnormal Values] Không tìm thấy chiến dịch phải trả 404', () => {
    it('getMarketingCampaignById ném RpcException statusCode 404 khi không tìm thấy', async () => {
      const svc = makeService({
        findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      });

      try {
        await svc.getMarketingCampaignById(MISSING_ID);
        throw new Error('Expected RpcException(404)');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toEqual({
          statusCode: 404,
          message: `Không tìm thấy chiến dịch ${MISSING_ID}`,
        });
      }
    });

    it('addCampaignCost ném RpcException statusCode 404 khi không tìm thấy', async () => {
      const svc = makeService({
        findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      });

      try {
        await svc.addCampaignCost(MISSING_ID, { type: 'ADS', amount: 100000 });
        throw new Error('Expected RpcException(404)');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toEqual({
          statusCode: 404,
          message: `Không tìm thấy chiến dịch ${MISSING_ID}`,
        });
      }
    });
  });
});
