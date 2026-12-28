import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';

/**
 * JWT Strategy - Cấu hình cách đọc và xác minh JWT token
 * Token được đọc từ Authorization header: "Bearer <token>"
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService) {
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
  }) {
    // Chặn token tạm 2FA bước 1 dùng để truy cập các endpoint đã xác thực
    if (payload?.is2faPending === true) {
      throw new UnauthorizedException('Token tạm thời 2FA chưa hoàn tất xác thực');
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
    };
  }
}
