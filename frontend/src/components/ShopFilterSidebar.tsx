import { Check, ChevronDown, ChevronUp, Filter, RotateCcw } from "lucide-react";
import React from "react";
import { useTranslation } from "react-i18next";

export interface ShopFilterSidebarProps {
  selectedTargetGroup: string;
  setSelectedTargetGroup: (val: string) => void;
  selectedPriceRange: string;
  setSelectedPriceRange: (val: string) => void;
  selectedFlavour: string;
  setSelectedFlavour: (val: string) => void;
  selectedCountry: string;
  setSelectedCountry: (val: string) => void;
  selectedBrand: string;
  setSelectedBrand: (val: string) => void;
  selectedIndication: string;
  setSelectedIndication: (val: string) => void;
  selectedBrandOrigin: string;
  setSelectedBrandOrigin: (val: string) => void;
  selectedIngredient: string;
  setSelectedIngredient: (val: string) => void;
  selectedClassification: string;
  setSelectedClassification: (val: string) => void;
  expandedSections: { [key: string]: boolean };
  toggleSection: (section: string) => void;
  handleResetFilters: () => void;
  hasAnyFilter: boolean;
  /** Bật dịch đa ngôn ngữ (chỉ bật ở trang khách hàng; nội bộ giữ mặc định false -> luôn tiếng Việt) */
  enableI18n?: boolean;
}

export function ShopFilterSidebar({
  selectedTargetGroup, setSelectedTargetGroup,
  selectedPriceRange, setSelectedPriceRange,
  selectedFlavour, setSelectedFlavour,
  selectedCountry, setSelectedCountry,
  selectedBrand, setSelectedBrand,
  selectedIndication, setSelectedIndication,
  selectedBrandOrigin, setSelectedBrandOrigin,
  selectedIngredient, setSelectedIngredient,
  selectedClassification, setSelectedClassification,
  expandedSections, toggleSection,
  handleResetFilters, hasAnyFilter,
  enableI18n = false
}: ShopFilterSidebarProps) {
  const { t } = useTranslation("shop", { lng: enableI18n ? undefined : "vi" });
  return (
    <div className="flex flex-col gap-5 text-slate-700">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2 font-black text-xs text-slate-800 uppercase tracking-widest">
          <Filter size={16} className="text-blue-600" />
          <span>{t("filter.title")}</span>
        </div>
        {hasAnyFilter && (
          <button
            onClick={handleResetFilters}
            className="text-[10px] font-black uppercase tracking-wider text-rose-500 hover:text-rose-700 flex items-center gap-1 cursor-pointer transition-colors px-2 py-1 bg-rose-50 rounded-lg"
          >
            <RotateCcw size={10} />
            {t("filter.clearAll")}
          </button>
        )}
      </div>

      {/* Section: Price Range (Nút bấm chọn nhanh giống Long Châu) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("price")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-700 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.price")}</span>
          {expandedSections.price ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.price && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.priceAll") },
              { value: "under-100", label: t("filter.priceUnder100") },
              { value: "100-300", label: t("filter.price100To300") },
              { value: "300-500", label: t("filter.price300To500") },
              { value: "over-500", label: t("filter.priceOver500") }
            ].map(item => (
              <button
                key={item.value}
                type="button"
                onClick={() => setSelectedPriceRange(selectedPriceRange === item.value ? "" : item.value)}
                className={`w-full py-2 px-3 rounded-xl text-xs font-bold text-left transition-all flex items-center justify-between cursor-pointer border ${
                  selectedPriceRange === item.value
                    ? 'bg-blue-50 text-[#0057cd] border-emerald-600 shadow-2xs font-black'
                    : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                }`}
              >
                <span>{item.label}</span>
                {selectedPriceRange === item.value && <Check size={13} className="text-[#0057cd]" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Section: Classification (Loại thuốc) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("classification")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-700 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.classification")}</span>
          {expandedSections.classification ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.classification && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.classificationAll") },
              { value: "PRESCRIPTION_ANTIBIOTIC", label: t("filter.classificationRx") },
              { value: "COMMON_SUPPLEMENT", label: t("filter.classificationSupplement") }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedClassification === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-500 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="classification"
                    checked={selectedClassification === item.value}
                    onChange={() => setSelectedClassification(item.value)}
                    className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-500 border-slate-350 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedClassification === item.value && <Check size={12} className="text-blue-650" />}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Section: Target Group (Đối tượng sử dụng) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("targetGroup")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-700 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.targetGroup")}</span>
          {expandedSections.targetGroup ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.targetGroup && (
          <div className="flex flex-col gap-2 mt-2.5">
            {[
              { value: "", label: t("filter.all") },
              { value: "Người lớn", label: t("filter.adult") },
              { value: "Trẻ em", label: t("filter.child") },
              { value: "Trẻ nhỏ", label: t("filter.toddler") },
              { value: "Trẻ sơ sinh", label: t("filter.infant") },
              { value: "Người cao tuổi", label: t("filter.senior") }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedTargetGroup === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-600 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={selectedTargetGroup === item.value}
                    onChange={() => setSelectedTargetGroup(selectedTargetGroup === item.value ? "" : item.value)}
                    className="w-4 h-4 text-[#0057cd] focus:ring-blue-500 border-slate-300 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedTargetGroup === item.value && <Check size={12} className="text-[#0057cd]" />}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Section: Country of Origin (Nước sản xuất) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("country")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-655 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.country")}</span>
          {expandedSections.country ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.country && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.all") },
              { value: "Việt Nam", label: t("filter.vietnam") },
              { value: "Hoa Kỳ", label: t("filter.usa") },
              { value: "Pháp", label: t("filter.france") },
              { value: "Đức", label: t("filter.germany") },
              { value: "Nhật Bản", label: t("filter.japan") }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedCountry === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-500 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="country"
                    checked={selectedCountry === item.value}
                    onChange={() => setSelectedCountry(item.value)}
                    className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-500 border-slate-350 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedCountry === item.value && <Check size={12} className="text-blue-650" />}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Section: Indication (Chỉ định) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("indication")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-655 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.indication")}</span>
          {expandedSections.indication ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.indication && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.all") },
              { value: "Giảm đau", label: t("filter.indicationPain") },
              { value: "Kháng sinh", label: t("filter.indicationAntibiotic") },
              { value: "Dị ứng", label: t("filter.indicationAllergy") },
              { value: "Ho", label: t("filter.indicationCough") },
              { value: "Dạ dày", label: t("filter.indicationStomach") }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedIndication === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-500 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="indication"
                    checked={selectedIndication === item.value}
                    onChange={() => setSelectedIndication(item.value)}
                    className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-500 border-slate-350 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedIndication === item.value && <Check size={12} className="text-blue-650" />}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Section: Brand (Thương hiệu) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("brand")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-655 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.brand")}</span>
          {expandedSections.brand ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.brand && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.all") },
              { value: "Abbott", label: "Abbott" },
              { value: "Traphaco", label: "Traphaco" },
              { value: "Sanofi", label: "Sanofi" },
              { value: "OPC", label: "OPC" },
              { value: "Hisamitsu", label: "Hisamitsu" }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedBrand === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-500 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="brand"
                    checked={selectedBrand === item.value}
                    onChange={() => setSelectedBrand(item.value)}
                    className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-500 border-slate-350 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedBrand === item.value && <Check size={12} className="text-blue-650" />}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Section: Brand Origin (Xuất xứ thương hiệu) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("brandOrigin")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-655 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.brandOrigin")}</span>
          {expandedSections.brandOrigin ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.brandOrigin && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.all") },
              { value: "Việt Nam", label: t("filter.vietnam") },
              { value: "Hoa Kỳ", label: t("filter.usa") },
              { value: "Pháp", label: t("filter.france") },
              { value: "Đức", label: t("filter.germany") },
              { value: "Nhật Bản", label: t("filter.japan") }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedBrandOrigin === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-500 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="brandOrigin"
                    checked={selectedBrandOrigin === item.value}
                    onChange={() => setSelectedBrandOrigin(item.value)}
                    className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-500 border-slate-350 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedBrandOrigin === item.value && <Check size={12} className="text-blue-650" />}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Section: Ingredient (Thành phần) */}
      <div className="border-b border-slate-100 pb-4">
        <button
          onClick={() => toggleSection("ingredient")}
          className="flex items-center justify-between w-full font-extrabold text-[11px] text-slate-655 hover:text-blue-600 uppercase tracking-wider transition-colors cursor-pointer"
        >
          <span>{t("filter.ingredient")}</span>
          {expandedSections.ingredient ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {expandedSections.ingredient && (
          <div className="flex flex-col gap-1.5 mt-2.5">
            {[
              { value: "", label: t("filter.ingredientAll") },
              { value: "Paracetamol", label: "Paracetamol" },
              { value: "Ibuprofen", label: "Ibuprofen" },
              { value: "Amoxicillin", label: "Amoxicillin" },
              { value: "Vitamin C", label: "Vitamin C" },
              { value: "Acetylcysteine", label: "Acetylcysteine" }
            ].map(item => (
              <label key={item.value} className={`flex items-center justify-between py-1.5 px-2.5 rounded-xl cursor-pointer text-xs font-bold transition-all ${selectedIngredient === item.value ? 'bg-blue-50/70 text-blue-700 border border-blue-100' : 'text-slate-500 hover:bg-slate-50 border border-transparent'}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="ingredient"
                    checked={selectedIngredient === item.value}
                    onChange={() => setSelectedIngredient(item.value)}
                    className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-500 border-slate-350 rounded cursor-pointer"
                  />
                  <span>{item.label}</span>
                </div>
                {selectedIngredient === item.value && <Check size={12} className="text-blue-650" />}
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
