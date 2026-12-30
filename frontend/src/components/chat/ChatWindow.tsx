import React, { useState, useEffect, useRef } from "react";
import {
  X,
  RotateCcw,
  Bot,
  ChevronDown,
  Check,
  Maximize2,
  Minimize2,
  History,
  Plus,
  Trash2,
  MessageSquare,
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Edit2,
  Database,
  HardDrive,
  QrCode,
  ShoppingBag,
  LogIn,
  ShieldCheck,
} from "lucide-react";
import { ChatMessage, MessageItem } from "./ChatMessage";
import { ChatInput } from "./ChatInput";
import { QuickReplies } from "./QuickReplies";
import { ChatDrugItem } from "./DrugCard";
import { prescriptionService } from "../../services/sales/prescription.service";
import { cartService } from "../../services/sales/cart.service";
import { isPrescriptionMedicine } from "../../utils/prescriptionUtils";
import { useChatPayOSCheckout } from "../../hooks/useChatPayOSCheckout";
import { notifyAuthLoginRequired, AUTH_TOKEN_CHANGED_EVENT } from "../../utils/authEvents";
import { DoveFigure } from "../mascot/DoveFigure";
import { AIConsultantTermsModal } from "./AIConsultantTermsModal";
import {
  STORAGE_KEY_AI_TERMS_ACCEPTED,
  STORAGE_KEY_AI_TERMS_TIMESTAMP,
  AI_TERMS_VERSION,
} from "../../constants/aiTerms";
import api from "../../services/core/api";
import { useTranslation } from "react-i18next";
import i18n from "../../i18n";
import { resolveIntlLocale } from "../../i18n/format";

interface ChatWindowProps {
  isOpen: boolean;
  onClose: () => void;
  onMinimize?: () => void;
  defaultFullscreen?: boolean;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: MessageItem[];
  messageCount?: number;
  messagesLoaded?: boolean;
  hasMoreMessages?: boolean;
  oldestMessageAt?: number;
  lastMessagePreview?: string;
}

const STORAGE_SESSIONS_KEY = "abc_pharmacy_chat_sessions_v1";
const STORAGE_ACTIVE_ID_KEY = "abc_pharmacy_chat_active_session_id";
const STORAGE_FULLSCREEN_KEY = "abc_pharmacy_chat_is_fullscreen";

const INITIAL_WELCOME_MESSAGE: MessageItem = {
  id: "welcome-1",
  sender: "bot",
  text: i18n.t("widget.welcomeText", { ns: "ai" }),
  timestamp: i18n.t("widget.welcomeTimestamp", { ns: "ai" }),
  disclaimer: i18n.t("widget.welcomeDisclaimer", { ns: "ai" }),
};

const createNewSession = (): ChatSession => {
  const now = Date.now();
  return {
    id: `session_${now}`,
    title: i18n.t("widget.defaultSessionTitle", { ns: "ai" }),
    createdAt: now,
    updatedAt: now,
    messages: [
      {
        id: `welcome_${now}`,
        sender: "bot",
        text: i18n.t("widget.welcomeText", { ns: "ai" }),
        timestamp: i18n.t("widget.welcomeTimestamp", { ns: "ai" }),
        disclaimer: i18n.t("widget.welcomeDisclaimer", { ns: "ai" }),
      },
    ],
  };
};

export const ChatWindow: React.FC<ChatWindowProps> = ({
  isOpen,
  onClose,
  onMinimize,
  defaultFullscreen = false,
}) => {
  const { t, i18n: i18nHook } = useTranslation("ai");
  const intlLocale = resolveIntlLocale(i18nHook.resolvedLanguage);
  // Fullscreen state with persistent storage
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    if (defaultFullscreen) return true;
    try {
      const saved = localStorage.getItem(STORAGE_FULLSCREEN_KEY);
      if (saved !== null) return saved === "true";
    } catch {
      // Fallback
    }
    return false;
  });

  // Sidebar toggle state in fullscreen mode
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  // Sessions history drawer state for widget mode
  const [showHistory, setShowHistory] = useState(false);

  // Inline rename session state
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  // Sessions collection state
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_SESSIONS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fallback
    }
    return [createNewSession()];
  });

  const [currentSessionId, setCurrentSessionId] = useState<string>(() => {
    try {
      const savedActive = localStorage.getItem(STORAGE_ACTIVE_ID_KEY);
      if (savedActive) return savedActive;
    } catch {
      // Fallback
    }
    return "";
  });

  // Current active session and its messages
  const activeSession = (sessions || []).find((s) => s.id === currentSessionId) || sessions[0];
  const messages = activeSession ? activeSession.messages : [INITIAL_WELCOME_MESSAGE];

  const [isLoading, setIsLoading] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false);
  const [sessionsPage, setSessionsPage] = useState(1);
  const [hasMoreSessions, setHasMoreSessions] = useState(false);
  const [isLoadingMoreSessions, setIsLoadingMoreSessions] = useState(false);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState(false);

  const sessionsRef = useRef<ChatSession[]>(sessions);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  // Modal Thông báo Nội quy Dược sĩ AI (Bắt buộc người dùng cuộn xuống cuối đọc và xác nhận khi mở chat)
  const [showTermsModal, setShowTermsModal] = useState<boolean>(false);
  const [hasAcceptedTerms, setHasAcceptedTerms] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(STORAGE_KEY_AI_TERMS_ACCEPTED) === "true";
    } catch {
      return false;
    }
  });
  const [termsAcceptedAt, setTermsAcceptedAt] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_AI_TERMS_TIMESTAMP);
    } catch {
      return null;
    }
  });

  // Mở modal nội quy nếu người dùng chưa xác nhận trong phiên hiện tại
  useEffect(() => {
    if (isOpen && !hasAcceptedTerms) {
      setShowTermsModal(true);
    }
  }, [isOpen, hasAcceptedTerms]);

  // Tùy chọn gửi kèm hồ sơ y tế cá nhân (dị ứng, bệnh nền) - mặc định TẮT (Opt-in để đảm bảo quyền riêng tư và cam kết ẩn danh 100%)
  const [autoAttachMedicalProfile, setAutoAttachMedicalProfile] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("abc_chat_auto_attach_medical_profile");
      if (saved !== null) return saved === "true";
    } catch {
      // Fallback
    }
    return false; // Mặc định tắt (opt-in)
  });

  useEffect(() => {
    try {
      localStorage.setItem("abc_chat_auto_attach_medical_profile", String(autoAttachMedicalProfile));
    } catch {
      // Fallback
    }
  }, [autoAttachMedicalProfile]);

  const [userProfile, setUserProfile] = useState<{
    age_group?: string;
    gender?: string;
    allergies?: string[];
    allergicMedicines?: string[];
    allergicIngredients?: string[];
    chronicConditions?: string[];
    bloodType?: string;
    medicalNotes?: string;
    fullName?: string;
    name?: string;
    phone?: string;
    address?: string;
    email?: string;
  }>({});
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const loadSessionMessages = async (sessionId: string, before?: number) => {
    const token = localStorage.getItem("token");
    if (!token || !sessionId) return;

    if (before !== undefined) {
      setIsLoadingOlderMessages(true);
    } else {
      setIsLoadingMessages(true);
    }

    try {
      const res = await prescriptionService.getChatSessionMessages(sessionId, before, 30);
      if (res?.success && Array.isArray(res.messages)) {
        const fetched: MessageItem[] =
          res.messages.length > 0
            ? res.messages
            : before === undefined
            ? [{ ...INITIAL_WELCOME_MESSAGE, id: `welcome_${sessionId}` }]
            : [];

        setSessions((prev) =>
          (prev || []).map((s) => {
            if (s.id !== sessionId) return s;
            if (before !== undefined) {
              const existingIds = new Set((s.messages || []).map((m) => m.id));
              const olderOnly = fetched.filter((m) => !existingIds.has(m.id));
              return {
                ...s,
                messages: [...olderOnly, ...(s.messages || [])],
                messagesLoaded: true,
                hasMoreMessages: Boolean(res.hasMore),
                oldestMessageAt: res.oldestCreatedAt ?? s.oldestMessageAt,
              };
            }
            return {
              ...s,
              messages: fetched,
              messagesLoaded: true,
              hasMoreMessages: Boolean(res.hasMore),
              oldestMessageAt: res.oldestCreatedAt ?? undefined,
            };
          })
        );
      }
    } finally {
      setIsLoadingMessages(false);
      setIsLoadingOlderMessages(false);
    }
  };

  const loadCloudSessions = async (page = 1, append = false) => {
    if (append) {
      setIsLoadingMoreSessions(true);
    }
    try {
      const cloudRes = await prescriptionService.getChatSessions(page, 20);
      const rawList: any[] =
        cloudRes?.success && Array.isArray(cloudRes.sessions) ? cloudRes.sessions : [];

      const mapped: ChatSession[] = rawList.map((cs) => ({
        id: cs.id,
        title: cs.title || t("widget.fallbackSessionTitle"),
        createdAt: cs.createdAt || Date.now(),
        updatedAt: cs.updatedAt || Date.now(),
        messages: [],
        messageCount: cs.messageCount ?? 0,
        messagesLoaded: false,
        hasMoreMessages: false,
        lastMessagePreview: cs.lastMessagePreview || "",
      }));

      setSessionsPage(page);
      setHasMoreSessions(Boolean(cloudRes?.hasMore));

      if (append) {
        setSessions((prev) => {
          const existingIds = new Set((prev || []).map((s) => s.id));
          const fresh = mapped.filter((s) => !existingIds.has(s.id));
          return [...(prev || []), ...fresh];
        });
      } else if (mapped.length > 0) {
        setSessions(mapped);
        const targetId = mapped.some((s) => s.id === currentSessionId)
          ? currentSessionId
          : mapped[0].id;
        setCurrentSessionId(targetId);
        localStorage.setItem(STORAGE_ACTIVE_ID_KEY, targetId);
        await loadSessionMessages(targetId);
      } else {
        const fresh = createNewSession();
        setSessions([fresh]);
        setCurrentSessionId(fresh.id);
        localStorage.setItem(STORAGE_ACTIVE_ID_KEY, fresh.id);
      }
    } finally {
      setIsLoadingMoreSessions(false);
    }
  };

  // Hàm tải dữ liệu người dùng và đồng bộ bù toàn bộ phiên chat của khách vãng lai lên Cloud khi đăng nhập
  const syncAndFetchUserData = async () => {
    const token = localStorage.getItem("token");
    const loggedIn = Boolean(token);
    setIsLoggedIn(loggedIn);

    if (!loggedIn) {
      // Khi người dùng đăng xuất: Xóa trắng hồ sơ và reset về phiên mới sạch sẽ chống rò rỉ dữ liệu y tế nhạy cảm
      setUserProfile({});
      return;
    }

    try {
      // 1. Tải hồ sơ người dùng và hồ sơ an toàn lâm sàng
      const [profileRes, clinicalRes] = await Promise.allSettled([
        api.get("/api/auth/profile"),
        api.get("/api/users/clinical-safety/me"),
      ]);

      const u = profileRes.status === "fulfilled" ? profileRes.value?.data : null;
      const c = clinicalRes.status === "fulfilled" && !clinicalRes.value?.data?.error ? clinicalRes.value?.data : null;

      if (u) {
        setUserProfile({
          fullName: u.fullName || u.name,
          name: u.fullName || u.name,
          phone: u.phone || u.phoneNumber,
          address: u.address,
          email: u.email,
          age_group: u.age ? (u.age < 18 ? "child" : u.age > 60 ? "elderly" : "adult") : undefined,
          gender: u.gender,
          allergies: c?.allergies || u.allergies || [],
          allergicMedicines: c?.allergicMedicines || u.allergicMedicines || [],
          allergicIngredients: c?.allergicIngredients || u.allergicIngredients || [],
          chronicConditions: c?.chronicConditions || u.chronicConditions || [],
          bloodType: c?.bloodType || u.bloodType || null,
          medicalNotes: c?.medicalNotes || u.medicalNotes || null,
        });
      }

      // 2. Đồng bộ các phiên guest trong localStorage (nếu có) lên Cloud, sau đó tải trang 1 từ Cloud
      try {
        let currentLocal: ChatSession[] = [];
        try {
          const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) currentLocal = parsed;
          }
        } catch {
          // Fallback
        }

        const sessionsToPreserve = currentLocal.filter(
          (s) => s.messages && s.messages.some((m) => m.sender === "user")
        );

        for (const localSess of sessionsToPreserve) {
          try {
            await prescriptionService.saveChatSession(localSess);
          } catch (err) {
            console.warn("Không thể đồng bộ session khách lên cloud:", err);
          }
        }

        if (sessionsToPreserve.length > 0) {
          localStorage.removeItem(STORAGE_SESSIONS_KEY);
        }

        await loadCloudSessions(1, false);
      } catch (cloudErr) {
        console.warn("Lỗi khi tải hoặc hợp nhất cloud sessions:", cloudErr);
      }
    } catch {
      // Fallback silently if offline or token expired
    }
  };

  // Khởi động và lắng nghe sự kiện đăng nhập / đăng xuất (AUTH_TOKEN_CHANGED_EVENT)
  useEffect(() => {
    syncAndFetchUserData();

    const handleAuthChange = () => {
      const token = localStorage.getItem("token");
      if (!token) {
        // Đăng xuất: Xóa sạch phiên chat nhạy cảm khỏi bộ nhớ để chống rò rỉ chéo giữa các tài khoản
        const fresh = [createNewSession()];
        setSessions(fresh);
        setCurrentSessionId(fresh[0].id);
        setIsLoggedIn(false);
        setUserProfile({});
        try {
          localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(fresh));
          localStorage.setItem(STORAGE_ACTIVE_ID_KEY, fresh[0].id);
        } catch {
          // Fallback
        }
      } else {
        syncAndFetchUserData();
      }
    };

    window.addEventListener(AUTH_TOKEN_CHANGED_EVENT, handleAuthChange);
    return () => {
      window.removeEventListener(AUTH_TOKEN_CHANGED_EVENT, handleAuthChange);
    };
  }, []);

  // Đảm bảo currentSessionId hợp lệ
  useEffect(() => {
    if (!currentSessionId && (sessions || []).length > 0) {
      setCurrentSessionId(sessions[0].id);
      localStorage.setItem(STORAGE_ACTIVE_ID_KEY, sessions[0].id);
    }
  }, [currentSessionId, sessions]);

  // Chỉ lưu localStorage cho Guest; user đã đăng nhập lưu hoàn toàn trên MongoDB + Cloudinary
  useEffect(() => {
    if (isLoggedIn) return;
    try {
      localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(sessions));
    } catch {
      // Nếu tràn Quota localStorage do ảnh base64, tự lược bỏ base64 ở các tin nhắn cũ để giữ toàn bộ text
      try {
        const stripped = (sessions || []).map((s) => ({
          ...s,
          messages: (s.messages || []).map((m) =>
            m.imageUrl?.startsWith("data:image") ? { ...m, imageUrl: undefined } : m
          ),
        }));
        localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(stripped));
      } catch {
        // Storage quota safety fallback
      }
    }
  }, [sessions, isLoggedIn]);

  // Scroll to bottom on new messages or loading state
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  const toggleFullscreen = () => {
    setIsFullscreen((prev) => {
      const next = !prev;
      localStorage.setItem(STORAGE_FULLSCREEN_KEY, String(next));
      return next;
    });
  };

  // Update messages in the current session
  const updateCurrentSessionMessages = (
    newMessages: MessageItem[],
    autoTitleQuery?: string,
    skipCloudSync = false
  ) => {
    const now = Date.now();
    const targetSession = (sessionsRef.current || []).find((s) => s.id === currentSessionId);
    let nextTitle = targetSession?.title || t("widget.defaultSessionTitle");
    if (
      (!nextTitle ||
        nextTitle === "Cuộc trò chuyện mới" ||
        nextTitle === "New conversation") &&
      autoTitleQuery &&
      autoTitleQuery.trim().length > 0
    ) {
      const clean = autoTitleQuery.trim();
      nextTitle = clean.length > 30 ? clean.substring(0, 30) + "..." : clean;
    }

    setSessions((prev) =>
      (prev || []).map((s) =>
        s.id === currentSessionId
          ? {
              ...s,
              title: nextTitle,
              updatedAt: now,
              messages: newMessages,
              messagesLoaded: true,
              messageCount: newMessages.length,
            }
          : s
      )
    );

    const token = localStorage.getItem("token");
    if (token && !skipCloudSync && targetSession) {
      prescriptionService
        .saveChatSession({
          ...targetSession,
          title: nextTitle,
          updatedAt: now,
          messages: newMessages,
        })
        .catch(() => {});
    }
  };

  // Add single drug to cart for both guests and authenticated users (Chặn cứng thuốc kê đơn Rx)
  const addToCartItem = async (drug: ChatDrugItem): Promise<boolean> => {
    if (!drug.medicine_id || !drug.in_stock || isPrescriptionMedicine(drug)) return false;
    try {
      const token = localStorage.getItem("token");
      if (!token) {
        // Guest cart in localStorage
        const guestCartStr = localStorage.getItem("guest_cart");
        const parsed = guestCartStr ? JSON.parse(guestCartStr) : [];
        const cart = Array.isArray(parsed) ? parsed : [];
        const existing = cart.find(
          (it: { id?: string; _id?: string; quantity: number }) =>
            it.id === drug.medicine_id || it._id === drug.medicine_id
        );
        if (existing) {
          if (existing.quantity < drug.stock) {
            existing.quantity += 1;
          }
        } else {
          cart.push({
            id: drug.medicine_id,
            _id: drug.medicine_id,
            name: drug.name,
            category: drug.category || "Dược phẩm",
            price: drug.price,
            quantity: 1,
            unit: drug.unit || "Hộp",
            stock: drug.stock,
            active_ingredient: drug.active_ingredient || "",
            image: drug.image || "",
            drug_classification: drug.drug_classification,
            is_supplement: drug.is_supplement,
          });
        }
        localStorage.setItem("guest_cart", JSON.stringify(cart));
      } else {
        await cartService.addToCart(drug.medicine_id, 1);
      }

      window.dispatchEvent(new Event("cartUpdated"));
      return true;
    } catch {
      return false;
    }
  };

  // Add drug to cart with toast notification
  const handleAddToCart = async (drug: ChatDrugItem): Promise<boolean> => {
    if (!drug.medicine_id) return false;
    try {
      const added = await addToCartItem(drug);
      if (added) {
        showToast(t("widget.toasts.addedOne", { name: drug.name }));
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  // Add all suggested drugs to cart
  const handleAddAllToCart = async (drugs: ChatDrugItem[]): Promise<void> => {
    try {
      let count = 0;
      for (const d of drugs) {
        if (d.in_stock && d.medicine_id && !isPrescriptionMedicine(d)) {
          const ok = await addToCartItem(d);
          if (ok) count++;
        }
      }
      if (count > 0) {
        showToast(t("widget.toasts.addedMany", { count }));
      }
    } catch {
      showToast(t("widget.toasts.addError"));
    }
  };

  // Custom hook managing cart state and PayOS integration
  const {
    cartCount,
    isProcessingOrder,
    isPaymentIntent,
    processPayOSOrder,
    buyNowDrug,
  } = useChatPayOSCheckout({
    customerInfo: userProfile,
    onSuccessMessage: (msg) => {
      updateCurrentSessionMessages([...messages, msg]);
    },
    onEmptyCart: () => {
      showToast(t("widget.toasts.emptyCart"));
    },
    onError: (errMsg) => {
      showToast(errMsg);
    },
    onLoginRequired: () => {
      notifyAuthLoginRequired();
    },
  });

  // Action button click handler (e.g. login prompt)
  const handleMessageAction = (action: string) => {
    if (action === "LOGIN") {
      notifyAuthLoginRequired();
    }
  };

  // Instant buy single drug via VietQR PayOS
  const handleBuyNowDrug = async (drug: ChatDrugItem) => {
    const userPromptMsg: MessageItem = {
      id: `user-buy-${Date.now()}`,
      sender: "user",
      text: t("widget.buyNowPrompt", { name: drug.name }),
      timestamp: new Date().toLocaleTimeString(intlLocale, {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };

    updateCurrentSessionMessages([...messages, userPromptMsg], userPromptMsg.text);
    await buyNowDrug(drug);
  };

  // Callback when PayOS confirms transaction completion
  const handlePaymentSuccess = (orderCode: number) => {
    const successMsg: MessageItem = {
      id: `bot-paid-${Date.now()}`,
      sender: "bot",
      text: t("widget.payosSuccessBotMsg", { orderCode }),
      timestamp: new Date().toLocaleTimeString(intlLocale, {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };
    updateCurrentSessionMessages([...messages, successMsg]);
    showToast(t("widget.toasts.payosSuccess"));
  };

  const handleSendMessage = async (text: string, imageBase64?: string) => {
    const trimmedText = text.trim();
    if ((!trimmedText && !imageBase64) || isLoading) return;

    // Nguyên tắc Fail-closed: Bắt buộc đã xác nhận nội quy mới được gửi tin nhắn
    if (!hasAcceptedTerms) {
      setShowTermsModal(true);
      showToast(t("widget.toasts.mustAcceptTerms"));
      return;
    }

    const userMsg: MessageItem = {
      id: `user-${Date.now()}`,
      sender: "user",
      text: trimmedText,
      imageUrl: imageBase64,
      timestamp: new Date().toLocaleTimeString(intlLocale, {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };

    const newMessages = [...messages, userMsg];
    updateCurrentSessionMessages(newMessages, trimmedText || "Gửi hình ảnh", true);

    // Check payment intent via PayOS inside chat prompt (chỉ kiểm tra nếu có text)
    if (trimmedText && isPaymentIntent(trimmedText)) {
      await processPayOSOrder();
      return;
    }

    setIsLoading(true);

    try {
      // Xây dựng history đầy đủ ngữ cảnh thuốc đã đề xuất (giữ tối đa 24 tin nhắn gần nhất ~ 12 lượt đối thoại để tránh tràn token)
      const historyPayload = newMessages
        .filter((m) => (m.text || m.visionSummary || (m.drugs && m.drugs.length > 0)) && !m.payment)
        .slice(-24)
        .map((m) => {
          let fullContent = m.text || "";

          if (m.sender === "user" && m.visionSummary) {
            fullContent += `\n[Nội dung ảnh khách gửi: ${m.visionSummary}]`;
          }

          // Nối thông tin các thẻ thuốc đã gợi ý vào nội dung lịch sử của assistant
          if (m.sender === "bot" && m.drugs && m.drugs.length > 0) {
            const drugDetails = m.drugs
              .map(
                (d) =>
                  `${d.name} (Hoạt chất: ${d.active_ingredient || "Rõ"}, Liều dùng: ${d.dosage || "Theo chỉ định"}, Cách dùng: ${d.usage || "Uống sau ăn"}, Giá: ${d.price}đ)`
              )
              .join("; ");
            fullContent += `\n[Thuốc Dược sĩ đã đề xuất ở lượt này: ${drugDetails}]`;
          }

          return {
            role: (m.sender === "user" ? "user" : "assistant") as "user" | "assistant",
            content: fullContent.trim(),
          };
        });

      const res = await prescriptionService.chatConsult({
        message: trimmedText || "Nhờ dược sĩ xem giúp hình ảnh này",
        history: historyPayload,
        image_base64: imageBase64,
        session_id: currentSessionId,
        age_group: userProfile.age_group,
        gender: userProfile.gender,
        allergies: autoAttachMedicalProfile ? userProfile.allergies : [],
        allergic_medicines: autoAttachMedicalProfile ? userProfile.allergicMedicines : [],
        allergic_ingredients: autoAttachMedicalProfile ? userProfile.allergicIngredients : [],
        chronic_conditions: autoAttachMedicalProfile ? userProfile.chronicConditions : [],
        blood_type: autoAttachMedicalProfile ? userProfile.bloodType : undefined,
        medical_notes: autoAttachMedicalProfile ? userProfile.medicalNotes : undefined,
      });

      if (res && res.success) {
        // Nếu AI xác nhận chốt đơn OTC / đơn cũ -> tự động tạo đơn và hiển thị mã QR PayOS
        if (
          res.checkout_action?.type === "CREATE_PAYOS_QR" &&
          Array.isArray(res.checkout_action.items) &&
          res.checkout_action.items.length > 0
        ) {
          await processPayOSOrder(
            res.checkout_action.items,
            res.message || res.reply
          );
          return;
        }

        // Nếu đã đăng nhập và backend trả về URL Cloudinary, thay thế base64 trong state để nhẹ RAM
        const syncedMessages = newMessages.map((m) =>
          m.id === userMsg.id
            ? {
                ...m,
                imageUrl: res.image_url || m.imageUrl,
                visionSummary: res.vision_summary || m.visionSummary,
              }
            : m
        );

        const botMsg: MessageItem = {
          id: `bot-${Date.now()}`,
          sender: "bot",
          text: res.message || res.reply || t("widget.defaultBotReply"),
          drugs: res.drugs || [],
          warnings: res.warnings || "",
          follow_up_question: res.follow_up_question || "",
          disclaimer: res.disclaimer || t("widget.defaultDisclaimer"),
          timestamp: new Date().toLocaleTimeString(intlLocale, {
            hour: "2-digit",
            minute: "2-digit",
          }),
        };
        // Backend đã tự lưu 2 tin vào MongoDB khi đã đăng nhập -> skipCloudSync = true
        updateCurrentSessionMessages([...syncedMessages, botMsg], undefined, isLoggedIn);
      } else {
        const errorMsg: MessageItem = {
          id: `bot-err-${Date.now()}`,
          sender: "bot",
          text: res?.message || res?.reply || t("widget.overloadReply"),
          timestamp: new Date().toLocaleTimeString(intlLocale, {
            hour: "2-digit",
            minute: "2-digit",
          }),
        };
        updateCurrentSessionMessages([...newMessages, errorMsg], undefined, true);
      }
    } catch (err: any) {
      const status = err?.response?.status;
      const serverMessage = err?.response?.data?.message;

      // Trường hợp server trả 403 (chưa ghi nhận chấp thuận nội quy AI trên máy chủ)
      if (status === 403) {
        try {
          sessionStorage.removeItem(STORAGE_KEY_AI_TERMS_ACCEPTED);
        } catch {
          // Bỏ qua lỗi truy cập sessionStorage trong chế độ ẩn danh
        }
        setHasAcceptedTerms(false);
        setShowTermsModal(true);
        showToast(t("widget.toasts.mustAcceptTerms"));
      }

      const fallbackMsg: MessageItem = {
        id: `bot-err-${Date.now()}`,
        sender: "bot",
        text:
          status === 403
            ? serverMessage || t("widget.toasts.mustAcceptTerms")
            : t("widget.connectErrorReply"),
        timestamp: new Date().toLocaleTimeString(intlLocale, {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
      // Không đồng bộ tin nhắn lỗi lên cloud session để tránh spam POST /chat/sessions
      updateCurrentSessionMessages([...newMessages, fallbackMsg], undefined, true);
    } finally {
      setIsLoading(false);
    }
  };

  // Start a new chat session
  const handleStartNewChat = () => {
    const newSess = createNewSession();
    setSessions((prev) => [newSess, ...(prev || [])]);
    setCurrentSessionId(newSess.id);
    localStorage.setItem(STORAGE_ACTIVE_ID_KEY, newSess.id);
    setShowHistory(false);
    showToast(t("widget.toasts.newChat"));

    const token = localStorage.getItem("token");
    if (token) {
      prescriptionService.saveChatSession(newSess).catch(() => {});
    }
  };

  const handleSelectSession = (sessionId: string) => {
    setCurrentSessionId(sessionId);
    localStorage.setItem(STORAGE_ACTIVE_ID_KEY, sessionId);
    setShowHistory(false);
    const target = (sessionsRef.current || []).find((s) => s.id === sessionId);
    if (isLoggedIn && target && !target.messagesLoaded) {
      loadSessionMessages(sessionId);
    }
  };

  const handleDeleteSession = (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = (sessions || []).filter((s) => s.id !== sessionId);
    if (updated.length === 0) {
      const fresh = createNewSession();
      setSessions([fresh]);
      setCurrentSessionId(fresh.id);
      localStorage.setItem(STORAGE_ACTIVE_ID_KEY, fresh.id);
    } else {
      setSessions(updated);
      if (currentSessionId === sessionId) {
        setCurrentSessionId(updated[0].id);
        localStorage.setItem(STORAGE_ACTIVE_ID_KEY, updated[0].id);
      }
    }
    showToast(t("widget.toasts.deletedChat"));

    const token = localStorage.getItem("token");
    if (token) {
      prescriptionService.deleteChatSession(sessionId).catch(() => {});
    }
  };

  const handleStartRename = (session: ChatSession, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingSessionId(session.id);
    setEditingTitle(session.title);
  };

  const handleSaveRename = (sessionId: string) => {
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      setEditingSessionId(null);
      return;
    }
    setSessions((prev) =>
      (prev || []).map((s) => (s.id === sessionId ? { ...s, title: trimmed } : s))
    );
    setEditingSessionId(null);
    showToast(t("widget.toasts.renamedChat"));

    const token = localStorage.getItem("token");
    if (token) {
      prescriptionService.renameChatSession(sessionId, trimmed).catch(() => {});
    }
  };

  const handleClearCurrentSession = () => {
    const resetMessages = [
      {
        ...INITIAL_WELCOME_MESSAGE,
        id: `welcome_${Date.now()}`,
        text: t("widget.welcomeText"),
        timestamp: t("widget.welcomeTimestamp"),
        disclaimer: t("widget.welcomeDisclaimer"),
      },
    ];
    updateCurrentSessionMessages(resetMessages, undefined, true);
    const token = localStorage.getItem("token");
    const target = (sessionsRef.current || []).find((s) => s.id === currentSessionId);
    if (token && target) {
      prescriptionService
        .saveChatSession({
          ...target,
          messages: resetMessages,
          replace_messages: true,
        })
        .catch(() => {});
    }
    showToast(t("widget.toasts.clearedChat"));
  };

  // Group chat sessions by date for organized sidebar listing
  const groupSessions = () => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yesterdayStart = todayStart - 86400000;
    const last7DaysStart = todayStart - 6 * 86400000;

    const today: ChatSession[] = [];
    const yesterday: ChatSession[] = [];
    const previous7Days: ChatSession[] = [];
    const older: ChatSession[] = [];

    (sessions || []).forEach((s) => {
      const time = s.updatedAt || s.createdAt;
      if (time >= todayStart) {
        today.push(s);
      } else if (time >= yesterdayStart) {
        yesterday.push(s);
      } else if (time >= last7DaysStart) {
        previous7Days.push(s);
      } else {
        older.push(s);
      }
    });

    return [
      { title: t("widget.groupToday"), items: today },
      { title: t("widget.groupYesterday"), items: yesterday },
      { title: t("widget.groupLast7Days"), items: previous7Days },
      { title: t("widget.groupOlder"), items: older },
    ].filter((group) => group.items.length > 0);
  };

  if (!isOpen) return null;

  // Render individual session item in sidebar or history drawer
  const renderSessionItem = (sess: ChatSession) => {
    const isActive = sess.id === currentSessionId;
    const isEditing = editingSessionId === sess.id;
    const formattedTime = new Date(sess.updatedAt || sess.createdAt).toLocaleTimeString(intlLocale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const userMessagesCount = sess.messagesLoaded === false
      ? Math.ceil((sess.messageCount || 0) / 2)
      : (sess.messages || []).filter((m) => m.sender === "user").length;

    return (
      <div
        key={sess.id}
        onClick={() => !isEditing && handleSelectSession(sess.id)}
        className={`group relative w-full p-2.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 text-left select-none ${
          isActive
            ? "bg-slate-50 border-slate-300 text-slate-900 shadow-2xs"
            : "bg-white border-slate-100 hover:border-slate-200 hover:bg-slate-50 text-slate-600"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div
            className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
              isActive ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-400 group-hover:text-slate-600"
            }`}
          >
            <MessageSquare size={13} />
          </div>

          <div className="min-w-0 flex-1">
            {isEditing ? (
              <div
                className="flex items-center gap-1"
                onClick={(e) => e.stopPropagation()}
              >
                <input id={`rename-input-${sess.id}`} aria-label={t("widget.renameInputAria")}
                  type="text"
                  value={editingTitle}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveRename(sess.id);
                    if (e.key === "Escape") setEditingSessionId(null);
                  }}
                  autoFocus
                  className="w-full text-xs font-medium px-2 py-0.5 rounded border border-blue-400 bg-white text-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleSaveRename(sess.id)}
                  aria-label={t("widget.saveRenameAria")}
                  className="p-1 rounded text-sky-600 hover:bg-sky-50 cursor-pointer"
                  title={t("widget.saveRenameTitle")}
                >
                  <Check size={13} />
                </button>
              </div>
            ) : (
              <>
                <h4
                  className={`text-xs truncate leading-tight ${
                    isActive ? "font-semibold text-slate-900" : "font-medium text-slate-700"
                  }`}
                  title={sess.title}
                >
                  {sess.title === "Cuộc trò chuyện mới" || sess.title === "New conversation"
                    ? t("widget.defaultSessionTitle")
                    : sess.title || t("widget.fallbackSessionTitle")}
                </h4>
                <div className="flex items-center gap-1 mt-0.5 text-[10px] text-slate-400">
                  <span>{formattedTime}</span>
                  <span>•</span>
                  <span>{t("widget.msgCount", { count: userMessagesCount })}</span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Action icons on hover */}
        {!isEditing && (
          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={(e) => handleStartRename(sess, e)}
              aria-label={t("widget.renameAria")}
              className="p-1 rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
              title={t("widget.renameTitle")}
            >
              <Edit2 size={12} />
            </button>
            <button
              type="button"
              onClick={(e) => handleDeleteSession(sess.id, e)}
              aria-label={t("widget.deleteAria")}
              className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
              title={t("widget.deleteTitle")}
            >
              <Trash2 size={12} />
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={`z-50 bg-white font-sans transition-all duration-300 ${
        isFullscreen
          ? "fixed inset-0 w-full h-full flex flex-row overflow-hidden shadow-none"
          : "fixed bottom-4 sm:bottom-6 right-2 sm:right-6 w-[calc(100vw-1rem)] sm:w-[420px] max-w-[430px] h-[600px] max-h-[85vh] rounded-2xl border border-slate-200/90 shadow-xl shadow-slate-900/5 flex flex-col overflow-hidden"
      }`}
    >
      {/* Toast Alert Feedback */}
      {toastMessage && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-50 bg-slate-900/95 text-white text-xs font-medium px-3.5 py-2 rounded-xl shadow-lg flex items-center gap-1.5 animate-in fade-in duration-200">
          <Check size={13} className="text-sky-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Fullscreen Sidebar Navigation */}
      {isFullscreen && isSidebarOpen && (
        <aside className="w-72 sm:w-80 shrink-0 bg-slate-50 border-r border-slate-200 flex flex-col h-full select-none">
          {/* Sidebar Header */}
          <div className="p-3.5 border-b border-slate-200/80 flex items-center justify-between bg-white">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-slate-50 border border-slate-200 flex items-center justify-center overflow-hidden pt-0.5 shadow-2xs">
                <DoveFigure size={28} kaal={true} decoratief={true} />
              </div>
              <div className="flex flex-col">
                <span className="font-semibold text-xs text-slate-900">
                  ABC Pharmacy
                </span>
                <span className="text-[11px] text-slate-400">
                  {t("widget.brandSubtitle")}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsSidebarOpen(false)}
              aria-label={t("widget.collapseHistoryAria")}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title={t("widget.collapseTitle")}
            >
              <PanelLeftClose size={17} />
            </button>
          </div>

          {/* New Chat Action Button */}
          <div className="p-3">
            <button
              type="button"
              onClick={handleStartNewChat}
              aria-label={t("widget.newChatAria")}
              className="w-full py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-2xs transition-all active:scale-98 cursor-pointer"
            >
              <Plus size={14} />
              <span>{t("widget.newChatBtn")}</span>
            </button>
          </div>

          {/* Grouped Sessions List */}
          <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-3">
            {(groupSessions() || []).map((grp) => (
              <div key={grp.title} className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider px-1 block">
                  {grp.title}
                </span>
                <div className="space-y-1">
                  {(grp.items || []).map((sess) => renderSessionItem(sess))}
                </div>
              </div>
            ))}
            {isLoggedIn && hasMoreSessions && (
              <button
                type="button"
                onClick={() => loadCloudSessions(sessionsPage + 1, true)}
                disabled={isLoadingMoreSessions}
                className="w-full py-2 text-xs font-medium text-blue-600 hover:text-blue-700 hover:bg-blue-50/70 rounded-xl border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isLoadingMoreSessions ? t("widget.loading") : t("widget.loadMoreSessions")}
              </button>
            )}
          </div>

          {/* Sidebar Footer with Sync Status */}
          <div className="p-3 border-t border-slate-200 bg-white flex items-center justify-between text-xs text-slate-400">
            <div className="flex items-center gap-1.5">
              {isLoggedIn ? (
                <>
                  <Database size={13} className="text-sky-500 shrink-0" />
                  <span className="text-[11px] text-slate-600 truncate">
                    {t("widget.cloudSynced")}
                  </span>
                </>
              ) : (
                <>
                  <HardDrive size={13} className="text-amber-500 shrink-0" />
                  <span className="text-[11px] text-slate-400 truncate">
                    {t("widget.browserSaved")}
                  </span>
                </>
              )}
            </div>
            <span className="text-[10px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
              {t("widget.sessionCount", { count: (sessions || []).length })}
            </span>
          </div>
        </aside>
      )}

      {/* Main Chat Canvas Area */}
      <main className="flex-1 flex flex-col h-full bg-white overflow-hidden relative">
        {/* Minimalist Medical Navbar Header */}
        <header className="flex items-center justify-between shrink-0 select-none px-3.5 py-2.5 bg-white/95 backdrop-blur-md border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            {/* Toggle Sidebar Button (Fullscreen only) */}
            {isFullscreen && !isSidebarOpen && (
              <button
                type="button"
                onClick={() => setIsSidebarOpen(true)}
                aria-label={t("widget.openHistoryListAria")}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                title={t("widget.openHistoryTitle")}
              >
                <PanelLeftOpen size={17} />
              </button>
            )}

            {/* Mascot Avatar Figure */}
            <div className="relative w-8 h-8 rounded-full bg-slate-50 border border-slate-200/80 flex items-center justify-center overflow-hidden pt-0.5 shadow-2xs shrink-0">
              <DoveFigure size={28} kaal={true} decoratief={true} />
              <span className="absolute bottom-0 right-0 w-2 h-2 rounded-full bg-sky-500 border border-white"></span>
            </div>

            {/* Title & Online Status */}
            <div className="flex flex-col">
              <span className="font-semibold text-slate-800 text-xs sm:text-[13px] leading-tight">
                {isFullscreen
                  ? activeSession?.title === "Cuộc trò chuyện mới" || activeSession?.title === "New conversation"
                    ? t("widget.defaultSessionTitle")
                    : activeSession?.title || t("widget.assistantHeaderTitle")
                  : t("widget.assistantHeaderTitle")}
              </span>
              <span className="text-[10px] flex items-center gap-1 text-slate-400 font-normal">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-500"></span>
                {t("widget.onlineStatus")}
              </span>
            </div>
          </div>

          {/* Header Action Tools */}
          <div className="flex items-center gap-0.5">
            {/* History Drawer toggle (Widget mode) */}
            {!isFullscreen && (
              <button
                type="button"
                onClick={() => setShowHistory((prev) => !prev)}
                aria-label={t("widget.openHistoryAria")}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  showHistory
                    ? "bg-slate-100 text-slate-900"
                    : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                }`}
                title={t("widget.historyTitle")}
              >
                <History size={14} />
              </button>
            )}

            {/* View AI Terms & Regulations button */}
            <button
              type="button"
              onClick={() => setShowTermsModal(true)}
              aria-label={t("widget.termsBtnAria")}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
              title={t("widget.termsBtnTitle")}
            >
              <ShieldCheck size={15} />
            </button>

            {/* Clear current session messages */}
            <button
              type="button"
              onClick={handleClearCurrentSession}
              aria-label={t("widget.clearChatAria")}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title={t("widget.clearChatTitle")}
            >
              <RotateCcw size={14} />
            </button>

            {/* Fullscreen Expand / Minimize toggle */}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? t("widget.shrinkAria") : t("widget.expandAria")}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title={isFullscreen ? t("widget.shrinkTitle") : t("widget.expandTitle")}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>

            {/* Minimize widget down */}
            {onMinimize && !isFullscreen && (
              <button
                type="button"
                onClick={onMinimize}
                aria-label={t("widget.minimizeAria")}
                className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
                title={t("widget.shrinkTitle")}
              >
                <ChevronDown size={16} />
              </button>
            )}

            {/* Close chat window */}
            <button
              type="button"
              onClick={onClose}
              aria-label={t("widget.closeBtnAria")}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
              title={t("widget.closeBtnTitle")}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Banner Thông Báo Bắt Buộc Nội Quy Sử Dụng AI Assistant */}
        <div className="bg-gradient-to-r from-blue-50/95 via-sky-50/95 to-indigo-50/95 border-b border-blue-100 px-3 sm:px-3.5 py-1.5 flex items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="w-4 h-4 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center shrink-0">
              <ShieldCheck size={11} />
            </div>
            <span className="text-[11px] text-slate-700 truncate">
              <strong className="text-blue-900 font-semibold">{t("widget.safetyLabel")}</strong> {t("widget.safetySummary")}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowTermsModal(true)}
            className="text-[11px] font-bold text-blue-700 hover:text-blue-900 underline shrink-0 cursor-pointer ml-1"
          >
            {t("widget.viewTerms")}
          </button>
        </div>

        {/* Widget Mode History Drawer */}
        {!isFullscreen && showHistory ? (
          <div className="absolute inset-0 z-30 bg-white flex flex-col animate-in fade-in duration-150">
            {/* History Drawer Header */}
            <div className="px-3.5 py-2.5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-1.5 text-slate-700">
                <button
                  type="button"
                  onClick={() => setShowHistory(false)}
                  aria-label={t("widget.backToChatAria")}
                  className="p-1 rounded-md hover:bg-slate-200/70 text-slate-500 transition-colors cursor-pointer"
                  title={t("widget.backTitle")}
                >
                  <ArrowLeft size={15} />
                </button>
                <span className="font-semibold text-xs text-slate-700">
                  {t("widget.historyCount", { count: (sessions || []).length })}
                </span>
              </div>

              <button
                type="button"
                onClick={handleStartNewChat}
                aria-label={t("widget.newChatAria")}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <Plus size={13} />
                <span>{t("widget.newShort")}</span>
              </button>
            </div>

            {/* Sessions List in Drawer */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
              {(sessions || []).map((sess) => renderSessionItem(sess))}
              {isLoggedIn && hasMoreSessions && (
                <button
                  type="button"
                  onClick={() => loadCloudSessions(sessionsPage + 1, true)}
                  disabled={isLoadingMoreSessions}
                  className="w-full py-2 text-xs font-medium text-blue-600 hover:text-blue-700 hover:bg-blue-50/70 rounded-xl border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isLoadingMoreSessions ? t("widget.loading") : t("widget.loadMoreSessions")}
                </button>
              )}
            </div>

            {/* Sync status footer */}
            <div className="p-2.5 border-t border-slate-100 bg-slate-50 flex items-center gap-1.5 text-[10px] text-slate-400">
              {isLoggedIn ? (
                <>
                  <Database size={12} className="text-sky-500" />
                  <span>{t("widget.cloudSynced")}</span>
                </>
              ) : (
                <>
                  <HardDrive size={12} className="text-amber-500" />
                  <span>{t("widget.browserSavedFull")}</span>
                </>
              )}
            </div>
          </div>
        ) : null}

        {/* Chat Messages Viewport */}
        <div className="flex-1 overflow-y-auto px-3.5 py-3 flex flex-col bg-slate-50/40">
          <div
            className={`w-full ${
              isFullscreen ? "max-w-3xl mx-auto py-2" : "max-w-full"
            }`}
          >
            {isLoggedIn && activeSession?.hasMoreMessages && (
              <div className="flex justify-center mb-3">
                <button
                  type="button"
                  onClick={() =>
                    loadSessionMessages(activeSession.id, activeSession.oldestMessageAt)
                  }
                  disabled={isLoadingOlderMessages}
                  className="px-3 py-1.5 text-xs font-medium text-blue-600 bg-white hover:bg-blue-50 border border-slate-200 rounded-full shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isLoadingOlderMessages ? t("widget.loading") : t("widget.loadOlderMessages")}
                </button>
              </div>
            )}

            {isLoadingMessages ? (
              <div className="py-8 text-center text-xs text-slate-400">
                {t("widget.loadingMessages")}
              </div>
            ) : (
              (messages || []).map((msg) => {
                // Tự động đổi ngôn ngữ tin nhắn chào mừng hệ thống mà không ghi đè dữ liệu lịch sử đã lưu
                const displayMsg = msg.id.startsWith("welcome")
                  ? {
                      ...msg,
                      text: t("widget.welcomeText"),
                      timestamp: t("widget.welcomeTimestamp"),
                      disclaimer: t("widget.welcomeDisclaimer"),
                    }
                  : msg;
                return (
                  <ChatMessage
                    key={msg.id}
                    message={displayMsg}
                    onAddToCart={handleAddToCart}
                    onAddAllToCart={handleAddAllToCart}
                    onQuickReplySelect={(text) => handleSendMessage(text)}
                    onBuyNow={handleBuyNowDrug}
                    onPaymentSuccess={handlePaymentSuccess}
                    onActionClick={handleMessageAction}
                  />
                );
              })
            )}

            {/* Quick Replies prompt (rendered on single initial welcome message) */}
            {messages.length === 1 && (
              <div className="my-2.5 animate-in fade-in duration-200">
                <QuickReplies
                  onSelect={(opt) => handleSendMessage(opt)}
                  disabled={isLoading}
                />
              </div>
            )}

            {/* Loading Indicator */}
            {isLoading && (
              <div className="flex items-start gap-2 my-2 animate-in fade-in duration-150">
                <div className="w-7 h-7 rounded-full bg-slate-50 border border-slate-200 text-slate-600 flex items-center justify-center shrink-0 mt-0.5">
                  <Bot size={15} />
                </div>
                <div className="bg-white border border-slate-200/80 rounded-2xl rounded-tl-xs px-3.5 py-2.5 shadow-2xs flex items-center gap-2">
                  <div className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-bounce [animation-delay:-0.3s]"></span>
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-bounce [animation-delay:-0.15s]"></span>
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-bounce"></span>
                  </div>
                  <span className="text-xs text-slate-400 font-normal ml-0.5">
                    {t("widget.analyzing")}
                  </span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Minimalist Cart Status Banner & VietQR Checkout Button */}
        {cartCount > 0 && (
          <div className="w-full bg-slate-50/90 border-t border-slate-100 px-3.5 py-2 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5 text-slate-600 text-xs">
              <ShoppingBag size={13} className="text-blue-600" />
              <span>
                {t("widget.cartLabel")} <strong className="font-mono tabular-nums text-slate-900">{t("widget.cartItems", { count: cartCount })}</strong>
              </span>
            </div>
            {isLoggedIn ? (
              <button
                type="button"
                onClick={() => processPayOSOrder()}
                disabled={isLoading || isProcessingOrder}
                aria-label={t("widget.payosBtnAria")}
                className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <QrCode size={12} />
                <span>{isProcessingOrder ? t("widget.payosCreating") : t("widget.payosBtn")}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => notifyAuthLoginRequired()}
                aria-label={t("widget.loginToPayAria")}
                className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
              >
                <LogIn size={12} />
                <span>{t("widget.loginToPayBtn")}</span>
              </button>
            )}
          </div>
        )}

        {/* Chat Input Container */}
        <div
          className={`w-full shrink-0 ${
            isFullscreen
              ? "bg-white border-t border-slate-100 p-3 sm:p-4"
              : "bg-white border-t border-slate-100 p-2.5"
          }`}
        >
          <div className={isFullscreen ? "max-w-3xl mx-auto w-full space-y-2" : "w-full space-y-1.5"}>
            {/* Tùy chọn tự động gửi kèm hồ sơ y tế cá nhân */}
            <div className="flex items-center justify-between text-[11px] px-1 text-slate-500">
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none group">
                <input
                  type="checkbox"
                  checked={autoAttachMedicalProfile}
                  onChange={(e) => setAutoAttachMedicalProfile(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 focus:ring-offset-0 cursor-pointer accent-emerald-600 transition"
                />
                <span className={`font-semibold transition-colors ${autoAttachMedicalProfile ? "text-emerald-700" : "text-slate-500 group-hover:text-slate-700"}`}>
                  {t("widget.attachProfileLabel")}
                </span>
              </label>

              {autoAttachMedicalProfile && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60 font-bold shrink-0 hidden sm:inline-flex items-center gap-1">
                  <ShieldCheck size={11} className="text-emerald-600" />
                  {((userProfile.allergies?.length || 0) + (userProfile.allergicMedicines?.length || 0) + (userProfile.chronicConditions?.length || 0)) > 0
                    ? t("widget.attachProfileCounts", {
                        allergies: (userProfile.allergies?.length || 0) + (userProfile.allergicMedicines?.length || 0),
                        conditions: userProfile.chronicConditions?.length || 0,
                      })
                    : t("widget.attachProfileSafe")}
                </span>
              )}
            </div>

            <ChatInput onSend={handleSendMessage} disabled={isLoading} />
          </div>
        </div>
      </main>

      {/* Modal Thông Báo Bắt Buộc Đọc Nội Quy Khi Mở Chat AI Assistant */}
      <AIConsultantTermsModal
        isOpen={showTermsModal}
        onConfirm={async (auditData) => {
          // Bắt buộc gọi API xác nhận lên server thành công mới mở cửa sổ chat
          await prescriptionService.acceptAITerms(auditData);
          setHasAcceptedTerms(true);
          setTermsAcceptedAt(auditData.acceptedAt);
          setShowTermsModal(false);
          showToast(t("widget.toasts.termsConfirmed"));
        }}
        onDecline={() => {
          setShowTermsModal(false);
          // Nguyên tắc Fail-closed: Đóng cửa sổ chat nếu từ chối hoặc đóng modal khi chưa xác nhận
          if (!hasAcceptedTerms) {
            onClose();
          }
        }}
      />
    </div>
  );
};

export default ChatWindow;
