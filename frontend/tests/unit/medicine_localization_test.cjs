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
assert.strictEqual(
  loc.EN_FIELD_NOT_AVAILABLE,
  'Not available, please ask our pharmacist',
);
assert.strictEqual(
  loc.EN_DEMO_DISCLAIMER,
  'Sample translation for a student project, not reviewed by a pharmacist.',
);
assert.strictEqual(loc.DEMO_UNREVIEWED_MARKER, 'DEMO-UNREVIEWED');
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
assert.strictEqual(loc.translateOrigin('Hoa Kì', 'en'), 'United States');
assert.strictEqual(loc.translateOrigin('Thuỵ Sĩ', 'en'), 'Switzerland');
assert.strictEqual(loc.translateOrigin('Cộng hòa Liên bang Đức', 'en'), 'Germany');
assert.strictEqual(loc.translateOrigin('VN', 'en'), 'Vietnam');
assert.strictEqual(loc.translateOrigin('Việt Nam', 'vi'), 'Việt Nam');
assert.strictEqual(loc.translateDosageForm('Viên nén bao phim', 'en'), 'Film-coated tablet');
assert.strictEqual(loc.translateDosageForm('Viên nén phân tán', 'en'), 'Dispersible tablet');
assert.strictEqual(loc.translateDosageForm('Bột pha hỗn dịch uống', 'en'), 'Powder for oral suspension');
assert.strictEqual(loc.translateDosageForm('Viên đặt âm đạo', 'en'), 'Vaginal suppository');
assert.strictEqual(loc.translateDosageForm('Dạng bột', 'en'), 'Powder');
assert.strictEqual(loc.translateDosageForm('Dung dịch súc họng súc miệng', 'en'), 'Gargle & mouthwash solution');
assert.strictEqual(loc.translateDosageForm('Dung dịch nhỏ', 'en'), 'Oral drops');
assert.strictEqual(loc.translateUnit('Hộp', 'en'), 'Box');
assert.strictEqual(loc.translateUnit('Vỉ', 'en'), 'Blister');
assert.strictEqual(loc.translateUnit('Viên', 'en'), 'Tablet');
assert.strictEqual(loc.translateUnit('Tép', 'en'), 'Unit-dose vial');
assert.strictEqual(loc.translateUnit('Que', 'en'), 'Strip');
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 10 vỉ x 10 viên', 'en'),
  'Box of 10 blisters x 10 tablets',
);
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 10 tép x 5ml', 'en'),
  'Box of 10 unit-dose vials x 5ml',
);
assert.strictEqual(loc.translatePackagingSpec('Hộp 30 viên', 'en'), 'Box of 30 tablets');
assert.strictEqual(loc.translatePackagingSpec('Tuýp 10 viên', 'en'), 'Tube of 10 tablets');
assert.strictEqual(loc.translatePackagingSpec('Hộp 50 chiếc', 'en'), 'Box of 50 pieces');
assert.strictEqual(loc.translatePackagingSpec('Hộp 20 viên nang mềm', 'en'), 'Box of 20 soft capsules');
assert.strictEqual(loc.translatePackagingSpec('Chai 100ml', 'en'), 'Bottle 100ml');
assert.strictEqual(loc.translatePackagingSpec('Hộp x 11ml', 'en'), 'Box 11ml');
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 2 Vỉ x 10 Ống X 5ml', 'en'),
  'Box of 2 blisters x 10 ampoules x 5ml',
);
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 2 Gói x 10 Miếng', 'en'),
  'Box of 2 sachets x 10 patches',
);
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 12 Túi x 3 Miếng', 'en'),
  'Box of 12 pouches x 3 patches',
);
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 1 Gói x 1 Miếng', 'en'),
  'Box of 1 sachet x 1 patch',
);
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 2 Túi x 5 Gói', 'en'),
  'Box of 2 pouches x 5 sachets',
);
assert.strictEqual(
  loc.translatePackagingSpec('Hộp 2 Gói x 10 Miếng', 'vi'),
  'Hộp 2 Gói x 10 Miếng',
);
assert.strictEqual(loc.translateUnitOrPackaging('Hộp', 'en'), 'Box');
assert.strictEqual(loc.translateUnitOrPackaging('Hộp 15 vỉ', 'en'), 'Box of 15 blisters');
assert.strictEqual(loc.translateUnitOrPackaging('Tuýp 10 viên', 'en'), 'Tube of 10 tablets');
assert.strictEqual(loc.translateUnitOrPackaging('Lọ 400 viên', 'en'), 'Bottle of 400 tablets');
assert.strictEqual(loc.translateUnitOrPackaging('Hộp 30 gói', 'en'), 'Box of 30 sachets');
assert.strictEqual(loc.translateCategory('Thuốc dị ứng', 'en'), 'Allergy relief');
assert.strictEqual(loc.translateCategory('Thuốc dị ứng', 'vi'), 'Thuốc dị ứng');
assert.strictEqual(loc.translateCategory('Thuốc tiêu hoá', 'en'), 'Digestive health');
assert.strictEqual(loc.translateCategory('Thuốc tiêu hóa', 'en'), 'Digestive health');
assert.strictEqual(loc.translateCategory('Thuốc giảm đau hạ sốt', 'en'), 'Pain & fever relief');
assert.strictEqual(loc.translateCategory('Thuốc dạ dày, tiêu hóa', 'en'), 'Stomach & digestive care');
assert.strictEqual(loc.translateCategory('Thuốc bổ sung vitamin và khoáng chất', 'en'), 'Vitamins & minerals');
assert.strictEqual(loc.translateCategory('Thuốc trị tiêu chảy', 'en'), 'Diarrhea relief');
assert.strictEqual(loc.translateCategory('Thuốc sát khuẩn', 'en'), 'Antiseptics');
assert.strictEqual(loc.translateCategory('Viên ngậm trị ho, viêm họng', 'en'), 'Cough & sore throat lozenges');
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
assert.strictEqual(loc.isDemoEnglishTranslation(draftMedicine), false);
assert.strictEqual(loc.getEnglishSubtitle(draftMedicine, 'en'), null);
const resDraft = loc.getLocalizedMedicineField(draftMedicine, 'cong_dung', 'en');
assert.strictEqual(resDraft.text, 'Giảm đau, hạ sốt');
assert.strictEqual(resDraft.isFallbackToVi, true);
assert.strictEqual(resDraft.isDemo, false);
assert.strictEqual(loc.hasMissingApprovedEnglishInfo(draftMedicine, 'en'), true);

// Bản demo đồ án: DRAFT + reviewedBy === 'DEMO-UNREVIEWED' được hiển thị kèm cờ isDemo
const demoMedicine = {
  ...approvedMedicine,
  translation_en: {
    ...approvedMedicine.translation_en,
    chong_chi_dinh: '',
    status: 'DRAFT',
    reviewedBy: 'DEMO-UNREVIEWED',
  },
};
assert.strictEqual(loc.isDemoEnglishTranslation(demoMedicine), true);
assert.strictEqual(loc.getApprovedEnglishTranslation(demoMedicine), null);
assert.strictEqual(loc.getEnglishSubtitle(demoMedicine, 'en'), 'Panadol Extra Red');
const resDemo = loc.getLocalizedMedicineField(demoMedicine, 'cong_dung', 'en');
assert.strictEqual(resDemo.text, 'Relieves mild to moderate pain and fever.');
assert.strictEqual(resDemo.isFallbackToVi, false);
assert.strictEqual(resDemo.isDemo, true);
const resDemoEmpty = loc.getLocalizedMedicineField(demoMedicine, 'chong_chi_dinh', 'en');
assert.strictEqual(resDemoEmpty.text, '');
assert.strictEqual(resDemoEmpty.isFallbackToVi, false);
assert.strictEqual(resDemoEmpty.isDemo, true);
assert.strictEqual(loc.translatePackagingSpec('Hộp 1 vỉ x 1 viên', 'en'), 'Box of 1 blister x 1 tablet');
assert.strictEqual(loc.translatePackagingSpec('Hộp 20 gói x 3g', 'en'), 'Box of 20 sachets x 3g');
assert.strictEqual(loc.translateOrigin('pháp', 'en'), 'France');
assert.strictEqual(loc.translateDosageForm('', 'en'), '');
assert.strictEqual(loc.translateUnitOrPackaging('Hộp 15 vỉ', 'vi'), 'Hộp 15 vỉ');
assert.strictEqual(loc.translateUnitOrPackaging('  ', 'en'), '');
assert.strictEqual(loc.translateCategory('thuốc dị ứng', 'en'), 'Allergy relief');
assert.strictEqual(loc.translateCategory('  ', 'en'), '');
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
assert.strictEqual(loc.translateUnitOrPackaging('Đơn vị rất lạ', 'en'), 'Đơn vị rất lạ');
assert.strictEqual(loc.translatePackagingSpec('Đóng gói đặc biệt theo yêu cầu', 'en'), 'Đóng gói đặc biệt theo yêu cầu');
assert.strictEqual(loc.translateCategory('Danh mục lạ chưa có', 'en'), 'Danh mục lạ chưa có');

const unmapped = loc.getUnmappedMedicineTerms();
assert.ok(unmapped.origin.includes('Wakanda'));
assert.ok(unmapped.dosageForm.includes('Dạng bào chế lạ'));
assert.ok(unmapped.unit.includes('Đơn vị lạ'));
assert.ok(unmapped.unit.includes('Đơn vị rất lạ'));
assert.ok(unmapped.packaging.includes('Đóng gói đặc biệt theo yêu cầu'));
assert.ok(unmapped.category.includes('Danh mục lạ chưa có'));
console.log('PASS [Abnormal] REJECTED bị chặn, giá trị chưa ánh xạ được giữ nguyên và ghi nhận đầy đủ.');

// =========================================================================
// 4. [CustomerHeader] Kiểm tra tag dưới ô tìm kiếm & ẩn nút mic ở bản EN
// =========================================================================
console.log('\n--- 4. [CustomerHeader] Kiểm tra tag xu hướng & ẩn nút mic EN ---');
const headerPath = path.resolve(__dirname, '../../src/components/common/CustomerHeader.tsx');
const headerSrc = fs.readFileSync(headerPath, 'utf8');
const enCommon = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../src/i18n/locales/en/common.json'), 'utf8'),
);

// Mọi tag dưới ô tìm kiếm phải có ánh xạ i18n EN hợp lệ
const tagsMatch = headerSrc.match(/const headerTrendingTags\s*=\s*\[([\s\S]*?)\];/);
assert.ok(tagsMatch, 'Không tìm thấy mảng headerTrendingTags');
const tags = [...tagsMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
assert.ok(tags.length > 0, 'Mảng headerTrendingTags không được rỗng');

const keyMapMatch = headerSrc.match(/const HEADER_MENU_LABEL_KEYS[\s\S]*?=\s*\{([\s\S]*?)\};/);
assert.ok(keyMapMatch, 'Không tìm thấy bảng HEADER_MENU_LABEL_KEYS');
const labelKeyMap = {};
for (const m of keyMapMatch[1].matchAll(/"([^"]+)"\s*:\s*"([^"]+)"/g)) {
  labelKeyMap[m[1]] = m[2];
}
function getNested(obj, dotted) {
  return dotted.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
}
for (const tag of tags) {
  const key = labelKeyMap[tag];
  assert.ok(key, `Tag "${tag}" thiếu ánh xạ trong HEADER_MENU_LABEL_KEYS`);
  const enVal = getNested(enCommon, key);
  assert.ok(typeof enVal === 'string' && enVal.trim().length > 0, `Thiếu bản dịch EN cho key "${key}" (tag "${tag}")`);
}

// Hàng tag dưới ô tìm kiếm phải render {trMenu(tag)} và giữ nguyên tag tiếng Việt gửi đi tìm kiếm
const underBarMatch = headerSrc.match(/headerTrendingTags\.map\(\(tag, idx\) => \([\s\S]*?<\/button>/);
assert.ok(underBarMatch, 'Không tìm thấy khối render headerTrendingTags dưới ô tìm kiếm');
assert.ok(underBarMatch[0].includes('setSearchQuery(tag)'), 'Phải giữ nguyên từ khóa tiếng Việt trong setSearchQuery');
assert.ok(underBarMatch[0].includes('handleSearchSubmit(undefined, tag)'), 'Phải giữ nguyên từ khóa tiếng Việt khi submit');
assert.ok(underBarMatch[0].includes('{trMenu(tag)}'), 'Phải hiển thị nhãn đã dịch bằng trMenu(tag)');

// Hàng tag dưới ô tìm kiếm phải dùng flex-wrap (không cắt tag cuối ở màn hình hẹp)
assert.ok(
  headerSrc.includes('min-h-4 shrink-0 flex flex-wrap items-center gap-x-2'),
  'Hàng tag dưới ô tìm kiếm phải dùng flex-wrap để không bị cắt tag như Vitamin C',
);
assert.ok(
  !headerSrc.includes('h-4 shrink-0 flex items-center gap-2 overflow-x-auto scrollbar-none'),
  'Không được giữ class h-4 overflow-x-auto cũ làm cắt tag trên màn hình hẹp',
);

// Cả 2 nút mic (desktop & mobile) phải được ẩn khi ở bản EN
const micButtonMatches = headerSrc.match(/\{!isEnglish && \(\s*<button[\s\S]*?<Mic size=/g) || [];
assert.strictEqual(micButtonMatches.length, 2, 'Cả 2 nút mic (desktop & mobile) phải được bọc điều kiện !isEnglish');

// Đảm bảo dropdown tìm kiếm dùng translateUnitOrPackaging và mega menu dùng translateUnit
assert.ok(headerSrc.includes('translateUnitOrPackaging(med.unit, currentLng)'), 'Dropdown tìm kiếm phải dùng translateUnitOrPackaging');
assert.ok(headerSrc.includes('translateUnit(prod.unit, currentLng)'), 'Mega menu bestSellers phải dùng translateUnit');
console.log(`PASS [CustomerHeader] Đã xác minh ${tags.length} tag (giữ từ khóa VI), ẩn 2 nút mic EN và ánh xạ đơn vị.`);

// =========================================================================
// 5. [Category Display] Đảm bảo mọi chỗ hiển thị danh mục giữ nguyên value VI gửi API
// =========================================================================
console.log('\n--- 5. [Category Display] Kiểm tra ánh xạ danh mục trên các trang khách hàng ---');
const categoryCheckedFiles = [
  ['../../src/pages/customer/CustomerShop.tsx', 'translateCategory(selectedCategory, currentLng)'],
  ['../../src/pages/customer/ProductDetailPage.tsx', 'translateCategory(medicine.category, currentLng)'],
  ['../../src/pages/customer/CustomerWishlist.tsx', 'translateCategory(c, currentLng)'],
  ['../../src/pages/customer/CustomerWishlist.tsx', 'translateCategory(item.category, currentLng)'],
  ['../../src/components/common/Landing.tsx', 'translateCategory(med.category, currentLng)'],
  ['../../src/components/customer/PharmaSmartRecommender.tsx', 'translateCategory(item.category, currentLng)'],
  ['../../src/components/customer/ProductReviewModal.tsx', 'translateCategory(displayCategory, currentLng)'],
  ['../../src/pages/customer/CustomerCart.tsx', 'translateCategory(item.category, currentLng)'],
];
for (const [rel, expectedSnippet] of categoryCheckedFiles) {
  const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
  assert.ok(content.includes(expectedSnippet), `${rel} phải dùng ${expectedSnippet}`);
}
// Đảm bảo URL breadcrumb/link vẫn truyền nguyên medicine.category tiếng Việt
const detailPageSrc = fs.readFileSync(path.resolve(__dirname, '../../src/pages/customer/ProductDetailPage.tsx'), 'utf8');
assert.ok(
  detailPageSrc.includes('encodeURIComponent(medicine.category)'),
  'Breadcrumb URL trên ProductDetailPage phải giữ nguyên giá trị tiếng Việt gửi API',
);
const wishlistSrc = fs.readFileSync(path.resolve(__dirname, '../../src/pages/customer/CustomerWishlist.tsx'), 'utf8');
assert.ok(
  wishlistSrc.includes('<option key={c} value={c}>'),
  'Dropdown lọc danh mục trên CustomerWishlist phải giữ value tiếng Việt',
);
console.log('PASS [Category Display] Tất cả vị trí hiển thị danh mục đã ánh xạ EN và giữ nguyên giá trị VI gửi API.');

// =========================================================================
// 6. [ProductDetailView] Đảm bảo giữ xuống dòng (\n) và thông báo trường trống EN
// =========================================================================
console.log('\n--- 6. [ProductDetailView] Kiểm tra whitespace-pre-line & EN_FIELD_NOT_AVAILABLE ---');
const detailViewSrc = fs.readFileSync(
  path.resolve(__dirname, '../../src/components/customer/ProductDetailView.tsx'),
  'utf8',
);
const preLineMatches = detailViewSrc.match(/whitespace-pre-line/g) || [];
assert.ok(preLineMatches.length >= 6, 'Phải có whitespace-pre-line trên cả 6 khối nội dung dược lý để giữ \\n');
assert.ok(
  detailViewSrc.includes('EN_FIELD_NOT_AVAILABLE'),
  'ProductDetailView phải dùng EN_FIELD_NOT_AVAILABLE cho trường trống ở bản EN',
);
assert.ok(
  detailViewSrc.includes('EN_DEMO_DISCLAIMER') && detailViewSrc.includes('isDemoEnglishTranslation'),
  'ProductDetailView phải hiện EN_DEMO_DISCLAIMER cho bản DEMO-UNREVIEWED',
);
console.log(`PASS [ProductDetailView] Đã xác minh ${preLineMatches.length} khối whitespace-pre-line và fallback trường trống EN.`);

// =========================================================================
// 7. [Demo Disclaimer] Mọi component hiển thị bản dịch EN đều phải cảnh báo DEMO-UNREVIEWED
// =========================================================================
console.log('\n--- 7. [Demo Disclaimer] Kiểm tra cảnh báo bản dịch demo trên toàn bộ giao diện ---');
const demoCheckedComponents = [
  '../../src/components/customer/ProductDetailView.tsx',
  '../../src/components/MedicineCard.tsx',
  '../../src/components/common/CustomerHeader.tsx',
  '../../src/components/common/Landing.tsx',
];
for (const rel of demoCheckedComponents) {
  const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
  assert.ok(
    src.includes('isDemoEnglishTranslation') && src.includes('EN_DEMO_DISCLAIMER'),
    `${rel} phải kiểm tra isDemoEnglishTranslation và hiển thị EN_DEMO_DISCLAIMER khi dùng bản dịch demo`,
  );
}
const cardSrc = fs.readFileSync(path.resolve(__dirname, '../../src/components/MedicineCard.tsx'), 'utf8');
assert.ok(
  cardSrc.includes('reviewedBy'),
  'MedicineCard React.memo phải so sánh translation_en.reviewedBy để cập nhật cảnh báo demo',
);
console.log(`PASS [Demo Disclaimer] Đã xác minh cảnh báo bản dịch demo trên cả ${demoCheckedComponents.length} component.`);

console.log('\n====================================================================');
console.log('✅ TOÀN BỘ BÀI KIỂM THỬ MEDICINE LOCALIZATION ĐỀU PASS!');
console.log('====================================================================');
