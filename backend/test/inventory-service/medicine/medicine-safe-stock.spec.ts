import { MedicineService } from '../../../apps/inventory-service/src/medicine/medicine.service';

describe('MedicineService.getSafeStockChain', () => {
  let service: MedicineService;
  let medicineModel: any;
  let batchModel: any;
  let txnModel: any;
  let poCursor: any;
  let grnCursor: any;
  let mockCollection: jest.Mock;

  const makeChain = (data: any) => {
    const chain: any = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(data),
    };
    return chain;
  };

  beforeEach(() => {
    poCursor = {
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([]),
    };
    grnCursor = {
      limit: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([]),
    };
    mockCollection = jest.fn((name: string) => ({
      find: jest.fn().mockReturnValue(name === 'purchaseorders' ? poCursor : grnCursor),
    }));

    medicineModel = {
      find: jest.fn().mockReturnValue(makeChain([])),
      countDocuments: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
      db: { collection: mockCollection },
    };
    batchModel = {
      find: jest.fn().mockReturnValue(makeChain([])),
    };
    txnModel = {
      find: jest.fn().mockReturnValue(makeChain([])),
    };

    service = Object.create(MedicineService.prototype);
    (service as any).medicineModel = medicineModel;
    (service as any).batchModel = batchModel;
    (service as any).txnModel = txnModel;
    (service as any).logger = { error: jest.fn(), warn: jest.fn(), log: jest.fn() };
  });

  describe('[Normal Values]', () => {
    it('tính toán tồn kho an toàn với projection và giới hạn PO/GRN hợp lệ', async () => {
      const now = new Date();
      const poDate = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
      const medId = '507f1f77bcf86cd799439011';

      medicineModel.find.mockReturnValue(
        makeChain([{ _id: medId, name: 'Thuốc A', category: 'Kháng sinh', unit: 'Hộp', price: 20000 }]),
      );
      medicineModel.countDocuments.mockReturnValue({ exec: jest.fn().mockResolvedValue(1) });
      const batchChain = makeChain([
        { medicineId: medId, branchId: 'BR1', batchNo: 'B1', stock: 50, expDate: now },
      ]);
      batchModel.find.mockReturnValue(batchChain);
      const txnChain = makeChain([
        { medicineId: medId, batchNo: 'B1', quantityChange: -5, createdAt: now, stockBefore: 55, stockAfter: 50 },
      ]);
      txnModel.find.mockReturnValue(txnChain);
      poCursor.toArray.mockResolvedValue([
        { _id: 'po-1', createdAt: poDate, items: [{ medicineId: medId }] },
      ]);
      grnCursor.toArray.mockResolvedValue([
        { _id: 'grn-1', poId: 'po-1', createdAt: now },
      ]);

      const res = await service.getSafeStockChain({ page: 1, limit: 20, periodDays: 30 });

      expect(batchChain.select).toHaveBeenCalledWith('medicineId branchId batchNo stock expDate');
      expect(txnChain.select).toHaveBeenCalledWith('medicineId batchNo quantityChange createdAt stockBefore stockAfter');
      expect(poCursor.limit).toHaveBeenCalledWith(500);
      expect(grnCursor.limit).toHaveBeenCalledWith(500);
      expect(res.data).toHaveLength(1);
      expect(res.data[0].currentStock).toBe(50);
    });
  });

  describe('[Boundary Values]', () => {
    it('chặn trần limit=100, page>=1 và periodDays<=365 khi client truyền vượt biên', async () => {
      const medChain = makeChain([]);
      medicineModel.find.mockReturnValue(medChain);

      await service.getSafeStockChain({ page: 0, limit: 9999, periodDays: 9999 });

      expect(medChain.skip).toHaveBeenCalledWith(0);
      expect(medChain.limit).toHaveBeenCalledWith(100);
    });
  });

  describe('[Abnormal Values]', () => {
    it('vẫn trả kết quả an toàn khi truy vấn PO/GRN gặp ngoại lệ', async () => {
      const medId = '507f1f77bcf86cd799439012';
      medicineModel.find.mockReturnValue(
        makeChain([{ _id: medId, name: 'Thuốc B', price: 10000 }]),
      );
      medicineModel.countDocuments.mockReturnValue({ exec: jest.fn().mockResolvedValue(1) });
      poCursor.toArray.mockRejectedValue(new Error('PO timeout'));

      const res = await service.getSafeStockChain({ page: 1, limit: 10 });

      expect(res.data).toHaveLength(1);
      expect(res.data[0].currentStock).toBe(0);
      expect((service as any).logger.error).toHaveBeenCalled();
    });
  });
});
