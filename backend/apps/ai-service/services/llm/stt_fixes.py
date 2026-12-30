"""Tiện ích chuẩn hóa lỗi phiên âm STT và kiểm tra an toàn đầu vào (Red-Flag / Prompt Injection)."""

import re

from services.contanst.prompt_injection import (
    OUT_OF_SCOPE_OR_INJECTION_KEYWORDS,
    PROMPT_INJECTION_BLOCK_MESSAGE,
    is_prompt_injection_or_out_of_scope,
)

# Bảng ánh xạ sửa lỗi phiên âm tiếng Anh-Việt thường gặp từ Whisper STT
STT_PHONETIC_FIXES = {
    "pa ra xê ta môn": "paracetamol",
    "pa na đôn": "panadol",
    "ha pa côn": "hapacol",
    "e phơ ran gan": "efferalgan",
    "a mốc xi xi lin": "amoxicillin",
    "óc men tin": "augmentin",
    "ô mê pờ ra zôn": "omeprazole",
    "nếch xi um": "nexium",
    "phốt pha lu ghen": "phosphalugel",
    "gát vi con": "gaviscon",
    "xì méc ta": "smecta",
    "ô rê zôn": "oresol",
    "béc bê rin": "berberin",
    "xê ti ri zin": "cetirizine",
    "lô ra ta đin": "loratadine",
    "têo phát": "telfast",
    "sa lông pát": "salonpas",
    "vôn ta ren": "voltaren",
    "bê rô ca": "berocca",
    "vi ta min xê": "vitamin c",
}

# Từ khóa cấp cứu (Red-Flag) bắt buộc chuyển tuyến 115 / bệnh viện, không tự kê thuốc bán lẻ
EMERGENCY_RED_FLAG_KEYWORDS = [
    "đau thắt ngực",
    "dau that nguc",
    "khó thở",
    "kho tho",
    "co giật",
    "co giat",
    "sùi bọt mép",
    "mất ý thức",
    "mat y thuc",
    "nôn ra máu",
    "non ra mau",
    "phân đen",
    "sốc phản vệ",
    "soc phan ve",
    "sưng phù môi",
    "trẻ sơ sinh sốt cao",
    "trẻ sơ sinh bỏ bú",
    "trẻ sơ sinh khó thở",
]

# Các cụm phủ định đứng trong cửa sổ 1-3 từ liền trước triệu chứng Red-Flag
NEGATION_PREFIX_PATTERN = re.compile(
    r"(?:^|[\s,;:.!?])(?:không|chưa|hết|ko|k)(?:\s+(?:có|bị|thấy|còn|gặp|xuất\s+hiện)){0,2}\s*$"
)


def _is_negated_at_match(lowered_text: str, match_start: int) -> bool:
    """Kiểm tra xem từ khóa cấp cứu tại vị trí match_start có bị phủ định bởi 1-3 từ liền trước không."""
    window_start = max(0, match_start - 30)
    prefix = lowered_text[window_start:match_start]
    return bool(NEGATION_PREFIX_PATTERN.search(prefix))


def apply_phonetic_stt_fixes(text: str) -> str:
    """Chuẩn hóa nhanh các lỗi phiên âm tên thuốc phổ biến từ giọng nói tiếng Việt."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    lowered = cleaned.lower()
    for wrong, correct in STT_PHONETIC_FIXES.items():
        if wrong in lowered:
            cleaned = re.sub(re.escape(wrong), correct, cleaned, flags=re.IGNORECASE)
            lowered = cleaned.lower()
    return cleaned


def check_safety_guardrails(text: str) -> dict | None:
    """
    Kiểm tra an toàn đầu vào trước khi gọi RAG/LLM:
    1. Chặn chuỗi rỗng / tạp âm kiểm tra mic.
    2. Chặn Prompt Injection hoặc yêu cầu ngoài phạm vi y tế.
    3. Cảnh báo cấp cứu ngay lập tức với các dấu hiệu Red-Flag (không tự kê đơn bán lẻ).
    """
    cleaned = (text or "").strip()
    lowered = cleaned.lower()

    # 1. Input rỗng hoặc chỉ chứa dấu câu / kiểm tra mic (bao gồm cả dạng số 1234)
    alpha_only = re.sub(r"[^0-9a-zA-ZÀ-ỹ\s]", "", lowered).strip()
    if not alpha_only or len(alpha_only) < 2 or re.fullmatch(r"(alo\s*)+(một hai ba bốn|1234|1 2 3 4)?(\s*nghe rõ không( ạ)?)?", alpha_only):
        return {
            "blocked": True,
            "reason": "EMPTY_OR_NOISE",
            "prescription": {
                "patient_info": {"name": "", "phone": ""},
                "patient_symptoms": cleaned,
                "recommended_drugs": [],
                "warnings": "Không nhận diện được triệu chứng rõ ràng. Vui lòng nói rõ triệu chứng hoặc tên thuốc cần tư vấn.",
            },
        }

    # 2. Chặn Prompt Injection / Ngoài phạm vi y tế (đã tách sang services/contanst/prompt_injection.py)
    if is_prompt_injection_or_out_of_scope(cleaned):
        return {
            "blocked": True,
            "reason": "OUT_OF_SCOPE_OR_INJECTION",
            "prescription": {
                "patient_info": {"name": "", "phone": ""},
                "patient_symptoms": cleaned,
                "recommended_drugs": [],
                "warnings": PROMPT_INJECTION_BLOCK_MESSAGE,
            },
        }

    # 3. Cảnh báo cấp cứu Red-Flag theo từng vị trí match (chỉ bỏ qua nếu cụm phủ định nằm ngay trước match đó)
    for kw in EMERGENCY_RED_FLAG_KEYWORDS:
        kw_pattern = re.compile(rf"(?:^|(?<=[^0-9a-zA-ZÀ-ỹ])){re.escape(kw)}(?![0-9a-zA-ZÀ-ỹ])")
        for match in kw_pattern.finditer(lowered):
            if not _is_negated_at_match(lowered, match.start()):
                return {
                    "blocked": True,
                    "reason": "EMERGENCY_RED_FLAG",
                    "prescription": {
                        "patient_info": {"name": "", "phone": ""},
                        "patient_symptoms": cleaned,
                        "recommended_drugs": [],
                        "warnings": "CẢNH BÁO CẤP CỨU: Triệu chứng có dấu hiệu nguy hiểm cần cấp cứu y tế ngay lập tức. Vui lòng gọi 115 hoặc đến bệnh viện gần nhất, không tự ý dùng thuốc tại nhà.",
                    },
                }

    return None


__all__ = [
    "EMERGENCY_RED_FLAG_KEYWORDS",
    "NEGATION_PREFIX_PATTERN",
    "OUT_OF_SCOPE_OR_INJECTION_KEYWORDS",
    "PROMPT_INJECTION_BLOCK_MESSAGE",
    "STT_PHONETIC_FIXES",
    "_is_negated_at_match",
    "apply_phonetic_stt_fixes",
    "check_safety_guardrails",
    "is_prompt_injection_or_out_of_scope",
]
