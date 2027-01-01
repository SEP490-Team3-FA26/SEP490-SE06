import React, { useState, useEffect, useMemo, useRef } from "react";
import { Loader2, 
  Thermometer,
  Droplets,
  Gauge,
  CloudFog,
  Cpu,
  Wifi,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Activity,
  Layers,
  Radio,
  Bell,
  Flame,
  X,
  Calendar,
  Download,
  History,
  ChevronLeft,
  ChevronRight,
  Filter,
  Database,
} from "lucide-react";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from "recharts";
import {
  sensorTelemetryService,
  TelemetryRecord,
  SensorStation,
} from "../../services/inventory/sensorTelemetry.service";
import { useSocket } from "../../hooks/useSocket";
import api from "../../services/core/api";

// ── COMPONENT MINI SPARKLINE CANVAS (SIÊU NHẸ, 60 FPS, 0% CPU OVERHEAD) ──
interface SparklineCanvasProps {
  data: number[];
  color: string;
  height?: number;
  minRange?: number;
}

const SparklineCanvas: React.FC<SparklineCanvasProps> = React.memo(
  ({ data, color, height = 40, minRange = 1.0 }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const width = canvas.offsetWidth || 140;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const validData = data.filter((v) => v !== null && v !== undefined && !isNaN(v));
      if (validData.length < 2) return;

      const min = Math.min(...validData);
      const max = Math.max(...validData);
      const diff = max - min;
      // Dùng effectiveRange để tránh dao động siêu nhỏ (ví dụ 0.01) bị phóng to thành sóng vuông
      const effectiveRange = Math.max(diff, minRange);
      const mid = (min + max) / 2;
      const plotMin = mid - effectiveRange / 2;
      const plotMax = mid + effectiveRange / 2;
      const range = plotMax - plotMin === 0 ? 1 : plotMax - plotMin;
      const padding = 3;

      const step = width / (validData.length - 1);

      ctx.beginPath();
      validData.forEach((val, i) => {
        const x = i * step;
        const y = height - padding - ((val - plotMin) / range) * (height - padding * 2);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = "round";
      ctx.stroke();

      // Dải gradient nhẹ dưới đường biểu đồ
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, 0, 0, height);
      grad.addColorStop(0, `${color}25`);
      grad.addColorStop(1, `${color}00`);
      ctx.fillStyle = grad;
      ctx.fill();
    }, [data, color, height, minRange]);

    return <canvas ref={canvasRef} className="w-full h-10 pointer-events-none" />;
  }
);

// Kiểu loại 8 chỉ số theo dõi
export type MetricKey =
  | "temperature"
  | "humidity"
  | "dewPoint"
  | "vpd"
  | "chipTemp"
  | "cpuLoad"
  | "freeHeap"
  | "wifiRssi";

export type ViewMode = "climate" | "hardware" | "single";
export type TimeRange = "5m" | "1h" | "24h" | "7d";

// Cấu hình hiển thị chi tiết cho từng chỉ số
const METRIC_DEFINITIONS: Record<
  MetricKey,
  { label: string; unit: string; color: string; desc: string; minRange: number }
> = {
  temperature: { label: "Nhiệt Độ Kho", unit: "°C", color: "#0284c7", desc: "Chuẩn GSP 10 - 30°C", minRange: 2.0 },
  humidity: { label: "Độ Ẩm Không Khí", unit: "%RH", color: "#06b6d4", desc: "Chuẩn GSP ≤ 90%RH", minRange: 5.0 },
  dewPoint: { label: "Điểm Sương (Td)", unit: "°C", color: "#6366f1", desc: "Công thức Magnus Eq", minRange: 2.0 },
  vpd: { label: "Áp Suất Hơi (VPD)", unit: "kPa", color: "#a855f7", desc: "Tốc độ bay hơi ẩm dược phẩm", minRange: 0.5 },
  chipTemp: { label: "Nhiệt Độ Chip ESP32", unit: "°C", color: "#f59e0b", desc: "Ngưỡng mát an toàn < 75°C", minRange: 5.0 },
  cpuLoad: { label: "Tải CPU Tổng", unit: "%", color: "#f97316", desc: "Xtensa Dual-Core 240MHz", minRange: 10.0 },
  freeHeap: { label: "RAM Heap Trống", unit: "KB", color: "#14b8a6", desc: "SRAM nội vi điều khiển", minRange: 20.0 },
  wifiRssi: { label: "Sóng Wi-Fi (RSSI)", unit: "dBm", color: "#0284c7", desc: "Cường độ tín hiệu trạm", minRange: 10.0 },
};

export function GspTelemetryDashboard() {
  const [station, setStation] = useState<SensorStation | null>(null);
  const [stations, setStations] = useState<SensorStation[]>([]);
  const [selectedStationId, setSelectedStationId] = useState<string>("");
  const selectedStationIdRef = useRef<string>("");

  useEffect(() => {
    selectedStationIdRef.current = selectedStationId || station?.deviceId || "";
  }, [selectedStationId, station?.deviceId]);

  // Chống out-of-order response khi chuyển trạm/khoảng thời gian nhanh & chống DB snapshot ghi đè gói 1Hz realtime mới hơn
  const fetchSeqRef = useRef<number>(0);
  const loadedDeviceIdRef = useRef<string>("");
  const latestTimestampRef = useRef<number>(0);

  const [latestData, setLatestData] = useState<TelemetryRecord | null>(null);
  const [historyRecords, setHistoryRecords] = useState<TelemetryRecord[]>([]);

  // Chế độ lọc thời gian: "recent" (5m, 1h, 24h, 7d) HOẶC "past_date" (Chọn ngày trong quá khứ)
  const [filterMode, setFilterMode] = useState<"recent" | "past_date">("recent");
  const [range, setRange] = useState<TimeRange>("5m");
  const [selectedPastDate, setSelectedPastDate] = useState<string>(
    new Date().toISOString().split("T")[0]
  );

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Quản lý Modal và trạng thái Test Cảnh Báo IoT
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testAlertType, setTestAlertType] = useState<"GSP_WARNING" | "FIRE_EMERGENCY">("GSP_WARNING");
  const [testSending, setTestSending] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);

  // View mode & selected metric
  const [viewMode, setViewMode] = useState<ViewMode>("climate");
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>("temperature");

  // Bộ đệm 30 điểm gần nhất cho từng sparkline mini trên 8 thẻ
  const [sparkSeries, setSparkSeries] = useState<{ [key in MetricKey]: number[] }>({
    temperature: [],
    humidity: [],
    dewPoint: [],
    vpd: [],
    chipTemp: [],
    cpuLoad: [],
    freeHeap: [],
    wifiRssi: [],
  });

  // Quản lý trạng thái online/offline thực tế (hoàn toàn không mock)
  const [hasReceivedAny, setHasReceivedAny] = useState(false);
  const [lastPacketTime, setLastPacketTime] = useState<Date | null>(null);
  const [isLiveConnected, setIsLiveConnected] = useState(false);
  const [offlineElapsedSec, setOfflineElapsedSec] = useState<number | null>(null);

  const { onEvent, offEvent } = useSocket();

  // Xác định quyền hiển thị nút Test cảnh báo (chỉ warehouse, branch, admin; ẩn với director/pharmacist)
  const canTriggerTestAlert = useMemo(() => {
    try {
      const rawUser = localStorage.getItem("user");
      const parsed = rawUser ? JSON.parse(rawUser) : null;
      const role = String(parsed?.role || "").toLowerCase();
      return ["warehouse", "branch", "admin"].includes(role);
    } catch {
      return false;
    }
  }, []);

  const currentFacilityLabel =
    station?.facilityName ||
    (station?.targetType === "BRANCH"
      ? `Chi nhánh ${station?.targetId}`
      : station?.targetType === "WAREHOUSE"
      ? "Kho Tổng Trung Tâm"
      : "Cơ sở chưa gắn trạm");

  // Mở modal xác nhận test cảnh báo
  const handleOpenTestModal = (type: "GSP_WARNING" | "FIRE_EMERGENCY") => {
    setTestAlertType(type);
    setTestModalOpen(true);
  };

  // Thực thi gửi tín hiệu test cảnh báo
  const handleExecuteTestAlert = async () => {
    try {
      setTestSending(true);
      const targetDeviceId = selectedStationId || station?.deviceId || "";
      if (!targetDeviceId) {
        setToastMessage({ text: "Chưa có trạm cảm biến ESP32 nào được gán cho cơ sở này!", type: "error" });
        setTestModalOpen(false);
        return;
      }
      await api.post("/api/notifications/test-iot-alert", {
        type: testAlertType,
        deviceId: targetDeviceId,
      });

      setToastMessage({
        text: `Đã gửi tín hiệu ${testAlertType === "FIRE_EMERGENCY" ? "Báo Động Hỏa Hoạn" : "Cảnh Báo Quá Nhiệt GSP"} tới điện thoại Quản lý ${currentFacilityLabel}!`,
        type: "success",
      });
      setTestModalOpen(false);
    } catch (err: any) {
      setToastMessage({
        text: err?.response?.data?.message || err?.message || "Lỗi khi gửi cảnh báo thử nghiệm",
        type: "error",
      });
    } finally {
      setTestSending(false);
      setTimeout(() => setToastMessage(null), 5000);
    }
  };

  // 1. Tải danh sách trạm và dữ liệu lịch sử
  const fetchAllData = async (isManual = false) => {
    const reqSeq = ++fetchSeqRef.current;
    let deferredToSelectionEffect = false;
    if (isManual) setRefreshing(true);
    setFetchError(null);
    const resetStationTelemetryState = () => {
      latestTimestampRef.current = 0;
      setLatestData(null);
      setHistoryRecords([]);
      setSparkSeries({
        temperature: [],
        humidity: [],
        dewPoint: [],
        vpd: [],
        chipTemp: [],
        cpuLoad: [],
        freeHeap: [],
        wifiRssi: [],
      });
      setHasReceivedAny(false);
      setLastPacketTime(null);
      setIsLiveConnected(false);
      setOfflineElapsedSec(null);
    };

    try {
      // Tải danh sách trạm cảm biến trực tiếp từ API Gateway (không qua Kafka)
      const stationsRes = await sensorTelemetryService.getStations();
      if (reqSeq !== fetchSeqRef.current) return;

      const availableStations =
        stationsRes.success && Array.isArray(stationsRes.data) ? stationsRes.data : [];
      setStations(availableStations);

      // Gán ngay thông tin trạm & đồng bộ selectedStationId (kể cả khi trạm cũ vừa bị thu hồi/xóa)
      // để không bị fallback sai "Kho Tổng" và vẫn nhận đủ luồng 1Hz Socket.IO khi /latest hoặc /history lỗi 504
      const matchedStation =
        availableStations.find((s) => s.deviceId === selectedStationId) ||
        availableStations[0] ||
        null;
      const nextDevId = matchedStation?.deviceId || "";
      setStation(matchedStation);

      if (nextDevId !== selectedStationId) {
        selectedStationIdRef.current = nextDevId;
        if (nextDevId) {
          // Chuyển sang trạm mới hợp lệ -> để useEffect([selectedStationId]) chạy duy nhất 1 lượt gọi /latest + /history (tránh double burst lúc mount)
          if (loadedDeviceIdRef.current && loadedDeviceIdRef.current !== nextDevId) {
            loadedDeviceIdRef.current = nextDevId;
            resetStationTelemetryState();
          }
          deferredToSelectionEffect = true;
          setSelectedStationId(nextDevId);
          return;
        }
        // Không còn trạm nào hợp lệ (đã bị thu hồi/xóa) -> xóa sạch state cũ
        loadedDeviceIdRef.current = "";
        setSelectedStationId("");
        resetStationTelemetryState();
        return;
      }

      if (!nextDevId) {
        loadedDeviceIdRef.current = "";
        resetStationTelemetryState();
        return;
      }

      // Khi chuyển sang trạm khác: xóa ngay dữ liệu trạm cũ TRƯỚC khi chờ /latest & /history để chống lộ chéo số liệu nếu gặp 504
      if (loadedDeviceIdRef.current !== nextDevId) {
        loadedDeviceIdRef.current = nextDevId;
        resetStationTelemetryState();
      }

      // Tính toán truy vấn lịch sử
      let historyPromise;
      if (filterMode === "past_date" && selectedPastDate) {
        // Khoảng thời gian nguyên ngày: 00:00:00 -> 23:59:59
        const startSec = Math.floor(new Date(`${selectedPastDate}T00:00:00`).getTime() / 1000);
        const endSec = Math.floor(new Date(`${selectedPastDate}T23:59:59`).getTime() / 1000);
        historyPromise = sensorTelemetryService.getHistory(nextDevId, undefined, startSec, endSec);
      } else {
        historyPromise = sensorTelemetryService.getHistory(nextDevId, range);
      }

      const [latestResult, historyResult] = await Promise.allSettled([
        sensorTelemetryService.getLatest(nextDevId),
        historyPromise,
      ]);

      if (reqSeq !== fetchSeqRef.current) return;

      const errorParts: string[] = [];

      if (latestResult.status === "fulfilled") {
        const latestRes = latestResult.value;
        if (latestRes.success) {
          if (latestRes.station) {
            setStation(latestRes.station);
          }
          if (latestRes.data) {
            // Chỉ cập nhật từ DB nếu dữ liệu DB mới hơn hoặc bằng gói 1Hz Socket.IO đang hiển thị (chống tụt ngược số liệu & nháy offline)
            const dbTs = Number(latestRes.data.timestamp || 0);
            if (dbTs >= latestTimestampRef.current) {
              latestTimestampRef.current = dbTs;
              setLatestData(latestRes.data);
              setHasReceivedAny(true);
              const t = new Date(dbTs * 1000);
              setLastPacketTime(t);
              const elapsed = Math.round((Date.now() - t.getTime()) / 1000);
              if (elapsed < 10) {
                setIsLiveConnected(true);
                setOfflineElapsedSec(null);
              } else {
                setIsLiveConnected(false);
                setOfflineElapsedSec(elapsed);
              }
            }
          } else if (latestTimestampRef.current === 0) {
            // Chỉ reset khi chưa có gói tin live nào cho trạm này
            setLatestData(null);
            setHasReceivedAny(false);
            setLastPacketTime(null);
            setIsLiveConnected(false);
            setOfflineElapsedSec(null);
          }
        }
      } else {
        const status = latestResult.reason?.response?.status;
        console.error("Lỗi khi tải chỉ số mới nhất (/api/sensor/latest):", latestResult.reason);
        errorParts.push(
          status === 504
            ? "Dịch vụ lưu trữ quan trắc đang phản hồi chậm (504 Timeout)"
            : "Không thể tải chỉ số quan trắc mới nhất từ máy chủ"
        );
      }

      if (historyResult.status === "fulfilled") {
        const historyRes = historyResult.value;
        if (historyRes.success && Array.isArray(historyRes.records)) {
          setHistoryRecords(historyRes.records);

          // Nạp 30 điểm gần nhất cho 8 sparklines
          const recent = historyRes.records.slice(-30);
          setSparkSeries({
            temperature: recent.map((r) => r.metrics?.temperature ?? NaN).filter((v) => !isNaN(v)),
            humidity: recent.map((r) => r.metrics?.humidity ?? NaN).filter((v) => !isNaN(v)),
            dewPoint: recent.map((r) => (r.metrics?.dewPoint ?? r.metrics?.dew_point ?? NaN)).filter((v) => !isNaN(v)),
            vpd: recent.map((r) => r.metrics?.vpd ?? NaN).filter((v) => !isNaN(v)),
            chipTemp: recent.map((r) => (r.diagnostics?.chipTemp ?? r.diagnostics?.chip_temp ?? NaN)).filter((v) => !isNaN(v)),
            cpuLoad: recent.map((r) => (r.diagnostics?.cpuLoad ?? r.diagnostics?.cpu_load ?? NaN)).filter((v) => !isNaN(v)),
            freeHeap: recent.map((r) => Math.round(((r.diagnostics?.freeHeap ?? r.diagnostics?.free_heap ?? NaN) / 1024))).filter((v) => !isNaN(v)),
            wifiRssi: recent.map((r) => (r.diagnostics?.wifiRssi ?? r.diagnostics?.wifi_rssi ?? NaN)).filter((v) => !isNaN(v)),
          });
        }
      } else {
        const status = historyResult.reason?.response?.status;
        console.error("Lỗi khi tải lịch sử quan trắc (/api/sensor/history):", historyResult.reason);
        if (errorParts.length === 0) {
          errorParts.push(
            status === 504
              ? "Không thể tải lịch sử biểu đồ do máy chủ quá thời gian chờ (504 Timeout)"
              : "Không thể tải dữ liệu lịch sử quan trắc từ máy chủ"
          );
        }
      }

      if (errorParts.length > 0) {
        setFetchError(
          `${errorParts[0]}. Dữ liệu trực tiếp 1Hz qua kết nối thời gian thực vẫn tiếp tục cập nhật khi trạm đang hoạt động.`
        );
      }
    } catch (err: any) {
      if (reqSeq !== fetchSeqRef.current) return;
      console.error("Lỗi khi nạp dữ liệu IoT telemetry:", err);
      const status = err?.response?.status;
      setFetchError(
        status === 504
          ? "Không thể kết nối máy chủ quan trắc (504 Timeout). Vui lòng thử tải lại sau ít giây."
          : err?.response?.data?.message || "Không thể kết nối máy chủ để tải danh sách trạm cảm biến."
      );
    } finally {
      if (reqSeq === fetchSeqRef.current && !deferredToSelectionEffect) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    fetchAllData();
  }, [range, filterMode, selectedPastDate, selectedStationId]);

  // Thống kê tóm tắt theo kỳ/ngày đang chọn
  const periodStats = useMemo(() => {
    if (!historyRecords || historyRecords.length === 0) return null;
    const temps = historyRecords
      .map((r) => r.metrics?.temperature)
      .filter((v): v is number => v !== undefined && !isNaN(v));
    const hums = historyRecords
      .map((r) => r.metrics?.humidity)
      .filter((v): v is number => v !== undefined && !isNaN(v));
    const alertCount = historyRecords.filter((r) => r.status?.alert).length;

    const minTemp = temps.length > 0 ? Math.min(...temps) : 0;
    const maxTemp = temps.length > 0 ? Math.max(...temps) : 0;
    const avgTemp = temps.length > 0 ? temps.reduce((a, b) => a + b, 0) / temps.length : 0;

    const minHum = hums.length > 0 ? Math.min(...hums) : 0;
    const maxHum = hums.length > 0 ? Math.max(...hums) : 0;
    const avgHum = hums.length > 0 ? hums.reduce((a, b) => a + b, 0) / hums.length : 0;

    return {
      count: historyRecords.length,
      minTemp,
      maxTemp,
      avgTemp,
      minHum,
      maxHum,
      avgHum,
      alertCount,
    };
  }, [historyRecords]);

  // Xuất file CSV báo cáo kiểm định GSP
  const handleExportCsv = () => {
    if (!historyRecords || historyRecords.length === 0) {
      setToastMessage({ text: "Không có dữ liệu để xuất file CSV!", type: "error" });
      setTimeout(() => setToastMessage(null), 4000);
      return;
    }

    const headers = [
      "Thời gian",
      "Mã Trạm (DeviceID)",
      "Nhiệt độ (°C)",
      "Độ ẩm (%RH)",
      "Điểm sương (°C)",
      "Áp suất hơi (kPa)",
      "Nhiệt độ Chip (°C)",
      "Tải CPU (%)",
      "RAM trống (KB)",
      "Sóng Wi-Fi (dBm)",
      "Cảnh báo GSP",
    ];

    const sanitizeCsvCell = (val: string | number) => {
      const s = String(val ?? "");
      if (/^[=+\-@\t\r]/.test(s)) {
        return `"'${s.replace(/"/g, '""')}"`;
      }
      return `"${s.replace(/"/g, '""')}"`;
    };

    const rows = historyRecords.map((r) => {
      const d = new Date(r.timestamp * 1000);
      const timeStr = `${d.toLocaleDateString("vi-VN")} ${d.toLocaleTimeString("vi-VN")}`;
      const freeKb = r.diagnostics?.freeHeap ? Math.round(r.diagnostics.freeHeap / 1024) : 0;
      const deviceLabel = selectedStationId || station?.deviceId || "CENTRAL_WH";
      return [
        sanitizeCsvCell(timeStr),
        sanitizeCsvCell(deviceLabel),
        r.metrics?.temperature ?? "",
        r.metrics?.humidity ?? "",
        r.metrics?.dewPoint ?? r.metrics?.dew_point ?? "",
        r.metrics?.vpd ?? "",
        r.diagnostics?.chipTemp ?? "",
        r.diagnostics?.cpuLoad ?? "",
        freeKb,
        r.diagnostics?.wifiRssi ?? "",
        r.status?.alert ? "VI PHAM" : "CHUAN",
      ].join(",");
    });

    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const periodLabel = filterMode === "past_date" ? selectedPastDate : range;
    link.setAttribute("href", url);
    link.setAttribute("download", `lich_su_quan_trac_gsp_${selectedStationId || "wh"}_${periodLabel}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // 2. Lắng nghe gói tin Realtime (1s/lần) qua WebSocket / SSE (lọc chính xác theo trạm đang chọn)
  useEffect(() => {
    const handleRealtimePacket = (data: any) => {
      const activeId = selectedStationIdRef.current;
      const incomingId = typeof data?.deviceId === "string" ? data.deviceId.trim() : "";
      if (!activeId || !incomingId || incomingId !== activeId) {
        return; // Fail-closed: bỏ qua gói thiếu deviceId hoặc thuộc trạm ESP32 khác để tránh trộn biểu đồ
      }
      setHasReceivedAny(true);
      setIsLiveConnected(true);
      setOfflineElapsedSec(null);
      const now = new Date();
      setLastPacketTime(now);

      const record: TelemetryRecord = {
        timestamp: data.timestamp || Math.floor(now.getTime() / 1000),
        seq: data.seq,
        metrics: {
          temperature: data.metrics?.temperature !== undefined ? Number(data.metrics.temperature) : undefined,
          humidity: data.metrics?.humidity !== undefined ? Number(data.metrics.humidity) : undefined,
          dewPoint: data.metrics?.dew_point !== undefined ? Number(data.metrics.dew_point) : (data.metrics?.dewPoint !== undefined ? Number(data.metrics.dewPoint) : undefined),
          vpd: data.metrics?.vpd !== undefined ? Number(data.metrics.vpd) : undefined,
        },
        diagnostics: {
          chipTemp: data.diagnostics?.chip_temp !== undefined ? Number(data.diagnostics.chip_temp) : (data.diagnostics?.chipTemp !== undefined ? Number(data.diagnostics.chipTemp) : undefined),
          cpuLoad: data.diagnostics?.cpu_load !== undefined ? Number(data.diagnostics.cpu_load) : (data.diagnostics?.cpuLoad !== undefined ? Number(data.diagnostics.cpuLoad) : undefined),
          cpu0: data.diagnostics?.cpu0 !== undefined ? Number(data.diagnostics.cpu0) : undefined,
          cpu1: data.diagnostics?.cpu1 !== undefined ? Number(data.diagnostics.cpu1) : undefined,
          freeHeap: data.diagnostics?.free_heap !== undefined ? Number(data.diagnostics.free_heap) : (data.diagnostics?.freeHeap !== undefined ? Number(data.diagnostics.freeHeap) : undefined),
          uptimeSec: data.diagnostics?.uptime_sec !== undefined ? Number(data.diagnostics.uptime_sec) : (data.diagnostics?.uptimeSec !== undefined ? Number(data.diagnostics.uptimeSec) : undefined),
          wifiRssi: data.diagnostics?.wifi_rssi !== undefined ? Number(data.diagnostics.wifi_rssi) : (data.diagnostics?.wifiRssi !== undefined ? Number(data.diagnostics.wifiRssi) : undefined),
        },
        status: {
          alert: Boolean(data.status?.alert),
          sensorValid: data.status?.sensor_valid !== undefined ? Boolean(data.status.sensor_valid) : true,
        },
      };

      setLatestData(record);
      if (record.timestamp > latestTimestampRef.current) {
        latestTimestampRef.current = record.timestamp;
      }

      // Cập nhật Sparklines mini trên 8 thẻ (tối đa 30 điểm gần nhất)
      setSparkSeries((prev) => {
        const pushPoint = (arr: number[], val?: number) => {
          if (val === undefined || isNaN(val)) return arr;
          const next = [...arr, val];
          return next.length > 30 ? next.slice(-30) : next;
        };

        const freeHeapKb = record.diagnostics?.freeHeap !== undefined ? Math.round(record.diagnostics.freeHeap / 1024) : undefined;

        return {
          temperature: pushPoint(prev.temperature, record.metrics?.temperature),
          humidity: pushPoint(prev.humidity, record.metrics?.humidity),
          dewPoint: pushPoint(prev.dewPoint, record.metrics?.dewPoint),
          vpd: pushPoint(prev.vpd, record.metrics?.vpd),
          chipTemp: pushPoint(prev.chipTemp, record.diagnostics?.chipTemp),
          cpuLoad: pushPoint(prev.cpuLoad, record.diagnostics?.cpuLoad),
          freeHeap: pushPoint(prev.freeHeap, freeHeapKb),
          wifiRssi: pushPoint(prev.wifiRssi, record.diagnostics?.wifiRssi),
        };
      });

      // Nếu đang ở chế độ gần đây & dải Realtime 5m: Giữ cửa sổ trượt 60 điểm gần nhất (không trộn vào biểu đồ ngày quá khứ)
      if (filterMode === "recent" && range === "5m") {
        setHistoryRecords((prev) => {
          const next = [...prev, record];
          return next.length > 60 ? next.slice(-60) : next;
        });
      }
    };

    onEvent("sensor:telemetry", handleRealtimePacket);

    return () => {
      offEvent("sensor:telemetry", handleRealtimePacket);
    };
  }, [filterMode, range, onEvent, offEvent]);

  // 3. Heartbeat kiểm tra trạng thái Online / Offline mỗi giây
  useEffect(() => {
    const timer = setInterval(() => {
      if (!lastPacketTime) {
        setIsLiveConnected(false);
        return;
      }
      const diffSec = Math.round((Date.now() - lastPacketTime.getTime()) / 1000);
      if (diffSec >= 4) {
        setIsLiveConnected(false);
        setOfflineElapsedSec(diffSec);
      } else {
        setIsLiveConnected(true);
        setOfflineElapsedSec(null);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [lastPacketTime]);

  // Chuẩn hóa danh sách dữ liệu cho biểu đồ Recharts (đầy đủ 8 thông số)
  const chartData = useMemo(() => {
    return historyRecords.map((r) => {
      const d = new Date(r.timestamp * 1000);
      let timeLabel: string;
      if (filterMode === "past_date") {
        timeLabel = `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
      } else if (range === "24h" || range === "7d") {
        timeLabel = `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")} ${d.getDate()}/${d.getMonth() + 1}`;
      } else {
        timeLabel = `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
      }

      const rawFreeHeap = r.diagnostics?.freeHeap ?? r.diagnostics?.free_heap;

      return {
        time: timeLabel,
        rawTimestamp: r.timestamp,
        temperature: r.metrics?.temperature,
        humidity: r.metrics?.humidity,
        dewPoint: r.metrics?.dewPoint ?? r.metrics?.dew_point,
        vpd: r.metrics?.vpd,
        chipTemp: r.diagnostics?.chipTemp ?? r.diagnostics?.chip_temp,
        cpuLoad: r.diagnostics?.cpuLoad ?? r.diagnostics?.cpu_load,
        freeHeap: rawFreeHeap !== undefined ? Math.round(rawFreeHeap / 1024) : undefined,
        wifiRssi: r.diagnostics?.wifiRssi ?? r.diagnostics?.wifi_rssi,
      };
    });
  }, [historyRecords, range, filterMode]);

  // Thống kê Min, Max, Avg từ dữ liệu đang vẽ
  const stats = useMemo(() => {
    if (chartData.length === 0) return { count: 0, min: "--", max: "--", avg: "--" };

    let targetKey: keyof (typeof chartData)[0] = "temperature";
    if (viewMode === "single") {
      targetKey = selectedMetric;
    } else if (viewMode === "hardware") {
      targetKey = "chipTemp";
    }

    const values = chartData
      .map((item) => item[targetKey] as number | undefined)
      .filter((v): v is number => typeof v === "number" && !isNaN(v));

    if (values.length === 0) return { count: 0, min: "--", max: "--", avg: "--" };

    const min = Math.min(...values);
    const max = Math.max(...values);
    const avg = values.reduce((sum, v) => sum + v, 0) / values.length;

    return {
      count: values.length,
      min: min.toFixed(2),
      max: max.toFixed(2),
      avg: avg.toFixed(2),
    };
  }, [chartData, viewMode, selectedMetric]);

  // Click chọn card để xem chi tiết
  const handleCardClick = (metric: MetricKey) => {
    setSelectedMetric(metric);
    setViewMode("single");
  };

  // Giá trị thực tế từ trạm (không dùng mock fallback)
  const tempVal = latestData?.metrics?.temperature;
  const humVal = latestData?.metrics?.humidity;
  const dewVal = latestData?.metrics?.dewPoint ?? latestData?.metrics?.dew_point;
  const vpdVal = latestData?.metrics?.vpd;
  const chipTempVal = latestData?.diagnostics?.chipTemp ?? latestData?.diagnostics?.chip_temp;
  const cpuLoadVal = latestData?.diagnostics?.cpuLoad ?? latestData?.diagnostics?.cpu_load;
  const cpu0Val = latestData?.diagnostics?.cpu0;
  const cpu1Val = latestData?.diagnostics?.cpu1;
  const rawHeap = latestData?.diagnostics?.freeHeap ?? latestData?.diagnostics?.free_heap;
  const freeHeapKb = rawHeap !== undefined ? Math.round(rawHeap / 1024) : undefined;
  const wifiVal = latestData?.diagnostics?.wifiRssi ?? latestData?.diagnostics?.wifi_rssi;
  const uptimeVal = latestData?.diagnostics?.uptimeSec ?? latestData?.diagnostics?.uptime_sec;
  const seqVal = latestData?.seq;

  // Đánh giá vi phạm chuẩn GSP thực tế
  const isTempViolated = tempVal !== undefined && (tempVal < (station?.tempMin ?? 10.0) || tempVal > (station?.tempMax ?? 30.0));
  const isHumViolated = humVal !== undefined && humVal > (station?.humMax ?? 90.0);
  const isGspAlert = isTempViolated || isHumViolated || Boolean(latestData?.status?.alert);

  // Đánh giá khoa học về nguy cơ đọng sương:
  // Nguy cơ đọng sương CHỈ xảy ra khi nhiệt độ môi trường tiến gần điểm sương (chênh lệch <= 2.5°C) VÀ độ ẩm cao
  const dewDelta = tempVal !== undefined && dewVal !== undefined ? tempVal - dewVal : undefined;
  const isDewRisk = dewDelta !== undefined && (dewDelta <= 2.5 || (humVal !== undefined && humVal >= 85));

  // Format Uptime
  const formatUptime = (sec?: number) => {
    if (sec === undefined) return "--";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}h ${m}m ${s}s`;
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 lg:p-8 flex flex-col gap-6 text-slate-800 antialiased">
      {/* ── BANNER CẢNH BÁO LỖI KẾT NỐI MÁY CHỦ (5xx / 504 TIMEOUT) ── */}
      {fetchError && (
        <div
          role="alert"
          className="bg-amber-50 border border-amber-300 text-amber-900 rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xs"
        >
          <div className="flex items-start sm:items-center gap-2.5 text-sm">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
            <span>{fetchError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchAllData(true)}
            disabled={refreshing}
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold shrink-0 transition-colors"
          >
            {refreshing ? "Đang tải lại..." : "Thử tải lại"}
          </button>
        </div>
      )}

      {/* ── TOP HEADER: THÔNG TIN TRẠM & TRẠNG THÁI KẾT NỐI REALTIME ── */}
      <div className="bg-white border border-slate-200 shadow-xs rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-teal-50 border border-teal-200 text-teal-600 flex items-center justify-center shrink-0">
            <Radio className={`w-6 h-6 ${isLiveConnected ? "animate-pulse text-teal-600" : "text-slate-400"}`} />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                Giám Sát Môi Trường GSP —{" "}
                {station
                  ? station.facilityName ||
                    (station.targetType === "BRANCH"
                      ? `Chi nhánh ${station.targetId}`
                      : "Kho Tổng")
                  : loading
                  ? "Đang tải trạm..."
                  : fetchError
                  ? "Mất kết nối máy chủ"
                  : "Chưa gắn trạm cảm biến"}
              </h1>
              {station?.targetId && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-teal-50 border border-teal-200 text-teal-700">
                  {station.targetId}
                </span>
              )}
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 border border-rose-200 text-rose-700">
                Báo cháy ≥ {station?.fireThreshold ?? 50}°C
              </span>
              {stations.length > 1 && (
                <select
                  value={selectedStationId || station?.deviceId || ""}
                  onChange={(e) => setSelectedStationId(e.target.value)}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-700"
                >
                  {stations.map((s) => (
                    <option key={s.deviceId} value={s.deviceId}>
                      {s.name} ({s.facilityName || s.targetId})
                    </option>
                  ))}
                </select>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
              <span>Mã trạm: <code className="font-mono text-slate-700 font-semibold">{station?.deviceId || (latestData as any)?.deviceId || "Chưa gán trạm ESP32"}</code></span>
              <span>•</span>
              <span>Gói tin: <strong className="font-mono text-slate-700">{seqVal !== undefined ? `#${seqVal}` : "--"}</strong></span>
              <span>•</span>
              <span>Uptime: <strong className="font-mono text-slate-700">{formatUptime(uptimeVal)}</strong></span>
              <span>•</span>
              <span>Lần cuối: <strong className="text-slate-700">{lastPacketTime ? lastPacketTime.toLocaleTimeString("vi-VN") : "Chưa có dữ liệu"}</strong></span>
            </p>
          </div>
        </div>

        {/* Trạng thái kết nối & Nút điều khiển */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* Badge Chuẩn GSP */}
          {hasReceivedAny ? (
            <div
              className={`px-3.5 py-1.5 rounded-xl border flex items-center gap-2 text-xs font-semibold transition-all ${
                isGspAlert
                  ? "bg-rose-50 border-rose-200 text-rose-700 animate-pulse"
                  : "bg-sky-50 border-sky-200 text-sky-700"
              }`}
            >
              {isGspAlert ? <AlertTriangle className="w-4 h-4 text-rose-600" /> : <ShieldCheck className="w-4 h-4 text-sky-600" />}
              <span>{isGspAlert ? "CẢNH BÁO VI PHẠM GSP" : `ĐẠT CHUẨN GSP (${station?.tempMin ?? 10}-${station?.tempMax ?? 30}°C, ≤${station?.humMax ?? 90}%RH)`}</span>
            </div>
          ) : (
            <div className="px-3.5 py-1.5 rounded-xl border border-slate-200 bg-slate-100 text-slate-500 flex items-center gap-2 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4 text-slate-400" />
              <span>CHỜ KẾT NỐI TRẠM</span>
            </div>
          )}

          {/* Badge Trực tiếp (1Hz) */}
          <div
            className={`px-3 py-1.5 rounded-xl border flex items-center gap-2 text-xs font-mono font-medium transition-all ${
              isLiveConnected
                ? "bg-sky-50 border-sky-200 text-sky-700"
                : hasReceivedAny
                ? "bg-rose-50 border-rose-200 text-rose-700"
                : "bg-slate-100 border-slate-200 text-slate-500"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isLiveConnected
                  ? "bg-sky-500 animate-ping"
                  : hasReceivedAny
                  ? "bg-rose-500"
                  : "bg-slate-400"
              }`}
            />
            <span>
              {isLiveConnected
                ? "LIVE (1Hz)"
                : hasReceivedAny
                ? `MẤT TÍN HIỆU (${offlineElapsedSec || 4}s)`
                : "CHỜ KẾT NỐI"}
            </span>
          </div>

          {/* Chỉ hiện nút Test Cảnh Báo cho Quản lý cơ sở / Thủ kho / Admin IT */}
          {canTriggerTestAlert && station?.deviceId && (
            <>
              <button
                onClick={() => handleOpenTestModal("GSP_WARNING")}
                className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 flex items-center gap-1.5 text-xs font-semibold transition-all shadow-xs hover:shadow cursor-pointer"
                title={`Thử nghiệm gửi cảnh báo nhiệt độ GSP tới điện thoại Quản lý ${currentFacilityLabel}`}
              >
                <Bell className="w-3.5 h-3.5 text-amber-600" />
                <span>Test Cảnh Báo GSP</span>
              </button>

              <button
                onClick={() => handleOpenTestModal("FIRE_EMERGENCY")}
                className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-800 flex items-center gap-1.5 text-xs font-semibold transition-all shadow-xs hover:shadow cursor-pointer"
                title={`Thử nghiệm chuông báo động hỏa hoạn tới điện thoại Quản lý ${currentFacilityLabel}`}
              >
                <Flame className="w-3.5 h-3.5 text-rose-600 animate-bounce" />
                <span>Test Báo Động Cháy</span>
              </button>
            </>
          )}

          {/* Nút Làm mới thủ công */}
          <button
            onClick={() => fetchAllData(true)}
            disabled={refreshing}
            className="p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-600 hover:text-slate-900 transition-all disabled:opacity-50 cursor-pointer"
            title="Tải lại dữ liệu"
          >
            <Loader2 className={`w-4 h-4 ${refreshing ? "animate-spin text-emerald-600" : ""}`} />
          </button>
        </div>
      </div>

      {/* ── BANNER CẢNH BÁO KHI TRẠM BỊ NGẮT KẾT NỐI ── */}
      {hasReceivedAny && !isLiveConnected && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-center gap-3 text-xs text-amber-800 shadow-xs">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
          <div>
            <span className="font-bold">THÔNG BÁO MẤT TÍN HIỆU:</span> Trạm cảm biến ESP32-S3 tại <strong>{currentFacilityLabel}</strong> hiện đang ngắt kết nối. Dưới đây là dữ liệu thực tế ghi nhận lần cuối lúc{" "}
            <strong>{lastPacketTime?.toLocaleTimeString("vi-VN")} {lastPacketTime?.toLocaleDateString("vi-VN")}</strong>. Hệ thống sẽ tự động cập nhật ngay khi trạm kết nối lại.
          </div>
        </div>
      )}

      {/* ── PHẦN 1: CÁC CHỈ SỐ MÔI TRƯỜNG GSP (4 THẺ CHÍNH KÈM MINI SPARKLINE) ── */}
      <div>
        <div className="flex items-center justify-between mb-3 px-1">
          <h2 className="text-xs font-bold font-mono uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <span>1. Chỉ Số Khí Hậu & Môi Trường GSP</span>
            <span className="text-[11px] font-normal text-slate-400">(Bấm vào thẻ để xem biểu đồ chi tiết)</span>
          </h2>
          <span className="text-xs font-mono text-slate-400">Sensirion SHT31 High Precision</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 1: Nhiệt độ Kho */}
          <div
            onClick={() => handleCardClick("temperature")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "temperature"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-sky-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Thermometer className="w-4 h-4 text-sky-600 shrink-0" />
                Nhiệt Độ Kho
              </span>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${
                  tempVal === undefined
                    ? "bg-slate-100 text-slate-500 border-slate-200"
                    : tempVal >= (station?.tempMin ?? 10) && tempVal <= (station?.tempMax ?? 30.0)
                    ? "bg-sky-50 text-sky-700 border-sky-200"
                    : tempVal > (station?.tempMax ?? 30.0)
                    ? "bg-rose-50 text-rose-700 border-rose-200"
                    : "bg-cyan-50 text-cyan-700 border-cyan-200"
                }`}
              >
                {tempVal === undefined
                  ? "Chờ dữ liệu"
                  : tempVal >= (station?.tempMin ?? 10) && tempVal <= (station?.tempMax ?? 30.0)
                  ? "Chuẩn GSP"
                  : tempVal > (station?.tempMax ?? 30.0)
                  ? "Vượt chuẩn"
                  : "Thấp"}
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-slate-900 tracking-tight">
                {tempVal !== undefined ? tempVal.toFixed(2) : "--.-"}
              </span>
              <span className="text-base font-semibold text-slate-500">°C</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.temperature} color="#0284c7" minRange={2.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Chuẩn: <strong>{station?.tempMin ?? 10} - {station?.tempMax ?? 30}°C</strong></span>
              <span
                className={`font-semibold ${
                  tempVal === undefined
                    ? "text-slate-400"
                    : tempVal > (station?.tempMax ?? 30.0)
                    ? "text-rose-600"
                    : tempVal < (station?.tempMin ?? 10)
                    ? "text-cyan-600"
                    : "text-sky-600"
                }`}
              >
                {tempVal === undefined
                  ? "--"
                  : tempVal > (station?.tempMax ?? 30.0)
                  ? "Vượt chuẩn (Quá nóng)"
                  : tempVal < (station?.tempMin ?? 10)
                  ? "Thấp hơn chuẩn"
                  : "Bảo quản mát chuẩn GSP"}
              </span>
            </div>
          </div>

          {/* Card 2: Độ ẩm không khí */}
          <div
            onClick={() => handleCardClick("humidity")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "humidity"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-cyan-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Droplets className="w-4 h-4 text-cyan-600 shrink-0" />
                Độ Ẩm Không Khí
              </span>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${
                  humVal === undefined
                    ? "bg-slate-100 text-slate-500 border-slate-200"
                    : humVal <= (station?.humMax ?? 90)
                    ? "bg-teal-50 text-teal-700 border-teal-200"
                    : "bg-rose-50 text-rose-700 border-rose-200"
                }`}
              >
                {humVal === undefined
                  ? "Chờ dữ liệu"
                  : humVal <= (station?.humMax ?? 90)
                  ? "Tối ưu"
                  : "Quá ẩm"}
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-cyan-700 tracking-tight">
                {humVal !== undefined ? humVal.toFixed(2) : "--.-"}
              </span>
              <span className="text-base font-semibold text-cyan-600">%RH</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.humidity} color="#06b6d4" minRange={5.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Giới hạn GSP: <strong>≤ {station?.humMax ?? 90}%</strong></span>
              <span className={`font-semibold ${humVal !== undefined && humVal > (station?.humMax ?? 90) ? "text-rose-600" : "text-cyan-700"}`}>
                {humVal === undefined ? "--" : humVal <= (station?.humMax ?? 90) ? "Độ ẩm an toàn" : "Quá ẩm (Nguy cơ hỏng thuốc)"}
              </span>
            </div>
          </div>

          {/* Card 3: Điểm sương (Dew Point) */}
          <div
            onClick={() => handleCardClick("dewPoint")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "dewPoint"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-indigo-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <CloudFog className="w-4 h-4 text-indigo-600 shrink-0" />
                Điểm Sương (Td)
              </span>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${
                  isDewRisk
                    ? "bg-amber-50 text-amber-700 border-amber-200"
                    : "bg-indigo-50 text-indigo-700 border-indigo-200"
                }`}
              >
                {dewVal === undefined ? "Magnus" : isDewRisk ? "Nguy cơ ngưng tụ" : "An toàn (Khô)"}
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-indigo-700 tracking-tight">
                {dewVal !== undefined ? dewVal.toFixed(2) : "--.-"}
              </span>
              <span className="text-base font-semibold text-indigo-500">°C</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.dewPoint} color="#6366f1" minRange={2.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Độ chênh (T - Td):</span>
              <span className={`font-semibold ${isDewRisk ? "text-amber-600" : "text-indigo-600"}`}>
                {dewDelta !== undefined ? `+${dewDelta.toFixed(1)}°C (${isDewRisk ? "Gần bão hòa" : "Khô ráo"})` : "--"}
              </span>
            </div>
          </div>

          {/* Card 4: Độ hụt áp suất hơi nước (VPD) */}
          <div
            onClick={() => handleCardClick("vpd")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "vpd"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-purple-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Gauge className="w-4 h-4 text-purple-600 shrink-0" />
                Áp Suất Hơi (VPD)
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 whitespace-nowrap shrink-0">
                Thoát ẩm
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-purple-700 tracking-tight">
                {vpdVal !== undefined ? vpdVal.toFixed(2) : "--.-"}
              </span>
              <span className="text-base font-semibold text-purple-500">kPa</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.vpd} color="#a855f7" minRange={0.5} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Mức thoát ẩm:</span>
              <span className="font-semibold text-purple-600">
                {vpdVal === undefined
                  ? "--"
                  : vpdVal > 2.0
                  ? "Bốc hơi rất nhanh"
                  : vpdVal >= 1.2
                  ? "Bốc hơi nhanh"
                  : vpdVal >= 0.8
                  ? "Lý tưởng (0.8 - 1.2)"
                  : "Bốc ẩm chậm"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── PHẦN 2: CHẨN ĐOÁN PHẦN CỨNG ESP32-S3 (ĐẦY ĐỦ 4 THẺ CHẨN ĐOÁN) ── */}
      <div>
        <div className="flex items-center justify-between mb-3 px-1">
          <h2 className="text-xs font-bold font-mono uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <span>2. Chẩn Đoán Phần Cứng ESP32-S3</span>
            <span className="text-[11px] font-normal text-slate-400">(Bấm vào thẻ để xem biểu đồ chi tiết)</span>
          </h2>
          <span className="text-xs font-mono text-slate-400">Xtensa LX7 Dual-Core Telemetry</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 5: Nhiệt độ Chip ESP32 */}
          <div
            onClick={() => handleCardClick("chipTemp")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "chipTemp"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-amber-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Cpu className="w-4 h-4 text-amber-600 shrink-0" />
                Nhiệt Độ Chip
              </span>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${
                  chipTempVal === undefined
                    ? "bg-slate-100 text-slate-500 border-slate-200"
                    : chipTempVal < 45
                    ? "bg-sky-50 text-sky-700 border-sky-200"
                    : chipTempVal <= 65
                    ? "bg-teal-50 text-teal-700 border-teal-200"
                    : chipTempVal <= 75
                    ? "bg-amber-50 text-amber-700 border-amber-200"
                    : "bg-rose-50 text-rose-700 border-rose-200"
                }`}
              >
                {chipTempVal === undefined
                  ? "Chờ đo"
                  : chipTempVal < 45
                  ? "Mát"
                  : chipTempVal <= 65
                  ? "Bình thường"
                  : chipTempVal <= 75
                  ? "Ấm"
                  : "Quá nhiệt"}
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-amber-700 tracking-tight">
                {chipTempVal !== undefined ? chipTempVal.toFixed(1) : "--.-"}
              </span>
              <span className="text-base font-semibold text-amber-500">°C</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.chipTemp} color="#f59e0b" minRange={5.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Giới hạn an toàn:</span>
              <span className="text-slate-700 font-semibold">&lt; 75°C (Tự làm mát)</span>
            </div>
          </div>

          {/* Card 6: Tải CPU Tổng */}
          <div
            onClick={() => handleCardClick("cpuLoad")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "cpuLoad"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-orange-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Activity className="w-4 h-4 text-orange-600 shrink-0" />
                Tải CPU Tổng
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-orange-50 text-orange-700 border border-orange-200 whitespace-nowrap shrink-0">
                Core 0 & 1
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-orange-700 tracking-tight">
                {cpuLoadVal !== undefined ? Math.round(cpuLoadVal) : "--"}
              </span>
              <span className="text-base font-semibold text-orange-500">%</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.cpuLoad} color="#f97316" minRange={10.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 font-mono">
              <span>C0: <strong>{cpu0Val !== undefined ? `${Math.round(cpu0Val)}%` : "--"}</strong></span>
              <span>C1: <strong>{cpu1Val !== undefined ? `${Math.round(cpu1Val)}%` : "--"}</strong></span>
            </div>
          </div>

          {/* Card 7: RAM Heap Trống */}
          <div
            onClick={() => handleCardClick("freeHeap")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "freeHeap"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-teal-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Layers className="w-4 h-4 text-emerald-600 shrink-0" />
                RAM Heap Trống
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200 whitespace-nowrap shrink-0">
                SRAM
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-teal-700 tracking-tight">
                {freeHeapKb !== undefined ? freeHeapKb : "--"}
              </span>
              <span className="text-base font-semibold text-teal-500">KB</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.freeHeap} color="#14b8a6" minRange={20.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>SRAM khả dụng:</span>
              <span className="font-semibold text-teal-700">{freeHeapKb !== undefined ? `~${freeHeapKb} KB (Ổn định)` : "--"}</span>
            </div>
          </div>

          {/* Card 8: Tín hiệu Wi-Fi (RSSI) */}
          <div
            onClick={() => handleCardClick("wifiRssi")}
            className={`bg-white rounded-2xl border p-5 cursor-pointer relative overflow-hidden transition-all shadow-xs hover:shadow-md ${
              viewMode === "single" && selectedMetric === "wifiRssi"
                ? "border-teal-500 ring-2 ring-teal-500/20 bg-teal-50/20"
                : "border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between mb-2 gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-sky-700 flex items-center gap-1.5 whitespace-nowrap truncate">
                <Wifi className="w-4 h-4 text-sky-600 shrink-0" />
                Sóng Wi-Fi (RSSI)
              </span>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${
                  wifiVal === undefined
                    ? "bg-slate-100 text-slate-500 border-slate-200"
                    : wifiVal >= -65
                    ? "bg-sky-50 text-sky-700 border-sky-200"
                    : wifiVal >= -75
                    ? "bg-sky-50 text-sky-700 border-sky-200"
                    : "bg-amber-50 text-amber-700 border-amber-200"
                }`}
              >
                {wifiVal === undefined ? "Chờ đo" : wifiVal >= -65 ? "Rất mạnh" : wifiVal >= -75 ? "Tốt" : "Yếu"}
              </span>
            </div>

            <div className="flex items-baseline space-x-1.5 my-1">
              <span className="text-3xl font-extrabold font-mono text-sky-700 tracking-tight">
                {wifiVal !== undefined ? wifiVal : "--"}
              </span>
              <span className="text-base font-semibold text-emerald-600">dBm</span>
            </div>

            <div className="mt-2">
              <SparklineCanvas data={sparkSeries.wifiRssi} color="#0284c7" minRange={10.0} />
            </div>

            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 font-mono">
              <span>Gói tin: <strong className="text-slate-700">{seqVal !== undefined ? `#${seqVal}` : "--"}</strong></span>
              <span className="text-sky-700 font-medium">{wifiVal !== undefined && wifiVal >= -75 ? "Kết nối tốt" : "Cần kiểm tra AP"}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── PHẦN 3: MASTER DETAILED CHART (BIỂU ĐỒ CHI TIẾT TƯƠNG TÁC) ── */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 lg:p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col gap-3 border-b border-slate-100 pb-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Activity className="w-5 h-5 text-emerald-600" />
                <h2 className="text-base font-bold text-slate-900">
                  {viewMode === "climate"
                    ? "Biểu Đồ Toàn Cảnh: Khí Hậu & Môi Trường Kho"
                    : viewMode === "hardware"
                    ? "Biểu Đồ Toàn Cảnh: Chẩn Đoán Phần Cứng ESP32-S3"
                    : `Biểu Đồ Chi Tiết: ${METRIC_DEFINITIONS[selectedMetric].label} (${METRIC_DEFINITIONS[selectedMetric].unit})`}
                </h2>
                <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200">
                  {filterMode === "past_date"
                    ? `Ngày: ${new Date(selectedPastDate).toLocaleDateString("vi-VN")}`
                    : range === "5m"
                    ? "Realtime 1Hz"
                    : range === "1h"
                    ? "1 Giờ"
                    : range === "24h"
                    ? "24 Giờ"
                    : "7 Ngày"}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 flex items-center gap-2">
                <span>Trạm quan trắc:</span>
                {stations.length > 1 ? (
                  <select
                    value={selectedStationId}
                    onChange={(e) => setSelectedStationId(e.target.value)}
                    className="text-xs font-mono font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded px-2 py-0.5 cursor-pointer"
                  >
                    {stations.map((st) => (
                      <option key={st.deviceId} value={st.deviceId}>
                        {st.name} ({st.deviceId})
                      </option>
                    ))}
                  </select>
                ) : (
                  <strong className="text-slate-700 font-mono">
                    {station?.name || "Kho Tổng CENTRAL_WH"} ({selectedStationId || station?.deviceId || "CENTRAL_WH"})
                  </strong>
                )}
              </p>
            </div>

            {/* View Mode Buttons */}
            <div className="flex items-center gap-2">
              <div className="flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-medium">
                <button
                  onClick={() => setViewMode("climate")}
                  className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                    viewMode === "climate"
                      ? "bg-white text-slate-900 font-semibold shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Khí Hậu
                </button>
                <button
                  onClick={() => setViewMode("hardware")}
                  className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                    viewMode === "hardware"
                      ? "bg-white text-slate-900 font-semibold shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Phần Cứng
                </button>
                <button
                  onClick={() => setViewMode("single")}
                  className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                    viewMode === "single"
                      ? "bg-white text-slate-900 font-semibold shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Đơn Lẻ
                </button>
              </div>

              {/* Nút Xuất Báo Cáo CSV */}
              <button
                onClick={handleExportCsv}
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 flex items-center gap-1.5 text-xs font-medium transition-all cursor-pointer"
                title="Tải toàn bộ dữ liệu đang xem dạng file CSV"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span className="hidden sm:inline">Xuất CSV</span>
              </button>
            </div>
          </div>

          {/* Hàng điều khiển thời gian: Tab Gần Đây vs Lịch Sử Quá Khứ */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100/70">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-medium">
                <button
                  onClick={() => setFilterMode("recent")}
                  className={`px-3 py-1 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                    filterMode === "recent"
                      ? "bg-teal-600 text-white font-semibold shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Gần Đây</span>
                </button>
                <button
                  onClick={() => setFilterMode("past_date")}
                  className={`px-3 py-1 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                    filterMode === "past_date"
                      ? "bg-teal-600 text-white font-semibold shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Xem Ngày Quá Khứ</span>
                </button>
              </div>

              {filterMode === "recent" ? (
                /* Preset thời gian gần đây */
                <div className="flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-medium">
                  {(["5m", "1h", "24h", "7d"] as const).map((r) => (
                    <button
                      key={r}
                      onClick={() => setRange(r)}
                      className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                        range === r
                          ? "bg-white text-teal-700 font-semibold shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {r === "5m" ? "5 Phút" : r === "1h" ? "1 Giờ" : r === "24h" ? "24 Giờ" : "7 Ngày"}
                    </button>
                  ))}
                </div>
              ) : (
                /* Bộ chọn ngày trong quá khứ */
                <div className="flex items-center gap-1.5 flex-wrap">
                  <div className="flex items-center bg-white border border-slate-200 rounded-xl px-2.5 py-1 shadow-2xs gap-1.5 text-xs">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    <input
                      type="date"
                      value={selectedPastDate}
                      max={new Date().toISOString().split("T")[0]}
                      onChange={(e) => setSelectedPastDate(e.target.value)}
                      className="text-xs font-mono font-semibold text-slate-800 bg-transparent outline-none cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center gap-1 text-xs">
                    <button
                      onClick={() => setSelectedPastDate(new Date().toISOString().split("T")[0])}
                      className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-all cursor-pointer ${
                        selectedPastDate === new Date().toISOString().split("T")[0]
                          ? "bg-teal-50 border-teal-200 text-teal-700 font-bold"
                          : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      Hôm nay
                    </button>
                    <button
                      onClick={() => {
                        const yesterday = new Date();
                        yesterday.setDate(yesterday.getDate() - 1);
                        setSelectedPastDate(yesterday.toISOString().split("T")[0]);
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-[11px] font-medium transition-all cursor-pointer"
                    >
                      Hôm qua
                    </button>
                    <button
                      onClick={() => {
                        const d = new Date();
                        d.setDate(d.getDate() - 2);
                        setSelectedPastDate(d.toISOString().split("T")[0]);
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-[11px] font-medium transition-all cursor-pointer"
                    >
                      2 ngày trước
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Thanh tóm tắt nhanh kỳ xem (Period Stats Strip) */}
            {periodStats && (
              <div className="flex items-center gap-2 text-xs font-mono text-slate-500 overflow-x-auto">
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 whitespace-nowrap">
                  Mẫu: <strong>{periodStats.count}</strong>
                </span>
                <span className="px-2 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-100 whitespace-nowrap">
                  T: <strong>{periodStats.minTemp.toFixed(1)}</strong> ~ <strong>{periodStats.maxTemp.toFixed(1)}°C</strong> (TB {periodStats.avgTemp.toFixed(1)}°)
                </span>
                <span className="px-2 py-0.5 rounded-md bg-cyan-50 text-cyan-800 border border-cyan-100 whitespace-nowrap">
                  H: <strong>{periodStats.minHum.toFixed(1)}</strong> ~ <strong>{periodStats.maxHum.toFixed(1)}%</strong>
                </span>
                {periodStats.alertCount > 0 ? (
                  <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-bold whitespace-nowrap">
                    ⚠️ {periodStats.alertCount} vi phạm
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-md bg-teal-50 text-teal-700 border border-teal-200 whitespace-nowrap">
                    ✓ Đạt chuẩn GSP
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Khung vẽ biểu đồ Recharts (Tắt hoạt ảnh để triệt tiêu hoàn toàn giật lag) */}
        <div className="w-full h-80 sm:h-96 relative">
          {chartData.length === 0 ? (
            <div className="w-full h-full flex flex-col items-center justify-center bg-slate-50/70 rounded-xl border border-dashed border-slate-200 text-center p-6">
              <Radio className="w-10 h-10 text-slate-400 mb-2 animate-pulse" />
              <span className="text-sm font-semibold text-slate-700">Chưa có dữ liệu từ trạm cảm biến ESP32-S3</span>
              <span className="text-xs text-slate-500 mt-1 max-w-md">
                Biểu đồ sẽ tự động vẽ ngay khi nhận được gói tin dữ liệu thực tế đầu tiên từ thiết bị.
              </span>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              {viewMode === "climate" ? (
                <LineChart data={chartData} margin={{ top: 15, right: 15, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis dataKey="time" stroke="#94a3b8" fontSize={11} tickLine={false} />
                  <YAxis yAxisId="left" stroke="#0284c7" fontSize={11} domain={["auto", "auto"]} tickLine={false} />
                  <YAxis yAxisId="right" orientation="right" stroke="#06b6d4" fontSize={11} domain={[0, 100]} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#ffffff",
                      borderColor: "#e2e8f0",
                      borderRadius: "12px",
                      boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1)",
                      fontSize: "12px",
                      color: "#1e293b",
                    }}
                  />
                  {/* Ngưỡng GSP */}
                  <ReferenceLine yAxisId="left" y={station?.tempMax ?? 30} stroke="#ef4444" strokeDasharray="4 4" label={{ value: `Max ${station?.tempMax ?? 30}°C`, fill: "#ef4444", fontSize: 10 }} />
                  <ReferenceLine yAxisId="left" y={station?.tempMin ?? 10} stroke="#3b82f6" strokeDasharray="4 4" label={{ value: `Min ${station?.tempMin ?? 10}°C`, fill: "#3b82f6", fontSize: 10 }} />
                  <ReferenceLine yAxisId="right" y={station?.humMax ?? 90} stroke="#f59e0b" strokeDasharray="4 4" label={{ value: `Max ${station?.humMax ?? 90}%RH`, fill: "#f59e0b", fontSize: 10 }} />

                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="temperature"
                    name="Nhiệt độ (°C)"
                    stroke="#0284c7"
                    strokeWidth={2.2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="humidity"
                    name="Độ ẩm (%RH)"
                    stroke="#06b6d4"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="dewPoint"
                    name="Điểm sương (°C)"
                    stroke="#6366f1"
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              ) : viewMode === "hardware" ? (
                <LineChart data={chartData} margin={{ top: 15, right: 15, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis dataKey="time" stroke="#94a3b8" fontSize={11} tickLine={false} />
                  <YAxis yAxisId="left" stroke="#f59e0b" fontSize={11} domain={["auto", "auto"]} tickLine={false} />
                  <YAxis yAxisId="right" orientation="right" stroke="#f97316" fontSize={11} domain={[0, 100]} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#ffffff",
                      borderColor: "#e2e8f0",
                      borderRadius: "12px",
                      boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1)",
                      fontSize: "12px",
                      color: "#1e293b",
                    }}
                  />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="chipTemp"
                    name="Nhiệt độ Chip (°C)"
                    stroke="#f59e0b"
                    strokeWidth={2.2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="cpuLoad"
                    name="Tải CPU (%)"
                    stroke="#f97316"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="wifiRssi"
                    name="Wi-Fi RSSI (dBm)"
                    stroke="#0284c7"
                    strokeWidth={1.8}
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              ) : (
                <AreaChart data={chartData} margin={{ top: 15, right: 15, left: -10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="singleMetricGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={METRIC_DEFINITIONS[selectedMetric].color} stopOpacity={0.25} />
                      <stop offset="95%" stopColor={METRIC_DEFINITIONS[selectedMetric].color} stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis dataKey="time" stroke="#94a3b8" fontSize={11} tickLine={false} />
                  <YAxis stroke={METRIC_DEFINITIONS[selectedMetric].color} fontSize={11} domain={["auto", "auto"]} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#ffffff",
                      borderColor: "#e2e8f0",
                      borderRadius: "12px",
                      boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1)",
                      fontSize: "12px",
                      color: "#1e293b",
                    }}
                  />
                  {selectedMetric === "temperature" && (
                    <>
                      <ReferenceLine y={station?.tempMax ?? 30} stroke="#ef4444" strokeDasharray="4 4" label={{ value: `Max ${station?.tempMax ?? 30}°C`, fill: "#ef4444", fontSize: 10 }} />
                      <ReferenceLine y={station?.tempMin ?? 10} stroke="#3b82f6" strokeDasharray="4 4" label={{ value: `Min ${station?.tempMin ?? 10}°C`, fill: "#3b82f6", fontSize: 10 }} />
                    </>
                  )}
                  {selectedMetric === "humidity" && (
                    <ReferenceLine y={station?.humMax ?? 90} stroke="#f59e0b" strokeDasharray="4 4" label={{ value: `Max ${station?.humMax ?? 90}%RH`, fill: "#f59e0b", fontSize: 10 }} />
                  )}
                  {selectedMetric === "chipTemp" && (
                    <ReferenceLine y={75} stroke="#ef4444" strokeDasharray="4 4" label={{ value: "Cảnh báo 75°C", fill: "#ef4444", fontSize: 10 }} />
                  )}
                  <Area
                    type="monotone"
                    dataKey={selectedMetric}
                    name={`${METRIC_DEFINITIONS[selectedMetric].label} (${METRIC_DEFINITIONS[selectedMetric].unit})`}
                    stroke={METRIC_DEFINITIONS[selectedMetric].color}
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#singleMetricGrad)"
                    dot={false}
                    isAnimationActive={false}
                  />
                </AreaChart>
              )}
            </ResponsiveContainer>
          )}
        </div>

        {/* Master Chart Footer Stats */}
        <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono text-slate-500">
          <div>Điểm dữ liệu: <strong className="text-slate-800 font-semibold">{stats.count}</strong></div>
          <div>Thấp nhất: <strong className="text-slate-800 font-semibold">{stats.min}</strong></div>
          <div>Cao nhất: <strong className="text-slate-800 font-semibold">{stats.max}</strong></div>
          <div>Trung bình: <strong className="text-slate-800 font-semibold">{stats.avg}</strong></div>
        </div>
      </div>

      {/* ── TOAST THÔNG BÁO KẾT QUẢ TEST ── */}
      {toastMessage && (
        <div
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-3 text-xs font-medium transition-all ${
            toastMessage.type === "success"
              ? "bg-sky-950 text-sky-100 border-sky-700"
              : "bg-rose-950 text-rose-100 border-rose-700"
          }`}
        >
          <div className={`w-2 h-2 rounded-full ${toastMessage.type === "success" ? "bg-sky-400" : "bg-rose-400"}`} />
          <span>{toastMessage.text}</span>
          <button onClick={() => setToastMessage(null)} className="ml-2 hover:opacity-75 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── MODAL XÁC NHẬN TEST CẢNH BÁO IOT ── */}
      {testModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-3xl max-w-md w-full border border-slate-200 shadow-2xl p-6 relative overflow-hidden">
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div
                  className={`p-3 rounded-2xl ${
                    testAlertType === "FIRE_EMERGENCY" ? "bg-rose-100 text-emerald-600" : "bg-amber-100 text-amber-600"
                  }`}
                >
                  {testAlertType === "FIRE_EMERGENCY" ? <Flame className="w-6 h-6" /> : <Bell className="w-6 h-6" />}
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {testAlertType === "FIRE_EMERGENCY"
                      ? "Kích Hoạt Test Chuông Hỏa Hoạn?"
                      : "Gửi Test Cảnh Báo Quá Nhiệt GSP?"}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono">
                    Trạm: {station?.deviceId || "Chưa gán"} ({currentFacilityLabel})
                  </p>
                </div>
              </div>
              <button
                onClick={() => setTestModalOpen(false)}
                disabled={testSending}
                className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 mb-5 text-xs text-slate-600 space-y-2">
              <p>
                {testAlertType === "FIRE_EMERGENCY" ? (
                  <>
                    Hệ thống sẽ phát tín hiệu <strong className="text-rose-700">Báo Động Hỏa Hoạn (≥ {station?.fireThreshold ?? 50}°C)</strong>{" "}
                    với chuông cuộc gọi khẩn cấp CHỈ tới điện thoại Quản lý <strong>{currentFacilityLabel}</strong>.
                  </>
                ) : (
                  <>
                    Hệ thống sẽ gửi <strong className="text-amber-700">Cảnh Báo Quá Nhiệt GSP</strong> thử
                    nghiệm tới điện thoại Quản lý <strong>{currentFacilityLabel}</strong>.
                  </>
                )}
              </p>
              <div className="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200 text-amber-800 text-[11px] leading-relaxed">
                <strong>Lưu ý:</strong> Đây là tín hiệu thử nghiệm. Hệ thống <strong>không ghi nhận vào CSDL</strong> để
                tránh làm sai lệch báo cáo chỉ số vận hành kho thực tế.
              </div>
            </div>

            <div className="flex items-center justify-end gap-3">
              <button
                onClick={() => setTestModalOpen(false)}
                disabled={testSending}
                className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                Hủy bỏ
              </button>
              <button
                onClick={handleExecuteTestAlert}
                disabled={testSending}
                className={`px-5 py-2.5 rounded-xl text-white text-xs font-bold transition flex items-center gap-2 cursor-pointer disabled:opacity-50 shadow-md ${
                  testAlertType === "FIRE_EMERGENCY"
                    ? "bg-rose-600 hover:bg-rose-700 shadow-rose-500/20"
                    : "bg-amber-600 hover:bg-amber-700 shadow-amber-500/20"
                }`}
              >
                {testSending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Đang gửi tín hiệu...</span>
                  </>
                ) : (
                  <span>Xác nhận gửi test</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default GspTelemetryDashboard;
