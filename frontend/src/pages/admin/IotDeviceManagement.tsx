import React, { useEffect, useMemo, useState } from "react";
import {
  Cpu,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  KeyRound,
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
} from "lucide-react";
import {
  sensorTelemetryService,
  SensorStation,
  ProvisionIotDevicePayload,
} from "../../services/inventory/sensorTelemetry.service";
import { branchService } from "../../services/admin/branch.service";

interface BranchOption {
  branchCode: string;
  name: string;
}

export function IotDeviceManagement() {
  const [devices, setDevices] = useState<SensorStation[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [filterType, setFilterType] = useState<"ALL" | "WAREHOUSE" | "BRANCH">("ALL");
  const [toast, setToast] = useState<{ text: string; type: "success" | "error" } | null>(null);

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

  // Modal hiển thị Device Secret 1 lần duy nhất sau khi tạo hoặc xoay vòng khóa
  const [revealedSecret, setRevealedSecret] = useState<{
    deviceId: string;
    facilityName: string;
    secret: string;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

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
        await sensorTelemetryService.adminUpdateDevice(editingDevice.deviceId, {
          name: form.name,
          targetType: form.targetType,
          targetId: form.targetId,
          facilityName: form.facilityName,
          tempMin: Number(form.tempMin),
          tempMax: Number(form.tempMax),
          humMax: Number(form.humMax),
          fireThreshold: Number(form.fireThreshold),
        });
        showToast(`Đã cập nhật thiết bị ${editingDevice.deviceId}`);
      } else {
        const res = await sensorTelemetryService.adminProvisionDevice({
          ...form,
          tempMin: Number(form.tempMin),
          tempMax: Number(form.tempMax),
          humMax: Number(form.humMax),
          fireThreshold: Number(form.fireThreshold),
        });
        showToast(`Đã cấp phát thành công ${res.data.deviceId}`);
        setRevealedSecret({
          deviceId: res.data.deviceId,
          facilityName: res.data.facilityName || res.data.targetId,
          secret: res.deviceSecret,
        });
        setCopiedSecret(false);
      }
      setModalOpen(false);
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Lỗi lưu thông tin thiết bị ESP32", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotateSecret = async (device: SensorStation) => {
    if (
      !window.confirm(
        `Xoay vòng Device Secret cho ${device.deviceId}?\nKết nối WebSocket cũ của ESP32 sẽ bị ngắt ngay lập tức và bạn cần nạp khóa mới lên mạch.`,
      )
    ) {
      return;
    }
    try {
      const res = await sensorTelemetryService.adminRotateSecret(device.deviceId);
      setRevealedSecret({
        deviceId: device.deviceId,
        facilityName: device.facilityName || device.targetId,
        secret: res.deviceSecret,
      });
      setCopiedSecret(false);
      showToast(`Đã xoay vòng khóa HMAC cho ${device.deviceId}`);
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Không thể xoay vòng khóa", "error");
    }
  };

  const handleToggleStatus = async (device: SensorStation) => {
    const isActive = device.status !== "REVOKED" && device.isActive !== false;
    try {
      if (isActive) {
        if (!window.confirm(`Thu hồi quyền hoạt động của ${device.deviceId}? Thiết bị sẽ bị ngắt kết nối ngay lập tức.`)) {
          return;
        }
        await sensorTelemetryService.adminRevokeDevice(device.deviceId);
        showToast(`Đã thu hồi thiết bị ${device.deviceId}`);
      } else {
        await sensorTelemetryService.adminActivateDevice(device.deviceId);
        showToast(`Đã kích hoạt lại thiết bị ${device.deviceId}`);
      }
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Lỗi thay đổi trạng thái thiết bị", "error");
    }
  };

  const handleDeleteDevice = async (device: SensorStation) => {
    if (!window.confirm(`Xóa vĩnh viễn thiết bị ${device.deviceId} khỏi danh sách cấp phát?`)) {
      return;
    }
    try {
      await sensorTelemetryService.adminDeleteDevice(device.deviceId);
      showToast(`Đã xóa thiết bị ${device.deviceId}`);
      await fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.message || "Không thể xóa thiết bị", "error");
    }
  };

  const handleCopySecret = async () => {
    if (!revealedSecret?.secret) return;
    await navigator.clipboard.writeText(revealedSecret.secret);
    setCopiedSecret(true);
    setTimeout(() => setCopiedSecret(false), 2500);
  };

  const isDeviceOnline = (lastSeenAt?: string) => {
    if (!lastSeenAt) return false;
    return Date.now() - new Date(lastSeenAt).getTime() < 30_000;
  };

  const filteredDevices = useMemo(() => {
    if (filterType === "ALL") return devices;
    return devices.filter((d) => (d.targetType || "WAREHOUSE") === filterType);
  }, [devices, filterType]);

  const stats = useMemo(() => {
    const activeCount = devices.filter((d) => d.status !== "REVOKED" && d.isActive !== false).length;
    const revokedCount = devices.length - activeCount;
    const branchCount = new Set(
      devices.filter((d) => d.targetType === "BRANCH").map((d) => d.targetId),
    ).size;
    return { total: devices.length, activeCount, revokedCount, branchCount };
  }, [devices]);

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 lg:p-8 flex flex-col gap-6 text-slate-800">
      {toast && (
        <div
          className={`fixed top-5 right-5 z-50 px-4 py-3 rounded-xl shadow-lg border text-sm font-medium flex items-center gap-2 ${
            toast.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="ml-2 opacity-60 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-xs">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center shrink-0">
            <Cpu className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Cấp Phát & Quản Trị Bảo Mật Thiết Bị IoT (ESP32-S3)
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              Admin IT cấp phát từng mạch ESP32 cho Kho Tổng / Chi nhánh, cấp khóa HMAC-SHA256 riêng và thu hồi tức thời khi có sự cố.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={fetchData}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium flex items-center gap-2"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            Làm mới
          </button>
          <button
            onClick={openProvisionModal}
            className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold flex items-center gap-2 shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Cấp phát ESP32 mới
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500 uppercase">Tổng ESP32 đã cấp phát</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{stats.total}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-emerald-600 uppercase">Đang hoạt động (ACTIVE)</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{stats.activeCount}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-rose-600 uppercase">Đã thu hồi (REVOKED)</div>
          <div className="text-2xl font-bold text-rose-700 mt-1">{stats.revokedCount}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-semibold text-indigo-600 uppercase">Chi nhánh được phủ IoT</div>
          <div className="text-2xl font-bold text-indigo-700 mt-1">{stats.branchCount}</div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2">
        {(["ALL", "WAREHOUSE", "BRANCH"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setFilterType(t)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
              filterType === t
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
            }`}
          >
            {t === "ALL" ? "Tất cả trạm" : t === "WAREHOUSE" ? "Kho Tổng" : "Cơ sở Chi nhánh"}
          </button>
        ))}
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
                <th className="py-3.5 px-4">Khóa HMAC</th>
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
                    Chưa có thiết bị ESP32 nào được cấp phát. Hãy bấm <strong>“Cấp phát ESP32 mới”</strong> để đăng ký mạch cảm biến.
                  </td>
                </tr>
              ) : (
                filteredDevices.map((d) => {
                  const active = d.status !== "REVOKED" && d.isActive !== false;
                  const online = isDeviceOnline(d.lastSeenAt);
                  return (
                    <tr key={d.deviceId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4">
                        <div className="font-mono font-bold text-slate-900">{d.deviceId}</div>
                        <div className="text-xs text-slate-500">{d.name}</div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5 font-medium text-slate-800">
                          {d.targetType === "BRANCH" ? (
                            <Building2 className="w-4 h-4 text-indigo-500" />
                          ) : (
                            <Warehouse className="w-4 h-4 text-teal-600" />
                          )}
                          <span>{d.facilityName || d.targetId}</span>
                        </div>
                        <div className="text-xs text-slate-400 font-mono">
                          {d.targetType} • {d.targetId}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="text-xs text-slate-700">
                          GSP: <strong>{d.tempMin ?? 15}–{d.tempMax ?? 30}°C</strong> • ≤{" "}
                          <strong>{d.humMax ?? 70}%</strong>
                        </div>
                        <div className="text-xs text-rose-600 font-semibold flex items-center gap-1 mt-0.5">
                          <Flame className="w-3.5 h-3.5" />
                          Báo cháy: ≥ {d.fireThreshold ?? 50}°C
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {d.secretKeyPrefix ? (
                          <code className="text-xs bg-slate-100 border border-slate-200 px-2 py-0.5 rounded font-mono text-slate-700">
                            {d.secretKeyPrefix}
                          </code>
                        ) : (
                          <span className="text-xs text-amber-600 font-medium flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5" /> Chưa có khóa
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1">
                          <span
                            className={`inline-flex items-center gap-1 w-fit px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                              active
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                : "bg-rose-50 text-rose-700 border border-rose-200"
                            }`}
                          >
                            {active ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
                            {active ? "ACTIVE" : "REVOKED"}
                          </span>
                          <span className="text-[11px] text-slate-400 flex items-center gap-1">
                            {online ? (
                              <>
                                <Wifi className="w-3 h-3 text-emerald-500" /> Online
                              </>
                            ) : (
                              <>
                                <WifiOff className="w-3 h-3 text-slate-400" /> Offline
                              </>
                            )}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => openEditModal(d)}
                            title="Sửa cơ sở & ngưỡng"
                            className="p-2 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleRotateSecret(d)}
                            title="Cấp lại khóa HMAC (Rotate Secret)"
                            className="p-2 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-700"
                          >
                            <KeyRound className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleToggleStatus(d)}
                            title={active ? "Thu hồi thiết bị (Revoke)" : "Kích hoạt lại"}
                            className={`p-2 rounded-lg border ${
                              active
                                ? "border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700"
                                : "border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700"
                            }`}
                          >
                            {active ? <ShieldOff className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                          </button>
                          <button
                            onClick={() => handleDeleteDevice(d)}
                            title="Xóa thiết bị"
                            className="p-2 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-600 text-slate-500"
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

      {/* Modal Cấp Phát / Chỉnh Sửa */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {editingDevice ? `Chỉnh sửa ${editingDevice.deviceId}` : "Cấp phát Thiết bị ESP32-S3 mới"}
              </h2>
              <button onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitForm} className="p-6 space-y-4">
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
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Loại cơ sở</label>
                  <select
                    value={form.targetType}
                    onChange={(e) => handleTargetTypeChange(e.target.value as "WAREHOUSE" | "BRANCH")}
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
                <label className="block text-xs font-semibold text-slate-600 mb-1">Tên hiển thị trạm cảm biến</label>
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
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Min (°C)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.tempMin}
                    onChange={(e) => setForm((p) => ({ ...p, tempMin: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">GSP Max (°C)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.tempMax}
                    onChange={(e) => setForm((p) => ({ ...p, tempMax: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ẩm Max (%)</label>
                  <input
                    type="number"
                    step="1"
                    value={form.humMax}
                    onChange={(e) => setForm((p) => ({ ...p, humMax: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-rose-600 mb-1">Cháy (°C)</label>
                  <input
                    type="number"
                    step="1"
                    value={form.fireThreshold}
                    onChange={(e) => setForm((p) => ({ ...p, fireThreshold: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-xl border border-rose-300 text-rose-700 font-bold text-sm"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold disabled:opacity-60"
                >
                  {submitting ? "Đang lưu..." : editingDevice ? "Lưu thay đổi" : "Cấp phát & Sinh khóa HMAC"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Hiển Thị Device Secret 1 Lần Duy Nhất */}
      {revealedSecret && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-amber-200 shadow-2xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Device Secret (Chỉ hiển thị 1 lần duy nhất)
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Sao chép khóa bí mật bên dưới và dán vào ô <strong>Device Secret</strong> trên trang cấu hình Web Portal của ESP32 (<code>http://esp.local</code>).
                </p>
              </div>
            </div>

            <div className="bg-slate-900 text-emerald-300 rounded-xl p-4 space-y-2">
              <div className="text-[11px] text-slate-400">
                Thiết bị: <span className="text-white font-mono">{revealedSecret.deviceId}</span> • Cơ sở:{" "}
                <span className="text-white">{revealedSecret.facilityName}</span>
              </div>
              <div className="font-mono text-xs break-all select-all bg-slate-950/70 p-3 rounded-lg border border-slate-700">
                {revealedSecret.secret}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={handleCopySecret}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold flex items-center gap-2"
              >
                {copiedSecret ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedSecret ? "Đã sao chép!" : "Sao chép khóa bí mật"}
              </button>
              <button
                onClick={() => setRevealedSecret(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Tôi đã lưu, đóng lại
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default IotDeviceManagement;
