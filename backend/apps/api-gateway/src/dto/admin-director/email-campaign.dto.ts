import {
  IsArray,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

// Enum trạng thái chiến dịch đồng bộ với user-service
export enum EmailCampaignStatusDto {
  DRAFT = 'DRAFT',
  SCHEDULED = 'SCHEDULED',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  PARTIAL_FAILED = 'PARTIAL_FAILED',
  CANCELLED = 'CANCELLED',
}

// Enum phân khúc khách hàng nhận email
export enum EmailTargetAudienceDto {
  ALL = 'ALL',
  VIP = 'VIP',
}

// Chế độ phát tán chiến dịch
export enum EmailSendModeDto {
  IMMEDIATE = 'IMMEDIATE',
  SCHEDULED = 'SCHEDULED',
}

// Chuyển chuỗi rỗng thành undefined để tương thích form frontend bỏ trống trường tùy chọn
const emptyToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/**
 * DTO sản phẩm nổi bật đính kèm trong email khuyến mãi
 */
export class FeaturedProductGatewayDto {
  @IsOptional()
  @IsString()
  productId?: string;

  @IsString()
  name: string;

  @IsString()
  imageUrl: string;

  @IsNumber()
  @Min(0)
  originalPrice: number;

  @IsNumber()
  @Min(0)
  salePrice: number;

  @IsOptional()
  @IsString()
  productUrl?: string;
}

/**
 * DTO tạo chiến dịch Email Newsletter mới (chặn Mass Assignment)
 * Chỉ cho phép đặt trạng thái khởi tạo là DRAFT hoặc SCHEDULED.
 */
export class CreateEmailCampaignGatewayDto {
  @IsString()
  title: string;

  @IsString()
  subject: string;

  @IsOptional()
  @IsString()
  preheader?: string;

  @IsString()
  bannerUrl: string;

  @IsOptional()
  @IsString()
  greetingText?: string;

  @IsString()
  mainContentHtml: string;

  @IsOptional()
  @IsString()
  termsAndConditions?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  promotionId?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  voucherCode?: string;

  @IsOptional()
  @IsString()
  discountSummary?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  promotionStartDate?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  promotionEndDate?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeaturedProductGatewayDto)
  featuredProducts?: FeaturedProductGatewayDto[];

  @IsOptional()
  @IsString()
  ctaButtonText?: string;

  @IsString()
  ctaButtonUrl: string;

  @IsOptional()
  @IsEnum(EmailTargetAudienceDto)
  targetAudience?: EmailTargetAudienceDto;

  @IsOptional()
  @IsEnum(EmailSendModeDto)
  sendMode?: EmailSendModeDto;

  // Chỉ cho phép client thiết lập DRAFT hoặc SCHEDULED, cấm tự gán COMPLETED/PROCESSING
  @IsOptional()
  @IsIn([EmailCampaignStatusDto.DRAFT, EmailCampaignStatusDto.SCHEDULED], {
    message: 'status chỉ chấp nhận DRAFT hoặc SCHEDULED',
  })
  status?: EmailCampaignStatusDto.DRAFT | EmailCampaignStatusDto.SCHEDULED;

  @IsDateString()
  scheduledAt: string;
}

/**
 * DTO cập nhật chiến dịch Email Newsletter (tất cả trường đều tùy chọn)
 */
export class UpdateEmailCampaignGatewayDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  subject?: string;

  @IsOptional()
  @IsString()
  preheader?: string;

  @IsOptional()
  @IsString()
  bannerUrl?: string;

  @IsOptional()
  @IsString()
  greetingText?: string;

  @IsOptional()
  @IsString()
  mainContentHtml?: string;

  @IsOptional()
  @IsString()
  termsAndConditions?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  promotionId?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString()
  voucherCode?: string;

  @IsOptional()
  @IsString()
  discountSummary?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  promotionStartDate?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString()
  promotionEndDate?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeaturedProductGatewayDto)
  featuredProducts?: FeaturedProductGatewayDto[];

  @IsOptional()
  @IsString()
  ctaButtonText?: string;

  @IsOptional()
  @IsString()
  ctaButtonUrl?: string;

  @IsOptional()
  @IsEnum(EmailTargetAudienceDto)
  targetAudience?: EmailTargetAudienceDto;

  @IsOptional()
  @IsEnum(EmailSendModeDto)
  sendMode?: EmailSendModeDto;

  // Chỉ cho phép client thiết lập DRAFT hoặc SCHEDULED khi chỉnh sửa
  @IsOptional()
  @IsIn([EmailCampaignStatusDto.DRAFT, EmailCampaignStatusDto.SCHEDULED], {
    message: 'status chỉ chấp nhận DRAFT hoặc SCHEDULED',
  })
  status?: EmailCampaignStatusDto.DRAFT | EmailCampaignStatusDto.SCHEDULED;

  @IsOptional()
  @IsDateString()
  scheduledAt?: string;
}

/**
 * DTO query danh sách chiến dịch Email (bắt buộc phân trang & validate status)
 */
export class ListEmailCampaignQueryDto {
  @IsOptional()
  @Transform(({ value }) => (value === '' || value === 'ALL' ? undefined : value))
  @IsEnum(EmailCampaignStatusDto, {
    message: 'Trạng thái chiến dịch email không hợp lệ',
  })
  status?: EmailCampaignStatusDto;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

/**
 * DTO gửi email thử nghiệm
 */
export class SendTestEmailGatewayDto {
  @IsEmail({}, { message: 'Địa chỉ email thử nghiệm không đúng định dạng' })
  testEmail: string;
}
