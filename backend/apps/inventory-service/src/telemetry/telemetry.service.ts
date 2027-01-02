import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SensorTelemetry } from './schemas/sensor-telemetry.schema';

export interface VerifiedStationMeta {
  targetType: 'WAREHOUSE' | 'BRANCH';
  targetId: string;
  tempMin?: number;
  tempMax?: number;
  humMax?: number;
  fireThreshold?: number;
}

/**
 * Dịch vụ lưu trữ và truy vấn chuỗi thời gian (Time-Series) cảm biến GSP.
 * Kiến trúc Single Source of Truth:
 * - Danh mục & trạng thái thiết bị (`sensor_stations`) do API Gateway sở hữu duy nhất.
 * - `inventory-service` chỉ lưu và truy vấn `sensor_telemetries` dựa trên `stationMeta`
 *   và `deviceId` đã được API Gateway xác thực (triệt tiêu hoàn toàn split-brain DB).
 */
@Injectable()
export class TelemetryService implements OnModuleInit {
  private readonly logger = new Logger(TelemetryService.name);

  // Bộ nhớ đệm ghi nhận mốc thời gian lưu MongoDB gần nhất của từng trạm
  private readonly lastSavedMap = new Map<string, number>();

  // Ghi nhận trạng thái cảnh báo, cháy và boot gần nhất để không bỏ sót mốc chuyển trạng thái / sự cố cháy / reboot
  private readonly lastAlertMap = new Map<string, boolean>();
  private readonly lastFireMap = new Map<string, boolean>();
  private readonly lastBootMap = new Map<string, number>();

  constructor(
    @InjectModel(SensorTelemetry.name)
    private readonly telemetryModel: Model<SensorTelemetry>,
  ) {}

  async onModuleInit() {
    try {
      await this.telemetryModel.syncIndexes();
      this.logger.log('Đã đồng bộ indexes và TTL cho SensorTelemetry thành công');
    } catch (err) {
      this.logger.warn(`Lỗi khi syncIndexes telemetry: ${err?.message || err}`);
    }
  }

  // =========================================================================
  // XỬ LÝ INGESTION TỪ KAFKA (TIN CẬY stationMeta ĐÃ XÁC THỰC TỪ API GATEWAY)
  // =========================================================================
  async handleIngestEvent(payload: {
    deviceId: string;
    isBatch: boolean;
    forcePersist?: boolean;
    record?: any;
    records?: any[];
    stationMeta?: VerifiedStationMeta;
    receivedAt: string;
  }) {
    const { deviceId, isBatch, forcePersist, record, records, stationMeta } = payload || ({} as any);
    if (!deviceId || typeof deviceId !== 'string' || deviceId.length > 40) return;

    // Fail-closed: tuyệt đối từ chối gói tin không kèm stationMeta hợp lệ từ Gateway
    if (!stationMeta || !stationMeta.targetType || !stationMeta.targetId) {
      this.logger.warn(
        `[Telemetry-SEC] Tu choi luu telemetry thieu stationMeta da xac thuc tu Gateway: ${deviceId}`,
      );
      return;
    }

    // Chống rò rỉ bộ nhớ RAM
    if (this.lastSavedMap.size > 500) this.lastSavedMap.clear();
    if (this.lastAlertMap.size > 500) this.lastAlertMap.clear();
    if (this.lastFireMap.size > 500) this.lastFireMap.clear();
    if (this.lastBootMap.size > 500) this.lastBootMap.clear();

    const items = isBatch ? records || [] : record ? [record] : [];
    if (items.length === 0) return;

    const targetType: 'WAREHOUSE' | 'BRANCH' =
      stationMeta.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE';
    const targetId = String(stationMeta.targetId || 'CENTRAL_WH').trim();
    const tempMin = Number(stationMeta.tempMin ?? 15.0);
    const tempMax = Number(stationMeta.tempMax ?? 30.0);
    const humMax = Number(stationMeta.humMax ?? 70.0);
    const fireThreshold = Number(stationMeta.fireThreshold ?? 50.0);

    const docs = items.map((item) => {
      const ts = Number(item.timestamp) || Math.floor(Date.now() / 1000);
      const temp = Number(item.metrics?.temperature ?? 0);
      const hum = Number(item.metrics?.humidity ?? 0);
      const isGspViolated =
        temp > tempMax || temp < tempMin || hum > humMax || temp >= fireThreshold;

      return {
        deviceId,
        targetType,
        targetId,
        timestamp: ts,
        measuredAt: new Date(ts * 1000),
        seq: Number(item.seq) || 0,
        metrics: {
          temperature: temp,
          humidity: hum,
          dewPoint: Number(item.metrics?.dew_point ?? item.metrics?.dewPoint ?? 0),
          vpd: Number(item.metrics?.vpd ?? 0),
        },
        diagnostics: {
          chipTemp: Number(item.diagnostics?.chip_temp ?? item.diagnostics?.chipTemp ?? 0),
          cpuLoad: Number(item.diagnostics?.cpu_load ?? item.diagnostics?.cpuLoad ?? 0),
          cpu0: Number(item.diagnostics?.cpu0 ?? 0),
          cpu1: Number(item.diagnostics?.cpu1 ?? 0),
          freeHeap: Number(item.diagnostics?.free_heap ?? item.diagnostics?.freeHeap ?? 0),
          uptimeSec: Number(item.diagnostics?.uptime_sec ?? item.diagnostics?.uptimeSec ?? 0),
          wifiRssi: Number(item.diagnostics?.wifi_rssi ?? item.diagnostics?.wifiRssi ?? 0),
        },
        status: {
          alert: Boolean(item.status?.alert || isGspViolated),
          sensorValid:
            item.status?.sensor_valid !== undefined ? Boolean(item.status?.sensor_valid) : true,
        },
      };
    });

    const latestDoc = docs[docs.length - 1];

    if (latestDoc.metrics.temperature >= fireThreshold) {
      this.logger.error(
        `[FIRE EMERGENCY] Trạm ${deviceId} (${targetType}:${targetId}) vượt ngưỡng cháy (${fireThreshold}°C)! Nhiệt độ: ${latestDoc.metrics.temperature}°C, Độ ẩm: ${latestDoc.metrics.humidity}%`,
      );
    } else if (latestDoc.status.alert) {
      // Vi phạm GSP thông thường chỉ ghi mức debug (ẩn trên Production) để tránh spam log; dữ liệu vẫn lưu MongoDB đầy đủ
      this.logger.debug(
        `[GSP VIOLATION] Trạm ${deviceId} (${targetType}:${targetId}) vượt ngưỡng! Nhiệt độ: ${latestDoc.metrics.temperature}°C, Độ ẩm: ${latestDoc.metrics.humidity}%`,
      );
    }

    try {
      if (isBatch) {
        // Giãn cách lưu trữ cho batch offline giống luồng online (60s bình thường, 30s khi cảnh báo, luôn giữ điểm chuyển trạng thái & điểm cuối)
        // để tránh 1 giờ mất mạng ở tần suất 1Hz ghi phình 3.600 document vào MongoDB
        let lastBatchSaved = this.lastSavedMap.get(deviceId) || 0;
        let lastBatchAlert = this.lastAlertMap.get(deviceId);
        const docsToPersist = docs.filter((doc, idx) => {
          const isLast = idx === docs.length - 1;
          const isAlertTransition =
            lastBatchAlert !== undefined && lastBatchAlert !== doc.status.alert;
          const interval = doc.status.alert ? 30 : 60;
          const shouldKeep =
            isLast || isAlertTransition || doc.timestamp - lastBatchSaved >= interval;
          if (shouldKeep) {
            lastBatchSaved = doc.timestamp;
            lastBatchAlert = doc.status.alert;
          }
          return shouldKeep;
        });

        if (docsToPersist.length > 0) {
          await this.telemetryModel.insertMany(docsToPersist, { ordered: false });
          this.lastSavedMap.set(deviceId, lastBatchSaved);
          if (lastBatchAlert !== undefined) {
            this.lastAlertMap.set(deviceId, lastBatchAlert);
          }
          this.logger.log(
            `[Storage-Batch] Đã lưu ${docsToPersist.length}/${docs.length} bản ghi offline từ ${deviceId} vào MongoDB`,
          );
        }
      } else {
        const lastSaved = this.lastSavedMap.get(deviceId) || 0;
        const lastAlert = this.lastAlertMap.get(deviceId);
        const lastFire = this.lastFireMap.get(deviceId);
        const lastBoot = this.lastBootMap.get(deviceId);
        const currentBoot = Number(record?.boot ?? 0);
        const isFire = latestDoc.metrics.temperature >= fireThreshold;
        const isAlertTransition = lastAlert !== undefined && lastAlert !== latestDoc.status.alert;
        const isFireTransition = lastFire !== undefined && lastFire !== isFire;
        const isBootTransition = lastBoot !== undefined && lastBoot !== currentBoot;
        const interval = isFire ? 10 : latestDoc.status.alert ? 30 : 60;
        const shouldPersist =
          Boolean(forcePersist) ||
          isAlertTransition ||
          isFireTransition ||
          isBootTransition ||
          latestDoc.timestamp - lastSaved >= interval;

        if (shouldPersist) {
          await this.telemetryModel.create(latestDoc);
          this.lastSavedMap.set(deviceId, latestDoc.timestamp);
          this.lastAlertMap.set(deviceId, latestDoc.status.alert);
          this.lastFireMap.set(deviceId, isFire);
          this.lastBootMap.set(deviceId, currentBoot);
          this.logger.log(
            `[Storage-${interval}s] Đã lưu mốc quan trắc (${latestDoc.metrics.temperature}°C - ${latestDoc.metrics.humidity}%) từ ${deviceId} vào MongoDB`,
          );
        }
      }
    } catch (err) {
      this.logger.error(`Lỗi lưu telemetry từ ${deviceId} vào MongoDB:`, err?.message || err);
    }
  }

  // =========================================================================
  // API TRUY VẤN: LẤY CHỈ SỐ MỚI NHẤT (FAIL-CLOSED KHI THIẾU deviceId)
  // =========================================================================
  async getLatest(deviceId?: string, trustedByGateway?: boolean) {
    const cleanId = String(deviceId || '').trim();
    if (!cleanId || !trustedByGateway) {
      return {
        success: false,
        forbidden: true,
        message: 'Yêu cầu deviceId đã được API Gateway xác thực quyền truy cập',
      };
    }

    const latestTelemetry = await this.telemetryModel
      .findOne({ deviceId: cleanId })
      .sort({ timestamp: -1 })
      .lean();

    return {
      success: true,
      deviceId: cleanId,
      data: latestTelemetry || null,
    };
  }

  // =========================================================================
  // API TRUY VẤN: LẤY LỊCH SỬ CHUỖI THỜI GIAN (FAIL-CLOSED KHI THIẾU deviceId)
  // =========================================================================
  async getHistory(
    deviceId?: string,
    range: string = '1h',
    from?: string | number,
    to?: string | number,
    trustedByGateway?: boolean,
  ) {
    const cleanId = String(deviceId || '').trim();
    if (!cleanId || !trustedByGateway) {
      return {
        success: false,
        forbidden: true,
        message: 'Yêu cầu deviceId đã được API Gateway xác thực quyền truy cập',
      };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let fromSec: number;
    let toSec: number = nowSec;

    if (from !== undefined && from !== null && String(from).trim().length > 0) {
      if (typeof from === 'number') {
        fromSec = from;
      } else if (!isNaN(Number(from))) {
        fromSec = Number(from);
      } else {
        const parsed = Math.floor(new Date(from).getTime() / 1000);
        fromSec = !isNaN(parsed) ? parsed : nowSec - 3600;
      }

      if (to !== undefined && to !== null && String(to).trim().length > 0) {
        if (typeof to === 'number') {
          toSec = to;
        } else if (!isNaN(Number(to))) {
          toSec = Number(to);
        } else {
          const parsed = Math.floor(new Date(to).getTime() / 1000);
          toSec = !isNaN(parsed) ? parsed : nowSec;
        }
      }
    } else {
      if (range === '5m') {
        fromSec = nowSec - 300;
      } else if (range === '1h') {
        fromSec = nowSec - 3600;
      } else if (range === '24h') {
        fromSec = nowSec - 86400;
      } else if (range === '7d') {
        fromSec = nowSec - 7 * 86400;
      } else {
        fromSec = nowSec - 3600;
      }
    }

    if (isNaN(fromSec)) fromSec = nowSec - 3600;
    if (isNaN(toSec)) toSec = nowSec;
    if (fromSec > toSec) {
      const temp = fromSec;
      fromSec = toSec;
      toSec = temp;
    }

    // Khống chế dải truy vấn tối đa 7 ngày chống nghẽn DB
    const maxWindowSec = 7 * 86400;
    if (toSec - fromSec > maxWindowSec) {
      fromSec = toSec - maxWindowSec;
    }

    const records = await this.telemetryModel
      .find({
        deviceId: cleanId,
        timestamp: { $gte: fromSec, $lte: toSec },
      })
      .sort({ timestamp: 1 })
      .limit(3000)
      .select('timestamp metrics diagnostics status seq -_id')
      .lean();

    let result = records;
    if (records.length > 500) {
      const step = Math.ceil(records.length / 300);
      result = records.filter((r, idx) => idx % step === 0 || r.status?.alert === true);
    }

    return {
      success: true,
      deviceId: cleanId,
      range,
      from: fromSec,
      to: toSec,
      count: result.length,
      totalRaw: records.length,
      records: result,
    };
  }
}
