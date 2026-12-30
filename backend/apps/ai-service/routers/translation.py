import logging
import time
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from routers.prescription import verify_internal_token
from services.stt_service import transcribe_audio_multilingual
from services.translation_service import (
    MAX_TRANSLATE_TEXT_LENGTH,
    SUPPORTED_LANGUAGES,
    normalize_language_code,
    translate_medical_text,
)

# Logger nội bộ để ghi chi tiết ngoại lệ phía server, tránh lộ thông tin nhạy cảm ra client
logger = logging.getLogger(__name__)

# Khóa toàn bộ router bằng X-Internal-Token (fail-closed)
router = APIRouter(dependencies=[Depends(verify_internal_token)])


class TranslateTextRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=MAX_TRANSLATE_TEXT_LENGTH)
    source_lang: str = Field(default="en")
    target_lang: str = Field(default="vi")
    speaker_role: str = Field(default="customer")
    branch_id: str | None = Field(default=None)


@router.get("/api/ai/translate/languages")
async def get_supported_languages():
    """Trả về danh sách ngôn ngữ hỗ trợ cho phiên dịch quầy thuốc thời gian thực."""
    return {
        "success": True,
        "languages": list(SUPPORTED_LANGUAGES.values()),
    }


@router.post("/api/ai/translate/text")
async def translate_text_endpoint(payload: TranslateTextRequest):
    """Dịch văn bản y tế hai chiều giữa khách nước ngoài và dược sĩ Việt Nam."""
    start_time = time.time()
    try:
        result = await translate_medical_text(
            text=payload.text,
            source_lang=payload.source_lang,
            target_lang=payload.target_lang,
            speaker_role=payload.speaker_role,
            branch_id=payload.branch_id,
        )
        return {
            "success": True,
            **result,
            "processing_time_ms": round((time.time() - start_time) * 1000),
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Lỗi hệ thống khi dịch văn bản y tế")
        raise HTTPException(
            status_code=503,
            detail="Dịch vụ phiên dịch AI tạm thời gián đoạn, vui lòng thử lại sau.",
        ) from exc


@router.post("/api/ai/translate/audio")
async def translate_audio_endpoint(
    audio: UploadFile = File(...),
    speaker_role: str = Form("customer"),
    source_lang: str = Form("en"),
    target_lang: str = Form("vi"),
    branch_id: str | None = Form(None),
):
    """
    Nhận file ghi âm, chạy STT đa ngôn ngữ (Groq Whisper Large V3) và dịch y tế trong 1 lượt
    để giảm tối đa độ trễ giao tiếp thời gian thực tại quầy.
    """
    start_time = time.time()
    try:
        norm_source = normalize_language_code(source_lang, allow_auto=True)
        norm_target = normalize_language_code(target_lang, allow_auto=False)
        if speaker_role not in ("customer", "pharmacist"):
            raise ValueError("speaker_role chỉ chấp nhận 'customer' hoặc 'pharmacist'")

        stt_result = await transcribe_audio_multilingual(
            audio_file=audio,
            language=None if norm_source == "auto" else norm_source,
        )
        transcribed = (stt_result.get("text") or "").strip()
        detected_lang = (stt_result.get("detected_language") or norm_source or "").strip().lower()

        if not transcribed:
            return {
                "success": False,
                "message": "Không nhận diện được lời nói trong đoạn ghi âm.",
                "original_text": "",
                "translated_text": "",
                "source_lang": detected_lang or norm_source,
                "target_lang": norm_target,
                "red_flags": [],
                "detected_allergies": [],
                "medical_terms": [],
                "processing_time_ms": round((time.time() - start_time) * 1000),
            }

        effective_source = detected_lang if detected_lang and detected_lang != "auto" else norm_source
        # Chuẩn hóa mã ngôn ngữ phát hiện từ Whisper (tránh lỗi nếu Whisper trả ngôn ngữ ngoài danh sách)
        try:
            effective_source = normalize_language_code(effective_source, allow_auto=True)
        except ValueError:
            effective_source = "auto"

        translated = await translate_medical_text(
            text=transcribed,
            source_lang=effective_source,
            target_lang=norm_target,
            speaker_role=speaker_role,
            branch_id=branch_id,
        )

        return {
            "success": True,
            **translated,
            "processing_time_ms": round((time.time() - start_time) * 1000),
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Lỗi hệ thống khi phiên dịch giọng nói")
        raise HTTPException(
            status_code=503,
            detail="Dịch vụ phiên dịch giọng nói tạm thời gián đoạn, vui lòng thử lại sau.",
        ) from exc
