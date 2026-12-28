import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * DTO chỉnh sửa hồ sơ cá nhân — chỉ cho phép cập nhật 3 trường an toàn
 * Chống Mass Assignment & ghi đè userId/role/branchId
 */
export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Nguyễn Văn A' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  fullName?: string;

  @ApiPropertyOptional({ example: '0901234567' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional({ example: '123 Lê Lợi, Q.1, TP.HCM' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;
}
