import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { of } from 'rxjs';
import { VoucherController } from '../../../apps/api-gateway/src/controllers/admin-director/voucher.controller';
import { OptionalJwtAuthGuard } from '../../../apps/api-gateway/src/core/guards/optional-jwt-auth.guard';
import { JwtAuthGuard } from '../../../apps/api-gateway/src/core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../apps/api-gateway/src/core/guards/roles.guard';
import { ROLES_KEY } from '../../../apps/api-gateway/src/core/decorators/roles.decorator';

describe('VoucherController - Guest Voucher & RBAC', () => {
  let controller: VoucherController;
  let orderClientMock: { send: jest.Mock; subscribeToResponseOf: jest.Mock; connect: jest.Mock };

  beforeEach(() => {
    orderClientMock = {
      send: jest.fn(() => of({ valid: true, discountAmount: 10000 })),
      subscribeToResponseOf: jest.fn(),
      connect: jest.fn(),
    };
    controller = new VoucherController(orderClientMock as any);
  });

  describe('[Normal Values]', () => {
    it('nên gắn OptionalJwtAuthGuard cho GET /api/vouchers và POST /api/vouchers/validate phục vụ luồng Guest chỉ đọc', () => {
      const listGuards = Reflect.getMetadata(GUARDS_METADATA, VoucherController.prototype.listVouchers);
      const validateGuards = Reflect.getMetadata(GUARDS_METADATA, VoucherController.prototype.validateVoucher);

      expect(listGuards).toContain(OptionalJwtAuthGuard);
      expect(validateGuards).toContain(OptionalJwtAuthGuard);
    });

    it('nên cho phép khách vãng lai xem danh sách voucher và kiểm tra mã giảm giá', async () => {
      const req = { ip: '10.0.0.1', headers: {} };
      const listRes = await controller.listVouchers(req);
      const validateRes = await controller.validateVoucher({ code: 'SAVE10', subtotal: 100000 }, req);

      expect(listRes).toEqual({ valid: true, discountAmount: 10000 });
      expect(validateRes).toEqual({ valid: true, discountAmount: 10000 });
      expect(orderClientMock.send).toHaveBeenCalledWith('vouchers.list', {});
      expect(orderClientMock.send).toHaveBeenCalledWith('vouchers.validate', { code: 'SAVE10', subtotal: 100000 });
    });

    it('nên khóa chặt các endpoint tạo/sửa/xóa voucher bằng JwtAuthGuard + RolesGuard', () => {
      const createGuards = Reflect.getMetadata(GUARDS_METADATA, VoucherController.prototype.createVoucher);
      const updateGuards = Reflect.getMetadata(GUARDS_METADATA, VoucherController.prototype.updateVoucher);
      const deleteGuards = Reflect.getMetadata(GUARDS_METADATA, VoucherController.prototype.deleteVoucher);
      const createRoles = Reflect.getMetadata(ROLES_KEY, VoucherController.prototype.createVoucher);
      const updateRoles = Reflect.getMetadata(ROLES_KEY, VoucherController.prototype.updateVoucher);

      expect(createGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(updateGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(deleteGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(createRoles).toEqual(expect.arrayContaining(['admin', 'director', 'marketing']));
      expect(updateRoles).toEqual(expect.arrayContaining(['admin', 'director', 'marketing']));
    });
  });

  describe('[Boundary Values]', () => {
    it('nên cho phép đúng 20 lần validate voucher trong 1 phút cho cùng 1 IP', async () => {
      const req = { ip: '10.0.0.2', headers: {} };
      for (let i = 0; i < 20; i++) {
        await expect(
          controller.validateVoucher({ code: 'BOUNDARY', subtotal: 50000 }, req),
        ).resolves.toBeDefined();
      }
      expect(orderClientMock.send).toHaveBeenCalledTimes(20);
    });

    it('nên tách biệt quota rate-limit giữa 2 tài khoản đăng nhập khác nhau', async () => {
      const userA = { ip: '10.0.0.3', headers: {}, user: { sub: 'user-a' } };
      const userB = { ip: '10.0.0.3', headers: {}, user: { sub: 'user-b' } };

      for (let i = 0; i < 20; i++) {
        await controller.validateVoucher({ code: 'A', subtotal: 50000 }, userA);
      }

      // User B vẫn được gọi dù cùng IP với User A
      await expect(
        controller.validateVoucher({ code: 'B', subtotal: 50000 }, userB),
      ).resolves.toBeDefined();
    });
  });

  describe('[Abnormal Values]', () => {
    it('nên chặn HTTP 429 khi vượt quá 20 lần POST /api/vouchers/validate trong 1 phút', async () => {
      const req = { ip: '10.0.0.4', headers: {} };
      for (let i = 0; i < 20; i++) {
        await controller.validateVoucher({ code: 'SPAM', subtotal: 50000 }, req);
      }

      await expect(
        controller.validateVoucher({ code: 'SPAM', subtotal: 50000 }, req),
      ).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
      });
    });

    it('nên chặn HTTP 429 khi vượt quá 30 lần GET /api/vouchers trong 1 phút', async () => {
      const req = { ip: '10.0.0.5', headers: {} };
      for (let i = 0; i < 30; i++) {
        await controller.listVouchers(req);
      }

      await expect(controller.listVouchers(req)).rejects.toBeInstanceOf(HttpException);
    });

    it('nên ném BadRequestException (400) khi cập nhật hoặc xóa voucher bằng ObjectId sai định dạng', async () => {
      await expect(controller.updateVoucher('invalid-id', {} as any)).rejects.toBeInstanceOf(BadRequestException);
      await expect(controller.deleteVoucher('123')).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
