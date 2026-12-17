const { reconcileWarehouseLocations } = require('../../../scripts/reconcile-warehouse-locations');

/**
 * Tạo mock collection MongoDB tối giản trong bộ nhớ để kiểm thử logic đối soát
 */
function createMockCollection(initialDocs: any[]) {
  const docs = initialDocs.map((d) => ({ ...d, location: d.location ? { ...d.location } : d.location }));

  const matchFilter = (doc: any, filter: any = {}): boolean => {
    for (const [k, v] of Object.entries(filter)) {
      if (k === '$or' && Array.isArray(v)) {
        if (!v.some((sub: any) => matchFilter(doc, sub))) return false;
      } else if (v && typeof v === 'object' && '$exists' in (v as any)) {
        const exists = doc[k] !== undefined;
        if (exists !== Boolean((v as any).$exists)) return false;
      } else if (k === '_id' && v && typeof v === 'object' && '$in' in (v as any)) {
        if (!(v as any).$in.some((id: any) => String(id) === String(doc._id))) return false;
      } else if (doc[k] !== v) {
        return false;
      }
    }
    return true;
  };

  return {
    _docs: docs,
    find(filter: any = {}) {
      const matched = docs.filter((d) => matchFilter(d, filter));
      return {
        toArray: async () => matched.map((d) => ({ ...d })),
      };
    },
    async updateOne(filter: any, update: any) {
      let modifiedCount = 0;
      for (const doc of docs) {
        if (!matchFilter(doc, filter)) continue;
        if (update.$set) {
          for (const [pathKey, val] of Object.entries(update.$set)) {
            if (pathKey.includes('.')) {
              const [root, child] = pathKey.split('.');
              doc[root] = { ...(doc[root] || {}), [child]: val };
            } else {
              doc[pathKey] = val;
            }
          }
        }
        if (update.$unset) {
          for (const pathKey of Object.keys(update.$unset)) {
            delete doc[pathKey];
          }
        }
        modifiedCount++;
        break;
      }
      return { modifiedCount };
    },
    async updateMany(filter: any, update: any) {
      let modifiedCount = 0;
      for (const doc of docs) {
        if (!matchFilter(doc, filter)) continue;
        if (update.$unset) {
          for (const pathKey of Object.keys(update.$unset)) {
            delete doc[pathKey];
          }
        }
        modifiedCount++;
      }
      return { modifiedCount };
    },
    async deleteMany(filter: any) {
      const before = docs.length;
      for (let i = docs.length - 1; i >= 0; i--) {
        if (matchFilter(docs[i], filter)) {
          docs.splice(i, 1);
        }
      }
      return { deletedCount: before - docs.length };
    },
    async insertMany(newDocs: any[]) {
      const insertedIds: any = {};
      newDocs.forEach((d, idx) => {
        const clone = { _id: d._id || `gen-${docs.length + 1}`, ...d };
        docs.push(clone);
        insertedIds[idx] = clone._id;
      });
      return { insertedCount: newDocs.length, insertedIds };
    },
  };
}

function buildMockDb(seed: { medicines: any[]; medicinelocations: any[]; medicinebatches: any[] }) {
  const cols: Record<string, any> = {
    medicines: createMockCollection(seed.medicines),
    medicinelocations: createMockCollection(seed.medicinelocations),
    medicinebatches: createMockCollection(seed.medicinebatches),
  };
  return {
    collection: (name: string) => cols[name],
    _cols: cols,
  };
}

describe('reconcileWarehouseLocations (Phương án A - Dry Run & Apply)', () => {
  // =========================================================================
  // 1. NHÓM GIÁ TRỊ CHUẨN (Normal Values)
  // =========================================================================
  describe('[Normal Values] Tách lô đè nhầm, chuẩn hóa slotType RESERVE và đồng bộ tồn kho', () => {
    it('chế độ --dry-run lập báo cáo chính xác và KHÔNG ghi thay đổi xuống DB', async () => {
      const db = buildMockDb({
        medicines: [
          { _id: 'med-owner', name: 'Thuốc Chủ Ô A1', stock: 100, status: 'In Stock' },
          { _id: 'med-empty-owner', name: 'Thuốc Ô Đang Trống', stock: 0, status: 'Out of Stock' },
          { _id: 'med-intruder', name: 'Thuốc Bị Đè Nhầm', stock: 0, status: 'Out of Stock' },
          { _id: 'med-demo', name: 'Thuốc Demo Dự Trữ', stock: 10, status: 'In Stock' },
        ],
        medicinelocations: [
          {
            _id: 'loc-a1',
            zone: 'A',
            rack: 'A1',
            shelf: 1,
            bin: 1,
            medicineId: 'med-owner',
            medicineName: 'Thuốc Chủ Ô A1',
            binStatus: 'OCCUPIED',
            currentStock: 999,
          },
          {
            _id: 'loc-empty-marked-occupied',
            zone: 'A',
            rack: 'A1',
            shelf: 1,
            bin: 2,
            medicineId: 'med-empty-owner',
            medicineName: 'Thuốc Đã Hết Ở Ô Này',
            binStatus: 'OCCUPIED',
          },
          {
            _id: 'loc-reserve-bad',
            zone: 'RESERVE',
            rack: 'RES4',
            shelf: 1,
            bin: 1,
            medicineId: 'med-demo',
            medicineName: 'Thuốc Demo Dự Trữ',
            binStatus: 'OCCUPIED',
          },
        ],
        medicinebatches: [
          {
            _id: 'b-owner',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-owner',
            batchNo: 'LOT-OWNER',
            stock: 100,
            status: 'ACTIVE',
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
          {
            _id: 'b-intruder',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-intruder',
            batchNo: 'LOT-INTRUDER',
            stock: 45,
            status: 'ACTIVE',
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
          {
            _id: 'b-demo-bad-slot',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-demo',
            batchNo: 'DEMO-R2-1',
            stock: 25,
            status: 'ACTIVE',
            location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
        ],
      });

      const report = await reconcileWarehouseLocations(db, { apply: false });
      expect(report.mode).toBe('DRY_RUN');
      expect(report.summary.batchRelocationsCount).toBe(1);
      expect(report.summary.reserveSlotTypeFixesCount).toBe(1);
      expect(report.summary.reserveLocationsRemovedCount).toBe(1);
      expect(report.summary.binStatusFixesCount).toBe(1);
      expect(report.summary.legacyCurrentStockRemovedCount).toBe(1);
      expect(report.summary.medicineStockFixesCount).toBe(2);

      // Bảo đảm DRY_RUN không sửa dữ liệu thật
      expect(db._cols.medicinelocations._docs).toHaveLength(3);
      expect(db._cols.medicines._docs.find((m: any) => m._id === 'med-intruder').stock).toBe(0);
    });

    it('chế độ --apply thực thi sạch sẽ và chạy lại lần 2 đạt tính idempotent (0 thay đổi)', async () => {
      const db = buildMockDb({
        medicines: [
          { _id: 'med-owner', name: 'Thuốc Chủ', stock: 50, status: 'IN_STOCK' },
          { _id: 'med-intruder', name: 'Thuốc Ké', stock: 0, status: 'OUT_OF_STOCK' },
        ],
        medicinelocations: [
          {
            _id: 'loc-1',
            zone: 'A',
            rack: 'A1',
            shelf: 1,
            bin: 1,
            medicineId: 'med-owner',
            binStatus: 'EMPTY',
            currentStock: 10,
          },
          {
            _id: 'loc-res',
            zone: 'RESERVE',
            rack: 'RES4',
            shelf: 1,
            bin: 1,
            medicineId: 'med-intruder',
          },
        ],
        medicinebatches: [
          {
            _id: 'b-1',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-owner',
            batchNo: 'L1',
            stock: 50,
            status: 'ACTIVE',
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
          {
            _id: 'b-2',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-intruder',
            batchNo: 'L2',
            stock: 80,
            status: 'ACTIVE',
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
        ],
      });

      const applied = await reconcileWarehouseLocations(db, { apply: true });
      expect(applied.mode).toBe('APPLIED');
      expect(applied.summary.batchRelocationsCount).toBe(1);

      // Lô med-intruder phải rời khỏi A-A1-1-1 vì chủ là med-owner (ưu tiên ô chính trống nếu còn, hoặc RESERVE)
      const movedBatch = db._cols.medicinebatches._docs.find((b: any) => b._id === 'b-2');
      expect(
        `${movedBatch.location.zone}:${movedBatch.location.rack}:${movedBatch.location.shelf}:${movedBatch.location.bin}`,
      ).not.toBe('A:A1:1:1');

      // Bản ghi RESERVE sai chuẩn trong medicinelocations đã bị xóa
      expect(db._cols.medicinelocations._docs.some((l: any) => l.zone === 'RESERVE')).toBe(false);
      // Trường currentStock legacy đã bị gỡ
      expect(db._cols.medicinelocations._docs[0].currentStock).toBeUndefined();
      // Stock của med-intruder đã đồng bộ thành 80
      expect(db._cols.medicines._docs.find((m: any) => m._id === 'med-intruder').stock).toBe(80);

      // Chạy lại lần thứ 2 -> mọi bộ đếm đều bằng 0
      const rerun = await reconcileWarehouseLocations(db, { apply: true });
      expect(rerun.summary).toEqual({
        batchRelocationsCount: 0,
        reserveSlotTypeFixesCount: 0,
        reserveLocationsRemovedCount: 0,
        sameMedReplenishmentsCount: 0,
        releasedEmptyLocationsCount: 0,
        newMainLocationsCreatedCount: 0,
        reserveToNewMainBatchesCount: 0,
        zoneMatchedNewBinsCount: 0,
        zoneFallbackNewBinsCount: 0,
        binStatusFixesCount: 0,
        legacyCurrentStockRemovedCount: 0,
        medicineStockFixesCount: 0,
        appliedMedicineStockFixesCount: 0,
        skippedConcurrentStockUpdatesCount: 0,
      });
    });
  });

  // =========================================================================
  // 2. NHÓM GIÁ TRỊ BIÊN (Boundary Values)
  // =========================================================================
  describe('[Boundary Values] Kho rỗng và lô đã hủy / hết tồn', () => {
    it('xử lý an toàn khi tất cả collection rỗng và bỏ qua lô DISPOSED/stock=0 khi cộng tồn', async () => {
      const emptyDb = buildMockDb({ medicines: [], medicinelocations: [], medicinebatches: [] });
      const emptyReport = await reconcileWarehouseLocations(emptyDb, { apply: false });
      expect(emptyReport.summary.batchRelocationsCount).toBe(0);
      expect(emptyReport.summary.medicineStockFixesCount).toBe(0);

      const dbWithDisposed = buildMockDb({
        medicines: [{ _id: 'm-0', name: 'Thuốc Hết Hàng', stock: 99, status: 'IN_STOCK' }],
        medicinelocations: [
          { _id: 'loc-0', zone: 'A', rack: 'A1', shelf: 1, bin: 1, medicineId: 'm-0', binStatus: 'OCCUPIED' },
        ],
        medicinebatches: [
          {
            _id: 'b-disposed',
            branchId: 'CENTRAL_WH',
            medicineId: 'm-0',
            stock: 99,
            status: 'DISPOSED',
            location: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
        ],
      });

      const reportDisposed = await reconcileWarehouseLocations(dbWithDisposed, { apply: true });
      expect(reportDisposed.summary.medicineStockFixesCount).toBe(1);
      expect(dbWithDisposed._cols.medicines._docs[0].stock).toBe(0);
      expect(dbWithDisposed._cols.medicines._docs[0].status).toBe('Out of Stock');
      expect(dbWithDisposed._cols.medicinelocations._docs[0].binStatus).toBe('EMPTY');
    });
  });

  // =========================================================================
  // 3. NHÓM GIÁ TRỊ DỊ THƯỜNG (Abnormal Values)
  // =========================================================================
  describe('[Abnormal Values] Thiếu kết nối DB hoặc dữ liệu lô thiếu location', () => {
    it('ném lỗi rõ ràng khi không truyền đối tượng db', async () => {
      await expect(reconcileWarehouseLocations(null)).rejects.toThrow(/Thiếu đối tượng kết nối/);
    });

    it('không bị crash khi lô hàng thiếu object location hoặc trỏ medicineId không tồn tại', async () => {
      const db = buildMockDb({
        medicines: [{ _id: 'm-valid', name: 'Thuốc Hợp Lệ', stock: 10, status: 'IN_STOCK' }],
        medicinelocations: [],
        medicinebatches: [
          { _id: 'b-orphan', branchId: 'CENTRAL_WH', medicineId: 'm-missing', stock: 15, status: 'ACTIVE' },
          { _id: 'b-valid', branchId: 'CENTRAL_WH', medicineId: 'm-valid', stock: 10, status: 'ACTIVE' },
        ],
      });

      const report = await reconcileWarehouseLocations(db, { apply: false });
      expect(report.mode).toBe('DRY_RUN');
      expect(report.summary.medicineStockFixesCount).toBe(0);
    });
  });

  // =========================================================================
  // 4. CÁCH 2 (--replenish): CHÂM HÀNG TỪ RESERVE LÊN LẤP ĐẦY Ô MAIN TRỐNG
  // =========================================================================
  describe('[Normal Values] Cách 2: Kéo hàng từ RESERVE lên ô MAIN đang trống', () => {
    it('kéo lô cùng thuốc lên ô trống của chính nó, giải phóng ô hết hàng và đưa thuốc RESERVE khớp nhóm GSP lên thế chỗ', async () => {
      const db = buildMockDb({
        medicines: [
          { _id: 'med-same', name: 'Salonpas', category: 'Giảm đau', unit: 'Hộp', stock: 120, status: 'In Stock' },
          { _id: 'med-dead', name: 'Thuốc Đã Hết Sạch', category: 'Kháng sinh', unit: 'Hộp', stock: 0, status: 'Out of Stock' },
          { _id: 'med-res-a', name: 'Amoxicillin 500mg', category: 'Kháng sinh', unit: 'Hộp', stock: 150, status: 'In Stock' },
        ],
        medicinelocations: [
          { _id: 'loc-same', zone: 'B', rack: 'B1', shelf: 1, bin: 1, medicineId: 'med-same', medicineName: 'Salonpas', binStatus: 'EMPTY' },
          { _id: 'loc-dead', zone: 'A', rack: 'A1', shelf: 1, bin: 1, medicineId: 'med-dead', medicineName: 'Thuốc Đã Hết Sạch', binStatus: 'EMPTY' },
        ],
        medicinebatches: [
          {
            _id: 'b-same-res',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-same',
            batchNo: 'LOT-SAME-FEFO',
            stock: 120,
            reservedQty: 0,
            status: 'ACTIVE',
            expDate: new Date('2028-03-01'),
            location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' },
          },
          {
            _id: 'b-res-a',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-res-a',
            batchNo: 'LOT-RES-A',
            stock: 150,
            reservedQty: 0,
            status: 'ACTIVE',
            expDate: new Date('2028-04-01'),
            location: { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 2, slotType: 'RESERVE' },
          },
        ],
      });

      const applied = await reconcileWarehouseLocations(db, { apply: true, replenish: true });
      expect(applied.replenishEnabled).toBe(true);
      expect(applied.summary.sameMedReplenishmentsCount).toBe(1);
      expect(applied.summary.releasedEmptyLocationsCount).toBe(1);
      expect(applied.summary.newMainLocationsCreatedCount).toBe(1);
      expect(applied.summary.zoneMatchedNewBinsCount).toBe(1);

      // Lô Salonpas phải được đưa lên đúng B-B1-1-1
      const movedSame = db._cols.medicinebatches._docs.find((b: any) => b._id === 'b-same-res');
      expect(movedSame.location).toMatchObject({ zone: 'B', rack: 'B1', shelf: 1, bin: 1, slotType: 'MAIN' });

      // Ô A-A1-1-1 phải được giải phóng khỏi med-dead và gán mới cho med-res-a (khớp Khu A Kháng sinh)
      const a1Doc = db._cols.medicinelocations._docs.find((l: any) => l.zone === 'A' && l.bin === 1);
      expect(a1Doc.medicineId).toBe('med-res-a');
      expect(a1Doc.binStatus).toBe('OCCUPIED');

      const movedResA = db._cols.medicinebatches._docs.find((b: any) => b._id === 'b-res-a');
      expect(movedResA.location).toMatchObject({ zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' });
    });
  });

  describe('[Boundary Values] & [Abnormal Values] Cách 2 bảo vệ lô giữ chỗ, lô quá hạn/cách ly và tránh trùng index', () => {
    it('tuyệt đối không chuyển các lô đang reservedQty > 0, hết hạn hoặc QUARANTINED từ RESERVE lên MAIN', async () => {
      const db = buildMockDb({
        medicines: [
          { _id: 'med-dead', name: 'Thuốc Hết', category: 'Kháng sinh', stock: 0, status: 'Out of Stock' },
          { _id: 'med-res-blocked', name: 'Thuốc Bị Giữ Hoặc Quá Hạn', category: 'Kháng sinh', stock: 100, status: 'In Stock' },
        ],
        medicinelocations: [
          { _id: 'loc-dead', zone: 'A', rack: 'A1', shelf: 1, bin: 1, medicineId: 'med-dead', binStatus: 'EMPTY' },
        ],
        medicinebatches: [
          {
            _id: 'b-reserved',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-res-blocked',
            stock: 50,
            reservedQty: 10,
            status: 'ACTIVE',
            expDate: new Date('2029-01-01'),
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1, slotType: 'RESERVE' },
          },
          {
            _id: 'b-expired',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-res-blocked',
            stock: 50,
            reservedQty: 0,
            status: 'ACTIVE',
            expDate: new Date('2020-01-01'),
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 2, slotType: 'RESERVE' },
          },
          {
            _id: 'b-quarantined',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-res-blocked',
            stock: 50,
            reservedQty: 0,
            status: 'QUARANTINED',
            expDate: new Date('2029-01-01'),
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 3, slotType: 'RESERVE' },
          },
        ],
      });

      const report = await reconcileWarehouseLocations(db, { apply: true, replenish: true });
      expect(report.summary.reserveToNewMainBatchesCount).toBe(0);
      expect(report.summary.newMainLocationsCreatedCount).toBe(0);
      // Cả 3 lô đều phải giữ nguyên ở RESERVE
      for (const b of db._cols.medicinebatches._docs) {
        expect(b.location.zone).toBe('RESERVE');
      }
    });

    it('ATK-04: bỏ qua cập nhật medicines.stock khi có traffic đổi tồn kho đồng thời (CAS) hoặc bật --skip-stock-sync', async () => {
      const db = buildMockDb({
        medicines: [
          { _id: 'med-cas', name: 'Thuốc Đang Giao Dịch', stock: 999, status: 'In Stock' },
        ],
        medicinelocations: [],
        medicinebatches: [
          {
            _id: 'b-cas',
            branchId: 'CENTRAL_WH',
            medicineId: 'med-cas',
            stock: 50,
            status: 'ACTIVE',
            location: { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1, slotType: 'RESERVE' },
          },
        ],
      });

      // Giả lập thuốc bị thay đổi tồn kho bởi giao dịch khác trước bước updateOne của script
      const origUpdateOne = db._cols.medicines.updateOne;
      db._cols.medicines.updateOne = async (filter: any, update: any) => {
        if (filter && filter._id === 'med-cas') {
          db._cols.medicines._docs[0].stock = 1234;
        }
        return origUpdateOne(filter, update);
      };

      const casReport = await reconcileWarehouseLocations(db, { apply: true, replenish: false });
      expect(casReport.summary.medicineStockFixesCount).toBe(1);
      expect(casReport.summary.appliedMedicineStockFixesCount).toBe(0);
      expect(casReport.summary.skippedConcurrentStockUpdatesCount).toBe(1);
      expect(db._cols.medicines._docs[0].stock).toBe(1234);

      const skipReport = await reconcileWarehouseLocations(db, {
        apply: true,
        replenish: false,
        skipStockSync: true,
      });
      expect(skipReport.skipStockSync).toBe(true);
      expect(skipReport.summary.medicineStockFixesCount).toBe(0);
    });
  });
});
