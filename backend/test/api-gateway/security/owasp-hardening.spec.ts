import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac } from 'crypto';
import { of } from 'rxjs';
import { SseService } from '../../../apps/api-gateway/src/modules/websocket/sse.service';
import { RfqPortalController } from '../../../apps/api-gateway/src/controllers/public/rfq-portal.controller';
import { EmailNewsletterController } from '../../../apps/api-gateway/src/controllers/public/email-newsletter.controller';
import { TranslationService } from '../../../apps/api-gateway/src/modules/ai-clinical/translation.service';
import { MedicineController } from '../../../apps/api-gateway/src/controllers/warehouse/inventory/medicine.controller';

describe('OWASP API Security Hardening Suite', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe('SSE Room Isolation & RFQ Magic-Link Protection', () => {
    it('[Normal Values] admin nhận sự kiện room admin/staff/all; guest không nhận broadcast nội bộ', () => {
      const sse = new SseService();
      const guestEvents: any[] = [];
      const adminEvents: any[] = [];
      const guestSub = sse
        .registerClient({ userId: 'anonymous', email: 'anon', role: 'guest' })
        .subscribe((e) => guestEvents.push(e));
      const adminSub = sse
        .registerClient({ userId: 'a1', email: 'admin@test', role: 'admin' })
        .subscribe((e) => adminEvents.push(e));

      sse.emit('global_notice', { ok: true });
      sse.emitTo('staff', 'staff_notice', { ok: true });
      sse.emitTo('admin', 'rfq_quote_submitted', { source: 'portal' });
      guestSub.unsubscribe();
      adminSub.unsubscribe();

      expect(guestEvents).toHaveLength(0);
      expect(adminEvents).toHaveLength(3);
    });

    it('[Abnormal Values] rfq-portal không được phát magic-link token ra Socket.IO/SSE và lọc sạch trường mass assignment', async () => {
      const emitted: any[] = [];
      const sendMock = jest.fn().mockReturnValue(of({ success: true }));
      const toMock = jest.fn().mockReturnValue({
        emit: jest.fn((event, payload) => emitted.push({ event, payload })),
      });
      const ctrl = new RfqPortalController(
        { send: sendMock } as any,
        { server: { to: toMock, emit: jest.fn() } } as any,
      );

      const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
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

      await expect(ctrl.getRfqByToken('short-bad-token', { ip: '10.0.0.2' })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
      for (let i = 0; i < 5; i += 1) {
        await ctrl.submitQuoteByToken(
          validToken,
          { items: [{ medicineId: 'm1', quotedPrice: 10000 }] },
          { ip: '10.0.0.3' },
        );
      }
      await expect(
        ctrl.submitQuoteByToken(
          validToken,
          { items: [{ medicineId: 'm1', quotedPrice: 10000 }] },
          { ip: '10.0.0.3' },
        ),
      ).rejects.toBeInstanceOf(HttpException);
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
    it('[Abnormal Values] ném ForbiddenException khi user không phải admin nhưng thiếu branchId (cấm fallback BR-001)', async () => {
      const service = new TranslationService(
        { findOne: jest.fn(), findOneAndUpdate: jest.fn() } as any,
        {} as any,
      );
      await expect(
        service.createSession({ customerLanguage: 'en' } as any, { role: 'pharmacist' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.linkOrder('TR-001', 10001, { role: 'pharmacist' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('[Abnormal Values] chặn ghi đè phiên dịch đã liên kết với đơn hàng khác bằng findOneAndUpdate nguyên tử', async () => {
      const existingDoc = {
        sessionId: 'TR-001',
        branchId: 'BR-001',
        orderCode: 10001,
        status: 'LINKED_TO_ORDER',
      };
      const service = new TranslationService(
        {
          findOneAndUpdate: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(existingDoc) }),
          }),
        } as any,
        {} as any,
      );

      await expect(
        service.linkOrder('TR-001', 99999, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('[Abnormal Values] chặn liên kết đơn hàng thuộc chi nhánh khác (IDOR)', async () => {
      const findOneAndUpdate = jest.fn();
      const orderClient = {
        send: jest.fn().mockReturnValue(of({ orderCode: 55555, branchId: 'BR-999' })),
      };
      const service = new TranslationService(
        { findOneAndUpdate } as any,
        {} as any,
        undefined,
        orderClient as any,
      );

      await expect(
        service.linkOrder('TR-001', 55555, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('[Normal Values] liên kết đơn hàng nguyên tử thành công khi đúng chi nhánh', async () => {
      const updatedDoc = {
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
      };
      const orderClient = {
        send: jest.fn().mockReturnValue(of({ orderCode: 20002, branchId: 'BR-001' })),
      };
      const service = new TranslationService(
        {
          findOneAndUpdate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(updatedDoc) }),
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
    });
  });

  describe('MedicineController.triggerExpiryScan Branch Scope & Rate Limit', () => {
    it('[Abnormal Values] chặn quét vượt chi nhánh (403) và giới hạn tối đa 3 lần/phút (429)', async () => {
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
      await expect(ctrl.triggerExpiryScan({}, reqAdmin)).rejects.toBeInstanceOf(HttpException);
    });
  });
});
