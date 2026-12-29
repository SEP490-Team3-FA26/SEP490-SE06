import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';

/**
 * DTO kiểm tra dữ liệu đầu vào khi kích hoạt quét hạn dùng thủ công
 */
export class RunExpiryScanDto {
  @IsOptional()
  @IsBoolean({ message: 'lockNearExpiry phải là giá trị boolean (true/false)' })
  lockNearExpiry?: boolean;

  @IsOptional()
  @IsString({ message: 'branchId phải là chuỗi hợp lệ' })
  @Matches(/^[A-Za-z0-9_-]{2,40}$/, {
    message: 'branchId chỉ chấp nhận ký tự chữ, số, gạch nối hoặc gạch dưới (2-40 ký tự)',
  })
  branchId?: string;
}
