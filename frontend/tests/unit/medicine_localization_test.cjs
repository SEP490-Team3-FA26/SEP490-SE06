/**
 * =========================================================================
 * BÀI KIỂM THỬ BẢN ĐỊA HÓA DỮ LIỆU THUỐC (medicineLocalization.ts)
 * Đầy đủ 3 nhóm giá trị chuẩn:
 * 1. [Normal Values]   Trạng thái APPROVED, bảng ánh xạ chung xuất xứ/dạng bào chế/quy cách/đơn vị
 * 2. [Boundary Values] Thuốc chưa có bản dịch, DRAFT, khoảng trắng, quy cách số ít/số nhiều
 * 3. [Abnormal Values] Trạng thái REJECTED, thiếu status, null/undefined, giá trị chưa ánh xạ
 * =========================================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('esbuild');

function loadLocalizationModule() {
  const filePath = path.resolve(__dirname, '../../src/i18n/medicineLocalization.ts');
  const source = fs.readFileSync(filePath, 'utf8');
  const transformed = esbuild.transformSync(source, {
    loader: 'ts',
    format: 'cjs',
    target: 'es2020',
  });
  const mod = { exports: {} };
  vm.runInNewContext(
    transformed.code,
    { module: mod, exports: mod.exports, Set, Object, Number, String, Array, Boolean },
    { filename: 'medicineLocalization.ts' },
  );
  return mod.exports;
}

const loc = loadLocalizationModule();

const approvedMedicine = {
  name: 'Panadol Extra Đỏ',
  active_ingredient: 'Paracetamol, Caffeine',
  cong_dung: 'Giảm đau, hạ sốt',
  cach_dung: 'Uống 1-2 viên mỗi 4-6 giờ',
  chong_chi_dinh: 'Mẫn cảm với paracetamol',
  tac_dung_phu: 'Hiếm gặp dị ứng da',
  canh_bao: 'Không dùng quá 8 viên/ngày',
  translation_en: {
    name: 'Panadol Extra Red',
    active_ingredient: 'Paracetamol, Caffeine',
    cong_dung: 'Relieves mild to moderate pain and fever.',
    cach_dung: 'Take 1-2 tablets every 4-6 hours.',
    chong_chi_dinh: 'Hypersensitivity to paracetamol.',
    tac_dung_phu: 'Rare allergic skin reactions.',
    canh_bao: 'Do not exceed 8 tablets daily.',
    status: 'APPROVED',
  },
};

// =========================================================================
// 1. [Normal Values]
// =========================================================================
console.log('--- 1. [Normal Values] ---');

assert.strictEqual(
  loc.EN_UNAVAILABLE_NOTE,
  'English information not yet available, please ask our pharmacist',
);
assert.strictEqual(loc.getEnglishSubtitle(approvedMedicine, 'en'), 'Panadol Extra Red');
assert.strictEqual(loc.getEnglishSubtitle(approvedMedicine, 'vi'), null);
const resEn = loc.getLocalizedMedicineField(approvedMedicine, 'cong_dung', 'en');
assert.strictEqual(resEn.text, 'Relieves mild to moderate pain and fever.');
assert.strictEqual(resEn.isFallbackToVi, false);
const resVi = loc.getLocalizedMedicineField(approvedMedicine, 'cong_dung', 'vi');
assert.strictEqual(resVi.text, 'Giảm đau, hạ sốt');
assert.strictEqual(resVi.isFallbackToVi, false);
assert.strictEqual(loc.hasMissingApprovedEnglishInfo(approvedMedicine, 'en'), false);
assert.strictEqual(loc.translateOrigin('Việt Nam', 'en'), 'Vietnam');
assert.strictEqual(loc.translateOrigin('Hoa Kỳ', 'en'), 'United States');
assert.strictEqual(loc.translateOrigin('Việt Nam', 'vi'), 'Việt Nam');
assert.strictEqual(loc.translateDosageForm('Viên nén bao phim', 'en'), 'Film-coated tablet');
assert.strictEqual(loc.translateUnit('Hộp', 'en'), 'Box');
assert.strictEqual(loc.translateUnit('Vỉ', 'en'), 'Blister');
assert.strictEqual(loc.translateUnit('Viên', 'en'), 'Tablet');
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 10 vỉ x 10 viên', 'en'),
  'Box of 10 blisters x 10 tablets',
);
assert.strictEqual(loc.translatePackagingSpec('Hộp 30 viên', 'en'), 'Box of 30 tablets');
assert.strictEqual(loc.translatePackagingSpec('Chai 100ml', 'en'), 'Bottle 100ml');
console.log('PASS [Normal] Bản EN đã APPROVED và bảng ánh xạ chung hoạt động chính xác.');

// =========================================================================
// 2. [Boundary Values]
// =========================================================================
console.log('\n--- 2. [Boundary Values] ---');

const draftMedicine = {
  ...approvedMedicine,
  translation_en: {
    ...approvedMedicine.translation_en,
    status: 'DRAFT',
  },
};
assert.strictEqual(loc.getEnglishSubtitle(draftMedicine, 'en'), null);
const resDraft = loc.getLocalizedMedicineField(draftMedicine, 'cong_dung', 'en');
assert.strictEqual(resDraft.text, 'Giảm đau, hạ sốt');
assert.strictEqual(resDraft.isFallbackToVi, true);
assert.strictEqual(loc.hasMissingApprovedEnglishInfo(draftMedicine, 'en'), true);
assert.strictEqual(loc.translatePackagingSpec('Hộp 1 vỉ x 1 viên', 'en'), 'Box of 1 blister x 1 tablet');
assert.strictEqual(loc.translatePackagingSpec('Hộp 20 gói x 3g', 'en'), 'Box of 20 sachets x 3g');
assert.strictEqual(loc.translateOrigin('pháp', 'en'), 'France');
assert.strictEqual(loc.translateDosageForm('', 'en'), '');
console.log('PASS [Boundary] DRAFT fallback sang VI có cờ cảnh báo và xử lý số ít/số nhiều đúng.');

// =========================================================================
// 3. [Abnormal Values]
// =========================================================================
console.log('\n--- 3. [Abnormal Values] ---');

const rejectedMedicine = {
  ...approvedMedicine,
  translation_en: {
    name: 'Rejected Subtitle',
    cong_dung: 'Should not appear',
    status: 'REJECTED',
  },
};
assert.strictEqual(loc.getEnglishSubtitle(rejectedMedicine, 'en'), null);
const resRejected = loc.getLocalizedMedicineField(rejectedMedicine, 'cong_dung', 'en');
assert.strictEqual(resRejected.text, 'Giảm đau, hạ sốt');
assert.strictEqual(resRejected.isFallbackToVi, true);
const resNull = loc.getLocalizedMedicineField(null, 'cong_dung', 'en');
assert.strictEqual(resNull.text, '');
assert.strictEqual(resNull.isFallbackToVi, true);
assert.strictEqual(loc.translateOrigin('Wakanda', 'en'), 'Wakanda');
assert.strictEqual(loc.translateDosageForm('Dạng bào chế lạ', 'en'), 'Dạng bào chế lạ');
assert.strictEqual(loc.translateUnit('Đơn vị lạ', 'en'), 'Đơn vị lạ');
assert.strictEqual(loc.translatePackagingSpec('Đóng gói đặc biệt theo yêu cầu', 'en'), 'Đóng gói đặc biệt theo yêu cầu');

const unmapped = loc.getUnmappedMedicineTerms();
assert.ok(unmapped.origin.includes('Wakanda'));
assert.ok(unmapped.dosageForm.includes('Dạng bào chế lạ'));
assert.ok(unmapped.unit.includes('Đơn vị lạ'));
assert.ok(unmapped.packaging.includes('Đóng gói đặc biệt theo yêu cầu'));
console.log('PASS [Abnormal] REJECTED bị chặn, giá trị chưa ánh xạ được giữ nguyên và ghi nhận đầy đủ.');

console.log('\n====================================================================');
console.log('✅ TOÀN BỘ BÀI KIỂM THỬ MEDICINE LOCALIZATION ĐỀU PASS!');
console.log('====================================================================');
