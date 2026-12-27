import React, { useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  ShieldAlert,
  Trash2,
  Edit3,
  Copy,
  Check,
  Building2,
  Warehouse,
  Flame,
  AlertTriangle,
  Wifi,
  WifiOff,
  X,
  Clock,
  Fingerprint,
  UploadCloud,
  RotateCcw,
  Bluetooth,
  CheckCircle2,
  FileKey2,
} from "lucide-react";
import {
  sensorTelemetryService,
  SensorStation,
  ProvisionIotDevicePayload,
  DispatchOtaPayload,
  IotDeviceStatus,
} from "../../services/inventory/sensorTelemetry.service";
import { branchService } from "../../services/admin/branch.service";

interface BranchOption {
  branchCode: string;
  name: string;
}

type ConfirmActionType = "reopen" | "revoke" | "delete";

interface ConfirmActionState {
  type: ConfirmActionType;
  device: SensorStation;
}

function formatDateTime(iso?: string): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateOnly(iso?: string): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function formatShortSerial(serial?: string): string {
  if (!serial) return "--";
  const clean = serial.trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-6)}`;
}

function getEnrollWindowRemaining(enrollExpiresAt: string | undefined, nowMs: number): {
  expired: boolean;
  label: string;
} {
  if (!enrollExpiresAt) {
    return { expired: true, label: "Hết hạn cửa sổ đăng ký" };
  }
  const expiresMs = new Date(enrollExpiresAt).getTime();
  if (Number.isNaN(expiresMs)) {
    return { expired: true, label: "Không rõ thời hạn" };
  }
  const diffSec = Math.floor((expiresMs - nowMs) / 1000);
  if (diffSec <= 0) {
    return { expired: true, label: "Đã hết hạn (15 phút)" };
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    expired: false,
    label: `Còn ${mins}:${secs.toString().padStart(2, "0")}`,
  };
}

function normalizeStatus(device: SensorStation): IotDeviceStatus {
  if (
    device.status === "AWAITING_ENROLL" ||
    device.status === "PENDING_APPROVAL" ||
    device.status === "ACTIVE" ||
    device.status === "REVOKED"
  ) {
    return device.status;
  }
  return device.isActive ? "ACTIVE" : "REVOKED";
}

export function IotDeviceManagement() {
  const [devices, setDevices] = useState<SensorStation[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [filterType, setFilterType] = useState<"ALL" | "WAREHOUSE" | "BRANCH">("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | IotDeviceStatus>("ALL");
  const [toast, setToast] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Modal cấp phát / chỉnh sửa thiết bị
  const [modalOpen, setModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<SensorStation | null>(null);
  const [form, setForm] = useState<ProvisionIotDevicePayload>({
    deviceId: "",
    name: "",
    targetType: "WAREHOUSE",
    targetId: "CENTRAL_WH",
    facilityName: "Kho Tổng Trung Tâm",
    tempMin: 15,
    tempMax: 30,
    humMax: 70,
    fireThreshold: 50,
  });

  // Modal hướng dẫn BLE Provisioning sau khi đăng ký thiết bị mới (không chứa secret)
  const [enrolledGuideDevice, setEnrolledGuideDevice] = useState<SensorStation | null>(null);

  // Modal xác nhận Duyệt & Ký chứng chỉ X.509 từ CSR đang chờ
  const [approveTarget, setApproveTarget] = useState<SensorStation | null>(null);
  const [selectedApproveFingerprint, setSelectedApproveFingerprint] = useState<string>("");
  const [approveConfirmInput, setApproveConfirmInput] = useState<string>("");

  // Modal Signed HTTPS OTA
  const [otaTargetDevice, setOtaTargetDevice] = useState<SensorStation | null>(null);
  const [otaForm, setOtaForm] = useState<DispatchOtaPayload>({
    version: "",
    url: "",
    sha256: "",
    signature: "",
  });
  const [otaJsonHelper, setOtaJsonHelper] = useState("");
  const [otaError, setOtaError] = useState<string | null>(null);

  // Modal xác nhận hành động bảo mật (Re-enroll / Revoke / Delete)
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState | null>(null);

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 5000);
  };

  const fetchData = async () => {
    try {
      setLoading(true);
      const [devRes, brRaw] = await Promise.all([
        sensorTelemetryService.adminListDevices(),
        branchService.getBranches().catch(() => []),
      ]);
      if (devRes?.success && Array.isArray(devRes.data)) {
        setDevices(devRes.data);
      }
      const rawList = Array.isArray(brRaw) ? brRaw : brRaw?.data || [];
      setBranches(
        rawList
          .filter((b: any) => Boolean(b?.branchCode || b?.id))
          .map((b: any) => ({
            branchCode: String(b.branchCode || b.id),
            name: String(b.name || b.branchCode || b.id),
          })),
      );
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Không thể tải danh sách thiết bị IoT", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  // Cập nhật bộ đếm thời gian cửa sổ đăng ký 15 phút khi có trạm đang AWAITING_ENROLL hoặc PENDING_APPROVAL
  const hasOpenEnrollWindow = useMemo(
    () =>
      devices.some((d) => {
        const st = normalizeStatus(d);
        return st === "AWAITING_ENROLL" || st === "PENDING_APPROVAL";
      }),
    [devices],
  );

  useEffect(() => {
    if (!hasOpenEnrollWindow && !enrolledGuideDevice) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasOpenEnrollWindow, enrolledGuideDevice]);

  const handleCopyText = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      showToast("Không thể sao chép vào bộ nhớ tạm", "error");
    }
  };

  const openProvisionModal = () => {
    setEditingDevice(null);
    setForm({
      deviceId: "ESP32S3_",
      name: "Trạm Quan Trắc GSP - Kho Tổng",
      targetType: "WAREHOUSE",
      targetId: "CENTRAL_WH",
      facilityName: "Kho Tổng Trung Tâm",
      tempMin: 15,
      tempMax: 30,
      humMax: 70,
      fireThreshold: 50,
    });
    setModalOpen(true);
  };

  const openEditModal = (device: SensorStation) => {
    setEditingDevice(device);
    setForm({
      deviceId: device.deviceId,
      name: device.name,
      targetType: device.targetType === "BRANCH" ? "BRANCH" : "WAREHOUSE",
      targetId: device.targetId || "CENTRAL_WH",
      facilityName:
        device.facilityName ||
        (device.targetType === "BRANCH" ? `Chi nhánh ${device.targetId}` : "Kho Tổng Trung Tâm"),
      tempMin: device.tempMin ?? 15,
      tempMax: device.tempMax ?? 30,
      humMax: device.humMax ?? 70,
      fireThreshold: device.fireThreshold ?? 50,
    });
    setModalOpen(true);
  };

  const openOtaModal = (device: SensorStation) => {
    setOtaTargetDevice(device);
    setOtaForm({
      version: device.otaTarget?.version || "",
      url: device.otaTarget?.url || "",
      sha256: device.otaTarget?.sha256 || "",
      signature: device.otaTarget?.signature || "",
    });
    setOtaJsonHelper("");
    setOtaError(null);
  };

  const handleParseOtaJson = (raw: string) => {
    setOtaJsonHelper(raw);
    setOtaError(null);
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const parsed = JSON.parse(trimmed);
      setOtaForm((prev) => ({
        version: typeof parsed.version === "string" ? parsed.version.trim() : prev.version,
        url: typeof parsed.url === "string" ? parsed.url.trim() : prev.url,
        sha256: typeof parsed.sha256 === "string" ? parsed.sha256.trim() : prev.sha256,
        signature: typeof parsed.signature === "string" ? parsed.signature.trim() : prev.signature,
      }));
    } catch {
      // Người dùng có thể đang gõ dở JSON
    }
  };

  const handleTargetTypeChange = (nextType: "WAREHOUSE" | "BRANCH") => {
    if (nextType === "WAREHOUSE") {
      setForm((prev) => ({
        ...prev,
        targetType: "WAREHOUSE",
        targetId: "CENTRAL_WH",
        facilityName: "Kho Tổng Trung Tâm",
      }));
    } else {
      const firstBranch = branches[0];
      setForm((prev) => ({
        ...prev,
        targetType: "BRANCH",
        targetId: firstBranch?.branchCode || "",
        facilityName: firstBranch?.name || "",
      }));
    }
  };

  const handleBranchSelect = (branchCode: string) => {
    const matched = branches.find((b) => b.branchCode === branchCode);
    setForm((prev) => ({
      ...prev,
      targetId: branchCode,
      facilityName: matched ? matched.name : `Chi nhánh ${branchCode}`,
      name: editingDevice ? prev.name : `Trạm Cảm Biến GSP - ${matched ? matched.name : branchCode}`,
    }));
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSubmitting(true);
      if (editingDevice) {
        const res = await sensorTelemetryService.adminUpdateDevice(editingDevice.deviceId, {
          name: form.name,
          targetType: form.targetType,
          targetId: form.targetId,
          facilityName: form.facilityName,
          tempMin: Number(form.tempMin),
          tempMax: Number(form.tempMax),
          humMax: Number(form.humMax),
          fireThreshold: Number(form.fireThreshold),
        });
        showToast(
          res?.message ||
            `Đã cập nhật thiết bị ${editingDevice.deviceId} và đồng bộ ngưỡng qua MQTT retained cmd`,
        );
      } else {
        const res = await sensorTelemetryService.adminProvisionDevice({
          ...form,
          tempMin: Number(form.tempMin),
          tempMax: Number(form.tempMax),
          humMax: Number(form.humMax),
          fireThreshold: Number(form.fireThreshold),
        });
        showToast(
          res?.message ||
            `Đã mở cửa sổ đăng ký CSR 15 phút cho ${res.data.deviceId}`,
        );
        setEnrolledGuideDevice(res.data);
      }
      setModalOpen(false);
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Lỗi lưu thông tin thiết bị ESP32", "error");
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (approveTarget) {
      const candidates =
        approveTarget.pendingCandidateFingerprints &&
        approveTarget.pendingCandidateFingerprints.length > 0
          ? approveTarget.pendingCandidateFingerprints
          : approveTarget.pendingFingerprint
            ? [approveTarget.pendingFingerprint]
            : [];
      setSelectedApproveFingerprint(candidates.length === 1 ? candidates[0] : "");
      setApproveConfirmInput("");
    } else {
      setSelectedApproveFingerprint("");
      setApproveConfirmInput("");
    }
  }, [approveTarget]);

  const normalizeFpHex = (value: string) =>
    String(value || "")
      .toUpperCase()
      .replace(/[^A-F0-9]/g, "");

  const isApproveFingerprintConfirmed = useMemo(() => {
    if (!approveTarget) return false;
    const candidates =
      approveTarget.pendingCandidateFingerprints &&
      approveTarget.pendingCandidateFingerprints.length > 0
        ? approveTarget.pendingCandidateFingerprints
        : approveTarget.pendingFingerprint
          ? [approveTarget.pendingFingerprint]
          : [];
    const targetFp =
      selectedApproveFingerprint.trim() || (candidates.length === 1 ? candidates[0] : "");
    const normTarget = normalizeFpHex(targetFp);
    const normInput = normalizeFpHex(approveConfirmInput);
    if (normTarget.length !== 16 || normInput.length < 8) return false;
    return normInput === normTarget || (normInput.length === 8 && normTarget.endsWith(normInput));
  }, [approveTarget, selectedApproveFingerprint, approveConfirmInput]);

  const handleApproveEnroll = async () => {
    if (!approveTarget) return;
    const candidates =
      approveTarget.pendingCandidateFingerprints &&
      approveTarget.pendingCandidateFingerprints.length > 0
        ? approveTarget.pendingCandidateFingerprints
        : approveTarget.pendingFingerprint
          ? [approveTarget.pendingFingerprint]
          : [];
    const targetFp = selectedApproveFingerprint.trim() || (candidates.length === 1 ? candidates[0] : "");
    if (!targetFp) {
      showToast("Vui lòng chọn chính xác Key Fingerprint khớp với phần cứng ESP32-S3!", "error");
      return;
    }
    if (!isApproveFingerprintConfirmed) {
      showToast(
        "Vui lòng nhập chính xác 8 ký tự cuối (hoặc đủ 16 ký tự) của Key Fingerprint từ phần cứng để xác nhận!",
        "error",
      );
      return;
    }
    try {
      setSubmitting(true);
      const res = await sensorTelemetryService.adminApproveEnroll(approveTarget.deviceId, targetFp);
      showToast(
        res?.message || `Đã ký và cấp chứng chỉ X.509 (mTLS) cho ${approveTarget.deviceId}`,
      );
      setApproveTarget(null);
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Không thể phê duyệt CSR thiết bị", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecuteConfirmAction = async () => {
    if (!confirmAction) return;
    const { type, device } = confirmAction;
    try {
      setSubmitting(true);
      if (type === "reopen") {
        const res = await sensorTelemetryService.adminReopenEnroll(device.deviceId);
        showToast(
          res?.message || `Đã mở cửa sổ cấp lại chứng chỉ 15 phút cho ${device.deviceId}`,
        );
        setEnrolledGuideDevice(res.data);
      } else if (type === "revoke") {
        const res = await sensorTelemetryService.adminRevokeDevice(device.deviceId);
        showToast(
          res?.message || `Đã thu hồi vĩnh viễn chứng chỉ của ${device.deviceId} vào CRL`,
        );
      } else if (type === "delete") {
        const res = await sensorTelemetryService.adminDeleteDevice(device.deviceId);
        showToast(res?.message || `Đã xóa thiết bị ${device.deviceId}`);
      }
      setConfirmAction(null);
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Không thể thực hiện thao tác trên thiết bị", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitOta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otaTargetDevice) return;
    const version = otaForm.version.trim();
    const url = otaForm.url.trim();
    const sha256 = otaForm.sha256.trim().toLowerCase();
    const signature = otaForm.signature.trim();

    if (!version) {
      setOtaError("Vui lòng nhập phiên bản firmware (ví dụ: 5.0.1).");
      return;
    }
    if (!/^https:\/\/.+/i.test(url)) {
      setOtaError("URL firmware OTA bắt buộc phải sử dụng giao thức HTTPS (https://...).");
      return;
    }
    if (!/^[a-f0-9]{64}$/i.test(sha256)) {
      setOtaError("SHA-256 phải gồm đúng 64 ký tự thập lục phân (hex).");
      return;
    }
    if (!signature) {
      setOtaError("Vui lòng nhập chữ ký số ECDSA P-256 từ scripts/sign-firmware.mjs.");
      return;
    }

    try {
      setSubmitting(true);
      setOtaError(null);
      const res = await sensorTelemetryService.adminDispatchOta(otaTargetDevice.deviceId, {
        version,
        url,
        sha256,
        signature,
      });
      showToast(
        res?.message ||
          `Đã gửi lệnh Signed HTTPS OTA v${version} tới ${otaTargetDevice.deviceId} qua MQTT`,
      );
      setOtaTargetDevice(null);
      await fetchData();
    } catch (err: any) {
      setOtaError(err?.response?.data?.message || "Lỗi gửi lệnh cập nhật Signed OTA");
    } finally {
      setSubmitting(false);
    }
  };

  const filteredDevices = useMemo(() => {
    return devices.filter((d) => {
      const matchesFacility =
        filterType === "ALL" || (d.targetType || "WAREHOUSE") === filterType;
      const status = normalizeStatus(d);
      const matchesStatus = statusFilter === "ALL" || status === statusFilter;
      return matchesFacility && matchesStatus;
    });
  }, [devices, filterType, statusFilter]);

  const stats = useMemo(() => {
    let activeCount = 0;
    let onlineCount = 0;
    let pendingApprovalCount = 0;
    let awaitingEnrollCount = 0;
    let revokedCount = 0;

    for (const d of devices) {
      const st = normalizeStatus(d);
      if (st === "ACTIVE") {
        activeCount++;
        if (d.online) onlineCount++;
      } else if (st === "PENDING_APPROVAL") {
        pendingApprovalCount++;
      } else if (st === "AWAITING_ENROLL") {
        awaitingEnrollCount++;
      } else if (st === "REVOKED") {
        revokedCount++;
      }
    }

    return {
      total: devices.length,
      activeCount,
      onlineCount,
      pendingTotal: pendingApprovalCount + awaitingEnrollCount,
      pendingApprovalCount,
      awaitingEnrollCount,
      revokedCount,
    };
  }, [devices]);

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 lg:p-8 flex flex-col gap-6 text-slate-800">
      {toast && (
        <div
          className={`fixed top-5 right-5 z-50 px-4 py-3 rounded-xl shadow-lg border text-sm font-medium flex items-center gap-2 max-w-md ${
            toast.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          <span>{toast.text}</span>
          <button
            onClick={() => setToast(null)}
            className="ml-2 opacity-60 hover:opacity-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-xs">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-teal-50 border border-teal-200 text-teal-600 flex items-center justify-center shrink-0">
            <Cpu className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-slate-900">
                Cấp Phát &amp; Quản Trị PKI Thiết Bị IoT (ESP32-S3)
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                Zero-Trust X.509 mTLS
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Admin IT cấp cửa sổ đăng ký CSR 15 phút, đối chiếu Key Fingerprint để ký chứng chỉ X.509 (MQTTS mTLS), đẩy Signed OTA và thu hồi vĩnh viễn qua CRL.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={fetchData}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            Làm mới
          </button>
          <button
            onClick={openProvisionModal}
            className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold flex items-center gap-2 shadow-xs cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Đăng ký ESP32 mới
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500 uppercase">Tổng trạm IoT</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{stats.total}</div>
          <div className="text-[11px] text-slate-400 mt-1">Kho Tổng &amp; Hệ thống Chi nhánh</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-emerald-600 uppercase">
            Đang hoạt động (ACTIVE)
          </div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{stats.activeCount}</div>
          <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1">
            <Wifi className="w-3 h-3 text-emerald-500" />
            <span>{stats.onlineCount} trực tuyến (LWT)</span>
          </div>
        </div>

        <div className="bg-white border border-amber-200/80 rounded-2xl p-4">
          <div className="text-xs font-semibold text-amber-700 uppercase">
            Chờ duyệt CSR / Đăng ký
          </div>
          <div className="text-2xl font-bold text-amber-700 mt-1">{stats.pendingTotal}</div>
          <div className="text-[11px] text-amber-700/80 mt-1">
            {stats.pendingApprovalCount} chờ duyệt CSR • {stats.awaitingEnrollCount} chờ nạp Wi-Fi
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-rose-600 uppercase">
            Đã thu hồi (REVOKED)
          </div>
          <div className="text-2xl font-bold text-rose-700 mt-1">{stats.revokedCount}</div>
          <div className="text-[11px] text-slate-400 mt-1">Khóa vĩnh viễn trong CRL</div>
        </div>
      </div>

      {/* Banner nhắc duyệt nếu có thiết bị đang PENDING_APPROVAL */}
      {stats.pendingApprovalCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <Fingerprint className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900">
              <div className="font-bold">
                Có {stats.pendingApprovalCount} thiết bị ESP32 đã gửi CSR và đang chờ Admin IT đối chiếu Key Fingerprint để cấp chứng chỉ X.509!
              </div>
              <div className="text-amber-800/80 mt-0.5">
                Kiểm tra khớp mã Fingerprint hiển thị trên màn hình mạch trước khi bấm “Duyệt &amp; Cấp Cert X.509”.
              </div>
            </div>
          </div>
          <button
            onClick={() => setStatusFilter(statusFilter === "PENDING_APPROVAL" ? "ALL" : "PENDING_APPROVAL")}
            className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
          >
            {statusFilter === "PENDING_APPROVAL" ? "Hiện tất cả trạng thái" : "Lọc thiết bị chờ duyệt"}
          </button>
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {(["ALL", "WAREHOUSE", "BRANCH"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setFilterType(t)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                filterType === t
                  ? "bg-slate-900 text-white border-slate-900"
                  : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
              }`}
            >
              {t === "ALL" ? "Tất cả cơ sở" : t === "WAREHOUSE" ? "Kho Tổng" : "Cơ sở Chi nhánh"}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {(["ALL", "PENDING_APPROVAL", "AWAITING_ENROLL", "ACTIVE", "REVOKED"] as const).map(
            (st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                  statusFilter === st
                    ? "bg-teal-600 text-white border-teal-600"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {st === "ALL"
                  ? "Mọi trạng thái"
                  : st === "PENDING_APPROVAL"
                  ? "Chờ duyệt CSR"
                  : st === "AWAITING_ENROLL"
                  ? "Chờ nạp Wi-Fi"
                  : st}
              </button>
            ),
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase">
                <th className="py-3.5 px-4">Thiết bị (Device ID)</th>
                <th className="py-3.5 px-4">Cơ sở sở hữu</th>
                <th className="py-3.5 px-4">Ngưỡng GSP / Cháy</th>
                <th className="py-3.5 px-4 min-w-[290px]">Chứng chỉ X.509 (mTLS)</th>
                <th className="py-3.5 px-4">Trạng thái</th>
                <th className="py-3.5 px-4 text-right">Hành động</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    Đang tải danh sách thiết bị IoT...
                  </td>
                </tr>
              ) : filteredDevices.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500">
                    Không có thiết bị ESP32 nào phù hợp bộ lọc. Hãy bấm{" "}
                    <strong>“Đăng ký ESP32 mới”</strong> để mở cửa sổ đăng ký CSR 15 phút.
                  </td>
                </tr>
              ) : (
                filteredDevices.map((d) => {
                  const status = normalizeStatus(d);
                  const enrollWindow =
                    status === "AWAITING_ENROLL" || status === "PENDING_APPROVAL"
                      ? getEnrollWindowRemaining(d.enrollExpiresAt, nowMs)
                      : null;
                  const canReopen =
                    status === "REVOKED" ||
                    status === "ACTIVE" ||
                    status === "PENDING_APPROVAL" ||
                    (status === "AWAITING_ENROLL" && Boolean(enrollWindow?.expired));

                  return (
                    <tr
                      key={d.deviceId}
                      className={
                        status === "PENDING_APPROVAL"
                          ? "bg-amber-50/40 hover:bg-amber-50/70"
                          : "hover:bg-slate-50/70"
                      }
                    >
                      {/* Cột 1: Thiết bị */}
                      <td className="py-3.5 px-4 align-top">
                        <div className="font-mono font-bold text-slate-900">{d.deviceId}</div>
                        <div className="text-xs text-slate-600 mt-0.5">{d.name}</div>
                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                          {d.fwVersion && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">
                              FW {d.fwVersion}
                            </span>
                          )}
                          {d.configVersion !== undefined && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-500">
                              cfg v{d.configVersion}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Cột 2: Cơ sở */}
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex items-center gap-1.5 font-medium text-slate-800">
                          {d.targetType === "BRANCH" ? (
                            <Building2 className="w-4 h-4 text-indigo-500 shrink-0" />
                          ) : (
                            <Warehouse className="w-4 h-4 text-teal-600 shrink-0" />
                          )}
                          <span>{d.facilityName || d.targetId}</span>
                        </div>
                        <div className="text-xs text-slate-400 font-mono mt-0.5">
                          {d.targetType} • {d.targetId}
                        </div>
                      </td>

                      {/* Cột 3: Ngưỡng GSP / Cháy */}
                      <td className="py-3.5 px-4 align-top">
                        <div className="text-xs text-slate-700">
                          GSP: <strong>{d.tempMin ?? 15}–{d.tempMax ?? 30}°C</strong> • ≤{" "}
                          <strong>{d.humMax ?? 70}%</strong>
                        </div>
                        <div className="text-xs text-rose-600 font-semibold flex items-center gap-1 mt-1">
                          <Flame className="w-3.5 h-3.5" />
                          Báo cháy: ≥ {d.fireThreshold ?? 50}°C
                        </div>
                      </td>

                      {/* Cột 4: Chứng chỉ X.509 (mTLS) */}
                      <td className="py-3.5 px-4 align-top">
                        {status === "AWAITING_ENROLL" && (
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                                  enrollWindow?.expired
                                    ? "bg-rose-50 text-rose-700 border-rose-200"
                                    : "bg-sky-50 text-sky-700 border-sky-200"
                                }`}
                              >
                                <Clock className="w-3 h-3" />
                                {enrollWindow?.label}
                              </span>
                              {d.enrollExpiresAt && (
                                <span className="text-[11px] text-slate-400">
                                  (đến {formatDateTime(d.enrollExpiresAt)})
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-600 leading-relaxed flex items-start gap-1.5">
                              <Bluetooth className="w-3.5 h-3.5 text-sky-600 shrink-0 mt-0.5" />
                              <span>
                                Dùng app <strong>ESP BLE Provisioning</strong> nạp Wi-Fi cho mạch để tự tạo cặp khóa ECDSA &amp; gửi CSR.
                              </span>
                            </p>
                          </div>
                        )}

                        {status === "PENDING_APPROVAL" && (
                          <div className="space-y-2">
                            <div className="bg-amber-100/70 border border-amber-300 rounded-xl p-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 flex items-center gap-1">
                                  <Fingerprint className="w-3.5 h-3.5" />
                                  Key Fingerprint chờ đối chiếu
                                </span>
                                {d.pendingFingerprint && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleCopyText(d.pendingFingerprint!, `fp-${d.deviceId}`)
                                    }
                                    className="text-[11px] text-amber-800 hover:text-amber-950 flex items-center gap-0.5 cursor-pointer"
                                    title="Sao chép Fingerprint"
                                  >
                                    {copiedId === `fp-${d.deviceId}` ? (
                                      <Check className="w-3 h-3" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                )}
                              </div>
                              <div className="font-mono text-sm font-extrabold text-slate-900 tracking-wide mt-1">
                                {d.pendingFingerprint || "--"}
                              </div>
                              {d.pendingCandidateFingerprints &&
                                d.pendingCandidateFingerprints.length > 1 && (
                                  <div className="mt-1 text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                    ⚠ {d.pendingCandidateFingerprints.length} ứng viên CSR — kiểm tra kỹ khi duyệt!
                                  </div>
                                )}
                            </div>
                            {enrollWindow && (
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                                    enrollWindow.expired
                                      ? "bg-rose-50 text-rose-700 border-rose-200"
                                      : "bg-amber-50 text-amber-800 border-amber-200"
                                  }`}
                                >
                                  <Clock className="w-3 h-3" />
                                  {enrollWindow.label}
                                </span>
                              </div>
                            )}
                            {enrollWindow?.expired ? (
                              <button
                                type="button"
                                onClick={() => setConfirmAction({ type: "reopen", device: d })}
                                className="w-full px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                              >
                                <RotateCcw className="w-4 h-4" />
                                Mở lại cửa sổ 15 phút (Re-enroll)
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setApproveTarget(d)}
                                className="w-full px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                              >
                                <ShieldCheck className="w-4 h-4" />
                                Duyệt &amp; Cấp Cert X.509
                              </button>
                            )}
                          </div>
                        )}

                        {status === "ACTIVE" && (
                          <div className="space-y-1 text-xs">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <FileKey2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <code className="font-mono font-semibold text-slate-800 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                                {d.certFingerprint || "--"}
                              </code>
                              {d.certFingerprint && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyText(d.certFingerprint!, `cert-${d.deviceId}`)
                                  }
                                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                                  title="Sao chép Cert Fingerprint"
                                >
                                  {copiedId === `cert-${d.deviceId}` ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap font-mono">
                              <span title={d.certSerial || ""}>
                                Serial: <strong className="text-slate-700">{formatShortSerial(d.certSerial)}</strong>
                              </span>
                              <span>•</span>
                              <span>
                                HSD: <strong className="text-slate-700">{formatDateOnly(d.certExpiresAt)}</strong>
                              </span>
                            </div>
                            {d.certExpiringSoon && (
                              <div
                                className={`text-[11px] font-semibold rounded-md px-2 py-0.5 inline-flex items-center gap-1 mt-0.5 border ${
                                  (d.certDaysRemaining ?? 0) <= 0
                                    ? "bg-rose-50 text-rose-700 border-rose-200"
                                    : "bg-amber-50 text-amber-800 border-amber-200"
                                }`}
                              >
                                <Clock className="w-3 h-3" />
                                <span>
                                  {(d.certDaysRemaining ?? 0) <= 0
                                    ? "Chứng chỉ đã hết hạn — cần Re-enroll"
                                    : `Sắp hết hạn (còn ${d.certDaysRemaining} ngày) — nên Re-enroll`}
                                </span>
                              </div>
                            )}
                            {d.otaTarget?.version && (
                              <div className="text-[11px] text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-2 py-0.5 inline-flex items-center gap-1 mt-0.5">
                                <UploadCloud className="w-3 h-3" />
                                <span>OTA đã đẩy: v{d.otaTarget.version}</span>
                              </div>
                            )}
                          </div>
                        )}

                        {status === "REVOKED" && (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                              <ShieldAlert className="w-3.5 h-3.5" />
                              REVOKED (CRL)
                            </span>
                            <p className="text-[11px] text-rose-700 leading-relaxed">
                              Chứng chỉ đã thu hồi vĩnh viễn vào CRL. Muốn dùng lại mạch phải bấm{" "}
                              <strong>“Cấp lại chứng chỉ (Re-enroll)”</strong>.
                            </p>
                            {d.certSerial && (
                              <div className="text-[11px] font-mono text-slate-400 line-through" title={d.certSerial}>
                                Serial cũ: {formatShortSerial(d.certSerial)}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Cột 5: Trạng thái & LWT Online/Offline */}
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex flex-col gap-1.5">
                          {status === "ACTIVE" && (
                            <span className="inline-flex items-center gap-1 w-fit px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <ShieldCheck className="w-3.5 h-3.5" />
                              ACTIVE
                            </span>
                          )}
                          {status === "PENDING_APPROVAL" && (
                            <span className="inline-flex items-center gap-1 w-fit px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-300">
                              <Fingerprint className="w-3.5 h-3.5" />
                              PENDING_APPROVAL
                            </span>
                          )}
                          {status === "AWAITING_ENROLL" && (
                            <span className="inline-flex items-center gap-1 w-fit px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                              <Clock className="w-3.5 h-3.5" />
                              AWAITING_ENROLL
                            </span>
                          )}
                          {status === "REVOKED" && (
                            <span className="inline-flex items-center gap-1 w-fit px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                              <ShieldOff className="w-3.5 h-3.5" />
                              REVOKED
                            </span>
                          )}

                          {status === "ACTIVE" && (
                            <div className="flex flex-col gap-0.5">
                              <span
                                className={`text-[11px] font-medium flex items-center gap-1 ${
                                  d.online ? "text-emerald-600" : "text-slate-400"
                                }`}
                              >
                                {d.online ? (
                                  <>
                                    <Wifi className="w-3 h-3 text-emerald-500" /> Online (MQTT LWT)
                                  </>
                                ) : (
                                  <>
                                    <WifiOff className="w-3 h-3 text-slate-400" /> Offline (LWT)
                                  </>
                                )}
                              </span>
                              {d.lastSeenAt && (
                                <span className="text-[10px] text-slate-400">
                                  Lần cuối: {formatDateTime(d.lastSeenAt)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Cột 6: Hành động */}
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {status === "PENDING_APPROVAL" && !enrollWindow?.expired && (
                            <button
                              onClick={() => setApproveTarget(d)}
                              title="Duyệt CSR & Cấp chứng chỉ X.509"
                              className="p-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 cursor-pointer"
                            >
                              <ShieldCheck className="w-4 h-4" />
                            </button>
                          )}

                          {canReopen && (
                            <button
                              onClick={() => setConfirmAction({ type: "reopen", device: d })}
                              title="Cấp lại chứng chỉ (Re-enroll 15 phút)"
                              className="p-2 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-700 cursor-pointer"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          )}

                          <button
                            onClick={() => openEditModal(d)}
                            title="Sửa cơ sở & ngưỡng GSP (tự đẩy MQTT)"
                            className="p-2 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>

                          {status === "ACTIVE" && (
                            <button
                              onClick={() => openOtaModal(d)}
                              title="Đẩy Firmware Signed HTTPS OTA qua MQTT"
                              className="p-2 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 cursor-pointer"
                            >
                              <UploadCloud className="w-4 h-4" />
                            </button>
                          )}

                          {status === "ACTIVE" && (
                            <button
                              onClick={() => setConfirmAction({ type: "revoke", device: d })}
                              title="Thu hồi chứng chỉ vĩnh viễn (Revoke CRL)"
                              className="p-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                            >
                              <ShieldOff className="w-4 h-4" />
                            </button>
                          )}

                          <button
                            onClick={() => setConfirmAction({ type: "delete", device: d })}
                            title="Xóa thiết bị"
                            className="p-2 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-600 text-slate-500 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Đăng Ký / Chỉnh Sửa Thiết Bị */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {editingDevice
                  ? `Chỉnh sửa ${editingDevice.deviceId}`
                  : "Đăng ký Thiết bị ESP32-S3 mới (PKI)"}
              </h2>
              <button
                onClick={() => setModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitForm} className="p-6 space-y-4">
              {editingDevice ? (
                <div className="rounded-xl bg-teal-50 border border-teal-200 px-3.5 py-2.5 text-xs text-teal-800">
                  Mọi thay đổi về ngưỡng nhiệt độ / độ ẩm / báo cháy sẽ được hệ thống{" "}
                  <strong>tự động đẩy xuống ESP32 qua MQTT retained command</strong> ngay sau khi lưu.
                </div>
              ) : (
                <div className="rounded-xl bg-sky-50 border border-sky-200 px-3.5 py-2.5 text-xs text-sky-800">
                  Thiết bị mới sẽ mở cửa sổ đăng ký <strong>AWAITING_ENROLL trong 15 phút</strong>. Khóa bí mật ECDSA P-256 được sinh trực tiếp trong chip ESP32 và không bao giờ rời khỏi mạch.
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Mã thiết bị phần cứng (Device ID từ MAC ESP32)
                </label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editingDevice)}
                  value={form.deviceId}
                  onChange={(e) => setForm((p) => ({ ...p, deviceId: e.target.value.trim() }))}
                  placeholder="ESP32S3_2884855FFFFC"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-sm disabled:bg-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Loại cơ sở
                  </label>
                  <select
                    value={form.targetType}
                    onChange={(e) =>
                      handleTargetTypeChange(e.target.value as "WAREHOUSE" | "BRANCH")
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  >
                    <option value="WAREHOUSE">Kho Tổng (Central WH)</option>
                    <option value="BRANCH">Cơ sở Chi nhánh</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    {form.targetType === "BRANCH" ? "Chọn Chi nhánh" : "Mã Kho"}
                  </label>
                  {form.targetType === "BRANCH" ? (
                    <select
                      required
                      value={form.targetId}
                      onChange={(e) => handleBranchSelect(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    >
                      <option value="">-- Chọn chi nhánh --</option>
                      {branches.map((b) => (
                        <option key={b.branchCode} value={b.branchCode}>
                          {b.branchCode} — {b.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      disabled
                      value="CENTRAL_WH"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-100 font-mono text-sm"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Tên hiển thị trạm cảm biến
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Trạm Cảm Biến GSP - Khu Thuốc Lạnh"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Min (°C)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.tempMin}
                    onChange={(e) => setForm((p) => ({ ...p, tempMin: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    GSP Max (°C)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.tempMax}
                    onChange={(e) => setForm((p) => ({ ...p, tempMax: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Ẩm Max (%)
                  </label>
                  <input
                    type="number"
                    step="1"
                    value={form.humMax}
                    onChange={(e) => setForm((p) => ({ ...p, humMax: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-rose-600 mb-1">
                    Cháy (°C)
                  </label>
                  <input
                    type="number"
                    step="1"
                    value={form.fireThreshold}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, fireThreshold: Number(e.target.value) }))
                    }
                    className="w-full px-2.5 py-2 rounded-xl border border-rose-300 text-rose-700 font-bold text-sm"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {submitting
                    ? "Đang lưu..."
                    : editingDevice
                    ? "Lưu & Đồng bộ MQTT"
                    : "Mở cửa sổ đăng ký (15 phút)"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Hướng Dẫn BLE Provisioning sau khi mở cửa sổ AWAITING_ENROLL */}
      {enrolledGuideDevice && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-sky-200 shadow-2xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-sky-50 border border-sky-200 text-sky-600 flex items-center justify-center shrink-0">
                  <Bluetooth className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Cửa sổ đăng ký PKI đã mở (15 phút)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Thiết bị:{" "}
                    <span className="font-mono font-semibold text-slate-800">
                      {enrolledGuideDevice.deviceId}
                    </span>{" "}
                    • {enrolledGuideDevice.facilityName || enrolledGuideDevice.targetId}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setEnrolledGuideDevice(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-sky-50 border border-sky-200 rounded-xl p-3.5 flex items-center justify-between text-xs">
              <span className="text-sky-900 font-medium flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-sky-600" />
                Thời hạn nhận CSR:
              </span>
              <span className="font-mono font-bold text-sky-800">
                {getEnrollWindowRemaining(enrolledGuideDevice.enrollExpiresAt, nowMs).label}
              </span>
            </div>

            <ol className="text-xs text-slate-700 space-y-2.5 bg-slate-50 border border-slate-200 rounded-xl p-4 list-decimal list-inside">
              <li>
                Mở ứng dụng chính chủ <strong>ESP BLE Provisioning</strong> (Espressif) trên điện thoại và ghép nối Bluetooth (SECURITY_1 + PoP in trên thiết bị) để nạp Wi-Fi cho mạch ESP32-S3.
              </li>
              <li>
                Mạch ESP32 tự sinh cặp khóa <strong>ECDSA P-256</strong> trực tiếp trên chip, gửi yêu cầu ký chứng chỉ (<strong>CSR</strong>) qua HTTPS và chỉ lưu vào Flash NVS sau khi xác thực mTLS thành công.
              </li>
              <li>
                Bấm <strong>Làm mới</strong> trên trang này: trạng thái thiết bị sẽ chuyển sang{" "}
                <span className="font-semibold text-amber-700">PENDING_APPROVAL</span> kèm mã{" "}
                <strong>Key Fingerprint</strong>.
              </li>
              <li>
                Đối chiếu mã Fingerprint trên web khớp với mạch ESP32 rồi bấm{" "}
                <strong>“Duyệt &amp; Cấp Cert X.509”</strong> để kích hoạt kết nối MQTTS mTLS.
              </li>
            </ol>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEnrolledGuideDevice(null);
                  fetchData();
                }}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold cursor-pointer"
              >
                Đã hiểu &amp; Làm mới danh sách
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Xác Nhận Duyệt CSR & Ký Chứng Chỉ X.509 */}
      {approveTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-emerald-200 shadow-2xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
                  <Fingerprint className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Xác nhận đối chiếu Fingerprint &amp; Ký Cert X.509
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cấp chứng chỉ X.509 Client Certificate cho kết nối MQTTS mTLS
                  </p>
                </div>
              </div>
              <button
                onClick={() => setApproveTarget(null)}
                disabled={submitting}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Device ID (CN):</span>
                <span className="font-mono font-bold text-slate-900">{approveTarget.deviceId}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Cơ sở áp dụng:</span>
                <span className="font-semibold text-slate-800">
                  {approveTarget.facilityName || approveTarget.targetId} ({approveTarget.targetType})
                </span>
              </div>
              {approveTarget.fwVersion && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Phiên bản Firmware:</span>
                  <span className="font-mono font-semibold text-slate-700">
                    {approveTarget.fwVersion}
                  </span>
                </div>
              )}
            </div>

            <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-4 text-center space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                SHA-256 SPKI Key Fingerprint cần đối chiếu
              </div>
              {approveTarget.pendingCandidateFingerprints &&
              approveTarget.pendingCandidateFingerprints.length > 1 ? (
                <div className="space-y-2 text-left">
                  <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">
                    Cảnh báo: Có {approveTarget.pendingCandidateFingerprints.length} CSR đang chờ duyệt trong cửa sổ 15 phút. Chọn đúng Fingerprint khớp với Serial Monitor của mạch ESP32-S3!
                  </div>
                  {approveTarget.pendingCandidateFingerprints.map((fp) => (
                    <label
                      key={fp}
                      className={`flex items-center gap-2.5 p-2.5 rounded-lg border cursor-pointer font-mono text-sm font-bold ${
                        selectedApproveFingerprint === fp
                          ? "bg-white border-emerald-500 text-slate-950"
                          : "bg-white/70 border-amber-200 text-slate-700"
                      }`}
                    >
                      <input
                        type="radio"
                        name="approveFingerprint"
                        value={fp}
                        checked={selectedApproveFingerprint === fp}
                        onChange={() => setSelectedApproveFingerprint(fp)}
                      />
                      <span className="tracking-wider">{fp}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="font-mono text-xl font-extrabold text-slate-950 tracking-widest select-all">
                  {approveTarget.pendingFingerprint || "--"}
                </div>
              )}
              <p className="text-[11px] text-amber-800">
                Chỉ bấm duyệt khi chuỗi này khớp tuyệt đối với mã hiển thị trên phần cứng ESP32-S3 thực tế để chống tấn công giả mạo CSR.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Nhập 8 ký tự cuối (hoặc đủ 16 ký tự) của Fingerprint đọc từ mạch ESP32-S3 *
              </label>
              <input
                type="text"
                value={approveConfirmInput}
                onChange={(e) => setApproveConfirmInput(e.target.value)}
                placeholder="Ví dụ: E5F6-7890 hoặc XXXX-XXXX-XXXX-XXXX"
                autoComplete="off"
                spellCheck={false}
                className={`w-full px-3 py-2 rounded-xl border font-mono text-sm uppercase tracking-wider ${
                  approveConfirmInput.trim().length === 0
                    ? "border-slate-300"
                    : isApproveFingerprintConfirmed
                      ? "border-emerald-500 bg-emerald-50/40 text-emerald-900"
                      : "border-rose-300 bg-rose-50/40 text-rose-900"
                }`}
              />
              {approveConfirmInput.trim().length > 0 && !isApproveFingerprintConfirmed && (
                <p className="text-[11px] text-rose-600 font-medium">
                  Chuỗi xác nhận chưa khớp với 8 ký tự cuối hoặc đủ 16 ký tự của Fingerprint đang chọn.
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setApproveTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={submitting || !isApproveFingerprintConfirmed}
                onClick={handleApproveEnroll}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? "Đang ký chứng chỉ..." : "Xác nhận ký & Cấp Cert X.509"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Đẩy Signed HTTPS OTA */}
      {otaTargetDevice && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-indigo-200 shadow-2xl w-full max-w-xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Cập nhật Firmware Signed HTTPS OTA
                  </h2>
                  <p className="text-xs text-slate-500">
                    Đích: <span className="font-mono font-semibold text-slate-800">{otaTargetDevice.deviceId}</span>
                    {otaTargetDevice.fwVersion ? ` • Hiện tại: v${otaTargetDevice.fwVersion}` : ""}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setOtaTargetDevice(null)}
                disabled={submitting}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitOta} className="p-6 space-y-4">
              {otaError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-700 font-medium flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{otaError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Dán nhanh JSON xuất từ <code className="font-mono">scripts/sign-firmware.mjs</code> (tùy chọn)
                </label>
                <textarea
                  rows={2}
                  value={otaJsonHelper}
                  onChange={(e) => handleParseOtaJson(e.target.value)}
                  placeholder='{"version":"5.0.1","sha256":"...","signature":"..."}'
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs bg-slate-50"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Phiên bản (Version) *
                  </label>
                  <input
                    type="text"
                    required
                    value={otaForm.version}
                    onChange={(e) => setOtaForm((p) => ({ ...p, version: e.target.value }))}
                    placeholder="5.0.1"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    URL Firmware (.bin qua HTTPS) *
                  </label>
                  <input
                    type="url"
                    required
                    value={otaForm.url}
                    onChange={(e) => setOtaForm((p) => ({ ...p, url: e.target.value }))}
                    placeholder="https://abcpharmacy.store/wdp-report/firmware/esp32s3-v5.0.1.bin"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  SHA-256 Digest (64 ký tự hex) *
                </label>
                <input
                  type="text"
                  required
                  value={otaForm.sha256}
                  onChange={(e) => setOtaForm((p) => ({ ...p, sha256: e.target.value }))}
                  placeholder="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Chữ ký số ECDSA P-256 (Signature) *
                </label>
                <textarea
                  rows={3}
                  required
                  value={otaForm.signature}
                  onChange={(e) => setOtaForm((p) => ({ ...p, signature: e.target.value }))}
                  placeholder="Chữ ký ECDSA P-256 tạo bởi scripts/sign-firmware.mjs"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs break-all"
                />
              </div>

              <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
                Lệnh OTA sẽ được đẩy qua MQTT (<code className="font-mono">abcpharmacy/devices/{otaTargetDevice.deviceId}/cmd</code>). Mạch ESP32 chỉ nạp bản cập nhật nếu xác thực thành công <strong>HTTPS TLS + SHA-256 + chữ ký ECDSA P-256 + chống hạ cấp (Anti-Rollback)</strong>.
              </div>

              <div className="pt-1 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setOtaTargetDevice(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold flex items-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  <UploadCloud className="w-4 h-4" />
                  {submitting ? "Đang gửi lệnh OTA..." : "Đẩy lệnh Signed OTA"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Xác Nhận Hành Động Bảo Mật (Re-enroll / Revoke / Delete) */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                  confirmAction.type === "reopen"
                    ? "bg-amber-50 border-amber-200 text-amber-600"
                    : "bg-rose-50 border-rose-200 text-rose-600"
                }`}
              >
                {confirmAction.type === "reopen" ? (
                  <RotateCcw className="w-5 h-5" />
                ) : confirmAction.type === "revoke" ? (
                  <ShieldOff className="w-5 h-5" />
                ) : (
                  <Trash2 className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {confirmAction.type === "reopen"
                    ? `Cấp lại chứng chỉ (Re-enroll) cho ${confirmAction.device.deviceId}?`
                    : confirmAction.type === "revoke"
                    ? `Thu hồi vĩnh viễn ${confirmAction.device.deviceId} (CRL)?`
                    : `Xóa vĩnh viễn thiết bị ${confirmAction.device.deviceId}?`}
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  {confirmAction.type === "reopen"
                    ? "Nếu thiết bị đang có chứng chỉ X.509 cũ, chứng chỉ đó sẽ bị đưa vĩnh viễn vào danh sách thu hồi CRL và hệ thống sẽ mở lại cửa sổ AWAITING_ENROLL mới trong 15 phút."
                    : confirmAction.type === "revoke"
                    ? "Chứng chỉ X.509 hiện tại sẽ bị ghi vĩnh viễn vào CRL và ngắt quyền kết nối ngay lập tức (0ms Redis revoke). Muốn sử dụng lại thiết bị này về sau, Admin IT bắt buộc phải thực hiện cấp lại chứng chỉ (Re-enroll)."
                    : "Chứng chỉ X.509 (nếu có) sẽ bị thu hồi vào CRL và hồ sơ thiết bị này sẽ bị xóa khỏi danh sách quản trị."}
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleExecuteConfirmAction}
                className={`px-4 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-60 cursor-pointer ${
                  confirmAction.type === "reopen"
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-rose-600 hover:bg-rose-700"
                }`}
              >
                {submitting
                  ? "Đang xử lý..."
                  : confirmAction.type === "reopen"
                  ? "Mở lại đăng ký (15 phút)"
                  : confirmAction.type === "revoke"
                  ? "Xác nhận thu hồi (CRL)"
                  : "Xác nhận xóa"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default IotDeviceManagement;
