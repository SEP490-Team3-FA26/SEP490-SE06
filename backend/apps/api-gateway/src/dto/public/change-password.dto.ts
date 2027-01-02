import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import {
  OTP_6_DIGITS_MESSAGE,
  OTP_6_DIGITS_REGEX,
  STRONG_PASSWORD_MESSAGE,
  STRONG_PASSWORD_REGEX,
} from '../../utils/security/password-policy';

export { STRONG_PASSWORD_MESSAGE, STRONG_PASSWORD_REGEX };

export class ChangePasswordDto {
  @ApiProperty({ example: 'OldPass@123', description: 'Mật khẩu hiện tại' })
  @IsString()
  @MinLength(1, { message: 'Vui lòng nhập mật khẩu hiện tại' })
  @MaxLength(100, { message: 'Mật khẩu hiện tại không được vượt quá 100 ký tự' })
  oldPassword: string;

  @ApiProperty({
     description: 'Mật khẩu mới (tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, số, ký tự đặc biệt)',
  })
  @IsString()
  @MinLength(8, { message: STRONG_PASSWORD_MESSAGE })
  @MaxLength(100, { message: 'Mật khẩu mới không được vượt quá 100 ký tự' })
  @Matches(STRONG_PASSWORD_REGEX, { message: STRONG_PASSWORD_MESSAGE })
  newPassword: string;

  @ApiProperty({
    required: false,
    description: 'Mã xác thực OTP 6 chữ số gửi qua email (bắt buộc với tài khoản user hoặc tài khoản đã bật 2FA)',
  })
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  })
  @IsOptional()
  @IsString({ message: 'Vui lòng nhập mã xác thực OTP' })
  @Matches(OTP_6_DIGITS_REGEX, { message: OTP_6_DIGITS_MESSAGE })
  twoFactorCode?: string;
}
