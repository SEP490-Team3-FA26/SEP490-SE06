/**
 * =========================================================================
 * SCRIPT DỊCH THUỐC HÀNG LOẠT SANG TIẾNG ANH THEO LÔ (MẶC ĐỊNH 50 THUỐC/LÔ)
 * - CHỈ ĐỌC MongoDB (tuyệt đối KHÔNG ghi gì vào Database).
 * - Mặc định chạy DRY-RUN (KHÔNG gọi API dịch). Phải truyền rõ `--call-api` mới gọi API.
 * - Hỗ trợ chạy lại (resumable / idempotent): bỏ qua mọi thuốc đã có `translation_en` trong DB
 *   hoặc đã được lưu trong file đầu ra / file draft truyền qua `--skip-file`.
 * - Thuốc kê đơn (Rx/ETC - nhận diện fail-closed): CHỈ dịch `name` và `active_ingredient`.
 * - Tự kiểm nghiêm ngặt trước khi chấp nhận:
 *   1. Không rỗng khi gốc có nội dung (và không tự bịa khi gốc rỗng).
 *   2. Không còn ký tự tiếng Việt có dấu.
 *   3. Khớp hàm lượng (`mg`, `mcg`, `g`, `ml`, `iu`/`ui`, `meq`, `mmol`, `%`...).
 *   4. Khớp số liều / tần suất trong trường `cach_dung`.
 *   5. Khớp các mốc độ tuổi (`tuổi`, `tháng tuổi` ↔ `year`, `month`).
 *   Mục lỗi sẽ bị LOẠI khỏi file hợp lệ và ghi chi tiết vào file log rejected.
 * - Xuất file tương thích 100% với `backend/scripts/import-medicine-translations.js --demo`.
 *
 * Ví dụ:
 *   # Chạy lập kế hoạch / xem số lô (không gọi API, không ghi DB)
 *   node scripts/translate-medicines-batch.js --batch-size 50
 *
 *   # Chạy thử 1 lô OTC bằng DeepSeek (chỉ xuất file JSON nháp, KHÔNG ghi DB)
 *   node scripts/translate-medicines-batch.js --call-api --provider deepseek --scope otc --max-batches 1
 *
 *   # Sau khi kiểm tra file đầu ra, nạp bằng script hiện có:
 *   node scripts/import-medicine-translations.js --file scripts/data/medicine_translation_en_batch_draft.json --demo
 *   node scripts/import-medicine-translations.js --file scripts/data/medicine_translation_en_batch_draft.json --demo --apply
 * =========================================================================
 */

const fs = require('fs');
const path = require('path');
const {
  resolveMongoConnection,
  extractSafeDbHost,
  ALLOWED_TRANSLATION_FIELDS,
} = require('./import-medicine-translations');

const DEFAULT_BATCH_SIZE = 50;
const RX_ALLOWED_FIELDS = ['name', 'active_ingredient'];
const DEFAULT_OUTPUT_FILE = path.resolve(__dirname, 'data/medicine_translation_en_batch_draft.json');
const DEFAULT_REJECTED_FILE = path.resolve(__dirname, 'data/medicine_translation_en_batch_rejected.json');
const DEFAULT_EXISTING_DRAFT = path.resolve(__dirname, 'data/medicine_translation_en_draft.json');

// Nhận diện đầy đủ các ký tự tiếng Việt có dấu (kể cả đ/Đ)
const VIETNAMESE_CHAR_REGEX = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

/**
 * Chuẩn hóa chuỗi đầu vào về dạng trim sạch (không phải string thì trả '').
 */
function cleanText(val) {
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * Nhận diện thuốc kê đơn (Rx/ETC) theo nguyên tắc fail-closed an toàn y tế:
 * bất kỳ cờ nào trong 3 nguồn (`prescription_status`, `drug_classification`,
 * `thong_tin_chi_tiet['Thuốc cần kê toa']`) báo kê đơn thì đều coi là Rx.
 */
function isRxMedicine(doc) {
  if (!doc || typeof doc !== 'object') return true; // Fail-closed nếu dữ liệu bất thường
  if (doc.prescription_status === 1) return true;
  const cls = cleanText(doc.drug_classification).toUpperCase();
  if (cls.startsWith('PRESCRIPTION')) return true;
  const keToa = cleanText(doc.thong_tin_chi_tiet?.['Thuốc cần kê toa']);
  if (/^c[oó]$/i.test(keToa)) return true;
  return false;
}

/**
 * Kiểm tra thuốc đã có bản dịch `translation_en` trong DB hay chưa.
 */
function hasExistingTranslation(doc) {
  const tr = doc?.translation_en;
  return Boolean(tr && typeof tr === 'object' && Object.keys(tr).length > 0);
}

/**
 * Trích xuất đúng các trường gốc cần gửi dịch từ bản ghi MongoDB:
 * - Thuốc Rx: CHỈ lấy `name` và `active_ingredient`.
 * - Thuốc OTC: lấy 7 trường; riêng `chong_chi_dinh` fallback sang
 *   `thong_tin_chi_tiet['Trường hợp không dùng']` nếu trường top-level trống.
 */
function extractSourceFields(doc) {
  const rx = isRxMedicine(doc);
  const ct = doc?.thong_tin_chi_tiet && typeof doc.thong_tin_chi_tiet === 'object'
    ? doc.thong_tin_chi_tiet
    : {};

  const source = {
    name: cleanText(doc?.name),
    active_ingredient: cleanText(doc?.active_ingredient),
    cong_dung: rx ? '' : cleanText(doc?.cong_dung),
    cach_dung: rx ? '' : cleanText(doc?.cach_dung),
    chong_chi_dinh: rx ? '' : (cleanText(doc?.chong_chi_dinh) || cleanText(ct['Trường hợp không dùng'])),
    tac_dung_phu: rx ? '' : cleanText(doc?.tac_dung_phu),
    canh_bao: rx ? '' : cleanText(doc?.canh_bao),
  };

  const allowedFields = rx ? [...RX_ALLOWED_FIELDS] : [...ALLOWED_TRANSLATION_FIELDS];
  const fieldsToTranslate = allowedFields.filter((f) => Boolean(source[f]));
  const missingSourceFields = allowedFields.filter((f) => !source[f]);

  return {
    isRxStrict: rx,
    allowedFields,
    source,
    fieldsToTranslate,
    missingSourceFields,
  };
}

/**
 * Chuẩn hóa chuỗi số kiểu Việt Nam (dấu phẩy thập phân `0,5` -> `0.5`, bỏ số 0 thừa sau dấu chấm).
 */
function normalizeNumberString(raw) {
  const normalized = String(raw).trim().replace(',', '.');
  const num = Number(normalized);
  if (!Number.isFinite(num)) return normalized;
  return String(num);
}

/**
 * Trích xuất tập hàm lượng / nồng độ (VD: `500mg`, `0.5ml`, `1000iu`, `6.29%`).
 * Quy đổi `µg`/`ug` -> `mcg`, `ui` -> `iu`, bỏ khoảng trắng giữa số và đơn vị.
 */
function extractStrengthTokens(text) {
  const str = cleanText(text);
  if (!str) return [];
  const regex = /(\d+(?:[.,]\d+)?)\s*(mcg|µg|ug|mg|kg|g|ml|l|iu|ui|meq|mmol|%)(?![a-zA-ZÀ-ỹ])/gi;
  const set = new Set();
  let match;
  while ((match = regex.exec(str)) !== null) {
    const num = normalizeNumberString(match[1]);
    let unit = match[2].toLowerCase();
    if (unit === 'µg' || unit === 'ug') unit = 'mcg';
    if (unit === 'ui') unit = 'iu';
    set.add(`${num}${unit}`);
  }
  return Array.from(set).sort();
}

/**
 * Quy đổi các từ chỉ số liều tiếng Anh (`once`, `twice`, `thrice`, `half`) sang dạng số
 * CHỈ trên chuỗi tạm phục vụ tự kiểm, tuyệt đối KHÔNG sửa nội dung bản dịch đầu ra.
 */
function normalizeDosageWordsForCheck(text) {
  return cleanText(text)
    .toLowerCase()
    .replace(/\bonce\b/g, '1 time')
    .replace(/\btwice\b/g, '2 times')
    .replace(/\bthrice\b/g, '3 times')
    .replace(/\bhalf\s+(?:a|an|one)\b/g, '1/2')
    .replace(/\bhalf\b/g, '1/2');
}

/**
 * Trích xuất tập số liều / tần suất trong trường `cach_dung` (cả VI và EN).
 * Tập trung bắt các cặp số gắn với đơn vị liều hoặc tần suất dùng thuốc để tránh lệch liều.
 */
function extractDosageNumbers(text) {
  const str = normalizeDosageWordsForCheck(text);
  if (!str) return [];

  // Chỉ trích số đứng trước các đơn vị liều/tần suất phổ biến trong cả tiếng Việt và tiếng Anh
  const unitPattern =
    '(?:viên|vien|gói|goi|ống|ong|giọt|giot|nhát|nhat|lần|lan|muỗng|muong|thìa|thia|liều|lieu|miếng|mieng|viên nén|tablet|tablets|capsule|capsules|sachet|sachets|packet|packets|ampoule|ampoules|drop|drops|puff|puffs|spray|sprays|spoon|spoonful|teaspoon|tablespoon|time|times|dose|doses|patch|patches|daily|ml|mg|g)';
  const rangeAndSingleRegex = new RegExp(
    `(\\d+(?:[.,]\\d+)?|\\d+\\/\\d+)(?:\\s*[-–~đếnto]+\\s*(\\d+(?:[.,]\\d+)?|\\d+\\/\\d+))?\\s*${unitPattern}\\b`,
    'gi',
  );
  const perTimeRegex = /(?:ngày|ngay|tuần|tuan|giờ|gio|day|week|hour|hours)\s*(\d+)\s*(?:lần|lan|time|times)/gi;

  const set = new Set();
  let match;
  while ((match = rangeAndSingleRegex.exec(str)) !== null) {
    const a = match[1].includes('/') ? match[1] : normalizeNumberString(match[1]);
    set.add(a);
    if (match[2]) {
      const b = match[2].includes('/') ? match[2] : normalizeNumberString(match[2]);
      set.add(b);
    }
  }
  while ((match = perTimeRegex.exec(str)) !== null) {
    set.add(normalizeNumberString(match[1]));
  }
  return Array.from(set).sort();
}

/**
 * Trích xuất các mốc độ tuổi chuẩn hóa dạng `<giá_trị><y|m>` (năm hoặc tháng).
 * Ví dụ: `"trẻ 6 - 9 tuổi"` -> `['6y', '9y']`; `"children 6 months"` -> `['6m']`.
 */
function extractAgeTokens(text) {
  const str = cleanText(text).toLowerCase();
  if (!str) return [];

  const set = new Set();
  // Dạng tháng tuổi (VI & EN) — tách trước để không nhầm với năm
  const monthRegex = /(\d+(?:\s*[-–~]|(?:\s+(?:đến|tới|to)\s+))?\s*\d*)?\s*(?:tháng tuổi|tháng|months?\s*old|months?|mo\b)/gi;
  let m;
  while ((m = monthRegex.exec(str)) !== null) {
    const nums = (m[1] || '').match(/\d+/g) || [];
    for (const n of nums) set.add(`${normalizeNumberString(n)}m`);
  }

  // Dạng năm tuổi (VI & EN)
  const yearPatterns = [
    /(\d+(?:\s*(?:[-–~]|đến|tới|và|to|and)\s*\d+)*)\s*(?:tuổi|years?\s*old|years?|yrs?)\b/gi,
    /(?:trên|dưới|từ|over|under|aged|above|below|>=|<=|>|<)\s*(\d+)\s*(?:tuổi|years?\s*old|years?|yrs?)?\b/gi,
  ];

  // Với pattern thứ 2 chỉ bắt khi ngữ cảnh gần có từ chỉ tuổi để tránh nhầm với mg/ml
  let ym;
  while ((ym = yearPatterns[0].exec(str)) !== null) {
    const nums = ym[1].match(/\d+/g) || [];
    for (const n of nums) {
      const val = Number(n);
      if (val >= 0 && val <= 120) set.add(`${val}y`);
    }
  }

  const contextRegex = /(?:trên|dưới|từ|over|under|aged|above|below|children|adults|trẻ|người lớn)[^.;\n]{0,35}?(?:tuổi|year|month)/gi;
  let ctx;
  while ((ctx = contextRegex.exec(str)) !== null) {
    const segment = ctx[0];
    if (/tháng|month/i.test(segment)) {
      const mNums = segment.match(/(\d+)(?=\s*(?:[-–~]|đến|tới|to|\s)*(?:\d+\s*)?(?:tháng|month))/gi) || [];
      for (const n of mNums) set.add(`${Number(n)}m`);
    }
    if (/tuổi|year/i.test(segment)) {
      const yNums = segment.match(/\b(\d{1,3})\b/g) || [];
      for (const n of yNums) {
        const val = Number(n);
        if (val >= 0 && val <= 120 && !set.has(`${val}m`)) set.add(`${val}y`);
      }
    }
  }

  return Array.from(set).sort();
}

// Các mẫu phủ định cần kiểm tra bảo toàn nghĩa khi dịch sang tiếng Anh
const VI_MAX_LIMIT_REGEX = /không\s+quá/gi;
const EN_MAX_LIMIT_REGEX = /\b(no more than|not more than|not exceed|do not exceed|should not exceed|must not exceed|at most|maximum|max\.?|up to)\b/gi;
const VI_CONTRA_REGEX = /(?:chống\s+chỉ\s+định|trường\s+hợp\s+không\s+dùng)/gi;
const EN_CONTRA_REGEX = /\b(contraindicat\w*|do not use|should not be used|must not be used|not recommended|avoid use)\b/gi;
const VI_NEG_REGEX = /\bkhông\b/gi;
const EN_NEG_REGEX = /\b(no|not|never|none|neither|nor|without|avoid|cannot|can't|don't|do\s+not|doesn't|must\s+not|should\s+not|will\s+not|won't|may\s+not|unlikely|free\s+of|non-\w+)\b/gi;
const LONG_DESC_FIELDS = ['cong_dung', 'cach_dung', 'chong_chi_dinh', 'tac_dung_phu', 'canh_bao'];

/**
 * Đếm số lần khớp regex an toàn (không làm mutate lastIndex).
 */
function countRegexMatches(text, regex) {
  const str = cleanText(text);
  if (!str) return 0;
  const clone = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  const matches = str.match(clone);
  return matches ? matches.length : 0;
}

/**
 * Kiểm tra độ dài bản EN có ngắn bất thường so với bản gốc hay không (nghi bị tóm tắt/cắt cụt).
 */
function checkTranslationLengthRatio(field, srcText, outText) {
  const srcLen = srcText.length;
  const outLen = outText.length;
  if (srcLen === 0 || outLen === 0) return null;
  const ratio = outLen / srcLen;

  if (LONG_DESC_FIELDS.includes(field)) {
    if (srcLen >= 120 && ratio < 0.45) {
      return {
        code: 'TOO_SHORT_TRANSLATION',
        field,
        message: `Trường '${field}' ngắn bất thường (${outLen}/${srcLen} ký tự, tỷ lệ ${(ratio * 100).toFixed(0)}% < 45%)`,
      };
    }
    if (srcLen >= 40 && srcLen < 120 && ratio < 0.35) {
      return {
        code: 'TOO_SHORT_TRANSLATION',
        field,
        message: `Trường '${field}' ngắn bất thường (${outLen}/${srcLen} ký tự, tỷ lệ ${(ratio * 100).toFixed(0)}% < 35%)`,
      };
    }
  } else if (srcLen >= 30 && ratio < 0.3) {
    return {
      code: 'TOO_SHORT_TRANSLATION',
      field,
      message: `Trường '${field}' ngắn bất thường (${outLen}/${srcLen} ký tự, tỷ lệ ${(ratio * 100).toFixed(0)}% < 30%)`,
    };
  }

  return null;
}

/**
 * Đối chiếu các từ phủ định ("không", "chống chỉ định", "không quá") để ĐÁNH DẤU cảnh báo
 * nếu bản EN có dấu hiệu mất nghĩa phủ định (không loại tự động để người duyệt rà lại).
 */
function checkNegationPreservation(field, srcText, outText) {
  const flags = [];

  const viMaxCount = countRegexMatches(srcText, VI_MAX_LIMIT_REGEX);
  const enMaxCount = countRegexMatches(outText, EN_MAX_LIMIT_REGEX);
  if (viMaxCount > 0 && enMaxCount < viMaxCount) {
    flags.push({
      code: 'NEGATION_MAX_LIMIT_MISSING',
      field,
      message: `Trường '${field}' nghi thiếu nghĩa "không quá" (VI: ${viMaxCount}, EN tương đương: ${enMaxCount})`,
    });
  }

  const viContraCount = countRegexMatches(srcText, VI_CONTRA_REGEX);
  const enContraCount = countRegexMatches(outText, EN_CONTRA_REGEX);
  if (viContraCount > 0 && enContraCount === 0) {
    flags.push({
      code: 'NEGATION_CONTRAINDICATION_MISSING',
      field,
      message: `Trường '${field}' nghi mất nghĩa "chống chỉ định" (VI: ${viContraCount}, EN tương đương: ${enContraCount})`,
    });
  }

  // Loại cụm cố định "tác dụng không mong muốn" trên bản sao tạm trước khi đếm "không"
  // để tránh cảnh báo giả khi dịch chuẩn sang "undesirable / unwanted / adverse effects"
  const srcForNegCount = cleanText(srcText).replace(/tác\s+dụng\s+không\s+mong\s+muốn/gi, 'ADR_PHRASE');
  const viNegCount = countRegexMatches(srcForNegCount, VI_NEG_REGEX);
  const enNegCount = countRegexMatches(outText, EN_NEG_REGEX);
  const minExpectedEnNeg = viNegCount <= 1 ? viNegCount : Math.ceil(viNegCount * 0.6);
  if (viNegCount > 0 && enNegCount < minExpectedEnNeg) {
    flags.push({
      code: 'NEGATION_COUNT_DROP',
      field,
      message: `Trường '${field}' nghi giảm/mất phủ định "không" (VI: ${viNegCount}, EN: ${enNegCount})`,
    });
  }

  return flags;
}

/**
 * Tự kiểm chất lượng 1 bản dịch so với bản gốc đã trích xuất.
 * Trả về `{ ok: true, sanitized, warnings }` hoặc `{ ok: false, errors, sanitized }`.
 */
function validateTranslation(extracted, rawTranslated) {
  const errors = [];
  const warnings = [];
  const sanitized = {};

  if (!rawTranslated || typeof rawTranslated !== 'object') {
    return {
      ok: false,
      errors: [{ code: 'INVALID_OUTPUT', message: 'Kết quả dịch không phải object JSON hợp lệ' }],
      warnings,
      sanitized: {},
    };
  }

  const { isRxStrict, allowedFields, source } = extracted;

  for (const field of ALLOWED_TRANSLATION_FIELDS) {
    const srcText = source[field] || '';
    const isAllowed = allowedFields.includes(field);
    const outText = cleanText(rawTranslated[field]);

    // Với thuốc Rx, luôn ép rỗng 5 trường không được phép dịch
    if (!isAllowed) {
      if (outText) {
        warnings.push({
          code: 'RX_EXTRA_FIELD_STRIPPED',
          field,
          message: `Thuốc kê đơn: đã loại bỏ trường không được phép dịch '${field}'`,
        });
      }
      sanitized[field] = '';
      continue;
    }

    // 1. Không rỗng khi gốc có nội dung; không tự bịa khi gốc rỗng
    if (srcText && !outText) {
      errors.push({
        code: 'EMPTY_TRANSLATION_FIELD',
        field,
        message: `Trường '${field}' có dữ liệu gốc (${srcText.length} ký tự) nhưng bản dịch bị rỗng`,
      });
      sanitized[field] = '';
      continue;
    }
    if (!srcText && outText) {
      warnings.push({
        code: 'EXTRA_CONTENT_FOR_EMPTY_SOURCE',
        field,
        message: `Trường '${field}' không có dữ liệu gốc nên đã xóa nội dung tự thêm`,
      });
      sanitized[field] = '';
      continue;
    }

    sanitized[field] = outText;
    if (!outText) continue;

    // 2. Không còn chữ tiếng Việt có dấu
    const vnMatch = outText.match(VIETNAMESE_CHAR_REGEX);
    if (vnMatch) {
      const idx = vnMatch.index || 0;
      const snippet = outText.slice(Math.max(0, idx - 15), idx + 25).replace(/\s+/g, ' ');
      errors.push({
        code: 'VIETNAMESE_TEXT_REMAINING',
        field,
        message: `Trường '${field}' còn chứa ký tự tiếng Việt quanh: "${snippet}"`,
      });
    }

    // 3. Khớp hàm lượng (mg, mcg, g, ml, iu, %, ...)
    const srcStrengths = extractStrengthTokens(srcText);
    const outStrengthSet = new Set(extractStrengthTokens(outText));
    const missingStrengths = srcStrengths.filter((t) => !outStrengthSet.has(t));
    if (missingStrengths.length > 0) {
      errors.push({
        code: 'STRENGTH_MISMATCH',
        field,
        message: `Trường '${field}' thiếu hàm lượng so với bản gốc: ${missingStrengths.join(', ')}`,
      });
    }

    // 4. Khớp số liều / tần suất ở trường cách dùng
    if (field === 'cach_dung') {
      const srcDosage = extractDosageNumbers(srcText);
      const outDosageSet = new Set(extractDosageNumbers(outText));
      const missingDosage = srcDosage.filter((n) => !outDosageSet.has(n));
      if (missingDosage.length > 0) {
        errors.push({
          code: 'DOSAGE_NUMBER_MISMATCH',
          field,
          message: `Trường 'cach_dung' thiếu số liều/tần suất so với bản gốc: ${missingDosage.join(', ')}`,
        });
      }
    }

    // 5. Khớp các mốc độ tuổi
    if (!isRxStrict && ['cong_dung', 'cach_dung', 'chong_chi_dinh', 'canh_bao'].includes(field)) {
      const srcAges = extractAgeTokens(srcText);
      const outAgeSet = new Set(extractAgeTokens(outText));
      const missingAges = srcAges.filter((a) => !outAgeSet.has(a));
      if (missingAges.length > 0) {
        errors.push({
          code: 'AGE_MISMATCH',
          field,
          message: `Trường '${field}' thiếu mốc độ tuổi so với bản gốc: ${missingAges.join(', ')}`,
        });
      }
    }

    // 6. Chặn bản dịch ngắn bất thường (nghi tóm tắt hoặc bị cắt cụt)
    const lengthIssue = checkTranslationLengthRatio(field, srcText, outText);
    if (lengthIssue) {
      errors.push(lengthIssue);
    }

    // 7. Đánh dấu cảnh báo nếu nghi mất nghĩa phủ định ("không", "chống chỉ định", "không quá")
    const negationFlags = checkNegationPreservation(field, srcText, outText);
    if (negationFlags.length > 0) {
      warnings.push(...negationFlags);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    needsReview: warnings.some((w) => String(w.code).startsWith('NEGATION_')),
    sanitized,
  };
}

/**
 * Chia mảng thuốc cần dịch thành các lô theo `batchSize` (mặc định 50),
 * đồng thời bỏ qua các thuốc đã có trong DB hoặc trong danh sách `skipIds`.
 */
function buildBatches(docs, options = {}) {
  const batchSize = Math.max(1, Number(options.batchSize) || DEFAULT_BATCH_SIZE);
  const scope = options.scope || 'all'; // 'all' | 'otc' | 'rx'
  const skipIds = options.skipIds instanceof Set ? options.skipIds : new Set();

  const eligible = [];
  const skipped = {
    alreadyInDb: 0,
    alreadyInFile: 0,
    filteredByScope: 0,
    noTranslatableContent: 0,
  };

  for (const doc of docs) {
    const id = String(doc?._id || '');
    if (hasExistingTranslation(doc)) {
      skipped.alreadyInDb += 1;
      continue;
    }
    if (skipIds.has(id)) {
      skipped.alreadyInFile += 1;
      continue;
    }

    const extracted = extractSourceFields(doc);
    if (scope === 'otc' && extracted.isRxStrict) {
      skipped.filteredByScope += 1;
      continue;
    }
    if (scope === 'rx' && !extracted.isRxStrict) {
      skipped.filteredByScope += 1;
      continue;
    }

    if (extracted.fieldsToTranslate.length === 0) {
      skipped.noTranslatableContent += 1;
      continue;
    }

    eligible.push({ doc, extracted });
  }

  const batches = [];
  for (let i = 0; i < eligible.length; i += batchSize) {
    batches.push(eligible.slice(i, i + batchSize));
  }

  return { eligibleCount: eligible.length, skipped, batches };
}

/**
 * Đọc tập `_id` đã dịch từ một file JSON có cấu trúc `{ items: [...] }` hoặc mảng.
 */
function loadExistingIdsFromFile(filePath) {
  const ids = new Set();
  if (!filePath || !fs.existsSync(filePath)) return { ids, items: [] };
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  for (const item of items) {
    if (item && typeof item._id === 'string' && item._id.trim()) {
      ids.add(item._id.trim());
    }
  }
  return { ids, items };
}

/**
 * Xây dựng prompt dịch JSON ngắn gọn, bám sát dữ liệu gốc, cấm tự thêm thông tin y khoa.
 */
function buildTranslationPrompt(extracted) {
  const payload = {};
  for (const field of extracted.fieldsToTranslate) {
    payload[field] = extracted.source[field];
  }

  const systemPrompt = extracted.isRxStrict
    ? [
        'You are a medical translator translating Vietnamese prescription medicine metadata to English.',
        'Translate ONLY the provided keys (`name`, `active_ingredient`). Return strictly valid JSON with those exact keys.',
        'Write `name` in natural pharmaceutical English; NEVER start `name` with "Medicine" or "Drug".',
        'Use preferred terms: "nhức mỏi" = "body aches", "sạm da" = "skin darkening".',
        'Keep ALL numeric strengths, units (mg, mcg, g, ml, IU, %), and brand names accurate. Do NOT leave Vietnamese diacritics.',
        'Do NOT add dosage, indications, contraindications, warnings, or any other medical text.',
      ].join(' ')
    : [
        'You are a medical translator translating Vietnamese OTC medicine records to English.',
        'Translate faithfully WITHOUT summarizing or adding medical claims. Return strictly valid JSON with the EXACT same keys provided.',
        'Write `name` in natural pharmaceutical English; NEVER start `name` with "Medicine" or "Drug".',
        'Use preferred terms: "nhức mỏi" = "body aches", "sạm da" = "skin darkening".',
        'Preserve line breaks (\\n), ALL numbers, strengths, units (mg, mcg, g, ml, IU, %), dosage counts/frequencies, and age ranges exactly.',
        'Do NOT leave Vietnamese diacritics anywhere in the output. Translate Vietnamese manufacturer/origin terms cleanly if present.',
        'For any key omitted in the input, do NOT invent it.',
      ].join(' ');

  return {
    systemPrompt,
    userPrompt: JSON.stringify(payload),
  };
}

/**
 * Gọi API dịch JSON theo provider cấu hình (KHÔNG tự chạy trừ khi truyền `--call-api`).
 */
async function callProviderJson({ provider, systemPrompt, userPrompt, fetchImpl = global.fetch }) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Môi trường Node hiện tại không hỗ trợ fetch');
  }

  const selected = String(provider || 'deepseek').toLowerCase();
  let url = '';
  let headers = { 'Content-Type': 'application/json' };
  let body = {};

  if (selected === 'deepseek') {
    const apiKey = process.env.PHUC_DEEPSEEK_V4_FLASH || process.env.DEEPSEEK_API_KEY;
    if (!apiKey) throw new Error('Thiếu biến môi trường PHUC_DEEPSEEK_V4_FLASH / DEEPSEEK_API_KEY');
    const model = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
    url = 'https://api.deepseek.com/chat/completions';
    headers.Authorization = `Bearer ${apiKey}`;
    body = {
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
  } else if (selected === 'openrouter') {
    const apiKey = process.env.OPEN_ROUTER_API || process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error('Thiếu biến môi trường OPEN_ROUTER_API / OPENROUTER_API_KEY');
    const model = process.env.TRANSLATION_MODEL || 'google/gemini-2.5-flash';
    url = 'https://openrouter.ai/api/v1/chat/completions';
    headers.Authorization = `Bearer ${apiKey}`;
    body = {
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
  } else {
    throw new Error(`Provider không hỗ trợ: '${selected}' (chỉ hỗ trợ 'deepseek' hoặc 'openrouter')`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`API ${selected} trả HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error(`API ${selected} trả response rỗng`);
    return JSON.parse(content);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Kiểm tra lỗi có phải tạm thời (rớt mạng, timeout, HTTP 429/5xx) để retry an toàn.
 */
function isRetryableError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('terminated') ||
    msg.includes('timeout') ||
    msg.includes('abort') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed') ||
    msg.includes('http 429') ||
    msg.includes('http 500') ||
    msg.includes('http 502') ||
    msg.includes('http 503') ||
    msg.includes('http 504')
  );
}

/**
 * Chờ theo mili-giây phục vụ backoff khi retry.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Thực thi translator kèm retry tự động (mặc định tối đa 2 lần thử lại khi lỗi mạng/tạm thời).
 */
async function translateWithRetry(translator, prompt, extracted, doc, options = {}) {
  const maxRetries = options.maxRetries !== undefined ? Math.max(0, Number(options.maxRetries)) : 2;
  const retryDelayMs = options.retryDelayMs !== undefined ? Math.max(0, Number(options.retryDelayMs)) : 1500;
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await translator(prompt, extracted, doc);
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      if (retryDelayMs > 0) {
        await sleep(retryDelayMs * (attempt + 1));
      }
    }
  }
  throw lastError;
}

/**
 * Thực thi luồng dịch theo lô (hỗ trợ concurrency, retry mạng, log tiến độ từng thuốc).
 * Có thể inject `translator` giả khi chạy unit test.
 */
async function runBatchTranslation(docs, options = {}) {
  const batchSize = Math.max(1, Number(options.batchSize) || DEFAULT_BATCH_SIZE);
  const scope = options.scope || 'all';
  const callApi = Boolean(options.callApi);
  const maxBatches = Number(options.maxBatches) > 0 ? Number(options.maxBatches) : Infinity;
  const concurrency = Math.min(8, Math.max(1, Number(options.concurrency) || 3));
  const maxRetries = options.maxRetries !== undefined ? Math.max(0, Number(options.maxRetries)) : 2;
  const retryDelayMs = options.retryDelayMs !== undefined ? Math.max(0, Number(options.retryDelayMs)) : 1500;
  const skipIds = options.skipIds instanceof Set ? options.skipIds : new Set();
  const translator = options.translator;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const plan = buildBatches(docs, { batchSize, scope, skipIds });
  const accepted = [];
  const rejected = [];

  if (!callApi) {
    return {
      mode: 'DRY_RUN',
      batchSize,
      concurrency,
      scope,
      totalDocs: docs.length,
      eligibleCount: plan.eligibleCount,
      batchCount: plan.batches.length,
      skipped: plan.skipped,
      accepted,
      rejected,
    };
  }

  const targetBatches = plan.batches.slice(0, maxBatches);
  for (let bIdx = 0; bIdx < targetBatches.length; bIdx++) {
    const batch = targetBatches[bIdx];
    // Giữ đúng thứ tự item gốc trong lô kể cả khi chạy song song
    const results = new Array(batch.length);
    let cursor = 0;
    let completed = 0;

    async function worker() {
      while (cursor < batch.length) {
        const idx = cursor++;
        const { doc, extracted } = batch[idx];
        const id = String(doc._id);
        const sku = doc.sku || '';
        const originalNameVi = cleanText(doc.name);
        let outcome;
        try {
          const prompt = buildTranslationPrompt(extracted);
          const rawTranslated = await translateWithRetry(translator, prompt, extracted, doc, {
            maxRetries,
            retryDelayMs,
          });
          const check = validateTranslation(extracted, rawTranslated);

          if (!check.ok) {
            outcome = {
              kind: 'rejected',
              record: {
                _id: id,
                sku,
                originalNameVi,
                isRxStrict: extracted.isRxStrict,
                batchIndex: bIdx + 1,
                errors: check.errors,
                warnings: check.warnings,
                rejectedAt: new Date().toISOString(),
              },
            };
          } else {
            // Format tương thích trực tiếp với `import-medicine-translations.js --demo`
            const reviewFlags = check.warnings
              .filter((w) => String(w.code).startsWith('NEGATION_'))
              .map((w) => w.message);
            outcome = {
              kind: 'accepted',
              needsReview: Boolean(check.needsReview),
              record: {
                _id: id,
                sku,
                originalNameVi,
                category: cleanText(doc.category),
                prescription_status: doc.prescription_status === 1 ? 1 : 0,
                isRxStrict: extracted.isRxStrict,
                missingSourceFields: extracted.missingSourceFields,
                ...(check.needsReview ? { needsReview: true, reviewFlags } : {}),
                notes: extracted.isRxStrict
                  ? 'Thuốc kê đơn (Rx strict): chỉ dịch name và active_ingredient.'
                  : check.warnings.length > 0
                  ? check.warnings.map((w) => w.message).join(' | ')
                  : '',
                translation_en: {
                  ...check.sanitized,
                  status: 'DRAFT',
                  reviewedBy: '',
                  reviewedAt: null,
                },
              },
            };
          }
        } catch (err) {
          outcome = {
            kind: 'rejected',
            record: {
              _id: id,
              sku,
              originalNameVi,
              isRxStrict: extracted.isRxStrict,
              batchIndex: bIdx + 1,
              errors: [{ code: 'TRANSLATOR_ERROR', message: err.message }],
              warnings: [],
              rejectedAt: new Date().toISOString(),
            },
          };
        }

        results[idx] = outcome;
        completed += 1;
        if (onProgress) {
          const statusLabel =
            outcome.kind === 'rejected'
              ? `REJECTED (${outcome.record.errors.map((e) => e.code).join(',')})`
              : outcome.needsReview
              ? 'FLAGGED'
              : 'OK';
          onProgress({
            batchIndex: bIdx + 1,
            totalBatches: targetBatches.length,
            completed,
            batchLength: batch.length,
            sku: sku || id,
            statusLabel,
          });
        }
      }
    }

    const workerCount = Math.min(concurrency, batch.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    for (const outcome of results) {
      if (outcome.kind === 'accepted') accepted.push(outcome.record);
      else rejected.push(outcome.record);
    }

    if (typeof options.onBatchComplete === 'function') {
      await options.onBatchComplete({
        batchIndex: bIdx + 1,
        totalBatches: targetBatches.length,
        accepted,
        rejected,
      });
    }
  }

  return {
    mode: 'CALL_API',
    batchSize,
    concurrency,
    scope,
    totalDocs: docs.length,
    eligibleCount: plan.eligibleCount,
    batchCount: plan.batches.length,
    processedBatches: targetBatches.length,
    skipped: plan.skipped,
    accepted,
    rejected,
  };
}

/**
 * Ghi file JSON tổng hợp đầu ra theo format tương thích `import-medicine-translations.js --demo`.
 */
function saveOutputFiles({ outputFile, rejectedFile, existingAccepted, newAccepted, newRejected, dbLabel }) {
  const mergedMap = new Map();
  for (const item of existingAccepted || []) {
    if (item && item._id) mergedMap.set(item._id, item);
  }
  for (const item of newAccepted || []) {
    if (item && item._id) mergedMap.set(item._id, item);
  }
  const mergedItems = Array.from(mergedMap.values());

  const outDir = path.dirname(outputFile);
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  fs.writeFileSync(
    outputFile,
    JSON.stringify(
      {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        sourceDatabase: dbLabel || 'wdp301_inventory.medicines (read-only)',
        statusSummary: {
          total: mergedItems.length,
          draft: mergedItems.filter((i) => i.translation_en?.status === 'DRAFT').length,
          approved: mergedItems.filter((i) => i.translation_en?.status === 'APPROVED').length,
          rejected: mergedItems.filter((i) => i.translation_en?.status === 'REJECTED').length,
          needsReviewFlagged: mergedItems.filter((i) => Boolean(i.needsReview)).length,
        },
        items: mergedItems,
      },
      null,
      2,
    ),
    'utf8',
  );

  const rejDir = path.dirname(rejectedFile);
  if (!fs.existsSync(rejDir)) fs.mkdirSync(rejDir, { recursive: true });
  let prevRejected = [];
  if (fs.existsSync(rejectedFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(rejectedFile, 'utf8'));
      if (Array.isArray(parsed?.items)) prevRejected = parsed.items;
    } catch {
      prevRejected = [];
    }
  }
  fs.writeFileSync(
    rejectedFile,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        totalRejected: prevRejected.length + (newRejected?.length || 0),
        items: [...prevRejected, ...(newRejected || [])],
      },
      null,
      2,
    ),
    'utf8',
  );
}

/**
 * Phân tích đối số dòng lệnh (mặc định an toàn: KHÔNG gọi API, KHÔNG ghi DB).
 */
function parseCliArgs(argv) {
  const args = {
    callApi: false,
    provider: 'deepseek',
    scope: 'all',
    batchSize: DEFAULT_BATCH_SIZE,
    maxBatches: 0,
    concurrency: 3,
    outputFile: DEFAULT_OUTPUT_FILE,
    rejectedFile: DEFAULT_REJECTED_FILE,
    skipFiles: [DEFAULT_EXISTING_DRAFT],
    uriEnv: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--call-api') args.callApi = true;
    else if (token === '--dry-run') args.callApi = false;
    else if (token === '--provider' && argv[i + 1]) args.provider = argv[++i].trim().toLowerCase();
    else if (token === '--scope' && argv[i + 1]) args.scope = argv[++i].trim().toLowerCase();
    else if (token === '--batch-size' && argv[i + 1]) args.batchSize = Math.max(1, Number(argv[++i]) || DEFAULT_BATCH_SIZE);
    else if (token === '--max-batches' && argv[i + 1]) args.maxBatches = Math.max(0, Number(argv[++i]) || 0);
    else if (token === '--concurrency' && argv[i + 1]) args.concurrency = Math.min(8, Math.max(1, Number(argv[++i]) || 3));
    else if (token === '--out' && argv[i + 1]) args.outputFile = path.resolve(process.cwd(), argv[++i]);
    else if (token === '--rejected' && argv[i + 1]) args.rejectedFile = path.resolve(process.cwd(), argv[++i]);
    else if (token === '--skip-file' && argv[i + 1]) args.skipFiles.push(path.resolve(process.cwd(), argv[++i]));
    else if (token === '--uri-env' && argv[i + 1]) args.uriEnv = argv[++i].trim();
  }

  return args;
}

async function runCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

  const { uriEnvKey, uri, dbName } = resolveMongoConnection(process.env, args.uriEnv);
  if (!uri) {
    throw new Error(`Thiếu biến môi trường ${uriEnvKey} để đọc danh sách thuốc.`);
  }

  // Gom _id đã có từ file output hiện tại (resumable) và các file draft bỏ qua
  const existingOut = loadExistingIdsFromFile(args.outputFile);
  const skipIds = new Set(existingOut.ids);
  for (const sf of args.skipFiles) {
    const loaded = loadExistingIdsFromFile(sf);
    for (const id of loaded.ids) skipIds.add(id);
  }

  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  try {
    await client.connect();
    const docs = await client
      .db(dbName)
      .collection('medicines')
      .find(
        {},
        {
          projection: {
            _id: 1,
            sku: 1,
            name: 1,
            category: 1,
            prescription_status: 1,
            drug_classification: 1,
            active_ingredient: 1,
            cong_dung: 1,
            cach_dung: 1,
            chong_chi_dinh: 1,
            tac_dung_phu: 1,
            canh_bao: 1,
            thong_tin_chi_tiet: 1,
            translation_en: 1,
          },
        },
      )
      .toArray();

    const dbLabel = `${dbName || 'wdp301_inventory'}.medicines (read-only @ ${extractSafeDbHost(uri)})`;
    console.log(`🗄️  DB (CHỈ ĐỌC): ${dbLabel}`);
    console.log(
      `🧭 Chế độ: ${args.callApi ? `CALL_API (${args.provider})` : 'DRY-RUN (KHÔNG gọi API, KHÔNG ghi file)'} | Scope: ${args.scope} | Lô: ${args.batchSize} thuốc`,
    );

    const summary = await runBatchTranslation(docs, {
      batchSize: args.batchSize,
      scope: args.scope,
      callApi: args.callApi,
      maxBatches: args.maxBatches,
      concurrency: args.concurrency,
      maxRetries: 2,
      skipIds,
      translator: async ({ systemPrompt, userPrompt }) =>
        callProviderJson({ provider: args.provider, systemPrompt, userPrompt }),
      onProgress: ({ batchIndex, totalBatches, completed, batchLength, sku, statusLabel }) => {
        console.log(`  [Lô ${batchIndex}/${totalBatches} | ${completed}/${batchLength}] ${statusLabel} - ${sku}`);
      },
      onBatchComplete: async ({ batchIndex, totalBatches, accepted, rejected }) => {
        saveOutputFiles({
          outputFile: args.outputFile,
          rejectedFile: args.rejectedFile,
          existingAccepted: existingOut.items,
          newAccepted: accepted,
          newRejected: rejected,
          dbLabel,
        });
        console.log(
          `  ✅ Lưu checkpoint lô ${batchIndex}/${totalBatches} (hợp lệ: ${accepted.length}, loại: ${rejected.length})`,
        );
      },
    });

    console.log(
      `📊 Tổng DB: ${summary.totalDocs} | Cần dịch: ${summary.eligibleCount} (${summary.batchCount} lô) | Bỏ qua DB: ${summary.skipped.alreadyInDb} | Bỏ qua file: ${summary.skipped.alreadyInFile} | Lọc scope: ${summary.skipped.filteredByScope} | Trống gốc: ${summary.skipped.noTranslatableContent}`,
    );

    if (args.callApi) {
      console.log(`📦 Hoàn tất ${summary.processedBatches} lô -> Hợp lệ: ${summary.accepted.length} | Bị loại: ${summary.rejected.length}`);
      console.log(`📄 File hợp lệ: ${args.outputFile}`);
      console.log(`📝 Log bị loại: ${args.rejectedFile}`);
      console.log(`💡 Kiểm tra lại rồi nạp bằng: node scripts/import-medicine-translations.js --file "${args.outputFile}" --demo`);
    } else {
      console.log('✅ Hoàn tất DRY-RUN. Không gọi API dịch và không ghi Database.');
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error('❌ Lỗi khi chạy translate-medicines-batch:', err.message);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_BATCH_SIZE,
  RX_ALLOWED_FIELDS,
  VIETNAMESE_CHAR_REGEX,
  isRxMedicine,
  hasExistingTranslation,
  extractSourceFields,
  extractStrengthTokens,
  normalizeDosageWordsForCheck,
  extractDosageNumbers,
  extractAgeTokens,
  checkTranslationLengthRatio,
  checkNegationPreservation,
  isRetryableError,
  translateWithRetry,
  validateTranslation,
  buildBatches,
  loadExistingIdsFromFile,
  buildTranslationPrompt,
  callProviderJson,
  runBatchTranslation,
  saveOutputFiles,
  parseCliArgs,
};
