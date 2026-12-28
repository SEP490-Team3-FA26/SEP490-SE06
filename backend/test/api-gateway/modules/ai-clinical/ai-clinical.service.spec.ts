import { NotFoundException } from '@nestjs/common';
import { AiClinicalService } from '../../../../apps/api-gateway/src/modules/ai-clinical/ai-clinical.service';

describe('AiClinicalService - Media URL Refresh', () => {
  let service: AiClinicalService;
  let ocrLogModel: any;
  let consultRecordModel: any;
  let s3Storage: any;

  const createQueryChain = (resolvedValue: any) => ({
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(resolvedValue),
  });

  beforeEach(() => {
    ocrLogModel = {
      find: jest.fn(),
      findOne: jest.fn(),
      countDocuments: jest.fn(),
    };
    consultRecordModel = {
      find: jest.fn(),
      findOne: jest.fn(),
      countDocuments: jest.fn(),
    };
    s3Storage = {
      uploadImage: jest.fn(),
      getPresignedUrl: jest.fn(),
    };

    service = new AiClinicalService(
      ocrLogModel,
      consultRecordModel,
      s3Storage,
    );
  });

  // =========================================================================
  // [Normal Values]
  // =========================================================================
  describe('[Normal Values]', () => {
    it('lưu object key thuần khi upload file OCR thay vì presigned URL hết hạn', async () => {
      const key = 'uploads/ocr/2026-12-22/sample.png';
      s3Storage.uploadImage.mockResolvedValue({ key });

      const result = await service.saveUploadedFiles(
        [
          {
            originalname: 'sample.png',
            mimetype: 'image/png',
            buffer: Buffer.from('img'),
            size: 3,
          } as Express.Multer.File,
        ],
        'ocr',
      );

      expect(result).toEqual([key]);
      expect(s3Storage.getPresignedUrl).not.toHaveBeenCalled();
    });

    it('trích xuất đúng object key từ URL presigned MinIO cũ và ký lại URL mới khi lấy lịch sử OCR', async () => {
      const expiredUrl =
        'https://abcpharmacy.store/wdp-images/uploads/ocr/2026-12-10/d52d1d34-6b9c-4890-b000-cea9008b2bcb.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=604800';
      const freshUrl =
        'https://abcpharmacy.store/wdp-images/uploads/ocr/2026-12-10/d52d1d34-6b9c-4890-b000-cea9008b2bcb.png?X-Amz-Signature=fresh';

      ocrLogModel.find.mockReturnValue(
        createQueryChain([
          {
            scanId: 'scan_b3850baf9021',
            imageUrls: [expiredUrl],
          },
        ]),
      );
      ocrLogModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });
      s3Storage.getPresignedUrl.mockResolvedValue(freshUrl);

      const res = await service.getOcrHistory({ branchId: 'BR-001', page: 1, limit: 20 });

      expect(s3Storage.getPresignedUrl).toHaveBeenCalledWith(
        'uploads/ocr/2026-12-10/d52d1d34-6b9c-4890-b000-cea9008b2bcb.png',
        86400 * 7,
      );
      expect(res.data[0].imageUrls).toEqual([freshUrl]);
    });

    it('ký lại URL mới từ object key thuần khi xem chi tiết đơn OCR', async () => {
      const key = 'uploads/ocr/2026-12-22/new-rx.jpg';
      const freshUrl = 'https://abcpharmacy.store/wdp-images/uploads/ocr/2026-12-22/new-rx.jpg?sig=ok';

      ocrLogModel.findOne.mockReturnValue(
        createQueryChain({
          scanId: 'scan_001',
          imageUrls: [key],
        }),
      );
      s3Storage.getPresignedUrl.mockResolvedValue(freshUrl);

      const res = await service.getOcrLogById('scan_001');

      expect(res.data.imageUrls).toEqual([freshUrl]);
    });

    it('ký lại audioUrl cho lịch sử ghi âm tư vấn', async () => {
      const key = 'uploads/audio/2026-12-10/voice-1.webm';
      const freshUrl = 'https://abcpharmacy.store/wdp-images/uploads/audio/2026-12-10/voice-1.webm?sig=fresh';

      consultRecordModel.find.mockReturnValue(
        createQueryChain([
          {
            consultationId: 'CS-1',
            audioUrl: key,
          },
        ]),
      );
      consultRecordModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });
      s3Storage.getPresignedUrl.mockResolvedValue(freshUrl);

      const res = await service.getConsultations({ page: 1, limit: 20 });

      expect(res.data[0].audioUrl).toEqual(freshUrl);
    });
  });

  // =========================================================================
  // [Boundary Values]
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('xử lý bản ghi OCR có imageUrls rỗng mà không gọi S3 signer', async () => {
      ocrLogModel.findOne.mockReturnValue(
        createQueryChain({
          scanId: 'scan_empty',
          imageUrls: [],
        }),
      );

      const res = await service.getOcrLogById('scan_empty');

      expect(res.data.imageUrls).toEqual([]);
      expect(s3Storage.getPresignedUrl).not.toHaveBeenCalled();
    });

    it('trích xuất đúng key từ URL có ký tự được URL-encode và query string dài', () => {
      const encodedUrl =
        'https://bucket.s3.ap-southeast-1.amazonaws.com/uploads%2Focr%2F2026-12-10%2Ffile.jpg?X-Amz-Date=20261210T000000Z&X-Amz-Expires=604800';

      expect(service.extractStorageKey(encodedUrl)).toBe(
        'uploads/ocr/2026-12-10/file.jpg',
      );
    });

    it('trả về chuỗi rỗng khi gọi refreshSignedUrl với null/undefined/chuỗi trắng', async () => {
      expect(await service.refreshSignedUrl('')).toBe('');
      expect(await service.refreshSignedUrl(null)).toBe('');
      expect(await service.refreshSignedUrl(undefined)).toBe('');
    });
  });

  // =========================================================================
  // [Abnormal Values]
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('ném NotFoundException khi không tìm thấy scanId', async () => {
      ocrLogModel.findOne.mockReturnValue(createQueryChain(null));

      await expect(service.getOcrLogById('scan_missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('giữ nguyên URL cũ khi S3 signer bị lỗi để không làm sập API', async () => {
      const key = 'uploads/ocr/2026-12-10/fail.png';
      s3Storage.getPresignedUrl.mockRejectedValue(new Error('S3 offline'));

      const result = await service.refreshSignedUrl(key);

      expect(result).toBe(key);
    });

    it('không trích xuất nhầm URL bên ngoài không thuộc uploads/ocr hoặc uploads/audio', () => {
      expect(
        service.extractStorageKey('https://cdn.example.com/public/banner.png'),
      ).toBeNull();
      expect(service.extractStorageKey('not-a-valid-key')).toBeNull();
    });

    it('bỏ qua lưu cục bộ và trả về chuỗi rỗng khi upload S3 thất bại', async () => {
      s3Storage.uploadImage.mockRejectedValue(new Error('MinIO unreachable'));

      const result = await service.saveUploadedFiles(
        [
          {
            originalname: 'fail.png',
            mimetype: 'image/png',
            buffer: Buffer.from('img'),
            size: 3,
          } as Express.Multer.File,
        ],
        'ocr',
      );

      expect(result).toEqual(['']);
    });
  });
});
