import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

// Trạng thái hoạt động hợp lệ của nhà cung cấp (đồng bộ với supplier.schema.ts)
export const VALID_SUPPLIER_STATUSES = ['ACTIVE', 'INACTIVE', 'SUSPENDED'] as const;
export type ValidSupplierStatus = (typeof VALID_SUPPLIER_STATUSES)[number];

/**
 * DTO tạo mới nhà cung cấp GDP
 */
export class CreateSupplierDto {
  @IsString({ message: 'Tên nhà cung cấp là bắt buộc' })
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  contact_info?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  business_registration_number?: string;

  @IsString({ message: 'Số chứng nhận GDP là bắt buộc' })
  @MaxLength(100)
  gdp_certificate_number: string;

  @IsDateString({}, { message: 'Ngày hết hạn GDP không đúng định dạng ngày' })
  gdp_expiry_date: string;

  @IsOptional()
  @IsIn(VALID_SUPPLIER_STATUSES, { message: 'Trạng thái nhà cung cấp không hợp lệ' })
  status?: ValidSupplierStatus;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Hạn mức công nợ phải là số' })
  @Min(0, { message: 'Hạn mức công nợ không được âm' })
  creditLimit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Kỳ hạn thanh toán phải là số' })
  @Min(0, { message: 'Kỳ hạn thanh toán không được âm' })
  paymentTermDays?: number;
}

/**
 * DTO cập nhật thông tin nhà cung cấp GDP
 */
export class UpdateSupplierDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  contact_info?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  business_registration_number?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  gdp_certificate_number?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Ngày hết hạn GDP không đúng định dạng ngày' })
  gdp_expiry_date?: string;

  @IsOptional()
  @IsIn(VALID_SUPPLIER_STATUSES, { message: 'Trạng thái nhà cung cấp không hợp lệ' })
  status?: ValidSupplierStatus;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Hạn mức công nợ phải là số' })
  @Min(0, { message: 'Hạn mức công nợ không được âm' })
  creditLimit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Kỳ hạn thanh toán phải là số' })
  @Min(0, { message: 'Kỳ hạn thanh toán không được âm' })
  paymentTermDays?: number;
}
