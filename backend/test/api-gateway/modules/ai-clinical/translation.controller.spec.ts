import { BadRequestException } from '@nestjs/common';
import { ROLES_KEY } from '../../../../apps/api-gateway/src/core/decorators/roles.decorator';
import { TranslationController } from '../../../../apps/api-gateway/src/modules/ai-clinical/translation.controller';

describe('TranslationController', () => {
  let controller: TranslationController;
  let translationService: any;

  const mockReq = {
    user: { sub: 'pharm-001', role: 'pharmacist', branchId: 'BR-001' },
  };

  beforeEach(() => {
    translationService = {
      getSupportedLanguages: jest.fn().mockReturnValue({ success: true, languages: [] }),
      createSession: jest.fn().mockResolvedValue({ success: true, data: { sessionId: 'TR-1' } }),
      listSessions: jest.fn().mockResolvedValue({ success: true, data: [] }),
      getSessionById: jest.fn().mockResolvedValue({ success: true, data: { sessionId: 'TR-1' } }),
      getSessionMessages: jest.fn().mockResolvedValue({ success: true, data: [] }),
      translateText: jest.fn().mockResolvedValue({ success: true, data: {} }),
      translateAudio: jest.fn().mockResolvedValue({ success: true, data: {} }),
      updateSessionLanguage: jest.fn().mockResolvedValue({ success: true }),
      endSession: jest.fn().mockResolvedValue({ success: true }),
      linkOrder: jest.fn().mockResolvedValue({ success: true }),
    };

    controller = new TranslationController(translationService);
  });

  // =========================================================================
  // [Normal Values]
  // =========================================================================
  describe('[Normal Values]', () => {
    it('chỉ cấp quyền RBAC tối thiểu cho pharmacist và admin', () => {
      const roles = Reflect.getMetadata(ROLES_KEY, TranslationController);
      expect(roles).toEqual(['pharmacist', 'admin']);
      expect(roles).not.toContain('branch');
      expect(roles).not.toContain('head_branch');
      expect(roles).not.toContain('director');
    });

    it('chuyển tiếp file audio hợp lệ sang service để phiên dịch', async () => {
      const audioFile = {
        mimetype: 'audio/webm',
        size: 4096,
        buffer: Buffer.from('fake-audio'),
        originalname: 'sample.webm',
      } as Express.Multer.File;

      await controller.translateAudio('TR-1', audioFile, 'customer', 'en', 'vi', mockReq);
      expect(translationService.translateAudio).toHaveBeenCalledWith(
        'TR-1',
        audioFile,
        'customer',
        'en',
        'vi',
        mockReq.user,
      );
    });
  });

  // =========================================================================
  // [Boundary Values]
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('chấp nhận file audio đúng ngưỡng tối đa 25MB', async () => {
      const audioFile = {
        mimetype: 'audio/wav',
        size: 25 * 1024 * 1024,
        buffer: Buffer.alloc(1),
        originalname: 'max.wav',
      } as Express.Multer.File;

      await expect(
        controller.translateAudio('TR-1', audioFile, 'pharmacist', 'vi', 'en', mockReq),
      ).resolves.toBeDefined();
    });
  });

  // =========================================================================
  // [Abnormal Values] - Kiểm thử bảo mật & đầu vào dị thường
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('từ chối 400 khi thiếu file audio', () => {
      expect(() =>
        controller.translateAudio('TR-1', undefined as any, 'customer', 'auto', 'vi', mockReq),
      ).toThrow(BadRequestException);
    });

    it('từ chối 400 khi MIME type không nằm trong allowlist', () => {
      const maliciousFile = {
        mimetype: 'application/x-sh',
        size: 1024,
        buffer: Buffer.from('#!/bin/sh'),
        originalname: 'evil.sh',
      } as Express.Multer.File;

      expect(() =>
        controller.translateAudio('TR-1', maliciousFile, 'customer', 'auto', 'vi', mockReq),
      ).toThrow(BadRequestException);
    });

    it('từ chối 400 khi file audio vượt quá 25MB', () => {
      const hugeFile = {
        mimetype: 'audio/webm',
        size: 25 * 1024 * 1024 + 1,
        buffer: Buffer.alloc(1),
        originalname: 'huge.webm',
      } as Express.Multer.File;

      expect(() =>
        controller.translateAudio('TR-1', hugeFile, 'customer', 'auto', 'vi', mockReq),
      ).toThrow(BadRequestException);
    });

    it('từ chối 400 khi speakerRole giả mạo', () => {
      const audioFile = {
        mimetype: 'audio/webm',
        size: 1024,
        buffer: Buffer.alloc(1024),
        originalname: 'ok.webm',
      } as Express.Multer.File;

      expect(() =>
        controller.translateAudio('TR-1', audioFile, 'admin', 'auto', 'vi', mockReq),
      ).toThrow(BadRequestException);
    });

    it('từ chối 400 khi targetLang ngoài cặp EN/VI (VD: tiếng Pháp)', () => {
      const audioFile = {
        mimetype: 'audio/webm',
        size: 1024,
        buffer: Buffer.alloc(1024),
        originalname: 'ok.webm',
      } as Express.Multer.File;

      expect(() =>
        controller.translateAudio('TR-1', audioFile, 'pharmacist', 'vi', 'fr', mockReq),
      ).toThrow(BadRequestException);
    });
  });
});
