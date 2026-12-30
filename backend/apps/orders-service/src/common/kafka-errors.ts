import { RpcException } from '@nestjs/microservices';

/**
 * Cấu trúc dữ liệu lỗi chuẩn hóa trả về qua Kafka microservice.
 * Luôn bắt buộc kèm `statusCode` để API Gateway ánh xạ chính xác mã HTTP
 * thay vì fallback thành HTTP 500 Internal Server Error.
 */
export interface StandardizedRpcErrorPayload {
  statusCode: number;
  message: string;
}

/**
 * Ném lỗi RpcException với mã trạng thái tùy chỉnh.
 *
 * @param statusCode Mã trạng thái HTTP (ví dụ: 400, 403, 404, 409, 500).
 * @param message Thông điệp mô tả lỗi nghiệp vụ.
 */
export function throwRpcError(statusCode: number, message: string): never {
  const payload: StandardizedRpcErrorPayload = { statusCode, message };
  throw new RpcException(payload);
}

/**
 * Ném lỗi dữ liệu đầu vào hoặc nghiệp vụ không hợp lệ (HTTP 400 Bad Request).
 *
 * @param message Thông điệp mô tả lỗi.
 */
export function throwRpcBadRequest(message: string): never {
  return throwRpcError(400, message);
}

/**
 * Ném lỗi không có quyền truy cập hoặc thao tác tài nguyên (HTTP 403 Forbidden).
 *
 * @param message Thông điệp mô tả lỗi.
 */
export function throwRpcForbidden(message: string): never {
  return throwRpcError(403, message);
}

/**
 * Ném lỗi không tìm thấy tài nguyên yêu cầu (HTTP 404 Not Found).
 *
 * @param message Thông điệp mô tả lỗi.
 */
export function throwRpcNotFound(message: string): never {
  return throwRpcError(404, message);
}

/**
 * Ném lỗi xung đột dữ liệu hoặc trạng thái nghiệp vụ (HTTP 409 Conflict).
 *
 * @param message Thông điệp mô tả lỗi.
 */
export function throwRpcConflict(message: string): never {
  return throwRpcError(409, message);
}
