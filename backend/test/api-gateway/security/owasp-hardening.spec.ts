import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { createHmac } from 'crypto';
import { of } from 'rxjs';
import { SseService } from '../../../apps/api-gateway/src/modules/websocket/sse.service';
import { RfqPortalController } from '../../../apps/api-gateway/src/controllers/public/rfq-portal.controller';
import { EmailNewsletterController } from '../../../apps/api-gateway/src/controllers/public/email-newsletter.controller';
import { TranslationService } from '../../../apps/api-gateway/src/modules/ai-clinical/translation.service';
import { MedicineController } from '../../../apps/api-gateway/src/controllers/warehouse/inventory/medicine.controller';
import { RfqController } from '../../../apps/api-gateway/src/controllers/warehouse/procurement/rfq.controller';
import { ReportController } from '../../../apps/api-gateway/src/controllers/admin-director/report.controller';
import { JwtAuthGuard } from '../../../apps/api-gateway/src/core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../apps/api-gateway/src/core/guards/roles.guard';

describe('OWASP API Security Hardening Suite', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe('SSE Room Isolation & RFQ Magic-Link Protection', () => {
    it('[Normal Values] cô lập chặt room: customer/guest không nhận broadcast nội bộ, admin không nhận warehouse, manager nhận branch-manager-{id}', () => {
      const sse = new SseService();
      const guestEvents: any[] = [];
      const customerEvents: any[] = [];
      const adminEvents: any[] = [];
      const branchMgrEvents: any[] = [];
      const pharmacistEvents: any[] = [];

      const guestSub = sse
        .registerClient({ userId: 'anonymous', email: 'anon', role: 'guest' })
        .subscribe((e) => guestEvents.push(e));
      const customerSub = sse
        .registerClient({ userId: 'c1', email: 'cust@test', role: 'customer' })
        .subscribe((e) => customerEvents.push(e));
      const adminSub = sse
        .registerClient({ userId: 'a1', email: 'admin@test', role: 'admin' })
        .subscribe((e) => adminEvents.push(e));
      const mgrSub = sse
        .registerClient({ userId: 'm1', email: 'mgr@test', role: 'branch', branchId: 'BR-001' })
        .subscribe((e) => branchMgrEvents.push(e));
      const pharmSub = sse
        .registerClient({ userId: 'p1', email: 'p@test', role: 'pharmacist', branchId: 'BR-001' })
        .subscribe((e) => pharmacistEvents.push(e));

      sse.emit('global_notice', { ok: true });
      sse.emitTo('staff', 'staff_notice', { ok: true });
      sse.emitTo('admin', 'rfq_quote_submitted', { source: 'portal' });
      sse.emitTo('warehouse', 'new_pr_notification', { pr: 'PR-1' });
      sse.emitTo('branch-manager-BR-001', 'fire_alarm', { temp: 60 });

      guestSub.unsubscribe();
      customerSub.unsubscribe();
      adminSub.unsubscribe();
      mgrSub.unsubscribe();
      pharmSub.unsubscribe();

      expect(guestEvents).toHaveLength(0);
      expect(customerEvents).toHaveLength(0);
      expect(adminEvents).toHaveLength(3); // all, staff, admin (KHÔNG có warehouse!)
      expect(branchMgrEvents.some((e) => e.type === 'fire_alarm')).toBe(true);
      expect(pharmacistEvents.some((e) => e.type === 'fire_alarm')).toBe(false);
    });

    it('[Abnormal Values] gắn đầy đủ JwtAuthGuard & RolesGuard trên các endpoint nhạy cảm (RfqController, ReportController, expiry-scan)', () => {
      const rfqGuards = Reflect.getMetadata(GUARDS_METADATA, RfqController) || [];
      const reportGuards = Reflect.getMetadata(GUARDS_METADATA, ReportController) || [];
      const scanGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        MedicineController.prototype.triggerExpiryScan,
      ) || [];
      expect(rfqGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(reportGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      expect(scanGuards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
    });

    it('[Abnormal Values] rfq-portal không được phát magic-link token ra Socket.IO/SSE và lọc sạch trường mass assignment', async () => {
      const emitted: any[] = [];
      const globalEmit = jest.fn();
      const sendMock = jest.fn().mockReturnValue(of({ success: true }));
      const toMock = jest.fn().mockReturnValue({
        emit: jest.fn((event, payload) => emitted.push({ event, payload })),
      });
      const ctrl = new RfqPortalController(
        { send: sendMock } as any,
        { server: { to: toMock, emit: globalEmit } } as any,
      );

      const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
      await ctrl.submitQuoteByToken(
        validToken,
        {
          supplierId: 'ATTACKER-SUPPLIER',
          submittedViaToken: false,
          isSelected: true,
          items: [{ medicineId: 'm1', quotedPrice: 100000 }],
        } as any,
        { ip: '10.0.0.1' },
      );

      const sentPayload = sendMock.mock.calls[0][1];
      expect(sentPayload.quotation.supplierId).toBeUndefined();
      expect(sentPayload.quotation.submittedViaToken).toBeUndefined();
      expect(sentPayload.quotation.isSelected).toBeUndefined();
      expect(globalEmit).not.toHaveBeenCalled();
      expect(toMock).toHaveBeenCalledWith('admin');
      expect(toMock).toHaveBeenCalledWith('warehouse');
      expect(emitted).toHaveLength(2);
      for (const item of emitted) {
        expect(item.payload.token).toBeUndefined();
      }
    });

    it('[Abnormal Values] rfq-portal từ chối token sai định dạng (400) và chặn spam quá 5 lần/phút (429)', async () => {
      const ctrl = new RfqPortalController(
        { send: jest.fn().mockReturnValue(of({ success: true })) } as any,
        { server: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) } } as any,
      );

      await expect(ctrl.getRfqByToken('a1b2c3d4e5f60718293a4b5c6d7e8f90', { ip: '10.0.0.2' })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
      for (let i = 0; i < 5; i += 1) {
        await ctrl.submitQuoteByToken(
          validToken,
          { items: [{ medicineId: 'm1', quotedPrice: 10000 }] },
          { ip: '10.0.0.3' },
        );
      }
      let rateErr: any;
      try {
        await ctrl.submitQuoteByToken(
          validToken,
          { items: [{ medicineId: 'm1', quotedPrice: 10000 }] },
          { ip: '10.0.0.3' },
        );
      } catch (err) {
        rateErr = err;
      }
      expect(rateErr).toBeInstanceOf(HttpException);
      expect(rateErr.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    });
  });

  describe('Resend Webhook Anti-Replay & HMAC Verification', () => {
    const rawSecret = Buffer.from('test-svix-secret-key-bytes').toString('base64');

    const sign = (id: string, ts: string, rawBody: string) =>
      createHmac('sha256', Buffer.from(rawSecret, 'base64'))
        .update(`${id}.${ts}.${rawBody}`)
        .digest('base64');

    it('[Normal Values] chấp nhận webhook Resend khi chữ ký và dấu thời gian hợp lệ', async () => {
      process.env = { ...originalEnv, RESEND_WEBHOOK_SECRET: `whsec_${rawSecret}` };
      const emitMock = jest.fn();
      const ctrl = new EmailNewsletterController({ emit: emitMock } as any);

      const body = { type: 'email.delivered', data: { email_id: '1' } };
      const rawBody = JSON.stringify(body);
      const id = 'msg_ok';
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = sign(id, ts, rawBody);

      const res = await ctrl.resendWebhook(body, {
        rawBody,
        headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` },
      });
      expect(res).toEqual({ received: true });
      expect(emitMock).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] từ chối webhook có timestamp cũ hơn 5 phút (anti-replay)', async () => {
      process.env = { ...originalEnv, RESEND_WEBHOOK_SECRET: `whsec_${rawSecret}` };
      const ctrl = new EmailNewsletterController({ emit: jest.fn() } as any);

      const body = { type: 'email.bounced' };
      const rawBody = JSON.stringify(body);
      const id = 'msg_old';
      const staleTs = String(Math.floor(Date.now() / 1000) - 301);
      const sig = sign(id, staleTs, rawBody);

      await expect(
        ctrl.resendWebhook(body, {
          rawBody,
          headers: { 'svix-id': id, 'svix-timestamp': staleTs, 'svix-signature': `v1,${sig}` },
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('[Abnormal Values] từ chối webhook thiếu header hoặc sai chữ ký HMAC', async () => {
      process.env = { ...originalEnv, RESEND_WEBHOOK_SECRET: `whsec_${rawSecret}` };
      const ctrl = new EmailNewsletterController({ emit: jest.fn() } as any);
      const body = { type: 'email.bounced' };
      const ts = String(Math.floor(Date.now() / 1000));

      await expect(ctrl.resendWebhook(body, { headers: {} })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(
        ctrl.resendWebhook(body, {
          rawBody: JSON.stringify(body),
          headers: { 'svix-id': 'msg_bad', 'svix-timestamp': ts, 'svix-signature': 'v1,bad' },
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('[Abnormal Values] fail-closed trả 503 ở MỌI môi trường (kể cả development) khi thiếu webhook secret', async () => {
      process.env = {
        ...originalEnv,
        NODE_ENV: 'development',
        RESEND_WEBHOOK_SECRET: '',
        SVIX_SECRET: '',
      };
      const ctrl = new EmailNewsletterController({ emit: jest.fn() } as any);
      await expect(ctrl.resendWebhook({ type: 'email.delivered' }, { headers: {} })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('[Abnormal Values] từ chối webhook thiếu rawBody, thiếu tiền tố v1, hoặc timestamp tương lai +301s', async () => {
      process.env = { ...originalEnv, RESEND_WEBHOOK_SECRET: `whsec_${rawSecret}` };
      const ctrl = new EmailNewsletterController({ emit: jest.fn() } as any);
      const body = { type: 'email.bounced' };
      const rawBodyBuf = Buffer.from(JSON.stringify(body), 'utf8');
      const nowTs = String(Math.floor(Date.now() / 1000));
      const futureTs = String(Math.floor(Date.now() / 1000) + 301);

      // Thiếu rawBody (không fallback JSON.stringify)
      await expect(
        ctrl.resendWebhook(body, {
          headers: {
            'svix-id': 'msg_noraw',
            'svix-timestamp': nowTs,
            'svix-signature': `v1,${sign('msg_noraw', nowTs, JSON.stringify(body))}`,
          },
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      // Sai tiền tố v1,
      await expect(
        ctrl.resendWebhook(body, {
          rawBody: rawBodyBuf,
          headers: {
            'svix-id': 'msg_nov1',
            'svix-timestamp': nowTs,
            'svix-signature': sign('msg_nov1', nowTs, rawBodyBuf.toString('utf8')),
          },
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      // Timestamp tương lai quá 5 phút
      await expect(
        ctrl.resendWebhook(body, {
          rawBody: rawBodyBuf,
          headers: {
            'svix-id': 'msg_future',
            'svix-timestamp': futureTs,
            'svix-signature': `v1,${sign('msg_future', futureTs, rawBodyBuf.toString('utf8'))}`,
          },
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('[Normal Values] chấp nhận Buffer rawBody chuẩn từ Express middleware', async () => {
      process.env = { ...originalEnv, RESEND_WEBHOOK_SECRET: `whsec_${rawSecret}` };
      const emitMock = jest.fn();
      const ctrl = new EmailNewsletterController({ emit: emitMock } as any);
      const body = { type: 'email.delivered', data: { email_id: 'buf-1' } };
      const rawBodyStr = JSON.stringify(body);
      const rawBodyBuf = Buffer.from(rawBodyStr, 'utf8');
      const id = 'msg_buf_ok';
      const ts = String(Math.floor(Date.now() / 1000));
      const res = await ctrl.resendWebhook(body, {
        rawBody: rawBodyBuf,
        headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sign(id, ts, rawBodyStr)}` },
      });
      expect(res).toEqual({ received: true });
      expect(emitMock).toHaveBeenCalledTimes(1);
    });

    it('[Boundary Values] dedup svix-id chống xử lý trùng webhook trong cửa sổ hiệu lực', async () => {
      process.env = { ...originalEnv, RESEND_WEBHOOK_SECRET: `whsec_${rawSecret}` };
      const emitMock = jest.fn();
      const ctrl = new EmailNewsletterController({ emit: emitMock } as any);

      const body = { type: 'email.delivered', data: { email_id: 'dup-1' } };
      const rawBody = JSON.stringify(body);
      const id = 'msg_dup_001';
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = sign(id, ts, rawBody);
      const req = {
        rawBody,
        headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` },
      };

      const first = await ctrl.resendWebhook(body, req);
      const second = await ctrl.resendWebhook(body, req);
      expect(first).toEqual({ received: true });
      expect(second).toEqual({ received: true, duplicate: true });
      expect(emitMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('TranslationService Branch Isolation & Atomic linkOrder', () => {
    it('[Abnormal Values] fail-closed 503 khi thiếu ORDER_SERVICE và chặn oracle (check session trước orders.get_by_code)', async () => {
      const noOrderClientSvc = new TranslationService(
        { findOne: jest.fn(), findOneAndUpdate: jest.fn() } as any,
        {} as any,
      );
      await expect(
        noOrderClientSvc.linkOrder('TR-001', 10001, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      const orderSend = jest.fn();
      const svcWithMissingSession = new TranslationService(
        {
          findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }) }),
          findOneAndUpdate: jest.fn(),
        } as any,
        {} as any,
        undefined,
        { send: orderSend } as any,
      );
      await expect(
        svcWithMissingSession.linkOrder('TR-MISSING', 10001, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toThrow('Không tìm thấy phiên dịch');
      expect(orderSend).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] ném ForbiddenException khi user không phải admin nhưng thiếu branchId (cấm fallback BR-001)', async () => {
      const service = new TranslationService(
        { findOne: jest.fn(), findOneAndUpdate: jest.fn() } as any,
        {} as any,
        undefined,
        { send: jest.fn() } as any,
      );
      await expect(
        service.createSession({ customerLanguage: 'en' } as any, { role: 'pharmacist' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.linkOrder('TR-001', 10001, { role: 'pharmacist' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('[Abnormal Values] chặn ghi đè phiên dịch đã liên kết với đơn hàng khác', async () => {
      const existingDoc = {
        sessionId: 'TR-001',
        branchId: 'BR-001',
        orderCode: 10001,
        status: 'LINKED_TO_ORDER',
      };
      const orderSend = jest.fn();
      const service = new TranslationService(
        {
          findOneAndUpdate: jest.fn(),
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(existingDoc) }),
          }),
        } as any,
        {} as any,
        undefined,
        { send: orderSend } as any,
      );

      await expect(
        service.linkOrder('TR-001', 99999, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(orderSend).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] chặn liên kết đơn hàng thuộc chi nhánh khác hoặc thiếu branchId (null -> 403)', async () => {
      const findOneAndUpdate = jest.fn();
      const sessionMock = {
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({ sessionId: 'TR-001', branchId: 'BR-001', status: 'ACTIVE' }),
          }),
        }),
        findOneAndUpdate,
      };
      const orderClientOther = {
        send: jest.fn().mockReturnValue(of({ orderCode: 55555, branchId: 'BR-999' })),
      };
      const svcOther = new TranslationService(sessionMock as any, {} as any, undefined, orderClientOther as any);
      await expect(
        svcOther.linkOrder('TR-001', 55555, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();

      const orderClientNull = {
        send: jest.fn().mockReturnValue(of({ orderCode: 55556, branchId: null })),
      };
      const svcNull = new TranslationService(sessionMock as any, {} as any, undefined, orderClientNull as any);
      await expect(
        svcNull.linkOrder('TR-001', 55556, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('[Normal Values] liên kết đơn hàng nguyên tử thành công khi đúng chi nhánh', async () => {
      const findOneAndUpdate = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          sessionId: 'TR-002',
          branchId: 'BR-001',
          orderCode: 20002,
          status: 'LINKED_TO_ORDER',
          toObject: () => ({
            sessionId: 'TR-002',
            branchId: 'BR-001',
            orderCode: 20002,
            status: 'LINKED_TO_ORDER',
          }),
        }),
      });
      const orderClient = {
        send: jest.fn().mockReturnValue(of({ orderCode: 20002, branchId: 'BR-001' })),
      };
      const service = new TranslationService(
        {
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue({ sessionId: 'TR-002', branchId: 'BR-001', status: 'ACTIVE' }),
            }),
          }),
          findOneAndUpdate,
        } as any,
        {} as any,
        undefined,
        orderClient as any,
      );

      const res = await service.linkOrder('TR-002', 20002, {
        role: 'pharmacist',
        branchId: 'BR-001',
      });
      expect(res.success).toBe(true);
      expect(res.data.orderCode).toBe(20002);
      expect(findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'TR-002',
          branchId: 'BR-001',
          $or: expect.any(Array),
        }),
        { $set: { orderCode: 20002, status: 'LINKED_TO_ORDER' } },
        { new: true },
      );

      // Bắt lỗi duplicate key 11000 từ partial unique index -> trả 409 ConflictException thay vì 500
      findOneAndUpdate.mockReturnValueOnce({
        exec: jest.fn().mockRejectedValue({ code: 11000 }),
      });
      await expect(
        service.linkOrder('TR-002', 20002, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('MedicineController.triggerExpiryScan Branch Scope & Rate Limit', () => {
    it('[Abnormal Values] chặn quét vượt chi nhánh (403) và giới hạn đúng mã 429 khi vượt 3 lần/phút', async () => {
      const sendMock = jest.fn().mockReturnValue(of({ expiredCount: 0 }));
      const ctrl = new MedicineController(
        { send: sendMock, emit: jest.fn() } as any,
        { get: jest.fn(), set: jest.fn(), del: jest.fn() } as any,
      );

      await expect(
        ctrl.triggerExpiryScan(
          { branchId: 'BR-002' },
          { user: { id: 'u-branch', role: 'warehouse', branchId: 'BR-001' } },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const reqAdmin = { user: { id: 'u-admin', role: 'admin' } };
      await ctrl.triggerExpiryScan({}, reqAdmin);
      await ctrl.triggerExpiryScan({}, reqAdmin);
      await ctrl.triggerExpiryScan({}, reqAdmin);
      let err429: any;
      try {
        await ctrl.triggerExpiryScan({}, reqAdmin);
      } catch (err) {
        err429 = err;
      }
      expect(err429).toBeInstanceOf(HttpException);
      expect(err429.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    });
  });
});
