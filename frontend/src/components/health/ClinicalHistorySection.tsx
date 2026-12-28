import React from 'react';
import { useTranslation } from 'react-i18next';
import { ClinicalProfileHistoryEntry } from '../../services/sales/customer.service';
import { formatDateTime } from '../../i18n/format';

interface ClinicalHistorySectionProps {
  history?: ClinicalProfileHistoryEntry[];
  sectionTitle?: string;
  // Bật song ngữ chỉ khi gọi từ giao diện khách hàng; trang dược sĩ/nội bộ mặc định false (luôn hiển thị tiếng Việt)
  enableI18n?: boolean;
}

const KNOWN_FIELDS = [
  'allergies',
  'allergicMedicines',
  'allergicIngredients',
  'chronicConditions',
  'bloodType',
  'medicalNotes',
] as const;

const KNOWN_ROLES = [
  'pharmacist',
  'user',
  'admin',
  'branch',
  'head_branch',
  'director',
] as const;

/**
 * Định dạng giá trị trước/sau thành chuỗi dễ đọc trên bảng giấy.
 */
function formatValue(val: any, emptyLabel: string): string {
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(', ') : emptyLabel;
  }
  if (val === null || val === undefined || val === '') {
    return emptyLabel;
  }
  return String(val);
}

/**
 * Hiển thị lịch sử cập nhật hồ sơ y khoa dạng bảng kẻ viền đen chuẩn phiếu giấy (MS: 01/BV-01).
 */
export const ClinicalHistorySection: React.FC<ClinicalHistorySectionProps> = ({
  history,
  sectionTitle,
  enableI18n = false,
}) => {
  const { t, i18n } = useTranslation('medical', { lng: enableI18n ? undefined : 'vi' });
  const activeLng = enableI18n ? i18n.resolvedLanguage : 'vi';
  const entries = Array.isArray(history) ? history : [];
  const emptyValue = t('history.emptyValue');

  return (
    <section
      className="space-y-2 text-slate-900"
      style={{ fontFamily: "'Times New Roman', Times, serif" }}
    >
      <h3 className="text-sm font-bold uppercase tracking-wide text-slate-950">
        {sectionTitle || t('history.defaultTitle')}
      </h3>

      <div className="border border-slate-900 overflow-x-auto">
        <table className="w-full text-left border-collapse text-[12px]">
          <thead>
            <tr className="border-b border-slate-900 bg-slate-50">
              <th className="py-2 px-2.5 font-bold border-r border-slate-900 w-[130px]">
                {t('history.colTime')}
              </th>
              <th className="py-2 px-2.5 font-bold border-r border-slate-900 w-[150px]">
                {t('history.colActor')}
              </th>
              <th className="py-2 px-2.5 font-bold border-r border-slate-900">
                {t('history.colChanges')}
              </th>
              <th className="py-2 px-2.5 font-bold w-[170px]">
                {t('history.colReason')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-400">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-3 px-2.5 text-center italic text-slate-500">
                  {t('history.empty')}
                </td>
              </tr>
            ) : (
              entries.map((entry, idx) => {
                const timeStr = entry.updatedAt
                  ? formatDateTime(entry.updatedAt, activeLng)
                  : '—';
                const actorName = entry.updatedBy?.name || t('history.systemActor');
                const roleKey = entry.updatedBy?.role;
                const roleText =
                  roleKey && (KNOWN_ROLES as readonly string[]).includes(roleKey)
                    ? t(`history.roles.${roleKey}`)
                    : entry.source === 'CUSTOMER_SELF'
                    ? t('history.roles.user')
                    : t('history.staffFallback');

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
                      {(entry.changedFields || []).map((field) => {
                        const fieldLabel = (KNOWN_FIELDS as readonly string[]).includes(field)
                          ? t(`history.fields.${field}`)
                          : field;
                        return (
                          <div key={field} className="leading-snug">
                            <strong>{fieldLabel}:</strong>{' '}
                            <span className="line-through text-slate-500">
                              {formatValue(entry.previous?.[field], emptyValue)}
                            </span>{' '}
                            →{' '}
                            <span className="font-medium text-slate-950">
                              {formatValue(entry.next?.[field], emptyValue)}
                            </span>
                          </div>
                        );
                      })}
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
