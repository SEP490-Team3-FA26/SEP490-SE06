# Kế Hoạch Dịch Dữ Liệu Thuốc Sang Tiếng Anh (`translation_en`)

> **Trạng thái:** Đã lập kế hoạch & viết script (CHƯA gọi API dịch, CHƯA ghi DB)
> **Nguồn thống kê:** `wdp301_inventory.medicines` (đọc trực tiếp chế độ chỉ đọc)
> **Ngày lập:** 2026-12-29
> **Nhánh:** `feat/medicine-data-v2`

---

## 1. Thống kê kho thuốc hiện tại (chỉ đọc)

- **Tổng số thuốc trong DB:** `2,335`
- **Đã có `translation_en`:** `10` (toàn bộ `DRAFT` / `DEMO-UNREVIEWED`, đều thuộc OTC; `0` `APPROVED`, `0` `REJECTED`)
- **Còn lại chưa dịch:** `2,325`

### 1.1. Cảnh báo dữ liệu về cờ thuốc kê đơn (Rx/ETC)

Khi đối chiếu chéo `prescription_status`, `drug_classification` và `thong_tin_chi_tiet["Thuốc cần kê toa"]`:

| Tổ hợp cờ trong DB                                                                      | Số lượng  | Nhận xét                                  |
| :-------------------------------------------------------------------------------------- | :-------: | :---------------------------------------- |
| `prescription_status = 0` \| `COMMON_SUPPLEMENT` \| `Thuốc cần kê toa = "Không"`        |   `638`   | OTC rõ ràng                               |
| `prescription_status = 0` \| `COMMON_SUPPLEMENT` \| thiếu `Thuốc cần kê toa`            |   `499`   | Chưa gắn cờ kê đơn                        |
| `prescription_status = 0` \| `NON_PRESCRIPTION` \| thiếu `Thuốc cần kê toa`             |    `3`    | OTC                                       |
| `prescription_status = 0` \| `NORMAL` \| thiếu `Thuốc cần kê toa`                       |    `4`    | Chưa gắn cờ kê đơn                        |
| **`prescription_status = 0` \| `PRESCRIPTION_ANTIBIOTIC` \| `Thuốc cần kê toa = "Có"`** | **`711`** | **⚠️ Gắn nhầm `prescription_status = 0`** |
| **`prescription_status = 0` \| `PRESCRIPTION` \| thiếu `Thuốc cần kê toa`**             |  **`1`**  | **⚠️ Gắn nhầm `prescription_status = 0`** |
| `prescription_status = 1` \| `PRESCRIPTION_ANTIBIOTIC` \| `Thuốc cần kê toa = "Có"`     |   `218`   | Rx rõ ràng                                |
| `prescription_status = 1` \| `PRESCRIPTION_DRUG` \| thiếu `Thuốc cần kê toa`            |    `2`    | Rx                                        |
| `prescription_status = 1` \| `PRESCRIPTION` \| thiếu `Thuốc cần kê toa`                 |    `1`    | Rx                                        |
| `prescription_status = 1` \| `undefined` \| thiếu `Thuốc cần kê toa`                    |    `1`    | Rx                                        |
| `prescription_status = 1` \| `COMMON_SUPPLEMENT` \| `Thuốc cần kê toa = "Không"`        |   `16`    | Mâu thuẫn cờ                              |
| `prescription_status = 1` \| `COMMON_SUPPLEMENT` \| thiếu `Thuốc cần kê toa`            |   `241`   | `prescription_status = 1`                 |

**Quy tắc phân loại áp dụng (fail-closed an toàn y tế — hàm `isRxMedicine`):**
Một thuốc được coi là **kê đơn (Rx)** nếu thỏa **bất kỳ** điều kiện nào sau đây:

1. `prescription_status === 1`
2. `drug_classification` bắt đầu bằng `PRESCRIPTION`
3. `thong_tin_chi_tiet["Thuốc cần kê toa"]` là `"Có"`

### 1.2. Phân chia lô cần dịch (50 thuốc/lô)

| Nhóm (strict fail-closed) |    Tổng     | Đã có `translation_en` |   Còn lại   | Số lô (50/lô) | Trường được dịch                                                                                                                                               |
| :------------------------ | :---------: | :--------------------: | :---------: | :-----------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OTC**                   |   `1,144`   |          `10`          | **`1,134`** |  **`23` lô**  | `name`, `active_ingredient`, `cong_dung`, `cach_dung`, `chong_chi_dinh` _(fallback `thong_tin_chi_tiet["Trường hợp không dùng"]`)_, `tac_dung_phu`, `canh_bao` |
| **Kê đơn (Rx/ETC)**       |   `1,191`   |          `0`           | **`1,191`** |  **`24` lô**  | **Chỉ `name` và `active_ingredient`**                                                                                                                          |
| **Tổng cộng**             | **`2,335`** |        **`10`**        | **`2,325`** |  **`47` lô**  |                                                                                                                                                                |

_(Lưu ý: cả `10` thuốc đã dịch demo trước đó đều thuộc OTC, không có thuốc nào nằm trong nhóm Rx strict.)_

### 1.3. Tình trạng thiếu dữ liệu gốc

- **Toàn DB (`2,335` thuốc):**
  - `name` trống: `0`
  - `active_ingredient` trống: `19`
  - `cong_dung` trống: `47`
  - `cach_dung` trống: `47`
  - `chong_chi_dinh` (top-level) trống: `2,335` _(nhưng `387` thuốc có `thong_tin_chi_tiet["Trường hợp không dùng"]`)_
  - `tac_dung_phu` trống: `29`
  - `canh_bao` (top-level) trống: `2,335`
  - `thong_tin_chi_tiet` trống: `33`
  - Thiếu toàn bộ mô tả (`cong_dung`, `cach_dung`, `tac_dung_phu`, `chong_chi_dinh`, `canh_bao`, `thong_tin_chi_tiet`): `22`
- **Riêng nhóm cần dịch (strict fail-closed):**
  - **OTC còn lại (`1,134`):** `17` thiếu `active_ingredient`, **`21` thiếu toàn bộ mô tả**, `114` có `Trường hợp không dùng` trong `thong_tin_chi_tiet`.
  - **Rx còn lại (`1,191`):** `2` thiếu `active_ingredient`, `0` thiếu cả `name` lẫn `active_ingredient`.
- _(Tham khảo thêm nếu chỉ lọc `prescription_status === 0`, tức `1,846` thuốc: `18` thiếu `active_ingredient`, `42` thiếu `cong_dung`, `43` thiếu `cach_dung`, `27` thiếu `tac_dung_phu`, `20` thiếu toàn bộ mô tả.)_

---

## 2. Ước tính token, chi phí & thời gian (`2,325` thuốc strict)

### 2.1. Khối lượng ký tự & token ước tính

Giả định thận trọng: tiếng Việt ~`2.8` ký tự/token, tiếng Anh ~`3.8` ký tự/token (độ dài EN ≈ `0.90×` VI cho văn bản mô tả và `0.95×` cho tên/hoạt chất).

| Nhóm                  |  Số thuốc   | Tổng ký tự gốc  | TB ký tự/thuốc |  Tối đa  | Input tokens (data + prompt/JSON) | Output tokens |
| :-------------------- | :---------: | :-------------: | :------------: | :------: | :-------------------------------: | :-----------: |
| **OTC**               |   `1,134`   |   `2,152,804`   |    `~1,898`    | `14,996` |   `~1.20M` (`0.77M` + `0.43M`)    |   `~0.57M`    |
| **Rx (chỉ 2 trường)** |   `1,191`   |    `132,780`    |     `~111`     |    —     |   `~0.31M` (`0.05M` + `0.26M`)    |   `~0.06M`    |
| **Tổng cộng**         | **`2,325`** | **`2,285,584`** |       —        |    —     |           **`~1.51M`**            | **`~0.64M`**  |

### 2.2. Chi phí ước tính theo model đang cấu hình

| Model trong `.env`                                               | Đơn giá / 1M tokens                | Chi phí cơ bản | Kèm +10% retry | Ghi chú                                               |
| :--------------------------------------------------------------- | :--------------------------------- | :------------: | :------------: | :---------------------------------------------------- |
| **`deepseek-flash`** (`backend/.env`: `DEEPSEEK_MODEL`)          | Off-peak: `$0.15` in / `$0.60` out |  **`~$0.61`**  |  **`~$0.67`**  | Nếu tận dụng Context Cache (`$0.003`/1M) còn `~$0.50` |
| **`deepseek-flash`** (giờ cao điểm)                              | Peak: `$0.30` in / `$1.20` out     |  **`~$1.22`**  |  **`~$1.34`**  | Peak: `01:00–04:00` & `06:00–10:00` UTC (T2–T6)       |
| **`google/gemini-2.5-flash`** (`ai-service/.env` qua OpenRouter) | `$0.30` in / `$2.50` out           |  **`~$2.05`**  |  **`~$2.26`**  | Dùng Batch API của Google giảm ~50% (`~$1.03`)        |

> **Lưu ý cấu hình:**
>
> - Model `deepseek-chat` đã ngừng từ ngày `24/07/2026`; dùng `deepseek-flash` đang cấu hình sẵn trong `backend/.env`.
> - Trong `backend/.env` có `GEMINI_MODEL_NAME=gemini-3.8-flash` — nên kiểm tra lại tên model hợp lệ trước khi sử dụng.

### 2.3. Thời gian chạy ước tính (`47` lô × `50` thuốc)

- **Chạy tuần tự 1 luồng** (an toàn rate-limit, mặc định trong script hiện tại):
  - `1,134` OTC × `6–10s` + `1,191` Rx × `1.5–2.5s` ≈ **`~2.5 – 3.5 giờ`**.
- **Nếu mở song song `concurrency = 3`:** khoảng **`~45 – 65 phút`**.
- Khuyến nghị chạy thử `--max-batches 1` trước (~`5–8` phút, chi phí ~`$0.03`) để đo tốc độ và tỷ lệ vượt qua tự kiểm thực tế.

---

## 3. Thiết kế script dịch theo lô & quy tắc tự kiểm

### 3.1. File đã tạo

- **Script dịch theo lô:** `backend/scripts/translate-medicines-batch.js`
- **Unit test (3 nhóm Normal / Boundary / Abnormal):** `backend/test/inventory-service/medicine/translate-medicines-batch.spec.ts` (`9/9 PASS`)

### 3.2. Đặc điểm chính của script

1. **Chỉ đọc MongoDB** — tuyệt đối không có thao tác ghi DB trong script dịch.
2. **Mặc định `DRY-RUN`** — không gọi API dịch cho tới khi truyền rõ cờ `--call-api`.
3. **Chia lô 50 thuốc & chạy lại được (resumable / idempotent):**
   - Bỏ qua mọi `_id` đã có `translation_en` trong DB.
   - Bỏ qua mọi `_id` đã có trong file output checkpoint (`medicine_translation_en_batch_draft.json`).
   - Bỏ qua mọi `_id` trong `--skip-file` (mặc định: `medicine_translation_en_draft.json`).
   - Lưu checkpoint sau mỗi lô để đứt mạng/crash chạy lại không gọi trùng API.
4. **Bảo vệ thuốc kê đơn (Rx strict):**
   - Chỉ gửi prompt và chỉ giữ lại `name` + `active_ingredient`.
   - 5 trường còn lại luôn bị ép rỗng `""` kể cả nếu model lỡ trả về.
5. **Xuất file tương thích trực tiếp với `import-medicine-translations.js --demo`:**
   - File hợp lệ: `backend/scripts/data/medicine_translation_en_batch_draft.json` (`status: "DRAFT"`, `reviewedBy: ""`, `reviewedAt: null`).
   - Log mục bị loại: `backend/scripts/data/medicine_translation_en_batch_rejected.json`.

### 3.3. 5 quy tắc tự kiểm chất lượng (lỗi → loại & ghi log)

| Mã lỗi                      | Nội dung kiểm tra                                                                                                              |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| `EMPTY_TRANSLATION_FIELD`   | Trường có dữ liệu gốc nhưng bản dịch bị rỗng (ngược lại, nếu gốc rỗng thì tự xóa nội dung model tự thêm).                      |
| `VIETNAMESE_TEXT_REMAINING` | Bản dịch còn chứa ký tự tiếng Việt có dấu (ghi rõ đoạn trích quanh ký tự dính).                                                |
| `STRENGTH_MISMATCH`         | Thiếu hoặc lệch hàm lượng (`mg`, `mcg`/`µg`, `g`, `kg`, `ml`, `l`, `iu`/`ui`, `meq`, `mmol`, `%`), có chuẩn hóa dấu `,` ↔ `.`. |
| `DOSAGE_NUMBER_MISMATCH`    | Thiếu hoặc lệch số liều / tần suất trong trường `cach_dung`.                                                                   |
| `AGE_MISMATCH`              | Thiếu hoặc lệch mốc độ tuổi (`tuổi`, `tháng tuổi` ↔ `year`, `month`).                                                          |

---

## 4. Hướng dẫn lệnh chạy (theo đúng thứ tự an toàn)

Chạy từ thư mục `backend/` (hoặc qua container `backend-1` nếu máy host không nối được `host.docker.internal:27021`).

```bash
# 1. Dry-run kiểm tra số lô (KHÔNG gọi API, KHÔNG ghi DB, KHÔNG ghi file)
node scripts/translate-medicines-batch.js --batch-size 50 --scope all
node scripts/translate-medicines-batch.js --batch-size 50 --scope otc
node scripts/translate-medicines-batch.js --batch-size 50 --scope rx

# 2. Chạy thử 1 lô OTC (50 thuốc) bằng DeepSeek giờ Off-peak (~$0.03)
node scripts/translate-medicines-batch.js --call-api --provider deepseek --scope otc --max-batches 1

# 3. Kiểm tra 2 file đầu ra trước khi chạy tiếp hoặc nạp DB:
#    - scripts/data/medicine_translation_en_batch_draft.json
#    - scripts/data/medicine_translation_en_batch_rejected.json

# 4. Nạp thử (DRY-RUN) bằng script nạp hiện có (--demo)
node scripts/import-medicine-translations.js --file scripts/data/medicine_translation_en_batch_draft.json --demo

# 5. Sau khi duyệt xong mới sao lưu DB rồi nạp thật (--demo --apply)
node scripts/import-medicine-translations.js --file scripts/data/medicine_translation_en_batch_draft.json --demo --apply
```

---

## 5. Checklist an toàn trước khi chạy thật

- [ ] Sao lưu collection `wdp301_inventory.medicines` trước khi chạy `--demo --apply` (không commit file `.ejson`).
- [ ] Không commit file `.env` hay file dữ liệu gốc thô `medicine_source_vi_10.json`.
- [ ] Chạy thử 1 lô OTC (`--max-batches 1`) để đo: tỷ lệ qua tự kiểm, các false-positive của kiểm tra chữ Việt (vd tên địa danh/hãng), và chi phí thực tế trên dashboard DeepSeek.
- [ ] Rà soát danh sách trong `medicine_translation_en_batch_rejected.json` trước khi quyết định dịch lại hay sửa tay.
- [ ] Với mục **đồ án chưa có dược sĩ duyệt**, luôn nạp bằng `--demo` (`reviewedBy = "DEMO-UNREVIEWED"`) để giao diện EN hiện cảnh báo miễn trừ trách nhiệm.
- [ ] Sau khi nạp DB, xóa đúng cache thuốc (`medicines:list:*`, `medicines:infinite-scroll:*`) — không `FLUSHALL` Redis dùng chung trên VPS.
- [ ] Cân nhắc sửa lại `prescription_status = 1` cho `712` thuốc kê đơn đang bị gắn nhầm `0` trong một task dữ liệu riêng (không làm gộp vào task dịch).

---

## 6. Kết quả xác minh dry-run & unit test đã thực hiện

- `node scripts/translate-medicines-batch.js --batch-size 50`: `Tổng DB: 2335 | Cần dịch: 2325 (47 lô) | Bỏ qua DB: 10`
- `node scripts/translate-medicines-batch.js --batch-size 50 --scope otc`: `Cần dịch: 1134 (23 lô) | Lọc scope: 1191`
- `node scripts/translate-medicines-batch.js --batch-size 50 --scope rx`: `Cần dịch: 1191 (24 lô) | Lọc scope: 1134`
- `npx jest --runInBand test/inventory-service/medicine/translate-medicines-batch.spec.ts`: **PASS 9/9**
