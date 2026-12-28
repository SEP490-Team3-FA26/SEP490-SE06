import { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import {
  SupportedLanguage,
  TranslationMessageItem,
  TranslationSessionItem,
  translationService,
} from '../services/ai/translation.service';

// Chỉ hỗ trợ cặp ngôn ngữ Tiếng Anh ↔ Tiếng Việt
const DEFAULT_LANGUAGES: SupportedLanguage[] = [
  { code: 'en', name: 'Tiếng Anh', native_name: 'English', bcp47: 'en-US' },
];

export const getBcp47ByLang = (code: string, list: SupportedLanguage[]): string => {
  const found = list.find((l) => l.code === code);
  if (found?.bcp47) return found.bcp47;
  return code === 'vi' ? 'vi-VN' : 'en-US';
};

export function useRealtimeTranslation(enabled = true) {
  const [languages, setLanguages] = useState<SupportedLanguage[]>(DEFAULT_LANGUAGES);
  const [session, setSession] = useState<TranslationSessionItem | null>(null);
  const [messages, setMessages] = useState<TranslationMessageItem[]>([]);
  const [customerLanguage, setCustomerLanguage] = useState<string>('en');
  const [isInitializing, setIsInitializing] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [recordingRole, setRecordingRole] = useState<'customer' | 'pharmacist' | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRedFlags, setLastRedFlags] = useState<string[]>([]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const socketRef = useRef<Socket | null>(null);
  const sessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    sessionIdRef.current = session?.sessionId || null;
  }, [session?.sessionId]);

  // Phát giọng đọc bằng Web SpeechSynthesis (chỉ trong tab trình duyệt, không dùng Notification OS)
  const speakText = useCallback(
    (text: string, langCode: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) {
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = getBcp47ByLang(langCode, languages);
        utterance.rate = 0.95;
        window.speechSynthesis.speak(utterance);
      } catch {
        // Bỏ qua an toàn nếu trình duyệt không hỗ trợ giọng đọc cho ngôn ngữ này
      }
    },
    [languages],
  );

  // Chỉ nạp danh sách ngôn ngữ khi tính năng dịch trực tiếp đang mở
  useEffect(() => {
    if (!enabled) return;
    translationService
      .getLanguages()
      .then((res) => {
        if (res?.success && Array.isArray(res.languages) && res.languages.length > 0) {
          setLanguages(res.languages.filter((l) => l.code !== 'vi'));
        }
      })
      .catch(() => {
        // Giữ danh sách chuẩn mặc định khi khởi tạo chưa xong
      });
  }, [enabled]);

  // Chỉ mở kết nối Socket.IO khi đang sử dụng màn hình/modal phiên dịch live
  useEffect(() => {
    if (!enabled) return;
    const token = localStorage.getItem('token');
    if (!token) return;

    const apiBase =
      import.meta.env.VITE_API_URL ||
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? 'http://localhost:4000'
        : window.location.origin);

    const socket = io(apiBase, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on(
      'translation:message',
      (payload: {
        sessionId: string;
        message: TranslationMessageItem;
        customerLanguage?: string;
      }) => {
        if (!payload?.message || payload.sessionId !== sessionIdRef.current) return;
        setMessages((prev) => {
          if (prev.some((m) => m._id === payload.message._id)) return prev;
          return [...prev, payload.message];
        });
        if (payload.customerLanguage && payload.customerLanguage !== 'auto') {
          setCustomerLanguage(payload.customerLanguage);
        }
      },
    );

    socket.on('translation:red_flag', (payload: { sessionId: string; redFlags?: string[] }) => {
      if (payload?.sessionId !== sessionIdRef.current) return;
      if (Array.isArray(payload.redFlags) && payload.redFlags.length > 0) {
        setLastRedFlags((prev) => Array.from(new Set([...prev, ...payload.redFlags!])));
      }
    });

    socket.on('translation:session_ended', (payload: { sessionId: string }) => {
      if (payload?.sessionId !== sessionIdRef.current) return;
      setSession((prev) => (prev ? { ...prev, status: 'ENDED' } : prev));
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [enabled]);

  const stopTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopTracks();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const startNewSession = useCallback(
    async (lang = customerLanguage) => {
      setIsInitializing(true);
      setError(null);
      setMessages([]);
      setLastRedFlags([]);
      try {
        const res = await translationService.createSession(lang);
        if (res?.success && res.data) {
          setSession(res.data);
          setCustomerLanguage(res.data.customerLanguage || lang);
          return res.data;
        }
        throw new Error('Không thể khởi tạo phiên dịch mới');
      } catch (err: any) {
        setError(
          err?.response?.data?.message ||
            err?.message ||
            'Không thể tạo phiên dịch. Vui lòng thử lại.',
        );
        return null;
      } finally {
        setIsInitializing(false);
      }
    },
    [customerLanguage],
  );

  const ensureSession = useCallback(async () => {
    if (session && session.status === 'ACTIVE') return session;
    return startNewSession(customerLanguage);
  }, [session, startNewSession, customerLanguage]);

  const changeCustomerLanguage = useCallback(
    async (lang: string) => {
      setCustomerLanguage(lang);
      if (session?.sessionId && session.status === 'ACTIVE') {
        try {
          await translationService.updateLanguage(session.sessionId, lang);
          setSession((prev) => (prev ? { ...prev, customerLanguage: lang } : prev));
        } catch {
          // Không chặn người dùng đổi ngôn ngữ hiển thị cục bộ
        }
      }
    },
    [session],
  );

  const appendTranslationResult = useCallback(
    (msg: TranslationMessageItem, nextSession?: Partial<TranslationSessionItem>) => {
      setMessages((prev) => (prev.some((m) => m._id === msg._id) ? prev : [...prev, msg]));
      if (nextSession) {
        setSession((prev) => (prev ? { ...prev, ...nextSession } : prev));
        if (nextSession.customerLanguage && nextSession.customerLanguage !== 'auto') {
          setCustomerLanguage(nextSession.customerLanguage);
        }
      }
      if (Array.isArray(msg.redFlags) && msg.redFlags.length > 0) {
        setLastRedFlags((prev) => Array.from(new Set([...prev, ...msg.redFlags])));
      }
      if (autoSpeak && msg.translatedText) {
        // Khi dược sĩ nói -> đọc bản dịch bằng ngôn ngữ của khách cho khách nghe
        // Khi khách nói -> ưu tiên hiển thị nhanh, vẫn có nút nghe lại trên từng bong bóng
        if (msg.speakerRole === 'pharmacist') {
          speakText(msg.translatedText, msg.targetLang);
        }
      }
    },
    [autoSpeak, speakText],
  );

  const sendText = useCallback(
    async (text: string, speakerRole: 'customer' | 'pharmacist') => {
      const cleaned = text.trim();
      if (!cleaned) return false;
      setError(null);
      setIsTranslating(true);
      try {
        const active = await ensureSession();
        if (!active) return false;

        const targetLang = speakerRole === 'customer' ? 'vi' : 'en';
        const sourceLang = speakerRole === 'pharmacist' ? 'vi' : 'en';

        const res = await translationService.translateText(active.sessionId, {
          text: cleaned,
          speakerRole,
          sourceLang,
          targetLang,
        });

        if (res?.success && res.data) {
          appendTranslationResult(res.data, res.session);
          return true;
        }
        setError('Không nhận được bản dịch hợp lệ từ hệ thống AI.');
        return false;
      } catch (err: any) {
        setError(
          err?.response?.data?.message ||
            'Dịch vụ phiên dịch AI tạm thời gián đoạn. Vui lòng thử lại.',
        );
        return false;
      } finally {
        setIsTranslating(false);
      }
    },
    [ensureSession, customerLanguage, appendTranslationResult],
  );

  const stopRecordingAndTranslate = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      setRecordingRole(null);
      stopTracks();
      return;
    }
    recorder.stop();
  }, []);

  const startRecording = useCallback(
    async (speakerRole: 'customer' | 'pharmacist') => {
      setError(null);
      if (recordingRole) {
        stopRecordingAndTranslate();
        return;
      }
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError('Trình duyệt không hỗ trợ ghi âm micro.');
        return;
      }

      try {
        const active = await ensureSession();
        if (!active) return;

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        chunksRef.current = [];

        let mimeType = '';
        if (typeof MediaRecorder !== 'undefined') {
          if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
            mimeType = 'audio/webm;codecs=opus';
          } else if (MediaRecorder.isTypeSupported('audio/webm')) {
            mimeType = 'audio/webm';
          } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
            mimeType = 'audio/mp4';
          }
        }

        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            chunksRef.current.push(event.data);
          }
        };

        recorder.onstop = async () => {
          stopTracks();
          setRecordingRole(null);
          const blob = new Blob(chunksRef.current, { type: mimeType || 'audio/webm' });
          chunksRef.current = [];
          if (blob.size < 600) {
            setError('Đoạn ghi âm quá ngắn. Vui lòng giữ micro lâu hơn khi nói.');
            return;
          }

          setIsTranslating(true);
          try {
            const formData = new FormData();
            formData.append('audio', blob, `counter-${speakerRole}.webm`);
            formData.append('speakerRole', speakerRole);
            formData.append('sourceLang', speakerRole === 'pharmacist' ? 'vi' : 'en');
            formData.append('targetLang', speakerRole === 'customer' ? 'vi' : 'en');

            const res = await translationService.translateAudio(active.sessionId, formData);
            if (res?.success && res.data) {
              appendTranslationResult(res.data, res.session);
            } else {
              setError(res?.message || 'Không nhận diện được lời nói trong đoạn ghi âm.');
            }
          } catch (err: any) {
            setError(
              err?.response?.data?.message ||
                'Dịch vụ phiên dịch giọng nói tạm thời gián đoạn. Vui lòng thử lại.',
            );
          } finally {
            setIsTranslating(false);
          }
        };

        recorder.start();
        setRecordingRole(speakerRole);
      } catch (err: any) {
        stopTracks();
        setRecordingRole(null);
        setError(err?.message || 'Không thể truy cập micro. Vui lòng kiểm tra quyền trình duyệt.');
      }
    },
    [recordingRole, stopRecordingAndTranslate, ensureSession, customerLanguage, appendTranslationResult],
  );

  const endCurrentSession = useCallback(async () => {
    if (!session?.sessionId) return;
    try {
      const res = await translationService.endSession(session.sessionId);
      if (res?.data) {
        setSession(res.data);
      }
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Không thể kết thúc phiên dịch.');
    }
  }, [session]);

  const clearError = useCallback(() => setError(null), []);

  return {
    languages,
    session,
    messages,
    customerLanguage,
    isInitializing,
    isTranslating,
    recordingRole,
    autoSpeak,
    setAutoSpeak,
    error,
    clearError,
    lastRedFlags,
    startNewSession,
    changeCustomerLanguage,
    sendText,
    startRecording,
    stopRecordingAndTranslate,
    endCurrentSession,
    speakText,
  };
}
