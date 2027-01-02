import {
  buildSequentialBatchNo,
  isLegacyInitBatchNo,
  normalizeBatchCodeSegment,
} from '../../../apps/inventory-service/src/medicine/batch-naming.helper';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planInitBatchRenames } = require('../../../scripts/migrate-init-batches');

// Bộ kiểm thử chuẩn hóa mã lô tuần tự và script migrate bỏ INIT-BATCH / INIT-<sku>
describe('Batch Naming Helper & migrate-init-batches', () => {
  const fixedDate = new Date('2027-01-02T00:00:00Z');

  describe('[Normal Values]', () => {
    it('Sinh mã lô tuần tự LOT-YYMM-<SKU>-01, 02, 03 không dùng tiền tố INIT', () => {
      const b1 = buildSequentialBatchNo('PARA-500', [], fixedDate);
      const b2 = buildSequentialBatchNo('PARA-500', [b1], fixedDate);
      const b3 = buildSequentialBatchNo('PARA-500', [b1, b2], fixedDate);

      expect(b1).toBe('LOT-2701-PARA500-01');
      expect(b2).toBe('LOT-2701-PARA500-02');
      expect(b3).toBe('LOT-2701-PARA500-03');
      expect(isLegacyInitBatchNo(b1)).toBe(false);
    });

    it('planInitBatchRenames đổi tên INIT-BATCH và INIT-<sku> sang mã lô tuần tự và đồng bộ branch_inventories', () => {
      const medicineSkuMap = new Map([['med-1', 'AMOX500']]);
      const batches = [
        {
          _id: 'b-1',
          medicineId: 'med-1',
          branchId: 'CENTRAL_WH',
          batchNo: 'INIT-BATCH',
          mfgDate: new Date('2027-01-01T00:00:00Z'),
        },
        {
          _id: 'b-2',
          medicineId: 'med-1',
          branchId: 'CENTRAL_WH',
          batchNo: 'INIT-AMOX500',
          mfgDate: new Date('2027-01-05T00:00:00Z'),
        },
        {
          _id: 'b-3',
          medicineId: 'med-1',
          branchId: 'CENTRAL_WH',
          batchNo: 'LOT-2701-AMOX500-01',
          mfgDate: new Date('2027-01-03T00:00:00Z'),
        },
      ];
      const branchInventories = [
        {
          _id: 'inv-1',
          medicineId: 'med-1',
          branchId: 'CENTRAL_WH',
          batchNo: 'INIT-BATCH',
          mfgDate: new Date('2027-01-01T00:00:00Z'),
        },
      ];

      const plan = planInitBatchRenames({ batches, branchInventories, medicineSkuMap });

      // Không đụng vào lô b-3 đã chuẩn; tự nhảy qua số 01 sang 02 và 03
      expect(plan.batchUpdates).toHaveLength(2);
      expect(plan.batchUpdates[0].newBatchNo).toBe('LOT-2701-AMOX500-02');
      expect(plan.batchUpdates[1].newBatchNo).toBe('LOT-2701-AMOX500-03');
      // branch_inventories khớp đúng mã lô mới của cùng medicineId + branchId + oldBatchNo
      expect(plan.branchUpdates[0].newBatchNo).toBe('LOT-2701-AMOX500-02');
    });
  });

  describe('[Boundary Values]', () => {
    it('Xử lý SKU dài hơn 8 ký tự, ngày biên tháng 12 và tránh đụng số thứ tự khi có lỗ trống', () => {
      const decDate = new Date('2026-12-31T23:59:59Z');
      expect(normalizeBatchCodeSegment('ABCDEFGHIJKLMNOP')).toBe('ABCDEFGH');
      const next = buildSequentialBatchNo(
        'PARA',
        ['LOT-2612-PARA-01', 'LOT-2612-PARA-03'],
        decDate,
      );
      expect(next).toBe('LOT-2612-PARA-02');
    });

    it('Nhận diện đúng các biến thể INIT legacy và không nhận nhầm mã lô thường', () => {
      expect(isLegacyInitBatchNo('INIT')).toBe(true);
      expect(isLegacyInitBatchNo('INIT-BATCH')).toBe(true);
      expect(isLegacyInitBatchNo('init_001')).toBe(true);
      expect(isLegacyInitBatchNo('INITIAL-CHECK')).toBe(false);
      expect(isLegacyInitBatchNo('LOT-2701-PARA-01')).toBe(false);
    });
  });

  describe('[Abnormal Values]', () => {
    it('An toàn khi SKU rỗng/null/chứa ký tự đặc biệt hoặc ngày không hợp lệ', () => {
      const code = buildSequentialBatchNo('!@#$%', [], new Date('invalid-date'));
      expect(code).toMatch(/^LOT-\d{4}-MED-01$/);
      expect(isLegacyInitBatchNo(null)).toBe(false);
      expect(isLegacyInitBatchNo('')).toBe(false);
    });

    it('planInitBatchRenames trả về danh sách rỗng khi dữ liệu không còn mã lô INIT', () => {
      const plan = planInitBatchRenames({
        batches: [{ _id: 'x', medicineId: 'm1', branchId: 'BR-001', batchNo: 'LOT-2612-TEST-01' }],
        branchInventories: [],
        medicineSkuMap: new Map(),
      });
      expect(plan.batchUpdates).toEqual([]);
      expect(plan.branchUpdates).toEqual([]);
    });
  });
});
