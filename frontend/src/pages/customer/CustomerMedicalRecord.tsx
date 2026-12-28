import React, { useEffect, useState } from 'react';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
import {
  Pill,
  HeartPulse,
  AlertTriangle,
  CheckCircle2,
  Edit2,
  Save,
  Loader2,
  Sparkles,
  ArrowRight,
  FileText,
  QrCode,
  Printer,
  X,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useCustomerMedicalRecord } from '../../hooks/useCustomerMedicalRecord';
import { MedicalTagInput } from '../../components/health/MedicalTagInput';
import { MedicalRecordOverview } from '../../components/health/MedicalRecordOverview';
import { CustomerAccountSidebar } from '../../components/customer/CustomerAccountSidebar';
import { useTranslation } from 'react-i18next';

/**
 * Trang Hồ Sơ Y Khoa Khách Hàng (UC-106 & UC-107).
 * Trình bày đơn giản theo mẫu bệnh án giấy Việt Nam (MS: 01/BV-01) trên một mặt giấy trắng.
 */
export function CustomerMedicalRecord() {
  const { t } = useTranslation('medical');
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const isOnboarding = searchParams.get('onboarding') === 'true';

  const {
    profile,
    currentUser,
    isLoggedIn,
    loading,
    isEditing,
    setIsEditing,
    saving,
    successMsg,
    errorMsg,
    hasAllergies,
    hasConditions,
    editAllergies,
    editAllergicMeds,
    editAllergicIngredients,
    editConditions,
    editBloodType,
    setEditBloodType,
    editNotes,
    setEditNotes,
    addTag,
    removeTag,
    handleSave,
    resetForm,
  } = useCustomerMedicalRecord({ autoEditIfIncomplete: isOnboarding });

  const [showQrModal, setShowQrModal] = useState(false);

  const patientId = profile.userId || currentUser?.id || currentUser?._id || 'PATIENT';
  const medicalCode = `MED-${patientId.slice(-6).toUpperCase()}`;
  const displayName = profile.fullName || currentUser?.fullName || t('record.customerFallback');
  const displayPhone = profile.phone || currentUser?.phone || t('record.phoneEmpty');
  const displayEmail = profile.email || currentUser?.email || '';
  const displayAddress = currentUser?.address || '';
  const displayBloodType =
    profile.bloodType && profile.bloodType !== 'Chưa rõ'
      ? profile.bloodType
      : t('record.bloodUnknown');

  // Dữ liệu QR chuẩn hóa cho Hộ chiếu sức khỏe số tại quầy
  const healthPassportQrPayload = JSON.stringify({
    type: 'HEALTH_PASSPORT',
    id: patientId,
    phone: profile.phone || currentUser?.phone,
    name: displayName,
    blood: displayBloodType,
  });

  useEffect(() => {
    if (isOnboarding && successMsg) {
      const timer = setTimeout(() => {
        navigate('/');
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [isOnboarding, successMsg, navigate]);

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto w-full py-16 px-4 flex flex-col items-center justify-center text-slate-500">
        <Loader2 size={32} className="text-slate-600 animate-spin mb-3" />
        <p className="text-sm font-medium">{t('record.loading')}</p>
      </div>
    );
  }

  // Màn hình yêu cầu đăng nhập khi chưa có phiên người dùng
  if (!isLoggedIn) {
    return (
      <div className="max-w-md mx-auto my-12 p-8 bg-white border border-slate-300 text-center space-y-5">
        <div className="w-12 h-12 mx-auto bg-slate-100 text-slate-700 flex items-center justify-center border border-slate-300">
          <HeartPulse size={24} />
        </div>
        <div>
          <h2 className="text-lg font-bold uppercase text-slate-900">{t('record.loginRequiredTitle')}</h2>
          <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
            {t('record.loginRequiredDesc')}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5 justify-center pt-1">
          <button
            type="button"
            onClick={() => navigate('/auth/login?redirect=/customer/medical-record')}
            className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            {t('record.loginBtn')}
          </button>
          <button
            type="button"
            onClick={() => navigate('/auth/register')}
            className="px-5 py-2 bg-white border border-slate-400 hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors cursor-pointer"
          >
            {t('record.registerBtn')}
          </button>
        </div>
      </div>
    );
  }

  // Dữ liệu hiển thị cho thanh sidebar tài khoản
  const sidebarUser = {
    id: profile.userId || currentUser?.id || currentUser?._id,
    fullName: displayName,
    phone: displayPhone,
    email: displayEmail,
    address: displayAddress,
  };

  const missingItems: string[] = [];
  if (!profile.hasCompletedHealthOnboarding) missingItems.push(t('record.missingDeclaration'));
  if (!profile.phone && !currentUser?.phone) missingItems.push(t('record.missingPhone'));
  const completionPercentage = profile.hasCompletedHealthOnboarding ? 100 : 70;

  return (
    <div className="max-w-6xl mx-auto w-full px-4 sm:px-6 py-6 space-y-4 font-sans">
      {/* Thanh đường dẫn & nút thao tác ngoài tờ giấy (ẩn khi in) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 print:hidden">
        <div className="flex items-center gap-2 font-medium">
          <Link to="/" className="hover:text-slate-900 transition-colors">
            {t('record.home')}
          </Link>
          <span>/</span>
          <Link to="/customer/profile" className="hover:text-slate-900 transition-colors">
            {t('record.account')}
          </Link>
          <span>/</span>
          <span className="text-slate-900 font-semibold">{t('record.breadcrumb')}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/customer/orders"
            className="px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <FileText size={13} />
            <span>{t('record.ordersBtn')}</span>
          </Link>

          {!isEditing ? (
            <>
              <button
                type="button"
                onClick={() => setShowQrModal(true)}
                aria-label={t('record.openQrAria')}
                className="px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <QrCode size={13} />
                <span>{t('record.qrBtn')}</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                aria-label={t('record.printAria')}
                className="px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Printer size={13} />
                <span>{t('record.printBtn')}</span>
              </button>
              <button
                type="button"
                onClick={() => setIsEditing(true)}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Edit2 size={12} />
                <span>{t('record.editBtn')}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setIsEditing(false);
                  resetForm();
                }}
                disabled={saving}
                className="px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                {t('record.cancelBtn')}
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
              >
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                <span>{t('record.saveBtn')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Thông báo onboarding nếu có */}
      {isOnboarding && (
        <div className="px-4 py-2.5 bg-slate-50 border border-slate-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2 text-xs text-slate-800">
            <Sparkles size={14} className="text-slate-600 shrink-0" />
            <span>
              {t('record.onboardingBanner')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-xs font-semibold text-slate-900 underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <span>{t('record.skipBtn')}</span>
            <ArrowRight size={12} />
          </button>
        </div>
      )}

      {/* Bố cục 2 cột: Sidebar trái + Tờ bệnh án giấy phải */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 print:hidden">
          <CustomerAccountSidebar
            activeItem="medical-record"
            user={sidebarUser}
            tierName={currentUser?.tier || 'Bronze'}
            completionPercentage={completionPercentage}
            missingItems={missingItems}
            loyaltyPoints={currentUser?.points || 0}
          />
        </div>

        <div className="lg:col-span-8 print:col-span-12 space-y-5">
          {/* ================= TỜ GIẤY BỆNH ÁN MẪU MS: 01/BV-01 ================= */}
          <article className="bg-white border border-slate-300 shadow-xs px-6 sm:px-9 py-7 text-slate-900">
            {/* Quốc hiệu / Tiêu đề mẫu 3 cột giống bệnh án giấy */}
            <header
              className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-start pb-5 mb-5 border-b border-slate-300"
              style={{ fontFamily: "'Times New Roman', Times, serif" }}
            >
              {/* Cột trái */}
              <div className="sm:col-span-4 text-[13px] leading-snug space-y-0.5">
                <p>{t('record.paperOrgLabel')} <strong className="font-bold">ABC Pharmacy</strong></p>
                <p>{t('record.paperUnit')}</p>
                <p>{t('record.paperManager')}</p>
              </div>

              {/* Cột giữa */}
              <div className="sm:col-span-4 text-center pt-1">
                <h1 className="text-xl sm:text-2xl font-bold uppercase tracking-wide text-slate-950 leading-tight">
                  {t('record.paperTitle')}
                </h1>
                <p className="text-xs italic text-slate-600 mt-0.5">
                  {t('record.paperSubtitle')}
                </p>
              </div>

              {/* Cột phải */}
              <div className="sm:col-span-4 flex sm:justify-end items-start gap-3">
                <div className="text-[12px] leading-snug sm:text-right space-y-0.5">
                  <p className="font-semibold">MS: 01/BV-01</p>
                  <p>{t('record.paperArchiveCode')} <span className="font-mono">{medicalCode}</span></p>
                  <p>{t('record.paperMedicalId')} <span className="font-mono">{patientId.slice(-8).toUpperCase()}</span></p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowQrModal(true)}
                  aria-label={t('record.enlargeQrAria')}
                  title={t('record.enlargeQrTitle')}
                  className="p-1 border border-slate-400 bg-white hover:border-slate-900 transition-colors cursor-pointer shrink-0"
                >
                  <QRCodeSVG
                    value={healthPassportQrPayload}
                    size={46}
                    level="M"
                    includeMargin={false}
                  />
                </button>
              </div>
            </header>

            {/* Thông báo kết quả lưu */}
            {successMsg && (
              <div className="mb-4 px-3 py-2 bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs flex items-center gap-2 print:hidden">
                <CheckCircle2 size={14} className="shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}
            {errorMsg && (
              <div className="mb-4 px-3 py-2 bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-center gap-2 print:hidden">
                <AlertTriangle size={14} className="shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Nội dung chính: Chế độ xem dạng phiếu giấy hoặc form chỉnh sửa */}
            {!isEditing ? (
              <MedicalRecordOverview
                profile={profile}
                hasAllergies={hasAllergies}
                hasConditions={hasConditions}
                displayName={displayName}
                displayPhone={displayPhone}
                displayEmail={displayEmail}
                displayAddress={displayAddress}
                displayBloodType={displayBloodType}
                tierName={profile.tier || currentUser?.tier || 'Bronze'}
                medicalCode={medicalCode}
              />
            ) : (
              <div className="space-y-5 font-sans">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h2 className="text-sm font-bold uppercase text-slate-900">
                    {t('record.editHeading')}
                  </h2>
                  <span className="text-[11px] text-slate-500">{t('record.enterHint')}</span>
                </div>

                <MedicalTagInput
                  label={t('record.allergiesLabel')}
                  placeholder={t('record.allergiesPlaceholder')}
                  tags={editAllergies}
                  onAddTag={(tag) => addTag('allergies', tag)}
                  onRemoveTag={(tag) => removeTag('allergies', tag)}
                  colorScheme="rose"
                  disabled={saving}
                />

                <MedicalTagInput
                  label={t('record.allergicMedsLabel')}
                  placeholder={t('record.allergicMedsPlaceholder')}
                  tags={editAllergicMeds}
                  onAddTag={(tag) => addTag('meds', tag)}
                  onRemoveTag={(tag) => removeTag('meds', tag)}
                  colorScheme="amber"
                  icon={<Pill size={12} />}
                  disabled={saving}
                />

                <MedicalTagInput
                  label={t('record.allergicIngredientsLabel')}
                  placeholder={t('record.allergicIngredientsPlaceholder')}
                  tags={editAllergicIngredients}
                  onAddTag={(tag) => addTag('ingredients', tag)}
                  onRemoveTag={(tag) => removeTag('ingredients', tag)}
                  colorScheme="purple"
                  disabled={saving}
                />

                <MedicalTagInput
                  label={t('record.conditionsLabel')}
                  placeholder={t('record.conditionsPlaceholder')}
                  tags={editConditions}
                  onAddTag={(tag) => addTag('conditions', tag)}
                  onRemoveTag={(tag) => removeTag('conditions', tag)}
                  colorScheme="teal"
                  icon={<HeartPulse size={12} />}
                  disabled={saving}
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                  <div>
                    <label
                      htmlFor="blood-type-select"
                      className="block text-xs font-semibold text-slate-800 mb-1"
                    >
                      {t('record.bloodTypeLabel')}
                    </label>
                    <select
                      id="blood-type-select"
                      value={editBloodType}
                      onChange={(e) => setEditBloodType(e.target.value)}
                      disabled={saving}
                      className="w-full px-3 py-2 bg-white border border-slate-400 text-xs font-medium focus:outline-none focus:border-slate-900"
                    >
                      <option value="Chưa rõ">{t('record.bloodOptions.unknown')}</option>
                      <option value="A+">{t('record.bloodOptions.A+')}</option>
                      <option value="A-">{t('record.bloodOptions.A-')}</option>
                      <option value="B+">{t('record.bloodOptions.B+')}</option>
                      <option value="B-">{t('record.bloodOptions.B-')}</option>
                      <option value="AB+">{t('record.bloodOptions.AB+')}</option>
                      <option value="AB-">{t('record.bloodOptions.AB-')}</option>
                      <option value="O+">{t('record.bloodOptions.O+')}</option>
                      <option value="O-">{t('record.bloodOptions.O-')}</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="medical-notes-input"
                      className="block text-xs font-semibold text-slate-800 mb-1"
                    >
                      {t('record.notesLabel')}
                    </label>
                    <input
                      id="medical-notes-input"
                      type="text"
                      placeholder={t('record.notesPlaceholder')}
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      disabled={saving}
                      className="w-full px-3 py-2 bg-white border border-slate-400 text-xs font-medium focus:outline-none focus:border-slate-900"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Chân tờ bệnh án */}
            <footer
              className="mt-6 pt-3 border-t border-slate-300 flex flex-wrap items-center justify-between gap-2 text-[12px] italic text-slate-600"
              style={{ fontFamily: "'Times New Roman', Times, serif" }}
            >
              <span>{t('record.footerLeft')}</span>
              <span>{t('record.footerRight')}</span>
            </footer>
          </article>
        </div>
      </div>

      {/* Modal phóng to mã QR */}
      {showQrModal && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-950/60 p-4 print:hidden"
          onClick={() => setShowQrModal(false)}
        >
          <div
            className="bg-white w-full max-w-xs border border-slate-400 p-5 text-center space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-200">
              <span className="text-xs font-bold uppercase text-slate-800">
                {t('record.qrModalTitle')}
              </span>
              <button
                type="button"
                aria-label={t('record.closeQrAria')}
                onClick={() => setShowQrModal(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <h4 className="text-base font-bold text-slate-900">{displayName}</h4>
              <p className="text-xs text-slate-600 font-mono mt-0.5">
                {medicalCode} • {displayPhone}
              </p>
            </div>

            <div className="p-3 bg-white border border-slate-400 inline-flex items-center justify-center mx-auto">
              <QRCodeSVG
                value={healthPassportQrPayload}
                size={192}
                level="H"
                includeMargin={true}
              />
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              {t('record.qrModalDesc')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export default CustomerMedicalRecord;
