import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { SensorController } from '../../../apps/api-gateway/src/controllers/sensor.controller';
import { IotMqttService } from '../../../apps/api-gateway/src/notification/iot-mqtt.service';
import { AppWebsocketGateway } from '../../../apps/api-gateway/src/websocket/websocket.gateway';
import { PushNotificationService } from '../../../apps/api-gateway/src/notification/push-notification.service';
import { NotificationService } from '../../../apps/api-gateway/src/notification/notification.service';
import {
  IotDeviceService,
  VerifiedStationContext,
} from '../../../apps/api-gateway/src/notification/iot-device.service';
import { IotPkiService } from '../../../apps/api-gateway/src/common/iot-pki.service';
import { RedisService } from '../../../apps/api-gateway/src/redis/redis.service';

describe('SensorController & IotMqttService (Zero-Trust mTLS, Redis Cooldown/Debounce & RBAC)', () => {
  let controller: SensorController;
  let mqttService: IotMqttService;

  const mockInventoryClient = {
    emit: jest.fn(),
    send: jest.fn(),
  };

  const roomEmitMock = jest.fn();
  const mockWsGateway = {
    server: {
      emit: jest.fn(),
      to: jest.fn().mockReturnValue({ emit: roomEmitMock }),
    },
  };

  const mockPushService = {
    sendToFacilityManager: jest.fn().mockResolvedValue({ sent: 1, failed: 0 }),
    sendToRole: jest.fn().mockResolvedValue({ sent: 1, failed: 0 }),
    recordIotAlert: jest.fn().mockResolvedValue(true),
  };

  const mockNotificationService = {
    create: jest.fn().mockResolvedValue(true),
  };

  const defaultBranchStation: VerifiedStationContext = {
    deviceId: 'ESP32S3_A1B2C3',
    name: 'Trạm GSP Chi Nhánh Q1',
    targetType: 'BRANCH',
    targetId: 'BR-001',
    facilityName: 'Chi nhánh Quận 1',
    tempMin: 15,
    tempMax: 30,
    humMax: 70,
    fireThreshold: 50,
    configVersion: 2,
    status: 'ACTIVE',
  };

  const mockIotDeviceService = {
    registerCommandPublisher: jest.fn(),
    isDeviceRevokedInRedis: jest.fn().mockResolvedValue(false),
    checkDeviceRevokedInRedis: jest.fn().mockResolvedValue('OK'),
    markCertProvisionedOnline: jest.fn().mockResolvedValue(undefined),
    getStationContext: jest.fn().mockResolvedValue(defaultBranchStation),
    touchLastSeen: jest.fn(),
    updatePresence: jest.fn().mockResolvedValue(undefined),
    submitEnrollCsr: jest.fn(),
    getEnrollStatus: jest.fn(),
    listDevices: jest.fn(),
    provisionDevice: jest.fn(),
    updateDevice: jest.fn(),
    approveEnroll: jest.fn(),
    reopenEnroll: jest.fn(),
    revokeDevice: jest.fn(),
    triggerOta: jest.fn(),
    deleteDevice: jest.fn(),
    getAuthorizedStations: jest.fn(),
    resolveAuthorizedStation: jest.fn(),
  };

  const mockPkiService = {
    ensurePkiBootstrapped: jest.fn().mockResolvedValue(undefined),
    getGatewayCredentials: jest.fn(),
  };

  // Giả lập Redis client trong bộ nhớ để kiểm thử chính xác SET NX EX, INCR, EXPIRE, DEL, GET
  let redisStore: Map<string, string>;
  let mockRedisClient: any;

  beforeEach(async () => {
    jest.clearAllMocks();
    redisStore = new Map<string, string>();
    mockRedisClient = {
      status: 'ready',
      get: jest.fn(async (k: string) => (redisStore.has(k) ? redisStore.get(k)! : null)),
      set: jest.fn(async (k: string, v: string, ...args: any[]) => {
        const hasNx = args.includes('NX');
        if (hasNx && redisStore.has(k)) return null;
        redisStore.set(k, v);
        return 'OK';
      }),
      incr: jest.fn(async (k: string) => {
        const next = Number(redisStore.get(k) || '0') + 1;
        redisStore.set(k, String(next));
        return next;
      }),
      expire: jest.fn(async () => 1),
      del: jest.fn(async (k: string) => (redisStore.delete(k) ? 1 : 0)),
      eval: jest.fn(async (script: string, _numKeys: number, key: string, ...args: string[]) => {
        if (script.includes("redis.call('INCR'")) {
          const next = Number(redisStore.get(key) || '0') + 1;
          redisStore.set(key, String(next));
          return next;
        }
        const cur = redisStore.get(key);
        let curBoot = 0;
        let curSeq = 0;
        if (cur) {
          const parts = cur.split(':');
          if (parts.length === 2) {
            curBoot = Number(parts[0]) || 0;
            curSeq = Number(parts[1]) || 0;
          } else {
            curSeq = Number(cur) || 0;
          }
        }
        for (let i = 0; i < args.length; i += 2) {
          const b = Number(args[i]);
          const s = Number(args[i + 1]);
          if (!Number.isFinite(b) || !Number.isFinite(s) || b < 0 || s <= 0) return 0;
          if (b < curBoot || (b === curBoot && s <= curSeq)) return 0;
          curBoot = b;
          curSeq = s;
        }
        redisStore.set(key, `${curBoot}:${curSeq}`);
        return 1;
      }),
    };

    mockIotDeviceService.isDeviceRevokedInRedis.mockResolvedValue(false);
    mockIotDeviceService.checkDeviceRevokedInRedis.mockResolvedValue('OK');
    mockIotDeviceService.getStationContext.mockResolvedValue(defaultBranchStation);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SensorController],
      providers: [
        IotMqttService,
        { provide: 'INVENTORY_SERVICE', useValue: mockInventoryClient },
        { provide: AppWebsocketGateway, useValue: mockWsGateway },
        { provide: PushNotificationService, useValue: mockPushService },
        { provide: NotificationService, useValue: mockNotificationService },
        { provide: IotDeviceService, useValue: mockIotDeviceService },
        { provide: IotPkiService, useValue: mockPkiService },
        { provide: RedisService, useValue: { getClient: () => mockRedisClient } },
      ],
    }).compile();

    controller = module.get<SensorController>(SensorController);
    mqttService = module.get<IotMqttService>(IotMqttService);
  });

  describe('1. [Normal Values] Xử lý MQTT mTLS Telemetry, định tuyến cô lập phòng & Kafka stationMeta', () => {
    it('TC-SENSOR-NORM-01: Tiếp nhận telemetry qua MQTT, chỉ phát vào room cơ sở (không broadcast toàn cục) và đính kèm stationMeta vào Kafka', async () => {
      const payload = Buffer.from(
        JSON.stringify({
          seq: 10,
          metrics: { temperature: 24.5, humidity: 60.0 },
        }),
      );

      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', payload);

      expect(mockWsGateway.server.emit).not.toHaveBeenCalled();
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-BR-001');
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('admin');
      expect(mockInventoryClient.emit).toHaveBeenCalledWith(
        'sensor.telemetry.ingest',
        expect.stringContaining('"stationMeta"'),
      );

      const emittedRaw = mockInventoryClient.emit.mock.calls[0][1];
      const emitted = JSON.parse(emittedRaw);
      expect(emitted.stationMeta).toEqual({
        targetType: 'BRANCH',
        targetId: 'BR-001',
        tempMin: 15,
        tempMax: 30,
        humMax: 70,
        fireThreshold: 50,
      });
    });

    it('TC-SENSOR-NORM-02: Nhiệt độ >= 50°C kích hoạt báo cháy bằng Redis Cooldown NX và CHỈ phát fire:emergency tới branch-manager-BR-001', async () => {
      const payload1 = Buffer.from(
        JSON.stringify({ seq: 20, metrics: { temperature: 51.2, humidity: 45.0 } }),
      );
      const payload2 = Buffer.from(
        JSON.stringify({ seq: 21, metrics: { temperature: 52.0, humidity: 44.0 } }),
      );

      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', payload1);
      // Lần 2 trong 30s bị chặn bởi Redis SET NX cooldown
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', payload2);

      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'iot:alert:cd:ESP32S3_A1B2C3',
        '1',
        'EX',
        30,
        'NX',
      );
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-manager-BR-001');
      expect(mockPushService.sendToRole).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-NORM-03: Quá nhiệt GSP (>30°C) dùng Redis INCR debounce đủ 3 mẫu liên tiếp mới bắn cảnh báo', async () => {
      for (const seq of [31, 32, 33]) {
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ seq, metrics: { temperature: 32.5, humidity: 55.0 } })),
        );
      }

      expect(mockRedisClient.incr).toHaveBeenCalledWith('iot:alert:viol:ESP32S3_A1B2C3');
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
    });

    it('TC-SENSOR-NORM-05: Chặn tự reset seq qua /status và chấp nhận reboot hợp lệ bằng monotonic (boot, seq)', async () => {
      // 1. Thiết bị gửi boot=1, seq=500 trước khi reboot
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ boot: 1, seq: 500, metrics: { temperature: 25.0, humidity: 55.0 } })),
      );
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:500');
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);

      // 2. Gửi /status online:true (cả retain và non-retain) KHÔNG ĐƯỢC reset iot:seq (chống client tự reset Anti-Replay)
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/status',
        Buffer.from(JSON.stringify({ online: true, fw_version: '5.0.0' })),
        false,
      );
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:500');
      expect(mockIotDeviceService.markCertProvisionedOnline).toHaveBeenCalledWith('ESP32S3_A1B2C3');

      // Phát lại boot=1, seq=1 vẫn bị chặn
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ boot: 1, seq: 1, metrics: { temperature: 25.1, humidity: 55.0 } })),
      );
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);

      // 3. ESP32 reboot/OTA hợp lệ -> NVS tăng boot=2, gửi seq=1 -> được chấp nhận nguyên tử
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ boot: 2, seq: 1, metrics: { temperature: 25.2, humidity: 55.0 } })),
      );
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(2);
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('2:1');
    });

    it('TC-SENSOR-NORM-04: Endpoint Admin IT provisionDevice KHÔNG trả deviceSecret và getStations lấy trực tiếp từ Gateway', async () => {
      mockIotDeviceService.provisionDevice.mockResolvedValueOnce({
        deviceId: 'ESP32S3_NEW_01',
        status: 'AWAITING_ENROLL',
        isActive: false,
      });

      const res: any = await controller.adminProvisionDevice(
        {
          deviceId: 'ESP32S3_NEW_01',
          name: 'Trạm Mới',
          targetType: 'WAREHOUSE',
          targetId: 'CENTRAL_WH',
        } as any,
        { user: { email: 'admin@vinapharmacy.com' } },
      );
      expect(res.success).toBe(true);
      expect(res.deviceSecret).toBeUndefined();
      expect(res.data.status).toBe('AWAITING_ENROLL');

      mockIotDeviceService.getAuthorizedStations.mockResolvedValueOnce([defaultBranchStation]);
      const stationsRes = await controller.getStations({
        user: { role: 'branch', branchId: 'BR-001' },
      });
      expect(stationsRes).toEqual({ success: true, data: [defaultBranchStation] });
      expect(mockInventoryClient.send).not.toHaveBeenCalled();
    });
  });

  describe('2. [Abnormal Values] Chặn giả mạo device_id, chống Replay seq, Redis 0ms revoke, biên vật lý & IDOR', () => {
    it('TC-SENSOR-ABNORM-01: Loại bỏ gói tin khi payload device_id không khớp với topic deviceId (CN spoofing)', async () => {
      const spoofed = Buffer.from(
        JSON.stringify({
          device_id: 'ESP32S3_VICTIM',
          seq: 1,
          metrics: { temperature: 65, humidity: 40 },
        }),
      );

      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', spoofed);

      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-02: Loại bỏ tức thời 0ms khi thiết bị nằm trong Redis iot:revoked:<deviceId> và fail-closed bypassCache khi Redis lỗi', async () => {
      mockIotDeviceService.checkDeviceRevokedInRedis.mockResolvedValueOnce('REVOKED');

      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ seq: 5, metrics: { temperature: 70, humidity: 40 } })),
      );

      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();

      // Khi Redis mất kết nối (UNAVAILABLE) -> bắt buộc bỏ qua stationCache, truy vấn thẳng MongoDB
      mockIotDeviceService.checkDeviceRevokedInRedis.mockResolvedValueOnce('UNAVAILABLE');
      mockIotDeviceService.getStationContext.mockResolvedValueOnce({
        ...defaultBranchStation,
        status: 'REVOKED',
      });
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ seq: 6, metrics: { temperature: 70, humidity: 40 } })),
      );
      expect(mockIotDeviceService.getStationContext).toHaveBeenCalledWith('ESP32S3_A1B2C3', {
        bypassCache: true,
      });
      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-07: Từ chối gói tin có seq = 0, thiếu seq, hoặc gói telemetry có cờ retain=true', async () => {
      await expect(
        mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ seq: 0, metrics: { temperature: 25, humidity: 50 } })),
        ),
      ).rejects.toThrow();

      await expect(
        mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ metrics: { temperature: 25, humidity: 50 } })),
        ),
      ).rejects.toThrow();

      // Gói telemetry có retain=true phải bị bỏ qua hoàn toàn
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ boot: 1, seq: 1, metrics: { temperature: 70, humidity: 40 } })),
        true,
      );

      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-03: Chặn Replay Attack khi phát lại seq <= lastSeq trong Redis iot:seq:<deviceId>', async () => {
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ seq: 100, metrics: { temperature: 25, humidity: 50 } })),
      );
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);

      // Phát lại đúng seq=100 hoặc seq cũ 99 -> bị loại bỏ
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ seq: 100, metrics: { temperature: 80, humidity: 50 } })),
      );
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ seq: 99, metrics: { temperature: 80, humidity: 50 } })),
      );

      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-04: Chặn giá trị nhiệt độ phi vật lý (999°C)', async () => {
      await expect(
        mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ seq: 1, metrics: { temperature: 999, humidity: 50 } })),
        ),
      ).rejects.toThrow();
      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-05: Ném ForbiddenException khi chi nhánh truy vấn trạm cơ sở khác (Gateway Single Source of Truth)', async () => {
      mockIotDeviceService.resolveAuthorizedStation.mockResolvedValueOnce({ forbidden: true });

      await expect(
        controller.getLatest('ESP32_OTHER_BRANCH', {
          user: { role: 'branch', branchId: 'BR-001' },
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('TC-SENSOR-ABNORM-06: Rate limit 429 trên public endpoint /enroll/status khi vượt ngưỡng', async () => {
      redisStore.set('iot:rl:enroll_status:10.0.0.1', '30');

      await expect(
        controller.getEnrollStatus('ESP32S3_A1B2C3', 'AAAA-BBBB-CCCC-DDDD', { ip: '10.0.0.1' }),
      ).rejects.toBeInstanceOf(HttpException);
    });
  });
});
