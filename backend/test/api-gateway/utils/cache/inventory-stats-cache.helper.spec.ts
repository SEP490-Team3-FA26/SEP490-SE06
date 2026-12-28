import { ClientKafka } from "@nestjs/microservices";
import { Cache } from "cache-manager";
import { sendKafkaMessage } from "../../../../apps/api-gateway/src/utils/kafka/kafka.helper";
import {
  buildInventoryStatsCacheKey,
  clearInventoryStatsInFlight,
  getInventoryStatsWithCache,
  INVENTORY_STATS_CACHE_TTL_MS,
} from "../../../../apps/api-gateway/src/utils/cache/inventory-stats-cache.helper";

jest.mock("../../../../apps/api-gateway/src/utils/kafka/kafka.helper", () => ({
  sendKafkaMessage: jest.fn(),
}));

describe("inventory-stats-cache.helper", () => {
  const mockSendKafkaMessage = sendKafkaMessage as jest.MockedFunction<
    typeof sendKafkaMessage
  >;
  const mockClient = {} as ClientKafka;
  let mockCache: jest.Mocked<Pick<Cache, "get" | "set">>;

  beforeEach(() => {
    jest.clearAllMocks();
    clearInventoryStatsInFlight();
    mockCache = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
    };
  });

  describe("[Normal Values]", () => {
    it("TC-01: Trả dữ liệu từ cache ngay khi cache hit và không gọi Kafka", async () => {
      const cachedStats = { totalMedicines: 2335, totalStock: 635827 };
      mockCache.get.mockResolvedValueOnce(cachedStats);

      const result = await getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: "BR-001",
      });

      expect(result).toEqual(cachedStats);
      expect(mockCache.get).toHaveBeenCalledWith("medicines:stats:BR-001");
      expect(mockSendKafkaMessage).not.toHaveBeenCalled();
    });

    it("TC-02: Khi cache miss sẽ gọi Kafka đúng 1 lần và lưu cache với TTL 60 giây", async () => {
      const freshStats = { totalMedicines: 2335, totalStock: 635827 };
      mockSendKafkaMessage.mockResolvedValueOnce(freshStats);

      const result = await getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: "CENTRAL_WH",
      });

      expect(result).toEqual(freshStats);
      expect(mockSendKafkaMessage).toHaveBeenCalledTimes(1);
      expect(mockSendKafkaMessage).toHaveBeenCalledWith(
        mockClient,
        "inventory.medicine.stats",
        { branchId: "CENTRAL_WH" },
      );
      expect(mockCache.set).toHaveBeenCalledWith(
        "medicines:stats:CENTRAL_WH",
        freshStats,
        INVENTORY_STATS_CACHE_TTL_MS,
      );
    });
  });

  describe("[Boundary Values]", () => {
    it("TC-03: Chuẩn hóa branchId rỗng, undefined và 'all' về cùng khóa cache 'medicines:stats:all'", () => {
      expect(buildInventoryStatsCacheKey(undefined)).toBe("medicines:stats:all");
      expect(buildInventoryStatsCacheKey("")).toBe("medicines:stats:all");
      expect(buildInventoryStatsCacheKey("   ")).toBe("medicines:stats:all");
      expect(buildInventoryStatsCacheKey("all")).toBe("medicines:stats:all");
      expect(buildInventoryStatsCacheKey(" BR-002 ")).toBe(
        "medicines:stats:BR-002",
      );
    });

    it("TC-04: Gom nhiều request đồng thời (undefined và 'all') chỉ gọi Kafka đúng 1 lần", async () => {
      let resolveKafka: (value: any) => void;
      const deferred = new Promise((resolve) => {
        resolveKafka = resolve;
      });
      mockSendKafkaMessage.mockReturnValueOnce(deferred as Promise<any>);

      const p1 = getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: undefined,
      });
      const p2 = getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: "all",
      });
      const p3 = getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: "",
      });

      // Cho microtask của cache.get hoàn tất rồi mới trả kết quả Kafka
      await Promise.resolve();
      await Promise.resolve();
      resolveKafka!({ totalMedicines: 2335, totalStock: 635827 });

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(r1).toEqual({ totalMedicines: 2335, totalStock: 635827 });
      expect(r2).toEqual(r1);
      expect(r3).toEqual(r1);
      expect(mockSendKafkaMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe("[Abnormal Values]", () => {
    it("TC-05: Không lưu cache khi Kafka trả về object có cờ error", async () => {
      const errorPayload = { error: true, message: "DB error" };
      mockSendKafkaMessage.mockResolvedValueOnce(errorPayload);

      const result = await getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: "BR-ERR",
      });

      expect(result).toEqual(errorPayload);
      expect(mockCache.set).not.toHaveBeenCalled();
    });

    it("TC-06: Khi cacheManager bị lỗi vẫn fallback gọi Kafka thành công và dọn in-flight sau khi lỗi", async () => {
      mockCache.get.mockRejectedValueOnce(new Error("Cache read failed"));
      mockSendKafkaMessage.mockRejectedValueOnce(new Error("Kafka timeout"));

      await expect(
        getInventoryStatsWithCache({
          inventoryClient: mockClient,
          cacheManager: mockCache as unknown as Cache,
          branchId: "BR-FAIL",
        }),
      ).rejects.toThrow("Kafka timeout");

      // Lần gọi tiếp theo không bị kẹt Promise lỗi cũ
      mockSendKafkaMessage.mockResolvedValueOnce({
        totalMedicines: 10,
        totalStock: 100,
      });
      const retryResult = await getInventoryStatsWithCache({
        inventoryClient: mockClient,
        cacheManager: mockCache as unknown as Cache,
        branchId: "BR-FAIL",
      });

      expect(retryResult).toEqual({ totalMedicines: 10, totalStock: 100 });
      expect(mockSendKafkaMessage).toHaveBeenCalledTimes(2);
    });
  });
});
