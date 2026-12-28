import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { AuditLogAction } from '../../core/decorators/audit-log.decorator';
import { TranslationService } from './translation.service';
import {
  ALLOWED_CUSTOMER_LANGUAGES,
  ALLOWED_TARGET_LANGUAGES,
  CreateTranslationSessionDto,
  LinkTranslationOrderDto,
  TranslateTextDto,
  UpdateSessionLanguageDto,
} from './dto/translation.dto';

const ALLOWED_AUDIO_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/x-m4a',
  'video/webm', // Chromium MediaRecorder thường gắn mime video/webm cho audio webm
];
const MAX_AUDIO_SIZE = 25 * 1024 * 1024; // 25MB

@ApiTags('🌐 AI Real-Time Translation')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('pharmacist', 'admin') // Quyền tối thiểu: đồng nhất với AiClinicalController (UC-69 & UC-70)
@Controller('api/ai/translation')
export class TranslationController {
  constructor(private readonly translationService: TranslationService) {}

  // =========================================================================
  // ROUTE TĨNH (BẮT BUỘC KHAI BÁO TRƯỚC ROUTE ĐỘNG :sessionId)
  // =========================================================================

  @Get('languages')
  @ApiOperation({ summary: 'Lấy danh sách ngôn ngữ hỗ trợ phiên dịch quầy thuốc' })
  getLanguages() {
    return this.translationService.getSupportedLanguages();
  }

  @Post('sessions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Khởi tạo phiên dịch hội thoại mới tại quầy POS' })
  createSession(@Body() dto: CreateTranslationSessionDto, @Req() req: any) {
    return this.translationService.createSession(dto, req?.user);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Lấy danh sách phiên dịch theo chi nhánh (có phân trang)' })
  listSessions(
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Req() req?: any,
  ) {
    return this.translationService.listSessions({ status, search, page, limit }, req?.user);
  }

  // =========================================================================
  // ROUTE ĐỘNG THEO :sessionId
  // =========================================================================

  @Get('sessions/:sessionId')
  @ApiOperation({ summary: 'Xem chi tiết phiên dịch' })
  getSession(@Param('sessionId') sessionId: string, @Req() req: any) {
    return this.translationService.getSessionById(sessionId, req?.user);
  }

  @Get('sessions/:sessionId/messages')
  @ApiOperation({ summary: 'Lấy lịch sử tin nhắn đã dịch trong phiên (có phân trang)' })
  getMessages(
    @Param('sessionId') sessionId: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Req() req?: any,
  ) {
    return this.translationService.getSessionMessages(sessionId, { page, limit }, req?.user);
  }

  @Post('sessions/:sessionId/text')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dịch văn bản y tế hai chiều trong phiên thời gian thực' })
  translateText(
    @Param('sessionId') sessionId: string,
    @Body() dto: TranslateTextDto,
    @Req() req: any,
  ) {
    return this.translationService.translateText(sessionId, dto, req?.user);
  }

  @Post('sessions/:sessionId/audio')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Nhận diện giọng nói đa ngôn ngữ và dịch y tế trong 1 lượt' })
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: MAX_AUDIO_SIZE } }))
  translateAudio(
    @Param('sessionId') sessionId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('speakerRole') speakerRole?: string,
    @Body('sourceLang') sourceLang?: string,
    @Body('targetLang') targetLang?: string,
    @Req() req?: any,
  ) {
    if (!file) {
      throw new BadRequestException('Vui lòng cung cấp file ghi âm cần phiên dịch');
    }
    if (!ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
      throw new BadRequestException(
        `Định dạng âm thanh không hợp lệ (${file.mimetype}). Chỉ chấp nhận WEBM, OGG, WAV, MP3, MP4.`,
      );
    }
    if (file.size > MAX_AUDIO_SIZE) {
      throw new BadRequestException('Dung lượng file ghi âm vượt quá giới hạn 25MB.');
    }

    const role = (speakerRole || 'customer').trim().toLowerCase();
    if (role !== 'customer' && role !== 'pharmacist') {
      throw new BadRequestException("speakerRole chỉ chấp nhận 'customer' hoặc 'pharmacist'");
    }

    if (sourceLang && !ALLOWED_CUSTOMER_LANGUAGES.includes(sourceLang as any)) {
      throw new BadRequestException(`sourceLang không hợp lệ: ${sourceLang}`);
    }
    if (targetLang && !ALLOWED_TARGET_LANGUAGES.includes(targetLang as any)) {
      throw new BadRequestException(`targetLang không hợp lệ: ${targetLang}`);
    }

    return this.translationService.translateAudio(
      sessionId,
      file,
      role,
      sourceLang,
      targetLang,
      req?.user,
    );
  }

  @Patch('sessions/:sessionId/language')
  @ApiOperation({ summary: 'Cập nhật ngôn ngữ của khách nước ngoài trong phiên' })
  updateLanguage(
    @Param('sessionId') sessionId: string,
    @Body() dto: UpdateSessionLanguageDto,
    @Req() req: any,
  ) {
    return this.translationService.updateSessionLanguage(
      sessionId,
      dto.customerLanguage,
      req?.user,
    );
  }

  @Patch('sessions/:sessionId/end')
  @ApiOperation({ summary: 'Kết thúc phiên dịch hiện tại' })
  endSession(@Param('sessionId') sessionId: string, @Req() req: any) {
    return this.translationService.endSession(sessionId, req?.user);
  }

  @Patch('sessions/:sessionId/link-order')
  @AuditLogAction({
    actionCode: 'TRANSLATION_LINK_ORDER',
    actionName: 'Liên kết phiên dịch quầy thuốc với đơn hàng',
    module: 'Sales',
    eventType: 'UPDATE',
    severity: 'INFO',
    entityType: 'TranslationSession',
  })
  @ApiOperation({ summary: 'Liên kết mã phiên dịch với mã đơn hàng POS để truy vết GPP' })
  linkOrder(
    @Param('sessionId') sessionId: string,
    @Body() dto: LinkTranslationOrderDto,
    @Req() req: any,
  ) {
    return this.translationService.linkOrder(sessionId, dto.orderCode, req?.user);
  }
}
