import { Inject, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';

/**
 * JWT Strategy - Cấu hình cách đọc và xác minh JWT token
 * Token được đọc từ Authorization header: "Bearer <token>"
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
  ) {
    const secret = process.env.JWT_SECRET || config.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error('Thiếu biến môi trường bắt buộc JWT_SECRET cho JwtStrategy');
    }
    super({
      // Cách trích xuất token từ request (từ Authorization: Bearer header)
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      // Từ chối token đã hết hạn
      ignoreExpiration: false,
      // Secret key để xác minh chữ ký của token (không dùng fallback cứng)
      secretOrKey: secret,
      // Xác minh issuer và audience khớp với cấu hình ký JWT của auth-service
      issuer: config.get<string>('JWT_ISSUER', 'wdp301-auth'),
      audience: config.get<string>('JWT_AUDIENCE', 'wdp301-api'),
    });
  }

  /**
   * Sau khi passport xác minh token hợp lệ, method này được gọi
   * Giá trị return sẽ được gán vào req.user trong controller
   */
  async validate(payload: {
    sub: string;
    email: string;
    role: string;
    fullName: string;
    branchId?: string;
    phone?: string;
    isBranchPIC?: boolean;
    is2faPending?: boolean;
    tokenVersion?: number;
    iat?: number;
  }) {
    // Chặn token tạm 2FA bước 1 dùng để truy cập các endpoint đã xác thực
    if (payload?.is2faPending === true) {
      throw new UnauthorizedException('Token tạm thời 2FA chưa hoàn tất xác thực');
    }

    // Kiểm tra trạng thái khóa tài khoản / thu hồi token qua Redis cache (nếu có)
    if (this.cacheManager && payload?.sub) {
      const state = await this.cacheManager.get<{
        isActive?: boolean;
        deleted?: boolean;
        tokenVersion?: number;
        revokedBefore?: number;
      }>(`auth:user_state:${payload.sub}`);

      if (state) {
        if (state.isActive === false || state.deleted === true) {
          throw new UnauthorizedException('Tài khoản đã bị vô hiệu hóa hoặc thu hồi quyền truy cập');
        }
        if (
          typeof state.tokenVersion === 'number' &&
          typeof payload.tokenVersion === 'number' &&
          payload.tokenVersion < state.tokenVersion
        ) {
          throw new UnauthorizedException('Phiên đăng nhập đã bị thu hồi');
        }
        if (
          typeof state.revokedBefore === 'number' &&
          typeof payload.iat === 'number' &&
          payload.iat <= state.revokedBefore
        ) {
          throw new UnauthorizedException('Phiên đăng nhập đã hết hiệu lực do thay đổi quyền hạn');
        }
      }
    }

    return {
      sub: payload.sub,
      id: payload.sub,
      userId: payload.sub,
      email: payload.email,
      role: typeof payload.role === 'string' ? payload.role.toLowerCase() : payload.role,
      fullName: payload.fullName,
      branchId: payload.branchId || null,
      phone: payload.phone || null,
      isBranchPIC: Boolean(payload.isBranchPIC),
      tokenVersion: Number(payload.tokenVersion || 0),
    };
  }
}
