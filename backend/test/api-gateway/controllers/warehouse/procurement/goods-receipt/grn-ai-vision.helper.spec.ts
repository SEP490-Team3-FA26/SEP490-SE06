import { BadGatewayException } from '@nestjs/common';
import {
  parseRoboflowResult,
  processWithRoboflowDirectly,
  resolveInspectionImage,
} from '../../../../../../apps/api-gateway/src/controllers/warehouse/procurement/goods-receipt/grn-ai-vision.helper';

describe('grn-ai-vision.helper', () => {
  // 1. Nhóm giá trị chuẩn
  describe('[Normal Values]', () => {
    it('bóc tách đúng số lượng hộp thuốc và tọa độ phần trăm từ output Roboflow', () => {
      const result = parseRoboflowResult({
        outputs: [
          {
            annotated_image: { value: 'abc123' },
            predictions: {
              image: { width: 1000, height: 500 },
              predictions: [
                { x: 200, y: 150, width: 100, height: 100, confidence: 0.9 },
              ],
            },
          },
        ],
      });
      expect(result.success).toBe(true);
      expect(result.detectedCount).toBe(1);
      expect(result.confidence).toBe(90);
      expect(result.annotatedImage).toBe('data:image/jpeg;base64,abc123');
      expect(result.boxes[0].label).toContain('Hộp 1');
    });

    it('giải mã ảnh base64 khi không có multipart file', async () => {
      const img = await resolveInspectionImage({
        imageBase64: 'data:image/jpeg;base64,aGVsbG8=',
      });
      expect(img.fileBuffer?.toString()).toBe('hello');
      expect(img.fileMimetype).toBe('image/jpeg');
    });
  });

  // 2. Nhóm giá trị biên
  describe('[Boundary Values]', () => {
    it('trả về detectedCount = 0 khi outputs rỗng', () => {
      const result = parseRoboflowResult({ outputs: [] });
      expect(result.detectedCount).toBe(0);
      expect(result.boxes).toEqual([]);
      expect(result.annotatedImage).toBe('');
    });
  });

  // 3. Nhóm giá trị dị thường
  describe('[Abnormal Values]', () => {
    it('ném BadGatewayException khi thiếu ROBOFLOW_API_KEY', async () => {
      const prev = process.env.ROBOFLOW_API_KEY;
      delete process.env.ROBOFLOW_API_KEY;
      try {
        await expect(processWithRoboflowDirectly(Buffer.from('img'))).rejects.toThrow(
          BadGatewayException,
        );
      } finally {
        if (prev !== undefined) process.env.ROBOFLOW_API_KEY = prev;
      }
    });
  });
});
