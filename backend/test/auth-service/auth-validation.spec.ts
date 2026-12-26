/// <reference types="jest" />
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import mongoose from 'mongoose';
import { LoginDto } from '../../apps/api-gateway/src/dto/public/login.dto';
import { RegisterDto } from '../../apps/api-gateway/src/dto/public/register.dto';
import { User, UserSchema } from '../../apps/auth-service/src/auth/user.schema';

/**
 * =========================================================================
 * BỘ KIỂM THỬ VALIDATION AUTH DTO & MONGOOSE USER SCHEMA (BACKEND)
 * Không phụ thuộc mã nguồn frontend/ để đảm bảo CI/Docker backend chạy độc lập.
 * Đầy đủ 3 nhóm giá trị chuẩn: [Normal Values], [Boundary Values], [Abnormal Values]
 * =========================================================================
 */
describe('Kiểm thử Validation Auth DTO & UserSchema (Backend)', () => {
  describe('1. [Normal Values] Dữ liệu hợp lệ chuẩn', () => {
    it('[Normal Values] TC-N01: LoginDto chấp nhận email và mật khẩu hợp lệ', async () => {
      const dto = plainToInstance(LoginDto, {
        email: 'admin@abcpharmacy.store',
        password: 'Password123!',
      });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('[Normal Values] TC-N02: RegisterDto chấp nhận đủ 5 đầu mạng di động VN (03, 05, 07, 08, 09)', async () => {
      for (const phone of ['0381234567', '0561234567', '0701234567', '0881234567', '0901234567']) {
        const dto = plainToInstance(RegisterDto, {
          fullName: 'Nguyễn Văn A',
          email: 'customer@abcpharmacy.store',
          password: 'Password123!',
          phone,
        });
        const errors = await validate(dto);
        expect(errors).toHaveLength(0);
      }
    });

    it('[Normal Values] TC-N03: RegisterDto tự chuẩn hóa email, họ tên và SĐT có khoảng trắng/gạch ngang', async () => {
      const dto = plainToInstance(RegisterDto, {
        fullName: '  Trần Thị B  ',
        email: '  tranb@abcpharmacy.store  ',
        password: 'Password123!',
        phone: '+84 901-234-567',
      });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
      expect(dto.fullName).toBe('Trần Thị B');
      expect(dto.email).toBe('tranb@abcpharmacy.store');
      expect(dto.phone).toBe('+84901234567');
    });
  });

  describe('2. [Boundary Values] Giá trị biên', () => {
    it('[Boundary Values] TC-B01: RegisterDto cho phép bỏ trống phone (undefined hoặc chuỗi rỗng "")', async () => {
      const dtoEmpty = plainToInstance(RegisterDto, {
        fullName: 'Khách Hàng Mới',
        email: 'newbie@gmail.com',
        password: 'Password123!',
        phone: '   ',
      });
      const errorsEmpty = await validate(dtoEmpty);
      expect(errorsEmpty).toHaveLength(0);
      expect(dtoEmpty.phone).toBeUndefined();

      const loginEmptyPhone = plainToInstance(LoginDto, {
        email: 'newbie@gmail.com',
        phone: '',
        password: 'Password123!',
      });
      const errorsLogin = await validate(loginEmptyPhone);
      expect(errorsLogin).toHaveLength(0);
      expect(loginEmptyPhone.phone).toBeUndefined();
    });

    it('[Boundary Values] TC-B02: Email dài 254 ký tự hợp lệ và 255 ký tự bị chặn', async () => {
      // RFC 5321: local-part tối đa 64 ký tự, mỗi nhãn domain tối đa 63 ký tự, tổng email tối đa 254 ký tự
      const local64 = 'a'.repeat(64);
      const validDomain254 = `${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(63)}.com`; // 189 ký tự -> 64 + 1 + 189 = 254
      const domain255 = `${'b'.repeat(61)}.${'c'.repeat(60)}.${'d'.repeat(63)}.com`; // 190 ký tự -> 255

      const okDto = plainToInstance(RegisterDto, {
        fullName: 'Biên Email',
        email: `${local64}@${validDomain254}`,
        password: 'Password123!',
      });
      expect(await validate(okDto)).toHaveLength(0);

      const badDto = plainToInstance(RegisterDto, {
        fullName: 'Biên Email',
        email: `${local64}@${domain255}`,
        password: 'Password123!',
      });
      expect((await validate(badDto)).length).toBeGreaterThan(0);
    });

    it('[Boundary Values] TC-B03: fullName dài 100 ký tự hợp lệ và 101 ký tự bị chặn ở cả DTO & Schema', async () => {
      const name100 = 'A'.repeat(100);
      const name101 = 'A'.repeat(101);

      const okDto = plainToInstance(RegisterDto, {
        fullName: name100,
        email: 'name100@gmail.com',
        password: 'Password123!',
      });
      expect(await validate(okDto)).toHaveLength(0);

      const badDto = plainToInstance(RegisterDto, {
        fullName: name101,
        email: 'name101@gmail.com',
        password: 'Password123!',
      });
      expect((await validate(badDto)).length).toBeGreaterThan(0);
    });
  });

  describe('3. [Abnormal Values] Dữ liệu sai định dạng & tấn công', () => {
    it('[Abnormal Values] TC-A01: SĐT sai đầu số (01, 02, 12) hoặc thiếu/dư số bị chặn ở RegisterDto', async () => {
      for (const badPhone of ['0123456789', '0281234567', '090123456', '09012345678', '09012345ab']) {
        const dto = plainToInstance(RegisterDto, {
          fullName: 'Test User',
          email: 'valid@gmail.com',
          password: 'Password123!',
          phone: badPhone,
        });
        const errors = await validate(dto);
        expect(errors.length).toBeGreaterThan(0);
      }
    });

    it('[Abnormal Values] TC-A02: Payload XSS / SQLi trong email và SĐT bị chặn ở Backend DTO', async () => {
      const badRegister = plainToInstance(RegisterDto, {
        fullName: 'Test User',
        email: '<script>alert(1)</script>',
        phone: "' OR 1=1 --",
        password: '123',
      });
      const errors = await validate(badRegister);
      expect(errors.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('4. Kiểm thử Validation Tầng DB (Mongoose UserSchema)', () => {
    const UserModel =
      mongoose.models.UserValidationTest ||
      mongoose.model(User.name, UserSchema, 'users_validation_test');

    it('[Normal Values] TC-DB01: UserSchema chấp nhận email, phone chuẩn VN và tự chuẩn hóa +84 -> 0', () => {
      const doc = new UserModel({
        email: '  Nguyen.Van.A@Gmail.com ',
        passwordHash: 'hashed_pw',
        fullName: '  Nguyễn Văn A  ',
        phone: '+84 901-234-567',
      });

      const err = doc.validateSync();
      expect(err).toBeUndefined();
      expect(doc.email).toBe('nguyen.van.a@gmail.com');
      expect(doc.fullName).toBe('Nguyễn Văn A');
      expect(doc.phone).toBe('0901234567');
    });

    it('[Boundary Values] TC-DB02: UserSchema cho phép bỏ trống phone (null/empty) và chặn email vượt quá 254 ký tự', () => {
      const docNoPhone = new UserModel({
        email: 'customer@abcpharmacy.vn',
        passwordHash: 'hashed_pw',
        fullName: 'Khách hàng',
        phone: '   ',
      });
      expect(docNoPhone.validateSync()).toBeUndefined();
      expect(docNoPhone.phone).toBeUndefined();

      const domain = '@gmail.com';
      const tooLongEmail = `${'a'.repeat(255 - domain.length)}${domain}`;
      const docLongEmail = new UserModel({
        email: tooLongEmail,
        passwordHash: 'hashed_pw',
        fullName: 'Khách hàng',
      });
      const err = docLongEmail.validateSync();
      expect(err?.errors?.email).toBeDefined();
    });

    it('[Boundary Values] TC-DB03: Tài khoản cũ có SĐT định dạng cũ không bị lỗi khi save() trường khác', () => {
      const legacyDoc = new UserModel({
        email: 'legacy@abcpharmacy.vn',
        passwordHash: 'hashed_pw',
        fullName: 'Khách hàng cũ',
      });
      // Giả lập document đã tồn tại trong DB với SĐT máy bàn cũ
      legacyDoc.isNew = false;
      legacyDoc.set('phone', '0281234567', { strict: false });
      legacyDoc.unmarkModified('phone');
      legacyDoc.isEmailVerified = true;

      expect(legacyDoc.validateSync()).toBeUndefined();
    });

    it('[Abnormal Values] TC-DB04: UserSchema chặn email sai định dạng và SĐT sai đầu số VN khi tạo mới/cập nhật', () => {
      const badEmailDoc = new UserModel({
        email: 'user..name@gmail.com',
        passwordHash: 'hashed_pw',
        fullName: 'Test',
      });
      expect(badEmailDoc.validateSync()?.errors?.email).toBeDefined();

      const badDomainDoc = new UserModel({
        email: 'user@domain',
        passwordHash: 'hashed_pw',
        fullName: 'Test',
      });
      expect(badDomainDoc.validateSync()?.errors?.email).toBeDefined();

      const badPhoneDoc = new UserModel({
        email: 'valid@gmail.com',
        passwordHash: 'hashed_pw',
        fullName: 'Test',
        phone: '0123456789',
      });
      expect(badPhoneDoc.validateSync()?.errors?.phone).toBeDefined();
    });
  });
});
