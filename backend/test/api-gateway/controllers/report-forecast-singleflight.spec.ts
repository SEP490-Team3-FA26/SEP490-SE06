import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { from, of } from 'rxjs';
import { ReportController } from '../../../apps/api-gateway/src/controllers/admin-director/report.controller';

describe('ReportController - AI Forecast Single-Flight & Docker URL Fix', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const createCtrl = (sendMock: jest.Mock, cacheStore = new Map<string, any>()) => {
    const cacheManager = {
      get: jest.fn(async (key: string) => cacheStore.get(key)),
      set: jest.fn(async (key: string, val: any) => {
        cacheStore.set(key, val);
      }),
      del: jest.fn(async (key: string) => cacheStore.delete(key)),
    };
    const ctrl = new ReportController(
      { send: sendMock } as any,
      { send: jest.fn().mockReturnValue(of([])) } as any,
      {} as any,
      {} as any,
      cacheManager as any,
    );
    return { ctrl, cacheManager, cacheStore };
  };

  it('[Normal Values] gom 15 request đồng thời cùng cache key thành đúng 1 Kafka RPC (Single-Flight)', async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      KAFKA_BROKERS: 'kafka:29092',
      INTERNAL_SERVICE_TOKEN: 'secret-token',
    };
    const sampleDataset = [
      { medicineId: 'm1', name: 'Paracetamol', currentStock: 10, averageDailySales: 2, unit: 'Hộp' },
    ];
    let resolveKafka!: (val: any) => void;
    const kafkaPromise = new Promise((resolve) => {
      resolveKafka = resolve;
    });
    const sendMock = jest.fn().mockImplementation(() => from(kafkaPromise));
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ recommendations: [{ medicineId: 'm1', suggestedOrderQty: 50 }] }),
    } as any);

    const { ctrl, cacheManager } = createCtrl(sendMock);
    const req = { user: { role: 'director' } };

    // Bắn 15 request song song lúc cache miss
    const allCalls = Array.from({ length: 15 }, () => ctrl.getAIForecast('30', undefined, req));
    // Giải phóng RPC duy nhất sau khi tất cả đã đăng ký chờ chung Promise
    await Promise.resolve();
    resolveKafka(sampleDataset);

    const results = await Promise.all(allCalls);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(cacheManager.set).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(15);
    expect(results[0].recommendations[0].suggestedOrderQty).toBe(50);
  });

  it('[Boundary Values] cache hit trả thẳng dataset từ Redis mà không bắn Kafka RPC', async () => {
    process.env = { ...originalEnv, NODE_ENV: 'production', INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const sendMock = jest.fn();
    const cacheStore = new Map<string, any>([
      [
        'forecast:dataset:BR-001:30',
        [{ medicineId: 'm2', name: 'Vitamin C', currentStock: 100, averageDailySales: 1, unit: 'Hộp' }],
      ],
    ]);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ recommendations: [{ medicineId: 'm2', suggestedOrderQty: 0 }] }),
    } as any);

    const { ctrl } = createCtrl(sendMock, cacheStore);
    const res = await ctrl.getAIForecast('30', 'BR-001', { user: { role: 'director' } });
    expect(sendMock).not.toHaveBeenCalled();
    expect(res.recommendations).toHaveLength(1);
  });

  it('[Abnormal Values] trong Docker không fallback về http://localhost:8000 khi ai-service lỗi', async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      KAFKA_BROKERS: 'kafka:29092',
      AI_SERVICE_URL: 'http://localhost:8000',
      INTERNAL_SERVICE_TOKEN: 'secret-token',
    };
    const sendMock = jest.fn().mockReturnValue(
      of([{ medicineId: 'm3', name: 'Ibuprofen', currentStock: 5, averageDailySales: 2, unit: 'Hộp' }]),
    );
    const fetchMock = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    global.fetch = fetchMock as any;

    const { ctrl } = createCtrl(sendMock);
    const res = await ctrl.getAIForecast('30', undefined, { user: { role: 'admin' } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://ai-service:8000/api/ai/forecast');
    expect(fetchMock.mock.calls[0][1].headers['X-Internal-Token']).toBe('secret-token');
    expect(Array.isArray(res.recommendations)).toBe(true);
  });

  it('[Abnormal Values] từ chối periodDays ngoài allowlist [7,14,30,60,90] (400)', async () => {
    process.env = { ...originalEnv, INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const { ctrl } = createCtrl(jest.fn());
    await expect(
      ctrl.getAIForecast('17', undefined, { user: { role: 'director' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      ctrl.getAIForecast('30abc', undefined, { user: { role: 'director' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('[Abnormal Values] chặn user không có quyền toàn chuỗi nhưng thiếu branchId (403, cấm fallback "all")', async () => {
    process.env = { ...originalEnv, INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const { ctrl } = createCtrl(jest.fn());
    await expect(
      ctrl.getAIForecast('30', undefined, { user: { role: 'pharmacist' } }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      ctrl.getSeasonalAnalysis(undefined, { user: { role: 'branch' } }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('[Normal Values] kho tổng (warehouse/warehouse_manager) không có branchId hoặc CENTRAL_WH xem được dự báo toàn chuỗi', async () => {
    process.env = { ...originalEnv, INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const sendMock = jest.fn().mockReturnValue(of([]));
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ recommendations: [] }),
    } as any);
    const { ctrl } = createCtrl(sendMock);

    await expect(
      ctrl.getAIForecast('30', undefined, { user: { role: 'warehouse' } }),
    ).resolves.toBeDefined();
    await expect(
      ctrl.getAIForecast('30', 'BR-002', {
        user: { role: 'warehouse_manager', branchId: 'CENTRAL_WH' },
      }),
    ).resolves.toBeDefined();
  });

  it('[Abnormal Values] tài khoản warehouse gắn chi nhánh lẻ (BR-001) bị chặn xem chéo chi nhánh khác (403)', async () => {
    process.env = { ...originalEnv, INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const { ctrl } = createCtrl(jest.fn());
    await expect(
      ctrl.getAIForecast('30', 'BR-002', {
        user: { role: 'warehouse', branchId: 'BR-001' },
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('[Abnormal Values] fail-closed trả 503 khi thiếu INTERNAL_SERVICE_TOKEN (không fallback JWT_SECRET)', async () => {
    process.env = {
      ...originalEnv,
      INTERNAL_SERVICE_TOKEN: '',
      JWT_SECRET: 'should-not-be-used',
    };
    const { ctrl } = createCtrl(jest.fn());
    await expect(
      ctrl.getAIForecast('30', undefined, { user: { role: 'director' } }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      ctrl.getSeasonalAnalysis(undefined, { user: { role: 'director' } }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('[Abnormal Values] fail-closed trả 503 khi Kafka truy vấn forecast_dataset thất bại (không fallback dataset rỗng)', async () => {
    process.env = { ...originalEnv, INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;
    const { ctrl } = createCtrl(
      jest.fn().mockReturnValue(from(Promise.reject(new Error('Kafka timeout')))),
    );
    await expect(
      ctrl.getAIForecast('30', undefined, { user: { role: 'director' } }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[Abnormal Values] từ chối branchId sai định dạng để chống phình key cache/single-flight', async () => {
    process.env = { ...originalEnv, INTERNAL_SERVICE_TOKEN: 'secret-token' };
    const { ctrl } = createCtrl(jest.fn());
    await expect(
      ctrl.getAIForecast('30', 'BR-001;DROP:ALL', { user: { role: 'admin' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
