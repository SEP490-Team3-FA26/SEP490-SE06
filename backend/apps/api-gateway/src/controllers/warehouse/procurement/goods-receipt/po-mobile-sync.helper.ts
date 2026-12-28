import { Cache } from 'cache-manager';
import { AppWebsocketGateway } from '../../../../modules/websocket/websocket.gateway';

// Thời gian lưu cache kiểm hàng Mobile trên Redis (24 giờ)
export const PO_INSPECTION_CACHE_TTL_MS = 86400000;
const MAX_INLINE_IMAGE_BYTES = 2.5 * 1024 * 1024;

/**
 * Phát sự kiện SSE/WebSocket gọn (< 2KB) đến nhóm warehouse/admin; ảnh lớn lưu riêng trong Redis.
 */
export function emitPoInspectionEvent(
  websocketGateway: AppWebsocketGateway | undefined,
  eventName: string,
  payload: any,
) {
  const server = websocketGateway?.server;
  if (typeof server?.to === 'function') {
    server.to('warehouse').emit(eventName, payload);
    server.to('admin').emit(eventName, payload);
  } else {
    server?.emit?.(eventName, payload);
  }
}

/**
 * Phát kết quả AI kiểm đếm từ Mobile/APK thẳng lên Web qua SSE & lưu Redis dự phòng.
 * Hỗ trợ mã APK cũ dạng "GRN-PO-..." bằng cách lưu song song cả key gốc lẫn poCode.
 */
export async function broadcastMobileAiCountToWeb(
  cacheManager: Cache,
  websocketGateway: AppWebsocketGateway | undefined,
  params: {
    receiptOrPoId: string;
    itemId: string;
    medicineName?: string;
    result: any;
    fileBuffer?: Buffer;
    fileMimetype?: string;
  },
) {
  try {
    const rawId = String(params.receiptOrPoId || '').trim();
    if (!rawId) return;

    const detectedCount =
      typeof params.result?.aiCount === 'number'
        ? params.result.aiCount
        : typeof params.result?.detectedCount === 'number'
          ? Number(params.result.detectedCount)
          : undefined;

    const extractedPoCode = rawId.replace(/^GRN-/i, '').trim();
    const imageDataUrl =
      params.fileBuffer && params.fileBuffer.length <= MAX_INLINE_IMAGE_BYTES
        ? `data:${params.fileMimetype || 'image/jpeg'};base64,${params.fileBuffer.toString('base64')}`
        : undefined;

    const rawEventPayload = {
      poId: rawId,
      poCode: extractedPoCode || rawId,
      medicineId: params.itemId || '',
      itemId: params.itemId || '',
      medicineName: params.medicineName || '',
      detectedCount,
      confidence: params.result?.confidence ?? undefined,
      boxes: Array.isArray(params.result?.boxes) ? params.result.boxes : [],
      annotatedImage: params.result?.annotatedImage || undefined,
      imageDataUrl,
      uploadedAt: new Date().toISOString(),
    };

    const hasPhoto = Boolean(rawEventPayload.annotatedImage || rawEventPayload.imageDataUrl);
    const ssePayload = {
      poId: rawEventPayload.poId,
      poCode: rawEventPayload.poCode,
      medicineId: rawEventPayload.medicineId,
      itemId: rawEventPayload.itemId,
      medicineName: rawEventPayload.medicineName,
      detectedCount: rawEventPayload.detectedCount,
      confidence: rawEventPayload.confidence,
      boxes: rawEventPayload.boxes,
      hasPhoto,
      uploadedAt: rawEventPayload.uploadedAt,
    };

    if (hasPhoto) {
      const photoKeys = [
        ...new Set([`po_inspection_photo:${rawId}`, `po_inspection_photo:${extractedPoCode}`]),
      ];
      for (const pKey of photoKeys) {
        await cacheManager.set(pKey, rawEventPayload, PO_INSPECTION_CACHE_TTL_MS);
      }
    }

    if (detectedCount !== undefined && (rawEventPayload.medicineId || rawEventPayload.medicineName)) {
      const keysToSave = [
        ...new Set([`po_inspection:${rawId}`, `po_inspection:${extractedPoCode}`]),
      ];
      for (const key of keysToSave) {
        const existing: any = (await cacheManager.get(key)) || {
          poId: extractedPoCode,
          status: 'INSPECTING',
          items: [],
        };
        const items = Array.isArray(existing.items) ? [...existing.items] : [];
        const idx = items.findIndex(
          (it: any) =>
            (rawEventPayload.medicineId &&
              String(it._id || it.medicineId) === String(rawEventPayload.medicineId)) ||
            (rawEventPayload.medicineName &&
              String(it.medicineName || '').trim().toLowerCase() ===
                rawEventPayload.medicineName.trim().toLowerCase()),
        );
        if (idx >= 0) {
          items[idx] = { ...items[idx], actualQty: detectedCount, aiCountedQty: detectedCount };
        } else {
          items.push({
            _id: rawEventPayload.medicineId,
            medicineId: rawEventPayload.medicineId,
            medicineName: rawEventPayload.medicineName,
            actualQty: detectedCount,
            aiCountedQty: detectedCount,
          });
        }
        await cacheManager.set(
          key,
          {
            ...existing,
            poId: extractedPoCode,
            poCode: extractedPoCode,
            items,
            lastPhotoAt: rawEventPayload.uploadedAt,
          },
          PO_INSPECTION_CACHE_TTL_MS,
        );
      }
    }

    emitPoInspectionEvent(websocketGateway, 'po_inspection_photo', ssePayload);
  } catch (_) {
    // Không làm gián đoạn phản hồi trả về cho Mobile nếu bước phát SSE gặp lỗi
  }
}

/**
 * Gộp số lượng AI đếm được từ ảnh chụp PO Mobile vào Redis và phát SSE gọn nhẹ cho Web.
 */
export async function syncPoPhotoResultToCacheAndSse(
  cacheManager: Cache,
  websocketGateway: AppWebsocketGateway | undefined,
  params: {
    poId: string;
    fileBuffer: Buffer;
    fileMimetype: string;
    medicineId?: string;
    itemId?: string;
    medicineName?: string;
    countResult: any;
  },
) {
  const cleanPoId = String(params.poId || '').trim();
  const imageBase64 =
    params.fileBuffer.length <= MAX_INLINE_IMAGE_BYTES
      ? `data:${params.fileMimetype};base64,${params.fileBuffer.toString('base64')}`
      : undefined;

  const detectedCount =
    params.countResult && Number.isFinite(Number(params.countResult.detectedCount))
      ? Number(params.countResult.detectedCount)
      : undefined;

  const eventPayload = {
    poId: cleanPoId,
    medicineId: params.medicineId || params.itemId || '',
    itemId: params.itemId || params.medicineId || '',
    medicineName: params.medicineName || '',
    detectedCount,
    confidence: params.countResult?.confidence ?? undefined,
    boxes: Array.isArray(params.countResult?.boxes) ? params.countResult.boxes : [],
    annotatedImage: params.countResult?.annotatedImage || undefined,
    imageDataUrl: imageBase64,
    uploadedAt: new Date().toISOString(),
  };

  if (detectedCount !== undefined && eventPayload.medicineId) {
    const key = `po_inspection:${cleanPoId}`;
    const existing: any = (await cacheManager.get(key)) || {
      poId: cleanPoId,
      status: 'INSPECTING',
      items: [],
    };
    const items = Array.isArray(existing.items) ? [...existing.items] : [];
    const targetId = String(eventPayload.medicineId);
    const idx = items.findIndex((it: any) => String(it._id || it.medicineId) === targetId);
    if (idx >= 0) {
      items[idx] = { ...items[idx], actualQty: detectedCount, aiCountedQty: detectedCount };
    } else {
      items.push({
        _id: targetId,
        medicineId: targetId,
        medicineName: eventPayload.medicineName,
        actualQty: detectedCount,
        aiCountedQty: detectedCount,
      });
    }
    await cacheManager.set(
      key,
      { ...existing, poId: cleanPoId, items, updatedAt: eventPayload.uploadedAt },
      PO_INSPECTION_CACHE_TTL_MS,
    );
  }

  const hasPhoto = Boolean(eventPayload.annotatedImage || eventPayload.imageDataUrl);
  if (hasPhoto) {
    await cacheManager.set(`po_inspection_photo:${cleanPoId}`, eventPayload, PO_INSPECTION_CACHE_TTL_MS);
  }

  emitPoInspectionEvent(websocketGateway, 'po_inspection_photo', {
    poId: eventPayload.poId,
    medicineId: eventPayload.medicineId,
    itemId: eventPayload.itemId,
    medicineName: eventPayload.medicineName,
    detectedCount: eventPayload.detectedCount,
    confidence: eventPayload.confidence,
    boxes: eventPayload.boxes,
    hasPhoto,
    uploadedAt: eventPayload.uploadedAt,
  });

  return { eventPayload, detectedCount };
}
