import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SseController } from '../../../../apps/api-gateway/src/modules/websocket/sse.controller';
import {
  SseAuthenticatedUser,
  SseJwtAuthGuard,
} from '../../../../apps/api-gateway/src/modules/websocket/sse-jwt-auth.guard';

/**
 * sse-jwt-auth.guard.spec.ts
 * Bộ kiểm thử đơn vị cho SseJwtAuthGuard bảo vệ endpoint `GET /api/events/sse`.
 * Tuân thủ quy chuẩn WDP301/SEP490 Playbook v2.0 & Test-Coupled Mandate.
 * Phân chia đầy đủ 3 nhóm giá trị: [Normal Values], [Boundary Values], [Abnormal Values].
 */
describe('SseJwtAuthGuard', () => {
  let guard: SseJwtAuthGuard;
  let mockJwtService: jest.Mocked<Pick<JwtService, 'verify'>>;

  // Tạo mock ExecutionContext cho HTTP request để kiểm thử guard độc lập
  const createHttpContext = (overrides?: {
    query?: Record<string, unknown>;
    headers?: Record<string, unknown>;
  }) => {
    const req: {
      query: Record<string, unknown>;
      headers: Record<string, unknown>;
      user?: SseAuthenticatedUser;
    } = {
      query: overrides?.query ?? {},
      headers: overrides?.headers ?? {},
    };

    const context = {
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext;

    return { context, req };
  };

  beforeEach(() => {
    mockJwtService = {
      verify: jest.fn(),
    };
    guard = new SseJwtAuthGuard(mockJwtService as unknown as JwtService);
  });

  // =========================================================================
  // 1. [Normal Values]: Luồng xác thực hợp lệ chuẩn
  // =========================================================================
  describe('[Normal Values] Xác thực JWT hợp lệ cho SSE', () => {
    it('TC-SSE-NORM-01: Chấp nhận token hợp lệ qua query param ?token= và gắn req.user', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'user-123',
        email: 'pharmacist@wdp301.vn',
        role: 'Pharmacist',
        branchId: 'branch-hn-01',
        isBranchPIC: true,
      });

      const { context, req } = createHttpContext({
        query: { token: 'valid-query-jwt' },
      });

      const result = guard.canActivate(context);

      expect(result).toBe(true);
      expect(mockJwtService.verify).toHaveBeenCalledWith('valid-query-jwt');
      expect(req.user).toEqual({
        userId: 'user-123',
        email: 'pharmacist@wdp301.vn',
        role: 'pharmacist',
        branchId: 'branch-hn-01',
        isBranchPIC: true,
      });
    });

    it('TC-SSE-NORM-02: Chấp nhận token hợp lệ qua header Authorization: Bearer <jwt>', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'admin-001',
        email: 'admin@wdp301.vn',
        role: 'ADMIN',
      });

      const { context, req } = createHttpContext({
        headers: { authorization: 'Bearer valid-bearer-jwt' },
      });

      const result = guard.canActivate(context);

      expect(result).toBe(true);
      expect(mockJwtService.verify).toHaveBeenCalledWith('valid-bearer-jwt');
      expect(req.user).toEqual({
        userId: 'admin-001',
        email: 'admin@wdp301.vn',
        role: 'admin',
        branchId: undefined,
        isBranchPIC: false,
      });
    });

    it('TC-SSE-NORM-03: Hỗ trợ fallback claim _id/userId và isPIC từ payload JWT', () => {
      mockJwtService.verify.mockReturnValue({
        _id: 'mongo-id-456',
        email: 'pic@wdp301.vn',
        role: 'pharmacist',
        isPIC: true,
      });

      const { context, req } = createHttpContext({
        headers: { authorization: 'Bearer legacy-claim-jwt' },
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(req.user).toEqual({
        userId: 'mongo-id-456',
        email: 'pic@wdp301.vn',
        role: 'pharmacist',
        branchId: undefined,
        isBranchPIC: true,
      });
    });

    it('TC-SSE-NORM-04: Xác nhận SseController.streamEvents gắn decorator @UseGuards(SseJwtAuthGuard)', () => {
      const guards = Reflect.getMetadata(
        '__guards__',
        SseController.prototype.streamEvents,
      );
      expect(guards).toBeDefined();
      expect(guards).toContain(SseJwtAuthGuard);
    });
  });

  // =========================================================================
  // 2. [Boundary Values]: Giá trị biên & ưu tiên nguồn token
  // =========================================================================
  describe('[Boundary Values] Biên dữ liệu token & fallback claim', () => {
    it('TC-SSE-BND-01: Ưu tiên ?token= khi cả query param và Authorization header đều tồn tại', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'u1',
        email: 'u1@wdp301.vn',
        role: 'warehouse',
      });

      const { context } = createHttpContext({
        query: { token: 'query-token-priority' },
        headers: { authorization: 'Bearer header-token' },
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(mockJwtService.verify).toHaveBeenCalledWith(
        'query-token-priority',
      );
    });

    it('TC-SSE-BND-02: Fallback sang Bearer header khi ?token= chỉ chứa khoảng trắng', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'u2',
        email: 'u2@wdp301.vn',
        role: 'branch',
      });

      const { context } = createHttpContext({
        query: { token: '   ' },
        headers: { authorization: 'Bearer   trimmed-header-token  ' },
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(mockJwtService.verify).toHaveBeenCalledWith(
        'trimmed-header-token',
      );
    });

    it('TC-SSE-BND-03: Fallback giá trị mặc định an toàn khi JWT thiếu email, role, isBranchPIC', () => {
      mockJwtService.verify.mockReturnValue({ userId: 'u3' });

      const { context, req } = createHttpContext({
        query: { token: 'minimal-jwt' },
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(req.user).toEqual({
        userId: 'u3',
        email: 'user',
        role: 'user',
        branchId: undefined,
        isBranchPIC: false,
      });
    });

    it('TC-SSE-BND-04: Bỏ qua query token không phải chuỗi (mảng) và fallback sang Bearer header', () => {
      mockJwtService.verify.mockReturnValue({ sub: 'u4', role: 'director' });

      const { context } = createHttpContext({
        query: { token: ['t1', 't2'] },
        headers: { authorization: 'Bearer safe-bearer' },
      });

      expect(guard.canActivate(context)).toBe(true);
      expect(mockJwtService.verify).toHaveBeenCalledWith('safe-bearer');
    });
  });

  // =========================================================================
  // 3. [Abnormal Values]: Bảo mật Fail-Closed (HTTP 401 thực sự)
  // =========================================================================
  describe('[Abnormal Values] Từ chối token thiếu/sai/hết hạn/2FA pending (401)', () => {
    it('TC-SSE-ABN-01: Ném UnauthorizedException (401) khi thiếu cả ?token= và Authorization header', () => {
      const { context } = createHttpContext();

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(mockJwtService.verify).not.toHaveBeenCalled();
    });

    it('TC-SSE-ABN-02: Ném UnauthorizedException (401) khi Authorization header sai tiền tố (không phải Bearer)', () => {
      const { context } = createHttpContext({
        headers: { authorization: 'Basic dXNlcjpwYXNz' },
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(mockJwtService.verify).not.toHaveBeenCalled();
    });

    it('TC-SSE-ABN-03: Ném UnauthorizedException (401) khi token rỗng sau tiền tố Bearer', () => {
      const { context } = createHttpContext({
        headers: { authorization: 'Bearer    ' },
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(mockJwtService.verify).not.toHaveBeenCalled();
    });

    it('TC-SSE-ABN-04: Ném UnauthorizedException (401) khi token không hợp lệ hoặc sai chữ ký', () => {
      mockJwtService.verify.mockImplementation(() => {
        throw new Error('invalid signature');
      });

      const { context, req } = createHttpContext({
        query: { token: 'tampered.jwt.token' },
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(req.user).toBeUndefined();
    });

    it('TC-SSE-ABN-05: Ném UnauthorizedException (401) khi token đã hết hạn', () => {
      const expiredErr = new Error('jwt expired');
      expiredErr.name = 'TokenExpiredError';
      mockJwtService.verify.mockImplementation(() => {
        throw expiredErr;
      });

      const { context, req } = createHttpContext({
        headers: { authorization: 'Bearer expired.jwt.token' },
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException(
          'Token kết nối SSE không hợp lệ hoặc đã hết hạn',
        ),
      );
      expect(req.user).toBeUndefined();
    });

    it('TC-SSE-ABN-06: Ném UnauthorizedException (401) khi token có is2faPending === true', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'user-2fa',
        email: '2fa@wdp301.vn',
        role: 'admin',
        is2faPending: true,
      });

      const { context, req } = createHttpContext({
        query: { token: 'pending-2fa-jwt' },
      });

      expect(() => guard.canActivate(context)).toThrow(
        new UnauthorizedException(
          'Token tạm thời 2FA chưa hoàn tất xác thực',
        ),
      );
      expect(req.user).toBeUndefined();
    });
  });
});
