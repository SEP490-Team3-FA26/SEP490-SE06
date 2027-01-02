import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { appDialog } from '../../utils/feedback';
import { formatVND } from '../../i18n/format';
import { translateCategory, translateUnit } from '../../i18n/medicineLocalization';
import {
  Sparkles,
  Search,
  Trash2,
  ShoppingCart,
  Calendar,
  ShieldCheck,
  Tag,
  CheckCircle2,
  Clock,
  ArrowRight,
  Flame,
  Info,
} from 'lucide-react';
import {
  recommendationService,
  RecommendationData,
  RecommendedMedicine,
} from '../../services/recommendation/recommendation.service';
import { cartService } from '../../services/sales/cart.service';

interface Props {
  onSelectKeyword?: (keyword: string) => void;
  onAddToCart?: (medicine: RecommendedMedicine) => void;
  cartKeywords?: string[];
  excludeIds?: string[];
  className?: string;
}

export const PharmaSmartRecommender: React.FC<Props> = ({
  onSelectKeyword,
  onAddToCart,
  cartKeywords = [],
  excludeIds = [],
  className = '',
}) => {
  const { t, i18n } = useTranslation('shop');
  const currentLng = i18n.resolvedLanguage || i18n.language || 'vi';
  const [data, setData] = useState<RecommendationData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [appliedVoucher, setAppliedVoucher] = useState<string | null>(null);

  // Lấy thông tin user hiện tại nếu có đăng nhập
  const getUserInfo = () => {
    try {
      const userStr = localStorage.getItem('user');
      if (userStr) {
        const u = JSON.parse(userStr);
        return {
          phone: u.phone,
          userId: u.id || u._id,
        };
      }
    } catch (e) {}
    return { phone: undefined, userId: undefined };
  };

  // Chuẩn hóa key chuỗi ổn định để chỉ gọi lại API khi danh sách sản phẩm trong giỏ thực sự thay đổi
  const cartKeywordsKey = cartKeywords.filter(Boolean).slice(0, 10).join(',');
  const excludeIdsKey = excludeIds.filter(Boolean).slice(0, 30).join(',');

  const loadRecommendations = useCallback(async () => {
    try {
      setLoading(true);
      const { phone, userId } = getUserInfo();
      const res = await recommendationService.getRecommendationsForYou({
        phone,
        userId,
        cartKeywords: cartKeywordsKey ? cartKeywordsKey.split(',') : undefined,
        excludeIds: excludeIdsKey ? excludeIdsKey.split(',') : undefined,
      });
      setData(res);
    } catch (err) {
      console.warn('Lỗi khi tải gợi ý thông minh:', err);
    } finally {
      setLoading(false);
    }
  }, [cartKeywordsKey, excludeIdsKey]);

  useEffect(() => {
    loadRecommendations();
  }, [loadRecommendations]);

  const handleClearSearches = async () => {
    const confirmed = await appDialog.confirm({
      title: t('recommender.clearHistoryTitle'),
      message: t('recommender.clearHistoryMessage'),
      tone: 'danger',
      confirmText: t('recommender.clearAll'),
      cancelText: t('recommender.cancel'),
    });
    if (!confirmed) return;
    const { phone, userId } = getUserInfo();
    await recommendationService.clearRecentSearches({ phone, userId });
    loadRecommendations();
  };

  const handleAddToCart = async (item: RecommendedMedicine) => {
    setAddingId(item._id);
    if (onAddToCart) {
      onAddToCart(item);
    } else {
      try {
        await cartService.addProduct(item, 1);
      } catch (e) {
        console.error("Lỗi khi thêm sản phẩm gợi ý vào giỏ hàng:", e);
      }
    }
    setTimeout(() => setAddingId(null), 700);
  };

  const handleApplyVoucher = (voucherCode: string) => {
    localStorage.setItem('applied_voucher', voucherCode);
    setAppliedVoucher(voucherCode);
  };

  if (loading) {
    return (
      <div className={`p-6 bg-white rounded-2xl border border-slate-100 shadow-sm animate-pulse ${className}`}>
        <div className="h-6 bg-slate-200 rounded w-1/4 mb-4"></div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-44 bg-slate-100 rounded-xl"></div>
          ))}
        </div>
      </div>
    );
  }

  if (!data || (!data.items?.length && !data.chronicReminder)) {
    return null;
  }

  return (
    <div className={`space-y-4 ${className}`}>
      {/* ========================================================================= */}
      {/* 1. CHRONIC MEDICATION REFILL ALERT (NHẮC NẠP THUỐC MÃN TÍNH RFM) */}
      {/* ========================================================================= */}
      {data.chronicReminder && data.chronicReminder.isDue && (
        <div className="relative overflow-hidden bg-gradient-to-r from-sky-600 via-teal-600 to-cyan-700 text-white rounded-2xl p-5 shadow-lg shadow-teal-900/10">
          <div className="absolute top-0 right-0 -mr-8 -mt-8 w-32 h-32 bg-white/10 rounded-full blur-2xl pointer-events-none"></div>
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 relative z-10">
            <div className="flex items-start gap-3.5">
              <div className="w-12 h-12 rounded-xl bg-white/20 backdrop-blur-md flex items-center justify-center shrink-0 border border-white/30 shadow-inner">
                <Calendar className="w-6 h-6 text-white" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-amber-400 text-slate-900">
                    {t('recommender.rfmBadge')}
                  </span>
                  <span className="text-xs text-sky-100 flex items-center gap-1 font-medium">
                    <Clock className="w-3.5 h-3.5" /> {t('recommender.daysRemaining', { count: data.chronicReminder.daysRemaining })}
                  </span>
                </div>
                <h4 className="text-base font-bold text-white leading-tight">
                  {t('recommender.greeting', { name: data.chronicReminder.patientName || t('recommender.guestFallback') })}
                </h4>
                <p className="text-xs text-sky-100/90 max-w-xl">
                  {data.chronicReminder.message}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-end md:self-center shrink-0">
              {data.chronicReminder.recommendedVoucher && (
                <button
                  onClick={() => handleApplyVoucher(data.chronicReminder!.recommendedVoucher!)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm ${
                    appliedVoucher === data.chronicReminder.recommendedVoucher
                      ? 'bg-sky-800 text-sky-200 border border-sky-500'
                      : 'bg-white text-sky-800 hover:bg-sky-50'
                  }`}
                >
                  {appliedVoucher === data.chronicReminder.recommendedVoucher ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-sky-300" />
                      {t('recommender.voucherSaved', { code: data.chronicReminder.recommendedVoucher })}
                    </>
                  ) : (
                    <>
                      <Tag className="w-3.5 h-3.5 text-amber-500" />
                      {t('recommender.claimVoucher', { code: data.chronicReminder.recommendedVoucher })}
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. PHARMA-SMART RECOMMENDATION WIDGET (DÀNH RIÊNG CHO BẠN) */}
      {/* ========================================================================= */}
      {data.items && data.items.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm space-y-4">
          {/* Header & Lý do gợi ý minh bạch */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-100">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
                  <Sparkles className="w-4 h-4 text-blue-600 fill-blue-500" />
                </div>
                <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                  {t('recommender.forYou')}
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60">
                    Pharma Smart Recommender
                  </span>
                </h3>
              </div>
              <p className="text-xs text-slate-500 flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="font-medium text-slate-600">{data.recommendationReason}</span>
              </p>
            </div>

            {/* Từ khóa tìm kiếm gần đây */}
            {data.recentSearches && data.recentSearches.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-slate-400 font-medium">{t('recommender.recentLabel')}</span>
                {data.recentSearches.map((kw, i) => (
                  <button
                    key={i}
                    onClick={() => onSelectKeyword && onSelectKeyword(kw)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs bg-slate-100 hover:bg-blue-50 hover:text-blue-700 text-slate-600 transition-colors font-medium border border-slate-200/60"
                  >
                    <Search className="w-2.5 h-2.5 text-slate-400" />
                    {kw}
                  </button>
                ))}
                <button
                  onClick={handleClearSearches}
                  title={t('recommender.clearHistoryTooltip')}
                  className="p-1 text-slate-300 hover:text-rose-500 hover:bg-rose-50 rounded transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Grid sản phẩm gợi ý */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
            {data.items.slice(0, 8).map((item) => (
              <div
                key={item._id}
                className="group relative flex flex-col justify-between bg-slate-50/50 hover:bg-white border border-slate-200/70 hover:border-blue-300 rounded-xl p-3 transition-all duration-200 hover:shadow-md"
              >
                <div>
                  {/* Category & Safe Badge */}
                  <div className="flex items-center justify-between gap-1 mb-2">
                    <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider truncate max-w-[120px]">
                      {item.category ? translateCategory(item.category, currentLng) : translateCategory('TPCN', currentLng)}
                    </span>
                    <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-sky-700 bg-sky-50 px-1.5 py-0.5 rounded border border-sky-200/50">
                      <ShieldCheck className="w-2.5 h-2.5" /> {t('recommender.safeBadge')}
                    </span>
                  </div>

                  {/* Thumbnail */}
                  <div className="w-full h-28 bg-white rounded-lg flex items-center justify-center p-2 mb-2 overflow-hidden border border-slate-100">
                    <img
                      src={
                        item.image ||
                        'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=60'
                      }
                      alt={item.name}
                      className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform duration-200"
                    />
                  </div>

                  {/* Name */}
                  <h4
                    className="text-xs font-semibold text-slate-800 line-clamp-2 leading-snug group-hover:text-blue-600 transition-colors"
                    title={item.name}
                  >
                    {item.name}
                  </h4>
                </div>

                {/* Price & Action */}
                <div className="pt-2 mt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold text-rose-600">
                      {formatVND(item.price || 0, currentLng)}
                    </span>
                    <span className="text-[10px] text-slate-400 block">
                      /{item.unit ? translateUnit(item.unit, currentLng) : t('recommender.defaultUnit')}
                    </span>
                  </div>

                  <button
                    onClick={() => handleAddToCart(item)}
                    disabled={addingId === item._id}
                    className={`p-2 rounded-lg transition-all duration-200 flex items-center justify-center ${
                      addingId === item._id
                        ? 'bg-sky-600 text-white'
                        : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm hover:shadow'
                    }`}
                    title={t('recommender.addToCartTitle')}
                  >
                    {addingId === item._id ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <ShoppingCart className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Footer Cam kết Y khoa */}
          <div className="pt-2 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-sky-500" />
              {t('recommender.medicalNote')}
            </span>
            <span className="hidden sm:inline text-slate-400">
              {t('recommender.noRxNote')}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
