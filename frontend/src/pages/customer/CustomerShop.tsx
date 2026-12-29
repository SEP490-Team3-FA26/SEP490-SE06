import { useState, useEffect, useMemo } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import { translateCategory } from "../../i18n/medicineLocalization";
import { Loader2, Search, ShoppingCart, Star, Heart, Info, Check,
  ChevronLeft, ChevronRight, XCircle, Activity,
  ShieldAlert, Filter, X, ChevronDown, ChevronUp,
  RotateCcw, Sparkles, SlidersHorizontal, ArrowUpDown, AlertCircle } from "lucide-react";
import { MedicineCard } from "../../components/MedicineCard";
import { ShopFilterSidebar } from "../../components/ShopFilterSidebar";
import { Pagination } from "../../components/Pagination";
import { PharmaSmartRecommender } from "../../components/customer/PharmaSmartRecommender";
import { recommendationService } from "../../services/recommendation/recommendation.service";
import { medicineService } from "../../services/inventory/medicine.service";
import { cartService } from "../../services/sales/cart.service";
import { useWishlist } from "../../hooks/useWishlist";
import { notifyAuthLoginRequired } from "../../utils/authEvents";

// Sub-category Card Model
export interface SubCategoryCard {
  id: string;
  name: string;
  count?: number;
  image: string;
  searchKeyword?: string;
  categoryValue?: string;
}

// Map các danh mục con cho từng nhóm (chính xác như hình ảnh thực tế của Long Châu)
export const subCategoriesByGroup: {
  [key: string]: { parentName: string; title: string; items: SubCategoryCard[] };
} = {
  "Thuốc bổ": {
    parentName: "Thực phẩm chức năng",
    title: "Vitamin & Khoáng chất",
    items: [
      { id: "dau-ca", name: "Dầu cá - Omega 3", count: 13, image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=60", searchKeyword: "Omega 3" },
      { id: "kem-magie", name: "Kẽm - Magie", count: 7, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=60", searchKeyword: "Kẽm" },
      { id: "vitamin-tong-hop", name: "Vitamin tổng hợp", count: 45, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=60", searchKeyword: "Vitamin" },
      { id: "canxi-d", name: "Canxi & Vitamin D", count: 44, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=60", searchKeyword: "Canxi" },
      { id: "vitamin-c", name: "Vitamin C", count: 9, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=60", searchKeyword: "Vitamin C" },
      { id: "vitamin-e", name: "Vitamin E", count: 3, image: "https://images.unsplash.com/photo-1585435557343-3b092031a831?w=200&auto=format&fit=crop&q=60", searchKeyword: "Vitamin E" },
      { id: "sat-folic", name: "Sắt - Axit Folic", count: 11, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=200&auto=format&fit=crop&q=60", searchKeyword: "Sắt" },
    ]
  },
  "Dược mỹ phẩm": {
    parentName: "Dược mỹ phẩm",
    title: "Chăm sóc da mặt",
    items: [
      { id: "sua-rua-mat", name: "Sữa rửa mặt", count: 61, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=60", searchKeyword: "Sữa rửa mặt" },
      { id: "kem-chong-nang", name: "Kem chống nắng da mặt", count: 28, image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=200&auto=format&fit=crop&q=60", searchKeyword: "Kem chống nắng" },
      { id: "duong-da", name: "Dưỡng da mặt", count: 15, image: "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=200&auto=format&fit=crop&q=60", searchKeyword: "Dưỡng da" },
      { id: "mat-na", name: "Mặt nạ", count: 14, image: "https://images.unsplash.com/photo-1596755094514-f87e34085b2c?w=200&auto=format&fit=crop&q=60", searchKeyword: "Mặt nạ" },
      { id: "serum", name: "Serum, Essence, Ampoule", count: 16, image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=200&auto=format&fit=crop&q=60", searchKeyword: "Serum" },
      { id: "toner", name: "Toner & Lotion", count: 2, image: "https://images.unsplash.com/photo-1601049541289-9b1b7bbbfe19?w=200&auto=format&fit=crop&q=60", searchKeyword: "Toner" },
      { id: "tay-te-bao-chet", name: "Tẩy tế bào chết mặt", count: 2, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=60", searchKeyword: "Tẩy tế bào chết" },
      { id: "xit-khoang", name: "Xịt khoáng", count: 3, image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=200&auto=format&fit=crop&q=60", searchKeyword: "Xịt khoáng" },
      { id: "tay-trang", name: "Nước tẩy trang, dầu tẩy trang", count: 19, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=60", searchKeyword: "Tẩy trang" },
      { id: "mieng-dan-mun", name: "Miếng dán mụn", count: 10, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=60", searchKeyword: "Mụn" },
    ]
  },
  "Thuốc kháng sinh": {
    parentName: "Thuốc",
    title: "Thuốc Kê Đơn & Kháng Sinh (Rx)",
    items: [
      { id: "ks-uong", name: "Kháng sinh đường uống", count: 24, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=60", categoryValue: "Thuốc kháng sinh" },
      { id: "ha-sot", name: "Thuốc giảm đau hạ sốt", count: 18, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=60", categoryValue: "Thuốc giảm đau hạ sốt" },
      { id: "tri-ho", name: "Thuốc trị ho cảm & Hô hấp", count: 15, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=60", categoryValue: "Thuốc trị ho cảm" },
      { id: "da-day", name: "Thuốc dạ dày & Đại tràng", count: 16, image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=60", categoryValue: "Thuốc dạ dày" },
      { id: "tim-mach", name: "Thuốc tim mạch & Huyết áp", count: 12, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=200&auto=format&fit=crop&q=60", categoryValue: "Thuốc tim mạch huyết áp" },
      { id: "di-ung", name: "Thuốc chống dị ứng", count: 9, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=60", categoryValue: "Thuốc dị ứng" },
    ]
  },
  "Thuốc giảm đau hạ sốt": {
    parentName: "Thuốc",
    title: "Thuốc Giảm Đau - Hạ Sốt - Kháng Viêm",
    items: [
      { id: "paracetamol", name: "Paracetamol đơn chất", count: 14, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=60", searchKeyword: "Paracetamol" },
      { id: "giam-dau-ket-hop", name: "Giảm đau kết hợp", count: 10, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=60", searchKeyword: "Panadol" },
      { id: "khang-viem", name: "Kháng viêm NSAIDs", count: 8, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=60", searchKeyword: "Ibuprofen" },
      { id: "ha-sot-tre-em", name: "Hạ sốt dành cho trẻ em", count: 6, image: "https://images.unsplash.com/photo-1587854692152-cbe660dbde88?w=200&auto=format&fit=crop&q=60", searchKeyword: "Hapacol" },
      { id: "mieng-dan", name: "Miếng dán giảm đau", count: 5, image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=60", categoryValue: "Miếng dán giảm đau" },
    ]
  },
  "Thiết bị y tế": {
    parentName: "Thiết bị y tế",
    title: "Thiết Bị Y Tế & Dụng Cụ Đo",
    items: [
      { id: "may-huyet-ap", name: "Máy đo huyết áp điện tử", count: 8, image: "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=200&auto=format&fit=crop&q=60", searchKeyword: "Huyết áp" },
      { id: "may-duong-huyet", name: "Máy & Que thử đường huyết", count: 6, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=60", searchKeyword: "Đường huyết" },
      { id: "nhiet-ke", name: "Nhiệt kế điện tử hồng ngoại", count: 5, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=60", searchKeyword: "Nhiệt kế" },
      { id: "khau-trang", name: "Khẩu trang & Băng gạc", count: 12, image: "https://images.unsplash.com/photo-1586942593568-29361efcd571?w=200&auto=format&fit=crop&q=60", searchKeyword: "Khẩu trang" },
    ]
  }
};

const SHOP_SUBGROUP_LABEL_KEYS: Record<string, string> = {
  "Thực phẩm chức năng": "page.subGroup.supplementsParent",
  "Vitamin & Khoáng chất": "page.subGroup.vitaminsTitle",
  "Dầu cá - Omega 3": "page.subGroup.fishOil",
  "Kẽm - Magie": "page.subGroup.zincMag",
  "Vitamin tổng hợp": "page.subGroup.multivit",
  "Vitamin C": "page.subGroup.vitaminC",
  "Canxi & Vitamin D": "page.subGroup.calcium",
  "Sắt - Axit Folic": "page.subGroup.ironFolic",
  "Dược mỹ phẩm": "page.subGroup.dermoParent",
  "Chăm sóc da mặt": "page.subGroup.facialTitle",
  "Sữa rửa mặt": "page.subGroup.cleanser",
  "Kem chống nắng da mặt": "page.subGroup.sunscreen",
  "Dưỡng da mặt": "page.subGroup.moisturizer",
  "Mặt nạ": "page.subGroup.mask",
  "Serum, Essence, Ampoule": "page.subGroup.serum",
  "Tẩy tế bào chết mặt": "page.subGroup.exfoliator",
  "Xịt khoáng": "page.subGroup.mist",
  "Nước tẩy trang, dầu tẩy trang": "page.subGroup.makeupRemover",
  "Miếng dán mụn": "page.subGroup.acnePatch",
  "Thuốc": "page.subGroup.medicineParent",
  "Thuốc Kê Đơn & Kháng Sinh (Rx)": "page.subGroup.antibioticsTitle",
  "Kháng sinh đường uống": "page.subGroup.oralAntibiotics",
  "Thuốc giảm đau hạ sốt": "page.subGroup.painFever",
  "Thuốc trị ho cảm & Hô hấp": "page.subGroup.coughCold",
  "Thuốc dạ dày & Đại tràng": "page.subGroup.stomach",
  "Thuốc tim mạch & Huyết áp": "page.subGroup.cardio",
  "Thuốc chống dị ứng": "page.subGroup.allergy",
  "Thuốc Giảm Đau - Hạ Sốt - Kháng Viêm": "page.subGroup.painTitle",
  "Paracetamol đơn chất": "page.subGroup.paracetamol",
  "Giảm đau kết hợp": "page.subGroup.comboPain",
  "Kháng viêm NSAIDs": "page.subGroup.nsaids",
  "Hạ sốt dành cho trẻ em": "page.subGroup.kidsFever",
  "Miếng dán giảm đau": "page.subGroup.painPatch",
  "Thiết bị y tế": "page.subGroup.devicesParent",
  "Thiết Bị Y Tế & Dụng Cụ Đo": "page.subGroup.devicesTitle",
  "Máy đo huyết áp điện tử": "page.subGroup.bpMonitor",
  "Máy & Que thử đường huyết": "page.subGroup.glucoseMeter",
  "Nhiệt kế điện tử hồng ngoại": "page.subGroup.thermometer",
  "Khẩu trang & Băng gạc": "page.subGroup.masksBandages",
};

export function CustomerShop() {
  const { t, i18n } = useTranslation("shop");
  const currentLng = i18n.resolvedLanguage || i18n.language || "vi";
  const trSub = (label: string) =>
    SHOP_SUBGROUP_LABEL_KEYS[label]
      ? t(SHOP_SUBGROUP_LABEL_KEYS[label])
      : translateCategory(label, currentLng);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [medicines, setMedicines] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState(searchParams.get("search") || "");
  const [selectedCategory, setSelectedCategory] = useState(searchParams.get("category") || "");
  const [selectedSubCategory, setSelectedSubCategory] = useState(searchParams.get("subCategory") || "");
  const [selectedClassification, setSelectedClassification] = useState("");
  const [addedItems, setAddedItems] = useState<{ [key: string]: boolean }>({});
  const { isInWishlist, toggleWishlist } = useWishlist();
  // Lưu số lượng thuốc thực tế truy vấn trực tiếp từ MongoDB cho các danh mục con
  const [realCategoryCounts, setRealCategoryCounts] = useState<Record<string, number>>({});

  // Sorting state (Long Châu standard: Bán chạy / Giá thấp / Giá cao)
  const [sortBy, setSortBy] = useState<"bestseller" | "price-asc" | "price-desc">("bestseller");

  // Advanced Filter states
  const [selectedTargetGroup, setSelectedTargetGroup] = useState("");
  const [selectedPriceRange, setSelectedPriceRange] = useState("");
  const [selectedFlavour, setSelectedFlavour] = useState("");
  const [selectedCountry, setSelectedCountry] = useState("");
  const [selectedBrand, setSelectedBrand] = useState("");
  const [selectedIndication, setSelectedIndication] = useState("");
  const [selectedBrandOrigin, setSelectedBrandOrigin] = useState("");
  const [selectedIngredient, setSelectedIngredient] = useState("");

  // UI state for Mobile filter drawer and section expand/collapse
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [expandedSections, setExpandedSections] = useState<{ [key: string]: boolean }>({
    price: true,
    classification: true,
    targetGroup: false,
    country: false,
    indication: false,
    brand: false,
    brandOrigin: false,
    ingredient: false,
  });

  // Modal states

  // Pagination states
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [limit] = useState(16); // 4x4 layout
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Hiển thị toast thông báo nội bộ
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const categories = [
    "Thuốc kháng sinh",
    "Thuốc giảm đau hạ sốt",
    "Thuốc trị ho cảm",
    "Thuốc dạ dày",
    "Thuốc bổ",
    "Miếng dán giảm đau",
    "Thuốc tim mạch huyết áp",
    "Thuốc tiêu hoá",
    "Thuốc dị ứng"
  ];

  const classifications = [
    { value: "", label: "Tất cả các loại" },
    { value: "PRESCRIPTION_ANTIBIOTIC", label: "Thuốc kê đơn (Rx)" },
    { value: "COMMON_SUPPLEMENT", label: "Thực phẩm bổ sung" }
  ];

  const toggleSection = (section: string) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const handleResetFilters = () => {
    setSelectedTargetGroup("");
    setSelectedPriceRange("");
    setSelectedFlavour("");
    setSelectedCountry("");
    setSelectedBrand("");
    setSelectedIndication("");
    setSelectedBrandOrigin("");
    setSelectedIngredient("");
    setSelectedClassification("");
    setSelectedCategory("");
    setSelectedSubCategory("");
    setSearchQuery("");
  };

  // Fetch medicines list
  const fetchMedicines = async () => {
    setLoading(true);
    try {
      const categoryParam = selectedCategory ? `&category=${encodeURIComponent(selectedCategory)}` : "";
      const classParam = selectedClassification ? `&classification=${selectedClassification}` : "";
      const searchVal = selectedIngredient || searchQuery;
      const searchParam = searchVal ? `&search=${encodeURIComponent(searchVal)}` : "";

      let minPrice = "";
      let maxPrice = "";
      if (selectedPriceRange === "under-50" || selectedPriceRange === "under-100") {
        maxPrice = selectedPriceRange === "under-50" ? "50000" : "100000";
      } else if (selectedPriceRange === "50-100" || selectedPriceRange === "100-300") {
        minPrice = selectedPriceRange === "50-100" ? "50000" : "100000";
        maxPrice = selectedPriceRange === "50-100" ? "100000" : "300000";
      } else if (selectedPriceRange === "100-200" || selectedPriceRange === "300-500") {
        minPrice = selectedPriceRange === "100-200" ? "100000" : "300000";
        maxPrice = selectedPriceRange === "100-200" ? "200000" : "500000";
      } else if (selectedPriceRange === "over-200" || selectedPriceRange === "over-500") {
        minPrice = selectedPriceRange === "over-200" ? "200000" : "500000";
      }

      const result = await medicineService.getMedicines({
        page: currentPage,
        limit,
        search: (selectedIngredient || searchQuery) || undefined,
        category: selectedCategory || undefined,
        classification: selectedClassification || undefined,
        drug_classification: selectedClassification || undefined,
        bypassAiSearch: true, // Truy vấn trực tiếp DB MongoDB
        directDb: true,
        targetGroup: selectedTargetGroup || undefined,
        minPrice: minPrice || undefined,
        maxPrice: maxPrice || undefined,
        flavour: selectedFlavour || undefined,
        country: selectedCountry || undefined,
        brand: selectedBrand || undefined,
        indication: selectedIndication || undefined,
        brandOrigin: selectedBrandOrigin || undefined,
      });

      setMedicines(result.data || []);
      setTotalItems(result.total || 0);
      setTotalPages(Math.ceil((result.total || 0) / limit) || 1);
    } catch (err) {
      console.error("Error fetching medicines:", err);
    } finally {
      setLoading(false);
    }
  };

  // Sync search query and category from URL search params if it changes
  useEffect(() => {
    const q = searchParams.get("search") || "";
    const cat = searchParams.get("category") || "";
    const subCat = searchParams.get("subCategory") || "";
    setSearchQuery(q);
    setSelectedCategory(cat);
    setSelectedSubCategory(subCat);
  }, [searchParams]);

  // Trigger fetch when pagination or dropdown filters/advanced filters change
  useEffect(() => {
    fetchMedicines();
  }, [
    currentPage,
    selectedCategory,
    selectedClassification,
    selectedTargetGroup,
    selectedPriceRange,
    selectedFlavour,
    selectedCountry,
    selectedBrand,
    selectedIndication,
    selectedBrandOrigin,
    selectedIngredient
  ]);

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [
    selectedCategory,
    selectedClassification,
    selectedTargetGroup,
    selectedPriceRange,
    selectedFlavour,
    selectedCountry,
    selectedBrand,
    selectedIndication,
    selectedBrandOrigin,
    selectedIngredient
  ]);

  // Debounce search and reset to page 1 + Auto log search for recommendation
  useEffect(() => {
    const delay = setTimeout(() => {
      setCurrentPage(1);
      fetchMedicines();

      if (searchQuery.trim().length >= 2) {
        let phone: string | undefined;
        let userId: string | undefined;
        try {
          const u = JSON.parse(localStorage.getItem("user") || "{}");
          phone = u.phone;
          userId = u.id || u._id;
        } catch (e) {}

        recommendationService.logSearch({
          keyword: searchQuery.trim(),
          category: selectedCategory || undefined,
          phone,
          userId,
        });
      }
    }, 450);
    return () => clearTimeout(delay);
  }, [searchQuery]);

  // Xử lý thêm sản phẩm vào giỏ hàng (khách vãng lai và thành viên)
  const handleAddToCart = async (med: any, qty: number = 1) => {
    const medId = med.id || med._id;

    try {
      // Dùng cartService.addProduct: nếu chưa đăng nhập sẽ lưu vào guest_cart, nếu có token sẽ gọi API giỏ hàng
      await cartService.addProduct(med, qty);
      setAddedItems((prev) => ({ ...prev, [medId]: true }));
      setTimeout(() => setAddedItems((prev) => ({ ...prev, [medId]: false })), 1500);
    } catch (err: any) {
      showToast(getLocalizedErrorMessage(err, "shop:page.addToCartError"));
    }
  };

  const hasAnyFilter = !!(
    selectedTargetGroup ||
    selectedPriceRange ||
    selectedFlavour ||
    selectedCountry ||
    selectedBrand ||
    selectedIndication ||
    selectedBrandOrigin ||
    selectedIngredient ||
    selectedClassification
  );

  const renderFilterSidebar = () => (
    <ShopFilterSidebar
      selectedTargetGroup={selectedTargetGroup}
      setSelectedTargetGroup={setSelectedTargetGroup}
      selectedPriceRange={selectedPriceRange}
      setSelectedPriceRange={setSelectedPriceRange}
      selectedFlavour={selectedFlavour}
      setSelectedFlavour={setSelectedFlavour}
      selectedCountry={selectedCountry}
      setSelectedCountry={setSelectedCountry}
      selectedBrand={selectedBrand}
      setSelectedBrand={setSelectedBrand}
      selectedIndication={selectedIndication}
      setSelectedIndication={setSelectedIndication}
      selectedBrandOrigin={selectedBrandOrigin}
      setSelectedBrandOrigin={setSelectedBrandOrigin}
      selectedIngredient={selectedIngredient}
      setSelectedIngredient={setSelectedIngredient}
      selectedClassification={selectedClassification}
      setSelectedClassification={setSelectedClassification}
      expandedSections={expandedSections}
      toggleSection={toggleSection}
      handleResetFilters={handleResetFilters}
      hasAnyFilter={hasAnyFilter}
      enableI18n={true}
    />
  );

  const hasActiveFilters = !!(selectedCategory || selectedClassification || selectedTargetGroup || selectedPriceRange || selectedCountry || selectedBrand || searchQuery);

  // Determine current active sub-category group information
  const currentSubGroupData = useMemo(() => {
    if (selectedCategory && subCategoriesByGroup[selectedCategory]) {
      return subCategoriesByGroup[selectedCategory];
    }
    // Default fallback to "Thuốc bổ" / Vitamin nếu không có match
    if (selectedCategory === "Dược mỹ phẩm") return subCategoriesByGroup["Dược mỹ phẩm"];
    if (selectedCategory === "Thuốc kháng sinh") return subCategoriesByGroup["Thuốc kháng sinh"];
    if (selectedCategory === "Thuốc giảm đau hạ sốt") return subCategoriesByGroup["Thuốc giảm đau hạ sốt"];
    if (selectedCategory === "Thiết bị y tế") return subCategoriesByGroup["Thiết bị y tế"];
    return subCategoriesByGroup["Thuốc kháng sinh"];
  }, [selectedCategory]);

  // Truy vấn trực tiếp số lượng thuốc thực tế của các danh mục con từ database MongoDB
  useEffect(() => {
    if (currentSubGroupData?.items?.length) {
      medicineService
        .getSubCategoryCounts(selectedCategory, currentSubGroupData.items)
        .then((counts) => {
          if (counts && Object.keys(counts).length > 0) {
            setRealCategoryCounts(counts);
          }
        })
        .catch(() => {});
    }
  }, [selectedCategory, currentSubGroupData]);

  // Click on a sub-category card to quick filter
  const handleSubCategoryClick = (card: SubCategoryCard) => {
    if (card.categoryValue) {
      setSelectedCategory(card.categoryValue);
      setSearchParams({ category: card.categoryValue });
    } else if (card.searchKeyword) {
      setSearchQuery(card.searchKeyword);
      setSearchParams({
        ...(selectedCategory ? { category: selectedCategory } : {}),
        search: card.searchKeyword
      });
    }
  };

  // Sorted medicines according to sorting criteria
  const sortedMedicines = useMemo(() => {
    const list = [...medicines];
    if (sortBy === "price-asc") {
      return list.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    }
    if (sortBy === "price-desc") {
      return list.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
    }
    return list; // 'bestseller'
  }, [medicines, sortBy]);

  return (
    <div className="flex flex-col gap-5 flex-1 relative">
      {/* Toast thông báo nội bộ */}
      {toastMessage && (
        <div className="fixed top-20 right-6 z-[120] bg-rose-950 text-white text-xs font-bold px-4 py-3 rounded-2xl shadow-xl border border-rose-800 flex items-center gap-2 animate-in slide-in-from-top-3">
          <AlertCircle size={16} className="text-amber-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 1. BREADCRUMB NAVIGATION (LONG CHÂU STANDARD) */}
      {/* ========================================================================= */}
      <nav className="flex items-center gap-2 text-xs font-semibold text-slate-500">
        <Link to="/" className="text-[#0057cd] hover:underline">{t("page.home")}</Link>
        <span className="text-slate-300">/</span>
        <button
          onClick={() => {
            if (selectedCategory) navigate(`/customer/shop?category=${encodeURIComponent(selectedCategory)}`);
            else navigate("/customer/shop");
          }}
          className="text-[#0057cd] hover:underline cursor-pointer"
        >
          {trSub(currentSubGroupData.parentName)}
        </button>
        <span className="text-slate-300">/</span>
        <span className="text-slate-800 font-bold">{trSub(currentSubGroupData.title)}</span>
      </nav>

      {/* ========================================================================= */}
      {/* 2. GROUP TITLE */}
      {/* ========================================================================= */}
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
          {trSub(currentSubGroupData.title)}
        </h1>
      </div>

      {/* ========================================================================= */}
      {/* 3. SUB-CATEGORY GRID CARDS (BỘ LỌC DẠNG THẺ VUÔNG BO TRÒN GIỐNG LONG CHÂU) */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-3.5">
        {currentSubGroupData.items.map((card) => {
          const isSelected =
            (card.categoryValue && selectedCategory === card.categoryValue) ||
            (card.searchKeyword && searchQuery.toLowerCase().includes(card.searchKeyword.toLowerCase()));

          return (
            <div
              key={card.id}
              onClick={() => handleSubCategoryClick(card)}
              className={`p-3 rounded-2xl border transition-all cursor-pointer flex items-center gap-3.5 bg-white group hover:shadow-md hover:border-blue-400 ${
                isSelected
                  ? "border-emerald-600 bg-blue-50/40 shadow-xs ring-2 ring-blue-500/20"
                  : "border-slate-200/80 shadow-2xs hover:bg-slate-50/50"
              }`}
            >
              {/* Product Thumbnail Box */}
              <div className="w-14 h-14 rounded-xl bg-slate-50 p-1 border border-slate-100 shrink-0 overflow-hidden flex items-center justify-center group-hover:scale-105 transition-transform">
                <img
                  src={card.image}
                  alt={card.name}
                  className="w-full h-full object-contain"
                  loading="lazy"
                  onError={(e) => {
                    // Tự động chuyển sang ảnh dự phòng nếu URL bị lỗi mạng hoặc 404
                    (e.target as HTMLImageElement).src = "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=60";
                  }}
                />
              </div>

              {/* Sub-category Info */}
              <div className="flex flex-col min-w-0">
                <span className={`text-xs font-bold leading-snug line-clamp-2 transition-colors ${
                  isSelected ? "text-[#0057cd] font-black" : "text-slate-800 group-hover:text-[#0057cd]"
                }`}>
                  {trSub(card.name)}
                </span>
                {/* Áp dụng Cách 1: Ẩn số cứng hardcode. Chỉ hiển thị khi có số lượng thực tế query trực tiếp từ MongoDB */}
                {realCategoryCounts[card.id] !== undefined ? (
                  <span className="text-[11px] text-slate-400 font-medium mt-0.5">
                    {t("page.productCount", { count: realCategoryCounts[card.id] })}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {/* Pharma-Smart Recommender & RFM Chronic Refill Component */}
      <PharmaSmartRecommender
        onSelectKeyword={(kw) => {
          setSearchQuery(kw);
        }}
        onAddToCart={(med) => {
          handleAddToCart(med);
        }}
      />

      {/* ========================================================================= */}
      {/* 4. MAIN CONTENT AREA: SIDEBAR FILTER + PRODUCT LIST */}
      {/* ========================================================================= */}
      <div className="flex flex-col lg:flex-row gap-8 flex-1 items-start w-full mt-2">

        {/* Sticky Desktop Filter Sidebar */}
        <aside className="hidden lg:block w-72 flex-shrink-0 bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs sticky top-24 max-h-[calc(100vh-120px)] overflow-y-auto no-scrollbar">
          {renderFilterSidebar()}
        </aside>

        {/* Mobile Filter Drawer */}
        {showMobileFilters && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => setShowMobileFilters(false)}></div>
            <div className="relative w-80 max-w-full bg-white h-full p-6 shadow-xl flex flex-col overflow-y-auto no-scrollbar z-10">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
                <span className="font-black text-sm uppercase tracking-wider text-slate-800">{t("page.advancedFilter")}</span>
                <button onClick={() => setShowMobileFilters(false)} className="p-1 hover:bg-slate-100 rounded-lg text-slate-500 cursor-pointer">
                  <X size={18} />
                </button>
              </div>
              {renderFilterSidebar()}
            </div>
          </div>
        )}

        {/* Products Right Column */}
        <div className="flex-1 flex flex-col w-full">

          {/* ========================================================================= */}
          {/* SORTING TOOLBAR (CHUẨN CHUỖI LONG CHÂU: BÁN CHẠY / GIÁ THẤP / GIÁ CAO) */}
          {/* ========================================================================= */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-2xs mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-black text-slate-900">{t("page.productListTitle")}</h2>
                <span className="text-xs text-slate-400 font-semibold">({totalItems || sortedMedicines.length})</span>
              </div>
              <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                {t("page.rxNotice")}
              </p>
            </div>

            {/* Mobile Filter Button */}
            <div className="flex items-center justify-between sm:justify-end gap-2.5">
              <button
                onClick={() => setShowMobileFilters(true)}
                className="lg:hidden px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-full text-xs font-bold text-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Filter size={13} className="text-[#0057cd]" />
                <span>{t("page.filterBtn")}</span>
                {hasActiveFilters && <span className="w-1.5 h-1.5 bg-rose-500 rounded-full"></span>}
              </button>

              {/* Sorting Pills */}
              <div className="flex items-center gap-1.5 text-xs font-bold">
                <span className="text-slate-500 text-xs hidden sm:inline font-medium">{t("page.sortBy")}</span>
                
                <button
                  onClick={() => setSortBy("bestseller")}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    sortBy === "bestseller"
                      ? "bg-[#0057cd] text-white shadow-xs"
                      : "bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200"
                  }`}
                >
                  {t("page.sortBestSeller")}
                </button>

                <button
                  onClick={() => setSortBy("price-asc")}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    sortBy === "price-asc"
                      ? "bg-[#0057cd] text-white shadow-xs"
                      : "bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200"
                  }`}
                >
                  {t("page.sortPriceAsc")}
                </button>

                <button
                  onClick={() => setSortBy("price-desc")}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    sortBy === "price-desc"
                      ? "bg-[#0057cd] text-white shadow-xs"
                      : "bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200"
                  }`}
                >
                  {t("page.sortPriceDesc")}
                </button>
              </div>
            </div>
          </div>

          {/* Active Filter Pills Tags */}
          {hasActiveFilters && (
            <div className="flex flex-wrap items-center gap-2 mb-4 text-xs">
              <span className="font-bold text-slate-400 mr-1 uppercase text-[10px]">{t("page.activeFilters")}</span>
              {searchQuery && (
                <span className="px-3 py-1 bg-slate-100 text-slate-700 font-bold rounded-xl flex items-center gap-1.5">
                  {t("page.keywordChip", { query: searchQuery })}
                  <X size={12} className="cursor-pointer text-slate-400 hover:text-slate-650" onClick={() => setSearchQuery("")} />
                </span>
              )}
              {selectedCategory && (
                <span className="px-3 py-1 bg-blue-50 text-blue-700 font-bold rounded-xl flex items-center gap-1.5 border border-blue-100">
                  {t("page.categoryChip", { category: translateCategory(selectedCategory, currentLng) })}
                  <X size={12} className="cursor-pointer text-blue-400 hover:text-blue-700" onClick={() => setSelectedCategory("")} />
                </span>
              )}
              {selectedPriceRange && (
                <span className="px-3 py-1 bg-amber-50 text-amber-700 font-bold rounded-xl flex items-center gap-1.5 border border-amber-100">
                  {t("page.priceChip", { price: selectedPriceRange })}
                  <X size={12} className="cursor-pointer text-amber-400 hover:text-amber-700" onClick={() => setSelectedPriceRange("")} />
                </span>
              )}
              <button
                onClick={handleResetFilters}
                className="text-rose-500 hover:text-rose-700 font-black uppercase text-[10px] tracking-wider ml-1 cursor-pointer"
              >
                {t("page.clearFilters")}
              </button>
            </div>
          )}

          {/* Product Cards Grid */}
          {loading ? (
            <div className="flex flex-col items-center justify-center py-32 gap-3">
              <Loader2 size={36} className="animate-spin text-emerald-600" />
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{t("page.loading")}</span>
            </div>
          ) : sortedMedicines.length > 0 ? (
            <div className="flex flex-col gap-8 flex-1 justify-between">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5">
                {sortedMedicines.map((med) => {
                  const medId = med.id || med._id;
                  return (
                    <MedicineCard
                      key={medId}
                      med={med}
                      added={!!addedItems[medId]}
                      isWishlisted={isInWishlist(medId)}
                      onToggleWishlist={toggleWishlist}
                      onClick={() => { navigate(`/customer/product/${medId}`); }}
                      onAddToCart={(m, qty, _unit) => { handleAddToCart(m, qty); }}
                      enableI18n={true}
                    />
                  );
                })}
              </div>

              {/* Styled Pagination Controls */}
              <Pagination
                currentPage={currentPage}
                setCurrentPage={setCurrentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                enableI18n={true}
              />
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-16 text-center flex flex-col items-center justify-center">
              <Info size={40} className="text-slate-300 mb-3" />
              <h3 className="font-extrabold text-slate-700 text-md">{t("page.emptyTitle")}</h3>
              <p className="text-slate-400 text-xs mt-1.5 max-w-sm font-semibold">
                {t("page.emptyDesc")}
              </p>
            </div>
          )}
        </div>
      </div>
      {/* Sản phẩm đã được đồng bộ hóa sang trang /customer/product/:id chuẩn Long Châu */}
    </div>
  );
}
