import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException, ConflictException, NotFoundException, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { AuthService } from '../../../apps/auth-service/src/auth/auth.service';
import { User, UserRole } from '../../../apps/auth-service/src/auth/user.schema';
import { VerificationToken, TokenType } from '../../../apps/auth-service/src/auth/verification-token.schema';
import { SqsEmailService } from '../../../apps/auth-service/src/email/sqs-email.service';
import * as bcrypt from 'bcryptjs';


// viết ra để testing
describe('AuthService', () => {
  let service: AuthService;
  let userModel: any;
  let tokenModel: any;
  let jwtService: JwtService;
  let emailService: SqsEmailService;

  const mockUser = {
    _id: 'mockUserId',
    fullName: 'Test User',
    email: 'test@example.com',
    passwordHash: 'hashedPassword',
    role: UserRole.PHARMACIST,
    isActive: true,
    isEmailVerified: false,
    save: jest.fn().mockResolvedValue(this),
  };

  const mockToken = {
    token: '123456',
    type: TokenType.EMAIL_VERIFICATION,
    expiresAt: new Date(Date.now() + 5 * 60 * 1000), // 5 minutes in future
    userId: 'test@example.com',
    isUsed: false,
    save: jest.fn().mockResolvedValue(this),
  };

  const mockUserModel = jest.fn().mockImplementation((dto) => ({
    ...dto,
    _id: 'mockUserId',
    save: jest.fn().mockResolvedValue({
      _id: 'mockUserId',
      email: dto.email,
      fullName: dto.fullName,
    }),
  })) as any;

  mockUserModel.findOne = jest.fn();
  mockUserModel.findById = jest.fn();
  mockUserModel.create = jest.fn();

  const mockTokenModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  };

  const mockJwtService = {
    sign: jest.fn().mockReturnValue('mockJwtToken'),
    verify: jest.fn(),
  };

  const mockEmailService = {
    sendEmail: jest.fn().mockResolvedValue(undefined),
    isEnabled: true,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: getModelToken(User.name),
          useValue: mockUserModel,
        },
        {
          provide: getModelToken(VerificationToken.name),
          useValue: mockTokenModel,
        },
        {
          provide: JwtService,
          useValue: mockJwtService,
        },
        {
          provide: SqsEmailService,
          useValue: mockEmailService,
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    userModel = module.get(getModelToken(User.name));
    tokenModel = module.get(getModelToken(VerificationToken.name));
    jwtService = module.get<JwtService>(JwtService);
    emailService = module.get<SqsEmailService>(SqsEmailService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('register', () => {
    // -------------------------------------------------------------
    // [Normal Values]: Luồng nghiệp vụ chuẩn, thành công
    // -------------------------------------------------------------
    it('[Normal Values] nên đăng ký tài khoản thành công và lưu bằng chứng chấp thuận quy định bảo mật từ máy chủ', async () => {
      userModel.findOne.mockResolvedValue(null);
      jest.spyOn(bcrypt, 'hash').mockImplementation(() => Promise.resolve('hashedPassword'));

      const result = await service.register({
        fullName: 'Test User',
        email: 'test@example.com',
        password: 'password123',
        agreePrivacy: true,
      });

      expect(userModel.findOne).toHaveBeenCalledWith({ email: 'test@example.com' });
      expect(result.message).toContain('Đăng ký tài khoản thành công!');
      expect(result.access_token).toBeDefined();
      expect(result.user.email).toBe('test@example.com');
      expect(userModel).toHaveBeenCalledWith(
        expect.objectContaining({
          fullName: 'Test User',
          email: 'test@example.com',
          privacyAgreed: true,
          privacyPolicyVersion: 'v1.0',
          privacyAgreedAt: expect.any(Date),
        }),
      );
    });

    // -------------------------------------------------------------
    // [Boundary Values]: Giá trị biên, chuỗi "true", chuỗi "false"
    // -------------------------------------------------------------
    it('[Boundary Values] nên chấp nhận cờ agreePrivacy dạng chuỗi "true"', async () => {
      userModel.findOne.mockResolvedValue(null);
      jest.spyOn(bcrypt, 'hash').mockImplementation(() => Promise.resolve('hashedPassword'));

      const result = await service.register({
        fullName: 'Khách Hàng Biên',
        email: 'boundary@example.com',
        password: 'password123',
        agreePrivacy: 'true' as any,
      });

      expect(result.access_token).toBeDefined();
      expect(userModel).toHaveBeenCalledWith(
        expect.objectContaining({
          privacyAgreed: true,
          privacyPolicyVersion: 'v1.0',
        }),
      );
    });

    it('[Boundary Values] nên từ chối cờ agreePrivacy dạng chuỗi "false"', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.register({
          fullName: 'Khách Hàng Từ Chối',
          email: 'false-string@example.com',
          password: 'password123',
          agreePrivacy: 'false' as any,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    // -------------------------------------------------------------
    // [Abnormal Values]: Dữ liệu dị thường, rỗng, không chấp thuận (Fail-closed)
    // -------------------------------------------------------------
    it('[Abnormal Values] ném BadRequestException khi thiếu trường agreePrivacy (Fail-closed)', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.register({
          fullName: 'Khách Không Đồng Ý',
          email: 'no-agree@example.com',
          password: 'password123',
          // Thiếu agreePrivacy
        }),
      ).rejects.toThrow(BadRequestException);

      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] ném BadRequestException khi agreePrivacy là false, tuyệt đối không cấp token', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.register({
          fullName: 'Khách Tích Bỏ Đồng Ý',
          email: 'disagree@example.com',
          password: 'password123',
          agreePrivacy: false,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] should throw ConflictException if email already exists', async () => {
      userModel.findOne.mockResolvedValue(mockUser);

      await expect(
        service.register({
          fullName: 'Test User',
          email: 'test@example.com',
          password: 'password123',
          agreePrivacy: true,
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('login', () => {
    it('should throw UnauthorizedException if user does not exist', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.login({ email: 'nonexistent@example.com', password: 'password123' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException if password is invalid', async () => {
      userModel.findOne.mockResolvedValue(mockUser);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(false));

      await expect(
        service.login({ email: 'test@example.com', password: 'wrongpassword' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException if account is inactive', async () => {
      const inactiveUser = { ...mockUser, isActive: false };
      userModel.findOne.mockResolvedValue(inactiveUser);

      await expect(
        service.login({ email: 'test@example.com', password: 'password123' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should return token if user email is verified and 2FA is not enabled', async () => {
      const verifiedUser = { ...mockUser, isEmailVerified: true, isTwoFactorEnabled: false };
      userModel.findOne.mockResolvedValue(verifiedUser);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(true));

      const result = await service.login({ email: 'test@example.com', password: 'password123' });

      expect(result.access_token).toBe('mockJwtToken');
      expect(result.user.email).toBe('test@example.com');
    });

    it('should return token when logging in with phone number', async () => {
      const verifiedUser = { ...mockUser, phone: '0988123456', isEmailVerified: true, isTwoFactorEnabled: false };
      userModel.findOne.mockResolvedValue(verifiedUser);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(true));

      const result = await service.login({ phone: '0988123456', password: 'password123' });

      expect(userModel.findOne).toHaveBeenCalledWith({ phone: '0988123456' });
      expect(result.access_token).toBe('mockJwtToken');
      expect(result.user.phone).toBe('0988123456');
    });

    // -------------------------------------------------------------
    // Cơ chế chặn đăng nhập sai mật khẩu tối đa 5 lần (tạm khóa 15 phút)
    // -------------------------------------------------------------
    it('[Normal Values] nên tăng failedLoginAttempts lên 1 và thông báo còn 4 lần thử khi nhập sai mật khẩu lần đầu', async () => {
      const userObj: any = {
        ...mockUser,
        failedLoginAttempts: 0,
        lockUntil: null,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(false));

      await expect(
        service.login({ email: 'test@example.com', password: 'wrongpassword' }),
      ).rejects.toThrow('Bạn còn 4 lần thử trước khi tài khoản bị tạm khóa.');

      expect(userObj.failedLoginAttempts).toBe(1);
      expect(userObj.lockUntil).toBeNull();
      expect(userObj.save).toHaveBeenCalledTimes(1);
    });

    it('[Normal Values] nên reset failedLoginAttempts về 0 và xóa lockUntil khi đăng nhập đúng mật khẩu', async () => {
      const userObj: any = {
        ...mockUser,
        isEmailVerified: true,
        isTwoFactorEnabled: false,
        failedLoginAttempts: 3,
        lockUntil: null,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(true));

      const result = await service.login({ email: 'test@example.com', password: 'password123' });

      expect(result.access_token).toBe('mockJwtToken');
      expect(userObj.failedLoginAttempts).toBe(0);
      expect(userObj.lockUntil).toBeNull();
      expect(userObj.save).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] nên chưa khóa tài khoản ở lần nhập sai thứ 4 và báo còn 1 lần thử', async () => {
      const userObj: any = {
        ...mockUser,
        failedLoginAttempts: 3,
        lockUntil: null,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(false));

      await expect(
        service.login({ email: 'test@example.com', password: 'wrongpassword' }),
      ).rejects.toThrow('Bạn còn 1 lần thử trước khi tài khoản bị tạm khóa.');

      expect(userObj.failedLoginAttempts).toBe(4);
      expect(userObj.lockUntil).toBeNull();
    });

    it('[Boundary Values] nên khóa tài khoản 15 phút (HTTP 429) ngay ở lần nhập sai thứ 5', async () => {
      const before = Date.now();
      const userObj: any = {
        ...mockUser,
        failedLoginAttempts: 4,
        lockUntil: null,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(false));

      let caughtError: any;
      try {
        await service.login({ email: 'test@example.com', password: 'wrongpassword' });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(HttpException);
      expect(caughtError.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(caughtError.message).toContain('Tài khoản bị tạm khóa trong 15 phút.');
      expect(userObj.failedLoginAttempts).toBe(5);
      expect(userObj.lockUntil).toBeInstanceOf(Date);
      expect(userObj.lockUntil.getTime()).toBeGreaterThanOrEqual(before + 15 * 60 * 1000 - 1000);
      expect(userObj.save).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] nên cho phép đăng nhập lại và reset bộ đếm khi thời gian khóa đã hết hạn', async () => {
      const userObj: any = {
        ...mockUser,
        isEmailVerified: true,
        isTwoFactorEnabled: false,
        failedLoginAttempts: 5,
        lockUntil: new Date(Date.now() - 1000),
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(true));

      const result = await service.login({ email: 'test@example.com', password: 'password123' });

      expect(result.access_token).toBe('mockJwtToken');
      expect(userObj.failedLoginAttempts).toBe(0);
      expect(userObj.lockUntil).toBeNull();
      expect(userObj.save).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] nên đếm lại từ 1 khi nhập sai sau khi hết hạn khóa cũ', async () => {
      const userObj: any = {
        ...mockUser,
        failedLoginAttempts: 5,
        lockUntil: new Date(Date.now() - 1000),
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(false));

      await expect(
        service.login({ email: 'test@example.com', password: 'wrongpassword' }),
      ).rejects.toThrow(UnauthorizedException);

      expect(userObj.failedLoginAttempts).toBe(1);
      expect(userObj.lockUntil).toBeNull();
    });

    it('[Abnormal Values] nên từ chối với HTTP 429 khi tài khoản đang bị khóa dù nhập đúng mật khẩu', async () => {
      const compareSpy = jest.spyOn(bcrypt, 'compare');
      const userObj: any = {
        ...mockUser,
        failedLoginAttempts: 5,
        lockUntil: new Date(Date.now() + 10 * 60 * 1000),
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(userObj);

      let caughtError: any;
      try {
        await service.login({ email: 'test@example.com', password: 'password123' });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(HttpException);
      expect(caughtError.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(caughtError.message).toContain('Tài khoản tạm thời bị khóa');
      expect(compareSpy).not.toHaveBeenCalled();
    });
  });

  describe('verifyEmail', () => {
    const hashForTest = (email: string, type: TokenType, otp: string) =>
      require('crypto')
        .createHmac('sha256', (process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || 'jest-unit-test-otp-pepper').trim())
        .update(`${email.trim().toLowerCase()}:${type}:${otp}`)
        .digest('hex');

    it('should verify email successfully with hashed OTP', async () => {
      const mockSavedUser = {
        ...mockUser,
        isEmailVerified: false,
        save: jest.fn().mockResolvedValue(true),
      };
      const mockSavedToken = {
        ...mockToken,
        token: hashForTest('test@example.com', TokenType.EMAIL_VERIFICATION, '123456'),
        failedAttempts: 0,
        isUsed: false,
        save: jest.fn().mockResolvedValue(true),
      };

      tokenModel.findOne.mockResolvedValue(mockSavedToken);
      userModel.findOne.mockResolvedValue(mockSavedUser);

      const result = await service.verifyEmail('test@example.com', '123456');

      expect(tokenModel.findOne).toHaveBeenCalled();
      expect(userModel.findOne).toHaveBeenCalledWith({ email: 'test@example.com' });
      expect(mockSavedUser.isEmailVerified).toBe(true);
      expect(mockSavedToken.isUsed).toBe(true);
      expect(result.message).toContain('Xác thực email thành công!');
    });

    it('[Abnormal Values] không lưu OTP plaintext vào DB và không ghi log OTP khi email service tắt', async () => {
      const origEnabled = (emailService as any).isEnabled;
      (emailService as any).isEnabled = false;
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      userModel.findOne.mockResolvedValue({ ...mockUser, isEmailVerified: false });

      await service.resendVerificationOtp('test@example.com');

      const createdToken = tokenModel.create.mock.calls[0][0].token;
      expect(createdToken).toMatch(/^[0-9a-f]{64}$/);
      expect(warnSpy).toHaveBeenCalled();
      expect(String(warnSpy.mock.calls[0][0])).not.toMatch(/\b\d{6}\b/);
      warnSpy.mockRestore();
      (emailService as any).isEnabled = origEnabled;
    });

    it('[Abnormal Values] vô hiệu hóa OTP sau 5 lần nhập sai liên tiếp (chống brute-force)', async () => {
      const mockSavedToken = {
        ...mockToken,
        token: hashForTest('test@example.com', TokenType.EMAIL_VERIFICATION, '123456'),
        failedAttempts: 0,
        isUsed: false,
        save: jest.fn().mockResolvedValue(true),
      };
      tokenModel.findOne.mockResolvedValue(mockSavedToken);

      for (let i = 0; i < 4; i += 1) {
        await expect(service.verifyEmail('test@example.com', '000000')).rejects.toThrow(
          UnauthorizedException,
        );
        expect(mockSavedToken.isUsed).toBe(false);
      }

      await expect(service.verifyEmail('test@example.com', '000000')).rejects.toThrow(
        'quá 5 lần',
      );
      expect(mockSavedToken.failedAttempts).toBe(5);
      expect(mockSavedToken.isUsed).toBe(true);
    });

    it('should throw UnauthorizedException if token not found', async () => {
      tokenModel.findOne.mockResolvedValue(null);

      await expect(
        service.verifyEmail('test@example.com', 'wrongtoken'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException if token has expired', async () => {
      const expiredToken = {
        ...mockToken,
        token: hashForTest('test@example.com', TokenType.EMAIL_VERIFICATION, '123456'),
        expiresAt: new Date(Date.now() - 5000), // 5s in past
        save: jest.fn().mockResolvedValue(true),
      };
      tokenModel.findOne.mockResolvedValue(expiredToken);

      await expect(
        service.verifyEmail('test@example.com', '123456'),
      ).rejects.toThrow(UnauthorizedException);
      expect(expiredToken.isUsed).toBe(true);
    });
  });

  describe('resendVerificationOtp', () => {
    it('should send verification OTP if account is not verified', async () => {
      const unverifiedUser = { ...mockUser, isEmailVerified: false };
      userModel.findOne.mockResolvedValue(unverifiedUser);

      const result = await service.resendVerificationOtp('test@example.com');

      expect(userModel.findOne).toHaveBeenCalledWith({ email: 'test@example.com' });
      expect(tokenModel.create).toHaveBeenCalled();
      expect(emailService.sendEmail).toHaveBeenCalled();
      expect(result.message).toContain('Mã xác nhận mới đã được gửi');
    });

    it('should throw ConflictException if account is already verified', async () => {
      const verifiedUser = { ...mockUser, isEmailVerified: true };
      userModel.findOne.mockResolvedValue(verifiedUser);

      await expect(
        service.resendVerificationOtp('test@example.com'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('syncEmployeeUser', () => {
    // [Normal Values]
    it('[Normal Values] nên đồng bộ tạo mới nhân viên vào Auth DB thành công khi chưa tồn tại', async () => {
      userModel.findOne.mockResolvedValue(null);

      const result = await service.syncEmployeeUser({
        email: 'manager09@gmail.com',
        fullName: 'Nguyễn Văn Quản Lý',
        role: UserRole.BRANCH,
        branchId: 'BR-009',
        passwordHash: 'hashed_manager_pwd',
      });

      expect(userModel.findOne).toHaveBeenCalledWith({ email: 'manager09@gmail.com' });
      expect(result.email).toBe('manager09@gmail.com');
      expect(result.role).toBe(UserRole.BRANCH);
      expect(result.branchId).toBe('BR-009');
      expect(result.passwordHash).toBe('hashed_manager_pwd');
    });

    it('[Normal Values] nên cập nhật thông tin nhân viên đã tồn tại trong Auth DB', async () => {
      const existingUser: any = {
        email: 'manager09@gmail.com',
        fullName: 'Old Name',
        role: UserRole.PHARMACIST,
        save: jest.fn().mockResolvedValue(true),
      };
      userModel.findOne.mockResolvedValue(existingUser);

      const result = await service.syncEmployeeUser({
        email: 'manager09@gmail.com',
        fullName: 'New Manager Name',
        role: UserRole.BRANCH,
        branchId: 'BR-009',
        password: 'NewPassword123!',
      });

      expect(existingUser.fullName).toBe('New Manager Name');
      expect(existingUser.role).toBe(UserRole.BRANCH);
      expect(existingUser.branchId).toBe('BR-009');
      expect(existingUser.save).toHaveBeenCalled();
      expect(result).toBe(existingUser);
    });

    // [Boundary Values]
    it('[Boundary Values] nên tự động chuẩn hóa email có khoảng trắng và chữ hoa', async () => {
      userModel.findOne.mockResolvedValue(null);

      const result = await service.syncEmployeeUser({
        email: '  MANAGER09@GMAIL.COM  ',
        fullName: 'Quản Lý 09',
      });

      expect(userModel.findOne).toHaveBeenCalledWith({ email: 'manager09@gmail.com' });
      expect(result.email).toBe('manager09@gmail.com');
    });

    it('[Boundary Values] nên tự động hash mật khẩu mặc định 123456 nếu không cung cấp password hay passwordHash', async () => {
      userModel.findOne.mockResolvedValue(null);

      const result = await service.syncEmployeeUser({
        email: 'staff01@gmail.com',
      });

      expect(result.passwordHash).toBeDefined();
      expect(typeof result.passwordHash).toBe('string');
    });

    // [Abnormal Values]
    it('[Abnormal Values] ném BadRequestException khi email rỗng hoặc không hợp lệ', async () => {
      await expect(
        service.syncEmployeeUser({ email: '' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.syncEmployeeUser({ email: '   ' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('generateAndSendWelcomeResetToken', () => {
    // [Normal Values]
    it('[Normal Values] nên tự động đồng bộ tài khoản nếu chưa tồn tại trong Auth DB trước khi tạo token', async () => {
      userModel.findOne.mockResolvedValueOnce(null);
      tokenModel.create.mockResolvedValue({ token: '654321' });

      const result = await service.generateAndSendWelcomeResetToken(
        'newmanager@gmail.com',
        'Quản Lý Mới',
        'BR-010',
        UserRole.BRANCH,
        'hashed_pwd_token',
      );

      expect(userModel.findOne).toHaveBeenCalledWith({ email: 'newmanager@gmail.com' });
      expect(tokenModel.create).toHaveBeenCalled();
      expect(result.message).toContain('Đã gửi email thiết lập mật khẩu đến nhân viên mới');
    });

    // [Boundary Values]
    it('[Boundary Values] nên hoạt động bình thường khi tài khoản đã tồn tại sẵn trong Auth DB', async () => {
      const existingUser: any = {
        email: 'existing@gmail.com',
        fullName: 'Đã Có Sẵn',
      };
      userModel.findOne.mockResolvedValue(existingUser);
      tokenModel.create.mockResolvedValue({ token: '654321' });

      const result = await service.generateAndSendWelcomeResetToken('existing@gmail.com');
      expect(result.message).toContain('Đã gửi email thiết lập mật khẩu đến nhân viên mới');
    });

    // [Abnormal Values]
    it('[Abnormal Values] ném BadRequestException nếu email truyền vào rỗng', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.generateAndSendWelcomeResetToken(''),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
