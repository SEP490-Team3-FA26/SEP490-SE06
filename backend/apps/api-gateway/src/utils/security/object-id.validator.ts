import { BadRequestException } from '@nestjs/common';

// Biểu thức chính quy kiểm tra MongoDB ObjectId hợp lệ (đúng 24 ký tự hex)
const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

/**
 * Kiểm tra định dạng MongoDB ObjectId ngay tại API Gateway.
 * Ném HTTP 400 nếu sai định dạng để tránh lỗi CastError 500 ở tầng microservice/DB.
 */
export function assertValidObjectId(id: string, label = 'ID'): string {
  if (typeof id !== 'string' || !OBJECT_ID_REGEX.test(id)) {
    throw new BadRequestException(
      `${label} "${id}" không hợp lệ (phải là MongoDB ObjectId 24 ký tự hex)`,
    );
  }
  return id;
}
