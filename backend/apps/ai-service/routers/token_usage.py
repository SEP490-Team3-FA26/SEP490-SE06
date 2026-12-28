"""
Router cung cấp API thống kê trần Token, ping kiểm tra quota trực tiếp từ server nhà cung cấp
và lịch sử sử dụng AI theo người dùng cho Admin (bảo vệ bằng X-Internal-Token).
"""

import hmac
import os
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from services.token_usage_service import (
    backfill_historical_ai_usage,
    get_quota_ping_history,
    get_token_usage_logs,
    get_token_usage_summary,
    ping_provider_quotas,
)


def verify_internal_admin_token(
    x_internal_token: str | None = Header(None, alias="X-Internal-Token"),
) -> None:
    """Xác thực X-Internal-Token từ API Gateway để chặn truy cập trực tiếp trái phép vào ai-service (fail-closed)."""
    expected_token = os.getenv("INTERNAL_SERVICE_TOKEN")
    if not expected_token:
        raise HTTPException(
            status_code=500,
            detail="Server misconfigured: missing INTERNAL_SERVICE_TOKEN",
        )
    if not x_internal_token or not hmac.compare_digest(x_internal_token, expected_token):
        raise HTTPException(
            status_code=401,
            detail="Không có quyền truy cập API quản trị Token AI (Thiếu hoặc sai X-Internal-Token).",
        )


router = APIRouter(
    prefix="/api/ai/admin/token-usage",
    tags=["Admin AI Token Usage"],
    dependencies=[Depends(verify_internal_admin_token)],
)


@router.get("/summary")
async def get_admin_token_usage_summary(days: int = Query(30, ge=1, le=365)):
    """Lấy tổng quan trần token theo nhà cung cấp, chi phí dự báo và bảng xếp hạng người dùng."""
    return {
        "success": True,
        "data": get_token_usage_summary(days=days),
    }


@router.get("/logs")
async def get_admin_token_usage_logs(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    provider: str | None = Query(None),
    user_id: str | None = Query(None),
):
    """Lấy danh sách nhật ký tiêu thụ token thực tế có phân trang."""
    return {
        "success": True,
        "data": get_token_usage_logs(page=page, limit=limit, provider=provider, user_id=user_id),
    }


@router.get("/live-quota")
async def get_admin_live_provider_quota():
    """Ping trực tiếp tới server của từng nhà cung cấp AI để kiểm tra quota/số dư hiện tại."""
    return {
        "success": True,
        "data": await ping_provider_quotas(),
    }


@router.get("/ping-history")
async def get_admin_quota_ping_history(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
):
    """Truy xuất lịch sử các lần ping kiểm tra quota trực tiếp có phân trang."""
    return {
        "success": True,
        "data": get_quota_ping_history(page=page, limit=limit),
    }


@router.post("/backfill")
async def trigger_admin_token_backfill():
    """Quét toàn bộ lịch sử hội thoại AI trước đây theo từng user_id và lưu vào nhật ký sử dụng."""
    return {
        "success": True,
        "data": backfill_historical_ai_usage(),
    }
