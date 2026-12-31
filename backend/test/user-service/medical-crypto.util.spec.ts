import * as crypto from 'crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import {
  MEDICAL_ENCRYPTION_VERSION,
  computeClinicalProfileHash,
  decryptClinicalSnapshot,
  decryptMedicalArray,
  decryptMedicalString,
  encryptClinicalSnapshot,
  encryptMedicalArray,
  encryptMedicalString,
  isEncryptedMedicalValue,
  verifyClinicalProfileHash,
} from '../../apps/user-service/src/utils/medical-crypto.util';

describe('MedicalCryptoUtil (AES-256-GCM + HMAC-SHA256)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.MEDICAL_DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.MEDICAL_DATA_HMAC_KEY = crypto.randomBytes(32).toString('hex');
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // =========================================================================
  // [Normal Values] - Luồng mã hóa/giải mã 2 chiều và xác thực toàn vẹn chuẩn
  // =========================================================================
  describe('[Normal Values]', () => {
    it('mã hóa và giải mã 2 chiều chính xác chuỗi tiếng Việt có dấu', () => {
      const plain = 'Tiền sử sốc phản vệ nhẹ với Penicillin, theo dõi tại bệnh viện';
      const encrypted = encryptMedicalString(plain);

      expect(encrypted).toBeTruthy();
      expect(isEncryptedMedicalValue(encrypted)).toBe(true);
      expect(encrypted).not.toContain('Penicillin');
      expect(decryptMedicalString(encrypted)).toBe(plain);
    });

    it('mã hóa mảng y khoa thành 1 ciphertext duy nhất (ẩn cả số lượng phần tử)', () => {
      const items = ['Penicillin', 'Augmentin', 'NSAID'];
      const encrypted = encryptMedicalArray(items);

      expect(encrypted).toHaveLength(1);
      expect(isEncryptedMedicalValue(encrypted[0])).toBe(true);
      expect(encrypted[0]).not.toContain('Penicillin');
      expect(decryptMedicalArray(encrypted)).toEqual(items);
    });

    it('mã hóa và giải mã snapshot lịch sử previous/next chính xác', () => {
      const snapshot = {
        allergies: ['Penicillin'],
        bloodType: 'O+',
        medicalNotes: 'Khách khai bổ sung tại quầy',
      };
      const encrypted = encryptClinicalSnapshot(snapshot);

      expect(isEncryptedMedicalValue(encrypted.allergies[0])).toBe(true);
      expect(isEncryptedMedicalValue(encrypted.bloodType)).toBe(true);
      expect(isEncryptedMedicalValue(encrypted.medicalNotes)).toBe(true);
      expect(decryptClinicalSnapshot(encrypted)).toEqual(snapshot);
    });

    it('computeClinicalProfileHash và verifyClinicalProfileHash trả true khi dữ liệu nguyên vẹn', () => {
      const profile = {
        allergies: ['Penicillin'],
        allergicMedicines: ['Augmentin'],
        allergicIngredients: ['Amoxicillin'],
        chronicConditions: ['Viêm loét dạ dày'],
        bloodType: 'A+',
        medicalNotes: 'Cần lưu ý liều',
      };
      const hash = computeClinicalProfileHash('user-123', profile);

      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(MEDICAL_ENCRYPTION_VERSION).toBe('aes-256-gcm:v1');
      expect(verifyClinicalProfileHash('user-123', profile, hash)).toBe(true);
    });
  });

  // =========================================================================
  // [Boundary Values] - Rỗng, null, chuỗi dài, idempotency, dữ liệu cũ
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('xử lý an toàn null, undefined, chuỗi rỗng và mảng rỗng', () => {
      expect(encryptMedicalString(null)).toBeNull();
      expect(encryptMedicalString(undefined)).toBeNull();
      expect(encryptMedicalString('')).toBe('');
      expect(decryptMedicalString(null)).toBeNull();
      expect(decryptMedicalString('')).toBe('');
      expect(encryptMedicalArray([])).toEqual([]);
      expect(decryptMedicalArray([])).toEqual([]);
    });

    it('mã hóa 2 lần liên tiếp cùng chuỗi tạo ciphertext khác nhau (IV ngẫu nhiên)', () => {
      const plain = 'Dị ứng Aspirin';
      const c1 = encryptMedicalString(plain);
      const c2 = encryptMedicalString(plain);

      expect(c1).not.toBe(c2);
      expect(decryptMedicalString(c1)).toBe(plain);
      expect(decryptMedicalString(c2)).toBe(plain);
    });

    it('idempotent: không mã hóa chồng 2 lớp khi chuỗi đã có prefix enc:v1:', () => {
      const encrypted = encryptMedicalString('Bệnh nền tăng huyết áp');
      expect(encryptMedicalString(encrypted)).toBe(encrypted);
    });

    it('tương thích ngược với dữ liệu plaintext cũ chưa mã hóa / chưa có hash', () => {
      expect(decryptMedicalString('Ghi chú cũ plaintext')).toBe('Ghi chú cũ plaintext');
      expect(decryptMedicalArray(['Penicillin', 'Sulfonamide'])).toEqual([
        'Penicillin',
        'Sulfonamide',
      ]);
      expect(verifyClinicalProfileHash('user-123', { allergies: ['Penicillin'] }, null)).toBeNull();
    });

    it('xử lý tốt chuỗi medicalNotes dài 5.000 ký tự Unicode', () => {
      const longText = 'Ghi chú y khoa 🏥 '.repeat(300).slice(0, 5000);
      const encrypted = encryptMedicalString(longText);
      expect(decryptMedicalString(encrypted)).toBe(longText);
    });
  });

  // =========================================================================
  // [Abnormal Values] - Tấn công giả mạo ciphertext, tráo user, thiếu env prod
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('ném lỗi khi ciphertext hoặc authTag bị chỉnh sửa trái phép', () => {
      const encrypted = encryptMedicalString('Dị ứng Ibuprofen')!;
      const parts = encrypted.split(':');
      const tamperedCipher = Buffer.from(parts[4], 'base64');
      tamperedCipher[0] ^= 0xff;
      parts[4] = tamperedCipher.toString('base64');

      expect(() => decryptMedicalString(parts.join(':'))).toThrow(/MEDICAL_DATA_DECRYPTION_FAILED/);
    });

    it('phát hiện giả mạo khi tráo hồ sơ giữa 2 user khác nhau hoặc sửa dữ liệu ngoài DB', () => {
      const profile = { allergies: ['Penicillin'], bloodType: 'B+' };
      const hashUserA = computeClinicalProfileHash('user-A', profile);

      // Tráo sang user-B
      expect(verifyClinicalProfileHash('user-B', profile, hashUserA)).toBe(false);
      // Sửa dữ liệu
      expect(
        verifyClinicalProfileHash('user-A', { allergies: [], bloodType: 'B+' }, hashUserA),
      ).toBe(false);
    });

    it('fail-closed trả ServiceUnavailableException khi thiếu key ở môi trường production', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.MEDICAL_DATA_ENCRYPTION_KEY;
      delete process.env.MEDICAL_DATA_HMAC_KEY;

      expect(() => encryptMedicalString('Penicillin')).toThrow(ServiceUnavailableException);
      expect(() => computeClinicalProfileHash('u1', { allergies: ['Penicillin'] })).toThrow(
        ServiceUnavailableException,
      );
    });

    it('ném lỗi khi định dạng ciphertext không đủ 5 phần hoặc sai khóa giải mã', () => {
      expect(() => decryptMedicalString('enc:v1:invalid')).toThrow(
        /MEDICAL_DATA_DECRYPTION_FAILED/,
      );

      const encrypted = encryptMedicalString('Bí mật y khoa');
      process.env.MEDICAL_DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
      expect(() => decryptMedicalString(encrypted)).toThrow(/MEDICAL_DATA_DECRYPTION_FAILED/);
    });
  });
});
