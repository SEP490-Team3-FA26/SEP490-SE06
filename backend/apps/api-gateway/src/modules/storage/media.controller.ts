import {
  Controller,
  Post,
  Get,
  Query,
  Req,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiBearerAuth, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { S3StorageService } from './s3-storage.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_SIZE = 5 * 1024 * 1024; // 5 MB

@ApiTags('📦 Media (S3)')
@ApiBearerAuth()
@Controller('api/media')
@UseGuards(JwtAuthGuard)
export class MediaController {

  constructor(private readonly storage: S3StorageService) {}

  /** Upload 1 ảnh lên S3, trả về { key, url } (url là presigned, hết hạn sau 1h). */
  @Post('images')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { image: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(FileInterceptor('image'))
  async uploadImage(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('Thiếu file ảnh (field "image")');
    }
    if (!ALLOWED_MIME.includes(file.mimetype)) {
      throw new BadRequestException('Chỉ chấp nhận ảnh JPEG/PNG/WebP/GIF');
    }
    if (file.size > MAX_SIZE) {
      throw new BadRequestException('Ảnh vượt quá 5MB');
    }

    const { key } = await this.storage.uploadImage(file);
    const url = await this.storage.getPresignedUrl(key);
    return { key, url };
  }

  /** Lấy lại presigned URL cho 1 object key (chặn path traversal và kiểm tra quyền truy cập). */
  @Get('images/url')
  async getUrl(@Query('key') key: string, @Req() req: any) {
    if (!key || typeof key !== 'string') {
      throw new BadRequestException('Thiếu query param "key"');
    }
    const cleanKey = key.trim();
    if (cleanKey.includes('..') || cleanKey.startsWith('/') || cleanKey.includes('\\')) {
      throw new BadRequestException('Object key không hợp lệ');
    }
    const role = String(req?.user?.role || '').toLowerCase();
    const isStaff = ['admin', 'director', 'head_branch', 'warehouse', 'branch', 'pharmacist'].includes(role);
    const userId = String(req?.user?.sub || '');
    // Chặn người dùng thường lấy presigned URL cho thư mục nhạy cảm hoặc ảnh riêng của user khác
    const isPrivatePrefix = /^(prescriptions|certificates|audit|private|reports)\//i.test(cleanKey);
    if (!isStaff && isPrivatePrefix && !(userId && cleanKey.includes(userId))) {
      throw new ForbiddenException('Bạn không có quyền truy cập tệp này');
    }
    const url = await this.storage.getPresignedUrl(cleanKey);
    return { key: cleanKey, url };
  }
}
