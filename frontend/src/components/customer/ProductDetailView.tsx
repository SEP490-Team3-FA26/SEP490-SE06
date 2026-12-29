// ProductDetailView.tsx - Reusable Component Chi Tiết Dược Phẩm Chuẩn Nhà Thuốc Long Châu
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatVND } from '../../i18n/format';
import {
  EN_DEMO_DISCLAIMER,
  EN_FIELD_NOT_AVAILABLE,
  EN_UNAVAILABLE_NOTE,
  getEnglishSubtitle,
  getLocalizedMedicineField,
  isDemoEnglishTranslation,
  translateDosageForm,
  translateOrigin,
  translatePackagingSpec,
  translateUnit,
} from '../../i18n/medicineLocalization';
import {
  ShieldCheck,
  Truck,
  RefreshCw,
  PhoneCall,
  Star,
  ShoppingCart,
  Zap,
  Heart,
  Tag,
  CheckCircle2,
  AlertCircle,
  FileText,
  Activity,
  Info,
  ShieldAlert,
  ChevronRight,
  Package,
} from 'lucide-react';
import { ProductReviewsSection } from './ProductReviewsSection';
import { isPrescriptionMedicine } from '../../utils/prescriptionUtils';

interface ProductDetailViewProps {
  medicine: any;
  onAddToCart: (med: any, quantity: number, unit: string) => Promise<void> | void;
  onBuyNow?: (med: any, quantity: number, unit: string) => Promise<void> | void;
  isAdded?: boolean;
  isWishlisted?: boolean;
  onToggleWishlist?: (med: any) => void;
}

export const ProductDetailView: React.FC<ProductDetailViewProps> = ({
  medicine,
  onAddToCart,
  onBuyNow,
  isAdded = false,
  isWishlisted = false,
  onToggleWishlist,
}) => {
  const { t, i18n } = useTranslation('product');
  const currentLng = i18n.resolvedLanguage || i18n.language || 'vi';
  const isEnglish = currentLng.toLowerCase().startsWith('en');
  const formatUnitLabel = (u: string) => translateUnit(u, currentLng) || u;
  const [quantity, setQuantity] = useState<number>(1);
  const [activeTab, setActiveTab] = useState<'info' | 'dosage' | 'ingredients' | 'sideEffects'>('info');

  const med = medicine || {};
  const medId = med.id || med._id || '';
  const isRx = isPrescriptionMedicine(med);
  const isOutOfStock = med.stock !== undefined && med.stock <= 0;

  // Xử lý danh sách ảnh sản phẩm (Gallery thumbnails)
  const allImages: string[] = [
    med.image,
    ...(Array.isArray(med.images) ? med.images : []),
  ].filter(Boolean);

  const [selectedImage, setSelectedImage] = useState<string>(
    allImages[0] ||
      'https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60',
  );

  // Bộ phân giải quy cách đóng gói (Packaging Unit Converter: Hộp / Vỉ / Viên)
  const parsePackaging = (spec: string, defaultUnit: string) => {
    const cleanSpec = (spec || '').toLowerCase().trim();
    const regexFull = /hộp\s+(\d+)\s+vỉ\s*x\s*(\d+)\s+viên/;
    const regexBoxPills = /hộp\s+(\d+)\s+viên/;
    const regexBoxBlisters = /hộp\s+(\d+)\s+vỉ/;

    let units = [defaultUnit || 'Hộp'];
    let multipliers: { [key: string]: number } = { [defaultUnit || 'Hộp']: 1 };

    const matchFull = cleanSpec.match(regexFull);
    if (matchFull) {
      const a = parseInt(matchFull[1], 10);
      const b = parseInt(matchFull[2], 10);
      return { units: ['Hộp', 'Vỉ', 'Viên'], multipliers: { Hộp: a * b, Vỉ: b, Viên: 1 } };
    }
    const matchBoxPills = cleanSpec.match(regexBoxPills);
    if (matchBoxPills) {
      const b = parseInt(matchBoxPills[1], 10);
      return { units: ['Hộp', 'Viên'], multipliers: { Hộp: b, Viên: 1 } };
    }
    const matchBoxBlisters = cleanSpec.match(regexBoxBlisters);
    if (matchBoxBlisters) {
      const a = parseInt(matchBoxBlisters[1], 10);
      return { units: ['Hộp', 'Vỉ'], multipliers: { Hộp: a, Vỉ: 1 } };
    }
    return { units, multipliers };
  };

  const packSpec =
    med.thong_tin_chi_tiet?.['Quy cách đóng gói'] ||
    med.thong_tin_chi_tiet?.['Quy cách'] ||
    '';
  const { units, multipliers } = parsePackaging(packSpec, med.unit || 'Hộp');
  const [selectedUnit, setSelectedUnit] = useState<string>(units[0] || med.unit || 'Hộp');

  const currentMultiplier = multipliers[selectedUnit] || 1;
  const basePrice = Number(med.price) || 0;
  const displayPrice = basePrice * currentMultiplier;

  const countryName =
    med.country_of_origin ||
    med.country ||
    med.thong_tin_chi_tiet?.['Nước sản xuất'] ||
    med.thong_tin_chi_tiet?.['Xuất xứ'] ||
    '';
  const displayCountry = countryName
    ? translateOrigin(countryName, currentLng)
    : t('detail.defaultOrigin');
  const displayDosageForm = med.dosage_form
    ? translateDosageForm(med.dosage_form, currentLng)
    : t('detail.spec.defaultDosageForm');
  const displayPackSpec = packSpec
    ? translatePackagingSpec(packSpec, currentLng)
    : formatUnitLabel(med.unit || t('detail.defaultBox'));
  const englishSubtitle = getEnglishSubtitle(med, currentLng);
  const isDemoTranslation = isEnglish && isDemoEnglishTranslation(med);
  const localizedIngredient = getLocalizedMedicineField(med, 'active_ingredient', currentLng);
  const localizedUses = getLocalizedMedicineField(med, 'cong_dung', currentLng);
  const localizedDosage = getLocalizedMedicineField(med, 'cach_dung', currentLng);
  const localizedSideEffects = getLocalizedMedicineField(med, 'tac_dung_phu', currentLng);
  const viContraFallback =
    med.chong_chi_dinh || med.thong_tin_chi_tiet?.['Trường hợp không dùng'] || '';
  const localizedContra = getLocalizedMedicineField(
    viContraFallback && !med.chong_chi_dinh
      ? { ...med, chong_chi_dinh: viContraFallback }
      : med,
    'chong_chi_dinh',
    currentLng,
  );
  const localizedWarnings = getLocalizedMedicineField(med, 'canh_bao', currentLng);
  const manufacturerName =
    med.manufacturer ||
    med.thong_tin_chi_tiet?.['Nhà sản xuất'] ||
    t('detail.defaultManufacturer');
  const brandName =
    med.brand ||
    med.thong_tin_chi_tiet?.['Thương hiệu'] ||
    manufacturerName;

  return (
    <div className="flex flex-col gap-8 w-full max-w-7xl mx-auto text-left">
      {/* ========================================================================= */}
      {/* 1. KHỐI ĐẶT MUA CHÍNH (HERO 2-COLUMN SECTION CHUẨN LONG CHÂU) */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-sm grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        
        {/* CỘT TRÁI: GALLERY HÌNH ẢNH & CAM KẾT VÀNG */}
        <div className="lg:col-span-5 flex flex-col gap-5">
          {/* Khung ảnh chính */}
          <div className="relative w-full aspect-square bg-gradient-to-br from-slate-50 to-blue-50/30 rounded-2xl p-6 border border-slate-100 flex items-center justify-center overflow-hidden group">
            <img
              src={selectedImage}
              alt={med.name}
              referrerPolicy="no-referrer"
              onError={(e) => {
                const target = e.target as HTMLImageElement;
                target.onerror = null;
                target.src =
                  'https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60';
              }}
              className="max-h-full max-w-full object-contain transition-transform duration-300 group-hover:scale-105"
            />

            {/* Badge Kê đơn vs Không kê đơn */}
            <div className="absolute top-3 left-3 flex flex-col gap-1.5 z-10">
              <span
                className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border shadow-xs ${
                  isRx
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : 'bg-blue-50 text-[#0057cd] border-blue-200'
                }`}
              >
                {isRx ? t('detail.rxBadge') : t('detail.otcBadge')}
              </span>
            </div>

            {/* Nút yêu thích */}
            {onToggleWishlist && (
              <button
                type="button"
                onClick={() => onToggleWishlist(med)}
                className={`absolute top-3 right-3 w-9 h-9 rounded-full flex items-center justify-center transition-all shadow-xs cursor-pointer ${
                  isWishlisted
                    ? 'bg-rose-50 text-rose-500 ring-1 ring-rose-200'
                    : 'bg-white/90 text-slate-400 hover:text-rose-500 hover:bg-white'
                }`}
                title={isWishlisted ? t('detail.removeWishlist') : t('detail.addWishlist')}
              >
                <Heart size={16} className={isWishlisted ? 'fill-rose-500 text-rose-500' : ''} />
              </button>
            )}
          </div>

          {/* Dải ảnh thumbnails nếu có nhiều ảnh */}
          {allImages.length > 1 && (
            <div className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar">
              {allImages.map((img, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedImage(img)}
                  className={`w-16 h-16 rounded-xl border p-1 bg-white shrink-0 overflow-hidden transition-all cursor-pointer ${
                    selectedImage === img
                      ? 'border-[#0057cd] ring-2 ring-blue-500/20'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <img
                    src={img}
                    alt={`Thumbnail ${idx + 1}`}
                    className="w-full h-full object-contain"
                  />
                </button>
              ))}
            </div>
          )}

          {/* 4 Cam Kết Vàng Chuẩn GPP (Long Châu Style) */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <div className="bg-slate-50 border border-slate-100 rounded-2xl p-3 flex items-start gap-2.5">
              <ShieldCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
              <div className="flex flex-col">
                <span className="text-xs font-black text-slate-800">{t('detail.trust.authenticTitle')}</span>
                <span className="text-[10px] text-slate-500 leading-tight">{t('detail.trust.authenticDesc')}</span>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-100 rounded-2xl p-3 flex items-start gap-2.5">
              <RefreshCw size={18} className="text-blue-600 shrink-0 mt-0.5" />
              <div className="flex flex-col">
                <span className="text-xs font-black text-slate-800">{t('detail.trust.returnTitle')}</span>
                <span className="text-[10px] text-slate-500 leading-tight">{t('detail.trust.returnDesc')}</span>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-100 rounded-2xl p-3 flex items-start gap-2.5">
              <Truck size={18} className="text-amber-600 shrink-0 mt-0.5" />
              <div className="flex flex-col">
                <span className="text-xs font-black text-slate-800">{t('detail.trust.deliveryTitle')}</span>
                <span className="text-[10px] text-slate-500 leading-tight">{t('detail.trust.deliveryDesc')}</span>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-100 rounded-2xl p-3 flex items-start gap-2.5">
              <PhoneCall size={18} className="text-indigo-600 shrink-0 mt-0.5" />
              <div className="flex flex-col">
                <span className="text-xs font-black text-slate-800">{t('detail.trust.pharmacistTitle')}</span>
                <span className="text-[10px] text-slate-500 leading-tight">{t('detail.trust.pharmacistDesc')}</span>
              </div>
            </div>
          </div>
        </div>

        {/* CỘT PHẢI: THÔNG TIN SẢN PHẨM & HỘP ĐẶT MUA HÀNG */}
        <div className="lg:col-span-7 flex flex-col gap-5">
          {/* Thương hiệu & Nhãn danh mục */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-[#0057cd] uppercase tracking-wider bg-blue-50 px-2.5 py-1 rounded-md border border-blue-100">
              {t('detail.brandLabel', { brand: brandName })}
            </span>
            <span className="text-slate-300">•</span>
            <span className="text-xs font-semibold text-slate-500">
              {t('detail.originLabel', { country: displayCountry })}
            </span>
          </div>

          {/* Tên sản phẩm gốc (giữ nguyên) & tên phụ tiếng Anh đã duyệt (nếu có) */}
          <div>
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 leading-snug tracking-tight">
              {med.name}
            </h1>
            {englishSubtitle && (
              <p className="text-sm sm:text-base font-semibold text-slate-500 italic mt-1">
                {englishSubtitle}
              </p>
            )}
            {isDemoTranslation && (
              <div className="mt-2 px-3 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-[11px] font-semibold inline-flex items-center gap-1.5">
                <Info size={13} className="shrink-0 text-[#0057cd]" />
                <span>{EN_DEMO_DISCLAIMER}</span>
              </div>
            )}
          </div>

          {/* Đánh giá sao & Mã SKU */}
          <div className="flex items-center gap-4 flex-wrap text-xs border-b border-slate-100 pb-4">
            <div className="flex items-center gap-1.5">
              <div className="flex items-center gap-0.5 text-amber-500">
                {[1, 2, 3, 4, 5].map((s) => (
                  <Star
                    key={s}
                    size={15}
                    className={
                      s <= Math.round(med.averageRating || 5)
                        ? 'fill-amber-500 text-amber-500'
                        : 'text-slate-200'
                    }
                  />
                ))}
              </div>
              <strong className="font-bold text-slate-800">
                {(med.averageRating || 5.0).toFixed(1)}
              </strong>
              <span className="text-slate-400">{t('detail.reviewCount', { count: med.reviewCount || 0 })}</span>
            </div>

            <span className="text-slate-300">|</span>

            <div className="text-slate-500 font-mono text-[11px]">
              {t('detail.skuLabel')} <strong className="text-slate-800">{med.sku || med.barcode || medId.slice(-8).toUpperCase()}</strong>
            </div>

            <span className="text-slate-300">|</span>

            <div>
              {isOutOfStock ? (
                <span className="text-rose-600 font-bold flex items-center gap-1">
                  <AlertCircle size={13} /> {t('detail.outOfStockBadge')}
                </span>
              ) : (
                <span className="text-emerald-600 font-bold flex items-center gap-1">
                  <CheckCircle2 size={13} /> {t('detail.inStockBadge')}
                </span>
              )}
            </div>
          </div>

          {/* Khối giá tiền & Quy cách đóng gói */}
          <div className="bg-slate-50/80 rounded-2xl p-5 border border-slate-100 flex flex-col gap-4">
            <div className="flex items-baseline gap-2">
              <span className="text-3xl sm:text-4xl font-black text-[#0057cd]">
                {formatVND(displayPrice, currentLng)}
              </span>
              <span className="text-sm font-semibold text-slate-500">
                / {formatUnitLabel(selectedUnit)}
              </span>
            </div>

            {/* Bộ chọn đơn vị quy đổi (Hộp / Vỉ / Viên) chuẩn Long Châu */}
            {units.length > 1 && (
              <div className="flex flex-col gap-1.5 pt-1">
                <span className="text-xs font-bold text-slate-600">{t('detail.selectUnitLabel')}</span>
                <div className="flex gap-2">
                  {units.map((u) => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => setSelectedUnit(u)}
                      className={`px-4 py-2 rounded-xl text-xs font-black transition-all border cursor-pointer ${
                        selectedUnit === u
                          ? 'bg-[#0057cd] text-white border-[#0057cd] shadow-sm'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-blue-300 hover:bg-blue-50/50'
                      }`}
                    >
                      {formatUnitLabel(u)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Stepper số lượng & Nút Thêm vào giỏ / Mua ngay hoặc Cảnh báo Thuốc kê đơn */}
          {isRx ? (
            <div className="flex flex-col gap-3 pt-2">
              <div className="bg-amber-50/90 border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
                <ShieldAlert size={22} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs sm:text-sm font-black text-amber-900">
                    {t('detail.rxAlertTitle')}
                  </p>
                  <p className="text-[11px] sm:text-xs text-amber-700 leading-relaxed font-medium">
                    {t('detail.rxAlertDesc')}
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-3">
                <button
                  type="button"
                  disabled
                  className="flex-1 py-3.5 px-6 rounded-2xl font-bold text-xs uppercase tracking-wider bg-slate-100 text-slate-400 border border-slate-200 flex items-center justify-center gap-2 cursor-not-allowed opacity-90"
                  title={t('detail.rxDisabledTitle')}
                >
                  <ShieldAlert size={16} className="text-amber-500" />
                  <span>{t('detail.rxCounterOnly')}</span>
                </button>

                <a
                  href="/customer/chat"
                  className="py-3.5 px-6 rounded-2xl font-black text-xs uppercase tracking-wider bg-[#0057cd] hover:bg-[#0047a5] text-white flex items-center justify-center gap-2 shadow-md shadow-blue-500/25 transition-all active:scale-98 cursor-pointer shrink-0"
                >
                  <PhoneCall size={16} />
                  <span>{t('detail.consult247')}</span>
                </a>
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
              {/* Bộ tăng giảm số lượng */}
              <div className="flex items-center justify-between sm:justify-start gap-2 bg-slate-100 border border-slate-200 rounded-2xl p-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  disabled={isOutOfStock}
                  className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-slate-700 bg-white hover:bg-slate-50 transition-colors shadow-2xs disabled:opacity-40 cursor-pointer"
                >
                  -
                </button>
                <span className="w-10 text-center font-black text-slate-900 text-sm">
                  {quantity}
                </span>
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.min(med.stock || 999, q + 1))}
                  disabled={isOutOfStock || quantity >= (med.stock || 999)}
                  className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-slate-700 bg-white hover:bg-slate-50 transition-colors shadow-2xs disabled:opacity-40 cursor-pointer"
                >
                  +
                </button>
              </div>

              {/* Nút Thêm vào giỏ hàng */}
              <button
                type="button"
                disabled={isOutOfStock}
                onClick={() => onAddToCart(med, quantity * currentMultiplier, selectedUnit)}
                className={`flex-1 py-3.5 px-6 rounded-2xl font-black text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-md active:scale-98 cursor-pointer ${
                  isOutOfStock
                    ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                    : isAdded
                    ? 'bg-emerald-500 text-white shadow-emerald-200'
                    : 'bg-[#0057cd] hover:bg-[#0047a5] text-white shadow-blue-500/25'
                }`}
              >
                {isOutOfStock ? (
                  t('detail.outOfStockBtn')
                ) : isAdded ? (
                  <>
                    <CheckCircle2 size={18} /> {t('detail.addedToCart')}
                  </>
                ) : (
                  <>
                    <ShoppingCart size={18} /> {t('detail.addToCart')}
                  </>
                )}
              </button>

              {/* Nút Mua Ngay */}
              {onBuyNow && !isOutOfStock && (
                <button
                  type="button"
                  onClick={() => onBuyNow(med, quantity * currentMultiplier, selectedUnit)}
                  className="py-3.5 px-6 rounded-2xl font-black text-xs sm:text-sm uppercase tracking-wider bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white flex items-center justify-center gap-1.5 shadow-md shadow-amber-500/20 active:scale-98 cursor-pointer"
                >
                  <Zap size={18} /> {t('detail.buyNow')}
                </button>
              )}
            </div>
          )}

          {/* Bảng tóm tắt thông số dược học nhanh */}
          <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-100 text-xs">
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <span className="text-[10px] font-black text-[#0057cd] uppercase tracking-wider block">
                {t('detail.spec.activeIngredient')}
              </span>
              <strong className="text-slate-800 line-clamp-1 block mt-0.5">
                {localizedIngredient.text || t('detail.spec.updating')}
              </strong>
            </div>

            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <span className="text-[10px] font-black text-[#0057cd] uppercase tracking-wider block">
                {t('detail.spec.dosageForm')}
              </span>
              <strong className="text-slate-800 line-clamp-1 block mt-0.5">
                {displayDosageForm}
              </strong>
            </div>

            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <span className="text-[10px] font-black text-[#0057cd] uppercase tracking-wider block">
                {t('detail.spec.packaging')}
              </span>
              <strong className="text-slate-800 line-clamp-1 block mt-0.5">
                {displayPackSpec}
              </strong>
            </div>

            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <span className="text-[10px] font-black text-[#0057cd] uppercase tracking-wider block">
                {t('detail.spec.manufacturer')}
              </span>
              <strong className="text-slate-800 line-clamp-1 block mt-0.5">
                {manufacturerName}
              </strong>
            </div>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. KHỐI THÔNG TIN DƯỢC LÝ CHI TIẾT (TABS CHUẨN DƯỢC THƯ) */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-3xl border border-slate-100 p-6 sm:p-8 shadow-sm space-y-6">
        {/* Navigation Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-200 overflow-x-auto pb-2 text-xs sm:text-sm font-bold no-scrollbar">
          <button
            type="button"
            onClick={() => setActiveTab('info')}
            className={`px-4 py-2 rounded-xl transition-all cursor-pointer whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'info'
                ? 'bg-[#0057cd] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Info size={16} /> {t('detail.tabs.uses')}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('dosage')}
            className={`px-4 py-2 rounded-xl transition-all cursor-pointer whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'dosage'
                ? 'bg-[#0057cd] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Activity size={16} /> {t('detail.tabs.dosage')}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ingredients')}
            className={`px-4 py-2 rounded-xl transition-all cursor-pointer whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'ingredients'
                ? 'bg-[#0057cd] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <FileText size={16} /> {t('detail.tabs.ingredients')}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('sideEffects')}
            className={`px-4 py-2 rounded-xl transition-all cursor-pointer whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'sideEffects'
                ? 'bg-[#0057cd] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <ShieldAlert size={16} /> {t('detail.tabs.sideEffects')}
          </button>
        </div>

        {/* Nội dung theo từng Tab */}
        <div className="text-slate-700 text-xs sm:text-sm leading-relaxed space-y-4">
          {isDemoTranslation && (
            <div className="px-3.5 py-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-xs font-semibold flex items-center gap-2">
              <Info size={14} className="shrink-0 text-[#0057cd]" />
              <span>{EN_DEMO_DISCLAIMER}</span>
            </div>
          )}
          {activeTab === 'info' && (
            <div className="space-y-3">
              <h3 className="text-base font-black text-slate-900">{t('detail.content.usesHeading')}</h3>
              {localizedUses.isFallbackToVi && Boolean(localizedUses.text) && (
                <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{EN_UNAVAILABLE_NOTE}</span>
                </div>
              )}
              <p className="whitespace-pre-line">
                {localizedUses.text || (isEnglish ? EN_FIELD_NOT_AVAILABLE : t('detail.content.usesEmpty'))}
              </p>
              <div className="p-4 rounded-2xl bg-blue-50/60 border border-blue-100 text-blue-900 text-xs">
                💡 <strong>{t('detail.content.pharmacistTipLabel')}</strong> {t('detail.content.pharmacistTipText')}
              </div>
            </div>
          )}

          {activeTab === 'dosage' && (
            <div className="space-y-3">
              <h3 className="text-base font-black text-slate-900">{t('detail.content.dosageHeading')}</h3>
              {localizedDosage.isFallbackToVi && Boolean(localizedDosage.text) && (
                <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{EN_UNAVAILABLE_NOTE}</span>
                </div>
              )}
              <p className="whitespace-pre-line">
                {localizedDosage.text || (isEnglish ? EN_FIELD_NOT_AVAILABLE : t('detail.content.dosageEmpty'))}
              </p>
              <div className="p-4 rounded-2xl bg-amber-50/60 border border-amber-100 text-amber-900 text-xs">
                ⚠️ <strong>{t('detail.content.dosageWarningLabel')}</strong> {t('detail.content.dosageWarningText')}
              </div>
            </div>
          )}

          {activeTab === 'ingredients' && (
            <div className="space-y-3">
              <h3 className="text-base font-black text-slate-900">{t('detail.content.ingredientsHeading')}</h3>
              {localizedIngredient.isFallbackToVi && Boolean(localizedIngredient.text) && (
                <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{EN_UNAVAILABLE_NOTE}</span>
                </div>
              )}
              <p className="whitespace-pre-line">
                {t('detail.content.mainIngredientLabel')} <strong>{localizedIngredient.text || (isEnglish ? EN_FIELD_NOT_AVAILABLE : t('detail.spec.updating'))}</strong>
              </p>
              {med.strength && <p>{t('detail.content.strengthLabel')} <strong>{med.strength}</strong></p>}
              <p className="text-slate-500 text-xs">
                {t('detail.content.excipientsNote')}
              </p>
            </div>
          )}

          {activeTab === 'sideEffects' && (
            <div className="space-y-3">
              <h3 className="text-base font-black text-slate-900">{t('detail.content.sideEffectsHeading')}</h3>
              {((localizedSideEffects.isFallbackToVi && Boolean(localizedSideEffects.text)) ||
                (localizedContra.isFallbackToVi && Boolean(localizedContra.text)) ||
                (localizedWarnings.isFallbackToVi && Boolean(localizedWarnings.text))) && (
                <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{EN_UNAVAILABLE_NOTE}</span>
                </div>
              )}
              <p className="whitespace-pre-line">
                {localizedSideEffects.text || (isEnglish ? EN_FIELD_NOT_AVAILABLE : t('detail.content.sideEffectsEmpty'))}
              </p>
              {(localizedWarnings.text || isEnglish) && (
                <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 text-amber-900 text-xs whitespace-pre-line">
                  ⚠️ <strong>{t('detail.content.dosageWarningLabel')}</strong> {localizedWarnings.text || EN_FIELD_NOT_AVAILABLE}
                </div>
              )}
              <div className="p-4 rounded-2xl bg-rose-50/60 border border-rose-100 text-rose-900 text-xs whitespace-pre-line">
                🛑 <strong>{t('detail.content.contraLabel')}</strong> {localizedContra.text || (isEnglish ? EN_FIELD_NOT_AVAILABLE : t('detail.content.contraText'))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 3. KHỐI ĐÁNH GIÁ & NHẬN XÉT CỦA KHÁCH HÀNG (NHÚNG TRỰC TIẾP TRÊN TRANG) */}
      {/* ========================================================================= */}
      <ProductReviewsSection
        medicineId={medId}
        medicineName={med.name}
        medicine={med}
      />
    </div>
  );
};

