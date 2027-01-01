import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { SensorController } from '../../../apps/api-gateway/src/controllers/warehouse/iot/sensor.controller';
import { IotMqttService } from '../../../apps/api-gateway/src/modules/notification/iot-mqtt.service';
import { AppWebsocketGateway } from '../../../apps/api-gateway/src/modules/websocket/websocket.gateway';
import { PushNotificationService } from '../../../apps/api-gateway/src/modules/notification/push-notification.service';
import { NotificationService } from '../../../apps/api-gateway/src/modules/notification/notification.service';
import {
  IotDeviceService,
  VerifiedStationContext,
} from '../../../apps/api-gateway/src/modules/notification/iot-device.service';
import { IotPkiService } from '../../../apps/api-gateway/src/utils/security/iot-pki.service';
import { RedisService } from '../../../apps/api-gateway/src/modules/redis/redis.service';
import { JwtAuthGuard } from '../../../apps/api-gateway/src/core/guards/jwt-auth.guard';
import { RolesGuard } from '../../../apps/api-gateway/src/core/guards/roles.guard';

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
        if (script.includes('VIOLATION_INCR_EXPIRE')) {
          const step = Number(args[0]) || 1;
          const next = Number(redisStore.get(key) || '0') + step;
          redisStore.set(key, String(next));
          return next;
        }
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
        if (script.includes('BATCH_DEDUP_ADVANCE')) {
          if (args.length < 2 || args.length % 2 !== 0) return 0;
          let prevB = -1;
          let prevS = 0;
          for (let i = 0; i < args.length; i += 2) {
            const b = Number(args[i]);
            const s = Number(args[i + 1]);
            if (!Number.isFinite(b) || !Number.isFinite(s) || b < 0 || s <= 0) return 0;
            if (i > 0 && (b < prevB || (b === prevB && s <= prevS))) return 0;
            prevB = b;
            prevS = s;
          }
          let firstFresh = 0;
          for (let i = 0; i < args.length; i += 2) {
            const b = Number(args[i]);
            const s = Number(args[i + 1]);
            if (b > curBoot || (b === curBoot && s > curSeq)) {
              firstFresh = Math.floor(i / 2) + 1;
              break;
            }
          }
          if (firstFresh === 0) return 0;
          redisStore.set(key, `${prevB}:${prevS}`);
          return firstFresh;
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
      // Lần 2 trong 10s bị chặn bởi Redis SET NX cooldown báo cháy
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', payload2);

      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'iot:alert:cd:fire:ESP32S3_A1B2C3',
        '1',
        'EX',
        10,
        'NX',
      );
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-manager-BR-001');
      expect(mockPushService.sendToRole).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-NORM-03: Quá nhiệt GSP (>30°C) chỉ ghi nhận audit iot_alert (KHÔNG gửi push/notification), còn cháy (>=50°C) mới bung cuộc gọi + thông báo ngay', async () => {
      for (const seq of [31, 32, 33]) {
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ seq, metrics: { temperature: 32.5, humidity: 55.0 } })),
        );
      }

      expect(mockRedisClient.eval).toHaveBeenCalledWith(
        expect.stringContaining('VIOLATION_INCR_EXPIRE'),
        1,
        'iot:alert:viol:ESP32S3_A1B2C3',
        '1',
        '60',
      );
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'iot:alert:cd:gsp:ESP32S3_A1B2C3',
        '1',
        'EX',
        30,
        'NX',
      );
      // Vi phạm GSP thông thường KHÔNG gửi push hoặc tạo notification bell
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();
      expect(mockNotificationService.create).not.toHaveBeenCalled();
      expect(mockPushService.recordIotAlert).toHaveBeenCalledTimes(1);

      // Ngay 1 giây sau nếu nhiệt độ vọt lên >= 50°C cháy thật -> PHẢI bắn báo cháy + cuộc gọi + thông báo ngay!
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ seq: 34, metrics: { temperature: 55.5, humidity: 35.0 } })),
      );
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'iot:alert:cd:fire:ESP32S3_A1B2C3',
        '1',
        'EX',
        10,
        'NX',
      );
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
      expect(mockNotificationService.create).toHaveBeenCalledTimes(1);
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-manager-BR-001');
    });

    it('TC-SENSOR-NORM-07: Quá lạnh (<tempMin), quá ẩm (>humMax) và batch quá nhiệt liên tiếp chỉ ghi audit GSP, không spam push/toast', async () => {
      // 1. Quá lạnh (<15°C của station test) 3 mẫu liên tiếp -> ghi audit iot_alert, không push
      for (const seq of [61, 62, 63]) {
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq, metrics: { temperature: 8.5, humidity: 50.0 } })),
        );
      }
      expect(mockPushService.recordIotAlert).toHaveBeenCalledTimes(1);
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();

      // Xóa cooldown để kiểm tra tiếp kịch bản quá ẩm và batch
      redisStore.delete('iot:alert:cd:gsp:ESP32S3_A1B2C3');
      redisStore.delete('iot:alert:viol:ESP32S3_A1B2C3');

      // 2. Độ ẩm > humMax 3 mẫu liên tiếp -> ghi audit iot_alert, không push
      for (const seq of [64, 65, 66]) {
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq, metrics: { temperature: 24.0, humidity: 92.0 } })),
        );
      }
      expect(mockPushService.recordIotAlert).toHaveBeenCalledTimes(2);
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();

      redisStore.delete('iot:alert:cd:gsp:ESP32S3_A1B2C3');
      redisStore.delete('iot:alert:viol:ESP32S3_A1B2C3');

      // 3. Batch offline gần đây gồm 3 mẫu quá nhiệt liên tiếp (35°C) -> ghi audit GSP, KHÔNG gửi push hay sensor:alert
      const nowSec = Math.floor(Date.now() / 1000);
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(
          JSON.stringify({
            batch: true,
            records: [
              { boot: 1, seq: 67, timestamp: nowSec - 15, metrics: { temperature: 35.0, humidity: 55.0 } },
              { boot: 1, seq: 68, timestamp: nowSec - 14, metrics: { temperature: 35.2, humidity: 55.0 } },
              { boot: 1, seq: 69, timestamp: nowSec - 13, metrics: { temperature: 35.4, humidity: 55.0 } },
            ],
          }),
        ),
      );
      expect(mockPushService.recordIotAlert).toHaveBeenCalledTimes(3);
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();
      expect(mockNotificationService.create).not.toHaveBeenCalled();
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

    it('TC-SENSOR-NORM-06: Offline batch tự khử trùng lặp gói đầu do PUBACK timeout và không kích hoạt báo cháy realtime cho lịch sử cũ > 5 phút', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      // Giả lập seq=50 đã từng được Gateway nhận (nhưng ESP32 bị timeout PUBACK nên đẩy vào Flash)
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ boot: 1, seq: 50, metrics: { temperature: 25.0, humidity: 55.0 } })),
      );
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);

      // Batch lịch sử cách đây 1 giờ gồm [50 (trùng), 51 (55°C cũ), 52 (24°C cũ)]
      const staleBatch = Buffer.from(
        JSON.stringify({
          batch: true,
          records: [
            { boot: 1, seq: 50, timestamp: nowSec - 3600, metrics: { temperature: 25.0, humidity: 55.0 } },
            { boot: 1, seq: 51, timestamp: nowSec - 3599, metrics: { temperature: 55.0, humidity: 40.0 } },
            { boot: 1, seq: 52, timestamp: nowSec - 3598, metrics: { temperature: 24.0, humidity: 55.0 } },
          ],
        }),
      );
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', staleBatch);

      // Phải giữ lại 2 bản ghi mới (51, 52), nâng watermark lên 1:52, và KHÔNG bắn báo cháy realtime cho dữ liệu cũ 1 giờ
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(2);
      const batchPayload = JSON.parse(mockInventoryClient.emit.mock.calls[1][1]);
      expect(batchPayload.records.map((r: any) => r.seq)).toEqual([51, 52]);
      expect(batchPayload.records[0].status.alert).toBe(true);
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:52');
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();

      // Batch thuần replay [51, 52] phải bị loại bỏ hoàn toàn
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', staleBatch);
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(2);

      // Batch gần đây (30 giây trước) có 55°C VẪN phải kích hoạt báo cháy realtime
      const recentFireBatch = Buffer.from(
        JSON.stringify({
          batch: true,
          records: [
            { boot: 1, seq: 53, timestamp: nowSec - 30, metrics: { temperature: 55.0, humidity: 40.0 } },
          ],
        }),
      );
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', recentFireBatch);
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(3);
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
    });

    it('TC-SENSOR-NORM-08: fire_override=true bắn báo cháy 0s bằng watermark iot:fire_seq độc lập, KHÔNG làm rớt backlog GSP phía sau và vẫn chống replay', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      // 1. Thiết lập watermark hiện tại boot=1, seq=100
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(JSON.stringify({ boot: 1, seq: 100, metrics: { temperature: 25.0, humidity: 55.0 } })),
      );
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:100');

      // 2. Mạch đang còn backlog 101..103 nhưng phát hiện cháy tại seq=104 -> gửi fire_override=true 0s
      const fireOverrideMsg = Buffer.from(
        JSON.stringify({
          boot: 1,
          seq: 104,
          fire_override: true,
          metrics: { temperature: 56.5, humidity: 32.0 },
        }),
      );
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', fireOverrideMsg);

      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
      expect(redisStore.get('iot:fire_seq:ESP32S3_A1B2C3')).toBe('1:104');
      // Watermark chính iot:seq PHẢI giữ nguyên 1:100 để backlog tiền hỏa hoạn không bị từ chối!
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:100');
      // Không emit Kafka trùng cho fire_override (sẽ lưu qua batch tuần tự)
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);

      // 3. Replay lại đúng gói fire_override seq=104 -> bị chặn bởi iot:fire_seq
      redisStore.delete('iot:alert:cd:fire:ESP32S3_A1B2C3');
      await mqttService.handleMqttMessage('abcpharmacy/devices/ESP32S3_A1B2C3/telemetry', fireOverrideMsg);
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);

      // 4. Backlog tiền hỏa hoạn 101..104 xả tiếp theo -> được chấp nhận đầy đủ vào Kafka & nâng iot:seq lên 1:104
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
        Buffer.from(
          JSON.stringify({
            batch: true,
            records: [
              { boot: 1, seq: 101, timestamp: nowSec - 10, metrics: { temperature: 28.0, humidity: 55.0 } },
              { boot: 1, seq: 102, timestamp: nowSec - 9, metrics: { temperature: 36.0, humidity: 50.0 } },
              { boot: 1, seq: 103, timestamp: nowSec - 8, metrics: { temperature: 45.0, humidity: 42.0 } },
              { boot: 1, seq: 104, timestamp: nowSec - 7, metrics: { temperature: 56.5, humidity: 32.0 } },
            ],
          }),
        ),
      );
      expect(mockInventoryClient.emit).toHaveBeenCalledTimes(2);
      const savedBatch = JSON.parse(mockInventoryClient.emit.mock.calls[1][1]);
      expect(savedBatch.records.map((r: any) => r.seq)).toEqual([101, 102, 103, 104]);
      expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:104');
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

    it('TC-SENSOR-NORM-09: Tự động phát lại lệnh Signed OTA khi thiết bị online lại với fw_version cũ hơn otaTarget', async () => {
      const pendingOta = {
        version: '5.1.0',
        url: 'https://abcpharmacy.store/ota/fw-5.1.0.bin',
        sha256: 'a'.repeat(64),
        signature: 'MEUCIQDemoSignature',
        issuedAt: new Date(),
      };
      const otaSpy = jest.spyOn(mqttService, 'publishOtaCommand').mockImplementation(() => {});
      mockIotDeviceService.getStationContext.mockResolvedValueOnce({
        ...defaultBranchStation,
        otaTarget: pendingOta,
      });

      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/status',
        Buffer.from(JSON.stringify({ online: true, fw_version: '5.0.0' })),
        false,
      );
      expect(otaSpy).toHaveBeenCalledWith('ESP32S3_A1B2C3', pendingOta);

      // Khi thiết bị đã nâng cấp lên 5.1.0 -> KHÔNG gửi lại OTA nữa
      otaSpy.mockClear();
      mockIotDeviceService.getStationContext.mockResolvedValueOnce({
        ...defaultBranchStation,
        otaTarget: pendingOta,
      });
      await mqttService.handleMqttMessage(
        'abcpharmacy/devices/ESP32S3_A1B2C3/status',
        Buffer.from(JSON.stringify({ online: true, fw_version: '5.1.0' })),
        false,
      );
      expect(otaSpy).not.toHaveBeenCalled();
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

    it('TC-SENSOR-ABNORM-07: Đã gỡ bỏ HTTP ingestTelemetry và bảo vệ chặt toàn bộ API quản trị PKI bằng JwtAuthGuard + RolesGuard', () => {
      expect((SensorController.prototype as any).ingestTelemetry).toBeUndefined();

      const adminHandlers: Array<keyof SensorController> = [
        'adminListDevices',
        'adminProvisionDevice',
        'adminUpdateDevice',
        'adminApproveEnroll',
        'adminReopenEnroll',
        'adminRevokeDevice',
        'adminTriggerOta',
        'adminDeleteDevice',
      ];
      for (const method of adminHandlers) {
        const guards = Reflect.getMetadata('__guards__', SensorController.prototype[method]) || [];
        expect(guards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
      }
    });

    it('TC-SENSOR-KAFKA-01: Chỉ kết nối MQTT ở onApplicationBootstrap (KHÔNG kết nối trong onModuleInit để tránh race condition mất Kafka .reply)', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevDisabled = process.env.IOT_MQTT_DISABLED;
      process.env.NODE_ENV = 'development';
      delete process.env.IOT_MQTT_DISABLED;
      const connectSpy = jest
        .spyOn(mqttService as any, 'connectBroker')
        .mockResolvedValue(undefined);

      try {
        await mqttService.onModuleInit();
        expect(mockIotDeviceService.registerCommandPublisher).toHaveBeenCalledWith(mqttService);
        expect(connectSpy).not.toHaveBeenCalled();

        await mqttService.onApplicationBootstrap();
        expect(connectSpy).toHaveBeenCalledTimes(1);
      } finally {
        connectSpy.mockRestore();
        process.env.NODE_ENV = prevNodeEnv;
        if (prevDisabled !== undefined) {
          process.env.IOT_MQTT_DISABLED = prevDisabled;
        }
      }
    });

    it('TC-SENSOR-KAFKA-02: Giữ 100% WebSocket 1Hz + Anti-Replay 1Hz nhưng giãn cách emit Kafka (60s bình thường / 30s cảnh báo / phát ngay khi chuyển trạng thái hoặc cháy)', async () => {
      const baseMs = 1_800_000_000_000;
      let currentMs = baseMs;
      const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => currentMs);

      try {
        // 1. Gói bình thường đầu tiên (t=0) -> Emit Kafka #1
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 201, metrics: { temperature: 24.0, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);

        // 2. Gói bình thường ở t+1s và t+30s (<60s) -> WebSocket & Redis seq vẫn chạy đủ, KHÔNG emit thừa vào Kafka
        currentMs = baseMs + 1_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 202, metrics: { temperature: 24.1, humidity: 55.0 } })),
        );
        currentMs = baseMs + 30_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 203, metrics: { temperature: 24.2, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(1);
        expect(redisStore.get('iot:seq:ESP32S3_A1B2C3')).toBe('1:203');
        expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-BR-001');

        // 3. Gói bình thường ở t+60s -> Emit Kafka #2
        currentMs = baseMs + 60_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 204, metrics: { temperature: 24.3, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(2);

        // 4. Chuyển sang vi phạm GSP ở t+61s -> Emit Kafka #3 NGAY LẬP TỨC (state transition)
        currentMs = baseMs + 61_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 205, metrics: { temperature: 32.0, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(3);

        // 5. Tiếp tục vi phạm GSP ở t+70s (<30s) -> không emit thừa
        currentMs = baseMs + 70_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 206, metrics: { temperature: 32.1, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(3);

        // 6. Tiếp tục vi phạm GSP ở t+91s (>=30s) -> Emit Kafka #4
        currentMs = baseMs + 91_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 207, metrics: { temperature: 32.2, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(4);

        // 7. Bùng cháy ở t+92s (>=50°C) -> Emit Kafka #5 NGAY LẬP TỨC kèm forcePersist=true
        currentMs = baseMs + 92_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 208, metrics: { temperature: 55.0, humidity: 40.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(5);
        expect(JSON.parse(mockInventoryClient.emit.mock.calls[4][1]).forcePersist).toBe(true);

        // 8. Cháy kéo dài ở t+95s (<10s) -> không spam 1Hz Kafka; ở t+102s (>=10s) -> Emit Kafka #6
        currentMs = baseMs + 95_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 209, metrics: { temperature: 56.0, humidity: 39.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(5);

        currentMs = baseMs + 102_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 1, seq: 210, metrics: { temperature: 56.5, humidity: 38.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(6);

        // 9. Reboot đổi boot=2 ở t+105s -> Emit Kafka #7 ngay kèm forcePersist=true
        currentMs = baseMs + 105_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 2, seq: 1, metrics: { temperature: 25.0, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(7);
        expect(JSON.parse(mockInventoryClient.emit.mock.calls[6][1]).forcePersist).toBe(true);

        // 10. onDeviceLifecycleReset() phải xóa mốc throttle để gói kế tiếp emit ngay
        mqttService.onDeviceLifecycleReset('ESP32S3_A1B2C3');
        currentMs = baseMs + 106_000;
        await mqttService.handleMqttMessage(
          'abcpharmacy/devices/ESP32S3_A1B2C3/telemetry',
          Buffer.from(JSON.stringify({ boot: 2, seq: 2, metrics: { temperature: 25.1, humidity: 55.0 } })),
        );
        expect(mockInventoryClient.emit).toHaveBeenCalledTimes(8);
      } finally {
        nowSpy.mockRestore();
      }
    });
  });
});
