import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, Matches, MinLength, MaxLength } from 'class-validator';
import {
  OTP_6_DIGITS_REGEX,
  STRONG_PASSWORD_MESSAGE,
  STRONG_PASSWORD_REGEX,
} from '../../utils/security/password-policy';

export class ResetPasswordDto {
  @ApiProperty({ example: 'nguyenvana@wdp301.com', description: 'Email tài khoản' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsNotEmpty({ message: 'Vui lòng nhập email tài khoản' })
  @MaxLength(150, { message: 'Email không được vượt quá 150 ký tự' })
  @IsEmail({}, { message: 'Định dạng email không hợp lệ' })
  email: string;

  @ApiProperty({ example: '123456', description: 'Mã xác nhận (OTP 6 chữ số)' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty({ message: 'Vui lòng nhập mã xác nhận (OTP)' })
  @IsString({ message: 'Mã xác nhận phải là chuỗi ký tự' })
  @Matches(OTP_6_DIGITS_REGEX, { message: 'Mã xác nhận (OTP) phải gồm đúng 6 chữ số' })
  token: string;

  @ApiProperty({
    example: 'NewPass@123',
    description: 'Mật khẩu mới (tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, số, ký tự đặc biệt)',
  })
  @IsNotEmpty({ message: 'Vui lòng nhập mật khẩu mới' })
  @IsString({ message: 'Mật khẩu mới phải là chuỗi ký tự' })
  @MinLength(8, { message: STRONG_PASSWORD_MESSAGE })
  @MaxLength(100, { message: 'Mật khẩu không được vượt quá 100 ký tự' })
  @Matches(STRONG_PASSWORD_REGEX, { message: STRONG_PASSWORD_MESSAGE })
  newPassword: string;
}
