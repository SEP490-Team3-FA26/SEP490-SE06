import { randomInt } from 'crypto';

/** Cận dưới của mã đơn hàng số nguyên (bao gồm). */
const ORDER_CODE_MIN = 100000;

/** Cận trên của mã đơn hàng số nguyên (không bao gồm). */
const ORDER_CODE_MAX = 90100000;

/**
 * Sinh mã đơn hàng ngẫu nhiên an toàn mật mã (CSPRNG) bằng `crypto.randomInt`
 * trong khoảng [100000, 90100000), thay thế `Math.random()` có độ entropy yếu.
 *
 * @returns Mã đơn hàng dạng số nguyên dương.
 */
export function generateOrderCode(): number {
  return randomInt(ORDER_CODE_MIN, ORDER_CODE_MAX);
}

/**
 * Che giấu thông tin cá nhân (PII) cho số điện thoại khi trả về response công khai hoặc log.
 * Nếu chuỗi sau khi cắt khoảng trắng có độ dài >= 4, chỉ giữ lại 3 ký tự cuối dưới dạng `***last3`.
 *
 * @param phone Số điện thoại cần che.
 * @returns Chuỗi số điện thoại đã được che an toàn.
 */
export function maskPhoneNumber(phone?: string): string {
  const normalized = (phone ?? '').trim();
  if (!normalized) {
    return '';
  }
  if (normalized.length < 4) {
    return '***';
  }
  return `***${normalized.slice(-3)}`;
}
