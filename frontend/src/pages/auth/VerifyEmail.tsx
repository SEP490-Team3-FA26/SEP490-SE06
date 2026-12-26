import React, { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, ShieldCheck, Mail } from "lucide-react";
import { useTranslation } from "react-i18next";
import { authService } from "../../services/auth/auth.service";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";

type VerifyErrorState =
  | { kind: "key"; key: string }
  | { kind: "api"; err: unknown; fallbackKey: string };

export function VerifyEmail() {
  const { t } = useTranslation("auth");
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  
  // Fallback to localStorage if search params does not contain email
  const [email, setEmail] = useState(
    searchParams.get("email") || authService.getPendingEmail() || ""
  );

  const [token, setToken] = useState("");
  const [errorState, setErrorState] = useState<VerifyErrorState | null>(null);
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [successKey, setSuccessKey] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorState(null);
    setSuccessKey("");

    if (!email) {
      setErrorState({ kind: "key", key: "verify.errors.missingEmail" });
      setLoading(false);
      return;
    }

    try {
      await authService.verifyEmail(email, token);

      setSuccessKey("verify.success");
      setTimeout(() => {
        navigate("/login");
      }, 2000);
    } catch (err: any) {
      setErrorState({ kind: "api", err, fallbackKey: "auth:verify.errors.verifyFailed" });
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (!email) {
      setErrorState({ kind: "key", key: "verify.errors.missingEmailResend" });
      return;
    }
    setResendLoading(true);
    setErrorState(null);
    setSuccessKey("");

    try {
      await authService.resendVerification(email);
      setSuccessKey("verify.resendSuccess");
    } catch (err: any) {
      setErrorState({ kind: "api", err, fallbackKey: "auth:verify.errors.resendFailed" });
    } finally {
      setResendLoading(false);
    }
  };

  const errorMessage = errorState
    ? errorState.kind === "key"
      ? t(errorState.key)
      : getLocalizedErrorMessage(errorState.err, errorState.fallbackKey)
    : "";

  return (
    <>
      <div className="mb-8 text-center mt-2">
        <h2 className="text-2xl font-black text-slate-900 tracking-tight">{t("verify.title")}</h2>
        <p className="text-sm font-medium text-slate-500 mt-2">{t("verify.subtitle")}</p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-1.5">
          <label className="block text-sm font-bold text-slate-700">{t("verify.emailLabel")}</label>
          <div className="relative group">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 group-focus-within:text-[#0057cd] transition-colors">
              <Mail className="h-5 w-5" />
            </div>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white/60 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#0057cd] focus:bg-white transition-all shadow-sm"
              placeholder={t("verify.emailPlaceholder")}
              required
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-bold text-slate-700">{t("verify.otpLabel")}</label>
          <div className="relative group">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 group-focus-within:text-[#0057cd] transition-colors">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <input
              type="text"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white/60 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#0057cd] focus:bg-white transition-all shadow-sm tracking-widest font-bold text-center"
              placeholder={t("verify.otpPlaceholder")}
              maxLength={6}
              required
            />
          </div>
        </div>

        {errorMessage && <div className="text-sm text-red-600 bg-red-50 p-3 rounded-lg font-medium text-center border border-red-100">{errorMessage}</div>}
        {successKey && <div className="text-sm text-sky-700 bg-sky-50 p-3 rounded-lg font-medium text-center border border-sky-100">{t(successKey)}</div>}

        <button
          type="submit"
          disabled={loading}
          className="w-full flex items-center justify-center py-3.5 px-4 border border-transparent rounded-xl text-sm font-bold text-white bg-[#0057cd] hover:bg-[#0046a6] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#0057cd] transition-all shadow-md hover:shadow-lg disabled:opacity-70 disabled:cursor-not-allowed mt-2"
        >
          {loading ? t("verify.processing") : t("verify.submit")}
          {!loading && <ArrowRight className="ml-2 h-4 w-4" />}
        </button>
      </form>

      <div className="mt-8 text-center space-y-4">
        <p className="text-sm font-medium text-slate-600">
          {t("verify.noCode")}{" "}
          <button 
            onClick={handleResend} 
            disabled={resendLoading}
            className="font-bold text-[#0057cd] hover:text-[#0046a6] hover:underline transition-colors disabled:opacity-50"
          >
            {resendLoading ? t("verify.sending") : t("verify.resend")}
          </button>
        </p>
        
        <div className="text-xs font-semibold text-slate-400">
          <Link to="/register" className="hover:underline hover:text-slate-600">
            {t("verify.backToRegister")}
          </Link>
        </div>
      </div>
    </>
  );
}
