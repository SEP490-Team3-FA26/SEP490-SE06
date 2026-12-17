import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength, MaxLength, IsEnum, IsOptional, Matches } from 'class-validator';
import { Transform } from 'class-transformer';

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
  @ApiProperty({ example: 'Nguyễn Văn A' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100, { message: 'Họ và tên không được vượt quá 100 ký tự' })
  fullName: string;

  @ApiProperty({ example: 'nguyenvana@wdp301.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail({}, { message: 'Email không hợp lệ' })
  @MaxLength(254, { message: 'Email không được vượt quá 254 ký tự' })
  email: string;

  @ApiProperty({ example: 'abccamon' })
  @IsString()
  @MinLength(6, { message: 'Mật khẩu phải có ít nhất 6 ký tự' })
  @MaxLength(100)
  password: string;

  @ApiProperty({ example: 'user', enum: UserRole, required: false })
  @IsEnum(UserRole)
  @IsOptional()
  role?: UserRole;

  @ApiProperty({ example: '0901234567', required: false })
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
