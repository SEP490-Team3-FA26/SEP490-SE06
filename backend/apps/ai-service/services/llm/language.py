"""Các tiện ích nhận diện ngôn ngữ phản hồi và sinh chỉ thị ngôn ngữ cho AI Pharmacist Chatbot."""

import re

_VI_DIACRITIC_RE = re.compile(
    r"[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]",
    re.IGNORECASE,
)

_VI_PLAIN_WORDS = {
    "toi", "tui", "minh", "anh", "chi", "em", "cho", "xin", "hoi", "mua", "lay",
    "thuoc", "hop", "vi", "vien", "dau", "sot", "ho", "benh", "don", "cu", "da",
    "tung", "dung", "khong", "co", "duoc", "nhieu", "gia", "chot", "oke", "nhe",
    "giup", "cam", "on", "chao",
}

_EN_COMMON_WORDS = {
    "hi", "hello", "hey", "can", "could", "please", "give", "me", "some", "product",
    "products", "medicine", "medicines", "drug", "drugs", "order", "orders", "past",
    "previous", "previously", "used", "use", "buy", "want", "need", "have", "what",
    "which", "how", "is", "are", "was", "were", "my", "the", "a", "an", "for", "with",
    "from", "yes", "no", "thanks", "thank", "you", "help", "pain", "fever",
    "cough", "headache", "cold", "flu", "allergy", "allergic", "box", "boxes",
}


def _classify_text_language(text: str) -> str | None:
    """
    Phân loại ngôn ngữ cho một đoạn văn bản đơn lẻ ('vi', 'en' hoặc None nếu trung tính).
    - Có dấu tiếng Việt -> 'vi'.
    - Đếm số từ khớp từ điển tiếng Việt không dấu và tiếng Anh phổ biến.
    - Các từ trung tính (vd: 'ok', '2') trả về None để lớp gọi kế thừa từ lịch sử hội thoại.
    """
    cleaned = (text or "").strip()
    if not cleaned:
        return None
    if _VI_DIACRITIC_RE.search(cleaned):
        return "vi"
    words = re.findall(r"[a-zA-Z]+", cleaned.lower())
    vi_hits = sum(1 for w in words if w in _VI_PLAIN_WORDS)
    en_hits = sum(1 for w in words if w in _EN_COMMON_WORDS)
    if en_hits > vi_hits:
        return "en"
    if vi_hits > en_hits:
        return "vi"
    return None


def detect_reply_language(message: str, history: list[dict] | None = None) -> str:
    """
    Nhận diện ngôn ngữ phản hồi cho AI Pharmacist Chatbot ('en' hoặc 'vi').
    - Nếu tin nhắn hiện tại xác định rõ 'vi' hoặc 'en' -> trả về ngay.
    - Nếu tin nhắn quá ngắn / trung tính (vd: 'ok', '2') -> kế thừa từ tin nhắn user gần nhất trong lịch sử.
    - Mặc định trả về 'vi'.
    """
    detected = _classify_text_language(message)
    if detected:
        return detected

    if history:
        for h in reversed(history):
            if h.get("role") == "user":
                prev_detected = _classify_text_language(str(h.get("content") or ""))
                if prev_detected:
                    return prev_detected
    return "vi"


def build_reply_language_rule(lang: str) -> str:
    """Sinh chỉ thị ngôn ngữ bắt buộc nhúng vào system prompt của AI Pharmacist."""
    if lang == "en":
        return (
            "   - NGƯỜI DÙNG ĐANG CHAT BẰNG TIẾNG ANH. BẮT BUỘC viết toàn bộ các trường "
            "`message`, `warnings`, `follow_up_question`, `disclaimer` bằng TIẾNG ANH tự nhiên, lịch sự "
            "(KHÔNG trả lời bằng tiếng Việt).\n"
            "   - Mẫu Luồng A (symptoms/medical advice): \"I cannot provide medical advice or diagnose conditions. "
            "Please visit a healthcare facility or speak directly with a doctor or pharmacist.\"\n"
            "   - Mẫu Luồng B (Rx medicine): \"This is a prescription-only (Rx) medicine. Please visit our pharmacy "
            "counter with a valid doctor's prescription to consult our pharmacist.\"\n"
            "   - Mẫu Luồng C (OTC/past order): List the exact matching product names and quantities from the database "
            "or order history in English, and ask which product and quantity they want (or confirm reorder).\n"
            "   - `disclaimer`: \"Note: AI Assistant only helps look up over-the-counter (OTC) products and past orders; "
            "please consult a doctor or pharmacist for symptoms or prescription medicines.\""
        )
    return (
        "   - Người dùng đang chat bằng tiếng Việt. Viết toàn bộ các trường "
        "`message`, `warnings`, `follow_up_question`, `disclaimer` bằng TIẾNG VIỆT tự nhiên, lịch sự."
    )
