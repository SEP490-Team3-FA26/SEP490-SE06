import { of } from 'rxjs';
import { RecommendationController } from '../../../apps/api-gateway/src/controllers/customer/recommendation.controller';

// Bộ kiểm thử API Gateway RecommendationController (UC-91: làm sạch cartKeywords/excludeIds, cache hash & chống IDOR)
describe('RecommendationController (API Gateway)', () => {
  const buildController = () => {
    const kafkaSend = jest.fn().mockReturnValue(of({ items: [] }));
    const kafkaClient: any = {
      send: kafkaSend,
      emit: jest.fn(),
    };
    const cacheManager: any = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    const ctrl = new RecommendationController(kafkaClient, cacheManager);
    return { ctrl, kafkaSend, cacheManager };
  };

  describe('[Normal Values]', () => {
    it('Truyền đúng cartKeywords/excludeIds đã làm sạch xuống Kafka và băm key cache theo giỏ hàng', async () => {
      const { ctrl, kafkaSend, cacheManager } = buildController();
      const id1 = '65f000000000000000000001';

      await ctrl.getRecommendationsForYou(
        { user: { sub: 'u-1', phone: '0901234567', role: 'customer' } },
        undefined,
        undefined,
        'dev-1',
        'BR-001',
        'Miếng dán Tiger Balm Plaster, Miếng dán giảm đau',
        id1,
      );

      expect(kafkaSend).toHaveBeenCalledWith('inventory.recommendation.for_you', {
        phone: '0901234567',
        userId: 'u-1',
        deviceId: 'dev-1',
        branchId: 'BR-001',
        cartKeywords: ['Miếng dán Tiger Balm Plaster', 'Miếng dán giảm đau'],
        excludeIds: [id1],
      });
      const cacheKey = cacheManager.set.mock.calls[0][0];
      expect(cacheKey).toMatch(/^rec:for-you:0901234567:BR-001:[0-9a-f]{12}$/);
    });
  });

  describe('[Boundary Values]', () => {
    it('Giới hạn tối đa 10 từ khóa (<=80 ký tự) và dùng suffix cache "none" khi giỏ trống', async () => {
      const { ctrl, kafkaSend, cacheManager } = buildController();
      const many = Array.from({ length: 15 }, (_, i) => `kw${i}-${'x'.repeat(100)}`).join(',');

      await ctrl.getRecommendationsForYou(
        { user: { sub: 'u-2', role: 'customer' } },
        undefined,
        undefined,
        'dev-2',
        undefined,
        many,
        undefined,
      );

      const sent = kafkaSend.mock.calls[0][1];
      expect(sent.cartKeywords).toHaveLength(10);
      expect(sent.cartKeywords[0].length).toBeLessThanOrEqual(80);
      expect(sent.excludeIds).toEqual([]);

      await ctrl.getRecommendationsForYou(
        { user: { sub: 'u-2', role: 'customer' } },
        undefined,
        undefined,
        'dev-2',
      );
      expect(cacheManager.set.mock.calls[1][0]).toBe('rec:for-you:u-2:default:none');
    });
  });

  describe('[Abnormal Values]', () => {
    it('Chống IDOR: bỏ qua phone/userId giả mạo từ query khi người gọi không phải nhân sự, và loại bỏ excludeIds rác', async () => {
      const { ctrl, kafkaSend } = buildController();

      await ctrl.getRecommendationsForYou(
        { user: { sub: 'attacker-id', phone: '0999999999', role: 'customer' } },
        '0900000000',
        'victim-id',
        'dev-x',
        undefined,
        'a,Tiger Balm',
        'bad-id,{"$ne":1},65f000000000000000000009',
      );

      expect(kafkaSend).toHaveBeenCalledWith('inventory.recommendation.for_you', {
        phone: '0999999999',
        userId: 'attacker-id',
        deviceId: 'dev-x',
        branchId: undefined,
        cartKeywords: ['Tiger Balm'],
        excludeIds: ['65f000000000000000000009'],
      });
    });
  });
});
