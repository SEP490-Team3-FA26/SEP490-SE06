import api from '../core/api';
import { notifyAuthTokenChanged } from '../../utils/authEvents';
import { API_ENDPOINTS } from '../../constants/apiEndpoints';

const PENDING_EMAIL_KEY = "pendingVerificationEmail";
const SESSION_COOKIE_KEY = "abc_session_active";

// Enforce browser-session lifecycle:
// If the browser was completely closed and reopened, session cookies are discarded by the browser.
// We detect this and automatically purge stale localStorage authentication.
function enforceBrowserSession(): void {
  try {
    const hasToken = !!localStorage.getItem("token");
    if (hasToken) {
      const hasCookie = document.cookie.split(";").some((item) => item.trim().startsWith(`${SESSION_COOKIE_KEY}=`));
      if (!hasCookie) {
        // Browser was closed and restarted -> clear session
        localStorage.removeItem("token");
        localStorage.removeItem("userRole");
        localStorage.removeItem("user");
        localStorage.removeItem("branchId");
        localStorage.removeItem("branchName");
      }
    }
  } catch (err) {
    console.warn("Session check error:", err);
  }
}

// Run check on script initialization
enforceBrowserSession();

export const authService = {
  getPendingEmail(): string {
    return localStorage.getItem(PENDING_EMAIL_KEY) || "";
  },

  setPendingEmail(email: string): void {
    localStorage.setItem(PENDING_EMAIL_KEY, email);
  },

  clearPendingEmail(): void {
    localStorage.removeItem(PENDING_EMAIL_KEY);
  },

  getCurrentUser(): any {
    try {
      enforceBrowserSession();
      const userStr = localStorage.getItem("user");
      return userStr ? JSON.parse(userStr) : null;
    } catch {
      return null;
    }
  },

  setSession(token: string, user: any): void {
    // Set a session cookie without expires/max-age (browser deletes it when closed)
    document.cookie = `${SESSION_COOKIE_KEY}=1; path=/; SameSite=Lax`;

    localStorage.setItem("token", token);
    localStorage.setItem("userRole", user?.role || "user");
    localStorage.setItem("user", JSON.stringify(user || {}));
    if (user?.branchId) {
      localStorage.setItem("branchId", user.branchId);
    }
    if (user?.branchName) {
      localStorage.setItem("branchName", user.branchName);
    }
    notifyAuthTokenChanged();
  },

  clearSession(): void {
    // Expire the session cookie immediately
    document.cookie = `${SESSION_COOKIE_KEY}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`;

    localStorage.removeItem("token");
    localStorage.removeItem("userRole");
    localStorage.removeItem("user");
    localStorage.removeItem("branchId");
    localStorage.removeItem("branchName");
    notifyAuthTokenChanged();
  },

  async login(identifier: string, password: string, phone?: string) {
    try {
      const payload: any = { password };
      if (phone) {
        payload.phone = phone.trim();
      }
      if (identifier) {
        const trimmed = identifier.trim();
        // Check if identifier is formatted as a phone number
        if (/^0\d{9,10}$/.test(trimmed) || /^\+?\d{9,15}$/.test(trimmed)) {
          payload.phone = trimmed;
        } else {
          payload.email = trimmed;
        }
      }
      const response = await api.post(API_ENDPOINTS.AUTH.LOGIN, payload);
      const data = response.data;
      if (data?.access_token && data?.user) {
        this.setSession(data.access_token, data.user);
      }
      return data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Đăng nhập thất bại. Vui lòng kiểm tra lại email/số điện thoại hoặc mật khẩu.';
      const wrappedError: any = new Error(msg);
      // Gắn mã HTTP (ví dụ 401, 429) để màn hình Login nhận diện chính xác trạng thái tạm khóa tài khoản
      wrappedError.status = err.response?.status;
      wrappedError.code = err.code;
      wrappedError.response = err.response;
      throw wrappedError;
    }
  },

  async register(
    fullName: string,
    email: string,
    password: string,
    phone?: string,
    agreePrivacy: boolean = true,
    privacyPolicyVersion: string = 'v1.0',
  ) {
    try {
      const response = await api.post(API_ENDPOINTS.AUTH.REGISTER, {
        fullName,
        email,
        password,
        phone,
        role: 'user',
        agreePrivacy,
        privacyPolicyVersion,
        privacyAgreedAt: new Date().toISOString(),
      });
      const data = response.data;
      if (data?.access_token && data?.user) {
        this.setSession(data.access_token, data.user);
      }
      return data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Đăng ký thất bại. Vui lòng thử lại.';
      const wrappedError: any = new Error(msg);
      wrappedError.status = err.response?.status;
      wrappedError.code = err.code;
      wrappedError.response = err.response;
      throw wrappedError;
    }
  },

  async logout() {
    try {
      await api.post(API_ENDPOINTS.AUTH.LOGOUT);
    } catch (err) {
      console.warn('Lỗi khi gọi API logout:', err);
    } finally {
      this.clearSession();
    }
  },

  async getProfile() {
    try {
      const response = await api.get(API_ENDPOINTS.AUTH.PROFILE);
      if (response.data) {
        localStorage.setItem("user", JSON.stringify(response.data));
      }
      return response.data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Không thể lấy thông tin người dùng';
      throw new Error(msg);
    }
  },

  async verifyEmail(email: string, token: string) {
    try {
      const response = await api.post(API_ENDPOINTS.AUTH.VERIFY_EMAIL, { email, token });
      this.clearPendingEmail();
      return response.data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Xác thực tài khoản thất bại';
      const wrappedError: any = new Error(msg);
      wrappedError.status = err.response?.status;
      wrappedError.code = err.code;
      wrappedError.response = err.response;
      throw wrappedError;
    }
  },

  async resendVerification(email: string) {
    try {
      const response = await api.post(API_ENDPOINTS.AUTH.RESEND_VERIFICATION, { email });
      return response.data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Không thể gửi lại mã OTP';
      const wrappedError: any = new Error(msg);
      wrappedError.status = err.response?.status;
      wrappedError.code = err.code;
      wrappedError.response = err.response;
      throw wrappedError;
    }
  },

  async forgotPassword(email: string) {
    try {
      const response = await api.post(API_ENDPOINTS.AUTH.FORGOT_PASSWORD, { email });
      return response.data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Không thể gửi yêu cầu đặt lại mật khẩu';
      const wrappedError: any = new Error(msg);
      wrappedError.status = err.response?.status;
      wrappedError.code = err.code;
      wrappedError.response = err.response;
      throw wrappedError;
    }
  },

  async resetPassword(email: string, token: string, newPassword: string) {
    try {
      const response = await api.post(API_ENDPOINTS.AUTH.RESET_PASSWORD, { email, token, newPassword });
      return response.data;
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Đặt lại mật khẩu thất bại';
      const wrappedError: any = new Error(msg);
      wrappedError.status = err.response?.status;
      wrappedError.code = err.code;
      wrappedError.response = err.response;
      throw wrappedError;
    }
  },

  async changePassword(oldPassword: string, newPassword: string) {
    const response = await api.post(API_ENDPOINTS.AUTH.CHANGE_PASSWORD, { oldPassword, newPassword });
    return response.data;
  }
};
