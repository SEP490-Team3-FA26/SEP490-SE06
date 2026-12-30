// cross-branch-auth.spec.ts - Kiểm thử phân quyền chi nhánh cho Sales (#10) và Purchase/Transfer (#11)
import { SalesService } from '../../../apps/inventory-service/src/sales/sales.service';
import { PurchaseService } from '../../../apps/inventory-service/src/purchase/purchase.service';

describe('Cross-branch authorization (#10, #11)', () => {
  describe('SalesService (#10)', () => {
    const createSalesService = () => {
      const service = Object.create(SalesService.prototype) as any;
      service.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      service.prescriptionModel = {
        find: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
      };
      service.saleModel = {
        find: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
        findById: jest.fn(),
      };
      return service;
    };

    // [Normal Values]
    it('[Normal Values] listSalesOrders lọc theo branchId cho tài khoản chi nhánh', async () => {
      const service = createSalesService();
      await service.listSalesOrders(undefined, undefined, 'BR-001', 'branch');
      expect(service.saleModel.find).toHaveBeenCalledWith({ branchId: 'BR-001' });
    });

    it('[Normal Values] listPrescriptions lọc theo branchId cho tài khoản chi nhánh', async () => {
      const service = createSalesService();
      await service.listPrescriptions({ branchId: 'BR-001', role: 'pharmacist', limit: 20 });
      expect(service.prescriptionModel.find).toHaveBeenCalledWith({ branchId: 'BR-001' });
    });

    // [Boundary Values]
    it('[Boundary Values] vai trò admin toàn chuỗi xem danh sách không bị khóa branchId', async () => {
      const service = createSalesService();
      await service.listSalesOrders(undefined, undefined, 'CENTRAL_WH', 'admin');
      expect(service.saleModel.find).toHaveBeenCalledWith({});
    });

    // [Abnormal Values]
    it('[Abnormal Values] processReturn chặn 403 khi trả hàng hóa đơn chi nhánh khác', async () => {
      const service = createSalesService();
      service.saleModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 's1', branchId: 'BR-001', items: [] }),
      });

      await expect(
        service.processReturn({ salesOrderId: 's1', items: [], branchId: 'BR-002', role: 'pharmacist' }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
    });

    it('[Abnormal Values] processExchange chặn 403 khi đổi hàng hóa đơn chi nhánh khác', async () => {
      const service = createSalesService();
      service.saleModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 's2', branchId: 'BR-001', items: [] }),
      });

      await expect(
        service.processExchange({
          salesOrderId: 's2',
          returnedItems: [],
          newItems: [],
          branchId: 'BR-002',
          role: 'branch',
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
    });
  });

  describe('PurchaseService (#11)', () => {
    const createPurchaseService = () => {
      const service = Object.create(PurchaseService.prototype) as any;
      service.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      service.logStockTransfer = jest.fn();
      service.prModel = {
        findById: jest.fn(),
        findByIdAndDelete: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
      };
      const session = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
      };
      service.batchModel = {
        db: { startSession: jest.fn().mockResolvedValue(session) },
      };
      service.transferModel = {
        findById: jest.fn(),
      };
      return { service, session };
    };

    // [Normal Values]
    it('[Normal Values] deletePurchaseRequisition cho phép chi nhánh sở hữu xóa PR DRAFT', async () => {
      const { service } = createPurchaseService();
      service.prModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 'pr1', branchId: 'BR-001', status: 'DRAFT' }),
      });

      const res = await service.deletePurchaseRequisition('pr1', {
        callerBranchId: 'BR-001',
        callerRole: 'branch',
      });
      expect(res.success).toBe(true);
    });

    // [Boundary Values]
    it('[Boundary Values] deletePurchaseRequisition cho phép admin toàn chuỗi xóa PR chi nhánh khác', async () => {
      const { service } = createPurchaseService();
      service.prModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 'pr2', branchId: 'BR-001', status: 'DRAFT' }),
      });

      const res = await service.deletePurchaseRequisition('pr2', {
        callerBranchId: 'CENTRAL_WH',
        callerRole: 'admin',
      });
      expect(res.success).toBe(true);
    });

    // [Abnormal Values]
    it('[Abnormal Values] updatePurchaseRequisition chặn 403 khi chi nhánh khác sửa PR', async () => {
      const { service } = createPurchaseService();
      service.prModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 'pr3', branchId: 'BR-001', status: 'DRAFT' }),
      });

      await expect(
        service.updatePurchaseRequisition('pr3', {
          callerBranchId: 'BR-002',
          callerRole: 'branch',
          items: [],
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
    });

    it('[Abnormal Values] deletePurchaseRequisition chặn 403 khi chi nhánh khác xóa PR', async () => {
      const { service } = createPurchaseService();
      service.prModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 'pr4', branchId: 'BR-001', status: 'DRAFT' }),
      });

      await expect(
        service.deletePurchaseRequisition('pr4', {
          callerBranchId: 'BR-002',
          callerRole: 'branch',
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
      expect(service.prModel.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] confirmStockTransferReceipt chặn 403 khi chi nhánh khác nhận hàng chuyển kho', async () => {
      const { service, session } = createPurchaseService();
      service.transferModel.findById.mockReturnValue({
        session: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: 'tr1',
            toBranchId: 'BR-001',
            status: 'SHIPPING',
            items: [],
          }),
        }),
      });

      await expect(
        service.confirmStockTransferReceipt({
          transferId: 'tr1',
          receivedBy: 'Branch 2',
          callerBranchId: 'BR-002',
          callerRole: 'branch',
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
      expect(session.abortTransaction).toHaveBeenCalled();
    });
  });
});
