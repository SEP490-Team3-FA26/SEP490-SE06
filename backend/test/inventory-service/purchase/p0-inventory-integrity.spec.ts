import { RpcException } from '@nestjs/microservices';
import { of } from 'rxjs';
import { PurchaseService } from '../../../apps/inventory-service/src/purchase/purchase.service';
import { MedicineService } from '../../../apps/inventory-service/src/medicine/medicine.service';
import { DispatchService } from '../../../apps/inventory-service/src/dispatch/dispatch.service';
import { WebsocketController } from '../../../apps/api-gateway/src/modules/websocket/websocket.controller';

/**
 * Bộ kiểm thử tích hợp đơn vị cho các bản vá P0 (Tồn kho, Nhập/Xuất kho, Giữ chỗ & Cache)
 * Tuân thủ Test-Coupled Mandate:
 * 1. [Normal Values]: Luồng duyệt GRN cập nhật receivedQuantity/công nợ/PARTIAL_RECEIVED, syncMedicineTotalStock chỉ tính CENTRAL_WH, xóa cache sau event Kafka.
 * 2. [Boundary Values]: Nhập thực nhận bằng 0 hộp không đánh dấu OCCUPIED ô rỗng, hủy/trả hàng đúng bằng phần khả dụng (stock - reservedQty).
 * 3. [Abnormal Values]: Chặn chuyển kho vào hàng đang giữ chỗ hoặc PR DISPATCH_PENDING, chặn dời ô/kiểm kê đè lên reservedQty.
 */
describe('P0 Inventory Integrity & Stock Sync Fixes', () => {
  // Helper tạo mock query Mongoose hỗ trợ .session().lean().exec()
  const mockQuery = (result: any) => {
    const q: any = {
      session: jest.fn(() => q),
      select: jest.fn(() => q),
      sort: jest.fn(() => q),
      limit: jest.fn(() => q),
      lean: jest.fn(() => q),
      exec: jest.fn().mockResolvedValue(result),
    };
    return q;
  };

  // =========================================================================
  // 1. [Normal Values]: Luồng nghiệp vụ chuẩn
  // =========================================================================
  describe('1. [Normal Values] Đồng bộ tồn kho Kho Tổng, duyệt GRN & dọn Cache Redis', () => {
    it('[Normal] syncMedicineTotalStock và getMedicineById chỉ tính các lô ACTIVE thuộc Kho Tổng (CENTRAL_WH)', async () => {
      const batchFind = jest.fn().mockReturnValue(
        mockQuery([
          { _id: 'b1', medicineId: '65a111111111111111111111', branchId: 'CENTRAL_WH', stock: 80, status: 'ACTIVE' },
        ]),
      );
      const medUpdateOne = jest.fn().mockReturnValue(mockQuery({ modifiedCount: 1 }));

      const dispatchSvc = Object.create(DispatchService.prototype);
      (dispatchSvc as any).batchModel = { find: batchFind };
      (dispatchSvc as any).medicineModel = { updateOne: medUpdateOne };

      await (dispatchSvc as any).syncMedicineTotalStock('65a111111111111111111111');

      expect(batchFind).toHaveBeenCalledWith({
        branchId: { $in: ['CENTRAL_WH', null, ''] },
        medicineId: '65a111111111111111111111',
        status: 'ACTIVE',
        stock: { $gt: 0 },
      });
      expect(medUpdateOne).toHaveBeenCalledWith(
        { _id: '65a111111111111111111111' },
        { $set: { stock: 80, status: 'In Stock' } },
      );

      // Kiểm tra getMedicineById cũng lọc đúng CENTRAL_WH
      const medSvc = Object.create(MedicineService.prototype);
      (medSvc as any).logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (medSvc as any).medicineModel = {
        findById: jest.fn().mockReturnValue(
          mockQuery({
            _id: '65a111111111111111111111',
            name: 'Cineline Stella 250ml',
            toObject: () => ({ _id: '65a111111111111111111111', name: 'Cineline Stella 250ml' }),
          }),
        ),
      };
      (medSvc as any).batchModel = { find: batchFind };

      const detail = await medSvc.getMedicineById('65a111111111111111111111');
      expect(detail.stock).toBe(80);
      expect(batchFind).toHaveBeenLastCalledWith({
        branchId: { $in: ['CENTRAL_WH', null, ''] },
        medicineId: '65a111111111111111111111',
        status: 'ACTIVE',
        stock: { $gt: 0 },
      });
    });

    it('[Normal] approveGoodsReceipt cập nhật receivedQuantity, tổng tiền theo actualQty, công nợ CREDIT và set PARTIAL_RECEIVED khi nhận thiếu', async () => {
      const poDoc: any = {
        _id: 'po1',
        supplierId: 'sup1',
        paymentType: 'CREDIT',
        status: 'RECEIVING',
        items: [{ medicineId: 'med1', quantity: 100, receivedQuantity: 0, unitPrice: 10000 }],
        save: jest.fn().mockResolvedValue(true),
      };
      const grnDoc: any = {
        _id: 'grn1',
        poId: 'po1',
        branchId: 'CENTRAL_WH',
        receivedBy: 'Thủ Kho',
        status: 'PENDING_APPROVAL',
        totalAmount: 1000000,
        items: [
          {
            medicineId: 'med1',
            batchNo: 'LOT-01',
            expDate: new Date('2028-01-01'),
            quantity: 100,
            actualQty: 60,
            unitPrice: 10000,
            shelvedLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
          },
        ],
        save: jest.fn().mockResolvedValue(true),
      };
      const recordDoc: any = {
        _id: 'rec1',
        grnId: 'grn1',
        status: 'WAITING',
        save: jest.fn().mockResolvedValue(true),
      };

      const purchaseSvc = Object.create(PurchaseService.prototype);
      (purchaseSvc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (purchaseSvc as any).inspectionModel = { findById: jest.fn().mockReturnValue(mockQuery(recordDoc)) };
      (purchaseSvc as any).grnModel = {
        findById: jest.fn().mockReturnValue(mockQuery(grnDoc)),
        db: { transaction: jest.fn(async (cb: any) => cb(null)) },
      };
      (purchaseSvc as any).poModel = { findById: jest.fn().mockReturnValue(mockQuery(poDoc)) };
      (purchaseSvc as any).resolvePutawayLocationAndSync = jest.fn().mockResolvedValue({
        zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN',
      });
      (purchaseSvc as any).relocateBatchesToReserve = jest.fn().mockResolvedValue(0);
      (purchaseSvc as any).upsertOccupiedMainLocation = jest.fn().mockResolvedValue(undefined);

      const savedBatch = { save: jest.fn().mockResolvedValue(true) };
      function MockBatchModel(this: any, payload: any) {
        Object.assign(this, payload);
        this.save = savedBatch.save;
      }
      (MockBatchModel as any).findOne = jest.fn().mockReturnValue(mockQuery(null));
      (purchaseSvc as any).batchModel = MockBatchModel;

      function MockTxnModel(this: any, payload: any) {
        Object.assign(this, payload);
        this.save = jest.fn().mockResolvedValue(true);
      }
      (purchaseSvc as any).txnModel = MockTxnModel;

      (purchaseSvc as any).medicineModel = {
        updateOne: jest.fn().mockReturnValue(mockQuery({ modifiedCount: 1 })),
      };
      (purchaseSvc as any).supplierClient = {
        send: jest.fn().mockReturnValue(of({ success: true })),
      };
      (purchaseSvc as any).nationalPharmaService = {
        syncGoodsReceipt: jest.fn().mockResolvedValue({
          facilityCode: 'GPP-01',
          syncCode: 'SYNC-01',
          syncStatus: 'SYNCED',
          syncedAt: new Date(),
          message: 'OK',
        }),
      };

      const res = await purchaseSvc.approveGoodsReceipt('rec1', 'Thủ Kho');

      expect(res.success).toBe(true);
      expect(poDoc.items[0].receivedQuantity).toBe(60);
      expect(poDoc.status).toBe('PARTIAL_RECEIVED');
      expect(grnDoc.totalAmount).toBe(600000);
      expect((purchaseSvc as any).supplierClient.send).toHaveBeenCalledWith(
        'supplier.credit.record_grn',
        expect.objectContaining({ supplierId: 'sup1', grnId: 'grn1', amount: 600000 }),
      );
    });

    it('[Normal] WebsocketController tự động xóa Redis cache phiếu xuất kho khi nhận sự kiện hoàn tất từ Kafka', async () => {
      const cacheDel = jest.fn().mockResolvedValue(true);
      const cacheSet = jest.fn().mockResolvedValue(true);
      const toEmit = { emit: jest.fn() };
      const gatewayMock: any = { server: { to: jest.fn(() => toEmit), emit: jest.fn() } };
      const wsCtrl = new WebsocketController(gatewayMock, undefined, {
        del: cacheDel,
        set: cacheSet,
      } as any);

      await wsCtrl.handleDispatchApproved({
        dispatchOrderId: 'order123',
        dispatchCode: 'DO-20261224-0001',
        approvedByName: 'Giám đốc',
      });

      expect(cacheDel).toHaveBeenCalledWith('dispatch:orders:list:ALL');
      expect(cacheDel).toHaveBeenCalledWith('dispatch:orders:detail:order123');
      expect(toEmit.emit).toHaveBeenCalledWith('dispatch_order_approved', expect.any(Object));
    });
  });

  // =========================================================================
  // 2. [Boundary Values]: Giá trị biên 0 đơn vị & vừa khít phần khả dụng
  // =========================================================================
  describe('2. [Boundary Values] Giá trị biên actualQty = 0 và xuất hủy đúng phần khả dụng', () => {
    it('[Boundary] approveGoodsReceiptNote bỏ qua tạo batch và không gọi upsertOccupiedMainLocation khi actualQty = 0', async () => {
      const poDoc: any = {
        _id: 'po-b0',
        supplierId: 'sup1',
        paymentType: 'CASH',
        status: 'RECEIVING',
        items: [{ medicineId: 'med1', quantity: 10, receivedQuantity: 0, unitPrice: 5000 }],
        save: jest.fn().mockResolvedValue(true),
      };
      const grnDoc: any = {
        _id: 'grn-b0',
        poId: 'po-b0',
        branchId: 'CENTRAL_WH',
        receivedBy: 'Thủ Kho',
        status: 'PENDING_APPROVAL',
        items: [{ medicineId: 'med1', quantity: 10, actualQty: 0, unitPrice: 5000, status: 'VERIFIED' }],
        save: jest.fn().mockResolvedValue(true),
      };

      const purchaseSvc = Object.create(PurchaseService.prototype);
      (purchaseSvc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (purchaseSvc as any).grnModel = {
        findById: jest.fn().mockReturnValue(mockQuery(grnDoc)),
        db: { transaction: jest.fn(async (cb: any) => cb(null)) },
      };
      (purchaseSvc as any).poModel = { findById: jest.fn().mockReturnValue(mockQuery(poDoc)) };
      (purchaseSvc as any).inspectionModel = { updateMany: jest.fn().mockReturnValue(mockQuery({ modifiedCount: 0 })) };
      (purchaseSvc as any).upsertOccupiedMainLocation = jest.fn();
      (purchaseSvc as any).resolvePutawayLocationAndSync = jest.fn();
      (purchaseSvc as any).relocateBatchesToReserve = jest.fn();
      (purchaseSvc as any).nationalPharmaService = {
        syncGoodsReceipt: jest.fn().mockResolvedValue({ syncStatus: 'SYNCED', syncedAt: new Date() }),
      };

      const res = await purchaseSvc.approveGoodsReceiptNote('grn-b0', 'NCC giao thiếu toàn bộ');

      expect(res.success).toBe(true);
      expect(poDoc.status).toBe('PARTIAL_RECEIVED');
      expect((purchaseSvc as any).resolvePutawayLocationAndSync).not.toHaveBeenCalled();
      expect((purchaseSvc as any).upsertOccupiedMainLocation).not.toHaveBeenCalled();
    });

    it('[Boundary] handleExpirationAction chỉ cho hủy tối đa đúng phần khả dụng (stock - reservedQty) mà không chạm vào hàng đang giữ chỗ', async () => {
      const batchDoc: any = {
        _id: '65b111111111111111111111',
        medicineId: '65a111111111111111111111',
        branchId: 'CENTRAL_WH',
        batchNo: 'LOT-BOUND',
        stock: 100,
        reservedQty: 30,
        expDate: new Date('2025-01-01'),
        status: 'EXPIRED',
        save: jest.fn().mockResolvedValue(true),
      };

      const medSvc = Object.create(MedicineService.prototype);
      (medSvc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (medSvc as any).inventoryCheckBranchFilter = MedicineService.prototype['inventoryCheckBranchFilter'];
      (medSvc as any).normalizeBranchCode = MedicineService.prototype['normalizeBranchCode'];
      (medSvc as any).syncMedicineStock = jest.fn().mockResolvedValue(undefined);
      (medSvc as any).nationalPharmaService = { syncDisposal: jest.fn().mockResolvedValue({}) };
      (medSvc as any).batchModel = { find: jest.fn().mockReturnValue(mockQuery([batchDoc])) };
      (medSvc as any).medicineModel = { findById: jest.fn().mockReturnValue(mockQuery({ _id: '65a111111111111111111111', name: 'Thuốc A' })) };
      function MockTxn(this: any, d: any) {
        Object.assign(this, d);
        this.save = jest.fn().mockResolvedValue(true);
      }
      (medSvc as any).txnModel = MockTxn;

      // Yêu cầu hủy 90 hộp trong khi đang giữ chỗ 30 -> chỉ được hủy tối đa 70 (100 - 30)
      await medSvc.handleExpirationAction({
        batchId: '65b111111111111111111111',
        action: 'DISPOSE',
        quantity: 90,
      });

      expect(batchDoc.stock).toBe(30); // Giữ lại đúng 30 hộp đang nằm trong giỏ Tote
      expect(batchDoc.status).toBe('EXPIRED'); // Không bị chuyển thành DISPOSED khi vẫn còn 30 hộp giữ chỗ
    });

    it('[Boundary] Duyệt nhập kho lô đã hết hạn (EXPIRED) không được cộng vào Medicine.stock khả dụng', async () => {
      const poDoc: any = {
        _id: 'po-exp',
        supplierId: 'sup1',
        paymentType: 'CASH',
        status: 'RECEIVING',
        items: [{ medicineId: 'med-exp', quantity: 20, receivedQuantity: 0, unitPrice: 5000 }],
        save: jest.fn().mockResolvedValue(true),
      };
      const grnDoc: any = {
        _id: 'grn-exp',
        poId: 'po-exp',
        branchId: 'CENTRAL_WH',
        receivedBy: 'Thủ Kho',
        status: 'PENDING_APPROVAL',
        items: [
          {
            medicineId: 'med-exp',
            batchNo: 'LOT-EXPIRED',
            expDate: new Date('2020-01-01'),
            quantity: 20,
            actualQty: 20,
            unitPrice: 5000,
            status: 'VERIFIED',
          },
        ],
        save: jest.fn().mockResolvedValue(true),
      };

      const medUpdateOne = jest.fn().mockReturnValue(mockQuery({ modifiedCount: 1 }));
      const purchaseSvc = Object.create(PurchaseService.prototype);
      (purchaseSvc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (purchaseSvc as any).grnModel = {
        findById: jest.fn().mockReturnValue(mockQuery(grnDoc)),
        db: { transaction: jest.fn(async (cb: any) => cb(null)) },
      };
      (purchaseSvc as any).poModel = { findById: jest.fn().mockReturnValue(mockQuery(poDoc)) };
      (purchaseSvc as any).inspectionModel = { updateMany: jest.fn().mockReturnValue(mockQuery({ modifiedCount: 0 })) };
      (purchaseSvc as any).resolvePutawayLocationAndSync = jest.fn().mockResolvedValue({
        zone: 'A', rack: 'A1', shelf: 1, bin: 2, slotType: 'MAIN',
      });
      (purchaseSvc as any).relocateBatchesToReserve = jest.fn().mockResolvedValue(0);
      (purchaseSvc as any).upsertOccupiedMainLocation = jest.fn().mockResolvedValue(undefined);
      (purchaseSvc as any).medicineModel = {
        updateOne: medUpdateOne,
        findById: jest.fn().mockReturnValue(mockQuery({ _id: 'med-exp', name: 'Thuốc Hết Hạn' })),
      };
      function MockBatchModel(this: any, payload: any) {
        Object.assign(this, payload);
        this.save = jest.fn().mockResolvedValue(true);
      }
      (MockBatchModel as any).findOne = jest.fn().mockReturnValue(mockQuery(null));
      (purchaseSvc as any).batchModel = MockBatchModel;
      function MockTxnModel(this: any, payload: any) {
        Object.assign(this, payload);
        this.save = jest.fn().mockResolvedValue(true);
      }
      (purchaseSvc as any).txnModel = MockTxnModel;
      (purchaseSvc as any).nationalPharmaService = {
        syncGoodsReceipt: jest.fn().mockResolvedValue({ syncStatus: 'SYNCED', syncedAt: new Date() }),
      };

      const res = await purchaseSvc.approveGoodsReceiptNote('grn-exp');
      expect(res.success).toBe(true);
      expect(medUpdateOne).not.toHaveBeenCalled(); // Lô EXPIRED không được cộng vào Medicine.stock
    });
  });

  // =========================================================================
  // 3. [Abnormal Values]: Chặn các thao tác phá vỡ tồn kho & giữ chỗ
  // =========================================================================
  describe('3. [Abnormal Values] Chặn trùng PR DISPATCH_PENDING, kiểm kê/dời ô đè lên giữ chỗ', () => {
    it('[Abnormal] createStockTransfer chặn lập chuyển kho khi PR đang ở trạng thái DISPATCH_PENDING', async () => {
      const sessionMock = {
        startTransaction: jest.fn(),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn(),
      };
      const purchaseSvc = Object.create(PurchaseService.prototype);
      (purchaseSvc as any).logger = { log: jest.fn(), error: jest.fn() };
      (purchaseSvc as any).batchModel = { db: { startSession: jest.fn().mockResolvedValue(sessionMock) } };
      (purchaseSvc as any).prModel = {
        findById: jest.fn().mockReturnValue(mockQuery({ _id: 'pr1', status: 'DISPATCH_PENDING', items: [] })),
      };

      await expect(
        purchaseSvc.createStockTransfer({ prId: 'pr1', shippedBy: 'Thủ Kho' }),
      ).rejects.toThrow(RpcException);
      expect(sessionMock.abortTransaction).toHaveBeenCalled();
    });

    it('[Abnormal] createDirectStockTransfer từ chối khi tồn khả dụng (stock - reservedQty) không đủ dù tổng stock đủ', async () => {
      const sessionMock = {
        startTransaction: jest.fn(),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn(),
      };
      const purchaseSvc = Object.create(PurchaseService.prototype);
      (purchaseSvc as any).logger = { log: jest.fn(), error: jest.fn() };
      (purchaseSvc as any).logStockTransfer = jest.fn();
      (purchaseSvc as any).logStockTransferError = jest.fn();
      (purchaseSvc as any).batchModel = {
        db: { startSession: jest.fn().mockResolvedValue(sessionMock) },
        find: jest.fn().mockReturnValue(
          mockQuery([
            { _id: 'b1', medicineId: 'm1', batchNo: 'L1', stock: 50, reservedQty: 40, status: 'ACTIVE', expDate: new Date('2028-01-01') },
          ]),
        ),
      };

      // Tổng stock = 50 nhưng giữ chỗ 40 -> khả dụng chỉ còn 10 < yêu cầu 20
      await expect(
        purchaseSvc.createDirectStockTransfer({
          fromBranchId: 'CENTRAL_WH',
          toBranchId: 'BR-001',
          toBranchName: 'Chi nhánh 1',
          shippedBy: 'Thủ Kho',
          items: [{ medicineId: 'm1', medicineName: 'Thuốc A', quantity: 20 }],
        }),
      ).rejects.toThrow(/Không đủ tồn kho khả dụng/);
    });

    it('[Abnormal] relocateBin chặn dời ô khi lô nguồn đang có reservedQty > 0', async () => {
      const medSvc = Object.create(MedicineService.prototype);
      (medSvc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (medSvc as any).batchModel = {
        find: jest.fn().mockReturnValue(
          mockQuery([{ _id: 'b1', medicineId: 'm1', batchNo: 'LOT-RES', stock: 50, reservedQty: 15 }]),
        ),
      };

      await expect(
        medSvc.relocateBin({
          fromLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 1 },
          toLocation: { zone: 'A', rack: 'A1', shelf: 1, bin: 2 },
        }),
      ).rejects.toThrow(/đang được giữ chỗ trên phiếu xuất kho/);
    });

    it('[Abnormal] executeCompleteInventoryCheck chặn hoàn tất kiểm kê khi có phiếu xuất đang PICKING/STAGED', async () => {
      const medSvc = Object.create(MedicineService.prototype);
      (medSvc as any).normalizeBranchCode = MedicineService.prototype['normalizeBranchCode'];
      (medSvc as any).dispatchOrderModel = {
        find: jest.fn().mockReturnValue(mockQuery([{ dispatchCode: 'DO-20261224-0001', status: 'PICKING' }])),
      };

      await expect(
        (medSvc as any).executeCompleteInventoryCheck('65c111111111111111111111', 'CENTRAL_WH', 'Thủ Kho'),
      ).rejects.toThrow(/vẫn còn phiếu xuất đang nhặt hoặc tập kết/);
    });

    it('[Abnormal] approveGoodsReceipt chặn duyệt trùng khi GRN đã ở trạng thái COMPLETED', async () => {
      const purchaseSvc = Object.create(PurchaseService.prototype);
      (purchaseSvc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      (purchaseSvc as any).inspectionModel = {
        findById: jest.fn().mockReturnValue(mockQuery({ _id: 'rec-dup', grnId: 'grn-dup', status: 'WAITING' })),
      };
      (purchaseSvc as any).grnModel = {
        findById: jest.fn().mockReturnValue(mockQuery({ _id: 'grn-dup', status: 'COMPLETED' })),
        db: { transaction: jest.fn(async (cb: any) => cb(null)) },
      };

      await expect(
        purchaseSvc.approveGoodsReceipt('rec-dup', 'Thủ Kho'),
      ).rejects.toThrow(/đã được duyệt hoàn tất trước đó/);
    });
  });
});
