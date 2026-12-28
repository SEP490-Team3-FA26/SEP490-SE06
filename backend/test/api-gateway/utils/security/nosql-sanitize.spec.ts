import { Request, Response } from 'express';
import {
  escapeRegexInput,
  isDangerousMongoKey,
  MAX_SAFE_REGEX_LENGTH,
  nosqlSanitizeMiddleware,
  stripMongoOperators,
} from '../../../../apps/api-gateway/src/utils/security/nosql-sanitize';

describe('nosql-sanitize (MongoDB Operator & Regex/ReDoS Protection)', () => {
  describe('[Normal Values]', () => {
    it('giữ nguyên payload bình thường không chứa toán tử nguy hiểm', () => {
      const payload = {
        email: 'user@abcpharmacy.store',
        search: 'Paracetamol 500mg',
        tags: ['otc', 'ha-sot'],
        filter: { page: 1, limit: 20 },
      };

      expect(stripMongoOperators(payload)).toEqual(payload);
    });

    it('giữ nguyên chuỗi tìm kiếm thông thường khi escape regex', () => {
      expect(escapeRegexInput('Paracetamol 500mg')).toBe('Paracetamol 500mg');
    });

    it('middleware gọi next() và giữ nguyên dữ liệu hợp lệ', () => {
      const req = {
        body: { name: 'Panadol' },
        query: { search: 'panadol' },
        params: { id: '507f1f77bcf86cd799439011' },
      } as unknown as Request;
      const next = jest.fn();

      nosqlSanitizeMiddleware(req, {} as Response, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(req.body).toEqual({ name: 'Panadol' });
      expect(req.query).toEqual({ search: 'panadol' });
      expect(req.params).toEqual({ id: '507f1f77bcf86cd799439011' });
    });
  });

  describe('[Boundary Values]', () => {
    it('cắt ngắn chuỗi vượt quá MAX_SAFE_REGEX_LENGTH để chống ReDoS', () => {
      const longInput = 'a'.repeat(MAX_SAFE_REGEX_LENGTH + 50);
      expect(escapeRegexInput(longInput)).toHaveLength(MAX_SAFE_REGEX_LENGTH);
    });

    it('xử lý an toàn chuỗi rỗng, null và undefined', () => {
      expect(escapeRegexInput('')).toBe('');
      expect(escapeRegexInput(null)).toBe('');
      expect(escapeRegexInput(undefined)).toBe('');
      expect(stripMongoOperators(null)).toBeNull();
      expect(stripMongoOperators(undefined)).toBeUndefined();
    });

    it('dừng đệ quy an toàn khi object lồng quá sâu (> 15 cấp)', () => {
      let nested: Record<string, unknown> = { ok: true };
      for (let i = 0; i < 20; i += 1) {
        nested = { child: nested };
      }
      expect(() => stripMongoOperators(nested)).not.toThrow();
    });
  });

  describe('[Abnormal Values]', () => {
    it('loại bỏ toàn bộ MongoDB operators ($ne, $gt, $where, key có dấu chấm)', () => {
      const malicious = {
        email: { $ne: '' },
        password: { $gt: '' },
        $where: 'sleep(5000)',
        'profile.role': 'admin',
        nested: {
          ok: 'value',
          $or: [{ role: 'admin' }],
        },
        items: [{ name: 'A', $regex: '.*' }],
      };

      expect(stripMongoOperators(malicious)).toEqual({
        email: {},
        password: {},
        nested: { ok: 'value' },
        items: [{ name: 'A' }],
      });
    });

    it('nhận diện đúng key prototype pollution và MongoDB operator', () => {
      expect(isDangerousMongoKey('$ne')).toBe(true);
      expect(isDangerousMongoKey('a.b')).toBe(true);
      expect(isDangerousMongoKey('__proto__')).toBe(true);
      expect(isDangerousMongoKey('constructor')).toBe(true);
      expect(isDangerousMongoKey('prototype')).toBe(true);
      expect(isDangerousMongoKey('medicineName')).toBe(false);
    });

    it('escape đầy đủ các ký tự đặc biệt regex (chống Regex Injection / ReDoS)', () => {
      const raw = '(a+)+$^[.*]?\\test';
      expect(escapeRegexInput(raw)).toBe('\\(a\\+\\)\\+\\$\\^\\[\\.\\*\\]\\?\\\\test');
    });

    it('middleware lọc sạch operator độc hại trong body, query và params', () => {
      const req = {
        body: { user: { $ne: null }, name: 'safe' },
        query: { $where: '1==1', search: 'thuoc' },
        params: { 'id.extra': 'x', id: '123' },
      } as unknown as Request;
      const next = jest.fn();

      nosqlSanitizeMiddleware(req, {} as Response, next);

      expect(req.body).toEqual({ user: {}, name: 'safe' });
      expect(req.query).toEqual({ search: 'thuoc' });
      expect(req.params).toEqual({ id: '123' });
      expect(next).toHaveBeenCalledTimes(1);
    });
  });
});
