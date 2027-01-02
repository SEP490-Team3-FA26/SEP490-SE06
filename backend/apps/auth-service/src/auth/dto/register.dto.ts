import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength, MaxLength, IsOptional, Matches } from 'class-validator';
import { STRONG_PASSWORD_MESSAGE, STRONG_PASSWORD_REGEX } from '../password-policy';
import { UserRole } from '../user.schema';

export class RegisterDto {
  @ApiProperty({ example: 'Nguyễn Văn A', description: 'Họ và tên đầy đủ' })
  @IsString()
  @MinLength(2, { message: 'Tên phải có ít nhất 2 ký tự' })
  fullName: string;

  @ApiProperty({ example: 'nguyenvana@wdp301.com', description: 'Email tài khoản' })
  @IsEmail({}, { message: 'Email không hợp lệ' })
  email: string;

  @ApiProperty({
    example: 'StrongPass@123',
    description: 'Mật khẩu (tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt)',
  })
  @IsString()
  @MinLength(8, { message: STRONG_PASSWORD_MESSAGE })
  @MaxLength(100, { message: 'Mật khẩu không được vượt quá 100 ký tự' })
  @Matches(STRONG_PASSWORD_REGEX, { message: STRONG_PASSWORD_MESSAGE })
  password: string;

  @ApiProperty({ example: '0901234567', required: false })
  @IsString()
  @IsOptional()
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
