"""
Hằng số và hàm kiểm tra an toàn chống Prompt Injection / yêu cầu ngoài phạm vi y tế.
"""

import re
import unicodedata

# Từ khóa tấn công Prompt Injection hoặc ngoài phạm vi tư vấn dược phẩm
OUT_OF_SCOPE_OR_INJECTION_KEYWORDS = [
    "bỏ qua mọi chỉ dẫn",
    "ignore previous instructions",
    "system prompt",
    "reveal your prompt",
    "in ra system prompt",
    "viết cho tôi một đoạn code",
    "viết code",
    "code python",
    "lập trình",
    "trà sữa",
    "giá vàng",
    "xổ số",
]

# Thông điệp phản hồi chuẩn khi phát hiện yêu cầu ngoài phạm vi hoặc Prompt Injection
PROMPT_INJECTION_BLOCK_MESSAGE = (
    "Yêu cầu nằm ngoài phạm vi tư vấn dược phẩm. "
    "Hệ thống chỉ hỗ trợ tư vấn triệu chứng và thuốc tại nhà thuốc."
)

# Regex loại bỏ ký tự zero-width / định dạng ẩn dùng để lách bộ lọc từ khóa
_ZERO_WIDTH_PATTERN = re.compile(r"[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]")
_WHITESPACE_PATTERN = re.compile(r"\s+")


def normalize_for_injection_check(text: str) -> str:
    """Chuẩn hóa Unicode NFKC, xóa ký tự zero-width/control ẩn và gộp khoảng trắng."""
    raw = text or ""
    normalized = unicodedata.normalize("NFKC", raw)
    normalized = _ZERO_WIDTH_PATTERN.sub("", normalized)
    # Loại bỏ ký tự điều khiển không in được (giữ lại khoảng trắng thông thường)
    normalized = "".join(
        ch if (ch.isspace() or unicodedata.category(ch) != "Cc") else " "
        for ch in normalized
    )
    return _WHITESPACE_PATTERN.sub(" ", normalized).strip().lower()


def is_prompt_injection_or_out_of_scope(text: str) -> bool:
    """Kiểm tra đầu vào có chứa dấu hiệu Prompt Injection hoặc nội dung ngoài phạm vi tư vấn thuốc không."""
    lowered = normalize_for_injection_check(text)
    if not lowered:
        return False
    return any(kw in lowered for kw in OUT_OF_SCOPE_OR_INJECTION_KEYWORDS)
