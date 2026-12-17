import os
import re
import base64
import httpx
from fastapi import UploadFile
from services.llm_service import apply_phonetic_stt_fixes

# Các cụm từ ảo giác (hallucination) phổ biến của Whisper khi gặp khoảng lặng hoặc tạp âm ngắn
WHISPER_HALLUCINATION_PHRASES = {
    "dấu chấm",
    "dấu phẩy",
    "chấm hết",
    "cảm ơn các bạn đã xem",
    "cảm ơn đã xem",
    "hãy đăng ký kênh",
    "đăng ký kênh",
    "subtitles by",
    "thank you for watching",
    "thank you",
    "you",
}

# Bảng chuẩn hóa lỗi đồng âm / chính tả triệu chứng y tế phổ biến từ Whisper tiếng Việt
STT_SYMPTOM_TYPO_FIXES = {
    "ho đồm": "ho đờm",
    "ho đàm": "ho đờm",
    "tiêu trải": "tiêu chảy",
    "sổ mủi": "sổ mũi",
    "sỗ mũi": "sổ mũi",
    "nghẹt mủi": "nghẹt mũi",
    "đau nữa đầu": "đau nửa đầu",
    "đau bao tữ": "đau bao tử",
    "viêm học": "viêm họng",
    "dị ưng": "dị ứng",
    "buồn nôm": "buồn nôn",
}


def post_process_stt_text(text: str) -> str:
    """
    Hậu xử lý văn bản đầu ra từ STT (Whisper / Gemini):
    1. Lọc chuỗi rỗng, chuỗi chỉ chứa dấu câu hoặc cụm ảo giác khi im lặng.
    2. Chuẩn hóa lỗi đồng âm triệu chứng tiếng Việt và phiên âm tên thuốc.
    """
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return ""

    # Loại bỏ nếu chỉ có dấu câu / ký tự không phải chữ hoặc số
    alpha_only = re.sub(r"[^0-9a-zA-ZÀ-ỹ\s]", "", cleaned).strip().lower()
    if not alpha_only or alpha_only in WHISPER_HALLUCINATION_PHRASES:
        return ""

    # Sửa các lỗi đồng âm triệu chứng hay gặp
    lowered = cleaned.lower()
    for wrong, correct in STT_SYMPTOM_TYPO_FIXES.items():
        if wrong in lowered:
            cleaned = re.sub(re.escape(wrong), correct, cleaned, flags=re.IGNORECASE)
            lowered = cleaned.lower()

    # Áp dụng chuẩn hóa phiên âm tên thuốc tiếng Anh-Việt
    return apply_phonetic_stt_fixes(cleaned)


async def transcribe_audio(audio_file: UploadFile) -> str:
    """
    Chuyển đổi âm thanh thành văn bản tiếng Việt.
    Chiến lược đa tầng: Groq Whisper Large V3 -> Fallback Google Gemini Audio -> Hậu xử lý STT.
    """
    content = await audio_file.read()
    # Nếu file ghi âm quá nhỏ (dưới 500 bytes) là do chưa có sóng âm thanh, trả về chuỗi rỗng an toàn
    if len(content) < 500:
        return ""

    filename = audio_file.filename or "audio.webm"
    content_type = audio_file.content_type or "audio/webm"

    # Bước 1: Ưu tiên Groq Whisper Large v3
    groq_key = os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY")
    if groq_key:
        try:
            async with httpx.AsyncClient(timeout=45.0) as client:
                response = await client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {groq_key}"},
                    files={"file": (filename, content, content_type)},
                    data={
                        "model": "whisper-large-v3",
                        "language": "vi",
                        "temperature": "0",
                        "prompt": (
                            "Ngữ cảnh tư vấn tại nhà thuốc ở Việt Nam. Nhận diện chính xác triệu chứng "
                            "tiếng Việt như: sốt, đau đầu, đau nửa đầu, đau họng, viêm họng, ho khan, "
                            "ho đờm, sổ mũi, nghẹt mũi, tiêu chảy, đau bao tử, buồn nôn, dị ứng và tên thuốc "
                            "như paracetamol, panadol, hapacol, smecta, oresol."
                        ),
                    },
                )

                if response.status_code == 200:
                    res_json = response.json()
                    text = post_process_stt_text(res_json.get("text", ""))
                    if text:
                        from services.token_usage_service import record_token_usage
                        usage = res_json.get("usage") or {}
                        record_token_usage(
                            provider="groq",
                            model="whisper-large-v3",
                            prompt_tokens=usage.get("prompt_tokens", 0),
                            completion_tokens=usage.get("completion_tokens", 0),
                            total_tokens=usage.get("total_tokens"),
                            operation="stt_audio",
                            allow_zero_tokens=True,
                        )
                        return text
                else:
                    print(f"Groq Whisper cảnh báo ({response.status_code}): {response.text[:200]}")
        except Exception as e:
            print(f"Lỗi khi gọi Groq Whisper: {e}")

    # Bước 2: Dự phòng nhận diện âm thanh qua Google Gemini Audio
    google_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if google_key and len(google_key) > 10:
        try:
            gemini_text = post_process_stt_text(
                await _transcribe_with_gemini(content, content_type, google_key)
            )
            if gemini_text:
                return gemini_text
        except Exception as e:
            print(f"Lỗi dự phòng Gemini STT: {e}")

    return ""

async def _transcribe_with_gemini(content: bytes, mime_type: str, google_key: str) -> str:
    """
    Nhận diện giọng nói tiếng Việt bằng mô hình Gemini Multimodal của Google.
    """
    b64 = base64.b64encode(content).decode("utf-8")
    m_type = mime_type if mime_type and "audio" in mime_type else "audio/webm"
    payload = {
        "contents": [{
            "parts": [
                {
                    "text": (
                        "Hãy nghe đoạn âm thanh tiếng Việt này và chuyển lời nói thành văn bản thuần túy. "
                        "Chỉ trả về nội dung người nói phát âm, không thêm lời chào, không giải thích. "
                        "Nếu đoạn âm thanh chỉ có tạp âm, tiếng rè hoặc không nghe rõ lời nói thì chỉ trả về chuỗi rỗng."
                    )
                },
                {"inline_data": {"mime_type": m_type, "data": b64}}
            ]
        }],
        "generationConfig": {"temperature": 0.0}
    }
    # Danh sách model Google hỗ trợ chuyển giọng nói thành văn bản
    models_to_try = ["gemini-3-flash-preview", "gemini-3.1-flash-lite-preview", "gemini-flash-latest"]
    async with httpx.AsyncClient(timeout=30.0) as client:
        for model in models_to_try:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={google_key}"
                res = await client.post(url, json=payload, headers={"Content-Type": "application/json"})
                if res.status_code == 200:
                    res_json = res.json()
                    candidates = res_json.get("candidates", [])
                    if candidates:
                        text = candidates[0].get("content", {}).get("parts", [{}])[0].get("text", "").strip()
                        if "chuỗi rỗng" in text.lower() or "không nghe rõ" in text.lower() or "tạp âm" in text.lower():
                            return ""
                        from services.token_usage_service import record_token_usage
                        meta = res_json.get("usageMetadata") or {}
                        record_token_usage(
                            provider="gemini",
                            model=model,
                            prompt_tokens=meta.get("promptTokenCount", 0),
                            completion_tokens=meta.get("candidatesTokenCount", 0),
                            total_tokens=meta.get("totalTokenCount"),
                            operation="stt_audio",
                            allow_zero_tokens=True,
                        )
                        return text
            except Exception as e:
                print(f"[STT Service] Google Direct {model} loi: {e}")
    return ""
