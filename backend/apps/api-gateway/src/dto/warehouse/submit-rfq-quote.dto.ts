import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class RfqPriceTierDto {
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  minQuantity: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  unitPrice: number;
}

export class RfqQuoteItemDto {
  @IsString()
  @MaxLength(100)
  medicineId: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  medicineName?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  quotedPrice: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  moq?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RfqPriceTierDto)
  priceTiers?: RfqPriceTierDto[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(120)
  offeredShelfLifeMonths?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(120)
  committedShelfLifeMonths?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  availableQuantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  batchNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  nationalDrugCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

/**
 * DTO whitelist khi Nhà cung cấp / Admin nộp báo giá RFQ (chống Mass Assignment)
 */
export class SubmitRfqQuoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  supplierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  supplierName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(365)
  paymentTermsDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(365)
  deliveryDays?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => RfqQuoteItemDto)
  items: RfqQuoteItemDto[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  totalAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class CreateRfqItemDto {
  @IsString()
  @MaxLength(100)
  medicineId: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  medicineName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  sku?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  unit?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  quantityRequested: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  targetPrice?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  nationalDrugCode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  declaredPrice?: number;

  @IsOptional()
  @IsBoolean()
  gppCompliant?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class CreateRfqTargetSupplierDto {
  @IsString()
  @MaxLength(100)
  supplierId: string;

  @IsString()
  @MaxLength(300)
  supplierName: string;

  @IsEmail()
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  salesRepName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  salesRepPhone?: string;
}

/**
 * DTO whitelist tạo mới Yêu cầu báo giá RFQ (chống Mass Assignment)
 */
export class CreateRfqDto {
  @IsString()
  @MaxLength(300)
  title: string;

  @IsDateString()
  deadline: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(120)
  minShelfLifeMonths?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(365)
  requiredPaymentTermDays?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreateRfqItemDto)
  items: CreateRfqItemDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateRfqTargetSupplierDto)
  targetSuppliers?: CreateRfqTargetSupplierDto[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class AwardRfqDto {
  @IsString()
  @MaxLength(120)
  quotationId: string;

  @IsString()
  @MaxLength(100)
  supplierId: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @IsOptional()
  @IsBoolean()
  adjustToMoq?: boolean;
}

/**
 * Tách và giữ duy nhất các trường hợp lệ của báo giá trước khi gửi sang Kafka
 */
export function pickWhitelistedRfqQuotation(dto: SubmitRfqQuoteDto) {
  const items = Array.isArray(dto?.items)
    ? dto.items.map((it) => ({
        medicineId: it.medicineId,
        medicineName: it.medicineName,
        quotedPrice: Number(it.quotedPrice),
        moq: it.moq !== undefined ? Number(it.moq) : undefined,
        priceTiers: Array.isArray(it.priceTiers)
          ? it.priceTiers.map((t) => ({
              minQuantity: Number(t.minQuantity),
              unitPrice: Number(t.unitPrice),
            }))
          : undefined,
        discountPercent: it.discountPercent !== undefined ? Number(it.discountPercent) : undefined,
        offeredShelfLifeMonths:
          it.offeredShelfLifeMonths !== undefined ? Number(it.offeredShelfLifeMonths) : undefined,
        committedShelfLifeMonths:
          it.committedShelfLifeMonths !== undefined ? Number(it.committedShelfLifeMonths) : undefined,
        availableQuantity:
          it.availableQuantity !== undefined ? Number(it.availableQuantity) : undefined,
        batchNo: it.batchNo,
        nationalDrugCode: it.nationalDrugCode,
        notes: it.notes,
      }))
    : [];

  return {
    supplierId: dto?.supplierId,
    supplierName: dto?.supplierName,
    paymentTermsDays: dto?.paymentTermsDays !== undefined ? Number(dto.paymentTermsDays) : undefined,
    deliveryDays: dto?.deliveryDays !== undefined ? Number(dto.deliveryDays) : undefined,
    items,
    totalAmount: dto?.totalAmount !== undefined ? Number(dto.totalAmount) : undefined,
    notes: dto?.notes,
  };
}
