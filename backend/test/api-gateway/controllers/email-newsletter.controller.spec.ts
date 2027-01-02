/// <reference types="jest" />
import { of } from 'rxjs';
import { EmailNewsletterController } from '../../../apps/api-gateway/src/controllers/public/email-newsletter.controller';

/**
 * =========================================================================
 * BÀI KIỂM THỬ: EmailNewsletterController.unsubscribe (bọc decodeURIComponent)
 * =========================================================================
 */
describe('EmailNewsletterController - Unsubscribe Decoding Safety Suite', () => {
  let controller: EmailNewsletterController;
  let mockUserClient: { send: jest.Mock; emit: jest.Mock };

  beforeEach(() => {
    mockUserClient = {
      send: jest.fn(),
      emit: jest.fn(),
    };
    controller = new EmailNewsletterController(mockUserClient as any);
  });

  describe('[Normal Values] Giải mã email URL-encoded hợp lệ', () => {
    it('Chuyển tiếp đúng token và email đã decode sang user-service', async () => {
      mockUserClient.send.mockReturnValue(
        of({ success: true, message: 'Đã hủy đăng ký nhận email khuyến mãi thành công!' }),
      );

      const res = await controller.unsubscribe('tok123', 'user%2Bpromo%40gmail.com');

      expect(mockUserClient.send).toHaveBeenCalledWith('email.newsletter.unsubscribe', {
        token: 'tok123',
        email: 'user+promo@gmail.com',
      });
      expect(res.success).toBe(true);
    });
  });

  describe('[Boundary Values] Thiếu tham số query', () => {
    it('Trả về success=false an toàn khi thiếu token hoặc email', async () => {
      const r1 = await controller.unsubscribe('', 'user@gmail.com');
      const r2 = await controller.unsubscribe('tok123', '');

      expect(r1.success).toBe(false);
      expect(r2.success).toBe(false);
      expect(mockUserClient.send).not.toHaveBeenCalled();
    });
  });

  describe('[Abnormal Values] Email chứa chuỗi percent-encoding hỏng (URIError)', () => {
    it.each(['%E0%A4%A', 'bad%email@gmail.com', '%'])(
      'Bắt lỗi decodeURIComponent an toàn với "%s" (không crash 500, không gọi Kafka)',
      async (malformedEmail) => {
        const res = await controller.unsubscribe('tok123', malformedEmail);

        expect(res).toEqual({
          success: false,
          message: 'Link hủy đăng ký không hợp lệ. Vui lòng thử lại.',
        });
        expect(mockUserClient.send).not.toHaveBeenCalled();
      },
    );
  });
});
