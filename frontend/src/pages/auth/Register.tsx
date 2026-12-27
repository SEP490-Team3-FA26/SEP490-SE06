// frontend/src/pages/auth/Register.tsx
/**
 * =========================================================================
 * TRANG ĐĂNG KÝ TÀI KHOẢN KHÁCH HÀNG MỚI (TỐI GIẢN - RỘNG RÃI - DỄ NHÌN)
 * - Tích hợp mục "Quy định bảo mật thông tin người dùng" (Nghị định 13/2023/NĐ-CP & GPP)
 * - Modal xem chi tiết chính sách bảo mật dữ liệu y tế & hồ sơ sức khỏe
 * - Đo độ mạnh mật khẩu trực quan, hỗ trợ ẩn/hiện mật khẩu
 * - Tự động cấp phiên và chuyển hướng đến Onboarding Sổ Sức Khỏe Số (UC-106)
 * Chú thích mã nguồn: Tiếng Việt 100%
 * =========================================================================
 */

import React, { useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  CheckCircle2,
  ShieldCheck,
  AlertCircle,
  FileText,
} from "lucide-react";
import { authService } from "../../services/auth/auth.service";
import { validateEmail } from "../../utils/validation";
import { PrivacyPolicyModal } from "../../components/common/PrivacyPolicyModal";
import { useTranslation } from "react-i18next";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";

type RegisterErrorState =
  | { kind: "key"; key: string }
  | { kind: "api"; err: unknown };

export function Register() {
  const { t } = useTranslation("auth");
  const navigate = useNavigate();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreePrivacy, setAgreePrivacy] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [errorState, setErrorState] = useState<RegisterErrorState | null>(null);
  const [loading, setLoading] = useState(false);
  const [successKey, setSuccessKey] = useState<string>("");

  // Tính toán độ an toàn mật khẩu một cách trực quan
  const passwordStrength = useMemo(() => {
    if (!password) return 0;
    let score = 0;
    if (password.length >= 6) score += 1;
    if (password.length >= 8) score += 1;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
    if (/\d/.test(password) || /[^A-Za-z0-9]/.test(password)) score += 1;
    return score;
  }, [password]);

  const strengthColors = ["bg-slate-200", "bg-rose-500", "bg-amber-500", "bg-blue-500", "bg-emerald-500"];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorState(null);
    setSuccessKey("");

    // Kiểm tra định dạng Email chuẩn trước khi gửi đăng ký
    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setErrorState({
        kind: "key",
        key: emailCheck.errorCode ? `validation.${emailCheck.errorCode}` : "validation.emailInvalidFormat",
      });
      return;
    }

    // Ràng buộc bảo vệ dữ liệu: Bắt buộc người dùng đồng ý quy định bảo mật
    if (!agreePrivacy) {
      setErrorState({ kind: "key", key: "register.errors.privacyRequired" });
      return;
    }

    if (password.length < 6) {
      setErrorState({ kind: "key", key: "register.errors.passwordMin" });
      return;
    }

    setLoading(true);

    try {
      const res = await authService.register(
        fullName.trim(),
        emailCheck.normalized,
        password,
        undefined,
        agreePrivacy,
        "v1.0",
      );
      const token = res?.access_token || res?.data?.access_token;
      const user = res?.user || res?.data?.user;

      if (token) {
        const role = user?.role || "user";
        if (role === "user") {
          setSuccessKey("register.successToHealth");
          setTimeout(() => {
            navigate("/customer/medical-record?onboarding=true");
          }, 800);
        } else {
          setSuccessKey("register.successRedirect");
          setTimeout(() => {
            if (role === "admin") navigate("/admin");
            else if (role === "director" || role === "head_branch") navigate("/director");
            else if (role === "warehouse") navigate("/warehouse");
            else if (role === "branch") navigate("/branch");
            else if (role === "pharmacist") navigate("/pharmacist");
            else navigate("/");
          }, 800);
        }
      } else {
        setSuccessKey("register.successToLogin");
        setTimeout(() => {
          navigate("/auth/login");
        }, 1200);
      }
    } catch (err: any) {
      setErrorState({ kind: "api", err });
    } finally {
      setLoading(false);
    }
  };

  const errorMessage = errorState
    ? errorState.kind === "key"
      ? t(errorState.key)
      : getLocalizedErrorMessage(errorState.err, "auth:register.errors.registerFailed")
    : "";

  return (
    <div className="w-full">
      {/* Tiêu đề & Giới thiệu form đăng ký (Rộng rãi, dễ nhìn) */}
      <div className="mb-7 text-center">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-100 text-blue-700 text-xs font-semibold mb-3">
          <ShieldCheck size={14} className="text-blue-600" />
          <span>{t("register.badge")}</span>
        </div>
        <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
          {t("register.title")}
        </h2>
        <p className="text-xs sm:text-sm font-medium text-slate-500 mt-2 max-w-md mx-auto leading-relaxed">
          {t("register.subtitle")}
        </p>
      </div>

      <form className="space-y-5" onSubmit={handleSubmit}>
        {/* Trường 1: Họ và tên */}
        <div>
          <label className="block text-xs sm:text-sm font-bold text-slate-700 mb-1.5">
            {t("register.fullNameLabel")} <span className="text-rose-500">*</span>
          </label>
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
              <User size={18} />
            </div>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder={t("register.fullNamePlaceholder")}
              className="w-full pl-11 pr-4 py-3 sm:py-3.5 bg-slate-50/70 hover:bg-white focus:bg-white border border-slate-200 focus:border-blue-500 rounded-xl text-sm focus:outline-none focus:ring-3 focus:ring-blue-500/15 transition-all shadow-2xs"
              required
              minLength={2}
            />
          </div>
        </div>

        {/* Trường 2: Email liên hệ */}
        <div>
          <label className="block text-xs sm:text-sm font-bold text-slate-700 mb-1.5">
            {t("register.emailLabel")} <span className="text-rose-500">*</span>
          </label>
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
              <Mail size={18} />
            </div>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t("register.emailPlaceholder")}
              className="w-full pl-11 pr-4 py-3 sm:py-3.5 bg-slate-50/70 hover:bg-white focus:bg-white border border-slate-200 focus:border-blue-500 rounded-xl text-sm focus:outline-none focus:ring-3 focus:ring-blue-500/15 transition-all shadow-2xs"
              required
            />
          </div>
          <p className="text-[11px] text-slate-400 mt-1 pl-1">
            {t("register.emailHint")}
          </p>
        </div>

        {/* Trường 3: Mật khẩu & Thanh đo độ mạnh */}
        <div>
          <label className="block text-xs sm:text-sm font-bold text-slate-700 mb-1.5">
            {t("register.passwordLabel")} <span className="text-rose-500">*</span>
          </label>
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
              <Lock size={18} />
            </div>
            <input
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("register.passwordPlaceholder")}
              minLength={6}
              className="w-full pl-11 pr-12 py-3 sm:py-3.5 bg-slate-50/70 hover:bg-white focus:bg-white border border-slate-200 focus:border-blue-500 rounded-xl text-sm focus:outline-none focus:ring-3 focus:ring-blue-500/15 transition-all shadow-2xs"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? t("register.hidePasswordAria") : t("register.showPasswordAria")}
              className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 focus:outline-none transition-colors cursor-pointer"
              tabIndex={-1}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>

          {/* Thanh đo độ an toàn mật khẩu (Tối giản & Tinh tế) */}
          {password.length > 0 && (
            <div className="mt-2 space-y-1">
              <div className="grid grid-cols-4 gap-1.5">
                {[1, 2, 3, 4].map((step) => (
                  <div
                    key={step}
                    className={`h-1 rounded-full transition-all duration-300 ${
                      passwordStrength >= step
                        ? strengthColors[passwordStrength]
                        : "bg-slate-200"
                    }`}
                  />
                ))}
              </div>
              <div className="flex justify-between items-center text-[11px] text-slate-500 pt-0.5">
                <span>{t("register.strengthLabel")}</span>
                <span className="font-semibold text-slate-700">
                  {t(`register.strength.${passwordStrength}`)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* ============================================================ */}
        {/* MỤC QUY ĐỊNH BẢO MẬT THÔNG TIN NGƯỜI DÙNG (YÊU CẦU NGHIỆP VỤ)  */}
        {/* ============================================================ */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2.5 transition-all hover:border-slate-300">
          <div className="flex items-start gap-3">
            <input
              id="privacy-policy-agree"
              type="checkbox"
              checked={agreePrivacy}
              onChange={(e) => setAgreePrivacy(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 accent-blue-600 cursor-pointer shrink-0"
              required
            />
            <div className="flex-1 text-xs sm:text-xs leading-relaxed text-slate-700">
              <label
                htmlFor="privacy-policy-agree"
                className="cursor-pointer select-none font-medium block"
              >
                {t("register.privacyAgreePrefix")}{" "}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setShowPrivacyModal(true);
                  }}
                  className="font-bold text-[#0057cd] hover:text-[#00419e] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <FileText size={12} className="inline" />
                  <span>{t("register.privacyPolicyLink")}</span>
                </button>{" "}
                {t("register.privacyAgreeSuffix")}
              </label>
              <p className="text-[11px] text-slate-500 mt-1">
                {t("register.privacyNote")}
              </p>
            </div>
          </div>
        </div>

        {/* Thông báo lỗi */}
        {errorMessage && (
          <div className="text-red-700 text-xs sm:text-sm font-medium bg-red-50 border border-red-200 py-3 px-4 rounded-xl flex items-start gap-2.5 animate-in fade-in">
            <AlertCircle size={18} className="text-red-500 shrink-0 mt-0.5" />
            <span className="leading-snug">{errorMessage}</span>
          </div>
        )}

        {/* Thông báo thành công */}
        {successKey && (
          <div className="text-sky-800 text-xs sm:text-sm font-medium bg-sky-50 border border-sky-200 py-3 px-4 rounded-xl flex items-start gap-2.5 animate-in fade-in">
            <CheckCircle2 size={18} className="text-sky-600 shrink-0 mt-0.5" />
            <span className="leading-snug">{t(successKey)}</span>
          </div>
        )}

        {/* Nút Hoàn Tất Đăng Ký */}
        <button
          type="submit"
          disabled={loading || !agreePrivacy}
          className="w-full flex justify-center items-center gap-2 py-3.5 px-5 mt-6 border border-transparent rounded-xl shadow-md text-sm font-bold text-white bg-[#0057cd] hover:bg-[#00419e] hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#0057cd] transition-all transform hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
        >
          {loading ? (
            <span>{t("register.creating")}</span>
          ) : (
            <>
              <span>{t("register.submit")}</span>
              <ArrowRight size={18} />
            </>
          )}
        </button>
      </form>

      {/* Chân trang chuyển hướng sang Đăng nhập */}
      <div className="mt-8 text-center text-xs sm:text-sm font-medium border-t border-slate-200/60 pt-5">
        <span className="text-slate-500">{t("register.hasAccount")} </span>
        <Link
          to="/auth/login"
          className="font-bold text-[#0057cd] hover:text-[#00419e] transition-colors hover:underline"
        >
          {t("register.loginNow")}
        </Link>
      </div>

      {/* Modal Xem Chi Tiết Quy Định Bảo Mật Thông Tin */}
      <PrivacyPolicyModal
        isOpen={showPrivacyModal}
        onClose={() => setShowPrivacyModal(false)}
        onAccept={() => setAgreePrivacy(true)}
      />
    </div>
  );
}

export default Register;
