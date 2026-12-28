import { bumpWarehouseMapCacheVersion, getWarehouseMapCacheVersion } from '../../../../apps/api-gateway/src/utils/cache/warehouse-map-cache.helper';

describe('WarehouseMapCacheHelper (Cache Versioning Sơ Đồ Kho)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // =========================================================================
  // 1. NHÓM GIÁ TRỊ CHUẨN (Normal Values)
  // =========================================================================
  describe('[Normal Values] Đọc và tăng phiên bản cache Redis', () => {
    it('getWarehouseMapCacheVersion trả về đúng số version đang lưu trong Redis', async () => {
      const cacheManager: any = {
        get: jest.fn().mockResolvedValue(1796225999000),
      };

      const version = await getWarehouseMapCacheVersion(cacheManager);
      expect(version).toBe(1796225999000);
      expect(cacheManager.get).toHaveBeenCalledWith('medicines:warehouse-map:version');
    });

    it('bumpWarehouseMapCacheVersion cập nhật version mới với TTL 24h và xóa các key cố định', async () => {
      const cacheManager: any = {
        set: jest.fn().mockResolvedValue(undefined),
        del: jest.fn().mockResolvedValue(undefined),
      };

      await bumpWarehouseMapCacheVersion(cacheManager, false);

      expect(cacheManager.set).toHaveBeenCalledWith(
        'medicines:warehouse-map:version',
        expect.any(Number),
        86400000,
      );
      expect(cacheManager.del).toHaveBeenCalledWith('medicines:warehouse-map');
      expect(cacheManager.del).toHaveBeenCalledWith('medicines:reserve-batches:CENTRAL_WH');
      expect(cacheManager.del).toHaveBeenCalledWith('medicines:reserve-batches:all');
    });
  });

  // =========================================================================
  // 2. NHÓM GIÁ TRỊ BIÊN (Boundary Values)
  // =========================================================================
  describe('[Boundary Values] Delayed re-bump cho Kafka bất đồng bộ và giá trị biên', () => {
    it('bumpWarehouseMapCacheVersion(true) kích hoạt đủ 2 nhịp bù trễ 1000ms và 3000ms để xử lý Kafka lag > 1s', async () => {
      jest.useFakeTimers();
      const cacheManager: any = {
        set: jest.fn().mockResolvedValue(undefined),
        del: jest.fn().mockResolvedValue(undefined),
      };

      await bumpWarehouseMapCacheVersion(cacheManager, true);
      // Nhịp bump đầu tiên chạy ngay lập tức
      expect(cacheManager.set).toHaveBeenCalledTimes(1);
      expect(cacheManager.del).toHaveBeenCalledTimes(3);

      // Nhịp thứ hai sau 1000ms
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
      expect(cacheManager.set).toHaveBeenCalledTimes(2);
      expect(cacheManager.del).toHaveBeenCalledTimes(6);

      // Nhịp thứ ba sau thêm 2000ms (tổng 3000ms từ lúc emit)
      jest.advanceTimersByTime(2000);
      await Promise.resolve();
      expect(cacheManager.set).toHaveBeenCalledTimes(3);
      expect(cacheManager.del).toHaveBeenCalledTimes(9);
    });

    it('getWarehouseMapCacheVersion trả về 1 khi giá trị cache <= 0, NaN hoặc chưa khởi tạo', async () => {
      const zeroCache: any = { get: jest.fn().mockResolvedValue(0) };
      const nanCache: any = { get: jest.fn().mockResolvedValue(Number.NaN) };
      const nullCache: any = { get: jest.fn().mockResolvedValue(null) };

      expect(await getWarehouseMapCacheVersion(zeroCache)).toBe(1);
      expect(await getWarehouseMapCacheVersion(nanCache)).toBe(1);
      expect(await getWarehouseMapCacheVersion(nullCache)).toBe(1);
      expect(await getWarehouseMapCacheVersion(undefined)).toBe(1);
    });
  });

  // =========================================================================
  // 3. NHÓM GIÁ TRỊ DỊ THƯỜNG (Abnormal Values)
  // =========================================================================
  describe('[Abnormal Values] Chịu lỗi an toàn khi Redis ngắt kết nối', () => {
    it('getWarehouseMapCacheVersion fallback về 1 khi Redis get() ném ngoại lệ', async () => {
      const brokenCache: any = {
        get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED Redis')),
      };

      const version = await getWarehouseMapCacheVersion(brokenCache);
      expect(version).toBe(1);
    });

    it('bumpWarehouseMapCacheVersion không làm crash luồng nghiệp vụ khi cacheManager undefined hoặc set/del thất bại', async () => {
      await expect(bumpWarehouseMapCacheVersion(undefined, false)).resolves.toBeUndefined();

      const brokenCache: any = {
        set: jest.fn().mockRejectedValue(new Error('Redis timeout')),
        del: jest.fn().mockRejectedValue(new Error('Redis timeout')),
      };
      await expect(bumpWarehouseMapCacheVersion(brokenCache, false)).resolves.toBeUndefined();
    });
  });
});
