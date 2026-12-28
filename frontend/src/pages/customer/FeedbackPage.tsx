import React from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../i18n/format';
import {
  Star,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Gift,
  Copy,
  ChevronRight,
  Clock,
  Store,
  UserCheck,
  Send,
  Loader2,
  Heart,
} from 'lucide-react';
import { useCustomerFeedback } from '../../hooks/useCustomerFeedback';

const POSITIVE_TAGS = [
  'Dược sĩ tư vấn tận tình',
  'Thuốc đầy đủ, đúng đơn',
  'Không gian quầy sạch sẽ',
  'Thanh toán & in bill nhanh',
  'Giá cả hợp lý',
  'Thái độ niềm nở, ân cần',
];

const NEGATIVE_TAGS = [
  'Thời gian chờ đợi lâu',
  'Dược sĩ chưa nhiệt tình',
  'Hết loại thuốc cần mua',
  'Giá thuốc cao hơn kỳ vọng',
  'Không gian chật chội',
  'Chưa giải thích rõ cách dùng thuốc',
];

const FEEDBACK_TAG_KEYS: Record<string, string> = {
  'Dược sĩ tư vấn tận tình': 'tags.dedicatedPharmacist',
  'Thuốc đầy đủ, đúng đơn': 'tags.fullPrescription',
  'Không gian quầy sạch sẽ': 'tags.cleanCounter',
  'Thanh toán & in bill nhanh': 'tags.fastPayment',
  'Giá cả hợp lý': 'tags.fairPrice',
  'Thái độ niềm nở, ân cần': 'tags.friendlyAttitude',
  'Thời gian chờ đợi lâu': 'tags.longWait',
  'Dược sĩ chưa nhiệt tình': 'tags.unhelpfulPharmacist',
  'Hết loại thuốc cần mua': 'tags.outOfStock',
  'Giá thuốc cao hơn kỳ vọng': 'tags.highPrice',
  'Không gian chật chội': 'tags.crowdedSpace',
  'Chưa giải thích rõ cách dùng thuốc': 'tags.unclearUsage',
};

export const FeedbackPage: React.FC = () => {
  const { t, i18n } = useTranslation('feedback');
  const currentLng = i18n.resolvedLanguage || i18n.language || 'vi';
  const trTag = (tag: string) => (FEEDBACK_TAG_KEYS[tag] ? t(FEEDBACK_TAG_KEYS[tag]) : tag);
  const { orderCode: paramCode } = useParams<{ orderCode?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const orderCode = paramCode || searchParams.get('code') || searchParams.get('orderCode') || '';

  const {
    orderData,
    rating,
    setRating,
    selectedTags,
    toggleTag,
    comment,
    setComment,
    phone,
    setPhone,
    customerName,
    setCustomerName,
    submitting,
    submittedResult,
    copiedVoucher,
    errorMsg,
    handleCopyCode,
    submitFeedback,
  } = useCustomerFeedback(orderCode);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitFeedback();
  };

  // Màn hình hoàn tất đánh giá thành công
  if (submittedResult) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-sky-50 via-slate-50 to-teal-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl shadow-xl border border-sky-100 max-w-md w-full p-6 sm:p-8 text-center animate-in fade-in zoom-in-95 duration-200">
          <div className="w-20 h-20 bg-sky-100 rounded-full flex items-center justify-center mx-auto mb-4 shadow-inner">
            <CheckCircle2 size={44} className="text-sky-600 animate-bounce" />
          </div>

          <h2 className="text-2xl font-black text-slate-900 tracking-tight">{t('thankYouTitle')}</h2>
          <p className="text-sm text-slate-600 mt-2 leading-relaxed">
            {t('thankYouDescPrefix')} <strong className="text-slate-800">{orderData?.branchName || 'ABC Pharmacy'}</strong> {t('thankYouDescSuffix')}
          </p>

          {/* Hộp điểm thưởng Loyalty */}
          <div className="bg-sky-50 border border-sky-200 rounded-2xl p-4 mt-6 text-left">
            <div className="flex items-center gap-2 text-sky-800 font-bold text-sm">
              <Sparkles size={18} className="text-sky-600" />
              <span>{t('rewardPointsHeading')}</span>
            </div>
            <div className="text-2xl font-black text-sky-700 mt-1">
              {t('pointsValue', { points: formatNumber(submittedResult.rewardPointsEarned ?? 1000, currentLng) })}
              <span className="text-xs text-sky-600 font-medium ml-2">
                {t('addedToPhone', { phone })}
              </span>
            </div>
            <p className="text-xs text-sky-700 mt-1">
              {t('currentTier')} <strong className="uppercase">{submittedResult.customerTier || 'Bronze'}</strong>
            </p>
          </div>

          {/* Voucher quà tặng cho lần sau */}
          {submittedResult.voucher && (
            <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-4 mt-4 text-left">
              <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
                <Gift size={18} className="text-amber-600" />
                <span>{t('nextOrderGift')}</span>
              </div>
              <div className="flex items-center justify-between mt-3 bg-white p-2.5 rounded-xl border border-dashed border-amber-300">
                <span className="font-mono font-black text-base text-amber-700 tracking-wider">
                  {submittedResult.voucher.code}
                </span>
                <button
                  onClick={() => handleCopyCode(submittedResult.voucher.code)}
                  className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg flex items-center gap-1 transition-all cursor-pointer"
                >
                  <Copy size={13} /> {copiedVoucher ? t('copied') : t('copy')}
                </button>
              </div>
              <p className="text-[11px] text-amber-800 mt-2 font-medium">
                {t('voucherValidDays', { desc: submittedResult.voucher.description, days: submittedResult.voucher.expiryDays })}
              </p>
            </div>
          )}

          <button
            onClick={() => navigate('/customer/shop')}
            className="w-full mt-6 py-3.5 bg-sky-600 hover:bg-sky-700 text-white font-bold rounded-2xl transition-all shadow-md hover:shadow-lg cursor-pointer flex items-center justify-center gap-2"
          >
            {t('continueShopping')} <ChevronRight size={18} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4 flex justify-center items-start">
      <div className="max-w-lg w-full bg-white rounded-3xl shadow-lg border border-slate-200/80 overflow-hidden">
        {/* Header thương hiệu */}
        <div className="bg-gradient-to-r from-sky-600 to-blue-700 p-6 text-white text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-white/20 backdrop-blur-md rounded-full text-xs font-bold uppercase tracking-wider mb-2">
            <Heart size={14} className="fill-white" /> {t('badge')}
          </div>
          <h1 className="text-xl sm:text-2xl font-black tracking-tight">{t('title')}</h1>
          <p className="text-sky-100 text-xs mt-1">
            {t('subtitle')}
          </p>
        </div>

        {/* Thông tin đơn hàng & chi nhánh */}
        <div className="p-4 bg-sky-50/60 border-b border-sky-100 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2 text-slate-700 font-semibold">
            <Store size={16} className="text-sky-700" />
            <span>{orderData?.branchName || 'ABC Pharmacy'}</span>
          </div>
          <div className="flex items-center gap-2 text-slate-500 font-mono">
            <Clock size={14} />
            <span>{t('orderCodeLabel', { code: orderCode || t('guestOrder') })}</span>
          </div>
        </div>

        {/* Banner điểm thưởng Loyalty */}
        <div className="m-4 p-3.5 bg-gradient-to-r from-amber-50 to-sky-50 rounded-2xl border border-amber-200/70 flex items-center gap-3">
          <div className="w-10 h-10 bg-amber-100 rounded-xl flex items-center justify-center shrink-0">
            <Gift size={20} className="text-amber-600" />
          </div>
          <div className="text-xs">
            <div className="font-bold text-amber-900">{t('giftTitle')}</div>
            <div className="text-slate-600 mt-0.5 leading-snug">
              {t('giftDescPrefix')} <strong className="text-sky-700">{t('giftPointsHighlight')}</strong> {t('giftDescMiddle')} <strong className="text-amber-800">{t('giftVoucherHighlight')}</strong> {t('giftDescSuffix')}
            </div>
          </div>
        </div>

        {/* Form đánh giá */}
        <form onSubmit={handleSubmit} className="p-6 pt-2 space-y-6">
          {errorMsg && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-xl text-xs font-semibold flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0 text-rose-500" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Chấm sao 1-5 */}
          <div className="text-center">
            <label className="block text-sm font-black text-slate-800 mb-3">
              {t('ratingQuestion')}
            </label>
            <div className="flex justify-center items-center gap-3">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  type="button"
                  key={star}
                  onClick={() => setRating(star)}
                  className="p-1 hover:scale-110 active:scale-95 transition-all cursor-pointer"
                >
                  <Star
                    size={38}
                    className={`${
                      star <= rating
                        ? 'fill-amber-400 text-amber-400 drop-shadow-sm'
                        : 'text-slate-200 fill-slate-50'
                    } transition-colors`}
                  />
                </button>
              ))}
            </div>
            <div className="text-xs font-bold text-slate-500 mt-2">
              {rating === 5 && t('rating5')}
              {rating === 4 && t('rating4')}
              {rating === 3 && t('rating3')}
              {rating === 2 && t('rating2')}
              {rating === 1 && t('rating1')}
            </div>
          </div>

          {/* Chọn Tag nhanh */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">
              {t('tagsLabel')}
            </label>
            <div className="flex flex-wrap gap-2">
              {(rating >= 4 ? POSITIVE_TAGS : NEGATIVE_TAGS).map((tag) => {
                const isSelected = selectedTags.includes(tag);
                return (
                  <button
                    type="button"
                    key={tag}
                    onClick={() => toggleTag(tag)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-all cursor-pointer ${
                      isSelected
                        ? rating >= 4
                          ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                          : 'bg-rose-600 text-white border-rose-600 shadow-sm'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {trTag(tag)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Nhận xét chi tiết */}
          <div>
            <div className="flex justify-between items-center mb-1.5">
              <label className="text-xs font-bold text-slate-700">
                {t('commentLabel')}
              </label>
              {comment.trim().length >= 30 && (
                <span className="text-[11px] font-bold text-sky-600 flex items-center gap-1">
                  <Sparkles size={12} /> {t('bonusUnlocked')}
                </span>
              )}
            </div>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t('commentPlaceholder')}
              rows={3}
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 outline-none focus:ring-2 focus:ring-sky-500 transition-all placeholder:text-slate-400"
            />
          </div>

          {/* Thông tin định danh nhận điểm */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
              <UserCheck size={16} className="text-sky-600" />
              <span>{t('contactHeading')}</span>
            </div>
            <div>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={t('phonePlaceholder')}
                className="w-full px-3.5 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 outline-none focus:ring-2 focus:ring-sky-500"
              />
              <span className="text-[10px] text-slate-500 mt-1 block">
                {t('phoneHint')}
              </span>
            </div>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder={t('namePlaceholder')}
              className="w-full px-3.5 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          {/* Nút gửi đánh giá */}
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3.5 bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm rounded-2xl transition-all shadow-md hover:shadow-lg disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
          >
            {submitting ? (
              <>
                <Loader2 size={18} className="animate-spin" /> {t('submitting')}
              </>
            ) : (
              <>
                <Send size={16} /> {t('submit')}
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
