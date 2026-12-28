import { HttpException, HttpStatus } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { ShiftHandoverService } from '../../apps/user-service/src/shift-handover.service';
import * as kafkaHelper from '../../apps/api-gateway/src/utils/kafka/kafka.helper';

jest.mock('../../apps/api-gateway/src/utils/kafka/kafka.helper', () => ({
  sendKafkaMessage: jest.fn(),
}));

describe('ShiftHandoverService.getPharmacistKpiReport', () => {
  let service: ShiftHandoverService;
  const mockSendKafkaMessage = kafkaHelper.sendKafkaMessage as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    service = Object.create(ShiftHandoverService.prototype);
    (service as any).orderClient = { send: jest.fn() };
    (service as any).getHandoverHistory = jest.fn().mockResolvedValue({ handovers: [] });
  });

  describe('[Normal Values]', () => {
    it('gọi orders.pharmacist.kpi_report với timeout ngắn 8s, không retry để tránh vòng lặp rebalance Kafka', async () => {
      mockSendKafkaMessage.mockResolvedValue({
        kpiList: [{ pharmacistId: 'ph-1', revenue: 1000000 }],
      });
      (service as any).getHandoverHistory.mockResolvedValue({
        handovers: [
          { outgoingPharmacistId: 'ph-1', cashDiscrepancy: 0 },
          { outgoingPharmacistId: 'ph-1', cashDiscrepancy: 50000 },
        ],
      });

      const res = await service.getPharmacistKpiReport({ branchId: 'BR1', month: 12, year: 2026 });

      expect(mockSendKafkaMessage).toHaveBeenCalledWith(
        expect.anything(),
        'orders.pharmacist.kpi_report',
        expect.objectContaining({ branchId: 'BR1', month: 12, year: 2026 }),
        { timeoutMs: 8000, retries: 0 },
      );
      expect(res.kpiList[0]).toMatchObject({
        pharmacistId: 'ph-1',
        totalShifts: 2,
        balancedShifts: 1,
        cashDiscrepancyTotal: 50000,
        cashIntegrityRate: 50,
      });
    });
  });

  describe('[Boundary Values]', () => {
    it('xử lý an toàn khi kpiList rỗng hoặc không có pharmacistId', async () => {
      mockSendKafkaMessage.mockResolvedValue({ kpiList: [] });

      const res = await service.getPharmacistKpiReport({ branchId: 'all' });

      expect(res.kpiList).toEqual([]);
    });
  });

  describe('[Abnormal Values]', () => {
    it('ném RpcException statusCode 503 khi orderClient chưa kết nối', async () => {
      (service as any).orderClient = null;

      await expect(service.getPharmacistKpiReport({ branchId: 'BR1' })).rejects.toThrow(RpcException);
      try {
        await service.getPharmacistKpiReport({ branchId: 'BR1' });
      } catch (err: any) {
        expect(err.getError()).toMatchObject({ statusCode: 503 });
      }
    });

    it('chuyển lỗi timeout thành RpcException statusCode 504 thay vì rò rỉ HttpException', async () => {
      mockSendKafkaMessage.mockRejectedValue(
        new HttpException('Microservice timeout on topic "orders.pharmacist.kpi_report"', HttpStatus.GATEWAY_TIMEOUT),
      );

      await expect(service.getPharmacistKpiReport({ branchId: 'BR1' })).rejects.toThrow(RpcException);
      try {
        await service.getPharmacistKpiReport({ branchId: 'BR1' });
      } catch (err: any) {
        expect(err.getError()).toMatchObject({ statusCode: 504 });
      }
    });
  });
});
