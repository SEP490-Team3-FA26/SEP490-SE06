/**
 * Tiện ích xử lý trạng thái tạm khóa đăng nhập trên giao diện Web (sau 5 lần nhập sai mật khẩu).
 * Dùng chung giữa Login.tsx và unit test để đảm bảo hành vi nhất quán.
 */

export const LOCKOUT_STORAGE_KEY = 'abc_login_lock_until';
export const DEFAULT_LOCKOUT_SECONDS = 15 * 60;

/**
 * Phân tích phản hồi lỗi từ backend (HTTP 429 hoặc thông báo khóa tài khoản)
 * và trả về số giây tạm khóa cần đếm ngược trên giao diện.
 */
export function parseLockoutSeconds(message?: string, status?: number): number {
  const safeMsg = String(message || '').trim();
  // Không kích hoạt đếm ngược với lỗi 401 cảnh báo số lần thử còn lại ("trước khi tài khoản bị tạm khóa")
  if (status === 401) {
    return 0;
  }

  const isLockedMsg =
    /tài khoản tạm thời bị khóa|tài khoản bị tạm khóa/i.test(safeMsg) &&
    !/trước khi tài khoản bị tạm khóa/i.test(safeMsg);

  if (status !== 429 && !isLockedMsg) {
    return 0;
  }

  const minuteMatch = safeMsg.match(/(?:sau|trong)\s+(\d+)\s+phút/i);
  if (minuteMatch && minuteMatch[1]) {
    const minutes = Number(minuteMatch[1]);
    if (Number.isFinite(minutes) && minutes > 0) {
      const clampedMinutes = Math.min(Math.max(Math.floor(minutes), 1), 60);
      return clampedMinutes * 60;
    }
  }

  return DEFAULT_LOCKOUT_SECONDS;
}

/**
 * Định dạng số giây còn lại thành chuỗi MM:SS để hiển thị đồng hồ đếm ngược.
 */
export function formatLockoutCountdown(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
