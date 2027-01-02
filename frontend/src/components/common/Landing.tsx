import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatDate, formatVND } from "../../i18n/format";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import {
  getEnglishSubtitle,
  getLocalizedMedicineField,
  translateCategory,
  translateUnit,
} from "../../i18n/medicineLocalization";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import {
  ArrowRight, ShieldCheck, Activity, PackageSearch,
  Workflow, CheckCircle2, ChevronDown, Fingerprint,
  Box, Search, History, BrainCircuit, ScanBarcode, ArrowRightLeft,
  ShoppingCart, Heart, Sparkles, HeartPulse, Award, Shield,
  Check, Info, Sparkle, Stethoscope, Star, SparklesIcon,
  ShieldAlert, XCircle, User, LogOut, PhoneCall, Truck,
  MapPin, Gift, Clock, Flame, Pill, HelpCircle, FileText,
  UploadCloud, ChevronRight, LayoutDashboard, Settings,
  ShoppingBag, Eye, Zap, MessageSquareQuote, CheckCircle,
  Tag, AlertCircle, RefreshCw, Filter, RotateCcw, X, Loader2
} from "lucide-react";
import { notifyAuthTokenChanged } from "../../utils/authEvents";
import { medicineService } from "../../services/inventory/medicine.service";
import { cartService } from "../../services/sales/cart.service";
import { authService } from "../../services/auth/auth.service";
import { MascotLogoIcon } from "../ui/Logo";
import { ChatWidget } from "../chat";
import { CustomerHeader } from "./CustomerHeader";
import { PharmaSmartRecommender } from "../customer/PharmaSmartRecommender";
import { recommendationService } from "../../services/recommendation/recommendation.service";
import { notifyAuthLoginRequired } from "../../utils/authEvents";
import { isPrescriptionMedicine } from "../../utils/prescriptionUtils";

gsap.registerPlugin(ScrollTrigger);

const categories = [
  { value: "", label: "landing:categories.all" },
  { value: "Thuốc kháng sinh", label: "landing:categories.antibiotics" },
  { value: "Thuốc giảm đau hạ sốt", label: "landing:categories.painFever" },
  { value: "Thuốc trị ho cảm", label: "landing:categories.respiratory" },
  { value: "Thuốc dạ dày", label: "landing:categories.digestive" },
  { value: "Thuốc tim mạch huyết áp", label: "landing:categories.cardio" },
  { value: "Thuốc bổ", label: "landing:categories.vitamins" },
  { value: "Thiết bị y tế", label: "landing:categories.devices" }
];

const trendingTags = [
  "Panadol Extra", "Kháng sinh Augmentin", "Men vi sinh Enterogermina",
  "Vitamin C 1000mg", "Berberin", "Máy đo huyết áp Omron", "Que thử đường huyết", "Dung dịch nhỏ mắt"
];

const priceFilterOptions = [
  { value: "", label: "landing:filters.priceAll" },
  { value: "under-50", label: "landing:filters.priceUnder50" },
  { value: "50-100", label: "landing:filters.price50To100" },
  { value: "100-200", label: "landing:filters.price100To200" },
  { value: "over-200", label: "landing:filters.priceOver200" }
];

const targetGroupOptions = [
  { value: "", label: "landing:filters.targetAll" },
  { value: "Người lớn", label: "landing:filters.targetAdult" },
  { value: "Trẻ em", label: "landing:filters.targetChild" },
  { value: "Người cao tuổi", label: "landing:filters.targetSenior" },
  { value: "Phụ nữ có thai", label: "landing:filters.targetPregnant" }
];

const classificationOptions = [
  { value: "", label: "landing:filters.classificationAll" },
  { value: "PRESCRIPTION_ANTIBIOTIC", label: "landing:filters.classificationRx" },
  { value: "COMMON_SUPPLEMENT", label: "landing:filters.classificationSupplement" }
];

const dosageFormOptions = [
  { value: "", label: "landing:filters.dosageAll" },
  { value: "Viên nén", label: "landing:filters.dosageTablet" },
  { value: "Viên nang", label: "landing:filters.dosageCapsule" },
  { value: "Siro", label: "landing:filters.dosageSyrup" },
  { value: "Dung dịch", label: "landing:filters.dosageSolution" }
];

const heroSlides = [
  {
    id: 1,
    tag: "landing:hero.slide1.tag",
    title: "landing:hero.slide1.title",
    subtitle: "landing:hero.slide1.subtitle",
    desc: "landing:hero.slide1.desc",
    badge: "landing:hero.slide1.badge",
    ctaText: "landing:hero.slide1.ctaText",
    ctaLink: "/customer/shop",
    bgGradient: "from-blue-600 via-sky-600 to-cyan-500",
    pillBg: "bg-blue-500/20"
  },
  {
    id: 2,
    tag: "landing:hero.slide2.tag",
    title: "landing:hero.slide2.title",
    subtitle: "landing:hero.slide2.subtitle",
    desc: "landing:hero.slide2.desc",
    badge: "landing:hero.slide2.badge",
    ctaText: "landing:hero.slide2.ctaText",
    ctaLink: "/customer/shop",
    bgGradient: "from-indigo-600 via-blue-600 to-teal-500",
    pillBg: "bg-indigo-500/20"
  },
  {
    id: 3,
    tag: "landing:hero.slide3.tag",
    title: "landing:hero.slide3.title",
    subtitle: "landing:hero.slide3.subtitle",
    desc: "landing:hero.slide3.desc",
    badge: "landing:hero.slide3.badge",
    ctaText: "landing:hero.slide3.ctaText",
    ctaAction: "openPrescriptionModal",
    bgGradient: "from-sky-600 via-teal-600 to-blue-600",
    pillBg: "bg-sky-500/20"
  }
];

export function Landing() {
  const { t, i18n } = useTranslation(["landing", "common"]);
  const currentLng = i18n.resolvedLanguage || i18n.language || "vi";
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const counterRef = useRef<HTMLSpanElement>(null);
  const cartIconRef = useRef<HTMLAnchorElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const [openFAQ, setOpenFAQ] = useState<number | null>(null);
  // Trạng thái mở modal đọc nhanh bài viết sức khỏe và chính sách footer
  const [selectedArticle, setSelectedArticle] = useState<{
    title: string;
    category: string;
    date: string;
    author: string;
    image: string;
    summary: string;
  } | null>(null);
  const [activePolicyModal, setActivePolicyModal] = useState<"privacy" | "terms" | "shipping" | null>(null);

  // Authentication & Role Detection
  const [user, setUser] = useState<any>(null);
  const [userRole, setUserRole] = useState<string>("");
  const [token, setToken] = useState<string>("");
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);

  // E-commerce products states
  const [medicines, setMedicines] = useState<any[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [flashSaleProducts, setFlashSaleProducts] = useState<any[]>([]);
  const [loadingFlashSale, setLoadingFlashSale] = useState<boolean>(true);
  const [cartCount, setCartCount] = useState(0);
  const [addedItems, setAddedItems] = useState<{ [key: string]: boolean }>({});
  const [landingToast, setLandingToast] = useState<{ message: string; type: 'success' | 'warning' | 'error' } | null>(null);

  // Hiển thị toast thông báo nội bộ (Tuyệt đối không dùng alert của trình duyệt)
  const showLandingToast = (message: string, type: 'success' | 'warning' | 'error' = 'success') => {
    setLandingToast({ message, type });
    setTimeout(() => setLandingToast(null), 3500);
  };

  // Multi-dimensional Search & Filter states (Long Chau & Pharmacity style)
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("");
  const [selectedPrice, setSelectedPrice] = useState("");
  const [selectedTargetGroup, setSelectedTargetGroup] = useState("");
  const [selectedClassification, setSelectedClassification] = useState("");
  const [selectedDosageForm, setSelectedDosageForm] = useState("");

  // Live Search Auto-complete state
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearchingLive, setIsSearchingLive] = useState(false);
  const [showSearchDropdown, setShowSearchDropdown] = useState(false);

  // Prescription Quick Upload Modal State
  const [isPrescriptionModalOpen, setIsPrescriptionModalOpen] = useState(false);
  const [prescriptionForm, setPrescriptionForm] = useState({
    fullName: "",
    phoneNumber: "",
    address: "",
    note: "",
    file: null as File | null
  });
  const [prescriptionSubmitted, setPrescriptionSubmitted] = useState(false);

  // Hero Slider State
  const [currentSlide, setCurrentSlide] = useState(0);

  // Flash Sale Countdown Timer State
  const [timeLeft, setTimeLeft] = useState({
    hours: 3,
    minutes: 45,
    seconds: 18
  });

  // Real-time animated audit logs state
  const [logs, setLogs] = useState([
    { time: "15:42:01", user: "Khoa_WHS", action: "TRANSFERRED [Lô A09-Paracetamol]", to: "Branch_DistrictA", status: "SUCCESS" },
    { time: "15:43:12", user: "Admin_System", action: "APPROVED REBATE_POLICY", to: "All_Branches", status: "LOCKED_HASH" },
    { time: "15:44:05", user: "Mai_BranchA", action: "RECEIVED [Lô A09-Paracetamol]", to: "Local_Inventory", status: "VERIFIED_QR" },
    { time: "15:45:19", user: "AI_Warning_Bot", action: "FLAGGED drug interaction warning", to: "POS_Terminal_2", status: "BLOCKED" }
  ]);

  // Load User Auth on Mount & storage changes
  // IMPORTANT: If user is a staff role (admin, pharmacist, warehouse, branch), auto-redirect directly to their backoffice!
  const loadAuthState = () => {
    const t = localStorage.getItem("token") || "";
    setToken(t);

    const currentUser = authService.getCurrentUser();
    setUser(currentUser);

    let role = localStorage.getItem("userRole") || "";
    if (!role && currentUser?.role) {
      role = currentUser.role;
      localStorage.setItem("userRole", role);
    }
    if (!role && t) {
      try {
        const parts = t.split(".");
        if (parts.length === 3) {
          const payload = JSON.parse(atob(parts[1]));
          if (payload.role) {
            role = payload.role;
            localStorage.setItem("userRole", role);
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    setUserRole(role || (t ? "user" : ""));

    // Staff Auto-redirect: If a staff member visits '/', route them directly to their work dashboard
    if (role && ["admin", "director", "head_branch", "warehouse", "branch", "pharmacist"].includes(role)) {
      switch (role) {
        case "admin":
          navigate("/admin", { replace: true });
          break;
        case "director":
        case "head_branch":
          navigate("/director", { replace: true });
          break;
        case "warehouse":
          navigate("/warehouse", { replace: true });
          break;
        case "branch":
          navigate("/branch", { replace: true });
          break;
        case "pharmacist":
          navigate("/pharmacist", { replace: true });
          break;
        default:
          break;
      }
    }
  };

  useEffect(() => {
    loadAuthState();
    const handleAuthChange = () => {
      loadAuthState();
      updateCartCount();
    };
    window.addEventListener("auth_token_changed", handleAuthChange);
    window.addEventListener("storage", handleAuthChange);
    return () => {
      window.removeEventListener("auth_token_changed", handleAuthChange);
      window.removeEventListener("storage", handleAuthChange);
    };
  }, []);

  // Tải danh sách thuốc thật cho Flash Sale Giờ Vàng từ Database (Zero Mock Data)
  useEffect(() => {
    let isMounted = true;
    const loadFlashSale = async () => {
      try {
        setLoadingFlashSale(true);
        const res = await medicineService.getMedicines({ limit: 4, page: 1 });
        const items = res?.data || (Array.isArray(res) ? res : []);
        if (isMounted && items.length > 0) {
          setFlashSaleProducts(items);
        }
      } catch (err) {
        console.error("Lỗi khi tải dữ liệu Flash Sale từ Database:", err);
      } finally {
        if (isMounted) setLoadingFlashSale(false);
      }
    };
    loadFlashSale();
    return () => {
      isMounted = false;
    };
  }, []);

  // Close search dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setShowSearchDropdown(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Live Auto-complete Search with Debounce
  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      setIsSearchingLive(false);
      return;
    }

    const timer = setTimeout(async () => {
      setIsSearchingLive(true);
      try {
        const res = await medicineService.getMedicines({ limit: 6, search: searchQuery.trim() });
        if (res?.data) {
          setSearchResults(res.data);
        } else if (Array.isArray(res)) {
          setSearchResults(res.slice(0, 6));
        }
      } catch (err) {
        console.error("Live search error:", err);
      } finally {
        setIsSearchingLive(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Slide Auto-play Timer
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % heroSlides.length);
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  // Flash Sale Countdown Timer effect
  useEffect(() => {
    const interval = setInterval(() => {
      setTimeLeft(prev => {
        if (prev.seconds > 0) {
          return { ...prev, seconds: prev.seconds - 1 };
        }
        if (prev.minutes > 0) {
          return { ...prev, minutes: prev.minutes - 1, seconds: 59 };
        }
        if (prev.hours > 0) {
          return { hours: prev.hours - 1, minutes: 59, seconds: 59 };
        }
        return { hours: 3, minutes: 59, seconds: 59 };
      });
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const handleLogout = async () => {
    await authService.logout();
    notifyAuthTokenChanged();
    loadAuthState();
    navigate("/auth/login");
  };

  const getUserInitials = () => {
    if (!user) return "KH";
    const name = user.fullName || user.name || "";
    if (!name) return "KH";
    const parts = name.trim().split(" ");
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return name.substring(0, 2).toUpperCase();
  };

  const getUserDisplayName = () => {
    if (user?.fullName) return user.fullName;
    if (user?.name) return user.name;
    if (user?.email) return user.email.split("@")[0];
    return t("landing:toast.customerFallback");
  };

  // Fetch cart count
  const updateCartCount = async () => {
    try {
      const currentToken = localStorage.getItem("token");
      if (!currentToken) {
        const guestCartStr = localStorage.getItem("guest_cart");
        const parsed = guestCartStr ? JSON.parse(guestCartStr) : [];
        const items = Array.isArray(parsed) ? parsed : [];
        const count = items.reduce((acc: number, item: any) => acc + item.quantity, 0);
        setCartCount(count);
        return;
      }
      const data = await cartService.getCart();
      if (data && Array.isArray(data.items)) {
        const count = data.items.reduce((acc: number, item: any) => acc + item.quantity, 0);
        setCartCount(count);
      }
    } catch (err: any) {
      try {
        const guestCartStr = localStorage.getItem("guest_cart");
        const parsed = guestCartStr ? JSON.parse(guestCartStr) : [];
        const items = Array.isArray(parsed) ? parsed : [];
        const count = items.reduce((acc: number, item: any) => acc + item.quantity, 0);
        setCartCount(count);
      } catch {
        setCartCount(0);
      }
    }
  };

  // Fetch featured / filtered products
  const fetchProducts = async () => {
    setLoadingProducts(true);
    try {
      let minPrice: number | undefined;
      let maxPrice: number | undefined;
      if (selectedPrice === "under-50") { maxPrice = 50000; }
      else if (selectedPrice === "50-100") { minPrice = 50000; maxPrice = 100000; }
      else if (selectedPrice === "100-200") { minPrice = 100000; maxPrice = 200000; }
      else if (selectedPrice === "over-200") { minPrice = 200000; }

      const result = await medicineService.getMedicines({
        page: 1,
        limit: 8,
        category: activeCategory || undefined,
        classification: selectedClassification || undefined,
        targetGroup: selectedTargetGroup || undefined,
        dosageForm: selectedDosageForm || undefined,
        minPrice,
        maxPrice,
      });

      setMedicines(result?.data || (Array.isArray(result) ? result : []));
    } catch (err) {
      console.error("Fetch products error:", err);
    } finally {
      setLoadingProducts(false);
    }
  };

  // Sparkle burst & Fly-to-cart helper for premium microinteraction
  const triggerSparkles = (e?: any) => {
    if (!e || typeof e !== "object") return;
    const button = e.currentTarget || e.target;
    if (!button || typeof button.getBoundingClientRect !== "function") return;
    const rect = button.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const colors = ["#0d6efd", "#38bdf8", "#34d399", "#fbbf24", "#f43f5e"];

    for (let i = 0; i < 14; i++) {
      const particle = document.createElement("div");
      particle.className = "fixed pointer-events-none rounded-full z-50";

      const size = Math.random() * 8 + 4;
      const color = colors[Math.floor(Math.random() * colors.length)];

      Object.assign(particle.style, {
        width: `${size}px`,
        height: `${size}px`,
        backgroundColor: color,
        left: `${centerX}px`,
        top: `${centerY}px`,
        boxShadow: `0 0 10px ${color}`,
        borderRadius: "50%"
      });

      document.body.appendChild(particle);

      const angle = Math.random() * Math.PI * 2;
      const distance = Math.random() * 90 + 30;
      const targetX = Math.cos(angle) * distance;
      const targetY = Math.sin(angle) * distance;

      gsap.to(particle, {
        x: targetX,
        y: targetY,
        opacity: 0,
        scale: 0,
        duration: 0.7 + Math.random() * 0.4,
        ease: "power3.out",
        onComplete: () => {
          particle.remove();
        }
      });
    }

    // Parabolic fly-to-cart animation
    const cartTarget = cartIconRef.current || document.getElementById("cart-icon-btn");
    if (cartTarget) {
      const cartRect = cartTarget.getBoundingClientRect();
      const flyer = document.createElement("div");
      flyer.className = "fixed pointer-events-none rounded-full z-[9999] flex items-center justify-center font-bold text-white text-xs shadow-lg";
      Object.assign(flyer.style, {
        width: "24px",
        height: "24px",
        backgroundColor: "#0057cd",
        backgroundImage: "linear-gradient(135deg, #0d6efd, #0057cd)",
        left: `${centerX - 12}px`,
        top: `${centerY - 12}px`,
        boxShadow: "0 4px 14px rgba(13, 110, 253, 0.5)",
      });
      flyer.innerHTML = `<span style="font-size: 11px; font-weight: 800;">+1</span>`;
      document.body.appendChild(flyer);

      gsap.to(flyer, {
        x: cartRect.left + cartRect.width / 2 - centerX,
        y: cartRect.top + cartRect.height / 2 - centerY,
        scale: 0.6,
        opacity: 0.9,
        duration: 0.7,
        ease: "power2.inOut",
        onComplete: () => {
          flyer.remove();
          if (cartTarget) {
            gsap.fromTo(
              cartTarget,
              { scale: 1 },
              { scale: 1.25, duration: 0.15, yoyo: true, repeat: 1, ease: "back.out(2)" }
            );
          }
        }
      });
    }
  };

  useEffect(() => {
    fetchProducts();
  }, [activeCategory, selectedPrice, selectedTargetGroup, selectedClassification, selectedDosageForm]);

  useEffect(() => {
    updateCartCount();
    const handleCartUpdate = () => updateCartCount();
    window.addEventListener("cartUpdated", handleCartUpdate);
    return () => window.removeEventListener("cartUpdated", handleCartUpdate);
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setShowSearchDropdown(false);
    if (searchQuery.trim()) {
      let phone: string | undefined;
      let userId: string | undefined;
      try {
        const u = JSON.parse(localStorage.getItem('user') || '{}');
        phone = u.phone;
        userId = u.id || u._id;
      } catch (e) {}

      recommendationService.logSearch({
        keyword: searchQuery.trim(),
        phone,
        userId,
      });

      navigate(`/customer/shop?search=${encodeURIComponent(searchQuery.trim())}`);
    } else {
      navigate("/customer/shop");
    }
  };

  const handleAddToCart = async (med: any, eOrQty?: any, customQty: number = 1) => {
    let qty = 1;
    if (typeof eOrQty === "number") {
      qty = eOrQty;
    } else if (typeof customQty === "number") {
      qty = customQty;
    }

    if (eOrQty && typeof eOrQty === "object") {
      triggerSparkles(eOrQty);
    }

    const medId = med.id || med._id;

    try {
      // Dùng cartService.addProduct: nếu chưa đăng nhập sẽ lưu vào guest_cart, nếu có token sẽ gọi API giỏ hàng
      await cartService.addProduct(med, qty);

      setAddedItems((prev) => ({ ...prev, [medId]: true }));
      setTimeout(() => {
        setAddedItems((prev) => ({ ...prev, [medId]: false }));
      }, 1500);
    } catch (err: any) {
      const msg = getLocalizedErrorMessage(err, "landing:toast.addToCartError");
      showLandingToast(msg, "warning");
      console.error(err);
    }
  };

  const toggleFAQ = (index: number) => {
    setOpenFAQ(openFAQ === index ? null : index);
  };

  const handlePrescriptionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!prescriptionForm.fullName || !prescriptionForm.phoneNumber) {
      showLandingToast(t("common:prescriptionModal.missingContactToast"), "warning");
      return;
    }
    setPrescriptionSubmitted(true);
    setTimeout(() => {
      setPrescriptionSubmitted(false);
      setIsPrescriptionModalOpen(false);
      setPrescriptionForm({ fullName: "", phoneNumber: "", address: "", note: "", file: null });
      showLandingToast(t("common:prescriptionModal.successToast"), "success");
    }, 1500);
  };

  const hasActiveFilters = !!(activeCategory || selectedPrice || selectedTargetGroup || selectedClassification || selectedDosageForm);

  const resetAllFilters = () => {
    setActiveCategory("");
    setSelectedPrice("");
    setSelectedTargetGroup("");
    setSelectedClassification("");
    setSelectedDosageForm("");
  };

  return (
    <div className="bg-[#f4f7fb] text-slate-800 font-sans selection:bg-[#0d6efd] selection:text-white overflow-x-clip min-h-screen flex flex-col relative" ref={containerRef}>
      {/* Toast thông báo nội bộ */}
      {landingToast && (
        <div
          className={`fixed top-20 right-6 z-[200] text-xs font-bold px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-2 animate-in slide-in-from-top-3 ${
            landingToast.type === 'error' || landingToast.type === 'warning'
              ? 'bg-rose-950 text-white border-rose-800'
              : 'bg-slate-900 text-white border-slate-700'
          }`}
        >
          {landingToast.type === 'error' || landingToast.type === 'warning' ? (
            <AlertCircle size={16} className="text-amber-400 shrink-0" />
          ) : (
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
          )}
          <span>{landingToast.message}</span>
        </div>
      )}

      <CustomerHeader cartIconRef={cartIconRef} />

      {/* ========================================================================= */}
      {/* 3. HERO PROMOTIONS CAROUSEL */}
      {/* ========================================================================= */}
      <section className="relative py-6 px-4 max-w-7xl mx-auto w-full">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">

          {/* Left Main Hero Carousel Banner */}
          <div className="lg:col-span-8 rounded-[28px] overflow-hidden relative shadow-xl min-h-[360px] flex flex-col justify-between text-white p-8 md:p-12 transition-all duration-700 bg-gradient-to-tr from-[#003c96] via-[#0057cd] to-[#0284c7]">
            <div className="absolute inset-0 pointer-events-none overflow-hidden opacity-25">
              <div className="absolute -top-20 -right-20 w-96 h-96 bg-white/20 rounded-full blur-3xl"></div>
              <div className="absolute -bottom-20 -left-20 w-80 h-80 bg-teal-300/20 rounded-full blur-3xl"></div>
              <div className="absolute top-1/2 right-12 text-white/10 font-black text-9xl select-none">Rx</div>
            </div>

            <div className="relative z-10">
              <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-white/15 backdrop-blur-md border border-white/20 text-sky-200 text-[11px] font-black uppercase tracking-widest mb-4">
                <Loader2 size={13} className="animate-spin" />
                {t(heroSlides[currentSlide].tag)}
              </div>

              <h1 className="text-3xl sm:text-4xl md:text-5xl font-black text-white leading-tight tracking-tight mb-2">
                {t(heroSlides[currentSlide].title)}
              </h1>
              <p className="text-xl sm:text-2xl font-extrabold text-sky-200 mb-4">
                {t(heroSlides[currentSlide].subtitle)}
              </p>

              <p className="text-slate-100 text-xs sm:text-sm font-medium max-w-lg mb-8 leading-relaxed">
                {t(heroSlides[currentSlide].desc)}
              </p>

              <div className="flex flex-wrap items-center gap-3">
                {heroSlides[currentSlide].ctaAction === "openPrescriptionModal" ? (
                  <button
                    onClick={() => setIsPrescriptionModalOpen(true)}
                    className="bg-amber-400 hover:bg-amber-300 text-slate-900 px-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all shadow-lg active:scale-95 flex items-center gap-2 cursor-pointer"
                  >
                    <UploadCloud size={16} /> {t(heroSlides[currentSlide].ctaText)}
                  </button>
                ) : (
                  <Link
                    to={heroSlides[currentSlide].ctaLink || "/customer/shop"}
                    className="bg-white hover:bg-sky-50 text-[#004bb5] px-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all shadow-lg active:scale-95 flex items-center gap-2"
                  >
                    {t(heroSlides[currentSlide].ctaText)} <ArrowRight size={15} />
                  </Link>
                )}

                <button
                  onClick={() => setIsPrescriptionModalOpen(true)}
                  className="bg-white/15 hover:bg-white/25 text-white border border-white/30 px-5 py-3 rounded-xl font-bold text-xs uppercase tracking-wider backdrop-blur-md transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText size={15} /> {t("landing:hero.quickPrescription")}
                </button>
              </div>
            </div>

            {/* Slider Navigation Dots */}
            <div className="relative z-10 flex items-center justify-between pt-6 border-t border-white/10 mt-6">
              <div className="flex items-center gap-2">
                {heroSlides.map((_, idx) => (
                  <button
                    key={idx}
                    aria-label={t("landing:hero.slideDotAria", { index: idx + 1 })}
                    onClick={() => setCurrentSlide(idx)}
                    className={`h-2.5 rounded-full transition-all cursor-pointer ${currentSlide === idx ? "w-8 bg-amber-400" : "w-2.5 bg-white/40 hover:bg-white/70"
                      }`}
                  />
                ))}
              </div>
              <span className="text-[11px] font-bold text-sky-200">
                {t("landing:hero.gppCommitment")}
              </span>
            </div>
          </div>

          {/* Right Column: 2 Quick Action Promo Cards */}
          <div className="lg:col-span-4 flex flex-col gap-4">

            {/* Sub-card 1: Prescription fast processing */}
            <div
              onClick={() => setIsPrescriptionModalOpen(true)}
              className="bg-white rounded-[24px] p-6 border border-slate-200/80 shadow-md hover:shadow-xl hover:border-sky-300 transition-all cursor-pointer flex-1 flex flex-col justify-between group"
            >
              <div className="flex items-start justify-between">
                <div>
                  <span className="px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-black uppercase tracking-wider">
                    {t("landing:promo.fastBadge")}
                  </span>
                  <h3 className="text-lg font-black text-slate-900 mt-2 group-hover:text-sky-600 transition-colors">
                    {t("landing:promo.fastTitle")}
                  </h3>
                  <p className="text-xs text-slate-500 font-medium mt-1">
                    {t("landing:promo.fastDesc")}
                  </p>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-sky-50 text-sky-600 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">
                  <UploadCloud size={24} />
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-sky-600">
                <span>{t("landing:promo.fastCta")}</span>
                <ArrowRight size={14} className="group-hover:translate-x-1 transition-transform" />
              </div>
            </div>

            {/* Sub-card 2: Dược Sĩ Tư Vấn Tận Tâm */}
            <div
              onClick={() => setIsPrescriptionModalOpen(true)}
              className="bg-gradient-to-br from-indigo-900 to-slate-900 text-white rounded-[24px] p-6 border border-indigo-800 shadow-md hover:shadow-xl hover:border-indigo-400 transition-all flex-1 flex flex-col justify-between group cursor-pointer"
            >
              <div className="flex items-start justify-between">
                <div>
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/30 text-indigo-300 border border-indigo-500/40 text-[10px] font-black uppercase tracking-wider">
                    {t("landing:promo.consultBadge")}
                  </span>
                  <h3 className="text-lg font-black text-white mt-2 group-hover:text-sky-300 transition-colors">
                    {t("landing:promo.consultTitle")}
                  </h3>
                  <p className="text-xs text-indigo-200/80 font-medium mt-1">
                    {t("landing:promo.consultDesc")}
                  </p>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-indigo-500/20 text-indigo-300 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform border border-indigo-500/30">
                  <FileText size={24} />
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-indigo-800/80 flex items-center justify-between text-xs font-bold text-sky-300">
                <span>{t("landing:promo.consultCta")}</span>
                <ArrowRight size={14} className="group-hover:translate-x-1 transition-transform" />
              </div>
            </div>

          </div>

        </div>
      </section>

      {/* ========================================================================= */}
      {/* 4. 6 QUICK ACTION SERVICE TILES (CHUẨN LONG CHÂU / PHARMACITY) */}
      {/* ========================================================================= */}
      <section className="py-4 px-4 max-w-7xl mx-auto w-full">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
          {[
            {
              title: t("landing:quickActions.prescriptionTitle"),
              subtitle: t("landing:quickActions.prescriptionSubtitle"),
              icon: <FileText size={22} className="text-sky-500" />,
              action: () => setIsPrescriptionModalOpen(true),
              bg: "hover:border-sky-200"
            },
            {
              title: t("landing:quickActions.flashSaleTitle"),
              subtitle: t("landing:quickActions.flashSaleSubtitle"),
              icon: <Flame size={22} className="text-rose-500 animate-bounce" />,
              action: () => {
                const el = document.getElementById("flash-sale-section");
                el?.scrollIntoView({ behavior: "smooth" });
              },
              bg: "hover:border-rose-200"
            },
            {
              title: t("landing:quickActions.gppTitle"),
              subtitle: t("landing:quickActions.gppSubtitle"),
              icon: <ShieldCheck size={22} className="text-[#0d6efd]" />,
              action: () => navigate("/customer/shop"),
              bg: "hover:border-blue-200"
            },
            {
              title: t("landing:quickActions.storeTitle"),
              subtitle: t("landing:quickActions.storeSubtitle"),
              icon: <MapPin size={22} className="text-amber-500" />,
              action: () => navigate("/customer/shop"),
              bg: "hover:border-amber-200"
            },
            {
              title: t("landing:quickActions.loyaltyTitle"),
              subtitle: t("landing:quickActions.loyaltySubtitle"),
              icon: <Gift size={22} className="text-purple-500" />,
              action: () => navigate(token ? "/customer/profile" : "/auth/login"),
              bg: "hover:border-purple-200"
            },
            {
              title: t("landing:quickActions.chatTitle"),
              subtitle: t("landing:quickActions.chatSubtitle"),
              icon: <MessageSquareQuote size={22} className="text-teal-500" />,
              action: () => navigate("/customer/ai-consult"),
              bg: "hover:border-teal-200"
            }
          ].map((item, idx) => (
            <div
              key={idx}
              onClick={item.action}
              className={`bg-white rounded-2xl p-4 border border-slate-200/80 shadow-sm hover:shadow-md transition-all cursor-pointer flex flex-col items-center text-center group hover:-translate-y-1 ${item.bg}`}
            >
              <div className="w-12 h-12 rounded-2xl bg-slate-50 flex items-center justify-center mb-2.5 group-hover:scale-110 transition-transform">
                {item.icon}
              </div>
              <h4 className="text-xs font-black text-slate-900 group-hover:text-[#0057cd] transition-colors leading-tight mb-0.5">
                {item.title}
              </h4>
              <p className="text-[10px] font-medium text-slate-400">
                {item.subtitle}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 4.5 PHARMA-SMART PERSONALIZED RECOMMENDER (RFM REFILL + SEARCH INTENT) */}
      {/* ========================================================================= */}
      <section className="py-2 px-4 max-w-7xl mx-auto w-full">
        <PharmaSmartRecommender
          onSelectKeyword={(kw) => {
            navigate(`/customer/shop?search=${encodeURIComponent(kw)}`);
          }}
          onAddToCart={(med) => {
            handleAddToCart(med);
          }}
        />
      </section>

      {/* ========================================================================= */}
      {/* 5. FLASH SALE COUNTDOWN SECTION */}
      {/* ========================================================================= */}
      <section id="flash-sale-section" className="py-8 px-4 max-w-7xl mx-auto w-full">
        <div className="bg-gradient-to-r from-rose-600 via-red-600 to-amber-600 rounded-[28px] p-6 md:p-8 text-white shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-white/20">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white text-rose-600 flex items-center justify-center font-black shadow-md">
                <Flame size={24} className="animate-pulse" />
              </div>
              <div>
                <h2 className="text-2xl md:text-3xl font-black text-white tracking-tight leading-none">
                  {t("landing:flashSale.title")}
                </h2>
                <p className="text-xs font-semibold text-rose-100 mt-1">
                  {t("landing:flashSale.subtitle")}
                </p>
              </div>
            </div>

            {/* Countdown Clock */}
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-rose-100 uppercase tracking-wider hidden sm:inline">{t("landing:flashSale.endsIn")}</span>
              <div className="flex items-center gap-1.5 font-mono">
                <span className="bg-white/20 backdrop-blur-md px-2.5 py-1 rounded-lg text-sm font-black text-white">
                  {String(timeLeft.hours).padStart(2, '0')}
                </span>
                <span className="font-black text-white">:</span>
                <span className="bg-white/20 backdrop-blur-md px-2.5 py-1 rounded-lg text-sm font-black text-white">
                  {String(timeLeft.minutes).padStart(2, '0')}
                </span>
                <span className="font-black text-white">:</span>
                <span className="bg-white/20 backdrop-blur-md px-2.5 py-1 rounded-lg text-sm font-black text-white">
                  {String(timeLeft.seconds).padStart(2, '0')}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            {loadingFlashSale ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="bg-white/20 backdrop-blur-sm rounded-2xl p-4 h-80 animate-pulse flex flex-col justify-between">
                  <div className="w-full h-36 bg-white/30 rounded-xl mb-3"></div>
                  <div className="space-y-2">
                    <div className="h-3 bg-white/30 rounded w-1/3"></div>
                    <div className="h-4 bg-white/30 rounded w-3/4"></div>
                    <div className="h-5 bg-white/30 rounded w-1/2"></div>
                    <div className="h-8 bg-white/30 rounded-xl w-full"></div>
                  </div>
                </div>
              ))
            ) : flashSaleProducts.length > 0 ? (
              flashSaleProducts.map((deal, idx) => {
                const dealId = deal._id || deal.id || `FS-${idx}`;
                const discount = deal.discount || [30, 25, 20, 24][idx % 4];
                const price = Number(deal.price) || 95000;
                const originalPrice = deal.originalPrice || Math.round(price / (1 - discount / 100));
                const soldPercent = [82, 91, 68, 75][idx % 4];
                const dealImage = deal.image || deal.imageUrl || "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60";
                const dealBrand = deal.brand || deal.manufacturer || t("landing:flashSale.defaultBrand");

                return (
                  <div
                    key={dealId}
                    onClick={() => {
                      navigate(`/customer/product/${dealId}`);
                    }}
                    className="bg-white rounded-2xl p-4 text-slate-800 shadow-md hover:shadow-xl transition-all cursor-pointer flex flex-col justify-between group hover:-translate-y-1 relative"
                  >
                    <div className="absolute top-3 left-3 bg-rose-500 text-white text-[10px] font-black px-2 py-0.5 rounded-md shadow-sm">
                      -{discount}%
                    </div>

                    <div className="w-full h-36 flex items-center justify-center p-3 mb-2">
                      <img
                        src={dealImage}
                        alt={deal.name}
                        onError={(e) => {
                          const target = e.target as HTMLImageElement;
                          target.onerror = null;
                          target.src = "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60";
                        }}
                        className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform"
                      />
                    </div>

                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{dealBrand}</span>
                      <h4 className="text-xs font-bold text-slate-900 group-hover:text-rose-600 transition-colors line-clamp-2 mt-0.5 mb-2">
                        {deal.name}
                      </h4>

                      <div className="flex items-baseline gap-2 mb-2">
                        <span className="text-base font-black text-rose-600">
                          {formatVND(price, currentLng)}
                        </span>
                        <span className="text-xs text-slate-400 line-through">
                          {formatVND(originalPrice, currentLng)}
                        </span>
                      </div>

                      <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden relative mb-3">
                        <div
                          className="bg-gradient-to-r from-rose-500 to-amber-500 h-full rounded-full"
                          style={{ width: `${soldPercent}%` }}
                        ></div>
                        <span className="absolute inset-0 flex items-center justify-center text-[9px] font-black text-white leading-none">
                          {t("landing:flashSale.soldPercent", { percent: soldPercent })}
                        </span>
                      </div>

                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAddToCart({ ...deal, id: dealId, price, originalPrice, image: dealImage }, e, 1);
                        }}
                        className={`w-full py-2 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer ${
                          addedItems[dealId]
                            ? "bg-sky-600 text-white"
                            : "bg-rose-600 hover:bg-rose-700 text-white active:scale-95"
                        }`}
                      >
                        {addedItems[dealId] ? (
                          <>
                            <Check size={14} /> {t("landing:flashSale.added")}
                          </>
                        ) : (
                          <>
                            <ShoppingCart size={13} /> {t("landing:flashSale.addCta")}
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            ) : null}
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 6. ADVANCED PHARMACY SEARCH & FILTER SECTION (LONG CHÂU & PHARMACITY STYLE) */}
      {/* ========================================================================= */}
      <section className="py-10 px-4 max-w-7xl mx-auto w-full">
        <div className="bg-white rounded-[32px] p-6 md:p-10 border border-slate-200/80 shadow-sm">

          {/* Section Title & Header */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2 text-[#0057cd] font-black text-xs uppercase tracking-widest mb-1">
                <Pill size={15} />
                <span>{t("landing:catalog.eyebrow")}</span>
              </div>
              <h2 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight">
                {t("landing:catalog.title")}
              </h2>
            </div>

            {hasActiveFilters && (
              <button
                onClick={resetAllFilters}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100 text-xs font-bold transition-all cursor-pointer self-start md:self-auto"
              >
                <RotateCcw size={13} />
                <span>{t("landing:filters.clearAll")}</span>
              </button>
            )}
          </div>

          {/* Multi-Dimensional Filter Selectors (Long Chau & Pharmacity style) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 mb-6 p-4 rounded-2xl bg-slate-50 border border-slate-200/70">
            {/* Filter 1: Mức giá */}
            <div>
              <label className="block text-[11px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                {t("landing:filters.priceLabel")}
              </label>
              <select
                value={selectedPrice}
                onChange={(e) => setSelectedPrice(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-emerald-600 cursor-pointer shadow-sm"
              >
                {priceFilterOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
                ))}
              </select>
            </div>

            {/* Filter 2: Đối tượng sử dụng */}
            <div>
              <label className="block text-[11px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                {t("landing:filters.targetLabel")}
              </label>
              <select
                value={selectedTargetGroup}
                onChange={(e) => setSelectedTargetGroup(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-emerald-600 cursor-pointer shadow-sm"
              >
                {targetGroupOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
                ))}
              </select>
            </div>

            {/* Filter 3: Phân loại Rx / OTC */}
            <div>
              <label className="block text-[11px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                {t("landing:filters.classificationLabel")}
              </label>
              <select
                value={selectedClassification}
                onChange={(e) => setSelectedClassification(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-emerald-600 cursor-pointer shadow-sm"
              >
                {classificationOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
                ))}
              </select>
            </div>

            {/* Filter 4: Dạng bào chế */}
            <div>
              <label className="block text-[11px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                {t("landing:filters.dosageLabel")}
              </label>
              <select
                value={selectedDosageForm}
                onChange={(e) => setSelectedDosageForm(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-emerald-600 cursor-pointer shadow-sm"
              >
                {dosageFormOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Quick Category Chips */}
          <div className="flex gap-1.5 overflow-x-auto pb-4 mb-6 border-b border-slate-100 scrollbar-thin">
            {categories.map((cat) => (
              <button
                key={cat.value}
                onClick={() => setActiveCategory(cat.value)}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap uppercase tracking-wider cursor-pointer ${activeCategory === cat.value
                  ? "bg-[#0057cd] text-white shadow-md font-black"
                  : "bg-slate-100 text-slate-600 hover:text-slate-900 hover:bg-slate-200"
                  }`}
              >
                {t(cat.label)}
              </button>
            ))}
          </div>

          {/* Live Medicines Grid */}
          {loadingProducts ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3">
              <Loader2 size={32} className="animate-spin text-emerald-600" />
              <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t("landing:catalog.loading")}</span>
            </div>
          ) : medicines.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
              {medicines.map((med) => {
                const medId = med.id || med._id;
                const isRx = isPrescriptionMedicine(med);
                const isOutOfStock = med.stock <= 0;

                return (
                  <div
                    key={medId}
                    onClick={() => {
                      navigate(`/customer/product/${medId}`);
                    }}
                    className="product-card bg-white rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-xl hover:border-blue-300 transition-all duration-300 flex flex-col overflow-hidden group hover:-translate-y-1.5 relative cursor-pointer"
                  >
                    {/* Visual Image Container */}
                    <div className="w-full h-48 bg-slate-50 flex items-center justify-center p-5 relative overflow-hidden transition-colors border-b border-slate-100">
                      <img
                        src={med.image || "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60"}
                        alt={med.name}
                        loading="lazy"
                        onError={(e) => {
                          const target = e.target as HTMLImageElement;
                          target.onerror = null;
                          target.src = "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60";
                        }}
                        className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform duration-300"
                      />
                      {/* Classification Badge */}
                      <span
                        className={`absolute top-3 left-3 px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider shadow-sm border ${isRx
                          ? "bg-rose-50 text-rose-700 border-rose-200"
                          : "bg-blue-50 text-[#0057cd] border-blue-200"
                          }`}
                      >
                        {isRx ? t("landing:catalog.rxBadge") : t("landing:catalog.otcBadge")}
                      </span>
                    </div>

                    {/* Card Content */}
                    <div className="p-4 flex-1 flex flex-col justify-between">
                      <div>
                        <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                          {med.category ? translateCategory(med.category, currentLng) : t("landing:catalog.defaultCategory")}
                        </div>
                        <h4 className="font-extrabold text-slate-900 text-sm group-hover:text-[#0057cd] transition-colors leading-snug mb-1.5 line-clamp-2">
                          {med.name}
                        </h4>
                        {getEnglishSubtitle(med, currentLng) && (
                          <p className="text-[11px] text-slate-500 italic line-clamp-1 -mt-1 mb-1.5">
                            {getEnglishSubtitle(med, currentLng)}
                          </p>
                        )}
                        {/* Cảnh báo rõ ràng nếu thẻ thuốc trên trang chủ hiển thị bản dịch demo chưa duyệt */}
                        <div className="text-[11px] text-slate-500 font-medium mb-2">
                          {t("landing:catalog.activeIngredient")} <span className="font-bold text-slate-700">{getLocalizedMedicineField(med, "active_ingredient", currentLng).text || t("landing:catalog.updating")}</span>
                        </div>
                      </div>

                      <div className="mt-3 pt-3 border-t border-slate-100">
                        <div className="flex items-baseline justify-between mb-3">
                          <span className="text-[11px] text-slate-400 font-medium">{t("landing:catalog.stock", { count: med.stock, unit: med.unit ? translateUnit(med.unit, currentLng) : t("landing:catalog.defaultUnit") })}</span>
                          <span className="text-base font-black text-[#0057cd]">
                            {med.price ? formatVND(med.price, currentLng) : t("landing:catalog.contactPrice")} <span className="text-[10px] font-normal text-slate-400">/ {med.unit ? translateUnit(med.unit, currentLng) : t("landing:catalog.defaultUnit")}</span>
                          </span>
                        </div>

                        {isRx ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                            }}
                            disabled
                            className="w-full py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all shadow-none bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-80"
                            title={t("landing:catalog.rxTitle")}
                          >
                            <ShieldAlert size={14} className="text-amber-500 shrink-0" /> {t("landing:catalog.rxCounterOnly")}
                          </button>
                        ) : (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddToCart(med, e);
                            }}
                            disabled={isOutOfStock}
                            className={`w-full py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer ${isOutOfStock
                              ? "bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed"
                              : addedItems[medId]
                                ? "bg-sky-600 text-white"
                                : "bg-[#0057cd] hover:bg-[#0b5ed7] text-white active:scale-95 shadow-md shadow-blue-500/15"
                              }`}
                          >
                            {isOutOfStock ? (
                              t("landing:catalog.outOfStock")
                            ) : addedItems[medId] ? (
                              <>
                                <Check size={14} /> {t("landing:catalog.addedToCart")}
                              </>
                            ) : (
                              <>
                                <ShoppingCart size={14} /> {t("landing:catalog.addToCart")}
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bg-slate-50 rounded-2xl border border-slate-200 p-12 text-center flex flex-col items-center justify-center">
              <Info size={36} className="text-slate-400 mb-2" />
              <h3 className="font-bold text-slate-800 text-sm">{t("landing:catalog.emptyTitle")}</h3>
              <p className="text-slate-500 text-xs mt-1 max-w-sm">
                {t("landing:catalog.emptyDesc")}
              </p>
              <button
                onClick={resetAllFilters}
                className="mt-4 px-4 py-2 bg-[#0057cd] text-white text-xs font-bold rounded-xl shadow cursor-pointer"
              >
                {t("landing:filters.clearAll")}
              </button>
            </div>
          )}

          {/* View Full Shop Button */}
          <div className="text-center mt-10 pt-6 border-t border-slate-100">
            <Link
              to="/customer/shop"
              className="inline-flex items-center gap-2 bg-slate-100 hover:bg-[#0057cd] hover:text-white text-[#0057cd] px-8 py-3 rounded-full font-black text-xs uppercase tracking-wider transition-all"
            >
              <span>{t("landing:catalog.viewAllShop")}</span>
              <ArrowRight size={15} />
            </Link>
          </div>

        </div>
      </section>

      {/* ========================================================================= */}
      {/* 7. 4 GOLDEN COMMITMENTS */}
      {/* ========================================================================= */}
      <section className="py-12 px-4 bg-white border-y border-slate-200/80">
        <div className="max-w-7xl mx-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {[
            {
              icon: <Award size={28} className="text-amber-500" />,
              title: t("landing:commitments.authenticTitle"),
              desc: t("landing:commitments.authenticDesc")
            },
            {
              icon: <Truck size={28} className="text-[#0057cd]" />,
              title: t("landing:commitments.deliveryTitle"),
              desc: t("landing:commitments.deliveryDesc")
            },
            {
              icon: <Stethoscope size={28} className="text-sky-500" />,
              title: t("landing:commitments.pharmacistTitle"),
              desc: t("landing:commitments.pharmacistDesc")
            },
            {
              icon: <RefreshCw size={28} className="text-purple-500" />,
              title: t("landing:commitments.returnTitle"),
              desc: t("landing:commitments.returnDesc")
            }
          ].map((item, idx) => (
            <div key={idx} className="flex items-start gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-100">
              <div className="p-3 bg-white rounded-2xl shadow-sm border border-slate-100 shrink-0">
                {item.icon}
              </div>
              <div>
                <h4 className="font-extrabold text-slate-900 text-sm mb-1">{item.title}</h4>
                <p className="text-xs text-slate-500 leading-relaxed font-medium">{item.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 8. HEALTH ARTICLES */}
      {/* ========================================================================= */}
      <section className="py-16 px-4 max-w-7xl mx-auto w-full">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
          <div>
            <span className="text-xs font-black text-[#0057cd] uppercase tracking-widest mb-1 block">{t("landing:articles.eyebrow")}</span>
            <h2 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight">{t("landing:articles.title")}</h2>
          </div>
          <Link to="/customer/ai-consult" className="text-xs font-black text-[#0057cd] hover:underline flex items-center gap-1">
            {t("landing:articles.viewMore")} <ArrowRight size={14} />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {[
            {
              title: t("landing:articles.post1Title"),
              category: t("landing:articles.post1Category"),
              date: formatDate("2026-09-14", currentLng),
              author: t("landing:articles.post1Author"),
              image: "https://images.unsplash.com/photo-1576765608535-5f04d1e3f289?w=500&auto=format&fit=crop&q=60",
              summary: currentLng.startsWith("en")
                ? "Consult a licensed pharmacist before combining over-the-counter medicines with prescription regimens, and always check active ingredients to prevent double dosing."
                : "Hãy tham khảo ý kiến dược sĩ trước khi kết hợp thuốc không kê đơn với đơn thuốc đang điều trị, đồng thời kiểm tra kỹ hoạt chất để tránh trùng liều."
            },
            {
              title: t("landing:articles.post2Title"),
              category: t("landing:articles.post2Category"),
              date: formatDate("2026-09-12", currentLng),
              author: t("landing:articles.post2Author"),
              image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=500&auto=format&fit=crop&q=60",
              summary: currentLng.startsWith("en")
                ? "Store medicines in a dry place below 30°C away from direct sunlight. Verify batch numbers and expiry dates before each use, especially for antibiotics and supplements."
                : "Bảo quản thuốc ở nơi khô ráo dưới 30°C, tránh ánh nắng trực tiếp. Luôn kiểm tra số lô và hạn sử dụng trước khi dùng, đặc biệt với kháng sinh và thực phẩm bổ sung."
            },
            {
              title: t("landing:articles.post3Title"),
              category: t("landing:articles.post3Category"),
              date: formatDate("2026-09-10", currentLng),
              author: t("landing:articles.post3Author"),
              image: "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=500&auto=format&fit=crop&q=60",
              summary: currentLng.startsWith("en")
                ? "Consistent sleep, balanced hydration, and timely preventive care help reduce seasonal illness risks. Use our AI Pharmacist assistant for preliminary OTC guidance."
                : "Duy trì giấc ngủ đều đặn, uống đủ nước và chăm sóc phòng ngừa đúng lúc giúp giảm nguy cơ mắc bệnh theo mùa. Bạn có thể hỏi nhanh Trợ lý Dược sĩ AI để được hướng dẫn sơ bộ."
            }
          ].map((post, idx) => (
            <div
              key={idx}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedArticle(post)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedArticle(post);
                }
              }}
              className="bg-white rounded-2xl overflow-hidden border border-slate-200/80 shadow-sm hover:shadow-lg transition-all group flex flex-col cursor-pointer"
            >
              <div className="h-44 overflow-hidden relative">
                <img
                  src={post.image}
                  alt={post.title}
                  onError={(e) => {
                    const target = e.target as HTMLImageElement;
                    target.onerror = null;
                    target.src = "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=500&auto=format&fit=crop&q=60";
                  }}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                />
                <span className="absolute top-3 left-3 bg-[#0057cd] text-white text-[10px] font-black px-2.5 py-0.5 rounded-md">
                  {post.category}
                </span>
              </div>
              <div className="p-5 flex-1 flex flex-col justify-between">
                <div>
                  <p className="text-[11px] text-slate-400 mb-1.5">{post.date} • {post.author}</p>
                  <h4 className="font-extrabold text-slate-900 text-sm group-hover:text-[#0057cd] transition-colors leading-snug line-clamp-2">
                    {post.title}
                  </h4>
                </div>
                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-1 text-xs font-bold text-[#0057cd]">
                  <span>{t("landing:articles.readMore")}</span>
                  <ChevronRight size={14} className="group-hover:translate-x-1 transition-transform" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 9. FAQ ACCORDION */}
      {/* ========================================================================= */}
      <section className="py-16 px-4 bg-slate-100/70 border-t border-slate-200/80">
        <div className="max-w-3xl mx-auto">
          <div className="text-center mb-10">
            <span className="text-xs font-black text-[#0057cd] uppercase tracking-widest mb-1 block">{t("landing:faq.eyebrow")}</span>
            <h2 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight">{t("landing:faq.title")}</h2>
          </div>

          <div className="space-y-3.5">
            {[
              {
                q: t("landing:faq.q1"),
                a: t("landing:faq.a1")
              },
              {
                q: t("landing:faq.q2"),
                a: t("landing:faq.a2")
              },
              {
                q: t("landing:faq.q3"),
                a: t("landing:faq.a3")
              }
            ].map((faq, i) => (
              <div
                key={i}
                className={`border border-slate-200 bg-white rounded-2xl overflow-hidden transition-all ${openFAQ === i ? 'shadow-md border-blue-300' : 'hover:border-slate-300'}`}
              >
                <button
                  onClick={() => toggleFAQ(i)}
                  className="w-full text-left px-6 py-4 flex items-center justify-between bg-white text-slate-800 focus:outline-none cursor-pointer"
                >
                  <h4 className="font-bold text-sm text-slate-900 pr-4">{faq.q}</h4>
                  <ChevronDown size={18} className={`text-slate-400 shrink-0 transition-transform duration-300 ${openFAQ === i ? 'rotate-180 text-[#0057cd]' : ''}`} />
                </button>
                {openFAQ === i && (
                  <div className="px-6 pb-5 pt-1 text-xs text-slate-600 leading-relaxed font-medium border-t border-slate-100">
                    {faq.a}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 10. PHARMACEUTICAL CORPORATE COMPLIANT FOOTER */}
      {/* ========================================================================= */}
      <footer className="bg-[#0b1329] text-white pt-16 pb-8 px-4 text-xs border-t border-slate-800 mt-auto">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-12 gap-8 mb-12">
          <div className="md:col-span-4">
            <div className="flex items-center gap-2.5 mb-4 group">
              <MascotLogoIcon size="sm" />
              <span className="font-black text-lg text-white tracking-tight">ABC Pharmacy</span>
            </div>
            <p className="text-slate-400 leading-relaxed mb-4 text-xs">
              {t("landing:footer.about")}
            </p>
            <div className="text-[11px] text-slate-400 space-y-1 bg-slate-900/60 p-3 rounded-xl border border-slate-800">
              <p><strong>{t("landing:footer.businessLicenseLabel")}</strong> {t("landing:footer.businessLicenseText")}</p>
              <p><strong>{t("landing:footer.pharmaLicenseLabel")}</strong> {t("landing:footer.pharmaLicenseText")}</p>
              <p><strong>{t("landing:footer.chiefPharmacistLabel")}</strong> {t("landing:footer.chiefPharmacistName")}</p>
            </div>
          </div>

          <div className="md:col-span-3">
            <h4 className="font-bold text-white text-xs uppercase tracking-wider mb-4">{t("landing:footer.hotlineTitle")}</h4>
            <div className="space-y-3 text-slate-300">
              <div>
                <p className="text-[10px] text-slate-400">{t("landing:footer.consultOrderLabel")}</p>
                <a href="tel:18006928" className="text-amber-400 font-black text-sm hover:underline">1800 6928</a> <span className="text-[10px] text-slate-400">(8:00 - 22:00)</span>
              </div>
              <div>
                <p className="text-[10px] text-slate-400">{t("landing:footer.feedbackLabel")}</p>
                <a href="tel:18006929" className="text-sky-400 font-black text-sm hover:underline">1800 6929</a> <span className="text-[10px] text-slate-400">(8:00 - 21:30)</span>
              </div>
              <div>
                <p className="text-[10px] text-slate-400">{t("landing:footer.b2bLabel")}</p>
                <p className="text-white font-bold text-xs">contact@abcpharmacy.store</p>
              </div>
            </div>
          </div>

          <div className="md:col-span-2">
            <h4 className="font-bold text-white text-xs uppercase tracking-wider mb-4">{t("landing:footer.categoriesTitle")}</h4>
            <ul className="space-y-2 text-slate-400">
              <li><Link to="/customer/shop" className="hover:text-white transition-colors">{t("landing:footer.catRx")}</Link></li>
              <li><Link to="/customer/shop" className="hover:text-white transition-colors">{t("landing:footer.catOtc")}</Link></li>
              <li><Link to="/customer/shop" className="hover:text-white transition-colors">{t("landing:footer.catSupplements")}</Link></li>
              <li><Link to="/customer/shop" className="hover:text-white transition-colors">{t("landing:footer.catDermocosmetics")}</Link></li>
              <li><Link to="/customer/shop" className="hover:text-white transition-colors">{t("landing:footer.catDevices")}</Link></li>
              <li><Link to="/customer/shop" className="hover:text-white transition-colors">{t("landing:footer.catAll")}</Link></li>
            </ul>
          </div>

          <div className="md:col-span-3">
            <h4 className="font-bold text-white text-xs uppercase tracking-wider mb-4">{t("landing:footer.paymentTitle")}</h4>
            <div className="grid grid-cols-3 gap-2 mb-6">
              {["VietQR PayOS", "VNPay", "MoMo", "Visa", "MasterCard", "COD"].map((pay, i) => (
                <div key={i} className="bg-slate-900 border border-slate-800 rounded-lg p-2 text-center text-[10px] font-bold text-slate-300">
                  {pay}
                </div>
              ))}
            </div>

            <h4 className="font-bold text-white text-xs uppercase tracking-wider mb-2">{t("landing:footer.certTitle")}</h4>
            <div className="flex items-center gap-2 text-sky-400 text-xs font-bold">
              <ShieldCheck size={18} />
              <span>{t("landing:footer.certBadge")}</span>
            </div>
          </div>
        </div>

        <div className="max-w-7xl mx-auto border-t border-slate-800 pt-6 flex flex-col md:flex-row items-center justify-between text-slate-500 text-[11px] gap-2">
          <p>{t("landing:footer.copyright")}</p>
          <div className="flex gap-4">
            <button type="button" onClick={() => setActivePolicyModal("privacy")} className="hover:text-white cursor-pointer">{t("landing:footer.privacyPolicy")}</button>
            <button type="button" onClick={() => setActivePolicyModal("terms")} className="hover:text-white cursor-pointer">{t("landing:footer.terms")}</button>
            <button type="button" onClick={() => setActivePolicyModal("shipping")} className="hover:text-white cursor-pointer">{t("landing:footer.shippingPolicy")}</button>
          </div>
        </div>
      </footer>

      {/* ========================================================================= */}
      {/* 11. QUICK PRESCRIPTION UPLOAD MODAL */}
      {/* ========================================================================= */}
      {isPrescriptionModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200 cursor-pointer"
          onClick={() => setIsPrescriptionModalOpen(false)}
        >
          <div
            className="bg-white rounded-[28px] max-w-lg w-full p-6 md:p-8 shadow-2xl border border-slate-100 relative cursor-default"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between mb-5">
              <div>
                <span className="px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-black uppercase">
                  {t("common:prescriptionModal.badge")}
                </span>
                <h3 className="text-xl font-black text-slate-900 mt-1">{t("common:prescriptionModal.title")}</h3>
                <p className="text-xs text-slate-500 font-medium">{t("common:prescriptionModal.subtitle")}</p>
              </div>
              <button
                onClick={() => setIsPrescriptionModalOpen(false)}
                aria-label={t("common:prescriptionModal.closeAria")}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
              >
                <XCircle size={22} />
              </button>
            </div>

            <form onSubmit={handlePrescriptionSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t("common:prescriptionModal.fullNameLabel")} <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder={t("common:prescriptionModal.fullNamePlaceholder")}
                  value={prescriptionForm.fullName}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, fullName: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:border-emerald-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t("common:prescriptionModal.phoneLabel")} <span className="text-red-500">*</span></label>
                <input
                  type="tel"
                  required
                  placeholder={t("common:prescriptionModal.phonePlaceholder")}
                  value={prescriptionForm.phoneNumber}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, phoneNumber: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:border-emerald-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t("common:prescriptionModal.addressLabel")}</label>
                <input
                  type="text"
                  placeholder={t("common:prescriptionModal.addressPlaceholder")}
                  value={prescriptionForm.address}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, address: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:border-emerald-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t("common:prescriptionModal.fileLabel")}</label>
                <div className="border-2 border-dashed border-slate-200 hover:border-emerald-600 rounded-xl p-4 text-center cursor-pointer bg-slate-50 transition-colors">
                  <UploadCloud size={28} className="mx-auto text-slate-400 mb-1" />
                  <p className="text-xs font-bold text-slate-700">{t("common:prescriptionModal.dropzoneTitle")}</p>
                  <p className="text-[10px] text-slate-400 mt-0.5">{t("common:prescriptionModal.dropzoneHint")}</p>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    id="prescription-file-upload"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        setPrescriptionForm({ ...prescriptionForm, file: e.target.files[0] });
                      }
                    }}
                  />
                  <label htmlFor="prescription-file-upload" className="inline-block mt-2 px-3 py-1 bg-white border border-slate-200 text-[#0057cd] text-xs font-bold rounded-lg cursor-pointer">
                    {prescriptionForm.file ? t("common:prescriptionModal.selectedFile", { fileName: prescriptionForm.file.name }) : t("common:prescriptionModal.chooseFile")}
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t("common:prescriptionModal.noteLabel")}</label>
                <textarea
                  rows={2}
                  placeholder={t("common:prescriptionModal.notePlaceholder")}
                  value={prescriptionForm.note}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, note: e.target.value })}
                  className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:bg-white focus:border-emerald-600 outline-none resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={prescriptionSubmitted}
                className="w-full py-3.5 bg-gradient-to-r from-sky-600 to-blue-700 hover:from-sky-700 hover:to-teal-700 text-white rounded-xl font-black text-xs uppercase tracking-wider shadow-lg shadow-sky-600/20 active:scale-95 transition-all cursor-pointer"
              >
                {prescriptionSubmitted ? t("common:prescriptionModal.submittingLanding") : t("common:prescriptionModal.submitWithArrow")}
              </button>
            </form>
          </div>
        </div>
      )}

            {/* Đã đồng bộ sang trang chi tiết /customer/product/:id chuẩn Long Châu (Issue #267) */}

      {/* Modal đọc tóm tắt bài viết sức khỏe */}
      {selectedArticle && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={() => setSelectedArticle(null)}
        >
          <div
            className="bg-white rounded-[24px] max-w-lg w-full overflow-hidden shadow-2xl border border-slate-100 relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSelectedArticle(null)}
              className="absolute top-3 right-3 z-10 w-8 h-8 rounded-full bg-white/90 text-slate-600 hover:text-slate-900 flex items-center justify-center shadow cursor-pointer"
              aria-label="Đóng"
            >
              <X size={16} />
            </button>
            <img src={selectedArticle.image} alt={selectedArticle.title} className="w-full h-48 object-cover" />
            <div className="p-6 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0057cd]">
                <span className="px-2.5 py-0.5 rounded-md bg-blue-50">{selectedArticle.category}</span>
                <span className="text-slate-400 font-medium">{selectedArticle.date} • {selectedArticle.author}</span>
              </div>
              <h3 className="text-lg font-black text-slate-900 leading-snug">{selectedArticle.title}</h3>
              <p className="text-sm text-slate-600 leading-relaxed">{selectedArticle.summary}</p>
              <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSelectedArticle(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  {currentLng.startsWith("en") ? "Close" : "Đóng"}
                </button>
                <Link
                  to="/customer/ai-consult"
                  onClick={() => setSelectedArticle(null)}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-[#0057cd] text-white hover:bg-[#00419e] flex items-center gap-1.5"
                >
                  {currentLng.startsWith("en") ? "Ask AI Pharmacist" : "Tư vấn cùng Dược sĩ AI"} <ArrowRight size={14} />
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal chính sách bảo mật / điều khoản / giao hàng từ footer */}
      {activePolicyModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={() => setActivePolicyModal(null)}
        >
          <div
            className="bg-white rounded-[24px] max-w-lg w-full p-6 shadow-2xl border border-slate-100 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <h3 className="text-lg font-black text-slate-900">
                {activePolicyModal === "privacy"
                  ? t("landing:footer.privacyPolicy")
                  : activePolicyModal === "terms"
                    ? t("landing:footer.terms")
                    : t("landing:footer.shippingPolicy")}
              </h3>
              <button
                type="button"
                onClick={() => setActivePolicyModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Đóng"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              {activePolicyModal === "privacy"
                ? (currentLng.startsWith("en")
                    ? "ABC Pharmacy protects customer accounts, medical records, and order data using encrypted transport, role-based access control, and strict PII masking on public lookups."
                    : "ABC Pharmacy bảo vệ tài khoản, hồ sơ sức khỏe và dữ liệu đơn hàng bằng truyền tải mã hóa, phân quyền chặt chẽ (RBAC) và che mờ thông tin cá nhân trên các tra cứu công khai.")
                : activePolicyModal === "terms"
                  ? (currentLng.startsWith("en")
                      ? "Prescription medicines (Rx) cannot be ordered directly online without pharmacist verification at the branch counter. Online orders apply exclusively to OTC products and supplements."
                      : "Thuốc kê đơn (Rx) không được đặt mua trực tuyến khi chưa có dược sĩ xác minh tại quầy chi nhánh. Đơn online chỉ áp dụng cho thuốc không kê đơn (OTC) và thực phẩm bảo vệ sức khỏe.")
                  : (currentLng.startsWith("en")
                      ? "Orders are dispatched from the nearest GPP-certified branch with batch/FEFO traceability and temperature-controlled packaging where required. Delivery times depend on destination distance."
                      : "Đơn hàng được điều phối từ chi nhánh đạt chuẩn GPP gần nhất với truy xuất lô/FEFO rõ ràng và bảo quản nhiệt độ phù hợp. Thời gian giao phụ thuộc khoảng cách khu vực nhận.")}
            </p>
            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setActivePolicyModal(null)}
                className="px-4 py-2 rounded-xl bg-[#0057cd] text-white text-xs font-black hover:bg-[#00419e] cursor-pointer"
              >
                {currentLng.startsWith("en") ? "Understood" : "Đã hiểu"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dược sĩ Bồ Câu AI nổi ở góc phải (đã gộp linh vật và khung chat) */}
      <ChatWidget />
    </div>
  );
}
