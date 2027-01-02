import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, Lock, MailCheck } from 'lucide-react';
import { authService } from '../../services/auth/auth.service';
import { OTP_6_DIGITS_REGEX, validateStrongPassword } from '../../utils/validation';
import { getLocalizedErrorMessage } from '../../i18n/errorMessage';

interface ChangePasswordFormProps {
  isTwoFactorEnabled?: boolean;
  onSuccess: () => void;
}


export function ChangePasswordForm({ onSuccess }: ChangePasswordFormProps) {
  const { t } = useTranslation('account');
  const [step, setStep] = useState<'form' | 'confirm' | 'otp'>('form');
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOldPassword, setShowOldPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [twoFactorOtp, setTwoFactorOtp] = useState('');
  const [isSendingOtp, setIsSendingOtp] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Gửi mã OTP 6 chữ số về email tài khoản (chỉ chạy sau khi người dùng xác nhận)
  const sendOtpToEmail = async () => {
    setError('');
    setSuccess('');
    setIsSendingOtp(true);
    try {
      const res = await authService.requestChangePasswordOtp();
      setStep('otp');
      setSuccess(res?.message || 'Mã xác thực OTP 6 chữ số đã được gửi về email của bạn.');
    } catch (err: any) {
      setError(getLocalizedErrorMessage(err, 'account:profile.passwordWrong'));
    } finally {
      setIsSendingOtp(false);
    }
  };

  // Bước 1: Kiểm tra đầu vào mật khẩu rồi chuyển sang bước xác nhận (chưa gửi email)
  const handleValidateForm = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!oldPassword) {
      setError('Vui lòng nhập mật khẩu hiện tại.');
      return;
    }
    const passwordCheck = validateStrongPassword(newPassword);
    if (!passwordCheck.valid) {
      setError(passwordCheck.error || '');
      return;
    }
    if (oldPassword === newPassword) {
      setError('Mật khẩu mới không được trùng với mật khẩu hiện tại.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('profile.passwordMismatch'));
      return;
    }

    setStep('confirm');
  };

  // Bước 3: Xác nhận mã OTP email và cập nhật mật khẩu mới
  const handleConfirmChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const code = twoFactorOtp.trim();
    if (!OTP_6_DIGITS_REGEX.test(code)) {
      setError('Vui lòng nhập đúng mã xác thực OTP gồm 6 chữ số.');
      return;
    }

    setIsSubmitting(true);
    try {
      await authService.changePassword(oldPassword, newPassword, code);
      setSuccess(t('profile.passwordSuccess'));
      onSuccess();
    } catch (err: any) {
      setError(getLocalizedErrorMessage(err, 'account:profile.passwordWrong'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4 max-w-lg">
      {success && (
        <div className="p-3 bg-sky-50 border border-sky-200 text-sky-800 rounded-xl text-xs font-bold flex items-center gap-2">
          <CheckCircle2 size={16} className="text-sky-600 shrink-0" />
          <span>{success}</span>
        </div>
      )}
      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-bold flex items-center gap-2">
          <AlertCircle size={16} className="text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {step === 'form' && (
        <form onSubmit={handleValidateForm} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              {t('profile.currentPasswordLabel')}
            </label>
            <div className="relative">
              <input
                type={showOldPassword ? 'text' : 'password'}
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                required
                placeholder={t('profile.currentPasswordPlaceholder')}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:bg-white focus:outline-none focus:border-blue-500 transition-colors pr-10"
              />
              <button
                type="button"
                onClick={() => setShowOldPassword(!showOldPassword)}
                className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showOldPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              {t('profile.newPasswordLabel')}
            </label>
            <div className="relative">
              <input
                type={showNewPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                placeholder="Ít nhất 8 ký tự (hoa, thường, số, ký tự đặc biệt)"
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:bg-white focus:outline-none focus:border-blue-500 transition-colors pr-10"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword(!showNewPassword)}
                className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              {t('profile.confirmPasswordLabel')}
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              placeholder={t('profile.confirmPasswordPlaceholder')}
              className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:bg-white focus:outline-none focus:border-blue-500 transition-colors"
            />
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Tối thiểu 8 ký tự, gồm chữ hoa (A-Z), chữ thường (a-z), chữ số (0-9) và ký tự đặc biệt (!@#$...).
          </p>

          <div className="pt-2">
            <button
              type="submit"
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-sm flex items-center gap-2 transition-all cursor-pointer"
            >
              <Lock size={14} />
              <span>{t('profile.updatePasswordBtn')}</span>
            </button>
          </div>
        </form>
      )}

      {step === 'confirm' && (
        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex items-start gap-2.5">
            <MailCheck size={18} className="text-blue-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-bold text-slate-900">
                Xác nhận gửi mã OTP qua email
              </p>
              <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                Hệ thống sẽ gửi mã xác thực 6 chữ số về email của bạn. Chỉ sau khi nhập đúng mã OTP mật khẩu mới được thay đổi.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={sendOtpToEmail}
              disabled={isSendingOtp}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSendingOtp ? 'Đang gửi email...' : 'Xác nhận gửi mã OTP'}
            </button>
            <button
              type="button"
              disabled={isSendingOtp}
              onClick={() => {
                setStep('form');
                setError('');
              }}
              className="px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              Hủy
            </button>
          </div>
        </div>
      )}

      {step === 'otp' && (
        <form onSubmit={handleConfirmChangePassword} className="space-y-4">
          <div className="p-4 rounded-2xl bg-blue-50/70 border border-blue-200 space-y-2.5">
            <label className="block text-xs font-bold text-blue-900">
              Nhập mã xác thực OTP 6 chữ số đã gửi về email
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              value={twoFactorOtp}
              onChange={(e) => setTwoFactorOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              className="w-full px-4 py-2.5 bg-white border border-blue-200 rounded-xl text-sm font-mono font-black tracking-[0.35em] text-center focus:outline-none focus:border-blue-500"
            />
            <div className="flex items-center justify-between text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setStep('form');
                  setTwoFactorOtp('');
                  setError('');
                  setSuccess('');
                }}
                className="text-slate-600 hover:text-slate-900 font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft size={12} />
                <span>Quay lại</span>
              </button>
              <button
                type="button"
                disabled={isSendingOtp}
                onClick={sendOtpToEmail}
                className="text-blue-700 hover:underline font-bold cursor-pointer disabled:opacity-50"
              >
                {isSendingOtp ? 'Đang gửi lại...' : 'Gửi lại mã OTP'}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-sm flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
          >
            <Lock size={14} />
            <span>{isSubmitting ? t('profile.updating') : 'Xác nhận đổi mật khẩu'}</span>
          </button>
        </form>
      )}
    </div>
  );
}
