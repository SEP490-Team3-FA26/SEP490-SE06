import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as x509 from '@peculiar/x509';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { IotDeviceService } from '../../../apps/api-gateway/src/notification/iot-device.service';
import { SensorStation } from '../../../apps/api-gateway/src/notification/schemas/sensor-station.schema';
import { IotPkiService } from '../../../apps/api-gateway/src/common/iot-pki.service';
import { RedisService } from '../../../apps/api-gateway/src/redis/redis.service';

const webcrypto = crypto.webcrypto as unknown as Crypto;
x509.cryptoProvider.set(webcrypto);

async function makeCsr(deviceId: string) {
  const keys = await webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const csr = await x509.Pkcs10CertificateRequestGenerator.create(
    {
      name: `CN=${deviceId}, O=ABC Pharmacy IoT`,
      keys,
      signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    },
    webcrypto,
  );
  return csr.toString('pem');
}

describe('IotDeviceService (Zero-Trust PKI Lifecycle, CRL Revocation, OTA & RBAC Isolation)', () => {
  let service: IotDeviceService;
  let pkiService: IotPkiService;
  let tmpPkiDir: string;
  let prevPkiDirEnv: string | undefined;

  const mockRedisClient = {
    status: 'ready',
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    get: jest.fn().mockResolvedValue(null),
    publish: jest.fn().mockResolvedValue(1),
  };

  const mockRedisService = {
    getClient: jest.fn().mockReturnValue(mockRedisClient),
  };

  const mockCommandPublisher = {
    publishDeviceConfig: jest.fn(),
    publishOtaCommand: jest.fn(),
    publishRevokedNotice: jest.fn(),
  };

  const mockStationModel: any = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    deleteOne: jest.fn(),
    updateOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    tmpPkiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdp301-iot-dev-'));
    prevPkiDirEnv = process.env.IOT_PKI_DIR;
    process.env.IOT_PKI_DIR = tmpPkiDir;

    mockStationModel.find.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IotPkiService,
        IotDeviceService,
        { provide: getModelToken(SensorStation.name), useValue: mockStationModel },
        { provide: RedisService, useValue: mockRedisService },
      ],
    }).compile();

    pkiService = module.get<IotPkiService>(IotPkiService);
    await pkiService.ensurePkiBootstrapped();
    service = module.get<IotDeviceService>(IotDeviceService);
    service.registerCommandPublisher(mockCommandPublisher);
  });

  afterEach(() => {
    if (prevPkiDirEnv === undefined) delete process.env.IOT_PKI_DIR;
    else process.env.IOT_PKI_DIR = prevPkiDirEnv;
    fs.rmSync(tmpPkiDir, { recursive: true, force: true });
  });

  describe('1. [Normal Values] Vòng đời cấp phát PKI đầy đủ (AWAITING_ENROLL -> PENDING_APPROVAL -> ACTIVE)', () => {
    it('TC-IOT-DEV-NORM-01: provisionDevice tạo thiết bị ở trạng thái AWAITING_ENROLL với cửa sổ 15 phút và KHÔNG sinh deviceSecret', async () => {
      mockStationModel.findOne.mockReturnValue({
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });
      mockStationModel.create.mockImplementation(async (doc: any) => ({
        ...doc,
        toObject: () => ({ ...doc }),
      }));

      const created = await service.provisionDevice(
        {
          deviceId: 'ESP32S3_Q1_001',
          name: 'Trạm GSP Chi Nhánh Q1',
          targetType: 'BRANCH',
          targetId: 'BR-001',
          tempMin: 15,
          tempMax: 30,
          humMax: 70,
          fireThreshold: 50,
        },
        'admin@vinapharmacy.com',
      );

      expect(created.status).toBe('AWAITING_ENROLL');
      expect(created.isActive).toBe(false);
      expect(created.enrollExpiresAt).toBeInstanceOf(Date);
      expect((created as any).deviceSecret).toBeUndefined();
      expect((created as any).secretKeyPrefix).toBeUndefined();
    });

    it('TC-IOT-DEV-NORM-02: submitEnrollCsr -> approveEnroll -> getEnrollStatus cấp certPem + caCertPem + mqttUri + config', async () => {
      const deviceId = 'ESP32S3_PKI_001';
      const csrPem = await makeCsr(deviceId);

      const doc: any = {
        deviceId,
        name: 'Trạm Kho Tổng',
        targetType: 'WAREHOUSE',
        targetId: 'CENTRAL_WH',
        facilityName: 'Kho Tổng Trung Tâm',
        tempMin: 15,
        tempMax: 30,
        humMax: 70,
        fireThreshold: 50,
        configVersion: 1,
        status: 'AWAITING_ENROLL',
        isActive: false,
        enrollExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
        revokedCertSerials: [],
        save: jest.fn().mockResolvedValue(true),
      };

      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(doc),
      });

      const enrollRes = await service.submitEnrollCsr(deviceId, csrPem, '5.0.0');
      expect(enrollRes.status).toBe('PENDING_APPROVAL');
      expect(enrollRes.fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
      expect(doc.status).toBe('PENDING_APPROVAL');
      expect(doc.fwVersion).toBe('5.0.0');

      const pendingPoll = await service.getEnrollStatus(deviceId, enrollRes.fingerprint);
      expect(pendingPoll).toEqual({ status: 'PENDING_APPROVAL' });

      const approved = await service.approveEnroll(deviceId, 'admin@vinapharmacy.com');
      expect(approved.status).toBe('ACTIVE');
      expect(approved.isActive).toBe(true);
      expect(approved.certSerial).toBeTruthy();
      expect(approved.certFingerprint).toBe(enrollRes.fingerprint);
      expect((approved as any).certPem).toBeUndefined();
      expect(mockRedisClient.del).toHaveBeenCalledWith(`iot:revoked:${deviceId}`);
      expect(mockRedisClient.publish).toHaveBeenCalledWith(
        'iot:device:control',
        expect.stringContaining('"APPROVE"'),
      );
      expect(mockCommandPublisher.publishDeviceConfig).toHaveBeenCalledTimes(1);

      // Chấp nhận cả fingerprint không dấu gạch nối viết thường
      const activePoll: any = await service.getEnrollStatus(
        deviceId,
        enrollRes.fingerprint.replace(/-/g, '').toLowerCase(),
      );
      expect(activePoll.status).toBe('ACTIVE');
      expect(activePoll.certPem).toContain('BEGIN CERTIFICATE');
      expect(activePoll.caCertPem).toContain('BEGIN CERTIFICATE');
      expect(activePoll.mqttUri).toContain('mqtts://');
      expect(activePoll.config).toEqual({
        v: 1,
        tempMin: 15,
        tempMax: 30,
        humMax: 70,
        fireThreshold: 50,
      });
      expect(doc.certDeliveredAt).toBeInstanceOf(Date);
    });
  });

  describe('2. [Boundary Values] Hết hạn cửa sổ đăng ký 15 phút, hết hạn giao cert 5 phút & Signed OTA', () => {
    it('TC-IOT-DEV-BOUND-01: Từ chối CSR khi cửa sổ đăng ký 15 phút đã hết hạn', async () => {
      const deviceId = 'ESP32S3_EXPIRED1';
      const csrPem = await makeCsr(deviceId);

      mockStationModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          deviceId,
          status: 'AWAITING_ENROLL',
          enrollExpiresAt: new Date(Date.now() - 1000),
        }),
      });

      await expect(service.submitEnrollCsr(deviceId, csrPem)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('TC-IOT-DEV-BOUND-02: Trả REJECTED khi getEnrollStatus quá 5 phút sau lần giao cert đầu tiên hoặc sai fingerprint', async () => {
      const doc: any = {
        deviceId: 'ESP32S3_DELIV01',
        status: 'ACTIVE',
        certPem: '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----',
        certFingerprint: 'AAAA-BBBB-CCCC-DDDD',
        certDeliveredAt: new Date(Date.now() - 6 * 60 * 1000),
      };
      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(doc),
      });

      const expiredRes = await service.getEnrollStatus('ESP32S3_DELIV01', 'AAAA-BBBB-CCCC-DDDD');
      expect(expiredRes).toEqual({ status: 'REJECTED' });

      doc.certDeliveredAt = undefined;
      const wrongFpRes = await service.getEnrollStatus('ESP32S3_DELIV01', '1111-2222-3333-4444');
      expect(wrongFpRes).toEqual({ status: 'REJECTED' });
    });

    it('TC-IOT-DEV-BOUND-03: triggerOta chấp nhận HTTPS + SHA-256 64 hex + Base64 signature và từ chối HTTP thường', async () => {
      const doc: any = {
        deviceId: 'ESP32S3_OTA_01',
        status: 'ACTIVE',
        save: jest.fn().mockResolvedValue(true),
      };
      mockStationModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      await expect(
        service.triggerOta(
          'ESP32S3_OTA_01',
          {
            version: '5.0.1',
            url: 'http://abcpharmacy.store/fw.bin',
            sha256: 'a'.repeat(64),
            signature: 'MEUCIQDfakedersignaturebase64==',
          },
          'admin@vinapharmacy.com',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      const okRes = await service.triggerOta(
        'ESP32S3_OTA_01',
        {
          version: '5.0.1',
          url: 'https://abcpharmacy.store/ota/fw-5.0.1.bin',
          sha256: 'A'.repeat(64),
          signature: 'MEUCIQDfakedersignaturebase64==',
        },
        'admin@vinapharmacy.com',
      );
      expect(okRes.ota.sha256).toBe('a'.repeat(64));
      expect(mockCommandPublisher.publishOtaCommand).toHaveBeenCalledWith(
        'ESP32S3_OTA_01',
        expect.objectContaining({ version: '5.0.1', sha256: 'a'.repeat(64) }),
      );
    });
  });

  describe('3. [Abnormal Values] Thu hồi vĩnh viễn CRL + Redis 0ms, Re-enroll & Chặn IDOR đa cơ sở', () => {
    it('TC-IOT-DEV-ABNORM-01: revokeDevice đưa serial vào crl.pem, đặt iot:revoked:<id> trên Redis và bắn lệnh MQTT revoked', async () => {
      const doc: any = {
        deviceId: 'ESP32S3_REV_01',
        status: 'ACTIVE',
        isActive: true,
        certSerial: '4A112233445566778899AABBCCDDEEFF',
        revokedCertSerials: [],
        save: jest.fn().mockResolvedValue(true),
      };
      mockStationModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      const res = await service.revokeDevice('ESP32S3_REV_01', 'admin@vinapharmacy.com');
      expect(res.status).toBe('REVOKED');
      expect(res.isActive).toBe(false);
      expect(doc.revokedCertSerials).toContain('4A112233445566778899AABBCCDDEEFF');
      expect(mockRedisClient.set).toHaveBeenCalledWith('iot:revoked:ESP32S3_REV_01', '1');
      expect(mockCommandPublisher.publishRevokedNotice).toHaveBeenCalledWith(
        'ESP32S3_REV_01',
        expect.any(String),
      );

      const crl = new x509.X509Crl(fs.readFileSync(pkiService.getCrlPath(), 'utf8'));
      expect(crl.findRevoked('4A112233445566778899AABBCCDDEEFF')).not.toBeNull();
    });

    it('TC-IOT-DEV-ABNORM-02: reopenEnroll thu hồi serial cũ vào CRL và mở lại cửa sổ AWAITING_ENROLL 15 phút', async () => {
      const doc: any = {
        deviceId: 'ESP32S3_REOPEN_01',
        status: 'ACTIVE',
        certSerial: '5B112233445566778899AABBCCDDEEFF',
        revokedCertSerials: [],
        save: jest.fn().mockResolvedValue(true),
      };
      mockStationModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      const res = await service.reopenEnroll('ESP32S3_REOPEN_01', 'admin@vinapharmacy.com');
      expect(res.status).toBe('AWAITING_ENROLL');
      expect(doc.certSerial).toBeUndefined();
      expect(doc.revokedCertSerials).toContain('5B112233445566778899AABBCCDDEEFF');
      expect(mockRedisClient.set).toHaveBeenCalledWith('iot:revoked:ESP32S3_REOPEN_01', '1');
    });

    it('TC-IOT-DEV-ABNORM-03: resolveAuthorizedStation chặn IDOR chéo chi nhánh và fail-closed khi thiếu role', async () => {
      const missingRole = await service.resolveAuthorizedStation('ESP32_BR02', undefined, undefined);
      expect(missingRole.forbidden).toBe(true);

      mockStationModel.findOne.mockReturnValue({
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({
          deviceId: 'ESP32_BR02',
          targetType: 'BRANCH',
          targetId: 'BR-002',
          status: 'ACTIVE',
        }),
      });

      const crossBranch = await service.resolveAuthorizedStation('ESP32_BR02', 'branch', 'BR-001');
      expect(crossBranch.forbidden).toBe(true);

      const sameBranch = await service.resolveAuthorizedStation('ESP32_BR02', 'branch', 'BR-002');
      expect(sameBranch.forbidden).toBeUndefined();
      expect(sameBranch.targetDeviceId).toBe('ESP32_BR02');
    });
  });
});
