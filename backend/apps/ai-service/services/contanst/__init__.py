"""Package chứa các hằng số và tiện ích kiểm soát an toàn cho AI Service."""

from .prompt_injection import (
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
