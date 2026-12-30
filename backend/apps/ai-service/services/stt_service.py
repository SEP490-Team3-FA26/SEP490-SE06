import os
import re
import asyncio
import base64
import httpx
from fastapi import UploadFile
from services.llm_service import apply_phonetic_stt_fixes

# Giới hạn dung lượng tối đa cho mỗi file âm thanh tải lên (25MB) nhằm chống cạn kiệt bộ nhớ (DoS)
MAX_AUDIO_BYTES = 25 * 1024 * 1024

# Danh sách mô hình Gemini dự phòng cho nhận diện giọng nói (STT) dùng chung toàn service
GEMINI_STT_MODELS: tuple[str, ...] = (
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-flash-latest",
)

# Giới hạn tối đa số lượng request phiên âm audio xử lý đồng thời (chống OOM khi upload dồn dập)
_STT_SEMAPHORE: asyncio.Semaphore | None = None


def _get_stt_semaphore() -> asyncio.Semaphore:
    global _STT_SEMAPHORE
    if _STT_SEMAPHORE is None:
        _STT_SEMAPHORE = asyncio.Semaphore(4)
    return _STT_SEMAPHORE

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
    # Chiếm semaphore TRƯỚC khi đọc audio vào RAM để chặn OOM khi nhiều upload xếp hàng đồng thời
    async with _get_stt_semaphore():
        content = await audio_file.read(MAX_AUDIO_BYTES + 1)
        if len(content) > MAX_AUDIO_BYTES:
            raise ValueError("File âm thanh vượt quá giới hạn 25MB")
        # Nếu file ghi âm quá nhỏ (dưới 500 bytes) là do chưa có sóng âm thanh, trả về chuỗi rỗng an toàn
        if len(content) < 500:
            return ""
        filename = audio_file.filename or "audio.webm"
        content_type = audio_file.content_type or "audio/webm"
        return await _execute_transcribe_audio(content, filename, content_type)


async def _execute_transcribe_audio(content: bytes, filename: str, content_type: str) -> str:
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
    # Danh sách model Google hỗ trợ chuyển giọng nói thành văn bản (dùng hằng số chung)
    async with httpx.AsyncClient(timeout=30.0) as client:
        for model in GEMINI_STT_MODELS:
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


async def transcribe_audio_multilingual(
    audio_file: UploadFile,
    language: str | None = None,
) -> dict:
    """
    Chuyển đổi âm thanh đa ngôn ngữ sang văn bản phục vụ phiên dịch quầy thuốc thời gian thực.
    - Hỗ trợ tự động phát hiện ngôn ngữ khi `language` là None hoặc 'auto'.
    - Chiến lược đa tầng: Groq Whisper Large V3 (verbose_json) -> Dự phòng Google Gemini Audio.
    """
    # Chiếm semaphore TRƯỚC khi đọc audio vào RAM để chặn OOM khi nhiều upload xếp hàng đồng thời
    async with _get_stt_semaphore():
        content = await audio_file.read(MAX_AUDIO_BYTES + 1)
        if len(content) > MAX_AUDIO_BYTES:
            raise ValueError("File âm thanh vượt quá giới hạn 25MB")
        # Nếu file ghi âm quá nhỏ (dưới 500 bytes) là do chưa có sóng âm thanh, trả về rỗng an toàn
        if len(content) < 500:
            return {"text": "", "detected_language": ""}
        filename = audio_file.filename or "audio.webm"
        content_type = audio_file.content_type or "audio/webm"
        return await _execute_transcribe_audio_multilingual(content, filename, content_type, language)


async def _execute_transcribe_audio_multilingual(
    content: bytes,
    filename: str,
    content_type: str,
    language: str | None = None,
) -> dict:
    normalized_lang = (language or "").strip().lower()
    use_explicit_lang = bool(normalized_lang and normalized_lang != "auto")

    # Bước 1: Ưu tiên Groq Whisper Large V3 hỗ trợ nhận diện đa ngôn ngữ & auto-detect
    groq_key = os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY")
    if groq_key:
        try:
            # Dùng prompt đúng theo ngôn ngữ nói để tránh Whisper ảo giác/lẫn ngôn ngữ
            if normalized_lang == "vi":
                stt_prompt = (
                    "Ngữ cảnh tư vấn tại nhà thuốc ở Việt Nam. Dược sĩ hỏi thăm triệu chứng "
                    "và tư vấn liều dùng bằng tiếng Việt: sốt, đau đầu, đau nửa đầu, đau họng, "
                    "sổ mũi, nghẹt mũi, ho khan, ho đờm, đau bụng, tiêu chảy, buồn nôn, dị ứng, "
                    "uống sau ăn, ngày hai lần, paracetamol, panadol, hapacol, ibuprofen, smecta, oresol."
                )
            else:
                stt_prompt = (
                    "Pharmacy counter conversation in English. Recognize pain descriptions, symptoms, "
                    "allergies, and medicine names accurately: headache, headaches, migraine, fever, "
                    "cough, sore throat, runny nose, stomach pain, diarrhea, nausea, rash, allergy, "
                    "allergic to, paracetamol, panadol, ibuprofen, aspirin, amoxicillin, vitamin C."
                )

            form_data = {
                "model": "whisper-large-v3",
                "response_format": "verbose_json",
                "temperature": "0",
                "prompt": stt_prompt,
            }
            if use_explicit_lang:
                form_data["language"] = normalized_lang

            async with httpx.AsyncClient(timeout=45.0) as client:
                response = await client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {groq_key}"},
                    files={"file": (filename, content, content_type)},
                    data=form_data,
                )

                if response.status_code == 200:
                    res_json = response.json()
                    raw_text = re.sub(r"\s+", " ", (res_json.get("text") or "").strip())
                    alpha_check = re.sub(r"[^0-9a-zA-ZÀ-ỹ\u00C0-\u024F\u0400-\u04FF\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\s]", "", raw_text).strip().lower()
                    if alpha_check and alpha_check not in WHISPER_HALLUCINATION_PHRASES:
                        detected = (res_json.get("language") or normalized_lang or "").strip().lower()
                        from services.token_usage_service import record_token_usage
                        usage = res_json.get("usage") or {}
                        record_token_usage(
                            provider="groq",
                            model="whisper-large-v3",
                            prompt_tokens=usage.get("prompt_tokens", 0),
                            completion_tokens=usage.get("completion_tokens", 0),
                            total_tokens=usage.get("total_tokens"),
                            operation="stt_translate_audio",
                            allow_zero_tokens=True,
                        )
                        return {
                            "text": post_process_stt_text(raw_text) if detected in ("vi", "vietnamese") else raw_text,
                            "detected_language": detected,
                        }
                else:
                    print(f"Groq Whisper Multilingual cảnh báo ({response.status_code}): {response.text[:200]}")
        except Exception as e:
            print(f"Lỗi khi gọi Groq Whisper Multilingual: {e}")

    # Bước 2: Dự phòng nhận diện đa ngôn ngữ qua Google Gemini Audio
    google_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if google_key and len(google_key) > 10:
        try:
            lang_hint = f" (ngôn ngữ gợi ý: {normalized_lang})" if use_explicit_lang else ""
            b64 = base64.b64encode(content).decode("utf-8")
            m_type = content_type if content_type and "audio" in content_type else "audio/webm"
            payload = {
                "contents": [{
                    "parts": [
                        {
                            "text": (
                                f"Transcribe the following pharmacy counter speech verbatim in its original language{lang_hint}. "
                                "Return ONLY a valid JSON object: {\"text\": \"...\", \"detected_language\": \"iso_639_1_code\"}. "
                                "If there is only silence or noise, return {\"text\": \"\", \"detected_language\": \"\"}."
                            )
                        },
                        {"inline_data": {"mime_type": m_type, "data": b64}},
                    ]
                }],
                "generationConfig": {"temperature": 0.0, "responseMimeType": "application/json"},
            }
            async with httpx.AsyncClient(timeout=30.0) as client:
                for model in GEMINI_STT_MODELS:
                    try:
                        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={google_key}"
                        res = await client.post(url, json=payload, headers={"Content-Type": "application/json"})
                        if res.status_code == 200:
                            import json as _json
                            res_json = res.json()
                            candidates = res_json.get("candidates", [])
                            if candidates:
                                raw = candidates[0].get("content", {}).get("parts", [{}])[0].get("text", "").strip()
                                parsed = _json.loads(raw)
                                text = re.sub(r"\s+", " ", (parsed.get("text") or "").strip())
                                detected = (parsed.get("detected_language") or normalized_lang or "").strip().lower()
                                from services.token_usage_service import record_token_usage
                                meta = res_json.get("usageMetadata") or {}
                                record_token_usage(
                                    provider="gemini",
                                    model=model,
                                    prompt_tokens=meta.get("promptTokenCount", 0),
                                    completion_tokens=meta.get("candidatesTokenCount", 0),
                                    total_tokens=meta.get("totalTokenCount"),
                                    operation="stt_translate_audio",
                                    allow_zero_tokens=True,
                                )
                                return {"text": text, "detected_language": detected}
                    except Exception as e:
                        print(f"[STT Multilingual] Gemini {model} loi: {e}")
        except Exception as e:
            print(f"Lỗi dự phòng Gemini Multilingual STT: {e}")

    return {"text": "", "detected_language": ""}
