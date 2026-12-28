import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../../../apps/api-gateway/src/core/guards/roles.guard';

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: jest.Mocked<Reflector>;

  const createMockContext = (user: any, type: 'http' | 'rpc' = 'http'): ExecutionContext =>
    ({
      getType: () => type,
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as jest.Mocked<Reflector>;
    guard = new RolesGuard(reflector);
  });

  describe('[Normal Values]', () => {
    it('cho phép role khớp trực tiếp với @Roles', () => {
      reflector.getAllAndOverride.mockReturnValue(['branch']);
      const ctx = createMockContext({ role: 'branch' });
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('cho phép director truy cập các endpoint của branch và head_branch', () => {
      reflector.getAllAndOverride.mockReturnValue(['branch']);
      expect(guard.canActivate(createMockContext({ role: 'director' }))).toBe(true);

      reflector.getAllAndOverride.mockReturnValue(['head_branch']);
      expect(guard.canActivate(createMockContext({ role: 'director' }))).toBe(true);
    });

    it('cho phép head_branch truy cập endpoint của branch nhưng KHÔNG kế thừa ngược director', () => {
      reflector.getAllAndOverride.mockReturnValue(['branch']);
      expect(guard.canActivate(createMockContext({ role: 'head_branch' }))).toBe(true);

      reflector.getAllAndOverride.mockReturnValue(['director']);
      expect(() => guard.canActivate(createMockContext({ role: 'head_branch' }))).toThrow(
        ForbiddenException,
      );
    });
  });

  describe('[Boundary Values]', () => {
    it('cho phép truy cập khi không khai báo @Roles trên route', () => {
      reflector.getAllAndOverride.mockReturnValue(undefined);
      const ctx = createMockContext({ role: 'user' });
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('xử lý không phân biệt chữ hoa/thường cho role DIRECTOR và BRANCH', () => {
      reflector.getAllAndOverride.mockReturnValue(['BRANCH']);
      const ctx = createMockContext({ role: 'DIRECTOR' });
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('bỏ qua kiểm tra khi context không phải HTTP (RPC/Kafka)', () => {
      const ctx = createMockContext(null, 'rpc');
      expect(guard.canActivate(ctx)).toBe(true);
    });
  });

  describe('[Abnormal Values]', () => {
    it('ném ForbiddenException khi thiếu user hoặc user.role', () => {
      reflector.getAllAndOverride.mockReturnValue(['branch']);
      expect(() => guard.canActivate(createMockContext(null))).toThrow(ForbiddenException);
      expect(() => guard.canActivate(createMockContext({}))).toThrow(ForbiddenException);
    });

    it('ném ForbiddenException khi role không đủ quyền (ví dụ pharmacist vào route branch)', () => {
      reflector.getAllAndOverride.mockReturnValue(['branch']);
      expect(() => guard.canActivate(createMockContext({ role: 'pharmacist' }))).toThrow(ForbiddenException);
    });

    it('không cho phép branch truy cập ngược các endpoint chỉ dành riêng cho director/admin', () => {
      reflector.getAllAndOverride.mockReturnValue(['director']);
      expect(() => guard.canActivate(createMockContext({ role: 'branch' }))).toThrow(ForbiddenException);
    });
  });
});
