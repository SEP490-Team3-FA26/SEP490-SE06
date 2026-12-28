import {
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * DTO tạo phiếu chuyển kho theo đề xuất nhập hàng (PR)
 */
export class CreateStockTransferDto {
  @IsString()
  prId: string;

  // Giữ tùy chọn để tương thích FE cũ; API Gateway luôn ghi đè bằng thông tin JWT
  @IsOptional()
  @IsString()
  shippedBy?: string;

  @IsOptional()
  @IsString()
  fromBranchId?: string;
}

/**
 * DTO từng dòng thuốc trong phiếu chuyển kho trực tiếp
 */
export class DirectStockTransferItemDto {
  @IsString()
  medicineId: string;

  @IsString()
  medicineName: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  quantity: number;

  @IsOptional()
  @IsString()
  unit?: string;
}

/**
 * DTO tạo phiếu chuyển kho trực tiếp giữa các chi nhánh / kho tổng
 */
export class CreateDirectStockTransferDto {
  // Với vai trò branch, API Gateway luôn ghi đè bằng req.user.branchId (fail-closed)
  @IsOptional()
  @IsString()
  fromBranchId?: string;

  @IsString()
  toBranchId: string;

  @IsString()
  toBranchName: string;

  // Giữ tùy chọn để tương thích FE cũ; API Gateway luôn ghi đè bằng thông tin JWT
  @IsOptional()
  @IsString()
  shippedBy?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => DirectStockTransferItemDto)
  items: DirectStockTransferItemDto[];
}

/**
 * DTO từng dòng kiểm đếm khi xác nhận nhận hàng chuyển kho
 */
export class ReceiveStockTransferInspectionItemDto {
  @IsString()
  medicineId: string;

  @IsString()
  batchNo: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  actualQuantity: number;
}

/**
 * DTO xác nhận nhận phiếu chuyển kho tại chi nhánh đích
 */
export class ReceiveStockTransferDto {
  // Giữ tùy chọn để tương thích FE cũ; API Gateway luôn ghi đè bằng thông tin JWT
  @IsOptional()
  @IsString()
  receivedBy?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReceiveStockTransferInspectionItemDto)
  inspectionItems?: ReceiveStockTransferInspectionItemDto[];

  @IsOptional()
  @IsString()
  inspectionNote?: string;
}
