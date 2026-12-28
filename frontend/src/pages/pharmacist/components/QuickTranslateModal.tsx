import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Globe,
  Loader2,
  Mic,
  RotateCcw,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useRealtimeTranslation } from '../../../hooks/useRealtimeTranslation';

interface QuickTranslateModalProps {
  open: boolean;
  onClose: () => void;
  onTransferSymptoms?: (symptomTextVi: string, sessionId: string) => void;
}

export const QuickTranslateModal: React.FC<QuickTranslateModalProps> = ({
  open,
  onClose,
  onTransferSymptoms,
}) => {
  const {
    session,
    messages,
    customerLanguage,
    isTranslating,
    recordingRole,
    autoSpeak,
    setAutoSpeak,
    error,
    clearError,
    lastRedFlags,
    startNewSession,
    sendText,
    startRecording,
    stopRecordingAndTranslate,
    speakText,
  } = useRealtimeTranslation(open);

  const [customerInput, setCustomerInput] = useState('');
  const [pharmacistInput, setPharmacistInput] = useState('');

  if (!open) return null;

  const handleSendCustomer = async () => {
    if (!customerInput.trim()) return;
    const ok = await sendText(customerInput, 'customer');
    if (ok) setCustomerInput('');
  };

  const handleSendPharmacist = async () => {
    if (!pharmacistInput.trim()) return;
    const ok = await sendText(pharmacistInput, 'pharmacist');
    if (ok) setPharmacistInput('');
  };

  const handleTransfer = () => {
    if (!onTransferSymptoms || !session?.symptomSummaryVi) return;
    onTransferSymptoms(session.symptomSummaryVi, session.sessionId);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
      <div className="bg-white w-full max-w-4xl max-h-[90vh] rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-gradient-to-r from-sky-700 to-teal-600 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Globe size={22} />
            <div>
              <h3 className="font-bold text-base">Phiên dịch nhanh tại quầy thuốc</h3>
              <p className="text-xs text-sky-100">
                Khách nước ngoài ↔ Dược sĩ Việt Nam (Real-time AI)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold bg-white/15 border border-white/30 text-white rounded-lg px-2.5 py-1.5">
              EN ↔ VI
            </span>
            <button
              onClick={() => setAutoSpeak(!autoSpeak)}
              title={autoSpeak ? 'Tắt tự đọc bản dịch' : 'Bật tự đọc bản dịch'}
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
            >
              {autoSpeak ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>
            <button
              onClick={() => startNewSession(customerLanguage)}
              title="Phiên mới"
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
            >
              <RotateCcw size={18} />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-white/20 transition-colors cursor-pointer"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Red Flag Banner */}
        {lastRedFlags.length > 0 && (
          <div className="px-5 py-2.5 bg-rose-50 border-b border-rose-200 flex items-start gap-2 text-rose-800 text-sm">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-rose-600" />
            <div>
              <span className="font-bold">Cảnh báo cờ đỏ y tế: </span>
              {lastRedFlags.join(' • ')}
            </div>
          </div>
        )}

        {/* Error Banner */}
        {error && (
          <div className="px-5 py-2 bg-amber-50 border-b border-amber-200 flex items-center justify-between text-amber-800 text-xs">
            <span>{error}</span>
            <button onClick={clearError} className="font-semibold underline cursor-pointer">
              Đóng
            </button>
          </div>
        )}

        {/* Conversation Feed */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50 min-h-[260px]">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 py-10 text-center">
              <Globe size={36} className="mb-2 opacity-50" />
              <p className="text-sm font-medium text-slate-600">
                Nhấn Micro Khách hoặc Micro Dược sĩ để bắt đầu hội thoại hai chiều.
              </p>
              <p className="text-xs mt-1">
                Hỗ trợ phiên dịch y tế hai chiều Tiếng Anh ↔ Tiếng Việt.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const isCustomer = msg.speakerRole === 'customer';
              return (
                <div
                  key={msg._id}
                  className={`flex flex-col ${isCustomer ? 'items-start' : 'items-end'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-2.5 shadow-xs border ${
                      isCustomer
                        ? 'bg-white border-sky-200 text-slate-800'
                        : 'bg-teal-600 border-teal-700 text-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3 mb-1">
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wide ${
                          isCustomer ? 'text-sky-600' : 'text-teal-100'
                        }`}
                      >
                        {isCustomer
                          ? `Khách (${msg.sourceLang.toUpperCase()}) → Việt`
                          : `Dược sĩ (VI) → ${msg.targetLang.toUpperCase()}`}
                      </span>
                      <button
                        onClick={() => speakText(msg.translatedText, msg.targetLang)}
                        className={`p-1 rounded hover:bg-black/10 cursor-pointer ${
                          isCustomer ? 'text-slate-500' : 'text-white'
                        }`}
                        title="Nghe bản dịch"
                      >
                        <Volume2 size={14} />
                      </button>
                    </div>
                    <p
                      className={`text-xs mb-1 ${
                        isCustomer ? 'text-slate-500' : 'text-teal-100'
                      }`}
                    >
                      {msg.originalText}
                    </p>
                    <p className="text-base font-semibold leading-snug">{msg.translatedText}</p>
                    {msg.detectedAllergies?.length > 0 && (
                      <div className="mt-1.5 text-xs font-semibold px-2 py-0.5 rounded bg-rose-100 text-rose-800 inline-block">
                        ⚠ Dị ứng: {msg.detectedAllergies.join(', ')}
                      </div>
                    )}
                    {msg.needsRxWarning && (
                      <div className="mt-1.5 ml-1 text-xs font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-800 inline-block">
                        Rx: Thuốc kê đơn
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          {isTranslating && (
            <div className="flex items-center gap-2 text-xs text-sky-700 font-medium px-2">
              <Loader2 size={14} className="animate-spin" />
              Đang nhận diện và dịch thuật y tế...
            </div>
          )}
        </div>

        {/* Input Controls */}
        <div className="p-4 border-t border-slate-200 bg-white grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Khách nói / gõ */}
          <div className="flex items-center gap-2 bg-sky-50 border border-sky-200 rounded-xl p-2">
            <button
              onClick={() =>
                recordingRole === 'customer'
                  ? stopRecordingAndTranslate()
                  : startRecording('customer')
              }
              disabled={isTranslating}
              className={`shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-white transition-all cursor-pointer ${
                recordingRole === 'customer'
                  ? 'bg-rose-500 animate-pulse'
                  : 'bg-sky-600 hover:bg-sky-700'
              }`}
              title="Khách nói"
            >
              {recordingRole === 'customer' ? <Square size={16} /> : <Mic size={18} />}
            </button>
            <input
              type="text"
              value={customerInput}
              onChange={(e) => setCustomerInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendCustomer()}
              placeholder="Khách nhập triệu chứng / tên thuốc..."
              className="flex-1 bg-transparent text-sm outline-none text-slate-800"
            />
            <button
              onClick={handleSendCustomer}
              disabled={isTranslating || !customerInput.trim()}
              className="p-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
            >
              <Send size={15} />
            </button>
          </div>

          {/* Dược sĩ nói / gõ */}
          <div className="flex items-center gap-2 bg-teal-50 border border-teal-200 rounded-xl p-2">
            <button
              onClick={() =>
                recordingRole === 'pharmacist'
                  ? stopRecordingAndTranslate()
                  : startRecording('pharmacist')
              }
              disabled={isTranslating}
              className={`shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-white transition-all cursor-pointer ${
                recordingRole === 'pharmacist'
                  ? 'bg-rose-500 animate-pulse'
                  : 'bg-teal-600 hover:bg-teal-700'
              }`}
              title="Dược sĩ nói tiếng Việt"
            >
              {recordingRole === 'pharmacist' ? <Square size={16} /> : <Mic size={18} />}
            </button>
            <input
              type="text"
              value={pharmacistInput}
              onChange={(e) => setPharmacistInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendPharmacist()}
              placeholder="Dược sĩ nhập lời tư vấn tiếng Việt..."
              className="flex-1 bg-transparent text-sm outline-none text-slate-800"
            />
            <button
              onClick={handleSendPharmacist}
              disabled={isTranslating || !pharmacistInput.trim()}
              className="p-2 rounded-lg bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-40 cursor-pointer"
            >
              <Send size={15} />
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-2.5 bg-slate-100 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <span>
            Bản dịch AI chỉ hỗ trợ giao tiếp; dược sĩ chịu trách nhiệm chuyên môn khi cấp phát thuốc.
          </span>
          {onTransferSymptoms && session?.symptomSummaryVi && (
            <button
              onClick={handleTransfer}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-700 text-white font-semibold hover:bg-sky-800 cursor-pointer"
            >
              Đưa triệu chứng sang AI tư vấn thuốc
              <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
