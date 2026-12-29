import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as x509 from '@peculiar/x509';
import { BadRequestException } from '@nestjs/common';
import { IotPkiService } from '../../../apps/api-gateway/src/utils/security/iot-pki.service';

const webcrypto = crypto.webcrypto as unknown as Crypto;
x509.cryptoProvider.set(webcrypto);

async function generateEcdsaP256Csr(commonName: string) {
  const keys = await webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const csr = await x509.Pkcs10CertificateRequestGenerator.create(
    {
      name: `CN=${commonName}, O=ABC Pharmacy IoT`,
      keys,
      signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    },
    webcrypto,
  );
  const spkiDer = Buffer.from(await webcrypto.subtle.exportKey('spki', keys.publicKey));
  return {
    keys,
    csrPem: csr.toString('pem'),
    spkiDer,
  };
}

describe('IotPkiService (Internal ECDSA P-256 CA, CSR Verification, X.509v3 Signing & RFC 5280 CRL)', () => {
  let tmpPkiDir: string;
  let prevPkiDirEnv: string | undefined;
  let service: IotPkiService;

  beforeEach(async () => {
    tmpPkiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdp301-iot-pki-'));
    prevPkiDirEnv = process.env.IOT_PKI_DIR;
    process.env.IOT_PKI_DIR = tmpPkiDir;
    service = new IotPkiService();
    await service.ensurePkiBootstrapped();
  });

  afterEach(() => {
    if (prevPkiDirEnv === undefined) delete process.env.IOT_PKI_DIR;
    else process.env.IOT_PKI_DIR = prevPkiDirEnv;
    fs.rmSync(tmpPkiDir, { recursive: true, force: true });
  });

  describe('1. [Normal Values] Bootstrap Internal PKI, CSR verification & X.509v3 Cert Signing', () => {
    it('TC-PKI-NORM-01: Tự động khởi tạo Root CA, Mosquitto Server Cert (SAN), Gateway Client Cert (CN=api-gateway) và CRL hợp lệ', async () => {
      expect(fs.existsSync(service.getCaCertPath())).toBe(true);
      expect(fs.existsSync(service.getCaKeyPath())).toBe(true);
      expect(fs.existsSync(service.getServerCertPath())).toBe(true);
      expect(fs.existsSync(service.getServerKeyPath())).toBe(true);
      expect(fs.existsSync(service.getGatewayCertPath())).toBe(true);
      expect(fs.existsSync(service.getGatewayKeyPath())).toBe(true);
      expect(fs.existsSync(service.getCrlPath())).toBe(true);

      const caCert = new x509.X509Certificate(fs.readFileSync(service.getCaCertPath(), 'utf8'));
      expect(await caCert.isSelfSigned(webcrypto)).toBe(true);
      const caBc = caCert.getExtension(x509.BasicConstraintsExtension);
      expect(caBc?.ca).toBe(true);

      const serverCert = new x509.X509Certificate(
        fs.readFileSync(service.getServerCertPath(), 'utf8'),
      );
      expect(await serverCert.verify({ publicKey: caCert.publicKey }, webcrypto)).toBe(true);
      const san = serverCert.getExtension(x509.SubjectAlternativeNameExtension);
      const sanJson = san?.names.toJSON() || [];
      expect(sanJson).toEqual(
        expect.arrayContaining([
          { type: 'dns', value: 'mqtt.abcpharmacy.store' },
          { type: 'dns', value: 'mosquitto' },
          { type: 'ip', value: '127.0.0.1' },
        ]),
      );

      const gwCert = new x509.X509Certificate(
        fs.readFileSync(service.getGatewayCertPath(), 'utf8'),
      );
      expect(await gwCert.verify({ publicKey: caCert.publicKey }, webcrypto)).toBe(true);
      expect(gwCert.subjectName.getField('2.5.4.3')).toEqual(['api-gateway']);

      const crl = new x509.X509Crl(fs.readFileSync(service.getCrlPath(), 'utf8'));
      expect(await crl.verify({ publicKey: caCert.publicKey }, webcrypto)).toBe(true);
      expect(crl.entries.length).toBe(0);
      expect(crl.nextUpdate).toBeDefined();
      const crlDays = (crl.nextUpdate!.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
      expect(crlDays).toBeGreaterThan(360);
    });

    it('TC-PKI-NORM-02: Xác thực CSR ECDSA P-256 thật, tính SPKI Fingerprint khớp SHA-256 DER và ký X.509v3 Client Cert hợp lệ', async () => {
      const deviceId = 'ESP32S3_2884855FFFFC';
      const { csrPem, spkiDer } = await generateEcdsaP256Csr(deviceId);

      // Tự tính kỳ vọng SHA-256(SPKI DER) khớp hoàn toàn với mbedTLS trên ESP32-S3
      const expectedHex16 = crypto
        .createHash('sha256')
        .update(spkiDer)
        .digest('hex')
        .slice(0, 16)
        .toUpperCase();
      const expectedFp = `${expectedHex16.slice(0, 4)}-${expectedHex16.slice(4, 8)}-${expectedHex16.slice(8, 12)}-${expectedHex16.slice(12, 16)}`;

      const verified = await service.verifyAndParseCsr(csrPem, deviceId);
      expect(verified.keyAlgorithm).toBe('ECDSA-P256');
      expect(verified.fingerprint).toBe(expectedFp);
      expect(verified.subjectCn).toBe(deviceId);

      const signed = await service.signDeviceCertificate(deviceId, csrPem, 180);
      expect(signed.fingerprint).toBe(expectedFp);
      expect(signed.serialNumber).toMatch(/^[4-7][0-9A-F]{31}$/);

      const caCert = new x509.X509Certificate(service.getCaCertPem());
      const devCert = new x509.X509Certificate(signed.certPem);
      expect(await devCert.verify({ publicKey: caCert.publicKey }, webcrypto)).toBe(true);
      expect(devCert.subjectName.getField('2.5.4.3')).toEqual([deviceId]);

      const bc = devCert.getExtension(x509.BasicConstraintsExtension);
      expect(bc?.ca).toBe(false);
      const eku = devCert.getExtension(x509.ExtendedKeyUsageExtension);
      expect(eku?.usages).toContain(x509.ExtendedKeyUsage.clientAuth);

      const days = (devCert.notAfter.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
      expect(days).toBeGreaterThan(179);
      expect(days).toBeLessThanOrEqual(181);
    });

    it('TC-PKI-NORM-03: Tái tạo RFC 5280 CRL chứa serial bị thu hồi, ký đúng Root CA và giữ nguyên lịch sử serial cũ', async () => {
      const { csrPem: csr1 } = await generateEcdsaP256Csr('ESP32S3_DEV_0001');
      const { csrPem: csr2 } = await generateEcdsaP256Csr('ESP32S3_DEV_0002');
      const cert1 = await service.signDeviceCertificate('ESP32S3_DEV_0001', csr1);
      const cert2 = await service.signDeviceCertificate('ESP32S3_DEV_0002', csr2);

      await service.rebuildCrl([cert1.serialNumber]);
      // Rebuild lần 2 chỉ truyền cert2 -> cert1 vẫn phải được giữ lại trong crl.pem (mergeExisting)
      const crlPem = await service.rebuildCrl([cert2.serialNumber]);

      // Bắt buộc chuẩn PEM RFC 7468 ("BEGIN X509 CRL") tương thích OpenSSL 3 / Mosquitto 2.x
      expect(crlPem).toContain('-----BEGIN X509 CRL-----');
      expect(crlPem).toContain('-----END X509 CRL-----');

      const caCert = new x509.X509Certificate(service.getCaCertPem());
      const crl = new x509.X509Crl(crlPem);
      expect(await crl.verify({ publicKey: caCert.publicKey }, webcrypto)).toBe(true);
      expect(crl.findRevoked(new x509.X509Certificate(cert1.certPem))).not.toBeNull();
      expect(crl.findRevoked(new x509.X509Certificate(cert2.certPem))).not.toBeNull();
    });
  });

  describe('2. [Abnormal Values] Từ chối CSR giả mạo chữ ký, sai CN hoặc khóa yếu', () => {
    it('TC-PKI-ABNORM-01: Từ chối CSR có CN khác với deviceId yêu cầu', async () => {
      const { csrPem } = await generateEcdsaP256Csr('ESP32S3_SPOOFED');
      await expect(
        service.verifyAndParseCsr(csrPem, 'ESP32S3_LEGIT_01'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TC-PKI-ABNORM-02: Từ chối CSR bị chỉnh sửa byte làm hỏng chữ ký mật mã học', async () => {
      const { csrPem } = await generateEcdsaP256Csr('ESP32S3_TAMPERED');
      const lines = csrPem.trim().split('\n');
      const midIdx = Math.floor(lines.length / 2);
      const orig = lines[midIdx];
      lines[midIdx] = (orig[0] === 'A' ? 'B' : 'A') + orig.slice(1);
      const tamperedPem = lines.join('\n');

      await expect(
        service.verifyAndParseCsr(tamperedPem, 'ESP32S3_TAMPERED'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TC-PKI-ABNORM-03: Từ chối khóa RSA yếu < 2048-bit (1024-bit)', async () => {
      const weakRsaKeys = await webcrypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 1024,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify'],
      );
      const weakCsr = await x509.Pkcs10CertificateRequestGenerator.create(
        {
          name: 'CN=ESP32S3_WEAKRSA',
          keys: weakRsaKeys,
          signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as any,
        },
        webcrypto,
      );

      await expect(
        service.verifyAndParseCsr(weakCsr.toString('pem'), 'ESP32S3_WEAKRSA'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TC-PKI-ABNORM-04: Chặn ký chứng chỉ cho định danh đặc quyền (CN=api-gateway) và tách biệt thư mục broker PKI', async () => {
      const { csrPem } = await generateEcdsaP256Csr('api-gateway');
      await expect(
        service.signDeviceCertificate('api-gateway', csrPem),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Kiểm tra tách riêng private dir (chứa ca.key, gateway.key) và broker dir (chỉ chứa ca.crt, server.*, crl.*)
      const privDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdp301-priv-'));
      const brokerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdp301-broker-'));
      const prevBrokerEnv = process.env.IOT_PKI_BROKER_DIR;
      try {
        process.env.IOT_PKI_DIR = privDir;
        process.env.IOT_PKI_BROKER_DIR = brokerDir;
        const isolated = new IotPkiService();
        await isolated.ensurePkiBootstrapped();

        expect(fs.existsSync(path.join(privDir, 'ca.key'))).toBe(true);
        expect(fs.existsSync(path.join(privDir, 'gateway.key'))).toBe(true);
        expect(fs.existsSync(path.join(brokerDir, 'ca.key'))).toBe(false);
        expect(fs.existsSync(path.join(brokerDir, 'gateway.key'))).toBe(false);
        expect(fs.existsSync(path.join(brokerDir, 'ca.crt'))).toBe(true);
        expect(fs.existsSync(path.join(brokerDir, 'server.crt'))).toBe(true);
        expect(fs.existsSync(path.join(brokerDir, 'server.key'))).toBe(true);
        expect(fs.existsSync(path.join(brokerDir, 'crl.pem'))).toBe(true);
        expect(fs.existsSync(path.join(brokerDir, 'crl.revoked.sha256'))).toBe(true);

        // Mô phỏng nâng cấp từ volume cũ (có crl.pem header "BEGIN CRL" cũ và thiếu crl.revoked.sha256) -> bootstrap phải tự sửa sang "BEGIN X509 CRL"
        const crlFile = path.join(brokerDir, 'crl.pem');
        const legacyCrl = fs
          .readFileSync(crlFile, 'utf8')
          .replace(/-----BEGIN X509 CRL-----/g, '-----BEGIN CRL-----')
          .replace(/-----END X509 CRL-----/g, '-----END CRL-----');
        fs.writeFileSync(crlFile, legacyCrl, 'utf8');
        fs.unlinkSync(path.join(brokerDir, 'crl.revoked.sha256'));
        const upgraded = new IotPkiService();
        await upgraded.ensurePkiBootstrapped();
        expect(fs.existsSync(path.join(brokerDir, 'crl.revoked.sha256'))).toBe(true);
        expect(fs.readFileSync(crlFile, 'utf8')).toContain('-----BEGIN X509 CRL-----');
      } finally {
        if (prevBrokerEnv === undefined) delete process.env.IOT_PKI_BROKER_DIR;
        else process.env.IOT_PKI_BROKER_DIR = prevBrokerEnv;
        fs.rmSync(privDir, { recursive: true, force: true });
        fs.rmSync(brokerDir, { recursive: true, force: true });
      }
    });
  });
});
