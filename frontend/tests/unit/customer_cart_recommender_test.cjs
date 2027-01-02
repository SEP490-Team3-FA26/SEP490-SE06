/**
 * customer_cart_recommender_test.cjs
 * Kiểm thử tích hợp UC-91 trên trang giỏ hàng (/customer/cart):
 * 1. [Normal Values]: CustomerCart gắn PharmaSmartRecommender, truyền cartKeywords/excludeIds, callback thêm giỏ + reload ngay.
 * 2. [Boundary Values]: Giới hạn cartKeywords <= 10 và excludeIds <= 30, không lặp vô hạn khi re-render.
 * 3. [Abnormal Values]: Chỉ chấp nhận ObjectId 24 hex hợp lệ cho excludeIds, không để nhân bản recommenderCartKeywords.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const cartPath = path.resolve(__dirname, '../../src/pages/customer/CustomerCart.tsx');
const recPath = path.resolve(__dirname, '../../src/components/customer/PharmaSmartRecommender.tsx');
const svcPath = path.resolve(__dirname, '../../src/services/recommendation/recommendation.service.ts');

const cartSrc = fs.readFileSync(cartPath, 'utf8');
const recSrc = fs.readFileSync(recPath, 'utf8');
const svcSrc = fs.readFileSync(svcPath, 'utf8');

let passed = 0;
let total = 0;

function runTest(name, fn) {
  total += 1;
  try {
    fn();
    console.log(`  ✅ [PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  ❌ [FAIL] ${name}: ${err.message}`);
  }
}

console.log('======================================================================');
console.log('🧪 KIỂM THỬ UC-91 GỢI Ý MUA KÈM OTC TRÊN GIỎ HÀNG (/customer/cart)');
console.log('======================================================================\n');

console.log('--- 1. [Normal Values] ---');
runTest('TC-REC-NORM-01: CustomerCart gắn PharmaSmartRecommender và truyền đủ props/callbacks', () => {
  assert.ok(cartSrc.includes('import { PharmaSmartRecommender }'), 'Phải import PharmaSmartRecommender');
  assert.ok(cartSrc.includes('<PharmaSmartRecommender'), 'Phải render <PharmaSmartRecommender />');
  assert.ok(cartSrc.includes('cartKeywords={recommenderCartKeywords}'), 'Phải truyền cartKeywords');
  assert.ok(cartSrc.includes('excludeIds={recommenderExcludeIds}'), 'Phải truyền excludeIds');
  assert.ok(cartSrc.includes('onAddToCart={handleAddRecommendedToCart}'), 'Phải truyền callback thêm nhanh vào giỏ');
  assert.ok(cartSrc.includes('window.dispatchEvent(new Event("cartUpdated"))'), 'Phải bắn event cartUpdated sau khi thêm');
});

runTest('TC-REC-NORM-02: recommendation.service gửi cartKeywords và excludeIds lên /api/recommendations/for-you', () => {
  assert.ok(svcSrc.includes('queryParams.cartKeywords = params.cartKeywords.slice(0, 10).join'), 'Phải serialize cartKeywords');
  assert.ok(svcSrc.includes('queryParams.excludeIds = params.excludeIds.slice(0, 30).join'), 'Phải serialize excludeIds');
});

console.log('\n--- 2. [Boundary Values] ---');
runTest('TC-REC-BOUND-01: PharmaSmartRecommender dùng khóa chuỗi ổn định để tránh gọi API lặp vô hạn', () => {
  assert.ok(recSrc.includes('const cartKeywordsKey = cartKeywords.filter(Boolean).slice(0, 10).join'), 'Phải tạo cartKeywordsKey ổn định');
  assert.ok(recSrc.includes('[cartKeywordsKey, excludeIdsKey]'), 'useCallback phải phụ thuộc vào key chuỗi thay vì array reference');
});

console.log('\n--- 3. [Abnormal Values] ---');
runTest('TC-REC-ABN-01: Không trùng khai báo hook và lọc đúng ObjectId 24 ký tự cho excludeIds', () => {
  const occurrences = (cartSrc.match(/const recommenderCartKeywords = useMemo/g) || []).length;
  assert.strictEqual(occurrences, 1, `recommenderCartKeywords phải khai báo đúng 1 lần (thực tế: ${occurrences})`);
  assert.ok(cartSrc.includes('/^[0-9a-fA-F]{24}$/.test(id)'), 'Phải lọc ObjectId 24 ký tự hợp lệ');
});

console.log(`\n📊 Kết quả: ${passed}/${total} tests PASS`);
if (passed !== total) process.exit(1);
