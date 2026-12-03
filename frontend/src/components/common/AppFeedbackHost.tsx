import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';
import {
  dismissToast,
  FeedbackState,
  FeedbackTone,
  resolveCurrentDialog,
  subscribeFeedback,
} from '../../utils/feedback';

const TONE_STYLES: Record<
  FeedbackTone,
  {
    iconBg: string;
    iconText: string;
    confirmBtn: string;
  }
> = {
  info: {
    iconBg: 'bg-blue-50',
    iconText: 'text-[#0057cd]',
    confirmBtn: 'bg-[#0057cd] hover:bg-[#00419e]',
  },
  success: {
    iconBg: 'bg-emerald-50',
    iconText: 'text-emerald-600',
    confirmBtn: 'bg-emerald-600 hover:bg-emerald-700',
  },
  warning: {
    iconBg: 'bg-amber-50',
    iconText: 'text-amber-600',
    confirmBtn: 'bg-amber-600 hover:bg-amber-700',
  },
  danger: {
    iconBg: 'bg-rose-50',
    iconText: 'text-rose-600',
    confirmBtn: 'bg-rose-600 hover:bg-rose-700',
  },
};

function ToneIcon({ tone, size = 20 }: { tone: FeedbackTone; size?: number }) {
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={size} />;
    case 'warning':
      return <AlertTriangle size={size} />;
    case 'danger':
      return <ShieldAlert size={size} />;
    case 'info':
    default:
      return <Info size={size} />;
  }
}

export function AppFeedbackHost() {
  const [feedback, setFeedback] = useState<FeedbackState>({ toasts: [], dialogs: [] });

  useEffect(() => {
    return subscribeFeedback(setFeedback);
  }, []);

  const activeDialog = feedback.dialogs[0];
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!activeDialog) return;

    confirmButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        resolveCurrentDialog(false, activeDialog.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeDialog]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <>
      {/* Toast Stack */}
      {feedback.toasts.length > 0 && (
        <div
          className="fixed top-4 right-4 z-[999999] flex w-full max-w-sm flex-col gap-2 pointer-events-none px-4 sm:px-0"
          aria-live="polite"
        >
          {feedback.toasts.map((toast) => {
            const style = TONE_STYLES[toast.tone];
            return (
              <div
                key={toast.id}
                className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl"
                role="status"
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${style.iconBg} ${style.iconText}`}
                >
                  <ToneIcon tone={toast.tone} size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  {toast.title && <p className="text-xs font-bold text-slate-900">{toast.title}</p>}
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{toast.message}</p>
                </div>
                <button
                  type="button"
                  aria-label="Đóng thông báo"
                  onClick={() => dismissToast(toast.id)}
                  className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                >
                  <X size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Dialog Modal */}
      {activeDialog && (
        <div
          className="fixed inset-0 z-[999998] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
          role="presentation"
          onClick={() => resolveCurrentDialog(false, activeDialog.id)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="app-feedback-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${TONE_STYLES[activeDialog.tone].iconBg} ${TONE_STYLES[activeDialog.tone].iconText}`}
                >
                  <ToneIcon tone={activeDialog.tone} size={20} />
                </div>
                <div className="min-w-0">
                  <h2 id="app-feedback-dialog-title" className="text-base font-bold text-slate-900">
                    {activeDialog.title}
                  </h2>
                  <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                    {activeDialog.message}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp thoại"
                onClick={() => resolveCurrentDialog(false, activeDialog.id)}
                className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              {activeDialog.mode === 'confirm' && (
                <button
                  type="button"
                  onClick={() => resolveCurrentDialog(false, activeDialog.id)}
                  className="rounded-xl px-4 py-2.5 text-xs font-bold text-slate-600 transition-colors hover:bg-slate-100"
                >
                  {activeDialog.cancelText}
                </button>
              )}
              <button
                ref={confirmButtonRef}
                type="button"
                onClick={() => resolveCurrentDialog(true, activeDialog.id)}
                className={`rounded-xl px-4 py-2.5 text-xs font-bold text-white shadow-sm transition-colors ${TONE_STYLES[activeDialog.tone].confirmBtn}`}
              >
                {activeDialog.confirmText}
              </button>
            </div>
          </div>
        </div>
      )}
    </>,
    document.body
  );
}
