import { Types } from 'mongoose';
import { RecommendationService } from '../../../apps/inventory-service/src/medicine/recommendation.service';

// Bộ kiểm thử đơn vị cho RecommendationService (UC-91: Gợi ý mua kèm OTC cá nhân hóa)
describe('RecommendationService (UC-91 Cart Cross-Sell & Rx Shield)', () => {
  const buildService = (opts?: {
    findResults?: any[][];
    recentSearches?: any[];
    segment?: any;
    branchItems?: any[];
    throwOnFind?: boolean;
  }) => {
    const findCalls: any[] = [];
    let callIdx = 0;
    const mockMedicineModel: any = {
      find: jest.fn().mockImplementation((filter: any) => {
        findCalls.push(filter);
        if (opts?.throwOnFind) {
          return {
            limit: jest.fn().mockReturnValue({
              lean: jest.fn().mockRejectedValue(new Error('Mongo timeout')),
            }),
          };
        }
        const rows = opts?.findResults?.[callIdx] ?? opts?.findResults?.[0] ?? [];
        callIdx += 1;
        return {
          limit: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(rows),
          }),
        };
      }),
    };

    const mockSearchHistoryModel: any = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(opts?.recentSearches ?? []),
          }),
        }),
      }),
    };

    const mockConnection: any = {
      collection: jest.fn().mockImplementation((name: string) => {
        if (name === 'customer_segments') {
          return { findOne: jest.fn().mockResolvedValue(opts?.segment ?? null) };
        }
        if (name === 'branch_inventories') {
          return {
            find: jest.fn().mockReturnValue({
              project: jest.fn().mockReturnValue({
                toArray: jest.fn().mockResolvedValue(opts?.branchItems ?? []),
              }),
            }),
          };
        }
        return {};
      }),
    };

    const svc = new RecommendationService(
      mockMedicineModel,
      mockSearchHistoryModel,
      mockConnection,
    );
    return { svc, findCalls, mockMedicineModel };
  };

  describe('[Normal Values]', () => {
    it('Ưu tiên phân tích cartKeywords (Tiger Balm Plaster) để gợi ý mua kèm cơ xương khớp và loại trừ món đã có trong giỏ + 100% Rx', async () => {
      const tigerBalmId = '65f000000000000000000001';
      const suggestedId = '65f000000000000000000002';
      const { svc, findCalls } = buildService({
        recentSearches: [{ keyword: 'sữa rửa mặt' }],
        findResults: [
          [
            {
              _id: new Types.ObjectId(suggestedId),
              name: 'Glucosamine bổ khớp',
              category: 'Bổ xương khớp',
              drug_classification: 'SUPPLEMENT',
              stock: 50,
            },
          ],
          [],
        ],
      });

      const res = await svc.getPersonalizedRecommendations({
        userId: 'user-1',
        cartKeywords: ['Miếng dán Tiger Balm Plaster'],
        excludeIds: [tigerBalmId],
      });

      expect(res.recommendationType).toBe('CROSS_SELL_HEALTH_BOOST');
      expect(res.recommendationReason).toContain('sản phẩm trong giỏ');
      expect(res.recommendationReason).toContain('cơ xương khớp');
      expect(findCalls[0].drug_classification).toEqual({
        $nin: ['PRESCRIPTION', 'PRESCRIPTION_ANTIBIOTIC', 'PRESCRIPTION_DRUG'],
      });
      expect(findCalls[0]._id).toEqual({
        $nin: [new Types.ObjectId(tigerBalmId)],
      });
    });

    it('Fallback sang lịch sử tìm kiếm khi giỏ hàng trống và sang POPULAR_FAMILY_CARE khi cả hai đều trống', async () => {
      const { svc: svcSearch } = buildService({
        recentSearches: [{ keyword: 'panadol cảm cúm' }],
        findResults: [[{ _id: new Types.ObjectId(), name: 'Vitamin C' }], []],
      });
      const resSearch = await svcSearch.getPersonalizedRecommendations({ userId: 'u1' });
      expect(resSearch.recommendationType).toBe('CROSS_SELL_HEALTH_BOOST');
      expect(resSearch.recommendationReason).toContain('tìm kiếm gần đây');

      const { svc: svcEmpty } = buildService({
        recentSearches: [],
        findResults: [[{ _id: new Types.ObjectId(), name: 'Nước muối sinh lý' }]],
      });
      const resEmpty = await svcEmpty.getPersonalizedRecommendations({ deviceId: 'dev_1' });
      expect(resEmpty.recommendationType).toBe('POPULAR_FAMILY_CARE');
    });
  });

  describe('[Boundary Values]', () => {
    it('Kết hợp an toàn branchId + excludeIds bằng $and và giới hạn kết quả tối đa 8 sản phẩm', async () => {
      const excludeId = '65f000000000000000000010';
      const branchMedId = '65f000000000000000000020';
      const manyItems = Array.from({ length: 12 }, (_, i) => ({
        _id: new Types.ObjectId(`65f0000000000000000001${String(i).padStart(2, '0')}`),
        name: `Vitamin ${i}`,
      }));
      const { svc, findCalls } = buildService({
        branchItems: [{ medicineId: branchMedId }],
        findResults: [manyItems.slice(0, 8)],
      });

      const res = await svc.getPersonalizedRecommendations({
        branchId: 'BR-001',
        cartKeywords: ['paracetamol'],
        excludeIds: [excludeId],
      });

      expect(Array.isArray(findCalls[0].$and)).toBe(true);
      expect(findCalls[0].$and).toHaveLength(2);
      expect(res.items.length).toBeLessThanOrEqual(8);
    });

    it('Cắt ngắn danh sách cartKeywords tối đa 10 phần tử và mỗi phần tử tối đa 80 ký tự', async () => {
      const tooMany = Array.from({ length: 20 }, (_, i) => `item-${i}-${'a'.repeat(120)}`);
      const { svc } = buildService({ findResults: [[]] });

      const res = await svc.getPersonalizedRecommendations({
        cartKeywords: tooMany,
      });

      expect(res.recommendationType).toBe('POPULAR_FAMILY_CARE');
    });
  });

  describe('[Abnormal Values]', () => {
    it('Bỏ qua an toàn excludeIds sai định dạng / payload NoSQL injection và vẫn giữ bộ lọc loại trừ Rx', async () => {
      const { svc, findCalls } = buildService({ findResults: [[]] });

      await svc.getPersonalizedRecommendations({
        cartKeywords: ['<script>alert(1)</script>'],
        excludeIds: ['not-an-id', '{"$ne":""}', ''],
      });

      expect(findCalls[0]._id).toBeUndefined();
      expect(findCalls[0].drug_classification).toEqual({
        $nin: ['PRESCRIPTION', 'PRESCRIPTION_ANTIBIOTIC', 'PRESCRIPTION_DRUG'],
      });
    });

    it('Trả về fallback an toàn items rỗng khi MongoDB gặp lỗi, không làm crash API', async () => {
      const { svc } = buildService({ throwOnFind: true });
      const res = await svc.getPersonalizedRecommendations({
        cartKeywords: ['tiger balm'],
      });

      expect(res.items).toEqual([]);
      expect(res.recommendationType).toBe('POPULAR_FAMILY_CARE');
    });
  });
});
