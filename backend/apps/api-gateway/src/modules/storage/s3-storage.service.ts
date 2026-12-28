import {
  Injectable,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'crypto';

/**
 * Lưu trữ đối tượng tương thích S3 (hỗ trợ cả MinIO nội bộ trên VPS và AWS S3).
 *
 * - Client nội bộ (`s3`) kết nối qua `S3_ENDPOINT` (ví dụ `http://minio-svc:9000`) để ghi/đọc/xóa.
 * - Client ký URL công khai (`publicS3`) dùng `S3_PUBLIC_ENDPOINT` (ví dụ `https://abcpharmacy.store`)
 *   để tạo presigned URL hợp lệ khi trình duyệt tải file qua Nginx reverse proxy.
 */
@Injectable()
export class S3StorageService {
  private readonly logger = new Logger(S3StorageService.name);
  private readonly s3: S3Client;
  private readonly publicS3: S3Client;
  private readonly bucket: string | undefined;
  private bucketVerified = false;

  constructor() {
    const region = process.env.AWS_REGION || 'ap-southeast-1';
    const internalEndpoint = process.env.S3_ENDPOINT || undefined;
    const publicEndpoint = process.env.S3_PUBLIC_ENDPOINT || internalEndpoint;
    const usePathStyle = Boolean(internalEndpoint || publicEndpoint);

    const credentials =
      process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
        ? {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
          }
        : undefined;

    this.s3 = new S3Client({
      region,
      endpoint: internalEndpoint,
      forcePathStyle: usePathStyle,
      credentials,
    });

    this.publicS3 =
      publicEndpoint && publicEndpoint !== internalEndpoint
        ? new S3Client({
            region,
            endpoint: publicEndpoint,
            forcePathStyle: true,
            credentials,
          })
        : this.s3;

    this.bucket = process.env.S3_IMAGES_BUCKET;
  }

  /** Kiểm tra biến môi trường bucket đã được cấu hình hay chưa. */
  private ensureBucket(): string {
    if (!this.bucket) {
      throw new InternalServerErrorException(
        'S3_IMAGES_BUCKET chưa được cấu hình',
      );
    }
    return this.bucket;
  }

  /**
   * Đảm bảo bucket tồn tại trên MinIO/S3 trước khi thao tác;
   * tự động khởi tạo bucket nếu chưa có (chỉ kiểm tra 1 lần mỗi vòng đời service).
   */
  private async ensureBucketExists(): Promise<string> {
    const bucket = this.ensureBucket();
    if (this.bucketVerified) {
      return bucket;
    }

    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: bucket }));
      this.bucketVerified = true;
    } catch (err: any) {
      const status = err?.$metadata?.httpStatusCode;
      if (
        status === 404 ||
        err?.name === 'NotFound' ||
        err?.name === 'NoSuchBucket'
      ) {
        await this.s3.send(new CreateBucketCommand({ Bucket: bucket }));
        this.bucketVerified = true;
        this.logger.log(`Đã tự động khởi tạo bucket MinIO/S3: ${bucket}`);
      } else {
        throw err;
      }
    }

    return bucket;
  }

  /** Upload 1 ảnh lên MinIO/S3, trả về object key. */
  async uploadImage(
    file: Express.Multer.File,
    prefix = 'images',
  ): Promise<{ key: string }> {
    const bucket = await this.ensureBucketExists();
    const ext = (file.originalname?.split('.').pop() || 'bin').toLowerCase();
    const datePath = new Date().toISOString().slice(0, 10);
    const key = `${prefix}/${datePath}/${randomUUID()}.${ext}`;

    await this.s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );
    this.logger.log(`Uploaded s3://${bucket}/${key} (${file.size} bytes)`);
    return { key };
  }

  /** Tạo URL có chữ ký để xem/tải tệp, mặc định hết hạn sau 1 giờ. */
  async getPresignedUrl(key: string, expiresIn = 3600): Promise<string> {
    const bucket = this.ensureBucket();
    return getSignedUrl(
      this.publicS3,
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn },
    );
  }

  /** Tải tệp nhị phân (PDF/Excel/...) lên MinIO/S3 theo key chỉ định. */
  async uploadFile(
    buffer: Buffer,
    key: string,
    contentType = 'application/pdf',
  ): Promise<{ key: string }> {
    try {
      const bucket = await this.ensureBucketExists();
      await this.s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ContentType: contentType,
        }),
      );
      this.logger.log(`Uploaded s3://${bucket}/${key} (${buffer.length} bytes)`);
    } catch (err: any) {
      if (
        err.message?.includes('credentials') ||
        err.message?.includes('Credentials') ||
        err.name?.includes('Credentials')
      ) {
        // Bỏ qua khi chạy môi trường dev không cấu hình credentials lưu trữ
        this.logger.warn(
          `Credentials lưu trữ chưa được cấu hình cho key: ${key}. Bỏ qua upload.`,
        );
      } else {
        throw err;
      }
    }
    return { key };
  }

  /** Liệt kê danh sách báo cáo doanh thu từ MinIO/S3 và tạo link tải presigned URL. */
  async listReports(branchId: string, type?: string): Promise<any[]> {
    try {
      const bucket = await this.ensureBucketExists();
      // Nếu branchId là all hoặc chưa có, lấy toàn bộ trong reports/revenue/
      const prefix =
        !branchId || branchId === 'all'
          ? 'reports/revenue/'
          : `reports/revenue/${branchId}/`;

      const response = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
        }),
      );

      if (!response.Contents || response.Contents.length === 0) return [];

      const reports = await Promise.all(
        response.Contents.map(async (item) => {
          const key = item.Key!;
          // Cấu trúc key: reports/revenue/[branchId]/[period]_[date]_[uuid].pdf
          const parts = key.split('/');
          const filename = parts.pop()!;
          const reportBranchId = parts.pop()!;

          const fileParts = filename.replace('.pdf', '').split('_');
          const period = fileParts[0] || 'unknown';
          const dateStr = fileParts[1] || 'unknown';
          const uuidStr = fileParts.slice(2).join('_') || '0000';

          const periodName =
            period === 'day'
              ? 'ngày'
              : period === 'week'
                ? 'tuần'
                : period === 'month'
                  ? 'tháng'
                  : period === 'quarter'
                    ? 'quý'
                    : period;

          const downloadUrl = await this.getPresignedUrl(key, 86400 * 7);

          return {
            id: `REP-${uuidStr.substring(0, 6).toUpperCase()}`,
            name: `Báo cáo doanh thu ${periodName} - ${reportBranchId}`,
            type: 'Doanh thu',
            format: 'PDF',
            date: item.LastModified
              ? new Date(item.LastModified).toLocaleDateString('vi-VN')
              : dateStr,
            size: item.Size ? `${(item.Size / 1024).toFixed(1)} KB` : '0 KB',
            status: 'Hoàn thành',
            author: 'Hệ thống',
            downloadUrl,
            branchId: reportBranchId,
            lastModified: item.LastModified?.getTime() || 0,
          };
        }),
      );

      // Sắp xếp báo cáo mới nhất lên đầu
      return reports.sort((a, b) => b.lastModified - a.lastModified);
    } catch (error: any) {
      this.logger.error(`Lỗi khi lấy danh sách báo cáo từ S3/MinIO: ${error.message}`);
      return [];
    }
  }

  /** Xóa 1 đối tượng khỏi MinIO/S3 theo key. */
  async deleteObject(key: string): Promise<void> {
    const bucket = await this.ensureBucketExists();
    await this.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    this.logger.log(`Deleted s3://${bucket}/${key}`);
  }
}
