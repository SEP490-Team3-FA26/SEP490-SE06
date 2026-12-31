"""Các client gọi LLM API (DeepSeek, Groq, Gemini, OpenRouter) và ghi nhận token usage."""

import json
import os
import re

import httpx
from groq import AsyncGroq

from services.token_usage_service import record_token_usage


def _parse_int_header(headers, key: str) -> int | None:
    """Đọc giá trị số nguyên an toàn từ HTTP response headers."""
    val = headers.get(key) if headers else None
    if val is None:
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def get_groq_client() -> AsyncGroq:
    """Khởi tạo client Groq bất đồng bộ từ biến môi trường."""
    key = os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY")
    if not key:
        raise RuntimeError("GROQ_API_KEY is not configured")
    return AsyncGroq(api_key=key)


def get_deepseek_api_key() -> str | None:
    """Lấy DeepSeek API key theo thứ tự ưu tiên biến môi trường."""
    return (
        os.getenv("PHUC_DEEPSEEK_V4_FLASH")
        or os.getenv("DEEPSEEK_API_KEY")
        or os.getenv("DEEPSEEK")
    )


def extract_text_from_message_content(content) -> str:
    """Trích xuất text an toàn từ content dạng string hoặc mảng multimodal blocks."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        text_parts = []
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                text_parts.append(part.get("text", ""))
            elif isinstance(part, str):
                text_parts.append(part)
        return " ".join(text_parts).strip()
    return str(content or "")


async def call_deepseek_json(messages: list[dict], temperature: float = 0.2) -> str:
    """
    Chuyên biệt cho Chatbot AI Trợ lý Dược sĩ Bồ Câu:
    CHỈ sử dụng DeepSeek API (deepseek-flash, deepseek-chat), hỗ trợ cả text và multimodal vision.
    Không đụng chạm hay ảnh hưởng đến các chức năng AI khác.
    """
    deepseek_key = get_deepseek_api_key()
    if not deepseek_key:
        raise RuntimeError("DeepSeek API Key (PHUC_DEEPSEEK_V4_FLASH hoặc DEEPSEEK_API_KEY) chưa được cấu hình.")

    preferred_model = os.getenv("DEEPSEEK_MODEL") or "deepseek-flash"
    models_to_try = [preferred_model]
    if preferred_model != "deepseek-chat":
        models_to_try.append("deepseek-chat")

    errors = []
    for model in models_to_try:
        try:
            print(f"[AI Chatbot] Goi DeepSeek API (model: {model})...", flush=True)
            async with httpx.AsyncClient(timeout=35.0) as client:
                res = await client.post(
                    "https://api.deepseek.com/chat/completions",
                    headers={
                        "Authorization": f"Bearer {deepseek_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model,
                        "messages": messages,
                        "temperature": temperature,
                        "response_format": {"type": "json_object"},
                    },
                )
                if res.status_code == 200:
                    data = res.json()
                    content = data["choices"][0]["message"]["content"]
                    usage = data.get("usage") or {}
                    record_token_usage(
                        provider="deepseek",
                        model=model,
                        prompt_tokens=usage.get("prompt_tokens", 0),
                        completion_tokens=usage.get("completion_tokens", 0),
                        total_tokens=usage.get("total_tokens"),
                        operation="llm_chat",
                        rate_limit_limit_tokens=_parse_int_header(res.headers, "x-ratelimit-limit-tokens"),
                        rate_limit_remaining_tokens=_parse_int_header(res.headers, "x-ratelimit-remaining-tokens"),
                        rate_limit_reset=res.headers.get("x-ratelimit-reset-tokens"),
                    )
                    print(f"[AI Chatbot] DeepSeek API ({model}) phan hoi thanh cong!", flush=True)
                    return content
                record_token_usage(
                    provider="deepseek",
                    model=model,
                    operation="llm_chat",
                    status="error",
                    error_code=res.status_code,
                    error_type=f"HTTP {res.status_code}",
                )
                errors.append(f"DeepSeek ({model}) HTTP {res.status_code}: {res.text}")
        except Exception as exc:
            errors.append(f"DeepSeek ({model}) exception: {exc}")

    raise RuntimeError(f"Chatbot DeepSeek API thất bại: {'; '.join(errors)}")


async def call_deepseek_v4_flash(messages: list[dict], response_format: dict | None = None) -> str:
    """Wrapper gọi DeepSeek JSON với temperature thấp (0.1)."""
    return await call_deepseek_json(messages, temperature=0.1)


async def call_llm_json(messages: list[dict], temperature: float = 0.1) -> str:
    """
    Hàm gọi LLM cho các chức năng AI khác của hệ thống (STT, Kê đơn, Tương tác thuốc, RAG, Dự báo):
    Chỉ dùng Groq API, Google Gemini và OpenRouter theo đúng thiết kế của người khác.
    TUYỆT ĐỐI KHÔNG dùng DeepSeek để tránh làm ảnh hưởng/làm hỏng code của người khác.
    """
    errors = []

    # 1. Ưu tiên Groq API (chuẩn hóa text thuần túy)
    groq_key = os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY")
    if groq_key:
        groq_models = [
            "qwen/qwen3.8-27b",
            "openai/gpt-oss-120b",
            "openai/gpt-oss-20b",
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
        ]
        groq_messages = [
            {"role": m.get("role", "user"), "content": extract_text_from_message_content(m.get("content", ""))}
            for m in messages
        ]
        for model in groq_models:
            try:
                print(f"[AI Service] Thu Groq API (model: {model})...", flush=True)
                groq_client = get_groq_client()
                raw_resp = await groq_client.chat.completions.with_raw_response.create(
                    model=model,
                    messages=groq_messages,
                    temperature=temperature,
                    response_format={"type": "json_object"},
                )
                # Phải await coroutine AsyncAPIResponse.parse() để tránh lỗi fail toàn bộ 5 model Groq
                response = await raw_resp.parse()
                content = response.choices[0].message.content
                if content:
                    usage = getattr(response, "usage", None)
                    record_token_usage(
                        provider="groq",
                        model=model,
                        prompt_tokens=getattr(usage, "prompt_tokens", 0) if usage else 0,
                        completion_tokens=getattr(usage, "completion_tokens", 0) if usage else 0,
                        total_tokens=getattr(usage, "total_tokens", None) if usage else None,
                        operation="llm_json",
                        rate_limit_limit_tokens=_parse_int_header(raw_resp.headers, "x-ratelimit-limit-tokens"),
                        rate_limit_remaining_tokens=_parse_int_header(raw_resp.headers, "x-ratelimit-remaining-tokens"),
                        rate_limit_reset=raw_resp.headers.get("x-ratelimit-reset-tokens"),
                    )
                    print(f"[AI Service] Groq ({model}) phan hoi thanh cong!", flush=True)
                    return content
            except Exception as exc:
                errors.append(f"Groq ({model}) exception: {exc}")

    # 2. Fallback sang Google Gemini (Ưu tiên gemini-3-flash-preview đang hoạt động ổn định)
    google_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if google_key and len(google_key) > 10:
        models_gemini = ["gemini-3-flash-preview", "gemini-3.1-flash-lite-preview", "gemini-flash-latest"]
        for g_model in models_gemini:
            try:
                print(f"[AI Service] Goi Google Gemini API (model: {g_model})...", flush=True)
                sys_text = ""
                contents = []
                for m in messages:
                    role = m.get("role")
                    text = extract_text_from_message_content(m.get("content", ""))
                    if role == "system":
                        sys_text = (sys_text + "\n" + text).strip()
                    elif role == "user":
                        contents.append({"role": "user", "parts": [{"text": text}]})
                    elif role == "assistant":
                        contents.append({"role": "model", "parts": [{"text": text}]})

                if not contents:
                    contents.append({"role": "user", "parts": [{"text": "Phan tich va tra ve ket qua JSON"}]})

                payload = {
                    "contents": contents,
                    "generationConfig": {
                        "response_mime_type": "application/json",
                        "temperature": temperature,
                    },
                }
                if sys_text:
                    payload["system_instruction"] = {"parts": [{"text": sys_text}]}

                url = f"https://generativelanguage.googleapis.com/v1beta/models/{g_model}:generateContent?key={google_key}"
                async with httpx.AsyncClient(timeout=25.0) as client:
                    res = await client.post(url, json=payload, headers={"Content-Type": "application/json"})
                    if res.status_code == 200:
                        res_json = res.json()
                        candidates = res_json.get("candidates", [])
                        if candidates:
                            content = candidates[0].get("content", {}).get("parts", [{}])[0].get("text", "")
                            clean_msg = content.strip()
                            if clean_msg.startswith("```"):
                                clean_msg = re.sub(r"^```[a-zA-Z]*\n?", "", clean_msg)
                                clean_msg = re.sub(r"\n?```$", "", clean_msg).strip()
                            if clean_msg:
                                meta = res_json.get("usageMetadata") or {}
                                record_token_usage(
                                    provider="gemini",
                                    model=g_model,
                                    prompt_tokens=meta.get("promptTokenCount", 0),
                                    completion_tokens=meta.get("candidatesTokenCount", 0),
                                    total_tokens=meta.get("totalTokenCount"),
                                    operation="llm_json",
                                )
                                print(f"[AI Service] Google Gemini ({g_model}) phan hoi thanh cong!", flush=True)
                                return clean_msg
                    else:
                        record_token_usage(
                            provider="gemini",
                            model=g_model,
                            operation="llm_json",
                            status="error",
                            error_code=res.status_code,
                            error_type=f"HTTP {res.status_code}",
                        )
                        print(f"[AI Service] Gemini {g_model} bao loi ({res.status_code}): {res.text[:300]}", flush=True)
                        errors.append(f"Gemini {g_model} HTTP {res.status_code}: {res.text[:200]}")
            except Exception as exc:
                print(f"[AI Service] Gemini {g_model} ngoai le: {exc}", flush=True)
                errors.append(f"Gemini {g_model} exception: {exc}")

    # 3. Fallback sang Groq API (chuẩn hóa text thuần túy)
    groq_key = os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY")
    if groq_key:
        groq_models = [
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
            "qwen/qwen3.8-27b",
            "openai/gpt-oss-120b",
            "openai/gpt-oss-20b",
        ]
        groq_messages = [
            {"role": m.get("role", "user"), "content": extract_text_from_message_content(m.get("content", ""))}
            for m in messages
        ]
        for model in groq_models:
            try:
                print(f"[AI Service] Thu Groq API (model: {model})...", flush=True)
                groq_client = get_groq_client()
                raw_resp = await groq_client.chat.completions.with_raw_response.create(
                    model=model,
                    messages=groq_messages,
                    temperature=temperature,
                    response_format={"type": "json_object"},
                )
                # Phải await coroutine AsyncAPIResponse.parse() để tránh lỗi fail toàn bộ 5 model Groq
                response = await raw_resp.parse()
                content = response.choices[0].message.content
                if content:
                    usage = getattr(response, "usage", None)
                    record_token_usage(
                        provider="groq",
                        model=model,
                        prompt_tokens=getattr(usage, "prompt_tokens", 0) if usage else 0,
                        completion_tokens=getattr(usage, "completion_tokens", 0) if usage else 0,
                        total_tokens=getattr(usage, "total_tokens", None) if usage else None,
                        operation="llm_json",
                        rate_limit_limit_tokens=_parse_int_header(raw_resp.headers, "x-ratelimit-limit-tokens"),
                        rate_limit_remaining_tokens=_parse_int_header(raw_resp.headers, "x-ratelimit-remaining-tokens"),
                        rate_limit_reset=raw_resp.headers.get("x-ratelimit-reset-tokens"),
                    )
                    print(f"[AI Service] Groq ({model}) phan hoi thanh cong!", flush=True)
                    return content
            except Exception as exc:
                errors.append(f"Groq ({model}) exception: {exc}")

    # 4. Fallback sang OpenRouter API
    openrouter_key = os.getenv("OPEN_ROUTER_API") or os.getenv("OPENROUTER_API_KEY")
    if openrouter_key:
        try:
            print("[AI Service] Thu OpenRouter API...", flush=True)
            async with httpx.AsyncClient(timeout=30.0) as client:
                res = await client.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {openrouter_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": "deepseek/deepseek-chat",
                        "messages": messages,
                        "temperature": temperature,
                        "response_format": {"type": "json_object"},
                    },
                )
                if res.status_code == 200:
                    data = res.json()
                    content = data["choices"][0]["message"]["content"]
                    usage = data.get("usage") or {}
                    record_token_usage(
                        provider="openrouter",
                        model="deepseek/deepseek-chat",
                        prompt_tokens=usage.get("prompt_tokens", 0),
                        completion_tokens=usage.get("completion_tokens", 0),
                        total_tokens=usage.get("total_tokens"),
                        operation="llm_json",
                    )
                    print("[AI Service] OpenRouter phan hoi thanh cong!", flush=True)
                    return content
                errors.append(f"OpenRouter HTTP {res.status_code}: {res.text}")
        except Exception as exc:
            errors.append(f"OpenRouter exception: {exc}")

    raise RuntimeError(f"Tat ca cac dich vu LLM deu that bai: {'; '.join(errors)}")


async def extract_vision_keywords_for_rag(image_base64: str, user_message: str = "") -> str:
    """
    Sử dụng DeepSeek Flash Vision để đọc ảnh (hộp thuốc, vỉ thuốc, đơn thuốc, triệu chứng)
    và trích xuất ra tên thuốc, hoạt chất, hàm lượng hoặc triệu chứng để đưa vào bộ tìm kiếm RAG.
    Chuyên biệt cho Chatbot AI.
    """
    deepseek_key = get_deepseek_api_key()
    if not deepseek_key or not image_base64:
        return ""

    image_url = image_base64 if image_base64.startswith("data:image") else f"data:image/jpeg;base64,{image_base64}"
    vision_prompt = (
        "Bạn là trợ lý dược sĩ. Hãy quan sát bức ảnh này và trích xuất ngắn gọn: "
        "1. Tên các loại thuốc / biệt dược (nếu là ảnh thuốc hoặc đơn thuốc). "
        "2. Hoạt chất và hàm lượng (ví dụ: Paracetamol 500mg, Amoxicillin 500mg). "
        "3. Mô tả triệu chứng nhìn thấy (nếu là ảnh da liễu/triệu chứng). "
        f"Câu hỏi kèm theo của khách: '{user_message}'. "
        "Trả về kết quả dưới dạng JSON: {\"keywords\": \"tên thuốc, hoạt chất, triệu chứng\", \"visual_summary\": \"mô tả ngắn gọn nội dung ảnh\"}"
    )

    messages = [
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": image_url, "detail": "high"}},
                {"type": "text", "text": vision_prompt},
            ],
        }
    ]

    try:
        content = await call_deepseek_json(messages, temperature=0.1)
        data = json.loads(content)
        keywords = data.get("keywords", "").strip()
        summary = data.get("visual_summary", "").strip()
        return f"{keywords} | {summary}".strip(" |")
    except Exception as exc:
        print(f"[AI Chatbot] Lỗi trích xuất từ khóa từ ảnh qua DeepSeek: {exc}", flush=True)
        return ""
