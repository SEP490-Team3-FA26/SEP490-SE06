// Tiện ích chuyển đổi thông báo lỗi API theo ngôn ngữ hiện tại.
// - Khi lng = 'vi': giữ nguyên thông báo gốc từ backend (nếu rỗng thì dùng câu fallback tiếng Việt).
// - Khi lng = 'en': ưu tiên map theo errorCode, nếu không có thì map theo HTTP status + câu fallback tiếng Anh.

import i18n from './index';
import { normalizeSupportedLng } from './format';

export interface ApiErrorLike {
  code?: string;
  message?: string;
  status?: number;
  response?: {
    status?: number;
    data?: {
      message?: string | string[];
      errorCode?: string;
      code?: string;
      error?: string;
    };
  };
}

const HTTP_STATUS_KEY_MAP: Record<number, string> = {
  400: 'errors.badRequest',
  401: 'errors.unauthorized',
  403: 'errors.forbidden',
  404: 'errors.notFound',
  409: 'errors.conflict',
  429: 'errors.tooManyRequests',
};

function extractApiMessage(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as ApiErrorLike;
  const dataMsg = e.response?.data?.message;
  if (Array.isArray(dataMsg)) {
    return dataMsg.filter((item) => typeof item === 'string' && item.trim()).join('; ');
  }
  if (typeof dataMsg === 'string' && dataMsg.trim()) return dataMsg.trim();
  if (typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  return '';
}

function extractErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as ApiErrorLike;
  const raw = e.response?.data?.errorCode || e.response?.data?.code || '';
  return typeof raw === 'string' ? raw.trim().toUpperCase() : '';
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as ApiErrorLike;
  const status = e.response?.status ?? e.status;
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined;
}

/**
 * Trả về thông báo lỗi thân thiện theo ngôn ngữ người dùng.
 * Không sửa backend; chỉ map ở tầng hiển thị frontend.
 */
export function getLocalizedErrorMessage(
  err: unknown,
  fallbackKey?: string,
  lngOverride?: string,
): string {
  const lng = normalizeSupportedLng(lngOverride || i18n.resolvedLanguage || i18n.language);
  const t = i18n.getFixedT(lng, 'common');
  const apiMessage = extractApiMessage(err);

  // Tiếng Việt: ưu tiên giữ nguyên thông báo gốc từ backend
  if (lng === 'vi') {
    if (apiMessage) return apiMessage;
    if (fallbackKey && i18n.exists(fallbackKey, { lng: 'vi' })) {
      return i18n.t(fallbackKey, { lng: 'vi' });
    }
    return t('errors.unknown');
  }

  // Tiếng Anh: ưu tiên map theo mã lỗi nghiệp vụ nếu có
  const errorCode = extractErrorCode(err);
  if (errorCode) {
    const codeKey = `errors.codes.${errorCode}`;
    if (i18n.exists(codeKey, { ns: 'common', lng: 'en' })) {
      return t(codeKey);
    }
  }

  // Lỗi mạng hoặc timeout của Axios
  if (err && typeof err === 'object') {
    const axiosCode = (err as ApiErrorLike).code;
    if (axiosCode === 'ECONNABORTED') return t('errors.timeout');
    if (axiosCode === 'ERR_NETWORK') return t('errors.network');
  }

  // Map theo HTTP status
  const status = extractHttpStatus(err);
  if (status !== undefined) {
    if (HTTP_STATUS_KEY_MAP[status]) {
      return t(HTTP_STATUS_KEY_MAP[status]);
    }
    if (status >= 500 && status <= 599) {
      return t('errors.serverError');
    }
  }

  // Fallback cụ thể theo màn hình (nếu có) hoặc câu tiếng Anh chung
  if (fallbackKey && i18n.exists(fallbackKey, { lng: 'en' })) {
    return i18n.t(fallbackKey, { lng: 'en' });
  }
  return t('errors.unknown');
}
