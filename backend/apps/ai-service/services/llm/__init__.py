"""Package tập hợp các module con hỗ trợ dịch vụ LLM (client, ngôn ngữ, chuẩn hóa STT)."""

from services.llm.client import (
    _parse_int_header,
    call_deepseek_json,
    call_deepseek_v4_flash,
    call_llm_json,
    extract_text_from_message_content,
    extract_vision_keywords_for_rag,
    get_deepseek_api_key,
    get_groq_client,
)
from services.llm.language import (
    _EN_COMMON_WORDS,
    _VI_DIACRITIC_RE,
    _VI_PLAIN_WORDS,
    _classify_text_language,
    build_reply_language_rule,
    detect_reply_language,
)
from services.llm.stt_fixes import (
    EMERGENCY_RED_FLAG_KEYWORDS,
    NEGATION_PREFIX_PATTERN,
    OUT_OF_SCOPE_OR_INJECTION_KEYWORDS,
    PROMPT_INJECTION_BLOCK_MESSAGE,
    STT_PHONETIC_FIXES,
    _is_negated_at_match,
    apply_phonetic_stt_fixes,
    check_safety_guardrails,
    is_prompt_injection_or_out_of_scope,
)

__all__ = [
    "EMERGENCY_RED_FLAG_KEYWORDS",
    "NEGATION_PREFIX_PATTERN",
    "OUT_OF_SCOPE_OR_INJECTION_KEYWORDS",
    "PROMPT_INJECTION_BLOCK_MESSAGE",
    "STT_PHONETIC_FIXES",
    "_EN_COMMON_WORDS",
    "_VI_DIACRITIC_RE",
    "_VI_PLAIN_WORDS",
    "_classify_text_language",
    "_is_negated_at_match",
    "_parse_int_header",
    "apply_phonetic_stt_fixes",
    "build_reply_language_rule",
    "call_deepseek_json",
    "call_deepseek_v4_flash",
    "call_llm_json",
    "check_safety_guardrails",
    "detect_reply_language",
    "extract_text_from_message_content",
    "extract_vision_keywords_for_rag",
    "get_deepseek_api_key",
    "get_groq_client",
    "is_prompt_injection_or_out_of_scope",
]
