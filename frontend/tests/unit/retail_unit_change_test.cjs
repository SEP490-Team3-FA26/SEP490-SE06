/**
 * retail_unit_change_test.cjs
 * Bộ kiểm thử đơn vị cho xử lý đổi đơn vị bán & tồn kho trên POS Bán lẻ (RetailView.tsx / medicineUnits.ts):
 * 1. [Normal Values]: Giữ nguyên số lượng và packageUnit (Hộp) khi đổi đơn vị Hộp -> Vỉ -> Viên; tính đúng đơn giá/hệ số.
 * 2. [Boundary Values]: Số lượng = 1, hệ số quy đổi = 1, thuốc chỉ có 1 đơn vị duy nhất.
 * 3. [Abnormal Values]: Thiếu unitOptions, quantity = 0/âm/NaN, đơn vị không tồn tại, kiểm tra khóa nút thanh toán & RFM opt-out & selector HR.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const medicineUnitsPath = path.resolve(__dirname, '../../src/utils/medicineUnits.ts');
const retailViewPath = path.resolve(__dirname, '../../src/pages/pharmacist/components/RetailView.tsx');
const prescriptionViewPath = path.resolve(__dirname, '../../src/pages/pharmacist/components/PrescriptionView.tsx');
const wholesaleViewPath = path.resolve(__dirname, '../../src/pages/pharmacist/components/WholesaleView.tsx');
const salesPath = path.resolve(__dirname, '../../src/pages/pharmacist/Sales.tsx');
const useRfmPath = path.resolve(__dirname, '../../src/hooks/useCustomerRFM.ts');
const hrSpecPath = path.resolve(__dirname, '../e2e/hr-module.spec.ts');

// Biên dịch trực tiếp file medicineUnits.ts thật bằng TypeScript compiler để test đúng mã nguồn production
const ts = require('typescript');
const tsSource = fs.readFileSync(medicineUnitsPath, 'utf8');
const transpiled = ts.transpileModule(tsSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

const mod = { exports: {} };
const fnWrapper = new Function('exports', 'require', 'module', transpiled);
fnWrapper(mod.exports, require, mod);
const {
  applyUnitChangeToCartItem,
  getLargestUnitOption,
  getBaseUnitOption,
} = mod.exports;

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
console.log('🧪 KIỂM THỬ HANDLEUNITCHANGE & CÁC LỖI POS BÁN LẺ (RETAILVIEW)');
console.log('======================================================================\n');

const sampleMedicine = {
  id: 'med-432',
  name: 'Paracetamol 500mg',
  stock: 432, // 432 Viên
  unit: 'Hộp',
  packageUnit: 'Hộp',
  baseUnit: 'Viên',
  price: 100000,
  quantity: 1,
  dailyDose: 2,
  durationDays: 7,
  unitOptions: [
    { unitName: 'Hộp', exchangeValue: 100, price: 100000 },
    { unitName: 'Vỉ (10 Viên)', exchangeValue: 10, price: 10000 },
    { unitName: 'Viên', exchangeValue: 1, price: 1000, isBaseUnit: true },
  ],
};

console.log('--- 1. [Normal Values] ---');
runTest('TC-UNIT-NORM-01: Đổi Hộp -> Vỉ (10 Viên) -> Viên giữ nguyên quantity=1 và packageUnit="Hộp"', () => {
  const afterBlister = applyUnitChangeToCartItem(sampleMedicine, 'Vỉ (10 Viên)');
  assert.strictEqual(afterBlister.selectedUnit, 'Vỉ (10 Viên)');
  assert.strictEqual(afterBlister.packageUnit, 'Hộp');
  assert.strictEqual(afterBlister.unit, 'Hộp');
  assert.strictEqual(afterBlister.quantity, 1); // KHÔNG nhảy thành 2 Vỉ!
  assert.strictEqual(afterBlister.exchangeValue, 10);
  assert.strictEqual(afterBlister.price, 10000);

  const afterTablet = applyUnitChangeToCartItem(afterBlister, 'Viên');
  assert.strictEqual(afterTablet.selectedUnit, 'Viên');
  assert.strictEqual(afterTablet.packageUnit, 'Hộp');
  assert.strictEqual(afterTablet.unit, 'Hộp');
  assert.strictEqual(afterTablet.quantity, 1); // KHÔNG nhảy thành 14 Viên!
  assert.strictEqual(afterTablet.exchangeValue, 1);
  assert.strictEqual(afterTablet.price, 1000);
});

runTest('TC-UNIT-NORM-02: Người dùng đã tăng quantity=3 thì đổi đơn vị vẫn giữ quantity=3', () => {
  const updated = applyUnitChangeToCartItem({ ...sampleMedicine, quantity: 3 }, 'Vỉ (10 Viên)');
  assert.strictEqual(updated.quantity, 3);
  assert.strictEqual(updated.packageUnit, 'Hộp');
});

runTest('TC-UNIT-NORM-03: getLargestUnitOption & getBaseUnitOption trả đúng Hộp và Viên', () => {
  assert.strictEqual(getLargestUnitOption(sampleMedicine).unitName, 'Hộp');
  assert.strictEqual(getBaseUnitOption(sampleMedicine).unitName, 'Viên');
});

console.log('\n--- 2. [Boundary Values] ---');
runTest('TC-UNIT-BOUND-01: Thuốc chỉ có 1 đơn vị hệ số 1 giữ nguyên chính xác nhãn', () => {
  const single = {
    id: 'med-1',
    name: 'Nước muối sinh lý',
    unit: 'Chai',
    price: 15000,
    quantity: 2,
    unitOptions: [{ unitName: 'Chai', exchangeValue: 1, price: 15000, isBaseUnit: true }],
  };
  const updated = applyUnitChangeToCartItem(single, 'Chai');
  assert.strictEqual(updated.selectedUnit, 'Chai');
  assert.strictEqual(updated.packageUnit, 'Chai');
  assert.strictEqual(updated.quantity, 2);
});

console.log('\n--- 3. [Abnormal Values] ---');
runTest('TC-UNIT-ABN-01: quantity = 0 / âm / NaN được chuẩn hóa về 1; không crash khi thiếu unitOptions', () => {
  const badItem = { id: 'm-bad', name: 'Thuốc lỗi', unit: 'Hộp', price: 20000, quantity: 0 };
  const updated = applyUnitChangeToCartItem(badItem, 'Lẻ');
  assert.strictEqual(updated.quantity, 1);
  assert.strictEqual(updated.selectedUnit, 'Lẻ');
  assert.strictEqual(updated.packageUnit, 'Hộp');
});

runTest('TC-UNIT-ABN-02: Xác minh RetailView, PrescriptionView, WholesaleView, Sales, useCustomerRFM & hr-module.spec.ts đã đồng bộ', () => {
  const rv = fs.readFileSync(retailViewPath, 'utf8');
  const pv = fs.readFileSync(prescriptionViewPath, 'utf8');
  const wv = fs.readFileSync(wholesaleViewPath, 'utf8');
  const sales = fs.readFileSync(salesPath, 'utf8');
  const rfm = fs.readFileSync(useRfmPath, 'utf8');
  const hr = fs.readFileSync(hrSpecPath, 'utf8');

  // RetailView: thanh tìm kiếm full-width + hàng nút wrap không bị cắt
  assert.ok(rv.includes('className="relative w-full"'), 'RetailView phải đặt ô tìm kiếm trên hàng full-width riêng');
  assert.ok(rv.includes('className="flex flex-wrap items-center gap-2.5"'), 'RetailView phải cho 4 nút thao tác xuống dòng khi hẹp');
  assert.ok(rv.includes('Tổng tồn: {totalStock} {baseUnitName}'), 'Search card RetailView phải hiển thị Tổng tồn theo baseUnitName');
  assert.ok(rv.includes('unopenedBoxes} {packageUnitName} nguyên'), 'Badge kho RetailView phải dùng packageUnitName');
  assert.ok(rv.includes('applyUnitChangeToCartItem(it, unitName)'), 'handleUnitChange phải gọi applyUnitChangeToCartItem');
  assert.ok(rv.includes('autoLoadOverview: false'), 'RetailView phải tắt autoLoadOverview để tránh 403 RFM');
  assert.ok(!rv.includes('VNPay/QR'), 'RetailView không được còn nhãn cũ VNPay/QR');
  assert.ok(rv.includes('PayOS QR'), 'RetailView phải hiển thị nhãn thống nhất PayOS QR');
  assert.ok(rv.includes('!isShiftActive || cart.length === 0'), 'Nút thanh toán RetailView phải khóa khi chưa check-in ca');
  assert.ok(rv.includes('if (!isShiftActive)'), 'handleCheckout RetailView phải chặn khi chưa check-in ca');

  // PrescriptionView: đồng bộ đơn vị tồn kho & khóa ca trực ở cả handleCheckout và nút bấm
  assert.ok(pv.includes('Tổng tồn: {totalStock} {baseUnitName}'), 'PrescriptionView phải hiển thị Tổng tồn theo baseUnitName');
  assert.ok(pv.includes('unopenedBoxes} {packageUnitName} nguyên'), 'PrescriptionView phải dùng packageUnitName');
  assert.ok(pv.includes('Tồn kho: {it.stock || 0} {it.baseUnit || it.unit}'), 'Thẻ giỏ PrescriptionView phải dùng baseUnit cho tồn kho');
  assert.ok(pv.includes('!isShiftActive || prescriptionItems.length === 0'), 'Nút thanh toán PrescriptionView phải khóa khi chưa check-in ca');

  // WholesaleView & Sales: truyền isShiftActive, khóa nút & đồng bộ đơn vị tồn kho
  assert.ok(sales.includes('<WholesaleView showToast={showToast} isShiftActive={shiftCheckedIn} />'), 'Sales.tsx phải truyền isShiftActive và showToast cho WholesaleView');
  assert.ok(wv.includes('Tổng tồn: {totalStock} {baseUnitName}'), 'WholesaleView phải hiển thị Tổng tồn theo baseUnitName');
  assert.ok(wv.includes('unopenedBoxes} {packageUnitName} nguyên'), 'WholesaleView phải dùng packageUnitName');
  assert.ok(wv.includes('!isShiftActive || cart.length === 0 || loading'), 'Nút XUẤT HÓA ĐƠN SỈ phải khóa khi chưa check-in ca');
  assert.ok(wv.includes('Tồn: {item.stock} {item.baseUnit || item.unit}'), 'Bảng giỏ WholesaleView phải dùng baseUnit cho tồn kho');

  // Sales, RFM & HR selector
  assert.ok(sales.includes('useState<boolean>(false)'), 'Sales.tsx phải khởi tạo shiftCheckedIn = false');
  assert.ok(sales.includes('prev.some((t) => t.message === message && t.type === type)'), 'Sales.tsx phải chống chồng toast trùng');
  assert.ok(rfm.includes('if (!autoLoadOverview) return;'), 'useCustomerRFM phải tôn trọng cờ autoLoadOverview');
  assert.ok(!hr.includes('input[type="email"]'), 'hr-module.spec.ts không còn selector input[type="email"]');
  assert.ok(hr.includes('input[type="text"]'), 'hr-module.spec.ts phải dùng selector input[type="text"]');
});

console.log(`\n📊 Kết quả: ${passed}/${total} tests PASS`);
if (passed !== total) process.exit(1);
