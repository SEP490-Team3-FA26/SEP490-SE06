import * as crypto from 'crypto';

/**
 * Tiện ích băm SHA-256 thuần cho hệ thống IoT.
 * LƯU Ý KIẾN TRÚC ZERO-TRUST:
 * Toàn bộ cơ chế khóa bí mật đối xứng (AES-256-GCM / HMAC-SHA256 / IOT_MASTER_KEY)
 * đã được loại bỏ hoàn toàn và thay thế bằng mật mã bất đối xứng PKI X.509v3 mTLS
 * trong `IotPkiService` (Private Key ECDSA P-256 sinh trên chip ESP32-S3, không bao giờ rời chip).
 */
export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}
