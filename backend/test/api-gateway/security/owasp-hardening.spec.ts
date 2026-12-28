import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { of } from 'rxjs';
import { SseService } from '../../../apps/api-gateway/src/modules/websocket/sse.service';
import { RfqPortalController } from '../../../apps/api-gateway/src/controllers/public/rfq-portal.controller';
import { EmailNewsletterController } from '../../../apps/api-gateway/src/controllers/public/email-newsletter.controller';
import { TranslationService } from '../../../apps/api-gateway/src/modules/ai-clinical/translation.service';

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

    it('[Abnormal Values] rfq-portal không được phát magic-link token ra Socket.IO/SSE và chỉ emit tới room admin/warehouse', async () => {
      const emitted: any[] = [];
      const toMock = jest.fn().mockReturnValue({
        emit: jest.fn((event, payload) => emitted.push({ event, payload })),
      });
      const ctrl = new RfqPortalController(
        { send: jest.fn().mockReturnValue(of({ success: true })) } as any,
        { server: { to: toMock, emit: jest.fn() } } as any,
      );

      await ctrl.submitQuoteByToken('secret-magic-link-token', { price: 100000 });
      expect(toMock).toHaveBeenCalledWith('admin');
      expect(toMock).toHaveBeenCalledWith('warehouse');
      expect(emitted).toHaveLength(2);
      for (const item of emitted) {
        expect(item.payload.token).toBeUndefined();
      }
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
  });

  describe('TranslationService.linkOrder Integrity', () => {
    it('[Abnormal Values] chặn ghi đè phiên dịch đã liên kết với một đơn hàng khác', async () => {
      const sessionDoc = {
        sessionId: 'TR-001',
        branchId: 'BR-001',
        orderCode: 10001,
        status: 'LINKED_TO_ORDER',
        save: jest.fn(),
        toObject: jest.fn(),
      };
      const service = new TranslationService(
        { findOne: jest.fn().mockResolvedValue(sessionDoc) } as any,
        {} as any,
      );

      await expect(
        service.linkOrder('TR-001', 99999, { role: 'pharmacist', branchId: 'BR-001' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(sessionDoc.save).not.toHaveBeenCalled();
    });
  });
});
