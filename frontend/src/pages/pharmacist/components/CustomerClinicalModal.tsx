import React, { useState, useEffect } from 'react';
import {
  X,
  Save,
  RotateCcw,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Printer,
} from 'lucide-react';
import {
  FullCustomerProfile,
  CustomerClinicalSafety,
  ClinicalProfileHistoryEntry,
  customerService,
} from '../../../services/sales/customer.service';
import { ClinicalHistorySection } from '../../../components/health/ClinicalHistorySection';

interface CustomerClinicalModalProps {
  isOpen: boolean;
  customer?: FullCustomerProfile | null;
  customerPhone?: string;
  customerName?: string;
  loyaltyPoints?: number;
  initialProfile?: CustomerClinicalSafety;
  onClose: () => void;
  onUpdated?: (updatedClinical: CustomerClinicalSafety) => void;
}

/**
 * Ô vuông đánh dấu kiểu biểu mẫu bệnh án giấy (MS: 01/BV-01).
 */
const FormCheckBox: React.FC<{ checked: boolean; label: string }> = ({ checked, label }) => (
  <span className="inline-flex items-center gap-1 text-[13px] text-slate-900">
    <span>{label}</span>
    <span
      className="inline-flex items-center justify-center w-4 h-4 border border-slate-800 text-[11px] font-bold leading-none bg-white"
      aria-checked={checked}
      role="checkbox"
    >
      {checked ? '✓' : ''}
    </span>
  </span>
);

/**
 * Ô nhập & hiển thị danh sách tag gọn gàng ngay trên tờ bệnh án giấy.
 */
const PaperTagField: React.FC<{
  id: string;
  placeholder: string;
  inputValue: string;
  setInputValue: (val: string) => void;
  items: string[];
  onAdd: () => void;
  onRemove: (val: string) => void;
  emptyText: string;
}> = ({
  id,
  placeholder,
  inputValue,
  setInputValue,
  items,
  onAdd,
  onRemove,
  emptyText,
}) => (
  <div className="space-y-1.5">
    <div className="min-h-[24px] border-b border-dotted border-slate-500 pb-1 text-[13px] text-slate-900 flex flex-wrap gap-1.5 items-center">
      {items.length > 0 ? (
        items.map((item) => (
          <span
            key={item}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 border border-slate-400 bg-slate-50 text-[12px] leading-none"
          >
            <span>{item}</span>
            <button
              type="button"
              aria-label={`Xóa ${item}`}
              onClick={() => onRemove(item)}
              className="text-slate-500 hover:text-slate-950 cursor-pointer print:hidden"
            >
              ×
            </button>
          </span>
        ))
      ) : (
        <span className="italic text-slate-400 text-[12px]">{emptyText}</span>
      )}
    </div>

    <div className="flex gap-1.5 print:hidden">
      <input
        id={id}
        type="text"
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onAdd();
          }
        }}
        placeholder={placeholder}
        className="flex-1 min-w-0 px-2 py-1 bg-white border border-slate-300 text-[12px] font-sans text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-900"
      />
      <button
        type="button"
        onClick={onAdd}
        className="px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-400 text-[11px] font-sans font-semibold text-slate-800 cursor-pointer shrink-0"
      >
        + Thêm
      </button>
    </div>
  </div>
);

/**
 * Modal hiển thị trực tiếp toàn bộ hồ sơ y khoa khách hàng theo mẫu giấy (MS: 01/BV-01).
 * Dược sĩ chỉnh sửa ngay trên mặt giấy và bấm Lưu.
 */
export const CustomerClinicalModal: React.FC<CustomerClinicalModalProps> = ({
  isOpen,
  customer,
  customerPhone,
  customerName,
  loyaltyPoints,
  initialProfile,
  onClose,
  onUpdated,
}) => {
  const [saving, setSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Dữ liệu hồ sơ y khoa chỉnh sửa trực tiếp trên giấy
  const [allergies, setAllergies] = useState<string[]>([]);
  const [allergicMedicines, setAllergicMedicines] = useState<string[]>([]);
  const [allergicIngredients, setAllergicIngredients] = useState<string[]>([]);
  const [chronicConditions, setChronicConditions] = useState<string[]>([]);
  const [bloodType, setBloodType] = useState('Chưa rõ');
  const [medicalNotes, setMedicalNotes] = useState('');
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<ClinicalProfileHistoryEntry[]>([]);

  // Ô nhập thêm mục mới
  const [allergyInput, setAllergyInput] = useState('');
  const [medInput, setMedInput] = useState('');
  const [ingInput, setIngInput] = useState('');
  const [condInput, setCondInput] = useState('');

  useEffect(() => {
    const clin = customer?.clinical || initialProfile;
    setAllergies(clin?.allergies || []);
    setAllergicMedicines(clin?.allergicMedicines || []);
    setAllergicIngredients(clin?.allergicIngredients || []);
    setChronicConditions(clin?.chronicConditions || []);
    setBloodType(clin?.bloodType || 'Chưa rõ');
    setMedicalNotes(clin?.medicalNotes || '');
    setHistory(Array.isArray(clin?.clinicalProfileHistory) ? clin.clinicalProfileHistory : []);
    setReason('');
    setAllergyInput('');
    setMedInput('');
    setIngInput('');
    setCondInput('');
    setSuccessMsg('');
    setErrorMsg('');
  }, [customer, initialProfile, isOpen]);

  if (!isOpen) return null;

  const phone = customer?.loyalty?.phone || customerPhone || '';
  const name = customer?.loyalty?.fullName || customerName || 'Khách hàng';
  const loyalty = customer?.loyalty;
  const clinical = customer?.clinical || initialProfile;
  const availablePoints = loyalty?.points ?? loyaltyPoints ?? 0;
  const medicalCode = `MED-${(phone || '000000').slice(-6).toUpperCase()}`;
  const hasAllergies =
    allergies.length > 0 ||
    allergicMedicines.length > 0 ||
    allergicIngredients.length > 0;
  const hasConditions = chronicConditions.length > 0;

  const addTag = (
    value: string,
    list: string[],
    setList: (next: string[]) => void,
    clearInput: () => void,
  ) => {
    const trimmed = value.trim();
    if (trimmed && !list.includes(trimmed)) {
      setList([...list, trimmed]);
    }
    clearInput();
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setErrorMsg('');
      setSuccessMsg('');

      const payload = {
        allergies,
        allergicMedicines,
        allergicIngredients,
        chronicConditions,
        bloodType: bloodType === 'Chưa rõ' ? undefined : bloodType,
        medicalNotes: medicalNotes.trim() || undefined,
        reason: reason.trim() || undefined,
      };

      const res = await customerService.updateClinicalSafety(phone, payload);
      const nextHistory: ClinicalProfileHistoryEntry[] = Array.isArray(
        res?.clinicalProfileHistory,
      )
        ? res.clinicalProfileHistory
        : history;
      setHistory(nextHistory);

      const updatedClinical: CustomerClinicalSafety = {
        ...clinical,
        ...payload,
        clinicalProfileHistory: nextHistory,
        hasCompletedHealthOnboarding: true,
      };

      setSuccessMsg('Đã lưu hồ sơ y khoa và ghi nhận lịch sử chỉnh sửa.');
      setReason('');

      if (onUpdated) {
        onUpdated(updatedClinical);
      }
    } catch (err: any) {
      setErrorMsg(
        err.response?.data?.message || err.message || 'Lỗi khi cập nhật hồ sơ y khoa',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/55 p-3 sm:p-5 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-white w-full max-w-3xl border border-slate-400 shadow-2xl flex flex-col my-auto max-h-[94vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Thanh điều khiển mỏng trên cùng (ẩn khi in) */}
        <div className="px-4 py-2 bg-slate-100 border-b border-slate-300 flex items-center justify-between gap-2 text-xs font-sans print:hidden">
          <span className="font-semibold text-slate-700">
            Biểu mẫu hồ sơ y khoa tại quầy (chỉnh sửa trực tiếp &amp; bấm Lưu)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              aria-label="In hồ sơ y khoa"
              className="px-2.5 py-1 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Printer size={12} />
              <span>In</span>
            </button>
            <button
              type="button"
              aria-label="Đóng hồ sơ"
              onClick={onClose}
              className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Thân tờ giấy bệnh án MS: 01/BV-01 */}
        <div
          className="px-6 sm:px-9 py-6 overflow-y-auto flex-1 text-slate-900 space-y-5"
          style={{ fontFamily: "'Times New Roman', Times, serif" }}
        >
          {/* Tiêu đề 3 cột giống mẫu bệnh án giấy */}
          <header className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start pb-4 border-b border-slate-300">
            <div className="sm:col-span-4 text-[13px] leading-snug space-y-0.5">
              <p>Hệ thống: <strong>ABC Pharmacy</strong></p>
              <p>Đơn vị: Nhà thuốc đạt chuẩn GPP</p>
              <p>Quản lý: Hồ sơ y khoa tại quầy</p>
            </div>

            <div className="sm:col-span-4 text-center">
              <h2 className="text-xl sm:text-2xl font-bold uppercase tracking-wide text-slate-950 leading-tight">
                HỒ SƠ Y KHOA
              </h2>
              <p className="text-xs italic text-slate-600 mt-0.5">
                (Phiếu thông tin cá nhân &amp; dị ứng thuốc)
              </p>
            </div>

            <div className="sm:col-span-4 text-[12px] sm:text-right leading-snug space-y-0.5">
              <p className="font-semibold">MS: 01/BV-01</p>
              <p>Số lưu trữ: <span className="font-mono">{medicalCode}</span></p>
              <p>
                Điểm tích lũy:{' '}
                <span className="font-mono">{availablePoints.toLocaleString('vi-VN')} đ</span>
              </p>
            </div>
          </header>

          {/* Thông báo kết quả lưu */}
          {successMsg && (
            <div className="px-3 py-2 bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-sans flex items-center gap-2 print:hidden">
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}
          {errorMsg && (
            <div className="px-3 py-2 bg-rose-50 border border-rose-300 text-rose-900 text-xs font-sans flex items-center gap-2 print:hidden">
              <AlertTriangle size={14} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* I. HÀNH CHÍNH */}
          <section className="space-y-2">
            <h3 className="text-sm font-bold uppercase tracking-wide text-slate-950">
              I. HÀNH CHÍNH:
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-x-6 gap-y-2 text-[13px]">
              <div className="sm:col-span-7 flex items-baseline gap-1.5">
                <span className="shrink-0">1. Họ và tên (In hoa):</span>
                <span className="flex-1 border-b border-dotted border-slate-500 px-1 font-bold tracking-wide truncate">
                  {name.toUpperCase()}
                </span>
              </div>

              <div className="sm:col-span-5 flex items-baseline gap-1.5">
                <label htmlFor="paper-blood-type" className="shrink-0">
                  2. Nhóm máu:
                </label>
                <select
                  id="paper-blood-type"
                  value={bloodType}
                  onChange={(e) => setBloodType(e.target.value)}
                  className="flex-1 border-b border-dotted border-slate-500 bg-transparent px-1 font-bold text-[13px] focus:outline-none focus:border-slate-950 cursor-pointer"
                >
                  <option value="Chưa rõ">Chưa rõ</option>
                  <option value="A+">A+</option>
                  <option value="A-">A-</option>
                  <option value="B+">B+</option>
                  <option value="B-">B-</option>
                  <option value="AB+">AB+</option>
                  <option value="AB-">AB-</option>
                  <option value="O+">O+</option>
                  <option value="O-">O-</option>
                </select>
              </div>

              <div className="sm:col-span-5 flex items-baseline gap-1.5">
                <span className="shrink-0">3. Điện thoại:</span>
                <span className="flex-1 border-b border-dotted border-slate-500 px-1 font-mono text-[12px]">
                  {phone || 'Chưa cập nhật'}
                </span>
              </div>

              <div className="sm:col-span-7 flex items-baseline gap-1.5">
                <span className="shrink-0">4. Email:</span>
                <span className="flex-1 border-b border-dotted border-slate-500 px-1 truncate">
                  {loyalty?.email || 'Chưa cập nhật'}
                </span>
              </div>

              <div className="sm:col-span-12 flex flex-wrap items-center gap-x-5 gap-y-1 pt-0.5">
                <span>5. Hạng thành viên:</span>
                <span className="border-b border-dotted border-slate-500 px-1.5 font-bold">
                  {loyalty?.tier || 'Bronze'}
                </span>
                <span className="ml-2">6. Trạng thái:</span>
                <FormCheckBox
                  checked={Boolean(clinical?.hasCompletedHealthOnboarding)}
                  label="Đã khai báo"
                />
                <FormCheckBox
                  checked={!clinical?.hasCompletedHealthOnboarding}
                  label="Chưa hoàn tất"
                />
              </div>
            </div>
          </section>

          {/* II. THÔNG TIN Y KHOA & AN TOÀN DÙNG THUỐC (KHUNG BẢNG VIỀN ĐEN) */}
          <section className="space-y-2">
            <h3 className="text-sm font-bold uppercase tracking-wide text-slate-950">
              II. THÔNG TIN Y KHOA &amp; AN TOÀN DÙNG THUỐC:
            </h3>

            <div className="border border-slate-900 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-900">
              {/* Cột trái: Tiền sử dị ứng */}
              <div className="divide-y divide-slate-900">
                <div className="p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="paper-allergy-input" className="text-[13px] font-bold">
                      7. Tiền sử dị ứng nhóm thuốc:
                    </label>
                    <div className="flex items-center gap-3">
                      <FormCheckBox checked={!hasAllergies} label="Không" />
                      <FormCheckBox checked={hasAllergies} label="Có" />
                    </div>
                  </div>
                  <PaperTagField
                    id="paper-allergy-input"
                    placeholder="VD: Penicillin, NSAID..."
                    inputValue={allergyInput}
                    setInputValue={setAllergyInput}
                    items={allergies}
                    onAdd={() => addTag(allergyInput, allergies, setAllergies, () => setAllergyInput(''))}
                    onRemove={(val) => setAllergies(allergies.filter((x) => x !== val))}
                    emptyText="Không ghi nhận (NKDA)"
                  />
                </div>

                <div className="p-3 space-y-2">
                  <label htmlFor="paper-med-input" className="text-[13px] font-bold block">
                    8. Biệt dược từng dị ứng:
                  </label>
                  <PaperTagField
                    id="paper-med-input"
                    placeholder="VD: Augmentin, Panadol..."
                    inputValue={medInput}
                    setInputValue={setMedInput}
                    items={allergicMedicines}
                    onAdd={() => addTag(medInput, allergicMedicines, setAllergicMedicines, () => setMedInput(''))}
                    onRemove={(val) => setAllergicMedicines(allergicMedicines.filter((x) => x !== val))}
                    emptyText="Không ghi nhận"
                  />
                </div>

                <div className="p-3 space-y-2">
                  <label htmlFor="paper-ing-input" className="text-[13px] font-bold block">
                    9. Hoạt chất dị ứng:
                  </label>
                  <PaperTagField
                    id="paper-ing-input"
                    placeholder="VD: Amoxicillin, Ibuprofen..."
                    inputValue={ingInput}
                    setInputValue={setIngInput}
                    items={allergicIngredients}
                    onAdd={() => addTag(ingInput, allergicIngredients, setAllergicIngredients, () => setIngInput(''))}
                    onRemove={(val) => setAllergicIngredients(allergicIngredients.filter((x) => x !== val))}
                    emptyText="Chưa có ghi nhận"
                  />
                </div>
              </div>

              {/* Cột phải: Bệnh nền & ghi chú */}
              <div className="divide-y divide-slate-900 flex flex-col">
                <div className="p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="paper-cond-input" className="text-[13px] font-bold">
                      10. Bệnh lý nền / Mãn tính:
                    </label>
                    <div className="flex items-center gap-3">
                      <FormCheckBox checked={!hasConditions} label="Không" />
                      <FormCheckBox checked={hasConditions} label="Có" />
                    </div>
                  </div>
                  <PaperTagField
                    id="paper-cond-input"
                    placeholder="VD: Tăng huyết áp, Đau dạ dày..."
                    inputValue={condInput}
                    setInputValue={setCondInput}
                    items={chronicConditions}
                    onAdd={() => addTag(condInput, chronicConditions, setChronicConditions, () => setCondInput(''))}
                    onRemove={(val) => setChronicConditions(chronicConditions.filter((x) => x !== val))}
                    emptyText="Không ghi nhận bệnh lý mãn tính"
                  />

                  {clinical?.refillReminder?.isDue && (
                    <div className="pt-1 flex items-center gap-1.5 text-[12px] text-slate-900 italic">
                      <RotateCcw size={12} className="shrink-0" />
                      <span>
                        Đến hạn mua lại thuốc định kỳ (còn {clinical.refillReminder.daysRemaining} ngày).
                      </span>
                    </div>
                  )}
                </div>

                <div className="p-3 space-y-2 flex-1 flex flex-col">
                  <label htmlFor="paper-medical-notes" className="text-[13px] font-bold block">
                    11. Ghi chú điều trị đặc biệt:
                  </label>
                  <textarea
                    id="paper-medical-notes"
                    rows={4}
                    value={medicalNotes}
                    onChange={(e) => setMedicalNotes(e.target.value)}
                    placeholder="Nhập ghi chú y khoa bổ sung..."
                    className="w-full flex-1 resize-none border-b border-dotted border-slate-500 bg-transparent text-[13px] leading-relaxed focus:outline-none focus:border-slate-950"
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Dòng lý do cập nhật (lưu vào Audit Log / clinicalProfileHistory) */}
          <div className="flex flex-col sm:flex-row sm:items-baseline gap-1.5 pt-1 text-[13px] print:hidden">
            <label htmlFor="paper-edit-reason" className="font-bold shrink-0">
              12. Lý do cập nhật (lưu vết kiểm toán):
            </label>
            <input
              id="paper-edit-reason"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="VD: Khách khai bổ sung dị ứng khi tư vấn tại quầy..."
              className="flex-1 border-b border-dotted border-slate-500 bg-transparent px-1 text-[13px] focus:outline-none focus:border-slate-950"
            />
          </div>

          {/* III. LỊCH SỬ CẬP NHẬT HỒ SƠ */}
          <ClinicalHistorySection history={history} />
        </div>

        {/* Chân trang: nút Đóng & Lưu hồ sơ */}
        <footer className="px-6 py-3 bg-slate-50 border-t border-slate-300 flex flex-wrap items-center justify-between gap-3 font-sans print:hidden">
          <span className="text-xs text-slate-600">
            Mọi thay đổi đều tự động lưu lịch sử trước/sau và ghi Audit Log.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-400 text-slate-800 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Lưu hồ sơ</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};

export default CustomerClinicalModal;
