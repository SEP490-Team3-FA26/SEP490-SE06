import asyncio
import base64
import hashlib
import hmac
import json
import os
import sys
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException

# Đảm bảo import được routers/ và services/ của ai-service
sys.path.insert(0, os.path.dirname(__file__))

from routers.prescription import _verify_hs256_jwt, verify_internal_token
from routers.forecast import verify_internal_forecast_token
from services.llm_service import call_llm_json


def _make_hs256_jwt(payload: dict, secret: str, alg: str = "HS256") -> str:
    """Tạo JWT HS256 phục vụ kiểm thử nội bộ."""
    def b64url(raw: bytes) -> str:
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")

    header_b64 = b64url(json.dumps({"alg": alg, "typ": "JWT"}).encode("utf-8"))
    payload_b64 = b64url(json.dumps(payload).encode("utf-8"))
    sig = hmac.new(
        secret.encode("utf-8"),
        f"{header_b64}.{payload_b64}".encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{header_b64}.{payload_b64}.{b64url(sig)}"


class TestVerifyInternalToken(unittest.TestCase):
    """Kiểm thử xác thực token nội bộ và JWT HS256 (3 nhóm giá trị chuẩn)."""

    def test_normal_values(self):
        """[Normal Values]: X-Internal-Token hợp lệ và JWT HS256 còn hạn."""
        secret = "unit-test-secret-key"
        valid_jwt = _make_hs256_jwt({"sub": "u1", "exp": int(time.time()) + 300}, secret)

        with patch.dict(os.environ, {"INTERNAL_SERVICE_TOKEN": secret, "JWT_SECRET": secret}, clear=False):
            self.assertTrue(asyncio.run(verify_internal_token(x_internal_token=secret, authorization=None)))
            self.assertTrue(asyncio.run(verify_internal_token(x_internal_token=None, authorization=f"Bearer {valid_jwt}")))
            self.assertTrue(_verify_hs256_jwt(valid_jwt, secret))

    def test_boundary_values(self):
        """[Boundary Values]: JWT không có trường exp và JWT vừa hết hạn."""
        secret = "unit-test-secret-key"
        jwt_no_exp = _make_hs256_jwt({"sub": "service"}, secret)
        jwt_just_expired = _make_hs256_jwt({"sub": "u1", "exp": int(time.time())}, secret)

        self.assertTrue(_verify_hs256_jwt(jwt_no_exp, secret))
        self.assertFalse(_verify_hs256_jwt(jwt_just_expired, secret))

    def test_abnormal_values(self):
        """[Abnormal Values]: Header rỗng, JWT giả mạo, sai thuật toán hoặc sai chữ ký."""
        secret = "unit-test-secret-key"
        wrong_sig_jwt = _make_hs256_jwt({"sub": "u1", "exp": int(time.time()) + 300}, "other-secret")
        wrong_alg_jwt = _make_hs256_jwt({"sub": "u1", "exp": int(time.time()) + 300}, secret, alg="none")

        with patch.dict(os.environ, {"INTERNAL_SERVICE_TOKEN": secret, "JWT_SECRET": secret}, clear=False):
            for bad_token, bad_auth in [
                (None, None),
                ("wrong-internal-token", None),
                (None, "Bearer arbitrary-fake-token"),
                (None, f"Bearer {wrong_sig_jwt}"),
                (None, f"Bearer {wrong_alg_jwt}"),
                (None, "Bearer "),
            ]:
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(verify_internal_token(x_internal_token=bad_token, authorization=bad_auth))
                self.assertEqual(ctx.exception.status_code, 401)

    def test_forecast_internal_token_guard(self):
        """[Normal/Abnormal Values]: forecast router chấp nhận token đúng, chặn 401 token thiếu/sai."""
        with patch.dict(os.environ, {"INTERNAL_SERVICE_TOKEN": "forecast-secret"}, clear=False):
            self.assertIsNone(verify_internal_forecast_token(x_internal_token="forecast-secret"))
            for bad in [None, "", "wrong-token"]:
                with self.assertRaises(HTTPException) as ctx:
                    verify_internal_forecast_token(x_internal_token=bad)
                self.assertEqual(ctx.exception.status_code, 401)


class TestCallLlmJsonDeduplication(unittest.TestCase):
    """Kiểm thử call_llm_json chỉ gọi vòng Groq một lần (không lặp khối dự phòng)."""

    def test_normal_values(self):
        """[Normal Values]: Groq trả về JSON hợp lệ ngay ở lần gọi đầu."""
        fake_resp = SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content='{"ok": true}'))]
        )
        fake_client = MagicMock()
        fake_client.chat.completions.create = AsyncMock(return_value=fake_resp)

        with patch.dict(os.environ, {"GROQ_API_KEY": "gsk-test"}, clear=True), \
             patch("services.llm_service.get_groq_client", return_value=fake_client):
            result = asyncio.run(call_llm_json([{"role": "user", "content": "hi"}]))

        self.assertEqual(result, '{"ok": true}')
        self.assertEqual(fake_client.chat.completions.create.await_count, 1)

    def test_boundary_values(self):
        """[Boundary Values]: Groq lỗi toàn bộ 5 model -> gọi đúng 5 lần (không bị lặp thành 10 lần)."""
        fake_client = MagicMock()
        fake_client.chat.completions.create = AsyncMock(side_effect=RuntimeError("rate limit"))

        with patch.dict(os.environ, {"GROQ_API_KEY": "gsk-test"}, clear=True), \
             patch("services.llm_service.get_groq_client", return_value=fake_client):
            with self.assertRaises(RuntimeError):
                asyncio.run(call_llm_json([{"role": "user", "content": "hi"}]))

        self.assertEqual(fake_client.chat.completions.create.await_count, 5)

    def test_abnormal_values(self):
        """[Abnormal Values]: Không có bất kỳ API key nào -> ném RuntimeError rõ ràng."""
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(RuntimeError) as ctx:
                asyncio.run(call_llm_json([{"role": "user", "content": "hi"}]))
        self.assertIn("Tat ca cac dich vu LLM deu that bai", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
