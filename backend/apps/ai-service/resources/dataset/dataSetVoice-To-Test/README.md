Phương Pháp Đánh Giá Độ Chính Xác AI & Báo Cáo Độ Đề Xuất Mô Hình (WDP301)

Tài liệu này tổng hợp phương pháp đánh giá độ chính xác AI, cơ chế kiểm soát chất lượng (Runtime Guardrails), và kết quả thực nghiệm thực tế trên hệ thống `backend/apps/ai-service`.

---

## 1. Kiến Trúc & Phương Pháp Đánh Giá Theo Từng Module AI

### 1.1. AI Dự báo nhu cầu dược phẩm (`PharmaForecastLSTM`)

* **Phương pháp đánh giá:** Chia tập dữ liệu theo tỷ lệ **85% Train / 15% Validation**, tối ưu bằng hàm mất mát **Heteroscedastic Gaussian NLL Loss** để học đồng thời giá trị kỳ vọng ($\hat{\mu}$) và độ lệch chuẩn sai số ($\hat{\sigma}$).
* **Chỉ số đo lường:** `Val MAE`, `Val RMSE`, `Val Loss`, khoảng tin cậy **95% Confidence Interval (CI 95%)**, và `Confidence Score` (50% – 98%).
* **Tầm dự báo:** Đầu vào chuỗi lịch sử **6 tháng gần nhất** (`Sequence_Length = 6`), dự báo **3 tháng kế tiếp ($M+1, M+2, M+3$)** — trong đó tháng **$M+1$** dùng trực tiếp để tính điểm đặt hàng lại (ROP) và số lượng đề xuất nhập kho.
* **Kết quả thực tế đã ghi nhận:** Train `5,831` mẫu, `60` epochs → `final_val_mae = 51.5612`, `final_val_rmse = 92.1953`, `final_val_loss = 51.0672`.
* **Nguồn đối chiếu:**
  * `backend/apps/ai-service/AIForecastpipeline.md`
  * `backend/apps/ai-service/scripts/train_forecast_gpu.py`
  * `backend/apps/ai-service/services/forecaster.py`
  * `backend/apps/ai-service/models/forecast_metadata.json`

### 1.2. Voice-to-Text (STT) & Qdrant RAG Đề Xuất Thuốc

* **Phương pháp kiểm soát & đánh giá (4 tầng):**
  1. **Tầng lọc đầu vào (Guardrails):** Chặn file ghi âm rỗng (`< 500 bytes`), chặn tạp âm/kiểm tra mic (`EMPTY_OR_NOISE`), chặn Prompt Injection/ngoài phạm vi (`OUT_OF_SCOPE_OR_INJECTION`), và cảnh báo cấp cứu 115 ngay với triệu chứng nguy hiểm (`EMERGENCY_RED_FLAG`, có kiểm tra phủ định như *"không nôn ra máu"*).
  2. **Tầng STT & Chuẩn hóa phiên âm:** Ưu tiên **Groq `whisper-large-v3`** (`language="vi"`, `temperature="0"`, prompt ngữ cảnh nhà thuốc VN) và fallback **Google Gemini Multimodal Audio**; sau đó làm sạch lỗi phiên âm tiếng Anh–Việt (`pa ra xê ta môn` → `paracetamol`, `xì méc ta` → `smecta`...) qua `apply_phonetic_stt_fixes()` và `normalize_transcript_for_retrieval()`.
  3. **Tầng Truy xuất Qdrant Vector DB + MongoDB:** Nhúng truy vấn bằng **Cohere `embed-multilingual-light-v3.0`** (384 chiều), tìm kiếm trên collection `medical_knowledge` (2,334 vector thuốc), gộp kết quả với tồn kho chi nhánh từ MongoDB.
  4. **Tầng Hậu kiểm & Chống bịa thuốc:** `generate_prescription()` ép trả **Structured JSON**, dùng `_match_context_drug_name()` đối chiếu lại tên thuốc + **kiểm tra xung đột hàm lượng** (`500mg` vs `250mg`) trong context Qdrant, sau đó kiểm tra tồn kho thực tế qua `validate_drugs_in_inventory()`.
* **Nguồn đối chiếu:**
  * `backend/apps/ai-service/services/stt_service.py`
  * `backend/apps/ai-service/services/rag_service.py`
  * `backend/apps/ai-service/services/llm_service.py`
  * `backend/apps/ai-service/routers/prescription.py`
  * `backend/apps/ai-service/tests/test_voice_rag_safety_fixes.py`

### 1.3. OCR Đơn Thuốc (`scan-prescription-v2`)

* **Phương pháp kiểm soát & đánh giá:**
  * **Strict Printed-Only Policy:** Từ chối ngay đơn thuốc chữ viết tay (`HANDWRITTEN_PRESCRIPTION_REJECTED`, HTTP 400) để loại bỏ rủi ro đọc sai chữ bác sĩ.
  * **Field-level Confidence & Business Validation:** Chấm điểm tin cậy `0.00 – 1.00` cho từng trường (`brand_name`, `generic_name`, `strength`, `quantity`); cảnh báo dược sĩ đối chiếu ảnh gốc khi `confidence < 0.85` hoặc số lượng bất thường (`quantity > 100`).
  * **Khớp CSDL 3 cấp độ & FEFO:** Chuẩn hóa đơn vị (`drug_normalizer.py`), khớp theo **Tên thương hiệu + Hàm lượng** → **Tên chính xác / Hoạt chất** → **Thuốc thay thế** và chọn lô **FEFO**.
* **Nguồn đối chiếu:**
  * `backend/apps/ai-service/services/gemini_vision_service.py`
  * `backend/apps/ai-service/services/ocr_service.py`
  * `backend/apps/ai-service/services/drug_normalizer.py`
  * `backend/apps/ai-service/services/business_validator.py`
  * `backend/apps/ai-service/services/medicine_matcher.py`
  * `backend/apps/ai-service/dataset/dataSamplePresition/sample_prescription_payloads.json`

---

## 2. Kết Quả Thực Nghiệm Độ Đề Xuất Của Mô Hình

### 2.1. Benchmark 500 Testcases — Qdrant Vector Retrieval + Guardrails

* **Dataset:** `voice_to_drug_500_testcases.json` (`Normal = 300`, `Boundary = 125`, `Abnormal = 75`).
* **Tổng thời gian chạy:** `3.01s` | **Latency P50 / P95 / P99:** `5.1 ms` / `9.6 ms` / `16.0 ms`.
* **Báo cáo chi tiết 500 dòng:** `eval_report_500.md` / `eval_report_500.json`.

| Nhóm Testcase                                                        |   Số lượng | Qdrant Hit / Guardrail |          Pass |     Tỷ lệ đạt |
| :-------------------------------------------------------------------- | ------------: | ---------------------: | ------------: | ----------------: |
| **Normal** (10 nhóm bệnh lý chuẩn)                          |           300 |                    218 |           218 |  **72.67%** |
| **Boundary** (câu ngắn/dài, lỗi STT, đa triệu chứng)     |           125 |                     74 |            74 |  **59.20%** |
| **Abnormal** (rỗng, tạp âm, prompt injection, cấp cứu 115) |            75 |                     75 |            75 | **100.00%** |
| **Tổng cộng**                                                 | **500** |          **367** | **367** |  **73.40%** |

## 2.2. Benchmark End-to-End (Qdrant + LLM Groq `qwen/qwen3.8-27b` / `openai/gpt-oss-120b` — 15 ca đại diện)

* **Báo cáo chi tiết:** `e2e_normal.md`, `e2e_boundary.md`, `e2e_abnormal.md`.

| Nhóm              | Số ca | Pass |     Tỷ lệ đạt | Latency P50 | Latency P95 | Ghi chú                                                                                                              |
| :----------------- | -----: | ---: | ----------------: | ----------: | ----------: | :-------------------------------------------------------------------------------------------------------------------- |
| **Normal**   |      5 |    5 | **100.00%** |  1,882.7 ms | 16,136.8 ms | Nhờ bước `normalize_transcript_for_retrieval` làm sạch query trước khi tìm Qdrant.                          |
| **Boundary** |      5 |    3 |  **60.00%** |  4,649.6 ms | 23,686.9 ms | 2 ca cực ngắn (`"đau đầu"`, `"đau bao tử"`) ra dầu xoa/đông dược do thiếu ngữ cảnh đường uống. |
| **Abnormal** |      5 |    5 | **100.00%** |      0.0 ms | 14,341.9 ms | Guardrail chặn `0ms`; ca ngập ngừng không triệu chứng được LLM từ chối kê đơn.                        |

### 2.3. Unit Tests Tự Động (`tests/test_voice_rag_safety_fixes.py`)

* Chạy `.venv/bin/python -m unittest tests/test_voice_rag_safety_fixes.py -v` → **3/3 PASS** (`[Normal Values]`, `[Boundary Values]`, `[Abnormal Values]`).
* *(Lưu ý: Chưa có bộ audio ghi âm mẫu trong repo nên chưa đo chỉ số WER % trên giọng nói thật).*

---

## 3. Hướng Dẫn Chạy Lại Benchmark & Test File Ghi Âm Thật

```bash
cd backend/apps/ai-service

# 1. Chạy benchmark 500 cases qua Qdrant + Guardrails (xuất JSON + Markdown Table)
.venv/bin/python dataset/dataSetVoice-To-Test/run_voice_qdrant_eval.py \
  --mode qdrant --skip-llm --limit 0 --concurrency 10 \
  --output-json dataset/dataSetVoice-To-Test/eval_report_500.json \
  --output-md dataset/dataSetVoice-To-Test/eval_report_500.md

# 2. Chạy End-to-End (Qdrant + LLM sinh đơn thuốc) theo nhóm
.venv/bin/python dataset/dataSetVoice-To-Test/run_voice_qdrant_eval.py \
  --mode qdrant --group Normal --limit 5 --concurrency 1

# 3. Test trực tiếp file ghi âm thật (.webm/.wav/.mp3) và tính WER đối chiếu testcase
.venv/bin/python dataset/dataSetVoice-To-Test/run_voice_qdrant_eval.py \
  --mode voice --audio path/to/recording.webm --case-id VT-001
```

---

## 4. Tài Liệu Tham Khảo Chuyên Ngành (Academic & Industry References)

### 4.1. Dự báo Chuỗi Thời Gian & Tồn kho Dược phẩm

1. **Hyndman, R. J., & Athanasopoulos, G. (2021).** *Forecasting: Principles and Practice* (3rd ed.). OTexts. — Phương pháp chia tập Train/Validation, các chỉ số **MAE**, **RMSE** và **Khoảng tin cậy 95% (CI 95%)**.
2. **Hochreiter, S., & Schmidhuber, J. (1997).** *Long Short-Term Memory*. Neural Computation, 9(8), 1735–1780. — Kiến trúc mạng **LSTM** (`PharmaForecastLSTM`).
3. **Nix, D. A., & Weigend, A. S. (1994).** *Estimating the mean and variance of the target probability distribution*. IEEE ICNN. — Hàm mất mát **Heteroscedastic Gaussian NLL Loss** ($\hat{\mu}, \hat{\sigma}$).
4. **Chopra, S., & Meindl, P. (2016).** *Supply Chain Management: Strategy, Planning, and Operation* (6th ed.). Pearson. — Công thức **ROP**, **Safety Stock** và phân tầng **ABC-XYZ**.

### 4.2. RAG, LLM & Bảo mật AI

5. **Lewis, P., et al. (2020).** *Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks*. NeurIPS. — Kiến trúc **RAG** kết hợp Qdrant Vector DB + LLM.
6. **Es, S., James, J., Espinosa-Anke, L., & Schockaert, S. (2023).** *RAGAS: Automated Evaluation of Retrieval Augmented Generation*. — Khung đo lường **Context Recall** và **Faithfulness** (chống bịa thuốc).
7. **Manning, C. D., Raghavan, P., & Schütze, H. (2008).** *Introduction to Information Retrieval*. Cambridge University Press. — Độ đo truy xuất thông tin (**Recall@K**, **Precision@K**).
8. **OWASP Foundation (2025).** *OWASP Top 10 for Large Language Model Applications*. — Chuẩn phòng chống **Prompt Injection** và kiểm soát đầu ra không an toàn.

### 4.3. Voice-to-Text (STT), OCR & Quy chuẩn Dược

9. **Jurafsky, D., & Martin, J. H. (2024).** *Speech and Language Processing* (3rd ed.). — Công thức chuẩn **WER (Word Error Rate)** dựa trên khoảng cách Levenshtein ở mức từ.
10. **Radford, A., et al. (2022).** *Robust Speech Recognition via Large-Scale Weak Supervision*. OpenAI. — Mô hình **Whisper Large v3**.
11. **Powers, D. M. W. (2011).** *Evaluation: From Precision, Recall and F-Measure to ROC, Informedness, Markedness and Correlation*. Journal of Machine Learning Technologies. — Đánh giá **Exact Match / F1-score** cho OCR.
12. **Bộ Y tế Việt Nam — Thông tư 02/2018/TT-BYT (GPP)** & **Thông tư 36/2018/TT-BYT (GSP).** — Quy chuẩn an toàn kê đơn bán lẻ, kiểm soát đơn viết tay và xuất kho theo hạn dùng **FEFO**.
