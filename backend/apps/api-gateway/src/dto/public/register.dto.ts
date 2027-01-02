import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength, MaxLength, IsOptional, Matches } from 'class-validator';
import { Transform } from 'class-transformer';
import { STRONG_PASSWORD_MESSAGE, STRONG_PASSWORD_REGEX } from '../../utils/security/password-policy';

export enum UserRole {
  ADMIN = 'admin',
  DIRECTOR = 'director',
  HEAD_BRANCH = 'head_branch',
  WAREHOUSE = 'warehouse',
  BRANCH = 'branch',
  PHARMACIST = 'pharmacist',
  CUSTOMER = 'customer',
  USER = 'user',
  MOH_INSPECTOR = 'moh_inspector',
}

export class RegisterDto {

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100, { message: 'Họ và tên không được vượt quá 100 ký tự' })
  fullName: string;


  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail({}, { message: 'Email không hợp lệ' })
  @MaxLength(254, { message: 'Email không được vượt quá 254 ký tự' })
  email: string;


  @IsString()
  @MinLength(8, { message: STRONG_PASSWORD_MESSAGE })
  @MaxLength(100, { message: 'Mật khẩu không được vượt quá 100 ký tự' })
  @Matches(STRONG_PASSWORD_REGEX, { message: STRONG_PASSWORD_MESSAGE })
  password: string;


  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const cleaned = value.replace(/[\s.-]+/g, '').trim();
    return cleaned === '' ? undefined : cleaned;
  })
  @IsString()
  @IsOptional()
  @Matches(/^(0|\+84|84)(3|5|7|8|9)\d{8}$/, {
    message: 'Số điện thoại Việt Nam không hợp lệ (phải gồm 10 chữ số, đầu 03, 05, 07, 08 hoặc 09)',
  })
  phone?: string;

  @ApiProperty({ example: true, required: false, description: 'Đồng ý với Quy định bảo mật thông tin' })
  @IsOptional()
  agreePrivacy?: boolean | string;

  @ApiProperty({ example: 'v1.0', required: false, description: 'Phiên bản chính sách bảo mật' })
  @IsOptional()
  @IsString()
  privacyPolicyVersion?: string;

  @ApiProperty({ example: '2026-11-08T12:00:00.000Z', required: false, description: 'Thời điểm chấp thuận chính sách' })
  @IsOptional()
  @IsString()
  privacyAgreedAt?: string;
}
