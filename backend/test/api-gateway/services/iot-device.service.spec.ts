import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { IotDeviceService } from '../../../apps/api-gateway/src/notification/iot-device.service';
import { SensorStation } from '../../../apps/api-gateway/src/notification/schemas/sensor-station.schema';
import {
  computeIotHmacSignature,
  encryptDeviceSecret,
  sha256Hex,
} from '../../../apps/api-gateway/src/common/iot-crypto.helper';

describe('IotDeviceService (Real HMAC-SHA256, Anti-Replay, Provisioning & Revocation)', () => {
  let service: IotDeviceService;

  const mockStationModel: any = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IotDeviceService,
        {
          provide: getModelToken(SensorStation.name),
          useValue: mockStationModel,
        },
      ],
    }).compile();

    service = module.get<IotDeviceService>(IotDeviceService);
  });

  const mockStoredStation = (plainSecret: string, status: 'ACTIVE' | 'REVOKED' = 'ACTIVE') => {
    const doc = {
      deviceId: 'ESP32S3_2884855FFFFC',
      name: 'Trạm GSP Chi Nhánh Q1',
      targetType: 'BRANCH',
      targetId: 'BR-001',
      facilityName: 'Chi nhánh Quận 1',
      tempMin: 15,
      tempMax: 30,
      humMax: 70,
      fireThreshold: 50,
      status,
      isActive: status === 'ACTIVE',
      secretEncrypted: encryptDeviceSecret(plainSecret),
    };
    mockStationModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(doc),
    });
    return doc;
  };

  describe('1. [Normal Values] Xác thực HMAC-SHA256 chuẩn cho WebSocket (WS) và HTTP POST (POST)', () => {
    it('TC-IOT-DEV-NORM-01: Chấp nhận handshake WebSocket khi chữ ký HMAC-SHA256, timestamp và nonce hợp lệ', async () => {
      const secret = 'a'.repeat(64);
      mockStoredStation(secret, 'ACTIVE');

      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = 'nonce_ws_valid_0001';
      const sig = computeIotHmacSignature(secret, 'ESP32S3_2884855FFFFC', ts, nonce, '', 'WS');

      const res = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: ts,
        nonce,
        signature: sig,
        bodyHash: '',
        domain: 'WS',
      });

      expect(res.ok).toBe(true);
      expect(res.station?.targetType).toBe('BRANCH');
      expect(res.station?.targetId).toBe('BR-001');
      expect(res.station?.fireThreshold).toBe(50);
    });

    it('TC-IOT-DEV-NORM-02: Chấp nhận HTTP POST có rawBody hash khớp domain POST', async () => {
      const secret = 'b'.repeat(64);
      mockStoredStation(secret, 'ACTIVE');

      const rawBody = '{"metrics":{"temperature":26.50,"humidity":55.00}}';
      const bodyHash = sha256Hex(rawBody);
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = 'nonce_post_valid_0001';
      const sig = computeIotHmacSignature(secret, 'ESP32S3_2884855FFFFC', ts, nonce, bodyHash, 'POST');

      const res = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: ts,
        nonce,
        signature: sig,
        bodyHash,
        domain: 'POST',
      });

      expect(res.ok).toBe(true);
    });
  });

  describe('2. [Boundary Values] Cửa sổ thời gian ±90s và Domain Separation chống Cross-Protocol Replay', () => {
    it('TC-IOT-DEV-BOUND-01: Từ chối khi timestamp lệch quá 90 giây (ví dụ 95 giây)', async () => {
      const secret = 'c'.repeat(64);
      mockStoredStation(secret, 'ACTIVE');

      const expiredTs = String(Math.floor(Date.now() / 1000) - 95);
      const nonce = 'nonce_expired_0001';
      const sig = computeIotHmacSignature(secret, 'ESP32S3_2884855FFFFC', expiredTs, nonce, '', 'WS');

      const res = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: expiredTs,
        nonce,
        signature: sig,
        bodyHash: '',
        domain: 'WS',
      });

      expect(res.ok).toBe(false);
      expect(res.reason).toContain('X-Timestamp');
    });

    it('TC-IOT-DEV-BOUND-02: Từ chối Cross-Protocol Replay (dùng chữ ký WS cho HTTP POST)', async () => {
      const secret = 'd'.repeat(64);
      mockStoredStation(secret, 'ACTIVE');

      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = 'nonce_cross_proto_01';
      const wsSig = computeIotHmacSignature(secret, 'ESP32S3_2884855FFFFC', ts, nonce, '', 'WS');

      const res = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: ts,
        nonce,
        signature: wsSig,
        bodyHash: '',
        domain: 'POST',
      });

      expect(res.ok).toBe(false);
      expect(res.reason).toContain('HMAC-SHA256');
    });
  });

  describe('3. [Abnormal Values] Chặn Replay Attack (trùng Nonce), thiết bị bị thu hồi (REVOKED) và thiết bị chưa cấp phát', () => {
    it('TC-IOT-DEV-ABNORM-01: Chặn Replay Attack khi phát lại đúng X-Nonce lần thứ 2', async () => {
      const secret = 'e'.repeat(64);
      mockStoredStation(secret, 'ACTIVE');

      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = 'nonce_replay_attack_1';
      const sig = computeIotHmacSignature(secret, 'ESP32S3_2884855FFFFC', ts, nonce, '', 'WS');

      const first = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: ts,
        nonce,
        signature: sig,
        bodyHash: '',
        domain: 'WS',
      });
      expect(first.ok).toBe(true);

      const second = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: ts,
        nonce,
        signature: sig,
        bodyHash: '',
        domain: 'WS',
      });
      expect(second.ok).toBe(false);
      expect(second.reason).toContain('Replay Attack');
    });

    it('TC-IOT-DEV-ABNORM-02: Chặn thiết bị đã bị Admin IT thu hồi (REVOKED) ngay cả khi chữ ký đúng', async () => {
      const secret = 'f'.repeat(64);
      mockStoredStation(secret, 'REVOKED');

      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = 'nonce_revoked_0001';
      const sig = computeIotHmacSignature(secret, 'ESP32S3_2884855FFFFC', ts, nonce, '', 'WS');

      const res = await service.authenticateDevice({
        deviceId: 'ESP32S3_2884855FFFFC',
        timestamp: ts,
        nonce,
        signature: sig,
        bodyHash: '',
        domain: 'WS',
      });

      expect(res.ok).toBe(false);
      expect(res.reason).toContain('REVOKED');
    });

    it('TC-IOT-DEV-ABNORM-03: Chặn thiết bị chưa từng được Admin IT cấp phát', async () => {
      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });

      const ts = String(Math.floor(Date.now() / 1000));
      const res = await service.authenticateDevice({
        deviceId: 'ESP32S3_UNKNOWN999',
        timestamp: ts,
        nonce: 'nonce_unknown_0001',
        signature: '0'.repeat(64),
        bodyHash: '',
        domain: 'WS',
      });

      expect(res.ok).toBe(false);
      expect(res.reason).toContain('chưa được Admin IT cấp phát');
    });
  });
});
