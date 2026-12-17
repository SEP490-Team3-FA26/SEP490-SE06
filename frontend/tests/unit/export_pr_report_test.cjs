/**
 * export_pr_report_test.cjs
 * Bộ kiểm thử đơn vị cho tính năng xuất báo cáo chi tiết từng Yêu cầu nhập thuốc (PR) / Đơn đặt hàng (PO).
 *
 * Tuân thủ Test-Coupled Mandate & Fullstack Playbook v2.0:
 * - [Normal Values]: Xuất báo cáo PR chuẩn có đầy đủ thông tin, xuất báo cáo PO có nhà cung cấp.
 * - [Boundary Values]: Yêu cầu có 0 sản phẩm, 1 sản phẩm, ký tự đặc biệt CSV (", dấu phẩy, xuống dòng) và mã PR chứa ký tự lạ.
 * - [Abnormal Values]: Dữ liệu null/undefined, ngày tạo không hợp lệ, thiếu trường thông tin.
 */

const assert = require("assert");
const path = require("path");
const esbuild = require("esbuild");

// Biên dịch trực tiếp module TypeScript thật trong bộ nhớ để kiểm thử chính xác mã nguồn production
const bundleResult = esbuild.buildSync({
  entryPoints: [path.resolve(__dirname, "../../src/utils/exportPrReport.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});

const moduleExports = {};
const fn = new Function("exports", "require", "module", bundleResult.outputFiles[0].text);
const fakeModule = { exports: moduleExports };
fn(fakeModule.exports, require, fakeModule);

const { buildPrReportCsvContent, buildPrReportFilename } = fakeModule.exports;

console.log("======================================================================");
console.log("🧪 KIỂM THỬ XUẤT BÁO CÁO YÊU CẦU NHẬP THUỐC (PR/PO)");
console.log("======================================================================\n");

let passed = 0;
let failed = 0;

function test(name, callback) {
  try {
    callback();
    console.log(`✔ [Passed] ${name}`);
    passed++;
  } catch (err) {
    console.error(`✖ [Failed] ${name}`);
    console.error("   Chi tiết:", err.message);
    failed++;
  }
}

// =========================================================================
// 1. [Normal Values] - Luồng nghiệp vụ chuẩn
// =========================================================================
test("[Normal Values] Xuất nội dung CSV chuẩn cho Yêu cầu nhập thuốc (PR) đầy đủ dữ liệu", () => {
  const samplePr = {
    _id: "65f1a2b3c4d5e6f7a8b9c0d1",
    prCode: "PR-2026-001",
    branchName: "Chi nhánh Quận 1",
    createdAt: "2026-12-17T08:30:00.000Z",
    status: "SUBMITTED",
    reason: "Bổ sung tồn kho định kỳ tháng 12",
    totalEstimatedCost: 1500000,
    items: [
      {
        medicineId: "MED-001",
        medicineCode: "PAR500",
        medicineName: "Paracetamol 500mg",
        unit: "Hộp",
        requestedQuantity: 50,
        unitPrice: 20000,
      },
      {
        medicineId: "MED-002",
        medicineName: "Amoxicillin 500mg",
        unit: "Vỉ",
        requestedQuantity: 100,
        unitPrice: 5000,
      },
    ],
  };

  const csv = buildPrReportCsvContent(samplePr);
  assert.ok(csv.startsWith("\uFEFF"), "Phải có UTF-8 BOM để mở Excel không lỗi font tiếng Việt");
  assert.ok(csv.includes("BÁO CÁO CHI TIẾT YÊU CẦU NHẬP THUỐC (PR)"));
  assert.ok(csv.includes("PR-2026-001"));
  assert.ok(csv.includes("Chi nhánh Quận 1"));
  assert.ok(csv.includes("Đã gửi — Chờ xử lý"));
  assert.ok(csv.includes("Paracetamol 500mg"));
  assert.ok(csv.includes("PAR500"));
  assert.ok(csv.includes("Amoxicillin 500mg"));

  const filename = buildPrReportFilename(samplePr);
  assert.ok(filename.startsWith("BaoCao_YeuCauNhapThuoc_PR-2026-001_"));
  assert.ok(filename.endsWith(".csv"));
});

test("[Normal Values] Xuất nội dung CSV chuẩn cho Đơn đặt hàng (PO)", () => {
  const samplePo = {
    _id: "65f1a2b3c4d5e6f7a8b9c0d2",
    status: "PENDING_APPROVAL",
    createdAt: "2026-12-17T09:00:00.000Z",
    supplierId: "SUP-01",
    totalAmount: 5000000,
    items: [
      {
        medicineId: "MED-003",
        medicineName: "Vitamin C 1000mg",
        unit: "Tuýp",
        quantity: 200,
        unitPrice: 25000,
      },
    ],
  };

  const csv = buildPrReportCsvContent(samplePo, {
    isPurchaseOrder: true,
    supplierName: "Công ty Dược Hậu Giang",
  });
  assert.ok(csv.includes("BÁO CÁO CHI TIẾT ĐƠN ĐẶT HÀNG (PO)"));
  assert.ok(csv.includes("PO-B9C0D2"));
  assert.ok(csv.includes("Công ty Dược Hậu Giang"));
  assert.ok(csv.includes("Chờ Admin duyệt"));
  assert.ok(csv.includes("Vitamin C 1000mg"));

  const filename = buildPrReportFilename(samplePo, { isPurchaseOrder: true });
  assert.ok(filename.startsWith("BaoCao_DonDatHang_PO-B9C0D2_"));
});

// =========================================================================
// 2. [Boundary Values] - Giá trị biên (0 item, 1 item, ký tự đặc biệt CSV)
// =========================================================================
test("[Boundary Values] Yêu cầu có 0 sản phẩm vẫn xuất header hợp lệ", () => {
  const emptyItemsPr = {
    _id: "65f1a2b3c4d5e6f7a8b9c0d3",
    prCode: "PR-EMPTY-0",
    branchName: "Chi nhánh Thủ Đức",
    status: "DRAFT",
    items: [],
  };

  const csv = buildPrReportCsvContent(emptyItemsPr);
  assert.ok(csv.includes('"Tổng số mặt hàng","0"'));
  assert.ok(csv.includes('"STT","Tên thuốc / Dược phẩm"'));
});

test("[Boundary Values] Escape chính xác dấu ngoặc kép, dấu phẩy, xuống dòng và làm sạch tên file", () => {
  const specialPr = {
    _id: "65f1a2b3c4d5e6f7a8b9c0d4",
    prCode: "PR/2026:01*?",
    branchName: 'Chi nhánh "Trung tâm", Q.3',
    reason: "Cần gấp\nCho đợt dịch",
    status: "REJECTED",
    rejectionReason: 'Vượt hạn mức "tạm thời"',
    items: [
      {
        medicineName: 'Thuốc "A, B"',
        requestedQuantity: 1,
      },
    ],
  };

  const csv = buildPrReportCsvContent(specialPr);
  assert.ok(csv.includes('""Trung tâm"", Q.3'));
  assert.ok(csv.includes('"Cần gấp Cho đợt dịch"'));
  assert.ok(csv.includes('""A, B""'));
  assert.ok(csv.includes("Lý do từ chối"));

  const filename = buildPrReportFilename(specialPr);
  assert.ok(!/[/:*?]/.test(filename), "Tên file không được chứa ký tự không hợp lệ");
});

// =========================================================================
// 3. [Abnormal Values] - Dữ liệu dị thường, null/undefined, ngày lỗi
// =========================================================================
test("[Abnormal Values] Ném lỗi rõ ràng khi dữ liệu PR là null hoặc undefined", () => {
  assert.throws(() => buildPrReportCsvContent(null), /không hợp lệ/);
  assert.throws(() => buildPrReportCsvContent(undefined), /không hợp lệ/);
});

test("[Abnormal Values] Xử lý an toàn khi thiếu ngày tạo, ngày tạo sai định dạng hoặc số lượng NaN", () => {
  const malformedPr = {
    prCode: "",
    createdAt: "invalid-date-string",
    status: "UNKNOWN_STATUS",
    items: [
      {
        medicineName: null,
        requestedQuantity: "abc",
      },
    ],
  };

  const csv = buildPrReportCsvContent(malformedPr);
  assert.ok(csv.includes("PR-UNKNOWN"));
  assert.ok(csv.includes('"Ngày tạo","—"'));
  assert.ok(csv.includes("UNKNOWN_STATUS"));
  assert.ok(csv.includes('"0"'));
});

console.log("\n----------------------------------------------------------------------");
console.log(`📊 KẾT QUẢ: ${passed} passed, ${failed} failed`);
console.log("----------------------------------------------------------------------");

if (failed > 0) {
  process.exit(1);
}
