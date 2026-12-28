// IotEnvironmentMonitorCard.tsx - Thẻ giám sát nhiệt độ, độ ẩm & ngưỡng báo cháy IoT GSP realtime (1Hz qua Socket.IO)
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Line, Polyline, Circle as SvgCircle } from 'react-native-svg';
import { ApiService } from '../../services/api.service';
import { SocketService } from '../../services/socket.service';
import {
  IotSensorStation,
  IotTelemetryRecord,
  appendLiveTelemetryPoint,
  evaluateIotStatus,
  formatWifiRssi,
  normalizeStationList,
  resolveRecordTimestampMs,
} from '../../services/iotMonitorHelper';

interface IotEnvironmentMonitorCardProps {
  facilityLabel?: string;
  compact?: boolean;
}

const CHART_WIDTH = 280;
const CHART_HEIGHT = 76;
const CHART_PAD_Y = 8;
const LIVE_FRESHNESS_MS = 12000;

export const IotEnvironmentMonitorCard: React.FC<IotEnvironmentMonitorCardProps> = ({
  facilityLabel,
  compact = false,
}) => {
  const [stations, setStations] = useState<IotSensorStation[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [latest, setLatest] = useState<IotTelemetryRecord | null>(null);
  const [history, setHistory] = useState<IotTelemetryRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(Date.now());

  const selectedDeviceIdRef = useRef<string>('');
  const lastUpdatedAtRef = useRef<number>(0);
  const requestSeqRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateLastUpdatedAt = useCallback((tsMs: number) => {
    lastUpdatedAtRef.current = tsMs;
    setLastUpdatedAt(tsMs);
  }, []);

  const activeStation = useMemo(() => {
    if (stations.length === 0) return null;
    return stations.find((s) => s.deviceId === selectedDeviceId) || stations[0];
  }, [stations, selectedDeviceId]);

  const loadStationTelemetry = useCallback(
    async (deviceId: string, reqId?: number) => {
      if (!deviceId) return;
      const activeReqId = reqId ?? ++requestSeqRef.current;

      const [latestRes, historyRecords] = await Promise.all([
        ApiService.getIotLatest(deviceId),
        ApiService.getIotHistory(deviceId, '5m'),
      ]);

      // Chặn race condition: bỏ qua kết quả cũ nếu người dùng đã chuyển sang trạm khác hoặc component đã unmount
      if (
        !mountedRef.current ||
        activeReqId !== requestSeqRef.current ||
        selectedDeviceIdRef.current !== deviceId
      ) {
        return;
      }

      if (latestRes.data?.metrics) {
        setLatest(latestRes.data);
        updateLastUpdatedAt(
          resolveRecordTimestampMs(latestRes.data, latestRes.station?.lastSeenAt),
        );
      } else if (latestRes.station?.lastMetrics) {
        const tsMs = resolveRecordTimestampMs(null, latestRes.station.lastSeenAt);
        setLatest({
          timestamp: tsMs > 0 ? Math.floor(tsMs / 1000) : 0,
          metrics: latestRes.station.lastMetrics,
        });
        updateLastUpdatedAt(tsMs);
      } else {
        setLatest(null);
        updateLastUpdatedAt(0);
      }

      if (Array.isArray(historyRecords) && historyRecords.length > 0) {
        setHistory(historyRecords.slice(-30));
      } else if (latestRes.data?.metrics) {
        setHistory([latestRes.data]);
      } else {
        setHistory([]);
      }
    },
    [updateLastUpdatedAt],
  );

  const loadAll = useCallback(async () => {
    const reqId = ++requestSeqRef.current;
    try {
      setLoading(true);
      setLoadError(null);
      const rawStations = await ApiService.getIotStations();
      if (!mountedRef.current || reqId !== requestSeqRef.current) return;

      const normalized = normalizeStationList(rawStations);
      setStations(normalized);

      if (normalized.length > 0) {
        const nextDeviceId =
          selectedDeviceIdRef.current &&
          normalized.some((s) => s.deviceId === selectedDeviceIdRef.current)
            ? selectedDeviceIdRef.current
            : normalized[0].deviceId;
        selectedDeviceIdRef.current = nextDeviceId;
        setSelectedDeviceId(nextDeviceId);
        await loadStationTelemetry(nextDeviceId, reqId);
      } else {
        selectedDeviceIdRef.current = '';
        setSelectedDeviceId('');
        setLatest(null);
        setHistory([]);
        updateLastUpdatedAt(0);
      }
    } catch (e: any) {
      if (!mountedRef.current || reqId !== requestSeqRef.current) return;
      console.warn('Lỗi tải dữ liệu cảm biến IoT:', e);
      setLoadError(e?.message || 'Không thể kết nối máy chủ quan trắc IoT');
    } finally {
      if (mountedRef.current && reqId === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [loadStationTelemetry, updateLastUpdatedAt]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Lắng nghe bản tin realtime 1Hz từ Socket.IO — CHỈ nhận khi đã chọn đúng deviceId mục tiêu
  useEffect(() => {
    const unsubscribe = SocketService.subscribe((event) => {
      if (event?.type !== 'SENSOR_TELEMETRY') return;
      const incomingId = String(event.deviceId || '').trim();
      const targetId = selectedDeviceIdRef.current;
      if (!incomingId || !targetId || incomingId !== targetId) return;

      const tempNum = Number(event.metrics?.temperature);
      const humNum = Number(event.metrics?.humidity);
      if (!Number.isFinite(tempNum)) return;

      const record: IotTelemetryRecord = {
        timestamp:
          typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)
            ? event.timestamp
            : Math.floor(Date.now() / 1000),
        seq: typeof event.seq === 'number' ? event.seq : undefined,
        deviceId: incomingId,
        stationName: event.stationName,
        facilityName: event.facilityName,
        metrics: {
          ...event.metrics,
          temperature: tempNum,
          humidity: Number.isFinite(humNum) ? humNum : 0,
        },
        diagnostics: event.diagnostics,
        status: event.status,
      };

      setLatest(record);
      setHistory((prev) => appendLiveTelemetryPoint(prev, record, 30));
      updateLastUpdatedAt(Date.now());
      setStations((prev) =>
        prev.map((s) =>
          s.deviceId === incomingId
            ? {
                ...s,
                online: true,
                lastMetrics: record.metrics,
                lastSeenAt: new Date().toISOString(),
              }
            : s,
        ),
      );
    });

    return () => {
      unsubscribe();
    };
  }, [updateLastUpdatedAt]);

  // Bộ đếm cố định 2s (deps=[] tránh tạo/hủy timer mỗi 1Hz) + đồng bộ dự phòng khi WebSocket tạm ngắt
  useEffect(() => {
    let polling = false;
    const timer = setInterval(() => {
      const now = Date.now();
      setNowTick(now);

      const targetId = selectedDeviceIdRef.current;
      if (
        !polling &&
        targetId &&
        !SocketService.connected &&
        now - lastUpdatedAtRef.current >= 6000
      ) {
        polling = true;
        const pollReqId = requestSeqRef.current;
        void ApiService.getIotLatest(targetId)
          .then((res) => {
            if (
              !mountedRef.current ||
              pollReqId !== requestSeqRef.current ||
              selectedDeviceIdRef.current !== targetId
            ) {
              return;
            }
            if (res?.data?.metrics) {
              const tsMs = resolveRecordTimestampMs(res.data, res.station?.lastSeenAt);
              setLatest(res.data);
              setHistory((prev) => appendLiveTelemetryPoint(prev, res.data, 30));
              updateLastUpdatedAt(tsMs);
            }
          })
          .finally(() => {
            polling = false;
          });
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [updateLastUpdatedAt]);

  const handleSelectStation = (deviceId: string) => {
    if (!deviceId || deviceId === selectedDeviceIdRef.current) return;
    selectedDeviceIdRef.current = deviceId;
    setSelectedDeviceId(deviceId);
    setLatest(null);
    setHistory([]);
    updateLastUpdatedAt(0);
    void loadStationTelemetry(deviceId);
  };

  const tempVal = latest?.metrics?.temperature;
  const humVal = latest?.metrics?.humidity;
  const dewPointVal = latest?.metrics?.dewPoint ?? latest?.metrics?.dew_point;
  const rssiVal = latest?.diagnostics?.wifiRssi ?? latest?.diagnostics?.wifi_rssi;
  const statusEval = evaluateIotStatus(tempVal, humVal, activeStation);
  const isLive = lastUpdatedAt > 0 && nowTick - lastUpdatedAt < LIVE_FRESHNESS_MS;

  // Tính tọa độ đường biểu đồ SVG theo nhiệt độ thực tế và ngưỡng cháy
  const chartModel = useMemo(() => {
    const points = history
      .map((r) => Number(r?.metrics?.temperature))
      .filter((v) => Number.isFinite(v));
    if (points.length < 2) return null;

    const fireThresh = activeStation?.fireThreshold ?? 50;
    const minRaw = Math.min(...points, (activeStation?.tempMin ?? 10) - 2);
    const maxRaw = Math.max(...points, fireThresh + 2);
    const span = Math.max(5, maxRaw - minRaw);

    const toY = (val: number) =>
      CHART_HEIGHT -
      CHART_PAD_Y -
      ((val - minRaw) / span) * (CHART_HEIGHT - CHART_PAD_Y * 2);

    const stepX = CHART_WIDTH / Math.max(1, points.length - 1);
    const coords = points.map((v, idx) => ({
      x: Number((idx * stepX).toFixed(1)),
      y: Number(toY(v).toFixed(1)),
    }));

    return {
      polyline: coords.map((c) => `${c.x},${c.y}`).join(' '),
      lastPoint: coords[coords.length - 1],
      fireLineY: Number(toY(fireThresh).toFixed(1)),
      minVal: Math.min(...points),
      maxVal: Math.max(...points),
    };
  }, [history, activeStation]);

  const elapsedLabel = useMemo(() => {
    if (lastUpdatedAt <= 0) return '--';
    const sec = Math.max(0, Math.floor((nowTick - lastUpdatedAt) / 1000));
    if (sec < 60) return `${sec}s trước`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}p trước`;
    return `${Math.floor(min / 60)}g trước`;
  }, [lastUpdatedAt, nowTick]);

  return (
    <View style={[styles.card, { borderColor: statusEval.borderColor }]}>
      {/* Tiêu đề & trạng thái LIVE */}
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View style={[styles.iconBox, { backgroundColor: statusEval.badgeBg }]}>
            <Ionicons
              name={
                statusEval.severity === 'FIRE_EMERGENCY'
                  ? 'flame'
                  : 'thermometer-outline'
              }
              size={18}
              color={statusEval.accentColor}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={1}>
              Giám Sát Nhiệt Độ GSP (IoT)
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {activeStation
                ? `${activeStation.name} • ${activeStation.deviceId}`
                : facilityLabel || 'Cảm biến môi trường SHT31 mTLS'}
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          <View
            style={[
              styles.livePill,
              { backgroundColor: isLive ? '#ECFDF5' : '#F1F5F9' },
            ]}
          >
            <View
              style={[
                styles.liveDot,
                { backgroundColor: isLive ? '#10B981' : '#94A3B8' },
              ]}
            />
            <Text
              style={[
                styles.liveText,
                { color: isLive ? '#047857' : '#64748B' },
              ]}
            >
              {isLive ? 'LIVE' : 'OFFLINE'}
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => void loadAll()}
            style={styles.refreshBtn}
            accessibilityLabel="Làm mới cảm biến IoT"
          >
            <Ionicons name="refresh" size={16} color="#0284C7" />
          </TouchableOpacity>
        </View>
      </View>

      {/* Bộ chọn trạm nếu cơ sở có nhiều mạch ESP32 */}
      {stations.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.stationSwitchRow}
          contentContainerStyle={{ gap: 8 }}
        >
          {stations.map((st) => {
            const active = st.deviceId === activeStation?.deviceId;
            return (
              <TouchableOpacity
                key={st.deviceId}
                onPress={() => handleSelectStation(st.deviceId)}
                style={[styles.stationPill, active && styles.stationPillActive]}
              >
                <Text
                  style={[
                    styles.stationPillText,
                    active && styles.stationPillTextActive,
                  ]}
                >
                  {st.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      {loading && !latest ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator size="small" color="#0284C7" />
          <Text style={styles.loadingText}>Đang kết nối dữ liệu cảm biến mTLS...</Text>
        </View>
      ) : loadError && stations.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons name="cloud-offline-outline" size={26} color="#D97706" />
          <Text style={styles.emptyTitle}>Mất kết nối dữ liệu cảm biến</Text>
          <Text style={styles.emptySub}>{loadError}</Text>
          <TouchableOpacity onPress={() => void loadAll()} style={styles.retryBtn}>
            <Text style={styles.retryBtnText}>Thử tải lại</Text>
          </TouchableOpacity>
        </View>
      ) : stations.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons name="hardware-chip-outline" size={26} color="#94A3B8" />
          <Text style={styles.emptyTitle}>Chưa gắn trạm cảm biến ESP32-S3</Text>
          <Text style={styles.emptySub}>
            Liên hệ Admin IT để cấp chứng chỉ X.509 cho thiết bị đo nhiệt độ tại cơ sở này.
          </Text>
        </View>
      ) : (
        <>
          {/* Thanh trạng thái GSP / Cháy */}
          <View style={[styles.statusBanner, { backgroundColor: statusEval.badgeBg }]}>
            <Ionicons
              name={
                statusEval.severity === 'FIRE_EMERGENCY'
                  ? 'warning'
                  : statusEval.severity === 'GSP_WARNING'
                  ? 'alert-circle'
                  : 'shield-checkmark'
              }
              size={15}
              color={statusEval.accentColor}
            />
            <Text style={[styles.statusLabel, { color: statusEval.accentColor }]}>
              {statusEval.label}
            </Text>
            <Text style={styles.statusDetail} numberOfLines={1}>
              • {statusEval.detail}
            </Text>
          </View>

          {/* 2 Ô Chỉ Số Chính: Nhiệt độ & Độ ẩm */}
          <View style={styles.metricsRow}>
            <View style={[styles.metricBox, { borderColor: '#E0F2FE', backgroundColor: '#F8FAFC' }]}>
              <View style={styles.metricLabelRow}>
                <Ionicons name="thermometer" size={14} color={statusEval.accentColor} />
                <Text style={styles.metricLabel}>NHIỆT ĐỘ HIỆN TẠI</Text>
              </View>
              <Text style={[styles.metricValue, { color: statusEval.accentColor }]}>
                {Number.isFinite(tempVal) ? `${(tempVal as number).toFixed(1)}°C` : '--°C'}
              </Text>
              <Text style={styles.metricThreshold}>
                GSP: {activeStation?.tempMin ?? 10}–{activeStation?.tempMax ?? 30}°C
              </Text>
            </View>

            <View style={[styles.metricBox, { borderColor: '#E0F2FE', backgroundColor: '#F8FAFC' }]}>
              <View style={styles.metricLabelRow}>
                <Ionicons name="water" size={14} color="#0284C7" />
                <Text style={styles.metricLabel}>ĐỘ ẨM KHÔNG KHÍ</Text>
              </View>
              <Text style={[styles.metricValue, { color: '#0369A1' }]}>
                {Number.isFinite(humVal) ? `${(humVal as number).toFixed(1)}%` : '--%'}
              </Text>
              <Text style={styles.metricThreshold}>
                Chuẩn GSP: ≤ {activeStation?.humMax ?? 90}%
              </Text>
            </View>
          </View>

          {/* Thanh tiến trình tới ngưỡng báo động hỏa hoạn */}
          <View style={styles.fireMeterSection}>
            <View style={styles.fireMeterHeader}>
              <Text style={styles.fireMeterLabel}>Ngưỡng kích hoạt báo cháy</Text>
              <Text style={[styles.fireMeterValue, { color: statusEval.accentColor }]}>
                {Number.isFinite(tempVal) ? `${(tempVal as number).toFixed(1)}°C` : '--'} /{' '}
                {activeStation?.fireThreshold ?? 50}°C
              </Text>
            </View>
            <View style={styles.fireBarTrack}>
              <View
                style={[
                  styles.fireBarFill,
                  {
                    width: `${Math.round(statusEval.fireProgressRatio * 100)}%`,
                    backgroundColor:
                      statusEval.severity === 'FIRE_EMERGENCY'
                        ? '#DC2626'
                        : statusEval.severity === 'GSP_WARNING'
                        ? '#F59E0B'
                        : '#0284C7',
                  },
                ]}
              />
            </View>
          </View>

          {/* Biểu đồ xu hướng nhiệt độ realtime */}
          {!compact && chartModel && (
            <View style={styles.chartContainer}>
              <View style={styles.chartHeader}>
                <Text style={styles.chartTitle}>Biến thiên nhiệt độ realtime ({history.length} mẫu)</Text>
                <Text style={styles.chartRange}>
                  Min {chartModel.minVal.toFixed(1)}°C • Max {chartModel.maxVal.toFixed(1)}°C
                </Text>
              </View>
              <Svg width="100%" height={CHART_HEIGHT} viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}>
                <Line
                  x1="0"
                  y1={chartModel.fireLineY}
                  x2={CHART_WIDTH}
                  y2={chartModel.fireLineY}
                  stroke="#EF4444"
                  strokeWidth="1"
                  strokeDasharray="4,4"
                />
                <Polyline
                  points={chartModel.polyline}
                  fill="none"
                  stroke={statusEval.accentColor}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <SvgCircle
                  cx={chartModel.lastPoint.x}
                  cy={chartModel.lastPoint.y}
                  r="4"
                  fill={statusEval.accentColor}
                />
              </Svg>
            </View>
          )}

          {/* Thông số chẩn đoán gọn */}
          <View style={styles.footerRow}>
            <Text style={styles.footerText}>
              Điểm sương: {Number.isFinite(dewPointVal) ? `${(dewPointVal as number).toFixed(1)}°C` : '--'}
            </Text>
            <Text style={styles.footerText}>Wi-Fi: {formatWifiRssi(rssiVal)}</Text>
            <Text style={styles.footerText}>{elapsedLabel}</Text>
          </View>
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1.2,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 10,
    marginRight: 8,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  subtitle: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    gap: 4,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  liveText: {
    fontSize: 10,
    fontWeight: '800',
  },
  refreshBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#F0F9FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stationSwitchRow: {
    marginBottom: 10,
  },
  stationPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
  },
  stationPillActive: {
    backgroundColor: '#0284C7',
  },
  stationPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  stationPillTextActive: {
    color: '#FFFFFF',
  },
  loadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    gap: 8,
  },
  loadingText: {
    fontSize: 12,
    color: '#64748B',
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 12,
  },
  emptyTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginTop: 6,
  },
  emptySub: {
    fontSize: 11,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 3,
  },
  retryBtn: {
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#0284C7',
  },
  retryBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    marginBottom: 10,
    gap: 5,
  },
  statusLabel: {
    fontSize: 11,
    fontWeight: '800',
  },
  statusDetail: {
    fontSize: 11,
    color: '#334155',
    flex: 1,
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
  },
  metricBox: {
    flex: 1,
    borderRadius: 12,
    padding: 11,
    borderWidth: 1,
  },
  metricLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 4,
  },
  metricLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748B',
    letterSpacing: 0.3,
  },
  metricValue: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  metricThreshold: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  fireMeterSection: {
    marginBottom: 10,
  },
  fireMeterHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  fireMeterLabel: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '600',
  },
  fireMeterValue: {
    fontSize: 11,
    fontWeight: '700',
  },
  fireBarTrack: {
    height: 7,
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
    overflow: 'hidden',
  },
  fireBarFill: {
    height: '100%',
    borderRadius: 999,
  },
  chartContainer: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 10,
  },
  chartHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  chartTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  chartRange: {
    fontSize: 10,
    color: '#64748B',
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: 8,
  },
  footerText: {
    fontSize: 11,
    color: '#64748B',
  },
});
