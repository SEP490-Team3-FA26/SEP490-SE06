import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SensorTelemetry } from './schemas/sensor-telemetry.schema';
import { SensorStation } from './schemas/sensor-station.schema';

@Injectable()
export class TelemetryService implements OnModuleInit {
  private readonly logger = new Logger(TelemetryService.name);

  // Bộ nhớ đệm ghi nhận mốc thời gian lưu MongoDB gần nhất của từng trạm
  private readonly lastSavedMap = new Map<string, number>();

  // Ghi nhận trạng thái cảnh báo gần nhất để phát hiện mốc chuyển đổi trạng thái (State Transition)
  private readonly lastAlertMap = new Map<string, boolean>();

  // Bộ nhớ đệm cấu hình trạm trong RAM (TTL 30s) để phản ánh nhanh khi Admin IT đổi cơ sở hoặc thu hồi
  private readonly stationCache = new Map<string, { station: any; cachedAt: number }>();

  // Mốc thời gian cập nhật sensor_stations gần nhất (giãn cách tối thiểu 15s để giảm tải DB)
  private readonly lastStationUpdateMap = new Map<string, number>();

  constructor(
    @InjectModel(SensorTelemetry.name)
    private readonly telemetryModel: Model<SensorTelemetry>,
    @InjectModel(SensorStation.name)
    private readonly stationModel: Model<SensorStation>,
  ) {}

  async onModuleInit() {
    try {
      await Promise.all([
        this.telemetryModel.syncIndexes(),
        this.stationModel.syncIndexes(),
      ]);
      this.logger.log('Đã đồng bộ indexes và TTL cho Telemetry và SensorStation thành công');
    } catch (err) {
      this.logger.warn(`Lỗi khi syncIndexes telemetry: ${err?.message || err}`);
    }
  }

  // Đồng bộ trạm ESP32 từ Admin IT (API Gateway) sang Inventory DB để hoạt động nhất quán cả khi tách DB riêng
  async handleStationSynced(payload: any) {
    const deviceId = String(payload?.deviceId || '').trim();
    if (!deviceId) return;
    await this.stationModel.updateOne(
      { deviceId },
      {
        $set: {
          name: payload.name || `Trạm Quan Trắc GSP (${deviceId})`,
          targetType: payload.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE',
          targetId: payload.targetId || 'CENTRAL_WH',
          facilityName: payload.facilityName || 'Kho Tổng Trung Tâm',
          tempMin: Number(payload.tempMin ?? 15.0),
          tempMax: Number(payload.tempMax ?? 30.0),
          humMax: Number(payload.humMax ?? 70.0),
          fireThreshold: Number(payload.fireThreshold ?? 50.0),
          status: payload.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE',
          isActive: payload.status ? payload.status === 'ACTIVE' : payload.isActive !== false,
          secretKeyPrefix: payload.secretKeyPrefix,
          provisionedBy: payload.provisionedBy,
        },
      },
      { upsert: true },
    );
    this.stationCache.delete(deviceId);
    this.logger.log(`[Station-Sync] Da dong bo cau hinh tram ${deviceId} (${payload.targetType}:${payload.targetId})`);
  }

  async handleStationDeleted(deviceId?: string) {
    if (!deviceId) return;
    await this.stationModel.deleteOne({ deviceId });
    this.stationCache.delete(deviceId);
    this.logger.log(`[Station-Sync] Da xoa tram ${deviceId} khoi Inventory DB`);
  }

  // Xây dựng bộ lọc cô lập cơ sở theo Role & BranchId (Fail-Closed 100%, Chống IDOR/BOLA)
  private buildScopeFilter(userRole?: string, userBranchId?: string): Record<string, any> | null {
    const role = String(userRole || '').toLowerCase().trim();
    if (!role) {
      return null; // Fail-closed: từ chối nếu thiếu role
    }
    if (role === 'admin' || role === 'director' || role === 'head_branch') {
      return {};
    }
    if (role === 'warehouse' || role === 'warehouse_manager' || role === 'warehouse_staff') {
      return { targetType: 'WAREHOUSE' };
    }
    if (role === 'branch' || role === 'pharmacist') {
      if (!userBranchId) {
        return null;
      }
      return { targetType: 'BRANCH', targetId: String(userBranchId).trim() };
    }
    return null;
  }

  // Kiểm tra 1 trạm cụ thể có nằm trong phạm vi quyền của user hiện tại hay không (Fail-Closed)
  private isStationAllowedForUser(
    station: any,
    userRole?: string,
    userBranchId?: string,
  ): boolean {
    const role = String(userRole || '').toLowerCase().trim();
    if (!role) return false;
    if (role === 'admin' || role === 'director' || role === 'head_branch') {
      return true;
    }
    if (role === 'warehouse' || role === 'warehouse_manager' || role === 'warehouse_staff') {
      return (station?.targetType || 'WAREHOUSE') === 'WAREHOUSE';
    }
    if (role === 'branch' || role === 'pharmacist') {
      if (!userBranchId) return false;
      return (
        station?.targetType === 'BRANCH' &&
        String(station?.targetId || '').trim() === String(userBranchId).trim()
      );
    }
    return false;
  }

  // =========================================================================
  // XỬ LÝ INGESTION TỪ KAFKA (CHỈ NHẬN TRẠM ĐÃ ĐƯỢC ADMIN IT CẤP PHÁT & ACTIVE)
  // =========================================================================
  async handleIngestEvent(payload: {
    deviceId: string;
    isBatch: boolean;
    record?: any;
    records?: any[];
    receivedAt: string;
  }) {
    const { deviceId, isBatch, record, records } = payload;
    if (!deviceId || typeof deviceId !== 'string' || deviceId.length > 40) return;

    // Chống rò rỉ bộ nhớ RAM
    if (this.stationCache.size > 100) this.stationCache.clear();
    if (this.lastSavedMap.size > 100) this.lastSavedMap.clear();
    if (this.lastAlertMap.size > 100) this.lastAlertMap.clear();
    if (this.lastStationUpdateMap.size > 100) this.lastStationUpdateMap.clear();

    const nowMs = Date.now();

    // 1. Tra cứu trạm đã được Admin IT cấp phát (TUYỆT ĐỐI KHÔNG tự động tạo trạm lạ)
    const stationEntry = this.stationCache.get(deviceId);
    let station = stationEntry?.station;

    if (!stationEntry || nowMs - stationEntry.cachedAt > 30000) {
      station = await this.stationModel
        .findOne({ deviceId })
        .select('-secretEncrypted')
        .lean();
      this.stationCache.set(deviceId, { station: station || null, cachedAt: nowMs });
    }

    if (!station) {
      this.logger.warn(
        `[Telemetry-SEC] Tu choi luu du lieu tu thiet bi chua cap phat: ${deviceId}`,
      );
      return;
    }

    if (station.status === 'REVOKED' || station.isActive === false) {
      this.logger.warn(
        `[Telemetry-SEC] Tu choi luu du lieu tu thiet bi da bi thu hoi: ${deviceId}`,
      );
      return;
    }

    const items = isBatch ? (records || []) : (record ? [record] : []);
    if (items.length === 0) return;

    // 2. Chuyển đổi dữ liệu sang định dạng MongoDB Document
    const docs = items.map((item) => {
      const ts = Number(item.timestamp) || Math.floor(Date.now() / 1000);
      const temp = Number(item.metrics?.temperature ?? 0);
      const hum = Number(item.metrics?.humidity ?? 0);

      const tempMax = Number(station.tempMax ?? 30.0);
      const humMax = Number(station.humMax ?? 70.0);
      const fireThreshold = Number(station.fireThreshold ?? 50.0);
      const isGspViolated = temp > tempMax || hum > humMax || temp >= fireThreshold;

      return {
        deviceId,
        targetType: station.targetType || 'WAREHOUSE',
        targetId: station.targetId || 'CENTRAL_WH',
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
          sensorValid: item.status?.sensor_valid !== undefined ? Boolean(item.status?.sensor_valid) : true,
        },
      };
    });

    const latestDoc = docs[docs.length - 1];

    // 3. Cập nhật trạng thái trạm cảm biến (giãn cách tối thiểu 15s để tránh đập DB mỗi giây)
    const lastStationUpdate = this.lastStationUpdateMap.get(deviceId) || 0;
    if (nowMs - lastStationUpdate >= 15000) {
      this.lastStationUpdateMap.set(deviceId, nowMs);
      this.stationModel
        .updateOne(
          { deviceId },
          {
            $set: {
              lastSeenAt: new Date(),
              lastMetrics: latestDoc.metrics,
            },
          },
        )
        .catch((err) => this.logger.warn(`Lỗi cập nhật trạm ${deviceId}: ${err?.message}`));
    }

    if (latestDoc.status.alert) {
      this.logger.warn(
        `[GSP VIOLATION] Trạm ${deviceId} (${station.targetType}:${station.targetId}) vượt ngưỡng! Nhiệt độ: ${latestDoc.metrics.temperature}°C, Độ ẩm: ${latestDoc.metrics.humidity}%`,
      );
    }

    // 4. Cơ chế lưu trữ MongoDB thông minh
    try {
      if (isBatch) {
        await this.telemetryModel.insertMany(docs, { ordered: false });
        this.logger.log(`[Storage-Batch] Đã lưu ${docs.length} bản ghi offline từ ${deviceId} vào MongoDB`);
      } else {
        const lastSaved = this.lastSavedMap.get(deviceId) || 0;
        const lastAlert = this.lastAlertMap.get(deviceId);
        const isAlertTransition = lastAlert !== undefined && lastAlert !== latestDoc.status.alert;
        const interval = latestDoc.status.alert ? 30 : 60;
        const shouldPersist = isAlertTransition || latestDoc.timestamp - lastSaved >= interval;

        if (shouldPersist) {
          await this.telemetryModel.create(latestDoc);
          this.lastSavedMap.set(deviceId, latestDoc.timestamp);
          this.lastAlertMap.set(deviceId, latestDoc.status.alert);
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
  // XÁC ĐỊNH DEVICE ID MỤC TIÊU TRONG PHẠM VI QUYỀN CỦA NGƯỜI DÙNG
  // =========================================================================
  private async resolveAuthorizedStation(
    deviceId?: string,
    userRole?: string,
    userBranchId?: string,
  ): Promise<{ forbidden?: boolean; station?: any; targetDeviceId?: string }> {
    const scopeFilter = this.buildScopeFilter(userRole, userBranchId);
    if (scopeFilter === null) {
      return { forbidden: true };
    }

    if (deviceId && deviceId.trim().length > 0) {
      const requestedId = deviceId.trim();
      const station = await this.stationModel
        .findOne({ deviceId: requestedId })
        .select('-secretEncrypted')
        .lean();

      if (station && !this.isStationAllowedForUser(station, userRole, userBranchId)) {
        return { forbidden: true };
      }

      // Nếu user thuộc chi nhánh / kho mà trạm chưa tồn tại trong scope -> chặn luôn để tránh dò deviceId
      if (!station && userRole && !['admin', 'director', 'head_branch'].includes(String(userRole).toLowerCase())) {
        return { forbidden: true };
      }

      return { station: station || null, targetDeviceId: requestedId };
    }

    // Không truyền deviceId -> chọn trạm active gần nhất trong ĐÚNG phạm vi cơ sở của user
    const latestStation = await this.stationModel
      .findOne({ ...scopeFilter, isActive: { $ne: false } })
      .select('-secretEncrypted')
      .sort({ lastSeenAt: -1, updatedAt: -1 })
      .lean();

    if (latestStation?.deviceId) {
      return { station: latestStation, targetDeviceId: latestStation.deviceId };
    }

    return { station: null, targetDeviceId: undefined };
  }

  // =========================================================================
  // API TRUY VẤN: LẤY CHỈ SỐ MỚI NHẤT (CÔ LẬP THEO CƠ SỞ)
  // =========================================================================
  async getLatest(deviceId?: string, userRole?: string, userBranchId?: string) {
    const resolved = await this.resolveAuthorizedStation(deviceId, userRole, userBranchId);
    if (resolved.forbidden) {
      return {
        success: false,
        forbidden: true,
        message: 'Bạn không có quyền xem dữ liệu trạm cảm biến của cơ sở khác',
      };
    }

    if (!resolved.targetDeviceId) {
      return {
        success: true,
        station: null,
        data: null,
      };
    }

    const latestTelemetry = await this.telemetryModel
      .findOne({ deviceId: resolved.targetDeviceId })
      .sort({ timestamp: -1 })
      .lean();

    return {
      success: true,
      station: resolved.station,
      data: latestTelemetry || null,
    };
  }

  // =========================================================================
  // API TRUY VẤN: LẤY LỊCH SỬ CHUỖI THỜI GIAN (CÔ LẬP THEO CƠ SỞ)
  // =========================================================================
  async getHistory(
    deviceId?: string,
    range: string = '1h',
    from?: string | number,
    to?: string | number,
    userRole?: string,
    userBranchId?: string,
  ) {
    const resolved = await this.resolveAuthorizedStation(deviceId, userRole, userBranchId);
    if (resolved.forbidden) {
      return {
        success: false,
        forbidden: true,
        message: 'Bạn không có quyền xem lịch sử cảm biến của cơ sở khác',
      };
    }

    const targetDeviceId = resolved.targetDeviceId;
    if (!targetDeviceId) {
      return {
        success: true,
        deviceId: '',
        range,
        from: 0,
        to: 0,
        count: 0,
        totalRaw: 0,
        records: [],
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

    const query: any = {
      deviceId: targetDeviceId,
      timestamp: { $gte: fromSec, $lte: toSec },
    };

    const records = await this.telemetryModel
      .find(query)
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
      deviceId: targetDeviceId,
      range,
      from: fromSec,
      to: toSec,
      count: result.length,
      totalRaw: records.length,
      records: result,
    };
  }

  // =========================================================================
  // API TRUY VẤN: DANH SÁCH TRẠM CẢM BIẾN TRONG PHẠM VI QUYỀN (KHÔNG LỘ SECRET)
  // =========================================================================
  async getStations(userRole?: string, userBranchId?: string) {
    const scopeFilter = this.buildScopeFilter(userRole, userBranchId);
    if (scopeFilter === null) {
      return { success: true, data: [] };
    }

    const stations = await this.stationModel
      .find(scopeFilter)
      .select('-secretEncrypted')
      .sort({ createdAt: -1 })
      .lean();
    return {
      success: true,
      data: stations,
    };
  }
}
