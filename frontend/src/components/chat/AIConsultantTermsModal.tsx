// frontend/src/components/chat/AIConsultantTermsModal.tsx
/**
 * =========================================================================
 * MODAL THÔNG BÁO BẮT BUỘC ĐỌC NỘI QUY TRỢ LÝ DƯỢC SĨ AI (TỐI GIẢN - DỄ HIỂU)
 * - Ngôn ngữ đời thường, gần gũi, không từ viết tắt / thuật ngữ chuyên ngành
 * - Bôi đen toàn bộ các mục quan trọng (cấp cứu 115, không bán thuốc kê đơn...)
 * - Hiệu ứng mở khóa checkbox: Bắt buộc cuộn xuống dưới cùng mới được tích chọn
 * =========================================================================
 */

import React, { useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  Lock,
  Unlock,
  Check,
  ChevronDown,
  X,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import {
  AI_TERMS_VERSION,
  STORAGE_KEY_AI_TERMS_ACCEPTED,
  STORAGE_KEY_AI_TERMS_TIMESTAMP,
  STORAGE_KEY_AI_TERMS_AUDIT,
} from "../../constants/aiTerms";

export interface AIConsultantTermsModalProps {
  isOpen: boolean;
  onConfirm: (auditData: { version: string; acceptedAt: string }) => Promise<void> | void;
  onDecline: () => void;
  title?: string;
  forceReadMode?: boolean;
}

export const AIConsultantTermsModal: React.FC<AIConsultantTermsModalProps> = ({
  isOpen,
  onConfirm,
  onDecline,
  title,
}) => {
  const { t } = useTranslation("ai");
  const displayTitle = title || t("terms.defaultTitle");
  const [hasScrolledToBottom, setHasScrolledToBottom] = useState<boolean>(false);
  const [scrollProgress, setScrollProgress] = useState<number>(0);
  const [isAgreementChecked, setIsAgreementChecked] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [justUnlocked, setJustUnlocked] = useState<boolean>(false);
  const [shakeLocked, setShakeLocked] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Khởi tạo và thiết lập lại trạng thái mỗi khi mở modal
  useEffect(() => {
    if (isOpen) {
      setHasScrolledToBottom(false);
      setScrollProgress(0);
      setIsAgreementChecked(false);
      setIsSubmitting(false);
      setJustUnlocked(false);
      setShakeLocked(false);
      setSubmitError(null);

      const timer = setTimeout(() => {
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = 0;
        }
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  // Bắt sự kiện cuộn để phát hiện khi người dùng đã đọc đến đáy
  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const { scrollTop, scrollHeight, clientHeight } = el;
    const maxScroll = scrollHeight - clientHeight;

    if (maxScroll <= 0) {
      setHasScrolledToBottom(true);
      setScrollProgress(100);
      return;
    }

    const rawProgress = Math.round((scrollTop / maxScroll) * 100);
    const progress = Math.min(100, Math.max(0, rawProgress));
    setScrollProgress(progress);

    // Dung sai 20px để nhận diện chạm đáy chính xác
    if (scrollTop + clientHeight >= scrollHeight - 20) {
      if (!hasScrolledToBottom) {
        setHasScrolledToBottom(true);
        setJustUnlocked(true);
        setTimeout(() => setJustUnlocked(false), 2500);
      }
    }
  };

  // Cuộn mượt xuống đáy trang
  const scrollToBottom = () => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior: "smooth",
      });
    }
  };

  // Khi người dùng cố bấm vào ô checkbox lúc chưa cuộn xong
  const handleLockedBoxClick = () => {
    if (!hasScrolledToBottom) {
      setShakeLocked(true);
      setTimeout(() => setShakeLocked(false), 500);
      scrollToBottom();
    }
  };

  // Xác nhận chấp thuận nội quy
  const handleAccept = async () => {
    if (!hasScrolledToBottom || !isAgreementChecked || isSubmitting) return;

    setIsSubmitting(true);
    setSubmitError(null);
    const nowIso = new Date().toISOString();

    try {
      // Chỉ khi onConfirm (API xác nhận lên server) thành công mới ghi nhận vào Storage và đóng modal
      await onConfirm({
        version: AI_TERMS_VERSION,
        acceptedAt: nowIso,
      });

      localStorage.setItem(STORAGE_KEY_AI_TERMS_ACCEPTED, "true");
      localStorage.setItem(STORAGE_KEY_AI_TERMS_TIMESTAMP, nowIso);
      sessionStorage.setItem(STORAGE_KEY_AI_TERMS_ACCEPTED, "true");

      const existingLogsStr = localStorage.getItem(STORAGE_KEY_AI_TERMS_AUDIT);
      const existingLogs = existingLogsStr ? JSON.parse(existingLogsStr) : [];
      existingLogs.push({
        version: AI_TERMS_VERSION,
        acceptedAt: nowIso,
        userAgent: navigator.userAgent,
      });
      localStorage.setItem(STORAGE_KEY_AI_TERMS_AUDIT, JSON.stringify(existingLogs.slice(-20)));
    } catch (e: any) {
      console.warn("Không thể xác nhận điều khoản AI:", e);
      setSubmitError(getLocalizedErrorMessage(e, "ai:terms.submitError"));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-terms-title"
      className="fixed inset-0 z-60 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-150"
    >
      <style>{`
        @keyframes subtleShake {
          0%, 100% { transform: translateX(0); }
          25% { transform: translateX(-5px); }
          75% { transform: translateX(5px); }
        }
        .animate-subtle-shake {
          animation: subtleShake 0.35s ease-in-out;
        }
      `}</style>

      <div
        className="relative w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[88vh] sm:max-h-[84vh] animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Tối Giản (Minimalist Header) */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-white shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 border border-blue-100">
              <ShieldCheck size={18} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 id="ai-terms-title" className="text-sm sm:text-base font-bold text-slate-900">
                  {displayTitle}
                </h3>
                <span className="text-[10px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200/60">
                  {t("terms.safetyBadge")}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {t("terms.subtitle")}
              </p>
            </div>
          </div>
        </div>

        {/* Thanh Tiến Độ Đọc Siêu Mảnh (1.5px) */}
        <div className="h-0.5 w-full bg-slate-100 shrink-0">
          <div
            className={`h-full transition-all duration-150 ${hasScrolledToBottom ? "bg-emerald-500" : "bg-blue-600"
              }`}
            style={{ width: `${scrollProgress}%` }}
          />
        </div>

        {/* Khung Nội Dung Điều Khoản Cuộn (Ngôn ngữ đời thường, không từ viết tắt, bôi đen mục quan trọng) */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          tabIndex={0}
          aria-label={t("terms.contentAria")}
          className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 text-xs text-slate-700 leading-relaxed bg-white focus:outline-none"
        >
          {/* Lưu ý bản tiếng Việt là bản chính thức */}
          <div className="px-3 py-2 rounded-xl bg-amber-50/90 border border-amber-200 text-amber-900 text-[11px] font-medium leading-relaxed">
            {t("terms.languageNotice")}
          </div>

          {/* Điều 1 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-blue-100 text-blue-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                1
              </span>
              <span>{t("terms.article1.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article1.p1Before")} <strong>{t("terms.article1.p1Strong1")}</strong> {t("terms.article1.p1Middle")} <strong>{t("terms.article1.p1Strong2")}</strong>.
            </p>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article1.p2Prefix")} {t("terms.article1.p2Before")} <strong>{t("terms.article1.p2Strong1")}</strong> {t("terms.article1.p2Middle")} <strong>{t("terms.article1.p2Strong2")}</strong>.
            </p>
          </div>

          {/* Điều 2 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-rose-100 text-rose-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                2
              </span>
              <span>{t("terms.article2.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article2.p1Before")} <strong>{t("terms.article2.p1Strong")}</strong>:
            </p>
            <p className="pl-5.5 text-rose-700 font-semibold text-[11px] leading-relaxed">
              {t("terms.article2.p2Before")} <strong>{t("terms.article2.p2Strong1")}</strong> {t("terms.article2.p2Middle")} <strong>{t("terms.article2.p2Strong2")}</strong> {t("terms.article2.p2After")}
            </p>
          </div>

          {/* Điều 3 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-amber-100 text-amber-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                3
              </span>
              <span>{t("terms.article3.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article3.p1Before")} <strong>{t("terms.article3.p1Strong1")}</strong> {t("terms.article3.p1Middle")} <strong>{t("terms.article3.p1Strong2")}</strong>.
            </p>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article3.p2Before")} <strong>{t("terms.article3.p2Strong")}</strong>.
            </p>
          </div>

          {/* Điều 4 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-blue-100 text-blue-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                4
              </span>
              <span>{t("terms.article4.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article4.p1Before")} <strong>{t("terms.article4.p1Strong")}</strong>.
            </p>
            <p className="pl-5.5 text-amber-800 text-[11px] leading-relaxed">
              {t("terms.article4.p2Before")} <strong>{t("terms.article4.p2Strong")}</strong>.
            </p>
          </div>

          {/* Điều 5 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                5
              </span>
              <span>{t("terms.article5.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article5.p1Before")} <strong>{t("terms.article5.p1Strong")}</strong>.
            </p>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article5.p2Before")} <strong>{t("terms.article5.p2Strong")}</strong> {t("terms.article5.p2After")}
            </p>
          </div>

          {/* Điều 6 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                6
              </span>
              <span>{t("terms.article6.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article6.p1Before")} <strong>{t("terms.article6.p1Strong")}</strong> {t("terms.article6.p1After")}
            </p>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article6.p2Before")} <strong>{t("terms.article6.p2Strong")}</strong> {t("terms.article6.p2After")}
            </p>
          </div>

          {/* Điều 7 */}
          <div className="pb-3 border-b border-slate-100 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                7
              </span>
              <span>{t("terms.article7.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article7.p1Before")} <strong>{t("terms.article7.p1Strong")}</strong>.
            </p>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article7.p2Before")} <strong>{t("terms.article7.p2Strong1")}</strong>{t("terms.article7.p2Middle")} <strong>{t("terms.article7.p2Strong2")}</strong> {t("terms.article7.p2After")}
            </p>
          </div>

          {/* Điều 8 */}
          <div className="pb-2 space-y-1">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-rose-100 text-rose-700 font-bold text-[10px] flex items-center justify-center shrink-0">
                8
              </span>
              <span>{t("terms.article8.title")}</span>
            </h4>
            <p className="pl-5.5 text-slate-600 text-[11px] leading-relaxed">
              {t("terms.article8.p1Before")} <strong>{t("terms.article8.p1Strong")}</strong>:
            </p>
            <p className="pl-5.5 text-rose-700 font-semibold text-[11px] leading-relaxed">
              {t("terms.article8.p2Before")} <strong>{t("terms.article8.p2Strong1")}</strong> {t("terms.article8.p2Middle")} <strong>{t("terms.article8.p2Strong2")}</strong> {t("terms.article8.p2After")}
            </p>
          </div>

          {/* Điều 9: Miễn trừ trách nhiệm y tế & Xác nhận AI chỉ là công cụ hỗ trợ */}
          <div className="p-3.5 rounded-xl bg-amber-50/90 border border-amber-300 space-y-1.5 shadow-2xs">
            <h4 className="font-black text-amber-950 text-xs flex items-center gap-1.5">
              <span className="w-5 h-5 rounded-full bg-amber-200 text-amber-900 font-black text-[11px] flex items-center justify-center shrink-0">
                ⚖️
              </span>
              <span>{t("terms.article9.title")}</span>
            </h4>
            <p className="pl-6.5 text-amber-900 text-[11px] leading-relaxed">
              {t("terms.article9.p1Before")} <strong>{t("terms.article9.p1Strong1")}</strong>{t("terms.article9.p1Middle")} <strong>{t("terms.article9.p1Strong2")}</strong>.
            </p>
            <p className="pl-6.5 text-amber-950 font-bold text-[11px] leading-relaxed">
              {t("terms.article9.p2Before")} <strong>{t("terms.article9.p2Strong")}</strong> {t("terms.article9.p2After")}
            </p>
          </div>

          {/* Điểm neo chạm đáy */}
          <div className="pt-2 pb-1 text-center text-[11px] text-slate-400 italic select-none">
            {t("terms.endMarker")}
          </div>
        </div>

        {/* Nút hỗ trợ cuộn nhanh xuống đáy khi người dùng chưa đọc hết */}
        {!hasScrolledToBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-24 right-5 z-10 flex items-center gap-1 text-[11px] bg-slate-900/85 hover:bg-slate-900 text-white px-3 py-1.5 rounded-full shadow-md cursor-pointer transition-all active:scale-95"
          >
            <span>{t("terms.scrollDown")}</span>
            <ChevronDown size={13} />
          </button>
        )}

        {/* Footer Xác Nhận (Hiệu ứng mở khóa checkbox khi cuộn đến đáy) */}
        <div className="p-4 sm:p-5 bg-slate-50/70 border-t border-slate-100 shrink-0 space-y-3">
          {/* Ô Checkbox tương tác có hiệu ứng mở khóa */}
          <div
            onClick={handleLockedBoxClick}
            className={`p-3 rounded-xl border transition-all duration-300 flex items-start gap-3 select-none ${shakeLocked ? "animate-subtle-shake ring-2 ring-amber-400" : ""
              } ${!hasScrolledToBottom
                ? "bg-slate-100/70 border-dashed border-slate-300/80 cursor-not-allowed opacity-75"
                : isAgreementChecked
                  ? "bg-blue-50/60 border-blue-300 shadow-2xs"
                  : justUnlocked
                    ? "bg-emerald-50 border-emerald-400 ring-2 ring-emerald-300/60 scale-[1.01] shadow-xs"
                    : "bg-emerald-50/30 border-emerald-200 cursor-pointer hover:border-emerald-300"
              }`}
          >
            {/* Biểu tượng Checkbox / Khóa */}
            <div className="shrink-0 pt-0.5">
              {!hasScrolledToBottom ? (
                <div
                  className="w-4 h-4 rounded border border-slate-300 bg-slate-200 flex items-center justify-center text-slate-500 cursor-not-allowed"
                  title={t("terms.lockedTooltip")}
                >
                  <Lock size={10} />
                </div>
              ) : (
                <input
                  id="ai-terms-friendly-checkbox"
                  type="checkbox"
                  checked={isAgreementChecked}
                  onChange={(e) => setIsAgreementChecked(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 accent-blue-600 cursor-pointer transition"
                />
              )}
            </div>

            {/* Nội dung cam kết & Thông báo trạng thái */}
            <div className="flex-1 text-xs">
              <label
                htmlFor={hasScrolledToBottom ? "ai-terms-friendly-checkbox" : undefined}
                className={`font-medium leading-snug block ${hasScrolledToBottom
                    ? "text-slate-800 cursor-pointer"
                    : "text-slate-500 cursor-not-allowed"
                  }`}
              >
                {t("terms.checkboxPrefix")} <strong>{t("terms.checkboxStrong")}</strong>{t("terms.checkboxSuffix")}
              </label>

              {/* Tag trạng thái có hiệu ứng chuyển đổi */}
              <div className="mt-1">
                {!hasScrolledToBottom ? (
                  <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200/50">
                    <Lock size={10} />
                    <span>{t("terms.statusLocked")}</span>
                  </span>
                ) : justUnlocked ? (
                  <span className="inline-flex items-center gap-1 text-[10px] text-emerald-800 font-bold bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300 animate-in fade-in duration-300">
                    <Sparkles size={11} className="text-emerald-600" />
                    <span>{t("terms.statusJustUnlocked")}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 font-medium">
                    <Unlock size={10} />
                    <span>{t("terms.statusUnlocked")}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Thông báo lỗi nếu gửi API thất bại */}
          {submitError && (
            <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-600 text-xs flex items-center gap-1.5">
              <span>⚠️</span>
              <span>{submitError}</span>
            </div>
          )}

          {/* Nút Thao Tác Bắt Buộc: Duy nhất nút Xác Nhận (Tuyệt đối không có nút tắt hay từ chối) */}
          <div className="pt-1">
            <button
              type="button"
              onClick={handleAccept}
              disabled={!hasScrolledToBottom || !isAgreementChecked || isSubmitting}
              className={`w-full py-3 px-4 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-all shadow-md ${
                hasScrolledToBottom && isAgreementChecked && !isSubmitting
                  ? "bg-blue-600 hover:bg-blue-700 text-white shadow-blue-500/25 cursor-pointer active:scale-98"
                  : "bg-slate-100 text-slate-400 border border-slate-200/80 cursor-not-allowed"
              }`}
            >
              <Check size={16} />
              <span>{isSubmitting ? t("terms.submitting") : t("terms.confirmBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AIConsultantTermsModal;
