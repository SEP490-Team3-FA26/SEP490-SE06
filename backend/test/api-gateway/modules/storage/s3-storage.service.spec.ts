import { InternalServerErrorException } from '@nestjs/common';
import { S3StorageService } from '../../../../apps/api-gateway/src/modules/storage/s3-storage.service';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn().mockResolvedValue('https://abcpharmacy.store/wdp-report/mock.pdf?X-Amz-Signature=abc'),
}));

describe('S3StorageService (MinIO & S3-Compatible)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      AWS_REGION: 'ap-southeast-1',
      AWS_ACCESS_KEY_ID: 'wdp301admin',
      AWS_SECRET_ACCESS_KEY: 'Wdp301MinioStrongPass!',
      S3_ENDPOINT: 'http://minio-svc:9000',
      S3_PUBLIC_ENDPOINT: 'https://abcpharmacy.store',
      S3_IMAGES_BUCKET: 'wdp-report',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // =========================================================================
  // [Normal Values]: Các luồng nghiệp vụ chuẩn với MinIO/S3
  // =========================================================================
  describe('[Normal Values]', () => {
    it('nên tự động kiểm tra/tạo bucket và upload file PDF thành công', async () => {
      const service = new S3StorageService();
      const sendSpy = jest
        .spyOn((service as any).s3, 'send')
        .mockResolvedValueOnce({}) // HeadBucketCommand thành công
        .mockResolvedValueOnce({}); // PutObjectCommand thành công

      const result = await service.uploadFile(
        Buffer.from('%PDF-1.4'),
        'reports/revenue/all/month_2026-12-03_abc.pdf',
      );

      expect(result).toEqual({
        key: 'reports/revenue/all/month_2026-12-03_abc.pdf',
      });
      expect(sendSpy).toHaveBeenCalledTimes(2);
    });

    it('nên tự động tạo bucket mới khi MinIO trả về 404 NotFound và upload ảnh thành công', async () => {
      const service = new S3StorageService();
      const notFoundErr = Object.assign(new Error('NotFound'), {
        name: 'NotFound',
        $metadata: { httpStatusCode: 404 },
      });
      const sendSpy = jest
        .spyOn((service as any).s3, 'send')
        .mockRejectedValueOnce(notFoundErr) // HeadBucketCommand -> chưa có bucket
        .mockResolvedValueOnce({}) // CreateBucketCommand -> tạo bucket
        .mockResolvedValueOnce({}); // PutObjectCommand -> upload ảnh

      const mockFile = {
        originalname: 'product.png',
        buffer: Buffer.from('png-data'),
        mimetype: 'image/png',
        size: 8,
      } as Express.Multer.File;

      const result = await service.uploadImage(mockFile, 'medicines');

      expect(result.key).toMatch(/^medicines\/\d{4}-\d{2}-\d{2}\/.+\.png$/);
      expect(sendSpy).toHaveBeenCalledTimes(3);
    });

    it('nên liệt kê và sắp xếp danh sách báo cáo mới nhất lên đầu kèm presigned URL công khai', async () => {
      const service = new S3StorageService();
      jest
        .spyOn((service as any).s3, 'send')
        .mockResolvedValueOnce({}) // HeadBucketCommand
        .mockResolvedValueOnce({
          Contents: [
            {
              Key: 'reports/revenue/branch1/day_2026-12-01_111111.pdf',
              Size: 2048,
              LastModified: new Date('2026-12-01T10:00:00Z'),
            },
            {
              Key: 'reports/revenue/all/month_2026-12-03_222222.pdf',
              Size: 4096,
              LastModified: new Date('2026-12-03T10:00:00Z'),
            },
          ],
        });

      const reports = await service.listReports('all');

      expect(reports).toHaveLength(2);
      expect(reports[0].id).toBe('REP-222222');
      expect(reports[0].name).toBe('Báo cáo doanh thu tháng - all');
      expect(reports[0].downloadUrl).toContain('https://abcpharmacy.store');
      expect(reports[1].id).toBe('REP-111111');
      expect(getSignedUrl).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // [Boundary Values]: Giá trị biên (danh sách rỗng, cache bucketVerified, file 0 byte)
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('nên trả về mảng rỗng khi bucket chưa có báo cáo nào', async () => {
      const service = new S3StorageService();
      jest
        .spyOn((service as any).s3, 'send')
        .mockResolvedValueOnce({}) // HeadBucketCommand
        .mockResolvedValueOnce({ Contents: [] }); // ListObjectsV2Command rỗng

      const reports = await service.listReports('all');
      expect(reports).toEqual([]);
    });

    it('không gọi lại HeadBucketCommand ở lần upload thứ 2 (cache bucketVerified)', async () => {
      const service = new S3StorageService();
      const sendSpy = jest
        .spyOn((service as any).s3, 'send')
        .mockResolvedValue({});

      await service.uploadFile(Buffer.alloc(0), 'reports/empty.pdf');
      await service.uploadFile(Buffer.alloc(0), 'reports/empty2.pdf');

      // Lần 1: HeadBucket + PutObject (2 lần); Lần 2: chỉ PutObject (1 lần)
      expect(sendSpy).toHaveBeenCalledTimes(3);
    });
  });

  // =========================================================================
  // [Abnormal Values]: Thiếu cấu hình bucket, thiếu credentials, lỗi kết nối MinIO
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('nên ném InternalServerErrorException khi thiếu S3_IMAGES_BUCKET', async () => {
      delete process.env.S3_IMAGES_BUCKET;
      const service = new S3StorageService();

      await expect(service.getPresignedUrl('test.pdf')).rejects.toThrow(
        InternalServerErrorException,
      );
    });

    it('nên bỏ qua lỗi thiếu credentials khi uploadFile và vẫn trả về key', async () => {
      const service = new S3StorageService();
      const credErr = Object.assign(new Error('Could not load credentials'), {
        name: 'CredentialsProviderError',
      });
      jest.spyOn((service as any).s3, 'send').mockRejectedValueOnce(credErr);

      const res = await service.uploadFile(Buffer.from('data'), 'reports/test.pdf');
      expect(res).toEqual({ key: 'reports/test.pdf' });
    });

    it('nên trả về mảng rỗng an toàn khi listReports gặp lỗi kết nối MinIO', async () => {
      const service = new S3StorageService();
      jest
        .spyOn((service as any).s3, 'send')
        .mockRejectedValueOnce(new Error('ECONNREFUSED'));

      const reports = await service.listReports('all');
      expect(reports).toEqual([]);
    });
  });
});
