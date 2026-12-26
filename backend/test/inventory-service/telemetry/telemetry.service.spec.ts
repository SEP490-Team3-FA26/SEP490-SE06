import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { TelemetryService } from '../../../apps/inventory-service/src/telemetry/telemetry.service';
import { SensorTelemetry } from '../../../apps/inventory-service/src/telemetry/schemas/sensor-telemetry.schema';
import { SensorStation } from '../../../apps/inventory-service/src/telemetry/schemas/sensor-station.schema';

describe('TelemetryService (Multi-Facility Isolation & Provisioning)', () => {
  let service: TelemetryService;

  const mockTelemetryModel: any = {
    syncIndexes: jest.fn().mockResolvedValue(true),
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    insertMany: jest.fn(),
  };

  const mockStationModel: any = {
    syncIndexes: jest.fn().mockResolvedValue(true),
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    updateOne: jest.fn().mockReturnValue({ catch: jest.fn() }),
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
        {
          provide: getModelToken(SensorStation.name),
          useValue: mockStationModel,
        },
      ],
    }).compile();

    service = module.get<TelemetryService>(TelemetryService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getHistory', () => {
    it('should query MongoDB with limit and preserve alert records during downsampling', async () => {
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
      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue({
          deviceId: 'ESP32S3_TEST123456',
          targetType: 'WAREHOUSE',
          targetId: 'CENTRAL_WH',
        }),
      });

      const res = await service.getHistory('ESP32S3_TEST123456', '24h', undefined, undefined, 'admin');

      expect(res.success).toBe(true);
      expect(mockTelemetryModel.find).toHaveBeenCalled();
      expect(mockQueryChain.limit).toHaveBeenCalledWith(3000);

      const alertFound = res.records.some((r) => r.status?.alert === true);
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
      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue({
          deviceId: 'ESP32S3_TEST',
          targetType: 'WAREHOUSE',
          targetId: 'CENTRAL_WH',
        }),
      });

      const toSec = 1700000000;
      const fromSec = toSec - 30 * 86400;

      const res = await service.getHistory('ESP32S3_TEST', undefined, fromSec, toSec, 'admin');

      expect(res.success).toBe(true);
      expect(res.to - res.from).toBeLessThanOrEqual(7 * 86400);
    });

    it('should fail-closed (forbidden) when userRole is missing', async () => {
      const res: any = await service.getHistory('ESP32S3_TEST', '1h');
      expect(res.success).toBe(false);
      expect(res.forbidden).toBe(true);
    });

    it('should block cross-branch IDOR access when branch user requests another facility deviceId', async () => {
      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue({
          deviceId: 'ESP32_BRANCH_02',
          targetType: 'BRANCH',
          targetId: 'BR-002',
        }),
      });

      const res: any = await service.getHistory('ESP32_BRANCH_02', '1h', undefined, undefined, 'branch', 'BR-001');

      expect(res.success).toBe(false);
      expect(res.forbidden).toBe(true);
      expect(mockTelemetryModel.find).not.toHaveBeenCalled();
    });
  });

  describe('handleIngestEvent', () => {
    it('should ignore payload if deviceId is invalid or excessively long', async () => {
      await service.handleIngestEvent({
        deviceId: 'A'.repeat(50),
        isBatch: false,
        record: { timestamp: 1700000000 },
        receivedAt: new Date().toISOString(),
      });

      expect(mockStationModel.findOne).not.toHaveBeenCalled();
      expect(mockTelemetryModel.create).not.toHaveBeenCalled();
    });

    it('should drop telemetry from unprovisioned device (no auto-upsert)', async () => {
      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(null),
      });

      await service.handleIngestEvent({
        deviceId: 'ROGUE_ESP32_999',
        isBatch: false,
        record: { timestamp: 1700000000, metrics: { temperature: 65, humidity: 50 } },
        receivedAt: new Date().toISOString(),
      });

      expect(mockStationModel.create).not.toHaveBeenCalled();
      expect(mockTelemetryModel.create).not.toHaveBeenCalled();
    });
  });
});
