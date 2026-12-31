import { UnauthorizedException } from '@nestjs/common';
import { Request, Response } from 'express';
import { MetricsController } from '../../../apps/api-gateway/src/modules/metrics/metrics.controller';
import { MetricsService } from '../../../apps/api-gateway/src/modules/metrics/metrics.service';

describe('MetricsController', () => {
  let controller: MetricsController;
  let mockMetricsService: jest.Mocked<Pick<MetricsService, 'getContentType' | 'getMetrics'>>;
  const originalEnv = process.env;

  const createMockResponse = () => {
    const res: Partial<Response> = {
      setHeader: jest.fn(),
      send: jest.fn(),
    };
    return res as Response;
  };

  const createMockRequest = (headers: Record<string, string> = {}) =>
    ({ headers } as unknown as Request);

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.METRICS_TOKEN;
    process.env.NODE_ENV = 'test';

    mockMetricsService = {
      getContentType: jest.fn().mockReturnValue('text/plain; version=0.0.4; charset=utf-8'),
      getMetrics: jest.fn().mockResolvedValue('# HELP http_requests_total Total\nhttp_requests_total 1\n'),
    };
    controller = new MetricsController(mockMetricsService as unknown as MetricsService);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('[Normal Values]', () => {
    it('trả về metrics khi gửi đúng header Authorization Bearer', async () => {
      process.env.METRICS_TOKEN = 'secret-metrics-token';
      const req = createMockRequest({ authorization: 'Bearer secret-metrics-token' });
      const res = createMockResponse();

      await controller.getMetrics(req, res);

      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'text/plain; version=0.0.4; charset=utf-8',
      );
      expect(res.send).toHaveBeenCalledWith(
        '# HELP http_requests_total Total\nhttp_requests_total 1\n',
      );
    });

    it('trả về metrics khi gửi đúng header x-metrics-token', async () => {
      process.env.METRICS_TOKEN = 'secret-metrics-token';
      const req = createMockRequest({ 'x-metrics-token': 'secret-metrics-token' });
      const res = createMockResponse();

      await controller.getMetrics(req, res);

      expect(mockMetricsService.getMetrics).toHaveBeenCalledTimes(1);
      expect(res.send).toHaveBeenCalled();
    });
  });

  describe('[Boundary Values]', () => {
    it('cho phép truy cập không cần token ở môi trường non-production khi chưa đặt METRICS_TOKEN', async () => {
      process.env.NODE_ENV = 'development';
      const req = createMockRequest();
      const res = createMockResponse();

      await controller.getMetrics(req, res);

      expect(res.send).toHaveBeenCalledTimes(1);
    });

    it('chấp nhận token có khoảng trắng thừa và scheme bearer viết thường', async () => {
      process.env.METRICS_TOKEN = '  secret-metrics-token  ';
      const req = createMockRequest({ authorization: '  bearer   secret-metrics-token  ' });
      const res = createMockResponse();

      await controller.getMetrics(req, res);

      expect(res.send).toHaveBeenCalledTimes(1);
    });
  });

  describe('[Abnormal Values]', () => {
    it('chặn fail-closed 401 ở production khi chưa cấu hình METRICS_TOKEN', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.METRICS_TOKEN;

      await expect(controller.getMetrics(createMockRequest(), createMockResponse())).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockMetricsService.getMetrics).not.toHaveBeenCalled();
    });

    it('trả 401 khi thiếu token hoặc sai token / sai độ dài', async () => {
      process.env.METRICS_TOKEN = 'secret-metrics-token';

      await expect(
        controller.getMetrics(createMockRequest(), createMockResponse()),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        controller.getMetrics(createMockRequest({ authorization: 'Bearer wrong' }), createMockResponse()),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        controller.getMetrics(createMockRequest({ 'x-metrics-token': 'secret-metrics-tokeX' }), createMockResponse()),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        controller.getMetrics(createMockRequest({ authorization: 'Basic secret-metrics-token' }), createMockResponse()),
      ).rejects.toThrow(UnauthorizedException);
    });
  });
});
