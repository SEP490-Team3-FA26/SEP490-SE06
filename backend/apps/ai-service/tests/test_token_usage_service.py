"""
Bộ unit test cho dịch vụ ghi nhận & thống kê Token/Quota AI (Admin Dashboard).
Phân chia đủ 3 nhóm giá trị chuẩn: [Normal Values], [Boundary Values], [Abnormal Values].
"""

import os
import sys
import unittest
from unittest.mock import MagicMock, patch

AI_SERVICE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

from fastapi import HTTPException
from routers.token_usage import verify_internal_admin_token
from services.token_usage_service import (
    _mask_secret,
    calculate_estimated_cost_usd,
    get_provider_ceiling,
    get_quota_ping_history,
    get_token_usage_logs,
    get_token_usage_summary,
    record_token_usage,
    set_request_actor,
)


class TestTokenUsageService(unittest.TestCase):
    """Kiểm thử 3 nhóm giá trị cho cơ chế ghi nhận token và thống kê Admin."""

    # ==========================================
    # [Normal Values] - Luồng nghiệp vụ chuẩn
    # ==========================================
    def test_normal_record_and_cost_calculation(self):
        # [Normal Values] Ghi nhận đúng user_id, lịch sử trừ token (trước -> sau) và chi phí
        fake_col = MagicMock()
        fake_col.aggregate.return_value = [{"total": 10000}]
        set_request_actor(
            user_id="user-123",
            user_name="Nguyễn Văn A",
            user_role="pharmacist",
            branch_id="CN-HN-01",
            endpoint="/api/ai/chat",
        )
        with patch("services.token_usage_service.get_token_usage_collection", return_value=fake_col):
            doc = record_token_usage(
                provider="groq",
                model="llama-3.3-70b-versatile",
                prompt_tokens=1000,
                completion_tokens=500,
                rate_limit_limit_tokens=60000,
                rate_limit_remaining_tokens=58500,
            )
            self.assertIsNotNone(doc)
            self.assertEqual(doc["user_id"], "user-123")
            self.assertEqual(doc["user_name"], "Nguyễn Văn A")
            self.assertEqual(doc["total_tokens"], 1500)
            self.assertEqual(doc["tokens_deducted"], 1500)
            self.assertEqual(doc["tokens_before"] - doc["tokens_after"], 1500)
            self.assertGreater(doc["estimated_cost_usd"], 0)
            fake_col.insert_one.assert_called_once()

            # [Boundary Values] Ghi nhận lượt gọi STT Audio kể cả khi provider không trả usage token
            stt_doc = record_token_usage(
                provider="groq",
                model="whisper-large-v3",
                operation="stt_audio",
                allow_zero_tokens=True,
            )
            self.assertIsNotNone(stt_doc)
            self.assertEqual(stt_doc["model"], "whisper-large-v3")

    # ==========================================
    # [Boundary Values] - Giá trị biên & phân trang
    # ==========================================
    def test_boundary_pagination_limit_and_ceiling_env(self):
        # [Boundary Values] limit > 100 phải bị chặn trần về 100 để tránh quá tải
        fake_cursor = MagicMock()
        fake_cursor.sort.return_value = fake_cursor
        fake_cursor.skip.return_value = fake_cursor
        fake_cursor.limit.return_value = []
        fake_col = MagicMock()
        fake_col.count_documents.return_value = 0
        fake_col.find.return_value = fake_cursor

        with patch("services.token_usage_service.get_token_usage_collection", return_value=fake_col):
            res = get_token_usage_logs(page=0, limit=999)
            self.assertEqual(res["page"], 1)
            self.assertEqual(res["limit"], 100)
            fake_cursor.limit.assert_called_with(100)

        # [Boundary Values] Đọc trần token từ biến môi trường tùy chỉnh
        with patch.dict(os.environ, {"AI_TOKEN_CEILING_GROQ": "2500000"}):
            self.assertEqual(get_provider_ceiling("groq"), 2_500_000)

    # ==========================================
    # [Abnormal Values] - Dữ liệu rỗng / mất DB
    # ==========================================
    def test_abnormal_zero_tokens_and_missing_db(self):
        # [Abnormal Values] Số token = 0 hoặc âm không ghi rác vào DB
        self.assertIsNone(record_token_usage(provider="groq", model="x", prompt_tokens=0, completion_tokens=0))
        self.assertEqual(calculate_estimated_cost_usd("unknown_provider", -10, -5), 0.0)

        # [Abnormal Values] Khi mất kết nối MongoDB, summary & logs vẫn trả cấu trúc an toàn không crash
        with patch("services.token_usage_service.get_token_usage_collection", return_value=None):
            summary = get_token_usage_summary(days=30)
            self.assertEqual(summary["totals"]["total_tokens"], 0)
            self.assertGreater(len(summary["providers"]), 0)
            logs = get_token_usage_logs(page=1, limit=20)
            self.assertEqual(logs["items"], [])

    def test_security_internal_token_and_key_masking(self):
        # [Normal Values] Token nội bộ hợp lệ được phép đi qua, API key được che giấu an toàn
        with patch.dict(os.environ, {"INTERNAL_SERVICE_TOKEN": "secret-123"}):
            self.assertIsNone(verify_internal_admin_token("secret-123"))
        self.assertEqual(_mask_secret("gsk_1234567890abcdef"), "gsk_****cdef")

        # [Abnormal Values] Thiếu hoặc sai X-Internal-Token bị chặn HTTP 401
        with patch.dict(os.environ, {"INTERNAL_SERVICE_TOKEN": "secret-123"}):
            with self.assertRaises(HTTPException) as ctx_missing:
                verify_internal_admin_token(None)
            self.assertEqual(ctx_missing.exception.status_code, 401)

            with self.assertRaises(HTTPException) as ctx_wrong:
                verify_internal_admin_token("wrong-token")
            self.assertEqual(ctx_wrong.exception.status_code, 401)

        # [Boundary Values] Truy xuất lịch sử ping khi DB trống hoặc limit vượt trần 100
        with patch("services.token_usage_service.get_quota_ping_collection", return_value=None):
            empty_hist = get_quota_ping_history(page=0, limit=500)
            self.assertEqual(empty_hist["page"], 1)
            self.assertEqual(empty_hist["limit"], 100)
            self.assertEqual(empty_hist["items"], [])


if __name__ == "__main__":
    unittest.main()
