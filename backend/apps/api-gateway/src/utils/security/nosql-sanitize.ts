import { NextFunction, Request, Response } from 'express';

/**
 * Độ dài tối đa cho phép khi xây dựng biểu thức chính quy từ dữ liệu người dùng (chống ReDoS).
 */
export const MAX_SAFE_REGEX_LENGTH = 200;

/**
 * Regex phát hiện ký tự đặc biệt của biểu thức chính quy để escape an toàn.
 */
const REGEX_META_CHARS = /[.*+?^${}()|[\]\\]/g;

/**
 * Danh sách key nguy hiểm có thể gây Prototype Pollution hoặc NoSQL operator injection.
 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Escape toàn bộ ký tự đặc biệt trong chuỗi trước khi đưa vào `new RegExp()` hoặc MongoDB `$regex`.
 * Tự động cắt ngắn chuỗi vượt quá `maxLength` để ngăn chặn tấn công ReDoS.
 */
export function escapeRegexInput(
  input: unknown,
  maxLength: number = MAX_SAFE_REGEX_LENGTH,
): string {
  if (typeof input !== 'string') {
    return '';
  }
  const safeMax = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : MAX_SAFE_REGEX_LENGTH;
  return input.slice(0, safeMax).replace(REGEX_META_CHARS, '\\$&');
}

/**
 * Kiểm tra tên key có phải toán tử MongoDB (`$...`) hoặc chứa dấu chấm (`.`) / Prototype Pollution hay không.
 */
export function isDangerousMongoKey(key: string): boolean {
  if (!key) return false;
  return key.startsWith('$') || key.includes('.') || FORBIDDEN_KEYS.has(key);
}

/**
 * Loại bỏ đệ quy các key bắt đầu bằng `$`, chứa dấu `.` hoặc prototype pollution keys khỏi object/array.
 * Bảo vệ hệ thống trước tấn công MongoDB Operator Injection (ví dụ `{ "$ne": "" }`, `{ "$gt": 0 }`).
 */
export function stripMongoOperators<T>(value: T, depth: number = 0): T {
  // Giới hạn độ sâu đệ quy để chống tấn công stack overflow bằng payload JSON lồng sâu
  if (depth > 15 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => stripMongoOperators(item, depth + 1)) as unknown as T;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (isDangerousMongoKey(key)) {
      continue;
    }
    sanitized[key] = stripMongoOperators(entryValue, depth + 1);
  }
  return sanitized as T;
}

/**
 * Middleware Express làm sạch toàn cục `req.body`, `req.query` và `req.params`
 * khỏi toán tử MongoDB (`$`, `.`) trước khi đi vào Controller và Kafka.
 */
export function nosqlSanitizeMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (req.body && typeof req.body === 'object') {
    req.body = stripMongoOperators(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = stripMongoOperators(req.query) as Request['query'];
  }
  if (req.params && typeof req.params === 'object') {
    req.params = stripMongoOperators(req.params) as Request['params'];
  }
  next();
}
