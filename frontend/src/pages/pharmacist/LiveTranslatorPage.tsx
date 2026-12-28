import React, { useState } from 'react';
import {
  AlertTriangle,
  FlipVertical2,
  Globe,
  Loader2,
  Mic,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useRealtimeTranslation } from '../../hooks/useRealtimeTranslation';

/**
 * Trang phiên dịch toàn màn hình 2 mặt (Counter Split-View) dành cho quầy thuốc.
 * Hỗ trợ nút Xoay 180° ở khung khách nước ngoài để đặt máy tính bảng giữa quầy.
 */
export const LiveTranslatorPage: React.FC = () => {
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
    endCurrentSession,
    speakText,
  } = useRealtimeTranslation();

  const [flipCustomerPanel, setFlipCustomerPanel] = useState(false);
  const [customerInput, setCustomerInput] = useState('');
  const [pharmacistInput, setPharmacistInput] = useState('');

  const latestCustomerMessage = [...messages].reverse().find((m) => m.speakerRole === 'customer');
  const latestPharmacistMessage = [...messages].reverse().find((m) => m.speakerRole === 'pharmacist');

  const handleCustomerSubmit = async () => {
    if (!customerInput.trim()) return;
    const ok = await sendText(customerInput, 'customer');
    if (ok) setCustomerInput('');
  };

  const handlePharmacistSubmit = async () => {
    if (!pharmacistInput.trim()) return;
    const ok = await sendText(pharmacistInput, 'pharmacist');
    if (ok) setPharmacistInput('');
  };

  return (
    <div className="min-h-[calc(100vh-80px)] flex flex-col gap-4 p-4 md:p-6 bg-slate-100">
      {/* Thanh công cụ trên cùng */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-600 text-white flex items-center justify-center">
            <Globe size={22} />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              Phiên dịch quầy thuốc thời gian thực
            </h1>
            <p className="text-xs text-slate-500">
              {session
                ? `Mã phiên: ${session.sessionId} • ${session.status === 'ACTIVE' ? 'Đang hoạt động' : 'Đã kết thúc'}`
                : 'Chọn ngôn ngữ hoặc nhấn Micro để bắt đầu phiên mới'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center px-3 py-2 rounded-xl text-sm font-bold bg-sky-50 border border-sky-200 text-sky-800">
            English (EN) ↔ Tiếng Việt (VI)
          </span>

          <button
            onClick={() => setFlipCustomerPanel((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-semibold border transition-colors cursor-pointer ${
              flipCustomerPanel
                ? 'bg-sky-600 text-white border-sky-600'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <FlipVertical2 size={16} />
            Xoay 180°
          </button>

          <button
            onClick={() => setAutoSpeak((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {autoSpeak ? <Volume2 size={16} className="text-teal-600" /> : <VolumeX size={16} />}
            {autoSpeak ? 'Tự đọc: Bật' : 'Tự đọc: Tắt'}
          </button>

          <button
            onClick={() => startNewSession(customerLanguage)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-semibold bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw size={15} />
            Phiên mới
          </button>

          {session?.status === 'ACTIVE' && (
            <button
              onClick={endCurrentSession}
              className="px-3 py-2 rounded-xl text-sm font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer"
            >
              Kết thúc phiên
            </button>
          )}
        </div>
      </div>

      {/* Banner cảnh báo lỗi & cờ đỏ */}
      {error && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 flex items-center justify-between text-sm">
          <span>{error}</span>
          <button onClick={clearError} className="font-bold underline cursor-pointer">
            Đóng
          </button>
        </div>
      )}

      {lastRedFlags.length > 0 && (
        <div className="bg-rose-600 text-white rounded-xl px-4 py-3 flex items-start gap-2.5 shadow-sm">
          <AlertTriangle size={20} className="shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-bold uppercase tracking-wide">Cảnh báo cờ đỏ y tế (Red-Flag)</p>
            <p>{lastRedFlags.join(' • ')}</p>
          </div>
        </div>
      )}

      {/* Split-View 2 mặt */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Mặt 1: KHÁCH NƯỚC NGOÀI */}
        <section
          className={`bg-white rounded-2xl border-2 border-sky-200 shadow-sm flex flex-col overflow-hidden transition-transform ${
            flipCustomerPanel ? 'rotate-180' : ''
          }`}
        >
          <div className="px-5 py-3 bg-sky-600 text-white flex items-center justify-between">
            <span className="font-bold text-sm uppercase tracking-wide">
              Customer / Khách nước ngoài
            </span>
            <span className="text-xs font-semibold bg-white/20 px-2.5 py-0.5 rounded-full">
              {customerLanguage.toUpperCase()}
            </span>
          </div>

          <div className="flex-1 p-6 flex flex-col justify-center min-h-[240px]">
            {latestPharmacistMessage ? (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-sky-600 uppercase">
                  Pharmacist says / Dược sĩ nói:
                </p>
                <p className="text-2xl md:text-3xl font-bold text-slate-900 leading-snug">
                  {latestPharmacistMessage.translatedText}
                </p>
                <button
                  onClick={() =>
                    speakText(
                      latestPharmacistMessage.translatedText,
                      latestPharmacistMessage.targetLang,
                    )
                  }
                  className="inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-lg bg-sky-50 text-sky-700 text-sm font-semibold hover:bg-sky-100 cursor-pointer"
                >
                  <Volume2 size={16} />
                  Listen / Nghe lại
                </button>
              </div>
            ) : (
              <p className="text-lg text-slate-400 text-center">
                Tap the microphone below and describe your pain or medicine.
              </p>
            )}
          </div>

          <div className="p-4 border-t border-sky-100 bg-sky-50/70 flex items-center gap-3">
            <button
              onClick={() =>
                recordingRole === 'customer'
                  ? stopRecordingAndTranslate()
                  : startRecording('customer')
              }
              disabled={isTranslating}
              className={`shrink-0 w-14 h-14 rounded-full flex items-center justify-center text-white shadow-md transition-all cursor-pointer ${
                recordingRole === 'customer'
                  ? 'bg-rose-500 animate-pulse scale-105'
                  : 'bg-sky-600 hover:bg-sky-700'
              }`}
              title="Customer speak"
            >
              {recordingRole === 'customer' ? <Square size={22} /> : <Mic size={24} />}
            </button>
            <input
              type="text"
              value={customerInput}
              onChange={(e) => setCustomerInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCustomerSubmit()}
              placeholder="Type your symptoms or medicine name..."
              className="flex-1 bg-white border border-sky-200 rounded-xl px-4 py-3 text-base outline-none focus:ring-2 focus:ring-sky-400"
            />
            <button
              onClick={handleCustomerSubmit}
              disabled={isTranslating || !customerInput.trim()}
              className="p-3 rounded-xl bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
            >
              <Send size={20} />
            </button>
          </div>
        </section>

        {/* Mặt 2: DƯỢC SĨ VIỆT NAM */}
        <section className="bg-white rounded-2xl border-2 border-teal-200 shadow-sm flex flex-col overflow-hidden">
          <div className="px-5 py-3 bg-teal-600 text-white flex items-center justify-between">
            <span className="font-bold text-sm uppercase tracking-wide">
              Dược sĩ Việt Nam (Tiếng Việt)
            </span>
            {isTranslating && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <Loader2 size={14} className="animate-spin" />
                Đang dịch...
              </span>
            )}
          </div>

          <div className="flex-1 p-6 flex flex-col justify-center min-h-[240px] space-y-4">
            {latestCustomerMessage ? (
              <div className="space-y-3">
                <p className="text-xs font-semibold text-teal-700 uppercase">
                  Khách hàng vừa nói ({latestCustomerMessage.sourceLang.toUpperCase()}):
                </p>
                <p className="text-sm text-slate-500 italic">
                  "{latestCustomerMessage.originalText}"
                </p>
                <p className="text-2xl font-bold text-slate-900 leading-snug">
                  {latestCustomerMessage.translatedText}
                </p>

                {latestCustomerMessage.detectedAllergies?.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold">
                    Dị ứng ghi nhận: {latestCustomerMessage.detectedAllergies.join(', ')}
                  </div>
                )}

                {latestCustomerMessage.needsRxWarning && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm font-semibold inline-flex items-center gap-1.5">
                    <ShieldAlert size={16} />
                    Cảnh báo GPP: Có nhắc đến thuốc kê đơn (Rx) — cần đơn bác sĩ hợp lệ.
                  </div>
                )}

                {latestCustomerMessage.medicalTerms?.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {latestCustomerMessage.medicalTerms.map((term, idx) => (
                      <span
                        key={idx}
                        className="text-xs px-2.5 py-1 rounded-full bg-teal-50 border border-teal-200 text-teal-800 font-medium"
                      >
                        {term.original} → <strong>{term.translated}</strong>
                      </span>
                    ))}
                  </div>
                )}

                {latestCustomerMessage.suggestedFollowUp && (
                  <button
                    onClick={() => setPharmacistInput(latestCustomerMessage.suggestedFollowUp || '')}
                    className="text-left text-xs px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 hover:bg-teal-50 hover:border-teal-300 cursor-pointer"
                  >
                    <strong>Gợi ý hỏi thêm:</strong> {latestCustomerMessage.suggestedFollowUp} (nhấn để điền)
                  </button>
                )}
              </div>
            ) : (
              <p className="text-lg text-slate-400 text-center">
                Nội dung dịch tiếng Việt của khách sẽ hiển thị lớn tại đây.
              </p>
            )}
          </div>

          <div className="p-4 border-t border-teal-100 bg-teal-50/70 flex items-center gap-3">
            <button
              onClick={() =>
                recordingRole === 'pharmacist'
                  ? stopRecordingAndTranslate()
                  : startRecording('pharmacist')
              }
              disabled={isTranslating}
              className={`shrink-0 w-14 h-14 rounded-full flex items-center justify-center text-white shadow-md transition-all cursor-pointer ${
                recordingRole === 'pharmacist'
                  ? 'bg-rose-500 animate-pulse scale-105'
                  : 'bg-teal-600 hover:bg-teal-700'
              }`}
              title="Dược sĩ nói tiếng Việt"
            >
              {recordingRole === 'pharmacist' ? <Square size={22} /> : <Mic size={24} />}
            </button>
            <input
              type="text"
              value={pharmacistInput}
              onChange={(e) => setPharmacistInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handlePharmacistSubmit()}
              placeholder="Nhập lời tư vấn, liều dùng bằng tiếng Việt..."
              className="flex-1 bg-white border border-teal-200 rounded-xl px-4 py-3 text-base outline-none focus:ring-2 focus:ring-teal-400"
            />
            <button
              onClick={handlePharmacistSubmit}
              disabled={isTranslating || !pharmacistInput.trim()}
              className="p-3 rounded-xl bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-40 cursor-pointer"
            >
              <Send size={20} />
            </button>
          </div>
        </section>
      </div>

      {/* Lịch sử hội thoại */}
      {messages.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <h2 className="text-sm font-bold text-slate-800 mb-3">
            Lịch sử phiên hiện tại ({messages.length} lượt)
          </h2>
          <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
            {messages.map((m) => (
              <div
                key={m._id}
                className="text-sm flex items-start justify-between gap-3 px-3 py-2 rounded-xl bg-slate-50 border border-slate-100"
              >
                <div>
                  <span
                    className={`text-[11px] font-bold uppercase mr-2 ${
                      m.speakerRole === 'customer' ? 'text-sky-700' : 'text-teal-700'
                    }`}
                  >
                    {m.speakerRole === 'customer' ? 'Khách' : 'Dược sĩ'}
                  </span>
                  <span className="text-slate-500">{m.originalText}</span>
                  <span className="mx-2 text-slate-300">→</span>
                  <span className="font-semibold text-slate-900">{m.translatedText}</span>
                </div>
                <button
                  onClick={() => speakText(m.translatedText, m.targetLang)}
                  className="shrink-0 p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  title="Nghe lại"
                >
                  <Volume2 size={15} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Disclaimer chuyên môn GPP */}
      <footer className="text-center text-xs text-slate-500">
        Bản dịch AI chỉ hỗ trợ giao tiếp; dược sĩ chịu trách nhiệm chuyên môn khi cấp phát thuốc (đặc biệt thuốc kê đơn Rx).
      </footer>
    </div>
  );
};

export default LiveTranslatorPage;
