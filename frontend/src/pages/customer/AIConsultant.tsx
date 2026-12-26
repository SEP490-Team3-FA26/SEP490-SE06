import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Mic, Square, Sparkles, AlertTriangle, CheckCircle, ShoppingCart, Volume2, Info, ArrowRight, HeartPulse, Brain, RotateCcw, X, Send, ShieldCheck } from "lucide-react";
import { prescriptionService } from "../../services/sales/prescription.service";
import { cartService } from "../../services/sales/cart.service";
import { notifyAuthLoginRequired } from "../../utils/authEvents";
import { AIConsultantTermsModal } from "../../components/chat/AIConsultantTermsModal";
import { formatVND } from "../../i18n/format";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import {
  STORAGE_KEY_AI_TERMS_ACCEPTED,
  STORAGE_KEY_AI_TERMS_TIMESTAMP,
  AI_TERMS_VERSION,
} from "../../constants/aiTerms";

export function AIConsultant() {
  const { t, i18n } = useTranslation("ai");
  const [recording, setRecording] = useState(false);
  const [requestingMicrophone, setRequestingMicrophone] = useState(false);
  const [timer, setTimer] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);

  // Text Input
  const [inputMode, setInputMode] = useState<"voice" | "text">("voice");
  const [symptomsText, setSymptomsText] = useState("");

  // Results
  const [result, setResult] = useState<any>(null);
  const [successMessage, setSuccessMessage] = useState("");

  // Custom premium non-blocking alert modal state
  const [alertModal, setAlertModal] = useState<{ message: string; title?: string; onConfirm?: () => void } | null>(null);

  // Modal Thông báo Bắt buộc đọc Nội quy Dược sĩ AI khi mở chức năng
  const [showTermsModal, setShowTermsModal] = useState<boolean>(true);
  const [hasAcceptedTerms, setHasAcceptedTerms] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(STORAGE_KEY_AI_TERMS_ACCEPTED) === "true";
    } catch {
      return false;
    }
  });

  const showAlert = (message: string, title?: string, onConfirm?: () => void) => {
    setAlertModal({ message, title: title || t("consultant.defaultAlertTitle"), onConfirm });
  };

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const intervalRef = useRef<any>(null);
  const timerRef = useRef(0);

  // Timer counter
  useEffect(() => {
    if (recording) {
      intervalRef.current = setInterval(() => {
        setTimer((prev) => {
          const next = prev + 1;
          timerRef.current = next;
          return next;
        });
      }, 1000);
    } else {
      clearInterval(intervalRef.current);
    }
    return () => clearInterval(intervalRef.current);
  }, [recording]);

  useEffect(() => {
    return () => {
      clearInterval(intervalRef.current);
      if (mediaRecorderRef.current?.state === "recording") {
        mediaRecorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const startRecording = async () => {
    if (requestingMicrophone || loading || recording) return;

    if (!hasAcceptedTerms) {
      setShowTermsModal(true);
      setError(t("consultant.errors.mustAcceptTerms"));
      return;
    }

    setError("");
    setResult(null);
    setAudioBlob(null);
    setSuccessMessage("");
    setAlertModal(null);
    setTimer(0);
    timerRef.current = 0;
    audioChunksRef.current = [];
    setRequestingMicrophone(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      const supportedMimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
        .find((type) => MediaRecorder.isTypeSupported(type));
      const mediaRecorder = supportedMimeType
        ? new MediaRecorder(stream, { mimeType: supportedMimeType })
        : new MediaRecorder(stream);

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const recordedBlob = new Blob(audioChunksRef.current, {
          type: mediaRecorder.mimeType || "audio/webm",
        });

        if (timerRef.current < 1 || recordedBlob.size < 1000) {
          setAudioBlob(null);
          setError(t("consultant.errors.audioTooShort"));
        } else {
          setAudioBlob(recordedBlob);
        }

        stream.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      };

      mediaRecorder.onerror = () => {
        setRecording(false);
        setAudioBlob(null);
        setError(t("consultant.errors.recordFailed"));
        stream.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start();
      setRecording(true);
    } catch (err: any) {
      console.error(err);
      const denied = err?.name === "NotAllowedError" || err?.name === "SecurityError";
      setError(
        denied
          ? t("consultant.errors.micDenied")
          : t("consultant.errors.micUnavailable")
      );
    } finally {
      setRequestingMicrophone(false);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && recording) {
      mediaRecorderRef.current.stop();
      setRecording(false);
    }
  };

  const sendToAI = async () => {
    if (inputMode === "voice" && !audioBlob) return;
    if (inputMode === "text" && !symptomsText.trim()) return;

    if (!hasAcceptedTerms) {
      setShowTermsModal(true);
      setError(t("consultant.errors.mustAcceptTerms"));
      return;
    }

    setLoading(true);
    setError("");
    setResult(null);

    try {
      let data;
      if (inputMode === "voice") {
        const formData = new FormData();
        formData.append("audio", audioBlob!, "consultation_voice.webm");
        data = await prescriptionService.recommendPrescription(formData);
      } else {
        data = await prescriptionService.textConsult(symptomsText);
      }

      setResult(data);
    } catch (err: any) {
      console.error(err);
      setError(getLocalizedErrorMessage(err, "ai:consultant.errors.aiConnectError"));
    } finally {
      setLoading(false);
    }
  };

  const handleAddAllToCart = async () => {
    if (!result?.prescription?.recommended_drugs || !result?.inventory_status?.available) return;

    try {
      const availableList = result.inventory_status.available;
      const token = localStorage.getItem("token");
      let addedCount = 0;

      // Thêm các thuốc khả dụng vào giỏ hàng (hỗ trợ cả khách vãng lai và thành viên)
      for (const drug of result.prescription.recommended_drugs) {
        const invMatch = availableList.find((av: any) => av.name.toLowerCase() === drug.name.toLowerCase());
        if (invMatch && invMatch.stock > 0) {
          const medId = invMatch.id || invMatch._id;
          if (!medId) continue;
          try {
            await cartService.addProduct(invMatch, 1);
            addedCount++;
          } catch (err) {
            console.error("Error adding drug to cart:", err);
          }
        }
      }

      if (addedCount > 0) {
        setSuccessMessage(t("consultant.addedAllSuccess", { count: addedCount }));
      } else {
        setError(t("consultant.errors.addAllEmpty"));
      }
    } catch (err) {
      console.error(err);
      setError(t("consultant.errors.addCartError"));
    }
  };

  // Helper to check if a drug is available and in stock
  const getDrugStockInfo = (drugName: string) => {
    if (!result?.inventory_status?.available) return null;
    return result.inventory_status.available.find(
      (av: any) => av.name.toLowerCase() === drugName.toLowerCase()
    );
  };

  const formatTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainingSecs = secs % 60;
    return `${String(mins).padStart(2, "0")}:${String(remainingSecs).padStart(2, "0")}`;
  };

  return (
    <div className="flex flex-col gap-6 flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 animate-fade-in">
      {/* Notice Banner - Thông báo Nội quy Dược sĩ AI */}
      <div className="rounded-2xl bg-gradient-to-r from-blue-50/95 via-sky-50/95 to-indigo-50/95 border border-blue-200/90 p-3 sm:px-5 flex items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-2xs">
            <ShieldCheck size={18} />
          </div>
          <div className="text-xs text-slate-800">
            <span className="font-bold text-blue-950">{t("consultant.safetyLabel")}</span>
            <span className="text-slate-600 hidden sm:inline">{t("consultant.safetySummary")}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowTermsModal(true)}
          className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all shadow-2xs shrink-0 cursor-pointer"
        >
          {hasAcceptedTerms ? t("consultant.viewTermsBtn") : t("consultant.readTermsBtn")}
        </button>
      </div>

      {/* Premium Hero Banner (Đồng bộ format như CustomerShop.tsx) */}
      <div className="relative rounded-[28px] overflow-hidden bg-gradient-to-br from-slate-900 via-blue-950 to-blue-900 text-white p-8 sm:p-10 shadow-xl border border-white/5">
        <div className="absolute top-0 right-0 w-[450px] h-[450px] bg-gradient-to-tr from-blue-500/20 via-sky-400/15 to-sky-500/10 rounded-full blur-[100px] pointer-events-none"></div>

        <div className="relative z-10 max-w-3xl flex flex-col gap-4">
          <span className="px-4 py-1.5 bg-blue-500/10 border border-blue-500/20 rounded-full text-[10px] font-black tracking-widest uppercase self-start text-blue-400 flex items-center gap-2">
            <Brain size={14} className="text-blue-400" />
            {t("consultant.heroEyebrow")}
          </span>

          <h1 className="text-3xl sm:text-5xl font-black tracking-tight leading-[1.1]">
            {t("consultant.heroTitleLine1")} <br className="hidden sm:block" />
            {t("consultant.heroTitleLine2")}
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed font-semibold max-w-2xl">
            {t("consultant.heroSubtitle")}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Recording Widget (Premium Dark Theme Card) */}
        <div className="lg:col-span-5 bg-gradient-to-b from-slate-900 to-slate-950 text-white border border-slate-800 rounded-[28px] p-8 shadow-xl flex flex-col items-center justify-center text-center gap-6 relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/10 rounded-full filter blur-3xl pointer-events-none"></div>

          {/* Tabs */}
          <div className="flex w-full max-w-xs bg-slate-800/80 rounded-xl p-1 border border-slate-700/50 z-10">
            <button
              onClick={() => { setInputMode("voice"); setError(""); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${inputMode === "voice" ? "bg-blue-600 text-white shadow-md" : "text-slate-400 hover:text-white"}`}
            >
              {t("consultant.tabVoice")}
            </button>
            <button
              onClick={() => { setInputMode("text"); setError(""); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${inputMode === "text" ? "bg-blue-600 text-white shadow-md" : "text-slate-400 hover:text-white"}`}
            >
              {t("consultant.tabText")}
            </button>
          </div>

          {inputMode === "voice" ? (
            <>
              <div className="w-12 h-12 bg-slate-800 text-blue-400 rounded-xl flex items-center justify-center border border-slate-700/50 shadow-inner">
                <Volume2 size={22} />
              </div>

              <div className="flex flex-col gap-2">
                <h4 className="font-black text-white text-md tracking-tight">{t("consultant.voiceTitle")}</h4>
                <p className="text-xs text-slate-400 max-w-xs leading-relaxed font-semibold">
                  {t("consultant.voiceHint")}
                </p>
              </div>

              {/* Micro Animation / Waveform Wrapper */}
              <div className="relative flex items-center justify-center w-40 h-40">
                {recording && (
                  <>
                    <div className="absolute inset-0 bg-blue-500/20 rounded-full animate-ping opacity-45"></div>
                    <div className="absolute inset-4 bg-indigo-500/30 rounded-full animate-pulse opacity-75"></div>
                    <div className="absolute inset-8 bg-blue-500/30 rounded-full animate-pulse duration-1000 opacity-60"></div>
                  </>
                )}
                <button
                  type="button"
                  onClick={recording ? stopRecording : startRecording}
                  disabled={requestingMicrophone || loading}
                  aria-label={recording ? t("consultant.stopRecordingAria") : t("consultant.startRecordingAria")}
                  className={`relative z-10 w-24 h-24 rounded-full flex items-center justify-center shadow-xl transition-all duration-300 active:scale-95 border focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-300/50 disabled:cursor-wait disabled:opacity-70 ${recording
                    ? "bg-rose-500 border-rose-400 text-white shadow-rose-900/50 hover:bg-rose-600 cursor-pointer"
                    : "bg-gradient-to-tr from-blue-600 to-indigo-600 border-blue-500 text-white hover:shadow-blue-500/30 hover:scale-105 shadow-lg cursor-pointer"
                    }`}
                >
                  {requestingMicrophone ? (
                    <Loader2 size={30} className="animate-spin text-white" />
                  ) : recording ? (
                    <Square size={28} className="fill-white" />
                  ) : (
                    <Mic size={32} />
                  )}
                </button>
              </div>

              {recording && (
                <div className="flex h-7 items-center justify-center gap-1" aria-hidden="true">
                  {[12, 20, 28, 18, 24, 14, 22].map((height, index) => (
                    <span
                      key={index}
                      className="w-1 rounded-full bg-rose-400 animate-pulse"
                      style={{ height, animationDelay: `${index * 90}ms` }}
                    />
                  ))}
                </div>
              )}

              {/* Status and timer */}
              <div className="flex flex-col items-center gap-2">
                <span className={`text-2xl font-black font-mono tracking-wider ${recording ? "text-rose-400 animate-pulse" : "text-blue-400 drop-shadow-[0_0_8px_rgba(59,130,246,0.5)]"}`}>
                  {formatTime(timer)}
                </span>
                <span className={`rounded-full px-3 py-1 text-[10px] font-black uppercase tracking-widest ${recording
                  ? "bg-rose-500/15 text-rose-300 border border-rose-500/20"
                  : audioBlob
                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/20"
                    : "bg-slate-800 text-slate-400 border border-slate-700"
                  }`}>
                  {requestingMicrophone
                    ? t("consultant.statusOpeningMic")
                    : recording
                      ? t("consultant.statusRecording")
                      : audioBlob
                        ? t("consultant.statusRecorded")
                        : t("consultant.statusIdle")}
                </span>
              </div>

              {error && (
                <div className="bg-rose-950/50 text-rose-300 border border-rose-900/50 rounded-2xl p-4 text-[11px] font-bold leading-normal w-full shadow-inner">
                  <div className="flex items-center gap-2 justify-center mb-1">
                    <AlertTriangle size={14} className="text-rose-400" />
                    <span>{t("consultant.errorHeader")}</span>
                  </div>
                  {error}
                </div>
              )}

              {/* Submit action button */}
              {audioBlob && !recording && (
                <div className="grid w-full grid-cols-[auto_1fr] gap-2">
                  <button
                    type="button"
                    onClick={startRecording}
                    disabled={loading || requestingMicrophone}
                    className="rounded-2xl border border-slate-700 bg-slate-800 px-4 py-3.5 text-slate-200 transition hover:border-slate-600 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                    aria-label={t("consultant.reRecordAria")}
                  >
                    <RotateCcw size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={sendToAI}
                    disabled={loading}
                    className="w-full bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-500 text-white py-3.5 rounded-2xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-blue-500/10 hover:shadow-blue-500/20 transition-all cursor-pointer transform hover:-translate-y-0.5 active:translate-y-0"
                  >
                    <Loader2 size={14} className={loading ? "animate-spin" : "animate-pulse"} />
                    {loading ? t("consultant.analyzingBtn") : t("consultant.analyzeBtn")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="w-full flex flex-col items-center gap-4 z-10 animate-fade-in">
              <div className="flex flex-col gap-2 w-full text-center mb-2">
                <h4 className="font-black text-white text-md tracking-tight">{t("consultant.textTitle")}</h4>
                <p className="text-xs text-slate-400 leading-relaxed font-semibold">
                  {t("consultant.textHint")}
                </p>
              </div>
              <textarea
                value={symptomsText}
                onChange={(e) => setSymptomsText(e.target.value)}
                placeholder={t("consultant.textPlaceholder")}
                className="w-full bg-slate-800/80 border border-slate-700 rounded-2xl p-4 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent min-h-[160px] resize-none"
                disabled={loading}
              />
              <button
                type="button"
                onClick={sendToAI}
                disabled={loading || !symptomsText.trim()}
                className="w-full bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-500 text-white py-3.5 rounded-2xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-blue-500/10 hover:shadow-blue-500/20 transition-all cursor-pointer transform hover:-translate-y-0.5 active:translate-y-0"
              >
                {loading ? <Loader2 size={14} className="animate-spin text-white" /> : <Send size={14} />}
                {loading ? t("consultant.sendingBtn") : t("consultant.sendBtn")}
              </button>
            </div>
          )}
        </div>

        {/* Right: AI suggestion display */}
        <div className="lg:col-span-7 flex flex-col gap-6 w-full">

          {/* Instructions when empty */}
          {!loading && !result && !error && (
            <div className="bg-gradient-to-b from-blue-50/20 to-indigo-50/10 border-2 border-dashed border-slate-200 rounded-[28px] p-12 text-center flex flex-col items-center justify-center min-h-[380px] shadow-sm">
              <div className="w-16 h-16 rounded-2xl bg-indigo-50 text-indigo-500 flex items-center justify-center mb-4 shadow-inner">
                <Sparkles size={32} className="animate-pulse" />
              </div>
              <h3 className="font-black text-slate-800 text-md">{t("consultant.emptyTitle")}</h3>
              <p className="text-slate-400 text-xs mt-2 max-w-sm leading-relaxed font-semibold">
                {t("consultant.emptyDesc")}
              </p>
            </div>
          )}

          {/* Loading state */}
          {loading && (
            <div className="bg-white border border-slate-200 rounded-[28px] p-8 flex flex-col items-center justify-center min-h-[380px] gap-6 shadow-sm">
              <Loader2 size={44} className="animate-spin text-emerald-600" />

              <div className="flex flex-col gap-4 w-full max-w-xs font-semibold">
                <h3 className="font-black text-slate-800 text-sm uppercase tracking-wider text-center">{t("consultant.loadingTitle")}</h3>
                <div className="flex flex-col gap-2.5 text-xs text-slate-500">
                  <div className="flex items-center gap-2">
                    <div className="w-5 h-5 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center text-[10px] font-bold">1</div>
                    <span>{t("consultant.loadingStep1")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-5 h-5 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center text-[10px] font-bold">2</div>
                    <span>{t("consultant.loadingStep2")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-5 h-5 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center text-[10px] font-bold">3</div>
                    <span>{t("consultant.loadingStep3")}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Success messages */}
          {successMessage && (
            <div className="bg-sky-50 border border-sky-200 rounded-2xl p-4 text-sky-800 text-xs font-semibold flex items-center gap-2.5 shadow-sm animate-fade-in animate-pulse">
              <CheckCircle size={18} className="text-sky-500 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Results display */}
          {result && (
            <div className="flex flex-col gap-6 animate-fade-in">

              {/* Box A: Transcript */}
              <div className="bg-white border border-slate-200 rounded-[24px] p-6 shadow-sm hover:shadow-md transition-shadow">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-2">
                  {inputMode === "voice" ? t("consultant.transcriptVoiceLabel") : t("consultant.transcriptTextLabel")}
                </span>
                <div className="relative bg-slate-50 p-4 rounded-2xl border border-slate-100/80 font-sans italic text-slate-700 text-xs leading-relaxed">
                  <span className="text-2xl text-blue-200 absolute top-0 left-2 font-serif">“</span>
                  <p className="pl-5 pr-2">{result.transcribed_text || symptomsText}</p>
                </div>
              </div>

              {/* Box B: Diagnosed symptoms & Recommended drugs */}
              <div className="bg-white border border-slate-200 rounded-[24px] p-6 shadow-sm flex flex-col gap-6">

                {/* Header of Prescription */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <span className="text-[10px] font-black text-blue-600 uppercase tracking-widest block mb-0.5">{t("consultant.resultEyebrow")}</span>
                    <h3 className="font-black text-slate-900 text-md tracking-tight">{t("consultant.resultTitle")}</h3>
                  </div>

                  {result.prescription?.recommended_drugs?.length > 0 && (
                    <button
                      onClick={handleAddAllToCart}
                      className="px-5 py-3 bg-blue-600 hover:bg-blue-700 text-white font-black text-xs uppercase tracking-wider rounded-xl transition-all shadow-md shadow-blue-100 flex items-center justify-center gap-2 cursor-pointer transform hover:-translate-y-0.5 active:translate-y-0 shrink-0"
                    >
                      <ShoppingCart size={13} /> {t("consultant.addAllBtn")}
                    </button>
                  )}
                </div>

                {/* Diagnostics */}
                <div className="flex flex-col gap-2 font-sans bg-blue-50/30 p-4 rounded-2xl border border-blue-100/50">
                  <div className="text-xs text-slate-700 font-semibold flex items-center gap-1.5 flex-wrap">
                    <span className="text-slate-400 font-bold">{t("consultant.symptomsLabel")}</span>
                    <span className="px-2.5 py-1 bg-blue-100 text-blue-800 text-[10px] font-black rounded-lg uppercase tracking-wider">
                      {result.prescription?.patient_symptoms || t("consultant.symptomsUnknown")}
                    </span>
                  </div>
                </div>

                {/* Warnings Section from LLM */}
                {result.prescription?.warnings && (
                  <div className="bg-amber-50/50 border border-amber-200 rounded-2xl p-4 text-xs font-semibold text-amber-900 flex items-start gap-3 shadow-inner">
                    <AlertTriangle size={18} className="text-amber-500 shrink-0 mt-0.5" />
                    <div className="flex flex-col gap-0.5">
                      <span className="font-extrabold text-[10px] uppercase tracking-wider text-amber-700">{t("consultant.warningsTitle")}</span>
                      <p className="leading-relaxed">{result.prescription.warnings}</p>
                    </div>
                  </div>
                )}

                {/* Suggested Drugs List */}
                <div className="flex flex-col gap-4">
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{t("consultant.drugListLabel")}</span>

                  {result.prescription?.recommended_drugs && result.prescription.recommended_drugs.length > 0 ? (
                    <div className="flex flex-col gap-4">
                      {result.prescription.recommended_drugs.map((drug: any, idx: number) => {
                        const stockInfo = getDrugStockInfo(drug.name);
                        const isAvailable = !!stockInfo;
                        const hasStock = stockInfo && stockInfo.stock > 0;

                        return (
                          <div
                            key={idx}
                            className={`border rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all duration-300 transform hover:scale-[1.01] ${isAvailable && hasStock
                              ? "bg-white border-slate-200 shadow-sm hover:shadow-md hover:border-blue-200"
                              : "bg-slate-50 border-slate-200/85 opacity-70"
                              }`}
                          >
                            <div className="flex items-start gap-4 max-w-[75%]">
                              {/* Pill Icon / Place Holder */}
                              <div className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border ${isAvailable && hasStock
                                ? "bg-blue-50 text-blue-600 border-blue-100"
                                : "bg-slate-100 text-slate-400 border-slate-200"
                                }`}>
                                <HeartPulse size={22} className={isAvailable && hasStock ? "animate-pulse" : ""} />
                              </div>

                              <div className="flex flex-col gap-1">
                                <div className="flex items-center gap-2.5 flex-wrap">
                                  <span className="font-black text-slate-800 text-xs">{drug.name}</span>
                                  {isAvailable && hasStock ? (
                                    <span className="px-2 py-0.5 bg-sky-100 text-sky-800 text-[8px] font-black rounded-md font-sans uppercase tracking-wider">{t("consultant.inStockBadge")}</span>
                                  ) : (
                                    <span className="px-2 py-0.5 bg-slate-200 text-slate-700 text-[8px] font-black rounded-md font-sans uppercase tracking-wider">{t("consultant.outOfStockBadge")}</span>
                                  )}
                                </div>
                                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">{t("consultant.activeIngredientLabel", { name: drug.active_ingredient })}</span>
                                <div className="mt-1.5 flex flex-col gap-0.5 bg-slate-50 p-2.5 rounded-lg border border-slate-100 text-xs">
                                  <span className="text-slate-600 font-semibold"><span className="text-slate-400 font-bold">{t("consultant.dosageLabel")}</span> {drug.dosage}</span>
                                  <span className="text-slate-600 font-semibold"><span className="text-slate-400 font-bold">{t("consultant.usageLabel")}</span> {drug.usage}</span>
                                </div>
                              </div>
                            </div>

                            <div className="shrink-0 flex sm:flex-col items-center sm:items-end justify-between sm:justify-center gap-3 border-t sm:border-t-0 border-slate-100 pt-3 sm:pt-0">
                              {isAvailable ? (
                                <div className="text-left sm:text-right">
                                  <span className="text-[10px] font-extrabold text-slate-400 block uppercase tracking-wider">{t("consultant.stockLabel", { count: stockInfo.stock })}</span>
                                  <span className="font-black text-sm text-blue-600">{formatVND(stockInfo.price, i18n.resolvedLanguage)}</span>
                                </div>
                              ) : (
                                <div className="text-left sm:text-right">
                                  <span className="text-[10px] font-extrabold text-slate-400 block uppercase tracking-wider">{t("consultant.notInStockLabel")}</span>
                                  <span className="font-black text-sm text-slate-400">---</span>
                                </div>
                              )}

                              {isAvailable && hasStock && (
                                <button
                                  onClick={async () => {
                                    const medId = stockInfo.id || stockInfo._id;

                                    if (!medId) {
                                      showAlert(
                                        t("consultant.errors.unsyncedCodeMsg"),
                                        t("consultant.errors.unsyncedCodeTitle")
                                      );
                                      return;
                                    }

                                    try {
                                      await cartService.addProduct(stockInfo, 1);
                                      setSuccessMessage(t("consultant.addedOneSuccess", { name: drug.name }));
                                    } catch (err: any) {
                                      console.error(err);
                                      showAlert(getLocalizedErrorMessage(err, "ai:consultant.errors.addCartError"));
                                    }
                                  }}
                                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-[10px] uppercase tracking-wider flex items-center gap-1.5 shadow-sm active:scale-95 cursor-pointer hover:shadow-md transition-all"
                                >
                                  <ShoppingCart size={12} /> {t("consultant.addBtn")}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-4 bg-slate-50 text-slate-500 border border-slate-100 rounded-xl text-xs font-semibold text-center">
                      {t("consultant.noDrugsFound")}
                    </div>
                  )}
                </div>
              </div>

            </div>
          )}

        </div>
      </div>

      {/* Premium Generic Alert Modal */}
      {alertModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-[3px] p-4 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-alert-title"
          onClick={() => setAlertModal(null)}
        >
          <div
            className="relative bg-white rounded-3xl p-8 max-w-sm w-full shadow-2xl border border-slate-100 flex flex-col items-center text-center animate-scale-up"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setAlertModal(null)}
              className="absolute right-4 top-4 rounded-full p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              aria-label={t("consultant.closeAlertAria")}
            >
              <X size={18} />
            </button>
            <div className="w-16 h-16 rounded-2xl bg-blue-50 text-[#0d6efd] flex items-center justify-center mb-5 border border-blue-100 shadow-inner animate-pulse">
              <Info size={28} />
            </div>

            <h3 id="ai-alert-title" className="text-md font-black text-slate-800 tracking-tight mb-2">
              {alertModal.title || t("consultant.defaultAlertTitle")}
            </h3>
            <p className="text-slate-500 text-xs font-semibold leading-relaxed max-w-xs mb-6">
              {alertModal.message}
            </p>

            <button
              onClick={() => {
                if (alertModal.onConfirm) {
                  alertModal.onConfirm();
                }
                setAlertModal(null);
              }}
              className="w-full px-5 py-3 bg-[#0d6efd] hover:bg-[#0a58ca] text-white font-bold text-xs uppercase tracking-wider rounded-xl shadow-md shadow-blue-500/10 transition-all cursor-pointer"
            >
              {t("consultant.agreeBtn")}
            </button>
          </div>
        </div>
      )}

      {/* Modal Bắt Buộc Đọc Nội Quy Khi Mở AI Consultant */}
      <AIConsultantTermsModal
        isOpen={showTermsModal}
        onConfirm={async (auditData) => {
          // Bắt buộc gọi API xác nhận lên server thành công mới mở giao diện tư vấn
          await prescriptionService.acceptAITerms(auditData);
          setHasAcceptedTerms(true);
          setShowTermsModal(false);
        }}
        onDecline={() => {
          setShowTermsModal(false);
          if (!hasAcceptedTerms) {
            setError(t("consultant.errors.mustAcceptTermsDecline"));
          }
        }}
      />
    </div>
  );
}
