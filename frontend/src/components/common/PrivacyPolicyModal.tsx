// frontend/src/components/common/PrivacyPolicyModal.tsx
/**
 * =========================================================================
 * MODAL QUY ĐỊNH BẢO MẬT THÔNG TIN NGƯỜI DÙNG & DỮ LIỆU Y TẾ
 * Tuân thủ Nghị định 13/2023/NĐ-CP và Chuẩn Thực hành tốt Nhà thuốc (GPP)
 * Thiết kế tối giản, sạch sẽ, ngôn ngữ đời thường, dễ đọc, dễ hiểu
 * Chú thích mã nguồn: Tiếng Việt 100%
 * =========================================================================
 */

import React from "react";
import { ShieldCheck, X, Check, Lock, PhoneCall } from "lucide-react";
import { useTranslation } from "react-i18next";

export interface PrivacyPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAccept?: () => void;
}

export const PrivacyPolicyModal: React.FC<PrivacyPolicyModalProps> = ({
  isOpen,
  onClose,
  onAccept,
}) => {
  const { t } = useTranslation("auth");
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl bg-white rounded-2xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[88vh] animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Modal Tối Giản */}
        <div className="px-6 py-4.5 border-b border-slate-100 flex items-center justify-between bg-white shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 border border-blue-100">
              <ShieldCheck size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 id="privacy-modal-title" className="text-base sm:text-lg font-bold text-slate-900">
                  {t("privacy.title")}
                </h3>
                <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200/60">
                  {t("privacy.badge")}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {t("privacy.subtitle")}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t("privacy.closeAria")}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        {/* Nội Dung Quy Định Chi Tiết */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs sm:text-sm text-slate-700 leading-relaxed bg-white">
          {/* Thông báo bản tiếng Việt là bản chính thức */}
          <div className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium leading-relaxed">
            {t("privacy.languageNotice")}
          </div>

          {/* Lời mở đầu cam kết */}
          <div className="p-4 rounded-2xl bg-blue-50/60 border border-blue-100 text-blue-900 flex items-start gap-3">
            <Lock size={18} className="text-blue-600 shrink-0 mt-0.5" />
            <p className="text-xs sm:text-xs leading-relaxed">
              {t("privacy.introBeforeStrong1")} <strong>{t("privacy.introStrong1")}</strong> {t("privacy.introMiddle")} <strong>{t("privacy.introStrong2")}</strong> {t("privacy.introAnd")} <strong>{t("privacy.introStrong3")}</strong>.
            </p>
          </div>

          {/* Điều 1: Mục đích thu thập */}
          <div className="pb-4 border-b border-slate-100 space-y-1.5">
            <h4 className="font-bold text-slate-900 text-xs sm:text-sm flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-700 font-bold text-xs flex items-center justify-center shrink-0">
                1
              </span>
              <span>{t("privacy.section1.title")}</span>
            </h4>
            <p className="pl-7 text-slate-600 text-xs leading-relaxed">
              {t("privacy.section1.desc")}
            </p>
            <ul className="pl-11 list-disc space-y-1 text-slate-600 text-xs">
              <li>{t("privacy.section1.item1")}</li>
              <li>{t("privacy.section1.item2")}</li>
              <li>{t("privacy.section1.item3")}</li>
            </ul>
          </div>

          {/* Điều 2: Cam kết không chia sẻ với bên thứ ba */}
          <div className="pb-4 border-b border-slate-100 space-y-1.5">
            <h4 className="font-bold text-slate-900 text-xs sm:text-sm flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 font-bold text-xs flex items-center justify-center shrink-0">
                2
              </span>
              <span>{t("privacy.section2.title")}</span>
            </h4>
            <p className="pl-7 text-slate-600 text-xs leading-relaxed">
              {t("privacy.section2.p1Before")} <strong>{t("privacy.section2.p1Strong")}</strong> {t("privacy.section2.p1After")}
            </p>
            <p className="pl-7 text-slate-600 text-xs leading-relaxed">
              {t("privacy.section2.p2")}
            </p>
          </div>

          {/* Điều 3: Tiêu chuẩn mã hóa và lưu trữ an toàn */}
          <div className="pb-4 border-b border-slate-100 space-y-1.5">
            <h4 className="font-bold text-slate-900 text-xs sm:text-sm flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-amber-100 text-amber-700 font-bold text-xs flex items-center justify-center shrink-0">
                3
              </span>
              <span>{t("privacy.section3.title")}</span>
            </h4>
            <p className="pl-7 text-slate-600 text-xs leading-relaxed">
              {t("privacy.section3.desc")}
            </p>
            <ul className="pl-11 list-disc space-y-1 text-slate-600 text-xs">
              <li>{t("privacy.section3.item1Before")} <strong>{t("privacy.section3.item1Strong")}</strong>.</li>
              <li>{t("privacy.section3.item2Before")} <strong>{t("privacy.section3.item2Strong")}</strong>.</li>
              <li>{t("privacy.section3.item3")}</li>
            </ul>
          </div>

          {/* Điều 4: Quyền của chủ thể dữ liệu */}
          <div className="pb-4 border-b border-slate-100 space-y-1.5">
            <h4 className="font-bold text-slate-900 text-xs sm:text-sm flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-sky-100 text-sky-700 font-bold text-xs flex items-center justify-center shrink-0">
                4
              </span>
              <span>{t("privacy.section4.title")}</span>
            </h4>
            <p className="pl-7 text-slate-600 text-xs leading-relaxed">
              {t("privacy.section4.desc")}
            </p>
            <ul className="pl-11 list-disc space-y-1 text-slate-600 text-xs">
              <li>{t("privacy.section4.item1Before")} <strong>{t("privacy.section4.item1Strong")}</strong>.</li>
              <li>{t("privacy.section4.item2")}</li>
              <li>{t("privacy.section4.item3")}</li>
            </ul>
          </div>

          {/* Điều 5: Kênh liên hệ */}
          <div className="space-y-1.5">
            <h4 className="font-bold text-slate-900 text-xs sm:text-sm flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-purple-100 text-purple-700 font-bold text-xs flex items-center justify-center shrink-0">
                5
              </span>
              <span>{t("privacy.section5.title")}</span>
            </h4>
            <p className="pl-7 text-slate-600 text-xs leading-relaxed">
              {t("privacy.section5.desc")}
            </p>
            <div className="pl-7 pt-1 flex flex-wrap gap-4 text-xs font-semibold text-slate-700">
              <span className="flex items-center gap-1.5 text-blue-600">
                <PhoneCall size={14} /> {t("privacy.section5.hotline")}
              </span>
              <span className="text-slate-500">
                {t("privacy.section5.hours")}
              </span>
            </div>
          </div>
        </div>

        {/* Footer Thao Tác */}
        <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
          >
            {t("privacy.close")}
          </button>

          <button
            type="button"
            onClick={() => {
              if (onAccept) onAccept();
              onClose();
            }}
            className="px-5 py-2.5 rounded-xl bg-[#0057cd] hover:bg-[#00419e] text-white text-xs sm:text-sm font-bold shadow-md hover:shadow-lg transition-all flex items-center gap-2 cursor-pointer active:scale-95"
          >
            <Check size={16} />
            <span>{t("privacy.accept")}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default PrivacyPolicyModal;

