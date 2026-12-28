// Nút chuyển đổi ngôn ngữ VI / EN dùng ở header khách hàng và trang landing.
// Có đầy đủ aria-label và aria-pressed phục vụ khả năng truy cập (a11y).

import React from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { normalizeSupportedLng, SupportedLng } from '../../i18n/format';

export interface LanguageSwitcherProps {
  className?: string;
  compact?: boolean;
  variant?: 'light' | 'onPrimary';
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  className = '',
  compact = false,
  variant = 'light',
}) => {
  const { i18n, t } = useTranslation('common');
  const currentLng: SupportedLng = normalizeSupportedLng(i18n.resolvedLanguage || i18n.language);

  const handleSelect = (lng: SupportedLng) => {
    if (lng !== currentLng) {
      void i18n.changeLanguage(lng);
    }
  };

  const isOnPrimary = variant === 'onPrimary';

  return (
    <div
      role="group"
      aria-label={t('language.switchLabel')}
      className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 shrink-0 ${
        isOnPrimary
          ? 'border-white/25 bg-[#0047a5]'
          : 'border-slate-200 bg-white/90 shadow-xs'
      } ${className}`}
    >
      {!compact && (
        <Globe
          size={13}
          className={`ml-1.5 mr-0.5 shrink-0 ${isOnPrimary ? 'text-sky-200' : 'text-slate-400'}`}
          aria-hidden="true"
        />
      )}
      <button
        type="button"
        onClick={() => handleSelect('vi')}
        aria-label={t('language.switchToVi')}
        aria-pressed={currentLng === 'vi'}
        className={`rounded-full px-2 py-1 text-[11px] font-bold leading-none transition-colors cursor-pointer ${
          currentLng === 'vi'
            ? isOnPrimary
              ? 'bg-white text-[#0057cd] shadow-2xs'
              : 'bg-[#0057cd] text-white shadow-2xs'
            : isOnPrimary
              ? 'text-sky-100 hover:bg-white/15 hover:text-white'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
        }`}
      >
        {t('language.vi')}
      </button>
      <button
        type="button"
        onClick={() => handleSelect('en')}
        aria-label={t('language.switchToEn')}
        aria-pressed={currentLng === 'en'}
        className={`rounded-full px-2 py-1 text-[11px] font-bold leading-none transition-colors cursor-pointer ${
          currentLng === 'en'
            ? isOnPrimary
              ? 'bg-white text-[#0057cd] shadow-2xs'
              : 'bg-[#0057cd] text-white shadow-2xs'
            : isOnPrimary
              ? 'text-sky-100 hover:bg-white/15 hover:text-white'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
        }`}
      >
        {t('language.en')}
      </button>
    </div>
  );
};

export default LanguageSwitcher;
