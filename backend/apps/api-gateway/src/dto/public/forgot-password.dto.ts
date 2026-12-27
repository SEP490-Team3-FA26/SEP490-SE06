import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, MaxLength } from 'class-validator';

export class ForgotPasswordDto {
  @ApiProperty({ example: 'nguyenvana@wdp301.com', description: 'Email tài khoản cần khôi phục' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsNotEmpty({ message: 'Vui lòng nhập email tài khoản' })
  @MaxLength(150, { message: 'Email không được vượt quá 150 ký tự' })
  @IsEmail({}, { message: 'Định dạng email không hợp lệ' })
  email: string;
}
