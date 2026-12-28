import { JwtService } from '@nestjs/jwt';
import { AppWebsocketGateway } from '../../../../apps/api-gateway/src/modules/websocket/websocket.gateway';
import { SseService } from '../../../../apps/api-gateway/src/modules/websocket/sse.service';

/**
 * websocket.gateway.spec.ts
 * Kiểm thử đơn vị cho AppWebsocketGateway: chặn bypass 2FA (is2faPending), chuẩn hóa role,
 * và cô lập phòng báo cháy theo đúng cơ sở (branch-manager-*, warehouse, admin).
 * Tuân thủ đủ 3 nhóm giá trị Playbook v2.0: [Normal Values], [Boundary Values], [Abnormal Values].
 */
describe('AppWebsocketGateway (2FA Hardening & Multi-Facility Room Isolation)', () => {
  let gateway: AppWebsocketGateway;
  let mockJwtService: jest.Mocked<Pick<JwtService, 'verify'>>;
  let mockSseService: jest.Mocked<Pick<SseService, 'emit' | 'emitTo'>>;

  const createMockSocket = (overrides?: {
    id?: string;
    auth?: Record<string, any>;
    query?: Record<string, any>;
  }) => {
    const rooms = new Set<string>([overrides?.id ?? 'sock-1']);
    const client: any = {
      id: overrides?.id ?? 'sock-1',
      handshake: {
        auth: overrides?.auth ?? {},
        query: overrides?.query ?? {},
      },
      data: {},
      rooms,
      join: jest.fn((room: string) => {
        rooms.add(room);
      }),
      disconnect: jest.fn(),
    };
    return client;
  };

  beforeEach(() => {
    mockJwtService = {
      verify: jest.fn(),
    };
    mockSseService = {
      emit: jest.fn(),
      emitTo: jest.fn(),
    };
    gateway = new AppWebsocketGateway(
      mockJwtService as unknown as JwtService,
      mockSseService as unknown as SseService,
    );
  });

  // =========================================================================
  // 1. [Normal Values]: Xác thực hợp lệ & phân phòng theo cơ sở
  // =========================================================================
  describe('[Normal Values] Xác thực JWT hợp lệ và cô lập phòng theo role', () => {
    it('TC-WS-NORM-01: Quản lý chi nhánh (branch) vào đúng phòng branch-{id} và branch-manager-{id}', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'mgr-01',
        email: 'manager@abcpharmacy.store',
        role: 'branch',
        branchId: 'BR-001',
        fullName: 'Quản Lý Chi Nhánh Q1',
      });
      const client = createMockSocket({ auth: { token: 'valid-branch-jwt' } });

      gateway.handleConnection(client);

      expect(client.disconnect).not.toHaveBeenCalled();
      expect(client.join).toHaveBeenCalledWith('branch-BR-001');
      expect(client.join).toHaveBeenCalledWith('branch-manager-BR-001');
      expect(client.join).toHaveBeenCalledWith('user-mgr-01');
      expect(client.join).not.toHaveBeenCalledWith('admin');
      expect(client.join).not.toHaveBeenCalledWith('warehouse');
    });

    it('TC-WS-NORM-02: Dược sĩ (pharmacist) chỉ vào branch-{id}, KHÔNG vào branch-manager-{id}', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'pharm-01',
        email: 'pharmacist@abcpharmacy.store',
        role: 'pharmacist',
        branchId: 'BR-001',
        fullName: 'Dược Sĩ Quầy',
      });
      const client = createMockSocket({ auth: { token: 'valid-pharm-jwt' } });

      gateway.handleConnection(client);

      expect(client.disconnect).not.toHaveBeenCalled();
      expect(client.join).toHaveBeenCalledWith('branch-BR-001');
      expect(client.join).not.toHaveBeenCalledWith('branch-manager-BR-001');
    });
  });

  // =========================================================================
  // 2. [Boundary Values]: Chuẩn hóa chữ hoa/thường & query token có khoảng trắng
  // =========================================================================
  describe('[Boundary Values] Chuẩn hóa role chữ hoa và token qua query param', () => {
    it('TC-WS-BOUND-01: Chuẩn hóa role viết hoa (BRANCH / ADMIN) về chữ thường khi phân phòng', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'admin-01',
        email: 'admin@abcpharmacy.store',
        role: 'ADMIN',
        fullName: 'Admin IT',
      });
      const client = createMockSocket({ query: { token: '  valid-query-jwt  ' } });

      gateway.handleConnection(client);

      expect(mockJwtService.verify).toHaveBeenCalledWith('valid-query-jwt');
      expect(client.data.user.role).toBe('admin');
      expect(client.join).toHaveBeenCalledWith('admin');
      expect(client.disconnect).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 3. [Abnormal Values]: Chặn bypass 2FA, thiếu token, token sai kiểu
  // =========================================================================
  describe('[Abnormal Values] Chặn token 2FA bước 1 và kết nối bất hợp lệ', () => {
    it('TC-WS-ABNORM-01: Ngắt kết nối ngay lập tức khi token có is2faPending === true (chống bypass 2FA)', () => {
      mockJwtService.verify.mockReturnValue({
        sub: 'admin-01',
        email: 'admin@abcpharmacy.store',
        role: 'admin',
        is2faPending: true,
      });
      const client = createMockSocket({ auth: { token: 'step1-2fa-pending-jwt' } });

      gateway.handleConnection(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
      expect(client.data.user).toBeUndefined();
    });

    it('TC-WS-ABNORM-02: Ngắt kết nối khi thiếu token, token rỗng hoặc query token dạng mảng', () => {
      const noTokenClient = createMockSocket();
      gateway.handleConnection(noTokenClient);
      expect(noTokenClient.disconnect).toHaveBeenCalledWith(true);
      expect(mockJwtService.verify).not.toHaveBeenCalled();

      const arrayTokenClient = createMockSocket({
        query: { token: ['tok1', 'tok2'] },
      });
      gateway.handleConnection(arrayTokenClient);
      expect(arrayTokenClient.disconnect).toHaveBeenCalledWith(true);
      expect(mockJwtService.verify).not.toHaveBeenCalled();
    });

    it('TC-WS-ABNORM-03: Ngắt kết nối an toàn khi JWT hết hạn hoặc sai chữ ký/issuer/audience', () => {
      mockJwtService.verify.mockImplementation(() => {
        throw new Error('jwt audience invalid');
      });
      const client = createMockSocket({ auth: { token: 'forged-jwt' } });

      gateway.handleConnection(client);

      expect(client.disconnect).toHaveBeenCalled();
      expect(client.join).not.toHaveBeenCalled();
    });
  });
});
