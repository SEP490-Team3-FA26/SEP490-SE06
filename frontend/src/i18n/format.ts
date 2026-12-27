// Tiện ích định dạng ngày, số và tiền tệ VND bằng Intl theo ngôn ngữ hiện tại.
// Cho phép truyền tham số lng tường minh để các component dùng chung khóa cứng 'vi' khi enableI18n=false.

export type SupportedLng = 'vi' | 'en';

export function resolveIntlLocale(lng?: string): string {
  return lng && lng.toLowerCase().startsWith('en') ? 'en-US' : 'vi-VN';
}

export function normalizeSupportedLng(lng?: string | null): SupportedLng {
  if (!lng) return 'vi';
  return lng.toLowerCase().startsWith('en') ? 'en' : 'vi';
}

/**
 * Định dạng số theo locale tương ứng (vi-VN hoặc en-US).
 */
export function formatNumber(
  value: number,
  lng?: string,
  options?: Intl.NumberFormatOptions,
): string {
  const safeNum = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat(resolveIntlLocale(lng), options).format(safeNum);
}

/**
 * Định dạng tiền tệ Việt Nam Đồng (giữ nguyên đơn vị VND ở cả hai ngôn ngữ).
 */
export function formatVND(value: number, lng?: string): string {
  const safeNum = Number.isFinite(value) ? value : 0;
  const locale = resolveIntlLocale(lng);
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(safeNum);
}

/**
 * Định dạng ngày (dd/MM/yyyy ở vi-VN, MMM d, yyyy ở en-US hoặc tùy biến qua options).
 */
export function formatDate(
  input: Date | string | number | null | undefined,
  lng?: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (input === null || input === undefined || input === '') return '—';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(
    resolveIntlLocale(lng),
    options || { day: '2-digit', month: '2-digit', year: 'numeric' },
  ).format(date);
}

/**
 * Định dạng ngày giờ đầy đủ theo locale.
 */
export function formatDateTime(
  input: Date | string | number | null | undefined,
  lng?: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (input === null || input === undefined || input === '') return '—';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(
    resolveIntlLocale(lng),
    options || {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    },
  ).format(date);
}
