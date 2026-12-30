// resolve-discrepancy-rbac.spec.ts - Kiểm thử khóa chi nhánh & chống tự đóng đối soát (#34)
import { OrdersServiceService } from '../../apps/orders-service/src/orders-service.service';
import { OrderController } from '../../apps/api-gateway/src/controllers/customer/order.controller';
import { of } from 'rxjs';

describe('Reconciliation resolveDiscrepancy RBAC & SoD (#34)', () => {
  describe('OrdersServiceService.resolveDiscrepancy', () => {
    const createServiceWithRec = (rec: any) => {
      const service = Object.create(OrdersServiceService.prototype) as any;
      service.reconciliationModel = {
        findById: jest.fn().mockResolvedValue(rec),
      };
      return service;
    };

    // [Normal Values]
    it('[Normal Values] cho phép quản lý chi nhánh khác người tạo đóng biên bản cùng chi nhánh', async () => {
      const rec: any = {
        _id: 'rec-1',
        branchId: 'BR-001',
        cashierId: 'cashier-1',
        status: 'UNDERPAID_BLOCKED',
        save: jest.fn().mockResolvedValue(true),
      };
      const service = createServiceWithRec(rec);

      const res = await service.resolveDiscrepancy({
        id: 'rec-1',
        resolutionNotes: 'Đã đối chiếu sao kê',
        resolvedBy: 'manager-1',
        branchId: 'BR-001',
        role: 'branch',
      });

      expect(res.success).toBe(true);
      expect(rec.status).toBe('MANUALLY_RESOLVED');
      expect(rec.resolvedBy).toBe('manager-1');
    });

    // [Boundary Values]
    it('[Boundary Values] cho phép admin toàn chuỗi đóng biên bản khác người tạo ở mọi chi nhánh', async () => {
      const rec = {
        _id: 'rec-2',
        branchId: 'BR-009',
        cashierId: 'cashier-9',
        status: 'MANUAL_OVERRIDE',
        save: jest.fn().mockResolvedValue(true),
      };
      const service = createServiceWithRec(rec);

      const res = await service.resolveDiscrepancy({
        id: 'rec-2',
        resolutionNotes: 'Admin duyệt cuối kỳ',
        resolvedBy: 'admin-1',
        branchId: 'CENTRAL_WH',
        role: 'admin',
      });

      expect(res.success).toBe(true);
    });

    // [Abnormal Values]
    it('[Abnormal Values] chặn 403 khi quản lý chi nhánh BR-002 đóng biên bản của BR-001', async () => {
      const rec = { _id: 'rec-3', branchId: 'BR-001', cashierId: 'cashier-1', save: jest.fn() };
      const service = createServiceWithRec(rec);

      await expect(
        service.resolveDiscrepancy({
          id: 'rec-3',
          resolutionNotes: 'Xử lý trái phép',
          resolvedBy: 'manager-2',
          branchId: 'BR-002',
          role: 'branch',
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
      expect(rec.save).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] chặn 403 khi người tạo/ghi đè tự đóng biên bản sai lệch của chính mình', async () => {
      const rec = { _id: 'rec-4', branchId: 'BR-001', cashierId: 'user-self', save: jest.fn() };
      const service = createServiceWithRec(rec);

      await expect(
        service.resolveDiscrepancy({
          id: 'rec-4',
          resolutionNotes: 'Tự đóng',
          resolvedBy: 'user-self',
          branchId: 'BR-001',
          role: 'admin',
        }),
      ).rejects.toMatchObject({ error: { statusCode: 403 } });
      expect(rec.save).not.toHaveBeenCalled();
    });

    it('[Abnormal Values] trả 404 khi không tìm thấy biên bản đối soát', async () => {
      const service = createServiceWithRec(null);

      await expect(
        service.resolveDiscrepancy({
          id: 'rec-missing',
          resolutionNotes: 'note',
          resolvedBy: 'admin-1',
          role: 'admin',
        }),
      ).rejects.toMatchObject({ error: { statusCode: 404 } });
    });
  });

  describe('OrderController.resolveDiscrepancy', () => {
    it('[Normal Values] ưu tiên req.user.sub làm resolvedBy và chuyển tiếp branchId/role', async () => {
      const orderClient = { send: jest.fn().mockReturnValue(of({ success: true })) };
      const controller = new OrderController(orderClient as any, {} as any, {} as any);

      await controller.resolveDiscrepancy(
        '507f1f77bcf86cd799439011',
        { resolutionNotes: 'Đã kiểm tra' } as any,
        { user: { sub: 'u-123', branchId: 'BR-001', role: 'branch', name: 'Manager A' } },
      );

      expect(orderClient.send).toHaveBeenCalledWith('orders.reconciliation.resolve', {
        id: '507f1f77bcf86cd799439011',
        resolutionNotes: 'Đã kiểm tra',
        resolvedBy: 'u-123',
        branchId: 'BR-001',
        role: 'branch',
      });
    });
  });
});
