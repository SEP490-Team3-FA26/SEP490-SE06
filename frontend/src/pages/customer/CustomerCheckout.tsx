import React, { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatDateTime, formatNumber, formatVND } from "../../i18n/format";
import { translateUnit } from "../../i18n/medicineLocalization";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import { Loader2, CreditCard, Banknote, QrCode, ClipboardList, Printer, ShoppingBag, FileCheck, CheckCircle2, ChevronRight, XCircle, ShieldAlert } from "lucide-react";
import { isPrescriptionMedicine } from "../../utils/prescriptionUtils";
import { orderService } from "../../services/sales/order.service";
import { cartService } from "../../services/sales/cart.service";
import { voucherService } from "../../services/sales/voucher.service";
import { userService } from "../../services/auth/user.service";
import { medicineService } from "../../services/inventory/medicine.service";
import { VietQRCode } from "../../components/common/VietQRCode";

export function CustomerCheckout() {
  const { t, i18n } = useTranslation("checkout");
  const currentLng = i18n.resolvedLanguage || i18n.language || "vi";
  const navigate = useNavigate();
  const [cartItems, setCartItems] = useState<any[]>([]);
  const [fullname, setFullname] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [orderId, setOrderId] = useState("");
  const [showSuccessModal, setShowSuccessModal] = useState(false);

  const [voucherCode, setVoucherCode] = useState("");
  const [appliedVoucher, setAppliedVoucher] = useState<any>(null);
  const [voucherError, setVoucherError] = useState("");
  const [isValidatingVoucher, setIsValidatingVoucher] = useState(false);

  const [checkingPayment, setCheckingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState("");

  const [showPayOSModal, setShowPayOSModal] = useState(false);
  const [payosCheckoutUrl, setPayosCheckoutUrl] = useState("");
  const [payosQrCode, setPayosQrCode] = useState("");
  const [payosOrderCode, setPayosOrderCode] = useState<number | null>(null);
  const [payosPolling, setPayosPolling] = useState(false);
  const [payosTimeLeft, setPayosTimeLeft] = useState<number>(15 * 60);

  // Loyalty Points States
  const [availablePoints, setAvailablePoints] = useState(0);
  const [usePoints, setUsePoints] = useState(false);
  const [redeemedPoints, setRedeemedPoints] = useState(0);
  const [loyaltyInfo, setLoyaltyInfo] = useState<any>(null);

  const fetchLoyalty = async () => {
    try {
      const data = await userService.getLoyaltyInfo();
      if (data && !data.error) {
        setLoyaltyInfo(data);
        setAvailablePoints(data.points || 0);
        if (data.fullName && !fullname) setFullname(data.fullName);
        if (data.phone && !phone) setPhone(data.phone);
      }
    } catch (err) {
      console.error("Error fetching loyalty in checkout:", err);
    }
  };

  // Custom premium non-blocking alert modal state
  const [alertModal, setAlertModal] = useState<{ message: string; title?: string; onConfirm?: () => void } | null>(null);

  const showAlert = (message: string, title?: string, onConfirm?: () => void) => {
    setAlertModal({ message, title: title ?? t("alert.defaultTitle"), onConfirm });
  };

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      navigate("/auth/login");
      return;
    }

    // Check if redirecting back from PayOS
    const queryParams = new URLSearchParams(window.location.search);
    const isSuccess = queryParams.get("success") === "true";
    const orderCode = queryParams.get("orderCode");

    if (orderCode) {
      setCheckingPayment(true);
      setOrderId(`PayOS Code: ${orderCode}`);

      orderService.checkOrderStatus(orderCode)
        .then((res) => {
          setCheckingPayment(false);
          const data = res; // res is already response.data
          if (data && data.status === "PAID") {
            setFullname(data.order.patientName);
            setPhone(data.order.patientPhone);
            setAddress(data.order.shippingAddress);
            setPaymentMethod(data.order.paymentMethod);
            // Populate items for invoice preview
            setCartItems(data.order.items);
            setShowSuccessModal(true);

            // Clear cart
            clearAllCarts();

            // Remove search params from URL
            navigate("/customer/checkout", { replace: true });
          } else {
            setPaymentError(t("alert.paymentUnpaid", { orderCode }));
          }
        })
        .catch((err) => {
          setCheckingPayment(false);
          setPaymentError(getLocalizedErrorMessage(err, "checkout:alert.paymentVerifyError"));
          console.error(err);
        });
      } else {
        try {
          const data = localStorage.getItem("customer_cart");
          if (data) {
            setCartItems(JSON.parse(data));
          } else {
            // Fallback: If customer_cart is not in localStorage, fetch from backend cart
            cartService.getCart().then(res => {
              if (res && res.items && res.items.length > 0) {
                setCartItems(res.items);
                localStorage.setItem("customer_cart", JSON.stringify(res.items));
              }
            }).catch(e => console.error("Error fallback fetching cart:", e));
          }
          const savedVoucher = localStorage.getItem("applied_voucher");
          if (savedVoucher) {
            const parsed = JSON.parse(savedVoucher);
            setAppliedVoucher(parsed);
            setVoucherCode(parsed.code);
          }
          fetchLoyalty();
        } catch (err) {
          console.error(err);
        }
      }
  }, []);

  useEffect(() => {
    let interval: any;
    if (showPayOSModal && payosTimeLeft > 0) {
      interval = setInterval(() => {
        setPayosTimeLeft((prev) => {
          if (prev <= 1) {
            clearInterval(interval);
            setShowPayOSModal(false);
            setPayosPolling(false);
            showAlert(t("alert.qrExpiredMessage"), t("alert.qrExpiredTitle"));
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } else if (!showPayOSModal) {
      setPayosTimeLeft(15 * 60); // Reset timer when modal closes
    }
    return () => clearInterval(interval);
  }, [showPayOSModal, payosTimeLeft]);

  useEffect(() => {
    let interval: any;
    if (payosPolling && payosOrderCode) {
      interval = setInterval(async () => {
        try {
          const data = await orderService.checkOrderStatus(payosOrderCode);
          if (data.status === "PAID") {
            setPayosPolling(false);
            setShowPayOSModal(false);
            
            setOrderId(`SP-ORD-${payosOrderCode}`);
            if (data.order) {
              setFullname(data.order.patientName);
              setPhone(data.order.patientPhone);
              setAddress(data.order.shippingAddress);
              setPaymentMethod(data.order.paymentMethod);
              setCartItems(data.order.items);
            }
            setShowSuccessModal(true);

            clearAllCarts();
          }
        } catch (err) {
          console.error("Lỗi polling status thanh toán:", err);
        }
      }, 3000);
    }
    return () => clearInterval(interval);
  }, [payosPolling, payosOrderCode]);

  const checkManualPayment = async () => {
    if (!payosOrderCode) return;
    try {
      const data = await orderService.checkOrderStatus(payosOrderCode);
      if (data.status === "PAID") {
        setPayosPolling(false);
        setShowPayOSModal(false);
        
        setOrderId(`SP-ORD-${payosOrderCode}`);
        if (data.order) {
          setFullname(data.order.patientName);
          setPhone(data.order.patientPhone);
          setAddress(data.order.shippingAddress);
          setPaymentMethod(data.order.paymentMethod);
          setCartItems(data.order.items);
        }
        setShowSuccessModal(true);

        clearAllCarts();
      } else {
        showAlert(t("alert.paymentNotRecorded"));
      }
    } catch (err) {
      console.error(err);
      showAlert(getLocalizedErrorMessage(err, "checkout:alert.paymentCheckError"));
    }
  };

  const clearAllCarts = () => {
    localStorage.removeItem("customer_cart");
    localStorage.removeItem("applied_voucher");
    const token = localStorage.getItem("token");
    if (token) {
      // Xóa các sản phẩm đã thanh toán thành công khỏi giỏ hàng trên server
      if (Array.isArray(cartItems) && cartItems.length > 0) {
        Promise.all(
          cartItems.map((it) => {
            const id = it.id || it._id || it.medicineId;
            return id ? cartService.deleteCartItem(id).catch(() => {}) : Promise.resolve();
          })
        ).finally(() => {
          window.dispatchEvent(new Event("cartUpdated"));
        });
      } else {
        cartService.clearCart().catch((e) => console.warn("Error clearing cart on server:", e));
        window.dispatchEvent(new Event("cartUpdated"));
      }
    } else {
      localStorage.removeItem("guest_cart");
      window.dispatchEvent(new Event("cartUpdated"));
    }
  };

  const handleApplyVoucher = async () => {
    if (!voucherCode.trim()) {
      setVoucherError(t("alert.voucherEmpty"));
      return;
    }
    setIsValidatingVoucher(true);
    setVoucherError("");
    try {
      let currentItems = [...cartItems];
      const itemsPayload = currentItems.map((it: any) => ({
        medicineId: String(it.medicineId || it.id || it._id),
        medicineName: it.name || it.medicineName || "",
        quantity: Number(it.quantity || 1),
        price: Number(it.price || it.salePrice || 0),
      }));
      let res = await voucherService.validateVoucher(voucherCode.trim(), subtotal, itemsPayload);
      if (res.error) {
        setVoucherError(res.message);
        setAppliedVoucher(null);
        return;
      }

      // 🎁 Xử lý UC-75: Mua X tặng Y - Tự động thêm quà tặng vào danh sách thanh toán nếu chưa có
      if (res.ruleType === 'BUY_X_GET_Y' && res.giftReward) {
        const gift = res.giftReward;
        const missingQty = gift.missingGiftQty || 0;

        if (missingQty > 0) {
          if (gift.isSameMedicine) {
            // Mua X tặng X: Tăng số lượng thuốc X thêm số lượng quà tặng
            currentItems = currentItems.map(it => {
              if (String(it.medicineId || it.id || it._id) === String(gift.medicineId)) {
                return { ...it, quantity: Number(it.quantity || 1) + missingQty };
              }
              return it;
            });
          } else {
            // Mua X tặng Y: Thêm sản phẩm quà tặng Y vào giỏ
            const medInfo = await medicineService.getMedicineById(gift.medicineId).catch(() => null);
            const giftPrice = medInfo?.price || 0;
            currentItems.push({
              id: gift.medicineId,
              _id: gift.medicineId,
              medicineId: gift.medicineId,
              name: gift.medicineName || medInfo?.name || t("alert.defaultGiftName"),
              price: giftPrice,
              quantity: missingQty,
              unit: medInfo?.unit || t("alert.defaultUnit"),
              isGiftItem: true,
            });
          }

          // Cập nhật lại giỏ hàng và re-validate voucher để nhận chiết khấu 100% quà tặng ngay lập tức
          setCartItems(currentItems);
          localStorage.setItem("customer_cart", JSON.stringify(currentItems));
          const updatedSubtotal = currentItems.reduce((acc, item) => acc + item.price * (Number(item.quantity) || 0), 0);
          const updatedItemsPayload = currentItems.map((it: any) => ({
            medicineId: String(it.medicineId || it.id || it._id),
            medicineName: it.name || it.medicineName || "",
            quantity: Number(it.quantity || 1),
            price: Number(it.price || it.salePrice || 0),
          }));
          res = await voucherService.validateVoucher(voucherCode.trim(), updatedSubtotal, updatedItemsPayload);
        }
      }

      setAppliedVoucher(res);
      setVoucherError("");
    } catch (err: any) {
      const msg = getLocalizedErrorMessage(err, "checkout:alert.voucherError");
      setVoucherError(msg);
      setAppliedVoucher(null);
    } finally {
      setIsValidatingVoucher(false);
    }
  };

  const handleRemoveVoucher = () => {
    // Thu hồi các sản phẩm quà tặng nếu có
    if (appliedVoucher?.giftReward) {
      const gift = appliedVoucher.giftReward;
      if (gift.isSameMedicine) {
        const giftQty = gift.quantity || 1;
        const reverted = cartItems.map(it => {
          if (String(it.medicineId || it.id || it._id) === String(gift.medicineId)) {
            const nextQty = Math.max(1, Number(it.quantity) - giftQty);
            return { ...it, quantity: nextQty };
          }
          return it;
        });
        setCartItems(reverted);
        localStorage.setItem("customer_cart", JSON.stringify(reverted));
      } else {
        const filtered = cartItems.filter(it => !it.isGiftItem && String(it.medicineId || it.id || it._id) !== String(gift.medicineId));
        setCartItems(filtered);
        localStorage.setItem("customer_cart", JSON.stringify(filtered));
      }
    }
    setAppliedVoucher(null);
    setVoucherCode("");
    setVoucherError("");
    localStorage.removeItem("applied_voucher");
  };

  const subtotal = cartItems.reduce((acc, item) => acc + item.price * (Number(item.quantity) || 0), 0);
  const memberDiscount = Math.round(subtotal * 0.05);
  const voucherDiscount = appliedVoucher ? appliedVoucher.discount : 0;
  
  // 1 point = 1 VND
  const pointsDiscount = usePoints ? Math.min(redeemedPoints, Math.max(0, subtotal - memberDiscount - voucherDiscount)) : 0;
  
  const vat = Math.round(Math.max(0, subtotal - memberDiscount - voucherDiscount - pointsDiscount) * 0.08);
  const total = Math.max(0, subtotal - memberDiscount - voucherDiscount - pointsDiscount + vat);
  const earnedPoints = Math.round(total / 100);

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const rxItems = cartItems.filter(isPrescriptionMedicine);
    if (rxItems.length > 0) {
      showAlert(
        t("alert.rxBlockedMessage", { names: rxItems.map(i => i.name).join(", ") }),
        t("alert.rxBlockedTitle")
      );
      return;
    }
      if (!fullname.trim() || !phone.trim() || !address.trim()) {
        showAlert(t("alert.missingShipping"));
        return;
      }

      if (fullname.trim().length < 2) {
        showAlert(t("alert.nameTooShort"));
        return;
      }

      const phoneRegex = /^(84|0[3|5|7|8|9])[0-9]{8}$/;
      if (!phoneRegex.test(phone.trim())) {
        showAlert(t("alert.invalidPhone"));
        return;
      }

      if (address.trim().length < 5) {
        showAlert(t("alert.addressTooShort"));
        return;
      }

      setIsSubmitting(true);
      setPaymentError("");

      try {
        const payload = {
          patientName: fullname,
          patientPhone: phone,
          patientEmail: loyaltyInfo?.email || undefined,
          shippingAddress: address,
          paymentMethod: paymentMethod,
          totalAmount: total,
          type: "ONLINE",
          branchId: "CENTRAL_WH", // Bắt buộc xuất kho từ Kho Tổng CENTRAL_WH cho đơn mua online
          voucherCode: appliedVoucher ? appliedVoucher.code : undefined,
          redeemedPoints: usePoints ? redeemedPoints : 0,
          items: cartItems.map(it => ({
            medicineId: String(it.medicineId || it.id || it._id),
            name: it.name,
            quantity: Number(it.quantity || 1),
            price: Number(it.price || 0),
            unit: it.unit || "Hộp",
          }))
        };

        const result = await orderService.createOrder(payload);

        setIsSubmitting(false);
        window.dispatchEvent(new Event("loyaltyUpdated"));

        if (paymentMethod === "QR_PAY" && result.checkoutUrl) {
          // Show PayOS Modal instead of redirecting
          setPayosCheckoutUrl(result.checkoutUrl);
          setPayosQrCode(result.qrCode || "");
          setPayosOrderCode(result.orderCode);
          setShowPayOSModal(true);
          setPayosPolling(true);
        } else {
          // Cash or card payment completes instantly
          setOrderId(`SP-ORD-${result.orderCode || Math.floor(100000 + Math.random() * 900000)}`);
          setShowSuccessModal(true);

          // Clear cart
          clearAllCarts();
        }
      } catch (err: any) {
        setIsSubmitting(false);
        const msg = getLocalizedErrorMessage(err, "checkout:alert.submitError");
        showAlert(msg);
      }
    };


    const hasRxItems = cartItems.some(isPrescriptionMedicine);

    return (
      <div className="flex flex-col gap-6 flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 animate-fade-in relative">
        {/* Premium Hero Banner (Đồng bộ format như CustomerShop.tsx) */}
        <div className="relative rounded-[28px] overflow-hidden bg-gradient-to-br from-slate-900 via-blue-950 to-blue-900 text-white p-8 sm:p-10 shadow-xl border border-white/5">
          <div className="absolute top-0 right-0 w-[450px] h-[450px] bg-gradient-to-tr from-blue-500/20 via-sky-400/15 to-sky-500/10 rounded-full blur-[100px] pointer-events-none"></div>

          <div className="relative z-10 max-w-3xl flex flex-col gap-4">
            <span className="px-4 py-1.5 bg-blue-500/10 border border-blue-500/20 rounded-full text-[10px] font-black tracking-widest uppercase self-start text-blue-400 flex items-center gap-2">
              <ClipboardList size={14} className="text-blue-400" />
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
                <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider">{t("hero.itemCountLabel")}</span>
                <span className="text-lg sm:text-xl font-black text-white mt-0.5">{t("hero.itemCountValue", { count: cartItems.length })}</span>
              </div>
              <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/10 flex flex-col">
                <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider">{t("hero.pointsAvailableLabel")}</span>
                <span className="text-lg sm:text-xl font-black text-amber-300 mt-0.5">{t("hero.pointsValue", { points: formatNumber(availablePoints || 0, currentLng) })}</span>
              </div>
              <div className="bg-white/10 backdrop-blur-md rounded-2xl p-3 border border-white/10 flex flex-col col-span-2 sm:col-span-1">
                <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider">{t("hero.totalLabel")}</span>
                <span className="text-lg sm:text-xl font-black text-sky-300 mt-0.5">{formatVND(total, currentLng)}</span>
              </div>
            </div>
          </div>
        </div>

        {checkingPayment && (
          <div className="bg-white border border-slate-200 rounded-[24px] p-16 flex flex-col items-center justify-center text-center">
            <Loader2 size={44} className="animate-spin text-emerald-600 mb-4" />
            <h3 className="font-bold text-slate-700 text-md">{t("verifying.title")}</h3>
            <p className="text-slate-400 text-xs mt-1.5 max-w-xs">
              {t("verifying.desc")}
            </p>
          </div>
        )}

        {paymentError && (
          <div className="bg-red-50 border border-red-200 text-red-700 p-4.5 rounded-2xl font-bold text-xs uppercase flex items-center gap-3">
            <XCircle className="text-red-500 shrink-0" size={18} />
            <span>{paymentError}</span>
            <button onClick={() => setPaymentError("")} className="ml-auto text-red-400 hover:text-red-700 text-[16px]">×</button>
          </div>
        )}

        {!checkingPayment && (cartItems.length > 0 || showSuccessModal) ? (
          <div className="flex flex-col xl:flex-row gap-8 items-start">
            {/* Left: Form Giao Hàng */}
            <div className="flex-1 w-full bg-white border border-slate-200 rounded-[20px] p-6 shadow-sm">
              {hasRxItems && (
                <div className="bg-rose-50 border-2 border-rose-300 rounded-2xl p-4 flex items-start gap-3 text-rose-950 mb-5 animate-fade-in">
                  <ShieldAlert size={22} className="text-rose-600 shrink-0 mt-0.5" />
                  <div className="text-xs space-y-1">
                    <p className="font-extrabold uppercase tracking-wide text-rose-900">
                      {t("rxWarning.title")}
                    </p>
                    <p className="text-rose-800 leading-relaxed">
                      {t("rxWarning.prefix")} <Link to="/customer/cart" className="underline font-bold text-rose-950">{t("rxWarning.backLink")}</Link> {t("rxWarning.suffix")}
                    </p>
                  </div>
                </div>
              )}
              <h3 className="font-black text-slate-800 text-sm uppercase tracking-wider mb-5 pb-2 border-b border-slate-100">
                {t("shipping.sectionTitle")}
              </h3>

              <form onSubmit={handleSubmitOrder} className="flex flex-col gap-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1.5 uppercase">{t("shipping.nameLabel")}</label>
                    <input
                      type="text"
                      required
                      placeholder={t("shipping.namePlaceholder")}
                      value={fullname}
                      onChange={(e) => setFullname(e.target.value)}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:outline-none focus:border-[#0d6efd] transition-all"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1.5 uppercase">{t("shipping.phoneLabel")}</label>
                    <input
                      type="tel"
                      required
                      placeholder="0905 xxx xxx"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:outline-none focus:border-[#0d6efd] transition-all"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-400 mb-1.5 uppercase">{t("shipping.addressLabel")}</label>
                  <textarea
                    required
                    rows={3}
                    placeholder={t("shipping.addressPlaceholder")}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:outline-none focus:border-[#0d6efd] transition-all resize-none"
                  />
                </div>

                {/* Payment Methods */}
                <div className="mt-4">
                  <h3 className="font-black text-slate-800 text-sm uppercase tracking-wider mb-4 pb-2 border-b border-slate-100">
                    {t("payment.sectionTitle")}
                  </h3>
                  <div className="grid grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("CASH")}
                      className={`flex flex-col items-center justify-center gap-2 py-4 rounded-xl border-2 transition-all relative ${paymentMethod === "CASH"
                        ? "border-[#0d6efd] bg-[#f2f3ff] text-[#0d6efd] font-bold"
                        : "border-slate-200 text-slate-500 hover:bg-slate-50"
                        }`}
                    >
                      <Banknote size={20} />
                      <span className="text-[11px] uppercase tracking-wider font-extrabold">{t("payment.cod")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPaymentMethod("CARD")}
                      className={`flex flex-col items-center justify-center gap-2 py-4 rounded-xl border-2 transition-all relative ${paymentMethod === "CARD"
                        ? "border-[#0d6efd] bg-[#f2f3ff] text-[#0d6efd] font-bold"
                        : "border-slate-200 text-slate-500 hover:bg-slate-50"
                        }`}
                    >
                      <CreditCard size={20} />
                      <span className="text-[11px] uppercase tracking-wider font-extrabold">{t("payment.card")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPaymentMethod("QR_PAY")}
                      className={`flex flex-col items-center justify-center gap-2 py-4 rounded-xl border-2 transition-all relative ${paymentMethod === "QR_PAY"
                        ? "border-[#0d6efd] bg-[#f2f3ff] text-[#0d6efd] font-bold"
                        : "border-slate-200 text-slate-500 hover:bg-slate-50"
                        }`}
                    >
                      <QrCode size={20} />
                      <span className="text-[11px] uppercase tracking-wider font-extrabold">{t("payment.qr")}</span>
                    </button>
                  </div>
                </div>

                {/* Form submit button */}
                <button
                  type="submit"
                  disabled={isSubmitting || hasRxItems}
                  className={`w-full mt-6 font-black text-xs uppercase tracking-wider py-4 rounded-xl shadow-md transition-all ${
                    hasRxItems
                      ? "bg-slate-200 text-slate-400 border border-slate-300 cursor-not-allowed shadow-none"
                      : "bg-[#0d6efd] hover:bg-[#0a58ca] disabled:bg-slate-100 disabled:text-slate-400 text-white active:scale-98 cursor-pointer"
                  }`}
                >
                  {hasRxItems ? (
                    <span className="flex items-center justify-center gap-1.5 text-rose-600">
                      <ShieldAlert size={16} /> {t("payment.submitRxBlocked")}
                    </span>
                  ) : isSubmitting ? (
                    t("payment.submitting")
                  ) : (
                    t("payment.submitBtn")
                  )}
                </button>
              </form>
            </div>

            {/* Right: Order summary */}
            <div className="w-full xl:w-[380px] shrink-0 lg:sticky lg:top-24 flex flex-col gap-6">
              <div className="bg-white border border-slate-200 rounded-[20px] p-6 shadow-sm flex flex-col gap-4">
                <h3 className="font-black text-slate-800 text-xs uppercase tracking-wider border-b border-slate-100 pb-3">{t("summary.title")}</h3>

                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 pr-1 flex flex-col gap-3">
                  {cartItems.map((item, index) => (
                    <div key={`${item.id}-${index}`} className="flex justify-between items-start pt-3 first:pt-0">
                      <div className="max-w-[70%]">
                        <span className="font-extrabold text-slate-900 text-xs line-clamp-1 flex items-center gap-1.5">
                          {item.name}
                          {item.isGiftItem && (
                            <span className="bg-sky-100 text-sky-800 text-[9px] px-1.5 py-0.5 rounded font-black tracking-wide shrink-0">
                              {t("summary.giftBadge")}
                            </span>
                          )}
                        </span>
                        <span className="text-[10px] text-slate-400 font-bold block mt-0.5">{t("summary.itemMeta", { qty: item.quantity, unit: item.unit ? translateUnit(item.unit, currentLng) : t("alert.defaultUnit"), price: formatVND(item.price, currentLng) })}</span>
                      </div>
                      <span className="font-bold text-xs text-slate-800">{formatVND(item.price * item.quantity, currentLng)}</span>
                    </div>
                  ))}
                </div>

                {/* Voucher Box */}
                <div className="border-t border-slate-100 pt-4 flex flex-col gap-2">
                  <span className="text-[11px] font-bold text-slate-400 uppercase">{t("summary.voucherLabel")}</span>
                  {appliedVoucher ? (
                    <div className="flex items-center justify-between bg-sky-50 border border-sky-150 p-2.5 rounded-xl text-xs font-semibold text-sky-800">
                      <div>
                        {t("summary.appliedCode")} <span className="font-extrabold uppercase">{appliedVoucher.code}</span>
                        <span className="block text-[10px] text-sky-600 mt-0.5">{t("summary.discountAmount", { amount: formatVND(appliedVoucher.discount, currentLng) })}</span>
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
                        placeholder={t("summary.voucherPlaceholder")}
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
                        {isValidatingVoucher ? "..." : t("summary.apply")}
                      </button>
                    </div>
                  )}
                  {voucherError && (
                    <span className="text-[10px] font-bold text-rose-600 uppercase mt-0.5">{voucherError}</span>
                  )}

                  {/* Loyalty Points Panel */}
                  {availablePoints > 0 && (
                    <div className="mt-4 pt-3 border-t border-slate-100 flex flex-col gap-2.5">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={usePoints}
                          onChange={(e) => {
                            setUsePoints(e.target.checked);
                            if (e.target.checked) {
                              const maxRedeem = Math.floor((subtotal - memberDiscount - voucherDiscount) * 0.5);
                              setRedeemedPoints(Math.min(availablePoints, maxRedeem));
                            } else {
                              setRedeemedPoints(0);
                            }
                          }}
                          className="rounded border-slate-350 text-[#0d6efd] focus:ring-[#0d6efd] w-4 h-4 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-slate-700">{t("summary.usePoints", { tier: loyaltyInfo?.tier || "Bronze" })}</span>
                      </label>
                      
                      {usePoints && (
                        <div className="flex flex-col gap-1.5 pl-6">
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min={0}
                              max={Math.floor((subtotal - memberDiscount - voucherDiscount) * 0.5)}
                              value={redeemedPoints}
                              onChange={(e) => {
                                const maxRedeem = Math.floor((subtotal - memberDiscount - voucherDiscount) * 0.5);
                                const pts = Math.min(availablePoints, maxRedeem, Number(e.target.value));
                                setRedeemedPoints(pts);
                              }}
                              className="w-28 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold focus:outline-none focus:border-[#0d6efd] focus:bg-white transition-all"
                            />
                            <span className="text-xs font-bold text-slate-500">
                              {t("summary.pointsLimit", { points: formatNumber(availablePoints, currentLng), amount: formatVND(redeemedPoints, currentLng) })}
                            </span>
                          </div>
                          <span className="text-[10px] text-slate-400 font-bold">
                            {t("summary.pointsMaxNote", { points: formatNumber(Math.floor((subtotal - memberDiscount - voucherDiscount) * 0.5), currentLng) })}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="border-t border-slate-150 pt-4 mt-2 flex flex-col gap-2 text-xs font-semibold text-slate-500">
                  <div className="flex justify-between items-center">
                    <span>{t("summary.subtotal")}</span>
                    <span className="font-bold text-slate-900">{formatVND(subtotal, currentLng)}</span>
                  </div>
                  <div className="flex justify-between items-center text-[#ba1a1a]">
                    <span>{t("summary.vipDiscount")}</span>
                    <span className="font-bold">-{formatVND(memberDiscount, currentLng)}</span>
                  </div>
                  {appliedVoucher && (
                    <div className="flex justify-between items-center text-[#ba1a1a]">
                      <span>{t("summary.voucherDiscount", { code: appliedVoucher.code })}</span>
                      <span className="font-bold">-{formatVND(voucherDiscount, currentLng)}</span>
                    </div>
                  )}
                  {usePoints && redeemedPoints > 0 && (
                    <div className="flex justify-between items-center text-[#ba1a1a]">
                      <span>{t("summary.redeemedPoints")}</span>
                      <span className="font-bold">-{formatVND(redeemedPoints, currentLng)}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center">
                    <span>{t("summary.vat")}</span>
                    <span className="font-bold text-slate-900">{formatVND(vat, currentLng)}</span>
                  </div>
                  <div className="flex justify-between items-center text-sky-600 font-bold">
                    <span>{t("summary.earnedPoints")}</span>
                    <span>{t("summary.earnedPointsValue", { points: formatNumber(earnedPoints, currentLng) })}</span>
                  </div>
                  <div className="flex justify-between items-end border-t border-slate-100 pt-3.5 mt-1">
                    <span className="text-slate-900 font-black uppercase tracking-wider text-[11px] pb-0.5">{t("summary.total")}</span>
                    <span className="text-xl font-black text-[#0d6efd] tracking-tight">{formatVND(total, currentLng)}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-[24px] p-16 flex flex-col items-center justify-center text-center">
            <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center text-slate-300 border border-slate-100 mb-4">
              <ShoppingBag size={28} />
            </div>
            <h3 className="font-bold text-slate-700 text-md">{t("empty.title")}</h3>
            <p className="text-slate-400 text-xs mt-1.5 max-w-xs">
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

        {/* SUCCESS MODAL / INVOICE PREVIEW */}
        {showSuccessModal && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4">
            <div className="bg-white rounded-[24px] border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden flex flex-col transform transition-all duration-300">
              <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <h3 className="font-black text-slate-900 text-md flex items-center gap-2 uppercase tracking-wide">
                  <CheckCircle2 className="text-sky-500" /> {t("success.title")}
                </h3>
                <button onClick={() => { setShowSuccessModal(false); navigate("/customer/shop"); }} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <XCircle size={22} />
                </button>
              </div>

              <div className="p-6 flex flex-col gap-5 overflow-y-auto max-h-[68vh] scrollbar-hide">
                <div className="text-center text-xs font-semibold text-slate-500">
                  {t("success.orderCodePrefix")} <span className="font-black text-slate-900">{orderId}</span>{t("success.orderCodeSuffix")}
                </div>

                {/* Premium Print Invoice mock */}
                <div className="border border-slate-200 rounded-2xl p-5 bg-slate-50/50 shadow-inner font-mono text-[11px] text-slate-700 flex flex-col gap-3">
                  <div className="text-center border-b border-slate-200 pb-3">
                    <div className="font-bold text-[14px] text-slate-900 uppercase">{t("success.pharmacyName")}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">{t("success.pharmacyAddress")}</div>
                    <div className="text-[10px] text-slate-500">{t("success.pharmacyPhone")}</div>
                  </div>

                  <div className="flex flex-col gap-1 border-b border-slate-200 pb-3">
                    <div className="flex justify-between">
                      <span>{t("success.orderIdLabel")}</span>
                      <span className="font-bold">{orderId}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>{t("success.dateLabel")}</span>
                      <span>{formatDateTime(new Date(), currentLng)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>{t("success.receiverLabel")}</span>
                      <span className="font-bold uppercase">{fullname}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>{t("success.phoneLabel")}</span>
                      <span>{phone}</span>
                    </div>
                    <div className="flex justify-between flex-wrap gap-x-4">
                      <span>{t("success.addressLabel")}</span>
                      <span className="text-right flex-1 truncate">{address}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>{t("success.paymentLabel")}</span>
                      <span className="font-bold text-[#0d6efd]">{paymentMethod === "CASH" ? t("payment.cod") : paymentMethod === "CARD" ? t("payment.card") : t("payment.qr")}</span>
                    </div>
                  </div>

                  {/* Items */}
                  <div>
                    <div className="font-bold border-b border-slate-200 pb-1 mb-2 uppercase">{t("success.itemsHeading")}</div>
                    <div className="space-y-2">
                      {cartItems.map((it: any, index: number) => (
                        <div key={it.id || it.medicineId || index} className="flex justify-between items-center font-bold text-slate-900 text-xs">
                          <span>{it.name} ({it.quantity} {it.unit ? translateUnit(it.unit, currentLng) : it.unit})</span>
                          <span>{formatVND(it.price * it.quantity, currentLng)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-slate-200 pt-3 flex flex-col gap-1.5">
                    <div className="flex justify-between text-slate-500">
                      <span>{t("success.subtotalLabel")}</span>
                      <span>{formatVND(subtotal, currentLng)}</span>
                    </div>
                    <div className="flex justify-between text-[#ba1a1a]">
                      <span>{t("success.memberDiscountLabel")}</span>
                      <span>-{formatVND(memberDiscount, currentLng)}</span>
                    </div>
                    {appliedVoucher && (
                      <div className="flex justify-between text-[#ba1a1a]">
                        <span>{t("success.voucherDiscountLabel", { code: appliedVoucher.code })}</span>
                        <span>-{formatVND(voucherDiscount, currentLng)}</span>
                      </div>
                    )}
                    {usePoints && redeemedPoints > 0 && (
                      <div className="flex justify-between text-[#ba1a1a]">
                        <span>{t("success.redeemedPointsLabel")}</span>
                        <span>-{formatVND(redeemedPoints, currentLng)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-500">
                      <span>{t("success.vatLabel")}</span>
                      <span>{formatVND(vat, currentLng)}</span>
                    </div>
                    <div className="flex justify-between text-sky-600 font-bold">
                      <span>{t("success.earnedPointsLabel")}</span>
                      <span>{t("summary.earnedPointsValue", { points: formatNumber(earnedPoints, currentLng) })}</span>
                    </div>
                    <div className="flex justify-between font-black text-slate-900 text-xs border-t border-slate-250 pt-2">
                      <span>{t("success.totalLabel")}</span>
                      <span className="text-[#0d6efd] text-sm">{formatVND(total, currentLng)}</span>
                    </div>
                  </div>

                  {/* QR Đánh giá nhận điểm thưởng */}
                  <div className="mt-2 pt-2 border-t border-dashed border-slate-300 flex flex-col items-center justify-center text-center gap-1.5 bg-blue-50/40 p-2.5 rounded-xl border border-blue-100 print:bg-white print:border-black">
                    <div className="text-[11px] font-bold text-[#0d6efd] print:text-black uppercase">
                      {t("success.rewardTitle")}
                    </div>
                    <img 
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${encodeURIComponent(
                        `${window.location.origin}/feedback/${orderId || ""}`
                      )}`}
                      alt="QR Feedback" 
                      className="w-[85px] h-[85px] object-contain bg-white p-1 rounded border border-slate-200"
                    />
                    <div className="text-[10px] text-slate-600 print:text-black">
                      {t("success.rewardDescPrefix")} <span className="font-bold text-sky-600">{t("success.rewardDescHighlight")}</span> {t("success.rewardDescSuffix")}
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-6 py-5 border-t border-slate-100 flex gap-2">
                <button
                  onClick={() => { setShowSuccessModal(false); navigate(`/feedback/${orderId || ""}`); }}
                  className="flex-1 py-3 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl flex items-center justify-center gap-1 shadow"
                >
                  {t("success.reviewBtn")}
                </button>
                <button
                  onClick={() => window.print()}
                  className="px-4 py-3 bg-[#0d6efd] hover:bg-[#0a58ca] text-white font-bold text-xs uppercase tracking-wider rounded-xl flex items-center justify-center gap-1.5 shadow"
                >
                  <Printer size={15} /> {t("success.printBtn")}
                </button>
                <button
                  onClick={() => { setShowSuccessModal(false); navigate("/customer/orders"); }}
                  className="px-4 py-3 bg-blue-50 hover:bg-blue-100 text-[#0d6efd] font-bold text-xs uppercase tracking-wider rounded-xl border border-blue-200 transition-all cursor-pointer"
                >
                  {t("success.viewOrdersBtn")}
                </button>
                <button
                  onClick={() => { setShowSuccessModal(false); navigate("/customer/shop"); }}
                  className="px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs uppercase tracking-wider rounded-xl cursor-pointer"
                >
                  {t("success.backToShopBtn")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* PAYOS MODAL FOR DIRECT CUSTOMER QR PAY */}
        {showPayOSModal && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4">
            <div className="bg-white rounded-[24px] border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden flex flex-col transform transition-all duration-300">
              <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <h3 className="font-black text-slate-900 text-md flex items-center gap-2 uppercase tracking-wide">
                  <QrCode className="text-[#0d6efd]" /> {t("qrModal.title")}
                </h3>
                <button onClick={() => { setShowPayOSModal(false); setPayosPolling(false); }} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <XCircle size={22} />
                </button>
              </div>

              <div className="p-6 flex flex-col gap-5 items-center text-center">
                <div className="text-xs font-bold text-slate-500">
                  {t("qrModal.descPrefix")} <span className="text-sm font-black text-[#0d6efd]">{formatVND(total, currentLng)}</span>.
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl shadow-inner flex items-center justify-center">
                  <VietQRCode
                    value={payosQrCode || payosCheckoutUrl}
                    size={224}
                    alt="VietQR PayOS"
                    enableI18n={true}
                  />
                </div>

                <div className="text-[10px] text-slate-400 font-semibold flex flex-col items-center gap-1.5 justify-center">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 bg-sky-500 rounded-full animate-ping"></span>
                    {t("qrModal.waiting")}
                  </div>
                  <div className="mt-1 font-bold text-rose-500 text-xs bg-rose-50 px-3 py-1 rounded-full border border-rose-100">
                    {t("qrModal.expiresIn", { time: `${Math.floor(payosTimeLeft / 60).toString().padStart(2, '0')}:${(payosTimeLeft % 60).toString().padStart(2, '0')}` })}
                  </div>
                </div>
              </div>

              <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex gap-3">
                <button
                  onClick={checkManualPayment}
                  className="flex-1 py-3 bg-[#0d6efd] hover:bg-[#0a58ca] text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all shadow"
                >
                  {t("qrModal.checkBtn")}
                </button>
                <button
                  onClick={() => { setShowPayOSModal(false); setPayosPolling(false); }}
                  className="px-4 py-3 bg-slate-150 hover:bg-slate-200 text-slate-600 font-bold text-xs uppercase tracking-wider rounded-xl transition-all"
                >
                  {t("qrModal.closeBtn")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Premium Generic Alert Modal */}
        {alertModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-fade-in">
            <div className="bg-white rounded-3xl p-8 max-w-sm w-full shadow-2xl border border-slate-100 flex flex-col items-center text-center animate-scale-up">
              <div className="w-16 h-16 rounded-2xl bg-blue-50 text-[#0d6efd] flex items-center justify-center mb-5 border border-blue-100 shadow-inner animate-pulse">
                <ClipboardList size={28} />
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
