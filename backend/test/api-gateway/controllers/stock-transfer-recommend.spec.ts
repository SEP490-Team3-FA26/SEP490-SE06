/// <reference types="jest" />
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { of } from 'rxjs';
import { StockTransferController } from '../../../apps/api-gateway/src/controllers/warehouse/fulfillment/stock-transfer.controller';

describe('StockTransferController.recommendStockTransfer (UC76-TC2)', () => {
  const validMedId = '507f1f77bcf86cd799439011';

  const makeController = () => {
    const kafkaClient: any = {
      send: jest.fn().mockReturnValue(of({ recommendations: [] })),
    };
    const cacheManager: any = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
    const controller = new StockTransferController(kafkaClient, cacheManager);
    return { controller, kafkaClient };
  };

  describe('[Normal Values]', () => {
    it('chuyển tiếp payload hợp lệ xuống Kafka cho director', async () => {
      const { controller, kafkaClient } = makeController();
      await controller.recommendStockTransfer(validMedId, 'BR-002', 5 as any, {
        user: { role: 'director', branchId: null },
      });
      expect(kafkaClient.send).toHaveBeenCalledWith('inventory.transfer.recommend', {
        medicineId: validMedId,
        toBranchId: 'BR-002',
        quantity: 5,
      });
    });

    it('ép toBranchId theo JWT khi caller là branch cố spoof chi nhánh khác', async () => {
      const { controller, kafkaClient } = makeController();
      await controller.recommendStockTransfer(validMedId, 'BR-002', 5 as any, {
        user: { role: 'branch', branchId: 'BR-001' },
      });
      expect(kafkaClient.send).toHaveBeenCalledWith('inventory.transfer.recommend', {
        medicineId: validMedId,
        toBranchId: 'BR-001',
        quantity: 5,
      });
    });
  });

  describe('[Boundary Values]', () => {
    it('chấp nhận quantity = 1 (giá trị nguyên dương nhỏ nhất)', async () => {
      const { controller, kafkaClient } = makeController();
      await controller.recommendStockTransfer(validMedId, 'BR-001', '1' as any, {
        user: { role: 'director' },
      });
      expect(kafkaClient.send).toHaveBeenCalledWith('inventory.transfer.recommend', {
        medicineId: validMedId,
        toBranchId: 'BR-001',
        quantity: 1,
      });
    });
  });

  describe('[Abnormal Values]', () => {
    it('trả 400 khi medicineId sai định dạng ObjectId', async () => {
      const { controller, kafkaClient } = makeController();
      await expect(
        controller.recommendStockTransfer('bad-id', 'BR-001', 5 as any, {
          user: { role: 'director' },
        }),
      ).rejects.toThrow(BadRequestException);
      expect(kafkaClient.send).not.toHaveBeenCalled();
    });

    it.each([0, -5, 1.5, 'abc', '', null, undefined])(
      'trả 400 khi quantity không hợp lệ (%p)',
      async (badQty) => {
        const { controller, kafkaClient } = makeController();
        await expect(
          controller.recommendStockTransfer(validMedId, 'BR-001', badQty as any, {
            user: { role: 'director' },
          }),
        ).rejects.toThrow(BadRequestException);
        expect(kafkaClient.send).not.toHaveBeenCalled();
      },
    );

    it('chặn fail-closed 403 khi role branch thiếu branchId trong JWT', async () => {
      const { controller } = makeController();
      await expect(
        controller.recommendStockTransfer(validMedId, 'BR-001', 5 as any, {
          user: { role: 'branch', branchId: null },
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
