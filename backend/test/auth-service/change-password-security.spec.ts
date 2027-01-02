import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { AuthService } from '../../apps/auth-service/src/auth/auth.service';
import { TokenType } from '../../apps/auth-service/src/auth/verification-token.schema';

// Tiện ích băm OTP giống AuthService để giả lập dữ liệu token trong MongoDB
function hashOtpForTest(email: string, type: TokenType, otp: string): string {
  const secret = (process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || 'jest-unit-test-otp-pepper').trim();
  return crypto
    .createHmac('sha256', secret)
    .update(`${email.trim().toLowerCase()}:${type}:${otp.trim()}`)
    .digest('hex');
}

describe('AuthService - Change Password Strong Policy & Mandatory Email OTP', () => {
  let service: AuthService;
  let userModel: any;
  let tokenModel: any;
  let emailService: any;
  const oldPass = 'OldPass@123';
  const strongNewPass = 'NewPass@456';
  let oldPassHash: string;

  // Helper tạo mock OTP hợp lệ trong tokenModel
  const mockValidOtp = (email: string, otp: string) => {
    const record = {
      _id: `tok-${otp}`,
      userId: email,
      type: TokenType.CHANGE_PASSWORD_OTP,
      token: hashOtpForTest(email, TokenType.CHANGE_PASSWORD_OTP, otp),
      isUsed: false,
      failedAttempts: 0,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    };
    tokenModel.findOne.mockReturnValue({
      sort: jest.fn().mockResolvedValue(record),
    });
    tokenModel.findOneAndUpdate.mockResolvedValue({ ...record, isUsed: true });
  };

  beforeAll(async () => {
    oldPassHash = await bcrypt.hash(oldPass, 4);
  });

  beforeEach(() => {
    userModel = {
      findById: jest.fn(),
    };
    tokenModel = {
      findOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({}),
      findOneAndUpdate: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({}),
    };
    emailService = {
      isEnabled: false,
      sendEmail: jest.fn().mockResolvedValue({}),
    };
    const jwtService: any = { sign: jest.fn() };
    service = new AuthService(userModel, tokenModel, jwtService, emailService);
  });

  describe('[Normal Values]', () => {
    it('đổi mật khẩu thành công với mật khẩu mạnh + OTP email hợp lệ và tăng tokenVersion', async () => {
      const otp = '654321';
      const email = 'user@vinapharmacy.com';
      const save = jest.fn().mockResolvedValue(true);
      const userDoc: any = {
        _id: 'user-1',
        email,
        fullName: 'Nguyễn Văn An',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
        biometricDevices: [{ id: 'dev-1' }],
        tokenVersion: 2,
        save,
      };
      userModel.findById.mockResolvedValue(userDoc);
      mockValidOtp(email, otp);

      const res = await service.changePassword('user-1', oldPass, strongNewPass, otp);
      expect(res.message).toBeDefined();
      expect(userDoc.tokenVersion).toBe(3);
      expect(userDoc.biometricDevices).toEqual([]);
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('gửi mã OTP xác thực đổi mật khẩu cho tài khoản hợp lệ', async () => {
      userModel.findById.mockResolvedValue({
        _id: { toString: () => 'user-3' },
        email: 'user@vinapharmacy.com',
        isTwoFactorEnabled: false,
      });

      const res = await service.requestChangePasswordOtp('user-3');
      expect(res.message).toContain('OTP');
      expect(tokenModel.create).toHaveBeenCalled();
    });
  });

  describe('[Boundary Values]', () => {
    it('chấp nhận mật khẩu đúng biên 8 ký tự đủ độ mạnh (Abc123!@) kèm OTP hợp lệ', async () => {
      const otp = '223344';
      const email = 'boundary@vinapharmacy.com';
      const save = jest.fn().mockResolvedValue(true);
      userModel.findById.mockResolvedValue({
        _id: 'user-4',
        email,
        fullName: 'Test Boundary',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
        save,
      });
      mockValidOtp(email, otp);

      await expect(service.changePassword('user-4', oldPass, 'Abc123!@', otp)).resolves.toBeDefined();
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('từ chối mật khẩu 7 ký tự dù đủ nhóm ký tự (Ab12!@#)', async () => {
      userModel.findById.mockResolvedValue({
        _id: 'user-5',
        email: 'boundary@vinapharmacy.com',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
      });

      await expect(service.changePassword('user-5', oldPass, 'Ab12!@#', '123456')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('chấp nhận mã OTP có khoảng trắng thừa hai đầu khi trim xong đủ 6 số', async () => {
      const otp = '112233';
      const email = 'trim@vinapharmacy.com';
      const save = jest.fn().mockResolvedValue(true);
      userModel.findById.mockResolvedValue({
        _id: 'user-6',
        email,
        fullName: 'Test Trim',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: true,
        save,
      });
      mockValidOtp(email, otp);

      await expect(
        service.changePassword('user-6', oldPass, strongNewPass, `  ${otp}  `),
      ).resolves.toBeDefined();
    });
  });

  describe('[Abnormal Values]', () => {
    it.each(['123456', 'abcdefgh', 'Abcdefgh', 'Abcd1234', 'abcd1234!'])(
      'chặn mật khẩu yếu không đạt chuẩn: %s',
      async (weakPassword) => {
        userModel.findById.mockResolvedValue({
          _id: 'user-weak',
          email: 'weak@vinapharmacy.com',
          passwordHash: oldPassHash,
          isTwoFactorEnabled: false,
        });

        await expect(
          service.changePassword('user-weak', oldPass, weakPassword, '123456'),
        ).rejects.toThrow(BadRequestException);
      },
    );

    it('chặn đặt mật khẩu mới trùng với mật khẩu hiện tại', async () => {
      userModel.findById.mockResolvedValue({
        _id: 'user-same',
        email: 'same@vinapharmacy.com',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
      });

      await expect(service.changePassword('user-same', oldPass, oldPass, '123456')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('bắt buộc từ chối (401) khi thiếu mã OTP với tài khoản user dù chưa bật 2FA', async () => {
      userModel.findById.mockResolvedValue({
        _id: 'user-otp-missing',
        email: 'no2fa@vinapharmacy.com',
        role: 'user',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
      });

      await expect(
        service.changePassword('user-otp-missing', oldPass, strongNewPass),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('cho phép tài khoản nhân sự chưa bật 2FA đổi mật khẩu mạnh không cần OTP', async () => {
      const save = jest.fn().mockResolvedValue(true);
      userModel.findById.mockResolvedValue({
        _id: 'staff-1',
        email: 'pharmacist@vinapharmacy.com',
        role: 'pharmacist',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
        save,
      });

      await expect(service.changePassword('staff-1', oldPass, strongNewPass)).resolves.toBeDefined();
      expect(save).toHaveBeenCalledTimes(1);
    });

    it.each(['abc', '12345', '1234567'])('từ chối (401) khi mã OTP sai định dạng: %s', async (badOtp) => {
      userModel.findById.mockResolvedValue({
        _id: 'user-otp-bad',
        email: '2fa@vinapharmacy.com',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: true,
      });

      await expect(
        service.changePassword('user-otp-bad', oldPass, strongNewPass, badOtp),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('từ chối (401) khi nhập sai mật khẩu hiện tại', async () => {
      userModel.findById.mockResolvedValue({
        _id: 'user-wrong-old',
        email: 'wrong@vinapharmacy.com',
        passwordHash: oldPassHash,
        isTwoFactorEnabled: false,
      });

      await expect(
        service.changePassword('user-wrong-old', 'Wrong@123', strongNewPass, '123456'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('ném 404 khi không tìm thấy tài khoản', async () => {
      userModel.findById.mockResolvedValue(null);

      await expect(
        service.changePassword('missing-id', oldPass, strongNewPass, '123456'),
      ).rejects.toThrow(NotFoundException);
    });

    it('resetPassword chặn mật khẩu yếu ngay trong AuthService (Defense-in-Depth)', async () => {
      await expect(
        service.resetPassword('user@vinapharmacy.com', '123456', '123456'),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
