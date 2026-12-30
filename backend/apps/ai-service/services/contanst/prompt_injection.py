"""Lớp tương thích ngược cho đường dẫn cũ `services.contanst.prompt_injection`.

Vui lòng chuyển sang import trực tiếp từ `services.constants.prompt_injection`.
"""

from services.constants.prompt_injection import (
    OUT_OF_SCOPE_OR_INJECTION_KEYWORDS,
    PROMPT_INJECTION_BLOCK_MESSAGE,
    is_prompt_injection_or_out_of_scope,
    normalize_for_injection_check,
)

__all__ = [
    "OUT_OF_SCOPE_OR_INJECTION_KEYWORDS",
    "PROMPT_INJECTION_BLOCK_MESSAGE",
    "is_prompt_injection_or_out_of_scope",
    "normalize_for_injection_check",
]
