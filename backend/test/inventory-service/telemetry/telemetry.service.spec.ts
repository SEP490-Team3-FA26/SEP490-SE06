import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { TelemetryService } from '../../../apps/inventory-service/src/telemetry/telemetry.service';
import { SensorTelemetry } from '../../../apps/inventory-service/src/telemetry/schemas/sensor-telemetry.schema';

describe('TelemetryService (Single Source of Truth Time-Series Storage)', () => {
  let service: TelemetryService;

  const mockTelemetryModel: any = {
    syncIndexes: jest.fn().mockResolvedValue(true),
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    insertMany: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TelemetryService,
        {
          provide: getModelToken(SensorTelemetry.name),
          useValue: mockTelemetryModel,
        },
      ],
    }).compile();

    service = module.get<TelemetryService>(TelemetryService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getHistory & getLatest', () => {
    it('should query MongoDB with limit and preserve alert records during downsampling when trustedByGateway=true', async () => {
      const fakeRecords = Array.from({ length: 600 }, (_, i) => ({
        timestamp: 1700000000 + i,
        seq: i,
        metrics: { temperature: 25, humidity: 60, vpd: 1.0 },
        diagnostics: { chipTemp: 40, cpuLoad: 10 },
        status: { alert: i === 15 },
      }));

      const mockQueryChain = {
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(fakeRecords),
      };

      mockTelemetryModel.find.mockReturnValue(mockQueryChain);

      const res = await service.getHistory('ESP32S3_TEST123456', '24h', undefined, undefined, true);

      expect(res.success).toBe(true);
      expect(mockTelemetryModel.find).toHaveBeenCalled();
      expect(mockQueryChain.limit).toHaveBeenCalledWith(3000);

      const alertFound = (res.records || []).some((r: any) => r.status?.alert === true);
      expect(alertFound).toBe(true);
    });

    it('should cap time range to maximum 7 days if client passes oversized window', async () => {
      const mockQueryChain = {
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      };
      mockTelemetryModel.find.mockReturnValue(mockQueryChain);

      const toSec = 1700000000;
      const fromSec = toSec - 30 * 86400;

      const res: any = await service.getHistory('ESP32S3_TEST', undefined, fromSec, toSec, true);

      expect(res.success).toBe(true);
      expect(res.to - res.from).toBeLessThanOrEqual(7 * 86400);
    });

    it('should fail-closed (forbidden) when trustedByGateway is missing or deviceId is empty', async () => {
      const resNoTrust: any = await service.getHistory('ESP32S3_TEST', '1h');
      expect(resNoTrust.success).toBe(false);
      expect(resNoTrust.forbidden).toBe(true);

      const resNoDevice: any = await service.getLatest('', true);
      expect(resNoDevice.success).toBe(false);
      expect(resNoDevice.forbidden).toBe(true);
    });
  });

  describe('handleIngestEvent', () => {
    it('should persist telemetry directly using verified stationMeta from Gateway (zero split-brain)', async () => {
      await service.handleIngestEvent({
        deviceId: 'ESP32S3_BRANCH_01',
        isBatch: false,
        record: {
          timestamp: 1766764800,
          seq: 1,
          metrics: { temperature: 32.5, humidity: 60 },
        },
        stationMeta: {
          targetType: 'BRANCH',
          targetId: 'BR-001',
          tempMin: 15,
          tempMax: 30,
          humMax: 70,
          fireThreshold: 50,
        },
        receivedAt: new Date().toISOString(),
      });

      expect(mockTelemetryModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceId: 'ESP32S3_BRANCH_01',
          targetType: 'BRANCH',
          targetId: 'BR-001',
          status: expect.objectContaining({ alert: true }),
        }),
      );
    });

    it('should ignore payload if deviceId is invalid or excessively long', async () => {
      await service.handleIngestEvent({
        deviceId: 'A'.repeat(50),
        isBatch: false,
        record: { timestamp: 1700000000 },
        stationMeta: { targetType: 'WAREHOUSE', targetId: 'CENTRAL_WH' },
        receivedAt: new Date().toISOString(),
      });

      expect(mockTelemetryModel.create).not.toHaveBeenCalled();
    });

    it('should drop telemetry missing verified stationMeta (fail-closed)', async () => {
      await service.handleIngestEvent({
        deviceId: 'ROGUE_ESP32_999',
        isBatch: false,
        record: { timestamp: 1700000000, metrics: { temperature: 65, humidity: 50 } },
        receivedAt: new Date().toISOString(),
      });

      expect(mockTelemetryModel.create).not.toHaveBeenCalled();
    });
  });
});
