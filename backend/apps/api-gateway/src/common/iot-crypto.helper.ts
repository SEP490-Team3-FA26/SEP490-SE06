import * as crypto from 'crypto';

// Chiều dài IV và AuthTag cho thuật toán mã hóa đối xứng AES-256-GCM
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const HKDF_SALT = Buffer.from('abcpharmacy-wdp301-iot-hkdf-salt-v1', 'utf8');
const HKDF_INFO = Buffer.from('wdp301-iot-device-secret-aes256gcm-v1', 'utf8');

// Khóa tạm riêng cho môi trường dev/test khi chưa cấu hình IOT_MASTER_KEY (tuyệt đối không dùng ở production)
const DEV_EPHEMERAL_MASTER_KEY = crypto.randomBytes(32).toString('hex');

export type IotAuthDomain = 'WS' | 'POST';

// Dẫn xuất khóa AES-256 bằng HKDF-SHA256 độc lập hoàn toàn với JWT_SECRET (Fail-Closed ở Production)
function getMasterEncryptionKey(): Buffer {
  const configured = process.env.IOT_MASTER_KEY?.trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    if (!configured || configured.length < 32) {
      throw new Error(
        'IOT_MASTER_KEY phải được cấu hình riêng biệt với tối thiểu 32 ký tự trong môi trường production',
      );
    }
    return Buffer.from(
      crypto.hkdfSync('sha256', Buffer.from(configured, 'utf8'), HKDF_SALT, HKDF_INFO, 32),
    );
  }

  const devMaterial = configured && configured.length >= 16 ? configured : DEV_EPHEMERAL_MASTER_KEY;
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(devMaterial, 'utf8'), HKDF_SALT, HKDF_INFO, 32),
  );
}

// Sinh Device Secret ngẫu nhiên 256-bit (64 ký tự hex) cho từng trạm ESP32-S3
export function generateDeviceSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

// Tạo chuỗi tiền tố hiển thị an toàn trên UI Admin IT (ví dụ: a1b2c3d4••••••••)
export function buildSecretPrefix(plainSecret: string): string {
  if (!plainSecret || plainSecret.length < 8) return '••••••••';
  return `${plainSecret.slice(0, 8)}••••••••`;
}

// Mã hóa Device Secret bằng AES-256-GCM trước khi lưu xuống MongoDB
export function encryptDeviceSecret(plainSecret: string): string {
  const key = getMasterEncryptionKey();
  const iv = crypto.randomBytes(AES_GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

// Giải mã Device Secret từ chuỗi lưu trong MongoDB để xác thực HMAC-SHA256
export function decryptDeviceSecret(payload?: string | null): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 3) return null;

  try {
    const iv = Buffer.from(parts[0], 'base64');
    const authTag = Buffer.from(parts[1], 'base64');
    const ciphertext = Buffer.from(parts[2], 'base64');
    if (iv.length !== AES_GCM_IV_BYTES || authTag.length !== AES_GCM_TAG_BYTES) {
      return null;
    }

    const key = getMasterEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

// Băm SHA-256 cho nội dung rawBody (chuỗi rỗng với WebSocket Upgrade handshake)
export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

// Tính chữ ký HMAC-SHA256 có Domain Separator ('WS' hoặc 'POST') chống Cross-Protocol Replay
export function computeIotHmacSignature(
  secret: string,
  deviceId: string,
  timestamp: string,
  nonce: string,
  bodyHash: string = '',
  domain: IotAuthDomain = 'WS',
): string {
  const canonical = `${domain}.${deviceId}.${timestamp}.${nonce}.${bodyHash}`;
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

// So sánh chữ ký HMAC theo hằng thời gian (timing-safe) chống tấn công Timing Attack
export function verifyIotHmacSignature(
  secret: string,
  deviceId: string,
  timestamp: string,
  nonce: string,
  providedSignature: string,
  bodyHash: string = '',
  domain: IotAuthDomain = 'WS',
): boolean {
  if (!secret || !providedSignature) return false;
  const normalizedProvided = String(providedSignature).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedProvided)) return false;

  const expected = computeIotHmacSignature(secret, deviceId, timestamp, nonce, bodyHash, domain);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(normalizedProvided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
