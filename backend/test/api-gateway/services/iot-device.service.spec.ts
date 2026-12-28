import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as x509 from '@peculiar/x509';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { IotDeviceService } from '../../../apps/api-gateway/src/modules/notification/iot-device.service';
import { SensorStation } from '../../../apps/api-gateway/src/modules/notification/schemas/sensor-station.schema';
import { IotPkiService } from '../../../apps/api-gateway/src/utils/security/iot-pki.service';
import { RedisService } from '../../../apps/api-gateway/src/modules/redis/redis.service';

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
    clearRetainedDeviceTopics: jest.fn(),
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
      // Không ghi đè fwVersion từ CSR chưa xác thực trước khi Admin duyệt
      expect(doc.fwVersion).toBeUndefined();

      const pendingPoll = await service.getEnrollStatus(deviceId, enrollRes.fingerprint);
      expect(pendingPoll).toEqual({ status: 'PENDING_APPROVAL' });

      // Bắt buộc truyền fingerprint khớp kể cả khi chỉ có 1 ứng viên
      await expect(
        service.approveEnroll(deviceId, 'admin@vinapharmacy.com'),
      ).rejects.toBeInstanceOf(BadRequestException);

      const approved = await service.approveEnroll(
        deviceId,
        'admin@vinapharmacy.com',
        enrollRes.fingerprint,
      );
      expect(approved.status).toBe('ACTIVE');
      expect(approved.isActive).toBe(true);
      expect(approved.fwVersion).toBe('5.0.0');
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

    it('TC-IOT-DEV-BOUND-03: triggerOta xác minh chặt domain allowlist và chữ ký ECDSA P-256 ràng buộc (version + sha256)', async () => {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
      });
      const prevOtaPub = process.env.IOT_OTA_SIGNING_PUBKEY_PEM;
      process.env.IOT_OTA_SIGNING_PUBKEY_PEM = publicKey.export({
        type: 'spki',
        format: 'pem',
      }) as string;

      try {
        const doc: any = {
          deviceId: 'ESP32S3_OTA_01',
          status: 'ACTIVE',
          fwVersion: '5.0.0',
          save: jest.fn().mockResolvedValue(true),
        };
        mockStationModel.findOne.mockReturnValue({
          exec: jest.fn().mockResolvedValue(doc),
        });

        const sha256 = 'a'.repeat(64);
        const validSig = crypto
          .sign('sha256', Buffer.from(`ABC_OTA_V1\n5.0.1\n${sha256}\n`, 'utf8'), {
            key: privateKey,
            dsaEncoding: 'der',
          })
          .toString('base64');

        // 1. Từ chối HTTP thường
        await expect(
          service.triggerOta(
            'ESP32S3_OTA_01',
            {
              version: '5.0.1',
              url: 'http://abcpharmacy.store/fw.bin',
              sha256,
              signature: validSig,
            },
            'admin@vinapharmacy.com',
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        // 2. Từ chối domain ngoài allowlist và cổng không chuẩn (:8443)
        await expect(
          service.triggerOta(
            'ESP32S3_OTA_01',
            {
              version: '5.0.1',
              url: 'https://evil-attacker.example.com/fw.bin',
              sha256,
              signature: validSig,
            },
            'admin@vinapharmacy.com',
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        await expect(
          service.triggerOta(
            'ESP32S3_OTA_01',
            {
              version: '5.0.1',
              url: 'https://abcpharmacy.store:8443/fw.bin',
              sha256,
              signature: validSig,
            },
            'admin@vinapharmacy.com',
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        // 2b. Từ chối hạ cấp version <= fwVersion hiện tại (5.0.0) ngay tại Backend
        const downgradeSig = crypto
          .sign('sha256', Buffer.from(`ABC_OTA_V1\n5.0.0\n${sha256}\n`, 'utf8'), {
            key: privateKey,
            dsaEncoding: 'der',
          })
          .toString('base64');
        await expect(
          service.triggerOta(
            'ESP32S3_OTA_01',
            {
              version: '5.0.0',
              url: 'https://abcpharmacy.store/ota/fw-5.0.0.bin',
              sha256,
              signature: downgradeSig,
            },
            'admin@vinapharmacy.com',
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        // 3. Từ chối Mix-and-Match downgrade (đổi version sang 9.9.9 nhưng giữ chữ ký của 5.0.1)
        await expect(
          service.triggerOta(
            'ESP32S3_OTA_01',
            {
              version: '9.9.9',
              url: 'https://abcpharmacy.store/ota/fw-5.0.1.bin',
              sha256,
              signature: validSig,
            },
            'admin@vinapharmacy.com',
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        // 4. Chấp nhận khi đúng domain allowlist + đúng chữ ký (version, sha256)
        const okRes = await service.triggerOta(
          'ESP32S3_OTA_01',
          {
            version: '5.0.1',
            url: 'https://abcpharmacy.store/ota/fw-5.0.1.bin',
            sha256: sha256.toUpperCase(),
            signature: validSig,
          },
          'admin@vinapharmacy.com',
        );
        expect(okRes.ota.sha256).toBe(sha256);
        expect(mockCommandPublisher.publishOtaCommand).toHaveBeenCalledWith(
          'ESP32S3_OTA_01',
          expect.objectContaining({ version: '5.0.1', sha256 }),
        );
      } finally {
        if (prevOtaPub === undefined) delete process.env.IOT_OTA_SIGNING_PUBKEY_PEM;
        else process.env.IOT_OTA_SIGNING_PUBKEY_PEM = prevOtaPub;
      }
    });

    it('TC-IOT-DEV-BOUND-04: Chống Enrollment Squatting — không khóa thiết bị thật khi có CSR giả và buộc Admin chọn đúng Fingerprint', async () => {
      const deviceId = 'ESP32S3_SQUAT01';
      const attackerCsr = await makeCsr(deviceId);
      const legitCsr = await makeCsr(deviceId);

      const doc: any = {
        deviceId,
        name: 'Trạm Chống Squatting',
        targetType: 'WAREHOUSE',
        targetId: 'CENTRAL_WH',
        status: 'AWAITING_ENROLL',
        isActive: false,
        enrollExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
        pendingCsrCandidates: [],
        pendingCandidateFingerprints: [],
        revokedCertSerials: [],
        save: jest.fn().mockResolvedValue(true),
      };

      mockStationModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(doc),
      });

      // Kẻ tấn công từ cùng 1 IP chỉ gửi được tối đa 2 CSR giả -> CSR thứ 3 cùng IP bị chặn, không thể lấp kín 10 slot
      const attackerCsr2 = await makeCsr(deviceId);
      const attackerCsr3 = await makeCsr(deviceId);
      const attackerRes = await service.submitEnrollCsr(deviceId, attackerCsr, '5.0.0', '203.0.113.99');
      await service.submitEnrollCsr(deviceId, attackerCsr2, '5.0.0', '203.0.113.99');
      await expect(
        service.submitEnrollCsr(deviceId, attackerCsr3, '5.0.0', '203.0.113.99'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Thiết bị thật từ IP nhà thuốc gửi CSR sau trong cửa sổ 15 phút -> vẫn được ghi nhận bình thường
      const legitRes = await service.submitEnrollCsr(deviceId, legitCsr, '5.0.0', '198.51.100.10');
      expect(doc.pendingCandidateFingerprints).toContain(attackerRes.fingerprint);
      expect(doc.pendingCandidateFingerprints).toContain(legitRes.fingerprint);
      expect(doc.pendingCandidateFingerprints).toHaveLength(3);

      // Duyệt mà không chỉ định fingerprint khi có >1 ứng viên -> phải bị chặn
      await expect(
        service.approveEnroll(deviceId, 'admin@vinapharmacy.com'),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Duyệt đúng fingerprint của thiết bị thật -> thành công và chỉ cấp cert cho thiết bị thật
      const approved = await service.approveEnroll(
        deviceId,
        'admin@vinapharmacy.com',
        legitRes.fingerprint,
      );
      expect(approved.certFingerprint).toBe(legitRes.fingerprint);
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

    it('TC-IOT-DEV-ABNORM-04: Chặn provisionDevice với định danh đặc quyền api-gateway', async () => {
      await expect(
        service.provisionDevice(
          {
            deviceId: 'api-gateway',
            name: 'Spoofed Gateway',
            targetType: 'WAREHOUSE',
            targetId: 'CENTRAL_WH',
          },
          'admin@vinapharmacy.com',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TC-IOT-DEV-ABNORM-05: Chống Race Condition khi duyệt CSR đồng thời và xóa retained MQTT topics khi deleteDevice', async () => {
      // Giả lập khóa Redis iot:approve:lock đang bị giữ bởi tiến trình khác -> ném ConflictException
      mockRedisClient.set.mockResolvedValueOnce(null);
      await expect(
        service.approveEnroll('ESP32S3_LOCK01', 'admin@vinapharmacy.com', 'AAAA-BBBB-CCCC-DDDD'),
      ).rejects.toBeInstanceOf(ConflictException);

      // Xóa thiết bị phải thu hồi serial + dọn sạch retained MQTT topics (/cmd, /status)
      mockStationModel.findOne.mockReturnValueOnce({
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({
          deviceId: 'ESP32S3_DEL_01',
          certSerial: '6C112233445566778899AABBCCDDEEFF',
          revokedCertSerials: [],
        }),
      });
      mockStationModel.deleteOne.mockReturnValueOnce({
        exec: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      });

      const delRes = await service.deleteDevice('ESP32S3_DEL_01', 'admin@vinapharmacy.com');
      expect(delRes).toEqual({ deleted: true, deviceId: 'ESP32S3_DEL_01' });
      expect(mockCommandPublisher.clearRetainedDeviceTopics).toHaveBeenCalledWith('ESP32S3_DEL_01');
    });

    it('TC-IOT-DEV-ABNORM-06: listDevices tính đúng certDaysRemaining & cảnh báo certExpiringSoon (<=30 ngày)', async () => {
      const soonDate = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);
      const healthyDate = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000);
      mockStationModel.find.mockReturnValueOnce({
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          { deviceId: 'ESP32S3_SOON', status: 'ACTIVE', certExpiresAt: soonDate },
          { deviceId: 'ESP32S3_OK', status: 'ACTIVE', certExpiresAt: healthyDate },
          { deviceId: 'ESP32S3_REV', status: 'REVOKED', certExpiresAt: soonDate },
        ]),
      });

      const list = await service.listDevices();
      const soon = list.find((d: any) => d.deviceId === 'ESP32S3_SOON');
      const ok = list.find((d: any) => d.deviceId === 'ESP32S3_OK');
      const rev = list.find((d: any) => d.deviceId === 'ESP32S3_REV');

      expect(soon.certExpiringSoon).toBe(true);
      expect(soon.certDaysRemaining).toBeGreaterThanOrEqual(14);
      expect(soon.certDaysRemaining).toBeLessThanOrEqual(16);
      expect(ok.certExpiringSoon).toBe(false);
      expect(ok.certDaysRemaining).toBeGreaterThanOrEqual(119);
      expect(rev.certExpiringSoon).toBe(false);
      expect(rev.certDaysRemaining).toBeNull();
    });
  });
});
