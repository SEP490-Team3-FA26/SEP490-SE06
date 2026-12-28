import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

/**
 * Thông tin người dùng đã xác thực được gắn vào request SSE
 */
export interface SseAuthenticatedUser {
  userId: string;
  email: string;
  role: string;
  branchId?: string;
  isBranchPIC: boolean;
}

/**
 * Guard xác thực JWT dành riêng cho endpoint SSE (`GET /api/events/sse`).
 *
 * Lý do bắt buộc phải xác thực trong Guard thay vì bên trong hàm `@Sse()`:
 * Khi exception được ném trong method gắn `@Sse()`, NestJS đã thiết lập header
 * `text/event-stream` (HTTP 200) và đẩy lỗi dưới dạng `event: error`.
 * Xác thực tại Guard đảm bảo request không hợp lệ trả về HTTP `401 Unauthorized` thực sự.
 *
 * Hỗ trợ hai nguồn token:
 * 1. Query param `?token=<jwt>` (dùng cho Browser EventSource không hỗ trợ custom header)
 * 2. Header `Authorization: Bearer <jwt>` (dùng cho client/mobile/proxy)
 */
@Injectable()
export class SseJwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(SseJwtAuthGuard.name);

  constructor(private readonly jwtService: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: SseAuthenticatedUser }>();

    // Trích xuất token từ query string hoặc header Authorization
    const rawQueryToken =
      typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    const authHeader = req.headers?.authorization;
    const rawBearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

    const token = rawQueryToken || rawBearerToken;

    // Từ chối ngay bằng HTTP 401 nếu thiếu JWT token
    if (!token) {
      throw new UnauthorizedException(
        'Vui lòng cung cấp JWT token hợp lệ để kết nối SSE',
      );
    }

    try {
      const decoded = this.jwtService.verify(token);

      // Chặn token tạm thời chưa hoàn tất bước xác thực 2FA
      if (decoded?.is2faPending === true) {
        throw new UnauthorizedException(
          'Token tạm thời 2FA chưa hoàn tất xác thực',
        );
      }

      // Chuẩn hóa thông tin người dùng và gắn vào req.user cho SseController
      req.user = {
        userId: decoded?.sub || decoded?._id || decoded?.userId,
        email: decoded?.email || 'user',
        role:
          typeof decoded?.role === 'string'
            ? decoded.role.toLowerCase()
            : 'user',
        branchId: decoded?.branchId,
        isBranchPIC: Boolean(decoded?.isBranchPIC || decoded?.isPIC),
      };

      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        throw err;
      }
      this.logger.warn(
        `⚠️ [SSE] Invalid token: ${err instanceof Error ? err.message : 'Unknown error'}`,
      );
      throw new UnauthorizedException(
        'Token kết nối SSE không hợp lệ hoặc đã hết hạn',
      );
    }
  }
}
