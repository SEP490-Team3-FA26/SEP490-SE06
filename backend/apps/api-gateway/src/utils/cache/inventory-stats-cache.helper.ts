import { ClientKafka } from "@nestjs/microservices";
import { Cache } from "cache-manager";
import { sendKafkaMessage } from "../kafka/kafka.helper";

// Thời gian sống mặc định của cache thống kê tồn kho (60 giây)
export const INVENTORY_STATS_CACHE_TTL_MS = 60000;

// Bảng lưu các request Kafka đang chạy theo cacheKey để gom trùng (in-flight deduplication)
const inFlightStatsRequests = new Map<string, Promise<any>>();

/**
 * Chuẩn hóa khóa cache thống kê tồn kho theo chi nhánh.
 * Các giá trị rỗng hoặc 'all' được quy về cùng một khóa 'medicines:stats:all'.
 */
export function buildInventoryStatsCacheKey(branchId?: string): string {
  const normalized = typeof branchId === "string" ? branchId.trim() : "";
  if (!normalized || normalized === "all") {
    return "medicines:stats:all";
  }
  return `medicines:stats:${normalized}`;
}

/**
 * Xóa toàn bộ danh sách in-flight đang lưu (chủ yếu dùng khi kiểm thử).
 */
export function clearInventoryStatsInFlight(): void {
  inFlightStatsRequests.clear();
}

/**
 * Lấy thống kê tồn kho qua cơ chế Cache-Aside kết hợp gom trùng request đồng thời.
 * Dùng chung giữa GET /api/medicines/stats và GET /api/reports/dashboard/summary
 * để tránh bắn lặp message Kafka 'inventory.medicine.stats' khi vừa đăng nhập.
 */
export async function getInventoryStatsWithCache(params: {
  inventoryClient: ClientKafka;
  cacheManager?: Cache;
  branchId?: string;
  ttlMs?: number;
}): Promise<any> {
  const {
    inventoryClient,
    cacheManager,
    branchId,
    ttlMs = INVENTORY_STATS_CACHE_TTL_MS,
  } = params;

  const cacheKey = buildInventoryStatsCacheKey(branchId);

  // 1. Ưu tiên đọc từ cache nếu đã có dữ liệu
  if (cacheManager) {
    try {
      const cached = await cacheManager.get(cacheKey);
      if (cached) {
        return cached;
      }
    } catch {
      // Bỏ qua lỗi đọc cache để tiếp tục lấy dữ liệu trực tiếp qua Kafka
    }
  }

  // 2. Nếu đã có request Kafka giống hệt đang chạy, dùng chung Promise để tránh spam DB/Kafka
  const existingPromise = inFlightStatsRequests.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const requestPromise = (async () => {
    const result = await sendKafkaMessage(
      inventoryClient,
      "inventory.medicine.stats",
      { branchId },
    );

    // Chỉ lưu cache khi dữ liệu hợp lệ và không chứa cờ lỗi
    if (cacheManager && result && !(result as any).error) {
      try {
        await cacheManager.set(cacheKey, result, ttlMs);
      } catch {
        // Bỏ qua lỗi ghi cache để không làm gián đoạn phản hồi cho client
      }
    }

    return result;
  })().finally(() => {
    inFlightStatsRequests.delete(cacheKey);
  });

  inFlightStatsRequests.set(cacheKey, requestPromise);
  return requestPromise;
}
