import { BadGatewayException } from '@nestjs/common';
import { filterAndDeduplicatePredictions } from '../../../../utils/media/vision-nms.helper';

export interface RoboflowBox {
  top: number;
  left: number;
  width: number;
  height: number;
  label: string;
}

export interface RoboflowParsedResult {
  success: boolean;
  detectedCount: number;
  confidence: number;
  boxes: RoboflowBox[];
  annotatedImage: string;
  predictions: any[];
}

/**
 * Bóc tách kết quả nhận diện hộp thuốc từ Roboflow Serverless Workflow.
 * Áp dụng lọc độ tin cậy & thuật toán NMS (IoU >= 0.45) chống đếm trùng hộp thuốc.
 */
export function parseRoboflowResult(result: any): RoboflowParsedResult {
  const outputs = result?.outputs || [];
  for (const out of outputs) {
    let annotatedImgB64 = '';
    if (out.annotated_image && typeof out.annotated_image === 'object') {
      annotatedImgB64 = out.annotated_image.value || '';
    }

    for (const [, val] of Object.entries(out)) {
      if (val && typeof val === 'object' && Array.isArray((val as any).predictions)) {
        const rawPreds = (val as any).predictions;
        const preds = filterAndDeduplicatePredictions(rawPreds, 0.35, 0.45, 0.75);
        const count = preds.length;
        const confs = preds.map((p: any) => p.confidence).filter((c: any) => typeof c === 'number');
        const avgConf = confs.length
          ? (confs.reduce((a: number, b: number) => a + b, 0) / confs.length) * 100
          : 0;

        const imgMeta = (val as any).image || {};
        const imgW = Number(imgMeta.width) || 1000;
        const imgH = Number(imgMeta.height) || 1000;

        const boxes: RoboflowBox[] = preds.map((p: any, idx: number) => {
          const x = Number(p.x) || 0;
          const y = Number(p.y) || 0;
          const w = Number(p.width) || 0;
          const h = Number(p.height) || 0;
          const confidence = p.confidence;
          const confText =
            typeof confidence === 'number' ? ` • ${Math.round(confidence * 1000) / 10}%` : '';
          const label = `Hộp ${idx + 1}${confText}`;

          const left = Math.max(0, Math.round(((x - w / 2) / imgW) * 100 * 100) / 100);
          const top = Math.max(0, Math.round(((y - h / 2) / imgH) * 100 * 100) / 100);
          const widthPct = Math.min(100, Math.round((w / imgW) * 100 * 100) / 100);
          const heightPct = Math.min(100, Math.round((h / imgH) * 100 * 100) / 100);

          return { top, left, width: widthPct, height: heightPct, label };
        });

        return {
          success: true,
          detectedCount: count,
          confidence: Math.round(avgConf * 10) / 10,
          boxes,
          annotatedImage: annotatedImgB64
            ? annotatedImgB64.startsWith('data:')
              ? annotatedImgB64
              : `data:image/jpeg;base64,${annotatedImgB64}`
            : '',
          predictions: preds,
        };
      }
    }
  }

  return {
    success: true,
    detectedCount: 0,
    confidence: 0,
    boxes: [],
    annotatedImage: '',
    predictions: [],
  };
}

/**
 * Phân tích hình ảnh kiện hàng trực tiếp qua Roboflow Vision Cloud (cơ chế Self-Healing Fallback).
 */
export async function processWithRoboflowDirectly(
  fileBuffer: Buffer,
): Promise<RoboflowParsedResult> {
  const roboflowApiKey = process.env.ROBOFLOW_API_KEY?.trim();
  if (!roboflowApiKey) {
    throw new BadGatewayException('Thiếu cấu hình ROBOFLOW_API_KEY trên máy chủ');
  }
  const base64Image = fileBuffer.toString('base64');
  const roboflowUrl =
    'https://serverless.roboflow.com/infer/workflows/thanh-le-truong/general-segmentation-api-13';

  const response = await fetch(roboflowUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: roboflowApiKey,
      inputs: {
        image: { type: 'base64', value: base64Image },
        classes: ['Medicine'],
      },
    }),
    signal: AbortSignal.timeout(25000),
  });

  if (!response.ok) {
    throw new BadGatewayException(`Dịch vụ Roboflow Vision phản hồi lỗi HTTP ${response.status}`);
  }

  const result = await response.json();
  return parseRoboflowResult(result);
}

/**
 * Gọi AI Service nội bộ (FastAPI) để lấy kết quả kiểm định đã lưu của 1 dòng phiếu nhập.
 */
export async function fetchInspectionRecordFromAi(id: string, itemId: string) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
    const response = await fetch(
      `${aiUrl}/api/ai/receipts/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/inspection`,
      {
        headers: {
          'X-Internal-Token': process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '',
        },
        signal: controller.signal,
      },
    );
    if (response.ok) {
      return await response.json();
    }
    return { success: false, message: 'Inspection record not found or error occurred.' };
  } catch (_) {
    return { success: false, message: 'Failed to fetch inspection record.' };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Gọi AI Service nội bộ để đếm số lượng hộp thuốc trong ảnh (timeout tùy chỉnh).
 */
export async function callInternalVisionCountBoxes(
  fileBuffer: Buffer,
  mimetype: string,
  filename: string,
  timeoutMs = 8000,
) {
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN || process.env.JWT_SECRET || '';
  const aiUrl = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
  const formData = new FormData();
  formData.append(
    'file',
    new Blob([new Uint8Array(fileBuffer)], { type: mimetype }),
    filename,
  );
  const response = await fetch(`${aiUrl}/api/ai/vision/count-boxes`, {
    method: 'POST',
    headers: { 'X-Internal-Token': internalToken },
    body: formData,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.ok) {
    return await response.json();
  }
  return null;
}

/**
 * Giải quyết nguồn ảnh kiểm định từ Mobile: multipart file, base64 hoặc URL remote.
 */
export async function resolveInspectionImage(params: {
  file?: Express.Multer.File;
  imageUrl?: string;
  imageBase64?: string;
}) {
  let fileBuffer = params.file?.buffer;
  let fileMimetype = params.file?.mimetype || 'image/jpeg';
  let fileName = params.file?.originalname || 'package.jpg';

  if (!fileBuffer && params.imageBase64 && typeof params.imageBase64 === 'string') {
    try {
      const cleanBase64 = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
      fileBuffer = Buffer.from(cleanBase64, 'base64');
      fileMimetype = 'image/jpeg';
      fileName = 'inspection.jpg';
    } catch (b64Err) {
      console.warn('Lỗi giải mã base64 ảnh kiểm định:', b64Err);
    }
  }

  if (
    !fileBuffer &&
    params.imageUrl &&
    typeof params.imageUrl === 'string' &&
    params.imageUrl.startsWith('http')
  ) {
    try {
      const imgFetch = await fetch(params.imageUrl);
      if (imgFetch.ok) {
        const arrBuf = await imgFetch.arrayBuffer();
        fileBuffer = Buffer.from(arrBuf);
        fileMimetype = imgFetch.headers.get('content-type') || 'image/jpeg';
        fileName = params.imageUrl.split('/').pop()?.split('?')[0] || 'package.jpg';
      }
    } catch (fetchErr) {
      console.warn('Lỗi tải ảnh remote cho kiểm định AI:', fetchErr);
    }
  }

  return { fileBuffer, fileMimetype, fileName };
}
