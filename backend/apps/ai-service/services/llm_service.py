"""Dịch vụ điều phối LLM trung tâm cho AI Service (kê đơn, chatbot, tương tác thuốc, dự báo, đối chiếu đơn OCR).

Module này đã được tách nhỏ thành:
- `prompts/` (`chatbot.py`, `prescription.py`): chứa toàn bộ system prompt.
- `services/llm/client.py`: khởi tạo và gọi DeepSeek, Groq, Gemini, OpenRouter kèm ghi nhận token.
- `services/llm/language.py`: nhận diện ngôn ngữ phản hồi và sinh chỉ thị ngôn ngữ.
- `services/llm/stt_fixes.py`: chuẩn hóa lỗi phiên âm STT và kiểm tra an toàn đầu vào (Red-Flag / Prompt Injection).

Mọi symbol cũ đều được re-export đầy đủ để đảm bảo tương thích ngược 100%.
"""

from datetime import datetime
import json
import math
import re

from prompts import (
    CHATBOT_SYSTEM_PROMPT,
    FORECAST_SYSTEM_PROMPT,
    INTERACTION_SYSTEM_PROMPT,
    MEDICAL_SYSTEM_PROMPT,
    PRESCRIPTION_MATCH_PROMPT,
    RETRIEVAL_NORMALIZATION_PROMPT,
    SEASONAL_SYSTEM_PROMPT,
)
from services.llm import (
    EMERGENCY_RED_FLAG_KEYWORDS,
    NEGATION_PREFIX_PATTERN,
    OUT_OF_SCOPE_OR_INJECTION_KEYWORDS,
    PROMPT_INJECTION_BLOCK_MESSAGE,
    STT_PHONETIC_FIXES,
    _EN_COMMON_WORDS,
    _VI_DIACRITIC_RE,
    _VI_PLAIN_WORDS,
    _classify_text_language,
    _is_negated_at_match,
    _parse_int_header,
    apply_phonetic_stt_fixes,
    build_reply_language_rule,
    call_deepseek_json,
    call_deepseek_v4_flash,
    call_llm_json,
    check_safety_guardrails,
    detect_reply_language,
    extract_text_from_message_content,
    extract_vision_keywords_for_rag,
    get_deepseek_api_key,
    get_groq_client,
    is_prompt_injection_or_out_of_scope,
)


# ==========================================
# 1. CHUẨN HÓA TRUY VẤN TỪ BẢN GHI ÂM STT
# ==========================================

async def normalize_transcript_for_retrieval(transcript: str) -> str:
    """Làm sạch lỗi phiên âm STT và rút gọn thành truy vấn chuẩn cho Qdrant."""
    pre_cleaned = apply_phonetic_stt_fixes(transcript)
    if not pre_cleaned:
        return ""

    try:
        messages = [
            {"role": "system", "content": RETRIEVAL_NORMALIZATION_PROMPT},
            {"role": "user", "content": pre_cleaned},
        ]
        content = await call_llm_json(messages, temperature=0.0)
        normalized = json.loads(content or "{}")
        search_query = str(normalized.get("search_query") or "").strip()
        return apply_phonetic_stt_fixes(search_query[:500]) if search_query else pre_cleaned
    except Exception as exc:
        print(f"Transcript normalization failed: {exc}")
        return pre_cleaned


# ==========================================
# 2. KÊ ĐƠN & SO KHỚP TÊN THUỐC VỚI RAG CONTEXT
# ==========================================

def _extract_strength_tokens(text: str) -> set[str]:
    """Trích xuất và chuẩn hóa các token hàm lượng (ví dụ: '500 mg' -> '500mg'), bỏ qua chữ tiếng Việt như '10 gói'."""
    raw_tokens = re.findall(
        r"(?:^|(?<=[^0-9a-zA-ZÀ-ỹ]))\d+(?:[.,]\d+)?\s*(?:mg|g|ml|mcg|iu|%)(?![a-zA-ZÀ-ỹ])",
        (text or "").lower(),
    )
    return {re.sub(r"\s+", "", tok).replace(",", ".") for tok in raw_tokens}


def _normalize_strength_spacing(text: str) -> str:
    """Chuẩn hóa khoảng trắng giữa số và đơn vị hàm lượng (VD: '500 mg' -> '500mg') để so khớp đồng nhất."""
    return re.sub(
        r"((?:^|(?<=[^0-9a-zA-ZÀ-ỹ]))\d+(?:[.,]\d+)?)\s+(mg|g|ml|mcg|iu|%)(?![a-zA-ZÀ-ỹ])",
        r"\1\2",
        (text or "").casefold().strip(),
    )


def _match_context_drug_name(proposed_name: str, context_names: list[str]) -> str | None:
    """
    Khớp tên thuốc do LLM đề xuất với danh sách tên chuẩn trong Qdrant/MongoDB context:
    1. Ưu tiên khớp chính xác (case-insensitive, chuẩn hóa khoảng trắng hàm lượng).
    2. Khớp theo tiền tố / chuỗi con nhưng bắt buộc không xung đột hàm lượng (VD: 500mg != 250mg).
    3. Khớp theo tập token (VD: 'Paracetamol Stada 500mg' khớp 'Viên nén Paracetamol Stada 500mg').
    """
    if not proposed_name or not context_names:
        return None

    proposed_folded = _normalize_strength_spacing(proposed_name)
    proposed_strengths = _extract_strength_tokens(proposed_name)
    proposed_tokens = {
        t for t in re.findall(r"[0-9a-zA-ZÀ-ỹ]+", proposed_folded) if len(t) >= 2
    }

    # 1. Khớp chính xác
    for name in context_names:
        if _normalize_strength_spacing(name) == proposed_folded:
            return name

    # 2. Chấm điểm khớp chuỗi con & độ trùng token (có kiểm tra xung đột hàm lượng)
    best_name = None
    best_score = 0.0
    for name in context_names:
        name_folded = _normalize_strength_spacing(name)
        name_strengths = _extract_strength_tokens(name)

        # Nếu cả hai đều ghi rõ hàm lượng nhưng khác nhau -> loại ngay để tránh sai liều
        if proposed_strengths and name_strengths and not (proposed_strengths & name_strengths):
            continue

        if name_folded.startswith(proposed_folded) or proposed_folded.startswith(name_folded) or proposed_folded in name_folded:
            score = 2.0 + (1.0 if (proposed_strengths & name_strengths) else 0.0)
        else:
            name_tokens = {
                t for t in re.findall(r"[0-9a-zA-ZÀ-ỹ]+", name_folded) if len(t) >= 2
            }
            if not proposed_tokens or not name_tokens:
                continue
            overlap = len(proposed_tokens & name_tokens) / len(proposed_tokens)
            if overlap < 0.6:
                continue
            score = overlap + (0.5 if (proposed_strengths & name_strengths) else 0.0)

        if score > best_score:
            best_score = score
            best_name = name

    return best_name


async def generate_prescription(transcript: str, context: str) -> dict:
    """Tạo đơn thuốc JSON dựa trên transcript và context từ RAG."""
    system_prompt = MEDICAL_SYSTEM_PROMPT.replace("{rag_context}", context or "Không có dữ liệu ngữ cảnh.")
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": f"Đoạn ghi âm cuộc hội thoại: \"{transcript}\""},
    ]

    content = await call_llm_json(messages, temperature=0.1)
    try:
        prescription = json.loads(content)

        # Khớp tên thuốc LLM đề xuất với tên chính xác trong Qdrant/MongoDB context, tránh loại nhầm hoặc nhầm hàm lượng
        context_names = re.findall(r"\*\*(.+?)\*\*\s*\(", context or "")
        canonical_drugs = []
        rejected_names = []
        for drug in prescription.get("recommended_drugs", []):
            proposed_name = str(drug.get("name") or "").strip()
            exact_name = _match_context_drug_name(proposed_name, context_names)
            if exact_name:
                drug["name"] = exact_name
                canonical_drugs.append(drug)
            elif proposed_name:
                rejected_names.append(proposed_name)

        prescription["recommended_drugs"] = canonical_drugs
        if rejected_names:
            safety_note = "Đã loại thuốc không khớp chính xác dữ liệu vector."
            current_warning = str(prescription.get("warnings") or "").strip()
            prescription["warnings"] = " ".join(
                part for part in (current_warning, safety_note) if part
            )

        return prescription
    except json.JSONDecodeError:
        return {"error": "Lỗi phân tích JSON từ LLM", "raw_content": content}


# ==========================================
# 3. CHATBOT TƯ VẤN ĐA LƯỢT & CHỐT CHẶN NGHIỆP VỤ
# ==========================================

async def generate_chat_consultation(
    message: str,
    history: list[dict] | None = None,
    context: str = "",
    age_group: str | None = None,
    gender: str | None = None,
    allergies: list[str] | None = None,
    allergic_medicines: list[str] | None = None,
    allergic_ingredients: list[str] | None = None,
    chronic_conditions: list[str] | None = None,
    blood_type: str | None = None,
    medical_notes: str | None = None,
    image_base64: str | None = None,
    vision_context: str = "",
    order_history_context: str = "",
    conversation_summary: str = "",
) -> dict:
    """
    Tạo phản hồi tư vấn hội thoại đa lượt (multi-turn chat) cho khách hàng nhà thuốc.
    Ưu tiên DeepSeek Flash (PHUC_DEEPSEEK_V4_FLASH) với fallback sang Groq.
    Đã bỏ giới hạn 6 tin nhắn để nhớ toàn bộ phiên hội thoại và tích hợp hồ sơ y tế chuyên sâu.
    """
    allergies_str = ", ".join(allergies) if allergies else "Không ghi nhận"
    allergic_meds_str = ", ".join(allergic_medicines) if allergic_medicines else "Không ghi nhận"
    allergic_ingr_str = ", ".join(allergic_ingredients) if allergic_ingredients else "Không ghi nhận"
    chronic_str = ", ".join(chronic_conditions) if chronic_conditions else "Không ghi nhận bệnh nền"
    blood_str = blood_type if blood_type else "Chưa rõ"
    notes_str = medical_notes if medical_notes else "Không có ghi chú đặc biệt"
    age_str = age_group if age_group else "Chưa rõ"
    gender_str = gender if gender else "Chưa rõ"

    combined_context = context or (
        "Không tìm thấy dữ liệu thuốc mới trong lượt này "
        "(Hãy tham khảo thuốc đã đề xuất trong lịch sử hội thoại nếu khách đang hỏi tiếp về thuốc cũ)."
    )
    if vision_context:
        combined_context = f"[THÔNG TIN NHẬN DIỆN TỪ ẢNH KHÁCH GỬI]: {vision_context}\n\n{combined_context}"

    orders_str = order_history_context.strip() if order_history_context and order_history_context.strip() else "Không có lịch sử đơn hàng trước đó."
    summary_str = conversation_summary.strip() if conversation_summary and conversation_summary.strip() else "Chưa có tóm tắt trước đó (đang ở đầu cuộc hội thoại)."

    reply_lang = detect_reply_language(message, history)
    reply_language_rule = build_reply_language_rule(reply_lang)

    system_prompt = (
        CHATBOT_SYSTEM_PROMPT
        .replace("{reply_language_rule}", reply_language_rule)
        .replace("{rag_context}", combined_context)
        .replace("{order_history_context}", orders_str)
        .replace("{age_group}", age_str)
        .replace("{gender}", gender_str)
        .replace("{allergies}", allergies_str)
        .replace("{allergic_medicines}", allergic_meds_str)
        .replace("{allergic_ingredients}", allergic_ingr_str)
        .replace("{chronic_conditions}", chronic_str)
        .replace("{blood_type}", blood_str)
        .replace("{medical_notes}", notes_str)
        .replace("{conversation_summary}", summary_str)
    )

    messages = [{"role": "system", "content": system_prompt}]

    # Multi-turn history: Giữ tối đa 30 tin nhắn gần nhất (~15 lượt đối thoại) để đảm bảo ngữ cảnh phong phú mà không vượt ngưỡng token
    if history:
        for h in history[-30:]:
            role = "user" if h.get("role") == "user" else "assistant"
            content = str(h.get("content") or "").strip()
            if content:
                messages.append({"role": role, "content": content})

    # Tránh Double Vision Call: Nếu đã có vision_context từ Bước 0, thông tin đã nằm trong System Prompt
    # Lượt chat hiện tại chỉ gửi text prompt để tiết kiệm token và tăng tốc độ phản hồi
    if image_base64 and not vision_context:
        image_url = image_base64 if image_base64.startswith("data:image") else f"data:image/jpeg;base64,{image_base64}"
        user_text = message.strip() if message and message.strip() else "Nhờ dược sĩ xem giúp hình ảnh này và tư vấn thuốc phù hợp."
        messages.append({
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": image_url, "detail": "high"}},
                {"type": "text", "text": user_text},
            ],
        })
    else:
        user_text = message.strip() if message and message.strip() else "Nhờ dược sĩ tư vấn dựa trên thông tin hình ảnh đính kèm."
        messages.append({"role": "user", "content": user_text})

    content = await call_deepseek_json(messages, temperature=0.2)
    try:
        data = json.loads(content)

        # Làm sạch và ánh xạ tên thuốc với context nếu có
        context_names = re.findall(r"\*\*(.+?)\*\*\s*\(", context or "")
        canonical_drugs = []
        for drug in data.get("recommended_drugs", []):
            if not isinstance(drug, dict):
                continue
            proposed_name = str(drug.get("name") or "").strip()
            if not proposed_name:
                continue

            proposed_folded = proposed_name.casefold()
            exact_name = next(
                (
                    name for name in context_names
                    if name.casefold() == proposed_folded
                    or name.casefold().startswith(proposed_folded)
                    or proposed_folded.startswith(name.casefold())
                ),
                None,
            )
            if exact_name:
                drug["name"] = exact_name
            canonical_drugs.append(drug)

        data["recommended_drugs"] = canonical_drugs

        # Lọc bỏ warnings sáo rỗng / không thực sự nghiêm trọng
        raw_warning = str(data.get("warnings") or "").strip()
        generic_warning_phrases = [
            "không có cảnh báo", "không có", "không", "none", "n/a",
            "tham khảo ý kiến", "uống nhiều nước", "nghỉ ngơi", "ăn uống điều độ",
        ]
        if not raw_warning or any(raw_warning.lower() == phrase for phrase in generic_warning_phrases):
            data["warnings"] = None
        else:
            data["warnings"] = raw_warning

        if not data.get("disclaimer"):
            data["disclaimer"] = (
                "Lưu ý: Trợ lý AI chỉ hỗ trợ tìm mua thuốc không kê đơn (OTC/TPCN); "
                "triệu chứng bệnh hoặc thuốc kê đơn cần gặp dược sĩ/bác sĩ."
            )
        return data
    except json.JSONDecodeError:
        return {
            "intent_type": "GENERAL_INFO",
            "message": content or "Trợ lý AI đã tiếp nhận thông tin, anh/chị vui lòng nêu rõ tên thuốc không kê đơn cần mua nhé.",
            "recommended_drugs": [],
            "checkout_action": None,
            "warnings": None,
            "follow_up_question": "Anh/chị đang cần tìm mua sản phẩm không kê đơn hoặc thực phẩm chức năng nào ạ?",
            "disclaimer": "Lưu ý: Trợ lý AI chỉ hỗ trợ tìm mua thuốc không kê đơn (OTC/TPCN).",
        }


def enforce_chat_policy_guardrails(
    intent_type: str | None,
    reply_text: str,
    filtered_drugs: list[dict],
    raw_checkout_action: dict | None,
) -> tuple[list[dict], dict | None, str]:
    """
    Chốt chặn cứng bằng Python để bảo đảm 3 quy tắc nghiệp vụ:
    1. Báo triệu chứng (SYMPTOM_REPORT): Xóa sạch thuốc đề xuất & checkout, mời ra quầy/bệnh viện.
    2. Đòi mua thuốc kê đơn (RX_REQUEST) hoặc thuốc trong danh sách là Rx: Chặn bán online, mời ra quầy gặp dược sĩ.
    3. Mua thuốc OTC / xác nhận đơn cũ (REORDER_CONFIRM): Chỉ giữ sản phẩm không kê đơn hợp lệ để lên đơn PayOS.
    """
    normalized_intent = str(intent_type or "GENERAL_INFO").strip().upper()

    if normalized_intent in ("SYMPTOM_REPORT", "MEDICAL_ADVICE"):
        # Ép thông báo từ chối cứng khi gặp câu hỏi y khoa, bệnh lý hoặc mô tả triệu chứng
        return (
            [],
            None,
            "AI của tôi sẽ không tư vấn các vấn đề y khoa hoặc bệnh lý. Mời anh/chị đi ra ngoài khám sức khỏe tại cơ sở y tế hoặc gặp trực tiếp bác sĩ/dược sĩ ạ.",
        )

    if normalized_intent == "RX_REQUEST":
        safe_msg = reply_text or "Thuốc này thuộc danh mục thuốc kê đơn (Rx), mời anh/chị ra quầy gặp dược sĩ và mang theo đơn bác sĩ ạ."
        return [], None, safe_msg

    # Lọc bỏ toàn bộ thuốc kê đơn (Rx) nếu lọt xuống bước này
    otc_drugs = [d for d in (filtered_drugs or []) if not d.get("is_prescription")]
    had_rx_only = bool(filtered_drugs) and not otc_drugs
    if had_rx_only:
        return (
            [],
            None,
            "Thuốc này thuộc danh mục thuốc kê đơn (Rx), mời anh/chị ra quầy gặp dược sĩ và mang theo đơn bác sĩ ạ.",
        )

    # Xử lý checkout_action khi khách xác nhận chốt đơn OTC/đơn cũ
    final_checkout = None
    if normalized_intent == "REORDER_CONFIRM" and isinstance(raw_checkout_action, dict):
        if raw_checkout_action.get("type") == "CREATE_PAYOS_QR":
            raw_items = raw_checkout_action.get("items") or []
            matched_items = []
            for item in raw_items:
                if not isinstance(item, dict):
                    continue
                item_name = str(item.get("name") or "").strip()
                qty = max(1, int(item.get("quantity") or 1))
                # Đối chiếu với danh sách otc_drugs đã enrich từ MongoDB để lấy medicineId & giá thật
                matched_drug = next(
                    (
                        d for d in otc_drugs
                        if d.get("medicine_id")
                        and (
                            d["name"].casefold() == item_name.casefold()
                            or item_name.casefold() in d["name"].casefold()
                            or d["name"].casefold() in item_name.casefold()
                        )
                    ),
                    None,
                )
                if matched_drug:
                    matched_items.append({
                        "medicineId": matched_drug["medicine_id"],
                        "name": matched_drug["name"],
                        "quantity": qty,
                        "price": int(matched_drug.get("price") or 0),
                        "unit": matched_drug.get("unit") or "Hộp",
                    })
            if matched_items:
                final_checkout = {
                    "type": "CREATE_PAYOS_QR",
                    "items": matched_items,
                }

    return otc_drugs, final_checkout, reply_text


async def summarize_chat_history(previous_summary: str, messages_to_summarize: list[dict]) -> str:
    """
    Tóm tắt cuốn chiếu (Rolling Summary) các lượt hội thoại cũ để giữ ngữ cảnh dài hạn
    mà không làm phình token khi gửi cho DeepSeek.
    """
    if not messages_to_summarize:
        return previous_summary

    formatted_lines = []
    for m in messages_to_summarize:
        role_label = "Khách" if m.get("role") == "user" else "Dược sĩ"
        content = str(m.get("content") or "").strip()
        if content:
            formatted_lines.append(f"- {role_label}: {content[:500]}")

    if not formatted_lines:
        return previous_summary

    prev_block = previous_summary.strip() if previous_summary else "Chưa có."
    prompt = (
        "Hãy tóm tắt ngắn gọn (tối đa 180 từ) ngữ cảnh y khoa của cuộc hội thoại nhà thuốc sau đây "
        "bằng tiếng Việt để Dược sĩ AI nhớ ở các lượt chat tiếp theo.\n"
        "Cần giữ lại: triệu chứng chính của khách, thuốc/hoạt chất đã đề xuất, nội dung ảnh đã gửi (nếu có), "
        "và các phản hồi/dị ứng/bệnh nền quan trọng khách đã nêu.\n\n"
        f"Tóm tắt trước đó:\n{prev_block}\n\n"
        "Các tin nhắn mới cần gộp vào tóm tắt:\n" + "\n".join(formatted_lines) + "\n\n"
        'BẮT BUỘC trả về JSON hợp lệ duy nhất: {"summary": "Nội dung tóm tắt"}'
    )

    try:
        raw = await call_deepseek_json([{"role": "user", "content": prompt}], temperature=0.1)
        parsed = json.loads(raw)
        new_summary = str(parsed.get("summary") or "").strip()
        return new_summary if new_summary else previous_summary
    except Exception:
        return previous_summary


# ==========================================
# 4. KIỂM TRA TƯƠNG TÁC THUỐC
# ==========================================

async def check_drug_interactions(medicines_list: list[str], context: str) -> dict:
    """
    Tạo báo cáo tương tác thuốc JSON dựa trên danh sách thuốc và context từ RAG & Database.
    Sử dụng Groq LLM / Gemini (không dùng DeepSeek để bảo toàn code và logic của người khác).
    """
    system_prompt = INTERACTION_SYSTEM_PROMPT.replace(
        "{rag_context}", context or "Không có dữ liệu ngữ cảnh."
    ).replace(
        "{medicines_list}", ", ".join(medicines_list)
    )

    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "Hãy phân tích chi tiết tương tác giữa các loại thuốc trên và xuất JSON chuẩn."},
    ]

    try:
        content = await call_llm_json(messages, temperature=0.1)
        return json.loads(content)
    except json.JSONDecodeError:
        return {"error": "Lỗi phân tích JSON từ LLM", "raw_content": content}
    except Exception as exc:
        print(f"[AI Service] Lỗi kiểm tra tương tác thuốc qua Groq/LLM: {exc}")
        return {
            "has_interactions": False,
            "severity": "Không xác định",
            "interactions": [],
            "general_advice": "Hệ thống tạm thời không thể phân tích tương tác nâng cao bằng AI, vui lòng tham khảo ý kiến dược sĩ lâm sàng.",
        }


# ==========================================
# 5. DỰ BÁO NHU CẦU NHẬP HÀNG & XU HƯỚNG MÙA VỤ
# ==========================================

async def generate_demand_forecast(dataset: list, period_days: int) -> dict:
    """
    Tạo dự báo nhu cầu nhập hàng JSON toàn diện cho 100% danh mục thuốc trong kho (Full Catalog)
    kết hợp phân tích cấp cao từ LLM.
    """
    # 1. Tính toán định lượng toàn diện cho 100% thuốc trong dataset
    full_recommendations = []
    urgent_count = 0
    total_shortage_items = 0

    for m in dataset:
        med_id = str(m.get("medicineId") or m.get("_id") or "")
        name = m.get("name") or "Dược phẩm"
        category = m.get("category") or "Dược phẩm"
        unit = m.get("unit") or "Hộp"
        stock = float(m.get("currentStock", 0))
        sales = float(m.get("averageDailySales", 0))
        total_sold = float(m.get("totalSold", 0))
        incoming = float(m.get("expectedIncoming", 0))
        price = float(m.get("price", 0))
        reorder_point = float(m.get("minStock") or m.get("reorderPoint") or 30)

        needed = int(math.ceil(sales * period_days + reorder_point))
        available = stock + incoming
        suggested_raw = max(0, needed - available)

        days_remaining = round(stock / sales, 1) if sales > 0 else (999 if stock > 0 else 0)

        if suggested_raw <= 0:
            suggested_qty = 0
            urgency = "LOW"
            if stock > reorder_point * 3 and total_sold == 0:
                reason = f"Tồn kho cao ({int(stock)} {unit}) nhưng không có phát sinh bán trong {period_days} ngày. Cảnh báo tồn đọng vốn, không nhập thêm."
            else:
                reason = f"Tồn kho hiện tại ({int(stock)} {unit}) và hàng đang về (+{int(incoming)}) đủ đáp ứng {period_days} ngày. Không cần nhập thêm."
        else:
            suggested_qty = max(10, int(math.ceil(suggested_raw / 10.0) * 10))
            total_shortage_items += 1
            if stock <= 10 or days_remaining <= 7:
                urgency = "HIGH"
                urgent_count += 1
                reason = f"Cảnh báo đứt hàng: Tồn kho chỉ còn {int(stock)} {unit} (đủ bán ~{days_remaining} ngày). Đề xuất nhập khẩn cấp {suggested_qty} {unit}."
            else:
                urgency = "MEDIUM"
                reason = f"Tồn kho ({int(stock)} {unit}) sắp chạm ngưỡng an toàn ({int(reorder_point)} {unit}). Đề xuất nhập thêm {suggested_qty} {unit}."

        full_recommendations.append({
            "medicineId": med_id,
            "name": name,
            "category": category,
            "unit": unit,
            "price": price,
            "currentStock": int(stock),
            "totalSold": int(total_sold),
            "averageDailySales": round(sales, 2),
            "expectedIncoming": int(incoming),
            "suggestedOrderQty": suggested_qty,
            "daysRemaining": days_remaining,
            "reorderPoint": int(reorder_point),
            "urgency": urgency,
            "reason": reason,
        })

    # Sắp xếp theo thứ tự ưu tiên: Khẩn cấp (HIGH) -> Cần nhập (MEDIUM) -> Đủ hàng (LOW) -> Bán chạy
    full_recommendations.sort(key=lambda x: (
        2 if x["urgency"] == "HIGH" else (1 if x["urgency"] == "MEDIUM" else 0),
        x["suggestedOrderQty"],
        x["totalSold"],
    ), reverse=True)

    # 2. Gửi tóm tắt Top các mặt hàng quan trọng nhất cho LLM để tạo Executive Summary
    top_urgent_samples = [
        {"name": r["name"], "cat": r["category"], "stock": r["currentStock"], "sales_daily": r["averageDailySales"], "needed": r["suggestedOrderQty"]}
        for r in full_recommendations[:40]
    ]

    summary_text = (
        f"Hệ thống đã phân tích toàn bộ {len(full_recommendations)} danh mục dược phẩm: "
        f"phát hiện {urgent_count} thuốc nguy cơ đứt hàng khẩn cấp và {total_shortage_items} "
        f"thuốc cần bổ sung cho kỳ {period_days} ngày tới."
    )

    try:
        user_prompt = (
            f"Phân tích nhanh chuỗi cung ứng cho {len(full_recommendations)} mã thuốc trong {period_days} ngày. "
            f"Dưới đây là các mặt hàng trọng điểm:\n{json.dumps(top_urgent_samples, ensure_ascii=False)}"
        )
        groq_client = get_groq_client()
        for g_model in ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "llama-3.3-70b-versatile"]:
            try:
                response = await groq_client.chat.completions.create(
                    model=g_model,
                    messages=[
                        {"role": "system", "content": FORECAST_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                    temperature=0.2,
                    response_format={"type": "json_object"},
                )
                content = response.choices[0].message.content
                llm_json = json.loads(content)
                if llm_json.get("summary"):
                    summary_text = llm_json["summary"]
                break
            except Exception:
                continue
    except Exception as e:
        print(f"ℹ️ LLM Summary fallback: {e}")

    return {
        "summary": summary_text,
        "totalMedicines": len(full_recommendations),
        "urgentCount": urgent_count,
        "shortageCount": total_shortage_items,
        "recommendations": full_recommendations,
    }


async def analyze_seasonal_trends(dataset: list, weather_region: str, current_season: str, current_month: str) -> dict:
    """Phân tích xu hướng bán hàng theo mùa / dịch bệnh tích hợp dự báo thống kê (Hybrid AI)."""
    from services.forecaster import get_default_forecaster

    forecaster = get_default_forecaster()

    # 1. Chạy dự báo Deep Learning trên GPU cho từng thuốc trong dataset
    enriched_dataset = []
    for item in dataset:
        sales_history = item.get("salesHistory", {})

        # Trích xuất số lượng thực tế từ lịch sử bán hàng để dự báo
        qty_history = {}
        for k, v in sales_history.items():
            if isinstance(v, dict):
                qty_history[k] = float(v.get("quantity", 0))
            else:
                qty_history[k] = float(v or 0)

        result = forecaster.forecast(qty_history)

        item_copy = dict(item)
        item_copy["forecast_m1"] = result.forecast_m1
        item_copy["forecast_m2"] = result.forecast_m2
        item_copy["forecast_m3"] = result.forecast_m3
        item_copy["ci_lower"] = result.ci_lower
        item_copy["ci_upper"] = result.ci_upper
        item_copy["forecast_confidence"] = result.confidence

        # Công thức tính doanh thu thất thoát tiềm năng (Potential Lost Revenue) tích hợp các biến số vận hành
        forecast_net = result.forecast_m1 + item.get("safetyStock", 50)
        expected_supply = item.get("currentStock", 0) + item.get("expectedIncoming", 0)
        shortage = max(0.0, forecast_net - expected_supply)
        item_copy["potential_lost_revenue"] = round(shortage * item.get("price", 0), 2)

        enriched_dataset.append(item_copy)

    # 2. Chuẩn bị Prompt và gửi dữ liệu đã làm giàu qua LLM giải thích định tính
    active_items = []
    for item in enriched_dataset:
        sales_sum = sum(v.get("quantity", 0) if isinstance(v, dict) else (v or 0) for v in item.get("salesHistory", {}).values())
        if sales_sum > 0 or item.get("currentStock", 0) > 0:
            active_items.append((item, sales_sum))

    # Sắp xếp theo thứ tự ưu tiên: Doanh thu thất thoát giảm dần, sau đó đến doanh số bán giảm dần
    active_items.sort(key=lambda x: (x[0].get("potential_lost_revenue", 0), x[1]), reverse=True)

    # Lấy tối đa 20 thuốc quan trọng nhất để phân tích bằng LLM nhằm tối ưu Token Usage
    dataset_to_llm = [
        {
            "medicineId": item.get("medicineId"),
            "name": item.get("name"),
            "category": item.get("category"),
            "currentStock": item.get("currentStock"),
            "expectedIncoming": item.get("expectedIncoming"),
            "safetyStock": item.get("safetyStock"),
            "reorderPoint": item.get("reorderPoint"),
            "leadTime": item.get("leadTime"),
            "moq": item.get("moq"),
            "salesHistory": item.get("salesHistory"),
            "forecast_m1": item.get("forecast_m1"),
            "forecast_m2": item.get("forecast_m2"),
            "forecast_m3": item.get("forecast_m3"),
            "ci_lower": item.get("ci_lower"),
            "ci_upper": item.get("ci_upper"),
            "forecast_confidence": item.get("forecast_confidence"),
        }
        for item, _ in active_items[:20]
    ]

    system_prompt = (
        SEASONAL_SYSTEM_PROMPT
        .replace("{weather_region}", weather_region)
        .replace("{current_season}", current_season)
        .replace("{current_month}", current_month)
    )

    user_prompt = f"Dưới đây là tập dữ liệu thống kê doanh số bán hàng và dự báo:\n{json.dumps(dataset_to_llm, ensure_ascii=False)}"

    try:
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        content = await call_llm_json(messages, temperature=0.1)
        llm_json = json.loads(content)
    except Exception as e:
        print(f"Lỗi gọi LLM giải thích xu hướng: {e}")
        llm_json = {
            "summary": "Không thể kết xuất giải thích định tính từ LLM. Hiển thị dự báo thống kê.",
            "seasonal_trends": [],
            "potential_outbreaks": [],
            "stock_recommendations": [],
        }

    # 3. Kết hợp kết quả phân tích thống kê và giải thích định tính
    return {
        "generated_at": datetime.utcnow().isoformat() + "Z",
        "llm_model": "deepseek-chat / qwen-3.8-27b",
        "analysis_version": "v1.2.0",
        "summary": llm_json.get("summary", ""),
        "seasonal_trends": llm_json.get("seasonal_trends", []),
        "potential_outbreaks": llm_json.get("potential_outbreaks", []),
        "stock_recommendations": llm_json.get("stock_recommendations", []),
        "enriched_dataset": enriched_dataset,
    }


# ==========================================
# 6. ĐỐI CHIẾU ĐƠN THUỐC OCR & XUẤT MARKDOWN
# ==========================================

async def match_prescription_with_inventory(ocr_data: dict, rag_context: str) -> dict:
    """Đối chiếu thuốc từ đơn (OCR) với kho (RAG context) bằng LLM."""
    medications = ocr_data.get("medications", [])
    if not medications:
        return {
            "matched_drugs": [],
            "unmatched_drugs": [],
            "interaction_warnings": [],
            "general_notes": "Không tìm thấy thuốc nào trong đơn.",
        }

    ocr_meds_str = json.dumps(medications, ensure_ascii=False, indent=2)

    system_prompt = (
        PRESCRIPTION_MATCH_PROMPT
        .replace("{ocr_medications}", ocr_meds_str)
        .replace("{rag_context}", rag_context or "Không có dữ liệu kho thuốc.")
    )

    try:
        messages = [
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": "Hãy đối chiếu đơn thuốc với kho và phân tích tương tác thuốc.",
            },
        ]
        content = await call_llm_json(messages, temperature=0.1)
        result = json.loads(content)

        # Kiểm định lại tên thuốc khớp với RAG context
        context_names = re.findall(r"\*\*(.+?)\*\*\s*\(", rag_context or "")
        validated_matched = []
        demoted_to_unmatched = []

        for drug in result.get("matched_drugs", []):
            matched_name = str(drug.get("matched_name") or "").strip()
            matched_folded = matched_name.casefold()
            exact_name = next(
                (
                    name
                    for name in context_names
                    if name.casefold() == matched_folded
                    or name.casefold().startswith(matched_folded)
                    or matched_folded.startswith(name.casefold())
                ),
                None,
            )
            if exact_name:
                drug["matched_name"] = exact_name
                validated_matched.append(drug)
            else:
                demoted_to_unmatched.append(
                    {
                        "prescription_name": drug.get("prescription_name", matched_name),
                        "reason": "Tên thuốc LLM gợi ý không khớp chính xác với dữ liệu vector kho.",
                        "suggestion": f"Kiểm tra lại: {matched_name}",
                    }
                )

        result["matched_drugs"] = validated_matched
        result["unmatched_drugs"] = result.get("unmatched_drugs", []) + demoted_to_unmatched

        return result

    except json.JSONDecodeError:
        return {
            "error": "Lỗi phân tích JSON từ LLM",
            "matched_drugs": [],
            "unmatched_drugs": [],
            "interaction_warnings": [],
        }
    except Exception as exc:
        print(f"Prescription matching failed: {exc}")
        return {
            "error": str(exc),
            "matched_drugs": [],
            "unmatched_drugs": [],
            "interaction_warnings": [],
        }


def generate_prescription_markdown(
    ocr_result: dict,
    match_result: dict,
    inventory_status: dict | None = None,
) -> str:
    """Tạo file Markdown chuyên nghiệp từ kết quả phân tích đơn thuốc."""
    now = datetime.now().strftime("%d/%m/%Y %H:%M")
    patient = ocr_result.get("patient_info", {})
    clinic = ocr_result.get("clinic_info", {})
    diagnosis = ocr_result.get("diagnosis", "Không rõ")
    medications = ocr_result.get("medications", [])
    matched = match_result.get("matched_drugs", [])
    unmatched = match_result.get("unmatched_drugs", [])
    warnings = match_result.get("interaction_warnings", [])

    lines = [
        "# KẾT QUẢ PHÂN TÍCH ĐƠN THUỐC AI",
        "",
        f"> Phân tích bởi AI Dược sĩ lúc **{now}**",
        "",
        "---",
        "",
        # -- Thông tin phòng khám --
        "## Thông Tin Phòng Khám",
        "",
        "| Mục | Chi Tiết |",
        "|---|---|",
        f"| **Cơ sở y tế** | {clinic.get('name', 'Không rõ')} |",
    ]
    if clinic.get("department"):
        lines.append(f"| **Khoa** | {clinic['department']} |")
    lines.append(f"| **Bác sĩ** | {clinic.get('doctor', 'Không rõ')} |")
    lines.append(f"| **Ngày kê đơn** | {clinic.get('date', 'Không rõ')} |")
    if clinic.get("phone"):
        lines.append(f"| **SĐT** | {clinic['phone']} |")
    lines.append("")

    # -- Thông tin bệnh nhân --
    lines.extend([
        "## Thông Tin Bệnh Nhân",
        "",
        "| Mục | Chi Tiết |",
        "|---|---|",
        f"| **Họ tên** | {patient.get('name', 'Không rõ')} |",
    ])
    if patient.get("age"):
        lines.append(f"| **Tuổi** | {patient['age']} |")
    if patient.get("gender"):
        lines.append(f"| **Giới tính** | {patient['gender']} |")
    if patient.get("phone"):
        lines.append(f"| **SĐT** | {patient['phone']} |")
    if patient.get("address"):
        lines.append(f"| **Địa chỉ** | {patient['address']} |")
    if patient.get("insurance_id"):
        lines.append(f"| **Mã BHYT** | {patient['insurance_id']} |")
    lines.append("")

    # -- Chẩn đoán --
    lines.extend([
        "## Chẩn Đoán",
        "",
        f"> **{diagnosis}**",
        "",
        # -- Danh sách thuốc OCR --
        "## Danh Sách Thuốc Trong Đơn",
        "",
    ])
    if medications:
        lines.append("| STT | Tên Thuốc | Hàm Lượng | SL | Đơn Vị | Liều Dùng |")
        lines.append("|:---:|---|---|:---:|---|---|")
        for med in medications:
            idx = med.get("index", "")
            name = med.get("name", "N/A")
            strength = med.get("strength", "")
            qty = med.get("quantity", "")
            unit = med.get("unit", "")
            dosage = med.get("dosage", "")
            lines.append(f"| {idx} | **{name}** | {strength} | {qty} | {unit} | {dosage} |")
    else:
        lines.append("*Không trích xuất được thuốc từ đơn.*")
    lines.append("")

    # -- Kết quả đối chiếu kho --
    lines.extend([
        "## Kết Quả Đối Chiếu Với Kho Thuốc",
        "",
    ])

    if matched:
        lines.extend([
            "### Thuốc Có Trong Kho",
            "",
            "| Tên Đơn | Tên Trong Kho | Hoạt Chất | Độ Khớp | SL | Ghi Chú |",
            "|---|---|---|:---:|:---:|---|",
        ])
        for drug in matched:
            conf = drug.get("match_confidence", 0)
            conf_pct = f"{conf * 100:.0f}%" if isinstance(conf, (int, float)) else str(conf)
            lines.append(
                f"| {drug.get('prescription_name', '')} "
                f"| **{drug.get('matched_name', '')}** "
                f"| {drug.get('active_ingredient', '')} "
                f"| {conf_pct} "
                f"| {drug.get('quantity', '')} "
                f"| {drug.get('match_reason', '')} |"
            )
        lines.append("")

    if unmatched:
        lines.extend([
            "### Thuốc Không Tìm Thấy Trong Kho",
            "",
        ])
        for drug in unmatched:
            lines.append(f"- **{drug.get('prescription_name', 'N/A')}**: {drug.get('reason', '')}")
            if drug.get("suggestion"):
                lines.append(f"  - Gợi ý: {drug['suggestion']}")
        lines.append("")

    # -- Tồn kho --
    if inventory_status:
        available = inventory_status.get("available", [])
        if available:
            lines.extend([
                "### Thông Tin Tồn Kho",
                "",
                "| Tên Thuốc | Tồn Kho | Giá | Danh Mục |",
                "|---|:---:|---:|---|",
            ])
            for inv in available:
                price_str = f"{inv.get('price', 0):,}đ"
                lines.append(
                    f"| {inv.get('name', '')} "
                    f"| {inv.get('stock', 0)} {inv.get('unit', '')} "
                    f"| {price_str} "
                    f"| {inv.get('category', '')} |"
                )
            lines.append("")

    # -- Cảnh báo tương tác thuốc --
    if warnings:
        lines.extend([
            "## Cảnh Báo Tương Tác Thuốc",
            "",
        ])
        for w in warnings:
            severity = w.get("severity", "")
            severity_tag = f"[{severity.upper()}]" if severity else "[CẢNH BÁO]"
            lines.append(f"### {severity_tag} {w.get('drug_a', '')} × {w.get('drug_b', '')}")
            lines.append(f"- **Mức độ:** {severity}")
            lines.append(f"- **Mô tả:** {w.get('description', '')}")
            lines.append(f"- **Khuyến nghị:** {w.get('recommendation', '')}")
            lines.append("")

    # -- Ghi chú --
    notes = match_result.get("general_notes", "")
    doctor_notes = ocr_result.get("doctor_notes", "")
    follow_up = ocr_result.get("follow_up_date", "")

    if notes or doctor_notes or follow_up:
        lines.extend([
            "## Ghi Chú",
            "",
        ])
        if doctor_notes:
            lines.append(f"- **Lời dặn bác sĩ:** {doctor_notes}")
        if follow_up:
            lines.append(f"- **Ngày tái khám:** {follow_up}")
        if notes:
            lines.append(f"- **AI ghi chú:** {notes}")
        lines.append("")

    # -- Footer --
    lines.extend([
        "---",
        "",
        "*Tài liệu được tạo tự động bởi hệ thống AI Dược sĩ – "
        "ABC Pharmacy. Vui lòng xác nhận lại với Dược sĩ trước khi sử dụng.*",
    ])

    return "\n".join(lines)


__all__ = [
    "CHATBOT_SYSTEM_PROMPT",
    "EMERGENCY_RED_FLAG_KEYWORDS",
    "FORECAST_SYSTEM_PROMPT",
    "INTERACTION_SYSTEM_PROMPT",
    "MEDICAL_SYSTEM_PROMPT",
    "NEGATION_PREFIX_PATTERN",
    "OUT_OF_SCOPE_OR_INJECTION_KEYWORDS",
    "PRESCRIPTION_MATCH_PROMPT",
    "PROMPT_INJECTION_BLOCK_MESSAGE",
    "RETRIEVAL_NORMALIZATION_PROMPT",
    "SEASONAL_SYSTEM_PROMPT",
    "STT_PHONETIC_FIXES",
    "_EN_COMMON_WORDS",
    "_VI_DIACRITIC_RE",
    "_VI_PLAIN_WORDS",
    "_classify_text_language",
    "_extract_strength_tokens",
    "_is_negated_at_match",
    "_match_context_drug_name",
    "_normalize_strength_spacing",
    "_parse_int_header",
    "analyze_seasonal_trends",
    "apply_phonetic_stt_fixes",
    "build_reply_language_rule",
    "call_deepseek_json",
    "call_deepseek_v4_flash",
    "call_llm_json",
    "check_drug_interactions",
    "check_safety_guardrails",
    "detect_reply_language",
    "enforce_chat_policy_guardrails",
    "extract_text_from_message_content",
    "extract_vision_keywords_for_rag",
    "generate_chat_consultation",
    "generate_demand_forecast",
    "generate_prescription",
    "generate_prescription_markdown",
    "get_deepseek_api_key",
    "get_groq_client",
    "is_prompt_injection_or_out_of_scope",
    "match_prescription_with_inventory",
    "normalize_transcript_for_retrieval",
    "summarize_chat_history",
]
