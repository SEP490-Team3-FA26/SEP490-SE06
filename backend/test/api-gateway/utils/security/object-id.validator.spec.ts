import { BadRequestException } from '@nestjs/common';
import { assertValidObjectId } from '../../../../apps/api-gateway/src/utils/security/object-id.validator';

describe('assertValidObjectId', () => {
  // 1. Nhóm giá trị chuẩn
  describe('[Normal Values]', () => {
    it('chấp nhận ObjectId 24 ký tự hex chữ thường hợp lệ', () => {
      const id = '67a1b2c3d4e5f60718293a4b';
      expect(assertValidObjectId(id)).toBe(id);
    });

    it('chấp nhận ObjectId 24 ký tự hex chữ hoa hợp lệ', () => {
      const id = '67A1B2C3D4E5F60718293A4B';
      expect(assertValidObjectId(id, 'Mã nhà cung cấp')).toBe(id);
    });
  });

  // 2. Nhóm giá trị biên
  describe('[Boundary Values]', () => {
    it('chấp nhận ObjectId toàn số 0 (giá trị nhỏ nhất)', () => {
      const id = '000000000000000000000000';
      expect(assertValidObjectId(id)).toBe(id);
    });

    it('chấp nhận ObjectId toàn chữ f (giá trị lớn nhất)', () => {
      const id = 'ffffffffffffffffffffffff';
      expect(assertValidObjectId(id)).toBe(id);
    });

    it('từ chối chuỗi 23 ký tự (thiếu 1 ký tự)', () => {
      expect(() => assertValidObjectId('67a1b2c3d4e5f60718293a4')).toThrow(BadRequestException);
    });

    it('từ chối chuỗi 25 ký tự (dư 1 ký tự)', () => {
      expect(() => assertValidObjectId('67a1b2c3d4e5f60718293a4b0')).toThrow(BadRequestException);
    });
  });

  // 3. Nhóm giá trị dị thường / tấn công
  describe('[Abnormal Values]', () => {
    it('từ chối chuỗi rỗng', () => {
      expect(() => assertValidObjectId('')).toThrow(BadRequestException);
    });

    it('từ chối ký tự ngoài hệ hex (g-z)', () => {
      expect(() => assertValidObjectId('67a1b2c3d4e5f60718293a4g')).toThrow(BadRequestException);
    });

    it('từ chối payload giả mạo NoSQL / ký tự đặc biệt', () => {
      expect(() => assertValidObjectId('{"$ne":null}')).toThrow(BadRequestException);
      expect(() => assertValidObjectId('abc')).toThrow(BadRequestException);
    });

    it('từ chối kiểu dữ liệu không phải string', () => {
      expect(() => assertValidObjectId(null as any)).toThrow(BadRequestException);
      expect(() => assertValidObjectId(undefined as any)).toThrow(BadRequestException);
    });
  });
});
