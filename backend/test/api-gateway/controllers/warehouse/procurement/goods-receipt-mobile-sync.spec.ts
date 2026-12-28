import { BadRequestException } from '@nestjs/common';
import { GoodsReceiptController } from '../../../../../apps/api-gateway/src/controllers/warehouse/procurement/goods-receipt.controller';

describe('GoodsReceiptController - Mobile-to-Web PO Inspection SSE Sync', () => {
  const createController = () => {
    const cacheStore = new Map<string, any>();
    const emitMock = jest.fn();
    const toEmitMock = jest.fn();
    const websocketGateway = {
      server: {
        emit: emitMock,
        to: jest.fn().mockReturnValue({ emit: toEmitMock }),
      },
    };
    const cacheManager = {
      get: jest.fn((k: string) => Promise.resolve(cacheStore.get(k))),
      set: jest.fn((k: string, v: any) => {
        cacheStore.set(k, v);
        return Promise.resolve();
      }),
    };
    const controller = new GoodsReceiptController(
      {} as any,
      websocketGateway as any,
      cacheManager as any,
      {} as any,
    );
    return { controller, cacheManager, websocketGateway, emitMock, toEmitMock, cacheStore };
  };

  it('[Normal Values] savePoMobileInspection phát cả event động lẫn event cố định cho SSE Web', async () => {
    const { controller, cacheManager, emitMock, toEmitMock } = createController();
    const res = await controller.savePoMobileInspection('po-123', {
      poId: 'po-123',
      items: [{ _id: 'med-1', actualQty: 25 }],
    } as any);

    expect(res.success).toBe(true);
    expect(cacheManager.set).toHaveBeenCalledWith('po_inspection:po-123', expect.objectContaining({ poId: 'po-123' }), 86400000);
    expect(emitMock).toHaveBeenCalledWith('po_inspection_updated:po-123', expect.objectContaining({ poId: 'po-123' }));
    expect(toEmitMock).toHaveBeenCalledWith('po_inspection_updated', expect.objectContaining({ poId: 'po-123' }));
  });

  it('[Boundary Values] uploadPoMobilePhotoAndCount vẫn đẩy ảnh lên Web khi AI lỗi và gộp kết quả vào cache khi có số đếm', async () => {
    const { controller, cacheStore, toEmitMock } = createController();
    const fakeFile: any = {
      size: 1024,
      mimetype: 'image/jpeg',
      originalname: 'box.jpg',
      buffer: Buffer.from('fake-image-bytes'),
    };
    jest.spyOn(controller as any, 'processWithRoboflowDirectly').mockResolvedValue({
      detectedCount: 12,
      confidence: 96,
      boxes: [],
    });
    const origFetch = global.fetch;
    global.fetch = jest.fn().mockRejectedValue(new Error('ai offline')) as any;

    try {
      const res = await controller.uploadPoMobilePhotoAndCount('po-999', fakeFile, 'med-9', 'med-9', 'Paracetamol');
      expect(res.success).toBe(true);
      expect(res.detectedCount).toBe(12);
      expect(cacheStore.get('po_inspection:po-999').items[0].actualQty).toBe(12);
      expect(toEmitMock).toHaveBeenCalledWith('po_inspection_photo', expect.objectContaining({
        poId: 'po-999',
        medicineId: 'med-9',
        detectedCount: 12,
      }));
    } finally {
      global.fetch = origFetch;
    }
  });

  it('[Abnormal Values] uploadPoMobilePhotoAndCount từ chối poId rỗng hoặc file sai định dạng', async () => {
    const { controller } = createController();
    await expect(controller.uploadPoMobilePhotoAndCount('   ', undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.uploadPoMobilePhotoAndCount('po-1', { size: 10, mimetype: 'application/pdf', buffer: Buffer.from('x') } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('[Normal Values] inspectReceiptItem (từ APK cũ dạng GRN-PO-...) tự phát SSE po_inspection_photo & cache theo poCode', async () => {
    const { controller, cacheStore, toEmitMock } = createController();
    const fakeFile: any = {
      size: 512,
      mimetype: 'image/jpeg',
      originalname: 'apk.jpg',
      buffer: Buffer.from('apk-photo-bytes'),
    };
    const origFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, aiCount: 11, confidence: 93.5, boxes: [] }),
    }) as any;

    try {
      const res = await controller.inspectReceiptItem(
        'GRN-PO-RFQ-20261206-0001',
        'med-upsa-1',
        fakeFile,
        undefined,
        undefined,
        'Viên sủi UPSA-C',
      );
      expect(res.aiCount).toBe(11);
      expect(cacheStore.get('po_inspection:PO-RFQ-20261206-0001').items[0].actualQty).toBe(11);
      // SSE phải gọn nhẹ (không nhét base64 ảnh lớn vào dòng SSE) nhưng báo hasPhoto=true
      expect(toEmitMock).toHaveBeenCalledWith('po_inspection_photo', expect.objectContaining({
        poCode: 'PO-RFQ-20261206-0001',
        detectedCount: 11,
        medicineName: 'Viên sủi UPSA-C',
        hasPhoto: true,
      }));
      const emittedPayload = toEmitMock.mock.calls[0][1];
      expect(emittedPayload.imageDataUrl).toBeUndefined();
      // Ảnh gốc được lấy qua HTTP endpoint riêng
      const photoRes = await controller.getPoMobileInspectionPhoto('PO-RFQ-20261206-0001');
      expect(photoRes.success).toBe(true);
      expect((photoRes.data as any).imageDataUrl).toContain('data:image/jpeg;base64,');
    } finally {
      global.fetch = origFetch;
    }
  });
});
