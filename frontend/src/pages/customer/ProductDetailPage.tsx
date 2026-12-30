// ProductDetailPage.tsx - Trang Chi Tiết Sản Phẩm Dược Phẩm Đồng Bộ Chuẩn Long Châu (Issue #267)
import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getLocalizedErrorMessage } from '../../i18n/errorMessage';
import { translateCategory, translateUnit } from '../../i18n/medicineLocalization';
import {
  Loader2,
  ChevronRight,
  AlertCircle,
  Home,
  ShoppingBag,
  Sparkles,
  Package,
} from 'lucide-react';
import { medicineService } from '../../services/inventory/medicine.service';
import { cartService } from '../../services/sales/cart.service';
import { useWishlist } from '../../hooks/useWishlist';
import { ProductDetailView } from '../../components/customer/ProductDetailView';
import { MedicineCard } from '../../components/MedicineCard';

export const ProductDetailPage: React.FC = () => {
  const { t, i18n } = useTranslation('product');
  const currentLng = i18n.resolvedLanguage || i18n.language || 'vi';
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isInWishlist, toggleWishlist } = useWishlist();

  const [medicine, setMedicine] = useState<any | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [addedItems, setAddedItems] = useState<{ [key: string]: boolean }>({});
  const [relatedMedicines, setRelatedMedicines] = useState<any[]>([]);
  const [loadingRelated, setLoadingRelated] = useState<boolean>(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'warning' | 'error' } | null>(null);

  // Hiển thị toast thông báo nội bộ (Tuyệt đối không dùng alert của trình duyệt)
  const showToast = (message: string, type: 'success' | 'warning' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  // Nạp thông tin sản phẩm từ API
  useEffect(() => {
    if (!id) return;
    let isMounted = true;
    setLoading(true);
    setError(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    medicineService
      .getMedicineById(id)
      .then((data) => {
        if (!isMounted) return;
        if (!data) {
          setError(t('detail.notFoundError'));
        } else {
          setMedicine(data);
          // Cập nhật title trình duyệt
          document.title = `${data.name} | ABC Pharmacy`;

          // Tải các sản phẩm tương tự cùng danh mục
          if (data.category) {
            setLoadingRelated(true);
            medicineService
              .getMedicines({
                category: data.category,
                limit: 6,
                bypassAiSearch: true,
                directDb: true,
              })
              .then((res) => {
                if (!isMounted) return;
                const filtered = (res?.data || []).filter(
                  (m: any) => (m.id || m._id) !== (data.id || data._id),
                );
                setRelatedMedicines(filtered.slice(0, 4));
              })
              .catch(() => {})
              .finally(() => {
                if (isMounted) setLoadingRelated(false);
              });
          }
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setError(getLocalizedErrorMessage(err, 'product:detail.loadError'));
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [id]);

  // Xử lý thêm vào giỏ hàng
  const handleAddToCart = async (med: any, quantity: number = 1, unit?: string) => {
    const medId = med.id || med._id;
    try {
      await cartService.addProduct(med, quantity);
      setAddedItems((prev) => ({ ...prev, [medId]: true }));
      showToast(t('detail.addedToast', { qty: quantity, unit: (unit || med.unit) ? translateUnit(unit || med.unit, currentLng) : t('detail.defaultUnit') }), 'success');
      setTimeout(() => {
        setAddedItems((prev) => ({ ...prev, [medId]: false }));
      }, 2000);
    } catch (err: any) {
      showToast(getLocalizedErrorMessage(err, 'product:detail.addToCartError'), 'warning');
    }
  };

  // Xử lý Mua Ngay
  const handleBuyNow = async (med: any, quantity: number = 1, unit?: string) => {
    await handleAddToCart(med, quantity, unit);
    navigate('/customer/cart');
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-32 gap-3 flex-1 text-center">
        <Loader2 size={40} className="animate-spin text-emerald-600" />
        <span className="text-xs font-black uppercase text-slate-400 tracking-widest">
          {t('detail.loading')}
        </span>
      </div>
    );
  }

  if (error || !medicine) {
    return (
      <div className="flex flex-col items-center justify-center py-20 px-4 text-center max-w-md mx-auto flex-1 space-y-4">
        <div className="w-16 h-16 rounded-3xl bg-rose-50 text-rose-500 border border-rose-100 flex items-center justify-center">
          <AlertCircle size={32} />
        </div>
        <h2 className="text-xl font-black text-slate-800">{t('detail.notFoundTitle')}</h2>
        <p className="text-xs text-slate-500 leading-relaxed">
          {error || t('detail.notFoundDesc')}
        </p>
        <div className="flex gap-3 pt-2">
          <Link
            to="/customer/shop"
            className="px-5 py-2.5 rounded-xl bg-[#0057cd] text-white font-bold text-xs hover:bg-[#0047a5] transition-all"
          >
            {t('detail.backToShop')}
          </Link>
          <Link
            to="/"
            className="px-5 py-2.5 rounded-xl bg-slate-100 text-slate-700 font-bold text-xs hover:bg-slate-200 transition-all"
          >
            {t('detail.backToHome')}
          </Link>
        </div>
      </div>
    );
  }

  const medId = medicine.id || medicine._id;

  return (
    <div className="flex flex-col gap-6 w-full animate-in fade-in duration-200">
      {/* Toast thông báo nội bộ */}
      {toast && (
        <div
          className={`fixed top-20 right-6 z-[120] text-xs font-bold px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-2 animate-in slide-in-from-top-3 ${
            toast.type === 'error' || toast.type === 'warning'
              ? 'bg-rose-950 text-white border-rose-800'
              : 'bg-slate-900 text-white border-slate-700'
          }`}
        >
          {toast.type === 'error' || toast.type === 'warning' ? (
            <AlertCircle size={16} className="text-amber-400 shrink-0" />
          ) : (
            <ShoppingBag size={16} className="text-emerald-400 shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 1. BREADCRUMBS NAVIGATION (CHUẨN LONG CHÂU) */}
      {/* ========================================================================= */}
      <nav className="flex items-center gap-2 text-xs font-semibold text-slate-500 overflow-x-auto whitespace-nowrap no-scrollbar py-1">
        <Link to="/" className="text-[#0057cd] hover:underline flex items-center gap-1">
          <Home size={13} />
          <span>{t('detail.home')}</span>
        </Link>
        <ChevronRight size={13} className="text-slate-300 shrink-0" />

        <Link to="/customer/shop" className="text-[#0057cd] hover:underline">
          {t('detail.catalogBreadcrumb')}
        </Link>
        <ChevronRight size={13} className="text-slate-300 shrink-0" />

        {medicine.category && (
          <>
            <Link
              to={`/customer/shop?category=${encodeURIComponent(medicine.category)}`}
              className="text-[#0057cd] hover:underline"
            >
              {translateCategory(medicine.category, currentLng)}
            </Link>
            <ChevronRight size={13} className="text-slate-300 shrink-0" />
          </>
        )}

        <span className="text-slate-800 font-bold truncate max-w-xs sm:max-w-md">
          {medicine.name}
        </span>
      </nav>

      {/* ========================================================================= */}
      {/* 2. REUSABLE PRODUCT DETAIL VIEW (CHUẨN LONG CHÂU 100%) */}
      {/* ========================================================================= */}
      <ProductDetailView
        medicine={medicine}
        onAddToCart={handleAddToCart}
        onBuyNow={handleBuyNow}
        isAdded={!!addedItems[medId]}
        isWishlisted={isInWishlist(medId)}
        onToggleWishlist={toggleWishlist}
      />

      {/* ========================================================================= */}
      {/* 3. KHỐI SẢN PHẨM TƯƠNG TỰ CÙNG DANH MỤC (RECOMMENDED CAROUSEL) */}
      {/* ========================================================================= */}
      {relatedMedicines.length > 0 && (
        <section className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-sm space-y-5 text-left mt-2">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-xl bg-blue-50 text-[#0057cd] border border-blue-100">
                <Sparkles size={18} />
              </span>
              <div>
                <h3 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                  {t('detail.relatedTitle')}
                </h3>
                <p className="text-xs text-slate-500 font-medium">
                  {t('detail.relatedSubtitle', { category: translateCategory(medicine.category, currentLng) })}
                </p>
              </div>
            </div>

            <Link
              to={`/customer/shop?category=${encodeURIComponent(medicine.category || '')}`}
              className="text-xs font-black text-[#0057cd] hover:underline hidden sm:inline-flex items-center gap-1"
            >
              <span>{t('detail.viewAll')}</span>
              <ChevronRight size={14} />
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {relatedMedicines.map((relMed) => {
              const relId = relMed.id || relMed._id;
              return (
                <MedicineCard
                  key={relId}
                  med={relMed}
                  added={!!addedItems[relId]}
                  isWishlisted={isInWishlist(relId)}
                  onToggleWishlist={toggleWishlist}
                  onClick={() => navigate(`/customer/product/${relId}`)}
                  onAddToCart={(m, qty) => handleAddToCart(m, qty)}
                  enableI18n={true}
                />
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};

