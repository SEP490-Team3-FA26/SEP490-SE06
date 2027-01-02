import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

// Danh sách trạng thái hợp lệ của phiếu yêu cầu nhập hàng (PR) đồng bộ với purchase-requisition.schema.ts
export const VALID_PR_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'WAREHOUSE_SUBMITTED',
  'CONSOLIDATED',
  'URGENT_PENDING',
  'APPROVED',
  'DISPATCH_PENDING',
  'SHIPPING',
  'COMPLETED',
  'OUT_OF_STOCK',
  'REJECTED',
  'CANCELLED',
] as const;

export type ValidPrStatus = (typeof VALID_PR_STATUSES)[number];

/**
 * DTO cập nhật trạng thái phiếu yêu cầu mua hàng (PR)
 */
export class UpdatePurchaseRequisitionStatusDto {
  @IsString({ message: 'Trạng thái PR phải là chuỗi ký tự' })
  @IsIn(VALID_PR_STATUSES, { message: 'Trạng thái PR không hợp lệ' })
  status: ValidPrStatus;

  @IsOptional()
  @IsString({ message: 'Lý do từ chối phải là chuỗi ký tự' })
  @MaxLength(500, { message: 'Lý do từ chối tối đa 500 ký tự' })
  rejectionReason?: string;

  @IsOptional()
  @IsString({ message: 'Người duyệt phải là chuỗi ký tự' })
  approvedBy?: string;

  @IsOptional()
  @IsString({ message: 'Người gửi kho phải là chuỗi ký tự' })
  warehouseSubmittedBy?: string;
}
