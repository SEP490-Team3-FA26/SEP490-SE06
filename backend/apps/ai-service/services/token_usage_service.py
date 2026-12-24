"""
Dịch vụ ghi nhận và thống kê lượng Token / Quota tiêu thụ thực tế từ các API AI bên thứ 3
(Groq, Google Gemini, DeepSeek, Cohere, OpenRouter) phục vụ Admin theo dõi trần token,
người dùng tiêu thụ và dự báo chi phí đầu tư.
"""

import asyncio
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
import os
import httpx
import pymongo

from services.db_service import get_mongo_db

# Ngữ cảnh người dùng cho mỗi HTTP request (tự động gắn vào log token mà không cần sửa chữ ký hàm sâu)
_request_actor_ctx: ContextVar[dict] = ContextVar("ai_request_actor", default={})

# Bảng giá tham chiếu (USD / 1 triệu token) cho từng nhà cung cấp
PROVIDER_PRICING_USD_PER_1M = {
    "groq": {"input": 0.59, "output": 0.79},
    "gemini": {"input": 0.15, "output": 0.60},
    "deepseek": {"input": 0.27, "output": 1.10},
    "cohere": {"input": 0.10, "output": 0.00},
    "openrouter": {"input": 0.27, "output": 1.10},
}

# Trần token mặc định theo cấu hình ngân sách (có thể ghi đè qua biến môi trường)
DEFAULT_PROVIDER_CEILINGS = {
    "groq": 1_000_000,
    "gemini": 2_000_000,
    "deepseek": 5_000_000,
    "cohere": 1_000_000,
    "openrouter": 2_000_000,
}

# Trần tốc độ tham chiếu mặc định theo model/provider (RPM, TPM, RPD)
DEFAULT_MODEL_RATE_LIMITS = {
    "groq": {"rpm": 30, "tpm": 12000, "rpd": 1000},
    "gemini": {"rpm": 15, "tpm": 250000, "rpd": 500},
    "deepseek": {"rpm": 60, "tpm": 500000, "rpd": 5000},
    "cohere": {"rpm": 100, "tpm": 100000, "rpd": 1000},
    "openrouter": {"rpm": 20, "tpm": 200000, "rpd": 1000},
}

_indexes_ensured = False


def set_request_actor(
    user_id: str | None = None,
    user_name: str | None = None,
    user_role: str | None = None,
    branch_id: str | None = None,
    endpoint: str | None = None,
) -> None:
    """Lưu thông tin người dùng hiện tại vào ContextVar của request."""
    _request_actor_ctx.set(
        {
            "user_id": (user_id or "").strip() or "anonymous",
            "user_name": (user_name or "").strip() or "Hệ thống / Khách",
            "user_role": (user_role or "").strip() or "guest",
            "branch_id": (branch_id or "").strip() or None,
            "endpoint": (endpoint or "").strip() or "unknown",
        }
    )


def get_request_actor() -> dict:
    """Lấy thông tin người dùng hiện tại từ ContextVar."""
    return _request_actor_ctx.get() or {
        "user_id": "anonymous",
        "user_name": "Hệ thống / Khách",
        "user_role": "guest",
        "branch_id": None,
        "endpoint": "unknown",
    }


def get_token_usage_collection():
    """Trả về collection ai_token_usage_logs trong MongoDB."""
    db = get_mongo_db()
    if db is None:
        return None
    return db["ai_token_usage_logs"]


def get_quota_ping_collection():
    """Trả về collection ai_quota_ping_logs trong MongoDB."""
    db = get_mongo_db()
    if db is None:
        return None
    return db["ai_quota_ping_logs"]


def ensure_token_usage_indexes() -> None:
    """Khởi tạo index phục vụ sắp xếp và lọc nhanh (chỉ chạy 1 lần lúc startup)."""
    global _indexes_ensured
    if _indexes_ensured:
        return
    col = get_token_usage_collection()
    if col is None:
        return
    try:
        col.create_index([("created_at", pymongo.DESCENDING)], background=True)
        col.create_index([("provider", pymongo.ASCENDING), ("created_at", pymongo.DESCENDING)], background=True)
        col.create_index([("user_id", pymongo.ASCENDING), ("created_at", pymongo.DESCENDING)], background=True)
        ping_col = get_quota_ping_collection()
        if ping_col is not None:
            ping_col.create_index([("created_at", pymongo.DESCENDING)], background=True)
        _indexes_ensured = True
    except Exception as exc:
        print(f"[TokenUsage] Không thể tạo index: {exc}", flush=True)


def get_provider_ceiling(provider: str) -> int:
    """Lấy trần token cấu hình cho từng nhà cung cấp từ biến môi trường hoặc mặc định."""
    key = (provider or "").lower().strip()
    env_name = f"AI_TOKEN_CEILING_{key.upper()}"
    raw = os.getenv(env_name)
    if raw:
        try:
            val = int(raw)
            if val > 0:
                return val
        except ValueError:
            pass
    return DEFAULT_PROVIDER_CEILINGS.get(key, 1_000_000)


def calculate_estimated_cost_usd(provider: str, prompt_tokens: int, completion_tokens: int) -> float:
    """Tính chi phí ước tính (USD) dựa trên số token đầu vào và đầu ra."""
    pricing = PROVIDER_PRICING_USD_PER_1M.get((provider or "").lower(), {"input": 0.50, "output": 1.00})
    in_cost = (max(0, int(prompt_tokens)) / 1_000_000.0) * pricing["input"]
    out_cost = (max(0, int(completion_tokens)) / 1_000_000.0) * pricing["output"]
    return round(in_cost + out_cost, 6)


def record_token_usage(
    provider: str,
    model: str,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    total_tokens: int | None = None,
    operation: str = "llm_chat",
    rate_limit_limit_tokens: int | None = None,
    rate_limit_remaining_tokens: int | None = None,
    rate_limit_reset: str | None = None,
    allow_zero_tokens: bool = False,
    status: str = "success",
    error_code: int | None = None,
    error_type: str | None = None,
) -> dict | None:
    """
    Ghi nhận 1 lượt gọi API AI thực tế vào MongoDB kèm lịch sử trừ token và trạng thái lỗi (nếu có).
    Không ném exception ra ngoài để tránh làm gián đoạn luồng nghiệp vụ chính.
    """
    p_tok = max(0, int(prompt_tokens or 0))
    c_tok = max(0, int(completion_tokens or 0))
    t_tok = max(0, int(total_tokens)) if total_tokens is not None else (p_tok + c_tok)
    if not allow_zero_tokens and status == "success" and t_tok == 0 and (p_tok + c_tok) == 0:
        return None

    norm_provider = (provider or "").lower().strip()
    ceiling = get_provider_ceiling(norm_provider)
    actor = get_request_actor()
    cost_usd = calculate_estimated_cost_usd(norm_provider, p_tok, c_tok)

    col = get_token_usage_collection()
    used_before = 0
    if col is not None:
        try:
            agg = list(
                col.aggregate(
                    [
                        {"$match": {"provider": norm_provider}},
                        {"$group": {"_id": None, "total": {"$sum": "$total_tokens"}}},
                    ]
                )
            )
            if agg:
                used_before = int(agg[0].get("total", 0) or 0)
        except Exception:
            used_before = 0

    tokens_before = max(0, ceiling - used_before)
    tokens_after = max(0, ceiling - used_before - t_tok)

    doc = {
        "provider": norm_provider,
        "model": (model or "").strip() or "unknown",
        "operation": operation,
        "status": status,
        "error_code": error_code,
        "error_type": error_type,
        "prompt_tokens": p_tok,
        "completion_tokens": c_tok,
        "total_tokens": t_tok,
        "ceiling_tokens": ceiling,
        "tokens_before": tokens_before,
        "tokens_deducted": t_tok,
        "tokens_after": tokens_after,
        "estimated_cost_usd": cost_usd,
        "rate_limit_limit_tokens": rate_limit_limit_tokens,
        "rate_limit_remaining_tokens": rate_limit_remaining_tokens,
        "rate_limit_reset": rate_limit_reset,
        "user_id": actor.get("user_id", "anonymous"),
        "user_name": actor.get("user_name", "Hệ thống / Khách"),
        "user_role": actor.get("user_role", "guest"),
        "branch_id": actor.get("branch_id"),
        "endpoint": actor.get("endpoint", "unknown"),
        "created_at": datetime.now(timezone.utc),
    }

    if col is None:
        return doc
    try:
        col.insert_one(doc.copy())
    except Exception as exc:
        print(f"[TokenUsage] Lỗi lưu log token: {exc}", flush=True)
    return doc


def get_token_usage_summary(days: int = 30) -> dict:
    """
    Tổng hợp toàn bộ trần token theo nhà cung cấp, chi tiết người dùng tiêu thụ
    và dự báo ngân sách đầu tư trong kỳ.
    """
    safe_days = max(1, min(int(days or 30), 365))
    usd_to_vnd = float(os.getenv("USD_TO_VND_RATE") or 25400)
    since_dt = datetime.now(timezone.utc) - timedelta(days=safe_days)

    col = get_token_usage_collection()
    providers_known = ["groq", "gemini", "deepseek", "cohere", "openrouter"]

    if col is None:
        return {
            "period_days": safe_days,
            "usd_to_vnd_rate": usd_to_vnd,
            "totals": {
                "total_requests": 0,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "estimated_cost_usd": 0.0,
                "estimated_cost_vnd": 0,
                "projected_monthly_cost_usd": 0.0,
                "projected_monthly_cost_vnd": 0,
            },
            "providers": [
                {
                    "provider": p,
                    "ceiling_tokens": get_provider_ceiling(p),
                    "used_tokens": 0,
                    "remaining_tokens": get_provider_ceiling(p),
                    "usage_percent": 0.0,
                    "requests": 0,
                    "estimated_cost_usd": 0.0,
                    "estimated_cost_vnd": 0,
                    "live_rate_limit_tokens": None,
                    "live_rate_remaining_tokens": None,
                    "live_rate_reset": None,
                }
                for p in providers_known
            ],
            "by_model": [],
            "by_user": [],
            "daily_trend": [],
        }

    # 1. Tổng hợp theo Provider
    provider_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {"$sort": {"created_at": -1}},
        {
            "$group": {
                "_id": "$provider",
                "requests": {"$sum": 1},
                "prompt_tokens": {"$sum": "$prompt_tokens"},
                "completion_tokens": {"$sum": "$completion_tokens"},
                "total_tokens": {"$sum": "$total_tokens"},
                "estimated_cost_usd": {"$sum": "$estimated_cost_usd"},
                "live_rate_limit_tokens": {"$first": "$rate_limit_limit_tokens"},
                "live_rate_remaining_tokens": {"$first": "$rate_limit_remaining_tokens"},
                "live_rate_reset": {"$first": "$rate_limit_reset"},
            }
        },
    ]
    provider_rows = {row["_id"]: row for row in col.aggregate(provider_pipeline)}

    providers_summary = []
    grand_requests = 0
    grand_prompt = 0
    grand_completion = 0
    grand_tokens = 0
    grand_cost_usd = 0.0

    all_providers = list(dict.fromkeys(providers_known + list(provider_rows.keys())))
    for p in all_providers:
        row = provider_rows.get(p, {})
        used = int(row.get("total_tokens", 0) or 0)
        ceiling = get_provider_ceiling(p)
        remaining = max(0, ceiling - used)
        usage_pct = round(min(100.0, (used / ceiling) * 100.0), 2) if ceiling > 0 else 0.0
        cost_usd = round(float(row.get("estimated_cost_usd", 0.0) or 0.0), 6)
        reqs = int(row.get("requests", 0) or 0)

        grand_requests += reqs
        grand_prompt += int(row.get("prompt_tokens", 0) or 0)
        grand_completion += int(row.get("completion_tokens", 0) or 0)
        grand_tokens += used
        grand_cost_usd += cost_usd

        providers_summary.append(
            {
                "provider": p,
                "ceiling_tokens": ceiling,
                "used_tokens": used,
                "remaining_tokens": remaining,
                "usage_percent": usage_pct,
                "requests": reqs,
                "estimated_cost_usd": cost_usd,
                "estimated_cost_vnd": round(cost_usd * usd_to_vnd),
                "live_rate_limit_tokens": row.get("live_rate_limit_tokens"),
                "live_rate_remaining_tokens": row.get("live_rate_remaining_tokens"),
                "live_rate_reset": row.get("live_rate_reset"),
            }
        )

    # 2. Tổng hợp theo Người dùng (Ai sử dụng token + dùng bao nhiêu model)
    user_model_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {
            "$group": {
                "_id": {
                    "user_id": "$user_id",
                    "user_name": "$user_name",
                    "user_role": "$user_role",
                    "branch_id": "$branch_id",
                    "provider": "$provider",
                    "model": "$model",
                },
                "requests": {"$sum": 1},
                "total_tokens": {"$sum": "$total_tokens"},
            }
        },
        {"$sort": {"total_tokens": -1}},
    ]
    user_models_map: dict[str, list[dict]] = {}
    for um in col.aggregate(user_model_pipeline):
        uid = (um.get("_id") or {}).get("user_id") or "anonymous"
        user_models_map.setdefault(uid, []).append(
            {
                "provider": (um.get("_id") or {}).get("provider") or "unknown",
                "model": (um.get("_id") or {}).get("model") or "unknown",
                "requests": int(um.get("requests", 0) or 0),
                "total_tokens": int(um.get("total_tokens", 0) or 0),
            }
        )

    user_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {
            "$group": {
                "_id": {
                    "user_id": "$user_id",
                    "user_name": "$user_name",
                    "user_role": "$user_role",
                    "branch_id": "$branch_id",
                },
                "requests": {"$sum": 1},
                "prompt_tokens": {"$sum": "$prompt_tokens"},
                "completion_tokens": {"$sum": "$completion_tokens"},
                "total_tokens": {"$sum": "$total_tokens"},
                "estimated_cost_usd": {"$sum": "$estimated_cost_usd"},
                "last_used_at": {"$max": "$created_at"},
            }
        },
        {"$sort": {"total_tokens": -1}},
        {"$limit": 50},
    ]
    by_user = []
    for row in col.aggregate(user_pipeline):
        ident = row.get("_id") or {}
        u_id = ident.get("user_id") or "anonymous"
        u_cost = round(float(row.get("estimated_cost_usd", 0.0) or 0.0), 6)
        last_dt = row.get("last_used_at")
        models_list = user_models_map.get(u_id, [])
        by_user.append(
            {
                "user_id": u_id,
                "user_name": ident.get("user_name") or "Hệ thống / Khách",
                "user_role": ident.get("user_role") or "guest",
                "branch_id": ident.get("branch_id"),
                "requests": int(row.get("requests", 0) or 0),
                "prompt_tokens": int(row.get("prompt_tokens", 0) or 0),
                "completion_tokens": int(row.get("completion_tokens", 0) or 0),
                "total_tokens": int(row.get("total_tokens", 0) or 0),
                "estimated_cost_usd": u_cost,
                "estimated_cost_vnd": round(u_cost * usd_to_vnd),
                "model_count": len(models_list),
                "models_used": models_list,
                "last_used_at": last_dt.isoformat() if last_dt else None,
            }
        )

    # 2b. Tổng hợp theo từng Model + danh sách user_id + Peak RPM / TPM / RPD
    model_user_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {
            "$group": {
                "_id": {
                    "provider": "$provider",
                    "model": "$model",
                    "user_id": "$user_id",
                    "user_name": "$user_name",
                    "user_role": "$user_role",
                },
                "requests": {"$sum": 1},
                "prompt_tokens": {"$sum": "$prompt_tokens"},
                "completion_tokens": {"$sum": "$completion_tokens"},
                "total_tokens": {"$sum": "$total_tokens"},
                "estimated_cost_usd": {"$sum": "$estimated_cost_usd"},
                "last_used_at": {"$max": "$created_at"},
            }
        },
        {"$sort": {"total_tokens": -1}},
    ]

    # Tính Peak RPM / TPM (theo từng phút) và RPD (theo từng ngày) cho từng model
    minute_peak_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {
            "$group": {
                "_id": {
                    "provider": "$provider",
                    "model": "$model",
                    "minute": {"$dateToString": {"format": "%Y-%m-%dT%H:%M", "date": "$created_at"}},
                },
                "rpm": {"$sum": 1},
                "tpm": {"$sum": "$total_tokens"},
            }
        },
        {
            "$group": {
                "_id": {"provider": "$_id.provider", "model": "$_id.model"},
                "peak_rpm": {"$max": "$rpm"},
                "peak_tpm": {"$max": "$tpm"},
            }
        },
    ]
    day_peak_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {
            "$group": {
                "_id": {
                    "provider": "$provider",
                    "model": "$model",
                    "day": {"$dateToString": {"format": "%Y-%m-%d", "date": "$created_at"}},
                },
                "rpd": {"$sum": 1},
            }
        },
        {
            "$group": {
                "_id": {"provider": "$_id.provider", "model": "$_id.model"},
                "peak_rpd": {"$max": "$rpd"},
            }
        },
    ]
    minute_peaks = {
        (r["_id"]["provider"], r["_id"]["model"]): r
        for r in col.aggregate(minute_peak_pipeline)
    }
    day_peaks = {
        (r["_id"]["provider"], r["_id"]["model"]): r
        for r in col.aggregate(day_peak_pipeline)
    }

    model_map: dict[tuple[str, str], dict] = {}
    for row in col.aggregate(model_user_pipeline):
        ident = row.get("_id") or {}
        prov = ident.get("provider") or "unknown"
        mod = ident.get("model") or "unknown"
        key = (prov, mod)
        if key not in model_map:
            rl = DEFAULT_MODEL_RATE_LIMITS.get(prov, {"rpm": 30, "tpm": 100000, "rpd": 1000})
            m_pk = minute_peaks.get(key, {})
            d_pk = day_peaks.get(key, {})
            model_map[key] = {
                "provider": prov,
                "model": mod,
                "category": "Embedding" if prov == "cohere" else ("Voice STT" if "whisper" in mod else "Text-out models"),
                "requests": 0,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "estimated_cost_usd": 0.0,
                "estimated_cost_vnd": 0,
                "last_used_at": None,
                "rpm_used": int(m_pk.get("peak_rpm", 0) or 0),
                "rpm_limit": rl["rpm"],
                "tpm_used": int(m_pk.get("peak_tpm", 0) or 0),
                "tpm_limit": rl["tpm"],
                "rpd_used": int(d_pk.get("peak_rpd", 0) or 0),
                "rpd_limit": rl["rpd"],
                "users": [],
            }
        m_entry = model_map[key]
        reqs = int(row.get("requests", 0) or 0)
        p_t = int(row.get("prompt_tokens", 0) or 0)
        c_t = int(row.get("completion_tokens", 0) or 0)
        t_t = int(row.get("total_tokens", 0) or 0)
        c_usd = float(row.get("estimated_cost_usd", 0.0) or 0.0)
        last_dt = row.get("last_used_at")
        last_iso = last_dt.isoformat() if last_dt else None

        m_entry["requests"] += reqs
        m_entry["prompt_tokens"] += p_t
        m_entry["completion_tokens"] += c_t
        m_entry["total_tokens"] += t_t
        m_entry["estimated_cost_usd"] = round(m_entry["estimated_cost_usd"] + c_usd, 6)
        m_entry["estimated_cost_vnd"] = round(m_entry["estimated_cost_usd"] * usd_to_vnd)
        if last_iso and (not m_entry["last_used_at"] or last_iso > m_entry["last_used_at"]):
            m_entry["last_used_at"] = last_iso

        m_entry["users"].append(
            {
                "user_id": ident.get("user_id") or "anonymous",
                "user_name": ident.get("user_name") or "Hệ thống / Khách",
                "user_role": ident.get("user_role") or "guest",
                "requests": reqs,
                "total_tokens": t_t,
                "last_used_at": last_iso,
            }
        )

    by_model = sorted(model_map.values(), key=lambda x: x["total_tokens"], reverse=True)

    # 3. Xu hướng theo ngày (Requests, Success Rate %, Errors theo mã lỗi)
    daily_pipeline = [
        {"$match": {"created_at": {"$gte": since_dt}}},
        {
            "$group": {
                "_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$created_at"}},
                "requests": {"$sum": 1},
                "error_requests": {
                    "$sum": {"$cond": [{"$eq": ["$status", "error"]}, 1, 0]}
                },
                "error_429": {
                    "$sum": {"$cond": [{"$eq": ["$error_code", 429]}, 1, 0]}
                },
                "error_404": {
                    "$sum": {"$cond": [{"$eq": ["$error_code", 404]}, 1, 0]}
                },
                "error_5xx": {
                    "$sum": {"$cond": [{"$gte": ["$error_code", 500]}, 1, 0]}
                },
                "total_tokens": {"$sum": "$total_tokens"},
                "estimated_cost_usd": {"$sum": "$estimated_cost_usd"},
            }
        },
        {"$sort": {"_id": 1}},
    ]
    daily_trend = []
    for row in col.aggregate(daily_pipeline):
        reqs = int(row.get("requests", 0) or 0)
        errs = int(row.get("error_requests", 0) or 0)
        succ = max(0, reqs - errs)
        daily_trend.append(
            {
                "date": row["_id"],
                "requests": reqs,
                "success_requests": succ,
                "error_requests": errs,
                "success_rate": round((succ / reqs) * 100.0, 1) if reqs > 0 else 100.0,
                "error_429": int(row.get("error_429", 0) or 0),
                "error_404": int(row.get("error_404", 0) or 0),
                "error_5xx": int(row.get("error_5xx", 0) or 0),
                "total_tokens": int(row.get("total_tokens", 0) or 0),
                "estimated_cost_usd": round(float(row.get("estimated_cost_usd", 0.0) or 0.0), 6),
            }
        )

    # Dự báo chi phí 30 ngày dựa trên số ngày thực tế có dữ liệu
    active_days = max(1, len(daily_trend))
    projected_monthly_usd = round((grand_cost_usd / active_days) * 30, 4)

    return {
        "period_days": safe_days,
        "usd_to_vnd_rate": usd_to_vnd,
        "totals": {
            "total_requests": grand_requests,
            "prompt_tokens": grand_prompt,
            "completion_tokens": grand_completion,
            "total_tokens": grand_tokens,
            "estimated_cost_usd": round(grand_cost_usd, 6),
            "estimated_cost_vnd": round(grand_cost_usd * usd_to_vnd),
            "projected_monthly_cost_usd": projected_monthly_usd,
            "projected_monthly_cost_vnd": round(projected_monthly_usd * usd_to_vnd),
        },
        "providers": providers_summary,
        "by_model": by_model,
        "by_user": by_user,
        "daily_trend": daily_trend,
    }


def _to_json_safe(value):
    """Chuyển đổi an toàn datetime/ObjectId/dict/list sang kiểu dữ liệu JSON-serializable."""
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: _to_json_safe(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_to_json_safe(v) for v in value]
    # Xử lý an toàn bson.ObjectId hoặc các đối tượng không serialize trực tiếp được
    if type(value).__name__ == "ObjectId":
        return str(value)
    return value


def get_token_usage_logs(
    page: int = 1,
    limit: int = 20,
    provider: str | None = None,
    user_id: str | None = None,
) -> dict:
    """Lấy danh sách nhật ký gọi API AI thực tế có phân trang (tối đa 100 dòng/trang)."""
    safe_page = max(1, int(page or 1))
    safe_limit = max(1, min(int(limit or 20), 100))

    col = get_token_usage_collection()
    if col is None:
        return {"items": [], "total": 0, "page": safe_page, "limit": safe_limit, "total_pages": 0}

    query: dict = {}
    if provider and provider.strip():
        query["provider"] = provider.strip().lower()
    if user_id and user_id.strip():
        query["user_id"] = user_id.strip()

    try:
        total = col.count_documents(query)
        skip = (safe_page - 1) * safe_limit
        cursor = col.find(query, {"_id": 0}).sort("created_at", pymongo.DESCENDING).skip(skip).limit(safe_limit)
        items = [_to_json_safe(doc) for doc in cursor]
    except Exception as exc:
        print(f"[TokenUsage] Lỗi truy vấn nhật ký token: {exc}", flush=True)
        return {"items": [], "total": 0, "page": safe_page, "limit": safe_limit, "total_pages": 0}

    total_pages = (total + safe_limit - 1) // safe_limit if total > 0 else 0
    return {
        "items": items,
        "total": total,
        "page": safe_page,
        "limit": safe_limit,
        "total_pages": total_pages,
    }

def _estimate_tokens_from_text(text: str) -> int:
    """Ước tính số token từ độ dài văn bản tiếng Việt (~3 ký tự / token)."""
    cleaned = (text or "").strip()
    if not cleaned:
        return 0
    return max(1, len(cleaned) // 3)


def backfill_historical_ai_usage() -> dict:
    """
    Quét toàn bộ lịch sử hội thoại AI trước đây trong MongoDB (chat_sessions & chat_messages),
    trích xuất các lượt bot AI trả lời thật theo từng user_id và lưu vào ai_token_usage_logs (chống trùng lặp).
    """
    db = get_mongo_db()
    if db is None:
        return {"scanned_messages": 0, "inserted": 0, "skipped_existing": 0, "distinct_users": 0}

    col = get_token_usage_collection()
    if col is None:
        return {"scanned_messages": 0, "inserted": 0, "skipped_existing": 0, "distinct_users": 0}

    candidates: dict[str, dict] = {}

    def _collect_from_list(user_id: str, session_id: str, msgs: list[dict], fallback_ts_ms: int | None = None):
        last_user_text = ""
        for m in msgs or []:
            if not isinstance(m, dict):
                continue
            sender = (m.get("sender") or "").lower()
            msg_id = str(m.get("id") or "").strip()
            text = str(m.get("text") or "")
            if sender == "user":
                last_user_text = text
                continue
            if sender != "bot" or not msg_id:
                continue
            if msg_id.startswith(("welcome_", "bot-payos-", "bot-paid-")):
                continue

            ts_ms = m.get("created_at") or fallback_ts_ms
            if not ts_ms and "-" in msg_id:
                tail = msg_id.rsplit("-", 1)[-1]
                if tail.isdigit():
                    ts_ms = int(tail)
            created_dt = (
                datetime.fromtimestamp(int(ts_ms) / 1000.0, tz=timezone.utc)
                if ts_ms and str(ts_ms).isdigit() and int(ts_ms) > 1_000_000_000_000
                else datetime.now(timezone.utc)
            )
            drugs_str = str(m.get("drugs") or "") if m.get("drugs") else ""
            follow_up = str(m.get("follow_up_question") or "")
            p_tok = 1200 + _estimate_tokens_from_text(last_user_text)
            c_tok = max(80, _estimate_tokens_from_text(f"{text} {drugs_str} {follow_up}"))

            candidates[msg_id] = {
                "source_message_id": msg_id,
                "session_id": session_id,
                "user_id": user_id or "anonymous",
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "total_tokens": p_tok + c_tok,
                "created_at": created_dt,
            }

    for sess in db["chat_sessions"].find({}, {"user_id": 1, "session_id": 1, "messages": 1, "updated_at": 1, "created_at": 1}):
        _collect_from_list(
            str(sess.get("user_id") or "anonymous"),
            str(sess.get("session_id") or ""),
            sess.get("messages") or [],
            sess.get("updated_at") or sess.get("created_at"),
        )

    by_session: dict[str, list[dict]] = {}
    for cm in db["chat_messages"].find({}, {"_id": 0}).sort("created_at", pymongo.ASCENDING):
        sid = str(cm.get("session_id") or "")
        by_session.setdefault(sid, []).append(cm)
    for sid, msgs in by_session.items():
        uid = str((msgs[0] or {}).get("user_id") or "anonymous") if msgs else "anonymous"
        _collect_from_list(uid, sid, msgs)

    if not candidates:
        return {"scanned_messages": 0, "inserted": 0, "skipped_existing": 0, "distinct_users": 0}

    existing_ids = set(
        col.distinct("source_message_id", {"source_message_id": {"$in": list(candidates.keys())}})
    )

    provider = "deepseek"
    model = os.getenv("DEEPSEEK_MODEL") or "deepseek-chat"
    ceiling = get_provider_ceiling(provider)
    agg = list(col.aggregate([{"$match": {"provider": provider}}, {"$group": {"_id": None, "total": {"$sum": "$total_tokens"}}}]))
    running_used = int(agg[0].get("total", 0) or 0) if agg else 0

    to_insert = []
    skipped = 0
    users_seen = set()
    for msg_id, item in sorted(candidates.items(), key=lambda kv: kv[1]["created_at"]):
        if msg_id in existing_ids:
            skipped += 1
            continue
        t_tok = item["total_tokens"]
        tokens_before = max(0, ceiling - running_used)
        running_used += t_tok
        tokens_after = max(0, ceiling - running_used)
        cost_usd = calculate_estimated_cost_usd(provider, item["prompt_tokens"], item["completion_tokens"])
        users_seen.add(item["user_id"])

        to_insert.append(
            {
                "source_message_id": msg_id,
                "is_estimated": True,
                "provider": provider,
                "model": model,
                "operation": "llm_chat_backfill",
                "status": "success",
                "error_code": None,
                "error_type": None,
                "prompt_tokens": item["prompt_tokens"],
                "completion_tokens": item["completion_tokens"],
                "total_tokens": t_tok,
                "ceiling_tokens": ceiling,
                "tokens_before": tokens_before,
                "tokens_deducted": t_tok,
                "tokens_after": tokens_after,
                "estimated_cost_usd": cost_usd,
                "rate_limit_limit_tokens": None,
                "rate_limit_remaining_tokens": None,
                "rate_limit_reset": None,
                "user_id": item["user_id"],
                "user_name": f"User {item['user_id'][-6:]}",
                "user_role": "user",
                "branch_id": None,
                "endpoint": "/api/ai/chat (lịch sử)",
                "created_at": item["created_at"],
            }
        )

    if to_insert:
        col.insert_many(to_insert)

    return {
        "scanned_messages": len(candidates),
        "inserted": len(to_insert),
        "skipped_existing": skipped,
        "distinct_users": len(users_seen),
    }


def _mask_secret(key: str | None) -> str | None:
    """Che giấu API key chỉ giữ lại 4 ký tự đầu và 4 ký tự cuối để hiển thị an toàn."""
    k = (key or "").strip()
    if not k:
        return None
    if len(k) <= 10:
        return "****"
    return f"{k[:4]}****{k[-4:]}"


async def _ping_groq(client: httpx.AsyncClient) -> dict:
    key = (os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY") or "").strip()
    if not key:
        return {"provider": "groq", "configured": False, "status": "unconfigured", "message": "Chưa cấu hình GROQ_API_KEY"}
    try:
        res = await client.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json={"model": "openai/gpt-oss-20b", "messages": [{"role": "user", "content": "1"}], "max_tokens": 1},
        )
        h = res.headers
        return {
            "provider": "groq",
            "configured": True,
            "key_masked": _mask_secret(key),
            "status": "ok" if res.status_code == 200 else "error",
            "http_status": res.status_code,
            "limit_requests": h.get("x-ratelimit-limit-requests"),
            "remaining_requests": h.get("x-ratelimit-remaining-requests"),
            "limit_tokens": h.get("x-ratelimit-limit-tokens"),
            "remaining_tokens": h.get("x-ratelimit-remaining-tokens"),
            "reset_tokens": h.get("x-ratelimit-reset-tokens"),
            "reset_requests": h.get("x-ratelimit-reset-requests"),
            "message": "Kết nối Groq OK" if res.status_code == 200 else res.text[:160],
        }
    except Exception as exc:
        return {"provider": "groq", "configured": True, "key_masked": _mask_secret(key), "status": "error", "message": str(exc)}


async def _ping_deepseek(client: httpx.AsyncClient) -> dict:
    key = (os.getenv("PHUC_DEEPSEEK_V4_FLASH") or os.getenv("DEEPSEEK_API_KEY") or os.getenv("DEEPSEEK") or "").strip()
    if not key:
        return {"provider": "deepseek", "configured": False, "status": "unconfigured", "message": "Chưa cấu hình DEEPSEEK_API_KEY"}
    try:
        res = await client.get(
            "https://api.deepseek.com/user/balance",
            headers={"Authorization": f"Bearer {key}"},
        )
        if res.status_code == 200:
            data = res.json()
            infos = data.get("balance_infos") or []
            bal_str = ", ".join(f"{b.get('total_balance')} {b.get('currency')}" for b in infos) or "0"
            return {
                "provider": "deepseek",
                "configured": True,
                "key_masked": _mask_secret(key),
                "status": "ok" if data.get("is_available") else "exhausted",
                "http_status": res.status_code,
                "balance_display": bal_str,
                "balance_infos": infos,
                "message": f"Số dư khả dụng: {bal_str}" if data.get("is_available") else f"Hết số dư ({bal_str})",
            }
        return {"provider": "deepseek", "configured": True, "key_masked": _mask_secret(key), "status": "error", "http_status": res.status_code, "message": res.text[:160]}
    except Exception as exc:
        return {"provider": "deepseek", "configured": True, "key_masked": _mask_secret(key), "status": "error", "message": str(exc)}


async def _ping_gemini(client: httpx.AsyncClient) -> dict:
    key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not key:
        return {"provider": "gemini", "configured": False, "status": "unconfigured", "message": "Chưa cấu hình GEMINI_API_KEY"}
    try:
        res = await client.get(f"https://generativelanguage.googleapis.com/v1beta/models?key={key}")
        if res.status_code == 200:
            models = res.json().get("models") or []
            return {
                "provider": "gemini",
                "configured": True,
                "key_masked": _mask_secret(key),
                "status": "ok",
                "http_status": res.status_code,
                "available_models_count": len(models),
                "message": f"Key hợp lệ ({len(models)} models). Google API không trả số quota còn lại qua REST.",
            }
        return {"provider": "gemini", "configured": True, "key_masked": _mask_secret(key), "status": "error", "http_status": res.status_code, "message": res.text[:160]}
    except Exception as exc:
        return {"provider": "gemini", "configured": True, "key_masked": _mask_secret(key), "status": "error", "message": str(exc)}


async def _ping_cohere(client: httpx.AsyncClient) -> dict:
    key = (os.getenv("COHERE_API_KEY") or "").strip()
    if not key:
        return {"provider": "cohere", "configured": False, "status": "unconfigured", "message": "Chưa cấu hình COHERE_API_KEY"}
    try:
        res = await client.get(
            "https://api.cohere.com/v1/models",
            headers={"Authorization": f"Bearer {key}"},
        )
        h = res.headers
        return {
            "provider": "cohere",
            "configured": True,
            "key_masked": _mask_secret(key),
            "status": "ok" if res.status_code == 200 else "error",
            "http_status": res.status_code,
            "remaining_requests": h.get("x-trial-endpoint-call-remaining") or h.get("x-ratelimit-remaining"),
            "limit_requests": h.get("x-trial-endpoint-call-limit") or h.get("x-ratelimit-limit"),
            "message": "Kết nối Cohere OK" if res.status_code == 200 else res.text[:160],
        }
    except Exception as exc:
        return {"provider": "cohere", "configured": True, "key_masked": _mask_secret(key), "status": "error", "message": str(exc)}


async def _ping_openrouter(client: httpx.AsyncClient) -> dict:
    key = (os.getenv("OPEN_ROUTER_API") or os.getenv("OPENROUTER_API_KEY") or "").strip()
    if not key:
        return {"provider": "openrouter", "configured": False, "status": "unconfigured", "message": "Chưa cấu hình OPENROUTER_API_KEY"}
    try:
        res = await client.get(
            "https://openrouter.ai/api/v1/auth/key",
            headers={"Authorization": f"Bearer {key}"},
        )
        if res.status_code == 200:
            info = (res.json() or {}).get("data") or {}
            return {
                "provider": "openrouter",
                "configured": True,
                "key_masked": _mask_secret(key),
                "status": "ok",
                "http_status": res.status_code,
                "limit_usd": info.get("limit"),
                "remaining_usd": info.get("limit_remaining"),
                "usage_usd": info.get("usage"),
                "is_free_tier": info.get("is_free_tier"),
                "message": f"Đã dùng ${info.get('usage', 0)} USD" + (f" / Giới hạn ${info.get('limit')}" if info.get("limit") is not None else " (Không giới hạn cứng)"),
            }
        return {"provider": "openrouter", "configured": True, "key_masked": _mask_secret(key), "status": "error", "http_status": res.status_code, "message": res.text[:160]}
    except Exception as exc:
        return {"provider": "openrouter", "configured": True, "key_masked": _mask_secret(key), "status": "error", "message": str(exc)}


async def ping_provider_quotas() -> dict:
    """Ping trực tiếp tới server các nhà cung cấp AI để kiểm tra quota/số dư thực tế và lưu lịch sử ping."""
    async with httpx.AsyncClient(timeout=8.0) as client:
        results = await asyncio.gather(
            _ping_groq(client),
            _ping_deepseek(client),
            _ping_gemini(client),
            _ping_cohere(client),
            _ping_openrouter(client),
        )
    now_dt = datetime.now(timezone.utc)
    actor = get_request_actor()
    payload = {
        "checked_at": now_dt.isoformat(),
        "triggered_by_user_id": actor.get("user_id", "anonymous"),
        "triggered_by_user_name": actor.get("user_name", "Hệ thống / Admin"),
        "triggered_by_user_role": actor.get("user_role", "admin"),
        "providers": results,
    }
    ping_col = get_quota_ping_collection()
    if ping_col is not None:
        try:
            ping_col.insert_one({**payload, "created_at": now_dt})
        except Exception as exc:
            print(f"[TokenUsage] Lỗi lưu lịch sử ping quota: {exc}", flush=True)
    return payload


def get_quota_ping_history(page: int = 1, limit: int = 20) -> dict:
    """Truy xuất lịch sử các lần ping kiểm tra quota trực tiếp từ MongoDB (có phân trang)."""
    safe_page = max(1, int(page or 1))
    safe_limit = max(1, min(int(limit or 20), 100))

    ping_col = get_quota_ping_collection()
    if ping_col is None:
        return {"items": [], "total": 0, "page": safe_page, "limit": safe_limit, "total_pages": 0}

    total = ping_col.count_documents({})
    skip = (safe_page - 1) * safe_limit
    cursor = ping_col.find({}, {"_id": 0, "created_at": 0}).sort("created_at", pymongo.DESCENDING).skip(skip).limit(safe_limit)
    items = list(cursor)
    total_pages = (total + safe_limit - 1) // safe_limit if total > 0 else 0
    return {
        "items": items,
        "total": total,
        "page": safe_page,
        "limit": safe_limit,
        "total_pages": total_pages,
    }


def _estimate_tokens_from_text(text: str) -> int:
    """Ước tính số token từ độ dài văn bản tiếng Việt (~3 ký tự / token)."""
    cleaned = (text or "").strip()
    if not cleaned:
        return 0
    return max(1, len(cleaned) // 3)


def backfill_historical_ai_usage() -> dict:
    """
    Quét toàn bộ lịch sử hội thoại AI trước đây trong MongoDB (chat_sessions & chat_messages),
    trích xuất các lượt bot AI trả lời thật theo từng user_id và lưu vào ai_token_usage_logs (chống trùng lặp).
    """
    db = get_mongo_db()
    if db is None:
        return {"scanned_messages": 0, "inserted": 0, "skipped_existing": 0, "distinct_users": 0}

    col = get_token_usage_collection()
    if col is None:
        return {"scanned_messages": 0, "inserted": 0, "skipped_existing": 0, "distinct_users": 0}

    candidates: dict[str, dict] = {}

    def _collect_from_list(user_id: str, session_id: str, msgs: list[dict], fallback_ts_ms: int | None = None):
        last_user_text = ""
        for m in msgs or []:
            if not isinstance(m, dict):
                continue
            sender = (m.get("sender") or "").lower()
            msg_id = str(m.get("id") or "").strip()
            text = str(m.get("text") or "")
            if sender == "user":
                last_user_text = text
                continue
            if sender != "bot" or not msg_id:
                continue
            if msg_id.startswith(("welcome_", "bot-payos-", "bot-paid-")):
                continue

            ts_ms = m.get("created_at") or fallback_ts_ms
            if not ts_ms and "-" in msg_id:
                tail = msg_id.rsplit("-", 1)[-1]
                if tail.isdigit():
                    ts_ms = int(tail)
            created_dt = (
                datetime.fromtimestamp(int(ts_ms) / 1000.0, tz=timezone.utc)
                if ts_ms and str(ts_ms).isdigit() and int(ts_ms) > 1_000_000_000_000
                else datetime.now(timezone.utc)
            )
            drugs_str = str(m.get("drugs") or "") if m.get("drugs") else ""
            follow_up = str(m.get("follow_up_question") or "")
            p_tok = 1200 + _estimate_tokens_from_text(last_user_text)
            c_tok = max(80, _estimate_tokens_from_text(f"{text} {drugs_str} {follow_up}"))

            candidates[msg_id] = {
                "source_message_id": msg_id,
                "session_id": session_id,
                "user_id": user_id or "anonymous",
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "total_tokens": p_tok + c_tok,
                "created_at": created_dt,
            }

    for sess in db["chat_sessions"].find({}, {"user_id": 1, "session_id": 1, "messages": 1, "updated_at": 1, "created_at": 1}):
        _collect_from_list(
            str(sess.get("user_id") or "anonymous"),
            str(sess.get("session_id") or ""),
            sess.get("messages") or [],
            sess.get("updated_at") or sess.get("created_at"),
        )

    by_session: dict[str, list[dict]] = {}
    for cm in db["chat_messages"].find({}, {"_id": 0}).sort("created_at", pymongo.ASCENDING):
        sid = str(cm.get("session_id") or "")
        by_session.setdefault(sid, []).append(cm)
    for sid, msgs in by_session.items():
        uid = str((msgs[0] or {}).get("user_id") or "anonymous") if msgs else "anonymous"
        _collect_from_list(uid, sid, msgs)

    if not candidates:
        return {"scanned_messages": 0, "inserted": 0, "skipped_existing": 0, "distinct_users": 0}

    existing_ids = set(
        col.distinct("source_message_id", {"source_message_id": {"$in": list(candidates.keys())}})
    )

    provider = "deepseek"
    model = os.getenv("DEEPSEEK_MODEL") or "deepseek-chat"
    ceiling = get_provider_ceiling(provider)
    agg = list(col.aggregate([{"$match": {"provider": provider}}, {"$group": {"_id": None, "total": {"$sum": "$total_tokens"}}}]))
    running_used = int(agg[0].get("total", 0) or 0) if agg else 0

    to_insert = []
    skipped = 0
    users_seen = set()
    for msg_id, item in sorted(candidates.items(), key=lambda kv: kv[1]["created_at"]):
        if msg_id in existing_ids:
            skipped += 1
            continue
        t_tok = item["total_tokens"]
        tokens_before = max(0, ceiling - running_used)
        running_used += t_tok
        tokens_after = max(0, ceiling - running_used)
        cost_usd = calculate_estimated_cost_usd(provider, item["prompt_tokens"], item["completion_tokens"])
        users_seen.add(item["user_id"])

        to_insert.append(
            {
                "source_message_id": msg_id,
                "is_estimated": True,
                "provider": provider,
                "model": model,
                "operation": "llm_chat_backfill",
                "status": "success",
                "error_code": None,
                "error_type": None,
                "prompt_tokens": item["prompt_tokens"],
                "completion_tokens": item["completion_tokens"],
                "total_tokens": t_tok,
                "ceiling_tokens": ceiling,
                "tokens_before": tokens_before,
                "tokens_deducted": t_tok,
                "tokens_after": tokens_after,
                "estimated_cost_usd": cost_usd,
                "rate_limit_limit_tokens": None,
                "rate_limit_remaining_tokens": None,
                "rate_limit_reset": None,
                "user_id": item["user_id"],
                "user_name": f"User {item['user_id'][-6:]}",
                "user_role": "user",
                "branch_id": None,
                "endpoint": "/api/ai/chat (lịch sử)",
                "created_at": item["created_at"],
            }
        )

    if to_insert:
        col.insert_many(to_insert)

    return {
        "scanned_messages": len(candidates),
        "inserted": len(to_insert),
        "skipped_existing": skipped,
        "distinct_users": len(users_seen),
    }
