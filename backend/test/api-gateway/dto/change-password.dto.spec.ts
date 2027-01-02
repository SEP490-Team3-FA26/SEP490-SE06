import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ChangePasswordDto } from '../../../apps/api-gateway/src/dto/public/change-password.dto';

describe('ChangePasswordDto - Strong Password & Mandatory Email OTP Validation', () => {
  const validateDto = async (payload: Record<string, any>) => {
    const dto = plainToInstance(ChangePasswordDto, payload);
    return validate(dto);
  };

  describe('[Normal Values]', () => {
    it('chấp nhận payload hợp lệ với mật khẩu mạnh và mã OTP 6 chữ số', async () => {
      const errors = await validateDto({
        oldPassword: 'OldPass@123',
        newPassword: 'NewPass@456',
        twoFactorCode: '123456',
      });
      expect(errors).toHaveLength(0);
    });
  });

  describe('[Boundary Values]', () => {
    it('chấp nhận mật khẩu đúng 8 ký tự đủ độ mạnh kèm OTP 6 chữ số', async () => {
      const errors = await validateDto({
        oldPassword: 'OldPass@123',
        newPassword: 'Abc123!@',
        twoFactorCode: '000000',
      });
      expect(errors).toHaveLength(0);
    });

    it('từ chối mật khẩu 7 ký tự', async () => {
      const errors = await validateDto({
        oldPassword: 'OldPass@123',
        newPassword: 'Ab12!@#',
        twoFactorCode: '123456',
      });
      expect(errors.length).toBeGreaterThan(0);
    });

    it('chấp nhận payload hợp lệ khi không truyền OTP (staff role chưa bật 2FA)', async () => {
      const errors = await validateDto({
        oldPassword: 'OldPass@123',
        newPassword: 'NewPass@456',
      });
      expect(errors).toHaveLength(0);
    });

    it('tự động trim và coi twoFactorCode chỉ toàn khoảng trắng là undefined', async () => {
      const errors = await validateDto({
        oldPassword: 'OldPass@123',
        newPassword: 'NewPass@456',
        twoFactorCode: '   ',
      });
      expect(errors).toHaveLength(0);
    });
  });

  describe('[Abnormal Values]', () => {
    it.each(['123456', '12345678', 'abcdefgh', 'Abcdefgh', 'Abcd1234', 'abcd1234!'])(
      'chặn mật khẩu yếu: %s',
      async (weakPassword) => {
        const errors = await validateDto({
          oldPassword: 'OldPass@123',
          newPassword: weakPassword,
          twoFactorCode: '123456',
        });
        expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
      },
    );

    it.each(['abc123', '12345', '1234567'])('chặn mã OTP sai định dạng: %s', async (badOtp) => {
      const errors = await validateDto({
        oldPassword: 'OldPass@123',
        newPassword: 'NewPass@456',
        twoFactorCode: badOtp,
      });
      expect(errors.some((e) => e.property === 'twoFactorCode')).toBe(true);
    });
  });
});
