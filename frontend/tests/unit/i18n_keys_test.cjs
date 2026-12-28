/**
 * =========================================================================
 * BÀI KIỂM THỬ HỆ THỐNG I18N (SO KHỚP KEY VI/EN, FORMAT INTL, NHẬN DIỆN NGÔN NGỮ)
 * Tuân thủ quy chuẩn Test-Coupled Mandate (Playbook v2.0 & sep.md)
 * Đầy đủ 3 nhóm giá trị chuẩn:
 * 1. [Normal Values]  So khớp bộ key, placeholder interpolation, format Intl chuẩn
 * 2. [Boundary Values] Giá trị biên 0, ngày rỗng, ngôn ngữ trình duyệt đa dạng, fallback mã lỗi
 * 3. [Abnormal Values] Dữ liệu dị thường, null/undefined, JSON thiếu key hoặc sai kiểu
 * =========================================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('esbuild');

const LOCALES_ROOT = path.resolve(__dirname, '../../src/i18n/locales');
const VI_DIR = path.join(LOCALES_ROOT, 'vi');
const EN_DIR = path.join(LOCALES_ROOT, 'en');

/**
 * Thu thập đệ quy toàn bộ key lá (dạng a.b.c) cùng giá trị từ object JSON.
 */
function flattenLocale(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenLocale(v, fullKey, out);
    } else {
      out[fullKey] = v;
    }
  }
  return out;
}

/**
 * Trích xuất danh sách biến nội suy {{variable}} đã sắp xếp để đối chiếu giữa VI và EN.
 */
function extractPlaceholders(str) {
  if (typeof str !== 'string') return [];
  const matches = [...str.matchAll(/\{\{\s*([^},\s]+)[^}]*\}\}/g)].map((m) => m[1]);
  return [...new Set(matches)].sort();
}

/**
 * Kiểm tra song song hai bộ key giữa VI và EN cho mọi namespace.
 */
function compareLocaleObjects(viObj, enObj, nsName) {
  const viFlat = flattenLocale(viObj);
  const enFlat = flattenLocale(enObj);
  const viKeys = Object.keys(viFlat).sort();
  const enKeys = Object.keys(enFlat).sort();

  const missingInEn = viKeys.filter((k) => !(k in enFlat));
  const missingInVi = enKeys.filter((k) => !(k in viFlat));
  const emptyValues = [];
  const nonStringValues = [];
  const placeholderMismatch = [];

  for (const k of viKeys) {
    if (typeof viFlat[k] !== 'string') nonStringValues.push(`vi:${nsName}:${k}`);
    else if (viFlat[k].trim() === '') emptyValues.push(`vi:${nsName}:${k}`);
  }
  for (const k of enKeys) {
    if (typeof enFlat[k] !== 'string') nonStringValues.push(`en:${nsName}:${k}`);
    else if (enFlat[k].trim() === '') emptyValues.push(`en:${nsName}:${k}`);
  }
  for (const k of viKeys) {
    if (!(k in enFlat)) continue;
    const viVars = extractPlaceholders(viFlat[k]).join(',');
    const enVars = extractPlaceholders(enFlat[k]).join(',');
    if (viVars !== enVars) {
      placeholderMismatch.push(`${nsName}:${k} (vi:[${viVars}] != en:[${enVars}])`);
    }
  }

  return { missingInEn, missingInVi, emptyValues, nonStringValues, placeholderMismatch, count: viKeys.length };
}

/**
 * Biên dịch file TS thuần trong src/i18n/ sang CJS để kiểm thử trực tiếp mã nguồn thật.
 */
function loadTsModule(relPath, extraGlobals = {}) {
  const filePath = path.resolve(__dirname, '../../src', relPath);
  const source = fs.readFileSync(filePath, 'utf8');
  const transformed = esbuild.transformSync(source, {
    loader: 'ts',
    format: 'cjs',
    target: 'es2020',
  });
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    Intl,
    Date,
    Number,
    Array,
    String,
    Object,
    Set,
    ...extraGlobals,
  };
  vm.runInNewContext(transformed.code, sandbox, { filename: relPath });
  return mod.exports;
}

const formatMod = loadTsModule('i18n/format.ts');

// Lấy hàm resolveBrowserLanguage trực tiếp từ index.ts bằng regex đơn giản để tránh side-effect React/DOM
function loadResolveBrowserLanguage() {
  const indexSrc = fs.readFileSync(path.resolve(__dirname, '../../src/i18n/index.ts'), 'utf8');
  const match = indexSrc.match(/export function resolveBrowserLanguage[\s\S]*?\n\}/);
  assert.ok(match, 'Phải tồn tại hàm resolveBrowserLanguage trong src/i18n/index.ts');
  const transformed = esbuild.transformSync(match[0], {
    loader: 'ts',
    format: 'cjs',
    target: 'es2020',
  });
  const mod = { exports: {} };
  vm.runInNewContext(transformed.code, { module: mod, exports: mod.exports, Array });
  return mod.exports.resolveBrowserLanguage;
}

const resolveBrowserLanguage = loadResolveBrowserLanguage();

// =========================================================================
// 1. [Normal Values] - So khớp toàn bộ namespace VI / EN & format chuẩn
// =========================================================================
console.log('--- 1. [Normal Values] Kiểm tra bộ key VI/EN và format Intl ---');

const viFiles = fs.readdirSync(VI_DIR).filter((f) => f.endsWith('.json')).sort();
const enFiles = fs.readdirSync(EN_DIR).filter((f) => f.endsWith('.json')).sort();

assert.deepStrictEqual(
  viFiles,
  enFiles,
  `Danh sách file namespace phải khớp nhau! vi=[${viFiles.join(',')}] en=[${enFiles.join(',')}]`,
);
assert.ok(viFiles.includes('common.json'), 'Bắt buộc phải có namespace common.json');

let totalKeys = 0;
for (const file of viFiles) {
  const nsName = file.replace(/\.json$/, '');
  const viJson = JSON.parse(fs.readFileSync(path.join(VI_DIR, file), 'utf8'));
  const enJson = JSON.parse(fs.readFileSync(path.join(EN_DIR, file), 'utf8'));
  const res = compareLocaleObjects(viJson, enJson, nsName);

  assert.deepStrictEqual(res.missingInEn, [], `Namespace "${nsName}" thiếu key bên EN: ${res.missingInEn.join(', ')}`);
  assert.deepStrictEqual(res.missingInVi, [], `Namespace "${nsName}" thiếu key bên VI: ${res.missingInVi.join(', ')}`);
  assert.deepStrictEqual(res.emptyValues, [], `Phát hiện chuỗi rỗng: ${res.emptyValues.join(', ')}`);
  assert.deepStrictEqual(res.nonStringValues, [], `Phát hiện giá trị không phải string: ${res.nonStringValues.join(', ')}`);
  assert.deepStrictEqual(res.placeholderMismatch, [], `Lệch biến {{...}}: ${res.placeholderMismatch.join(', ')}`);
  totalKeys += res.count;
}
console.log(`PASS [Normal] Đã khớp ${totalKeys} key trên ${viFiles.length} namespace (${viFiles.join(', ')}).`);

// Format số & tiền VND giữ nguyên đơn vị VND
assert.ok(formatMod.formatVND(150000, 'vi').includes('150.000'));
assert.ok(formatMod.formatVND(150000, 'en').includes('150,000'));
assert.ok(/₫|VND/.test(formatMod.formatVND(150000, 'en')));
assert.strictEqual(formatMod.formatNumber(1234567, 'vi'), '1.234.567');
assert.strictEqual(formatMod.formatNumber(1234567, 'en'), '1,234,567');
console.log('PASS [Normal] Định dạng số và tiền tệ VND bằng Intl đúng theo từng ngôn ngữ.');

// =========================================================================
// 2. [Boundary Values] - Giá trị biên 0, nhận diện trình duyệt, date biên
// =========================================================================
console.log('\n--- 2. [Boundary Values] Kiểm tra giá trị biên ---');

assert.strictEqual(resolveBrowserLanguage('vi'), 'vi');
assert.strictEqual(resolveBrowserLanguage('vi-VN'), 'vi');
assert.strictEqual(resolveBrowserLanguage(['vi-VN', 'en-US']), 'vi');
assert.strictEqual(resolveBrowserLanguage('en'), 'en');
assert.strictEqual(resolveBrowserLanguage('en-US'), 'en');
assert.strictEqual(resolveBrowserLanguage('fr-FR'), 'en');
assert.strictEqual(resolveBrowserLanguage('ja-JP'), 'en');
assert.strictEqual(resolveBrowserLanguage(['ko-KR', 'vi-VN']), 'en');
assert.strictEqual(resolveBrowserLanguage([]), 'vi');
assert.strictEqual(resolveBrowserLanguage(''), 'vi');
assert.ok(formatMod.formatVND(0, 'vi').includes('0'));
assert.ok(formatMod.formatVND(0, 'en').includes('0'));
assert.strictEqual(formatMod.formatDate('2026-12-26T00:00:00Z', 'vi').includes('2026'), true);
assert.strictEqual(formatMod.formatDate('2026-12-26T00:00:00Z', 'en').includes('2026'), true);
assert.strictEqual(formatMod.formatDate(null, 'vi'), '—');
assert.strictEqual(formatMod.formatDate('', 'en'), '—');
console.log('PASS [Boundary] Nhận diện ngôn ngữ trình duyệt và định dạng biên 0 / rỗng chính xác.');

// =========================================================================
// 3. [Abnormal Values] - Dữ liệu dị thường, lệch key/placeholder, null/NaN
// =========================================================================
console.log('\n--- 3. [Abnormal Values] Kiểm tra phát hiện lỗi & dữ liệu dị thường ---');

const brokenCheck = compareLocaleObjects(
  { cart: { add: 'Thêm {{count}} sản phẩm', onlyVi: 'Riêng VI' } },
  { cart: { add: 'Add items', onlyEn: 'Only EN', empty: '   ' } },
  'sample',
);
assert.deepStrictEqual(brokenCheck.missingInEn, ['cart.onlyVi']);
assert.deepStrictEqual(brokenCheck.missingInVi, ['cart.empty', 'cart.onlyEn']);
assert.strictEqual(brokenCheck.emptyValues.includes('en:sample:cart.empty'), true);
assert.strictEqual(brokenCheck.placeholderMismatch.length, 1);

assert.strictEqual(resolveBrowserLanguage(null), 'vi');
assert.strictEqual(resolveBrowserLanguage(undefined), 'vi');
assert.strictEqual(formatMod.normalizeSupportedLng('de-DE'), 'vi');
assert.strictEqual(formatMod.normalizeSupportedLng(undefined), 'vi');
assert.strictEqual(formatMod.formatDate('invalid-date', 'en'), '—');
assert.strictEqual(formatMod.formatDateTime('invalid-date', 'vi'), '—');
assert.strictEqual(formatMod.formatNumber(NaN, 'en'), '0');
assert.ok(formatMod.formatVND(Number.POSITIVE_INFINITY, 'vi').includes('0'));

// Đảm bảo cấu hình i18n có fallbackLng = 'vi' và không auto-chuyển sai ngôn ngữ hỗ trợ
const indexContent = fs.readFileSync(path.resolve(__dirname, '../../src/i18n/index.ts'), 'utf8');
assert.ok(indexContent.includes("fallbackLng: 'vi'"), 'Phải cấu hình fallbackLng là vi');
assert.ok(indexContent.includes("order: ['localStorage', 'browserViOrEn']"), 'Phải ưu tiên localStorage trước browserViOrEn');
assert.ok(indexContent.includes('document.documentElement.lang'), 'Phải cập nhật <html lang>');

// Đảm bảo LanguageSwitcher có aria-label
const switcherContent = fs.readFileSync(path.resolve(__dirname, '../../src/components/common/LanguageSwitcher.tsx'), 'utf8');
assert.ok(switcherContent.includes('aria-label='), 'LanguageSwitcher bắt buộc phải có aria-label');
assert.ok(switcherContent.includes('aria-pressed='), 'LanguageSwitcher nên có aria-pressed');

console.log('PASS [Abnormal] Phát hiện lệch key, placeholder, dữ liệu dị thường và cấu hình i18n đều đạt.');
console.log('\n====================================================================');
console.log('✅ TOÀN BỘ BÀI KIỂM THỬ I18N ĐỀU PASS!');
console.log('====================================================================');
