import { RpcException } from '@nestjs/microservices';
import { PurchaseService } from '../../../apps/inventory-service/src/purchase/purchase.service';

describe('PurchaseService - markPurchaseOrderArrived & listGoodsReceiptNotes enrichment', () => {
  const validPoId = '507f1f77bcf86cd799439011';
  const validMedId = '507f1f77bcf86cd799439022';

  const createService = (mocks: {
    poModel?: any;
    grnModel?: any;
    medicineModel?: any;
  }) => {
    const svc = Object.create(PurchaseService.prototype) as PurchaseService;
    (svc as any).poModel = mocks.poModel;
    (svc as any).grnModel = mocks.grnModel;
    (svc as any).medicineModel = mocks.medicineModel;
    return svc;
  };

  describe('markPurchaseOrderArrived', () => {
    it('[Normal Values] chuyển PO đang giao (SHIPPING) sang RECEIVING và lưu arrivedAt/arrivedBy', async () => {
      const poDoc: any = {
        _id: validPoId,
        status: 'SHIPPING',
        save: jest.fn().mockResolvedValue(undefined),
        toObject() {
          return { _id: this._id, status: this.status, arrivedAt: this.arrivedAt, arrivedBy: this.arrivedBy };
        },
      };
      const svc = createService({
        poModel: { findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(poDoc) }) },
      });

      const res = await svc.markPurchaseOrderArrived({ id: validPoId, arrivedBy: 'Thủ kho A' });

      expect(poDoc.save).toHaveBeenCalledTimes(1);
      expect(res.status).toBe('RECEIVING');
      expect(res.arrivedBy).toBe('Thủ kho A');
      expect(res.arrivedAt).toBeInstanceOf(Date);
    });

    it('[Boundary Values] gọi lặp lại trên PO đã ở RECEIVING phải idempotent (không save lần hai)', async () => {
      const fixedDate = new Date('2026-12-25T01:00:00Z');
      const poDoc: any = {
        _id: validPoId,
        status: 'RECEIVING',
        arrivedAt: fixedDate,
        arrivedBy: 'Thủ kho cũ',
        save: jest.fn(),
        toObject() {
          return { _id: this._id, status: this.status, arrivedAt: this.arrivedAt, arrivedBy: this.arrivedBy };
        },
      };
      const svc = createService({
        poModel: { findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(poDoc) }) },
      });

      const res = await svc.markPurchaseOrderArrived({ id: validPoId, arrivedBy: 'Thủ kho mới' });

      expect(poDoc.save).not.toHaveBeenCalled();
      expect(res.status).toBe('RECEIVING');
      expect(res.arrivedAt).toEqual(fixedDate);
    });

    it('[Abnormal Values] ném RpcException đúng statusCode cho ID sai (400), không thấy PO (404), trạng thái COMPLETED (409)', async () => {
      const svcInvalid = createService({ poModel: {} });
      await expect(svcInvalid.markPurchaseOrderArrived({ id: 'bad-id' })).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 400 }),
      });

      const svcNotFound = createService({
        poModel: { findById: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }) },
      });
      await expect(svcNotFound.markPurchaseOrderArrived({ id: validPoId })).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 404 }),
      });

      const svcCompleted = createService({
        poModel: {
          findById: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({ _id: validPoId, status: 'COMPLETED' }),
          }),
        },
      });
      await expect(svcCompleted.markPurchaseOrderArrived({ id: validPoId })).rejects.toBeInstanceOf(RpcException);
      await expect(svcCompleted.markPurchaseOrderArrived({ id: validPoId })).rejects.toMatchObject({
        error: expect.objectContaining({ statusCode: 409 }),
      });
    });
  });

  describe('listGoodsReceiptNotes enrichment', () => {
    it('[Normal Values] gắn đủ supplierId, poCode và medicineName cho GRN đã hoàn tất', async () => {
      const grnDocs = [
        {
          _id: 'grn-1',
          poId: validPoId,
          status: 'COMPLETED',
          items: [{ medicineId: validMedId, quantity: 10, actualQty: 10, unitPrice: 5000 }],
        },
      ];
      const poDocs = [
        {
          _id: validPoId,
          poCode: 'PO-ABC123',
          supplierId: 'sup-999',
          items: [{ medicineId: validMedId, medicineName: 'Paracetamol 500mg' }],
        },
      ];
      const grnChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(grnDocs),
      };
      const poChain = {
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(poDocs),
      };
      const svc = createService({
        grnModel: { find: jest.fn().mockReturnValue(grnChain) },
        poModel: { find: jest.fn().mockReturnValue(poChain) },
        medicineModel: { find: jest.fn() },
      });

      const res = await svc.listGoodsReceiptNotes({ page: 1, limit: 20 });

      expect(res[0].poCode).toBe('PO-ABC123');
      expect(res[0].supplierId).toBe('sup-999');
      expect(res[0].items[0].medicineName).toBe('Paracetamol 500mg');
    });

    it('[Boundary Values] giới hạn limit tối đa 100 và dùng bảng medicines nếu PO thiếu tên thuốc', async () => {
      const grnChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          { _id: 'grn-2', poId: validPoId, items: [{ medicineId: validMedId, quantity: 1 }] },
        ]),
      };
      const poChain = {
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([{ _id: validPoId, supplierId: 'sup-1', items: [] }]),
      };
      const medChain = {
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([{ _id: validMedId, name: 'Amoxicillin 500mg', unit: 'Vỉ' }]),
      };
      const svc = createService({
        grnModel: { find: jest.fn().mockReturnValue(grnChain) },
        poModel: { find: jest.fn().mockReturnValue(poChain) },
        medicineModel: { find: jest.fn().mockReturnValue(medChain) },
      });

      const res = await svc.listGoodsReceiptNotes({ page: 0, limit: 999 });

      expect(grnChain.limit).toHaveBeenCalledWith(100);
      expect(grnChain.skip).toHaveBeenCalledWith(0);
      expect(res[0].items[0].medicineName).toBe('Amoxicillin 500mg');
      expect(res[0].items[0].unit).toBe('Vỉ');
    });

    it('[Abnormal Values] không tìm thấy PO liên kết vẫn trả về GRN an toàn với poCode Unknown', async () => {
      const grnChain = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          { _id: 'grn-3', poId: 'missing-po', items: [{ medicineId: 'non-oid-med', quantity: 2 }] },
        ]),
      };
      const poChain = {
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      const svc = createService({
        grnModel: { find: jest.fn().mockReturnValue(grnChain) },
        poModel: { find: jest.fn().mockReturnValue(poChain) },
        medicineModel: { find: jest.fn() },
      });

      const res = await svc.listGoodsReceiptNotes({});

      expect(res[0].poCode).toBe('Unknown');
      expect(res[0].supplierId).toBeUndefined();
      expect(res[0].items[0].medicineName).toBe('non-oid-med');
    });
  });
});
