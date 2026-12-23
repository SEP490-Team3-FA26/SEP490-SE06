import React from 'react';
import { CustomerClinicalSafety } from '../../services/sales/customer.service';
import { ClinicalHistorySection } from './ClinicalHistorySection';

interface MedicalRecordOverviewProps {
  profile: CustomerClinicalSafety;
  hasAllergies: boolean;
  hasConditions: boolean;
  displayName: string;
  displayPhone: string;
  displayEmail?: string;
  displayAddress?: string;
  displayBloodType: string;
  tierName?: string;
  medicalCode: string;
}

/**
 * Ô vuông đánh dấu kiểu biểu mẫu bệnh án giấy (Bộ Y tế MS: 01/BV-01).
 */
const FormCheckBox: React.FC<{ checked: boolean; label: string }> = ({ checked, label }) => (
  <span className="inline-flex items-center gap-1.5 text-[13px] text-slate-900">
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
 * Dòng điền thông tin có đường chấm kiểu giấy bệnh án truyền thống.
 */
const DottedField: React.FC<{
  label: string;
  value?: string;
  className?: string;
  valueClassName?: string;
}> = ({ label, value, className = '', valueClassName = '' }) => (
  <div className={`flex items-baseline gap-1.5 min-w-0 ${className}`}>
    <span className="text-[13px] text-slate-900 shrink-0">{label}</span>
    <span
      className={`flex-1 min-w-[40px] border-b border-dotted border-slate-500 px-1 text-[13px] text-slate-900 font-medium truncate ${valueClassName}`}
    >
      {value || '\u00A0'}
    </span>
  </div>
);

/**
 * Hiển thị hồ sơ sức khỏe theo bố cục tờ bệnh án giấy Việt Nam (MS: 01/BV-01).
 */
export const MedicalRecordOverview: React.FC<MedicalRecordOverviewProps> = ({
  profile,
  hasAllergies,
  hasConditions,
  displayName,
  displayPhone,
  displayEmail,
  displayAddress,
  displayBloodType,
  tierName,
  medicalCode,
}) => {
  const allergyGroups = profile.allergies || [];
  const allergicMeds = profile.allergicMedicines || [];
  const allergicIngredients = profile.allergicIngredients || [];
  const conditions = profile.chronicConditions || [];

  return (
    <div className="space-y-5 text-slate-900" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
      {/* ================= I. HÀNH CHÍNH ================= */}
      <section className="space-y-2.5">
        <h2 className="text-sm font-bold uppercase tracking-wide text-slate-950">
          I. HÀNH CHÍNH:
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-x-6 gap-y-2.5">
          <DottedField
            label="1. Họ và tên (In hoa):"
            value={displayName.toUpperCase()}
            className="sm:col-span-7"
            valueClassName="font-bold tracking-wide"
          />
          <DottedField
            label="2. Nhóm máu:"
            value={displayBloodType}
            className="sm:col-span-5"
            valueClassName="font-bold"
          />

          <DottedField
            label="3. Điện thoại:"
            value={displayPhone}
            className="sm:col-span-6"
          />
          <DottedField
            label="4. Email:"
            value={displayEmail || 'Chưa cập nhật'}
            className="sm:col-span-6"
          />

          <DottedField
            label="5. Địa chỉ:"
            value={displayAddress || 'Chưa cập nhật'}
            className="sm:col-span-12"
          />

          <DottedField
            label="6. Mã hồ sơ:"
            value={medicalCode}
            className="sm:col-span-5"
            valueClassName="font-mono font-bold text-xs"
          />
          <div className="sm:col-span-7 flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="text-[13px] text-slate-900">7. Hạng thành viên:</span>
            <span className="text-[13px] font-bold border-b border-dotted border-slate-500 px-1.5">
              {tierName || 'Bronze'}
            </span>
          </div>

          <div className="sm:col-span-12 flex flex-wrap items-center gap-x-6 gap-y-1.5 pt-0.5">
            <span className="text-[13px] text-slate-900">8. Trạng thái khai báo y tế:</span>
            <FormCheckBox
              checked={Boolean(profile.hasCompletedHealthOnboarding)}
              label="1. Đã hoàn tất"
            />
            <FormCheckBox
              checked={!profile.hasCompletedHealthOnboarding}
              label="2. Chưa hoàn tất"
            />
          </div>
        </div>
      </section>

      {/* ================= II. TIỀN SỬ DỊ ỨNG & BỆNH LÝ NỀN (KHUNG Ô VUÔNG) ================= */}
      <section className="space-y-2">
        <h2 className="text-sm font-bold uppercase tracking-wide text-slate-950">
          II. THÔNG TIN Y KHOA &amp; AN TOÀN DÙNG THUỐC:
        </h2>

        <div className="border border-slate-900 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-900">
          {/* Cột trái: Tiền sử dị ứng */}
          <div className="divide-y divide-slate-900">
            <div className="p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-bold">9. Tiền sử dị ứng thuốc:</span>
                <div className="flex items-center gap-3">
                  <FormCheckBox checked={!hasAllergies} label="Không" />
                  <FormCheckBox checked={hasAllergies} label="Có" />
                </div>
              </div>
              <DottedField
                label="- Nhóm thuốc / Dị nguyên:"
                value={allergyGroups.length > 0 ? allergyGroups.join(', ') : 'Không ghi nhận'}
              />
            </div>

            <div className="p-3 space-y-2">
              <span className="text-[13px] font-bold block">10. Biệt dược từng dị ứng:</span>
              <div className="min-h-[28px] border-b border-dotted border-slate-500 text-[13px] leading-relaxed pb-1">
                {allergicMeds.length > 0 ? allergicMeds.join(', ') : 'Không ghi nhận'}
              </div>
            </div>

            <div className="p-3 space-y-2">
              <span className="text-[13px] font-bold block">11. Hoạt chất dị ứng:</span>
              <div className="min-h-[28px] border-b border-dotted border-slate-500 text-[13px] leading-relaxed pb-1">
                {allergicIngredients.length > 0 ? allergicIngredients.join(', ') : 'Chưa có ghi nhận'}
              </div>
            </div>
          </div>

          {/* Cột phải: Bệnh lý nền & ghi chú */}
          <div className="divide-y divide-slate-900 flex flex-col">
            <div className="p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-bold">12. Bệnh lý nền / Mãn tính:</span>
                <div className="flex items-center gap-3">
                  <FormCheckBox checked={!hasConditions} label="Không" />
                  <FormCheckBox checked={hasConditions} label="Có" />
                </div>
              </div>
              <div className="min-h-[52px] border-b border-dotted border-slate-500 text-[13px] leading-relaxed pb-1">
                {conditions.length > 0 ? conditions.join(', ') : 'Không ghi nhận bệnh lý mãn tính'}
              </div>
            </div>

            <div className="p-3 space-y-2 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-bold">13. Ghi chú điều trị đặc biệt:</span>
              </div>
              <div className="min-h-[72px] text-[13px] leading-relaxed whitespace-pre-line">
                {profile.medicalNotes || 'Không có ghi chú y khoa bổ sung.'}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ================= III. LỊCH SỬ CẬP NHẬT HỒ SƠ ================= */}
      <ClinicalHistorySection history={profile.clinicalProfileHistory} />
    </div>
  );
};

export default MedicalRecordOverview;
