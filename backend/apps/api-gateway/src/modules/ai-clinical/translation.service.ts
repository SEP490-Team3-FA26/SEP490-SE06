import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'crypto';
import { TranslationSession } from './schemas/translation-session.schema';
import { TranslationMessage } from './schemas/translation-message.schema';
import {
  ALLOWED_CUSTOMER_LANGUAGES,
  CreateTranslationSessionDto,
  TranslateTextDto,
} from './dto/translation.dto';
import { AppWebsocketGateway } from '../websocket/websocket.gateway';

export interface AuthUserContext {
  sub?: string;
  id?: string;
  _id?: string;
  role?: string;
  branchId?: string;
  fullName?: string;
  name?: string;
  email?: string;
}

// Chỉ hỗ trợ giao tiếp hai chiều Tiếng Anh ↔ Tiếng Việt
const SUPPORTED_LANGUAGE_LIST = [
  { code: 'vi', name: 'Tiếng Việt', native_name: 'Tiếng Việt', bcp47: 'vi-VN' },
  { code: 'en', name: 'Tiếng Anh', native_name: 'English', bcp47: 'en-US' },
];

const RATE_LIMIT_MAX_REQUESTS = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_PRUNE_THRESHOLD = 200;

@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);
  // Bộ đếm rate limit chống spam đốt quota AI (tối đa 30 lượt/phút/user)
  private readonly rateLimits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    @InjectModel(TranslationSession.name)
    private readonly sessionModel: Model<TranslationSession>,
    @InjectModel(TranslationMessage.name)
    private readonly messageModel: Model<TranslationMessage>,
    @Optional() private readonly wsGateway?: AppWebsocketGateway,
  ) {}

  getSupportedLanguages() {
    return {
      success: true,
      languages: SUPPORTED_LANGUAGE_LIST,
    };
  }

  private getAiServiceHost(): string {
    const configured = process.env.AI_SERVICE_URL;
    const isDocker = Boolean(
      process.env.KAFKA_BROKERS?.includes('kafka:') ||
        process.env.REDIS_HOST === 'redis',
    );
    if (isDocker) {
      if (
        configured &&
        !configured.includes('localhost') &&
        !configured.includes('127.0.0.1')
      ) {
        return configured;
      }
      return 'http://ai-service:8000';
    }
    return configured || 'http://localhost:8000';
  }

  /**
   * Nguyên tắc Fail-Closed: Bắt buộc phải cấu hình INTERNAL_SERVICE_TOKEN.
   * Tuyệt đối không fallback sang JWT_SECRET hay bỏ qua xác thực.
   */
  private getInternalHeaders(includeJson = true, user?: AuthUserContext): Record<string, string> {
    const token = process.env.INTERNAL_SERVICE_TOKEN?.trim();
    if (!token) {
      throw new ServiceUnavailableException(
        'Dịch vụ phiên dịch AI chưa được cấu hình INTERNAL_SERVICE_TOKEN',
      );
    }
    const headers: Record<string, string> = {
      'X-Internal-Token': token,
    };
    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }
    if (user) {
      const uid = user.sub || user.id || user._id;
      const uname = user.fullName || user.name || user.email || uid;
      if (uid) headers['x-user-id'] = String(uid);
      if (uname) headers['x-user-name'] = encodeURIComponent(String(uname));
      if (user.role) headers['x-user-role'] = String(user.role);
      if (user.branchId) headers['x-branch-id'] = String(user.branchId);
    }
    return headers;
  }

  private enforceRateLimit(userId: string) {
    const now = Date.now();
    // Dọn các bản ghi hết hạn khi bộ nhớ Map vượt ngưỡng 200 phần tử để tránh rò rỉ bộ nhớ
    if (this.rateLimits.size > RATE_LIMIT_PRUNE_THRESHOLD) {
      for (const [key, value] of this.rateLimits.entries()) {
        if (now > value.resetAt) {
          this.rateLimits.delete(key);
        }
      }
    }
    const entry = this.rateLimits.get(userId);
    if (!entry || now > entry.resetAt) {
      this.rateLimits.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return;
    }
    if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
      throw new HttpException(
        'Bạn đã gửi quá nhiều yêu cầu phiên dịch trong 1 phút. Vui lòng thử lại sau giây lát.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    entry.count += 1;
  }

  private resolveUserId(user: AuthUserContext): string {
    return String(user?.sub || user?.id || user?._id || '');
  }

  private resolveBranchId(user: AuthUserContext): string {
    return String(user?.branchId || 'BR-001');
  }

  private assertSessionOwnership(session: any, user: AuthUserContext) {
    const role = String(user?.role || '').toLowerCase();
    // Quản trị viên được phép tra cứu xuyên chi nhánh; dược sĩ bắt buộc đúng branchId từ JWT
    if (role === 'admin') {
      return;
    }
    const userBranch = this.resolveBranchId(user);
    if (session.branchId !== userBranch) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập phiên dịch của chi nhánh khác',
      );
    }
  }

  private emitRealtime(branchId: string, pharmacistId: string, event: string, payload: any) {
    const server = this.wsGateway?.server;
    if (!server) return;
    try {
      server.to(`branch-${branchId}`).emit(event, payload);
      if (pharmacistId) {
        server.to(`user-${pharmacistId}`).emit(event, payload);
      }
    } catch (err: any) {
      this.logger.warn(`Không thể phát Socket.IO event ${event}: ${err.message}`);
    }
  }

  async createSession(dto: CreateTranslationSessionDto, user: AuthUserContext) {
    const pharmacistId = this.resolveUserId(user);
    const branchId = this.resolveBranchId(user);
    const sessionId = `TR-${Date.now()}-${randomUUID().substring(0, 6).toUpperCase()}`;

    const session = new this.sessionModel({
      sessionId,
      branchId,
      pharmacistId,
      pharmacistName: user?.fullName || user?.name || user?.email || 'Dược sĩ',
      customerLanguage: dto.customerLanguage || 'en',
      pharmacistLanguage: 'vi',
      status: 'ACTIVE',
      messageCount: 0,
      hasRedFlags: false,
      needsRxWarning: false,
      detectedAllergies: [],
      symptomSummaryVi: '',
      note: dto.note?.trim() || '',
    });

    await session.save();
    return {
      success: true,
      data: session.toObject(),
    };
  }

  async listSessions(
    query: { status?: string; search?: string; page?: number; limit?: number },
    user: AuthUserContext,
  ) {
    const filter: Record<string, any> = {};
    const role = String(user?.role || '').toLowerCase();
    if (role !== 'admin') {
      filter.branchId = this.resolveBranchId(user);
    }
    if (query.status && query.status !== 'ALL') {
      filter.status = query.status;
    }
    if (query.search) {
      // Escape ký tự đặc biệt regex để chống NoSQL injection / ReDoS
      const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { sessionId: { $regex: escaped, $options: 'i' } },
        { symptomSummaryVi: { $regex: escaped, $options: 'i' } },
        { note: { $regex: escaped, $options: 'i' } },
      ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      this.sessionModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.sessionModel.countDocuments(filter).exec(),
    ]);

    return {
      success: true,
      data: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getSessionById(sessionId: string, user: AuthUserContext) {
    const session = await this.sessionModel.findOne({ sessionId }).lean().exec();
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);
    return { success: true, data: session };
  }

  async getSessionMessages(
    sessionId: string,
    query: { page?: number; limit?: number },
    user: AuthUserContext,
  ) {
    const session = await this.sessionModel.findOne({ sessionId }).lean().exec();
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      this.messageModel
        .find({ sessionId })
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.messageModel.countDocuments({ sessionId }).exec(),
    ]);

    return {
      success: true,
      data: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async updateSessionLanguage(sessionId: string, customerLanguage: string, user: AuthUserContext) {
    if (!ALLOWED_CUSTOMER_LANGUAGES.includes(customerLanguage as any)) {
      throw new BadRequestException(`Ngôn ngữ không được hỗ trợ: ${customerLanguage}`);
    }
    const session = await this.sessionModel.findOne({ sessionId });
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);
    session.customerLanguage = customerLanguage;
    await session.save();
    return { success: true, data: session.toObject() };
  }

  private async persistMessageAndBroadcast(
    session: TranslationSession,
    speakerRole: 'customer' | 'pharmacist',
    aiData: any,
  ) {
    const redFlags: string[] = Array.isArray(aiData.red_flags) ? aiData.red_flags : [];
    const allergies: string[] = Array.isArray(aiData.detected_allergies)
      ? aiData.detected_allergies
      : [];

    const message = new this.messageModel({
      sessionId: session.sessionId,
      branchId: session.branchId,
      speakerRole,
      sourceLang: aiData.source_lang || 'auto',
      targetLang: aiData.target_lang || (speakerRole === 'customer' ? 'vi' : 'en'),
      originalText: aiData.original_text || '',
      translatedText: aiData.translated_text || '',
      symptomSummaryVi: aiData.symptom_summary_vi || '',
      medicalTerms: Array.isArray(aiData.medical_terms) ? aiData.medical_terms : [],
      redFlags,
      detectedAllergies: allergies,
      needsRxWarning: Boolean(aiData.needs_rx_warning),
      suggestedFollowUp: aiData.suggested_follow_up || '',
      suggestedFollowUpTranslated: aiData.suggested_follow_up_translated || '',
      inStockMedicines: Array.isArray(aiData.in_stock_medicines)
        ? aiData.in_stock_medicines.filter((m: any) => Number(m?.stock) > 0)
        : [],
      ragContextUsed: Boolean(aiData.rag_context_used),
      processingTimeMs: Number(aiData.processing_time_ms) || 0,
    });
    await message.save();

    // Cập nhật phiên dịch nguyên tử (atomic) bằng findOneAndUpdate để tránh ghi đè khi có nhiều request đồng thời
    const setFields: Record<string, any> = {};
    // Tự động cập nhật ngôn ngữ khách khi hệ thống nhận diện được ngôn ngữ khác 'auto'
    if (
      speakerRole === 'customer' &&
      session.customerLanguage === 'auto' &&
      aiData.source_lang &&
      aiData.source_lang !== 'auto'
    ) {
      setFields.customerLanguage = aiData.source_lang;
    }
    if (redFlags.length > 0) {
      setFields.hasRedFlags = true;
    }
    if (aiData.needs_rx_warning) {
      setFields.needsRxWarning = true;
    }
    if (aiData.symptom_summary_vi) {
      setFields.symptomSummaryVi = session.symptomSummaryVi
        ? `${session.symptomSummaryVi}; ${aiData.symptom_summary_vi}`.slice(0, 1000)
        : String(aiData.symptom_summary_vi).slice(0, 1000);
    }

    const update: Record<string, any> = {
      $inc: { messageCount: 1 },
    };
    if (Object.keys(setFields).length > 0) {
      update.$set = setFields;
    }
    if (allergies.length > 0) {
      update.$addToSet = {
        detectedAllergies: { $each: allergies },
      };
    }

    const updatedSession =
      (await this.sessionModel.findOneAndUpdate(
        { sessionId: session.sessionId },
        update,
        { new: true },
      )) || session;

    const plainMessage = message.toObject();
    this.emitRealtime(
      updatedSession.branchId,
      updatedSession.pharmacistId,
      'translation:message',
      {
        sessionId: updatedSession.sessionId,
        message: plainMessage,
        customerLanguage: updatedSession.customerLanguage,
      },
    );

    if (redFlags.length > 0) {
      this.emitRealtime(
        updatedSession.branchId,
        updatedSession.pharmacistId,
        'translation:red_flag',
        {
          sessionId: updatedSession.sessionId,
          redFlags,
          detectedAllergies: allergies,
        },
      );
    }

    return {
      success: true,
      data: plainMessage,
      session: {
        sessionId: updatedSession.sessionId,
        customerLanguage: updatedSession.customerLanguage,
        hasRedFlags: updatedSession.hasRedFlags,
        needsRxWarning: updatedSession.needsRxWarning,
        detectedAllergies: updatedSession.detectedAllergies,
        symptomSummaryVi: updatedSession.symptomSummaryVi,
        messageCount: updatedSession.messageCount,
      },
    };
  }

  async translateText(sessionId: string, dto: TranslateTextDto, user: AuthUserContext) {
    const userId = this.resolveUserId(user);
    this.enforceRateLimit(userId);

    const session = await this.sessionModel.findOne({ sessionId });
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);
    if (session.status === 'ENDED') {
      throw new BadRequestException('Phiên dịch đã kết thúc. Vui lòng tạo phiên mới.');
    }

    const sourceLang =
      dto.sourceLang ||
      (dto.speakerRole === 'pharmacist' ? 'vi' : session.customerLanguage || 'auto');
    const targetLang =
      dto.targetLang ||
      (dto.speakerRole === 'customer'
        ? 'vi'
        : session.customerLanguage === 'auto'
          ? 'en'
          : session.customerLanguage);

    const headers = this.getInternalHeaders(true, user);
    const aiHost = this.getAiServiceHost();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${aiHost}/api/ai/translate/text`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: dto.text.trim(),
          source_lang: sourceLang,
          target_lang: targetLang,
          speaker_role: dto.speakerRole,
          branch_id: session.branchId,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        this.logger.warn(`AI translate/text failed (${response.status}): ${errText.slice(0, 200)}`);
        if (response.status === 400) {
          throw new BadRequestException('Dữ liệu dịch thuật không hợp lệ');
        }
        throw new ServiceUnavailableException('Dịch vụ phiên dịch AI tạm thời gián đoạn');
      }

      const aiData = await response.json();
      return this.persistMessageAndBroadcast(session, dto.speakerRole, aiData);
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      if (err?.name === 'AbortError') {
        throw new HttpException('Yêu cầu phiên dịch quá thời gian chờ', HttpStatus.GATEWAY_TIMEOUT);
      }
      throw new ServiceUnavailableException('Không thể kết nối tới dịch vụ phiên dịch AI');
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async translateAudio(
    sessionId: string,
    audioFile: Express.Multer.File,
    speakerRole: 'customer' | 'pharmacist',
    sourceLang: string | undefined,
    targetLang: string | undefined,
    user: AuthUserContext,
  ) {
    const userId = this.resolveUserId(user);
    this.enforceRateLimit(userId);

    const session = await this.sessionModel.findOne({ sessionId });
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);
    if (session.status === 'ENDED') {
      throw new BadRequestException('Phiên dịch đã kết thúc. Vui lòng tạo phiên mới.');
    }

    const effectiveSource =
      sourceLang ||
      (speakerRole === 'pharmacist' ? 'vi' : session.customerLanguage || 'auto');
    const effectiveTarget =
      targetLang ||
      (speakerRole === 'customer'
        ? 'vi'
        : session.customerLanguage === 'auto'
          ? 'en'
          : session.customerLanguage);

    const headers = this.getInternalHeaders(false, user);
    const aiHost = this.getAiServiceHost();

    const formData = new FormData();
    const blob = new Blob([new Uint8Array(audioFile.buffer)], {
      type: audioFile.mimetype || 'audio/webm',
    });
    formData.append('audio', blob, audioFile.originalname || 'audio.webm');
    formData.append('speaker_role', speakerRole);
    formData.append('source_lang', effectiveSource);
    formData.append('target_lang', effectiveTarget);
    formData.append('branch_id', session.branchId);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(`${aiHost}/api/ai/translate/audio`, {
        method: 'POST',
        headers,
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        this.logger.warn(`AI translate/audio failed (${response.status}): ${errText.slice(0, 200)}`);
        if (response.status === 400) {
          throw new BadRequestException('Dữ liệu âm thanh hoặc ngôn ngữ không hợp lệ');
        }
        throw new ServiceUnavailableException('Dịch vụ phiên dịch giọng nói tạm thời gián đoạn');
      }

      const aiData = await response.json();
      if (!aiData?.success || !aiData?.original_text) {
        return {
          success: false,
          message: aiData?.message || 'Không nhận diện được lời nói trong đoạn ghi âm.',
          data: null,
        };
      }

      return this.persistMessageAndBroadcast(session, speakerRole, aiData);
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      if (err?.name === 'AbortError') {
        throw new HttpException('Yêu cầu phiên dịch âm thanh quá thời gian chờ', HttpStatus.GATEWAY_TIMEOUT);
      }
      throw new ServiceUnavailableException('Không thể kết nối tới dịch vụ phiên dịch AI');
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async endSession(sessionId: string, user: AuthUserContext) {
    const session = await this.sessionModel.findOne({ sessionId });
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);

    if (session.status === 'ACTIVE') {
      session.status = 'ENDED';
      session.endedAt = new Date();
      await session.save();
    }

    this.emitRealtime(session.branchId, session.pharmacistId, 'translation:session_ended', {
      sessionId: session.sessionId,
      status: session.status,
    });

    return { success: true, data: session.toObject() };
  }

  async linkOrder(sessionId: string, orderCode: number, user: AuthUserContext) {
    // Kiểm tra orderCode phải là số nguyên dương hữu hạn
    if (
      typeof orderCode !== 'number' ||
      !Number.isFinite(orderCode) ||
      !Number.isInteger(orderCode) ||
      orderCode <= 0
    ) {
      throw new BadRequestException('Mã đơn hàng (orderCode) phải là số nguyên dương hợp lệ');
    }

    // Lưu ý: TranslationService hiện chưa inject ClientKafka để tra cứu tồn tại đơn hàng
    // ở orders-service, nên giữ kiểm tra định dạng và chống ghi đè tại đây để tránh đổi DI của module.
    const session = await this.sessionModel.findOne({ sessionId });
    if (!session) {
      throw new NotFoundException(`Không tìm thấy phiên dịch ${sessionId}`);
    }
    this.assertSessionOwnership(session, user);

    // Chặn ghi đè nếu phiên dịch đã liên kết với một đơn hàng khác
    if (session.orderCode && session.orderCode !== orderCode) {
      throw new ConflictException(
        `Phiên dịch ${sessionId} đã được liên kết với đơn hàng ${session.orderCode}`,
      );
    }

    // Idempotent: nếu đã liên kết đúng orderCode và trạng thái thì trả về trực tiếp
    if (session.orderCode === orderCode && session.status === 'LINKED_TO_ORDER') {
      return { success: true, data: session.toObject() };
    }

    session.orderCode = orderCode;
    session.status = 'LINKED_TO_ORDER';
    await session.save();

    return { success: true, data: session.toObject() };
  }
}
