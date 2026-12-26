import { Test, TestingModule } from '@nestjs/testing';
import { SensorController } from '../../../apps/api-gateway/src/controllers/sensor.controller';
import { AppWebsocketGateway } from '../../../apps/api-gateway/src/websocket/websocket.gateway';
import { PushNotificationService } from '../../../apps/api-gateway/src/notification/push-notification.service';
import { NotificationService } from '../../../apps/api-gateway/src/notification/notification.service';
import { IotDeviceService, VerifiedStationContext } from '../../../apps/api-gateway/src/notification/iot-device.service';
import { HttpAdapterHost } from '@nestjs/core';
import { HttpStatus, ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  computeIotHmacSignature,
  verifyIotHmacSignature,
  encryptDeviceSecret,
  decryptDeviceSecret,
} from '../../../apps/api-gateway/src/common/iot-crypto.helper';

describe('SensorController (IoT Security Hardened)', () => {
  let controller: SensorController;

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
    status: 'ACTIVE',
  };

  const mockIotDeviceService = {
    authenticateDevice: jest.fn(),
    getStationContext: jest.fn(),
    listDevices: jest.fn(),
    provisionDevice: jest.fn(),
    updateDevice: jest.fn(),
    rotateSecret: jest.fn(),
    setDeviceStatus: jest.fn(),
    deleteDevice: jest.fn(),
  };

  const mockHttpServer = {
    listeners: jest.fn().mockReturnValue([]),
    removeAllListeners: jest.fn(),
    on: jest.fn(),
  };

  const mockHttpAdapterHost = {
    httpAdapter: {
      getHttpServer: jest.fn().mockReturnValue(mockHttpServer),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockIotDeviceService.authenticateDevice.mockResolvedValue({
      ok: true,
      station: defaultBranchStation,
    });
    mockIotDeviceService.getStationContext.mockResolvedValue(defaultBranchStation);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SensorController],
      providers: [
        { provide: 'INVENTORY_SERVICE', useValue: mockInventoryClient },
        { provide: AppWebsocketGateway, useValue: mockWsGateway },
        { provide: PushNotificationService, useValue: mockPushService },
        { provide: NotificationService, useValue: mockNotificationService },
        { provide: IotDeviceService, useValue: mockIotDeviceService },
        { provide: HttpAdapterHost, useValue: mockHttpAdapterHost },
      ],
    }).compile();

    controller = module.get<SensorController>(SensorController);
  });

  describe('1. [Normal Values] Xác thực HMAC-SHA256, mã hóa secret và định tuyến cảnh báo theo cơ sở', () => {
    it('TC-SENSOR-NORM-01: Tiếp nhận 1 bản ghi hợp lệ qua HTTP POST, chỉ phát vào room cơ sở (không broadcast toàn cục)', async () => {
      const mockReq: any = {
        headers: {
          'x-timestamp': String(Math.floor(Date.now() / 1000)),
          'x-nonce': 'abcdef1234567890',
          'x-signature': 'a'.repeat(64),
        },
      };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      const dto = {
        device_id: 'ESP32S3_A1B2C3',
        batch: false,
        metrics: { temperature: 24.5, humidity: 60.0 },
      };

      await controller.ingestTelemetry(mockReq, mockRes, 'ESP32S3_A1B2C3', 'false', 'false', dto as any);

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.OK);
      expect(jsonMock).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'ok', batch: false, received_count: 1 }),
      );
      // Tuyệt đối không broadcast toàn cục qua server.emit
      expect(mockWsGateway.server.emit).not.toHaveBeenCalled();
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-BR-001');
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('admin');
      expect(mockInventoryClient.emit).toHaveBeenCalledWith('sensor.telemetry.ingest', expect.any(String));
    });

    it('TC-SENSOR-NORM-02: Nhiệt độ >= 50°C kích hoạt cuộc gọi báo cháy CHỈ gửi tới Quản lý đúng chi nhánh (BR-001)', async () => {
      const mockReq: any = { headers: {} };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      const dto = {
        device_id: 'ESP32S3_A1B2C3',
        batch: false,
        metrics: { temperature: 51.2, humidity: 45.0 },
      };

      await controller.ingestTelemetry(mockReq, mockRes, 'ESP32S3_A1B2C3', 'false', 'false', dto as any);

      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledWith(
        'BRANCH',
        'BR-001',
        expect.objectContaining({
          severity: 'EMERGENCY',
          data: expect.objectContaining({
            type: 'FIRE_EMERGENCY',
            targetId: 'BR-001',
            threshold: '50',
          }),
        }),
      );
      // Cuộc gọi báo cháy Socket.IO CHỈ phát vào phòng riêng branch-manager-BR-001 (không gọi nhầm Dược sĩ)
      expect(mockWsGateway.server.to).toHaveBeenCalledWith('branch-manager-BR-001');
      expect(mockPushService.sendToRole).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-NORM-03: AES-256-GCM (HKDF) mã hóa/giải mã Device Secret và HMAC-SHA256 có Domain Separator', () => {
      const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const encrypted = encryptDeviceSecret(secret);
      expect(encrypted).not.toContain(secret);
      expect(decryptDeviceSecret(encrypted)).toBe(secret);

      const sig = computeIotHmacSignature(secret, 'ESP32S3_A1B2C3', '1766764800', 'nonce12345678', '', 'WS');
      expect(verifyIotHmacSignature(secret, 'ESP32S3_A1B2C3', '1766764800', 'nonce12345678', sig, '', 'WS')).toBe(true);
      expect(verifyIotHmacSignature(secret, 'ESP32S3_A1B2C3', '1766764800', 'nonce12345678', sig, '', 'POST')).toBe(false);
      expect(verifyIotHmacSignature(secret, 'ESP32S3_A1B2C3', '1766764801', 'nonce12345678', sig, '', 'WS')).toBe(false);
    });

    it('TC-SENSOR-NORM-04: Batch offline có bản ghi đỉnh cháy >= 50°C ở giữa vẫn kích hoạt báo cháy', async () => {
      const mockReq: any = { headers: {} };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      await controller.ingestTelemetry(
        mockReq,
        mockRes,
        'ESP32S3_A1B2C3',
        'true',
        'false',
        {
          device_id: 'ESP32S3_A1B2C3',
          batch: true,
          records: [
            { seq: 1, metrics: { temperature: 25.0, humidity: 55.0 } },
            { seq: 2, metrics: { temperature: 53.5, humidity: 40.0 } },
            { seq: 3, metrics: { temperature: 28.0, humidity: 52.0 } },
          ],
        } as any,
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.OK);
      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
    });
  });

  describe('2. [Boundary Values] Kiểm tra ngưỡng biên 50°C và giới hạn batch tối đa 100 bản ghi', () => {
    it('TC-SENSOR-BOUND-01: Nhiệt độ đúng 50.0°C kích hoạt báo cháy khẩn cấp', async () => {
      const mockReq: any = { headers: {} };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      await controller.ingestTelemetry(
        mockReq,
        mockRes,
        'ESP32S3_A1B2C3',
        'false',
        'false',
        { device_id: 'ESP32S3_A1B2C3', metrics: { temperature: 50.0, humidity: 50.0 } } as any,
      );

      expect(mockPushService.sendToFacilityManager).toHaveBeenCalledTimes(1);
    });

    it('TC-SENSOR-BOUND-02: Batch vượt quá 100 bản ghi bị từ chối 400 Bad Request', async () => {
      const mockReq: any = { headers: {} };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      const oversizedRecords = Array.from({ length: 101 }, (_, i) => ({
        seq: i + 1,
        metrics: { temperature: 25.0, humidity: 55.0 },
      }));

      await controller.ingestTelemetry(
        mockReq,
        mockRes,
        'ESP32S3_A1B2C3',
        'true',
        'false',
        { device_id: 'ESP32S3_A1B2C3', batch: true, records: oversizedRecords } as any,
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    });
  });

  describe('3. [Abnormal Values] Chặn giả mạo thiết bị, dữ liệu phi vật lý và IDOR', () => {
    it('TC-SENSOR-ABNORM-01: Từ chối 401 khi thiết bị chưa được cấp phát hoặc sai chữ ký HMAC / Replay', async () => {
      mockIotDeviceService.authenticateDevice.mockResolvedValueOnce({
        ok: false,
        reason: 'Chữ ký HMAC-SHA256 không hợp lệ',
      });

      const mockReq: any = { headers: {} };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      await controller.ingestTelemetry(
        mockReq,
        mockRes,
        'FAKE_HACKER_01',
        'false',
        'false',
        { device_id: 'FAKE_HACKER_01', metrics: { temperature: 80, humidity: 50 } } as any,
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.UNAUTHORIZED);
      expect(mockPushService.sendToFacilityManager).not.toHaveBeenCalled();
      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-02: Từ chối 400 khi nhiệt độ/độ ẩm vượt ngưỡng vật lý (ví dụ 999°C)', async () => {
      const mockReq: any = { headers: {} };
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const mockRes: any = { status: statusMock };

      await controller.ingestTelemetry(
        mockReq,
        mockRes,
        'ESP32S3_A1B2C3',
        'false',
        'false',
        { device_id: 'ESP32S3_A1B2C3', metrics: { temperature: 999, humidity: 50 } } as any,
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
      expect(mockInventoryClient.emit).not.toHaveBeenCalled();
    });

    it('TC-SENSOR-ABNORM-03: Ném ForbiddenException khi chi nhánh truy vấn trạm của cơ sở khác (IDOR)', async () => {
      mockInventoryClient.send.mockReturnValue({
        pipe: jest.fn().mockReturnValue({
          subscribe: jest.fn(),
        }),
      });
      // Giả lập sendKafkaMessage trả về forbidden từ inventory-service
      const kafkaHelper = require('../../../apps/api-gateway/src/common/kafka.helper');
      const spy = jest
        .spyOn(kafkaHelper, 'sendKafkaMessage')
        .mockResolvedValueOnce({ success: false, forbidden: true, message: 'Forbidden cross-branch' });

      await expect(
        controller.getLatest('ESP32_OTHER_BRANCH', { user: { role: 'branch', branchId: 'BR-001' } }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      spy.mockRestore();
    });
  });
});
