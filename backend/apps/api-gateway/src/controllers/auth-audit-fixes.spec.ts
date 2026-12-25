import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { of } from 'rxjs';
import { SseController } from '../modules/websocket/sse.controller';
import { AppWebsocketGateway } from '../modules/websocket/websocket.gateway';
import { BranchController } from './branch/branch.controller';
import { RecommendationController } from './customer/recommendation.controller';
import { MetricsController } from '../modules/metrics/metrics.controller';
import { EmailNewsletterController } from './public/email-newsletter.controller';
import { PushNotificationService } from '../modules/notification/push-notification.service';
import { JwtAuthGuard } from '../core/guards/jwt-auth.guard';
import { RolesGuard } from '../core/guards/roles.guard';
import { ROLES_KEY } from '../core/decorators/roles.decorator';

describe('Auth & Security Audit Fixes (CRITICAL / HIGH)', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  // =========================================================================
  // 1. SseController & AppWebsocketGateway
  // =========================================================================
  describe('SSE & Socket.IO JWT enforcement', () => {
    it('[Normal Values] SSE chấp nhận token hợp lệ và pos-scanner-bridge có JwtAuthGuard + RolesGuard', () => {
      const sseService = {
        registerClient: jest.fn().mockReturnValue(of({ data: 'ok' })),
        clientDisconnected: jest.fn(),
        emit: jest.fn(),
      };
      const jwtService = {
        verify: jest.fn().mockReturnValue({ sub: 'u1', email: 'a@b.com', role: 'pharmacist', branchId: 'BR-001' }),
      };
      const ctrl = new SseController(sseService as any, jwtService as any);
      const stream = ctrl.streamEvents('valid-jwt', { headers: {}, on: jest.fn() } as any);
      expect(stream).toBeDefined();
      expect(sseService.registerClient).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u1', role: 'pharmacist', branchId: 'BR-001' }),
      );

      const guards = Reflect.getMetadata('__guards__', SseController.prototype.bridgePosScanner);
      const roles = Reflect.getMetadata(ROLES_KEY, SseController.prototype.bridgePosScanner);
      expect(guards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(roles).not.toContain('customer');
    });

    it('[Boundary Values] SSE chấp nhận JWT qua Authorization Bearer header khi không có query token', () => {
      const sseService = {
        registerClient: jest.fn().mockReturnValue(of({ data: 'ok' })),
        clientDisconnected: jest.fn(),
        emit: jest.fn(),
      };
      const jwtService = {
        verify: jest.fn().mockReturnValue({ sub: 'u2', email: 'b@b.com', role: 'ADMIN' }),
      };
      const ctrl = new SseController(sseService as any, jwtService as any);
      ctrl.streamEvents('', { headers: { authorization: 'Bearer header-jwt' }, on: jest.fn() } as any);
      expect(jwtService.verify).toHaveBeenCalledWith('header-jwt');
      expect(sseService.registerClient).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u2', role: 'admin' }),
      );
    });

    it('[Abnormal Values] SSE từ chối kết nối thiếu JWT, JWT sai hoặc JWT 2FA tạm', () => {
      const sseService = { registerClient: jest.fn(), clientDisconnected: jest.fn(), emit: jest.fn() };
      const jwtService = {
        verify: jest.fn()
          .mockImplementationOnce(() => { throw new Error('invalid'); })
          .mockReturnValueOnce({ sub: 'u1', is2faPending: true }),
      };
      const ctrl = new SseController(sseService as any, jwtService as any);

      expect(() => ctrl.streamEvents('', { headers: {}, on: jest.fn() } as any)).toThrow(UnauthorizedException);
      expect(() => ctrl.streamEvents('bad-jwt', { headers: {}, on: jest.fn() } as any)).toThrow(UnauthorizedException);
      expect(() => ctrl.streamEvents('2fa-temp', { headers: {}, on: jest.fn() } as any)).toThrow(UnauthorizedException);
      expect(sseService.registerClient).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] Socket.IO ngắt kết nối ngay khi client không gửi JWT', () => {
      const gateway = new AppWebsocketGateway({ verify: jest.fn() } as any, { emit: jest.fn(), emitTo: jest.fn() } as any);
      const disconnect = jest.fn();
      gateway.handleConnection({ id: 'sock-1', handshake: { auth: {}, query: {} }, disconnect, data: {} } as any);
      expect(disconnect).toHaveBeenCalledWith(true);
    });
  });

  // =========================================================================
  // 2. BranchController explicit @Roles
  // =========================================================================
  describe('BranchController explicit @Roles metadata', () => {
    it('[Normal Values] GET /api/branches và GET /api/branches/:id đều khai báo @Roles tường minh', () => {
      const listRoles = Reflect.getMetadata(ROLES_KEY, BranchController.prototype.getAllBranches);
      const detailRoles = Reflect.getMetadata(ROLES_KEY, BranchController.prototype.getBranchById);
      expect(Array.isArray(listRoles)).toBe(true);
      expect(Array.isArray(detailRoles)).toBe(true);
      expect(listRoles).toContain('admin');
      expect(detailRoles).toContain('admin');
    });

    it('[Boundary Values] DELETE /api/branches/:id chỉ giới hạn đúng 1 role admin', () => {
      const deleteRoles = Reflect.getMetadata(ROLES_KEY, BranchController.prototype.deleteBranch);
      expect(deleteRoles).toEqual(['admin']);
    });

    it('[Abnormal Values] GET /api/branches và :id đều gắn class-level JwtAuthGuard + RolesGuard (không fail-open)', () => {
      const classGuards = Reflect.getMetadata('__guards__', BranchController);
      expect(classGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(Reflect.getMetadata(ROLES_KEY, BranchController.prototype.getAllBranches).length).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // 3. RecommendationController.logSearch ownership check
  // =========================================================================
  describe('RecommendationController.logSearch', () => {
    const createCtrl = () => {
      const inventoryClient = { emit: jest.fn(), send: jest.fn() };
      return { ctrl: new RecommendationController(inventoryClient as any), inventoryClient };
    };

    it('[Normal Values] cho phép khách vãng lai logSearch khi chỉ gửi deviceId', async () => {
      const { ctrl, inventoryClient } = createCtrl();
      const res = await ctrl.logSearch({ keyword: 'paracetamol', deviceId: 'dev-1' }, {});
      expect(res.status).toBe('Accepted');
      expect(inventoryClient.emit).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] bỏ qua từ khóa quá ngắn (< 2 ký tự)', async () => {
      const { ctrl, inventoryClient } = createCtrl();
      const res = await ctrl.logSearch({ keyword: 'a', deviceId: 'dev-1' }, {});
      expect(res.status).toBe('Ignored');
      expect(inventoryClient.emit).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] chặn 401/403 khi gửi userId/phone người khác vào search-log', async () => {
      const { ctrl, inventoryClient } = createCtrl();
      await expect(
        ctrl.logSearch({ keyword: 'aspirin', phone: '0999999999' }, {}),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        ctrl.logSearch(
          { keyword: 'aspirin', userId: 'victim-id' },
          { user: { sub: 'attacker-id', role: 'user' } },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(inventoryClient.emit).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 4. MetricsController fail-closed in production
  // =========================================================================
  describe('MetricsController.getMetrics', () => {
    it('[Abnormal Values] fail-closed 401 ở production khi thiếu METRICS_TOKEN', async () => {
      process.env = { ...originalEnv, NODE_ENV: 'production' };
      delete process.env.METRICS_TOKEN;
      const ctrl = new MetricsController({ getContentType: jest.fn(), getMetrics: jest.fn() } as any);
      await expect(
        ctrl.getMetrics({ headers: {} } as any, { setHeader: jest.fn(), send: jest.fn() } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('[Normal Values] trả metrics khi gửi đúng x-metrics-token', async () => {
      process.env = { ...originalEnv, NODE_ENV: 'production', METRICS_TOKEN: 'secret-metrics-123' };
      const send = jest.fn();
      const ctrl = new MetricsController({
        getContentType: jest.fn().mockReturnValue('text/plain'),
        getMetrics: jest.fn().mockResolvedValue('up 1'),
      } as any);
      await ctrl.getMetrics(
        { headers: { 'x-metrics-token': 'secret-metrics-123' } } as any,
        { setHeader: jest.fn(), send } as any,
      );
      expect(send).toHaveBeenCalledWith('up 1');
    });

    it('[Boundary Values] cho phép scrape ở môi trường dev khi chưa cấu hình METRICS_TOKEN', async () => {
      process.env = { ...originalEnv, NODE_ENV: 'development' };
      delete process.env.METRICS_TOKEN;
      const send = jest.fn();
      const ctrl = new MetricsController({
        getContentType: jest.fn().mockReturnValue('text/plain'),
        getMetrics: jest.fn().mockResolvedValue('up 1'),
      } as any);
      await ctrl.getMetrics({ headers: {} } as any, { setHeader: jest.fn(), send } as any);
      expect(send).toHaveBeenCalledWith('up 1');
    });
  });

  // =========================================================================
  // 5. EmailNewsletterController Svix HMAC verification
  // =========================================================================
  describe('EmailNewsletterController.resendWebhook', () => {
    it('[Normal Values] chấp nhận webhook khi chữ ký Svix HMAC-SHA256 hợp lệ', async () => {
      const secretRaw = Buffer.from('my-resend-webhook-secret-key');
      process.env = { ...originalEnv, NODE_ENV: 'production', RESEND_WEBHOOK_SECRET: `whsec_${secretRaw.toString('base64')}` };
      const userClient = { emit: jest.fn() };
      const ctrl = new EmailNewsletterController(userClient as any);
      const body = { type: 'email.delivered', data: { email: 'a@b.com' } };
      const svixId = 'msg_1';
      const svixTimestamp = '1700000000';
      const rawBody = JSON.stringify(body);
      const sig = createHmac('sha256', secretRaw).update(`${svixId}.${svixTimestamp}.${rawBody}`).digest('base64');

      const res = await ctrl.resendWebhook(body, {
        rawBody,
        headers: { 'svix-id': svixId, 'svix-timestamp': svixTimestamp, 'svix-signature': `v1,${sig}` },
      });
      expect(res).toEqual({ received: true });
      expect(userClient.emit).toHaveBeenCalledWith('email.resend.webhook', body);
    });

    it('[Boundary Values] chấp nhận khi header svix-signature chứa nhiều chữ ký và có 1 chữ ký khớp', async () => {
      const secretRaw = Buffer.from('my-resend-webhook-secret-key');
      process.env = { ...originalEnv, NODE_ENV: 'production', RESEND_WEBHOOK_SECRET: `whsec_${secretRaw.toString('base64')}` };
      const userClient = { emit: jest.fn() };
      const ctrl = new EmailNewsletterController(userClient as any);
      const body = { type: 'email.delivered' };
      const rawBody = JSON.stringify(body);
      const sig = createHmac('sha256', secretRaw).update(`msg_2.1700000001.${rawBody}`).digest('base64');
      const res = await ctrl.resendWebhook(body, {
        rawBody,
        headers: { 'svix-id': 'msg_2', 'svix-timestamp': '1700000001', 'svix-signature': `v1,old_invalid v1,${sig}` },
      });
      expect(res).toEqual({ received: true });
    });

    it('[Abnormal Values] từ chối khi chữ ký sai hoặc thiếu secret ở production', async () => {
      const userClient = { emit: jest.fn() };
      const ctrl = new EmailNewsletterController(userClient as any);

      process.env = { ...originalEnv, NODE_ENV: 'production' };
      delete process.env.RESEND_WEBHOOK_SECRET;
      delete process.env.SVIX_SECRET;
      expect(await ctrl.resendWebhook({ type: 'email.bounced' }, { headers: {} })).toEqual({
        received: false,
        error: 'Webhook secret not configured',
      });

      const secretRaw = Buffer.from('my-resend-webhook-secret-key');
      process.env.RESEND_WEBHOOK_SECRET = `whsec_${secretRaw.toString('base64')}`;
      expect(
        await ctrl.resendWebhook(
          { type: 'email.bounced' },
          { headers: { 'svix-id': 'msg_1', 'svix-timestamp': '1700000000', 'svix-signature': 'v1,invalid' } },
        ),
      ).toEqual({ received: false, error: 'Invalid webhook signature' });
      expect(userClient.emit).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 6. PushNotificationService.registerToken hijack prevention
  // =========================================================================
  describe('PushNotificationService.registerToken', () => {
    it('[Abnormal Values] chặn user khác chiếm pushToken đã thuộc tài khoản khác', async () => {
      const deviceTokenModel = {
        findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ pushToken: 'ExponentPushToken[abc]', userId: 'victim' }) }),
        findOneAndUpdate: jest.fn(),
      };
      const service = new PushNotificationService(deviceTokenModel as any, {} as any, {} as any);
      await expect(
        service.registerToken({ userId: 'attacker', role: 'user', pushToken: 'ExponentPushToken[abc]' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(deviceTokenModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('[Normal Values] cho phép chính chủ cập nhật pushToken của mình', async () => {
      const deviceTokenModel = {
        findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ pushToken: 'ExponentPushToken[abc]', userId: 'owner' }) }),
        findOneAndUpdate: jest.fn().mockResolvedValue({ pushToken: 'ExponentPushToken[abc]', userId: 'owner' }),
      };
      const service = new PushNotificationService(deviceTokenModel as any, {} as any, {} as any);
      const res = await service.registerToken({ userId: 'owner', role: 'user', pushToken: 'ExponentPushToken[abc]' });
      expect(res.userId).toBe('owner');
      expect(deviceTokenModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] unregisterToken trả false khi matchedCount === 0 hoặc thiếu userId với role thường', async () => {
      const deviceTokenModel = {
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 0 }),
      };
      const service = new PushNotificationService(deviceTokenModel as any, {} as any, {} as any);
      expect(await service.unregisterToken('ExponentPushToken[abc]', '', 'user')).toBe(false);
      expect(deviceTokenModel.updateOne).not.toHaveBeenCalled();
      expect(await service.unregisterToken('ExponentPushToken[abc]', 'u1', 'user')).toBe(false);
      expect(deviceTokenModel.updateOne).toHaveBeenCalledWith({ pushToken: 'ExponentPushToken[abc]', userId: 'u1' }, { $set: { isActive: false } });
    });
  });
});
