/**
 * all_pages_dead_buttons_test.cjs
 * Kiểm thử đảm bảo không còn nút chết / link sai route trên các trang Kho (Inventory.tsx) & Landing (Landing.tsx):
 * 1. [Normal Values]: Menu (...) ở Inventory có action thật; Landing điều hướng tới /customer/ai-consult và mở modal bài viết/chính sách.
 * 2. [Boundary Values]: Inventory phân biệt basePath warehouse/admin/director và khóa menu riêng inv-/low-; Landing hỗ trợ song ngữ vi/en và đóng modal.
 * 3. [Abnormal Values]: Không còn route chết /customer/consultant, /warehouse/inventory/import/new, /admin/inventory/import/new hay <a href="#"> ở Landing footer.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const inventoryPath = path.resolve(__dirname, '../../src/pages/warehouse/Inventory.tsx');
const landingPath = path.resolve(__dirname, '../../src/components/common/Landing.tsx');

const inventorySrc = fs.readFileSync(inventoryPath, 'utf8');
const landingSrc = fs.readFileSync(landingPath, 'utf8');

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
console.log('🧪 KIỂM THỬ NÚT CHẾT & ROUTE THẬT TRÊN INVENTORY & LANDING');
console.log('======================================================================\n');

console.log('--- 1. [Normal Values] ---');
runTest('TC-ALL-NORM-01: Inventory.tsx đã thay 2 nút (...) chết bằng renderActionMenu có thao tác thật', () => {
  assert.ok(inventorySrc.includes('renderActionMenu(item, `inv-${item.id}`)'), 'Bảng tồn kho phải dùng renderActionMenu');
  assert.ok(inventorySrc.includes('renderActionMenu(item, `low-${item.id}`)'), 'Bảng sắp hết hàng phải dùng renderActionMenu');
  assert.ok(inventorySrc.includes('Xem chi tiết &amp; lô hạn'), 'Menu phải có hành động xem chi tiết');
  assert.ok(inventorySrc.includes('Theo dõi lô thuốc'), 'Menu phải có hành động theo dõi lô');
});

runTest('TC-ALL-NORM-02: Landing.tsx trỏ đúng /customer/ai-consult và mở modal cho bài viết + chính sách footer', () => {
  assert.ok(landingSrc.includes('to="/customer/ai-consult"'), 'Link Xem thêm phải trỏ đúng /customer/ai-consult');
  assert.ok(landingSrc.includes('setSelectedArticle(post)'), 'Thẻ bài viết phải mở modal khi click');
  assert.ok(landingSrc.includes('setActivePolicyModal("privacy")'), 'Footer phải mở modal chính sách bảo mật');
  assert.ok(landingSrc.includes('setActivePolicyModal("terms")'), 'Footer phải mở modal điều khoản');
  assert.ok(landingSrc.includes('setActivePolicyModal("shipping")'), 'Footer phải mở modal giao hàng');
});

console.log('\n--- 2. [Boundary Values] ---');
runTest('TC-ALL-BOUND-01: Inventory tách route theo đúng role warehouse/admin/director và Landing hỗ trợ bàn phím + vi/en', () => {
  assert.ok(inventorySrc.includes("if (path.startsWith('/director')) return '/director';"), 'Phải tách riêng basePath cho director');
  assert.ok(inventorySrc.includes("'/warehouse/inventory/import'"), 'Warehouse phải trỏ đúng route /warehouse/inventory/import');
  assert.ok(inventorySrc.includes("'/admin/inventory/import'"), 'Admin phải trỏ đúng route /admin/inventory/import');
  assert.ok(landingSrc.includes('e.key === "Enter" || e.key === " "'), 'Thẻ bài viết phải hỗ trợ thao tác bàn phím');
  assert.ok(landingSrc.includes('currentLng.startsWith("en")'), 'Modal bài viết/chính sách phải hỗ trợ song ngữ');
});

console.log('\n--- 3. [Abnormal Values] ---');
runTest('TC-ALL-ABN-01: Không còn route sai hoặc link chết (#) ở Inventory.tsx & Landing.tsx', () => {
  assert.ok(!inventorySrc.includes('/warehouse/inventory/import/new'), 'Không được còn route không tồn tại /warehouse/inventory/import/new');
  assert.ok(!inventorySrc.includes('/admin/inventory/import/new'), 'Không được còn route không tồn tại /admin/inventory/import/new');
  assert.ok(!landingSrc.includes('to="/customer/consultant"'), 'Không được còn route sai /customer/consultant');
  assert.ok(!landingSrc.includes('<a href="#"'), 'Không được còn thẻ <a href="#"> chết ở Landing');
});

console.log(`\n📊 Kết quả: ${passed}/${total} tests PASS`);
if (passed !== total) process.exit(1);
