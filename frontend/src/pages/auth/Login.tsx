import React, { useState, useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, Mail, Phone, Lock, Eye, EyeOff, PackageSearch, Store, Pill, ShieldCheck, CheckCircle2, Users, AlertCircle, Loader2, LogOut, LayoutDashboard, Store as StoreIcon, Briefcase, Building2, Code2, Sparkles, UserCheck } from "lucide-react";
import { authService } from "../../services/auth/auth.service";
import { requestNotificationPermission } from "../../utils/notificationPermission";
import { validateLoginIdentifier } from "../../utils/validation";
import { LOCKOUT_STORAGE_KEY, parseLockoutSeconds, formatLockoutCountdown } from "../../utils/loginLockout";
import { useTranslation } from "react-i18next";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";

type LoginErrorState =
  | { kind: "key"; key: string; params?: Record<string, string | number> }
  | { kind: "lockout"; fallbackMessage?: string }
  | { kind: "api"; err: unknown }
  | { kind: "oauth"; message: string };

const VN_CHAR_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđĐ]/;

export function Login() {
  const { t, i18n } = useTranslation("auth");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  
  // Chỉ cho phép Developer Test Accounts ở môi trường phát triển (DEV) hoặc khi có cờ VITE_ENABLE_DEV_LOGIN rõ ràng
  const isDevAllowed = Boolean(import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEV_LOGIN === 'true');

  // Kiểm tra cờ dev trong URL (?dev=true hoặc ?mode=dev)
  const isDevParam = isDevAllowed && (searchParams.get('dev') === 'true' || searchParams.get('mode') === 'dev' || searchParams.get('developer') === 'true');
  const [isDevMode, setIsDevMode] = useState<boolean>(isDevParam);

  const [role, setRole] = useState(isDevParam ? "admin" : "user");
  const [email, setEmail] = useState(isDevParam ? "admin@vinapharmacy.com" : "");
  const [password, setPassword] = useState(isDevParam ? "abccamon" : "");
  const [showPassword, setShowPassword] = useState(false);
  const [errorState, setErrorState] = useState<LoginErrorState | null>(null);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeSessionUser, setActiveSessionUser] = useState<any>(null);
  // Bộ đếm ngược thời gian tạm khóa khi nhập sai mật khẩu quá 5 lần (giây)
  const [lockRemainingSec, setLockRemainingSec] = useState<number>(() => {
    try {
      const savedUntil = Number(localStorage.getItem(LOCKOUT_STORAGE_KEY) || 0);
      const diffSec = Math.ceil((savedUntil - Date.now()) / 1000);
      return diffSec > 0 ? diffSec : 0;
    } catch {
      return 0;
    }
  });

  // Giảm dần đồng hồ đếm ngược mỗi giây khi tài khoản đang bị tạm khóa
  useEffect(() => {
    if (lockRemainingSec <= 0) {
      try {
        localStorage.removeItem(LOCKOUT_STORAGE_KEY);
      } catch {
        // Bỏ qua lỗi truy cập storage
      }
      return;
    }
    const timer = window.setInterval(() => {
      setLockRemainingSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockRemainingSec]);

  useEffect(() => {
    if (isDevParam) {
      setIsDevMode(true);
      if (!email) {
        setEmail("admin@vinapharmacy.com");
        setPassword("abccamon");
      }
    }
  }, [isDevParam]);

  const handleToggleDevMode = (dev: boolean) => {
    if (dev && !isDevAllowed) return;
    setIsDevMode(dev && isDevAllowed);
    setErrorState(null);
    if (dev && isDevAllowed) {
      setRole("admin");
      setEmail("admin@vinapharmacy.com");
      setPassword("abccamon");
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('dev', 'true');
        return next;
      });
    } else {
      setRole("user");
      setEmail("");
      setPassword("");
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('dev');
        next.delete('mode');
        next.delete('developer');
        return next;
      });
    }
  };

  useEffect(() => {
    // Check if user is already logged in
    const token = localStorage.getItem("token");
    if (token) {
      const u = authService.getCurrentUser();
      if (u) {
        setActiveSessionUser(u);
      }
    }

    // Handle session expired query param
    if (searchParams.get('sessionExpired') === 'true') {
      setSessionExpiredNotice(true);
    }

    // Handle Google login return token
    const googleToken = searchParams.get('token');
    const urlError = searchParams.get('error');

    if (googleToken) {
      try {
        const base64Url = googleToken.split('.')[1];
        const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
        const jsonPayload = decodeURIComponent(
          window.atob(base64)
            .split('')
            .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
            .join('')
        );
        const decoded = JSON.parse(jsonPayload);
        const userObj = {
          id: decoded.sub,
          email: decoded.email,
          fullName: decoded.fullName || "Người dùng Google",
          role: decoded.role || "user",
          branchId: decoded.branchId || null,
          branchName: decoded.branchName || null,
          isBranchPIC: Boolean(decoded.isBranchPIC),
        };

        authService.setSession(googleToken, userObj);
        navigate(redirectByRole(decoded.role || "user"));
      } catch (err) {
        console.error("Lỗi parse Google token:", err);
        localStorage.setItem("token", googleToken);
        localStorage.setItem("userRole", "user");
        navigate('/');
      }
    }

    if (urlError) {
      setErrorState({ kind: "oauth", message: urlError });
    }
  }, [searchParams, navigate]);

  const roles = [
    { id: "admin", label: t("login.roles.admin.label"), subLabel: t("login.roles.admin.subLabel"), email: "admin@vinapharmacy.com", icon: <ShieldCheck size={20} />, activeColor: "bg-rose-50 border-rose-200 text-rose-700", iconColor: "text-rose-500" },
    { id: "director", label: t("login.roles.director.label"), subLabel: t("login.roles.director.subLabel"), email: "director@vinapharmacy.com", icon: <Briefcase size={20} />, activeColor: "bg-indigo-50 border-indigo-200 text-indigo-700", iconColor: "text-indigo-600" },
    { id: "warehouse", label: t("login.roles.warehouse.label"), subLabel: t("login.roles.warehouse.subLabel"), email: "warehouse@vinapharmacy.com", icon: <PackageSearch size={20} />, activeColor: "bg-amber-50 border-amber-200 text-amber-700", iconColor: "text-amber-500" },
    { id: "branch", label: t("login.roles.branch.label"), subLabel: t("login.roles.branch.subLabel"), email: "manager@vinapharmacy.com", icon: <Store size={20} />, activeColor: "bg-sky-50 border-sky-200 text-sky-700", iconColor: "text-sky-500" },
    { id: "pharmacist", label: t("login.roles.pharmacist.label"), subLabel: t("login.roles.pharmacist.subLabel"), email: "pharmacist@vinapharmacy.com", icon: <Pill size={20} />, activeColor: "bg-blue-50 border-blue-200 text-blue-700", iconColor: "text-[#0057cd]" },
    { id: "user", label: t("login.roles.user.label"), subLabel: t("login.roles.user.subLabel"), email: "user@vinapharmacy.com", icon: <Users size={20} />, activeColor: "bg-purple-50 border-purple-200 text-purple-700", iconColor: "text-purple-500" },
  ];

  const handleRoleSelect = (selectedRole: any) => {
    // If selecting a different role than the active session, clear old session to avoid interface conflicts
    if (activeSessionUser && activeSessionUser.role?.toLowerCase() !== selectedRole.id.toLowerCase()) {
      authService.clearSession();
      setActiveSessionUser(null);
    }
    setRole(selectedRole.id);
    setEmail(selectedRole.email);
    setPassword(selectedRole.password || "abccamon");
    setErrorState(null);
  };

  const redirectByRole = (userRole: string) => {
    switch (userRole?.toLowerCase()) {
      case "admin":
        return "/admin";
      case "director":
      case "head_branch":
        return "/director";
      case "warehouse":
        return "/warehouse";
      case "branch":
        return "/branch";
      case "pharmacist":
        return "/pharmacist";
      case "moh_inspector":
        return "/inspector/gpp-sync";
      case "user":
      default:
        return "/";
    }
  };

  const redirectParam = searchParams.get('redirect');
  const getDestinationUrl = (fallbackRole: string) => {
    if (redirectParam) {
      try {
        return decodeURIComponent(redirectParam);
      } catch {
        return redirectParam;
      }
    }
    return redirectByRole(fallbackRole);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Chặn gửi thêm yêu cầu đăng nhập khi đang trong thời gian đếm ngược tạm khóa
    if (lockRemainingSec > 0) {
      setErrorState({ kind: "lockout" });
      return;
    }

    // Nhận diện thông minh: nếu ở môi trường dev và người dùng gõ "dev" hoặc "developer" vào ô email, tự động kích hoạt Chế độ Nhà phát triển
    const trimmedEmail = email.trim().toLowerCase();
    if (isDevAllowed && (trimmedEmail === "dev" || trimmedEmail === "developer")) {
      setErrorState(null);
      handleToggleDevMode(true);
      return;
    }

    // Kiểm tra định dạng Email hoặc Số điện thoại và mật khẩu trước khi gọi API
    const idCheck = validateLoginIdentifier(email);
    if (!idCheck.valid) {
      setErrorState({
        kind: "key",
        key: idCheck.errorCode ? `validation.${idCheck.errorCode}` : "validation.identifierInvalid",
      });
      return;
    }

    if (!password || password.length < 6) {
      setErrorState({ kind: "key", key: "login.errors.passwordMin" });
      return;
    }

    setLoading(true);
    setErrorState(null);

    try {
      const data = await authService.login(idCheck.normalized, password);

      // Đăng nhập thành công -> xóa trạng thái khóa tạm trên trình duyệt nếu có
      setLockRemainingSec(0);
      try {
        localStorage.removeItem(LOCKOUT_STORAGE_KEY);
      } catch {
        // Bỏ qua lỗi truy cập storage
      }

      // Request notification permission (don't block login)
      requestNotificationPermission().catch(err => {
        console.warn('Failed to request notification permission:', err);
      });

      // Prioritize redirecting to return URL (Deep Linking), otherwise redirect to role-specific dashboard
      navigate(getDestinationUrl(data.user?.role || "admin"));
    } catch (err: any) {
      const lockSeconds = parseLockoutSeconds(err?.message, err?.status);
      if (lockSeconds > 0) {
        setLockRemainingSec(lockSeconds);
        try {
          localStorage.setItem(LOCKOUT_STORAGE_KEY, String(Date.now() + lockSeconds * 1000));
        } catch {
          // Bỏ qua lỗi truy cập storage
        }
        // Giữ nguyên message tiếng Việt gốc ở chế độ VI; ở EN luôn hiển thị thông báo tiếng Anh kèm thời gian còn lại
        setErrorState({ kind: "lockout", fallbackMessage: err?.message });
      } else {
        setErrorState({ kind: "api", err });
      }
    } finally {
      setLoading(false);
    }
  };

  // Phân giải nội dung lỗi theo ngôn ngữ hiện tại để không lộ chuỗi tiếng Việt khi ở chế độ EN
  const resolvedError = (() => {
    if (!errorState) return "";
    const isEn = Boolean(i18n.resolvedLanguage?.toLowerCase().startsWith("en"));
    if (errorState.kind === "key") {
      return t(errorState.key, errorState.params);
    }
    if (errorState.kind === "lockout") {
      if (lockRemainingSec > 0) {
        return isEn
          ? t("login.errors.lockedWithCountdown", { time: formatLockoutCountdown(lockRemainingSec) })
          : errorState.fallbackMessage || t("login.lockoutRetryError", { time: formatLockoutCountdown(lockRemainingSec) });
      }
      return isEn
        ? t("login.errors.lockedGeneric")
        : errorState.fallbackMessage || t("login.errors.lockedGeneric");
    }
    if (errorState.kind === "oauth") {
      if (isEn && VN_CHAR_RE.test(errorState.message)) {
        return t("login.errors.oauthFailed");
      }
      return errorState.message;
    }
    return getLocalizedErrorMessage(errorState.err, "auth:login.errors.loginFailed");
  })();

  return (
    <>
      <div className="mb-4 text-center">
        {isDevMode ? (
          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-xs font-bold mb-2">
              <Code2 size={13} className="text-purple-600" />
              <span>{t("login.devBadge")}</span>
            </div>
            <h2 className="text-3xl font-black text-slate-900 tracking-tight">{t("login.devTitle")}</h2>
            <p className="text-sm font-medium text-slate-500 mt-1">{t("login.devSubtitle")}</p>
            <div className="mt-2">
              <button
                type="button"
                onClick={() => handleToggleDevMode(false)}
                className="text-xs font-bold text-blue-600 hover:text-blue-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {t("login.backToNormal")}
              </button>
            </div>
          </div>
        ) : (
          <div>
            <h2 className="text-3xl font-black text-slate-900 tracking-tight">{t("login.title")}</h2>
            <p className="text-sm font-medium text-slate-500 mt-2">{t("login.subtitle")}</p>
          </div>
        )}
      </div>

      {/* Active Session Prompt */}
      {activeSessionUser && (
        <div className="mb-6 p-4 rounded-2xl bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 text-left flex flex-col gap-3 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-10 h-10 rounded-xl bg-[#0057cd] text-white flex items-center justify-center font-black text-sm uppercase shadow-sm shrink-0">
                {activeSessionUser.role ? activeSessionUser.role.substring(0, 2).toUpperCase() : "US"}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-black text-slate-900 leading-tight truncate" title={activeSessionUser.fullName || activeSessionUser.name || activeSessionUser.email}>
                  {activeSessionUser.fullName || activeSessionUser.name || activeSessionUser.email}
                </p>
                <p className="text-[11px] font-semibold text-slate-500 mt-0.5 truncate">
                  {t("login.activeSessionPrefix")} <strong className="text-[#0057cd] uppercase font-bold">{activeSessionUser.role || 'User'}</strong>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                authService.clearSession();
                setActiveSessionUser(null);
              }}
              className="text-xs font-bold text-rose-600 hover:text-rose-700 hover:underline cursor-pointer shrink-0 whitespace-nowrap"
            >
              {t("login.switchAccount")}
            </button>
          </div>
          <div className="flex gap-2 mt-1">
            <button
              type="button"
              onClick={() => navigate(getDestinationUrl(activeSessionUser.role || 'admin'))}
              className="flex-1 py-2.5 px-3 bg-[#0057cd] hover:bg-[#0a58ca] text-white rounded-xl text-xs font-bold uppercase tracking-wide flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition-all cursor-pointer whitespace-nowrap"
            >
              <LayoutDashboard size={14} className="shrink-0" />
              <span>{t("login.goToWorkspace")}</span>
            </button>
            <Link
              to="/"
              className="px-3.5 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center justify-center shrink-0"
              title={t("login.backHomeTitle")}
            >
              <StoreIcon size={14} />
            </Link>
          </div>
        </div>
      )}

      {sessionExpiredNotice && (
        <div className="mb-4 bg-amber-50 border border-amber-200 text-amber-800 p-3 rounded-xl text-xs font-semibold flex items-center gap-2">
          <AlertCircle size={16} className="text-amber-600 shrink-0" />
          <span>{t("login.sessionExpired")}</span>
        </div>
      )}

      <form className="space-y-6" onSubmit={handleSubmit}>
        {/* Chỉ hiển thị khối Chọn chức vụ khi bật Developer Mode */}
        {isDevMode && (
          <div>
            <div className="flex items-center justify-between mb-3">
              <label className="block text-sm font-bold text-slate-700">{t("login.selectRoleLabel")}</label>
              <span className="text-[11px] font-semibold text-purple-600 bg-purple-50 px-2 py-0.5 rounded border border-purple-100">{t("login.clickToAutofill")}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {roles.map((r) => {
                const isActive = role === r.id;
                return (
                  <div
                    key={r.id}
                    onClick={() => handleRoleSelect(r)}
                    className={`relative p-3 rounded-xl border-2 cursor-pointer transition-all duration-200 flex flex-col items-center text-center gap-2 ${isActive
                      ? `${r.activeColor} shadow-sm scale-[1.02]`
                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                  >
                    <div className={`${isActive ? r.iconColor : 'text-slate-400'} transition-colors`}>
                      {r.icon}
                    </div>
                    <div>
                      <div className={`text-xs font-bold ${isActive ? '' : 'text-slate-700'}`}>{r.label}</div>
                      <div className="text-[10px] uppercase font-bold opacity-70 tracking-wider mt-0.5">{r.subLabel}</div>
                    </div>
                    {isActive && (
                      <div className={`absolute -top-2 -right-2 bg-white rounded-full ${r.iconColor}`}>
                        <CheckCircle2 size={18} className="fill-current text-white" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className={isDevMode ? "border-t border-slate-100 pt-5" : ""}>
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-sm font-bold text-slate-700">{t("login.identifierLabel")}</label>
              </div>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center text-slate-400">
                  {/^[0-9+]/.test(email.trim()) ? <Phone size={18} className="text-blue-600" /> : <Mail size={18} />}
                </div>
                <input
                  type="text"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("login.identifierPlaceholder")}
                  className="w-full pl-11 pr-4 py-3 bg-white border border-slate-200 rounded-xl text-sm shadow-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 font-medium"
                  required
                />
              </div>

              {/* Gợi ý kích hoạt Dev Mode ngay nếu người dùng gõ dev hoặc developer (chỉ cho phép ở môi trường dev) */}
              {isDevAllowed && !isDevMode && (email.trim().toLowerCase() === "dev" || email.trim().toLowerCase() === "developer") && (
                <div className="mt-2 p-2.5 bg-purple-50 border border-purple-200 rounded-xl flex items-center justify-between text-xs text-purple-700 animate-in fade-in">
                  <span className="font-semibold flex items-center gap-1.5">
                    <Code2 size={14} className="text-purple-600 shrink-0" />
                    {t("login.devKeywordDetected")}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleToggleDevMode(true)}
                    className="px-2.5 py-1 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-bold text-[11px] shadow-xs cursor-pointer transition-transform hover:scale-105 active:scale-95"
                  >
                    {t("login.enableDevMode")}
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between items-center mb-1">
                <label className="block text-sm font-bold text-slate-700">{t("login.passwordLabel")}</label>
                <Link to="/forgot-password" className="text-sm font-semibold text-[#0057cd] hover:underline">
                  {t("login.forgotPassword")}
                </Link>
              </div>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center text-slate-400">
                  <Lock size={18} />
                </div>
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-11 pr-11 py-3 bg-white border border-slate-200 rounded-xl text-sm shadow-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? t("login.hidePasswordAria") : t("login.showPasswordAria")}
                  className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-400 hover:text-slate-600 focus:outline-none"
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            {lockRemainingSec > 0 && (
              <div className="text-amber-800 text-xs font-semibold text-center bg-amber-50 border border-amber-200 py-2.5 px-3 rounded-xl flex items-center justify-center gap-2">
                <Lock size={16} className="shrink-0 text-amber-600" />
                <span>
                  {t("login.lockoutBanner", { time: formatLockoutCountdown(lockRemainingSec) })}
                </span>
              </div>
            )}

            {resolvedError && (
              <div className="text-red-600 text-xs font-semibold text-center bg-red-50 border border-red-200 py-2.5 px-3 rounded-xl flex items-center justify-center gap-2">
                <AlertCircle size={16} className="shrink-0" />
                <span>{resolvedError}</span>
              </div>
            )}
          </div>
        </div>

        <button
          type="submit"
          disabled={loading || lockRemainingSec > 0}
          className="w-full flex justify-center items-center gap-2 py-3 px-4 mt-4 border border-transparent rounded-xl shadow-md text-sm font-black text-white bg-[#0057cd] hover:bg-[#0a58ca] hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#0057cd] transition-all transform hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer"
        >
          {loading ? (
            <>
              <Loader2 size={18} className="animate-spin" />
              <span>{t("login.authenticating")}</span>
            </>
          ) : lockRemainingSec > 0 ? (
            <>
              <Lock size={18} />
              <span>{t("login.lockedButton", { time: formatLockoutCountdown(lockRemainingSec) })}</span>
            </>
          ) : (
            <>
              <span>{t("login.submit")}</span>
              <ArrowRight size={18} />
            </>
          )}
        </button>

        <div className="relative my-4">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-slate-200"></div>
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-2 bg-white text-slate-500">{t("login.orContinueWith")}</span>
          </div>
        </div>

        <a
          href="/api/auth/google"
          className="w-full flex justify-center items-center gap-3 py-3 px-4 bg-white border border-slate-200 rounded-xl shadow-sm text-sm font-bold text-slate-700 hover:bg-slate-50 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-200 transition-all transform hover:-translate-y-0.5 active:translate-y-0"
        >
          <img src="https://www.svgrepo.com/show/475656/google-color.svg" alt="Google" className="w-5 h-5" />
          {t("login.googleLogin")}
        </a>
      </form>

      <div className="mt-5 text-center text-sm font-medium border-t border-slate-200/60 pt-4 space-y-2">
        <div>
          <span className="text-slate-400">{t("login.noAccount")} </span>
          <Link to="/register" className="font-bold text-[#0057cd] hover:text-[#00419e] transition-colors hover:underline">
            {t("login.registerNow")}
          </Link>
        </div>

        {/* Nút chuyển sang chế độ developer khi đang ở chế độ bình thường (chỉ cho phép ở môi trường dev) */}
        {isDevAllowed && !isDevMode && (
          <div>
            <button
              type="button"
              onClick={() => handleToggleDevMode(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <Code2 size={13} className="text-slate-400" />
              <span>{t("login.devModeToggle")}</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
