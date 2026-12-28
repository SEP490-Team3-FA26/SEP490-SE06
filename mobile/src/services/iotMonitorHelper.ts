// iotMonitorHelper.ts - Hàm thuần chuẩn hóa và đánh giá ngưỡng quan trắc nhiệt độ / độ ẩm IoT GSP trên Mobile
export interface IotTelemetryMetrics {
  temperature: number;
  humidity: number;
  dewPoint?: number;
  dew_point?: number;
  vpd?: number;
}

export interface IotTelemetryDiagnostics {
  chipTemp?: number;
  chip_temp?: number;
  wifiRssi?: number;
  wifi_rssi?: number;
  uptimeSec?: number;
  uptime_sec?: number;
  freeHeap?: number;
  free_heap?: number;
}

export interface IotTelemetryRecord {
  timestamp: number;
  seq?: number;
  deviceId?: string;
  stationName?: string;
  facilityName?: string;
  metrics: IotTelemetryMetrics;
  diagnostics?: IotTelemetryDiagnostics;
  status?: {
    alert?: boolean;
    sensorValid?: boolean;
    sensor_valid?: boolean;
  };
}

export interface IotSensorStation {
  deviceId: string;
  name: string;
  targetType: 'WAREHOUSE' | 'BRANCH';
  targetId: string;
  facilityName?: string;
  tempMin: number;
  tempMax: number;
  humMax: number;
  fireThreshold: number;
  status: string;
  online?: boolean;
  fwVersion?: string;
  lastSeenAt?: string;
  lastMetrics?: IotTelemetryMetrics;
}

export type IotMonitorSeverity = 'NORMAL' | 'GSP_WARNING' | 'FIRE_EMERGENCY' | 'OFFLINE';

export interface IotStatusEvaluation {
  severity: IotMonitorSeverity;
  label: string;
  detail: string;
  accentColor: string;
  badgeBg: string;
  borderColor: string;
  fireProgressRatio: number;
}

// Đánh giá trạng thái an toàn GSP / cảnh báo quá nhiệt / báo động hỏa hoạn khớp 100% logic Backend
export function evaluateIotStatus(
  temperature: number | null | undefined,
  humidity: number | null | undefined,
  station?: Partial<IotSensorStation> | null,
): IotStatusEvaluation {
  const tempMin = Number.isFinite(Number(station?.tempMin)) ? Number(station?.tempMin) : 15;
  const tempMax = Number.isFinite(Number(station?.tempMax)) ? Number(station?.tempMax) : 30;
  const humMax = Number.isFinite(Number(station?.humMax)) ? Number(station?.humMax) : 70;
  const fireThreshold = Number.isFinite(Number(station?.fireThreshold))
    ? Number(station?.fireThreshold)
    : 50;

  if (typeof temperature !== 'number' || !Number.isFinite(temperature)) {
    return {
      severity: 'OFFLINE',
      label: 'CHƯA CÓ TÍN HIỆU',
      detail: 'Đang chờ bản tin mTLS từ cảm biến SHT31',
      accentColor: '#64748B',
      badgeBg: '#F1F5F9',
      borderColor: '#E2E8F0',
      fireProgressRatio: 0,
    };
  }

  const safeRatio =
    fireThreshold > 0
      ? Math.max(0, Math.min(1, temperature / fireThreshold))
      : 0;

  // Ưu tiên cao nhất: Báo động hỏa hoạn (>= fireThreshold)
  if (temperature >= fireThreshold) {
    return {
      severity: 'FIRE_EMERGENCY',
      label: 'BÁO ĐỘNG HỎA HOẠN',
      detail: `Nhiệt độ ${temperature.toFixed(1)}°C vượt ngưỡng cháy ≥ ${fireThreshold}°C`,
      accentColor: '#DC2626',
      badgeBg: '#FEE2E2',
      borderColor: '#EF4444',
      fireProgressRatio: 1,
    };
  }

  // Cảnh báo vi phạm GSP (nhiệt độ ngoài [tempMin, tempMax] hoặc độ ẩm > humMax)
  const hasHum = typeof humidity === 'number' && Number.isFinite(humidity);
  if (temperature > tempMax) {
    return {
      severity: 'GSP_WARNING',
      label: 'QUÁ NHIỆT GSP',
      detail: `Nhiệt độ vượt ngưỡng an toàn > ${tempMax}°C`,
      accentColor: '#D97706',
      badgeBg: '#FEF3C7',
      borderColor: '#F59E0B',
      fireProgressRatio: safeRatio,
    };
  }
  if (temperature < tempMin) {
    return {
      severity: 'GSP_WARNING',
      label: 'NHIỆT ĐỘ THẤP GSP',
      detail: `Nhiệt độ thấp hơn ngưỡng tối thiểu < ${tempMin}°C`,
      accentColor: '#0284C7',
      badgeBg: '#E0F2FE',
      borderColor: '#38BDF8',
      fireProgressRatio: safeRatio,
    };
  }
  if (hasHum && humidity! > humMax) {
    return {
      severity: 'GSP_WARNING',
      label: 'ĐỘ ẨM CAO GSP',
      detail: `Độ ẩm ${humidity!.toFixed(1)}% vượt ngưỡng > ${humMax}%`,
      accentColor: '#D97706',
      badgeBg: '#FEF3C7',
      borderColor: '#F59E0B',
      fireProgressRatio: safeRatio,
    };
  }

  return {
    severity: 'NORMAL',
    label: 'ĐẠT CHUẨN GSP',
    detail: `Trong ngưỡng an toàn ${tempMin}–${tempMax}°C • ≤ ${humMax}%`,
    accentColor: '#059669',
    badgeBg: '#DCFCE7',
    borderColor: '#E2E8F0',
    fireProgressRatio: safeRatio,
  };
}

// Nối điểm dữ liệu realtime mới vào chuỗi lịch sử hiển thị biểu đồ (khử trùng và giới hạn số điểm)
export function appendLiveTelemetryPoint(
  history: IotTelemetryRecord[],
  incoming: IotTelemetryRecord | null | undefined,
  maxPoints: number = 30,
): IotTelemetryRecord[] {
  const safeList = Array.isArray(history) ? history : [];
  if (
    !incoming ||
    !incoming.metrics ||
    typeof incoming.metrics.temperature !== 'number' ||
    !Number.isFinite(incoming.metrics.temperature)
  ) {
    return safeList;
  }

  const normalizedTs =
    typeof incoming.timestamp === 'number' && Number.isFinite(incoming.timestamp)
      ? incoming.timestamp > 1e12
        ? Math.floor(incoming.timestamp / 1000)
        : Math.floor(incoming.timestamp)
      : Math.floor(Date.now() / 1000);

  const normalized: IotTelemetryRecord = {
    ...incoming,
    timestamp: normalizedTs,
  };

  const limit = Math.max(2, Math.floor(maxPoints));
  const last = safeList[safeList.length - 1];
  const sameSeq = Boolean(last && last.seq && normalized.seq && last.seq === normalized.seq);
  const sameTsWithoutSeq = Boolean(
    last &&
      (!last.seq || !normalized.seq) &&
      last.timestamp === normalized.timestamp,
  );
  if (sameSeq || sameTsWithoutSeq) {
    return [...safeList.slice(0, -1), normalized].slice(-limit);
  }
  return [...safeList, normalized].slice(-limit);
}

// Chuyển mốc thời gian thực của bản ghi telemetry/station sang mili-giây (không giả lập bằng Date.now())
export function resolveRecordTimestampMs(
  record?: { timestamp?: number | string } | null,
  fallbackIso?: string | null,
): number {
  const rawTs = Number(record?.timestamp);
  if (Number.isFinite(rawTs) && rawTs > 0) {
    return rawTs > 1e12 ? Math.floor(rawTs) : Math.floor(rawTs * 1000);
  }
  if (fallbackIso) {
    const parsed = Date.parse(fallbackIso);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 0;
}

// Chuẩn hóa danh sách trạm từ API /api/sensor/stations
export function normalizeStationList(raw: any): IotSensorStation[] {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
  return arr
    .filter((item: any) => item && typeof item.deviceId === 'string' && item.deviceId.trim().length > 0)
    .map((item: any) => ({
      deviceId: String(item.deviceId).trim(),
      name: String(item.name || item.deviceId),
      targetType: item.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE',
      targetId: String(item.targetId || ''),
      facilityName: item.facilityName ? String(item.facilityName) : undefined,
      tempMin: Number.isFinite(Number(item.tempMin)) ? Number(item.tempMin) : 15,
      tempMax: Number.isFinite(Number(item.tempMax)) ? Number(item.tempMax) : 30,
      humMax: Number.isFinite(Number(item.humMax)) ? Number(item.humMax) : 70,
      fireThreshold: Number.isFinite(Number(item.fireThreshold)) ? Number(item.fireThreshold) : 50,
      status: String(item.status || 'ACTIVE'),
      online: Boolean(item.online),
      fwVersion: item.fwVersion ? String(item.fwVersion) : undefined,
      lastSeenAt: item.lastSeenAt ? String(item.lastSeenAt) : undefined,
      lastMetrics: item.lastMetrics,
    }));
}

// Hiển thị chất lượng tín hiệu Wi-Fi (RSSI dBm) dễ hiểu cho vận hành
export function formatWifiRssi(rssi: number | null | undefined): string {
  if (typeof rssi !== 'number' || !Number.isFinite(rssi) || rssi === 0) return '--';
  if (rssi >= -55) return `${Math.round(rssi)} dBm (Rất tốt)`;
  if (rssi >= -70) return `${Math.round(rssi)} dBm (Ổn định)`;
  return `${Math.round(rssi)} dBm (Yếu)`;
}
