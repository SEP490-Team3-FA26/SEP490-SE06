import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

// Chỉ hỗ trợ cặp ngôn ngữ Tiếng Anh (en) ↔ Tiếng Việt (vi)
export const ALLOWED_CUSTOMER_LANGUAGES = ['en', 'vi'] as const;

export const ALLOWED_TARGET_LANGUAGES = ['vi', 'en'] as const;

export class CreateTranslationSessionDto {
  @IsOptional()
  @IsString()
  @IsIn(ALLOWED_CUSTOMER_LANGUAGES)
  customerLanguage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class TranslateTextDto {
  @IsString()
  @IsNotEmpty({ message: 'Nội dung cần dịch không được để trống' })
  @MaxLength(2000, { message: 'Nội dung dịch tối đa 2000 ký tự' })
  text: string;

  @IsString()
  @IsIn(['customer', 'pharmacist'])
  speakerRole: 'customer' | 'pharmacist';

  @IsOptional()
  @IsString()
  @IsIn(ALLOWED_CUSTOMER_LANGUAGES)
  sourceLang?: string;

  @IsOptional()
  @IsString()
  @IsIn(ALLOWED_TARGET_LANGUAGES)
  targetLang?: string;
}

export class UpdateSessionLanguageDto {
  @IsString()
  @IsIn(ALLOWED_CUSTOMER_LANGUAGES)
  customerLanguage: string;
}

export class LinkTranslationOrderDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  orderCode: number;
}
