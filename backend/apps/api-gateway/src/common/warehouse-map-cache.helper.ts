import { Cache } from 'cache-manager';

const WAREHOUSE_MAP_VERSION_KEY = 'medicines:warehouse-map:version';

/**
 * Lấy phiên bản cache hiện tại của Sơ đồ kho (dùng để vô hiệu hóa hàng loạt key động shelf-layout/bin-detail).
 */
export async function getWarehouseMapCacheVersion(cacheManager?: Cache): Promise<number> {
  if (!cacheManager) return 1;
  try {
    const val = await cacheManager.get<number>(WAREHOUSE_MAP_VERSION_KEY);
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 1;
  } catch {
    return 1;
  }
}

/**
 * Tăng phiên bản cache Sơ đồ kho và xóa các key cố định cũ.
 * Khi isAsyncEvent = true (Kafka emit), tự động bump thêm nhịp 1000ms và 3000ms để xử lý trường hợp consumer bị trễ > 1s.
 */
export async function bumpWarehouseMapCacheVersion(
  cacheManager?: Cache,
  isAsyncEvent = false,
): Promise<void> {
  if (!cacheManager) return;

  const doBump = async () => {
    try {
      const nextVersion = Date.now();
      await Promise.all([
        cacheManager.set(WAREHOUSE_MAP_VERSION_KEY, nextVersion, 86400000),
        cacheManager.del('medicines:warehouse-map'),
        cacheManager.del('medicines:reserve-batches:CENTRAL_WH'),
        cacheManager.del('medicines:reserve-batches:all'),
      ]);
    } catch {
      // Bỏ qua lỗi cache để không làm gián đoạn luồng nghiệp vụ chính
    }
  };

  await doBump();

  if (isAsyncEvent) {
    for (const delayMs of [1000, 3000]) {
      const timer = setTimeout(() => {
        void doBump();
      }, delayMs);
      if (typeof (timer as any).unref === 'function') {
        (timer as any).unref();
      }
    }
  }
}
