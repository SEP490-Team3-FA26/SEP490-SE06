/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken, SchemaFactory } from '@nestjs/mongoose';
import { RpcException } from '@nestjs/microservices';
import { Types } from 'mongoose';
import {
  EmailMarketingService,
  validateRecipientEmail,
  classifyResendError,
  buildBatchIdempotencyKey,
  buildSingleEmailIdempotencyKey,
  resolveEmailBatchSize,
} from '../../apps/user-service/src/email-marketing.service';
import {
  EmailCampaign,
  EmailCampaignStatus,
  TargetAudience,
} from '../../apps/user-service/src/schemas/email-campaign.schema';
import {
  EmailDeliveryLog,
  EmailDeliveryLogSchema,
  DeliveryStatus,
} from '../../apps/user-service/src/schemas/email-delivery-log.schema';
import { User } from '../../apps/auth-service/src/auth/user.schema';

/**
 * =========================================================================
 * BÀI KIỂM THỬ TOÀN DIỆN: EMAIL MARKETING (ĐỢT 1)
 * - Schema ObjectId chuẩn (không bị biên dịch thành Mixed)
 * - Lọc email sai cú pháp & domain thử nghiệm (example.com, .test, .local)
 * - Cô lập lỗi từng email khi Resend Batch API lỗi (không làm hỏng cả lô)
 * - Logic Retry: còn FAILED thì tuyệt đối không đặt COMPLETED
 * - Chuẩn hóa RpcException kèm statusCode (400 / 404 / 409 / 502 / 503)
 * Toàn bộ lời gọi Resend đều được mock 100% — KHÔNG gửi email thật.
 * =========================================================================
 */
describe('EmailMarketingService - Wave 1 Comprehensive Test Suite', () => {
  let service: EmailMarketingService;
  let mockCampaignModel: any;
  let mockDeliveryLogModel: any;
  let mockUserModel: any;
  let mockResend: {
    batch: { send: jest.Mock };
    emails: { send: jest.Mock };
  };

  const VALID_CAMP_ID = '6b0ee7bd576605ddf44c11fe';
  const MISSING_CAMP_ID = '699999999999999999999999';
  const originalEnv = process.env;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_SANDBOX_MODE;

    mockCampaignModel = {
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn().mockResolvedValue({}),
      findByIdAndDelete: jest.fn().mockResolvedValue({}),
      findOneAndUpdate: jest.fn(),
      find: jest.fn(),
      countDocuments: jest.fn().mockResolvedValue(0),
      save: jest.fn(),
    };

    mockDeliveryLogModel = {
      find: jest.fn(),
      countDocuments: jest.fn().mockResolvedValue(0),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      bulkWrite: jest.fn().mockResolvedValue({ ok: 1 }),
    };

    mockUserModel = {
      find: jest.fn(),
    };

    mockResend = {
      batch: { send: jest.fn() },
      emails: { send: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailMarketingService,
        {
          provide: getModelToken(EmailCampaign.name),
          useValue: mockCampaignModel,
        },
        {
          provide: getModelToken(EmailDeliveryLog.name),
          useValue: mockDeliveryLogModel,
        },
        {
          provide: getModelToken(User.name),
          useValue: mockUserModel,
        },
      ],
    }).compile();

    service = module.get<EmailMarketingService>(EmailMarketingService);
    // Mock hàm delay nội bộ để test nhanh và kiểm chứng chính xác thời gian giãn tốc độ / backoff
    jest.spyOn(service as any, 'delay').mockResolvedValue(undefined);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  /** Helper gắn mock Resend client trực tiếp vào service để không gửi email thật */
  const attachMockResend = () => {
    (service as any).resend = mockResend;
  };

  /** Helper kiểm tra RpcException đúng statusCode kỳ vọng */
  const expectRpcStatus = async (promise: Promise<any>, expectedStatus: number) => {
    try {
      await promise;
      throw new Error(`Expected RpcException(${expectedStatus}) but resolved`);
    } catch (err: any) {
      expect(err).toBeInstanceOf(RpcException);
      const payload = err.getError();
      expect(payload.statusCode).toBe(expectedStatus);
    }
  };

  // =========================================================================
  // 1. [Normal Values] Luồng nghiệp vụ chuẩn & Schema ObjectId
  // =========================================================================
  describe('[Normal Values] Luồng nghiệp vụ chuẩn', () => {
    it('Schema EmailDeliveryLog phải biên dịch campaignId và userId thành kiểu ObjectId (không phải Mixed)', () => {
      const compiledSchema = EmailDeliveryLogSchema || SchemaFactory.createForClass(EmailDeliveryLog);
      expect(compiledSchema.path('campaignId').instance).toBe('ObjectId');
      expect(compiledSchema.path('userId').instance).toBe('ObjectId');
    });

    it('validateRecipientEmail nên chấp nhận email hợp lệ và chuẩn hóa lowercase + trim', () => {
      const res = validateRecipientEmail('  Customer@Gmail.COM  ');
      expect(res).toEqual({ valid: true, normalized: 'customer@gmail.com' });
      expect(validateRecipientEmail('sv@fpt.edu.vn').valid).toBe(true);
      expect(validateRecipientEmail('khach@abcpharmacy.vn').valid).toBe(true);
    });

    it('getCampaignStats nên truy vấn bằng Types.ObjectId chuẩn và trả đủ realtimeStats kèm skippedCount', async () => {
      mockCampaignModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(VALID_CAMP_ID),
            title: 'Tri ân Hội viên',
            status: EmailCampaignStatus.PARTIAL_FAILED,
            stats: { totalRecipients: 128, sentCount: 100, failedCount: 18, skippedCount: 10 },
          }),
        }),
      });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(100) // SENT
        .mockResolvedValueOnce(18)  // FAILED
        .mockResolvedValueOnce(0)   // PENDING
        .mockResolvedValueOnce(10); // SKIPPED

      const stats = await service.getCampaignStats(VALID_CAMP_ID);

      expect(stats.realtimeStats).toEqual({
        sentCount: 100,
        failedCount: 18,
        pendingCount: 0,
        skippedCount: 10,
      });

      // Xác nhận 100% các câu countDocuments đều dùng Types.ObjectId thật (không phải string)
      for (const call of mockDeliveryLogModel.countDocuments.mock.calls) {
        expect(call[0].campaignId).toBeInstanceOf(Types.ObjectId);
        expect(call[0].campaignId.toHexString()).toBe(VALID_CAMP_ID);
      }
    });

    it('cancelCampaign và deleteCampaign nên truyền Types.ObjectId khi cập nhật/xóa log liên quan', async () => {
      const mockCamp = {
        _id: new Types.ObjectId(VALID_CAMP_ID),
        title: 'Chiến dịch hủy',
        status: EmailCampaignStatus.SCHEDULED,
        save: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(VALID_CAMP_ID),
          title: 'Chiến dịch hủy',
          status: EmailCampaignStatus.CANCELLED,
          toObject: () => ({ status: EmailCampaignStatus.CANCELLED }),
        }),
      };
      mockCampaignModel.findById.mockResolvedValue(mockCamp);

      await service.cancelCampaign(VALID_CAMP_ID);
      const cancelFilter = mockDeliveryLogModel.updateMany.mock.calls[0][0];
      expect(cancelFilter.campaignId).toBeInstanceOf(Types.ObjectId);

      mockCampaignModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_CAMP_ID),
        title: 'Chiến dịch xóa',
        status: EmailCampaignStatus.DRAFT,
      });
      await service.deleteCampaign(VALID_CAMP_ID);
      const deleteFilter = mockDeliveryLogModel.deleteMany.mock.calls[0][0];
      expect(deleteFilter.campaignId).toBeInstanceOf(Types.ObjectId);
    });

    it('prepareCampaignRecipients nên ghi PENDING cho email thật và SKIPPED kèm lý do cho email sai/domain thử', async () => {
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            { _id: new Types.ObjectId(), fullName: 'Khách Thật', email: 'real@gmail.com' },
            { _id: new Types.ObjectId(), fullName: 'Mẫu Example', email: 'seed@example.com' },
            { _id: new Types.ObjectId(), fullName: 'Mẫu Test', email: 'bot@wdp301.test' },
            { _id: new Types.ObjectId(), fullName: 'Mẫu Local', email: 'bot@abc.local' },
            { _id: new Types.ObjectId(), fullName: 'Sai Cú Pháp', email: 'user@ABC pharmacy.com' },
          ]),
        }),
      });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(5) // totalCount
        .mockResolvedValueOnce(4); // skippedCount

      await service.prepareCampaignRecipients({
        _id: campOid,
        title: 'Test lọc người nhận',
        targetAudience: TargetAudience.ALL,
      } as any);

      const bulkOps = mockDeliveryLogModel.bulkWrite.mock.calls[0][0];
      expect(bulkOps).toHaveLength(5);

      const byEmail = Object.fromEntries(
        bulkOps.map((op: any) => [op.updateOne.filter.email, op.updateOne.update.$setOnInsert]),
      );

      expect(byEmail['real@gmail.com'].status).toBe(DeliveryStatus.PENDING);
      expect(byEmail['real@gmail.com'].campaignId).toBeInstanceOf(Types.ObjectId);

      for (const bad of ['seed@example.com', 'bot@wdp301.test', 'bot@abc.local', 'user@abc pharmacy.com']) {
        expect(byEmail[bad].status).toBe(DeliveryStatus.SKIPPED);
        expect(byEmail[bad].lastError).toMatch(/Bỏ qua:/);
      }
    });

    it('Nên cho phép mô phỏng gửi test email khi được cấu hình tường minh RESEND_SANDBOX_MODE=true', async () => {
      process.env.RESEND_SANDBOX_MODE = 'true';

      mockCampaignModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(VALID_CAMP_ID),
          title: 'Ưu đãi tháng 11',
          subject: 'Giảm giá 20%',
        }),
      });

      const result = await service.sendTestEmail(VALID_CAMP_ID, 'admin@vinapharmacy.com');
      expect(result.success).toBe(true);
      expect(result.messageId).toContain('sandbox-test-');
    });

    it('getAllCampaigns nên phân trang mặc định (page=1, limit=20) và trả đúng metadata pagination', async () => {
      const mockItems = [{ _id: new Types.ObjectId(VALID_CAMP_ID), title: 'Camp 1' }];
      const chain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockItems),
      };
      mockCampaignModel.find.mockReturnValue(chain);
      mockCampaignModel.countDocuments.mockResolvedValue(25);

      const res = await service.getAllCampaigns();

      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(20);
      expect(res).toEqual({
        data: mockItems,
        pagination: { page: 1, limit: 20, total: 25, totalPages: 2 },
      });
    });

    it('executeCampaignSend (mock Resend) chia lô đúng theo biến môi trường EMAIL_BATCH_SIZE', async () => {
      process.env.EMAIL_BATCH_SIZE = '2';
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch chia lô theo env',
        subject: 'Giảm 20%',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 5, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      const logs = Array.from({ length: 5 }, (_, idx) => ({
        _id: new Types.ObjectId(),
        email: `u${idx + 1}@gmail.com`,
        customerName: `User ${idx + 1}`,
        unsubscribeToken: `t${idx + 1}`,
      }));

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue(logs),
      });
      mockResend.batch.send
        .mockResolvedValueOnce({ data: { data: [{ id: 'm1' }, { id: 'm2' }] }, error: null })
        .mockResolvedValueOnce({ data: { data: [{ id: 'm3' }, { id: 'm4' }] }, error: null })
        .mockResolvedValueOnce({ data: { data: [{ id: 'm5' }] }, error: null });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(5)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);

      await service.executeCampaignSend(VALID_CAMP_ID);

      // 5 email với EMAIL_BATCH_SIZE=2 => đúng 3 lô (2, 2, 1)
      expect(mockResend.batch.send).toHaveBeenCalledTimes(3);
      expect(mockResend.batch.send.mock.calls.map((c) => c[0].length)).toEqual([2, 2, 1]);
      expect(mockCampaign.status).toBe(EmailCampaignStatus.COMPLETED);
    });

    it('executeCampaignSend (mock Resend) nên gửi thành công các email hợp lệ và đặt COMPLETED khi không còn FAILED', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch thành công',
        subject: 'Giảm 20%',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 2, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { _id: new Types.ObjectId(), email: 'a@gmail.com', customerName: 'A', unsubscribeToken: 't1' },
          { _id: new Types.ObjectId(), email: 'b@fpt.edu.vn', customerName: 'B', unsubscribeToken: 't2' },
        ]),
      });
      mockResend.batch.send.mockResolvedValue({
        data: { data: [{ id: 'msg-1' }, { id: 'msg-2' }] },
        error: null,
      });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(2) // sentCount
        .mockResolvedValueOnce(0) // failedCount
        .mockResolvedValueOnce(0); // skippedCount

      await service.executeCampaignSend(VALID_CAMP_ID);

      expect(mockResend.batch.send).toHaveBeenCalledTimes(1);
      expect(mockCampaign.status).toBe(EmailCampaignStatus.COMPLETED);
      expect(mockCampaign.stats.sentCount).toBe(2);
      expect(mockCampaign.stats.failedCount).toBe(0);
    });
  });

  // =========================================================================
  // 2. [Boundary Values] Giá trị biên, cô lập lỗi trong lô & Retry
  // =========================================================================
  describe('[Boundary Values] Cô lập lỗi batch & Bảo vệ logic Retry', () => {
    it('Nên lọc email domain thử (log cũ) thành SKIPPED trước khi gửi và fallback gửi lẻ khi batch lỗi để không làm hỏng cả lô', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch cô lập lỗi',
        subject: 'Giảm 20%',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 4, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      const logReal1 = { _id: new Types.ObjectId(), email: 'real1@gmail.com', customerName: 'Real 1', unsubscribeToken: 't1' };
      const logBadFromResend = { _id: new Types.ObjectId(), email: 'blocked@bad-domain.biz', customerName: 'Bad', unsubscribeToken: 't2' };
      const logReal2 = { _id: new Types.ObjectId(), email: 'real2@fpt.edu.vn', customerName: 'Real 2', unsubscribeToken: 't3' };
      const logOldExample = { _id: new Types.ObjectId(), email: 'old@example.com', customerName: 'Old Seed', unsubscribeToken: 't4' };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([logReal1, logBadFromResend, logReal2, logOldExample]),
      });

      // Resend Batch trả lỗi vì 1 email xấu trong lô
      mockResend.batch.send.mockResolvedValue({
        data: null,
        error: { message: 'Invalid `to` field. Please use our testing email address instead of domains like `example.com`.' },
      });

      // Fallback gửi lẻ: 2 email thật đi qua, chỉ 1 email xấu bị chặn
      mockResend.emails.send
        .mockResolvedValueOnce({ data: { id: 'single-1' }, error: null })
        .mockResolvedValueOnce({
          data: null,
          error: { message: 'Invalid `to` field. Please use our testing email address instead of domains like `example.com`.' },
        })
        .mockResolvedValueOnce({ data: { id: 'single-2' }, error: null });

      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(2) // sentCount
        .mockResolvedValueOnce(0) // failedCount
        .mockResolvedValueOnce(2); // skippedCount (old@example.com + blocked@bad-domain.biz)

      await service.executeCampaignSend(VALID_CAMP_ID);

      // old@example.com phải bị lọc TRƯỚC khi gửi batch (không nằm trong payload batch)
      const batchPayload = mockResend.batch.send.mock.calls[0][0];
      expect(batchPayload).toHaveLength(3);
      expect(batchPayload.map((p: any) => p.to[0])).not.toContain('old@example.com');

      // Kiểm tra ghi SKIPPED kèm lý do cho old@example.com trước khi chia lô
      const preSkipOps = mockDeliveryLogModel.bulkWrite.mock.calls[0][0];
      expect(preSkipOps[0].updateOne.update.$set.status).toBe(DeliveryStatus.SKIPPED);
      expect(preSkipOps[0].updateOne.update.$set.lastError).toContain('example.com');

      // Fallback gửi lẻ đủ 3 email hợp lệ còn lại kèm idempotencyKey riêng & giãn tốc độ 600ms
      expect(mockResend.emails.send).toHaveBeenCalledTimes(3);
      const batchCallOpts = mockResend.batch.send.mock.calls[0][1];
      expect(batchCallOpts.idempotencyKey).toMatch(/^email-campaign\/.+\/batch-[a-f0-9]{32}$/);

      expect(mockResend.emails.send.mock.calls[0][1]).toEqual({
        idempotencyKey: buildSingleEmailIdempotencyKey(campOid, logReal1._id),
      });
      expect(mockResend.emails.send.mock.calls[1][1]).toEqual({
        idempotencyKey: buildSingleEmailIdempotencyKey(campOid, logBadFromResend._id),
      });
      expect(mockResend.emails.send.mock.calls[2][1]).toEqual({
        idempotencyKey: buildSingleEmailIdempotencyKey(campOid, logReal2._id),
      });

      // 3 email lẻ => delay(600) đúng 2 lần (giữa mail 1-2 và mail 2-3)
      const delayCalls = ((service as any).delay as jest.Mock).mock.calls.map((c) => c[0]);
      expect(delayCalls).toEqual([600, 600]);

      expect(mockDeliveryLogModel.updateOne).toHaveBeenNthCalledWith(
        1,
        { _id: logReal1._id },
        expect.objectContaining({ $set: expect.objectContaining({ status: DeliveryStatus.SENT }) }),
      );
      expect(mockDeliveryLogModel.updateOne).toHaveBeenNthCalledWith(
        2,
        { _id: logBadFromResend._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: DeliveryStatus.SKIPPED,
            lastError: expect.stringContaining('Bỏ qua:'),
          }),
        }),
      );
      expect(mockDeliveryLogModel.updateOne).toHaveBeenNthCalledWith(
        3,
        { _id: logReal2._id },
        expect.objectContaining({ $set: expect.objectContaining({ status: DeliveryStatus.SENT }) }),
      );

      // Không còn FAILED nào nên mới COMPLETED và lưu đủ skippedCount
      expect(mockCampaign.status).toBe(EmailCampaignStatus.COMPLETED);
      expect(mockCampaign.stats.skippedCount).toBe(2);
    });

    it('Idempotency key phải ổn định bất kể thứ tự log trong lô, khác nhau khi khác tập log và < 256 ký tự', () => {
      const a = { _id: new Types.ObjectId('6b0ee7bd576605ddf44c1101') };
      const b = { _id: new Types.ObjectId('6b0ee7bd576605ddf44c1102') };
      const c = { _id: new Types.ObjectId('6b0ee7bd576605ddf44c1103') };

      const k1 = buildBatchIdempotencyKey(VALID_CAMP_ID, [a, b]);
      const k2 = buildBatchIdempotencyKey(VALID_CAMP_ID, [b, a]);
      const k3 = buildBatchIdempotencyKey(VALID_CAMP_ID, [a, c]);

      expect(k1).toBe(k2);
      expect(k1).not.toBe(k3);
      expect(k1.length).toBeLessThan(256);
    });

    it('Lỗi 429 ở batch.send: chờ backoff rồi thử lại CÙNG idempotencyKey và thành công (KHÔNG fallback gửi lẻ)', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch 429 batch retry',
        subject: 'Giảm 20%',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 2, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };
      const logs = [
        { _id: new Types.ObjectId(), email: 'r1@gmail.com', customerName: 'R1', unsubscribeToken: 't1' },
        { _id: new Types.ObjectId(), email: 'r2@gmail.com', customerName: 'R2', unsubscribeToken: 't2' },
      ];

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue(logs),
      });
      mockResend.batch.send
        .mockResolvedValueOnce({
          data: null,
          error: { name: 'rate_limit_exceeded', statusCode: 429, message: 'Too many requests' },
        })
        .mockResolvedValueOnce({
          data: { data: [{ id: 'm1' }, { id: 'm2' }] },
          error: null,
        });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);

      await service.executeCampaignSend(VALID_CAMP_ID);

      expect(mockResend.batch.send).toHaveBeenCalledTimes(2);
      expect(mockResend.batch.send.mock.calls[0][1].idempotencyKey).toBe(
        mockResend.batch.send.mock.calls[1][1].idempotencyKey,
      );
      expect((service as any).delay).toHaveBeenCalledWith(2000);
      expect(mockResend.emails.send).not.toHaveBeenCalled();
      expect(mockCampaign.status).toBe(EmailCampaignStatus.COMPLETED);
    });

    it('Lỗi 429 trong lúc fallback gửi lẻ: chờ backoff rồi thử lại đúng email với cùng idempotencyKey', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch 429 single fallback',
        subject: 'Giảm 20%',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 2, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };
      const log1 = { _id: new Types.ObjectId(), email: 'r1@gmail.com', customerName: 'R1', unsubscribeToken: 't1' };
      const log2 = { _id: new Types.ObjectId(), email: 'r2@gmail.com', customerName: 'R2', unsubscribeToken: 't2' };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([log1, log2]),
      });
      mockResend.batch.send.mockResolvedValue({
        data: null,
        error: { name: 'validation_error', statusCode: 422, message: 'Invalid recipient in batch' },
      });
      mockResend.emails.send
        .mockResolvedValueOnce({ data: { id: 's1' }, error: null })
        .mockResolvedValueOnce({
          data: null,
          error: { name: 'rate_limit_exceeded', statusCode: 429, message: 'Rate limit exceeded' },
        })
        .mockResolvedValueOnce({ data: { id: 's2' }, error: null });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);

      await service.executeCampaignSend(VALID_CAMP_ID);

      expect(mockResend.emails.send).toHaveBeenCalledTimes(3);
      // Mail 2 bị retry dùng đúng cùng idempotencyKey
      expect(mockResend.emails.send.mock.calls[1][1]).toEqual(mockResend.emails.send.mock.calls[2][1]);
      // Phải có cả giãn tốc độ 600ms giữa mail 1 và mail 2 lẫn chờ backoff 2000ms khi gặp 429
      expect(((service as any).delay as jest.Mock).mock.calls.map((c) => c[0])).toEqual([600, 2000]);
      expect(mockCampaign.status).toBe(EmailCampaignStatus.COMPLETED);
    });

    it('Retry khi không còn pendingLogs (attempts >= 3) NHƯNG DB vẫn còn thư FAILED -> BẮT BUỘC giữ PARTIAL_FAILED (cấm đặt COMPLETED giả)', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch retry hết lượt',
        subject: 'Giảm 20%',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 128, sentCount: 100, failedCount: 28, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      // Toàn bộ 28 email FAILED đều đã chạm attempts >= 3
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(100) // SENT
        .mockResolvedValueOnce(28)  // FAILED (vẫn còn 28 thư lỗi!)
        .mockResolvedValueOnce(0);  // SKIPPED

      await service.executeCampaignSend(VALID_CAMP_ID);

      expect(mockCampaign.status).toBe(EmailCampaignStatus.PARTIAL_FAILED);
      expect(mockCampaign.stats.sentCount).toBe(100);
      expect(mockCampaign.stats.failedCount).toBe(28);
      expect(mockCampaign.save).toHaveBeenCalled();
    });

    it('Nên đánh dấu chiến dịch PARTIAL_FAILED và ghi nhận lastError để Admin có thể cấu hình lại rồi Retry', async () => {
      const mockCampaign = {
        _id: new Types.ObjectId(VALID_CAMP_ID),
        title: 'Chiến dịch thử nghiệm',
        status: EmailCampaignStatus.PROCESSING,
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);

      await expect(service.executeCampaignSend(VALID_CAMP_ID)).rejects.toThrow(
        'Chưa cấu hình RESEND_API_KEY trên máy chủ',
      );

      expect(mockCampaign.status).toBe(EmailCampaignStatus.PARTIAL_FAILED);
      expect(mockCampaign.save).toHaveBeenCalled();
      expect(mockDeliveryLogModel.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ campaignId: expect.any(Types.ObjectId) }),
        expect.objectContaining({
          $set: expect.objectContaining({
            status: DeliveryStatus.FAILED,
            lastError: expect.stringContaining('Chưa cấu hình RESEND_API_KEY'),
          }),
        }),
      );
    });

    it('getAllCampaigns nên chặn trần limit tối đa 100 và chuẩn hóa page/limit âm về giá trị mặc định an toàn', async () => {
      const chain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      };
      mockCampaignModel.find.mockReturnValue(chain);
      mockCampaignModel.countDocuments.mockResolvedValue(0);

      const res = await service.getAllCampaigns({ page: -3, limit: 999 });

      expect(chain.skip).toHaveBeenCalledWith(0);
      expect(chain.limit).toHaveBeenCalledWith(100);
      expect(res.pagination).toEqual({ page: 1, limit: 100, total: 0, totalPages: 0 });
    });

    it('resolveEmailBatchSize mặc định 100, nhận giá trị hợp lệ [1..100], kẹp trần 100 và fallback an toàn khi sai', () => {
      expect(resolveEmailBatchSize(undefined)).toBe(100);
      expect(resolveEmailBatchSize('')).toBe(100);
      expect(resolveEmailBatchSize('5')).toBe(5);
      expect(resolveEmailBatchSize('1')).toBe(1);
      expect(resolveEmailBatchSize('100')).toBe(100);
      expect(resolveEmailBatchSize('150')).toBe(100);
      expect(resolveEmailBatchSize('0')).toBe(100);
      expect(resolveEmailBatchSize('-10')).toBe(100);
      expect(resolveEmailBatchSize('abc')).toBe(100);
      expect(resolveEmailBatchSize('7.9')).toBe(7);
    });

    it('prepareCampaignRecipients với danh sách user rỗng nên trả về 0 và không gọi bulkWrite', async () => {
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });

      const count = await service.prepareCampaignRecipients({
        _id: new Types.ObjectId(VALID_CAMP_ID),
        title: 'Rỗng',
        targetAudience: TargetAudience.ALL,
      } as any);

      expect(count).toBe(0);
      expect(mockDeliveryLogModel.bulkWrite).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 3. [Abnormal Values] RpcException 400/404/409/503, email lỗi & bảo mật
  // =========================================================================
  describe('[Abnormal Values] Xử lý lỗi chuẩn RpcException & Chặn giả mạo', () => {
    it('Nên trả RpcException statusCode 404 khi không tìm thấy chiến dịch trên toàn bộ endpoint CRUD/Stats/SendTest', async () => {
      mockCampaignModel.findById
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue(null) }) // getCampaignById
        .mockReturnValueOnce({ select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }) }) // getCampaignStats
        .mockResolvedValueOnce(null) // updateCampaign
        .mockResolvedValueOnce(null) // cancelCampaign
        .mockResolvedValueOnce(null) // deleteCampaign
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue(null) }); // sendTestEmail

      await expectRpcStatus(service.getCampaignById(MISSING_CAMP_ID), 404);
      await expectRpcStatus(service.getCampaignStats(MISSING_CAMP_ID), 404);
      await expectRpcStatus(service.updateCampaign(MISSING_CAMP_ID, { title: 'x' }), 404);
      await expectRpcStatus(service.cancelCampaign(MISSING_CAMP_ID), 404);
      await expectRpcStatus(service.deleteCampaign(MISSING_CAMP_ID), 404);
      await expectRpcStatus(service.sendTestEmail(MISSING_CAMP_ID, 'a@gmail.com'), 404);
    });

    it('Nên trả RpcException statusCode 400 khi campaignId sai định dạng ObjectId', async () => {
      await expectRpcStatus(service.getCampaignById('bad-id'), 400);
      await expectRpcStatus(service.getCampaignStats('bad-id'), 400);
      await expectRpcStatus(service.updateCampaign('bad-id', {}), 400);
      await expectRpcStatus(service.cancelCampaign('bad-id'), 400);
      await expectRpcStatus(service.deleteCampaign('bad-id'), 400);
      await expectRpcStatus(service.sendTestEmail('bad-id', 'a@gmail.com'), 400);
      await expectRpcStatus(service.executeCampaignSend('bad-id'), 400);
    });

    it('Nên trả RpcException statusCode 409 khi cố sửa, hủy hoặc xóa chiến dịch đang PROCESSING', async () => {
      const processingCamp = { _id: new Types.ObjectId(VALID_CAMP_ID), status: EmailCampaignStatus.PROCESSING };
      mockCampaignModel.findById.mockResolvedValue(processingCamp);

      await expectRpcStatus(service.updateCampaign(VALID_CAMP_ID, { title: 'x' }), 409);
      await expectRpcStatus(service.cancelCampaign(VALID_CAMP_ID), 409);
      await expectRpcStatus(service.deleteCampaign(VALID_CAMP_ID), 409);
    });

    it('validateRecipientEmail phải chặn email rỗng, sai cú pháp và các domain thử nghiệm', () => {
      const invalidCases = [
        '',
        '   ',
        'user@ABC pharmacy.com',
        'missing-at.com',
        'a@example.com',
        'a@sub.example.com',
        'a@example.org',
        'a@example.net',
        'a@wdp301.test',
        'a@bot.abcpharmacy.local',
        'a@nope.invalid',
        'admin@localhost',
      ];
      for (const email of invalidCases) {
        const res = validateRecipientEmail(email);
        expect(res.valid).toBe(false);
        expect(res.reason).toBeTruthy();
      }
    });

    it('getAllCampaigns nên ném RpcException statusCode 400 khi status không thuộc enum hợp lệ', async () => {
      await expectRpcStatus(service.getAllCampaigns({ status: 'INVALID_STATUS' }), 400);
    });

    it('Nên ném lỗi cấu hình khi phát tán chiến dịch mà thiếu RESEND_API_KEY và không bật Sandbox', async () => {
      const mockCampaign = {
        _id: new Types.ObjectId('507f1f77bcf86cd799439012'),
        title: 'Khuyến mãi khủng',
        status: EmailCampaignStatus.PROCESSING,
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);

      await expect(service.executeCampaignSend('507f1f77bcf86cd799439012')).rejects.toThrow(
        /Chưa cấu hình RESEND_API_KEY/,
      );
      expect(mockDeliveryLogModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('Nên ném RpcException 503 khi gửi test email mà thiếu RESEND_API_KEY và không bật Sandbox', async () => {
      mockCampaignModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(VALID_CAMP_ID),
          title: 'Chiến dịch Test',
          subject: 'Tiêu đề Test',
        }),
      });

      await expectRpcStatus(service.sendTestEmail(VALID_CAMP_ID, 'real@gmail.com'), 503);
    });

    it('Khi batch.send lỗi xác thực toàn cục (API key invalid) thì KHÔNG fallback gửi lẻ từng email', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Lỗi API key',
        subject: 'Test',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 2, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { _id: new Types.ObjectId(), email: 'u1@gmail.com', customerName: 'U1', unsubscribeToken: 't1' },
          { _id: new Types.ObjectId(), email: 'u2@gmail.com', customerName: 'U2', unsubscribeToken: 't2' },
        ]),
      });
      mockResend.batch.send.mockResolvedValue({
        data: null,
        error: { name: 'invalid_api_key', statusCode: 401, message: 'API key is invalid' },
      });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(0) // sentCount
        .mockResolvedValueOnce(2) // failedCount
        .mockResolvedValueOnce(0); // skippedCount

      await service.executeCampaignSend(VALID_CAMP_ID);

      expect(mockResend.emails.send).not.toHaveBeenCalled();
      expect(mockDeliveryLogModel.updateMany).toHaveBeenCalled();
      expect(mockCampaign.status).toBe(EmailCampaignStatus.PARTIAL_FAILED);
    });

    it.each([
      ['Timeout', Object.assign(new Error('Request timed out'), { name: 'TimeoutError' })],
      ['Mất mạng', new TypeError('fetch failed')],
      ['Lỗi ECONNRESET', Object.assign(new Error('socket hang up ECONNRESET'), { code: 'ECONNRESET' })],
      ['Lỗi 500 Resend', { name: 'internal_server_error', statusCode: 500, message: 'Internal server error' }],
      ['Lỗi 503 Resend', { name: 'application_error', statusCode: 503, message: 'Service unavailable' }],
      ['Lỗi invalid_idempotency_key', { name: 'invalid_idempotency_key', statusCode: 400, message: 'Invalid idempotency key' }],
    ])('Khi batch.send gặp %s thì KHÔNG gửi lẻ ngay để tránh gửi trùng', async (_label, errObj) => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch lỗi tạm thời',
        subject: 'Test',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 2, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { _id: new Types.ObjectId(), email: 'u1@gmail.com', customerName: 'U1', unsubscribeToken: 't1' },
          { _id: new Types.ObjectId(), email: 'u2@gmail.com', customerName: 'U2', unsubscribeToken: 't2' },
        ]),
      });

      if (errObj instanceof Error) {
        mockResend.batch.send.mockRejectedValue(errObj);
      } else {
        mockResend.batch.send.mockResolvedValue({ data: null, error: errObj });
      }
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0);

      await service.executeCampaignSend(VALID_CAMP_ID);

      expect(mockResend.emails.send).not.toHaveBeenCalled();
      expect(mockDeliveryLogModel.updateMany).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          $set: expect.objectContaining({ status: DeliveryStatus.FAILED }),
          $inc: { attempts: 1 },
        }),
      );
      expect(mockCampaign.status).toBe(EmailCampaignStatus.PARTIAL_FAILED);
    });

    it('Khi batch.send vẫn dính 429 hết số lần thử lại thì dừng lại, đánh FAILED và KHÔNG gửi lẻ', async () => {
      attachMockResend();
      const campOid = new Types.ObjectId(VALID_CAMP_ID);
      const mockCampaign = {
        _id: campOid,
        title: 'Chiến dịch 429 hết lượt',
        subject: 'Test',
        status: EmailCampaignStatus.PROCESSING,
        targetAudience: TargetAudience.ALL,
        stats: { totalRecipients: 2, sentCount: 0, failedCount: 0, skippedCount: 0 },
        save: jest.fn().mockResolvedValue(true),
      };

      mockCampaignModel.findOneAndUpdate.mockResolvedValue(mockCampaign);
      mockUserModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      mockDeliveryLogModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { _id: new Types.ObjectId(), email: 'u1@gmail.com', customerName: 'U1', unsubscribeToken: 't1' },
          { _id: new Types.ObjectId(), email: 'u2@gmail.com', customerName: 'U2', unsubscribeToken: 't2' },
        ]),
      });
      mockResend.batch.send.mockResolvedValue({
        data: null,
        error: { name: 'rate_limit_exceeded', statusCode: 429, message: 'Too many requests' },
      });
      mockDeliveryLogModel.countDocuments
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0);

      await service.executeCampaignSend(VALID_CAMP_ID);

      // 1 lần gửi đầu + 2 lần thử lại = 3 lần, chờ backoff tăng dần 2000ms -> 4000ms
      expect(mockResend.batch.send).toHaveBeenCalledTimes(3);
      expect(((service as any).delay as jest.Mock).mock.calls.map((c) => c[0])).toEqual([2000, 4000]);
      // Cùng 1 idempotencyKey qua cả 3 lần
      const keys = mockResend.batch.send.mock.calls.map((c) => c[1].idempotencyKey);
      expect(new Set(keys).size).toBe(1);
      // Tuyệt đối không fallback gửi lẻ khi hết retry 429
      expect(mockResend.emails.send).not.toHaveBeenCalled();
      expect(mockDeliveryLogModel.updateMany).toHaveBeenCalled();
      expect(mockCampaign.status).toBe(EmailCampaignStatus.PARTIAL_FAILED);
    });

    it('classifyResendError phân loại chính xác từng nhóm lỗi (ưu tiên auth/quota trước 429 và fail-safe mặc định transient)', () => {
      expect(classifyResendError({ name: 'validation_error', statusCode: 422, message: 'Bad email' }).category).toBe('validation');
      expect(classifyResendError({ name: 'rate_limit_exceeded', statusCode: 429, message: 'Slow down' }).category).toBe('rate_limit');
      expect(classifyResendError({ name: 'daily_quota_exceeded', statusCode: 429, message: 'Daily quota reached' }).category).toBe('auth_or_quota');
      expect(classifyResendError({ name: 'monthly_quota_exceeded', statusCode: 429, message: 'Monthly quota reached' }).category).toBe('auth_or_quota');
      expect(classifyResendError({ statusCode: 502, message: 'Bad gateway' }).category).toBe('transient');
      expect(classifyResendError({ message: 'Unexpected unknown boom' }).category).toBe('transient');
    });
  });
});
