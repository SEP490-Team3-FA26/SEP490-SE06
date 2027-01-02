import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, ShieldCheck } from 'lucide-react';
import { authService } from '../../services/auth/auth.service';
import { OTP_6_DIGITS_REGEX } from '../../utils/validation';
import { getLocalizedErrorMessage } from '../../i18n/errorMessage';

interface TwoFactorSettingsCardProps {
  enabled: boolean;
  onChanged: (nextEnabled: boolean) => void | Promise<void>;
}

/**
 * Thẻ quản lý xác thực 2 lớp (2FA qua Email OTP) dùng chung cho Khách hàng và Nhân sự.
 */
export function TwoFactorSettingsCard({ enabled, onChanged }: TwoFactorSettingsCardProps) {
  const [mode, setMode] = useState<'idle' | 'enable' | 'disable'>('idle');
  const [otp, setOtp] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Yêu cầu gửi mã OTP về email để bật hoặc tắt 2FA
  const handleStart = async (nextMode: 'enable' | 'disable') => {
    setError('');
    setMessage('');
    setOtp('');
    setLoading(true);
    try {
      const res =
        nextMode === 'enable' ? await authService.generate2fa() : await authService.disable2fa();
      setMode(nextMode);
      setMessage(res?.message || 'Mã OTP xác thực 2FA đã được gửi về email của bạn.');
    } catch (err: any) {
      setError(getLocalizedErrorMessage(err, 'account:profile.editError'));
    } finally {
      setLoading(false);
    }
  };

  // Xác nhận mã OTP 6 chữ số để hoàn tất bật/tắt 2FA
  const handleConfirm = async () => {
    setError('');
    setMessage('');
    const code = otp.trim();
    if (!OTP_6_DIGITS_REGEX.test(code)) {
      setError('Vui lòng nhập đúng mã OTP gồm 6 chữ số.');
      return;
    }
    setLoading(true);
    try {
      const res =
        mode === 'enable' ? await authService.enable2fa(code) : await authService.disable2fa(code);
      const nextEnabled = mode === 'enable';
      setMode('idle');
      setOtp('');
      setMessage(
        res?.message ||
          (nextEnabled ? 'Đã kích hoạt xác thực 2 lớp (2FA).' : 'Đã tắt xác thực 2 lớp (2FA).'),
      );
      await onChanged(nextEnabled);
    } catch (err: any) {
      setError(getLocalizedErrorMessage(err, 'account:profile.editError'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="pt-6 border-t border-slate-100 space-y-4 max-w-lg">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
            <ShieldCheck className={enabled ? 'text-emerald-600' : 'text-slate-400'} size={17} />
            <span>Xác thực 2 lớp (2FA qua Email OTP)</span>
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            {enabled
              ? 'Đang bật — hệ thống yêu cầu mã OTP 6 chữ số khi đăng nhập và đổi mật khẩu.'
              : 'Đang tắt — bật để bảo vệ tài khoản bằng mã OTP mỗi khi đổi mật khẩu hoặc đăng nhập.'}
          </p>
        </div>
        <span
          className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wide shrink-0 ${
            enabled
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : 'bg-slate-100 text-slate-600 border border-slate-200'
          }`}
        >
          {enabled ? 'Đang bật' : 'Đang tắt'}
        </span>
      </div>

      {message && (
        <div className="p-3 bg-sky-50 border border-sky-200 text-sky-800 rounded-xl text-xs font-bold flex items-center gap-2">
          <CheckCircle2 size={15} className="text-sky-600 shrink-0" />
          <span>{message}</span>
        </div>
      )}
      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-bold flex items-center gap-2">
          <AlertCircle size={15} className="text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {mode === 'idle' ? (
        <button
          type="button"
          disabled={loading}
          onClick={() => handleStart(enabled ? 'disable' : 'enable')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50 ${
            enabled
              ? 'bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-700 border border-slate-200'
              : 'bg-emerald-600 hover:bg-emerald-700 text-white'
          }`}
        >
          {loading ? 'Đang gửi OTP...' : enabled ? 'Tắt xác thực 2FA' : 'Bật xác thực 2FA'}
        </button>
      ) : (
        <div className="flex flex-wrap gap-2 items-center">
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="Nhập 6 số OTP từ email"
            className="flex-1 min-w-[180px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold tracking-widest focus:bg-white focus:outline-none focus:border-blue-500"
          />
          <button
            type="button"
            disabled={loading}
            onClick={handleConfirm}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Đang xác nhận...' : 'Xác nhận'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('idle');
              setOtp('');
              setError('');
            }}
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
          >
            Hủy
          </button>
        </div>
      )}
    </div>
  );
}
