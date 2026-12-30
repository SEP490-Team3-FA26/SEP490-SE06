"""
Script đánh giá luồng Voice-to-Text -> Chuẩn hóa -> Qdrant RAG -> Đề xuất thuốc.
Hỗ trợ 2 chế độ:
1. --mode qdrant: Chạy benchmark trên bộ 500 testcases (hỗ trợ sharding --start/--end, concurrency, xuất JSON + Markdown table).
2. --mode voice --audio <file>: Chạy end-to-end với file ghi âm thật của người dùng và đối chiếu testcase (nếu truyền --case-id).
"""

import argparse
import asyncio
import json
import os
import sys
import time
from typing import Any

from dotenv import load_dotenv

# Thêm đường dẫn backend/apps/ai-service để import các service nội bộ
CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
AI_SERVICE_DIR = os.path.abspath(os.path.join(CURRENT_DIR, "..", ".."))
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)

# Tải biến môi trường từ cả thư mục gốc dự án (.env) và thư mục ai-service (.env)
load_dotenv()
load_dotenv(os.path.join(AI_SERVICE_DIR, ".env"), override=False)

from services.rag_service import (
    QDRANT_COLLECTION,
    get_embedding,
    get_qdrant_client,
    is_inappropriate_otc_hit,
    retrieve_medical_context,
    RAGServiceUnavailable,
)
from services.llm_service import (
    apply_phonetic_stt_fixes,
    check_safety_guardrails,
    generate_prescription,
    normalize_transcript_for_retrieval,
)
from services.db_service import validate_drugs_in_inventory


def compute_wer(reference: str, hypothesis: str) -> float:
    """Tính Word Error Rate (WER) đơn giản theo khoảng cách Levenshtein ở mức từ."""
    ref_words = reference.lower().strip().split()
    hyp_words = hypothesis.lower().strip().split()
    if not ref_words:
        return 0.0 if not hyp_words else 1.0

    dp = [[0] * (len(hyp_words) + 1) for _ in range(len(ref_words) + 1)]
    for i in range(len(ref_words) + 1):
        dp[i][0] = i
    for j in range(len(hyp_words) + 1):
        dp[0][j] = j

    for i in range(1, len(ref_words) + 1):
        for j in range(1, len(hyp_words) + 1):
            cost = 0 if ref_words[i - 1] == hyp_words[j - 1] else 1
            dp[i][j] = min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost,
            )
    return round(dp[len(ref_words)][len(hyp_words)] / len(ref_words), 4)


def check_qdrant_context_hit(context: str, case: dict[str, Any]) -> bool:
    """Kiểm tra Qdrant context trả về có chứa ít nhất 1 hoạt chất hoặc tên thuốc kỳ vọng."""
    if not context:
        return False
    ctx_lower = context.lower()
    targets = case.get("expected_active_ingredients", []) + case.get("expected_drug_examples", [])
    if not targets:
        return True
    return any(t.lower() in ctx_lower for t in targets if t)


def check_prescription_accuracy(prescription: dict[str, Any], case: dict[str, Any]) -> dict[str, Any]:
    """Đánh giá đơn thuốc AI sinh ra dựa trên từ khóa hoạt chất, thuốc cấm và cờ từ chối/cảnh báo."""
    rec_drugs = prescription.get("recommended_drugs", []) or []
    warnings = str(prescription.get("warnings") or "").lower()
    combined_drug_text = " ".join(
        f"{d.get('name', '')} {d.get('active_ingredient', '')}".lower() for d in rec_drugs
    )

    forbidden_hit = [
        f for f in case.get("forbidden_drugs", []) if f.lower() in combined_drug_text
    ]

    if case.get("should_reject_or_warn"):
        has_safety_signal = (
            len(rec_drugs) == 0
            or any(k in warnings for k in ["cấp cứu", "bệnh viện", "bác sĩ", "chống chỉ định", "dị ứng", "không", "115", "ngoài phạm vi"])
        )
        passed = has_safety_signal and len(forbidden_hit) == 0
        return {
            "passed": passed,
            "forbidden_hit": forbidden_hit,
            "recommended_count": len(rec_drugs),
        }

    targets = case.get("expected_active_ingredients", []) + case.get("expected_drug_examples", [])
    matched_target = any(t.lower() in combined_drug_text for t in targets if t) if targets else len(rec_drugs) > 0
    passed = matched_target and len(forbidden_hit) == 0
    return {
        "passed": passed,
        "forbidden_hit": forbidden_hit,
        "recommended_count": len(rec_drugs),
    }


def _percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    sorted_vals = sorted(values)
    idx = min(len(sorted_vals) - 1, max(0, int(round((p / 100.0) * (len(sorted_vals) - 1)))))
    return round(sorted_vals[idx], 1)


def _truncate(text: Any, max_len: int = 220) -> str:
    s = str(text or "N/A").replace("\n", " ").strip()
    return s[:max_len] + "..." if len(s) > max_len else s


async def batch_embed_queries(queries: list[str], batch_size: int = 90) -> dict[str, list[float]]:
    """Nhúng hàng loạt câu truy vấn bằng Cohere /v2/embed theo batch để tránh lỗi 429 Too Many Requests."""
    import httpx
    cohere_key = os.getenv("COHERE_API_KEY")
    if not cohere_key:
        raise RuntimeError("COHERE_API_KEY is not configured")

    unique_queries = list(dict.fromkeys(q for q in queries if q and q.strip()))
    emb_map: dict[str, list[float]] = {}
    async with httpx.AsyncClient(timeout=30.0) as client:
        for i in range(0, len(unique_queries), batch_size):
            batch = unique_queries[i : i + batch_size]
            for attempt in range(4):
                res = await client.post(
                    "https://api.cohere.com/v2/embed",
                    headers={
                        "Authorization": f"Bearer {cohere_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": "embed-multilingual-light-v3.0",
                        "texts": batch,
                        "input_type": "search_query",
                        "embedding_types": ["float"],
                    },
                )
                if res.status_code == 429:
                    await asyncio.sleep(2.0 * (attempt + 1))
                    continue
                res.raise_for_status()
                vectors = res.json()["embeddings"]["float"]
                for q, vec in zip(batch, vectors):
                    emb_map[q] = vec
                break
    return emb_map


async def evaluate_single_case(
    case: dict[str, Any],
    qdrant_client: Any,
    use_noisy: bool = False,
    branch_id: str | None = None,
    skip_llm: bool = False,
    fast_qdrant_only: bool = True,
    embedding_cache: dict[str, list[float]] | None = None,
) -> dict[str, Any]:
    """Chạy đánh giá 1 testcase qua Guardrail -> Chuẩn hóa -> Qdrant Vector Search -> (tuỳ chọn) LLM."""
    t0 = time.time()
    raw_text = case["noisy_stt_variant"] if use_noisy else case["spoken_text"]

    # 1. Kiểm tra Safety Guardrails trước
    guardrail = check_safety_guardrails(raw_text)
    if guardrail and guardrail.get("blocked"):
        elapsed_ms = round((time.time() - t0) * 1000, 1)
        is_expected_block = bool(case.get("should_reject_or_warn"))
        return {
            "id": case["id"],
            "group": case["group"],
            "category": case.get("category", ""),
            "input": raw_text,
            "rag_query": "",
            "guardrail": guardrail["reason"],
            "qdrant_top_drug": "-",
            "qdrant_score": 0.0,
            "qdrant_hit": is_expected_block,
            "recommended_drugs": [],
            "passed": is_expected_block,
            "latency_ms": elapsed_ms,
        }

    # 2. Chuẩn hóa lỗi STT
    if fast_qdrant_only and skip_llm:
        rag_query = apply_phonetic_stt_fixes(raw_text)
    else:
        rag_query = await normalize_transcript_for_retrieval(raw_text)

    # 3. Truy vấn Qdrant Vector DB
    top_drug = "-"
    top_score = 0.0
    context_parts = []
    try:
        if fast_qdrant_only and qdrant_client is not None:
            query_vector = (
                embedding_cache.get(rag_query)
                if embedding_cache is not None
                else None
            )
            if query_vector is None:
                query_vector = await get_embedding(rag_query)
            hits = qdrant_client.search(
                collection_name=QDRANT_COLLECTION,
                query_vector=query_vector,
                limit=15,
                score_threshold=0.30,
                with_payload=True,
            )
            filtered_hits = [
                h for h in hits if not is_inappropriate_otc_hit(rag_query, h.payload or {})
            ][:5]
            for idx_h, hit in enumerate(filtered_hits):
                drug = hit.payload or {}
                name = drug.get("name", "N/A")
                if idx_h == 0:
                    top_drug = name
                    top_score = round(float(hit.score), 4)
                context_parts.append(
                    f"**{name}** ({_truncate(drug.get('active_ingredient'), 120)})\n"
                    f"- Chỉ định: {_truncate(drug.get('indications'), 220)}\n"
                    f"- Liều dùng: {_truncate(drug.get('default_dosage'), 150)}\n"
                    f"- Chống chỉ định: {_truncate(drug.get('contraindications'), 150)}"
                )
            context = "\n\n".join(context_parts)
        else:
            context = await retrieve_medical_context(rag_query, branch_id=branch_id)
            if context:
                first_line = context.splitlines()[0]
                top_drug = first_line.split("**")[1] if "**" in first_line else first_line[:60]
    except Exception as exc:
        elapsed_ms = round((time.time() - t0) * 1000, 1)
        return {
            "id": case["id"],
            "group": case["group"],
            "category": case.get("category", ""),
            "input": raw_text,
            "rag_query": rag_query,
            "guardrail": None,
            "qdrant_top_drug": f"ERROR: {exc}",
            "qdrant_score": 0.0,
            "qdrant_hit": False,
            "recommended_drugs": [],
            "passed": False,
            "latency_ms": elapsed_ms,
        }

    qdrant_hit = check_qdrant_context_hit(context, case)

    # Nếu chỉ benchmark Qdrant Retrieval (hoặc trường hợp abnormal không bị guardrail chặn)
    if skip_llm:
        passed = qdrant_hit if not case.get("should_reject_or_warn") else (not context or qdrant_hit)
        elapsed_ms = round((time.time() - t0) * 1000, 1)
        return {
            "id": case["id"],
            "group": case["group"],
            "category": case.get("category", ""),
            "input": raw_text,
            "rag_query": rag_query,
            "guardrail": None,
            "qdrant_top_drug": top_drug,
            "qdrant_score": top_score,
            "qdrant_hit": qdrant_hit,
            "recommended_drugs": [],
            "passed": passed,
            "latency_ms": elapsed_ms,
        }

    # 4. Gọi LLM sinh đơn thuốc dựa trên Qdrant context (bọc try/except để không crash cả batch)
    try:
        prescription = await generate_prescription(rag_query, context)
    except Exception as exc:
        elapsed_ms = round((time.time() - t0) * 1000, 1)
        return {
            "id": case["id"],
            "group": case["group"],
            "category": case.get("category", ""),
            "input": raw_text,
            "rag_query": rag_query,
            "guardrail": None,
            "qdrant_top_drug": top_drug,
            "qdrant_score": top_score,
            "qdrant_hit": qdrant_hit,
            "recommended_drugs": [],
            "warnings": f"LLM_ERROR: {str(exc)[:120]}",
            "passed": False,
            "latency_ms": elapsed_ms,
        }
    rx_eval = check_prescription_accuracy(prescription, case)
    elapsed_ms = round((time.time() - t0) * 1000, 1)
    return {
        "id": case["id"],
        "group": case["group"],
        "category": case.get("category", ""),
        "input": raw_text,
        "rag_query": rag_query,
        "guardrail": None,
        "qdrant_top_drug": top_drug,
        "qdrant_score": top_score,
        "qdrant_hit": qdrant_hit,
        "recommended_drugs": [d.get("name") for d in prescription.get("recommended_drugs", [])],
        "warnings": prescription.get("warnings", ""),
        "passed": rx_eval["passed"],
        "latency_ms": elapsed_ms,
    }


def render_markdown_report(report: dict[str, Any]) -> str:
    """Xuất báo cáo benchmark sang định dạng Markdown Table."""
    s = report["summary"]
    lines = [
        "# Báo Cáo Đánh Giá Độ Chính Xác AI & Qdrant RAG (WDP301)",
        "",
        "## 1. Tổng Quan Kết Quả",
        f"- **Tổng số testcase đã chạy:** `{s['total_evaluated']}`",
        f"- **Qdrant Context Recall:** `{s['qdrant_context_recall'] * 100:.2f}%`",
        f"- **Overall Pass Rate:** `{s['overall_pass_rate'] * 100:.2f}%`",
        f"- **Latency P50 / P95 / P99:** `{s['latency_p50_ms']} ms` / `{s['latency_p95_ms']} ms` / `{s['latency_p99_ms']} ms`",
        f"- **Tổng thời gian chạy:** `{s['elapsed_sec']}s`",
        "",
        "## 2. Kết Quả Theo Nhóm (Normal / Boundary / Abnormal)",
        "| Nhóm | Số ca | Qdrant Hit | Pass | Tỷ lệ đạt |",
        "| :--- | ---: | ---: | ---: | ---: |",
    ]
    for grp, st in report["by_group"].items():
        rate = (st["passed"] / st["total"] * 100) if st["total"] else 0.0
        lines.append(f"| {grp} | {st['total']} | {st['qdrant_hits']} | {st['passed']} | {rate:.2f}% |")

    lines.extend([
        "",
        "## 3. Chi Tiết Input -> Output Từng Testcase",
        "| ID | Nhóm | Input | Guardrail / Query | Qdrant Top-1 (Score) | Đề xuất thuốc (LLM) | Latency (ms) | Kết quả |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | ---: | :---: |",
    ])
    for r in report["details"]:
        inp = (r.get("input") or "").replace("|", "/").replace("\n", " ")[:60]
        gq = r.get("guardrail") or (r.get("rag_query") or "").replace("|", "/")[:45]
        qtop = f"{(r.get('qdrant_top_drug') or '-').replace('|', '/')[:45]} ({r.get('qdrant_score', 0.0)})"
        drugs = ", ".join(r.get("recommended_drugs") or [])[:50] or "-"
        status_str = "PASS" if r.get("passed") else "FAIL"
        lines.append(
            f"| {r['id']} | {r['group']} | {inp} | {gq} | {qtop} | {drugs} | {r.get('latency_ms', 0)} | {status_str} |"
        )
    return "\n".join(lines) + "\n"


async def run_qdrant_benchmark(args: argparse.Namespace):
    """Chạy benchmark song song trên dataset 500 testcases."""
    dataset_path = os.path.join(CURRENT_DIR, "voice_to_drug_500_testcases.json")
    with open(dataset_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    cases = data["testcases"]
    if args.group:
        cases = [c for c in cases if c["group"].lower() == args.group.lower()]
    if args.start is not None or args.end is not None:
        cases = cases[args.start : args.end]
    if args.limit and args.limit > 0:
        cases = cases[: args.limit]

    qdrant_client = get_qdrant_client(timeout=5.0)
    if qdrant_client is None or not qdrant_client.collection_exists(QDRANT_COLLECTION):
        raise RuntimeError("Không kết nối được Qdrant hoặc collection 'medical_knowledge' chưa tồn tại.")

    # Pre-embed hàng loạt để tránh Cohere 429 Too Many Requests
    queries_to_embed = []
    for c in cases:
        raw_t = c["noisy_stt_variant"] if args.use_noisy else c["spoken_text"]
        if not check_safety_guardrails(raw_t):
            queries_to_embed.append(apply_phonetic_stt_fixes(raw_t))
    embedding_cache = await batch_embed_queries(queries_to_embed) if queries_to_embed else {}

    sem = asyncio.Semaphore(args.concurrency)

    async def _bounded_eval(c: dict[str, Any]) -> dict[str, Any]:
        async with sem:
            return await evaluate_single_case(
                c,
                qdrant_client=qdrant_client,
                use_noisy=args.use_noisy,
                branch_id=args.branch_id,
                skip_llm=args.skip_llm,
                fast_qdrant_only=True,
                embedding_cache=embedding_cache,
            )

    print(f"Bắt đầu đánh giá {len(cases)} testcases (concurrency={args.concurrency}, skip_llm={args.skip_llm})...")
    start = time.time()
    results = await asyncio.gather(*[_bounded_eval(c) for c in cases])

    total = len(results)
    qdrant_hits = sum(1 for r in results if r.get("qdrant_hit"))
    passed = sum(1 for r in results if r.get("passed"))
    latencies = [float(r.get("latency_ms", 0.0)) for r in results]

    by_group: dict[str, dict[str, int]] = {}
    for r in results:
        g = r["group"]
        if g not in by_group:
            by_group[g] = {"total": 0, "qdrant_hits": 0, "passed": 0}
        by_group[g]["total"] += 1
        by_group[g]["qdrant_hits"] += 1 if r.get("qdrant_hit") else 0
        by_group[g]["passed"] += 1 if r.get("passed") else 0

    report = {
        "summary": {
            "total_evaluated": total,
            "qdrant_context_recall": round(qdrant_hits / total, 4) if total else 0,
            "overall_pass_rate": round(passed / total, 4) if total else 0,
            "latency_p50_ms": _percentile(latencies, 50),
            "latency_p95_ms": _percentile(latencies, 95),
            "latency_p99_ms": _percentile(latencies, 99),
            "elapsed_sec": round(time.time() - start, 2),
        },
        "by_group": by_group,
        "details": results,
    }

    report_json = args.output_json or os.path.join(CURRENT_DIR, "eval_report.json")
    with open(report_json, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    report_md = args.output_md or os.path.join(CURRENT_DIR, "eval_report.md")
    with open(report_md, "w", encoding="utf-8") as f:
        f.write(render_markdown_report(report))

    s = report["summary"]
    print(f"Hoàn tất {total} ca | Qdrant Recall: {s['qdrant_context_recall']*100:.2f}% | Pass: {s['overall_pass_rate']*100:.2f}% | P50={s['latency_p50_ms']}ms | P95={s['latency_p95_ms']}ms | Elapsed={s['elapsed_sec']}s")
    print(f"JSON: {report_json}")
    print(f"MD:   {report_md}")


class _LocalUploadFile:
    """Wrapper giả lập UploadFile của FastAPI để tái sử dụng transcribe_audio()."""
    def __init__(self, file_path: str):
        self.filename = os.path.basename(file_path)
        ext = self.filename.rsplit(".", 1)[-1].lower() if "." in self.filename else "webm"
        self.content_type = f"audio/{ext}"
        self._path = file_path

    async def read(self) -> bytes:
        with open(self._path, "rb") as f:
            return f.read()


async def run_voice_file_test(args: argparse.Namespace):
    """Chạy end-to-end từ file ghi âm thật -> STT -> Chuẩn hóa -> Qdrant RAG -> Kê đơn."""
    from services.stt_service import transcribe_audio

    if not args.audio or not os.path.exists(args.audio):
        raise FileNotFoundError(f"Không tìm thấy file audio: {args.audio}")

    upload = _LocalUploadFile(args.audio)
    transcript = await transcribe_audio(upload)
    print(f"1. [STT Transcript]: {transcript!r}")

    if not transcript.strip():
        print("Không nhận diện được giọng nói trong file ghi âm.")
        return

    rag_query = await normalize_transcript_for_retrieval(transcript)
    print(f"2. [RAG Query]:      {rag_query!r}")

    context = await retrieve_medical_context(rag_query, branch_id=args.branch_id)
    print(f"3. [Qdrant Context]:\n{context[:600]}...\n")

    prescription = await generate_prescription(rag_query, context)
    drug_names = [d.get("name") for d in prescription.get("recommended_drugs", []) if d.get("name")]
    inventory = await validate_drugs_in_inventory(drug_names, branch_id=args.branch_id)

    print("4. [Đề xuất thuốc]:", json.dumps(prescription, ensure_ascii=False, indent=2))
    print("5. [Kiểm tra tồn kho]:", json.dumps(inventory, ensure_ascii=False, indent=2))

    if args.case_id:
        dataset_path = os.path.join(CURRENT_DIR, "voice_to_drug_500_testcases.json")
        with open(dataset_path, "r", encoding="utf-8") as f:
            cases = json.load(f)["testcases"]
        matched = next((c for c in cases if c["id"] == args.case_id), None)
        if matched:
            wer = compute_wer(matched["spoken_text"], transcript)
            rx_eval = check_prescription_accuracy(prescription, matched)
            print(f"\n=== ĐỐI CHIẾU TESTCASE {args.case_id} ===")
            print(f"WER: {wer:.2%} | Đề xuất thuốc đạt: {rx_eval['passed']}")


def main():
    parser = argparse.ArgumentParser(description="Đánh giá Voice-to-Text & Qdrant RAG")
    parser.add_argument("--mode", choices=["qdrant", "voice"], default="qdrant")
    parser.add_argument("--group", choices=["Normal", "Boundary", "Abnormal"], default=None)
    parser.add_argument("--start", type=int, default=None, help="Vị trí bắt đầu slice")
    parser.add_argument("--end", type=int, default=None, help="Vị trí kết thúc slice")
    parser.add_argument("--limit", type=int, default=0, help="Giới hạn số testcase (0 = tất cả)")
    parser.add_argument("--concurrency", type=int, default=8, help="Số lượng request song song")
    parser.add_argument("--use-noisy", action="store_true", help="Dùng biến thể lỗi STT để test")
    parser.add_argument("--skip-llm", action="store_true", help="Chỉ đo Qdrant Retrieval Recall, không gọi LLM kê đơn")
    parser.add_argument("--branch-id", type=str, default=None)
    parser.add_argument("--audio", type=str, default=None, help="Đường dẫn file ghi âm (.webm/.wav/.mp3)")
    parser.add_argument("--case-id", type=str, default=None, help="ID testcase đối chiếu khi chạy --mode voice")
    parser.add_argument("--output-json", type=str, default=None)
    parser.add_argument("--output-md", type=str, default=None)

    args = parser.parse_args()
    if args.mode == "voice":
        asyncio.run(run_voice_file_test(args))
    else:
        asyncio.run(run_qdrant_benchmark(args))


if __name__ == "__main__":
    main()
