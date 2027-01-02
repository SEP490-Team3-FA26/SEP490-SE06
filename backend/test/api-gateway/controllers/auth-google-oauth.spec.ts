import { AuthController, GoogleOAuthGuard } from '../../../apps/api-gateway/src/controllers/public/auth.controller';
import * as kafkaHelper from '../../../apps/api-gateway/src/utils/kafka/kafka.helper';

describe('AuthController Google OAuth Callback (UC-04)', () => {
  let controller: AuthController;
  let mockRes: { redirect: jest.Mock };

  beforeEach(() => {
    controller = new AuthController(
      { emit: jest.fn(), send: jest.fn(), subscribeToResponseOf: jest.fn(), connect: jest.fn() } as any,
      { del: jest.fn(), get: jest.fn(), set: jest.fn() } as any,
      { sign: jest.fn(), verify: jest.fn() } as any,
    );
    mockRes = { redirect: jest.fn() };
    delete process.env.FRONTEND_URL;
    delete process.env.FRONTEND_STAFF_URL;
    delete process.env.FRONTEND_CUSTOMER_URL;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('[Normal Values]', () => {
    it('chuyển hướng khách hàng về http://localhost:3001/login#token=... khi Google OAuth thành công', async () => {
      jest.spyOn(kafkaHelper, 'sendKafkaMessage').mockResolvedValueOnce({
        access_token: 'jwt-customer-123',
        user: { role: 'user' },
      });

      await controller.googleAuthRedirect({ user: { email: 'user@gmail.com' } }, mockRes);

      expect(mockRes.redirect).toHaveBeenCalledWith('http://localhost:3001/login#token=jwt-customer-123');
    });
  });

  describe('[Boundary Values]', () => {
    it('chuyển hướng nhân sự về FRONTEND_STAFF_URL hoặc mặc định cổng 3001', async () => {
      process.env.FRONTEND_STAFF_URL = 'https://abcpharmacy.store';
      jest.spyOn(kafkaHelper, 'sendKafkaMessage').mockResolvedValueOnce({
        access_token: 'jwt-staff-456',
        user: { role: 'pharmacist' },
      });

      await controller.googleAuthRedirect({ user: { email: 'staff@abcpharmacy.store' } }, mockRes);

      expect(mockRes.redirect).toHaveBeenCalledWith('https://abcpharmacy.store/login#token=jwt-staff-456');
    });
  });

  describe('[Abnormal Values]', () => {
    it('GoogleOAuthGuard trả null thay vì ném HTTP 500 khi Google code không hợp lệ', () => {
      const guard = new GoogleOAuthGuard();
      expect(guard.handleRequest(new Error('TokenError: Bad Request'), null)).toBeNull();
    });

    it('redirect về /login?error=... thay vì HTTP 500 khi req.user rỗng hoặc lỗi callback', async () => {
      await controller.googleAuthRedirect({ user: null }, mockRes);

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('http://localhost:3001/login?error='),
      );
    });

    it('redirect về /login?error=... khi Kafka timeout hoặc trả lỗi', async () => {
      jest.spyOn(kafkaHelper, 'sendKafkaMessage').mockRejectedValueOnce(new Error('Kafka timeout'));

      await controller.googleAuthRedirect({ user: { email: 'fail@gmail.com' } }, mockRes);

      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://localhost:3001/login?error=Kafka%20timeout',
      );
    });
  });
});
