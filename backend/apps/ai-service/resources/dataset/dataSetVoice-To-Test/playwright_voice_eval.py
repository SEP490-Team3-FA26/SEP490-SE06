"""
Script Playwright (Python) kiểm thử Voice-to-Text (STT) thực tế:
1. Sinh file âm thanh tiếng Việt (.wav 16kHz mono) từ testcase bằng macOS `say -v Linh` + `afconvert`.
2. Gửi audio qua Playwright `APIRequestContext` tới endpoint `POST /api/ai/transcribe` của `ai-service`.
3. Tính WER (Word Error Rate), Keyword Recall và xuất báo cáo Markdown Table.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import time
from playwright.sync_api import sync_playwright

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
DATASET_PATH = os.path.join(CURRENT_DIR, "voice_to_drug_500_testcases.json")
AUDIO_DIR = os.path.join(CURRENT_DIR, "tmp_audio")


def normalize_words(text: str) -> list[str]:
    cleaned = re.sub(r"[.,!?;:\"'()\-]", " ", (text or "").lower())
    return [w for w in re.sub(r"\s+", " ", cleaned).strip().split(" ") if w]


def compute_wer(reference: str, hypothesis: str) -> float:
    ref = normalize_words(reference)
    hyp = normalize_words(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    dp = [[0] * (len(hyp) + 1) for _ in range(len(ref) + 1)]
    for i in range(len(ref) + 1):
        dp[i][0] = i
    for j in range(len(hyp) + 1):
        dp[0][j] = j
    for i in range(1, len(ref) + 1):
        for j in range(1, len(hyp) + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dp[i][j] = min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    return round(dp[len(ref)][len(hyp)] / len(ref), 4)


def generate_vietnamese_wav(text: str, out_wav: str):
    """Sinh file wav tiếng Việt bằng macOS say (giọng Linh) + afconvert."""
    if not text or not text.strip():
        with open(out_wav, "wb") as f:
            f.write(b"\x00" * 128)
        return
    aiff_path = out_wav.replace(".wav", ".aiff")
    subprocess.run(["say", "-v", "Linh", text, "-o", aiff_path], check=True)
    subprocess.run(
        ["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff_path, out_wav],
        check=True,
    )
    if os.path.exists(aiff_path):
        os.remove(aiff_path)


def main():
    parser = argparse.ArgumentParser(description="Playwright Voice-to-Text Benchmark")
    parser.add_argument("--per-group", type=int, default=5, help="Số ca mỗi nhóm (0 = lấy toàn bộ)")
    parser.add_argument("--limit", type=int, default=0, help="Giới hạn tổng số ca (0 = dùng per-group hoặc full 500)")
    parser.add_argument("--delay-ms", type=int, default=1200, help="Độ trễ giữa các request (ms) để tránh 429 Groq")
    parser.add_argument("--api-url", type=str, default="http://localhost:8000/api/ai/transcribe")
    args = parser.parse_args()

    with open(DATASET_PATH, "r", encoding="utf-8") as f:
        all_cases = json.load(f)["testcases"]

    if args.limit > 0:
        selected = all_cases[: args.limit]
    elif args.per_group > 0:
        selected = []
        for grp in ("Normal", "Boundary", "Abnormal"):
            selected.extend([c for c in all_cases if c["group"] == grp][: args.per_group])
    else:
        selected = all_cases

    os.makedirs(AUDIO_DIR, exist_ok=True)
    results = []

    with sync_playwright() as p:
        api = p.request.new_context(extra_http_headers={"Authorization": "Bearer test"})
        print(f"Bắt đầu chạy Playwright Voice-to-Text cho {len(selected)} testcases...")

        for idx, c in enumerate(selected):
            wav_path = os.path.join(AUDIO_DIR, f"{c['id']}.wav")
            generate_vietnamese_wav(c["spoken_text"], wav_path)
            with open(wav_path, "rb") as wf:
                wav_bytes = wf.read()

            t0 = time.time()
            stt_text = ""
            success = False
            err_msg = ""
            try:
                resp = api.post(
                    args.api_url,
                    multipart={
                        "audio": {
                            "name": f"{c['id']}.wav",
                            "mimeType": "audio/wav",
                            "buffer": wav_bytes,
                        }
                    },
                    timeout=45000,
                )
                data = resp.json()
                stt_text = data.get("text") or ""
                success = bool(data.get("success"))
            except Exception as exc:
                err_msg = str(exc)

            latency_ms = round((time.time() - t0) * 1000, 1)
            is_empty = not (c["spoken_text"] or "").strip()
            wer = (0.0 if stt_text == "" else 1.0) if is_empty else compute_wer(c["spoken_text"], stt_text)

            kws = c.get("expected_keywords") or []
            hyp_lower = stt_text.lower()
            kw_hits = sum(1 for k in kws if k.lower() in hyp_lower)
            kw_recall = round(kw_hits / len(kws), 4) if kws else 1.0

            passed = (stt_text == "") if is_empty else (success and wer <= 0.35 and kw_recall >= 0.5)

            results.append({
                "id": c["id"],
                "group": c["group"],
                "input_text": c["spoken_text"],
                "stt_output": stt_text,
                "wer": wer,
                "keyword_recall": kw_recall,
                "latency_ms": latency_ms,
                "passed": passed,
                "error": err_msg or None,
            })

            if os.path.exists(wav_path):
                os.remove(wav_path)
            if args.delay_ms > 0 and idx < len(selected) - 1:
                time.sleep(args.delay_ms / 1000.0)

        api.dispose()

    shutil.rmtree(AUDIO_DIR, ignore_errors=True)

    total = len(results)
    passed_count = sum(1 for r in results if r["passed"])
    avg_wer = round(sum(r["wer"] for r in results) / (total or 1), 4)
    avg_kw = round(sum(r["keyword_recall"] for r in results) / (total or 1), 4)

    md_lines = [
        "# Báo Cáo Kiểm Thử Voice-to-Text Bằng Playwright (WDP301)",
        "",
        f"- **Tổng số ca đã chạy:** `{total}`",
        f"- **Tỷ lệ đạt (Pass Rate):** `{(passed_count / (total or 1)) * 100:.2f}%` ({passed_count}/{total})",
        f"- **WER trung bình (Word Error Rate):** `{avg_wer * 100:.2f}%`",
        f"- **Keyword Recall trung bình:** `{avg_kw * 100:.2f}%`",
        "",
        "| ID | Nhóm | Input gốc | Output STT (Whisper/Gemini) | WER | Keyword Recall | Latency (ms) | Kết quả |",
        "| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :---: |",
    ]
    for r in results:
        inp = (r["input_text"] or "").replace("|", "/")[:50]
        out = (r["stt_output"] or "").replace("|", "/")[:50]
        md_lines.append(
            f"| {r['id']} | {r['group']} | {inp} | {out} | {r['wer']*100:.1f}% | {r['keyword_recall']*100:.0f}% | {r['latency_ms']} | {'PASS' if r['passed'] else 'FAIL'} |"
        )

    out_json = os.path.join(CURRENT_DIR, "voice_stt_playwright_report.json")
    out_md = os.path.join(CURRENT_DIR, "voice_stt_playwright_report.md")
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump({"total": total, "passedCount": passed_count, "avgWer": avg_wer, "avgKw": avg_kw, "results": results}, f, ensure_ascii=False, indent=2)
    with open(out_md, "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines) + "\n")

    print(f"Hoàn tất {total} ca | Pass: {(passed_count/(total or 1))*100:.2f}% | Avg WER: {avg_wer*100:.2f}% | Avg Keyword Recall: {avg_kw*100:.2f}%")
    print(f"MD: {out_md}")


if __name__ == "__main__":
    main()
