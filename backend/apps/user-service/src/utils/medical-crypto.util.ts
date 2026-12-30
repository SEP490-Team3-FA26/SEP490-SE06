/**
 * medical-crypto.util.ts
 * Tiện ích mã hóa 2 chiều (AES-256-GCM) và kiểm tra tính toàn vẹn (HMAC-SHA256)
 * cho hồ sơ y khoa nhạy cảm trong MongoDB (tuân thủ nguyên tắc Fail-Closed ở Production).
 */
import * as crypto from 'crypto';
import { ServiceUnavailableException } from '@nestjs/common';

export const MEDICAL_ENCRYPTION_VERSION = 'aes-256-gcm:v1';
const ENCRYPTED_PREFIX = 'enc:v1:';
const IV_LENGTH_BYTES = 12;

export interface ClinicalProfilePayload {
  allergies?: string[];
  allergicMedicines?: string[];
  allergicIngredients?: string[];
  chronicConditions?: string[];
  bloodType?: string | null;
  medicalNotes?: string | null;
}

/**
 * Chuyển đổi khóa từ env (hex 64 ký tự hoặc base64 của 32 bytes) thành Buffer 32 bytes.
 */
function parseKey32Bytes(rawKey: string, envName: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  throw new ServiceUnavailableException(
    `Biến môi trường ${envName} không hợp lệ (cần đúng 32 bytes dạng hex 64 ký tự hoặc base64).`,
  );
}

/**
 * Lấy khóa mã hóa AES-256-GCM (bắt buộc fail-closed ở mọi môi trường nếu thiếu key).
 */
function getEncryptionKey(): Buffer {
  const raw = process.env.MEDICAL_DATA_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new ServiceUnavailableException(
      'Thiếu biến môi trường MEDICAL_DATA_ENCRYPTION_KEY để bảo mật hồ sơ y khoa.',
    );
  }
  return parseKey32Bytes(raw, 'MEDICAL_DATA_ENCRYPTION_KEY');
}

/**
 * Lấy khóa HMAC-SHA256 riêng biệt dùng kiểm tra tính toàn vẹn hồ sơ y khoa (bắt buộc fail-closed).
 */
function getHmacKey(): Buffer {
  const raw = process.env.MEDICAL_DATA_HMAC_KEY?.trim();
  if (!raw) {
    throw new ServiceUnavailableException(
      'Thiếu biến môi trường MEDICAL_DATA_HMAC_KEY để kiểm tra toàn vẹn hồ sơ y khoa.',
    );
  }
  return parseKey32Bytes(raw, 'MEDICAL_DATA_HMAC_KEY');
}

/**
 * Kiểm tra xem giá trị chuỗi đã được mã hóa theo định dạng enc:v1: hay chưa.
 */
export function isEncryptedMedicalValue(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

/**
 * Mã hóa 2 chiều 1 chuỗi nhạy cảm bằng AES-256-GCM kèm IV ngẫu nhiên 12 bytes.
 * Idempotent: không mã hóa chồng 2 lần nếu chuỗi đã có tiền tố enc:v1:.
 */
export function encryptMedicalString(plain: string | null | undefined): string | null {
  if (plain === null || plain === undefined) return null;
  if (plain === '') return '';
  if (isEncryptedMedicalValue(plain)) return plain;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Giải mã chuỗi đã mã hóa bằng AES-256-GCM.
 * Tương thích ngược: dữ liệu cũ không có tiền tố enc:v1: được giữ nguyên.
 */
export function decryptMedicalString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value === '' || !isEncryptedMedicalValue(value)) return value;

  const parts = value.split(':');
  // Định dạng hợp lệ: ['enc', 'v1', ivB64, authTagB64, cipherB64]
  if (parts.length !== 5) {
    throw new Error('MEDICAL_DATA_DECRYPTION_FAILED: Định dạng ciphertext không hợp lệ');
  }

  const [, , ivB64, authTagB64, cipherB64] = parts;
  const key = getEncryptionKey();
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  try {
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new Error('MEDICAL_DATA_DECRYPTION_FAILED: Không thể giải mã hoặc authTag bị thay đổi');
  }
}

/**
 * Mã hóa mảng chuỗi thành 1 chuỗi JSON mã hóa duy nhất [enc:v1:...] để giấu cả số lượng phần tử.
 */
export function encryptMedicalArray(items: string[] | null | undefined): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (items.length === 1 && isEncryptedMedicalValue(items[0])) {
    return items;
  }
  const encrypted = encryptMedicalString(JSON.stringify(items));
  return encrypted ? [encrypted] : [];
}

/**
 * Giải mã mảng chuỗi đã mã hóa; nếu là mảng plaintext cũ thì trả về nguyên vẹn.
 */
export function decryptMedicalArray(items: string[] | null | undefined): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (items.length === 1 && isEncryptedMedicalValue(items[0])) {
    const jsonText = decryptMedicalString(items[0]);
    if (!jsonText) return [];
    const parsed = JSON.parse(jsonText);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  }
  return items.map((v) => String(v));
}

/**
 * Mã hóa các trường y khoa trong bản ghi lịch sử previous/next.
 */
export function encryptClinicalSnapshot(
  snapshot: Record<string, any> | null | undefined,
): Record<string, any> {
  if (!snapshot || typeof snapshot !== 'object') return {};
  const result: Record<string, any> = { ...snapshot };
  for (const field of ['allergies', 'allergicMedicines', 'allergicIngredients', 'chronicConditions']) {
    if (Array.isArray(snapshot[field])) {
      result[field] = encryptMedicalArray(snapshot[field]);
    }
  }
  for (const field of ['bloodType', 'medicalNotes']) {
    if (snapshot[field] !== undefined && snapshot[field] !== null) {
      result[field] = encryptMedicalString(String(snapshot[field]));
    }
  }
  return result;
}

/**
 * Giải mã các trường y khoa trong bản ghi lịch sử previous/next.
 */
export function decryptClinicalSnapshot(
  snapshot: Record<string, any> | null | undefined,
): Record<string, any> {
  if (!snapshot || typeof snapshot !== 'object') return {};
  const result: Record<string, any> = { ...snapshot };
  for (const field of ['allergies', 'allergicMedicines', 'allergicIngredients', 'chronicConditions']) {
    if (Array.isArray(snapshot[field])) {
      result[field] = decryptMedicalArray(snapshot[field]);
    }
  }
  for (const field of ['bloodType', 'medicalNotes']) {
    if (typeof snapshot[field] === 'string') {
      result[field] = decryptMedicalString(snapshot[field]);
    }
  }
  return result;
}

/**
 * Tạo chuỗi JSON chuẩn hóa (canonical) cho hồ sơ y khoa có gắn userId chống tráo đổi giữa 2 tài khoản.
 */
function buildCanonicalClinicalString(userId: string, profile: ClinicalProfilePayload): string {
  const normalized = {
    userId: String(userId || '').trim(),
    allergies: Array.isArray(profile.allergies) ? profile.allergies.map(String) : [],
    allergicMedicines: Array.isArray(profile.allergicMedicines)
      ? profile.allergicMedicines.map(String)
      : [],
    allergicIngredients: Array.isArray(profile.allergicIngredients)
      ? profile.allergicIngredients.map(String)
      : [],
    chronicConditions: Array.isArray(profile.chronicConditions)
      ? profile.chronicConditions.map(String)
      : [],
    bloodType: profile.bloodType ?? null,
    medicalNotes: profile.medicalNotes ?? null,
  };
  return JSON.stringify(normalized);
}

/**
 * Tính mã băm toàn vẹn HMAC-SHA256 cho hồ sơ y khoa.
 */
export function computeClinicalProfileHash(userId: string, profile: ClinicalProfilePayload): string {
  const hmacKey = getHmacKey();
  const canonical = buildCanonicalClinicalString(userId, profile);
  return crypto.createHmac('sha256', hmacKey).update(canonical, 'utf8').digest('hex');
}

/**
 * Đối soát mã băm toàn vẹn theo hằng thời gian (chống timing attack).
 * Trả null nếu bản ghi legacy chưa từng được gắn hash.
 */
export function verifyClinicalProfileHash(
  userId: string,
  profile: ClinicalProfilePayload,
  storedHash: string | null | undefined,
): boolean | null {
  if (!storedHash || typeof storedHash !== 'string') return null;
  const expected = computeClinicalProfileHash(userId, profile);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(storedHash, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
