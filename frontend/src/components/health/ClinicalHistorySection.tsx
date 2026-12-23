import React from 'react';
import { ClinicalProfileHistoryEntry } from '../../services/sales/customer.service';

interface ClinicalHistorySectionProps {
  history?: ClinicalProfileHistoryEntry[];
  sectionTitle?: string;
}

const FIELD_LABELS: Record<string, string> = {
  allergies: 'Dị ứng nhóm thuốc',
  allergicMedicines: 'Biệt dược dị ứng',
  allergicIngredients: 'Hoạt chất dị ứng',
  chronicConditions: 'Bệnh lý nền',
  bloodType: 'Nhóm máu',
  medicalNotes: 'Ghi chú điều trị',
};

const ROLE_LABELS: Record<string, string> = {
  pharmacist: 'Dược sĩ',
  user: 'Khách hàng',
  admin: 'Quản trị viên',
  branch: 'Quản lý chi nhánh',
  head_branch: 'Trưởng chi nhánh',
  director: 'Giám đốc',
};

/**
 * Định dạng giá trị trước/sau thành chuỗi dễ đọc trên bảng giấy.
 */
function formatValue(val: any): string {
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(', ') : 'Trống';
  }
  if (val === null || val === undefined || val === '') {
    return 'Trống';
  }
  return String(val);
}

/**
 * Hiển thị lịch sử cập nhật hồ sơ y khoa dạng bảng kẻ viền đen chuẩn phiếu giấy (MS: 01/BV-01).
 */
export const ClinicalHistorySection: React.FC<ClinicalHistorySectionProps> = ({
  history,
  sectionTitle = 'III. LỊCH SỬ CẬP NHẬT HỒ SƠ:',
}) => {
  const entries = Array.isArray(history) ? history : [];

  return (
    <section
      className="space-y-2 text-slate-900"
      style={{ fontFamily: "'Times New Roman', Times, serif" }}
    >
      <h3 className="text-sm font-bold uppercase tracking-wide text-slate-950">
        {sectionTitle}
      </h3>

      <div className="border border-slate-900 overflow-x-auto">
        <table className="w-full text-left border-collapse text-[12px]">
          <thead>
            <tr className="border-b border-slate-900 bg-slate-50">
              <th className="py-2 px-2.5 font-bold border-r border-slate-900 w-[130px]">
                Thời gian
              </th>
              <th className="py-2 px-2.5 font-bold border-r border-slate-900 w-[150px]">
                Người cập nhật
              </th>
              <th className="py-2 px-2.5 font-bold border-r border-slate-900">
                Nội dung thay đổi
              </th>
              <th className="py-2 px-2.5 font-bold w-[170px]">
                Lý do
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-400">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-3 px-2.5 text-center italic text-slate-500">
                  Chưa có lịch sử chỉnh sửa hồ sơ y khoa.
                </td>
              </tr>
            ) : (
              entries.map((entry, idx) => {
                const timeStr = entry.updatedAt
                  ? new Date(entry.updatedAt).toLocaleString('vi-VN', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '—';
                const actorName = entry.updatedBy?.name || 'Hệ thống';
                const roleText =
                  (entry.updatedBy?.role && ROLE_LABELS[entry.updatedBy.role]) ||
                  (entry.source === 'CUSTOMER_SELF' ? 'Khách hàng' : 'Nhân sự');

                return (
                  <tr key={`${entry.updatedAt}-${idx}`} className="align-top">
                    <td className="py-2 px-2.5 border-r border-slate-900 font-mono text-[11px] whitespace-nowrap">
                      {timeStr}
                    </td>
                    <td className="py-2 px-2.5 border-r border-slate-900">
                      <div className="font-bold">{actorName}</div>
                      <div className="text-[11px] italic text-slate-600">
                        {roleText}
                        {entry.updatedBy?.branchId ? ` (${entry.updatedBy.branchId})` : ''}
                      </div>
                    </td>
                    <td className="py-2 px-2.5 border-r border-slate-900 space-y-1">
                      {(entry.changedFields || []).map((field) => (
                        <div key={field} className="leading-snug">
                          <strong>{FIELD_LABELS[field] || field}:</strong>{' '}
                          <span className="line-through text-slate-500">
                            {formatValue(entry.previous?.[field])}
                          </span>{' '}
                          →{' '}
                          <span className="font-medium text-slate-950">
                            {formatValue(entry.next?.[field])}
                          </span>
                        </div>
                      ))}
                    </td>
                    <td className="py-2 px-2.5 text-slate-800 leading-snug">
                      {entry.reason || '—'}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};

export default ClinicalHistorySection;
