import { useState, useEffect, useRef, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatNumber, formatVND } from "../../i18n/format";
import { translateCategory, translateUnit } from "../../i18n/medicineLocalization";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import { ShoppingCart, Trash2, ArrowRight, Minus, Plus, Info, Gift, Sparkles, ShieldAlert, CheckSquare, Square } from "lucide-react";
import { isPrescriptionMedicine } from "../../utils/prescriptionUtils";
import {
  calculateCartPricing,
  toggleSelectAllItems,
  toggleItemSelection,
  getCartItemId,
} from "../../utils/cartPricing";
import { cartService } from "../../services/sales/cart.service";
import { voucherService } from "../../services/sales/voucher.service";
import { medicineService } from "../../services/inventory/medicine.service";
import { PharmaSmartRecommender } from "../../components/customer/PharmaSmartRecommender";
import type { RecommendedMedicine } from "../../services/recommendation/recommendation.service";

export function CustomerCart() {
  const { t, i18n } = useTranslation("cart");
  const currentLng = i18n.resolvedLanguage || i18n.language || "vi";
  const navigate = useNavigate();
  const [cartItems, setCartItems] = useState<any[]>([]);
  // Danh sách ID các sản phẩm được tick chọn để mua
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  // Đánh dấu người dùng đã chủ động tương tác với checkbox hay chưa
  const hasUserInteractedSelectionRef = useRef(false);
  const updateQuantityTimerRef = useRef<any>(null);

  // Custom premium non-blocking alert modal state
  const [alertModal, setAlertModal] = useState<{ message: string; title?: string; onConfirm?: () => void } | null>(null);

  // Voucher states
  const [voucherCode, setVoucherCode] = useState("");
  const [appliedVoucher, setAppliedVoucher] = useState<any>(null);
  const [voucherError, setVoucherError] = useState("");
  const [isValidatingVoucher, setIsValidatingVoucher] = useState(false);
  const [isAddingGift, setIsAddingGift] = useState(false);

  const showAlert = (message: string, title?: string, onConfirm?: () => void) => {
    setAlertModal({ message, title: title ?? t("alert.defaultTitle"), onConfirm });
  };

  const loadCart = async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      try {
        const guestCartStr = localStorage.getItem("guest_cart");
        const parsed = guestCartStr ? JSON.parse(guestCartStr) : [];
        const items = Array.isArray(parsed) ? parsed : [];
        setCartItems(items);
      } catch (err) {
        console.error("Error loading guest cart:", err);
      }
      return;
    }

    try {
      // Auto-merge guest_cart into user cart upon login
      const guestCartStr = localStorage.getItem("guest_cart");
      if (guestCartStr) {
        const guestItems = JSON.parse(guestCartStr);
        if (Array.isArray(guestItems) && guestItems.length > 0) {
          for (const gItem of guestItems) {
            const gId = gItem.id || gItem._id;
            const gQty = Number(gItem.quantity) || 1;
            if (gId) {
              await cartService.addToCart(gId, gQty).catch(e => console.warn("Failed to merge guest item:", e));
            }
          }
          localStorage.removeItem("guest_cart");
          window.dispatchEvent(new Event("cartUpdated"));
        }
      }

      const data = await cartService.getCart();
      setCartItems(data.items || []);
    } catch (err) {
      console.error("Error loading cart:", err);
    }
  };

  useEffect(() => {
    // Kiểm tra phiên đăng nhập: Nếu chưa đăng nhập thì điều hướng sang trang login
    const token = localStorage.getItem("token");
    if (!token) {
      navigate("/auth/login?redirect=/customer/cart");
      return;
    }

    loadCart();
    const handleCartUpdate = () => loadCart();
    window.addEventListener("cartUpdated", handleCartUpdate);
    return () => window.removeEventListener("cartUpdated", handleCartUpdate);
  }, [navigate]);

  // Đồng bộ danh sách sản phẩm được chọn khi danh sách giỏ hàng thay đổi
  useEffect(() => {
    if (cartItems.length > 0) {
      const allItemIds = cartItems.map((it) => getCartItemId(it)).filter(Boolean);
      // Nếu người dùng chưa từng chủ động bỏ chọn, mặc định tick chọn tất cả sản phẩm
      if (!hasUserInteractedSelectionRef.current) {
        setSelectedItemIds(allItemIds);
      } else {
        // Nếu đã từng chọn, chỉ giữ lại các ID còn tồn tại hợp lệ trong giỏ
        setSelectedItemIds((prev) => {
          const validSet = new Set(allItemIds);
          const filtered = prev.filter((id) => validSet.has(id));
          return filtered;
        });
      }
    } else {
      setSelectedItemIds([]);
    }
  }, [cartItems]);

  // Xử lý bật/tắt chọn tất cả sản phẩm trong giỏ
  const handleToggleSelectAll = () => {
    hasUserInteractedSelectionRef.current = true;
    const nextSelected = toggleSelectAllItems(cartItems, selectedItemIds);
    setSelectedItemIds(nextSelected);
    if (appliedVoucher) {
      const nextItems = cartItems.filter((it) => nextSelected.includes(getCartItemId(it)));
      handleRevalidateVoucher(appliedVoucher.code, nextItems);
    }
  };

  // Xử lý bật/tắt chọn từng sản phẩm đơn lẻ
  const handleToggleSelectItem = (id: string) => {
    hasUserInteractedSelectionRef.current = true;
    const nextSelected = toggleItemSelection(selectedItemIds, id);
    setSelectedItemIds(nextSelected);
    if (appliedVoucher) {
      const nextItems = cartItems.filter((it) => nextSelected.includes(getCartItemId(it)));
      handleRevalidateVoucher(appliedVoucher.code, nextItems);
    }
  };

  const updateQuantity = async (id: string, newQty: number | string) => {
    // Nếu truyền chuỗi rỗng để user xoá số nhập lại
    if (newQty === "") {
      setCartItems(prev => prev.map(it => ((it.id || it._id) === id ? { ...it, quantity: "" } : it)));
      return;
    }

    const numericQty = typeof newQty === "string" ? parseInt(newQty, 10) : newQty;
    if (isNaN(numericQty)) return;

    if (numericQty <= 0) {
      handleDelete(id);
      return;
    }

    // Check client-side stock first before sending request
    const item = cartItems.find((it) => (it.id || it._id) === id);
    if (item && numericQty > (item.stock || 999)) {
      showAlert(t("alert.stockLimit", { stock: item.stock }));
      // Revert back to stock limit
      setCartItems(prev => prev.map(it => ((it.id || it._id) === id ? { ...it, quantity: item.stock } : it)));
      return;
    }

    // Optimistic UI update cho mượt (cập nhật state ngay lập tức)
    setCartItems(prev => prev.map(it => ((it.id || it._id) === id ? { ...it, quantity: numericQty } : it)));

    const token = localStorage.getItem("token");
    if (!token) {
      // Guest mode: Cập nhật trực tiếp vào localStorage guest_cart
      try {
        const guestCartStr = localStorage.getItem("guest_cart");
        const parsed = guestCartStr ? JSON.parse(guestCartStr) : [];
        const cart = Array.isArray(parsed) ? parsed : [];
        const updated = cart.map((it: any) => {
          if (it.id === id || it._id === id) {
            return { ...it, quantity: numericQty };
          }
          return it;
        });
        localStorage.setItem("guest_cart", JSON.stringify(updated));
        window.dispatchEvent(new Event("cartUpdated"));
      } catch (err) {
        console.error("Error updating guest cart:", err);
      }
      return;
    }

    // Clear previous debounce timer
    if (updateQuantityTimerRef.current) {
      clearTimeout(updateQuantityTimerRef.current);
    }

    // Debounce the backend call for logged-in users
    updateQuantityTimerRef.current = setTimeout(async () => {
      try {
        await cartService.updateCartItem(id, numericQty);
        await loadCart();
        window.dispatchEvent(new Event("cartUpdated"));
        if (appliedVoucher) {
          handleRevalidateVoucher(appliedVoucher.code);
        }
      } catch (err: any) {
        // Rollback nếu có lỗi
        await loadCart();
        const msg = getLocalizedErrorMessage(err, "cart:alert.updateError");
        showAlert(msg);
      }
    }, 300);
  };

  const handleDelete = async (id: string) => {
    const token = localStorage.getItem("token");
    if (!token) {
      try {
        const guestCartStr = localStorage.getItem("guest_cart");
        const parsed = guestCartStr ? JSON.parse(guestCartStr) : [];
        const cart = Array.isArray(parsed) ? parsed : [];
        const filtered = cart.filter((it: any) => it.id !== id && it._id !== id);
        localStorage.setItem("guest_cart", JSON.stringify(filtered));
        setCartItems(filtered);
        window.dispatchEvent(new Event("cartUpdated"));
      } catch (err) {
        console.error("Error deleting guest cart item:", err);
      }
      return;
    }

    try {
      await cartService.deleteCartItem(id);

      await loadCart();
      window.dispatchEvent(new Event("cartUpdated"));
      if (appliedVoucher) {
        handleRevalidateVoucher(appliedVoucher.code);
      }
    } catch (err: any) {
      const msg = getLocalizedErrorMessage(err, "cart:alert.removeError");
      showAlert(msg);
    }
  };

  // Tự động kiểm tra lại tính hợp lệ của Voucher khi giỏ hàng thay đổi
  const handleRevalidateVoucher = async (codeToRevalidate?: string, currentItems?: any[]) => {
    const code = codeToRevalidate || appliedVoucher?.code;
    if (!code) return;
    const itemsToCheck = currentItems || cartItems;
    if (itemsToCheck.length === 0) {
      setAppliedVoucher(null);
      return;
    }
    const currentSubtotal = itemsToCheck.reduce((acc: number, item: any) => acc + (item.price || 0) * (Number(item.quantity) || 0), 0);
    const itemsPayload = itemsToCheck.map((it: any) => ({
      medicineId: String(it.medicineId || it.id || it._id),
      medicineName: it.name || it.medicineName || "",
      quantity: Number(it.quantity || 1),
      price: Number(it.price || it.salePrice || 0),
    }));

    try {
      const res = await voucherService.validateVoucher(code.trim(), currentSubtotal, itemsPayload);
      if (res.error) {
        setAppliedVoucher(null);
        setVoucherError(t("voucher.removedIneligible", { code }));
      } else {
        setAppliedVoucher(res);
        setVoucherError("");
      }
    } catch (e) {
      setAppliedVoucher(null);
    }
  };

  // 🎁 Nhận quà tặng khuyến mãi Mua X tặng Y tự động vào giỏ
  const handleClaimGift = async () => {
    if (!appliedVoucher?.giftReward?.medicineId) return;
    const giftReward = appliedVoucher.giftReward;
    const giftQty = giftReward.missingGiftQty || giftReward.quantity || 1;
    setIsAddingGift(true);

    try {
      const token = localStorage.getItem("token");
      if (token) {
        await cartService.addToCart(giftReward.medicineId, giftQty);
      } else {
        const medInfo = await medicineService.getMedicineById(giftReward.medicineId).catch(() => null);
        cartService.addGuestItem({
          id: giftReward.medicineId,
          _id: giftReward.medicineId,
          medicineId: giftReward.medicineId,
          name: giftReward.medicineName || medInfo?.name || t("voucher.defaultGiftName"),
          price: medInfo?.price || 0,
          unit: medInfo?.unit || t("voucher.defaultUnit"),
          image: medInfo?.image || "",
          stock: 999,
        }, giftQty);
      }

      await loadCart();
      window.dispatchEvent(new Event("cartUpdated"));

      // Re-validate lại voucher để tính tiền chiết khấu quà tặng ngay lập tức
      setTimeout(async () => {
        const updatedCart = await cartService.getCart().catch(() => null);
        const finalItems = updatedCart?.items || cartItems;
        handleRevalidateVoucher(appliedVoucher.code, finalItems);
      }, 500);
    } catch (err: any) {
      console.error("Lỗi thêm quà tặng:", err);
      showAlert(getLocalizedErrorMessage(err, "cart:alert.giftAddError"));
    } finally {
      setIsAddingGift(false);
    }
  };

  const handleApplyVoucher = async () => {
    if (!voucherCode.trim()) {
      setVoucherError(t("voucher.emptyError"));
      return;
    }
    if (selectedItems.length === 0) {
      setVoucherError(t("voucher.noItemsSelected"));
      return;
    }
    setIsValidatingVoucher(true);
    setVoucherError("");
    try {
      const itemsPayload = selectedItems.map((it: any) => ({
        medicineId: String(it.medicineId || it.id || it._id),
        medicineName: it.name || it.medicineName || "",
        quantity: Number(it.quantity || 1),
        price: Number(it.price || it.salePrice || 0),
      }));
      const res = await voucherService.validateVoucher(voucherCode.trim(), subtotal, itemsPayload);
      if (res.error) {
        setVoucherError(res.message);
        setAppliedVoucher(null);
      } else {
        setAppliedVoucher(res);
        setVoucherError("");
      }
    } catch (err: any) {
      const msg = getLocalizedErrorMessage(err, "cart:voucher.validateError");
      setVoucherError(msg);
      setAppliedVoucher(null);
    } finally {
      setIsValidatingVoucher(false);
    }
  };

  const handleRemoveVoucher = () => {
    setAppliedVoucher(null);
    setVoucherCode("");
    setVoucherError("");
  };

  // Xóa các sản phẩm đã được tick chọn
  const handleDeleteSelected = () => {
    if (selectedItems.length === 0) return;
    showAlert(
      t("alert.deleteConfirmMessage", { count: selectedItems.length }),
      t("alert.deleteConfirmTitle"),
      async () => {
        const token = localStorage.getItem("token");
        for (const it of selectedItems) {
          const id = getCartItemId(it);
          if (token) {
            await cartService.deleteCartItem(id).catch(() => {});
          }
        }
        if (!token) {
          const guestCartStr = localStorage.getItem("guest_cart");
          const cart = guestCartStr ? JSON.parse(guestCartStr) : [];
          const selectedSet = new Set(selectedItemIds);
          const filtered = cart.filter((it: any) => !selectedSet.has(getCartItemId(it)));
          localStorage.setItem("guest_cart", JSON.stringify(filtered));
        }
        await loadCart();
        window.dispatchEvent(new Event("cartUpdated"));
      }
    );
  };

  // Danh sách các sản phẩm thực tế được tick chọn
  const selectedItems = cartItems.filter((item) =>
    selectedItemIds.includes(getCartItemId(item))
  );

  const isAllSelected = cartItems.length > 0 && selectedItems.length === cartItems.length;
  const isIndeterminate = selectedItems.length > 0 && selectedItems.length < cartItems.length;

  // Tính toán giá tiền giỏ hàng tự động theo thời gian thực (Real-time reactive pricing)
  const pricing = calculateCartPricing(
    cartItems,
    selectedItemIds,
    appliedVoucher ? appliedVoucher.discount : 0
  );
  const { subtotal, memberDiscount, voucherDiscount, vat, total, earnedPoints } = pricing;

  // Phân loại thuốc kê đơn: chỉ chặn khi thuốc kê đơn nằm trong nhóm ĐƯỢC CHỌN
  const selectedPrescriptionItems = selectedItems.filter(isPrescriptionMedicine);
  const hasSelectedPrescriptionItems = selectedPrescriptionItems.length > 0;
  const allPrescriptionItems = cartItems.filter(isPrescriptionMedicine);

  const handleProceedToCheckout = () => {
    if (selectedItems.length === 0) {
      showAlert(
        t("alert.noSelectionMessage"),
        t("alert.noSelectionTitle")
      );
      return;
    }
    if (hasSelectedPrescriptionItems) {
      showAlert(
        t("alert.rxBlockedMessage", { names: selectedPrescriptionItems.map((i) => i.name).join(", ") }),
        t("alert.rxBlockedTitle")
      );
      return;
    }
    const token = localStorage.getItem("token");
    if (!token) {
      showAlert(
        t("alert.loginRequiredMessage"),
        t("alert.loginRequiredTitle"),
        () => navigate("/auth/login?redirect=/customer/cart")
      );
      return;
    }
    // Chỉ lưu các sản phẩm ĐÃ TICK CHỌN sang trang thanh toán
    localStorage.setItem("customer_cart", JSON.stringify(selectedItems));
    if (appliedVoucher) {
      localStorage.setItem("applied_voucher", JSON.stringify(appliedVoucher));
    } else {
      localStorage.removeItem("applied_voucher");
    }
    navigate("/customer/checkout");
  };

  // Check if any item has price changed
  const hasPriceChangedItem = cartItems.some((it) => it.priceChanged);

  // Danh sách từ khóa (tên + nhóm hàng) & ID đang có trong giỏ để gợi ý mua kèm OTC cá nhân hóa (UC-91)
  const recommenderCartKeywords = useMemo(() => {
    const terms = new Set<string>();
    for (const item of cartItems) {
      const name = String(item?.name || "").trim();
      const category = String(item?.category || "").trim();
      if (name.length >= 2) terms.add(name);
      if (category.length >= 2) terms.add(category);
      if (terms.size >= 10) break;
    }
    return Array.from(terms).slice(0, 10);
  }, [cartItems]);

  const recommenderExcludeIds = useMemo(() => {
    return Array.from(
      new Set(
        cartItems
          .map((item) => String(getCartItemId(item) || "").trim())
          .filter((id) => /^[0-9a-fA-F]{24}$/.test(id)),
      ),
    ).slice(0, 30);
  }, [cartItems]);

  // Thêm nhanh sản phẩm OTC gợi ý vào giỏ hàng và làm tươi giỏ ngay lập tức
  const handleAddRecommendedToCart = async (medicine: RecommendedMedicine) => {
    try {
      const token = localStorage.getItem("token");
      if (token && medicine._id) {
        await cartService.addToCart(medicine._id, 1);
      } else {
        await cartService.addProduct(medicine, 1);
      }
      window.dispatchEvent(new Event("cartUpdated"));
      await loadCart();
    } catch (err: any) {
      showAlert(
        getLocalizedErrorMessage(err, currentLng) ||
          "Không thể thêm sản phẩm gợi ý vào giỏ hàng lúc này.",
      );
    }
  };

  return (
    <div className="flex flex-col gap-6 flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 animate-fade-in">
      {/* Premium Hero Banner (Đồng bộ format như CustomerShop.tsx) */}
      <div className="relative rounded-[28px] overflow-hidden bg-gradient-to-br from-slate-900 via-blue-950 to-blue-900 text-white p-8 sm:p-10 shadow-xl border border-white/5">
        <div className="absolute top-0 right-0 w-[450px] h-[450px] bg-gradient-to-tr from-blue-500/20 via-sky-400/15 to-sky-500/10 rounded-full blur-[100px] pointer-events-none"></div>

        <div className="relative z-10 max-w-3xl flex flex-col gap-4">
          <span className="px-4 py-1.5 bg-blue-500/10 border border-blue-500/20 rounded-full text-[10px] font-black tracking-widest uppercase self-start text-blue-400 flex items-center gap-2">
            <ShoppingCart size={14} className="text-blue-400" />
            {t("hero.eyebrow")}
          </span>

          <h1 className="text-3xl sm:text-5xl font-black tracking-tight leading-[1.1]">
            {t("hero.titleLine1")} <br className="hidden sm:block" />
            {t("hero.titleLine2")}
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed font-semibold max-w-2xl">
            {t("hero.subtitle")}
          </p>

          {/* Quick Stats Pills */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2">
            <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/10 flex flex-col">
              <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider">{t("hero.selectedLabel")}</span>
              <span className="text-lg sm:text-xl font-black text-white mt-0.5">
                {t("hero.selectedCount", { selected: selectedItems.length, total: cartItems.length })}
              </span>
            </div>
            <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/10 flex flex-col">
              <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider">{t("hero.subtotalLabel")}</span>
              <span className="text-lg sm:text-xl font-black text-amber-300 mt-0.5">{formatVND(subtotal, currentLng)}</span>
            </div>
            <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/10 flex flex-col col-span-2 sm:col-span-1">
              <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider">{t("hero.pointsLabel")}</span>
              <span className="text-lg sm:text-xl font-black text-sky-300 mt-0.5">{t("hero.pointsValue", { points: formatNumber(earnedPoints, currentLng) })}</span>
            </div>
          </div>
        </div>
      </div>

      {cartItems.length > 0 ? (
        <div className="flex flex-col xl:flex-row gap-8 items-start">
          {/* Left: Cart Items List */}
          <div className="flex-1 flex flex-col gap-6 w-full">

            {/* Price change notification banner */}
            {hasPriceChangedItem && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 shadow-sm flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center text-amber-700 shrink-0">
                  <Info size={20} />
                </div>
                <div>
                  <h4 className="font-extrabold text-amber-900 text-sm">{t("warnings.priceChangeTitle")}</h4>
                  <p className="text-[11px] text-amber-700 font-semibold mt-0.5 leading-normal">
                    {t("warnings.priceChangeDesc")}
                  </p>
                </div>
              </div>
            )}

            {/* Banner Nhận Quà Tặng Mua X Tặng Y */}
            {appliedVoucher?.giftReward && (!appliedVoucher.giftReward.inCart || (appliedVoucher.giftReward.missingGiftQty && appliedVoucher.giftReward.missingGiftQty > 0)) && (
              <div className="bg-gradient-to-r from-sky-50 to-blue-50 border-2 border-dashed border-sky-300 rounded-[20px] p-5 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-fade-in">
                <div className="flex items-start gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-sky-100 flex items-center justify-center text-sky-700 shrink-0 shadow-inner">
                    <Gift size={24} className="animate-bounce" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="font-black text-sky-950 text-sm">{t("voucher.giftTitle")}</h4>
                      <span className="text-[10px] bg-sky-600 text-white font-extrabold px-2.5 py-0.5 rounded-full uppercase tracking-wider">
                        {t("voucher.giftFreeBadge")}
                      </span>
                    </div>
                    <p className="text-[12px] text-sky-800 font-medium mt-1 leading-relaxed">
                      {t("voucher.giftEligible", { qty: appliedVoucher.giftReward.missingGiftQty || appliedVoucher.giftReward.quantity, name: appliedVoucher.giftReward.medicineName })}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClaimGift}
                  disabled={isAddingGift}
                  className="w-full sm:w-auto px-6 py-3 bg-sky-600 hover:bg-sky-700 disabled:bg-sky-300 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-md shadow-sky-200 transition-all flex items-center justify-center gap-2 active:scale-95 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles size={15} />
                  {isAddingGift ? t("voucher.addingGift") : t("voucher.claimGift")}
                </button>
              </div>
            )}

            {hasSelectedPrescriptionItems ? (
              <div className="bg-rose-50 border-2 border-rose-300 rounded-[20px] p-5 shadow-sm flex items-start gap-3.5 text-rose-950 animate-fade-in">
                <div className="w-10 h-10 rounded-2xl bg-rose-100 flex items-center justify-center text-rose-700 shrink-0 shadow-inner mt-0.5">
                  <ShieldAlert size={22} className="text-rose-600" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-black text-rose-950 text-sm uppercase tracking-wide">
                    {t("warnings.rxSelectedTitle", { count: selectedPrescriptionItems.length })}
                  </h4>
                  <p className="text-[12px] text-rose-800 font-medium leading-relaxed">
                    {t("warnings.rxSelectedPrefix")}{" "}
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedItemIds((prev) =>
                          prev.filter((id) => !selectedPrescriptionItems.some((rx) => getCartItemId(rx) === id))
                        )
                      }
                      className="font-extrabold text-rose-900 underline hover:text-rose-950 cursor-pointer"
                    >
                      {t("warnings.rxUncheckBtn")}
                    </button>{" "}
                    {t("warnings.rxSelectedSuffix")}
                  </p>
                </div>
              </div>
            ) : (
              allPrescriptionItems.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-[20px] p-4 shadow-sm flex items-center justify-between gap-3 text-amber-900 text-xs font-semibold animate-fade-in">
                  <div className="flex items-center gap-2.5">
                    <Info size={18} className="text-amber-600 shrink-0" />
                    <span>
                      {t("warnings.rxInfoNotice", { count: allPrescriptionItems.length })}
                    </span>
                  </div>
                </div>
              )
            )}

            {/* Cart Items Table container */}
            <div className="bg-white border border-slate-200 rounded-[20px] shadow-sm overflow-hidden">
              {/* Quick Select Bar trên đầu bảng */}
              <div className="flex flex-wrap items-center justify-between px-6 py-3.5 bg-slate-50 border-b border-slate-100 gap-3">
                <label className="inline-flex items-center gap-2.5 font-bold text-slate-800 text-xs cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = isIndeterminate;
                    }}
                    onChange={handleToggleSelectAll}
                    className="w-4 h-4 rounded border-slate-300 text-[#0d6efd] focus:ring-blue-500 cursor-pointer accent-[#0d6efd]"
                  />
                  <span>
                    {t("table.selectAll", { count: cartItems.length })}
                  </span>
                </label>

                <div className="flex items-center gap-3">
                  <span className="text-[11px] font-semibold text-slate-500">
                    {t("table.selectedSummary")} <strong className="text-[#0d6efd] font-black">{selectedItems.length}</strong> {t("table.selectedSummarySuffix", { count: cartItems.length })}
                  </span>
                  {selectedItems.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="text-[11px] font-bold text-rose-600 hover:text-rose-700 hover:underline flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <Trash2 size={13} />
                      {t("table.deleteSelected", { count: selectedItems.length })}
                    </button>
                  )}
                </div>
              </div>

              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50/70 border-b border-slate-100 text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                    <th className="w-12 px-4 py-3 text-center">
                      <span className="sr-only">{t("table.colSelect")}</span>
                    </th>
                    <th className="px-4 py-3">{t("table.colProduct")}</th>
                    <th className="px-4 py-3 text-center">{t("table.colQty")}</th>
                    <th className="px-6 py-3 text-right">{t("table.colUnitPrice")}</th>
                    <th className="px-6 py-3 text-right">{t("table.colTotal")}</th>
                    <th className="px-4 py-3 text-center">{t("table.colDelete")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cartItems.map((item) => {
                    const itemId = getCartItemId(item);
                    const isSelected = selectedItemIds.includes(itemId);
                    const isRx = isPrescriptionMedicine(item);

                    return (
                      <tr
                        key={itemId}
                        className={`transition-all ${
                          isSelected
                            ? "bg-white hover:bg-blue-50/20"
                            : "bg-slate-50/40 opacity-60 hover:opacity-80"
                        }`}
                      >
                        {/* Cột Checkbox chọn sản phẩm */}
                        <td className="w-12 px-4 py-5 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleSelectItem(itemId)}
                            className="w-4 h-4 rounded border-slate-300 text-[#0d6efd] focus:ring-blue-500 cursor-pointer accent-[#0d6efd]"
                            aria-label={t("table.selectItemAria", { name: item.name })}
                          />
                        </td>
                        <td className="px-4 py-5">
                          <div className="font-extrabold text-slate-900 text-[14px] leading-snug">{item.name}</div>
                          <div className="text-[11px] text-slate-400 font-medium mt-0.5">{item.category ? translateCategory(item.category, currentLng) : item.category}</div>
                          {item.active_ingredient && (
                            <div className="text-[10px] font-semibold text-[#0d6efd] mt-1">{t("table.activeIngredient", { name: item.active_ingredient })}</div>
                          )}
                          {isRx && (
                            <div className="inline-flex items-center gap-1.5 text-[10px] font-black text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-2 py-0.5 mt-1.5">
                              <ShieldAlert size={12} className="text-rose-600 shrink-0" />
                              {t("warnings.itemRxBadge")}
                            </div>
                          )}
                          {appliedVoucher?.giftReward && (String(itemId) === String(appliedVoucher.giftReward.medicineId)) && (
                            <div className="inline-flex items-center gap-1.5 text-[10px] font-black text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-2 py-0.5 mt-1.5">
                              <Gift size={12} className="text-sky-600" />
                              {t("voucher.giftBadge", { code: appliedVoucher.code, discount: formatVND(appliedVoucher.discount || 0, currentLng) })}
                            </div>
                          )}
                          {item.priceChanged && (
                            <div className="text-[10px] font-black text-amber-600 bg-amber-50 border border-amber-100 rounded-lg px-2 py-1 mt-1.5 inline-block">
                              {t("warnings.itemPriceChanged", { oldPrice: formatVND(item.addedPrice, currentLng) })}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-5 text-center">
                          <div className="flex items-center justify-center gap-2.5">
                            <button
                              onClick={() => updateQuantity(itemId, (Number(item.quantity) || 1) - 1)}
                              className="w-7 h-7 rounded-full border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-100 active:scale-90 transition-transform cursor-pointer"
                            >
                              <Minus size={12} />
                            </button>
                            <input
                              type="text"
                              value={item.quantity}
                              onChange={(e) => updateQuantity(itemId, e.target.value)}
                              onBlur={(e) => {
                                if (e.target.value === "" || Number(e.target.value) <= 0) {
                                  updateQuantity(itemId, 1);
                                }
                              }}
                              className="font-bold text-[14px] text-slate-900 w-10 text-center bg-transparent border border-transparent hover:border-slate-200 focus:border-[#0d6efd] focus:outline-none rounded transition-all py-0.5"
                            />
                            <button
                              onClick={() => updateQuantity(itemId, (Number(item.quantity) || 0) + 1)}
                              className="w-7 h-7 rounded-full border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-100 active:scale-90 transition-transform cursor-pointer"
                            >
                              <Plus size={12} />
                            </button>
                          </div>
                        </td>
                        <td className="px-6 py-5 text-right font-medium text-slate-500">
                          {formatVND(item.price, currentLng)}
                          <span className="text-[10px] text-slate-400 block mt-0.5">/{item.unit ? translateUnit(item.unit, currentLng) : item.unit}</span>
                        </td>
                        <td className="px-6 py-5 text-right font-black text-slate-900">
                          {formatVND(item.price * (Number(item.quantity) || 0), currentLng)}
                        </td>
                        <td className="px-4 py-5 text-center">
                          <button
                            onClick={() => handleDelete(itemId)}
                            className="text-slate-300 hover:text-red-500 transition-colors cursor-pointer"
                            title={t("table.removeTitle")}
                          >
                            <Trash2 size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <Link
              to="/customer/shop"
              className="text-xs font-bold text-[#0d6efd] hover:underline flex items-center gap-1.5 self-start"
            >
              {t("table.continueShopping")}
            </Link>
          </div>

          {/* Right: Payment Sidebar */}
          <div className="w-full xl:w-[360px] flex flex-col gap-6 shrink-0 lg:sticky lg:top-24">

            {/* Promos */}
            <div className="bg-white border border-slate-200 rounded-[20px] p-5 shadow-sm">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider">{t("summary.memberBadge")}</span>
              <div className="mt-2.5 p-3.5 bg-sky-50 text-sky-800 border border-sky-100 rounded-xl">
                <span className="font-black text-xs block mb-0.5">VIP Silver Member 5% Off</span>
                <p className="text-[10px] font-semibold text-sky-700/90 leading-normal">
                  {t("summary.memberDesc")}
                </p>
              </div>
            </div>

            {/* Voucher Box */}
            <div className="bg-white border border-slate-200 rounded-[20px] p-5 shadow-sm flex flex-col gap-3">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider">{t("voucher.sectionTitle")}</span>
              {appliedVoucher ? (
                <div className="flex items-center justify-between bg-sky-50 border border-sky-150 p-2.5 rounded-xl text-xs font-semibold text-sky-800">
                  <div>
                    {t("voucher.appliedCode")} <span className="font-extrabold uppercase">{appliedVoucher.code}</span>
                    <span className="block text-[10px] text-sky-600 mt-0.5">{t("voucher.discountAmount", { amount: formatVND(appliedVoucher.discount, currentLng) })}</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveVoucher}
                    className="text-sky-500 hover:text-sky-800 font-bold ml-2 text-md"
                  >
                    ×
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder={t("voucher.placeholder")}
                    value={voucherCode}
                    onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                    className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold focus:outline-none focus:border-[#0d6efd] focus:bg-white transition-all uppercase"
                  />
                  <button
                    type="button"
                    onClick={handleApplyVoucher}
                    disabled={isValidatingVoucher}
                    className="px-4 py-2 bg-[#0d6efd] hover:bg-[#0a58ca] disabled:bg-slate-100 disabled:text-slate-400 text-white font-bold text-xs rounded-xl shadow-sm transition-all"
                  >
                    {isValidatingVoucher ? "..." : t("voucher.apply")}
                  </button>
                </div>
              )}
              {voucherError && (
                <span className="text-[10px] font-bold text-rose-600 uppercase mt-0.5">{voucherError}</span>
              )}
            </div>

            {/* Total breakdown */}
            <div className="bg-white border border-slate-200 rounded-[20px] p-6 shadow-sm flex flex-col gap-4">
              <h3 className="font-black text-slate-800 text-xs uppercase tracking-wider border-b border-slate-100 pb-3">{t("summary.title")}</h3>

              <div className="flex flex-col gap-2.5 text-xs font-semibold text-slate-600">
                <div className="flex justify-between items-center">
                  <span>{t("summary.subtotal")}</span>
                  <span className="font-bold text-slate-900">{formatVND(subtotal, currentLng)}</span>
                </div>
                <div className="flex justify-between items-center text-[#ba1a1a]">
                  <span>{t("summary.memberDiscount")}</span>
                  <span className="font-bold">-{formatVND(memberDiscount, currentLng)}</span>
                </div>
                {appliedVoucher && (
                  <div className="flex justify-between items-center text-[#ba1a1a]">
                    <span>{t("summary.voucherDiscount", { code: appliedVoucher.code })}</span>
                    <span className="font-bold">-{formatVND(voucherDiscount, currentLng)}</span>
                  </div>
                )}
                <div className="flex justify-between items-center">
                  <span>{t("summary.vat")}</span>
                  <span className="font-bold text-slate-900">{formatVND(vat, currentLng)}</span>
                </div>
              </div>

              <div className="border-t border-slate-100 pt-4 mt-2">
                <div className="flex justify-between items-end">
                  <span className="text-xs font-black text-slate-900 uppercase tracking-wider pb-0.5">{t("summary.total")}</span>
                  <span className="text-2xl font-black text-[#0d6efd] tracking-tight">{formatVND(total, currentLng)}</span>
                </div>
              </div>

              <button
                onClick={handleProceedToCheckout}
                disabled={selectedItems.length === 0 || hasSelectedPrescriptionItems}
                className={`w-full mt-2.5 py-3.5 rounded-xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                  selectedItems.length === 0 || hasSelectedPrescriptionItems
                    ? "bg-slate-200 text-slate-400 border border-slate-300 cursor-not-allowed shadow-none"
                    : "bg-[#0d6efd] hover:bg-[#0a58ca] text-white shadow-md shadow-blue-150 active:scale-98 cursor-pointer"
                }`}
                title={
                  selectedItems.length === 0
                    ? t("summary.checkoutTitleNoSelection")
                    : hasSelectedPrescriptionItems
                    ? t("summary.checkoutTitleRx")
                    : t("summary.checkoutTitleReady")
                }
              >
                {selectedItems.length === 0 ? (
                  t("summary.checkoutBtnNoSelection")
                ) : hasSelectedPrescriptionItems ? (
                  <>
                    <ShieldAlert size={15} className="text-rose-600" /> {t("summary.checkoutBtnRx")}
                  </>
                ) : (
                  <>
                    {t("summary.checkoutBtnReady", { count: selectedItems.length })} <ArrowRight size={14} />
                  </>
                )}
              </button>
            </div>

          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-[24px] p-16 flex flex-col items-center justify-center text-center">
          <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center text-slate-300 border border-slate-100 mb-4">
            <ShoppingCart size={28} />
          </div>
          <h3 className="font-bold text-slate-700 text-md">{t("empty.title")}</h3>
          <p className="text-slate-400 text-xs mt-1.5 max-w-xs leading-normal">
            {t("empty.desc")}
          </p>
          <Link
            to="/customer/shop"
            className="mt-5 px-6 py-2.5 bg-[#0d6efd] text-white text-xs font-bold rounded-xl hover:bg-[#0a58ca] transition-all uppercase tracking-wider shadow-sm"
          >
            {t("empty.cta")}
          </Link>
        </div>
      )}

      {/* Khu vực gợi ý mua kèm OTC cá nhân hóa (UC-91 — loại trừ 100% thuốc kê đơn Rx) */}
      <PharmaSmartRecommender
        className="mt-8"
        cartKeywords={recommenderCartKeywords}
        excludeIds={recommenderExcludeIds}
        onSelectKeyword={(kw) => navigate(`/customer/shop?search=${encodeURIComponent(kw)}`)}
        onAddToCart={handleAddRecommendedToCart}
      />

      {/* Premium Generic Alert Modal */}
      {alertModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-white rounded-3xl p-8 max-w-sm w-full shadow-2xl border border-slate-100 flex flex-col items-center text-center animate-scale-up">
            <div className="w-16 h-16 rounded-2xl bg-blue-50 text-[#0d6efd] flex items-center justify-center mb-5 border border-blue-100 shadow-inner animate-pulse">
              <Info size={28} />
            </div>

            <h3 className="text-md font-black text-slate-800 tracking-tight mb-2">
              {alertModal.title || t("alert.defaultTitle")}
            </h3>
            <p className="text-slate-500 text-xs font-semibold leading-relaxed max-w-xs mb-6">
              {alertModal.message}
            </p>

            <button
              onClick={() => {
                if (alertModal.onConfirm) {
                  alertModal.onConfirm();
                }
                setAlertModal(null);
              }}
              className="w-full px-5 py-3 bg-[#0d6efd] hover:bg-[#0a58ca] text-white font-bold text-xs uppercase tracking-wider rounded-xl shadow-md shadow-blue-500/10 transition-all cursor-pointer"
            >
              {t("alert.ok")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

