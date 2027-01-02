import {
  Controller,
  Post,
  Get,
  Inject,
  Query,
  Body,
  Req,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { sendKafkaMessage } from '../../utils/kafka/kafka.helper';

/**
 * Controller công khai (Không cần xác thực JWT) cho 2 endpoint:
 * 1. Hủy đăng ký nhận email marketing (Unsubscribe 1-click từ link trong email)
 * 2. Nhận Webhook sự kiện từ Resend (bounced, delivered, complained)
 */
@ApiTags('📧 Email Newsletter (Public)')
@Controller('api/public/newsletter')
export class EmailNewsletterController {
  // Lưu tạm các svix-id đã xử lý trong cửa sổ 10 phút để chống phát lại (Idempotency)
  private readonly processedSvixIds = new Map<string, number>();
  private static readonly SVIX_DEDUP_TTL_MS = 10 * 60 * 1000;
  private static readonly SVIX_DEDUP_MAX_SIZE = 2000;

  constructor(
    @Inject('USER_SERVICE') private readonly userClient: ClientKafka,
  ) {}

  /**
   * Endpoint hủy đăng ký nhận email marketing (Unsubscribe)
   * Khách hàng bấm link trong footer email → trỏ tới endpoint này
   * Link mẫu: /api/public/newsletter/unsubscribe?token=xxx&email=user@example.com
   */
  @Get('unsubscribe')
  @ApiOperation({
    summary: 'Hủy đăng ký nhận email marketing (1-click từ link trong email)',
  })
  async unsubscribe(
    @Query('token') token: string,
    @Query('email') email: string,
  ) {
    if (!token || !email) {
      return {
        success: false,
        message: 'Link hủy đăng ký không hợp lệ. Vui lòng thử lại.',
      };
    }

    let decodedEmail: string;
    try {
      decodedEmail = decodeURIComponent(email);
    } catch {
      return {
        success: false,
        message: 'Link hủy đăng ký không hợp lệ. Vui lòng thử lại.',
      };
    }

    return await sendKafkaMessage(this.userClient, 'email.newsletter.unsubscribe', {
      token,
      email: decodedEmail,
    });
  }

  /**
   * Endpoint nhận Webhook từ Resend
   * Xử lý các sự kiện: email.bounced (Hard Bounce → vô hiệu hóa email),
   *                     email.delivered, email.complained
   * Cần đăng ký URL này trong Dashboard của Resend
   */
  @Post('webhook/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Webhook Resend nhận sự kiện email (bounced/delivered/complained)',
  })
  async resendWebhook(@Body() event: any, @Req() req?: any) {
    // Nguyên tắc Fail-Closed ở MỌI môi trường: thiếu secret là từ chối 503 ngay lập tức
    const webhookSecret = (process.env.RESEND_WEBHOOK_SECRET || process.env.SVIX_SECRET || '').trim();
    if (!webhookSecret) {
      throw new ServiceUnavailableException('Webhook secret not configured');
    }

    const svixId = String(req?.headers?.['svix-id'] || '').trim();
    const svixTimestamp = String(req?.headers?.['svix-timestamp'] || '').trim();
    const svixSignature = String(req?.headers?.['svix-signature'] || '').trim();
    if (!svixId || !svixTimestamp || !svixSignature) {
      throw new UnauthorizedException('Missing webhook signature headers');
    }
    // Chống replay attack: từ chối webhook có timestamp lệch quá 5 phút
    const tsNum = Number(svixTimestamp);
    if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) {
      throw new UnauthorizedException('Expired or invalid webhook timestamp');
    }
    // Nguyên tắc Fail-Closed ở MỌI môi trường: bắt buộc rawBody (không fallback JSON.stringify) và secret >= 16 bytes
    if (typeof req?.rawBody !== 'string' && !Buffer.isBuffer(req?.rawBody)) {
      throw new UnauthorizedException('Missing raw webhook body for signature verification');
    }
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : req.rawBody;
    const secretBase64 = webhookSecret.startsWith('whsec_') ? webhookSecret.slice(6) : webhookSecret;
    const secretBytes = Buffer.from(secretBase64, 'base64');
    if (secretBytes.length < 16) {
      throw new ServiceUnavailableException('Invalid webhook secret configuration');
    }
    const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
    const expected = createHmac('sha256', secretBytes).update(signedContent).digest('base64');
    const expectedBuf = Buffer.from(expected, 'utf8');
    // Chỉ chấp nhận chữ ký đúng định dạng chuẩn Svix "v1,<base64>"
    const signatures = svixSignature
      .split(' ')
      .filter((part) => part.startsWith('v1,'))
      .map((part) => part.slice(3))
      .filter(Boolean);
    const isValid = signatures.some((sig) => {
      const sigBuf = Buffer.from(sig, 'utf8');
      return sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf);
    });
    if (!isValid) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    // Dọn dẹp các svix-id đã hết hạn và chống xử lý trùng (Idempotency)
    const now = Date.now();
    for (const [id, expiresAt] of this.processedSvixIds.entries()) {
      if (now > expiresAt) {
        this.processedSvixIds.delete(id);
      }
    }
    if (this.processedSvixIds.has(svixId)) {
      return { received: true, duplicate: true };
    }
    while (this.processedSvixIds.size >= EmailNewsletterController.SVIX_DEDUP_MAX_SIZE) {
      const oldestKey = this.processedSvixIds.keys().next().value;
      if (!oldestKey) break;
      this.processedSvixIds.delete(oldestKey);
    }
    this.processedSvixIds.set(svixId, now + EmailNewsletterController.SVIX_DEDUP_TTL_MS);

    // Emit bất đồng bộ — không cần chờ kết quả
    this.userClient.emit('email.resend.webhook', event);
    return { received: true };
  }
}
