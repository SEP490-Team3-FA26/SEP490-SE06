/**
 * admin_dead_buttons_test.cjs
 * Kiểm thử đảm bảo không còn nút chết / link chết / dòng giả MOCK_MEDICINES ở trang Admin:
 * 1. [Normal Values]: Branches.tsx & SupplyChainDashboard.tsx có đầy đủ onClick thật và điều hướng hợp lệ.
 * 2. [Boundary Values]: SupplyChainDashboard hỗ trợ chu kỳ 7/30/90 ngày và bộ lọc ALL/HIGH/MEDIUM.
 * 3. [Abnormal Values]: Không còn dòng giả AN-7829-X/MOCK_MEDICINES[...] hay span scd-action-link thiếu onClick.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const branchesPath = path.resolve(__dirname, '../../src/pages/admin/Branches.tsx');
const scdPath = path.resolve(__dirname, '../../src/pages/admin/SupplyChainDashboard.tsx');

const branchesSrc = fs.readFileSync(branchesPath, 'utf8');
const scdSrc = fs.readFileSync(scdPath, 'utf8');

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
console.log('🧪 KIỂM THỬ NÚT CHẾT & DỮ LIỆU THẬT TRÊN TRANG ADMIN');
console.log('======================================================================\n');

console.log('--- 1. [Normal Values] ---');
runTest('TC-ADM-NORM-01: Nút mũi tên cảnh báo ở Branches.tsx đã gắn onClick điều hướng thật', () => {
  assert.ok(branchesSrc.includes("navigate(`${basePath}/inventory`)"), 'Phải điều hướng tới trang inventory cho low_stock');
  assert.ok(branchesSrc.includes("'/admin/inventory/dispose'"), 'Phải điều hướng tới trang dispose cho cảnh báo HSD');
  assert.ok(!branchesSrc.includes('<button className="text-slate-400 hover:text-[#0057cd] p-1.5 transition-colors">'), 'Không được còn nút ChevronRight thiếu onClick');
});

runTest('TC-ADM-NORM-02: SupplyChainDashboard dùng finalAnomalies thật và mở AnomalyModal khi bấm Chi tiết', () => {
  assert.ok(scdSrc.includes('setSelectedAnomaly(a)'), 'Nút Chi tiết phải mở modal bất thường thật');
  assert.ok(scdSrc.includes('finalAnomalies'), 'Bảng điều tra phải đọc dữ liệu thật từ finalAnomalies');
});

console.log('\n--- 2. [Boundary Values] ---');
runTest('TC-ADM-BOUND-01: Chu kỳ dự báo xoay 7/30/90 ngày và bộ lọc xoay ALL/HIGH/MEDIUM', () => {
  assert.ok(scdSrc.includes('prev === 7 ? 30 : prev === 30 ? 90 : 7'), 'Nút ngày dự báo phải đổi chu kỳ 7/30/90');
  assert.ok(scdSrc.includes("prev === 'ALL' ? 'HIGH' : prev === 'HIGH' ? 'MEDIUM' : 'ALL'"), 'Nút lọc phải xoay ALL/HIGH/MEDIUM');
  assert.ok(scdSrc.includes('Không có bất thường nào khớp bộ lọc hiện tại.'), 'Phải có empty state khi không khớp bộ lọc');
});

console.log('\n--- 3. [Abnormal Values] ---');
runTest('TC-ADM-ABN-01: Không còn dòng mock AN-7829-X/MOCK_MEDICINES[...] hay action-link thiếu onClick', () => {
  assert.ok(!scdSrc.includes('AN-7829-X'), 'Không được còn mã dòng giả AN-7829-X');
  assert.ok(!scdSrc.includes('MOCK_MEDICINES['), 'Không được còn tham chiếu MOCK_MEDICINES[...]');
  assert.ok(!scdSrc.includes('<span className="scd-action-link" style={{ fontSize: \'12.5px\', color: \'#64748b\' }}>Liên hệ</span>'), 'Không được còn span Liên hệ chết');
  assert.ok(!scdSrc.includes('<span className="scd-action-link" style={{ fontSize: \'12.5px\', color: \'#0284c7\' }}>Đã lưu trữ</span>'), 'Không được còn span Đã lưu trữ chết');
});

console.log(`\n📊 Kết quả: ${passed}/${total} tests PASS`);
if (passed !== total) process.exit(1);
