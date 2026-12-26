import api from '../core/api';
import { API_ENDPOINTS } from '../../constants/apiEndpoints';

export interface TelemetryMetrics {
  temperature: number;
  humidity: number;
  dewPoint?: number;
  dew_point?: number;
  vpd: number;
}

export interface TelemetryDiagnostics {
  chipTemp?: number;
  chip_temp?: number;
  cpuLoad?: number;
  cpu_load?: number;
  cpu0?: number;
  cpu1?: number;
  freeHeap?: number;
  free_heap?: number;
  uptimeSec?: number;
  uptime_sec?: number;
  wifiRssi?: number;
  wifi_rssi?: number;
}

export interface TelemetryStatus {
  alert: boolean;
  sensorValid?: boolean;
  sensor_valid?: boolean;
}

export interface TelemetryRecord {
  timestamp: number;
  seq: number;
  metrics: TelemetryMetrics;
  diagnostics: TelemetryDiagnostics;
  status: TelemetryStatus;
}

export interface SensorStation {
  _id?: string;
  deviceId: string;
  name: string;
  targetType: 'WAREHOUSE' | 'BRANCH';
  targetId: string;
  facilityName?: string;
  tempMin: number;
  tempMax: number;
  humMax: number;
  fireThreshold?: number;
  status?: 'ACTIVE' | 'REVOKED';
  isActive: boolean;
  secretKeyPrefix?: string;
  hasSecret?: boolean;
  provisionedBy?: string;
  lastSeenAt?: string;
  lastMetrics?: TelemetryMetrics;
}

export interface ProvisionIotDevicePayload {
  deviceId: string;
  name: string;
  targetType: 'WAREHOUSE' | 'BRANCH';
  targetId: string;
  facilityName?: string;
  tempMin?: number;
  tempMax?: number;
  humMax?: number;
  fireThreshold?: number;
}

export const sensorTelemetryService = {
  // Lấy chỉ số mới nhất của trạm
  async getLatest(deviceId?: string): Promise<{ success: boolean; station: SensorStation | null; data: TelemetryRecord | null }> {
    const res = await api.get(API_ENDPOINTS.SENSORS.LATEST, {
      params: deviceId ? { deviceId } : {},
    });
    return res.data;
  },

  // Lấy chuỗi dữ liệu lịch sử (5m, 1h, 24h, 7d hoặc theo khoảng thời gian quá khứ from - to)
  async getHistory(
    deviceId?: string,
    range: string = '1h',
    from?: string | number,
    to?: string | number,
  ): Promise<{
    success: boolean;
    deviceId: string;
    range: string;
    from?: number;
    to?: number;
    count: number;
    totalRaw: number;
    records: TelemetryRecord[];
  }> {
    const params: any = { range };
    if (deviceId) params.deviceId = deviceId;
    if (from !== undefined) params.from = from;
    if (to !== undefined) params.to = to;

    const res = await api.get(API_ENDPOINTS.SENSORS.HISTORY, { params });
    return res.data;
  },

  // Lấy danh sách các trạm đo trong phạm vi quyền của người dùng
  async getStations(): Promise<{ success: boolean; data: SensorStation[] }> {
    const res = await api.get(API_ENDPOINTS.SENSORS.STATIONS);
    return res.data;
  },

  // =========================================================================
  // ADMIN IT: CẤP PHÁT & QUẢN TRỊ BẢO MẬT THIẾT BỊ ESP32-S3 ĐA CƠ SỞ
  // =========================================================================
  async adminListDevices(): Promise<{ success: boolean; data: SensorStation[] }> {
    const res = await api.get(API_ENDPOINTS.SENSORS.ADMIN_DEVICES);
    return res.data;
  },

  async adminProvisionDevice(
    payload: ProvisionIotDevicePayload,
  ): Promise<{ success: boolean; message: string; data: SensorStation; deviceSecret: string }> {
    const res = await api.post(API_ENDPOINTS.SENSORS.ADMIN_DEVICES, payload);
    return res.data;
  },

  async adminUpdateDevice(
    deviceId: string,
    payload: Partial<ProvisionIotDevicePayload> & { status?: 'ACTIVE' | 'REVOKED' },
  ): Promise<{ success: boolean; message: string; data: SensorStation }> {
    const res = await api.patch(API_ENDPOINTS.SENSORS.ADMIN_DEVICE_DETAIL(deviceId), payload);
    return res.data;
  },

  async adminRotateSecret(
    deviceId: string,
  ): Promise<{ success: boolean; message: string; data: SensorStation; deviceSecret: string }> {
    const res = await api.post(API_ENDPOINTS.SENSORS.ADMIN_DEVICE_ROTATE(deviceId));
    return res.data;
  },

  async adminRevokeDevice(deviceId: string): Promise<{ success: boolean; message: string; data: SensorStation }> {
    const res = await api.post(API_ENDPOINTS.SENSORS.ADMIN_DEVICE_REVOKE(deviceId));
    return res.data;
  },

  async adminActivateDevice(deviceId: string): Promise<{ success: boolean; message: string; data: SensorStation }> {
    const res = await api.post(API_ENDPOINTS.SENSORS.ADMIN_DEVICE_ACTIVATE(deviceId));
    return res.data;
  },

  async adminDeleteDevice(deviceId: string): Promise<{ success: boolean; message: string }> {
    const res = await api.delete(API_ENDPOINTS.SENSORS.ADMIN_DEVICE_DETAIL(deviceId));
    return res.data;
  },
};
