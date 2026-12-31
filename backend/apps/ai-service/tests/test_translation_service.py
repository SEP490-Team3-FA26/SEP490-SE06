import json
import sys
import os
import pytest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from services.translation_service import (
    MAX_TRANSLATE_TEXT_LENGTH,
    normalize_language_code,
    translate_medical_text,
)


# =========================================================================
# [Normal Values] - Luồng nghiệp vụ chuẩn, thành công
# =========================================================================
@pytest.mark.asyncio
async def test_translate_customer_english_to_vietnamese_normal():
    fake_llm = json.dumps({
        "detected_source_lang": "en",
        "translated_text": "Tôi bị đau nửa đầu từ hôm qua và bị dị ứng ibuprofen.",
        "symptom_summary_vi": "Đau nửa đầu từ hôm qua",
        "medical_terms": [{"original": "migraine", "translated": "đau nửa đầu"}],
        "red_flags": [],
        "detected_allergies": ["ibuprofen"],
        "needs_rx_warning": False,
        "suggested_follow_up": "Bạn đã uống thuốc gì chưa?",
        "suggested_follow_up_translated": "Have you taken any medicine yet?",
    })
    with patch("services.translation_service.call_llm_json", new=AsyncMock(return_value=fake_llm)):
        result = await translate_medical_text(
            text="I have a migraine since yesterday and I am allergic to ibuprofen.",
            source_lang="auto",
            target_lang="vi",
            speaker_role="customer",
        )
    assert result["source_lang"] == "en"
    assert result["target_lang"] == "vi"
    assert "đau nửa đầu" in result["translated_text"]
    assert "ibuprofen" in result["detected_allergies"]


def test_normalize_language_aliases_normal():
    assert normalize_language_code("English") == "en"
    assert normalize_language_code("vi-VN", allow_auto=False) == "vi"
    assert normalize_language_code("auto", allow_auto=True) == "auto"


def test_normalize_language_auto_allowed_returns_auto():
    # Khi allow_auto=True phải giữ nguyên 'auto' để STT/LLM tự nhận diện ngôn ngữ nguồn
    assert normalize_language_code("auto", allow_auto=True) == "auto"
    assert normalize_language_code("  AUTO  ", allow_auto=True) == "auto"


# =========================================================================
# [Boundary Values] - Giá trị biên
# =========================================================================
@pytest.mark.asyncio
async def test_translate_boundary_max_length_accepted():
    text = "a" * MAX_TRANSLATE_TEXT_LENGTH
    fake_llm = json.dumps({
        "detected_source_lang": "en",
        "translated_text": "nội dung dài hợp lệ",
        "symptom_summary_vi": "",
        "medical_terms": [],
        "red_flags": [],
        "detected_allergies": [],
        "needs_rx_warning": False,
    })
    with patch("services.translation_service.call_llm_json", new=AsyncMock(return_value=fake_llm)):
        result = await translate_medical_text(text=text, source_lang="en", target_lang="vi")
    assert result["translated_text"] == "nội dung dài hợp lệ"


@pytest.mark.asyncio
async def test_translate_detects_red_flag_even_if_llm_misses():
    fake_llm = json.dumps({
        "detected_source_lang": "en",
        "translated_text": "Tôi bị đau ngực và khó thở",
        "symptom_summary_vi": "Đau ngực, khó thở",
        "medical_terms": [],
        "red_flags": [],
        "detected_allergies": [],
        "needs_rx_warning": False,
    })
    with patch("services.translation_service.call_llm_json", new=AsyncMock(return_value=fake_llm)):
        result = await translate_medical_text(
            text="I have severe chest pain and shortness of breath",
            source_lang="en",
            target_lang="vi",
            speaker_role="customer",
        )
    assert len(result["red_flags"]) >= 1


# =========================================================================
# [Abnormal Values] - Dữ liệu dị thường & bảo mật
# =========================================================================
@pytest.mark.asyncio
async def test_translate_rejects_empty_text():
    with pytest.raises(ValueError):
        await translate_medical_text(text="   ", source_lang="auto", target_lang="vi")


@pytest.mark.asyncio
async def test_translate_rejects_over_max_length():
    with pytest.raises(ValueError):
        await translate_medical_text(text="a" * (MAX_TRANSLATE_TEXT_LENGTH + 1), source_lang="en", target_lang="vi")


def test_normalize_rejects_unsupported_language():
    with pytest.raises(ValueError):
        normalize_language_code("klingon", allow_auto=False)


def test_normalize_rejects_auto_as_target():
    with pytest.raises(ValueError):
        normalize_language_code("auto", allow_auto=False)


@pytest.mark.asyncio
async def test_translate_handles_invalid_llm_json():
    with patch("services.translation_service.call_llm_json", new=AsyncMock(return_value="not valid json")):
        with pytest.raises(RuntimeError):
            await translate_medical_text(text="hello", source_lang="en", target_lang="vi")
