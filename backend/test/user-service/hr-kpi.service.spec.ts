import { of } from 'rxjs';
import { RpcException } from '@nestjs/microservices';
import { ShiftHandoverService } from '../../apps/user-service/src/shift-handover.service';

describe('ShiftHandoverService - getPharmacistKpiReport (user-service)', () => {
  const createService = (orderClient?: any) => {
    const service = new ShiftHandoverService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      orderClient,
    );
    return service;
  };

  it('[Normal Values] tính đúng chỉ số trung thực tiền mặt theo pharmacistId (không cộng nhầm khi trùng tên)', async () => {
    const orderClient = {
      send: jest.fn().mockReturnValue(
        of({
          kpiList: [
            { pharmacistId: 'p1', pharmacistName: 'Nguyễn Văn A' },
            { pharmacistId: 'p2', pharmacistName: 'Nguyễn Văn A' },
          ],
        }),
      ),
    };
    const service = createService(orderClient);
    jest.spyOn(service, 'getHandoverHistory').mockResolvedValue({
      handovers: [
        { outgoingPharmacistId: 'p1', outgoingPharmacistName: 'Nguyễn Văn A', cashDiscrepancy: 0 },
        { outgoingPharmacistId: 'p1', outgoingPharmacistName: 'Nguyễn Văn A', cashDiscrepancy: -5000 },
        { outgoingPharmacistId: 'p2', outgoingPharmacistName: 'Nguyễn Văn A', cashDiscrepancy: 0 },
      ],
    } as any);

    const res = await service.getPharmacistKpiReport({ branchId: 'BR-001', month: 12, year: 2026 });

    expect(res.kpiList[0]).toMatchObject({
      totalShifts: 2,
      balancedShifts: 1,
      cashDiscrepancyTotal: 5000,
      cashIntegrityRate: 50,
    });
    expect(res.kpiList[1]).toMatchObject({
      totalShifts: 1,
      balancedShifts: 1,
      cashDiscrepancyTotal: 0,
      cashIntegrityRate: 100,
    });
  });

  it('[Boundary Values] khi không có ca bàn giao thì cashIntegrityRate mặc định 100%', async () => {
    const orderClient = {
      send: jest.fn().mockReturnValue(of({ kpiList: [{ pharmacistId: 'p-new' }] })),
    };
    const service = createService(orderClient);
    jest.spyOn(service, 'getHandoverHistory').mockResolvedValue({ handovers: [] } as any);

    const res = await service.getPharmacistKpiReport({ branchId: 'BR-002', pharmacistId: 'p-new' });

    expect(res.kpiList[0]).toMatchObject({
      totalShifts: 0,
      balancedShifts: 0,
      cashDiscrepancyTotal: 0,
      cashIntegrityRate: 100,
    });
  });

  it('[Abnormal Values] ném RpcException khi thiếu orderClient và vẫn trả báo cáo nếu getHandoverHistory lỗi', async () => {
    const serviceNoOrder = createService(undefined);
    await expect(serviceNoOrder.getPharmacistKpiReport({})).rejects.toBeInstanceOf(RpcException);

    const baseReport = { kpiList: [{ pharmacistId: 'p1', revenue: 1000000 }] };
    const orderClient = { send: jest.fn().mockReturnValue(of(baseReport)) };
    const service = createService(orderClient);
    jest.spyOn(service, 'getHandoverHistory').mockRejectedValue(new Error('DB error'));

    const res = await service.getPharmacistKpiReport({ branchId: 'BR-001' });
    expect(res).toEqual(baseReport);
  });
});
