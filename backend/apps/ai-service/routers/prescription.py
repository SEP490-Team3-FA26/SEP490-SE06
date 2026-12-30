import base64
import json
import os
import re
import time
import traceback
import uuid
from datetime import datetime
from secrets import compare_digest
from typing import Any, List, Tuple

import httpx
import pymongo
from bson import ObjectId
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from qdrant_client.models import FieldCondition, Filter, MatchValue

from schemas.prescription import (
    ChatMessage,
    ChatRequest,
    ExportMarkdownRequest,
    InteractionRequest,
    RenameSessionRequest,
    SaveSessionRequest,
    ScanSampleRequest,
    SeasonalAnalysisRequest,
    SymptomRequest,
    VerifyCountRequest,
)
from services.business_validator import validate_and_consolidate
from services.cache_service import prescription_cache
from services.db_service import (
    format_recent_orders_context,
    get_mongo_collection,
    get_mongo_db,
    get_user_recent_orders,
    validate_drugs_in_inventory,
)
from services.drug_normalizer import normalize_extracted_items
from services.gemini_vision_service import analyze_prescription_images
from services.llm_service import (
    check_drug_interactions,
    check_safety_guardrails,
    enforce_chat_policy_guardrails,
    extract_vision_keywords_for_rag,
    generate_chat_consultation,
    generate_prescription,
    normalize_transcript_for_retrieval,
    summarize_chat_history,
)
from services.medicine_matcher import match_medicines_with_db
from services.rag_service import (
    RAGServiceUnavailable,
    get_embedding,
    get_qdrant_client,
    retrieve_medical_context,
)
from services.stt_service import transcribe_audio

# =============================================================================
# 1. XÁC THỰC NỘI BỘ & KHỞI TẠO ROUTER (FAIL-CLOSED)
# =============================================================================

def _b64url_decode(data: str) -> bytes:
    """Giải mã Base64URL an toàn cho JWT (tự bù padding '=')."""
    import base64
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def _verify_hs256_jwt(token: str, secret: str) -> bool:
    """
    Xác thực chữ ký HS256 và hạn dùng (exp) của JWT bằng thư viện chuẩn Python
    (không cần cài thêm gói pyjwt bên ngoài).
    """
    import hashlib
    import hmac

    if not token or not secret:
        return False
    parts = token.split(".")
    if len(parts) != 3:
        return False
    header_b64, payload_b64, signature_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        if header.get("alg") != "HS256":
            return False
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = hmac.new(
            secret.encode("utf-8"),
            signing_input,
            hashlib.sha256,
        ).digest()
        provided_sig = _b64url_decode(signature_b64)
        if not compare_digest(expected_sig, provided_sig):
            return False
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        exp = payload.get("exp")
        if exp is not None and float(exp) <= time.time():
            return False
        return True
    except Exception:
        return False


async def verify_internal_token(
    x_internal_token: str = Header(None),

):
    """
    Xác thực request nội bộ gửi vào AI Service:
    - Ưu tiên so sánh hằng thời gian (compare_digest) với X-Internal-Token.
    - Nếu dùng Authorization Bearer, bắt buộc xác minh chữ ký HS256 và hạn exp của JWT.
    """
    internal_secret = os.getenv("INTERNAL_SERVICE_TOKEN")
    if not internal_secret:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Server misconfigured: missing INTERNAL_SERVICE_TOKEN",
        )

    if x_internal_token and compare_digest(x_internal_token, internal_secret):
        return True
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Unauthorized internal service request",
    )

router = APIRouter(dependencies=[Depends(verify_internal_token)])

# =============================================================================
# 2. KẾT NỐI MONGODB & TIỆN ÍCH CHUẨN HÓA DỮ LIỆU
# =============================================================================

_mongo_client: pymongo.MongoClient | None = None

def get_mongo_client() -> pymongo.MongoClient:
    global _mongo_client
    if _mongo_client is None:
        uri = os.getenv("MONGODB_URI") or os.getenv("MONGODB_CONNECTION_STRING")
        if not uri:
            raise Exception("MongoDB URI not set")
        _mongo_client = pymongo.MongoClient(
            uri,
            maxPoolSize=50,
            serverSelectionTimeoutMS=5000,
        )
    return _mongo_client

def get_chat_sessions_collection():
    db = get_mongo_db()
    if db is None:
        raise Exception("Không thể kết nối MongoDB cho chat_sessions")
    return db["chat_sessions"]


def get_chat_messages_collection():
    db = get_mongo_db()
    if db is None:
        raise Exception("Không thể kết nối MongoDB cho chat_messages")
    return db["chat_messages"]


_chat_indexes_ensured = False


def ensure_chat_indexes():
    global _chat_indexes_ensured
    if _chat_indexes_ensured:
        return
    try:
        sessions_col = get_chat_sessions_collection()
        messages_col = get_chat_messages_collection()
        sessions_col.create_index([("user_id", 1), ("updated_at", -1)])
        sessions_col.create_index([("user_id", 1), ("session_id", 1)], unique=True)
        messages_col.create_index([("user_id", 1), ("session_id", 1), ("created_at", -1)])
        messages_col.create_index([("session_id", 1), ("id", 1)], unique=True)
        _chat_indexes_ensured = True
    except Exception as e:
        print(f"[AI Service] Cảnh báo tạo index chat (bỏ qua nếu dữ liệu cũ trùng): {e}", flush=True)


def _strip_base64_image(url: str | None) -> str | None:
    if not url or not isinstance(url, str):
        return None
    if url.strip().startswith("data:image"):
        return None
    return url.strip()


def _normalize_medicine_text(value: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", (value or "").lower())).strip()


def _extract_price(row: dict) -> int:
    details = row.get("thong_tin_chi_tiet") or {}
    price_raw = details.get("Giá bán") or details.get("price") or row.get("price")
    try:
        return int(float(re.sub(r"[^0-9.]", "", str(price_raw)))) if price_raw else 0
    except Exception:
        return 0


def find_inventory_medicine_for_prescription_item(item: dict) -> dict | None:
    name = (item.get("name") or "").strip()
    strength = (item.get("strength") or "").strip()
    active = (item.get("active_ingredient") or "").strip()
    if not name:
        return None

    collection = get_mongo_collection()
    search_terms = [f"{name} {strength}".strip(), name, active]
    candidates: list[dict] = []

    for term in search_terms:
        if not term or term == "Không rõ":
            continue
        cursor = collection.find(
            {
                "$or": [
                    {"name": {"$regex": re.escape(term), "$options": "i"}},
                    {"active_ingredient": {"$regex": re.escape(term), "$options": "i"}},
                    {"thong_tin_chi_tiet.Thành phần": {"$regex": re.escape(term), "$options": "i"}},
                ]
            }
        ).limit(12)
        candidates.extend(list(cursor))

    if not candidates:
        return None

    wanted_tokens = set(_normalize_medicine_text(f"{name} {strength}").split())

    def score(row: dict) -> tuple[int, int, int]:
        haystack = _normalize_medicine_text(
            " ".join(
                [
                    row.get("name") or "",
                    row.get("active_ingredient") or "",
                    ((row.get("thong_tin_chi_tiet") or {}).get("Thành phần") or ""),
                ]
            )
        )
        haystack_tokens = set(haystack.split())
        token_hits = len(wanted_tokens & haystack_tokens)
        stock = int(row.get("stock") or row.get("stock_quantity") or 0)
        exact_strength = 1 if strength and _normalize_medicine_text(strength) in haystack else 0
        return (token_hits, exact_strength, stock)

    return max(candidates, key=score)


def build_direct_inventory_match(ocr_result: dict) -> tuple[dict, dict]:
    matched_drugs = []
    unmatched_drugs = []
    available = []
    unavailable = []

    for item in ocr_result.get("medications", []):
        if not isinstance(item, dict):
            continue
        medicine = find_inventory_medicine_for_prescription_item(item)
        prescription_name = " ".join(
            part
            for part in [item.get("name", ""), item.get("strength", "")]
            if part and part != "Không rõ"
        ).strip()
        quantity = item.get("quantity") or 1
        unit = item.get("unit") or "Hộp"

        if not medicine:
            unmatched_drugs.append({"prescription_name": prescription_name, "reason": "Không tìm thấy trong database"})
            unavailable.append({"name": prescription_name, "reason": "Không tìm thấy trong database"})
            continue

        stock = int(medicine.get("stock") or medicine.get("stock_quantity") or 0)
        price = _extract_price(medicine)
        matched_item = {
            "prescription_name": prescription_name,
            "matched_name": medicine.get("name"),
            "medicine_id": str(medicine.get("_id")),
            "quantity": quantity,
            "unit": medicine.get("unit") or unit,
            "price": price,
            "confidence": 0.92,
            "notes": "Khớp trực tiếp từ database theo tên/hoạt chất/hàm lượng.",
        }
        matched_drugs.append(matched_item)

        inventory_item = {
            "medicine_id": str(medicine.get("_id")),
            "name": medicine.get("name"),
            "quantity": quantity,
            "unit": medicine.get("unit") or unit,
            "price": price,
            "stock": stock,
            "status": "available" if stock > 0 else "out_of_stock",
        }
        if stock > 0:
            available.append(inventory_item)
        else:
            unavailable.append(inventory_item)

    return (
        {
            "matched_drugs": matched_drugs,
            "unmatched_drugs": unmatched_drugs,
            "interaction_warnings": [],
            "general_notes": "Đã khớp thuốc trực tiếp từ database cho đơn thuốc mẫu QR.",
        },
        {"available": available, "unavailable": unavailable},
    )


async def build_prescription_scan_response(ocr_result: dict, start_time: float):
    medications = ocr_result.get("medications", [])
    all_context_parts = []

    for med in medications:
        med_name = med.get("name", "")
        if not med_name or med_name == "Không rõ":
            continue
        query_parts = [med_name]
        if med.get("active_ingredient") and med.get("active_ingredient") != "Không rõ":
            query_parts.append(med["active_ingredient"])
        if med.get("strength") and med.get("strength") != "Không rõ":
            query_parts.append(med["strength"])
        query = " ".join(query_parts)

        try:
            context = await retrieve_medical_context(query, top_k=2)
            if context:
                all_context_parts.append(context)
        except RAGServiceUnavailable:
            pass

    full_rag_context = "\n\n".join(all_context_parts) if all_context_parts else ""

    from services.llm_service import (
        match_prescription_with_inventory,
        generate_prescription_markdown,
    )

    match_result = await match_prescription_with_inventory(ocr_result, full_rag_context)
    matched_names = [
        drug.get("matched_name")
        for drug in match_result.get("matched_drugs", [])
        if drug.get("matched_name")
    ]
    inventory_status = await validate_drugs_in_inventory(matched_names)

    if not match_result.get("matched_drugs") or not inventory_status.get("available"):
        direct_match_result, direct_inventory_status = build_direct_inventory_match(ocr_result)
        if direct_match_result.get("matched_drugs"):
            match_result = direct_match_result
            inventory_status = direct_inventory_status

    available_by_name = {
        (item.get("name") or "").lower(): item
        for item in inventory_status.get("available", [])
        if isinstance(item, dict)
    }
    for drug in match_result.get("matched_drugs", []):
        if not isinstance(drug, dict):
            continue
        matched_name = (drug.get("matched_name") or "").lower()
        inventory_item = available_by_name.get(matched_name)
        if not inventory_item:
            continue
        drug.setdefault("medicine_id", inventory_item.get("medicine_id") or inventory_item.get("id"))
        drug.setdefault("price", inventory_item.get("price"))
        drug.setdefault("unit", inventory_item.get("unit"))

    markdown_content = generate_prescription_markdown(
        ocr_result, match_result, inventory_status
    )

    return {
        "success": True,
        "ocr_result": ocr_result,
        "matched_drugs": match_result.get("matched_drugs", []),
        "unmatched_drugs": match_result.get("unmatched_drugs", []),
        "interaction_warnings": match_result.get("interaction_warnings", []),
        "general_notes": match_result.get("general_notes", ""),
        "inventory_status": inventory_status,
        "markdown_content": markdown_content,
        "rag_context_used": bool(full_rag_context),
        "processing_time_sec": round(time.time() - start_time, 2),
    }

# =============================================================================
# 3. CHUYỂN ĐỔI GIỌNG NÓI & TƯ VẤN KÊ ĐƠN (STT + RAG + LLM)
# =============================================================================

@router.post("/api/ai/transcribe")
async def transcribe_speech_only(
    audio: UploadFile = File(...)
):
    """
    Endpoint bóc tách âm thanh siêu tốc sang văn bản tiếng Việt (Groq Whisper / Google Gemini)
    Thời gian phản hồi ~300ms - 600ms, phục vụ live transcription như ChatGPT.
    """
    start_time = time.time()
    try:
        text = await transcribe_audio(audio)
        return {
            "success": bool(text and text.strip()),
            "text": text or "",
            "processing_time_sec": round(time.time() - start_time, 2)
        }
    except ValueError as ve:
        raise HTTPException(status_code=413, detail=str(ve))
    except Exception:
        raise HTTPException(status_code=503, detail="Dịch vụ chuyển đổi giọng nói tạm thời gián đoạn")

@router.post("/api/prescription")
async def recommend_prescription(
    audio: UploadFile = File(...),
    patient_id: str = Form(None),
    branch_id: str = Form(None)
):
    start_time = time.time()
    try:
        # Step 1: STT - Nhận diện giọng nói (Groq Whisper -> Google Gemini Multimodal)
        transcribed_text = await transcribe_audio(audio)
        if not transcribed_text or not transcribed_text.strip():
            return {
                "success": False,
                "transcribed_text": "",
                "prescription": {"recommended_drugs": []},
                "inventory_status": {"available": [], "unavailable": []},
                "branch_id": branch_id,
                "message": "Không nhận diện được giọng nói trong file ghi âm.",
                "processing_time_sec": round(time.time() - start_time, 2)
            }
        
        # Step 1.5: Kiểm tra an toàn đầu vào (tạp âm, prompt injection, cấp cứu Red-Flag)
        guardrail = check_safety_guardrails(transcribed_text)
        if guardrail and guardrail.get("blocked"):
            return {
                "success": True,
                "transcribed_text": transcribed_text,
                "rag_query": "",
                "prescription": guardrail["prescription"],
                "inventory_status": {"available": [], "unavailable": []},
                "branch_id": branch_id,
                "rag_context_used": False,
                "guardrail_triggered": guardrail["reason"],
                "processing_time_sec": round(time.time() - start_time, 2)
            }

        # Step 2: Chuẩn hóa lỗi STT trước khi truy vấn vector DB.
        rag_query = await normalize_transcript_for_retrieval(transcribed_text)

        # Step 3: RAG - Lấy context y tế từ Qdrant Vector DB & MongoDB (Branch Inventory-Aware)
        context = await retrieve_medical_context(rag_query, branch_id=branch_id)
        
        # Step 4: LLM - Kê đơn
        prescription = await generate_prescription(rag_query, context)
        
        # Step 5: DB Validation - Kiểm tra tồn kho vật lý tại chi nhánh & tìm thuốc thay thế
        drug_names = [drug.get("name") for drug in prescription.get("recommended_drugs", []) if drug.get("name")]
        inventory_status = await validate_drugs_in_inventory(drug_names, branch_id=branch_id)
        
        # Output kết quả
        return {
            "success": True,
            "transcribed_text": transcribed_text,
            "rag_query": rag_query,
            "prescription": prescription,
            "inventory_status": inventory_status,
            "branch_id": branch_id,
            "rag_context_used": bool(context),
            "processing_time_sec": round(time.time() - start_time, 2)
        }
    except RAGServiceUnavailable as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/api/ai/symptom-consult")
async def symptom_consult(req: SymptomRequest):
    start_time = time.time()
    cleaned_symptoms = (req.symptoms or "").strip()
    if not cleaned_symptoms:
        raise HTTPException(status_code=400, detail="Vui lòng nhập mô tả triệu chứng hợp lệ.")
    if len(cleaned_symptoms) > 2000:
        raise HTTPException(status_code=400, detail="Nội dung triệu chứng vượt quá giới hạn 2000 ký tự.")

    try:
        # Kiểm tra an toàn đầu vào (cấp cứu Red-Flag, prompt injection, tạp âm)
        guardrail = check_safety_guardrails(cleaned_symptoms)
        if guardrail and guardrail.get("blocked"):
            return {
                "success": True,
                "prescription": guardrail["prescription"],
                "inventory_status": {"available": [], "unavailable": []},
                "branch_id": req.branch_id,
                "rag_context_used": False,
                "guardrail_triggered": guardrail["reason"],
                "processing_time_sec": round(time.time() - start_time, 2)
            }

        # Step 1: RAG - Lấy context y tế từ Qdrant / MongoDB ưu tiên kho chi nhánh
        context = await retrieve_medical_context(cleaned_symptoms, branch_id=req.branch_id)
        
        # Step 2: LLM - Kê đơn
        prescription = await generate_prescription(cleaned_symptoms, context)
        
        # Step 3: DB Validation - Kiểm tra tồn kho vật lý tại chi nhánh & tìm thuốc thay thế
        drug_names = [drug.get("name") for drug in prescription.get("recommended_drugs", []) if drug.get("name")]
        inventory_status = await validate_drugs_in_inventory(drug_names, branch_id=req.branch_id)
        
        return {
            "success": True,
            "prescription": prescription,
            "inventory_status": inventory_status,
            "branch_id": req.branch_id,
            "rag_context_used": bool(context),
            "processing_time_sec": round(time.time() - start_time, 2)
        }
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

# =============================================================================
# 4. CHATBOT TƯ VẤN SỨC KHỎE ĐA LƯỢT & QUẢN LÝ PHIÊN HỘI THOẠI
# =============================================================================

def enrich_drugs_with_inventory(recommended_drugs: list[dict]) -> list[dict]:
    """
    Ánh xạ thuốc đề xuất từ LLM với tồn kho thực tế trong MongoDB:
    Lấy ID, giá, đơn vị, phân loại (TPCN vs Kê đơn), ảnh và số lượng tồn kho.
    """
    enriched = []
    collection = None
    try:
        collection = get_mongo_collection()
    except Exception as exc:
        print(f"Không thể kết nối MongoDB để kiểm tra tồn kho thuốc: {exc}")

    for item in recommended_drugs:
        if not isinstance(item, dict):
            continue
        drug_name = str(item.get("name") or "").strip()
        if not drug_name:
            continue

        medicine_doc = None
        if collection is not None:
            try:
                # 1. Tìm chính xác theo tên
                medicine_doc = collection.find_one({"name": drug_name})
                # 2. Tìm không phân biệt hoa thường / regex
                if not medicine_doc:
                    medicine_doc = collection.find_one({"name": {"$regex": re.escape(drug_name), "$options": "i"}})
                # 3. Tìm theo hoạt chất nếu có
                active = item.get("active_ingredient")
                if not medicine_doc and active and active != "Không rõ":
                    medicine_doc = collection.find_one({"active_ingredient": {"$regex": re.escape(str(active)), "$options": "i"}})
            except Exception as e:
                print(f"Lỗi tìm kiếm MongoDB cho '{drug_name}': {e}")

        if medicine_doc:
            stock = int(medicine_doc.get("stock") or medicine_doc.get("stock_quantity") or 0)
            details = medicine_doc.get("thong_tin_chi_tiet") or {}
            price_raw = details.get("Giá bán") or details.get("price") or medicine_doc.get("price")
            try:
                price = int(float(re.sub(r'[^0-9.]', '', str(price_raw)))) if price_raw else 50000
            except Exception:
                price = 50000

            classification = (
                medicine_doc.get("drug_classification")
                or medicine_doc.get("classification")
                or "NON_PRESCRIPTION"
            )
            rx_detail = details.get("Thuốc cần kê toa")
            is_rx = bool(
                medicine_doc.get("prescription_status") == 1
                or medicine_doc.get("prescriptionStatus") == 1
                or medicine_doc.get("is_prescription") is True
                or medicine_doc.get("isPrescription") is True
                or str(classification).upper() in ["PRESCRIPTION", "PRESCRIPTION_ANTIBIOTIC", "ETC", "RX"]
                or rx_detail in ["Có", "Co", True, "true", 1]
            )
            if is_rx and str(classification).upper() == "NON_PRESCRIPTION":
                classification = "PRESCRIPTION"

            is_supp = str(classification).upper() in ["SUPPLEMENT", "COMMON_SUPPLEMENT", "THỰC PHẨM CHỨC NĂNG"]

            # Ưu tiên lấy liều dùng & cách dùng chuẩn từ kho tri thức thuốc (thong_tin_chi_tiet / default_dosage)
            verified_dosage = (
                details.get("Liều dùng")
                or details.get("Liều dùng và cách dùng")
                or medicine_doc.get("default_dosage")
                or item.get("dosage")
                or "Theo hướng dẫn trên bao bì sản phẩm"
            )
            verified_usage = (
                details.get("Cách dùng")
                or details.get("Hướng dẫn sử dụng")
                or medicine_doc.get("usage")
                or item.get("usage")
                or "Theo hướng dẫn trên bao bì sản phẩm"
            )

            enriched.append({
                "medicine_id": str(medicine_doc.get("_id")),
                "name": medicine_doc.get("name") or drug_name,
                "active_ingredient": item.get("active_ingredient") or medicine_doc.get("active_ingredient") or "",
                "dosage": verified_dosage,
                "usage": verified_usage,
                "price": price,
                "stock": stock,
                "unit": medicine_doc.get("unit") or "Hộp",
                "category": medicine_doc.get("category") or details.get("Danh mục") or "Dược phẩm",
                "image": medicine_doc.get("image") or medicine_doc.get("image_url") or "",
                "drug_classification": classification,
                "is_prescription": is_rx,
                "prescription_status": 1 if is_rx else 0,
                "is_supplement": is_supp,
                "in_stock": stock > 0
            })
        else:
            enriched.append({
                "medicine_id": None,
                "name": drug_name,
                "active_ingredient": item.get("active_ingredient") or "",
                "dosage": item.get("dosage") or "Tham khảo ý kiến chuyên môn",
                "usage": item.get("usage") or "Theo chỉ định",
                "price": 0,
                "stock": 0,
                "unit": "Hộp",
                "category": "Dược phẩm",
                "image": "",
                "drug_classification": "NON_PRESCRIPTION",
                "is_prescription": False,
                "prescription_status": 0,
                "is_supplement": False,
                "in_stock": False
            })

    return enriched

def filter_safe_and_unique_drugs(
    enriched_drugs: list[dict],
    req: Any,
    existing_warnings: str = ""
) -> tuple[list[dict], str]:
    """
    Chốt chặn an toàn lâm sàng bằng code cứng (Deterministic Post-Processing Guardrail):
    1. Chặn dị ứng (INV-AI-02): Loại bỏ thuốc nếu tên hoặc hoạt chất trùng với tiền sử dị ứng của khách.
    2. Chống trùng lặp hoạt chất: Nếu có 2 thuốc cùng chung hoạt chất chính, chỉ giữ lại 1 sản phẩm đầu tiên.
    """
    allergy_keywords = set()
    for item in (req.allergies or []) + (req.allergic_medicines or []) + (req.allergic_ingredients or []):
        if item and isinstance(item, str) and item.strip():
            allergy_keywords.add(item.strip().lower())

    warnings_list = [existing_warnings.strip()] if existing_warnings and existing_warnings.strip() else []

    # 1. Bộ lọc dị ứng
    safe_drugs = []
    for drug in enriched_drugs:
        drug_name = (drug.get("name") or "").lower()
        active_ingr = (drug.get("active_ingredient") or "").lower()

        matched_allergy = None
        for allergy in allergy_keywords:
            if allergy in drug_name or (active_ingr and allergy in active_ingr):
                matched_allergy = allergy
                break

        if matched_allergy:
            warn_msg = f"CẢNH BÁO AN TOÀN DỊ ỨNG: Đã tự động loại bỏ sản phẩm '{drug.get('name')}' do hồ sơ y tế có tiền sử dị ứng với '{matched_allergy}'."
            if warn_msg not in warnings_list:
                warnings_list.append(warn_msg)
        else:
            safe_drugs.append(drug)

    # 2. Chống trùng lặp hoạt chất
    unique_drugs = []
    seen_actives = set()

    for drug in safe_drugs:
        active_raw = (drug.get("active_ingredient") or "").strip().lower()
        if active_raw and active_raw not in ["không rõ", "chưa rõ", "none", ""]:
            main_active = re.split(r"[,\+\/;]", active_raw)[0].strip()
            main_active_clean = re.sub(r"\d+\s*(mg|g|ml|mcg|iu|%)\b", "", main_active).strip()
            key = main_active_clean or main_active
            if key in seen_actives:
                continue
            seen_actives.add(key)
            unique_drugs.append(drug)
        else:
            unique_drugs.append(drug)

    final_warnings = " ".join(warnings_list).strip()
    return unique_drugs, final_warnings


async def _update_session_rolling_summary(user_id: str, session_id: str):
    """
    Chạy nền: khi phiên chat vượt 16 tin nhắn, tóm tắt cuốn chiếu các tin cũ
    (chừa lại 10 tin gần nhất) để DeepSeek luôn nhớ ngữ cảnh dài hạn.
    """
    try:
        sessions_col = get_chat_sessions_collection()
        messages_col = get_chat_messages_collection()
        session_doc = sessions_col.find_one({"user_id": user_id, "session_id": session_id})
        if not session_doc:
            return

        prev_summary = str(session_doc.get("summary") or "")
        summarized_count = int(session_doc.get("summarized_count") or 0)

        msg_filter = {
            "user_id": user_id,
            "session_id": session_id,
            "id": {"$not": {"$regex": "^welcome"}},
        }
        total = messages_col.count_documents(msg_filter)
        if total < 16 or (total - summarized_count) < 10:
            return

        target_end = total - 10
        chunk_docs = list(
            messages_col.find(msg_filter)
            .sort("created_at", 1)
            .skip(summarized_count)
            .limit(target_end - summarized_count)
        )
        if not chunk_docs:
            return

        chunk_payload = []
        for d in chunk_docs:
            role = "user" if d.get("sender") == "user" else "assistant"
            parts = [str(d.get("text") or "").strip()]
            if d.get("vision_summary"):
                parts.append(f"[Ảnh đã gửi: {d['vision_summary']}]")
            if d.get("drugs"):
                drug_names = ", ".join([str(dr.get("name") or "") for dr in d["drugs"] if dr.get("name")])
                if drug_names:
                    parts.append(f"[Thuốc đề xuất: {drug_names}]")
            content = " ".join(filter(None, parts)).strip()
            if content:
                chunk_payload.append({"role": role, "content": content})

        if not chunk_payload:
            return

        new_summary = await summarize_chat_history(prev_summary, chunk_payload)
        if new_summary and new_summary != prev_summary:
            sessions_col.update_one(
                {"user_id": user_id, "session_id": session_id},
                {"$set": {"summary": new_summary, "summarized_count": target_end}},
            )
    except Exception as e:
        print(f"[AI Service] Lỗi rolling summary ({session_id}): {e}", flush=True)


@router.post("/api/ai/chat")
async def chat_consult(req: ChatRequest, background_tasks: BackgroundTasks):
    """
    Endpoint tư vấn sức khỏe & đề xuất sản phẩm hội thoại đa lượt (Chatbot Giai đoạn 1)
    Hỗ trợ DeepSeek Flash với fallback an toàn, xử lý ảnh (Vision) và nhớ ngữ cảnh.
    """
    start_time = time.time()
    try:
        # Kiểm tra an toàn đầu vào (Red-Flag cấp cứu, Prompt Injection) đồng nhất với endpoint kê đơn
        if req.message:
            guardrail = check_safety_guardrails(req.message)
            if guardrail and (not req.image_base64 or guardrail.get("reason") != "EMPTY_OR_NOISE"):
                warning_msg = guardrail["prescription"]["warnings"]
                return {
                    "success": True,
                    "message": warning_msg,
                    "reply": warning_msg,
                    "drugs": [],
                    "warnings": warning_msg,
                    "follow_up_question": "",
                    "disclaimer": "Lưu ý: Thông tin chỉ mang tính tham khảo. Vui lòng liên hệ bác sĩ hoặc cơ sở y tế gần nhất khi cần cấp cứu.",
                    "image_url": "",
                    "vision_summary": "",
                    "rag_context_used": False,
                    "vision_used": False,
                    "guardrail_triggered": guardrail.get("reason"),
                    "processing_time_sec": round(time.time() - start_time, 2),
                }

        # Bước 0: Nếu có ảnh gửi kèm, trích xuất tên thuốc / hoạt chất / triệu chứng từ ảnh trước
        vision_context = ""
        if req.image_base64:
            vision_context = await extract_vision_keywords_for_rag(req.image_base64, req.message)

        # Bước 1: Xây dựng câu truy vấn RAG có nhớ ngữ cảnh sạch (Chỉ lấy tin nhắn user tránh loãng vector)
        user_history_texts = [
            h.content for h in req.history[-4:]
            if h.role == "user" and h.content
        ][-2:]

        # Nếu câu hỏi hiện tại là câu hỏi nối tiếp ngắn, lấy thêm tên thuốc ở lượt bot gần nhất
        last_bot_drugs = ""
        if len((req.message or "").split()) <= 7:
            for h in reversed(req.history):
                if h.role == "assistant" and "[Thuốc Dược sĩ đã đề xuất" in h.content:
                    match = re.search(r"\[Thuốc Dược sĩ đã đề xuất.*?\]", h.content)
                    if match:
                        last_bot_drugs = match.group(0)
                    break

        query_parts = user_history_texts + ([last_bot_drugs] if last_bot_drugs else []) + ([vision_context] if vision_context else []) + ([req.message] if req.message else [])
        rag_query = " | ".join(filter(None, query_parts)).strip()

        context = await retrieve_medical_context(rag_query) if rag_query else ""

        # Bước 1.5: Tra cứu lịch sử đơn hàng gần đây của khách (phục vụ hỏi lại "cái hộp hôm trước mua")
        recent_orders = get_user_recent_orders(req.user_id, limit=5) if req.user_id else []
        order_history_context = format_recent_orders_context(recent_orders)

        # Lấy Rolling Summary nếu user đã đăng nhập và có session_id
        conversation_summary = ""
        if req.user_id and req.session_id:
            try:
                sess_doc = get_chat_sessions_collection().find_one(
                    {"user_id": req.user_id, "session_id": req.session_id},
                    {"summary": 1},
                )
                if sess_doc and sess_doc.get("summary"):
                    conversation_summary = str(sess_doc["summary"])
            except Exception as e:
                print(f"[AI Service] Không đọc được summary session {req.session_id}: {e}", flush=True)

        # Bước 2: Gọi LLM Chatbot đa lượt (hỗ trợ cả text, vision, lịch sử đơn cũ, rolling summary và hồ sơ y tế chuyên sâu)
        history_dicts = [{"role": h.role, "content": h.content} for h in req.history]
        chat_res = await generate_chat_consultation(
            message=req.message or "Tư vấn hình ảnh đính kèm",
            history=history_dicts,
            context=context,
            age_group=req.age_group,
            gender=req.gender,
            allergies=req.allergies,
            allergic_medicines=req.allergic_medicines,
            allergic_ingredients=req.allergic_ingredients,
            chronic_conditions=req.chronic_conditions,
            blood_type=req.blood_type,
            medical_notes=req.medical_notes,
            image_base64=req.image_base64,
            vision_context=vision_context,
            order_history_context=order_history_context,
            conversation_summary=conversation_summary,
        )

        # Bước 3: Enrich thông tin tồn kho và giá bán thuốc thực tế
        raw_recommended = chat_res.get("recommended_drugs", [])
        enriched_drugs = enrich_drugs_with_inventory(raw_recommended)

        # Bước 4: Chốt chặn an toàn lâm sàng & Chống trùng lặp hoạt chất bằng Python code cứng
        filtered_drugs, final_warnings = filter_safe_and_unique_drugs(
            enriched_drugs, req, chat_res.get("warnings") or ""
        )

        # Bước 5: Chốt chặn 3 luồng nghiệp vụ (Từ chối triệu chứng / Chặn thuốc Rx / Hỗ trợ chốt đơn OTC)
        intent_type = chat_res.get("intent_type") or "GENERAL_INFO"
        raw_reply = chat_res.get("message") or "Trợ lý AI đã tiếp nhận thông tin từ anh/chị."
        safe_drugs, final_checkout_action, safe_reply = enforce_chat_policy_guardrails(
            intent_type=intent_type,
            reply_text=raw_reply,
            filtered_drugs=filtered_drugs,
            raw_checkout_action=chat_res.get("checkout_action"),
        )

        follow_up_q = "" if str(intent_type).upper() in ("SYMPTOM_REPORT", "MEDICAL_ADVICE", "RX_REQUEST") else (chat_res.get("follow_up_question") or "")
        disclaimer_text = chat_res.get("disclaimer") or "Lưu ý: Trợ lý AI chỉ hỗ trợ tìm mua thuốc không kê đơn (OTC/TPCN); triệu chứng bệnh hoặc thuốc kê đơn cần gặp dược sĩ/bác sĩ."
        safe_image_url = _strip_base64_image(req.image_url)

        # Bước 6: Lưu trực tiếp 2 tin nhắn (user + bot) vào MongoDB nếu đã đăng nhập
        if req.user_id and req.session_id:
            try:
                now_ms = int(time.time() * 1000)
                time_str = time.strftime("%H:%M", time.localtime())
                user_msg_doc = {
                    "id": f"user-{now_ms}",
                    "session_id": req.session_id,
                    "user_id": req.user_id,
                    "sender": "user",
                    "text": req.message or "",
                    "image_url": safe_image_url,
                    "vision_summary": vision_context or "",
                    "timestamp": time_str,
                    "created_at": now_ms,
                }
                bot_msg_doc = {
                    "id": f"bot-{now_ms + 1}",
                    "session_id": req.session_id,
                    "user_id": req.user_id,
                    "sender": "bot",
                    "text": safe_reply,
                    "drugs": safe_drugs,
                    "warnings": final_warnings or "",
                    "follow_up_question": follow_up_q,
                    "disclaimer": disclaimer_text,
                    "timestamp": time_str,
                    "created_at": now_ms + 1,
                }
                get_chat_messages_collection().insert_many([user_msg_doc, bot_msg_doc])

                sessions_col = get_chat_sessions_collection()
                existing_sess = sessions_col.find_one(
                    {"user_id": req.user_id, "session_id": req.session_id},
                    {"title": 1},
                )
                auto_title = None
                if not existing_sess or not existing_sess.get("title") or existing_sess.get("title") == "Cuộc trò chuyện mới":
                    raw_title = (req.message or "").strip()
                    if raw_title:
                        auto_title = raw_title[:40] + ("..." if len(raw_title) > 40 else "")
                    else:
                        auto_title = "Tư vấn hình ảnh"

                set_fields: dict[str, Any] = {
                    "updated_at": now_ms + 1,
                    "last_message_preview": safe_reply[:100],
                }
                if auto_title:
                    set_fields["title"] = auto_title

                sessions_col.update_one(
                    {"user_id": req.user_id, "session_id": req.session_id},
                    {
                        "$set": set_fields,
                        "$inc": {"message_count": 2},
                        "$setOnInsert": {
                            "created_at": now_ms,
                            "summary": "",
                            "summarized_count": 0,
                        },
                    },
                    upsert=True,
                )
                background_tasks.add_task(_update_session_rolling_summary, req.user_id, req.session_id)
            except Exception as persist_err:
                print(f"[AI Service] Lỗi lưu chat server-side ({req.session_id}): {persist_err}", flush=True)

        return {
            "success": True,
            "intent_type": intent_type,
            "message": safe_reply,
            "reply": safe_reply,
            "drugs": safe_drugs,
            "checkout_action": final_checkout_action,
            "warnings": final_warnings,
            "follow_up_question": follow_up_q,
            "disclaimer": disclaimer_text,
            "image_url": safe_image_url,
            "vision_summary": vision_context or "",
            "rag_context_used": bool(context),
            "vision_used": bool(req.image_base64),
            "processing_time_sec": round(time.time() - start_time, 2)
        }
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/ai/chat/sessions")
async def get_chat_sessions(user_id: str, page: int = 1, limit: int = 20):
    """
    Lấy danh sách metadata các phiên trò chuyện của user từ MongoDB (có phân trang, không tải toàn bộ messages)
    """
    if not user_id:
        raise HTTPException(status_code=400, detail="Thiếu user_id")
    try:
        page = max(1, page)
        limit = max(1, min(limit, 50))
        skip = (page - 1) * limit

        col = get_chat_sessions_collection()
        total = col.count_documents({"user_id": user_id})
        docs = list(
            col.find(
                {"user_id": user_id},
                {
                    "session_id": 1,
                    "title": 1,
                    "created_at": 1,
                    "updated_at": 1,
                    "message_count": 1,
                    "last_message_preview": 1,
                    "summary": 1,
                    "messages": {"$slice": -1},
                },
            )
            .sort("updated_at", -1)
            .skip(skip)
            .limit(limit)
        )
        sessions = []
        for doc in docs:
            legacy_msgs = doc.get("messages") or []
            msg_count = doc.get("message_count")
            if msg_count is None:
                msg_count = len(legacy_msgs)
            preview = doc.get("last_message_preview")
            if not preview and legacy_msgs:
                preview = str(legacy_msgs[-1].get("text") or "")[:100]
            sessions.append({
                "id": doc.get("session_id"),
                "title": doc.get("title") or "Cuộc trò chuyện",
                "createdAt": doc.get("created_at") or int(time.time() * 1000),
                "updatedAt": doc.get("updated_at") or int(time.time() * 1000),
                "messageCount": msg_count,
                "lastMessagePreview": preview or "",
                "summary": doc.get("summary") or "",
            })
        return {
            "success": True,
            "sessions": sessions,
            "total": total,
            "page": page,
            "limit": limit,
            "hasMore": (skip + len(sessions)) < total,
        }
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/ai/chat/sessions/{session_id}/messages")
async def get_chat_session_messages(
    session_id: str,
    user_id: str,
    before: int | None = None,
    limit: int = 30,
):
    """
    Lazy-load tin nhắn của 1 phiên trò chuyện theo phân trang cursor (before = created_at).
    Tương thích ngược với dữ liệu cũ lưu mảng messages trong chat_sessions.
    """
    if not user_id or not session_id:
        raise HTTPException(status_code=400, detail="Thiếu user_id hoặc session_id")
    try:
        limit = max(1, min(limit, 100))
        msg_col = get_chat_messages_collection()
        query: dict[str, Any] = {"user_id": user_id, "session_id": session_id}
        if before is not None:
            query["created_at"] = {"$lt": before}

        raw_docs = list(msg_col.find(query).sort("created_at", -1).limit(limit + 1))

        # Tương thích ngược: nếu chat_messages chưa có gì ở trang đầu, đọc từ mảng messages cũ trong chat_sessions
        if not raw_docs and before is None:
            sess_doc = get_chat_sessions_collection().find_one(
                {"user_id": user_id, "session_id": session_id},
                {"messages": 1},
            )
            legacy = sess_doc.get("messages") if sess_doc else None
            if isinstance(legacy, list) and legacy:
                sliced = legacy[-limit:]
                formatted_legacy = []
                for idx, m in enumerate(sliced):
                    formatted_legacy.append({
                        "id": m.get("id") or f"legacy-{idx}",
                        "sender": m.get("sender") or "bot",
                        "text": m.get("text") or "",
                        "drugs": m.get("drugs") or [],
                        "warnings": m.get("warnings") or "",
                        "follow_up_question": m.get("follow_up_question") or "",
                        "disclaimer": m.get("disclaimer") or "",
                        "imageUrl": _strip_base64_image(m.get("imageUrl") or m.get("image_url")),
                        "visionSummary": m.get("visionSummary") or m.get("vision_summary") or "",
                        "timestamp": m.get("timestamp") or "",
                        "createdAt": m.get("createdAt") or m.get("created_at") or 0,
                    })
                return {
                    "success": True,
                    "messages": formatted_legacy,
                    "hasMore": False,
                    "oldestCreatedAt": formatted_legacy[0]["createdAt"] if formatted_legacy else None,
                }

        has_more = len(raw_docs) > limit
        docs = raw_docs[:limit]
        docs.reverse()

        messages = []
        for d in docs:
            messages.append({
                "id": d.get("id"),
                "sender": d.get("sender") or "bot",
                "text": d.get("text") or "",
                "drugs": d.get("drugs") or [],
                "warnings": d.get("warnings") or "",
                "follow_up_question": d.get("follow_up_question") or "",
                "disclaimer": d.get("disclaimer") or "",
                "imageUrl": _strip_base64_image(d.get("image_url") or d.get("imageUrl")),
                "visionSummary": d.get("vision_summary") or "",
                "timestamp": d.get("timestamp") or "",
                "createdAt": d.get("created_at") or 0,
            })

        oldest = messages[0]["createdAt"] if messages else None
        return {
            "success": True,
            "messages": messages,
            "hasMore": has_more,
            "oldestCreatedAt": oldest,
        }
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/ai/chat/sessions")
async def save_chat_session(req: SaveSessionRequest):
    """
    Lưu hoặc đồng bộ phiên trò chuyện vào 2 collection chat_sessions + chat_messages
    """
    if not req.user_id or not req.session_id:
        raise HTTPException(status_code=400, detail="Thiếu user_id hoặc session_id")
    try:
        sessions_col = get_chat_sessions_collection()
        messages_col = get_chat_messages_collection()
        now = int(time.time() * 1000)

        if req.replace_messages:
            messages_col.delete_many({"user_id": req.user_id, "session_id": req.session_id})

        if req.messages:
            for idx, m in enumerate(req.messages):
                msg_id = str(m.get("id") or f"msg-{now}-{idx}")
                created_at = int(m.get("createdAt") or m.get("created_at") or (now + idx))
                doc = {
                    "id": msg_id,
                    "session_id": req.session_id,
                    "user_id": req.user_id,
                    "sender": m.get("sender") or "bot",
                    "text": m.get("text") or "",
                    "drugs": m.get("drugs") or [],
                    "warnings": m.get("warnings") or "",
                    "follow_up_question": m.get("follow_up_question") or "",
                    "disclaimer": m.get("disclaimer") or "",
                    "image_url": _strip_base64_image(m.get("imageUrl") or m.get("image_url")),
                    "vision_summary": m.get("visionSummary") or m.get("vision_summary") or "",
                    "timestamp": m.get("timestamp") or "",
                    "created_at": created_at,
                }
                messages_col.update_one(
                    {"session_id": req.session_id, "id": msg_id},
                    {"$set": doc},
                    upsert=True,
                )

        actual_count = messages_col.count_documents({"user_id": req.user_id, "session_id": req.session_id})
        last_preview = ""
        if req.messages:
            last_preview = str(req.messages[-1].get("text") or "")[:100]

        session_set: dict[str, Any] = {
            "user_id": req.user_id,
            "session_id": req.session_id,
            "title": req.title,
            "updated_at": req.updated_at or now,
            "message_count": actual_count,
        }
        if last_preview:
            session_set["last_message_preview"] = last_preview
        if req.replace_messages:
            session_set["summary"] = ""
            session_set["summarized_count"] = 0

        sessions_col.update_one(
            {"user_id": req.user_id, "session_id": req.session_id},
            {
                "$set": session_set,
                "$setOnInsert": {"created_at": req.created_at or now},
            },
            upsert=True,
        )
        return {"success": True, "session_id": req.session_id}
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/api/ai/chat/sessions/{session_id}")
async def rename_chat_session(session_id: str, req: RenameSessionRequest):
    """
    Đổi tên phiên trò chuyện trên chat_sessions
    """
    if not req.user_id or not session_id:
        raise HTTPException(status_code=400, detail="Thiếu user_id hoặc session_id")
    try:
        col = get_chat_sessions_collection()
        col.update_one(
            {"user_id": req.user_id, "session_id": session_id},
            {"$set": {"title": req.title.strip() or "Cuộc trò chuyện", "updated_at": int(time.time() * 1000)}},
        )
        return {"success": True}
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/api/ai/chat/sessions/{session_id}")
async def delete_chat_session(session_id: str, user_id: str):
    """
    Xóa phiên trò chuyện và toàn bộ tin nhắn khỏi MongoDB
    """
    if not user_id or not session_id:
        raise HTTPException(status_code=400, detail="Thiếu user_id hoặc session_id")
    try:
        get_chat_sessions_collection().delete_one({"user_id": user_id, "session_id": session_id})
        get_chat_messages_collection().delete_many({"user_id": user_id, "session_id": session_id})
        return {"success": True}
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

# =============================================================================
# 5. ĐỒNG BỘ KHO TRI THỨC QDRANT & TRA CỨU THUỐC NGỮ NGHĨA
# =============================================================================

@router.post("/api/ai/sync-database")
async def sync_database_to_ai(background_tasks: BackgroundTasks):
    """
    Kích hoạt đồng bộ hóa dữ liệu mới từ MongoDB sang Vector Database Qdrant (RAG Knowledge)
    """
    def run_sync():
        try:
            print("[AI Service] Đang đồng bộ hóa dữ liệu thuốc mới từ MongoDB sang Qdrant...", flush=True)
            from resources.scripts.index_from_mongo import main as index_db
            index_db()
            print("[AI Service] Đã hoàn tất đồng bộ hóa dữ liệu vào AI Knowledge Base!", flush=True)
        except Exception as e:
            print(f"[Error] [AI Service] Lỗi đồng bộ dữ liệu: {e}", flush=True)

    background_tasks.add_task(run_sync)
    return {
        "status": "triggered",
        "message": "Đã kích hoạt tiến trình đồng bộ dữ liệu mới từ MongoDB vào kho tri thức AI ngầm."
    }

@router.get("/api/ai/medicines")
async def get_medicines_ai(
    search: str = Query("", description="Search term for semantic search"),
    page: int = Query(1, ge=1),
    limit: int = Query(10, ge=1),
    category: str = Query("", description="Filter by category"),
    classification: str = Query("", description="Filter by drug classification")
):
    try:
        skip = (page - 1) * limit

        if search:
            # 1. Semantic Vector Search via Qdrant
            qdrant = get_qdrant_client()
            if not qdrant:
                raise HTTPException(status_code=503, detail="Qdrant client not initialized")
            
            query_vector = await get_embedding(search)
            
            # Fallback to SQL if Cohere API returns zero vector (missing API key)
            if not any(query_vector):
                collection = get_mongo_collection()
                query = {}
                safe_search = re.escape(search[:200])
                query["$or"] = [
                    {"name": {"$regex": safe_search, "$options": "i"}},
                    {"thong_tin_chi_tiet.Thành phần": {"$regex": safe_search, "$options": "i"}},
                    {"active_ingredient": {"$regex": safe_search, "$options": "i"}}
                ]
                if category:
                    query["category"] = category
                if classification:
                    query["drug_classification"] = classification
                    
                total = collection.count_documents(query)
                cursor = collection.find(query).skip(skip).limit(limit)
                
                mapped_data = []
                for row in cursor:
                    stock = row.get("stock") or row.get("stock_quantity") or 0
                    row_id = str(row.get('_id'))
                    details = row.get("thong_tin_chi_tiet") or {}
                    
                    price_raw = details.get("Giá bán") or details.get("price") or row.get("price")
                    try:
                        price = int(float(re.sub(r'[^0-9.]', '', str(price_raw)))) if price_raw else 0
                    except:
                        price = 0
                        
                    min_stock = row.get("safetyStock") or row.get("reorderPoint") or 0
                    mapped_data.append({
                        "id": str(row_id),
                        "name": row.get("name"),
                        "category": row.get("category") or details.get("Danh mục") or "Chưa phân loại",
                        "price": price,
                        "stock": stock,
                        "minStock": min_stock,
                        "status": row.get("status") or ("In Stock" if stock > min_stock else ("Low Stock" if stock > 0 else "Out of Stock")),
                        "expiry": row.get("expiry_date") or None,
                        "image": row.get("image") or row.get("image_url") or "",
                        "active_ingredient": details.get("Thành phần") or details.get("active_ingredient") or row.get("active_ingredient") or ""
                    })
                    
                return {
                    "data": mapped_data,
                    "total": total,
                    "page": page,
                    "limit": limit
                }
            
            # Xây dựng Qdrant Filter
            must_conditions = []
            if category:
                must_conditions.append(
                    FieldCondition(key="category", match=MatchValue(value=category))
                )
            if classification:
                must_conditions.append(
                    FieldCondition(key="drug_classification", match=MatchValue(value=classification))
                )
            
            query_filter = Filter(must=must_conditions) if must_conditions else None

            qdrant = get_qdrant_client()
            results = qdrant.search(
                collection_name="medical_knowledge",
                query_vector=query_vector,
                query_filter=query_filter,
                limit=limit,
                offset=skip,
                score_threshold=0.55
            )
            
            mapped_data = []
            for hit in results:
                payload = hit.payload
                # Parse price
                price_raw = payload.get("price") or 0
                try:
                    price = int(float(re.sub(r'[^0-9.]', '', str(price_raw)))) if price_raw else 0
                except:
                    price = 0
                
                min_stock = payload.get("safetyStock") or payload.get("reorderPoint") or 0
                mapped_data.append({
                    "id": payload.get("mongo_id") or f"MED-V{str(hit.id)[:8].upper()}",
                    "name": payload.get("name"),
                    "category": payload.get("category") or "Chưa phân loại",
                    "drug_classification": payload.get("drug_classification") or "COMMON_SUPPLEMENT",
                    "price": price,
                    "stock": payload.get("stock_quantity") or 0,
                    "minStock": min_stock,
                    "status": payload.get("status") or ("In Stock" if (payload.get("stock_quantity") or 0) > 0 else "Out of Stock"),
                    "expiry": payload.get("expiry_date") or None,
                    "unit": payload.get("unit") or "Hộp",
                    "image": payload.get("image_url") or "",
                    "active_ingredient": payload.get("active_ingredient") or ""
                })
            
            # Since Qdrant search doesn't give cheap total counts for threshold matches, approximate total
            return {
                "data": mapped_data,
                "total": len(mapped_data) + (limit if len(mapped_data) == limit else 0),
                "page": page,
                "limit": limit
            }
            
        else:
            # 2. MongoDB Pagination (fetch full list)
            collection = get_mongo_collection()
            
            # Get total count
            total = collection.count_documents({})
            
            # Get paginated records
            cursor = collection.find({}).skip(skip).limit(limit)
            
            mapped_data = []
            for row in cursor:
                stock = row.get("stock") or row.get("stock_quantity") or 0
                row_id = str(row.get('_id'))
                details = row.get("thong_tin_chi_tiet") or {}
                
                price_raw = details.get("Giá bán") or details.get("price") or row.get("price")
                try:
                    price = int(float(re.sub(r'[^0-9.]', '', str(price_raw)))) if price_raw else 0
                except:
                    price = 0
                    
                min_stock = row.get("safetyStock") or row.get("reorderPoint") or 0
                mapped_data.append({
                    "id": str(row_id),
                    "name": row.get("name"),
                    "category": row.get("category") or details.get("Danh mục") or "Chưa phân loại",
                    "price": price,
                    "stock": stock,
                    "minStock": min_stock,
                    "status": row.get("status") or ("In Stock" if stock > min_stock else ("Low Stock" if stock > 0 else "Out of Stock")),
                    "expiry": row.get("expiry_date") or None,
                    "image": row.get("image") or row.get("image_url") or "",
                    "active_ingredient": details.get("Thành phần") or details.get("active_ingredient") or row.get("active_ingredient") or ""
                })
                
            return {
                "data": mapped_data,
                "total": total,
                "page": page,
                "limit": limit
            }
            
    except Exception as e:
        print("ERROR IN medicines API:")
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

# =============================================================================
# 6. KIỂM TRA TƯƠNG TÁC THUỐC & CHẤT CẤM
# =============================================================================

BANNED_SUBSTANCE_KEYWORDS = [
    "thuốc lá", "thuoc la", "cần sa", "can sa", "420", "cannabis", "marijuana",
    "heroin", "ma túy", "ma tuy", "cocaine", "methamphetamine", "ecstasy", "lsd",
    "ketamine", "rượu", "ruou", "bia", "cồn", "thuốc lắc", "thuoc lac",
    "cỏ mỹ", "co my", "bóng cười", "khí cười", "ma túy đá"
]

def check_banned_substances(medicines: list[str]) -> tuple[bool, list[dict]]:
    """
    Tầng 1: Bộ lọc Chất cấm & Chất kích thích.
    """
    detected = []
    for med in medicines:
        med_lower = (med or "").lower().strip()
        for banned in BANNED_SUBSTANCE_KEYWORDS:
            if banned == med_lower or (len(banned) > 2 and banned in med_lower):
                detected.append(med)
                break
    
    if not detected:
        return False, []
    
    interactions = []
    for d in detected:
        desc = f"Phát hiện '{d}' thuộc danh mục chất cấm, ma túy, chất kích thích hoặc cồn nguy hại. Tự ý sử dụng hoặc phối hợp với thuốc gây hậu quả nghiêm trọng đến hệ thần kinh, tim mạch và tính mạng."
        if "420" in d.lower():
            desc = f"Phát hiện '{d}' (Thuật ngữ lóng của Cần sa / Ma túy) thuộc danh mục chất cấm bất hợp pháp. Tự ý sử dụng hoặc phối hợp với thuốc gây hậu quả nghiêm trọng đến hệ thần kinh và tính mạng."
            
        interactions.append({
            "drug_a": d,
            "drug_b": "Chất kích thích / Chất cấm / Độc chất",
            "description": desc,
            "recommendation": "CHỐNG CHỈ ĐỊNH TUYỆT ĐỐI! Ngừng sử dụng ngay lập tức và tham vấn bác sĩ/dược sĩ."
        })
    return True, interactions

def lookup_medicines_db(medicines: list[str]) -> tuple[dict, list[dict]]:
    """
    Tầng 2 & Tầng 3: Tra cứu MongoDB để lấy hoạt chất thực tế và phát hiện trùng lặp hoạt chất gây quá liều.
    """
    db_info = {}
    ingredient_to_meds = {}
    overdose_interactions = []

    try:
        collection = get_mongo_collection()
    except Exception as exc:
        print(f"[WARNING] Could not connect to Mongo for interaction lookup: {exc}")
        return db_info, overdose_interactions

    for med_name in medicines:
        med_clean = (med_name or "").strip()
        if not med_clean:
            continue
        
        tokens = [t for t in re.split(r"\s+", med_clean) if len(t) >= 3]
        search_terms = [med_clean] + tokens
        
        doc = None
        for term in search_terms:
            doc = collection.find_one({
                "$or": [
                    {"name": {"$regex": re.escape(term), "$options": "i"}},
                    {"active_ingredient": {"$regex": re.escape(term), "$options": "i"}},
                    {"thong_tin_chi_tiet.Thành phần": {"$regex": re.escape(term), "$options": "i"}},
                ]
            })
            if doc:
                break

        if doc:
            details = doc.get("thong_tin_chi_tiet") or {}
            act = doc.get("active_ingredient") or details.get("Thành phần") or details.get("active_ingredient") or ""
            contra = doc.get("contraindications") or details.get("Chống chỉ định") or details.get("Tác dụng phụ") or ""
            inter = doc.get("drug_interactions") or details.get("Tương tác thuốc") or ""
            
            doc_name = doc.get("name") or med_clean
            display_name = med_clean if med_clean.lower() == doc_name.lower() else f"{med_clean} (Tham khảo DB: {doc_name})"
            
            db_info[med_clean] = {
                "name": display_name,
                "active_ingredient": act,
                "contraindications": contra,
                "drug_interactions": inter
            }
            
            if act and act != "Không rõ":
                act_norm = _normalize_medicine_text(act)
                ingredient_to_meds.setdefault(act_norm, []).append((med_clean, doc.get("name") or med_clean, act))

    # Tầng 3: Kiểm tra trùng lặp hoạt chất gây quá liều
    for act_norm, med_list in ingredient_to_meds.items():
        if len(med_list) > 1:
            names = [item[0] for item in med_list]
            act_display = med_list[0][2]
            overdose_interactions.append({
                "drug_a": names[0],
                "drug_b": names[1],
                "description": f"Cả 2 sản phẩm '{names[0]}' và '{names[1]}' đều chứa cùng hoạt chất chính '{act_display}'. Việc dùng đồng thời hai sản phẩm này gây nguy cơ CỰC KỲ NGUY HIỂM về QUÁ LIỀU và NGỘ ĐỘC (VD: suy gan cấp tính với Paracetamol).",
                "recommendation": "CHỐNG CHỈ ĐỊNH DÙNG CÙNG LÚC: Chỉ được chọn 1 trong 2 loại thuốc, tuyệt đối không dùng song song."
            })

    return db_info, overdose_interactions

@router.post("/api/ai/interactions")
async def check_interactions(req: InteractionRequest):
    try:
        valid_medicines = [m.strip() for m in req.medicines if m and m.strip()]
        if not valid_medicines or len(valid_medicines) < 2:
            raise HTTPException(status_code=400, detail="Vui lòng nhập ít nhất 2 loại thuốc để kiểm tra tương tác.")

        # TẦNG 0: Bộ lọc từ vô nghĩa / từ không liên quan Y tế
        NON_MEDICAL_NOISE = {"ok", "uh", "um", "ah", "ha", "haha", "huhu", "test", "abc", "xyz", "123", "hello", "hi", "xin chao", "xin chào"}
        noisy_count = sum(1 for m in valid_medicines if m.lower().strip() in NON_MEDICAL_NOISE)
        if noisy_count > 0 and len(valid_medicines) - noisy_count < 2:
            return {
                "has_interactions": False,
                "severity": "Không xác định",
                "interactions": [],
                "general_advice": f"Không thể xác định tương tác vì một hoặc nhiều tên nhập không khớp với danh mục Y tế/Dược phẩm ({', '.join(valid_medicines)}). Vui lòng cung cấp tên thuốc chính xác để được phân tích."
            }

        # TẦNG 1: Bộ lọc chất cấm / chất kích thích (Substance Safety Filter)
        has_banned, banned_interactions = check_banned_substances(valid_medicines)
        if has_banned:
            return {
                "has_interactions": True,
                "severity": "Cực kỳ nguy hiểm",
                "interactions": banned_interactions,
                "general_advice": "CHỐNG CHỈ ĐỊNH TUYỆT ĐỐI: Danh sách chứa chất cấm, chất kích thích hoặc độc chất nguy hiểm. Dược sĩ tuyệt đối không phân phối hoặc kê đơn hỗn hợp này."
            }

        # TẦNG 2 & TẦNG 3: Tra cứu MongoDB hoạt chất thực tế & Động cơ kiểm tra trùng lặp hoạt chất
        db_info, overdose_interactions = lookup_medicines_db(valid_medicines)

        # Lấy Context từ MongoDB
        context_parts = []
        for medicine in valid_medicines:
            
            if medicine in db_info:
                info = db_info[medicine]
                context_parts.append(
                    f"**Thuốc trong DB**: {info['name']} | **Hoạt chất**: {info['active_ingredient']}\n"
                    f"- Chống chỉ định: {info['contraindications']}\n"
                    f"- Tương tác đã ghi nhận: {info['drug_interactions']}"
                )

        full_context = "\n\n".join(context_parts)

        # TẦNG 4: Lập luận Dược lý Lâm sàng qua DeepSeek V4 Flash (hoặc Groq Llama 3 fallback)
        llm_result = await check_drug_interactions(valid_medicines, full_context)

        # Hợp nhất tương tác quá liều Tầng 3 vào kết quả LLM
        if overdose_interactions:
            existing_interactions = llm_result.get("interactions", [])
            llm_result["interactions"] = overdose_interactions + existing_interactions
            llm_result["has_interactions"] = True
            if llm_result.get("severity") != "Cực kỳ nguy hiểm":
                llm_result["severity"] = "Cao"
            advice_prefix = "CẢNH BÁO NGUY CƠ QUÁ LIỀU HOẠT CHẤT: "
            current_advice = str(llm_result.get("general_advice") or "")
            if advice_prefix not in current_advice:
                llm_result["general_advice"] = advice_prefix + current_advice

        # Lọc trùng lặp cặp thuốc tương tác trong mảng interactions
        all_interactions = llm_result.get("interactions", [])
        if all_interactions:
            seen_pairs = set()
            unique_interactions = []
            for inter in all_interactions:
                if not isinstance(inter, dict):
                    continue
                da = (inter.get("drug_a") or "").strip().lower()
                db = (inter.get("drug_b") or "").strip().lower()
                pair_key = tuple(sorted([da, db]))
                if pair_key not in seen_pairs:
                    seen_pairs.add(pair_key)
                    unique_interactions.append(inter)
            llm_result["interactions"] = unique_interactions

        return llm_result
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

# =============================================================================
# 7. KIỂM ĐỊNH NHẬP KHO (GRN) & ĐẾM HỘP BẰNG ROBOFLOW VISION
# =============================================================================

# Ensure uploads directory exists
UPLOAD_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "resources", "static", "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

@router.get("/static/uploads/{filename}")
async def get_uploaded_file(filename: str):
    # Chặn path traversal bằng realpath containment check
    base_dir = os.path.realpath(UPLOAD_DIR)
    file_path = os.path.realpath(os.path.join(base_dir, filename))
    if not file_path.startswith(base_dir + os.sep):
        raise HTTPException(status_code=400, detail="Invalid filename")
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(file_path)

def _compute_box_overlap(box_a: dict, box_b: dict) -> tuple:
    # Tính IoU và tỷ lệ lọt lòng (containment) giữa 2 khung hình dạng tâm (x, y, width, height)
    ax, ay = float(box_a.get("x", 0) or 0), float(box_a.get("y", 0) or 0)
    aw, ah = max(0.0, float(box_a.get("width", 0) or 0)), max(0.0, float(box_a.get("height", 0) or 0))
    bx, by = float(box_b.get("x", 0) or 0), float(box_b.get("y", 0) or 0)
    bw, bh = max(0.0, float(box_b.get("width", 0) or 0)), max(0.0, float(box_b.get("height", 0) or 0))

    ax1, ay1, ax2, ay2 = ax - aw / 2.0, ay - ah / 2.0, ax + aw / 2.0, ay + ah / 2.0
    bx1, by1, bx2, by2 = bx - bw / 2.0, by - bh / 2.0, bx + bw / 2.0, by + bh / 2.0

    inter_w = max(0.0, min(ax2, bx2) - max(ax1, bx1))
    inter_h = max(0.0, min(ay2, by2) - max(ay1, by1))
    inter_area = inter_w * inter_h

    area_a = aw * ah
    area_b = bw * bh
    if area_a <= 0 or area_b <= 0 or inter_area <= 0:
        return 0.0, 0.0

    union_area = area_a + area_b - inter_area
    iou = inter_area / union_area if union_area > 0 else 0.0
    containment = inter_area / min(area_a, area_b)
    return iou, containment


def _deduplicate_roboflow_predictions(
    preds: list,
    min_confidence: float = 0.35,
    iou_threshold: float = 0.45,
    containment_threshold: float = 0.75,
) -> list:
    # Lọc các khung có độ tin cậy thấp hoặc kích thước lỗi, sau đó áp dụng NMS loại bỏ khung chồng lấn cùng 1 hộp thuốc
    valid = []
    for p in preds:
        if not isinstance(p, dict):
            continue
        w = float(p.get("width", 0) or 0)
        h = float(p.get("height", 0) or 0)
        if w <= 0 or h <= 0:
            continue
        conf = p.get("confidence")
        conf_val = float(conf) if isinstance(conf, (int, float)) else 1.0
        if conf_val < min_confidence:
            continue
        valid.append(p)

    sorted_preds = sorted(
        valid,
        key=lambda item: float(item.get("confidence", 1.0) if isinstance(item.get("confidence"), (int, float)) else 1.0),
        reverse=True,
    )

    kept = []
    for candidate in sorted_preds:
        is_dup = False
        for selected in kept:
            iou, containment = _compute_box_overlap(candidate, selected)
            if iou >= iou_threshold or containment >= containment_threshold:
                is_dup = True
                break
        if not is_dup:
            kept.append(candidate)
    return kept


def parse_roboflow_workflow_count(result: dict) -> tuple:
    # Trích xuất số lượng kiện thuốc (sau lọc NMS), độ tin cậy, bounding boxes và ảnh annotated từ phản hồi Roboflow Computer Vision
    try:
        outputs = result.get("outputs", [])
        for out in outputs:
            annotated_img_b64 = ""
            if "annotated_image" in out and isinstance(out["annotated_image"], dict):
                annotated_img_b64 = out["annotated_image"].get("value", "")

            for key, val in out.items():
                if isinstance(val, dict) and "predictions" in val:
                    raw_preds = val["predictions"]
                    if not isinstance(raw_preds, list) or not all(isinstance(p, dict) for p in raw_preds):
                        raise ValueError("Danh sách nhận diện không hợp lệ.")
                    # Áp dụng NMS chống đếm trùng hộp thuốc khi có nhiều bounding box đè lên nhau
                    preds = _deduplicate_roboflow_predictions(raw_preds, 0.35, 0.45, 0.75)
                    count = len(preds)
                    confs = [p["confidence"] for p in preds if isinstance(p.get("confidence"), (int, float))]
                    avg_conf = (sum(confs) / len(confs) * 100) if confs else 0.0
                    
                    # Lấy kích thước ảnh gốc để chuẩn hóa tọa độ bounding box theo %
                    img_meta = val.get("image", {})
                    img_w = float(img_meta.get("width", 1000) or 1000)
                    img_h = float(img_meta.get("height", 1000) or 1000)

                    boxes = []
                    for idx, p in enumerate(preds):
                        if isinstance(p, dict):
                            x = float(p.get("x", 0))
                            y = float(p.get("y", 0))
                            w = float(p.get("width", 0))
                            h = float(p.get("height", 0))
                            confidence = p.get("confidence")
                            label = f"Hộp {idx + 1}"
                            if isinstance(confidence, (int, float)):
                                label += f" • {round(confidence * 100, 1)}%"

                            left = max(0.0, round(((x - w / 2.0) / img_w) * 100.0, 2))
                            top = max(0.0, round(((y - h / 2.0) / img_h) * 100.0, 2))
                            width_pct = min(100.0, round((w / img_w) * 100.0, 2))
                            height_pct = min(100.0, round((h / img_h) * 100.0, 2))

                            boxes.append({
                                "top": top,
                                "left": left,
                                "width": width_pct,
                                "height": height_pct,
                                "label": label
                            })

                    return count, round(avg_conf, 1), boxes, annotated_img_b64, preds

        raise ValueError("Roboflow không trả về dữ liệu nhận diện.")
    except (AttributeError, TypeError, ValueError, ZeroDivisionError) as exc:
        raise ValueError("Phản hồi nhận diện của Roboflow không hợp lệ.") from exc

@router.post("/api/ai/receipts/{receiptId}/items/{receiptItemId}/inspection")
async def inspect_receipt_item(
    receiptId: str,
    receiptItemId: str,
    file: UploadFile = File(...),
    expectedMedicineName: str | None = Form(None),
):
    # 1. Validate Uploaded File (format and size)
    allowed_types = ["image/jpeg", "image/png", "image/jpg"]
    if file.content_type not in allowed_types:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid file format. Only JPEG, JPG, and PNG are allowed."
        )
    
    # Check file size (10MB limit)
    MAX_SIZE = 10 * 1024 * 1024 # 10MB
    image_bytes = await file.read()
    if len(image_bytes) > MAX_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File size exceeds the 10MB limit."
        )

    # 2. Get API Key & Configs from Env
    api_key = os.getenv("ROBOFLOW_API_KEY")
    
    try:
        tolerance_pct = float(os.getenv("GRN_TOLERANCE_PERCENT", "0.02"))
    except ValueError:
        tolerance_pct = 0.02

    # 3. Connect to MongoDB and fetch expectedQty & medicineId
    db = get_mongo_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Database connection string not configured.")
    
    receipt_query = {"_id": ObjectId(receiptId)} if ObjectId.is_valid(receiptId) else {"_id": receiptId}
    receipt = db["goodsreceiptnotes"].find_one(receipt_query)
    target_item = None
    expected_qty = 10
    medicine_id = None
    
    if receipt:
        # Transition DRAFT to INSPECTING and PO to RECEIVING on first inspect
        if receipt.get("status") == "DRAFT":
            db["goodsreceiptnotes"].update_one(
                receipt_query,
                {"$set": {"status": "INSPECTING"}}
            )
            po_id = receipt.get("poId")
            if po_id:
                po_query = {"_id": ObjectId(po_id)} if ObjectId.is_valid(po_id) else {"_id": po_id}
                po = db["purchaseorders"].find_one(po_query)
                if po and po.get("status") in ["SHIPPING", "PARTIAL_RECEIVED"]:
                    db["purchaseorders"].update_one(
                        po_query,
                        {"$set": {"status": "RECEIVING"}}
                    )
        
        # Locate target receipt item using unique receiptItemId
        if "items" in receipt:
            for item in receipt["items"]:
                item_id = str(item.get("_id") or "")
                if item_id == receiptItemId:
                    target_item = item
                    break
        if not target_item and receiptItemId.isdigit() and "items" in receipt:
            idx = int(receiptItemId)
            if idx < len(receipt["items"]):
                target_item = receipt["items"][idx]
    else:
        # Hỗ trợ kiểm định trực tiếp theo mã đơn PO (từ Mobile quét mã QR Web)
        po_code_clean = receiptId.replace("GRN-", "").strip()
        or_clauses = [{"poCode": po_code_clean}, {"poCode": receiptId}]
        if ObjectId.is_valid(po_code_clean):
            or_clauses.append({"_id": ObjectId(po_code_clean)})
        or_clauses.append({"_id": po_code_clean})

        po = db["purchaseorders"].find_one({"$or": or_clauses})
        if po:
            po_items = po.get("items", [])
            if receiptItemId.isdigit() and int(receiptItemId) < len(po_items):
                target_item = po_items[int(receiptItemId)]
            else:
                for pit in po_items:
                    if str(pit.get("_id") or pit.get("id") or pit.get("medicineId")) == receiptItemId:
                        target_item = pit
                        break
            if po.get("status") in ["SHIPPING", "PARTIAL_RECEIVED"]:
                db["purchaseorders"].update_one({"_id": po["_id"]}, {"$set": {"status": "RECEIVING"}})

    if not target_item:
        raise HTTPException(status_code=404, detail="Goods Receipt Note or Purchase Order item not found.")
        
    expected_qty = int(target_item.get("quantity") or target_item.get("expected") or 10)
    medicine_id = target_item.get("medicineId") or target_item.get("id")

    # 4. Save timestamped copy as audit evidence
    file_extension = os.path.splitext(file.filename)[1] or ".jpg"
    timestamp = datetime.now().strftime("%Y%m%d%H%M%S")
    evidence_filename = f"{receiptId}_{receiptItemId}_{timestamp}{file_extension}"
    evidence_path = os.path.join(UPLOAD_DIR, evidence_filename)
    
    with open(evidence_path, "wb") as f:
        f.write(image_bytes)

    # 5. Call Roboflow Workflow - Ném ngoại lệ khi có lỗi (Tuân thủ Zero Fake Data)
    api_key = os.getenv("ROBOFLOW_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ROBOFLOW_API_KEY chưa được cấu hình. Hệ thống AI kiểm đếm tạm thời gián đoạn."
        )
    
    base64_image = base64.b64encode(image_bytes).decode('utf-8')
    url = "https://serverless.roboflow.com/infer/workflows/thanh-le-truong/general-segmentation-api-13"
    
    payload = {
        "api_key": api_key,
        "inputs": {
            "image": {
                "type": "base64",
                "value": base64_image
            },
            "classes": ["Medicine"]
        }
    }
    
    boxes = []
    annotated_image_b64 = ""
    raw_predictions = []
    vision_ocr_result = None

    # Tên dược phẩm kỳ vọng trên PO để đối chiếu chống giao nhầm hàng
    resolved_expected_name = (
        (expectedMedicineName or "").strip()
        or str(target_item.get("medicineName") or target_item.get("name") or "")
    )

    async def _run_roboflow():
        async with httpx.AsyncClient(timeout=25.0) as client_http:
            return await client_http.post(url, json=payload)

    async def _run_vision_ocr():
        try:
            from services.gemini_vision_service import inspect_medicine_package_with_vision
            return await inspect_medicine_package_with_vision(
                image_bytes=image_bytes,
                mime_type=file.content_type or "image/jpeg",
                expected_medicine_name=resolved_expected_name,
            )
        except Exception as ocr_err:
            print(f"[AI Inspection] Bỏ qua bước đối chiếu Vision OCR (không chặn Roboflow): {ocr_err}")
            return None

    try:
        import asyncio
        rf_outcome, ocr_outcome = await asyncio.gather(
            _run_roboflow(),
            _run_vision_ocr(),
            return_exceptions=True,
        )

        if isinstance(ocr_outcome, dict):
            vision_ocr_result = ocr_outcome

        if isinstance(rf_outcome, Exception):
            raise rf_outcome

        response = rf_outcome
        if response.status_code == 200:
            result = response.json()
            parsed_count, parsed_conf, parsed_boxes, parsed_annotated_img, raw_preds = parse_roboflow_workflow_count(result)
            ai_count = parsed_count
            confidence = parsed_conf
            boxes = parsed_boxes
            annotated_image_b64 = parsed_annotated_img
            raw_predictions = raw_preds
        else:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Dịch vụ Roboflow Vision phản hồi lỗi {response.status_code}: {response.text}"
            )
    except HTTPException:
        raise
    except Exception as rf_err:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Kết nối tới máy chủ Roboflow Vision thất bại: {str(rf_err)}"
        )

    # Nếu Roboflow đếm ra 0 nhưng Vision LLM đếm được hộp rõ ràng -> dùng số đếm đối chứng từ Vision LLM
    visual_box_count = (
        int(vision_ocr_result.get("visualBoxCount"))
        if isinstance(vision_ocr_result, dict) and isinstance(vision_ocr_result.get("visualBoxCount"), (int, float))
        else None
    )
    if ai_count == 0 and visual_box_count is not None and visual_box_count > 0:
        ai_count = visual_box_count

    detected_medicine_name = (
        vision_ocr_result.get("detectedMedicineName")
        if isinstance(vision_ocr_result, dict)
        else None
    )
    is_expected_medicine = (
        vision_ocr_result.get("isExpectedMedicine")
        if isinstance(vision_ocr_result, dict)
        else None
    )
    mismatch_reason = (
        vision_ocr_result.get("mismatchReason")
        if isinstance(vision_ocr_result, dict)
        else None
    )

    # 6. Compute discrepancy details using configurable tolerance threshold
    difference = ai_count - expected_qty
    abs_diff = abs(difference)
    pct_diff = (abs_diff / expected_qty) if expected_qty > 0 else 0

    if is_expected_medicine is False:
        inspection_status = "WRONG_MEDICINE"
    elif difference == 0:
        inspection_status = "MATCH"
    elif pct_diff <= tolerance_pct:
        inspection_status = "WARNING"
    else:
        inspection_status = "MISMATCH"

    evidence_url = f"/static/uploads/{evidence_filename}"

    # Ưu tiên số lô & hạn dùng đọc OCR thật từ ảnh -> sau đó đến thông tin có sẵn trên phiếu PO -> tuyệt đối không bịa
    ocr_batch_no = (vision_ocr_result.get("batchNo") if isinstance(vision_ocr_result, dict) else None) or ""
    ocr_exp_date = (vision_ocr_result.get("expDate") if isinstance(vision_ocr_result, dict) else None) or ""
    item_batch_no = str(ocr_batch_no or (target_item.get("batchNo") if target_item else "") or "")
    item_exp_date = str(ocr_exp_date or (target_item.get("expDate") if target_item else "") or "")

    # 7. Write Inspection Record with Raw AI Response for debug audits
    record_id = ObjectId()
    db["inspection_records"].insert_one({
        "_id": record_id,
        "receiptId": receiptId,
        "receiptItemId": receiptItemId,
        "medicineId": medicine_id,
        "expectedMedicineName": resolved_expected_name,
        "detectedMedicineName": detected_medicine_name,
        "isExpectedMedicine": is_expected_medicine,
        "mismatchReason": mismatch_reason,
        "expectedQty": expected_qty,
        "aiCount": ai_count,
        "visualBoxCount": visual_box_count,
        "confidence": confidence,
        "actualQty": None,
        "difference": difference,
        "status": "PENDING_VERIFICATION",
        "evidenceImage": evidence_url,
        "rawAiResponse": result if 'result' in locals() else {},
        "verifiedBy": None,
        "createdAt": datetime.utcnow()
    })

    return {
        "success": True,
        "inspectionRecordId": str(record_id),
        "receiptId": receiptId,
        "receiptItemId": receiptItemId,
        "expectedQty": expected_qty,
        "aiCount": ai_count,
        "visualBoxCount": visual_box_count,
        "confidence": confidence,
        "difference": difference,
        "status": inspection_status,
        "detectedMedicineName": detected_medicine_name,
        "isExpectedMedicine": is_expected_medicine,
        "mismatchReason": mismatch_reason,
        "evidenceImage": evidence_url,
        "batchNo": item_batch_no or None,
        "expDate": item_exp_date or None,
        "boxes": boxes,
        "annotatedImage": f"data:image/jpeg;base64,{annotated_image_b64}" if annotated_image_b64 else "",
        "predictions": raw_predictions
    }

# Endpoint phân tích và kiểm đếm hộp thuốc trực tiếp qua Roboflow Computer Vision (Độc lập, Zero Mock)
@router.post("/api/ai/vision/count-boxes")
async def count_boxes_direct(file: UploadFile = File(...), x_internal_token: str | None = Header(None)):
    expected_token = os.getenv("INTERNAL_SERVICE_TOKEN")
    if not expected_token:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Thiếu cấu hình INTERNAL_SERVICE_TOKEN.")
    if not x_internal_token or not compare_digest(x_internal_token, expected_token):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Yêu cầu AI nội bộ không hợp lệ.")

    allowed_types = ["image/jpeg", "image/png", "image/jpg", "image/webp"]
    if file.content_type not in allowed_types:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Định dạng ảnh không hợp lệ. Chỉ chấp nhận JPEG, JPG, PNG hoặc WEBP."
        )

    api_key = os.getenv("ROBOFLOW_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ROBOFLOW_API_KEY chưa được cấu hình trên máy chủ AI."
        )

    max_image_size = 10 * 1024 * 1024
    image_bytes = await file.read(max_image_size + 1)
    if not image_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Ảnh tải lên trống.")
    if len(image_bytes) > max_image_size:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Ảnh vượt quá 10 MB.")
    base64_image = base64.b64encode(image_bytes).decode('utf-8')
    url = "https://serverless.roboflow.com/infer/workflows/thanh-le-truong/general-segmentation-api-13"

    payload = {
        "api_key": api_key,
        "inputs": {
            "image": {
                "type": "base64",
                "value": base64_image
            },
            "classes": ["Medicine"]
        }
    }

    try:
        async with httpx.AsyncClient(timeout=25.0) as client_http:
            response = await client_http.post(url, json=payload)
            if response.status_code == 200:
                result = response.json()
                count, avg_conf, boxes, annotated_img_b64, preds = parse_roboflow_workflow_count(result)
                return {
                    "success": True,
                    "detectedCount": count,
                    "confidence": avg_conf,
                    "boxes": boxes,
                    "annotatedImage": f"data:image/jpeg;base64,{annotated_img_b64}" if annotated_img_b64 else "",
                    "predictions": preds
                }
            else:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Dịch vụ Roboflow Vision phản hồi lỗi {response.status_code}."
                )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Phản hồi nhận diện của Roboflow không hợp lệ."
        ) from exc
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Không kết nối được máy chủ Roboflow Vision."
        ) from exc

@router.post("/api/ai/inspections/{inspectionRecordId}/verify")
async def verify_receipt_item_count(
    inspectionRecordId: str,
    req: VerifyCountRequest
):
    db = get_mongo_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Database connection string not configured.")
    
    # 1. Fetch current record status to check conflict state
    record = db["inspection_records"].find_one({"_id": ObjectId(inspectionRecordId)})
    if not record:
        raise HTTPException(status_code=404, detail="Inspection record not found.")
    
    if record.get("status") == "VERIFIED":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This inspection record has already been verified."
        )
    
    # 2. Perform verification update on inspection_records
    db["inspection_records"].update_one(
        {"_id": ObjectId(inspectionRecordId)},
        {
            "$set": {
                "actualQty": req.actualQty,
                "verifiedBy": req.verifiedBy,
                "verifiedAt": datetime.utcnow(),
                "status": "VERIFIED"
            }
        }
    )

    # 3. Update actualQty & status = 'VERIFIED' directly on the matching item in goodsreceiptnotes.items
    receipt_id = record.get("receiptId")
    receipt_item_id = record.get("receiptItemId")
    if receipt_id and receipt_item_id:
        grn_query = {"_id": ObjectId(receipt_id)} if ObjectId.is_valid(receipt_id) else {"_id": receipt_id}
        grn = db["goodsreceiptnotes"].find_one(grn_query)
        if grn:
            updated_items = []
            for item in grn.get("items", []):
                item_id = str(item.get("_id") or "")
                if item_id == receipt_item_id:
                    item["actualQty"] = req.actualQty
                    item["status"] = "VERIFIED"
                updated_items.append(item)
            db["goodsreceiptnotes"].update_one(
                grn_query,
                {"$set": {"items": updated_items}}
            )
    
    return {"success": True, "message": "Item count verified successfully."}


@router.get("/api/ai/receipts/{receiptId}/items/{receiptItemId}/inspection")
async def get_inspection_record(receiptId: str, receiptItemId: str):
    db = get_mongo_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Database connection string not configured.")
    
    record = db["inspection_records"].find_one({
        "receiptId": receiptId,
        "receiptItemId": receiptItemId
    })
    if not record:
        raise HTTPException(status_code=404, detail="Inspection record not found.")
        
    # convert ObjectId to string for JSON serialization
    record["_id"] = str(record["_id"])
    return {
        "success": True,
        "data": record
    }



# =============================================================================
# 8. PHÂN TÍCH XU HƯỚNG MÙA VỤ
# =============================================================================

# Tuyến /api/ai/forecast được quản lý và xử lý tập trung bởi routers/forecast.py (PyTorch GPU Batch Forecaster)


@router.post("/api/ai/seasonal-analysis")
async def generate_seasonal_analysis_endpoint(req: SeasonalAnalysisRequest):
    try:
        from services.llm_service import analyze_seasonal_trends
        result = await analyze_seasonal_trends(req.dataset, req.weatherRegion, req.currentSeason, req.currentMonth)
        return result
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

# =============================================================================
# 9. QUÉT ĐƠN THUỐC AI (V1 OCR + RAG + LLM & V2 GEMINI MULTIMODAL)
# =============================================================================

@router.post("/api/ai/scan-prescription")
async def scan_prescription_image(
    file: UploadFile = File(...),
):
    """
    Quét ảnh đơn thuốc bằng AI:
    1. Vision LLM (OCR) → Trích xuất nội dung đơn thuốc
    2. RAG (Qdrant) → Tìm thuốc tương ứng trong kho
    3. LLM → Đối chiếu & kiểm tra tương tác thuốc
    4. DB Validation → Kiểm tra tồn kho thực tế
    5. Markdown → Xuất báo cáo chuyên nghiệp
    """
    start_time = time.time()

    # 1. Validate file
    allowed_types = ["image/jpeg", "image/png", "image/jpg"]
    if file.content_type not in allowed_types:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Chỉ hỗ trợ file ảnh JPEG hoặc PNG.",
        )

    MAX_SIZE = 10 * 1024 * 1024  # 10MB
    image_bytes = await file.read()
    if len(image_bytes) > MAX_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File vượt quá giới hạn 10MB.",
        )

    try:
        # 2. OCR – Vision LLM trích xuất nội dung đơn thuốc bản in
        from services.ocr_service import extract_prescription_from_image

        ocr_result = await extract_prescription_from_image(
            image_bytes, file.filename or "prescription.jpg"
        )

        if ocr_result.get("error"):
            if ocr_result.get("error") == "HANDWRITTEN_PRESCRIPTION_REJECTED" or ocr_result.get("is_handwritten"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="HANDWRITTEN_PRESCRIPTION_REJECTED: Hệ thống chỉ hỗ trợ quét đơn thuốc bản in điện tử từ phần mềm/bệnh viện, không tiếp nhận đơn viết tay để đảm bảo an toàn dược phẩm."
                )
            return {
                "success": False,
                "error": ocr_result["error"],
                "processing_time_sec": round(time.time() - start_time, 2),
            }

        return await build_prescription_scan_response(ocr_result, start_time)

    except HTTPException:
        raise
    except RAGServiceUnavailable as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/ai/export-prescription-md")
async def export_prescription_markdown(req: ExportMarkdownRequest):
    """
    Xuất file Markdown từ kết quả scan đơn thuốc đã xử lý.
    """
    try:
        from services.llm_service import generate_prescription_markdown

        markdown = generate_prescription_markdown(
            req.ocr_result, req.match_result, req.inventory_status
        )
        return {"success": True, "markdown_content": markdown}
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/ai/sample-prescriptions")
async def get_sample_prescriptions():
    """
    Lấy danh sách các ảnh đơn thuốc mẫu trong kho dữ liệu mẫu resources/dataset/dataSamplePresition
    """
    sample_dir = os.path.join(
        os.path.dirname(os.path.dirname(__file__)), "resources", "dataset", "dataSamplePresition"
    )
    if not os.path.exists(sample_dir):
        return {"success": True, "samples": []}

    files = [
        f
        for f in os.listdir(sample_dir)
        if f.lower().endswith((".png", ".jpg", ".jpeg"))
    ]
    files = sorted(
        files,
        key=lambda f: (
            not f.startswith("qr_rx_"),
            not f.startswith("mock_rx_"),
            f.lower(),
        ),
    )
    return {
        "success": True,
        "samples": [
            {
                "filename": f,
                "title": (
                    f"QR đơn thuốc #{i+1} ({f})"
                    if f.startswith("qr_rx_")
                    else f"Đơn thuốc mẫu #{i+1} ({f})"
                ),
            }
            for i, f in enumerate(files)
        ],
    }


@router.post("/api/ai/scan-sample-prescription")
async def scan_sample_prescription(req: ScanSampleRequest):
    """
    Quét trực tiếp một ảnh đơn thuốc mẫu sẵn có trong hệ thống
    """
    sample_dir = os.path.realpath(
        os.path.join(
            os.path.dirname(os.path.dirname(__file__)), "resources", "dataset", "dataSamplePresition"
        )
    )
    # Chặn path traversal bằng realpath containment check
    file_path = os.path.realpath(os.path.join(sample_dir, req.filename))
    if not file_path.startswith(sample_dir + os.sep):
        raise HTTPException(status_code=400, detail="Invalid sample filename")

    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="Sample prescription file not found")

    if req.filename.startswith("qr_rx_"):
        payload_path = os.path.join(sample_dir, "sample_prescription_payloads.json")
        with open(payload_path, "r", encoding="utf-8") as f:
            payloads = json.load(f)
        ocr_result = payloads.get(req.filename)
        if not ocr_result:
            raise HTTPException(status_code=404, detail="QR payload not found")
        return await build_prescription_scan_response(ocr_result, time.time())

    with open(file_path, "rb") as f:
        image_bytes = f.read()

    # Reuse existing scanning pipeline
    class MockUploadFile:
        content_type = "image/png" if req.filename.endswith(".png") else "image/jpeg"
        filename = req.filename

        async def read(self):
            return image_bytes

    return await scan_prescription_image(MockUploadFile())


@router.post("/api/ai/scan-prescription-v2")
async def scan_prescription_v2(
    files: List[UploadFile] = File(...),
    branch_id: str = Form("CENTRAL_WH")
):
    """
    Enterprise AI Prescription Scanning Endpoint (v2.0):
    - Multi-page image upload
    - SHA-256 Caching (< 50ms for identical scans)
    - Gemini 2.5 Flash Vision Multimodal Extraction
    - Field-level Confidence Scores
    - Drug Normalization (Brand / Generic / Strength / Dosage Form)
    - Business Anomaly Validation & Duplicate Merger
    - 3-Level Medicine Matcher & FEFO Batch Selection
    """
    start_time = time.time()
    try:
        if not files:
            raise HTTPException(status_code=400, detail="Không tìm thấy tập tin ảnh đơn thuốc gửi lên")

        # Read images bytes
        images_data: List[Tuple[bytes, str]] = []
        bytes_list: List[bytes] = []
        for file in files:
            content = await file.read()
            images_data.append((content, file.content_type or "image/jpeg"))
            bytes_list.append(content)

        # 1. SHA-256 Cache Check
        cached_result = prescription_cache.get(bytes_list, branch_id)
        if cached_result:
            result_copy = dict(cached_result)
            result_copy["from_cache"] = True
            result_copy["scan_id"] = f"scan_{uuid.uuid4().hex[:12]}"
            result_copy["processing_time_sec"] = round(time.time() - start_time, 3)
            return result_copy

        # 2. Gemini 2.5 Flash Vision Analysis
        gemini_response = await analyze_prescription_images(images_data)

        # 2.1 Thẩm định đơn thuốc bản in – Từ chối nếu là chữ viết tay
        if gemini_response.get("is_handwritten") is True or gemini_response.get("is_printed") is False:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="HANDWRITTEN_PRESCRIPTION_REJECTED: Hệ thống chỉ hỗ trợ quét đơn thuốc bản in điện tử từ phần mềm/bệnh viện, không tiếp nhận đơn viết tay để đảm bảo an toàn dược phẩm."
            )

        raw_items = gemini_response.get("items", [])
        patient_info = gemini_response.get("patient_info", {})
        doctor_info = gemini_response.get("doctor_info", {})

        # 3. Drug Normalizer
        normalized_items = normalize_extracted_items(raw_items)

        # 4. Business Anomaly Validation & Duplicate Merger
        consolidated_items, validation_warnings = validate_and_consolidate(normalized_items)

        # 5. Medicine Matching & FEFO Batch Selection
        matched_results = match_medicines_with_db(consolidated_items, branch_id=branch_id)

        scan_id = f"scan_{uuid.uuid4().hex[:12]}"
        final_payload = {
            "success": True,
            "scan_id": scan_id,
            "prompt_version": gemini_response.get("prompt_version", "v2.2-printed-only"),
            "from_cache": False,
            "patient": {
                "name": patient_info.get("name", {}).get("value"),
                "age": patient_info.get("age", {}).get("value"),
                "gender": patient_info.get("gender", {}).get("value"),
                "diagnosis": patient_info.get("diagnosis", {}).get("value")
            },
            "doctor": {
                "name": doctor_info.get("name", {}).get("value"),
                "hospital": doctor_info.get("hospital", {}).get("value")
            },
            "items": matched_results,
            "validation_warnings": validation_warnings,
            "processing_time_sec": round(time.time() - start_time, 2)
        }

        # Save to Cache
        prescription_cache.set(bytes_list, branch_id, final_payload)

        return final_payload
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Lỗi xử lý quét đơn thuốc AI: {str(e)}")
