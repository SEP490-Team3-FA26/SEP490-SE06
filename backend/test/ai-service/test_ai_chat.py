import os
import sys
import unittest
from unittest.mock import patch, MagicMock, AsyncMock

# Add current directory to path
sys.path.insert(0, os.path.dirname(__file__))

from services.llm_service import (
    get_deepseek_api_key,
    CHATBOT_SYSTEM_PROMPT,
)
from routers.prescription import enrich_drugs_with_inventory, ChatRequest, ChatMessage


class TestAIChatService(unittest.TestCase):
    def test_deepseek_api_key_priority(self):
        """Kiểm tra biến môi trường PHUC_DEEPSEEK_V4_FLASH được ưu tiên hàng đầu"""
        with patch.dict(os.environ, {
            "PHUC_DEEPSEEK_V4_FLASH": "test_phuc_key_123",
            "DEEPSEEK_API_KEY": "fallback_key_456"
        }, clear=True):
            key = get_deepseek_api_key()
            self.assertEqual(key, "test_phuc_key_123")

        with patch.dict(os.environ, {
            "DEEPSEEK_API_KEY": "fallback_key_456"
        }, clear=True):
            key = get_deepseek_api_key()
            self.assertEqual(key, "fallback_key_456")

    def test_chat_request_validation(self):
        """Kiểm tra Pydantic model ChatRequest và ChatMessage"""
        req = ChatRequest(
            message="Tôi bị sốt và đau đầu",
            history=[
                ChatMessage(role="user", content="Chào dược sĩ"),
                ChatMessage(role="assistant", content="Xin chào bạn! Bạn cần tư vấn gì?")
            ],
            age_group="adult",
            gender="male",
            allergies=["aspirin"]
        )
        self.assertEqual(req.message, "Tôi bị sốt và đau đầu")
        self.assertEqual(len(req.history), 2)
        self.assertEqual(req.allergies, ["aspirin"])

    def test_enrich_drugs_structure(self):
        """Kiểm tra hàm enrich_drugs_with_inventory trả về đúng format cho Chatbot"""
        mock_drugs = [
            {
                "name": "Paracetamol 500mg",
                "active_ingredient": "Paracetamol",
                "dosage": "1 viên/lần",
                "usage": "Uống sau ăn"
            }
        ]

        # Test with no mongo (graceful fallback)
        with patch("routers.prescription.get_mongo_collection", return_value=None):
            results = enrich_drugs_with_inventory(mock_drugs)
            self.assertEqual(len(results), 1)
            item = results[0]
            self.assertEqual(item["name"], "Paracetamol 500mg")
            self.assertEqual(item["active_ingredient"], "Paracetamol")
            self.assertIn("in_stock", item)
            self.assertIn("price", item)
            self.assertIn("drug_classification", item)
            self.assertIn("is_supplement", item)

    def test_prompt_has_all_safety_guardrails(self):
        """Kiểm tra System Prompt có đầy đủ quy tắc y tế, multi-turn, vision và JSON schema"""
        self.assertIn("HỒ SƠ DỊ ỨNG", CHATBOT_SYSTEM_PROMPT)
        self.assertIn("CẤM TƯ VẤN Y KHOA", CHATBOT_SYSTEM_PROMPT)
        self.assertIn("DUY TRÌ NGỮ CẢNH HỘI THOẠI ĐA LƯỢT", CHATBOT_SYSTEM_PROMPT)
        self.assertIn("VISION GUARDRAIL", CHATBOT_SYSTEM_PROMPT)
        self.assertIn("recommended_drugs", CHATBOT_SYSTEM_PROMPT)
        self.assertIn("follow_up_question", CHATBOT_SYSTEM_PROMPT)
        self.assertIn("disclaimer", CHATBOT_SYSTEM_PROMPT)

    def test_chat_request_with_vision_base64(self):
        """Kiểm tra ChatRequest chấp nhận ảnh Base64 và cho phép message rỗng khi gửi ảnh"""
        req_with_img = ChatRequest(
            message="",
            image_base64="data:image/jpeg;base64,/9j/4AAQSkZJRg==",
            history=[]
        )
        self.assertEqual(req_with_img.message, "")
        self.assertIsNotNone(req_with_img.image_base64)
        self.assertTrue(req_with_img.image_base64.startswith("data:image/jpeg;base64,"))

    def test_extract_text_from_message_content(self):
        """Kiểm tra helper trích xuất text từ multimodal content phục vụ provider fallback"""
        from services.llm_service import extract_text_from_message_content

        # Case 1: Plain string
        self.assertEqual(extract_text_from_message_content("Hello pharmacist"), "Hello pharmacist")

        # Case 2: Multimodal list of parts
        multimodal_content = [
            {"type": "text", "text": "Thuốc này dùng thế nào?"},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,abc"}}
        ]
        self.assertEqual(extract_text_from_message_content(multimodal_content), "Thuốc này dùng thế nào?")

    def test_extract_vision_keywords_for_rag(self):
        """Kiểm tra trích xuất từ khóa tìm kiếm RAG từ ảnh toa thuốc/vỉ thuốc"""
        import asyncio
        from services.llm_service import extract_vision_keywords_for_rag

        mock_vision_json = '{"keywords": "Panadol Extra Paracetamol 500mg Cafein", "visual_summary": "Hộp thuốc Panadol Extra đỏ"}'
        with patch.dict(os.environ, {"DEEPSEEK_API_KEY": "test_mock_key"}):
            with patch("services.llm_service.call_deepseek_json", new_callable=AsyncMock) as mock_call:
                mock_call.return_value = mock_vision_json
                keywords = asyncio.run(extract_vision_keywords_for_rag(
                    image_base64="data:image/jpeg;base64,mock",
                    user_message="Thuốc này liều dùng sao bác sĩ"
                ))
                self.assertEqual(keywords, "Panadol Extra Paracetamol 500mg Cafein | Hộp thuốc Panadol Extra đỏ")

    def test_generate_chat_consultation_parsing(self):
        """Kiểm tra hàm generate_chat_consultation parse đúng JSON từ DeepSeek"""
        import asyncio
        from services.llm_service import generate_chat_consultation

        mock_llm_json = """{
            "message": "Chào bạn, bạn nên nghỉ ngơi và uống nhiều nước ấm.",
            "recommended_drugs": [
                {
                    "name": "Paracetamol 500mg",
                    "active_ingredient": "Paracetamol",
                    "dosage": "1 viên mỗi 6 giờ",
                    "usage": "Uống sau ăn"
                }
            ],
            "warnings": "Không dùng quá 4g paracetamol mỗi ngày.",
            "follow_up_question": "Bạn có sốt cao trên 38.5 độ không?",
            "disclaimer": "Tư vấn mang tính tham khảo."
        }"""

        with patch("services.llm_service.call_deepseek_json", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = mock_llm_json
            result = asyncio.run(generate_chat_consultation(
                message="Tôi bị đau đầu nhẹ",
                history=[{"role": "user", "content": "Chào dược sĩ"}],
                context="**Paracetamol 500mg** (Hộp 10 vỉ x 10 viên)",
                age_group="adult",
                gender="female",
                allergies=[],
                image_base64="data:image/jpeg;base64,mock",
                vision_context="Panadol Extra"
            ))
            self.assertEqual(result["message"], "Chào bạn, bạn nên nghỉ ngơi và uống nhiều nước ấm.")
            self.assertEqual(len(result["recommended_drugs"]), 1)
            self.assertEqual(result["recommended_drugs"][0]["name"], "Paracetamol 500mg")
            self.assertEqual(result["follow_up_question"], "Bạn có sốt cao trên 38.5 độ không?")

    def test_generate_chat_consultation_invalid_json_fallback(self):
        """Kiểm tra khả năng chịu lỗi (graceful fallback) khi LLM không trả JSON chuẩn"""
        import asyncio
        from services.llm_service import generate_chat_consultation

        raw_text = "Bạn nên uống nước gừng ấm và nghỉ ngơi nhé."
        with patch("services.llm_service.call_deepseek_json", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = raw_text
            result = asyncio.run(generate_chat_consultation(
                message="Tôi bị lạnh bụng",
                history=[],
                context="",
            ))
            self.assertEqual(result["message"], raw_text)
            self.assertEqual(result["recommended_drugs"], [])
            self.assertIn("disclaimer", result)

    def test_enforce_chat_policy_guardrails_normal_values(self):
        """[Normal Values] Kiểm tra chốt chặn nghiệp vụ cho phép lên đơn PayOS với thuốc OTC/đơn cũ hợp lệ"""
        from services.llm_service import enforce_chat_policy_guardrails

        otc_drugs = [
            {
                "medicine_id": "660000000000000000000001",
                "name": "Glucosamin 700mg",
                "price": 320000,
                "unit": "Hộp",
                "is_prescription": False,
            }
        ]
        checkout_in = {
            "type": "CREATE_PAYOS_QR",
            "items": [{"name": "Glucosamin 700mg", "quantity": 2}],
        }
        drugs_out, checkout_out, msg_out = enforce_chat_policy_guardrails(
            intent_type="REORDER_CONFIRM",
            reply_text="Vâng, đơn hàng 2 hộp Glucosamin 700mg của anh đây ạ.",
            filtered_drugs=otc_drugs,
            raw_checkout_action=checkout_in,
        )
        self.assertEqual(len(drugs_out), 1)
        self.assertIsNotNone(checkout_out)
        self.assertEqual(checkout_out["type"], "CREATE_PAYOS_QR")
        self.assertEqual(checkout_out["items"][0]["quantity"], 2)
        self.assertEqual(checkout_out["items"][0]["medicineId"], "660000000000000000000001")
        self.assertIn("Glucosamin 700mg", msg_out)

    def test_enforce_chat_policy_guardrails_boundary_values(self):
        """[Boundary Values] Kiểm tra chặn cứng triệu chứng, chặn thuốc Rx và giới hạn số lượng tối thiểu 1"""
        from services.llm_service import enforce_chat_policy_guardrails

        # Trường hợp 1: Báo triệu chứng hoặc hỏi y khoa/bệnh lý -> phải xóa sạch thuốc, checkout và ép câu từ chối cứng
        drugs_sym, checkout_sym, msg_sym = enforce_chat_policy_guardrails(
            intent_type="SYMPTOM_REPORT",
            reply_text="Mời anh ra quầy gặp dược sĩ.",
            filtered_drugs=[{"medicine_id": "1", "name": "Paracetamol", "is_prescription": False}],
            raw_checkout_action={"type": "CREATE_PAYOS_QR", "items": [{"name": "Paracetamol", "quantity": 1}]},
        )
        self.assertEqual(drugs_sym, [])
        self.assertIsNone(checkout_sym)
        self.assertIn("không tư vấn", msg_sym)

        drugs_med, checkout_med, msg_med = enforce_chat_policy_guardrails(
            intent_type="MEDICAL_ADVICE",
            reply_text="Bệnh tiểu đường nên kiêng đường...",
            filtered_drugs=[{"medicine_id": "1", "name": "Vitamin", "is_prescription": False}],
            raw_checkout_action=None,
        )
        self.assertEqual(drugs_med, [])
        self.assertIsNone(checkout_med)
        self.assertIn("đi ra ngoài khám sức khỏe", msg_med)

        # Trường hợp 2: Thuốc kê đơn (Rx) lọt vào OTC_BUY -> phải chặn sạch và mời ra quầy
        drugs_rx, checkout_rx, msg_rx = enforce_chat_policy_guardrails(
            intent_type="OTC_BUY",
            reply_text="Gợi ý thuốc",
            filtered_drugs=[{"medicine_id": "2", "name": "Amoxicillin 500mg", "is_prescription": True}],
            raw_checkout_action=None,
        )
        self.assertEqual(drugs_rx, [])
        self.assertIsNone(checkout_rx)
        self.assertIn("kê đơn", msg_rx)

        # Trường hợp 3: Số lượng biên 0 -> ép tối thiểu thành 1
        _, checkout_qty, _ = enforce_chat_policy_guardrails(
            intent_type="REORDER_CONFIRM",
            reply_text="Xác nhận đơn",
            filtered_drugs=[{"medicine_id": "3", "name": "Vitamin C", "price": 50000, "is_prescription": False}],
            raw_checkout_action={"type": "CREATE_PAYOS_QR", "items": [{"name": "Vitamin C", "quantity": 0}]},
        )
        self.assertIsNotNone(checkout_qty)
        self.assertEqual(checkout_qty["items"][0]["quantity"], 1)

    def test_enforce_chat_policy_guardrails_abnormal_values(self):
        """[Abnormal Values] Kiểm tra dữ liệu dị thường: thuốc không khớp DB hoặc intent RX_REQUEST"""
        from services.llm_service import enforce_chat_policy_guardrails

        drugs_out, checkout_out, _ = enforce_chat_policy_guardrails(
            intent_type="REORDER_CONFIRM",
            reply_text="Xác nhận",
            filtered_drugs=[],
            raw_checkout_action={"type": "CREATE_PAYOS_QR", "items": [{"name": "Thuốc Ảo Không Tồn Tại", "quantity": 2}]},
        )
        self.assertEqual(drugs_out, [])
        self.assertIsNone(checkout_out)

    def test_recent_orders_lookup_all_value_groups(self):
        """Kiểm tra [Normal], [Boundary], [Abnormal] cho tra cứu lịch sử đơn hàng"""
        from services.db_service import get_user_recent_orders, format_recent_orders_context

        # [Abnormal Values]: user_id rỗng hoặc DB lỗi -> trả về []
        self.assertEqual(get_user_recent_orders(""), [])
        with patch("services.db_service.get_orders_collection", return_value=None):
            self.assertEqual(get_user_recent_orders("user-123"), [])

        # [Normal Values]: Mock cursor MongoDB trả đơn hàng Glucosamin 700mg
        mock_cursor = MagicMock()
        mock_cursor.sort.return_value = mock_cursor
        mock_cursor.limit.return_value = [
            {
                "orderCode": 998877,
                "createdAt": "2026-12-08T10:00:00Z",
                "paymentStatus": "PAID",
                "totalAmount": 640000,
                "items": [
                    {"medicineId": "med-1", "name": "Glucosamin 700mg", "quantity": 2, "price": 320000, "unit": "Hộp"}
                ],
            }
        ]
        mock_col = MagicMock()
        mock_col.find.return_value = mock_cursor

        with patch("services.db_service.get_orders_collection", return_value=mock_col):
            # [Boundary Values]: limit=999 bị giới hạn tối đa 20
            orders = get_user_recent_orders("user-123", limit=999)
            mock_cursor.limit.assert_called_with(20)
            self.assertEqual(len(orders), 1)
            self.assertEqual(orders[0]["items"][0]["name"], "Glucosamin 700mg")
            ctx = format_recent_orders_context(orders)
            self.assertIn("Glucosamin 700mg", ctx)
            self.assertIn("2 Hộp", ctx)

    def test_enrich_drugs_prefers_verified_medicine_knowledge(self):
        """[Normal Values] Kiểm tra enrich_drugs_with_inventory ưu tiên lấy Liều dùng/Cách dùng từ kho tri thức thuốc"""
        mock_col = MagicMock()
        mock_col.find_one.return_value = {
            "_id": "660000000000000000000099",
            "name": "Glucosamin 700mg",
            "active_ingredient": "Glucosamine",
            "stock": 50,
            "unit": "Hộp",
            "thong_tin_chi_tiet": {
                "Giá bán": "320000",
                "Liều dùng": "Uống 1 viên/lần, ngày 2 lần",
                "Cách dùng": "Uống nguyên viên với nước lọc sau bữa ăn",
            },
        }
        with patch("routers.prescription.get_mongo_collection", return_value=mock_col):
            results = enrich_drugs_with_inventory([{"name": "Glucosamin 700mg", "dosage": "", "usage": ""}])
            self.assertEqual(len(results), 1)
            self.assertEqual(results[0]["dosage"], "Uống 1 viên/lần, ngày 2 lần")
            self.assertEqual(results[0]["usage"], "Uống nguyên viên với nước lọc sau bữa ăn")

    def test_chat_request_session_and_image_url_fields(self):
        """Kiểm tra ChatRequest chấp nhận user_id, session_id, image_url"""
        req = ChatRequest(
            message="Kiểm tra thuốc",
            user_id="user_123",
            session_id="session_456",
            image_url="https://res.cloudinary.com/demo/image/upload/sample.jpg",
        )
        self.assertEqual(req.user_id, "user_123")
        self.assertEqual(req.session_id, "session_456")
        self.assertEqual(req.image_url, "https://res.cloudinary.com/demo/image/upload/sample.jpg")

    def test_generate_chat_consultation_includes_summary(self):
        """Kiểm tra conversation_summary được đưa vào system prompt"""
        import asyncio
        from services.llm_service import generate_chat_consultation

        with patch("services.llm_service.call_deepseek_json", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = '{"message": "OK", "recommended_drugs": []}'
            asyncio.run(generate_chat_consultation(
                message="Uống lúc nào?",
                history=[],
                context="",
                conversation_summary="Khách bị đau đầu, đã đề xuất Paracetamol 500mg.",
            ))
            sent_messages = mock_call.call_args[0][0]
            self.assertIn("Khách bị đau đầu, đã đề xuất Paracetamol 500mg.", sent_messages[0]["content"])

    def test_summarize_chat_history_success_and_fallback(self):
        """Kiểm tra summarize_chat_history parse JSON thành công và fallback khi lỗi"""
        import asyncio
        from services.llm_service import summarize_chat_history

        with patch("services.llm_service.call_deepseek_json", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = '{"summary": "Khách ho khan 3 ngày, đã tư vấn siro ho."}'
            res = asyncio.run(summarize_chat_history(
                previous_summary="",
                messages_to_summarize=[{"role": "user", "content": "Tôi bị ho khan 3 ngày"}],
            ))
            self.assertEqual(res, "Khách ho khan 3 ngày, đã tư vấn siro ho.")

            mock_call.side_effect = Exception("API error")
            res_fallback = asyncio.run(summarize_chat_history(
                previous_summary="Tóm tắt cũ",
                messages_to_summarize=[{"role": "user", "content": "Thêm triệu chứng"}],
            ))
            self.assertEqual(res_fallback, "Tóm tắt cũ")


if __name__ == "__main__":
    unittest.main()


