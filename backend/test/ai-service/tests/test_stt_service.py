"""
Bộ unit test cho dịch vụ chuyển giọng nói thành văn bản (STT Service).
Phân chia đủ 3 nhóm giá trị chuẩn: [Normal Values], [Boundary Values], [Abnormal Values].
"""

import io
import os
import sys
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

AI_SERVICE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

from fastapi import UploadFile
from services.llm_service import check_safety_guardrails
from services.stt_service import post_process_stt_text, transcribe_audio


class TestSttService(unittest.IsolatedAsyncioTestCase):
    """Kiểm thử 3 nhóm giá trị cho tiền xử lý, hậu xử lý và luồng transcribe_audio."""

    # ==========================================
    # [Normal Values] - Luồng nghiệp vụ chuẩn
    # ==========================================
    async def test_normal_stt_output_and_transcribe_success(self):
        # [Normal Values] Câu triệu chứng tiếng Việt chuẩn được giữ nguyên ý nghĩa
        self.assertEqual(
            post_process_stt_text("  Tôi bị sốt nhẹ   và đau đầu từ sáng nay  "),
            "Tôi bị sốt nhẹ và đau đầu từ sáng nay",
        )

        # [Normal Values] Mock phản hồi 200 từ Groq Whisper cho file audio hợp lệ (>= 500 bytes)
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"text": "Tôi bị ho đờm và sốt nhẹ"}

        mock_client = AsyncMock()
        mock_client.post.return_value = mock_resp
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None

        audio = UploadFile(filename="voice.webm", file=io.BytesIO(b"x" * 1024))
        with patch.dict(os.environ, {"GROQ_API_KEY": "test-key"}, clear=False):
            with patch("services.stt_service.httpx.AsyncClient", return_value=mock_client):
                result = await transcribe_audio(audio)

        self.assertEqual(result, "Tôi bị ho đờm và sốt nhẹ")

    # ==========================================
    # [Boundary Values] - Lỗi đồng âm & phiên âm
    # ==========================================
    async def test_boundary_symptom_typo_and_phonetic_fixes(self):
        # [Boundary Values] Sửa các lỗi đồng âm triệu chứng hay gặp từ Whisper tiếng Việt
        self.assertEqual(post_process_stt_text("Ho đồm"), "ho đờm")
        self.assertEqual(post_process_stt_text("Tiêu trải"), "tiêu chảy")
        self.assertEqual(post_process_stt_text("Bị sổ mủi và đau nữa đầu"), "Bị sổ mũi và đau nửa đầu")

        # [Boundary Values] Kết hợp sửa phiên âm tên thuốc tiếng Anh-Việt
        self.assertEqual(
            post_process_stt_text("cho mua pa ra xê ta môn với xì méc ta"),
            "cho mua paracetamol với smecta",
        )

        # [Boundary Values] Guardrail bắt được câu thử mic khi STT đổi chữ thành số 1234
        mic_check = check_safety_guardrails("Alo Alo 1234 nghe rõ không ạ?")
        self.assertIsNotNone(mic_check)
        self.assertTrue(mic_check["blocked"])
        self.assertEqual(mic_check["reason"], "EMPTY_OR_NOISE")

    # ==========================================
    # [Abnormal Values] - File rỗng, tạp âm, ảo giác
    # ==========================================
    async def test_abnormal_empty_audio_and_whisper_hallucination(self):
        # [Abnormal Values] File audio quá nhỏ (< 500 bytes) trả về chuỗi rỗng ngay, không gọi API
        tiny_audio = UploadFile(filename="empty.wav", file=io.BytesIO(b"\x00" * 128))
        with patch("services.stt_service.httpx.AsyncClient") as mock_http:
            res_tiny = await transcribe_audio(tiny_audio)
            mock_http.assert_not_called()
        self.assertEqual(res_tiny, "")

        # [Abnormal Values] Lọc chuỗi chỉ có dấu câu và các cụm hallucination khi gặp khoảng lặng
        self.assertEqual(post_process_stt_text(""), "")
        self.assertEqual(post_process_stt_text("..."), "")
        self.assertEqual(post_process_stt_text("Dấu chấm"), "")
        self.assertEqual(post_process_stt_text("Cảm ơn các bạn đã xem."), "")


if __name__ == "__main__":
    unittest.main()
