import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { of } from 'rxjs';
import { TranslationService } from '../../../../apps/api-gateway/src/modules/ai-clinical/translation.service';

describe('TranslationService', () => {
  let service: TranslationService;
  let sessionModel: any;
  let messageModel: any;
  let wsGateway: any;
  let emitMock: jest.Mock;
  let originalInternalToken: string | undefined;

  const mockPharmacist = {
    sub: 'pharm-001',
    role: 'pharmacist',
    branchId: 'BR-001',
    fullName: 'Dược sĩ Minh',
    email: 'minh@abcpharmacy.store',
  };

  const mockOtherBranchPharmacist = {
    sub: 'pharm-002',
    role: 'pharmacist',
    branchId: 'BR-999',
    fullName: 'Dược sĩ Khác',
  };

  beforeEach(() => {
    originalInternalToken = process.env.INTERNAL_SERVICE_TOKEN;
    process.env.INTERNAL_SERVICE_TOKEN = 'test-internal-token-12345';

    emitMock = jest.fn();
    wsGateway = {
      server: {
        to: jest.fn(() => ({ emit: emitMock })),
      },
    };

    const makeDocConstructor = () => {
      const ctor: any = jest.fn().mockImplementation((data: any) => ({
        ...data,
        _id: 'mock-id-1',
        save: jest.fn().mockResolvedValue(true),
        toObject: jest.fn().mockImplementation(function (this: any) {
          const { save, toObject, ...rest } = this;
          return rest;
        }),
      }));
      ctor.find = jest.fn();
      ctor.findOne = jest.fn();
      ctor.findOneAndUpdate = jest.fn();
      ctor.countDocuments = jest.fn();
      return ctor;
    };

    sessionModel = makeDocConstructor();
    messageModel = makeDocConstructor();

    const mockOrderClient: any = {
      send: jest.fn().mockReturnValue(of({ orderCode: 123456, branchId: 'BR-001' })),
    };
    service = new TranslationService(sessionModel, messageModel, wsGateway, mockOrderClient);
    global.fetch = jest.fn();
  });

  afterEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = originalInternalToken;
    jest.restoreAllMocks();
  });

  // =========================================================================
  // [Normal Values] - Luồng nghiệp vụ chuẩn, thành công
  // =========================================================================
  describe('[Normal Values]', () => {
    it('trả về danh sách ngôn ngữ hỗ trợ hợp lệ', () => {
      const result = service.getSupportedLanguages();
      expect(result.success).toBe(true);
      expect(result.languages.some((l) => l.code === 'en')).toBe(true);
      expect(result.languages.some((l) => l.code === 'vi')).toBe(true);
    });

    it('tạo phiên dịch mới gắn đúng branchId và pharmacistId từ JWT', async () => {
      const result = await service.createSession({ customerLanguage: 'en', note: 'Khách đau đầu' }, mockPharmacist);
      expect(result.success).toBe(true);
      expect(result.data.branchId).toBe('BR-001');
      expect(result.data.pharmacistId).toBe('pharm-001');
      expect(result.data.customerLanguage).toBe('en');
      expect(result.data.status).toBe('ACTIVE');
    });

    it('dịch văn bản thành công và phát sự kiện Socket.IO đúng phòng chi nhánh', async () => {
      const activeSession: any = {
        sessionId: 'TR-100',
        branchId: 'BR-001',
        pharmacistId: 'pharm-001',
        customerLanguage: 'auto',
        status: 'ACTIVE',
        messageCount: 0,
        detectedAllergies: [],
        save: jest.fn().mockResolvedValue(true),
      };
      sessionModel.findOne.mockResolvedValue(activeSession);

      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          source_lang: 'en',
          target_lang: 'vi',
          original_text: 'I have a severe headache',
          translated_text: 'Tôi bị đau đầu dữ dội',
          symptom_summary_vi: 'Đau đầu dữ dội',
          medical_terms: [{ original: 'headache', translated: 'đau đầu' }],
          red_flags: [],
          detected_allergies: [],
          needs_rx_warning: false,
          processing_time_ms: 320,
        }),
      });

      const res = await service.translateText(
        'TR-100',
        { text: 'I have a severe headache', speakerRole: 'customer' },
        mockPharmacist,
      );

      expect(res.success).toBe(true);
      expect(res.data.translatedText).toBe('Tôi bị đau đầu dữ dội');
      expect(activeSession.customerLanguage).toBe('en');
      expect(wsGateway.server.to).toHaveBeenCalledWith('user-pharm-001');
      expect(wsGateway.server.to).not.toHaveBeenCalledWith('branch-BR-001');
      expect(emitMock).toHaveBeenCalledWith(
        'translation:message',
        expect.objectContaining({ sessionId: 'TR-100' }),
      );
      // Xác nhận gateway luôn truyền đúng branch_id của phiên xuống ai-service để lọc tồn kho
      const fetchCallBody = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(fetchCallBody.branch_id).toBe('BR-001');
    });

    it('chỉ lưu các thuốc có stock > 0 từ phản hồi AI (chặn lọt thuốc hết hàng)', async () => {
      const activeSession: any = {
        sessionId: 'TR-STOCK',
        branchId: 'BR-001',
        pharmacistId: 'pharm-001',
        customerLanguage: 'en',
        status: 'ACTIVE',
        messageCount: 0,
        detectedAllergies: [],
        save: jest.fn().mockResolvedValue(true),
      };
      sessionModel.findOne.mockResolvedValue(activeSession);
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          source_lang: 'en',
          target_lang: 'vi',
          original_text: 'I need fever medicine',
          translated_text: 'Tôi cần thuốc hạ sốt',
          in_stock_medicines: [
            { medicine_id: 'm1', name: 'Paracetamol 500mg', stock: 15 },
            { medicine_id: 'm2', name: 'Hapacol', stock: 0 },
          ],
          rag_context_used: true,
        }),
      });

      const res = await service.translateText(
        'TR-STOCK',
        { text: 'I need fever medicine', speakerRole: 'customer' },
        mockPharmacist,
      );
      expect(res.data.inStockMedicines).toHaveLength(1);
      expect(res.data.inStockMedicines[0].medicine_id).toBe('m1');
      expect(res.data.ragContextUsed).toBe(true);
    });

    it('liên kết mã đơn hàng vào phiên dịch thành công (atomic findOneAndUpdate)', async () => {
      sessionModel.findOne.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            sessionId: 'TR-100',
            branchId: 'BR-001',
            status: 'ACTIVE',
          }),
        }),
      });
      const updatedSession: any = {
        sessionId: 'TR-100',
        branchId: 'BR-001',
        status: 'LINKED_TO_ORDER',
        orderCode: 123456,
        toObject: jest.fn().mockReturnValue({ sessionId: 'TR-100', status: 'LINKED_TO_ORDER', orderCode: 123456 }),
      };
      sessionModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue(updatedSession),
      });

      const res = await service.linkOrder('TR-100', 123456, mockPharmacist);
      expect(res.success).toBe(true);
      expect(res.data.orderCode).toBe(123456);
      expect(res.data.status).toBe('LINKED_TO_ORDER');
      expect(sessionModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'TR-100',
          branchId: 'BR-001',
        }),
        { $set: { orderCode: 123456, status: 'LINKED_TO_ORDER' } },
        { new: true },
      );
    });
  });

  // =========================================================================
  // [Boundary Values] - Giá trị biên, phân trang tối đa/tối thiểu, rate limit
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('ép page=0 và limit=999 về page=1 và trần limit=100 khi phân trang', async () => {
      const execMock = jest.fn().mockResolvedValue([]);
      const leanMock = jest.fn().mockReturnValue({ exec: execMock });
      const limitMock = jest.fn().mockReturnValue({ lean: leanMock });
      const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
      const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
      sessionModel.find.mockReturnValue({ sort: sortMock });
      sessionModel.countDocuments.mockReturnValue({ exec: jest.fn().mockResolvedValue(0) });

      const res = await service.listSessions({ page: 0, limit: 999 }, mockPharmacist);
      expect(res.pagination.page).toBe(1);
      expect(res.pagination.limit).toBe(100);
      expect(skipMock).toHaveBeenCalledWith(0);
      expect(limitMock).toHaveBeenCalledWith(100);
    });

    it('chặn khi vượt ngưỡng rate limit 30 yêu cầu/phút/user (HTTP 429)', async () => {
      const activeSession: any = {
        sessionId: 'TR-RL',
        branchId: 'BR-001',
        pharmacistId: 'pharm-rl',
        customerLanguage: 'en',
        status: 'ACTIVE',
        save: jest.fn().mockResolvedValue(true),
      };
      sessionModel.findOne.mockResolvedValue(activeSession);
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          source_lang: 'en',
          target_lang: 'vi',
          original_text: 'hi',
          translated_text: 'chào',
        }),
      });

      const rateLimitedUser = { ...mockPharmacist, sub: 'pharm-rl-user' };
      for (let i = 0; i < 30; i += 1) {
        await service.translateText('TR-RL', { text: 'hi', speakerRole: 'customer' }, rateLimitedUser);
      }

      await expect(
        service.translateText('TR-RL', { text: 'hi', speakerRole: 'customer' }, rateLimitedUser),
      ).rejects.toThrow(HttpException);
      try {
        await service.translateText('TR-RL', { text: 'hi', speakerRole: 'customer' }, rateLimitedUser);
      } catch (err: any) {
        expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      }
    });
  });

  // =========================================================================
  // [Abnormal Values] - Dữ liệu dị thường, bảo mật Fail-Closed, IDOR
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('fail-closed trả về 503 khi thiếu biến môi trường INTERNAL_SERVICE_TOKEN', async () => {
      delete process.env.INTERNAL_SERVICE_TOKEN;
      sessionModel.findOne.mockResolvedValue({
        sessionId: 'TR-SEC',
        branchId: 'BR-001',
        status: 'ACTIVE',
      });

      await expect(
        service.translateText('TR-SEC', { text: 'headache', speakerRole: 'customer' }, mockPharmacist),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    it('chặn IDOR 403 khi dược sĩ chi nhánh khác truy cập phiên dịch', async () => {
      sessionModel.findOne.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            sessionId: 'TR-BR1',
            branchId: 'BR-001',
            status: 'ACTIVE',
          }),
        }),
      });

      await expect(
        service.getSessionById('TR-BR1', mockOtherBranchPharmacist),
      ).rejects.toThrow(ForbiddenException);
    });

    it('ném 404 khi sessionId không tồn tại', async () => {
      sessionModel.findOne.mockReturnValue({
        lean: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      });

      await expect(service.getSessionById('TR-NOT-FOUND', mockPharmacist)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('từ chối 400 khi cố dịch trong phiên đã kết thúc', async () => {
      sessionModel.findOne.mockResolvedValue({
        sessionId: 'TR-ENDED',
        branchId: 'BR-001',
        status: 'ENDED',
      });

      await expect(
        service.translateText('TR-ENDED', { text: 'hello', speakerRole: 'customer' }, mockPharmacist),
      ).rejects.toThrow(BadRequestException);
    });

    it('trả về 503 khi dịch vụ AI tạm thời gián đoạn (Zero Mock Data)', async () => {
      sessionModel.findOne.mockResolvedValue({
        sessionId: 'TR-ERR',
        branchId: 'BR-001',
        status: 'ACTIVE',
      });
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => 'AI down',
      });

      await expect(
        service.translateText('TR-ERR', { text: 'fever', speakerRole: 'customer' }, mockPharmacist),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });
});
