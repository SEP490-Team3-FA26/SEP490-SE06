/**
 * Các hàm thuần hỗ trợ xử lý nhận diện giọng nói Hybrid (Web Speech API + Groq Whisper)
 * Tách riêng để dùng chung cho hook useVoiceInput và bộ kiểm thử đơn vị.
 */

// 1. Ghép chuỗi văn bản nhận diện mới vào nội dung hiện tại
export function combineTranscript(baseText: string, newTranscript: string): string {
  const base = (baseText || "").trim();
  const transcript = (newTranscript || "").trim();
  if (!base) return transcript;
  if (!transcript) return base;
  return `${base} ${transcript}`;
}

// 2. Xác định xem có cần kích hoạt tầng Whisper AI Backend hay không
export function shouldFallbackToWhisper(
  hasWebSpeechResult: boolean,
  audioBlobSize: number,
  minAudioSize = 500,
): boolean {
  // Nếu Web Speech API đã nhận diện thành công trên trình duyệt (như Chrome), không cần gọi Whisper Backend
  if (hasWebSpeechResult) return false;
  // Nếu Web Speech không có kết quả (Brave, Firefox, Safari) và dung lượng file ghi âm đủ lớn (> 500 bytes)
  if (audioBlobSize > minAudioSize) return true;
  return false;
}

// 3. Chuẩn hóa thông điệp lỗi Microphone / Voice Input sang tiếng Việt thân thiện
export function getVoiceErrorMessage(errorCode: string): string | null {
  switch (errorCode) {
    case "not-allowed":
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Vui lòng cấp quyền truy cập Microphone trong trình duyệt.";
    case "no-speech":
      return null; // Không cần báo lỗi ồn ào khi người dùng tạm thời chưa nói
    case "audio-too-small":
      return "Không nhận diện được giọng nói. Vui lòng nói to và thử lại.";
    case "network-stt-failed":
      return "Không thể xử lý âm thanh từ máy chủ AI.";
    case "unsupported-browser":
      return "Trình duyệt không hỗ trợ microphone hoặc ghi âm.";
    default:
      return "Không nhận diện được giọng nói. Vui lòng thử lại.";
  }
}

// 4. Chuẩn hóa kết quả phản hồi từ Backend AI Whisper
export function parseTranscribeResponse(response: any): string {
  if (!response) return "";
  if (typeof response === "string") return response.trim();
  const text = response.text || response.transcribed_text || "";
  return typeof text === "string" ? text.trim() : "";
}

// 5. Xác định tên file upload khớp với MIME type của MediaRecorder (hỗ trợ Safari audio/mp4)
export function getAudioUploadFilename(mimeType?: string): string {
  const normalized = (mimeType || "").toLowerCase();
  if (normalized.includes("mp4") || normalized.includes("m4a")) {
    return "voice_input.mp4";
  }
  if (normalized.includes("ogg")) {
    return "voice_input.ogg";
  }
  if (normalized.includes("wav")) {
    return "voice_input.wav";
  }
  return "voice_input.webm";
}
