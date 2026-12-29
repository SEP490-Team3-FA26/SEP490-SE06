import { RpcException } from '@nestjs/microservices';
import { OrdersServiceService } from '../../apps/orders-service/src/orders-service.service';

describe('OrdersServiceService.getOrderSummaryByCode', () => {
  const createService = (orderResult: any) => {
    const orderModel = {
      findOne: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(orderResult),
      }),
    };
    const configService = { get: jest.fn().mockReturnValue('test-value') };
    return new OrdersServiceService(
      orderModel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      configService as any,
      {} as any,
      {} as any,
      {} as any,
    );
  };

  it('[Normal Values] trả về orderCode, branchId, paymentStatus khi truyền số nguyên dương hợp lệ', async () => {
    const svc = createService({
      orderCode: 123456,
      branchId: 'BR-001',
      paymentStatus: 'PAID',
    });
    const res = await svc.getOrderSummaryByCode(123456);
    expect(res).toEqual({
      orderCode: 123456,
      branchId: 'BR-001',
      paymentStatus: 'PAID',
    });
  });

  it('[Boundary Values] trả về RpcException statusCode 404 khi đơn hàng không tồn tại', async () => {
    const svc = createService(null);
    let err: any;
    try {
      await svc.getOrderSummaryByCode(999999);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RpcException);
    expect(err.getError()).toEqual(expect.objectContaining({ statusCode: 404 }));
  });

  it('[Abnormal Values] từ chối statusCode 400 với chuỗi, số thực, 0, số âm, boolean, null', async () => {
    const svc = createService(null);
    for (const bad of ['123456', 1.5, 0, -10, true, null, undefined, NaN, Infinity]) {
      let err: any;
      try {
        await svc.getOrderSummaryByCode(bad);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(RpcException);
      expect(err.getError()).toEqual(expect.objectContaining({ statusCode: 400 }));
    }
  });
});
