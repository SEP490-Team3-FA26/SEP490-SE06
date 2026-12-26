/**
 * Bộ tiện ích kiểm định (Validation) và chuẩn hóa dữ liệu Email, Số điện thoại Việt Nam
 * dùng chung cho các biểu mẫu Xác thực và Quản trị trên Web.
 */

export const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
export const PHONE_VN_REGEX = /^(03|05|07|08|09)\d{8}$/;

export interface ValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
  // Mã lỗi tùy chọn để các trang Auth song ngữ ánh xạ sang key i18n mà không làm đổi chuỗi tiếng Việt mặc định ở trang nội bộ
  errorCode?: string;
}

/**
 * Chuẩn hóa số điện thoại Việt Nam về định dạng 10 số bắt đầu bằng 0.
 * Ví dụ: "+84 901-234-567" -> "0901234567"
 */
export function normalizePhoneVN(raw: string): string {
  const cleaned = String(raw || '').replace(/[\s.-]/g, '').trim();
  if (cleaned.startsWith('+84') && cleaned.length === 12) {
    return '0' + cleaned.slice(3);
  }
  if (cleaned.startsWith('84') && cleaned.length === 11) {
    return '0' + cleaned.slice(2);
  }
  return cleaned;
}

/**
 * Kiểm định định dạng Email theo chuẩn RFC (tối đa 254 ký tự, không có dấu chấm liên tiếp).
 */
export function validateEmail(raw: string): ValidationResult {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Vui lòng nhập địa chỉ email.', errorCode: 'emailRequired' };
  }
  if (trimmed.length > 254) {
    return { valid: false, normalized: trimmed, error: 'Email không được vượt quá 254 ký tự.', errorCode: 'emailTooLong' };
  }
  if (trimmed.includes('..')) {
    return { valid: false, normalized: trimmed, error: 'Email không được chứa hai dấu chấm liên tiếp.', errorCode: 'emailConsecutiveDots' };
  }
  const [, domain] = trimmed.split('@');
  if (domain && (domain.startsWith('.') || domain.startsWith('-') || domain.endsWith('-') || domain.endsWith('.'))) {
    return { valid: false, normalized: trimmed, error: 'Tên miền email không hợp lệ.', errorCode: 'emailInvalidDomain' };
  }
  if (!EMAIL_REGEX.test(trimmed)) {
    return { valid: false, normalized: trimmed, error: 'Định dạng email không hợp lệ (ví dụ: ten@domain.com).', errorCode: 'emailInvalidFormat' };
  }
  return { valid: true, normalized: trimmed };
}

/**
 * Kiểm định Số điện thoại di động Việt Nam (10 chữ số, đầu mạng 03, 05, 07, 08, 09).
 */
export function validatePhoneVN(raw: string, required = true): ValidationResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    if (!required) {
      return { valid: true, normalized: '' };
    }
    return { valid: false, normalized: '', error: 'Vui lòng nhập số điện thoại.', errorCode: 'phoneRequired' };
  }
  const normalized = normalizePhoneVN(trimmed);
  if (!/^\d+$/.test(normalized)) {
    return { valid: false, normalized, error: 'Số điện thoại chỉ được chứa chữ số.', errorCode: 'phoneDigitsOnly' };
  }
  if (normalized.length !== 10) {
    return { valid: false, normalized, error: 'Số điện thoại phải gồm đúng 10 chữ số.', errorCode: 'phoneInvalidLength' };
  }
  if (!PHONE_VN_REGEX.test(normalized)) {
    return { valid: false, normalized, error: 'Đầu số điện thoại Việt Nam không hợp lệ (phải là 03, 05, 07, 08 hoặc 09).', errorCode: 'phoneInvalidPrefix' };
  }
  return { valid: true, normalized };
}

/**
 * Kiểm định số liên hệ / hotline chi nhánh Việt Nam:
 * Hỗ trợ di động 10 số (03/05/07/08/09), số máy bàn 11 số (02x...) hoặc tổng đài 1800/1900.
 */
export function validateBranchContactVN(raw: string, required = true): ValidationResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    if (!required) {
      return { valid: true, normalized: '' };
    }
    return { valid: false, normalized: '', error: 'Vui lòng nhập số điện thoại liên hệ chi nhánh.' };
  }
  const normalized = normalizePhoneVN(trimmed);
  if (!/^\d+$/.test(normalized)) {
    return { valid: false, normalized, error: 'Số điện thoại liên hệ chỉ được chứa chữ số.' };
  }
  const isMobile = PHONE_VN_REGEX.test(normalized);
  const isLandline = /^02\d{9}$/.test(normalized);
  const isHotline = /^(1800|1900)\d{4,6}$/.test(normalized);
  if (!isMobile && !isLandline && !isHotline) {
    return {
      valid: false,
      normalized,
      error: 'Số liên hệ chi nhánh không hợp lệ (hỗ trợ di động 10 số, máy bàn 02x 11 số hoặc 1800/1900).',
    };
  }
  return { valid: true, normalized };
}

/**
 * Kiểm định ô nhập gộp "Email hoặc Số điện thoại" tại trang Đăng nhập.
 */
export function validateLoginIdentifier(raw: string): ValidationResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Vui lòng nhập Email hoặc Số điện thoại.', errorCode: 'identifierRequired' };
  }

  // Nếu chứa '@' -> kiểm tra theo chuẩn Email
  if (trimmed.includes('@')) {
    return validateEmail(trimmed);
  }

  // Nếu bắt đầu bằng số hoặc '+' (hoặc toàn số/khoảng trắng/gạch ngang) -> kiểm tra theo chuẩn SĐT VN
  if (/^[0-9+\s.-]+$/.test(trimmed)) {
    return validatePhoneVN(trimmed, true);
  }

  return {
    valid: false,
    normalized: trimmed,
    error: 'Vui lòng nhập đúng định dạng Email hoặc Số điện thoại (10 số).',
    errorCode: 'identifierInvalid',
  };
}
