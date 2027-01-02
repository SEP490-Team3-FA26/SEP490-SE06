import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { RpcException } from '@nestjs/microservices';
import { Model, Types } from 'mongoose';
import * as crypto from 'crypto';
import { Resend } from 'resend';

import {
  EmailCampaign,
  EmailCampaignDocument,
  EmailCampaignStatus,
  TargetAudience,
} from './schemas/email-campaign.schema';
import {
  EmailDeliveryLog,
  EmailDeliveryLogDocument,
  DeliveryStatus,
} from './schemas/email-delivery-log.schema';
import { User, UserDocument } from '../../auth-service/src/auth/user.schema';
import { buildPromotionEmailHtml } from './utils/email-template.builder';
import { CreateEmailCampaignDto } from './dto/email-campaign.dto';

// ===================================================================
// Hằng số cấu hình gửi Batch Email & Lọc email không hợp lệ
// ===================================================================
const DEFAULT_BATCH_SIZE = 100;        // Mặc định tối đa theo giới hạn Resend Batch API: 100 mail/request
const MAX_BATCH_SIZE = 100;            // Trần cứng của Resend Batch API
const BATCH_DELAY_MS = 1000;           // Nghỉ 1 giây giữa các lô để tránh Rate Limit 429
const SINGLE_SEND_DELAY_MS = 600;      // Giãn tốc độ gửi lẻ (< 2 req/s theo giới hạn mặc định Resend)
const RATE_LIMIT_RETRY_DELAY_MS = 2000; // Thời gian chờ cơ sở khi gặp 429 (nhân backoff tuyến tính)
const RATE_LIMIT_MAX_RETRIES = 2;      // Số lần thử lại tối đa tại chỗ cho lỗi 429
const MAX_RETRY_ATTEMPTS = 3;          // Số lần thử lại tối đa cho mỗi email lỗi

/**
 * Đọc cỡ lô gửi email từ biến môi trường EMAIL_BATCH_SIZE.
 * Mặc định 100, giá trị hợp lệ trong đoạn [1, 100]; giá trị sai/rỗng/<=0 fallback về 100.
 */
export function resolveEmailBatchSize(rawValue: string | number | undefined = process.env.EMAIL_BATCH_SIZE): number {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_BATCH_SIZE;
  }
  return Math.min(Math.floor(parsed), MAX_BATCH_SIZE);
}

// Các mã lỗi xác nhận Resend từ chối dữ liệu (lô chắc chắn CHƯA được nhận)
const VALIDATION_ERROR_NAMES = new Set([
  'validation_error',
  'invalid_parameter',
  'invalid_from_address',
  'missing_required_field',
  'invalid_attachment',
]);

// Các mã lỗi xác thực hoặc hết hạn mức (không gửi lẻ, không retry dồn)
const AUTH_OR_QUOTA_ERROR_NAMES = new Set([
  'invalid_api_key',
  'missing_api_key',
  'restricted_api_key',
  'invalid_access',
  'daily_quota_exceeded',
  'monthly_quota_exceeded',
]);

export type ResendErrorCategory =
  | 'validation'
  | 'rate_limit'
  | 'auth_or_quota'
  | 'transient';

/**
 * Phân loại lỗi từ Resend SDK v6 hoặc lỗi mạng/timeout để quyết định hành động an toàn.
 * Nguyên tắc fail-safe: chỉ trả 'validation' khi CHẮC CHẮN lô chưa được Resend tiếp nhận.
 */
export function classifyResendError(err: any): {
  category: ResendErrorCategory;
  message: string;
} {
  const name = String(err?.name || '').toLowerCase();
  const statusCode =
    typeof err?.statusCode === 'number'
      ? err.statusCode
      : typeof err?.status === 'number'
      ? err.status
      : null;
  const message = String(err?.message || 'Lỗi gửi email không xác định');
  const lowerMsg = message.toLowerCase();

  // 1. Lỗi xác thực / hết hạn mức ngày hoặc tháng (ưu tiên kiểm tra trước 429 vì Resend cũng trả 429 cho quota)
  if (
    AUTH_OR_QUOTA_ERROR_NAMES.has(name) ||
    statusCode === 401 ||
    statusCode === 403 ||
    lowerMsg.includes('api key is invalid') ||
    lowerMsg.includes('missing api key') ||
    lowerMsg.includes('daily quota') ||
    lowerMsg.includes('monthly quota')
  ) {
    return { category: 'auth_or_quota', message };
  }

  // 2. Lỗi giới hạn tốc độ tạm thời (HTTP 429) — chờ rồi thử lại
  if (
    name === 'rate_limit_exceeded' ||
    statusCode === 429 ||
    lowerMsg.includes('rate limit') ||
    lowerMsg.includes('too many requests')
  ) {
    return { category: 'rate_limit', message };
  }

  // 3. Lỗi tạm thời / mạng / timeout / 5xx — tuyệt đối KHÔNG fallback gửi lẻ để chống gửi trùng
  const isNetworkOrTimeout =
    name === 'aborterror' ||
    name === 'timeouterror' ||
    name === 'application_error' ||
    name === 'internal_server_error' ||
    name === 'concurrent_idempotent_requests' ||
    (statusCode !== null && statusCode >= 500) ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('econnreset') ||
    lowerMsg.includes('etimedout') ||
    lowerMsg.includes('enotfound') ||
    lowerMsg.includes('econnrefused') ||
    lowerMsg.includes('socket hang up') ||
    lowerMsg.includes('fetch failed') ||
    lowerMsg.includes('network');

  if (isNetworkOrTimeout) {
    return { category: 'transient', message };
  }

  // 4. Lỗi validation rõ ràng (chắc chắn Resend từ chối trước khi xử lý gửi)
  // Loại trừ các lỗi idempotency để không vô tình phá khóa chống trùng
  if (name === 'invalid_idempotency_key' || name === 'invalid_idempotent_request') {
    return { category: 'transient', message };
  }

  if (
    VALIDATION_ERROR_NAMES.has(name) ||
    statusCode === 422 ||
    (statusCode === 400 && !lowerMsg.includes('idempoten')) ||
    isPermanentRecipientError(message)
  ) {
    return { category: 'validation', message };
  }

  // Mặc định fail-safe: lỗi không rõ nguồn gốc coi như transient (không gửi lẻ ngay)
  return { category: 'transient', message };
}

/**
 * Sinh Idempotency-Key ổn định (< 256 ký tự) cho 1 lô email.
 * Cùng chiến dịch + cùng tập log ID luôn tạo cùng 1 key để Resend chống gửi trùng khi retry.
 */
export function buildBatchIdempotencyKey(
  campaignOid: Types.ObjectId | string,
  batch: Array<{ _id: any }>,
): string {
  const sortedIds = batch.map((item) => String(item._id)).sort().join(',');
  const digest = crypto.createHash('sha256').update(sortedIds).digest('hex').slice(0, 32);
  return `email-campaign/${String(campaignOid)}/batch-${digest}`;
}

/**
 * Sinh Idempotency-Key ổn định cho từng email lẻ khi fallback.
 */
export function buildSingleEmailIdempotencyKey(
  campaignOid: Types.ObjectId | string,
  logId: any,
): string {
  return `email-campaign/${String(campaignOid)}/log-${String(logId)}`;
}

// Biểu thức kiểm tra cú pháp email cơ bản (không có khoảng trắng, có TLD >= 2 ký tự)
const EMAIL_SYNTAX_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Danh sách domain thử nghiệm / dành riêng theo RFC 2606 & mạng nội bộ
const BLOCKED_EXACT_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'localhost',
]);

const BLOCKED_DOMAIN_SUFFIXES = [
  '.example.com',
  '.example.org',
  '.example.net',
  '.example',
  '.test',
  '.local',
  '.invalid',
  '.localhost',
];

/**
 * Kiểm tra và chuẩn hóa địa chỉ email người nhận trước khi đưa vào lô gửi.
 * Trả về lý do cụ thể để ghi vào EmailDeliveryLog.lastError khi bỏ qua (SKIPPED).
 */
export function validateRecipientEmail(email?: string): {
  valid: boolean;
  normalized: string;
  reason?: string;
} {
  const raw = typeof email === 'string' ? email.trim() : '';
  const normalized = raw.toLowerCase();

  if (!normalized) {
    return { valid: false, normalized: '', reason: 'Bỏ qua: địa chỉ email rỗng' };
  }

  if (!EMAIL_SYNTAX_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      reason: `Bỏ qua: email sai định dạng cú pháp (${raw})`,
    };
  }

  const domain = normalized.split('@')[1] || '';
  const isBlockedDomain =
    BLOCKED_EXACT_DOMAINS.has(domain) ||
    BLOCKED_DOMAIN_SUFFIXES.some((suffix) => domain.endsWith(suffix));

  if (isBlockedDomain) {
    return {
      valid: false,
      normalized,
      reason: `Bỏ qua: domain thử nghiệm hoặc không hợp lệ (${domain})`,
    };
  }

  return { valid: true, normalized };
}

/**
 * Nhận diện lỗi địa chỉ người nhận vĩnh viễn từ Resend (tránh retry vô ích).
 */
function isPermanentRecipientError(message: string): boolean {
  const lower = (message || '').toLowerCase();
  return (
    lower.includes('invalid `to` field') ||
    lower.includes("invalid 'to' field") ||
    lower.includes('testing email address') ||
    lower.includes('invalid email') ||
    lower.includes('suppressed')
  );
}

/**
 * Ép chuỗi campaignId thành MongoDB ObjectId hợp lệ, ném RpcException 400 nếu sai định dạng.
 */
function toValidObjectId(id: string, label = 'ID chiến dịch email'): Types.ObjectId {
  if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) {
    throw new RpcException({
      statusCode: 400,
      message: `${label} "${id}" không hợp lệ (phải là MongoDB ObjectId 24 ký tự hex)`,
    });
  }
  return new Types.ObjectId(id);
}

// ===================================================================
// Tiện ích chia mảng thành các lô nhỏ
// ===================================================================
function chunkArray<T>(arr: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
    arr.slice(i * size, i * size + size),
  );
}

// Tiện ích tạm dừng để tránh Rate Limit Resend
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
export class EmailMarketingService {
  private readonly logger = new Logger(EmailMarketingService.name);
  private readonly resend: Resend | null = null;

  /** Hàm chờ nội bộ (tách method để unit test có thể spy/mock mà không đợi thật) */
  protected async delay(ms: number): Promise<void> {
    await sleep(ms);
  }

  constructor(
    @InjectModel(EmailCampaign.name)
    private readonly campaignModel: Model<EmailCampaignDocument>,

    @InjectModel(EmailDeliveryLog.name)
    private readonly deliveryLogModel: Model<EmailDeliveryLogDocument>,

    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {
    // Khởi tạo Resend client an toàn khi có API Key từ biến môi trường
    this.resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
  }

  // ===================================================================
  // CRUD: Tạo chiến dịch mới (Lưu DRAFT hoặc SCHEDULED)
  // ===================================================================
  async createCampaign(dto: CreateEmailCampaignDto, createdBy?: string): Promise<any> {
    const parsedDate = dto.scheduledAt ? new Date(dto.scheduledAt) : new Date(Date.now() + 86400000);
    const scheduledAt = isNaN(parsedDate.getTime()) ? new Date(Date.now() + 86400000) : parsedDate;
    const now = new Date();

    // Xác định trạng thái: Ưu tiên giữ DRAFT nếu người dùng chủ động chọn lưu nháp
    const status =
      dto.status ||
      (dto.sendMode === 'IMMEDIATE' || scheduledAt <= now
        ? EmailCampaignStatus.SCHEDULED
        : EmailCampaignStatus.DRAFT);

    const validCreatedBy =
      createdBy && Types.ObjectId.isValid(createdBy)
        ? new Types.ObjectId(createdBy)
        : undefined;

    const campaign = new this.campaignModel({
      ...dto,
      scheduledAt,
      status,
      createdBy: validCreatedBy,
    });

    const saved = await campaign.save();
    this.logger.log(`✅ Đã tạo chiến dịch email mới: "${saved.title}" — ID: ${saved._id}`);
    return saved.toObject();
  }

  // ===================================================================
  // Cập nhật thông tin chiến dịch email
  // ===================================================================
  async updateCampaign(campaignId: string, dto: Partial<CreateEmailCampaignDto>): Promise<any> {
    const campaignOid = toValidObjectId(campaignId);
    const campaign = await this.campaignModel.findById(campaignOid);
    if (!campaign) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy chiến dịch email với ID: ${campaignId}`,
      });
    }

    if (campaign.status === EmailCampaignStatus.PROCESSING) {
      throw new RpcException({
        statusCode: 409,
        message: 'Không thể chỉnh sửa chiến dịch đang trong tiến trình phát tán email!',
      });
    }

    const updateData: any = { ...dto };
    delete updateData._id;
    delete updateData.id;
    delete updateData.createdAt;
    delete updateData.updatedAt;
    delete updateData.__v;

    if (dto.scheduledAt) {
      const parsedDate = new Date(dto.scheduledAt);
      if (!isNaN(parsedDate.getTime())) {
        updateData.scheduledAt = parsedDate;
      }
    }

    const updated = await this.campaignModel.findByIdAndUpdate(
      campaignOid,
      { $set: updateData },
      { new: true },
    ).lean();

    this.logger.log(`✏️ Đã cập nhật chiến dịch email: "${updated.title}" — ID: ${campaignId}`);
    return updated;
  }

  // ===================================================================
  // Lấy danh sách chiến dịch email (bắt buộc phân trang: mặc định 20, tối đa 100)
  // ===================================================================
  async getAllCampaigns(params?: {
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    data: EmailCampaign[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const rawStatus = params?.status?.trim();
    const filter: Record<string, any> = {};

    if (rawStatus && rawStatus !== 'ALL') {
      const validStatuses = Object.values(EmailCampaignStatus) as string[];
      if (!validStatuses.includes(rawStatus)) {
        throw new RpcException({
          statusCode: 400,
          message: `Trạng thái chiến dịch email "${rawStatus}" không hợp lệ`,
        });
      }
      filter.status = rawStatus;
    }

    const parsedPage = Number(params?.page);
    const parsedLimit = Number(params?.limit);
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.floor(parsedPage) : 1;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit >= 1
        ? Math.min(Math.floor(parsedLimit), 100)
        : 20;
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.campaignModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select('-mainContentHtml') // Bỏ HTML nặng ra khỏi list view
        .lean(),
      this.campaignModel.countDocuments(filter),
    ]);

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: total > 0 ? Math.ceil(total / limit) : 0,
      },
    };
  }

  // ===================================================================
  // Lấy chi tiết 1 chiến dịch theo ID
  // ===================================================================
  async getCampaignById(id: string): Promise<EmailCampaign> {
    const campaignOid = toValidObjectId(id);
    const campaign = await this.campaignModel.findById(campaignOid).lean();
    if (!campaign) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy chiến dịch email với ID: ${id}`,
      });
    }
    return campaign;
  }

  // ===================================================================
  // Lấy thống kê tiến độ gửi của 1 chiến dịch (Real-time)
  // Dùng ObjectId chuẩn để khớp chính xác với dữ liệu trong emaildeliverylogs
  // ===================================================================
  async getCampaignStats(campaignId: string): Promise<any> {
    const campaignOid = toValidObjectId(campaignId);
    const [campaign, sentCount, failedCount, pendingCount, skippedCount] = await Promise.all([
      this.campaignModel.findById(campaignOid).select('title status stats scheduledAt').lean(),
      this.deliveryLogModel.countDocuments({ campaignId: campaignOid, status: DeliveryStatus.SENT }),
      this.deliveryLogModel.countDocuments({ campaignId: campaignOid, status: DeliveryStatus.FAILED }),
      this.deliveryLogModel.countDocuments({ campaignId: campaignOid, status: DeliveryStatus.PENDING }),
      this.deliveryLogModel.countDocuments({ campaignId: campaignOid, status: DeliveryStatus.SKIPPED }),
    ]);

    if (!campaign) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy chiến dịch email với ID: ${campaignId}`,
      });
    }

    return {
      ...campaign,
      realtimeStats: { sentCount, failedCount, pendingCount, skippedCount },
    };
  }

  // ===================================================================
  // HỦY LỊCH GỬI CHIẾN DỊCH (Chuyển sang CANCELLED)
  // ===================================================================
  async cancelCampaign(campaignId: string): Promise<any> {
    const campaignOid = toValidObjectId(campaignId);
    const campaign = await this.campaignModel.findById(campaignOid);
    if (!campaign) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy chiến dịch email với ID: ${campaignId}`,
      });
    }

    if (campaign.status === EmailCampaignStatus.PROCESSING) {
      throw new RpcException({
        statusCode: 409,
        message: 'Không thể hủy chiến dịch đang trong tiến trình gửi email!',
      });
    }

    campaign.status = EmailCampaignStatus.CANCELLED;
    const saved = await campaign.save();

    // Cập nhật các log email chưa gửi (PENDING) theo ObjectId chuẩn để không gửi nhầm
    await this.deliveryLogModel.updateMany(
      { campaignId: campaignOid, status: DeliveryStatus.PENDING },
      { $set: { status: DeliveryStatus.FAILED, lastError: 'Chiến dịch đã bị hủy bởi Quản trị viên' } },
    );

    this.logger.log(`🛑 Đã hủy chiến dịch email: "${saved.title}" — ID: ${saved._id}`);
    return saved.toObject();
  }

  // ===================================================================
  // XÓA VĨNH VIỄN CHIẾN DỊCH & LOG PHÁT TÁN LIÊN QUAN
  // ===================================================================
  async deleteCampaign(campaignId: string): Promise<{ success: boolean; message: string }> {
    const campaignOid = toValidObjectId(campaignId);
    const campaign = await this.campaignModel.findById(campaignOid);
    if (!campaign) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy chiến dịch email với ID: ${campaignId}`,
      });
    }

    if (campaign.status === EmailCampaignStatus.PROCESSING) {
      throw new RpcException({
        statusCode: 409,
        message: 'Không thể xóa chiến dịch đang trong tiến trình phát tán email!',
      });
    }

    // Xóa chiến dịch và toàn bộ nhật ký phát tán liên quan (dùng ObjectId chuẩn)
    await Promise.all([
      this.campaignModel.findByIdAndDelete(campaignOid),
      this.deliveryLogModel.deleteMany({ campaignId: campaignOid }),
    ]);

    this.logger.log(`🗑️ Đã xóa hoàn toàn chiến dịch email "${campaign.title}" (ID: ${campaignId})`);
    return { success: true, message: `Đã xóa thành công chiến dịch "${campaign.title}"` };
  }

  // ===================================================================
  // BƯỚC 1: Chuẩn bị danh sách người nhận — tạo EmailDeliveryLog
  //
  // — Lọc email hợp lệ và ghi nhận SKIPPED kèm lý do cho email sai cú pháp / domain thử
  // — Phân khúc: ALL (Tất cả khách hàng) hoặc VIP (Hội viên Vàng, Bạch Kim, điểm cao)
  // — Dùng upsert $setOnInsert để chống tạo log trùng khi Retry
  // ===================================================================
  async prepareCampaignRecipients(campaign: EmailCampaignDocument): Promise<number> {
    const campaignOid =
      campaign._id instanceof Types.ObjectId
        ? campaign._id
        : new Types.ObjectId(String(campaign._id));

    // Xây dựng query lọc người nhận (giữ cả email sai cú pháp/domain thử để ghi nhận lý do SKIPPED)
    const query: Record<string, any> = {
      // Khách hàng đồng ý nhận tin (mặc định chấp nhận nếu chưa có field để tương thích tài khoản cũ)
      'newsletter.isSubscribed': { $ne: false },
      // Email chưa từng bị Hard Bounce (chưa bị Resend báo hỏng)
      'newsletter.isEmailValid': { $ne: false },
      // Có trường email tồn tại và khác rỗng
      email: {
        $exists: true,
        $ne: '',
      },
      role: 'user', // Chỉ gửi cho khách hàng mua sắm, không gửi cho nhân viên/admin
    };

    // Phân khúc khách hàng mục tiêu
    if (campaign.targetAudience === TargetAudience.VIP) {
      // Khách hàng VIP: Hạng Gold/Platinum hoặc điểm trọn đời >= 1000 hoặc điểm hiện tại >= 500 hoặc gán nhãn VIP
      query['$or'] = [
        { tier: { $in: ['Gold', 'Platinum', 'VIP', 'Vip', 'gold', 'platinum'] } },
        { targetGroup: 'VIP' },
        { accumulatedPoints: { $gte: 1000 } },
        { points: { $gte: 500 } },
      ];
    }

    const users = await this.userModel
      .find(query)
      .select('_id fullName email newsletter tier points accumulatedPoints')
      .lean();

    if (!users.length) {
      this.logger.warn(`⚠️ Chiến dịch "${campaign.title}": Không tìm thấy người nhận hợp lệ trong tệp ${campaign.targetAudience}`);
      return 0;
    }

    // Tạo batch upsert để chống trùng lặp khi Retry; email sai cú pháp/domain thử được lưu SKIPPED kèm lý do
    const bulkOps = users
      .map((user) => {
        const validation = validateRecipientEmail(user.email as string);
        if (!validation.normalized) {
          return null;
        }
        const token =
          (user as any).newsletter?.unsubscribeToken ||
          crypto.randomBytes(16).toString('hex');
        const userOid =
          user._id instanceof Types.ObjectId
            ? user._id
            : new Types.ObjectId(String(user._id));

        return {
          updateOne: {
            filter: {
              campaignId: campaignOid,
              email: validation.normalized,
            },
            update: {
              $setOnInsert: {
                campaignId: campaignOid,
                userId: userOid,
                email: validation.normalized,
                customerName: user.fullName || 'Quý khách',
                unsubscribeToken: token,
                status: validation.valid ? DeliveryStatus.PENDING : DeliveryStatus.SKIPPED,
                attempts: 0,
                ...(validation.valid ? {} : { lastError: validation.reason }),
              },
            },
            upsert: true,
          },
        };
      })
      .filter(Boolean);

    if (bulkOps.length > 0) {
      await this.deliveryLogModel.bulkWrite(bulkOps, { ordered: false });
    }

    // Đếm tổng số thực tế sau upsert theo ObjectId chuẩn
    const [totalCount, skippedCount] = await Promise.all([
      this.deliveryLogModel.countDocuments({ campaignId: campaignOid }),
      this.deliveryLogModel.countDocuments({ campaignId: campaignOid, status: DeliveryStatus.SKIPPED }),
    ]);

    // Cập nhật tổng số người nhận & số lượng bị bỏ qua vào campaign
    await this.campaignModel.findByIdAndUpdate(campaignOid, {
      'stats.totalRecipients': totalCount,
      'stats.skippedCount': skippedCount,
    });

    this.logger.log(
      `📋 Chiến dịch "${campaign.title}": Đã chuẩn bị ${totalCount} người nhận (${skippedCount} bị bỏ qua do email sai/domain thử)`,
    );
    return totalCount;
  }

  /**
   * Tổng kết trạng thái cuối cùng của chiến dịch từ log thực tế trong DB.
   * Quy tắc bất biến: còn bất kỳ email FAILED/PENDING nào thì KHÔNG được đặt COMPLETED.
   */
  private async finalizeCampaignStatus(
    campaign: EmailCampaignDocument,
    campaignOid: Types.ObjectId,
  ): Promise<void> {
    const [sentCount, failedCount, skippedCount] = await Promise.all([
      this.deliveryLogModel.countDocuments({
        campaignId: campaignOid,
        status: DeliveryStatus.SENT,
      }),
      this.deliveryLogModel.countDocuments({
        campaignId: campaignOid,
        status: { $in: [DeliveryStatus.FAILED, DeliveryStatus.PENDING] },
      }),
      this.deliveryLogModel.countDocuments({
        campaignId: campaignOid,
        status: DeliveryStatus.SKIPPED,
      }),
    ]);

    if (!campaign.stats) {
      (campaign as any).stats = { totalRecipients: 0, sentCount: 0, failedCount: 0, skippedCount: 0 };
    }
    campaign.stats.sentCount = sentCount;
    campaign.stats.failedCount = failedCount;
    campaign.stats.skippedCount = skippedCount;
    campaign.stats.totalRecipients = Math.max(
      campaign.stats.totalRecipients || 0,
      sentCount + failedCount + skippedCount,
    );
    campaign.completedAt = new Date();
    // Tuyệt đối không đặt COMPLETED nếu còn bất kỳ email FAILED/PENDING nào
    campaign.status =
      failedCount === 0
        ? EmailCampaignStatus.COMPLETED
        : EmailCampaignStatus.PARTIAL_FAILED;

    await campaign.save();

    this.logger.log(
      `🏁 Chiến dịch "${campaign.title}" hoàn tất: ${sentCount} SENT / ${failedCount} FAILED / ${skippedCount} SKIPPED — Status: ${campaign.status}`,
    );
  }

  /**
   * Fallback gửi lẻ từng email trong lô khi Resend Batch API trả lỗi VALIDATION
   * (chắc chắn lô chưa được nhận). Giãn tốc độ theo SINGLE_SEND_DELAY_MS (< 2 req/s),
   * gắn idempotencyKey từng email và chờ/thử lại khi dính 429.
   */
  private async sendBatchIndividually(
    campaignOid: Types.ObjectId,
    batch: any[],
    emailPayloads: any[],
  ): Promise<void> {
    for (let j = 0; j < batch.length; j++) {
      // Giãn tốc độ giữa các lần gửi lẻ để tuân thủ giới hạn tốc độ mặc định của Resend
      if (j > 0) {
        await this.delay(SINGLE_SEND_DELAY_MS);
      }

      const log = batch[j];
      const payload = emailPayloads[j];
      const idempotencyKey = buildSingleEmailIdempotencyKey(campaignOid, log._id);

      let settled = false;
      let rateLimitRetries = 0;

      while (!settled) {
        try {
          const { data, error } = await this.resend.emails.send(payload as any, {
            idempotencyKey,
          });
          if (error) {
            throw error;
          }

          await this.deliveryLogModel.updateOne(
            { _id: log._id },
            {
              $set: {
                status: DeliveryStatus.SENT,
                resendMessageId: (data as any)?.id || null,
                sentAt: new Date(),
                lastError: null,
              },
              $inc: { attempts: 1 },
            },
          );
          settled = true;
        } catch (singleErr: any) {
          const classified = classifyResendError(singleErr);

          // Nếu dính 429 và còn lượt thử lại -> chờ rồi retry đúng email này với cùng idempotencyKey
          if (classified.category === 'rate_limit' && rateLimitRetries < RATE_LIMIT_MAX_RETRIES) {
            rateLimitRetries++;
            const waitMs = RATE_LIMIT_RETRY_DELAY_MS * rateLimitRetries;
            this.logger.warn(
              `⏳ [Email Fallback] Gặp 429 cho ${log.email}, chờ ${waitMs}ms rồi thử lại (${rateLimitRetries}/${RATE_LIMIT_MAX_RETRIES})`,
            );
            await this.delay(waitMs);
            continue;
          }

          const isPermanent = classified.category === 'validation';
          this.logger.warn(
            `⚠️ [Email Fallback] ${isPermanent ? 'SKIPPED' : 'FAILED'} ${log.email}: ${classified.message}`,
          );
          await this.deliveryLogModel.updateOne(
            { _id: log._id },
            {
              $set: {
                status: isPermanent ? DeliveryStatus.SKIPPED : DeliveryStatus.FAILED,
                lastError: isPermanent ? `Bỏ qua: ${classified.message}` : classified.message,
              },
              $inc: { attempts: 1 },
            },
          );
          settled = true;
        }
      }
    }
  }

  // ===================================================================
  // BƯỚC 2: Thực thi gửi email theo lô (Batch Execution)
  //
  // — Khóa chiến dịch bằng Atomic Update để chống Race Condition
  // — Lọc bỏ email sai cú pháp & domain thử trước khi chia lô (đánh SKIPPED kèm lý do)
  // — Chỉ gửi các email hợp lệ PENDING hoặc FAILED < 3 lần (cho phép Retry)
  // — Cô lập lỗi từng email khi lô lỗi để không làm hỏng cả lô
  // ===================================================================
  async executeCampaignSend(campaignId: string): Promise<void> {
    const campaignOid = toValidObjectId(campaignId);

    // Khóa chiến dịch bằng Atomic findOneAndUpdate — chống 2 worker chạy trùng
    const campaign = await this.campaignModel.findOneAndUpdate(
      {
        _id: campaignOid,
        status: { $in: [EmailCampaignStatus.SCHEDULED, EmailCampaignStatus.PARTIAL_FAILED] },
      },
      { $set: { status: EmailCampaignStatus.PROCESSING, startedAt: new Date() } },
      { new: true },
    );

    if (!campaign) {
      // Đã có tiến trình khác xử lý hoặc trạng thái không hợp lệ — tự dừng
      this.logger.debug(`[Cron] Bỏ qua chiến dịch ${campaignId} — đã xử lý hoặc không hợp lệ`);
      return;
    }

    this.logger.log(`🚀 Bắt đầu gửi chiến dịch: "${campaign.title}" (${campaignId})`);

    // Kiểm tra cấu hình Resend API Key:
    // Tuyệt đối không tự động kích hoạt Sandbox ngầm nếu thiếu RESEND_API_KEY.
    // Chỉ cho phép chạy chế độ Sandbox khi được cấu hình tường minh trong môi trường test: RESEND_SANDBOX_MODE === 'true'
    const isExplicitSandbox = process.env.RESEND_SANDBOX_MODE === 'true';
    if (!this.resend && !isExplicitSandbox) {
      const configErrMsg = 'Chưa cấu hình RESEND_API_KEY trên máy chủ. Không thể phát tán chiến dịch email thực tế đến khách hàng.';
      this.logger.error(`❌ [Email Marketing] ${configErrMsg}`);
      campaign.status = EmailCampaignStatus.PARTIAL_FAILED;
      await campaign.save();

      // Đánh dấu các log chưa gửi thành FAILED kèm thông báo lỗi cấu hình để người vận hành kiểm tra và cho phép gửi lại (Retry)
      await this.deliveryLogModel.updateMany(
        { campaignId: campaignOid, status: { $in: [DeliveryStatus.PENDING, DeliveryStatus.FAILED] } },
        { $set: { status: DeliveryStatus.FAILED, lastError: configErrMsg } },
      );

      throw new Error(configErrMsg);
    }

    // Bước 1: Chuẩn bị danh sách người nhận (upsert — safe for retry)
    await this.prepareCampaignRecipients(campaign);

    // Chỉ lấy email chưa gửi (PENDING) hoặc lỗi chưa quá số lần thử (FAILED < 3)
    const pendingLogs = await this.deliveryLogModel
      .find({
        campaignId: campaignOid,
        status: { $in: [DeliveryStatus.PENDING, DeliveryStatus.FAILED] },
        attempts: { $lt: MAX_RETRY_ATTEMPTS },
      })
      .lean();

    // Lọc email sai cú pháp & domain thử (xử lý cả log cũ từng lọt vào DB) trước khi chia lô
    const validLogs: any[] = [];
    const invalidLogOps: any[] = [];

    for (const log of pendingLogs) {
      const validation = validateRecipientEmail(log.email);
      if (!validation.valid) {
        invalidLogOps.push({
          updateOne: {
            filter: { _id: log._id },
            update: {
              $set: {
                status: DeliveryStatus.SKIPPED,
                lastError: validation.reason,
              },
            },
          },
        });
      } else {
        validLogs.push(log);
      }
    }

    if (invalidLogOps.length > 0) {
      await this.deliveryLogModel.bulkWrite(invalidLogOps, { ordered: false });
      this.logger.warn(
        `⚠️ Chiến dịch "${campaign.title}": Đã bỏ qua ${invalidLogOps.length} email sai cú pháp / domain thử trước khi chia lô`,
      );
    }

    if (!validLogs.length) {
      // Không còn email hợp lệ nào để gửi: BẮT BUỘC đếm lại FAILED thật trong DB trước khi đặt trạng thái
      this.logger.log(`ℹ️ Chiến dịch "${campaign.title}": Không còn email hợp lệ cần gửi, đang tổng kết trạng thái từ DB`);
      await this.finalizeCampaignStatus(campaign, campaignOid);
      return;
    }

    const batchSize = resolveEmailBatchSize();
    const batches = chunkArray(validLogs, batchSize);
    this.logger.log(
      `📦 Chia thành ${batches.length} lô (${batchSize} email/lô) — Tổng hợp lệ: ${validLogs.length} email`,
    );

    // ---------------------------------------------------------------
    // Vòng lặp gửi từng lô 100 email
    // ---------------------------------------------------------------
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      this.logger.log(`📤 Đang gửi lô ${i + 1}/${batches.length} (${batch.length} email)...`);

      // Xây dựng payload email riêng biệt cho từng người nhận (cá nhân hóa)
      const emailPayloads = batch.map((log) => {
        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
        const unsubscribeUrl = `${frontendUrl}/unsubscribe?token=${log.unsubscribeToken}&email=${encodeURIComponent(log.email)}`;

        const htmlContent = buildPromotionEmailHtml({
          customerName: log.customerName,
          preheader: campaign.preheader || campaign.discountSummary,
          bannerUrl: campaign.bannerUrl,
          greetingText: campaign.greetingText,
          mainContentHtml: campaign.mainContentHtml,
          voucherCode: campaign.voucherCode,
          discountSummary: campaign.discountSummary,
          promotionEndDate: campaign.promotionEndDate,
          featuredProducts: campaign.featuredProducts as any[],
          ctaButtonText: campaign.ctaButtonText,
          ctaButtonUrl: campaign.ctaButtonUrl,
          subject: campaign.subject,
          termsAndConditions: (campaign as any).termsAndConditions,
          unsubscribeUrl,
        });

        return {
          from:
            process.env.RESEND_FROM_EMAIL ||
            'ABC Pharmacy <no-reply@abcpharmacy.store>',
          to: [log.email],
          subject: campaign.subject,
          html: htmlContent,
          headers: {
            // Header chuẩn RFC 2369 — giúp Gmail không đánh dấu Spam
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        };
      });

      const batchIdempotencyKey = buildBatchIdempotencyKey(campaignOid, batch);
      let batchDone = false;
      let batchRateLimitRetries = 0;

      while (!batchDone) {
        try {
          // Chỉ kích hoạt chế độ Sandbox khi được cấu hình tường minh bằng biến môi trường trong test/demo
          const isSandbox = isExplicitSandbox;

          if (isSandbox) {
            // Chế độ Sandbox: Mô phỏng gửi email trong môi trường test được cấu hình rõ ràng
            this.logger.debug(`[Sandbox] Mô phỏng gửi ${batch.length} email trong môi trường test`);
            const mockOps = batch.map((log) => ({
              updateOne: {
                filter: { _id: log._id },
                update: {
                  $set: {
                    status: DeliveryStatus.SENT,
                    resendMessageId: `sandbox-${Date.now()}-${log._id}`,
                    sentAt: new Date(),
                    lastError: null,
                  },
                  $inc: { attempts: 1 },
                },
              },
            }));
            await this.deliveryLogModel.bulkWrite(mockOps);
          } else {
            if (!this.resend) {
              throw new Error('Chưa cấu hình RESEND_API_KEY. Không thể gửi email.');
            }
            // Production: Gọi Resend Batch API kèm Idempotency-Key ổn định theo lô
            const { data, error } = await this.resend.batch.send(emailPayloads as any, {
              idempotencyKey: batchIdempotencyKey,
            });

            if (error) {
              // Giữ nguyên object lỗi (name, statusCode, message) để phân loại chính xác
              throw error;
            }

            // Cập nhật trạng thái SENT + resendMessageId cho từng email trong lô
            const responseItems = (data as any)?.data || [];
            const successOps = batch.map((log, idx) => ({
              updateOne: {
                filter: { _id: log._id },
                update: {
                  $set: {
                    status: DeliveryStatus.SENT,
                    resendMessageId: responseItems[idx]?.id || null,
                    sentAt: new Date(),
                    lastError: null,
                  },
                  $inc: { attempts: 1 },
                },
              },
            }));
            await this.deliveryLogModel.bulkWrite(successOps);
          }

          this.logger.log(`✅ Lô ${i + 1}: Gửi thành công ${batch.length} email`);
          batchDone = true;
        } catch (err: any) {
          const classified = classifyResendError(err);

          // 1. Lỗi 429 (Rate Limit): chờ rồi thử lại đúng lô đó với CÙNG idempotencyKey
          if (
            !isExplicitSandbox &&
            classified.category === 'rate_limit' &&
            batchRateLimitRetries < RATE_LIMIT_MAX_RETRIES
          ) {
            batchRateLimitRetries++;
            const waitMs = RATE_LIMIT_RETRY_DELAY_MS * batchRateLimitRetries;
            this.logger.warn(
              `⏳ Lô ${i + 1}: Resend trả 429 (${classified.message}) — chờ ${waitMs}ms rồi thử lại (${batchRateLimitRetries}/${RATE_LIMIT_MAX_RETRIES})`,
            );
            await this.delay(waitMs);
            continue;
          }

          this.logger.error(`❌ Lô ${i + 1}: Lỗi gửi (${classified.category}) — ${classified.message}`);

          // 2. CHỈ fallback gửi lẻ khi Resend trả lỗi validation (chắc chắn lô CHƯA được nhận)
          const canFallbackPerEmail =
            !isExplicitSandbox &&
            this.resend &&
            typeof this.resend.emails?.send === 'function' &&
            classified.category === 'validation';

          if (canFallbackPerEmail) {
            this.logger.warn(
              `🔁 Lô ${i + 1}: Lỗi validation — chuyển sang gửi lẻ giãn tốc độ (${SINGLE_SEND_DELAY_MS}ms/email) để cô lập email lỗi`,
            );
            await this.sendBatchIndividually(campaignOid, batch, emailPayloads);
          } else {
            // Timeout / mất mạng / 5xx / 429 hết lượt / auth-quota: KHÔNG gửi lẻ ngay để chống gửi trùng
            await this.deliveryLogModel.updateMany(
              { _id: { $in: batch.map((item) => item._id) } },
              {
                $set: { status: DeliveryStatus.FAILED, lastError: classified.message },
                $inc: { attempts: 1 },
              },
            );
          }
          batchDone = true;
        }
      }

      // Nghỉ 1 giây trước lô tiếp theo để tránh Rate Limit Resend
      if (i < batches.length - 1) {
        await this.delay(BATCH_DELAY_MS);
      }
    }

    // Tổng kết — Cập nhật trạng thái cuối cùng từ dữ liệu log thực tế
    await this.finalizeCampaignStatus(campaign, campaignOid);
  }

  // ===================================================================
  // Gửi email thử nghiệm (Test Mail) — Cho phép Admin preview bố cục
  // Luôn gửi thực sự (không bị ảnh hưởng bởi SANDBOX_MODE)
  // ===================================================================
  async sendTestEmail(campaignId: string, testEmail: string): Promise<{ success: boolean; messageId?: string }> {
    const campaignOid = toValidObjectId(campaignId);
    const campaign = await this.campaignModel.findById(campaignOid).lean();

    if (!campaign) {
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy chiến dịch email với ID: ${campaignId}`,
      });
    }

    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    const unsubscribeUrl = `${frontendUrl}/unsubscribe?token=test-token&email=${encodeURIComponent(testEmail)}`;

    const htmlContent = buildPromotionEmailHtml({
      customerName: '[TÊN KHÁCH HÀNG MẪU]',
      preheader: campaign.preheader || campaign.discountSummary,
      bannerUrl: campaign.bannerUrl,
      greetingText: campaign.greetingText,
      mainContentHtml: campaign.mainContentHtml,
      voucherCode: campaign.voucherCode,
      discountSummary: campaign.discountSummary,
      promotionEndDate: campaign.promotionEndDate,
      featuredProducts: campaign.featuredProducts as any[],
      ctaButtonText: campaign.ctaButtonText,
      ctaButtonUrl: campaign.ctaButtonUrl,
      subject: campaign.subject,
      termsAndConditions: (campaign as any).termsAndConditions,
      unsubscribeUrl,
    });

    const isExplicitSandbox = process.env.RESEND_SANDBOX_MODE === 'true';
    if (isExplicitSandbox) {
      this.logger.log(`🧪 [Sandbox] Mô phỏng gửi test email thành công tới ${testEmail}`);
      return { success: true, messageId: `sandbox-test-${Date.now()}` };
    }

    if (!this.resend) {
      throw new RpcException({
        statusCode: 503,
        message: 'Chưa cấu hình RESEND_API_KEY trên máy chủ. Vui lòng cấu hình khóa API trong biến môi trường để gửi test email.',
      });
    }

    try {
      const { data, error } = await this.resend.emails.send({
        from:
          process.env.RESEND_FROM_EMAIL || 'ABC Pharmacy <no-reply@abcpharmacy.store>',
        to: [testEmail],
        subject: `[TEST] ${campaign.subject}`,
        html: htmlContent,
      } as any);

      if (error) {
        this.logger.error(`❌ Gửi test email thất bại: ${error.message}`);
        throw new RpcException({
          statusCode: isPermanentRecipientError(error.message) ? 400 : 502,
          message: `Lỗi Resend Email: ${error.message}`,
        });
      }

      this.logger.log(`📧 Test email gửi thành công tới ${testEmail} — ID: ${(data as any)?.id}`);
      return { success: true, messageId: (data as any)?.id };
    } catch (err: any) {
      if (err instanceof RpcException) throw err;
      this.logger.error(`❌ Lỗi gửi test email: ${err.message}`);
      throw new RpcException({
        statusCode: 502,
        message: `Lỗi Resend Email: ${err.message}`,
      });
    }
  }

  // ===================================================================
  // Xử lý hủy đăng ký nhận email (Unsubscribe) qua token bảo mật
  // Đặt newsletter.isSubscribed = false để loại khỏi mọi chiến dịch sau
  // ===================================================================
  async unsubscribeNewsletter(token: string, email: string): Promise<{ success: boolean; message: string }> {
    const user = await this.userModel.findOne({
      email: email.toLowerCase(),
      'newsletter.unsubscribeToken': token,
    });

    if (!user) {
      return { success: false, message: 'Token hủy đăng ký không hợp lệ hoặc đã hết hạn.' };
    }

    if (!(user as any).newsletter?.isSubscribed) {
      return { success: true, message: 'Bạn đã hủy đăng ký từ trước. Cảm ơn!' };
    }

    await this.userModel.findByIdAndUpdate(user._id, {
      $set: {
        'newsletter.isSubscribed': false,
        'newsletter.unsubscribedAt': new Date(),
      },
    });

    this.logger.log(`✅ Đã hủy đăng ký email marketing cho: ${email}`);
    return { success: true, message: 'Đã hủy đăng ký nhận email khuyến mãi thành công!' };
  }

  // ===================================================================
  // Xử lý Webhook Resend — Cập nhật trạng thái Hard Bounce
  // Khi email bounce → đặt newsletter.isEmailValid = false để loại khỏi
  // mọi chiến dịch sau, bảo vệ Domain Reputation
  // ===================================================================
  async handleResendWebhook(event: any): Promise<void> {
    const { type, data } = event;

    if (type === 'email.bounced') {
      const bouncedEmail = data?.email_to;
      if (bouncedEmail) {
        await this.userModel.findOneAndUpdate(
          { email: bouncedEmail.toLowerCase() },
          { $set: { 'newsletter.isEmailValid': false } },
        );
        this.logger.warn(`⚠️ Hard Bounce: Đã vô hiệu hóa email ${bouncedEmail}`);
      }
    }

    if (type === 'email.delivered') {
      // Cập nhật trạng thái delivered trong DeliveryLog (nếu cần trace)
      const deliveredEmail = data?.email_to;
      const messageId = data?.email_id;
      if (messageId) {
        await this.deliveryLogModel.findOneAndUpdate(
          { resendMessageId: messageId },
          { $set: { status: DeliveryStatus.SENT } },
        );
      }
      this.logger.debug(`📬 Delivered: ${deliveredEmail}`);
    }
  }
}
