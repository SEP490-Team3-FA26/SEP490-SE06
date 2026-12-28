import {
  broadcastMobileAiCountToWeb,
  emitPoInspectionEvent,
  syncPoPhotoResultToCacheAndSse,
} from '../../../../../../apps/api-gateway/src/controllers/warehouse/procurement/goods-receipt/po-mobile-sync.helper';

describe('po-mobile-sync.helper', () => {
  const createCache = () => {
    const store = new Map<string, any>();
    return {
      store,
      cache: {
        get: jest.fn(async (k: string) => store.get(k)),
        set: jest.fn(async (k: string, v: any) => {
          store.set(k, v);
        }),
      } as any,
    };
  };

  // 1. Nhóm giá trị chuẩn
  describe('[Normal Values]', () => {
    it('lưu cache theo cả key gốc lẫn poCode và phát SSE gọn không chứa base64', async () => {
      const { cache, store } = createCache();
      const emitMock = jest.fn();
      const ws = { server: { to: jest.fn(() => ({ emit: emitMock })) } } as any;

      await broadcastMobileAiCountToWeb(cache, ws, {
        receiptOrPoId: 'GRN-PO-001',
        itemId: 'med-1',
        medicineName: 'Paracetamol',
        result: { aiCount: 5, confidence: 92 },
        fileBuffer: Buffer.from('photo'),
        fileMimetype: 'image/jpeg',
      });

      expect(store.get('po_inspection:PO-001').items[0].actualQty).toBe(5);
      expect(emitMock).toHaveBeenCalledWith(
        'po_inspection_photo',
        expect.objectContaining({ poCode: 'PO-001', detectedCount: 5, hasPhoto: true }),
      );
      expect(emitMock.mock.calls[0][1].imageDataUrl).toBeUndefined();
    });

    it('syncPoPhotoResultToCacheAndSse gộp kết quả đếm vào cache Redis', async () => {
      const { cache, store } = createCache();
      const ws = { server: { emit: jest.fn() } } as any;

      const { detectedCount } = await syncPoPhotoResultToCacheAndSse(cache, ws, {
        poId: 'PO-002',
        fileBuffer: Buffer.from('img'),
        fileMimetype: 'image/jpeg',
        medicineId: 'med-2',
        countResult: { detectedCount: 8, confidence: 95 },
      });

      expect(detectedCount).toBe(8);
      expect(store.get('po_inspection:PO-002').items[0].aiCountedQty).toBe(8);
    });
  });

  // 2. Nhóm giá trị biên
  describe('[Boundary Values]', () => {
    it('bỏ qua an toàn khi receiptOrPoId rỗng', async () => {
      const { cache, store } = createCache();
      await broadcastMobileAiCountToWeb(cache, undefined, {
        receiptOrPoId: '   ',
        itemId: 'med-1',
        result: { aiCount: 1 },
      });
      expect(store.size).toBe(0);
    });
  });

  // 3. Nhóm giá trị dị thường
  describe('[Abnormal Values]', () => {
    it('không throw lỗi khi websocketGateway là undefined hoặc cache lỗi', async () => {
      const brokenCache = {
        get: jest.fn().mockRejectedValue(new Error('redis down')),
        set: jest.fn().mockRejectedValue(new Error('redis down')),
      } as any;

      expect(() => emitPoInspectionEvent(undefined, 'ev', {})).not.toThrow();
      await expect(
        broadcastMobileAiCountToWeb(brokenCache, undefined, {
          receiptOrPoId: 'PO-ERR',
          itemId: 'med-1',
          result: { aiCount: 2 },
        }),
      ).resolves.toBeUndefined();
    });
  });
});
