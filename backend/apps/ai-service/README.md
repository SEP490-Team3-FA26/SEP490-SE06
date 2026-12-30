backend/apps/ai-service/
├── app/
│   ├── main.py                      # Khởi tạo FastAPI, mount routers, healthcheck
│   ├── core/                        # Cấu hình & hạ tầng dùng chung
│   │   ├── config.py                # Đọc env (pydantic-settings), fail-closed
│   │   ├── security.py              # verify_internal_token (dùng chung mọi router)
│   │   ├── logging.py               # Structured logger
│   │   ├── db.py                    # MongoDB client (từ db_service.py)
│   │   ├── cache.py                 # Redis cache (từ cache_service.py)
│   │   └── llm_client.py            # HTTP client DeepSeek / Gemini / Groq + retry/timeout
│   │
│   ├── prompts/                     # Tách toàn bộ system prompt & template ra khỏi logic
│   │   ├── chatbot.py               # CHATBOT_SYSTEM_PROMPT + language rules (vi/en)
│   │   ├── prescription.py          # Prompt bóc tách toa thuốc / chuẩn hóa STT
│   │   └── translation.py           # Prompt dịch thuật y tế
│   │
│   ├── modules/                     # Chia theo Bounded Context (giống api-gateway)
│   │   ├── chat/                    # AI Pharmacist Chat
│   │   │   ├── router.py            # Chỉ định tuyến & validate DTO
│   │   │   ├── schemas.py           # Pydantic request/response models
│   │   │   ├── service.py           # generate_chat_consultation + rolling summary
│   │   │   ├── language.py          # detect_reply_language, build_reply_language_rule
│   │   │   └── safety.py            # Chốt chặn dị ứng, Rx/OTC, cờ đỏ 115
│   │   ├── prescription/            # OCR & bóc tách đơn thuốc
│   │   │   ├── router.py
│   │   │   ├── schemas.py
│   │   │   ├── ocr_service.py       # OCR + Gemini Vision
│   │   │   ├── structuring.py       # prescription_structuring.py
│   │   │   ├── drug_normalizer.py
│   │   │   └── medicine_matcher.py
│   │   ├── translation/             # Phiên dịch quầy thuốc realtime
│   │   │   ├── router.py
│   │   │   ├── schemas.py
│   │   │   ├── service.py
│   │   │   └── stt_service.py
│   │   ├── forecast/                # Dự báo nhu cầu (PyTorch)
│   │   │   ├── router.py
│   │   │   ├── forecaster.py
│   │   │   └── model_nn.py
│   │   ├── rag/                     # Qdrant & retrieval
│   │   │   └── service.py
│   │   └── token_usage/             # Theo dõi quota & chi phí AI
│   │       ├── router.py
│   │       ├── service.py
│   │       └── repository.py
│   │
│   └── constants/                   # Đổi tên từ services/contanst/
│       └── prompt_injection.py
│
├── models/                          # Trọng số model .pt/.pth
├── scripts/                         # Chỉ giữ script vận hành (indexing, training)
├── dataset/                         # Dữ liệu test/eval (xóa bản trùng trong static/)
├── tests/                           # Hoặc chuyển về backend/test/ai-service/ cho đồng bộ
│   ├── test_chat_language.py
│   └── test_translation_service.py
├── Dockerfile
├── requirements.txt
└── .env.example
