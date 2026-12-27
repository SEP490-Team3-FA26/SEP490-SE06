import React, { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, Lock, ShieldCheck, Mail } from "lucide-react";
import { useTranslation } from "react-i18next";
import { authService } from "../../services/auth/auth.service";
import { validateEmail } from "../../utils/validation";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";

type ResetErrorState =
  | { kind: "key"; key: string }
  | { kind: "raw"; message: string }
  | { kind: "api"; err: unknown };

export function ResetPassword() {
  const { t } = useTranslation("auth");
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  
  // Fallback to localStorage if search params does not contain email
  const [email, setEmail] = useState(
    searchParams.get("email") || authService.getPendingEmail() || ""
  );

  const [token, setToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorState, setErrorState] = useState<ResetErrorState | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const isSubmitting = React.useRef(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting.current) return;
    isSubmitting.current = true;
    setLoading(true);
    setErrorState(null);
    setSuccess(false);

    if (!email.trim()) {
      setErrorState({ kind: "key", key: "reset.errors.missingEmail" });
      setLoading(false);
      isSubmitting.current = false;
      return;
    }

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setErrorState({ kind: "raw", message: emailCheck.error || "Định dạng email không hợp lệ." });
      setLoading(false);
      isSubmitting.current = false;
      return;
    }

    const cleanToken = token.trim();
    if (!/^\d{6}$/.test(cleanToken)) {
      setErrorState({ kind: "raw", message: "Mã xác nhận (OTP) phải gồm đúng 6 chữ số." });
      setLoading(false);
      isSubmitting.current = false;
      return;
    }

    if (newPassword.length < 6) {
      setErrorState({ kind: "raw", message: "Mật khẩu mới phải có ít nhất 6 ký tự." });
      setLoading(false);
      isSubmitting.current = false;
      return;
    }

    if (newPassword.length > 100) {
      setErrorState({ kind: "raw", message: "Mật khẩu mới không được vượt quá 100 ký tự." });
      setLoading(false);
      isSubmitting.current = false;
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorState({ kind: "key", key: "reset.errors.passwordMismatch" });
      setLoading(false);
      isSubmitting.current = false;
      return;
    }

    try {
      await authService.resetPassword(emailCheck.normalized, cleanToken, newPassword);

      setSuccess(true);
      setTimeout(() => {
        navigate("/login");
      }, 2000);
    } catch (err: any) {
      setErrorState({ kind: "api", err });
    } finally {
      setLoading(false);
      isSubmitting.current = false;
    }
  };

  const errorMessage = errorState
    ? errorState.kind === "key"
      ? t(errorState.key)
      : errorState.kind === "raw"
        ? errorState.message
        : getLocalizedErrorMessage(errorState.err, "auth:reset.errors.resetFailed")
    : "";

  return (
    <>
      <div className="mb-8 text-center mt-2">
        <h2 className="text-2xl font-black text-slate-900 tracking-tight">{t("reset.title")}</h2>
        <p className="text-sm font-medium text-slate-500 mt-2">{t("reset.subtitle")}</p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        <div className="space-y-1.5">
          <label className="block text-sm font-bold text-slate-700">{t("reset.emailLabel")}</label>
          <div className="relative group">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 group-focus-within:text-[#0057cd] transition-colors">
              <Mail className="h-5 w-5" />
            </div>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white/60 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#0057cd] focus:bg-white transition-all shadow-sm"
              placeholder={t("reset.emailPlaceholder")}
              required
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <label className="block text-sm font-bold text-slate-700">{t("reset.otpLabel")}</label>
          <div className="relative group">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 group-focus-within:text-[#0057cd] transition-colors">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <input
              type="text"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white/60 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#0057cd] focus:bg-white transition-all shadow-sm tracking-widest font-bold text-center"
              placeholder={t("reset.otpPlaceholder")}
              maxLength={6}
              required
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-bold text-slate-700">{t("reset.newPasswordLabel")}</label>
          <div className="relative group">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 group-focus-within:text-[#0057cd] transition-colors">
              <Lock className="h-5 w-5" />
            </div>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white/60 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#0057cd] focus:bg-white transition-all shadow-sm"
              placeholder={t("reset.newPasswordPlaceholder")}
              required
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-bold text-slate-700">{t("reset.confirmPasswordLabel")}</label>
          <div className="relative group">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 group-focus-within:text-[#0057cd] transition-colors">
              <Lock className="h-5 w-5" />
            </div>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white/60 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#0057cd] focus:bg-white transition-all shadow-sm"
              placeholder={t("reset.confirmPasswordPlaceholder")}
              required
            />
          </div>
        </div>

        {errorMessage && <div className="text-sm text-red-600 bg-red-50 p-3 rounded-lg font-medium text-center border border-red-100">{errorMessage}</div>}
        {success && <div className="text-sm text-sky-700 bg-sky-50 p-3 rounded-lg font-medium text-center border border-sky-100">{t("reset.success")}</div>}

        <button
          type="submit"
          disabled={loading}
          className="w-full flex items-center justify-center py-3.5 px-4 border border-transparent rounded-xl text-sm font-bold text-white bg-[#0057cd] hover:bg-[#0046a6] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#0057cd] transition-all shadow-md hover:shadow-lg disabled:opacity-70 disabled:cursor-not-allowed mt-2"
        >
          {loading ? t("reset.processing") : t("reset.submit")}
          {!loading && <ArrowRight className="ml-2 h-4 w-4" />}
        </button>
      </form>

      <div className="mt-8 text-center">
        <p className="text-sm font-medium text-slate-600">
          {t("reset.noCode")}{" "}
          <button onClick={() => navigate('/forgot-password')} className="font-bold text-[#0057cd] hover:text-[#0046a6] hover:underline transition-colors">
            {t("reset.resend")}
          </button>
        </p>
      </div>
    </>
  );
}
