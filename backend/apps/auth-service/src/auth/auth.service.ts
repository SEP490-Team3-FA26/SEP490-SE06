import {
  Injectable,
  Inject,
  Optional,
  HttpException,
  HttpStatus,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientKafka } from '@nestjs/microservices';
import { Model, Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { User, UserRole } from './user.schema';
import { VerificationToken, TokenType } from './verification-token.schema';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { SqsEmailService } from '../email/sqs-email.service';
import {
  OTP_6_DIGITS_REGEX,
  STRONG_PASSWORD_MESSAGE,
  STRONG_PASSWORD_REGEX,
} from './password-policy';

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  // Giới hạn tối đa số lần nhập sai mật khẩu liên tiếp trước khi tạm khóa
  private static readonly MAX_FAILED_LOGIN_ATTEMPTS = 5;
  // Thời gian tạm khóa tài khoản (15 phút)
  private static readonly LOGIN_LOCK_DURATION_MS = 15 * 60 * 1000;
  // Giới hạn tối đa số lần nhập sai mã OTP trước khi vô hiệu hóa token
  private static readonly MAX_OTP_FAILED_ATTEMPTS = 5;

  /**
   * Băm mã OTP bằng HMAC-SHA256 kèm tách miền (email + type) trước khi lưu vào DB
   */
  private hashOtp(email: string, type: TokenType, otp: string): string {
    const secret = (process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || '').trim();
    if (!secret && process.env.NODE_ENV !== 'test') {
      throw new InternalServerErrorException(
        'Thiếu biến môi trường bắt buộc OTP_HASH_SECRET hoặc JWT_SECRET',
      );
    }
    const effectiveSecret = secret || 'jest-unit-test-otp-pepper';
    const normalizedEmail = String(email || '').trim().toLowerCase();
    return crypto
      .createHmac('sha256', effectiveSecret)
      .update(`${normalizedEmail}:${type}:${String(otp || '').trim()}`)
      .digest('hex');
  }

  /**
   * So sánh chuỗi hash theo hằng thời gian (chống timing side-channel attack)
   */
  private safeEqualHex(stored: string, candidate: string): boolean {
    if (!stored || !candidate) return false;
    const bufA = Buffer.from(String(stored), 'utf8');
    const bufB = Buffer.from(String(candidate), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  /**
   * Escape HTML ngăn ngừa HTML/Phishing injection khi chèn tên người dùng vào email template
   */
  private escapeHtml(raw: string): string {
    return String(raw || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Xác thực mã OTP đã hash & tiêu thụ nguyên tử (atomic) bằng findOneAndUpdate để chặn TOCTOU brute-force / replay
   */
  private async verifyAndConsumeOtp(
    email: string,
    type: TokenType,
    rawOtp: string,
    invalidMessage: string,
    expiredMessage: string,
  ): Promise<VerificationToken> {
    const query: any = this.tokenModel.findOne({
      userId: email,
      type,
      isUsed: false,
    });
    const record: any =
      query && typeof query.sort === 'function' ? await query.sort({ createdAt: -1 }) : await query;

    if (!record) {
      throw new UnauthorizedException(invalidMessage);
    }

    const now = new Date();
    if (now > record.expiresAt) {
      if (typeof this.tokenModel.updateOne === 'function' && record._id) {
        await this.tokenModel.updateOne({ _id: record._id }, { $set: { isUsed: true } });
      } else {
        record.isUsed = true;
        if (typeof record.save === 'function') await record.save();
      }
      throw new UnauthorizedException(expiredMessage);
    }

    const candidateHash = this.hashOtp(email, type, rawOtp);
    if (!this.safeEqualHex(record.token, candidateHash)) {
      let nextAttempts = (record.failedAttempts || 0) + 1;
      if (typeof this.tokenModel.findOneAndUpdate === 'function' && record._id) {
        // Tăng failedAttempts nguyên tử ở tầng DB và khóa isUsed=true ngay khi chạm ngưỡng 5 lần
        const updated: any = await this.tokenModel.findOneAndUpdate(
          { _id: record._id, isUsed: false },
          [
            {
              $set: {
                failedAttempts: { $add: [{ $ifNull: ['$failedAttempts', 0] }, 1] },
              },
            },
            {
              $set: {
                isUsed: { $gte: ['$failedAttempts', AuthService.MAX_OTP_FAILED_ATTEMPTS] },
              },
            },
          ],
          { new: true },
        );
        if (updated) {
          nextAttempts = Number(updated.failedAttempts || nextAttempts);
        }
      } else {
        record.failedAttempts = nextAttempts;
        if (nextAttempts >= AuthService.MAX_OTP_FAILED_ATTEMPTS) {
          record.isUsed = true;
        }
        if (typeof record.save === 'function') await record.save();
      }
      if (nextAttempts >= AuthService.MAX_OTP_FAILED_ATTEMPTS) {
        throw new UnauthorizedException(
          'Bạn đã nhập sai mã OTP quá 5 lần. Mã đã bị vô hiệu hóa, vui lòng yêu cầu mã mới!',
        );
      }
      throw new UnauthorizedException(invalidMessage);
    }

    // Tiêu thụ OTP nguyên tử 1 lần duy nhất (chặn replay song song)
    if (typeof this.tokenModel.findOneAndUpdate === 'function' && record._id) {
      const consumed: any = await this.tokenModel.findOneAndUpdate(
        {
          _id: record._id,
          isUsed: false,
          expiresAt: { $gt: now },
          failedAttempts: { $lt: AuthService.MAX_OTP_FAILED_ATTEMPTS },
        },
        { $set: { isUsed: true } },
        { new: true },
      );
      if (!consumed) {
        throw new UnauthorizedException(invalidMessage);
      }
      return consumed;
    }

    record.isUsed = true;
    if (typeof record.save === 'function') await record.save();
    return record;
  }

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(VerificationToken.name)
    private readonly tokenModel: Model<VerificationToken>,
    private readonly jwtService: JwtService,
    private readonly emailService: SqsEmailService,
    @Optional()
    @Inject('KAFKA_CLIENT')
    private readonly kafkaClient?: ClientKafka,
  ) {}

  private emitUserSynced(user: any): void {
    if (!this.kafkaClient || !user?._id) return;
    try {
      this.kafkaClient.emit('auth.user.synced', {
        id: user._id.toString(),
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        phone: user.phone || undefined,
        avatarUrl: user.avatarUrl || undefined,
        googleId: user.googleId || undefined,
        isActive: user.isActive ?? true,
        isEmailVerified: user.isEmailVerified ?? true,
        isApproved: user.isApproved || 'approved',
        branchId: user.branchId || null,
        branchName: user.branchName || null,
        isBranchPIC: Boolean(user.isBranchPIC),
      });
    } catch (err: any) {
      // Không chặn luồng đăng nhập/đăng ký nếu Kafka tạm thời chưa sẵn sàng
      console.warn('[AuthService] Không thể bắn event auth.user.synced:', err?.message);
    }
  }

  async onApplicationBootstrap() {
    try {
      // Kiểm tra trạng thái sẵn sàng của dịch vụ xác thực Microservice
      const userCount = await this.userModel.countDocuments();
      if (userCount === 0) {
        console.warn('⚠️ [AuthService] Chưa có tài khoản người dùng trong CSDL. Vui lòng khởi tạo tài khoản quản trị hoặc đăng ký mới.');
      } else {
        console.log(`✅ [AuthService] Dịch vụ xác thực sẵn sàng hoạt động với ${userCount} tài khoản người dùng.`);
      }
    } catch (err: any) {
      console.warn('⚠️ [AuthService] Bỏ qua kiểm tra người dùng lúc khởi động:', err.message);
    }
  }

  /**
   * Chuẩn hóa số điện thoại Việt Nam (+84 / 84 -> 0) để đồng nhất khi đăng ký và đăng nhập.
   */
  private normalizePhoneVN(raw?: string): string {
    const cleaned = String(raw || '').replace(/[\s.-]/g, '').trim();
    if (cleaned.startsWith('+84') && cleaned.length === 12) {
      return '0' + cleaned.slice(3);
    }
    if (cleaned.startsWith('84') && cleaned.length === 11) {
      return '0' + cleaned.slice(2);
    }
    return cleaned;
  }

  // ============================================================
  // ĐĂNG KÝ - Tạo tài khoản mới + Cấp Token tức thì
  // ============================================================
  async register(dto: RegisterDto): Promise<any> {
    const email = (dto.email || '').toLowerCase().trim();
    const phone = this.normalizePhoneVN(dto.phone);

    // 1. Kiểm tra trùng lặp email
    const existing = await this.userModel.findOne({ email });
    if (existing) {
      throw new ConflictException(`Email "${dto.email}" đã được đăng ký!`);
    }

    // 2. Kiểm tra trùng lặp số điện thoại nếu có
    if (phone) {
      const existingPhone = await this.userModel.findOne({ phone });
      if (existingPhone) {
        throw new ConflictException(`Số điện thoại "${phone}" đã được đăng ký trên hệ thống! Vui lòng đăng nhập hoặc dùng số điện thoại khác.`);
      }
    }

    // Nguyên tắc Fail-closed: Bắt buộc người dùng phải tích chọn đồng ý Quy định bảo mật thông tin
    // Chặn triệt để khi bỏ trống (undefined/null), hoặc false, hoặc chuỗi "false"
    const isPrivacyAgreed = dto.agreePrivacy === true || dto.agreePrivacy === 'true';
    if (!isPrivacyAgreed) {
      throw new BadRequestException(
        'Bắt buộc người dùng phải đọc và đồng ý với Quy định bảo mật thông tin để đăng ký tài khoản (Fail-closed).',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    // Luôn ép quyền thấp nhất (user) cho mọi yêu cầu đăng ký công khai, chống leo thang đặc quyền
    const role = UserRole.USER;

    const newUser = new this.userModel({
      fullName: dto.fullName,
      email,
      passwordHash,
      role,
      isEmailVerified: true,
      phone: phone || undefined,
      isActive: true,
      isApproved: 'approved',
      // Lưu bằng chứng kiểm toán (Audit Trail) chấp thuận Quy định bảo mật thông tin theo giờ và phiên bản máy chủ
      privacyAgreed: true,
      privacyPolicyVersion: 'v1.0',
      privacyAgreedAt: new Date(),
    });

    let savedUser: any;
    try {
      savedUser = await newUser.save();
    } catch (saveErr: any) {
      // Bắt lỗi trùng lặp MongoDB E11000 và chuyển thành thông báo nghiệp vụ thân thiện
      if (saveErr.code === 11000 || saveErr.message?.includes('E11000')) {
        if (saveErr.keyPattern?.phone || saveErr.message?.includes('phone_1')) {
          throw new ConflictException(`Số điện thoại "${phone}" đã được đăng ký trên hệ thống! Vui lòng đăng nhập hoặc dùng số điện thoại khác.`);
        }
        if (saveErr.keyPattern?.email || saveErr.message?.includes('email_1')) {
          throw new ConflictException(`Email "${dto.email}" đã được đăng ký!`);
        }
        throw new ConflictException('Thông tin tài khoản (email hoặc số điện thoại) đã tồn tại trên hệ thống!');
      }
      throw saveErr;
    }

    const payload = {
      sub: savedUser._id.toString(),
      email: savedUser.email,
      role: savedUser.role,
      fullName: savedUser.fullName,
      branchId: savedUser.branchId || null,
      branchName: savedUser.branchName || null,
      phone: savedUser.phone || null,
    };

    const access_token = this.jwtService.sign(payload);

    // Đồng bộ user mới sang user-service (wdp301_user) qua Kafka để tránh lỗi 404 loyalty/clinical
    this.emitUserSynced(savedUser);

    return {
      message: 'Đăng ký tài khoản thành công!',
      access_token,
      user: {
        id: savedUser._id.toString(),
        email: savedUser.email,
        fullName: savedUser.fullName,
        role: savedUser.role,
        branchId: savedUser.branchId || null,
        branchName: savedUser.branchName || null,
        phone: savedUser.phone || null,
      },
    };
  }

  // ============================================================
  // ĐĂNG NHẬP - Xác thực và cấp JWT Token
  // ============================================================
  async login(dto: LoginDto): Promise<any> {
    const rawEmail = (dto.email || '').toLowerCase().trim();
    const rawPhone = this.normalizePhoneVN(dto.phone);

    if (!rawEmail && !rawPhone) {
      throw new UnauthorizedException('Vui lòng cung cấp email hoặc số điện thoại để đăng nhập!');
    }

    let userFromDb: any = null;

    // 1. Find user by phone if phone field is provided
    if (rawPhone) {
      userFromDb = await this.userModel.findOne({ phone: rawPhone });
    }

    // 2. If not found or phone not provided, check rawEmail field
    if (!userFromDb && rawEmail) {
      // Check if rawEmail matches a phone number format (hỗ trợ cả 0... lẫn +84.../84...)
      const normalizedFromEmailField = this.normalizePhoneVN(rawEmail);
      if (/^0\d{9,10}$/.test(normalizedFromEmailField) || /^\+?\d{9,15}$/.test(rawEmail)) {
        userFromDb = await this.userModel.findOne({
          phone: { $in: [normalizedFromEmailField, rawEmail] },
        });
      }

      // Query by email address if not found by phone
      if (!userFromDb) {
        userFromDb = await this.userModel.findOne({ email: rawEmail });
      }
    }

    if (!userFromDb) {
      throw new UnauthorizedException('Email, số điện thoại hoặc mật khẩu không chính xác!');
    }

    if (!userFromDb.isActive) {
      throw new UnauthorizedException('Tài khoản đã bị vô hiệu hóa! Vui lòng liên hệ quản trị viên.');
    }

    // Kiểm tra trạng thái tạm khóa tài khoản do nhập sai mật khẩu quá số lần quy định
    const now = Date.now();
    const lockUntilTime = userFromDb.lockUntil ? new Date(userFromDb.lockUntil).getTime() : 0;
    if (lockUntilTime > now) {
      const remainingMinutes = Math.max(1, Math.ceil((lockUntilTime - now) / 60000));
      throw new HttpException(
        `Tài khoản tạm thời bị khóa do nhập sai mật khẩu quá ${AuthService.MAX_FAILED_LOGIN_ATTEMPTS} lần. Vui lòng thử lại sau ${remainingMinutes} phút.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const isPasswordValid = await bcrypt.compare(dto.password, userFromDb.passwordHash);
    if (!isPasswordValid) {
      // Nếu thời gian khóa cũ đã hết hạn thì đếm lại từ đầu
      const isLockExpired = Boolean(userFromDb.lockUntil && lockUntilTime <= now);
      const nextAttempts = (isLockExpired ? 0 : Number(userFromDb.failedLoginAttempts || 0)) + 1;
      userFromDb.failedLoginAttempts = nextAttempts;

      if (nextAttempts >= AuthService.MAX_FAILED_LOGIN_ATTEMPTS) {
        userFromDb.lockUntil = new Date(now + AuthService.LOGIN_LOCK_DURATION_MS);
        await userFromDb.save();
        const lockMinutes = Math.ceil(AuthService.LOGIN_LOCK_DURATION_MS / 60000);
        throw new HttpException(
          `Bạn đã nhập sai mật khẩu ${AuthService.MAX_FAILED_LOGIN_ATTEMPTS} lần liên tiếp. Tài khoản bị tạm khóa trong ${lockMinutes} phút.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      userFromDb.lockUntil = null;
      await userFromDb.save();
      const remainingAttempts = AuthService.MAX_FAILED_LOGIN_ATTEMPTS - nextAttempts;
      throw new UnauthorizedException(
        `Email hoặc mật khẩu không chính xác! Bạn còn ${remainingAttempts} lần thử trước khi tài khoản bị tạm khóa.`,
      );
    }

    // Đăng nhập thành công -> đặt lại bộ đếm sai mật khẩu và cập nhật xác thực email nếu cần
    let shouldSaveUser = false;
    if (userFromDb.failedLoginAttempts || userFromDb.lockUntil) {
      userFromDb.failedLoginAttempts = 0;
      userFromDb.lockUntil = null;
      shouldSaveUser = true;
    }

    if (!userFromDb.isEmailVerified) {
      userFromDb.isEmailVerified = true;
      shouldSaveUser = true;
    }

    if (shouldSaveUser) {
      await userFromDb.save();
    }

    if (userFromDb.isTwoFactorEnabled) {
      await this.generateAndSendTwoFactorOtp(userFromDb._id.toString(), userFromDb.email);

      const tempPayload = {
        sub: userFromDb._id.toString(),
        email: userFromDb.email,
        is2faPending: true,
      };
      const tempToken = this.jwtService.sign(tempPayload, { expiresIn: '5m' });
      return {
        is2faRequired: true,
        tempToken,
      };
    }

    const payload = {
      sub: userFromDb._id.toString(),
      email: userFromDb.email,
      role: userFromDb.role,
      fullName: userFromDb.fullName,
      branchId: userFromDb.branchId || null,
      branchName: userFromDb.branchName || null,
      phone: userFromDb.phone || null,
      avatarUrl: userFromDb.avatarUrl || null,
      isBranchPIC: Boolean(userFromDb.isBranchPIC),
    };

    const access_token = this.jwtService.sign(payload);

    return {
      access_token,
      user: {
        id: userFromDb._id.toString(),
        email: userFromDb.email,
        fullName: userFromDb.fullName,
        role: userFromDb.role,
        branchId: userFromDb.branchId || null,
        branchName: userFromDb.branchName || null,
        phone: userFromDb.phone || null,
        avatarUrl: userFromDb.avatarUrl || null,
        points: userFromDb.points || 0,
        isBranchPIC: Boolean(userFromDb.isBranchPIC),
      },
    };
  }

  // ============================================================
  // GOOGLE LOGIN
  // ============================================================
  async googleLogin(profile: any): Promise<{
    access_token: string;
    user: { id: string; email: string; fullName: string; role: string; branchId?: string; branchName?: string; isBranchPIC?: boolean };
  }> {
    const email = (profile.email || '').toLowerCase().trim();
    const fullName = String(profile.fullName || profile.name || 'Người dùng Google').trim().slice(0, 100) || 'Người dùng Google';

    let userFromDb = await this.userModel.findOne({ email });

    if (!userFromDb) {
      // Sinh mật khẩu ngẫu nhiên chuẩn mật mã học CSPRNG cho tài khoản Google OAuth
      const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 12);
      userFromDb = new this.userModel({
        fullName,
        email,
        passwordHash,
        role: UserRole.USER,
        isActive: true,
        isEmailVerified: true,
        avatarUrl: profile.avatar || profile.picture || undefined,
        googleId: profile.id || profile.sub || undefined,
      });
      await userFromDb.save();
    }

    if (!userFromDb.isActive) {
      throw new UnauthorizedException('Tài khoản đã bị vô hiệu hóa!');
    }

    // Bắt buộc đi qua bước xác thực 2FA nếu tài khoản Google đã bật bảo mật 2 lớp
    if (userFromDb.isTwoFactorEnabled) {
      await this.generateAndSendTwoFactorOtp(userFromDb._id.toString(), userFromDb.email);
      const tempToken = this.jwtService.sign(
        { sub: userFromDb._id.toString(), email: userFromDb.email, is2faPending: true },
        { expiresIn: '5m' },
      );
      return {
        is2faRequired: true,
        tempToken,
        message: 'Tài khoản đã bật 2FA. Vui lòng nhập mã OTP gửi về email!',
      } as any;
    }

    const payload = {
      sub: userFromDb._id.toString(),
      email: userFromDb.email,
      role: userFromDb.role,
      fullName: userFromDb.fullName,
      branchId: userFromDb.branchId || null,
      branchName: userFromDb.branchName || null,
      phone: userFromDb.phone || null,
      avatarUrl: userFromDb.avatarUrl || null,
      isBranchPIC: Boolean(userFromDb.isBranchPIC),
    };

    const access_token = this.jwtService.sign(payload);

    // Đồng bộ user Google sang user-service (wdp301_user) để tránh 404 loyalty/clinical cho tài khoản mới
    this.emitUserSynced(userFromDb);

    return {
      access_token,
      user: {
        id: userFromDb._id.toString(),
        email: userFromDb.email,
        fullName: userFromDb.fullName,
        role: userFromDb.role,
        branchId: userFromDb.branchId || null,
        branchName: userFromDb.branchName || null,
        isBranchPIC: Boolean(userFromDb.isBranchPIC),
      },
    };
  }

  // ============================================================
  // XÁC MINH TOKEN - Dùng trong JWT Guard
  // ============================================================
  async validateToken(token: string): Promise<any> {
    try {
      const payload = this.jwtService.verify(token);
      if (!payload) throw new UnauthorizedException('Token không hợp lệ!');
      return payload;
    } catch {
      throw new UnauthorizedException('Token không hợp lệ hoặc đã hết hạn!');
    }
  }

  // ============================================================
  // QUÊN MẬT KHẨU - Gửi mã xác nhận qua Email
  // ============================================================
  async generateAndSendResetToken(email: string): Promise<{ message: string }> {
    const userExists = await this.userModel.findOne({ email });

    if (!userExists) {
      throw new NotFoundException(`Không tìm thấy tài khoản với email ${email}`);
    }

    // Sinh mã OTP 6 chữ số an toàn bằng CSPRNG thay cho Math.random()
    const otp = crypto.randomInt(100000, 1000000).toString();

    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 5);

    await this.tokenModel.deleteMany({ userId: email, type: TokenType.PASSWORD_RESET });

    await this.tokenModel.create({
      token: this.hashOtp(email, TokenType.PASSWORD_RESET, otp),
      type: TokenType.PASSWORD_RESET,
      expiresAt,
      userId: email,
      isUsed: false,
      failedAttempts: 0,
    });

    try {
      if (this.emailService.isEnabled) {
        await this.emailService.sendEmail({
          to: email,
          subject: 'Mã xác nhận khôi phục mật khẩu',
          html: `
            <div style="background-color: #f8fafc; padding: 40px 20px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
              <div style="max-width: 500px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05), 0 8px 10px -6px rgba(0, 0, 0, 0.01);">
                <div style="background: linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%); padding: 32px 24px; text-align: center;">
                  <h1 style="color: #ffffff; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 1px; text-shadow: 0 2px 4px rgba(0,0,0,0.1);">ABC Pharmacy</h1>
                </div>
                <div style="padding: 40px 32px;">
                  <h2 style="color: #0f172a; font-size: 22px; font-weight: 700; margin-top: 0; margin-bottom: 16px; text-align: center;">Khôi phục mật khẩu</h2>
                  <p style="color: #475569; font-size: 16px; line-height: 1.6; margin-bottom: 32px; text-align: center;">
                    Xin chào!<br>
                    Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn. Đây là mã xác nhận (OTP) của bạn:
                  </p>
                  <div style="text-align: center; margin-bottom: 32px;">
                    <div style="display: inline-block; padding: 4px; border-radius: 16px; background: linear-gradient(135deg, #e0f2fe 0%, #dbeafe 100%);">
                      <span style="display: block; letter-spacing: 8px; color: #1e40af; font-size: 40px; font-weight: 900; padding: 16px 32px; background-color: #ffffff; border-radius: 12px; box-shadow: inset 0 2px 4px rgba(0,0,0,0.02);">
                        ${otp}
                      </span>
                    </div>
                  </div>
                  <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; border-radius: 4px; margin-bottom: 32px;">
                    <p style="color: #b45309; font-size: 14px; margin: 0; text-align: center;">
                      <span style="margin-right: 4px; font-size: 16px;">⏳</span> Mã xác nhận sẽ hết hạn sau <strong>5 phút</strong>.
                    </p>
                  </div>
                  <hr style="border: none; border-top: 1px solid #e2e8f0; margin-bottom: 24px;">
                  <p style="color: #64748b; font-size: 14px; line-height: 1.6; margin: 0; text-align: center;">
                    Nếu bạn không yêu cầu đổi mật khẩu, hãy bỏ qua email này.<br>Tài khoản của bạn vẫn an toàn.<br><br>
                    Trân trọng,<br>
                    <strong style="color: #0f172a;">Đội ngũ ABC Pharmacy</strong>
                  </p>
                </div>
              </div>
            </div>
          `,
        });
        console.log(`✉️ [Email] Đã gửi OTP đặt lại mật khẩu đến ${email}`);
      } else {
        console.warn(`⚠️ [MOCK EMAIL] Dịch vụ gửi email đang tắt; đã tạo OTP đặt lại mật khẩu cho ${email} (không ghi log mã OTP).`);
      }
    } catch (error: any) {
      console.error(`❌ [Email Error] Lỗi gửi mail OTP: ${error.message}`);
      throw new InternalServerErrorException('Không thể gửi email mã xác nhận lúc này. Vui lòng thử lại sau.');
    }

    return { message: 'Mã xác nhận đã được gửi đến email của bạn!' };
  }

  // ============================================================
  // ĐỒNG BỘ TÀI KHOẢN NHÂN VIÊN TỪ USER SERVICE SANG AUTH SERVICE
  // ============================================================
  async syncEmployeeUser(payload: {
    _id?: string;
    email: string;
    fullName?: string;
    role?: string;
    branchId?: string;
    phone?: string;
    passwordHash?: string;
    password?: string;
  }): Promise<any> {
    const email = (payload.email || '').toLowerCase().trim();
    if (!email) {
      throw new BadRequestException('Email không hợp lệ khi đồng bộ nhân sự');
    }

    let user: any = await this.userModel.findOne({ email });

    // Danh sách vai trò đặc quyền bị cấm tạo/ghi đè qua event đồng bộ Kafka chung
    const PROTECTED_ROLES = new Set([UserRole.ADMIN, UserRole.DIRECTOR, 'admin', 'director']);
    const incomingRole = String(payload.role || '').toLowerCase();

    if (user) {
      const existingRole = String(user.role || '').toLowerCase();
      // Không cho phép event đồng bộ ghi đè tài khoản admin/director hiện hữu hoặc nâng quyền lên admin/director
      if (PROTECTED_ROLES.has(existingRole)) {
        throw new ForbiddenException('Không được phép ghi đè tài khoản admin/director qua sự kiện đồng bộ');
      }
      if (incomingRole && PROTECTED_ROLES.has(incomingRole)) {
        throw new ForbiddenException('Không được phép nâng quyền lên admin/director qua sự kiện đồng bộ');
      }
      // Cập nhật thông tin nhân sự (chỉ hash mật khẩu khi có truyền password mới)
      let shouldRevoke = false;
      if (payload.fullName) user.fullName = payload.fullName;
      if (payload.role && payload.role !== user.role) {
        user.role = payload.role as any;
        shouldRevoke = true;
      }
      if (payload.branchId !== undefined && payload.branchId !== user.branchId) {
        user.branchId = payload.branchId;
        shouldRevoke = true;
      }
      if (payload.phone) user.phone = payload.phone;
      if (payload.passwordHash) {
        user.passwordHash = payload.passwordHash;
        shouldRevoke = true;
      } else if (payload.password) {
        user.passwordHash = await bcrypt.hash(payload.password, 12);
        shouldRevoke = true;
      }
      // Không tự động mở khóa isActive/isApproved cho tài khoản đã bị ban/khóa
      if (shouldRevoke) {
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
      }
      await user.save();
    } else {
      // Không cho phép tạo mới tài khoản đặc quyền admin/director qua sự kiện đồng bộ Kafka
      if (incomingRole && PROTECTED_ROLES.has(incomingRole)) {
        throw new ForbiddenException('Không được phép tạo tài khoản admin/director qua sự kiện đồng bộ');
      }
      // Chỉ hash mật khẩu khi tạo mới tài khoản trong Auth Service (sinh ngẫu nhiên nếu không truyền)
      const passwordHash =
        payload.passwordHash ||
        (payload.password ? await bcrypt.hash(payload.password, 12) : await bcrypt.hash(crypto.randomUUID(), 12));

      // Tạo mới tài khoản trong Auth Service database, giữ nguyên _id từ User Service nếu hợp lệ để tránh lệch danh tính
      const syncedObjectId =
        payload._id && Types.ObjectId.isValid(payload._id)
          ? new Types.ObjectId(payload._id)
          : undefined;
      user = new this.userModel({
        ...(syncedObjectId ? { _id: syncedObjectId } : {}),
        email,
        fullName: payload.fullName || email,
        role: payload.role || UserRole.BRANCH,
        branchId: payload.branchId || null,
        phone: payload.phone || undefined,
        passwordHash,
        isActive: true,
        isApproved: 'approved',
        isEmailVerified: true,
        privacyAgreed: true,
        privacyPolicyVersion: 'v1.0',
        privacyAgreedAt: new Date(),
      });
      await user.save();
    }
    return user;
  }

  // ============================================================
  // ĐỒNG BỘ TRẠNG THÁI (BAN / DELETE / ĐỔI ROLE / ĐỔI CHI NHÁNH) VÀ THU HỒI PHIÊN
  // ============================================================
  async syncEmployeeStatus(payload: {
    _id?: string;
    email?: string;
    isActive?: boolean;
    deleted?: boolean;
    role?: string;
    branchId?: string | null;
  }): Promise<{ updated: boolean; userId?: string; isActive?: boolean; tokenVersion?: number }> {
    const email = payload.email ? String(payload.email).toLowerCase().trim() : '';
    let user: any = null;
    if (payload._id && Types.ObjectId.isValid(payload._id)) {
      user = await this.userModel.findById(payload._id);
    }
    if (!user && email) {
      user = await this.userModel.findOne({ email });
    }
    if (!user) {
      return { updated: false };
    }

    const PROTECTED_ROLES = new Set([UserRole.ADMIN, UserRole.DIRECTOR, 'admin', 'director']);
    const incomingRole = String(payload.role || '').toLowerCase();
    const existingRole = String(user.role || '').toLowerCase();
    if (incomingRole && PROTECTED_ROLES.has(incomingRole) && !PROTECTED_ROLES.has(existingRole)) {
      throw new ForbiddenException('Không được phép nâng quyền lên admin/director qua sự kiện đồng bộ trạng thái');
    }

    if (payload.deleted === true) {
      user.isActive = false;
      user.isApproved = 'rejected';
      user.tokenVersion = Number(user.tokenVersion || 0) + 1;
      await user.save();
      return {
        updated: true,
        userId: user._id.toString(),
        isActive: false,
        tokenVersion: user.tokenVersion,
      };
    }

    let shouldRevoke = false;
    if (typeof payload.isActive === 'boolean' && user.isActive !== payload.isActive) {
      user.isActive = payload.isActive;
      if (payload.isActive === false) {
        shouldRevoke = true;
      }
    }
    if (payload.role && payload.role !== user.role) {
      user.role = payload.role as any;
      shouldRevoke = true;
    }
    if (payload.branchId !== undefined && payload.branchId !== user.branchId) {
      user.branchId = payload.branchId;
      shouldRevoke = true;
    }
    if (shouldRevoke) {
      user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    }

    await user.save();
    return {
      updated: true,
      userId: user._id.toString(),
      isActive: user.isActive,
      tokenVersion: Number(user.tokenVersion || 0),
    };
  }

  /**
   * Đồng bộ 3 trường hồ sơ cơ bản (fullName, phone, address) từ User Service sang Auth DB.
   * Tuyệt đối không cho phép thay đổi role, passwordHash hay trạng thái tài khoản qua sự kiện này.
   */
  async syncUserProfile(payload: {
    userId?: string;
    email?: string;
    fullName?: string;
    phone?: string;
    address?: string;
  }): Promise<void> {
    let user: any = null;
    if (payload.userId && Types.ObjectId.isValid(payload.userId)) {
      user = await this.userModel.findById(payload.userId);
    }
    if (!user && payload.email) {
      user = await this.userModel.findOne({ email: String(payload.email).toLowerCase().trim() });
    }
    if (!user) return;

    if (typeof payload.fullName === 'string' && payload.fullName.trim()) {
      user.fullName = payload.fullName.trim();
    }
    if (payload.phone !== undefined) {
      user.phone = payload.phone ? String(payload.phone).trim() : undefined;
    }
    if (payload.address !== undefined) {
      user.address = String(payload.address || '').trim();
    }

    try {
      await user.save();
    } catch (err: any) {
      console.warn(`[AuthService] Lỗi đồng bộ profile sang Auth DB: ${err?.message}`);
    }
  }

  // ============================================================
  // TỰ ĐỘNG GỬI EMAIL CHÀO MỪNG & THIẾT LẬP MẬT KHẨU NHÂN VIÊN MỚI
  // ============================================================
  async generateAndSendWelcomeResetToken(
    email: string,
    fullName?: string,
    branchId?: string,
    role?: string,
    passwordHash?: string,
  ): Promise<{ message: string }> {
    let userExists: any = await this.userModel.findOne({ email });
    if (!userExists) {
      // Tự động tạo và đồng bộ nhân sự vào Auth Database nếu chưa có
      userExists = await this.syncEmployeeUser({
        email,
        fullName,
        branchId,
        role,
        passwordHash,
      });
    }

    // Sinh token kích hoạt mật khẩu nhân sự độ entropy cao (32 byte CSPRNG) thay vì OTP 6 số gắn trên URL
    const resetSecretToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date();
    // Hạn dùng 24 giờ cho nhân sự mới kích hoạt
    expiresAt.setHours(expiresAt.getHours() + 24);

    await this.tokenModel.deleteMany({ userId: email, type: TokenType.PASSWORD_RESET });
    await this.tokenModel.create({
      token: this.hashOtp(email, TokenType.PASSWORD_RESET, resetSecretToken),
      type: TokenType.PASSWORD_RESET,
      expiresAt,
      userId: email,
      isUsed: false,
      failedAttempts: 0,
    });

    try {
      if (this.emailService.isEnabled) {
        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
        const resetLink = `${frontendUrl}/reset-password?email=${encodeURIComponent(email)}&token=${encodeURIComponent(resetSecretToken)}`;
        const roleName = role === 'pharmacist' ? 'Dược sĩ' : role === 'branch' ? 'Quản lý cơ sở' : 'Nhân sự';
        const safeFullName = this.escapeHtml(fullName || 'Đồng nghiệp');
        const safeBranchLabel = this.escapeHtml(branchId ? `Chi nhánh ${branchId}` : 'Hệ thống ABC Pharmacy');

        await this.emailService.sendEmail({
          to: email,
          subject: 'Chào mừng gia nhập ABC Pharmacy - Thiết lập mật khẩu tài khoản',
          html: `
            <div style="background-color: #f8fafc; padding: 40px 20px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
              <div style="max-width: 540px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
                <div style="background: linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%); padding: 32px 24px; text-align: center;">
                  <h1 style="color: #ffffff; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 1px;">ABC Pharmacy</h1>
                  <p style="color: #e0f2fe; margin: 8px 0 0 0; font-size: 14px;">Hệ thống Quản lý Chuỗi Nhà thuốc Toàn quốc</p>
                </div>
                <div style="padding: 36px 32px;">
                  <h2 style="color: #0f172a; font-size: 20px; font-weight: 700; margin-top: 0; margin-bottom: 16px; text-align: center;">Kích hoạt tài khoản nhân viên</h2>
                  <p style="color: #334155; font-size: 15px; line-height: 1.6; margin-bottom: 20px;">
                    Xin chào <strong>${safeFullName}</strong>,<br>
                    Tài khoản nhân sự của bạn đã được quản lý khởi tạo thành công tại <strong>${safeBranchLabel}</strong> với vai trò <strong>${roleName}</strong>.
                  </p>
                  <p style="color: #334155; font-size: 15px; line-height: 1.6; margin-bottom: 24px;">
                    Để bắt đầu làm việc và bảo mật tài khoản, vui lòng nhấp trực tiếp vào nút bên dưới để thiết lập mật khẩu cá nhân (liên kết dùng 1 lần và có hiệu lực 24 giờ):
                  </p>
                  <div style="text-align: center; margin-bottom: 28px;">
                    <a href="${resetLink}" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 15px; padding: 12px 28px; border-radius: 8px;">
                      Thiết lập mật khẩu ngay
                    </a>
                  </div>
                  <div style="background-color: #f0fdf4; border-left: 4px solid #16a34a; padding: 14px; border-radius: 4px; margin-bottom: 28px;">
                    <p style="color: #166534; font-size: 13px; margin: 0;">
                      Mã xác nhận kích hoạt này có hiệu lực trong vòng <strong>24 giờ</strong> kể từ thời điểm nhận thư.
                    </p>
                  </div>
                  <hr style="border: none; border-top: 1px solid #e2e8f0; margin-bottom: 20px;">
                  <p style="color: #64748b; font-size: 13px; line-height: 1.6; margin: 0; text-align: center;">
                    Nếu bạn không làm việc tại ABC Pharmacy hoặc nghi ngờ bị nhầm lẫn, vui lòng liên hệ quản lý cơ sở.<br><br>
                    Trân trọng,<br>
                    <strong style="color: #0f172a;">Ban Quản Trị ABC Pharmacy</strong>
                  </p>
                </div>
              </div>
            </div>
          `,
        });
        console.log(`[Email] Da gui email chao mung va OTP thiet lap mat khau den ${email}`);
      } else {
        console.warn(`[MOCK EMAIL] Dich vu email dang tat; da tao OTP chao mung cho ${email} (khong ghi log ma OTP).`);
      }
    } catch (error: any) {
      console.error(`[Email Error] Loi gui mail chao mung: ${error.message}`);
    }

    return { message: 'Đã gửi email thiết lập mật khẩu đến nhân viên mới' };
  }

  // ============================================================
  // ĐẶT LẠI MẬT KHẨU
  // ============================================================
  async resetPassword(email: string, token: string, newPassword: string): Promise<{ message: string }> {
    // Kiểm tra độ mạnh mật khẩu ngay tại service (Defense-in-Depth)
    if (!STRONG_PASSWORD_REGEX.test(String(newPassword || ''))) {
      throw new BadRequestException(STRONG_PASSWORD_MESSAGE);
    }

    await this.verifyAndConsumeOtp(
      email,
      TokenType.PASSWORD_RESET,
      token,
      'Mã xác nhận không đúng hoặc không tồn tại!',
      'Mã xác nhận đã hết hạn!',
    );

    const passwordHash = await bcrypt.hash(newPassword, 12);

    const mongoUser = await this.userModel.findOne({ email });
    if (!mongoUser) {
      throw new NotFoundException('Không tìm thấy tài khoản để đổi mật khẩu');
    }
    mongoUser.passwordHash = passwordHash;
    // Tự động đánh dấu email đã xác thực nếu họ đổi mật khẩu thành công (chứng tỏ họ sở hữu email này)
    mongoUser.isEmailVerified = true;
    // Vô hiệu hóa toàn bộ thiết bị sinh trắc học theo chuẩn ngân hàng khi đổi mật khẩu
    mongoUser.biometricDevices = [];
    // Tăng tokenVersion để thu hồi toàn bộ JWT cũ ngay sau khi đặt lại mật khẩu
    mongoUser.tokenVersion = Number(mongoUser.tokenVersion || 0) + 1;
    await mongoUser.save();

    return { message: 'Đổi mật khẩu thành công! Bạn có thể đăng nhập ngay bây giờ.' };
  }

  // ============================================================
  // GỬI MÃ OTP RIÊNG ĐỂ XÁC NHẬN ĐỔI MẬT KHẨU (Tách biệt khỏi 2FA login)
  // ============================================================
  async requestChangePasswordOtp(userId: string): Promise<{ message: string }> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy tài khoản!');
    }
    if ((user as any).isBanned || (user as any).isActive === false) {
      throw new UnauthorizedException('Tài khoản đã bị khóa hoặc vô hiệu hóa!');
    }

    // Dùng TokenType.CHANGE_PASSWORD_OTP riêng để chặn replay chéo giữa login 2FA và đổi mật khẩu
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 5);

    await this.tokenModel.deleteMany({ userId: user.email, type: TokenType.CHANGE_PASSWORD_OTP });
    await this.tokenModel.create({
      token: this.hashOtp(user.email, TokenType.CHANGE_PASSWORD_OTP, otp),
      type: TokenType.CHANGE_PASSWORD_OTP,
      expiresAt,
      userId: user.email,
      isUsed: false,
      failedAttempts: 0,
    });

    if (this.emailService.isEnabled) {
      await this.emailService.sendEmail({
        to: user.email,
        subject: 'Mã xác nhận đổi mật khẩu — ABC Pharmacy',
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px;">
            <h2 style="color: #004bb5;">Xác nhận đổi mật khẩu</h2>
            <p>Mã xác thực OTP 6 chữ số để đổi mật khẩu của bạn là:</p>
            <div style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #1e40af; padding: 16px 0;">${otp}</div>
            <p style="color: #64748b; font-size: 13px;">Mã có hiệu lực trong <strong>5 phút</strong>. Nếu bạn không yêu cầu đổi mật khẩu, hãy bảo mật tài khoản ngay.</p>
          </div>
        `,
      });
    } else {
      console.warn(`⚠️ [MOCK EMAIL] Dịch vụ gửi email đang tắt; đã tạo OTP đổi mật khẩu cho ${user.email} (không ghi log mã OTP).`);
    }

    return {
      message: 'Mã xác thực OTP đổi mật khẩu đã được gửi vào email của bạn!',
    };
  }

  // ============================================================
  // ĐỔI MẬT KHẨU (CHO USER ĐÃ ĐĂNG NHẬP)
  // ============================================================
  async changePassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
    twoFactorCode?: string,
  ): Promise<{ message: string }> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy tài khoản!');
    }
    if ((user as any).isBanned || (user as any).isActive === false) {
      throw new UnauthorizedException('Tài khoản đã bị khóa hoặc vô hiệu hóa!');
    }

    const isPasswordValid = await bcrypt.compare(oldPassword, user.passwordHash);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Mật khẩu cũ không chính xác!');
    }

    // Kiểm tra độ mạnh mật khẩu mới bằng quy tắc dùng chung
    if (!STRONG_PASSWORD_REGEX.test(String(newPassword || ''))) {
      throw new BadRequestException(STRONG_PASSWORD_MESSAGE);
    }

    // Ngăn đặt lại mật khẩu trùng với mật khẩu hiện tại
    if (oldPassword === newPassword) {
      throw new BadRequestException('Mật khẩu mới không được trùng với mật khẩu hiện tại!');
    }

    // Bắt buộc xác thực OTP email 6 chữ số với tài khoản khách hàng (user) hoặc tài khoản đã bật 2FA
    if (user.role === UserRole.USER || user.isTwoFactorEnabled) {
      const normalizedCode = String(twoFactorCode || '').trim();
      if (!OTP_6_DIGITS_REGEX.test(normalizedCode)) {
        throw new UnauthorizedException(
          'Vui lòng nhập mã xác thực OTP 6 chữ số đã gửi về email để đổi mật khẩu!',
        );
      }
      await this.verifyAndConsumeOtp(
        user.email,
        TokenType.CHANGE_PASSWORD_OTP,
        normalizedCode,
        'Mã xác thực OTP không chính xác!',
        'Mã xác thực OTP đã hết hạn!',
      );
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    user.passwordHash = passwordHash;
    // Vô hiệu hóa toàn bộ thiết bị sinh trắc học theo chuẩn ngân hàng khi đổi mật khẩu
    user.biometricDevices = [];
    // Tăng tokenVersion để thu hồi toàn bộ JWT cũ ngay sau khi đổi mật khẩu
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    // Gửi email xác nhận đổi mật khẩu thành công
    try {
      if (this.emailService.isEnabled) {
        await this.emailService.sendEmail({
          to: user.email,
          subject: 'Xác nhận thay đổi mật khẩu thành công',
          html: `
            <div style="background-color: #f8fafc; padding: 40px 20px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
              <div style="max-width: 500px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05), 0 8px 10px -6px rgba(0, 0, 0, 0.01);">
                <div style="background: linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%); padding: 32px 24px; text-align: center;">
                  <h1 style="color: #ffffff; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 1px; text-shadow: 0 2px 4px rgba(0,0,0,0.1);">ABC Pharmacy</h1>
                </div>
                <div style="padding: 40px 32px;">
                  <h2 style="color: #0f172a; font-size: 22px; font-weight: 700; margin-top: 0; margin-bottom: 16px; text-align: center;">Thay đổi mật khẩu thành công</h2>
                  <p style="color: #475569; font-size: 16px; line-height: 1.6; margin-bottom: 32px; text-align: center;">
                    Xin chào <strong>${user.fullName}</strong>,<br>
                    Mật khẩu của tài khoản <strong>${user.email}</strong> đã được thay đổi thành công vào lúc ${new Date().toLocaleString('vi-VN')}.
                  </p>
                  <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; border-radius: 4px; margin-bottom: 32px;">
                    <p style="color: #b45309; font-size: 14px; margin: 0; text-align: center;">
                      Nếu bạn không thực hiện thay đổi này, vui lòng liên hệ ngay với chúng tôi để bảo mật tài khoản.
                    </p>
                  </div>
                  <hr style="border: none; border-top: 1px solid #e2e8f0; margin-bottom: 24px;">
                  <p style="color: #64748b; font-size: 14px; line-height: 1.6; margin: 0; text-align: center;">
                    Trân trọng,<br>
                    <strong style="color: #0f172a;">Đội ngũ ABC Pharmacy</strong>
                  </p>
                </div>
              </div>
            </div>
          `,
        });
        console.log(`✉️ [Email] Đã gửi thông báo đổi mật khẩu đến ${user.email}`);
      } else {
        console.warn(`⚠️ [MOCK EMAIL] Thông báo đổi mật khẩu thành công đã được gửi đến ${user.email}.`);
      }
    } catch (error: any) {
      console.error(`❌ [Email Error] Lỗi gửi email xác nhận đổi mật khẩu: ${error.message}`);
    }

    return { message: 'Đổi mật khẩu thành công!' };
  }

  // ============================================================
  // LẤY THÔNG TIN USER THEO ID
  // ============================================================
  async getUserById(id: string): Promise<any> {
    const user = await this.userModel.findById(id).select('-passwordHash').exec();
    if (!user) {
      throw new NotFoundException(`Không tìm thấy tài khoản!`);
    }
    return user.toObject();
  }

  // ============================================================
  // 2FA - TẠO VÀ GỬI OTP QUA EMAIL
  // ============================================================
  async generateAndSendTwoFactorOtp(userId: string, email: string): Promise<any> {
    // Sinh mã OTP 6 chữ số an toàn bằng CSPRNG thay cho Math.random()
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 5);

    await this.tokenModel.deleteMany({ userId: email, type: TokenType.TWO_FACTOR });
    await this.tokenModel.create({
      token: this.hashOtp(email, TokenType.TWO_FACTOR, otp),
      type: TokenType.TWO_FACTOR,
      expiresAt,
      userId: email,
      isUsed: false,
      failedAttempts: 0,
    });

    try {
      if (this.emailService.isEnabled) {
        await this.emailService.sendEmail({
          to: email,
          subject: 'Mã xác nhận bảo mật 2 lớp (2FA)',
          html: `
            <div style="background-color: #f8fafc; padding: 40px 20px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
              <div style="max-width: 500px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05), 0 8px 10px -6px rgba(0, 0, 0, 0.01);">
                <div style="background: linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%); padding: 32px 24px; text-align: center;">
                  <h1 style="color: #ffffff; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 1px; text-shadow: 0 2px 4px rgba(0,0,0,0.1);">ABC Pharmacy</h1>
                </div>
                <div style="padding: 40px 32px;">
                  <h2 style="color: #0f172a; font-size: 22px; font-weight: 700; margin-top: 0; margin-bottom: 16px; text-align: center;">Xác thực 2 lớp (2FA)</h2>
                  <p style="color: #475569; font-size: 16px; line-height: 1.6; margin-bottom: 32px; text-align: center;">
                    Xin chào!<br>
                    Đây là mã xác nhận (OTP) để thực hiện xác thực 2 lớp của bạn:
                  </p>
                  <div style="text-align: center; margin-bottom: 32px;">
                    <div style="display: inline-block; padding: 4px; border-radius: 16px; background: linear-gradient(135deg, #e0f2fe 0%, #dbeafe 100%);">
                      <span style="display: block; letter-spacing: 8px; color: #1e40af; font-size: 40px; font-weight: 900; padding: 16px 32px; background-color: #ffffff; border-radius: 12px; box-shadow: inset 0 2px 4px rgba(0,0,0,0.02);">
                        ${otp}
                      </span>
                    </div>
                  </div>
                  <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; border-radius: 4px; margin-bottom: 32px;">
                    <p style="color: #b45309; font-size: 14px; margin: 0; text-align: center;">
                      <span style="margin-right: 4px; font-size: 16px;">⏳</span> Mã xác nhận sẽ hết hạn sau <strong>5 phút</strong>.
                    </p>
                  </div>
                  <hr style="border: none; border-top: 1px solid #e2e8f0; margin-bottom: 24px;">
                  <p style="color: #64748b; font-size: 14px; line-height: 1.6; margin: 0; text-align: center;">
                    Nếu bạn không thực hiện yêu cầu này, vui lòng bảo mật lại tài khoản ngay lập tức.<br><br>
                    Trân trọng,<br>
                    <strong style="color: #0f172a;">Đội ngũ ABC Pharmacy</strong>
                  </p>
                </div>
              </div>
            </div>
          `,
        });
        console.log(`✉️ [Email] Đã gửi OTP 2FA đến ${email}`);
      } else {
        console.warn(`⚠️ [MOCK EMAIL] Dịch vụ gửi email đang tắt; đã tạo OTP 2FA cho ${email} (không ghi log mã OTP).`);
      }
    } catch (error: any) {
      console.error(`❌ [Email Error] Lỗi gửi OTP 2FA: ${error.message}`);
    }
  }

  // ============================================================
  // 2FA - YÊU CẦU BẬT 2FA (GỬI OTP VỀ EMAIL)
  // ============================================================
  async generateTwoFactorSecret(userId: string): Promise<any> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy tài khoản!');
    }

    if (user.isTwoFactorEnabled) {
      throw new ConflictException('Xác thực 2 lớp đã được bật trên tài khoản này!');
    }

    await this.generateAndSendTwoFactorOtp(user._id.toString(), user.email);

    return {
      message: 'Mã xác nhận kích hoạt 2FA đã được gửi vào email của bạn!',
    };
  }

  // ============================================================
  // 2FA - XÁC THỰC KÍCH HOẠT 2FA
  // ============================================================
  async enableTwoFactor(userId: string, token: string): Promise<any> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy tài khoản!');
    }

    await this.verifyAndConsumeOtp(
      user.email,
      TokenType.TWO_FACTOR,
      token,
      'Mã xác nhận OTP không chính xác!',
      'Mã xác nhận OTP đã hết hạn!',
    );

    user.isTwoFactorEnabled = true;
    await user.save();

    return { message: 'Đã kích hoạt xác thực 2 lớp (2FA) qua Email thành công!' };
  }

  // ============================================================
  // 2FA - YÊU CẦU TẮT 2FA (GỬI OTP VỀ EMAIL HOẶC XÁC NHẬN TẮT)
  // ============================================================
  async disableTwoFactor(userId: string, token?: string): Promise<any> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy tài khoản!');
    }

    if (!user.isTwoFactorEnabled) {
      throw new ConflictException('Tài khoản chưa bật xác thực 2 lớp!');
    }

    // Nếu không truyền token -> Sinh OTP gửi về email để chuẩn bị tắt
    if (!token) {
      await this.generateAndSendTwoFactorOtp(user._id.toString(), user.email);
      return { message: 'Mã xác thực tắt 2FA đã được gửi vào email của bạn!' };
    }

    // Nếu truyền token -> xác thực OTP để tắt (verifyAndConsumeOtp đã đánh dấu isUsed=true nguyên tử)
    await this.verifyAndConsumeOtp(
      user.email,
      TokenType.TWO_FACTOR,
      token,
      'Mã xác nhận OTP không chính xác!',
      'Mã xác nhận OTP đã hết hạn!',
    );

    user.isTwoFactorEnabled = false;
    await user.save();

    return { message: 'Đã hủy kích hoạt xác thực 2 lớp (2FA) thành công!' };
  }

  // ============================================================
  // 2FA - ĐĂNG NHẬP BƯỚC 2 (XÁC THỰC OTP ĐĂNG NHẬP VÀ CẤP TOKEN)
  // ============================================================
  async authenticateTwoFactor(tempToken: string, token: string): Promise<any> {
    let payload: any;
    try {
      payload = this.jwtService.verify(tempToken);
    } catch {
      throw new UnauthorizedException('Phiên xác thực tạm thời không hợp lệ hoặc đã hết hạn!');
    }

    if (!payload || !payload.is2faPending) {
      throw new UnauthorizedException('Token không hợp lệ!');
    }

    const user = await this.userModel.findById(payload.sub);
    if (!user) {
      throw new NotFoundException('Không tìm thấy thông tin tài khoản!');
    }

    if (!user.isTwoFactorEnabled) {
      throw new ConflictException('Xác thực 2 lớp không được bật cho tài khoản này!');
    }

    const verificationToken = await this.verifyAndConsumeOtp(
      user.email,
      TokenType.TWO_FACTOR,
      token,
      'Mã OTP không chính xác!',
      'Mã OTP đã hết hạn!',
    );

    verificationToken.isUsed = true;
    await verificationToken.save();

    // Cấp JWT Token chính thức
    const finalPayload = {
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      branchId: user.branchId,
      isBranchPIC: Boolean(user.isBranchPIC),
    };

    const access_token = this.jwtService.sign(finalPayload);

    return {
      access_token,
      user: {
        id: user._id.toString(),
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        isBranchPIC: Boolean(user.isBranchPIC),
      },
    };
  }

  // ============================================================
  // ĐĂNG KÝ - SINH VÀ GỬI OTP KÍCH HOẠT QUA EMAIL
  // ============================================================
  async generateAndSendVerificationOtp(email: string): Promise<any> {
    // Sinh mã OTP 6 chữ số an toàn bằng CSPRNG thay cho Math.random()
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 5);

    // Xóa các token kích hoạt cũ của email này
    await this.tokenModel.deleteMany({ userId: email, type: TokenType.EMAIL_VERIFICATION });

    // Tạo token kích hoạt mới
    await this.tokenModel.create({
      token: this.hashOtp(email, TokenType.EMAIL_VERIFICATION, otp),
      type: TokenType.EMAIL_VERIFICATION,
      expiresAt,
      userId: email,
      isUsed: false,
      failedAttempts: 0,
    });

    try {
      if (this.emailService.isEnabled) {
        await this.emailService.sendEmail({
          to: email,
          subject: 'Mã xác thực kích hoạt tài khoản',
          html: `
            <div style="background-color: #f8fafc; padding: 40px 20px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
              <div style="max-width: 500px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05), 0 8px 10px -6px rgba(0, 0, 0, 0.01);">
                <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 32px 24px; text-align: center;">
                  <h1 style="color: #ffffff; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 1px; text-shadow: 0 2px 4px rgba(0,0,0,0.1);">ABC Pharmacy</h1>
                </div>
                <div style="padding: 40px 32px;">
                  <h2 style="color: #0f172a; font-size: 22px; font-weight: 700; margin-top: 0; margin-bottom: 16px; text-align: center;">Kích hoạt tài khoản</h2>
                  <p style="color: #475569; font-size: 16px; line-height: 1.6; margin-bottom: 32px; text-align: center;">
                    Xin chào!<br>
                    Cảm ơn bạn đã đăng ký tài khoản tại ABC Pharmacy. Đây là mã xác thực OTP của bạn:
                  </p>
                  <div style="text-align: center; margin-bottom: 32px;">
                    <div style="display: inline-block; padding: 4px; border-radius: 16px; background: linear-gradient(135deg, #d1fae5 0%, #a7f3d0 100%);">
                      <span style="display: block; letter-spacing: 8px; color: #065f46; font-size: 40px; font-weight: 900; padding: 16px 32px; background-color: #ffffff; border-radius: 12px; box-shadow: inset 0 2px 4px rgba(0,0,0,0.02);">
                        ${otp}
                      </span>
                    </div>
                  </div>
                  <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; border-radius: 4px; margin-bottom: 32px;">
                    <p style="color: #b45309; font-size: 14px; margin: 0; text-align: center;">
                      <span style="margin-right: 4px; font-size: 16px;">⏳</span> Mã xác nhận sẽ hết hạn sau <strong>5 phút</strong>.
                    </p>
                  </div>
                  <hr style="border: none; border-top: 1px solid #e2e8f0; margin-bottom: 24px;">
                  <p style="color: #64748b; font-size: 14px; line-height: 1.6; margin: 0; text-align: center;">
                    Nếu bạn không đăng ký tài khoản tại hệ thống của chúng tôi, vui lòng bỏ qua email này.<br><br>
                    Trân trọng,<br>
                    <strong style="color: #0f172a;">Đội ngũ ABC Pharmacy</strong>
                  </p>
                </div>
              </div>
            </div>
          `,
        });
        console.log(`✉️ [Email] Đã gửi OTP kích hoạt đến ${email}`);
      } else {
        console.warn(`⚠️ [MOCK EMAIL] Dịch vụ gửi email đang tắt; đã tạo OTP kích hoạt cho ${email} (không ghi log mã OTP).`);
      }
    } catch (error: any) {
      console.error(`❌ [Email Error] Lỗi gửi OTP kích hoạt: ${error.message}`);
    }
  }

  // ============================================================
  // ĐĂNG KÝ - XÁC THỰC EMAIL BẰNG MÃ OTP
  // ============================================================
  async verifyEmail(email: string, token: string): Promise<any> {
    const verificationToken = await this.verifyAndConsumeOtp(
      email,
      TokenType.EMAIL_VERIFICATION,
      token,
      'Mã xác nhận OTP không chính xác!',
      'Mã xác nhận OTP đã hết hạn!',
    );

    const user = await this.userModel.findOne({ email });
    if (!user) {
      throw new NotFoundException('Không tìm thấy thông tin tài khoản!');
    }

    user.isEmailVerified = true;
    await user.save();

    verificationToken.isUsed = true;
    await verificationToken.save();

    return { message: 'Xác thực email thành công! Tài khoản của bạn đã được kích hoạt.' };
  }

  // ============================================================
  // ĐĂNG KÝ - GỬI LẠI MÃ OTP KÍCH HOẠT
  // ============================================================
  async resendVerificationOtp(email: string): Promise<any> {
    const user = await this.userModel.findOne({ email });
    if (!user) {
      throw new NotFoundException('Không tìm thấy tài khoản với email này!');
    }

    if (user.isEmailVerified) {
      throw new ConflictException('Tài khoản này đã được xác thực trước đó!');
    }

    await this.generateAndSendVerificationOtp(email);

    return { message: 'Mã xác nhận mới đã được gửi vào email của bạn!' };
  }

  // ============================================================
  // SINH TRẮC HỌC CHUẨN NGÂN HÀNG (FIDO2 / CHALLENGE-RESPONSE)
  // ============================================================

  /**
   * Đăng ký hoặc cập nhật Khóa Công Khai (Public Key) của thiết bị sinh trắc học
   */
  async registerBiometricDevice(
    userId: string,
    data: { deviceId: string; deviceName?: string; publicKey: string },
  ): Promise<any> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy thông tin tài khoản!');
    }

    const now = new Date();
    // Lọc bỏ thiết bị cũ trùng deviceId để đảm bảo tính duy nhất và khóa công khai luôn mới nhất
    user.biometricDevices = (user.biometricDevices || []).filter(
      (d) => d.deviceId !== data.deviceId,
    );

    user.biometricDevices.push({
      deviceId: data.deviceId,
      deviceName: data.deviceName || 'Android Device (Hardware Keystore)',
      publicKey: data.publicKey,
      registeredAt: now,
      lastUsedAt: now,
      isActive: true,
    });

    await user.save();
    return { success: true, message: 'Đăng ký thiết bị sinh trắc học thành công!' };
  }

  /**
   * Lấy danh sách thiết bị sinh trắc học của tài khoản
   */
  async getBiometricDevices(userId: string): Promise<any[]> {
    const user = await this.userModel.findById(userId).select('biometricDevices');
    if (!user) {
      throw new NotFoundException('Không tìm thấy thông tin tài khoản!');
    }
    return (user.biometricDevices || []).map(d => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      registeredAt: d.registeredAt,
      lastUsedAt: d.lastUsedAt,
      isActive: d.isActive,
    }));
  }

  /**
   * Hủy liên kết một thiết bị sinh trắc học (Remote Revocation)
   */
  async revokeBiometricDevice(userId: string, deviceId: string): Promise<any> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy thông tin tài khoản!');
    }

    if (user.biometricDevices) {
      user.biometricDevices = user.biometricDevices.filter(d => d.deviceId !== deviceId);
      await user.save();
    }
    return { success: true, message: 'Đã hủy liên kết thiết bị sinh trắc học thành công!' };
  }

  /**
   * Kiểm tra điều kiện thiết bị trước khi Gateway cấp Challenge Nonce
   */
  async checkBiometricDevice(emailOrPhone: string, deviceId: string): Promise<any> {
    const identifier = (emailOrPhone || '').toLowerCase().trim();
    const user = await this.userModel.findOne({
      $or: [{ email: identifier }, { phone: identifier }],
    });

    if (!user) {
      throw new NotFoundException('Tài khoản không tồn tại!');
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Tài khoản đã bị vô hiệu hóa hoặc khóa!');
    }

    const device = (user.biometricDevices || []).find(d => d.deviceId === deviceId && d.isActive);
    if (!device) {
      throw new UnauthorizedException('Thiết bị này chưa được liên kết sinh trắc học với tài khoản!');
    }

    return {
      userId: user._id.toString(),
      email: user.email,
      fullName: user.fullName,
      deviceId: device.deviceId,
    };
  }

  /**
   * Xác thực Chữ Ký Số và cấp Access Token phiên làm việc mới
   */
  async verifyBiometricSignature(payload: {
    emailOrPhone: string;
    deviceId: string;
    challenge: string;
    signature: string;
  }): Promise<any> {
    const identifier = (payload.emailOrPhone || '').toLowerCase().trim();
    const user = await this.userModel.findOne({
      $or: [{ email: identifier }, { phone: identifier }],
    });

    if (!user) {
      throw new NotFoundException('Tài khoản không tồn tại!');
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Tài khoản đã bị vô hiệu hóa!');
    }

    const device = (user.biometricDevices || []).find(
      d => d.deviceId === payload.deviceId && d.isActive,
    );

    if (!device || !device.publicKey) {
      throw new UnauthorizedException('Thiết bị chưa được đăng ký hoặc đã bị thu hồi khóa!');
    }

    // Xác thực chữ ký số bằng Node.js OpenSSL SPKI DER
    let isSignatureValid = false;
    try {
      const rawBase64 = device.publicKey
        .replace(/-----BEGIN PUBLIC KEY-----/g, '')
        .replace(/-----END PUBLIC KEY-----/g, '')
        .replace(/\s+/g, '');

      const publicKeyObject = crypto.createPublicKey({
        key: Buffer.from(rawBase64, 'base64'),
        format: 'der',
        type: 'spki',
      });

      const verifier = crypto.createVerify('SHA256');
      verifier.update(payload.challenge, 'utf8');
      verifier.end();

      const sigBuffer = Buffer.from(payload.signature, 'base64');
      isSignatureValid = verifier.verify(publicKeyObject, sigBuffer);
    } catch (cryptoErr: any) {
      console.error('❌ [AuthService] Lỗi xác thực chữ ký mật mã học:', cryptoErr.message);
      throw new UnauthorizedException(`Chữ ký sinh trắc học không hợp lệ: ${cryptoErr.message}`);
    }

    if (!isSignatureValid) {
      throw new UnauthorizedException('Chữ ký số sinh trắc học không khớp với khóa công khai của thiết bị!');
    }

    // Cập nhật lastUsedAt cho thiết bị
    device.lastUsedAt = new Date();
    await user.save();

    // Cấp JWT Access Token phiên làm việc
    const jwtPayload = {
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      branchId: user.branchId || null,
      branchName: user.branchName || null,
      phone: user.phone || null,
      avatarUrl: user.avatarUrl || null,
      isBranchPIC: Boolean(user.isBranchPIC),
    };

    const access_token = this.jwtService.sign(jwtPayload);

    return {
      message: 'Xác thực sinh trắc học thành công!',
      access_token,
      user: {
        id: user._id.toString(),
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        branchId: user.branchId || null,
        branchName: user.branchName || null,
        avatarUrl: user.avatarUrl || null,
        isBranchPIC: Boolean(user.isBranchPIC),
      },
    };
  }
}
