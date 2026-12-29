/**
 * iotMonitorHelper.spec.ts - Kiểm Thử Đơn Vị Logic Giám Sát Nhiệt Độ & Độ Ẩm IoT GSP trên Mobile
 * Hệ thống Quản lý Chuỗi Nhà thuốc - WDP301 / SEP490
 * Tuân thủ Quy tắc Kẹp Bài Test 3 Nhóm Giá Trị (Normal / Boundary / Abnormal):
 * 1. [Normal Values]: Nhiệt độ/độ ẩm đạt chuẩn GSP, quá nhiệt GSP, báo động hỏa hoạn, nối bản tin realtime, chuẩn hóa danh sách trạm.
 * 2. [Boundary Values]: Giá trị sát ngưỡng tempMin=15, tempMax=30, humMax=70, fireThreshold=50 và giới hạn bộ đệm 30 điểm.
 * 3. [Abnormal Values]: Giá trị null/NaN/undefined, danh sách trạm rỗng hoặc thiếu deviceId, RSSI không hợp lệ.
 * Chú thích mã nguồn: Tiếng Việt 100% theo quy chuẩn dự án WDP301/SEP490.
 */

import {
  appendLiveTelemetryPoint,
  evaluateIotStatus,
  formatWifiRssi,
  IotSensorStation,
  IotTelemetryRecord,
  normalizeStationList,
  resolveRecordTimestampMs,
} from '../../src/services/iotMonitorHelper';

const sampleStation: IotSensorStation = {
  deviceId: 'ESP32S3_2884855FFFFC',
  name: 'CN 1',
  targetType: 'BRANCH',
  targetId: 'BR-001',
  facilityName: 'Nhà thuốc VinaPharmacy - CN1',
  tempMin: 10,
  tempMax: 30,
  humMax: 90,
  fireThreshold: 50,
  status: 'ACTIVE',
  online: true,
};

describe('iotMonitorHelper - Giám sát Nhiệt độ & Độ ẩm IoT GSP trên Mobile', () => {
  // ─── 1. [Normal Values] ──────────────────────────────────────────────────
  describe('[Normal Values] - Luồng quan trắc chuẩn', () => {
    it('Nên trả về trạng thái NORMAL khi nhiệt độ và độ ẩm nằm trong chuẩn GSP', () => {
      const res = evaluateIotStatus(24.5, 58.0, sampleStation);
      expect(res.severity).toBe('NORMAL');
      expect(res.label).toBe('ĐẠT CHUẨN GSP');
      expect(res.fireProgressRatio).toBeCloseTo(0.49, 2);
    });

    it('Nên trả về GSP_WARNING khi nhiệt độ vượt quá tempMax hoặc độ ẩm vượt humMax', () => {
      const overTemp = evaluateIotStatus(33.2, 55.0, sampleStation);
      expect(overTemp.severity).toBe('GSP_WARNING');
      expect(overTemp.label).toBe('QUÁ NHIỆT GSP');

      const overHum = evaluateIotStatus(24.0, 93.5, sampleStation);
      expect(overHum.severity).toBe('GSP_WARNING');
      expect(overHum.label).toBe('ĐỘ ẨM CAO GSP');
    });

    it('Nên trả về FIRE_EMERGENCY khi nhiệt độ vượt ngưỡng báo cháy', () => {
      const fire = evaluateIotStatus(54.8, 30.0, sampleStation);
      expect(fire.severity).toBe('FIRE_EMERGENCY');
      expect(fire.label).toBe('BÁO ĐỘNG HỎA HOẠN');
      expect(fire.fireProgressRatio).toBe(1);
    });

    it('Nên nối bản tin realtime vào lịch sử và chuẩn hóa danh sách trạm hợp lệ', () => {
      const initial: IotTelemetryRecord[] = [
        { timestamp: 1700000001, seq: 1, metrics: { temperature: 25.0, humidity: 55.0 } },
      ];
      const next = appendLiveTelemetryPoint(initial, {
        timestamp: 1700000002,
        seq: 2,
        metrics: { temperature: 26.5, humidity: 54.0 },
      });
      expect(next).toHaveLength(2);
      expect(next[1].metrics.temperature).toBe(26.5);

      const stations = normalizeStationList({
        data: [
          {
            deviceId: 'ESP32S3_2884855FFFFC',
            name: 'CN 1',
            targetType: 'BRANCH',
            targetId: 'BR-001',
            tempMin: 15,
            tempMax: 30,
            humMax: 70,
            fireThreshold: 50,
            status: 'ACTIVE',
          },
        ],
      });
      expect(stations).toHaveLength(1);
      expect(stations[0].deviceId).toBe('ESP32S3_2884855FFFFC');
      expect(formatWifiRssi(-48)).toContain('Rất tốt');
    });
  });

  // ─── 2. [Boundary Values] ────────────────────────────────────────────────
  describe('[Boundary Values] - Kiểm thử ngưỡng biên GSP & Báo cháy', () => {
    it('Nên coi nhiệt độ đúng bằng 10°C, 30°C và độ ẩm đúng bằng 90% là ĐẠT CHUẨN GSP', () => {
      expect(evaluateIotStatus(10.0, 90.0, sampleStation).severity).toBe('NORMAL');
      expect(evaluateIotStatus(30.0, 90.0, sampleStation).severity).toBe('NORMAL');
    });

    it('Nên kích hoạt FIRE_EMERGENCY ngay tại biên nhiệt độ bằng đúng 50.0°C (toán tử >=)', () => {
      const res = evaluateIotStatus(50.0, 50.0, sampleStation);
      expect(res.severity).toBe('FIRE_EMERGENCY');
      expect(res.fireProgressRatio).toBe(1);
    });

    it('Nên giới hạn độ dài lịch sử tối đa maxPoints và khử trùng gói cùng seq', () => {
      let list: IotTelemetryRecord[] = [];
      for (let i = 1; i <= 35; i++) {
        list = appendLiveTelemetryPoint(
          list,
          { timestamp: 1700000000 + i, seq: i, metrics: { temperature: 20 + i * 0.5, humidity: 55 } },
          30,
        );
      }
      expect(list).toHaveLength(30);
      expect(list[0].seq).toBe(6);

      const deduped = appendLiveTelemetryPoint(
        list,
        { timestamp: 1700000099, seq: 35, metrics: { temperature: 40.0, humidity: 50 } },
        30,
      );
      expect(deduped).toHaveLength(30);
      expect(deduped[deduped.length - 1].metrics.temperature).toBe(40.0);

      // Khử trùng theo timestamp khi bản ghi lịch sử không có seq
      const noSeqBase: IotTelemetryRecord[] = [
        { timestamp: 1700000500, metrics: { temperature: 25.0, humidity: 55 } },
      ];
      const noSeqDup = appendLiveTelemetryPoint(noSeqBase, {
        timestamp: 1700000500,
        metrics: { temperature: 25.2, humidity: 55 },
      });
      expect(noSeqDup).toHaveLength(1);
      expect(noSeqDup[0].metrics.temperature).toBe(25.2);
    });

    it('Nên giải mã chính xác mốc thời gian bản ghi sang ms để không báo LIVE giả cho cảm biến offline', () => {
      expect(resolveRecordTimestampMs({ timestamp: 1700000000 })).toBe(1700000000000);
      expect(resolveRecordTimestampMs({ timestamp: 1700000000123 })).toBe(1700000000123);
      expect(resolveRecordTimestampMs(null, '2026-12-28T10:00:00.000Z')).toBe(
        Date.parse('2026-12-28T10:00:00.000Z'),
      );
      expect(resolveRecordTimestampMs(null, null)).toBe(0);
    });
  });

  // ─── 3. [Abnormal Values] ────────────────────────────────────────────────
  describe('[Abnormal Values] - Dữ liệu rỗng, thiếu trường hoặc ngoại lệ', () => {
    it('Nên trả về OFFLINE an toàn khi nhiệt độ là null, undefined hoặc NaN', () => {
      expect(evaluateIotStatus(null, 50, sampleStation).severity).toBe('OFFLINE');
      expect(evaluateIotStatus(undefined, undefined, null).severity).toBe('OFFLINE');
      expect(evaluateIotStatus(Number.NaN, 50, sampleStation).severity).toBe('OFFLINE');
    });

    it('Nên bỏ qua bản tin lỗi thiếu metrics và lọc bỏ trạm thiếu deviceId', () => {
      const base: IotTelemetryRecord[] = [
        { timestamp: 1700000001, seq: 1, metrics: { temperature: 25.0, humidity: 55.0 } },
      ];
      expect(appendLiveTelemetryPoint(base, null)).toEqual(base);
      expect(
        appendLiveTelemetryPoint(base, {
          timestamp: 1700000002,
          metrics: { temperature: Number.NaN, humidity: 50 },
        }),
      ).toEqual(base);

      const cleaned = normalizeStationList([null, {}, { deviceId: '   ' }, { deviceId: 'DEV_01' }]);
      expect(cleaned).toHaveLength(1);
      expect(cleaned[0].deviceId).toBe('DEV_01');
      expect(formatWifiRssi(0)).toBe('--');
      expect(formatWifiRssi(undefined)).toBe('--');
    });
  });
});
