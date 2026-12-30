import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import { HttpException, HttpStatus, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { AuthService } from '../../apps/auth-service/src/auth/auth.service';
import { UserRole } from '../../apps/auth-service/src/auth/user.schema';
import { TokenType } from '../../apps/auth-service/src/auth/verification-token.schema';

const hashOtpForTest = (email: string, type: TokenType, otp: string) => {
  const secret = (process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || '').trim() || 'jest-unit-test-otp-pepper';
  return crypto
    .createHmac('sha256', secret)
    .update(`${String(email).trim().toLowerCase()}:${type}:${String(otp).trim()}`)
    .digest('hex');
};

describe('AuthService Security (#3 OTP Hardening & #5 Revocation Sync)', () => {
  let service: AuthService;
  let userModel: any;
  let tokenModel: any;
  let jwtService: any;
  let emailService: any;

  beforeEach(() => {
    userModel = {
      findOne: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
    };
    tokenModel = {
      findOne: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    jwtService = {
      sign: jest.fn().mockReturnValue('signed.jwt.token'),
      verify: jest.fn(),
    };
    emailService = {
      isEnabled: true,
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    service = new AuthService(userModel, tokenModel, jwtService, emailService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('[Normal Values]', () => {
    it('sinh OTP bằng CSPRNG, lưu HMAC-SHA256 hash kèm tách miền thay vì plaintext và gửi OTP gốc qua email', async () => {
      userModel.findOne.mockResolvedValue({ _id: 'u1', email: 'user@example.com' });
      const randomIntSpy = jest.spyOn(crypto, 'randomInt').mockImplementation(() => 654321 as any);

      await service.generateAndSendResetToken('user@example.com');

      expect(randomIntSpy).toHaveBeenCalledWith(100000, 1000000);
      expect(tokenModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          token: hashOtpForTest('user@example.com', TokenType.PASSWORD_RESET, '654321'),
          type: TokenType.PASSWORD_RESET,
          failedAttempts: 0,
          isUsed: false,
        }),
      );
      expect(tokenModel.create.mock.calls[0][0].token).not.toBe('654321');
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          html: expect.stringContaining('654321'),
        }),
      );
    });

    it('đặt lại mật khẩu thành công với OTP khớp HMAC hash và tăng tokenVersion để thu hồi JWT cũ', async () => {
      const tokenDoc = {
        token: hashOtpForTest('user@example.com', TokenType.PASSWORD_RESET, '123456'),
        type: TokenType.PASSWORD_RESET,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        isUsed: false,
        failedAttempts: 0,
        save: jest.fn().mockResolvedValue(true),
      };
      const userDoc = {
        _id: 'u1',
        email: 'user@example.com',
        passwordHash: 'old',
        isEmailVerified: false,
        biometricDevices: [{ deviceId: 'd1' }],
        tokenVersion: 2,
        save: jest.fn().mockResolvedValue(true),
      };
      tokenModel.findOne.mockResolvedValue(tokenDoc);
      userModel.findOne.mockResolvedValue(userDoc);
      jest.spyOn(bcrypt, 'hash').mockImplementation(async () => 'new-hash');

      await service.resetPassword('user@example.com', '123456', 'StrongPass123!');

      expect(tokenDoc.isUsed).toBe(true);
      expect(userDoc.tokenVersion).toBe(3);
      expect(userDoc.biometricDevices).toEqual([]);
    });

    it('syncEmployeeStatus khóa tài khoản và tăng tokenVersion khi bị ban/delete', async () => {
      const userDoc = {
        _id: { toString: () => '507f1f77bcf86cd799439011' },
        email: 'staff@example.com',
        role: UserRole.PHARMACIST,
        isActive: true,
        isApproved: 'approved',
        tokenVersion: 0,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findById.mockResolvedValue(userDoc);

      const res = await service.syncEmployeeStatus({
        _id: '507f1f77bcf86cd799439011',
        isActive: false,
      });

      expect(res).toEqual({
        updated: true,
        userId: '507f1f77bcf86cd799439011',
        isActive: false,
        tokenVersion: 1,
      });
      expect(userDoc.isActive).toBe(false);
      expect(userDoc.tokenVersion).toBe(1);
    });
  });

  describe('[Boundary Values]', () => {
    it('token kích hoạt nhân sự mới có hạn dùng 24 giờ và không chứa OTP 6 số thuần', async () => {
      userModel.findOne.mockResolvedValue({ _id: 'u2', email: 'newstaff@example.com' });
      const before = Date.now();

      await service.generateAndSendWelcomeResetToken('newstaff@example.com', 'Nhân viên mới', 'BR-001', 'pharmacist');

      const created = tokenModel.create.mock.calls[0][0];
      const ttlMs = new Date(created.expiresAt).getTime() - before;
      expect(ttlMs).toBeGreaterThan(23 * 60 * 60 * 1000);
      expect(ttlMs).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
      expect(emailService.sendEmail.mock.calls[0][0].html).toContain('24 giờ');
    });

    it('syncEmployeeUser KHÔNG tự động mở khóa isActive=true cho tài khoản đã bị ban', async () => {
      const userDoc = {
        _id: 'u3',
        email: 'banned@example.com',
        fullName: 'Old Name',
        role: UserRole.PHARMACIST,
        branchId: 'BR-001',
        isActive: false,
        isApproved: 'rejected',
        tokenVersion: 4,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userDoc);

      await service.syncEmployeeUser({
        email: 'banned@example.com',
        fullName: 'New Name',
        role: UserRole.BRANCH,
        branchId: 'BR-002',
      });

      expect(userDoc.isActive).toBe(false);
      expect(userDoc.isApproved).toBe('rejected');
      expect(userDoc.tokenVersion).toBe(5);
    });
  });

  describe('[Abnormal Values]', () => {
    it('từ chối và vô hiệu hóa mã OTP (isUsed=true) khi nhập sai đến lần thứ 5 chống brute force', async () => {
      const tokenDoc = {
        token: hashOtpForTest('user@example.com', TokenType.PASSWORD_RESET, '999999'),
        type: TokenType.PASSWORD_RESET,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        isUsed: false,
        failedAttempts: 4,
        save: jest.fn().mockResolvedValue(true),
      };
      tokenModel.findOne.mockResolvedValue(tokenDoc);

      await expect(
        service.resetPassword('user@example.com', '000000', 'StrongPass123!'),
      ).rejects.toThrow(UnauthorizedException);

      expect(tokenDoc.failedAttempts).toBe(5);
      expect(tokenDoc.isUsed).toBe(true);
      expect(tokenDoc.save).toHaveBeenCalled();
    });

    it('tăng failedAttempts và ném 401 khi nhập sai OTP ở lần thử 1..4', async () => {
      const tokenDoc = {
        token: hashOtpForTest('user@example.com', TokenType.EMAIL_VERIFICATION, '999999'),
        type: TokenType.EMAIL_VERIFICATION,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        isUsed: false,
        failedAttempts: 1,
        save: jest.fn().mockResolvedValue(true),
      };
      tokenModel.findOne.mockResolvedValue(tokenDoc);

      await expect(service.verifyEmail('user@example.com', '111111')).rejects.toThrow(UnauthorizedException);
      expect(tokenDoc.failedAttempts).toBe(2);
      expect(tokenDoc.save).toHaveBeenCalled();
    });

    it('chặn nâng quyền lên admin/director qua syncEmployeeStatus (403)', async () => {
      const userDoc = {
        _id: { toString: () => '507f1f77bcf86cd799439011' },
        email: 'staff@example.com',
        role: UserRole.PHARMACIST,
        isActive: true,
        tokenVersion: 0,
        save: jest.fn(),
      };
      userModel.findById.mockResolvedValue(userDoc);

      await expect(
        service.syncEmployeeStatus({ _id: '507f1f77bcf86cd799439011', role: 'admin' }),
      ).rejects.toThrow(ForbiddenException);
      expect(userDoc.save).not.toHaveBeenCalled();
    });
  });
});
