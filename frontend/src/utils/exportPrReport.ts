// Bộ công cụ xuất báo cáo chi tiết cho từng Yêu cầu nhập thuốc (PR) hoặc Đơn đặt hàng (PO)

/**
 * Ánh xạ mã trạng thái PR/PO sang nhãn tiếng Việt chuẩn để hiển thị trong báo cáo.
 */
const STATUS_LABEL_MAP: Record<string, string> = {
  SUBMITTED: "Đã gửi — Chờ xử lý",
  DISPATCH_PENDING: "Chờ xuất kho",
  SHIPPING: "Đang giao hàng",
  COMPLETED: "Hoàn thành",
  OUT_OF_STOCK: "Hết hàng",
  CONSOLIDATED: "Đã gom đơn / Tạo PO",
  APPROVED: "Đã được duyệt",
  REJECTED: "Bị từ chối",
  URGENT_PENDING: "Hỏa tốc — Chờ duyệt",
  WAREHOUSE_SUBMITTED: "Kho đã gửi Admin",
  DRAFT: "Bản nháp",
  CANCELLED: "Đã hủy",
  PENDING_APPROVAL: "Chờ Admin duyệt",
  ORDERED: "Đã đặt hàng",
  RECEIVED: "Đã nhận hàng",
};

/**
 * Chuẩn hóa một ô dữ liệu CSV, tự động bọc dấu ngoặc kép và escape ký tự đặc biệt.
 */
function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '""';
  }
  const str = String(value).replace(/\r?\n/g, " ");
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Định dạng ngày giờ theo chuẩn Việt Nam (dd/mm/yyyy HH:mm:ss) một cách an toàn.
 */
function formatDateVi(dateInput: unknown): string {
  if (!dateInput) return "—";
  const d = new Date(dateInput as string | number | Date);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("vi-VN");
}

export interface ExportPrReportOptions {
  /** Đánh dấu nếu bản ghi đang xuất là Đơn đặt hàng (PO) thay vì Yêu cầu nhập thuốc (PR) */
  isPurchaseOrder?: boolean;
  /** Tên nhà cung cấp (nếu là PO) */
  supplierName?: string;
}

/**
 * Tạo nội dung CSV (có UTF-8 BOM) cho một yêu cầu nhập thuốc (PR) hoặc đơn hàng (PO).
 */
export function buildPrReportCsvContent(
  pr: Record<string, any>,
  options: ExportPrReportOptions = {}
): string {
  if (!pr || typeof pr !== "object") {
    throw new Error("Dữ liệu yêu cầu nhập thuốc không hợp lệ để xuất báo cáo.");
  }

  const isPO = Boolean(options.isPurchaseOrder);
  const code = isPO
    ? pr.poCode || `PO-${String(pr._id || "").slice(-6).toUpperCase() || "UNKNOWN"}`
    : pr.prCode || `PR-${String(pr._id || "").slice(-6).toUpperCase() || "UNKNOWN"}`;

  const statusText = STATUS_LABEL_MAP[pr.status] || pr.status || "Không xác định";
  const items: any[] = Array.isArray(pr.items) ? pr.items : [];

  const totalCost = isPO
    ? Number(pr.totalAmount || 0)
    : Number(pr.totalEstimatedCost || 0);

  const lines: string[] = [];

  // Phần thông tin tổng quan của phiếu yêu cầu
  lines.push(
    [
      escapeCsvCell(
        isPO ? "BÁO CÁO CHI TIẾT ĐƠN ĐẶT HÀNG (PO)" : "BÁO CÁO CHI TIẾT YÊU CẦU NHẬP THUỐC (PR)"
      ),
    ].join(",")
  );
  lines.push([escapeCsvCell(isPO ? "Mã PO" : "Mã yêu cầu (PR)"), escapeCsvCell(code)].join(","));

  if (isPO) {
    lines.push(
      [escapeCsvCell("Nhà cung cấp"), escapeCsvCell(options.supplierName || pr.supplierName || pr.supplierId || "—")].join(",")
    );
  } else {
    lines.push(
      [escapeCsvCell("Chi nhánh yêu cầu"), escapeCsvCell(pr.branchName || pr.branchId || "—")].join(",")
    );
  }

  lines.push([escapeCsvCell("Ngày tạo"), escapeCsvCell(formatDateVi(pr.createdAt))].join(","));
  lines.push([escapeCsvCell("Trạng thái"), escapeCsvCell(statusText)].join(","));

  if (!isPO) {
    lines.push([escapeCsvCell("Lý do yêu cầu"), escapeCsvCell(pr.reason || "—")].join(","));
  }

  if (pr.rejectionReason) {
    lines.push([escapeCsvCell("Lý do từ chối"), escapeCsvCell(pr.rejectionReason)].join(","));
  }

  lines.push([escapeCsvCell("Tổng số mặt hàng"), escapeCsvCell(items.length)].join(","));
  lines.push(
    [
      escapeCsvCell(isPO ? "Tổng tiền (VNĐ)" : "Chi phí ước tính (VNĐ)"),
      escapeCsvCell(totalCost > 0 ? totalCost.toLocaleString("vi-VN") : "0"),
    ].join(",")
  );
  lines.push([escapeCsvCell("Ngày xuất báo cáo"), escapeCsvCell(formatDateVi(new Date()))].join(","));

  // Dòng trống phân tách phần chi tiết danh sách dược phẩm
  lines.push("");

  // Tiêu đề bảng chi tiết thuốc
  const headers = [
    "STT",
    "Tên thuốc / Dược phẩm",
    "Mã thuốc",
    "Đơn vị tính",
    "Số lượng yêu cầu",
    "Đơn giá ước tính (VNĐ)",
    "Thành tiền ước tính (VNĐ)",
  ];
  lines.push(headers.map(escapeCsvCell).join(","));

  // Danh sách từng thuốc trong yêu cầu
  items.forEach((item, index) => {
    const qty = Number(isPO ? item?.quantity ?? item?.requestedQuantity ?? 0 : item?.requestedQuantity ?? item?.quantity ?? 0);
    const unitPrice = Number(item?.unitPrice ?? item?.estimatedPrice ?? item?.costPrice ?? 0);
    const lineTotal = Number(item?.totalPrice ?? item?.estimatedTotal ?? (unitPrice > 0 ? qty * unitPrice : 0));

    const row = [
      index + 1,
      item?.medicineName || item?.name || item?.medicineId || "—",
      item?.medicineCode || item?.sku || item?.medicineId || "—",
      item?.unit || "Hộp",
      Number.isFinite(qty) ? qty : 0,
      unitPrice > 0 ? unitPrice.toLocaleString("vi-VN") : "—",
      lineTotal > 0 ? lineTotal.toLocaleString("vi-VN") : "—",
    ];
    lines.push(row.map(escapeCsvCell).join(","));
  });

  // Thêm UTF-8 BOM (\uFEFF) để Excel hiển thị đúng tiếng Việt có dấu
  return "\uFEFF" + lines.join("\n");
}

/**
 * Tạo tên file báo cáo hợp lệ cho từng yêu cầu nhập thuốc.
 */
export function buildPrReportFilename(
  pr: Record<string, any>,
  options: ExportPrReportOptions = {}
): string {
  const isPO = Boolean(options.isPurchaseOrder);
  const rawCode = isPO
    ? pr?.poCode || `PO-${String(pr?._id || "UNKNOWN").slice(-6).toUpperCase()}`
    : pr?.prCode || `PR-${String(pr?._id || "UNKNOWN").slice(-6).toUpperCase()}`;

  const safeCode = String(rawCode).replace(/[^a-zA-Z0-9_-]/g, "_");
  const dateStr = new Date().toISOString().slice(0, 10);
  const prefix = isPO ? "BaoCao_DonDatHang" : "BaoCao_YeuCauNhapThuoc";
  return `${prefix}_${safeCode}_${dateStr}.csv`;
}

/**
 * Kích hoạt tải xuống file báo cáo CSV cho một yêu cầu nhập thuốc (PR) hoặc đơn hàng (PO).
 */
export function exportPrReport(
  pr: Record<string, any>,
  options: ExportPrReportOptions = {}
): boolean {
  const csvContent = buildPrReportCsvContent(pr, options);
  const filename = buildPrReportFilename(pr, options);

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  return true;
}
