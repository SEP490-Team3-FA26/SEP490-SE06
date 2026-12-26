// Cấu hình i18next cho giao diện khách hàng (song ngữ Việt / Anh).
// Quy tắc nhận diện ngôn ngữ:
// 1. Ưu tiên giá trị đã lưu trong localStorage ('i18nextLng').
// 2. Nếu chưa lưu: trình duyệt tiếng Việt ('vi' / 'vi-*') -> 'vi', ngôn ngữ khác -> 'en'.
// 3. Thiếu key hoặc giá trị không hợp lệ -> fallback về 'vi'.

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import viCommon from './locales/vi/common.json';
import enCommon from './locales/en/common.json';
import viLanding from './locales/vi/landing.json';
import enLanding from './locales/en/landing.json';
import viShop from './locales/vi/shop.json';
import enShop from './locales/en/shop.json';
import viProduct from './locales/vi/product.json';
import enProduct from './locales/en/product.json';
import viCart from './locales/vi/cart.json';
import enCart from './locales/en/cart.json';
import viCheckout from './locales/vi/checkout.json';
import enCheckout from './locales/en/checkout.json';
import viOrders from './locales/vi/orders.json';
import enOrders from './locales/en/orders.json';
import viAccount from './locales/vi/account.json';
import enAccount from './locales/en/account.json';
import viWishlist from './locales/vi/wishlist.json';
import enWishlist from './locales/en/wishlist.json';
import viFeedback from './locales/vi/feedback.json';
import enFeedback from './locales/en/feedback.json';
import viAuth from './locales/vi/auth.json';
import enAuth from './locales/en/auth.json';
import viAi from './locales/vi/ai.json';
import enAi from './locales/en/ai.json';
import viMedical from './locales/vi/medical.json';
import enMedical from './locales/en/medical.json';
import { SupportedLng } from './format';

export const LANGUAGE_STORAGE_KEY = 'i18nextLng';

/**
 * Chuẩn hóa ngôn ngữ trình duyệt theo yêu cầu:
 * chỉ tiếng Việt ('vi' / 'vi-*') -> 'vi', mọi ngôn ngữ khác -> 'en'.
 */
export function resolveBrowserLanguage(browserLanguages?: readonly string[] | string | null): SupportedLng {
  if (!browserLanguages) return 'vi';
  const candidates = Array.isArray(browserLanguages) ? browserLanguages : [browserLanguages];
  const first = candidates.find((item) => typeof item === 'string' && item.trim().length > 0);
  if (!first) return 'vi';
  return first.trim().toLowerCase().startsWith('vi') ? 'vi' : 'en';
}

// Bộ nhận diện tùy chỉnh cho trường hợp localStorage chưa có lựa chọn của người dùng
const browserViOrEnDetector = {
  name: 'browserViOrEn',
  lookup(): SupportedLng | undefined {
    if (typeof navigator === 'undefined') return 'vi';
    const langs = navigator.languages?.length ? navigator.languages : navigator.language;
    return resolveBrowserLanguage(langs);
  },
};

const languageDetector = new LanguageDetector();
languageDetector.addDetector(browserViOrEnDetector);

export const resources = {
  vi: {
    common: viCommon,
    landing: viLanding,
    shop: viShop,
    product: viProduct,
    cart: viCart,
    checkout: viCheckout,
    orders: viOrders,
    account: viAccount,
    wishlist: viWishlist,
    feedback: viFeedback,
    auth: viAuth,
    ai: viAi,
    medical: viMedical,
  },
  en: {
    common: enCommon,
    landing: enLanding,
    shop: enShop,
    product: enProduct,
    cart: enCart,
    checkout: enCheckout,
    orders: enOrders,
    account: enAccount,
    wishlist: enWishlist,
    feedback: enFeedback,
    auth: enAuth,
    ai: enAi,
    medical: enMedical,
  },
} as const;

export const defaultNS = 'common';

function syncDocumentLanguage(lng: string) {
  if (typeof document === 'undefined') return;
  const resolved: SupportedLng = lng.toLowerCase().startsWith('en') ? 'en' : 'vi';
  document.documentElement.lang = resolved;
  const title = i18n.t('appTitle', { ns: 'common', lng: resolved });
  if (title && title !== 'appTitle') {
    document.title = title;
  }
}

i18n
  .use(languageDetector)
  .use(initReactI18next)
  .init({
    resources,
    defaultNS,
    ns: ['common', 'landing', 'shop', 'product', 'cart', 'checkout', 'orders', 'account', 'wishlist', 'feedback', 'auth', 'ai', 'medical'],
    supportedLngs: ['vi', 'en'],
    fallbackLng: 'vi',
    load: 'languageOnly',
    interpolation: {
      // React đã tự escape XSS nên tắt escape mặc định của i18next
      escapeValue: false,
    },
    detection: {
      order: ['localStorage', 'browserViOrEn'],
      caches: ['localStorage'],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
    },
  });

// Đồng bộ <html lang> và <title> ngay khi khởi tạo và mỗi khi người dùng đổi ngôn ngữ
syncDocumentLanguage(i18n.resolvedLanguage || i18n.language || 'vi');
i18n.on('languageChanged', (lng) => {
  syncDocumentLanguage(lng);
});

export default i18n;
