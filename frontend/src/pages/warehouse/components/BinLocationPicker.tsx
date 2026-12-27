import React, { useState, useEffect } from "react";
import { MapPin, AlertCircle, Info, CheckCircle2, Loader2 } from "lucide-react";
import { inventoryMapService } from "../../../services/inventory/inventoryMap.service";

interface BinLocationPickerProps {
  medicineId: string;
  medicineName?: string;
  unit?: string;
  value: { zone: string; rack: string; shelf: number; bin: number; slotType?: 'MAIN' | 'RESERVE' } | null;
  onChange: (loc: { zone: string; rack: string; shelf: number; bin: number; slotType: 'MAIN' | 'RESERVE' }) => void;
  onConflictChange?: (medicineId: string, conflictMessage?: string) => void;
  error?: string;
  isLoading?: boolean;
}

const ZONE_OPTIONS = [
  { value: 'A', label: 'Khu A' },
  { value: 'B', label: 'Khu B' },
  { value: 'C', label: 'Khu C' },
  { value: 'D', label: 'Khu D' },
  { value: 'E', label: 'Khu E' },
  { value: 'F', label: 'Khu F' },
  { value: 'RESERVE', label: 'Khu Dự Trữ (RESERVE)' },
];

const SHELF_OPTIONS = [1, 2, 3, 4];
const BIN_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const getRackOptions = (zone: string) => {
  if (zone === 'RESERVE') {
    return ['RES1', 'RES2', 'RES3', 'RES4'];
  }
  const counts: Record<string, number> = { A: 4, B: 4, C: 4, D: 4, E: 4, F: 4 };
  const n = counts[zone] || 4;
  return Array.from({ length: n }, (_, i) => `${zone}${i + 1}`);
};

export function BinLocationPicker({
  medicineId,
  medicineName,
  unit = "Hộp",
  value,
  onChange,
  onConflictChange,
  error,
  isLoading = false,
}: BinLocationPickerProps) {
  const [existingBinInfo, setExistingBinInfo] = useState<{
    hasOldBatch: boolean;
    oldBatchCount: number;
    oldStock: number;
    nearestExp?: string;
    medicineId?: string;
    medicineName?: string;
    unit?: string;
    maxCapacity?: number;
  } | null>(null);
  const [checking, setChecking] = useState(false);

  const hasValue = Boolean(value?.zone && value?.rack);
  const zone = value?.zone || 'RESERVE';
  const rack = value?.rack || (zone === 'RESERVE' ? 'RES4' : `${zone}1`);
  const shelf = Number(value?.shelf || 1);
  const bin = Number(value?.bin || 1);
  const isReserve = zone === 'RESERVE';

  // Kiểm tra thông tin thùng khi vị trí thay đổi (chỉ gọi API khi đã có vị trí xác định)
  useEffect(() => {
    if (!hasValue || isLoading) {
      setExistingBinInfo(null);
      onConflictChange?.(medicineId, undefined);
      return;
    }

    let active = true;
    setChecking(true);
    inventoryMapService.getBinDetail(zone, rack, shelf, bin)
      .then((data: any) => {
        if (!active) return;
        const mainBatches = data?.mainBatches || [];
        const oldStock = data?.totalMainStock || mainBatches.reduce((s: number, b: any) => s + (b.stock || 0), 0);
        const ownerMedId = data?.location?.medicineId || data?.medicine?._id || mainBatches[0]?.medicineId;
        const ownerMedName = data?.medicine?.name || data?.location?.medicineName || mainBatches[0]?.medicineName;
        const hasPlannedOwner = Boolean(ownerMedId) && !isReserve;
        if ((mainBatches.length > 0 && oldStock > 0) || hasPlannedOwner) {
          setExistingBinInfo({
            hasOldBatch: mainBatches.length > 0 && oldStock > 0,
            oldBatchCount: mainBatches.length,
            oldStock,
            nearestExp: mainBatches[0]?.expDate ? new Date(mainBatches[0].expDate).toLocaleDateString('vi-VN') : undefined,
            medicineId: ownerMedId,
            medicineName: ownerMedName,
            unit: data?.medicine?.unit || data?.location?.unit || mainBatches[0]?.unit,
            maxCapacity: data?.location?.maxCapacity || 200,
          });
        } else {
          setExistingBinInfo(null);
        }
      })
      .catch(() => {
        if (active) setExistingBinInfo(null);
      })
      .finally(() => {
        if (active) setChecking(false);
      });

    return () => { active = false; };
  }, [hasValue, isLoading, zone, rack, shelf, bin, isReserve, medicineId]);

  const handleZoneChange = (newZone: string) => {
    const isRes = newZone === 'RESERVE';
    const firstRack = isRes ? 'RES1' : `${newZone}1`;
    onChange({ zone: newZone, rack: firstRack, shelf: 1, bin: 1, slotType: isRes ? 'RESERVE' : 'MAIN' });
  };

  const handleRackChange = (newRack: string) => {
    onChange({ zone, rack: newRack, shelf, bin, slotType: isReserve ? 'RESERVE' : 'MAIN' });
  };

  const handleShelfChange = (newShelf: number) => {
    onChange({ zone, rack, shelf: newShelf, bin, slotType: isReserve ? 'RESERVE' : 'MAIN' });
  };

  const handleBinChange = (newBin: number) => {
    onChange({ zone, rack, shelf, bin: newBin, slotType: isReserve ? 'RESERVE' : 'MAIN' });
  };

  // Xác định thuốc trong thùng có đúng là thuốc đang kiểm đếm hay không
  const isAutoLocated = hasValue;
  const displayUnit = existingBinInfo?.unit || unit;
  const isSameMedicine = existingBinInfo && (
    (existingBinInfo.medicineId && String(existingBinInfo.medicineId) === String(medicineId)) ||
    (existingBinInfo.medicineName && medicineName && existingBinInfo.medicineName.trim().toLowerCase() === medicineName.trim().toLowerCase())
  );
  const hasOtherMedicineConflict = Boolean(
    hasValue && !isReserve && existingBinInfo?.medicineId && !isSameMedicine
  );

  // Báo lỗi xung đột về form cha để chặn submit nhầm vào ô Kệ chính của thuốc khác
  useEffect(() => {
    if (!hasValue || isLoading) return;
    if (hasOtherMedicineConflict) {
      onConflictChange?.(
        medicineId,
        `Thùng ${rack}-T${shelf}-B${bin} đã thuộc về "${existingBinInfo?.medicineName || 'thuốc khác'}". Vui lòng chọn ô trống ở Khu Dự Trữ (RESERVE)!`
      );
    } else {
      onConflictChange?.(medicineId, undefined);
    }
  }, [hasValue, isLoading, hasOtherMedicineConflict, rack, shelf, bin, medicineId, existingBinInfo?.medicineName]);

  return (
    <div className="mt-2 pt-2 border-t border-slate-200">
      <div className="flex items-center justify-between mb-1.5">
        <label className="text-[10px] font-bold text-sky-800 flex items-center gap-1 uppercase tracking-wide">
          <MapPin size={12} className="text-sky-600" />
          <span>Vị trí xếp hàng: Khu → Kệ → Tầng → Thùng (Bin 1..10)</span>
          {isAutoLocated && (
            <span className="ml-1.5 px-2 py-0.5 bg-sky-100 text-sky-800 border border-sky-300 text-[10px] font-bold rounded-full normal-case flex items-center gap-1 shadow-xs animate-fadeIn">
              ✨ Đã tự xác định ô thùng
            </span>
          )}
        </label>
        <span className="text-[10px] text-slate-500">Đơn vị: <b className="text-slate-700">{displayUnit}</b></span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {/* KHU */}
        <div>
          <label className="text-[9px] text-slate-500 font-bold mb-1 block uppercase">1. Khu (Zone)</label>
          <select
            value={zone}
            onChange={(e) => handleZoneChange(e.target.value)}
            disabled={isLoading}
            className={`w-full px-2 py-1.5 bg-white border rounded-lg text-xs font-bold text-slate-700 focus:outline-none focus:ring-1 ${
              error ? "border-rose-400 focus:ring-rose-400" : "border-sky-300 focus:ring-sky-500"
            } ${isLoading ? "opacity-60 cursor-not-allowed" : ""}`}
          >
            {ZONE_OPTIONS.map((z) => (
              <option key={z.value} value={z.value}>{z.label}</option>
            ))}
          </select>
        </div>

        {/* KỆ */}
        <div>
          <label className="text-[9px] text-slate-500 font-bold mb-1 block uppercase">2. Kệ (Rack)</label>
          <select
            value={rack}
            onChange={(e) => handleRackChange(e.target.value)}
            disabled={isLoading}
            className={`w-full px-2 py-1.5 bg-white border rounded-lg text-xs font-bold text-slate-700 focus:outline-none focus:ring-1 ${
              error ? "border-rose-400 focus:ring-rose-400" : "border-sky-300 focus:ring-sky-500"
            } ${isLoading ? "opacity-60 cursor-not-allowed" : ""}`}
          >
            {getRackOptions(zone).map((r) => (
              <option key={r} value={r}>Kệ {r}</option>
            ))}
          </select>
        </div>

        {/* TẦNG */}
        <div>
          <label className="text-[9px] text-slate-500 font-bold mb-1 block uppercase">3. Tầng (Shelf)</label>
          <select
            value={shelf}
            onChange={(e) => handleShelfChange(Number(e.target.value))}
            disabled={isLoading}
            className={`w-full px-2 py-1.5 bg-white border rounded-lg text-xs font-bold text-slate-700 focus:outline-none focus:ring-1 ${
              error ? "border-rose-400 focus:ring-rose-400" : "border-sky-300 focus:ring-sky-500"
            } ${isLoading ? "opacity-60 cursor-not-allowed" : ""}`}
          >
            {SHELF_OPTIONS.map((s) => (
              <option key={s} value={s}>Tầng {s}</option>
            ))}
          </select>
        </div>

        {/* THÙNG */}
        <div>
          <label className="text-[9px] text-slate-500 font-bold mb-1 block uppercase">4. Thùng (Bin)</label>
          <select
            value={bin}
            onChange={(e) => handleBinChange(Number(e.target.value))}
            disabled={isLoading}
            className={`w-full px-2 py-1.5 bg-white border rounded-lg text-xs font-bold text-slate-700 focus:outline-none focus:ring-1 ${
              error ? "border-rose-400 focus:ring-rose-400" : "border-sky-300 focus:ring-sky-500"
            } ${isLoading ? "opacity-60 cursor-not-allowed" : ""}`}
          >
            {BIN_OPTIONS.map((b) => (
              <option key={b} value={b}>Thùng B{b}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Hiển thị trạng thái đang tra cứu */}
      {isLoading && (
        <div className="mt-2 p-2 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center gap-2 text-xs text-indigo-700 animate-pulse">
          <Loader2 size={13} className="animate-spin text-emerald-600 shrink-0" />
          <span>Hệ thống đang tự động xác định ô thùng quy hoạch của thuốc...</span>
        </div>
      )}

      {/* Cảnh báo hoặc xác nhận ô thùng dựa trên tính nhất quán thuốc */}
      {!isLoading && hasValue && (
        isReserve ? (
          // KHU DỰ TRỮ: Hiển thị trạng thái xác nhận lưu ô trống Kệ Dự Trữ FEFO
          <div className="mt-2 p-2 rounded-lg bg-indigo-50 border border-indigo-300 flex items-start gap-2 text-xs text-indigo-900 animate-fadeIn">
            <CheckCircle2 size={15} className="text-indigo-600 mt-0.5 shrink-0" />
            <div className="flex-1">
              <span className="font-bold">📦 Ô Kệ Dự Trữ FEFO: Thùng {rack}-T{shelf}-B{bin} (Khu Dự Trữ RESERVE)</span>
              <p className="text-[11px] text-indigo-700 mt-0.5 leading-snug">
                Thuốc được xếp vào ô trống trên Khu Kệ Dự Trữ {rack} (dành cho thuốc chưa quy hoạch ô chính hoặc hàng dự phòng FEFO), sẵn sàng dời lên kệ chính khi quy hoạch.
              </p>
            </div>
          </div>
        ) : existingBinInfo?.hasOldBatch || hasOtherMedicineConflict ? (
          isSameMedicine ? (
            // ĐÚNG THUỐC: Hiển thị trạng thái xác nhận chuẩn FEFO
            <div className="mt-2 p-2 rounded-lg bg-sky-50 border border-sky-300 flex items-start gap-2 text-xs text-sky-900 animate-fadeIn">
              <CheckCircle2 size={15} className="text-sky-600 mt-0.5 shrink-0" />
              <div className="flex-1">
                <span className="font-bold">📦 Ô thùng chuẩn của thuốc: Hiện có {existingBinInfo?.oldStock || 0} {displayUnit} ({existingBinInfo?.oldBatchCount || 0} lô cũ, cận date nhất: {existingBinInfo?.nearestExp})</span>
                <p className="text-[11px] text-sky-700 mt-0.5 leading-snug">
                  Lô mới sẽ được xếp vào cùng ô thùng này. Khi xuất kho, hệ thống tự động ưu tiên xuất các lô cũ theo chuẩn FEFO.
                </p>
              </div>
            </div>
          ) : (
            // KHÁC THUỐC: Cảnh báo chuẩn GSP vi phạm lẫn lộn thuốc
            <div className="mt-2 p-2 rounded-lg bg-amber-50 border border-amber-300 flex items-start gap-2 text-xs text-amber-900 animate-fadeIn">
              <AlertCircle size={15} className="text-amber-600 mt-0.5 shrink-0" />
              <div className="flex-1">
                <span className="font-bold">⚠️ Chú ý: Thùng {rack}-T{shelf}-B{bin} đã thuộc về thuốc khác: {existingBinInfo?.medicineName || 'Thuốc khác'}{existingBinInfo?.oldStock ? ` (${existingBinInfo.oldStock} ${displayUnit})` : ' (đã quy hoạch)'}!</span>
                <p className="text-[11px] text-amber-700 mt-0.5 leading-snug">
                  Theo chuẩn GSP, mỗi ô Thùng trên kệ chính chỉ dành cho 1 loại thuốc. Vui lòng chọn đúng ô của thuốc hoặc xếp vào Khu Dự Trữ (RESERVE).
                </p>
              </div>
            </div>
          )
        ) : null
      )}

      {error && <p className="mt-1 text-[10px] font-semibold text-rose-600">{error}</p>}
    </div>
  );
}
