import { WebsocketController } from '../../../../apps/api-gateway/src/modules/websocket/websocket.controller';

describe('WebsocketController - Per-Branch Expiry Alert Isolation', () => {
  it('[Normal Values] gửi tổng hợp toàn chuỗi tới admin/warehouse và tách riêng batchNo cho từng branch-{id}', async () => {
    const emitted: Record<string, any[]> = {};
    const toMock = jest.fn((room: string) => ({
      emit: jest.fn((event: string, payload: any) => {
        emitted[room] = emitted[room] || [];
        emitted[room].push({ event, payload });
      }),
    }));
    const globalEmit = jest.fn();
    const createNotif = jest.fn().mockResolvedValue(undefined);
    const cacheDel = jest.fn().mockResolvedValue(undefined);

    const ctrl = new WebsocketController(
      { server: { to: toMock, emit: globalEmit } } as any,
      { create: createNotif } as any,
      { del: cacheDel } as any,
    );

    await ctrl.handleExpiryScanAlert({
      expiredCount: 3,
      redLockedCount: 2,
      yellowAlertCount: 1,
      affectedBranchIds: ['CENTRAL_WH', 'BR-001', 'BR-002', 'bad room!'],
      sampleExpiredBatches: ['CW-1', 'B1-1', 'B2-1'],
      sampleRedBatches: ['B2-R1'],
      sampleYellowBatches: [],
      byBranch: {
        CENTRAL_WH: { expiredCount: 1, redLockedCount: 0, yellowAlertCount: 0, sampleExpiredBatches: ['CW-1'] },
        'BR-001': { expiredCount: 1, redLockedCount: 0, yellowAlertCount: 0, sampleExpiredBatches: ['B1-1'], sampleRedBatches: [] },
        'BR-002': { expiredCount: 1, redLockedCount: 2, yellowAlertCount: 0, sampleExpiredBatches: ['B2-1'], sampleRedBatches: ['B2-R1'] },
      },
    });

    expect(globalEmit).not.toHaveBeenCalled();
    expect(emitted['admin'][0].payload.sampleExpiredBatches).toEqual(['CW-1', 'B1-1', 'B2-1']);
    expect(emitted['warehouse'][0].payload.sampleExpiredBatches).toEqual(['CW-1', 'B1-1', 'B2-1']);
    expect(emitted['branch-BR-001'][0].payload.sampleExpiredBatches).toEqual(['B1-1']);
    expect(emitted['branch-BR-001'][0].payload.sampleRedBatches).toEqual([]);
    expect(emitted['branch-BR-002'][0].payload.sampleExpiredBatches).toEqual(['B2-1']);
    expect(emitted['branch-bad room!']).toBeUndefined();
    expect(cacheDel).toHaveBeenCalledWith('medicines:stats:BR-001');
    expect(cacheDel).toHaveBeenCalledWith('medicines:expiration_report:BR-002');
  });

  it('[Abnormal Values] broadcast.inventory_updated và dashboard_updated không phát global server.emit tới khách hàng', async () => {
    const toMock = jest.fn().mockReturnValue({ emit: jest.fn() });
    const globalEmit = jest.fn();
    const ctrl = new WebsocketController(
      { server: { to: toMock, emit: globalEmit } } as any,
      undefined,
      { del: jest.fn().mockResolvedValue(undefined) } as any,
    );

    await ctrl.handleInventoryUpdated({ source: 'EXPIRY_CRON', affectedBranchIds: ['BR-001'] });
    ctrl.handleDashboardUpdated({ ok: true });

    expect(globalEmit).not.toHaveBeenCalled();
    expect(toMock).toHaveBeenCalledWith('admin');
    expect(toMock).toHaveBeenCalledWith('warehouse');
    expect(toMock).toHaveBeenCalledWith('branch-BR-001');
  });

  it('[Boundary Values] thu thập fromBranchId/toBranchId/branchId và fallback room staff khi emitter cũ thiếu branchId', async () => {
    const toMock = jest.fn().mockReturnValue({ emit: jest.fn() });
    const globalEmit = jest.fn();
    const ctrl = new WebsocketController(
      { server: { to: toMock, emit: globalEmit } } as any,
      undefined,
      { del: jest.fn().mockResolvedValue(undefined) } as any,
    );

    await ctrl.handleInventoryUpdated({
      event: 'TRANSFER_SHIPPED',
      fromBranchId: 'CENTRAL_WH',
      toBranchId: 'BR-009',
    });
    expect(toMock).toHaveBeenCalledWith('branch-BR-009');

    toMock.mockClear();
    await ctrl.handleInventoryUpdated({ event: 'LEGACY_EVENT' });
    expect(toMock).toHaveBeenCalledWith('staff');
    expect(globalEmit).not.toHaveBeenCalled();
  });
});
