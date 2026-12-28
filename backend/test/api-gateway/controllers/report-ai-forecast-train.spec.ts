import { HttpStatus } from '@nestjs/common';
import { ROLES_KEY } from '../../../apps/api-gateway/src/core/decorators/roles.decorator';
import { ReportController } from '../../../apps/api-gateway/src/controllers/admin-director/report.controller';

describe('ReportController.triggerTrainAIForecast', () => {
  let controller: ReportController;
  let inventoryClient: { emit: jest.Mock };

  beforeEach(() => {
    inventoryClient = { emit: jest.fn() };
    controller = Object.create(ReportController.prototype);
    (controller as any).inventoryClient = inventoryClient;
  });

  describe('[Normal Values]', () => {
    it('phát sự kiện Kafka ai.forecast.event.train và trả HTTP 202 Accepted', async () => {
      const res = await controller.triggerTrainAIForecast({
        user: { id: 'director-01' },
      });

      expect(inventoryClient.emit).toHaveBeenCalledWith(
        'ai.forecast.event.train',
        expect.stringContaining('"triggeredBy":"director-01"'),
      );
      expect(res.statusCode).toBe(HttpStatus.ACCEPTED);
      expect(res.status).toBe('Accepted');
    });

    it('cho phép role admin, director và warehouse_manager truy cập endpoint', () => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        ReportController.prototype.triggerTrainAIForecast,
      );

      expect(roles).toEqual(
        expect.arrayContaining(['admin', 'director', 'warehouse_manager']),
      );
    });
  });

  describe('[Boundary Values]', () => {
    it('sử dụng fallback "ADMIN" khi req.user không có id và _id', async () => {
      await controller.triggerTrainAIForecast({ user: {} });

      expect(inventoryClient.emit).toHaveBeenCalledWith(
        'ai.forecast.event.train',
        expect.stringContaining('"triggeredBy":"ADMIN"'),
      );
    });
  });

  describe('[Abnormal Values]', () => {
    it('không cấp quyền cho role khách hàng hoặc dược sĩ', () => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        ReportController.prototype.triggerTrainAIForecast,
      );

      expect(roles).not.toContain('customer');
      expect(roles).not.toContain('pharmacist');
    });

    it('xử lý an toàn khi req không được truyền vào', async () => {
      const res = await controller.triggerTrainAIForecast(undefined);

      expect(inventoryClient.emit).toHaveBeenCalledWith(
        'ai.forecast.event.train',
        expect.stringContaining('"triggeredBy":"ADMIN"'),
      );
      expect(res.statusCode).toBe(HttpStatus.ACCEPTED);
    });
  });
});
