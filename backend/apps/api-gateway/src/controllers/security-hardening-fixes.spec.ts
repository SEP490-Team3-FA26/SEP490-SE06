import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from '../core/strategies/jwt.strategy';
import { UserController } from './customer/user.controller';
import { AdminEmployeeController } from './admin-director/admin-employee.controller';
import { MediaController } from '../modules/storage/media.controller';
import { NotificationController } from '../modules/notification/notification.controller';
import { isPrivateOrReservedHost } from '../utils/image-proxy.util';
import { of } from 'rxjs';

describe('Security Hardening Fixes (Unit Tests)', () => {
  const originalJwtSecret = process.env.JWT_SECRET;

  afterEach(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
    jest.restoreAllMocks();
  });

  // =========================================================================
  // 1. JwtStrategy — Fail-fast secret, chuẩn hóa role, chặn token 2FA tạm
  // =========================================================================
  describe('JwtStrategy', () => {
    it('[Normal Values] trả về user hợp lệ và chuẩn hóa role về chữ thường', async () => {
      process.env.JWT_SECRET = 'unit-test-jwt-secret-value';
      const config = { get: jest.fn() } as unknown as ConfigService;
      const strategy = new JwtStrategy(config);

      const user = await strategy.validate({
        sub: 'u-1',
        email: 'user@example.com',
        role: 'ADMIN',
        fullName: 'Test Admin',
      });

      expect(user.sub).toBe('u-1');
      expect(user.role).toBe('admin');
      expect(user.isBranchPIC).toBe(false);
    });

    it('[Boundary Values] chấp nhận secret từ ConfigService khi process.env.JWT_SECRET rỗng', async () => {
      delete process.env.JWT_SECRET;
      const config = { get: jest.fn().mockReturnValue('config-secret') } as unknown as ConfigService;
      const strategy = new JwtStrategy(config);

      const user = await strategy.validate({
        sub: 'u-2',
        email: 'staff@example.com',
        role: 'user',
        fullName: 'Staff',
        branchId: '',
      });

      expect(user.branchId).toBeNull();
    });

    it('[Abnormal Values] ném lỗi khi thiếu JWT_SECRET và chặn token tạm is2faPending', async () => {
      delete process.env.JWT_SECRET;
      const emptyConfig = { get: jest.fn().mockReturnValue(undefined) } as unknown as ConfigService;
      expect(() => new JwtStrategy(emptyConfig)).toThrow(/JWT_SECRET/);

      process.env.JWT_SECRET = 'unit-test-jwt-secret-value';
      const validConfig = { get: jest.fn() } as unknown as ConfigService;
      const strategy = new JwtStrategy(validConfig);

      await expect(
        strategy.validate({
          sub: 'u-3',
          email: 'user@example.com',
          role: 'admin',
          fullName: 'Pending 2FA',
          is2faPending: true,
        }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  // =========================================================================
  // 2. UserController.editProfile — Chống IDOR & Mass Assignment userId/role
  // =========================================================================
  describe('UserController.editProfile', () => {
    const createController = (sendMock: jest.Mock) => {
      const kafkaClient = { send: sendMock, subscribeToResponseOf: jest.fn() } as any;
      const cache = { get: jest.fn(), set: jest.fn(), del: jest.fn() } as any;
      return new UserController(kafkaClient, cache);
    };

    it('[Normal Values] gửi đúng userId từ req.user.sub và 3 trường được phép', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ success: true }));
      const controller = createController(sendMock);

      await controller.editProfile(
        { user: { sub: 'owner-123' } },
        { fullName: 'Nguyen Van A', phone: '0901234567', address: 'HCM' },
      );

      expect(sendMock).toHaveBeenCalledWith('user.edit_profile', {
        fullName: 'Nguyen Van A',
        phone: '0901234567',
        address: 'HCM',
        userId: 'owner-123',
      });
    });

    it('[Boundary Values] chấp nhận payload rỗng chỉ giữ userId từ JWT', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ success: true }));
      const controller = createController(sendMock);

      await controller.editProfile({ user: { sub: 'owner-456' } }, {});

      expect(sendMock).toHaveBeenCalledWith('user.edit_profile', {
        fullName: undefined,
        phone: undefined,
        address: undefined,
        userId: 'owner-456',
      });
    });

    it('[Abnormal Values] không cho phép ghi đè userId hoặc truyền role qua payload', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ success: true }));
      const controller = createController(sendMock);

      await controller.editProfile(
        { user: { sub: 'attacker-id' } },
        { fullName: 'Hack', userId: 'victim-admin-id', role: 'admin' } as any,
      );

      const [, sentPayload] = sendMock.mock.calls[0];
      expect(sentPayload.userId).toBe('attacker-id');
      expect(sentPayload.role).toBeUndefined();
    });
  });

  // =========================================================================
  // 3. AdminEmployeeController — Chặn director/branch nâng quyền admin
  // =========================================================================
  describe('AdminEmployeeController', () => {
    const createController = (sendMock: jest.Mock) => {
      const kafkaClient = { send: sendMock, subscribeToResponseOf: jest.fn() } as any;
      return new AdminEmployeeController(kafkaClient);
    };

    it('[Normal Values] admin tạo được tài khoản nhân viên với role chỉ định', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ ok: true }));
      const controller = createController(sendMock);

      await controller.createEmployee(
        { email: 'new@example.com', fullName: 'New Director', role: 'director' },
        { user: { role: 'admin', branchId: null } },
      );

      expect(sendMock).toHaveBeenCalledWith(
        'user.admin.employee.create',
        expect.objectContaining({ role: 'director', requesterRole: 'admin' }),
      );
    });

    it('[Boundary Values] branch luôn bị ép role pharmacist và đúng branchId của mình', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ ok: true }));
      const controller = createController(sendMock);

      await controller.createEmployee(
        { email: 'p@example.com', fullName: 'Pharm', role: 'warehouse', branchId: 'BR-999' },
        { user: { role: 'branch', branchId: 'BR-001' } },
      );

      expect(sendMock).toHaveBeenCalledWith(
        'user.admin.employee.create',
        expect.objectContaining({ role: 'pharmacist', branchId: 'BR-001' }),
      );
    });

    it('[Abnormal Values] director bị chặn khi tạo hoặc nâng quyền lên admin/director', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ ok: true }));
      const controller = createController(sendMock);

      await expect(
        controller.createEmployee(
          { email: 'evil@example.com', role: 'admin' },
          { user: { role: 'director', branchId: null } },
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        controller.updateEmployee(
          'emp-1',
          { role: 'admin' },
          { user: { role: 'director', branchId: null } },
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(sendMock).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 4. MediaController.getUrl — Chặn path traversal & truy cập key riêng tư
  // =========================================================================
  describe('MediaController.getUrl', () => {
    const createController = (urlMock: jest.Mock) =>
      new MediaController({ getPresignedUrl: urlMock } as any);

    it('[Normal Values] trả presigned URL cho key công khai hợp lệ', async () => {
      const urlMock = jest.fn().mockResolvedValue('https://cdn.example.com/signed');
      const controller = createController(urlMock);

      const res = await controller.getUrl('medicines/panadol.jpg', {
        user: { sub: 'u-1', role: 'user' },
      });

      expect(res.url).toBe('https://cdn.example.com/signed');
    });

    it('[Boundary Values] cho phép chủ sở hữu đọc key riêng tư chứa userId của chính mình', async () => {
      const urlMock = jest.fn().mockResolvedValue('https://cdn.example.com/rx');
      const controller = createController(urlMock);

      const res = await controller.getUrl('prescriptions/u-1/rx-01.jpg', {
        user: { sub: 'u-1', role: 'user' },
      });

      expect(res.key).toBe('prescriptions/u-1/rx-01.jpg');
    });

    it('[Abnormal Values] chặn path traversal và key riêng tư của người khác', async () => {
      const urlMock = jest.fn();
      const controller = createController(urlMock);

      await expect(
        controller.getUrl('../secret/file.jpg', { user: { sub: 'u-1', role: 'admin' } }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.getUrl('prescriptions/victim-2/rx.jpg', { user: { sub: 'u-1', role: 'user' } }),
      ).rejects.toThrow(ForbiddenException);

      expect(urlMock).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 5. NotificationController.unregisterDevice — Kiểm tra quyền sở hữu token
  // =========================================================================
  describe('NotificationController.unregisterDevice', () => {
    it('[Normal Values] chủ thiết bị hủy đăng ký thành công', async () => {
      const unregisterMock = jest.fn().mockResolvedValue(true);
      const controller = new NotificationController({} as any, { unregisterToken: unregisterMock } as any);

      const res = await controller.unregisterDevice(
        { pushToken: 'ExponentPushToken[abc]' },
        { user: { sub: 'u-1', role: 'warehouse' } },
      );

      expect(res.success).toBe(true);
      expect(unregisterMock).toHaveBeenCalledWith('ExponentPushToken[abc]', 'u-1', 'warehouse');
    });

    it('[Boundary Values] admin có thể gọi hủy đăng ký bất kỳ thiết bị nào', async () => {
      const unregisterMock = jest.fn().mockResolvedValue(true);
      const controller = new NotificationController({} as any, { unregisterToken: unregisterMock } as any);

      const res = await controller.unregisterDevice(
        { pushToken: 'ExponentPushToken[xyz]' },
        { user: { sub: 'admin-1', role: 'admin' } },
      );

      expect(res.success).toBe(true);
    });

    it('[Abnormal Values] từ chối khi không thuộc quyền sở hữu thiết bị', async () => {
      const unregisterMock = jest.fn().mockResolvedValue(false);
      const controller = new NotificationController({} as any, { unregisterToken: unregisterMock } as any);

      await expect(
        controller.unregisterDevice(
          { pushToken: 'ExponentPushToken[victim]' },
          { user: { sub: 'u-2', role: 'user' } },
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // =========================================================================
  // 6. image-proxy.util — Chặn IPv4 nội bộ & IPv6 loopback/mapped
  // =========================================================================
  describe('isPrivateOrReservedHost', () => {
    it('[Normal Values] cho phép tên miền CDN công khai hợp lệ', () => {
      expect(isPrivateOrReservedHost('cdn.nhathuoclongchau.com.vn')).toBe(false);
    });

    it('[Boundary Values] chặn địa chỉ metadata cloud 169.254.169.254 và link-local IPv6', () => {
      expect(isPrivateOrReservedHost('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedHost('[fe80::1]')).toBe(true);
    });

    it('[Abnormal Values] chặn IPv6 mapped IPv4 loopback và ULA nội bộ', () => {
      expect(isPrivateOrReservedHost('[::ffff:127.0.0.1]')).toBe(true);
      expect(isPrivateOrReservedHost('::ffff:10.0.0.1')).toBe(true);
      expect(isPrivateOrReservedHost('[fc00::1]')).toBe(true);
    });
  });
});
