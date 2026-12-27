import {
  Injectable,
  Logger,
  OnModuleInit,
  BadRequestException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as x509 from '@peculiar/x509';

const webcrypto = crypto.webcrypto as unknown as Crypto;
x509.cryptoProvider.set(webcrypto);

const ECDSA_P256_GEN_ALG: EcKeyGenParams = {
  name: 'ECDSA',
  namedCurve: 'P-256',
};

const ECDSA_SHA256_SIGN_ALG: EcdsaParams = {
  name: 'ECDSA',
  hash: 'SHA-256',
};

export interface VerifiedCsrInfo {
  publicKeyPem: string;
  publicKeyDer: Buffer;
  fingerprint: string;
  keyAlgorithm: string;
  subjectCn: string | null;
}

export interface SignedDeviceCertResult {
  certPem: string;
  serialNumber: string;
  fingerprint: string;
  publicKeyPem: string;
  expiresAt: Date;
}

export interface RevokedCertInput {
  serialNumber: string;
  revokedAt?: Date;
}

@Injectable()
export class IotPkiService implements OnModuleInit {
  private readonly logger = new Logger(IotPkiService.name);
  private readonly pkiDir: string;
  private initialized = false;
  private bootstrapPromise: Promise<void> | null = null;

  constructor() {
    const defaultDir =
      process.env.NODE_ENV === 'production'
        ? '/app/iot-pki'
        : path.resolve(process.cwd(), '.iot-pki');
    this.pkiDir = process.env.IOT_PKI_DIR?.trim() || defaultDir;
  }

  async onModuleInit(): Promise<void> {
    if (process.env.IOT_PKI_SKIP_BOOTSTRAP === 'true') {
      return;
    }
    try {
      await this.ensurePkiBootstrapped();
    } catch (err: any) {
      this.logger.error(`[IoT-PKI] Loi khoi tao Internal PKI tai ${this.pkiDir}: ${err?.message}`);
    }
  }

  public getPkiDir(): string {
    return this.pkiDir;
  }

  public getCaCertPath(): string {
    return path.join(this.pkiDir, 'ca.crt');
  }

  public getCaKeyPath(): string {
    return path.join(this.pkiDir, 'ca.key');
  }

  public getServerCertPath(): string {
    return path.join(this.pkiDir, 'server.crt');
  }

  public getServerKeyPath(): string {
    return path.join(this.pkiDir, 'server.key');
  }

  public getGatewayCertPath(): string {
    return path.join(this.pkiDir, 'gateway.crt');
  }

  public getGatewayKeyPath(): string {
    return path.join(this.pkiDir, 'gateway.key');
  }

  public getCrlPath(): string {
    return path.join(this.pkiDir, 'crl.pem');
  }

  /**
   * Chuẩn hóa chuỗi fingerprint về dạng 16 ký tự hex viết hoa không dấu gạch nối
   */
  public normalizeFingerprint(fp: string): string {
    return String(fp || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-F0-9]/g, '');
  }

  /**
   * Tính SPKI Fingerprint chuẩn Zero-Trust:
   * SHA-256(SubjectPublicKeyInfo DER) -> lấy 8 byte đầu (16 ký tự hex viết hoa) -> format XXXX-XXXX-XXXX-XXXX
   * Khớp 100% với mbedtls_pk_write_pubkey_der trên ESP32-S3.
   */
  public computeSpkiFingerprint(spkiDer: ArrayBuffer | Uint8Array | Buffer): string {
    const buf =
      spkiDer instanceof Buffer
        ? spkiDer
        : spkiDer instanceof Uint8Array
          ? Buffer.from(spkiDer.buffer, spkiDer.byteOffset, spkiDer.byteLength)
          : Buffer.from(spkiDer);

    const hex16 = crypto
      .createHash('sha256')
      .update(buf)
      .digest('hex')
      .slice(0, 16)
      .toUpperCase();

    return `${hex16.slice(0, 4)}-${hex16.slice(4, 8)}-${hex16.slice(8, 12)}-${hex16.slice(12, 16)}`;
  }

  /**
   * Sinh số serial 16 byte ngẫu nhiên dương (MSB=0, top nibble 4..7 tránh xung đột leading-zero ASN.1)
   */
  public generateSerialNumber(): string {
    const bytes = crypto.randomBytes(16);
    bytes[0] = (bytes[0] & 0x3f) | 0x40;
    return bytes.toString('hex').toUpperCase();
  }

  private writeFileAtomic(targetPath: string, content: string, mode: number): void {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode });
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Bỏ qua lỗi chmod trên Windows filesystem
    }
    fs.renameSync(tmpPath, targetPath);
    try {
      fs.chmodSync(targetPath, mode);
    } catch {
      // Bỏ qua lỗi chmod trên Windows filesystem
    }
  }

  private async exportPrivateKeyPem(privateKey: CryptoKey): Promise<string> {
    const pkcs8Der = await webcrypto.subtle.exportKey('pkcs8', privateKey);
    return x509.PemConverter.encode(pkcs8Der, 'PRIVATE KEY') + '\n';
  }

  /**
   * Nạp khóa riêng CA từ file PEM (hỗ trợ cả PKCS#8 "BEGIN PRIVATE KEY" lẫn SEC1 "BEGIN EC PRIVATE KEY" do OpenSSL sinh)
   */
  private async loadSigningKeyFromPem(keyPem: string): Promise<{
    cryptoKey: CryptoKey;
    signingAlgorithm: Algorithm | EcdsaParams;
  }> {
    const keyObj = crypto.createPrivateKey(keyPem);
    const keyType = keyObj.asymmetricKeyType;
    const pkcs8Der = keyObj.export({ type: 'pkcs8', format: 'der' }) as Buffer;
    const pkcs8Bytes = new Uint8Array(pkcs8Der.buffer, pkcs8Der.byteOffset, pkcs8Der.byteLength);
    const pkcs8Copy = new Uint8Array(pkcs8Bytes);

    if (keyType === 'ec') {
      const curve = keyObj.asymmetricKeyDetails?.namedCurve || 'prime256v1';
      const namedCurve =
        curve === 'prime256v1' || curve === 'P-256'
          ? 'P-256'
          : curve === 'secp384r1' || curve === 'P-384'
            ? 'P-384'
            : 'P-256';
      const cryptoKey = await webcrypto.subtle.importKey(
        'pkcs8',
        pkcs8Copy,
        { name: 'ECDSA', namedCurve },
        false,
        ['sign'],
      );
      return {
        cryptoKey,
        signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
      };
    }

    if (keyType === 'rsa') {
      const cryptoKey = await webcrypto.subtle.importKey(
        'pkcs8',
        pkcs8Copy,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      return {
        cryptoKey,
        signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as any,
      };
    }

    throw new Error(`Không hỗ trợ thuật toán khóa CA: ${String(keyType)}`);
  }

  /**
   * Tự động khởi tạo Internal Root CA, Mosquitto Server Cert, Gateway Client Cert và CRL rỗng nếu chưa có.
   * Không bao giờ ghi đè file đã tồn tại (tránh xung đột/deadlock với init-pki.sh hoặc restart).
   */
  public async ensurePkiBootstrapped(): Promise<void> {
    if (this.initialized) return;
    if (this.bootstrapPromise) return this.bootstrapPromise;

    this.bootstrapPromise = this.doBootstrap().finally(() => {
      this.bootstrapPromise = null;
    });
    await this.bootstrapPromise;
  }

  private async doBootstrap(): Promise<void> {
    fs.mkdirSync(this.pkiDir, { recursive: true });

    const caCertPath = this.getCaCertPath();
    const caKeyPath = this.getCaKeyPath();

    // 1. Bootstrap Internal Root CA (ECDSA P-256, 10 năm)
    if (!fs.existsSync(caCertPath) || !fs.existsSync(caKeyPath)) {
      const caKeys = await webcrypto.subtle.generateKey(ECDSA_P256_GEN_ALG, true, [
        'sign',
        'verify',
      ]);
      const now = new Date();
      const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
      const notAfter = new Date(now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000);

      const caCert = await x509.X509CertificateGenerator.createSelfSigned(
        {
          serialNumber: this.generateSerialNumber(),
          name: 'CN=ABC Pharmacy IoT Root CA, O=ABC Pharmacy, C=VN',
          notBefore,
          notAfter,
          signingAlgorithm: ECDSA_SHA256_SIGN_ALG,
          keys: caKeys,
          extensions: [
            new x509.BasicConstraintsExtension(true, 0, true),
            new x509.KeyUsagesExtension(
              x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
              true,
            ),
            await x509.SubjectKeyIdentifierExtension.create(caKeys.publicKey, false, webcrypto),
          ],
        },
        webcrypto,
      );

      const caKeyPem = await this.exportPrivateKeyPem(caKeys.privateKey);
      this.writeFileAtomic(caKeyPath, caKeyPem, 0o600);
      this.writeFileAtomic(caCertPath, caCert.toString('pem') + '\n', 0o644);
      this.logger.log(`[IoT-PKI] Da khoi tao Internal Root CA tai ${caCertPath}`);
    }

    const caCertPem = fs.readFileSync(caCertPath, 'utf8');
    const caKeyPem = fs.readFileSync(caKeyPath, 'utf8');
    const caCert = new x509.X509Certificate(caCertPem);
    const { cryptoKey: caSigningKey, signingAlgorithm } = await this.loadSigningKeyFromPem(caKeyPem);

    // 2. Bootstrap Mosquitto Broker Server Certificate (SAN: mqtt.abcpharmacy.store, mosquitto, localhost, 127.0.0.1)
    const serverCertPath = this.getServerCertPath();
    const serverKeyPath = this.getServerKeyPath();
    if (!fs.existsSync(serverCertPath) || !fs.existsSync(serverKeyPath)) {
      const serverKeys = await webcrypto.subtle.generateKey(ECDSA_P256_GEN_ALG, true, [
        'sign',
        'verify',
      ]);
      const now = new Date();
      const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
      const notAfter = new Date(now.getTime() + 3 * 365 * 24 * 60 * 60 * 1000);

      const serverCert = await x509.X509CertificateGenerator.create(
        {
          serialNumber: this.generateSerialNumber(),
          subject: 'CN=mqtt.abcpharmacy.store, O=ABC Pharmacy, C=VN',
          issuer: caCert.subjectName,
          notBefore,
          notAfter,
          signingAlgorithm,
          publicKey: serverKeys.publicKey,
          signingKey: caSigningKey,
          extensions: [
            new x509.BasicConstraintsExtension(false, undefined, true),
            new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
            new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
            new x509.SubjectAlternativeNameExtension([
              { type: 'dns', value: 'mqtt.abcpharmacy.store' },
              { type: 'dns', value: 'mosquitto' },
              { type: 'dns', value: 'localhost' },
              { type: 'ip', value: '127.0.0.1' },
            ]),
            await x509.SubjectKeyIdentifierExtension.create(serverKeys.publicKey, false, webcrypto),
            await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey, false, webcrypto),
          ],
        },
        webcrypto,
      );

      const serverKeyPem = await this.exportPrivateKeyPem(serverKeys.privateKey);
      // 0644 trên volume dùng chung để tiến trình mosquitto (uid 1883) đọc được khi mount :ro
      this.writeFileAtomic(serverKeyPath, serverKeyPem, 0o644);
      this.writeFileAtomic(serverCertPath, serverCert.toString('pem') + '\n', 0o644);
      this.logger.log(`[IoT-PKI] Da khoi tao Mosquitto Server Cert tai ${serverCertPath}`);
    }

    // 3. Bootstrap API Gateway Client Certificate (CN=api-gateway)
    const gwCertPath = this.getGatewayCertPath();
    const gwKeyPath = this.getGatewayKeyPath();
    if (!fs.existsSync(gwCertPath) || !fs.existsSync(gwKeyPath)) {
      const gwKeys = await webcrypto.subtle.generateKey(ECDSA_P256_GEN_ALG, true, [
        'sign',
        'verify',
      ]);
      const now = new Date();
      const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
      const notAfter = new Date(now.getTime() + 3 * 365 * 24 * 60 * 60 * 1000);

      const gwCert = await x509.X509CertificateGenerator.create(
        {
          serialNumber: this.generateSerialNumber(),
          subject: 'CN=api-gateway, O=ABC Pharmacy, C=VN',
          issuer: caCert.subjectName,
          notBefore,
          notAfter,
          signingAlgorithm,
          publicKey: gwKeys.publicKey,
          signingKey: caSigningKey,
          extensions: [
            new x509.BasicConstraintsExtension(false, undefined, true),
            new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
            new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth]),
            await x509.SubjectKeyIdentifierExtension.create(gwKeys.publicKey, false, webcrypto),
            await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey, false, webcrypto),
          ],
        },
        webcrypto,
      );

      const gwKeyPem = await this.exportPrivateKeyPem(gwKeys.privateKey);
      this.writeFileAtomic(gwKeyPath, gwKeyPem, 0o600);
      this.writeFileAtomic(gwCertPath, gwCert.toString('pem') + '\n', 0o644);
      this.logger.log(`[IoT-PKI] Da khoi tao Gateway mTLS Client Cert (CN=api-gateway)`);
    }

    // 4. Bootstrap RFC 5280 CRL rỗng nếu chưa có
    if (!fs.existsSync(this.getCrlPath())) {
      await this.writeCrlFile(caCert, caSigningKey, signingAlgorithm, []);
      this.logger.log(`[IoT-PKI] Da khoi tao RFC 5280 CRL tai ${this.getCrlPath()}`);
    }

    this.initialized = true;
  }

  public getCaCertPem(): string {
    return fs.readFileSync(this.getCaCertPath(), 'utf8');
  }

  public getGatewayCredentials(): { ca: Buffer; cert: Buffer; key: Buffer } {
    return {
      ca: fs.readFileSync(this.getCaCertPath()),
      cert: fs.readFileSync(this.getGatewayCertPath()),
      key: fs.readFileSync(this.getGatewayKeyPath()),
    };
  }

  /**
   * Kiểm tra mật mã học PKCS#10 CSR PEM từ thiết bị ESP32-S3:
   * 1. Xác thực chữ ký số của CSR (Proof-of-Possession Private Key)
   * 2. Bắt buộc khóa công khai là ECDSA P-256 hoặc RSA >= 2048-bit
   * 3. Trích xuất SubjectPublicKeyInfo DER và tính Fingerprint XXXX-XXXX-XXXX-XXXX
   */
  public async verifyAndParseCsr(
    csrPem: string,
    expectedDeviceId?: string,
  ): Promise<VerifiedCsrInfo> {
    if (!csrPem || typeof csrPem !== 'string' || !csrPem.includes('CERTIFICATE REQUEST')) {
      throw new BadRequestException('CSR PEM không đúng định dạng PKCS#10');
    }

    let csr: x509.Pkcs10CertificateRequest;
    try {
      csr = new x509.Pkcs10CertificateRequest(csrPem.trim());
    } catch {
      throw new BadRequestException('Không thể giải mã cấu trúc ASN.1 của CSR PEM');
    }

    const isValidSig = await csr.verify(webcrypto).catch(() => false);
    if (!isValidSig) {
      throw new BadRequestException('Chữ ký mật mã học của CSR không hợp lệ');
    }

    const alg: any = csr.publicKey.algorithm || {};
    const algName = String(alg.name || '').toUpperCase();
    let keyAlgorithm = algName;

    if (algName === 'ECDSA' || algName === 'EC') {
      const curve = String(alg.namedCurve || '').toUpperCase();
      if (curve !== 'P-256' && curve !== 'PRIME256V1' && curve !== 'SECP256R1') {
        throw new BadRequestException(
          `Đường cong ECDSA không được hỗ trợ (${curve || 'unknown'}). Yêu cầu bắt buộc P-256 (secp256r1)`,
        );
      }
      keyAlgorithm = 'ECDSA-P256';
    } else if (algName.startsWith('RSA')) {
      const modulusLength = Number(alg.modulusLength || 0);
      if (modulusLength < 2048) {
        throw new BadRequestException(
          `Độ dài khóa RSA quá yếu (${modulusLength}-bit). Yêu cầu tối thiểu 2048-bit`,
        );
      }
      keyAlgorithm = `RSA-${modulusLength}`;
    } else {
      throw new BadRequestException(
        `Thuật toán khóa công khai không được phép (${algName || 'unknown'}). Chỉ chấp nhận ECDSA P-256 hoặc RSA >= 2048-bit`,
      );
    }

    const cnValues = csr.subjectName.getField('2.5.4.3');
    const subjectCn = cnValues.length > 0 ? String(cnValues[0]).trim() : null;
    if (expectedDeviceId && subjectCn && subjectCn !== expectedDeviceId) {
      throw new BadRequestException(
        `Common Name trong CSR (${subjectCn}) không khớp với deviceId (${expectedDeviceId})`,
      );
    }

    const publicKeyDer = Buffer.from(csr.publicKey.rawData);
    const publicKeyPem = csr.publicKey.toString('pem') + '\n';
    const fingerprint = this.computeSpkiFingerprint(publicKeyDer);

    return {
      publicKeyPem,
      publicKeyDer,
      fingerprint,
      keyAlgorithm,
      subjectCn,
    };
  }

  /**
   * Ký chứng chỉ X.509v3 Client Certificate cho thiết bị ESP32-S3 (CN=deviceId, clientAuth, 180 ngày)
   */
  public async signDeviceCertificate(
    deviceId: string,
    csrPem: string,
    validityDays = 180,
  ): Promise<SignedDeviceCertResult> {
    await this.ensurePkiBootstrapped();

    const verified = await this.verifyAndParseCsr(csrPem, deviceId);
    const csr = new x509.Pkcs10CertificateRequest(csrPem.trim());

    const caCertPem = fs.readFileSync(this.getCaCertPath(), 'utf8');
    const caKeyPem = fs.readFileSync(this.getCaKeyPath(), 'utf8');
    const caCert = new x509.X509Certificate(caCertPem);
    const { cryptoKey: caSigningKey, signingAlgorithm } = await this.loadSigningKeyFromPem(caKeyPem);

    const now = new Date();
    const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
    const expiresAt = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);
    const serialNumber = this.generateSerialNumber();

    const cert = await x509.X509CertificateGenerator.create(
      {
        serialNumber,
        subject: `CN=${deviceId}, O=ABC Pharmacy IoT, C=VN`,
        issuer: caCert.subjectName,
        notBefore,
        notAfter: expiresAt,
        signingAlgorithm,
        publicKey: csr.publicKey,
        signingKey: caSigningKey,
        extensions: [
          new x509.BasicConstraintsExtension(false, undefined, true),
          new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
          new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth]),
          await x509.SubjectKeyIdentifierExtension.create(csr.publicKey, false, webcrypto),
          await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey, false, webcrypto),
        ],
      },
      webcrypto,
    );

    return {
      certPem: cert.toString('pem') + '\n',
      serialNumber: cert.serialNumber.toUpperCase(),
      fingerprint: verified.fingerprint,
      publicKeyPem: verified.publicKeyPem,
      expiresAt,
    };
  }

  /**
   * Đọc danh sách serial đã thu hồi đang có trong crl.pem để không bao giờ đánh mất serial của thiết bị đã bị xóa khỏi DB
   */
  public readExistingCrlSerials(): Map<string, Date> {
    const map = new Map<string, Date>();
    const crlPath = this.getCrlPath();
    if (!fs.existsSync(crlPath)) return map;

    try {
      const raw = fs.readFileSync(crlPath, 'utf8');
      const crl = new x509.X509Crl(raw);
      for (const entry of crl.entries) {
        const norm = entry.serialNumber.replace(/^0+/, '').toUpperCase() || entry.serialNumber.toUpperCase();
        map.set(norm, entry.revocationDate);
      }
    } catch (err: any) {
      this.logger.warn(`[IoT-PKI] Khong doc duoc crl.pem hien tai (se tao moi): ${err?.message}`);
    }
    return map;
  }

  /**
   * Tái tạo & ghi nguyên tử (atomic rename) RFC 5280 crl.pem khi thu hồi chứng chỉ
   */
  public async rebuildCrl(
    revokedItems: Array<string | RevokedCertInput>,
    options: { mergeExisting?: boolean } = { mergeExisting: true },
  ): Promise<string> {
    await this.ensurePkiBootstrapped();

    const caCertPem = fs.readFileSync(this.getCaCertPath(), 'utf8');
    const caKeyPem = fs.readFileSync(this.getCaKeyPath(), 'utf8');
    const caCert = new x509.X509Certificate(caCertPem);
    const { cryptoKey: caSigningKey, signingAlgorithm } = await this.loadSigningKeyFromPem(caKeyPem);

    const merged =
      options.mergeExisting !== false ? this.readExistingCrlSerials() : new Map<string, Date>();

    const now = new Date();
    for (const item of revokedItems || []) {
      const serialRaw = typeof item === 'string' ? item : item?.serialNumber;
      if (!serialRaw) continue;
      const cleaned = serialRaw.trim().replace(/^0x/i, '').replace(/:/g, '').toUpperCase();
      if (!/^[0-9A-F]+$/.test(cleaned)) continue;
      const key = cleaned.replace(/^0+/, '') || cleaned;
      if (!merged.has(key)) {
        const revDate = typeof item === 'string' ? now : item.revokedAt || now;
        merged.set(key, revDate);
      }
    }

    const entries: x509.X509CrlEntryParams[] = Array.from(merged.entries()).map(
      ([serialNumber, revocationDate]) => ({
        serialNumber: serialNumber.length % 2 === 1 ? `0${serialNumber}` : serialNumber,
        revocationDate,
        reason: x509.X509CrlReason.cessationOfOperation,
      }),
    );

    return this.writeCrlFile(caCert, caSigningKey, signingAlgorithm, entries);
  }

  private async writeCrlFile(
    caCert: x509.X509Certificate,
    caSigningKey: CryptoKey,
    signingAlgorithm: Algorithm | EcdsaParams,
    entries: x509.X509CrlEntryParams[],
  ): Promise<string> {
    const now = new Date();
    const nextUpdate = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);

    const crl = await x509.X509CrlGenerator.create(
      {
        issuer: caCert.subjectName,
        thisUpdate: now,
        nextUpdate,
        signingAlgorithm,
        signingKey: caSigningKey,
        entries,
      },
      webcrypto,
    );

    const crlPem = crl.toString('pem') + '\n';
    this.writeFileAtomic(this.getCrlPath(), crlPem, 0o644);
    return crlPem;
  }
}
