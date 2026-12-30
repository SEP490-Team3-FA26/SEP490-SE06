import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { of } from 'rxjs';
import { StockTransferController } from '../../../apps/api-gateway/src/controllers/warehouse/fulfillment/stock-transfer.controller';
import * as cacheHelper from '../../../apps/api-gateway/src/utils/cache/warehouse-map-cache.helper';

describe('StockTransferController - Routing, DTO & Branch Scoping', () => {
  let controller: StockTransferController;
  let inventoryClientMock: { send: jest.Mock; subscribeToResponseOf: jest.Mock; connect: jest.Mock };
  let cacheManagerMock: { get: jest.Mock; set: jest.Mock };

  beforeEach(() => {
    inventoryClientMock = {
      send: jest.fn(() => of({ success: true, data: { _id: '507f1f77bcf86cd799439011', fromBranchId: 'BR_Q1', toBranchId: 'BR_Q3' } })),
      subscribeToResponseOf: jest.fn(),
      connect: jest.fn(),
    };
    cacheManagerMock = {
      get: jest.fn(),
      set: jest.fn(),
    };
    controller = new StockTransferController(inventoryClientMock as any, cacheManagerMock as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('[Normal Values]', () => {
    it('nên ghi đè shippedBy và fromBranchId từ JWT khi branch tạo chuyển kho trực tiếp', async () => {
      const bumpSpy = jest.spyOn(cacheHelper, 'bumpWarehouseMapCacheVersion').mockResolvedValue(undefined as any);
      const req = { user: { role: 'branch', branchId: 'BR_Q1', fullName: 'Quản lý Q1', sub: 'u1' } };

      await controller.createDirectStockTransfer(
        {
          fromBranchId: 'CENTRAL_WH',
          toBranchId: 'BR_Q3',
          toBranchName: 'Chi nhánh Q3',
          shippedBy: 'Giả mạo',
          items: [{ medicineId: 'm1', medicineName: 'Paracetamol', quantity: 5 }],
        },
        req,
      );

      expect(inventoryClientMock.send).toHaveBeenCalledWith(
        'inventory.transfer.create_direct',
        expect.objectContaining({
          fromBranchId: 'BR_Q1',
          shippedBy: 'Quản lý Q1',
          toBranchId: 'BR_Q3',
        }),
      );
      // Không được bump cache kho tổng vì fromBranchId thực tế là BR_Q1
      expect(bumpSpy).not.toHaveBeenCalled();
    });

    it('nên ghi đè receivedBy từ JWT khi xác nhận nhận hàng chuyển kho', async () => {
      const req = { user: { role: 'pharmacist', branchId: 'BR_Q3', fullName: 'Dược sĩ Q3', sub: 'u2' } };

      await controller.confirmStockTransferReceipt(
        '507f1f77bcf86cd799439011',
        { receivedBy: 'Giả mạo', inspectionNote: 'Đủ hàng' },
        req,
      );

      expect(inventoryClientMock.send).toHaveBeenCalledWith(
        'inventory.transfer.receive',
        expect.objectContaining({
          transferId: '507f1f77bcf86cd799439011',
          receivedBy: 'Dược sĩ Q3',
          callerBranchId: 'BR_Q3',
          callerRole: 'pharmacist',
        }),
      );
    });
  });

  describe('[Boundary Values]', () => {
    it('nên bump cache bản đồ kho tổng khi warehouse chuyển kho từ CENTRAL_WH', async () => {
      const bumpSpy = jest.spyOn(cacheHelper, 'bumpWarehouseMapCacheVersion').mockResolvedValue(undefined as any);
      const req = { user: { role: 'warehouse', fullName: 'Thủ kho', sub: 'u3' } };

      await controller.createDirectStockTransfer(
        {
          fromBranchId: 'CENTRAL_WH',
          toBranchId: 'BR_Q1',
          toBranchName: 'Chi nhánh Q1',
          items: [{ medicineId: 'm1', medicineName: 'Amoxicillin', quantity: 1 }],
        },
        req,
      );

      expect(bumpSpy).toHaveBeenCalledTimes(1);
    });

    it('nên cho phép branch xem chi tiết phiếu khi thuộc fromBranchId hoặc toBranchId của mình', async () => {
      const req = { user: { role: 'branch', branchId: 'BR_Q1' } };
      await expect(controller.getStockTransferById('507f1f77bcf86cd799439011', req)).resolves.toBeDefined();
    });
  });

  describe('[Abnormal Values]', () => {
    it('nên chặn 403 khi branch chưa được gán branchId tạo chuyển kho trực tiếp', async () => {
      const req = { user: { role: 'branch', sub: 'u4' } };

      await expect(
        controller.createDirectStockTransfer(
          {
            toBranchId: 'BR_Q3',
            toBranchName: 'Chi nhánh Q3',
            items: [{ medicineId: 'm1', medicineName: 'Thuốc A', quantity: 2 }],
          },
          req,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('nên chặn 403 khi branch/pharmacist xem phiếu chuyển kho của chi nhánh khác', async () => {
      const req = { user: { role: 'pharmacist', branchId: 'BR_Q9' } };
      await expect(controller.getStockTransferById('507f1f77bcf86cd799439011', req)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('nên ném BadRequestException (400) khi truyền ID sai định dạng ObjectId', async () => {
      await expect(controller.getStockTransferById('bad-id', { user: { role: 'admin' } })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        controller.confirmStockTransferReceipt('bad-id', {}, { user: { role: 'admin' } }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
