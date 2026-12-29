import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  OnModuleInit,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../../utils/kafka/kafka.helper';
import { AppWebsocketGateway } from '../../modules/websocket/websocket.gateway';
import {
  pickWhitelistedRfqQuotation,
  SubmitRfqQuoteDto,
} from '../../dto/warehouse/submit-rfq-quote.dto';

const PORTAL_TOKEN_REGEX = /^[0-9a-fA-F]{32,128}$/;

@ApiTags('🌐 Public RFQ Supplier Portal (Magic Link)')
@Controller(['api/rfq-portal', 'api/rfqs/portal', 'api/rfq/portal'])
export class RfqPortalController implements OnModuleInit {
  // Giới hạn tần suất truy cập portal công khai chống dò token & spam nộp báo giá
  private readonly rateLimits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly websocketGateway: AppWebsocketGateway,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.rfq.get_by_token',
      'inventory.rfq.submit_by_token',
    ]);
  }

  private assertValidToken(token: string) {
    const trimmed = String(token || '').trim();
    if (!PORTAL_TOKEN_REGEX.test(trimmed)) {
      throw new BadRequestException('Token liên kết báo giá không hợp lệ');
    }
    return trimmed;
  }

  private enforceRateLimit(key: string, maxRequests: number, windowMs = 60_000) {
    const now = Date.now();
    if (this.rateLimits.size > 500) {
      for (const [k, v] of this.rateLimits.entries()) {
        if (now > v.resetAt) this.rateLimits.delete(k);
      }
      while (this.rateLimits.size > 2000) {
        const oldestKey = this.rateLimits.keys().next().value;
        if (!oldestKey) break;
        this.rateLimits.delete(oldestKey);
      }
    }
    const entry = this.rateLimits.get(key);
    if (!entry || now > entry.resetAt) {
      this.rateLimits.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (entry.count >= maxRequests) {
      throw new HttpException(
        'Quá nhiều yêu cầu tới cổng báo giá. Vui lòng thử lại sau ít phút.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    entry.count += 1;
  }

  private getClientIp(req?: any): string {
    return String(req?.ip || req?.socket?.remoteAddress || 'unknown');
  }

  @Get(':token')
  @ApiOperation({ summary: 'Lấy thông tin RFQ dành cho NCC qua Token định danh (Không cần đăng nhập)' })
  async getRfqByToken(@Param('token') token: string, @Req() req?: any) {
    const ip = this.getClientIp(req);
    this.enforceRateLimit(`rfq-get:${ip}`, 20);
    const validToken = this.assertValidToken(token);
    return await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.get_by_token', {
      token: validToken,
    });
  }

  @Post(':token/quote')
  @ApiOperation({ summary: 'NCC nộp bảng báo giá trực tiếp qua Token định danh' })
  async submitQuoteByToken(
    @Param('token') token: string,
    @Body() body: SubmitRfqQuoteDto,
    @Req() req?: any,
  ) {
    const ip = this.getClientIp(req);
    this.enforceRateLimit(`rfq-submit:${ip}`, 5);
    const validToken = this.assertValidToken(token);

    // Chỉ chuyển các trường đã whitelist sang Kafka; cấm tuyệt đối client tự truyền submittedViaToken/supplierId
    const sanitized = pickWhitelistedRfqQuotation(body);
    delete (sanitized as any).supplierId;
    delete (sanitized as any).supplierName;

    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.rfq.submit_by_token', {
      token: validToken,
      quotation: sanitized,
    });

    // Chỉ phát sự kiện nội bộ tới room admin và warehouse, tuyệt đối KHÔNG phát kèm magic-link token
    try {
      const server = this.websocketGateway?.server;
      if (typeof server?.to === 'function') {
        const payload = { source: 'portal', timestamp: new Date() };
        server.to('admin').emit('rfq_quote_submitted', payload);
        server.to('warehouse').emit('rfq_quote_submitted', payload);
      }
    } catch (err) {
      // Ignored if socket fails
    }

    return res;
  }
}
