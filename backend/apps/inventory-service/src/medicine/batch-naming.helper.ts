/**
 * batch-naming.helper.ts
 * Chuẩn hóa quy tắc đặt mã lô dược phẩm tuần tự (LOT-YYMM-<SKU>-01, 02, 03...),
 * loại bỏ hoàn toàn mã lô mặc định khó truy vết kiểu "INIT-BATCH" / "INIT-<sku>".
 */

const LEGACY_INIT_REGEX = /^INIT(?:[-_]|$)/i;

/**
 * Kiểm tra một mã lô có phải định dạng legacy INIT / INIT-BATCH hay không.
 */
export function isLegacyInitBatchNo(batchNo?: string | null): boolean {
  const normalized = String(batchNo || '').trim();
  if (!normalized) return false;
  return LEGACY_INIT_REGEX.test(normalized);
}

/**
 * Chuẩn hóa phần nhận diện thuốc (SKU hoặc đoạn ObjectId) thành chuỗi chữ-số in hoa tối đa 8 ký tự.
 */
export function normalizeBatchCodeSegment(skuOrId?: string | null): string {
  const cleaned = String(skuOrId || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return cleaned || 'MED';
}

/**
 * Sinh mã lô tuần tự duy nhất không trùng với danh sách mã lô hiện có của cùng một thuốc.
 * Ví dụ: LOT-2701-PARA500-01, LOT-2701-PARA500-02, LOT-2701-PARA500-03...
 */
export function buildSequentialBatchNo(
  skuOrId: string | null | undefined,
  existingBatchNos: Array<string | null | undefined> = [],
  refDate: Date = new Date(),
): string {
  const safeDate =
    refDate instanceof Date && !Number.isNaN(refDate.getTime())
      ? refDate
      : new Date();
  const yy = String(safeDate.getUTCFullYear()).slice(-2);
  const mm = String(safeDate.getUTCMonth() + 1).padStart(2, '0');
  const segment = normalizeBatchCodeSegment(skuOrId);
  const prefix = `LOT-${yy}${mm}-${segment}-`;

  const taken = new Set(
    existingBatchNos
      .map((b) => String(b || '').trim().toUpperCase())
      .filter(Boolean),
  );

  // Tìm số thứ tự nhỏ nhất chưa bị sử dụng (bắt đầu từ 01)
  let seq = 1;
  while (seq < 100000) {
    const suffix = String(seq).padStart(2, '0');
    const candidate = `${prefix}${suffix}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
    seq += 1;
  }

  // Fallback an toàn hiếm gặp khi vượt quá 99.999 lô trong cùng tháng
  return `${prefix}${Date.now().toString(36).toUpperCase()}`;
}
