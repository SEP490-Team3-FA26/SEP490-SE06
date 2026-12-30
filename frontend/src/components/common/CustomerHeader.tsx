import React, { useState, useEffect, useRef } from "react";
import { Link, useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatNumber, formatVND } from "../../i18n/format";
import { getLocalizedErrorMessage } from "../../i18n/errorMessage";
import {
  EN_DEMO_DISCLAIMER,
  getEnglishSubtitle,
  getLocalizedMedicineField,
  isDemoEnglishTranslation,
  translateUnit,
  translateUnitOrPackaging,
} from "../../i18n/medicineLocalization";
import {
  Search, ShoppingCart, Heart, Award, Truck, ShieldCheck,
  PhoneCall, FileText, MapPin, UploadCloud, ChevronDown,
  ChevronRight, X, Loader2, BrainCircuit, Star, LogOut,
  User, ClipboardList, Pill, Flame, CheckCircle2, AlertCircle,
  Menu, XCircle, PackageSearch, Mic, ScanLine, Smartphone, Square,
  Sparkles, HeartPulse, Stethoscope, Scale, Eye, Apple, Brain,
  Droplets, Wind, Bone, MoreHorizontal, Activity, Info
} from "lucide-react";
import { useVoiceInput } from "../../hooks/useVoiceInput";
import { authService, userService, cartService, medicineService } from "../../services";
import { wishlistService } from "../../services/sales/wishlist.service";
import {
  AUTH_LOGIN_REQUIRED_EVENT,
  AUTH_TOKEN_CHANGED_EVENT,
  notifyAuthLoginRequired,
  notifyAuthTokenChanged,
} from "../../utils/authEvents";
import { LoginRequiredModal } from "./LoginRequiredModal";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { MascotLogoIcon } from "../ui/Logo";

// Top trending tags under search bar (Long Chau style)
const headerTrendingTags = [
  "Canxi", "Omega 3", "Kẽm", "Sắt", "Kem chống nắng",
  "Thuốc nhỏ mắt", "Sữa rửa mặt", "Men vi sinh", "Dung dịch vệ sinh", "Vitamin C"
];

// Danh sách dược phẩm gợi ý mặc định được tin dùng (chuẩn Bộ Y Tế GPP) khi mở ô tìm kiếm
const DEFAULT_SUGGESTED_MEDICINES = [
  {
    id: "sug-1",
    _id: "sug-1",
    name: "Panadol Extra Đỏ Giảm Đau Hạ Sốt",
    price: 36000,
    unit: "Hộp 15 vỉ",
    active_ingredient: "Paracetamol 500mg, Caffeine 65mg",
    drug_classification: "NON_PRESCRIPTION_OTC",
    image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=500&auto=format&fit=crop&q=60"
  },
  {
    id: "sug-2",
    _id: "sug-2",
    name: "Vitamin C Berocca Bổ Sung Đề Kháng",
    price: 185000,
    unit: "Tuýp 10 viên",
    active_ingredient: "Vitamin C, B, Canxi, Magie",
    drug_classification: "NON_PRESCRIPTION_OTC",
    image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=500&auto=format&fit=crop&q=60"
  },
  {
    id: "sug-3",
    _id: "sug-3",
    name: "Dầu Cá Omega-3 Kirkland Tinh Khiết",
    price: 495000,
    unit: "Lọ 400 viên",
    active_ingredient: "DHA, EPA 1000mg",
    drug_classification: "NON_PRESCRIPTION_OTC",
    image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60"
  },
  {
    id: "sug-4",
    _id: "sug-4",
    name: "Men Vi Sinh Bio-acimin Gold Tiêu Hóa",
    price: 165000,
    unit: "Hộp 30 gói",
    active_ingredient: "Bacillus subtilis, Lactobacillus",
    drug_classification: "NON_PRESCRIPTION_OTC",
    image: "https://images.unsplash.com/photo-1576602976047-174e57a47881?w=500&auto=format&fit=crop&q=60"
  }
];

// Đường dẫn tài nguyên Mega Menu (ưu tiên CDN từ biến môi trường, fallback về thư mục tĩnh nội bộ)
const MEGA_MENU_CDN = (import.meta as any).env?.VITE_MEGA_MENU_CDN_URL || "/images/mega-menu";

// Type definitions for Long Chau style Mega Menu
export interface QuickSubCard {
  title: string;
  image?: string;
  search?: string;
  category?: string;
  subCategoryParam?: string;
  isMore?: boolean;
}

export interface BestSellerProduct {
  id: string;
  name: string;
  price: number;
  originalPrice?: number;
  discountPercent?: number;
  image: string;
  unit?: string;
  packSpec?: string;
}

export interface SubCategoryGroup {
  title: string;
  iconName: string;
  subCategoryParam: string;
  quickCards: QuickSubCard[];
  bestSellers: BestSellerProduct[];
}

export interface CategoryGroup {
  id: string;
  name: string;
  categoryParam?: string;
  href?: string;
  hasDropdown: boolean;
  subGroups?: SubCategoryGroup[];
}

// Icon helper function for dynamic Lucide icons
function getSubCategoryIcon(iconName?: string) {
  switch (iconName) {
    case "Pill": return Pill;
    case "ShieldCheck": return ShieldCheck;
    case "Scale": return Scale;
    case "Eye": return Eye;
    case "Apple": return Apple;
    case "Brain": return Brain;
    case "Sparkles": return Sparkles;
    case "Droplets": return Droplets;
    case "HeartPulse": return HeartPulse;
    case "Wind": return Wind;
    case "Bone": return Bone;
    case "Activity": return Activity;
    case "Stethoscope": return Stethoscope;
    default: return Pill;
  }
}

// Mega Menu Dropdown Hierarchy (Long Chau standard 1:1)
export const navigationCategoryGroups: CategoryGroup[] = [
  {
    id: "thuc-pham-chuc-nang",
    name: "Thực phẩm chức năng",
    categoryParam: "Thuốc bổ",
    hasDropdown: true,
    subGroups: [
      {
        title: "Vitamin & Khoáng chất",
        iconName: "Pill",
        subCategoryParam: "Vitamin & Khoáng chất",
        quickCards: [
          { title: "Dầu cá - Omega 3", image: `${MEGA_MENU_CDN}/card_omega3.jpg`, search: "Omega 3" },
          { title: "Kẽm - Magie", image: `${MEGA_MENU_CDN}/card_zinc.jpg`, search: "Kẽm" },
          { title: "Vitamin tổng hợp", image: `${MEGA_MENU_CDN}/card_multivit.jpg`, search: "Vitamin tổng hợp" },
          { title: "Canxi & Vitamin D", image: `${MEGA_MENU_CDN}/card_calcium.jpg`, search: "Canxi" },
          { title: "Vitamin C", image: `${MEGA_MENU_CDN}/card_vitc.jpg`, search: "Vitamin C" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          {
            id: "tpcn-bs-1",
            name: "Viên uống hỗ trợ cải thiện sức đề kháng cho cơ thể ZINCELITE Vitamins For...",
            price: 295000,
            image: `${MEGA_MENU_CDN}/bs_zincelite.jpg`,
            unit: "Hộp",
            packSpec: "Hộp 30 Viên"
          },
          {
            id: "tpcn-bs-2",
            name: "Viên uống bổ sung Vitamin và khoáng chất, giúp tăng đề kháng Nature's Way...",
            price: 540000,
            image: `${MEGA_MENU_CDN}/bs_multivitamin.jpg`,
            unit: "Hộp",
            packSpec: "Hộp 200 Viên"
          },
          {
            id: "tpcn-bs-3",
            name: "Siro hỗ trợ hấp thu canxi, giúp xương, răng chắc khỏe Nature's Way Kids Smart...",
            price: 360000,
            originalPrice: 400000,
            discountPercent: 10,
            image: `${MEGA_MENU_CDN}/bs_kids_drops.jpg`,
            unit: "Hộp",
            packSpec: "Hộp x 11ml"
          },
          {
            id: "tpcn-bs-4",
            name: "Viên uống hỗ trợ giảm mệt mỏi New Nordic Active Liver...",
            price: 468000,
            image: `${MEGA_MENU_CDN}/bs_herbal_liver.jpg`,
            unit: "Hộp",
            packSpec: "Hộp 30 Viên"
          },
          {
            id: "tpcn-bs-5",
            name: "Siro bổ sung kẽm và hỗ trợ kích thích thèm ăn Kids Smart Liquid Zinc...",
            price: 355500,
            originalPrice: 395000,
            discountPercent: 10,
            image: `${MEGA_MENU_CDN}/bs_kids_zinc.jpg`,
            unit: "Hộp",
            packSpec: "Chai 120ml"
          }
        ]
      },
      {
        title: "Miễn dịch - Đề kháng",
        iconName: "ShieldCheck",
        subCategoryParam: "Miễn dịch",
        quickCards: [
          { title: "Tăng đề kháng hô hấp", image: `${MEGA_MENU_CDN}/lungcare.png`, search: "Đề kháng" },
          { title: "Đông trùng hạ thảo", image: `${MEGA_MENU_CDN}/sub_cordyceps.png`, search: "Đông trùng" },
          { title: "Keo ong xanh", image: `${MEGA_MENU_CDN}/sub_herbal.png`, search: "Keo ong" },
          { title: "Hồng sâm linh chi", image: `${MEGA_MENU_CDN}/echina.png`, search: "Hồng sâm" },
          { title: "Siro tăng đề kháng", image: `${MEGA_MENU_CDN}/sub_siro.png`, search: "Siro đề kháng" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "md-1", name: "Viên uống tăng cường miễn dịch Thymomodulin 80mg...", price: 185000, image: `${MEGA_MENU_CDN}/thymoglucan.png`, unit: "Hộp" },
          { id: "md-2", name: "Tinh chất keo ong xanh Kotimogin tăng đề kháng...", price: 340000, image: `${MEGA_MENU_CDN}/kotimogin.png`, unit: "Lọ" },
          { id: "md-3", name: "Siro tăng đề kháng Echina Immuno 120ml...", price: 320000, originalPrice: 350000, discountPercent: 8, image: `${MEGA_MENU_CDN}/echina.png`, unit: "Chai" },
          { id: "md-4", name: "Đông trùng hạ thảo Cordyceps Pure Nutrition...", price: 680000, image: `${MEGA_MENU_CDN}/cordyceps.png`, unit: "Hộp" },
          { id: "md-5", name: "Viên uống bổ phổi Lung Care tăng đề kháng thở...", price: 490000, image: `${MEGA_MENU_CDN}/lungcare.png`, unit: "Lọ" }
        ]
      },
      {
        title: "Sinh lý - Nội tiết tố",
        iconName: "Scale",
        subCategoryParam: "Sinh lý - Nội tiết tố",
        quickCards: [
          { title: "Tăng sinh lý nam", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Sinh lý nam" },
          { title: "Cân bằng nội tiết nữ", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Nội tiết tố" },
          { title: "Hỗ trợ tuyến tiền liệt", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Tiền liệt tuyến" },
          { title: "Tinh chất hàu biển", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Hàu biển" },
          { title: "Hoa anh thảo", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Hoa anh thảo" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "sl-1", name: "Viên uống Sâm Angela Gold giúp tăng cường nội tiết tố nữ...", price: 720000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "sl-2", name: "Tinh chất hàu Oyster Plus Goodhealth New Zealand...", price: 420000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "sl-3", name: "Viên uống tinh dầu hoa anh thảo Blackmores Evening Primrose...", price: 580000, originalPrice: 650000, discountPercent: 11, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "sl-4", name: "Viên uống mầm đậu nành Non-GMO DHC Soy Isoflavones...", price: 260000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Gói" },
          { id: "sl-5", name: "Alipas New hỗ trợ tăng cường sinh lực phái mạnh...", price: 750000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Lọ" }
        ]
      },
      {
        title: "Mắt - Thị lực",
        iconName: "Eye",
        subCategoryParam: "Mắt",
        quickCards: [
          { title: "Lutein & Zeaxanthin", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Lutein" },
          { title: "Bổ mắt việt quất", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Việt quất" },
          { title: "Dầu cá bổ mắt DHA", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Bổ mắt" },
          { title: "Nước mắt nhân tạo", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Nhỏ mắt" },
          { title: "Chống mỏi mắt vi tính", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Mỏi mắt" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "ey-1", name: "Viên uống bổ mắt WIT Ecogreen bảo vệ võng mạc và thủy tinh thể...", price: 330000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "ey-2", name: "Dầu cá Blackmores Fish Oil 1000mg không mùi tanh...", price: 490000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "ey-3", name: "Dung dịch nhỏ mắt Systane Ultra bôi trơn mắt nhân tạo...", price: 110000, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "ey-4", name: "Viên sáng mắt Traphaco giảm cận thị và mỏi mắt...", price: 85000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "ey-5", name: "Ocuvite Lutein Bausch & Lomb chống thoái hóa điểm vàng...", price: 290000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Hộp" }
        ]
      },
      {
        title: "Tiêu hóa",
        iconName: "Apple",
        subCategoryParam: "Hỗ trợ tiêu hóa",
        quickCards: [
          { title: "Men vi sinh & Probiotic", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Men vi sinh" },
          { title: "Dạ dày & Men tiêu hóa", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Dạ dày" },
          { title: "Nhuận tràng ngừa táo", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Táo bón" },
          { title: "Bổ gan giải độc", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Bổ gan" },
          { title: "Đại tràng co thắt", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Đại tràng" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "th-1", name: "Men vi sinh Enterogermina 4 tỷ bào tử sống hỗ trợ đường ruột...", price: 235000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "th-2", name: "Bổ gan Boganic Premium Traphaco giải độc rượu bia...", price: 165000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "th-3", name: "Men vi sinh BioGaia Protectis dạng giọt cho trẻ sơ sinh...", price: 415000, originalPrice: 450000, discountPercent: 8, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "th-4", name: "Cốm vi sinh Bio-Acimin Gold cân bằng hệ vi sinh đường ruột...", price: 160000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "th-5", name: "Bột dạ dày Nano Curcumin OIC hỗ trợ lành vết loét...", price: 480000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Hộp" }
        ]
      },
      {
        title: "Thần kinh não",
        iconName: "Brain",
        subCategoryParam: "Thần kinh não",
        quickCards: [
          { title: "Ginkgo Biloba bổ não", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Ginkgo" },
          { title: "Hoạt huyết dưỡng não", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Hoạt huyết" },
          { title: "Giúp ngủ ngon Melatonin", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Melatonin" },
          { title: "Phòng ngừa đột quỵ", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Đột quỵ" },
          { title: "Vitamin 3B thần kinh", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Vitamin 3B" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "tk-1", name: "Viên uống OTIV Ecogreen tăng cường trí nhớ, giảm đau đầu...", price: 330000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "tk-2", name: "Ginkgo Biloba 120mg Nature's Bounty cải thiện tuần hoàn não...", price: 290000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "tk-3", name: "Viên ngủ ngon Natrol Melatonin 5mg hương dâu...", price: 280000, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "tk-4", name: "Cerecaps Hoạt Huyết Đa Năng Traphaco...", price: 82000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "tk-5", name: "Nattokinase 2000FU Noguchi Nhật Bản tan cục máu đông...", price: 540000, originalPrice: 600000, discountPercent: 10, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Lọ" }
        ]
      },
      {
        title: "Hỗ trợ làm đẹp",
        iconName: "Sparkles",
        subCategoryParam: "Làm đẹp",
        quickCards: [
          { title: "Collagen nước & viên", image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=80", search: "Collagen" },
          { title: "Vitamin E đỏ tự nhiên", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Vitamin E" },
          { title: "Trắng da Glutathione", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Trắng da" },
          { title: "Ngăn rụng & mọc tóc", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Biotin" },
          { title: "Chống lão hóa CoQ10", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Chống lão hóa" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "ld-1", name: "Nước uống Shiseido The Collagen Nhật Bản dưỡng da căng mọng...", price: 590000, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "ld-2", name: "Vitamin E đỏ Nga Mirrolla 400mg chống oxy hóa toàn diện...", price: 135000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "ld-3", name: "Viên uống mọc tóc Natrol Biotin 10,000mcg làm dày tóc...", price: 310000, originalPrice: 350000, discountPercent: 11, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "ld-4", name: "Viên uống sáng da DHC Coix Extract hạt ý dĩ...", price: 160000, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Gói" },
          { id: "ld-5", name: "Collagen Youtheory Type 1 2 3 của Mỹ 390 viên...", price: 620000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Lọ" }
        ]
      },
      {
        title: "Đường huyết - Tiểu đường",
        iconName: "Droplets",
        subCategoryParam: "Tiểu đường",
        quickCards: [
          { title: "Dây thìa canh hạ đường", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Dây thìa canh" },
          { title: "Đường ăn kiêng", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Đường ăn kiêng" },
          { title: "Sữa y học tiểu đường", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Tiểu đường" },
          { title: "Que thử đường huyết", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Que thử" },
          { title: "Khổ qua rừng thảo dược", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Khổ qua" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "td-1", name: "Viên uống Diabetna Dây thìa canh chuẩn hóa Nam Dược...", price: 115000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "td-2", name: "Sữa bột Glucerna Abbott 850g kiểm soát đường huyết...", price: 820000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Lon" },
          { id: "td-3", name: "Đường ăn kiêng Canderel Stevia tự nhiên không calo...", price: 78000, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "td-4", name: "Advanced Glucose Support ổn định chỉ số HbA1c...", price: 560000, originalPrice: 620000, discountPercent: 10, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "td-5", name: "Trà túi lọc Khổ Qua Rừng Mudaru thanh nhiệt hạ đường...", price: 125000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Hộp" }
        ]
      },
      {
        title: "Tim mạch - Huyết áp",
        iconName: "HeartPulse",
        subCategoryParam: "Tim mạch",
        quickCards: [
          { title: "Coenzyme Q10 tim mạch", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "CoQ10" },
          { title: "Giảm mỡ máu", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Mỡ máu" },
          { title: "Ổn định huyết áp", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Huyết áp" },
          { title: "Omega 3 tinh khiết", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Omega 3" },
          { title: "Tỏi đen lên men", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Tỏi đen" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "tm-1", name: "CoQ10 150mg Blackmores bảo vệ cơ tim, phòng suy tim...", price: 560000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "tm-2", name: "Tỏi đen Sakura Allium Sativum bền vững thành mạch...", price: 210000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "tm-3", name: "Viên hạ mỡ máu Lipixgo giảm cholesterol xấu LDL...", price: 450000, originalPrice: 500000, discountPercent: 10, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "tm-4", name: "Trà Hoa Hòe Thái Bình làm bền mao mạch, ngừa tai biến...", price: 65000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Gói" },
          { id: "tm-5", name: "Nattokinase Doctor's Best 2000FU của Mỹ...", price: 490000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Lọ" }
        ]
      },
      {
        title: "Hô hấp - Tai mũi họng",
        iconName: "Wind",
        subCategoryParam: "Hô hấp",
        quickCards: [
          { title: "Bổ phổi giảm ho", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Siro ho" },
          { title: "Xịt họng keo ong", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Xịt họng" },
          { title: "Viên ngậm thông họng", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Viên ngậm" },
          { title: "Xịt mũi nước biển sâu", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Xịt mũi" },
          { title: "Xông mũi họng tinh dầu", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Tinh dầu xông" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "hh-1", name: "Siro ho Prospan Engelhard Đức chiết xuất lá thường xuân...", price: 135000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "hh-2", name: "Xịt họng Betadine Sore Throat Spray kháng khuẩn sâu...", price: 120000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "hh-3", name: "Xịt mũi nước biển sâu Xisat người lớn 75ml...", price: 38000, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "hh-4", name: "Kẹo ngậm thảo dược Eugica giảm rát họng khản tiếng...", price: 42000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "hh-5", name: "Viên uống Lung Care bổ phổi ngừa viêm đường thở...", price: 490000, originalPrice: 550000, discountPercent: 11, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Lọ" }
        ]
      },
      {
        title: "Cơ xương khớp",
        iconName: "Bone",
        subCategoryParam: "Cơ xương khớp",
        quickCards: [
          { title: "Glucosamine 1500mg", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Glucosamine" },
          { title: "Canxi Nano & D3 K2", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Canxi" },
          { title: "Collagen Type 2 sụn khớp", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Khớp" },
          { title: "Sụn vi cá mập", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Sụn vi cá" },
          { title: "Cao dán giảm đau", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Salonpas" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "xk-1", name: "Viên uống Glucosamine Orihiro 1500mg Nhật Bản tái tạo sụn...", price: 610000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "xk-2", name: "Viên bổ khớp JEX Max Peptan giảm đau thoái hóa khớp...", price: 350000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "xk-3", name: "Canxi hữu cơ sinh học Calci Mk7 Max Ba Lan 60 viên...", price: 390000, originalPrice: 430000, discountPercent: 9, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "xk-4", name: "Sụn vi cá mập Shark Cartilage Costar Úc 365 viên...", price: 680000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Lọ" },
          { id: "xk-5", name: "Cao dán giảm đau Salonpas Diclofenac Hisamitsu Nhật...", price: 55000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Gói" }
        ]
      }
    ]
  },
  {
    id: "duoc-my-pham",
    name: "Dược mỹ phẩm",
    categoryParam: "Dược mỹ phẩm",
    hasDropdown: true,
    subGroups: [
      {
        title: "Chăm sóc da mặt",
        iconName: "Sparkles",
        subCategoryParam: "Chăm sóc da mặt",
        quickCards: [
          { title: "Sữa rửa mặt", image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=80", search: "Sữa rửa mặt" },
          { title: "Kem chống nắng", image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=200&auto=format&fit=crop&q=80", search: "Kem chống nắng" },
          { title: "Serum phục hồi B5", image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=200&auto=format&fit=crop&q=80", search: "Serum B5" },
          { title: "Nước tẩy trang", image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=80", search: "Tẩy trang" },
          { title: "Xịt khoáng làm dịu", image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=200&auto=format&fit=crop&q=80", search: "Xịt khoáng" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "dmp-1", name: "Gel rửa mặt La Roche-Posay Effaclar cho da dầu mụn 200ml...", price: 385000, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "dmp-2", name: "Kem chống nắng La Roche-Posay Anthelios kiểm soát dầu 50ml...", price: 495000, image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=300&auto=format&fit=crop&q=80", unit: "Tuýp" },
          { id: "dmp-3", name: "Nước tẩy trang Bioderma Sensibio H2O nắp hồng 500ml...", price: 420000, originalPrice: 470000, discountPercent: 11, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "dmp-4", name: "Sữa dưỡng ẩm CeraVe Daily Moisturizing Lotion 236ml...", price: 345000, image: "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "dmp-5", name: "Serum cấp nước phục hồi da The Ordinary Hyaluronic Acid 2%...", price: 235000, image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=300&auto=format&fit=crop&q=80", unit: "Lọ" }
        ]
      },
      {
        title: "Chăm sóc cơ thể & Tóc",
        iconName: "Apple",
        subCategoryParam: "Chăm sóc cơ thể",
        quickCards: [
          { title: "Sữa tắm dưỡng ẩm", image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=80", search: "Sữa tắm" },
          { title: "Dầu gội trị gàu", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Dầu gội" },
          { title: "Dưỡng thể", image: "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=200&auto=format&fit=crop&q=80", search: "Dưỡng thể" },
          { title: "Lăn khử mùi", image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=200&auto=format&fit=crop&q=80", search: "Lăn khử mùi" },
          { title: "Dưỡng móng & tay", image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=200&auto=format&fit=crop&q=80", search: "Kem tay" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "ct-1", name: "Sữa tắm Eucerin pH5 dưỡng ẩm bảo vệ da nhạy cảm...", price: 290000, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "ct-2", name: "Dầu gội dược liệu Thái Dương 7 trị gàu ngứa...", price: 115000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "ct-3", name: "Lăn khử mùi Etiaxil đặc trị mồ hôi không mùi 15ml...", price: 240000, image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "ct-4", name: "Kem dưỡng ẩm mờ sẹo Avene Cicalfate+ 40ml...", price: 330000, image: "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=300&auto=format&fit=crop&q=80", unit: "Tuýp" },
          { id: "ct-5", name: "Sữa dưỡng thể phục hồi Cetaphil Moisturizing Lotion 591ml...", price: 410000, image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=300&auto=format&fit=crop&q=80", unit: "Chai" }
        ]
      }
    ]
  },
  {
    id: "thuoc",
    name: "Thuốc",
    categoryParam: "Thuốc kháng sinh",
    hasDropdown: true,
    subGroups: [
      {
        title: "Thuốc kê đơn (Rx)",
        iconName: "Stethoscope",
        subCategoryParam: "Thuốc kê đơn",
        quickCards: [
          { title: "Kháng sinh đường uống", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Kháng sinh" },
          { title: "Thuốc tim mạch huyết áp", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Huyết áp" },
          { title: "Kháng đông & mạch máu", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Kháng đông" },
          { title: "Thuốc hướng thần kinh", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Thần kinh" },
          { title: "Thuốc tiểu đường insulin", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Tiểu đường" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "rx-1", name: "Augmentin 1g GlaxoSmithKline kháng sinh phổ rộng...", price: 215000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "rx-2", name: "Amlor 5mg Pfizer điều trị tăng huyết áp vô căn...", price: 345000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "rx-3", name: "Glucophage 500mg Merck điều trị đái tháo đường typ 2...", price: 125000, image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "rx-4", name: "Nexium Mups 40mg AstraZeneca trị trào ngược dạ dày...", price: 380000, image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "rx-5", name: "Lipitor 20mg Pfizer hạ mỡ máu phòng ngừa xơ vữa...", price: 495000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Hộp" }
        ]
      },
      {
        title: "Thuốc không kê đơn (OTC)",
        iconName: "Pill",
        subCategoryParam: "Thuốc không kê đơn",
        quickCards: [
          { title: "Giảm đau & Hạ sốt", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Giảm đau" },
          { title: "Thuốc ho cảm cúm", image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?w=200&auto=format&fit=crop&q=80", search: "Thuốc ho" },
          { title: "Dạ dày & Tiêu chảy", image: "https://images.unsplash.com/photo-1577401239170-897942555fb3?w=200&auto=format&fit=crop&q=80", search: "Dạ dày" },
          { title: "Chống dị ứng mề đay", image: "https://images.unsplash.com/photo-1584362917165-526a968579e8?w=200&auto=format&fit=crop&q=80", search: "Dị ứng" },
          { title: "Miếng dán Salonpas", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Salonpas" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "otc-1", name: "Panadol Extra giảm đau hạ sốt đỏ hộp 15 vỉ x 12 viên...", price: 185000, image: `${MEGA_MENU_CDN}/bs_panadol.jpg`, unit: "Hộp" },
          { id: "otc-2", name: "Efferalgan 500mg viên sủi hạ sốt nhanh vị chanh...", price: 68000, image: `${MEGA_MENU_CDN}/bs_efferalgan.jpg`, unit: "Hộp" },
          { id: "otc-3", name: "Thuốc ho thảo dược Eugica đỏ viên nang mềm...", price: 65000, image: `${MEGA_MENU_CDN}/bs_eugica.jpg`, unit: "Hộp" },
          { id: "otc-4", name: "Gói hỗ trợ trào ngược dạ dày Gaviscon Dual Action...", price: 165000, image: "https://images.unsplash.com/photo-1628771065518-0d82f1938462?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "otc-5", name: "Smecta gói pha hỗn dịch điều trị tiêu chảy cấp...", price: 110000, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Hộp" }
        ]
      }
    ]
  },
  {
    id: "cham-soc-ca-nhan",
    name: "Chăm sóc cá nhân",
    categoryParam: "Chăm sóc cá nhân",
    hasDropdown: true,
    subGroups: [
      {
        title: "Vệ sinh hàng ngày",
        iconName: "Sparkles",
        subCategoryParam: "Vệ sinh hàng ngày",
        quickCards: [
          { title: "Dung dịch vệ sinh phụ nữ", image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=200&auto=format&fit=crop&q=80", search: "Dung dịch vệ sinh" },
          { title: "Nước súc miệng diệt khuẩn", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Nước súc miệng" },
          { title: "Băng vệ sinh thảo dược", image: "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=200&auto=format&fit=crop&q=80", search: "Băng vệ sinh" },
          { title: "Bao cao su & Gel bôi trơn", image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=200&auto=format&fit=crop&q=80", search: "Bao cao su" },
          { title: "Khăn ướt kháng khuẩn", image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=200&auto=format&fit=crop&q=80", search: "Khăn ướt" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "cs-1", name: "Dung dịch vệ sinh Dạ Hương trà xanh làm sạch dịu nhẹ 120ml...", price: 38000, image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "cs-2", name: "Nước súc miệng Listerine Cool Mint bạc hà the mát 750ml...", price: 135000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Chai" },
          { id: "cs-3", name: "Bao cao su Durex Fetherlite Ultima siêu mỏng hộp 12 cái...", price: 195000, image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "cs-4", name: "Kem đánh răng Sensodyne phục hồi răng ê buốt 100g...", price: 72000, image: "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=300&auto=format&fit=crop&q=80", unit: "Tuýp" },
          { id: "cs-5", name: "Dung dịch sát khuẩn tay nhanh Asirub 500ml...", price: 65000, image: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=300&auto=format&fit=crop&q=80", unit: "Chai" }
        ]
      }
    ]
  },
  {
    id: "thiet-bi-y-te",
    name: "Thiết bị y tế",
    categoryParam: "Thiết bị y tế",
    hasDropdown: true,
    subGroups: [
      {
        title: "Dụng cụ theo dõi sức khỏe",
        iconName: "Activity",
        subCategoryParam: "Dụng cụ theo dõi",
        quickCards: [
          { title: "Máy đo huyết áp Omron", image: "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=200&auto=format&fit=crop&q=80", search: "Máy đo huyết áp" },
          { title: "Máy & Que thử đường huyết", image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=200&auto=format&fit=crop&q=80", search: "Que thử đường huyết" },
          { title: "Nhiệt kế hồng ngoại", image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=200&auto=format&fit=crop&q=80", search: "Nhiệt kế" },
          { title: "Máy đo nồng độ SpO2", image: "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=200&auto=format&fit=crop&q=80", search: "SpO2" },
          { title: "Khẩu trang y tế 4 lớp", image: "https://images.unsplash.com/photo-1586942593568-29361efcd571?w=200&auto=format&fit=crop&q=80", search: "Khẩu trang" },
          { title: "Xem thêm", isMore: true }
        ],
        bestSellers: [
          { id: "tb-1", name: "Máy đo huyết áp bắp tay tự động Omron HEM-7120 Nhật Bản...", price: 890000, image: "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=300&auto=format&fit=crop&q=80", unit: "Máy" },
          { id: "tb-2", name: "Máy đo đường huyết Accu-Chek Instant thế hệ mới...", price: 790000, image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80", unit: "Bộ" },
          { id: "tb-3", name: "Nhiệt kế điện tử hồng ngoại đo trán Microlife NC200...", price: 780000, originalPrice: 850000, discountPercent: 8, image: "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=300&auto=format&fit=crop&q=80", unit: "Cái" },
          { id: "tb-4", name: "Hộp 50 chiếc khẩu trang y tế kháng khuẩn 4 lớp chuẩn Bộ Y Tế...", price: 35000, image: "https://images.unsplash.com/photo-1586942593568-29361efcd571?w=300&auto=format&fit=crop&q=80", unit: "Hộp" },
          { id: "tb-5", name: "Máy đo SpO2 kẹp ngón tay Yuwell YX301 có cảnh báo pin yếu...", price: 390000, image: "https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?w=300&auto=format&fit=crop&q=80", unit: "Cái" }
        ]
      }
    ]
  },
  {
    id: "tiem-chung",
    name: "Tiêm chủng",
    href: "/customer/shop?category=Thiết bị y tế",
    hasDropdown: false
  },
  {
    id: "benh-va-goc-suc-khoe",
    name: "Tư vấn AI & Bệnh",
    href: "/customer/ai-consult",
    hasDropdown: false
  },
  {
    id: "he-thong-nha-thuoc",
    name: "Hệ thống nhà thuốc",
    href: "/customer/shop",
    hasDropdown: false
  }
];

export interface CustomerHeaderProps {
  cartIconRef?: any;
}

// Ánh xạ nhãn menu tĩnh sang key i18n có ngữ nghĩa (giữ nguyên categoryParam/subCategoryParam/search gửi API)
const HEADER_MENU_LABEL_KEYS: Record<string, string> = {
  "Thực phẩm chức năng": "header.menu.supplements",
  "Vitamin & Khoáng chất": "header.menu.vitaminsMinerals",
  "Dầu cá - Omega 3": "header.menu.fishOilOmega",
  "Kẽm - Magie": "header.menu.zincMagnesium",
  "Vitamin tổng hợp": "header.menu.multivitamin",
  "Xem thêm": "header.mega.viewMore",
  "Miễn dịch - Đề kháng": "header.menu.immunity",
  "Tăng đề kháng hô hấp": "header.menu.respiratoryImmunity",
  "Đông trùng hạ thảo": "header.menu.cordyceps",
  "Hồng sâm linh chi": "header.menu.redGinseng",
  "Siro tăng đề kháng": "header.menu.immunitySyrup",
  "Sinh lý - Nội tiết tố": "header.menu.vitalityHormones",
  "Tăng sinh lý nam": "header.menu.maleVitality",
  "Cân bằng nội tiết nữ": "header.menu.femaleHormones",
  "Hỗ trợ tuyến tiền liệt": "header.menu.prostateSupport",
  "Tinh chất hàu biển": "header.menu.oysterExtract",
  "Hoa anh thảo": "header.menu.eveningPrimrose",
  "Mắt - Thị lực": "header.menu.eyeVision",
  "Bổ mắt việt quất": "header.menu.bilberryEye",
  "Dầu cá bổ mắt DHA": "header.menu.dhaEyeOil",
  "Nước mắt nhân tạo": "header.menu.artificialTears",
  "Chống mỏi mắt vi tính": "header.menu.eyeStrain",
  "Tiêu hóa": "header.menu.digestive",
  "Dạ dày & Men tiêu hóa": "header.menu.stomachEnzymes",
  "Nhuận tràng ngừa táo": "header.menu.laxatives",
  "Bổ gan giải độc": "header.menu.liverDetox",
  "Đại tràng co thắt": "header.menu.colonCare",
  "Thần kinh não": "header.menu.brainNerve",
  "Ginkgo Biloba bổ não": "header.menu.ginkgoBrain",
  "Hoạt huyết dưỡng não": "header.menu.brainCirculation",
  "Giúp ngủ ngon Melatonin": "header.menu.melatoninSleep",
  "Phòng ngừa đột quỵ": "header.menu.strokePrevention",
  "Vitamin 3B thần kinh": "header.menu.vitamin3b",
  "Hỗ trợ làm đẹp": "header.menu.beautySupport",
  "Collagen nước & viên": "header.menu.collagen",
  "Vitamin E đỏ tự nhiên": "header.menu.naturalVitaminE",
  "Trắng da Glutathione": "header.menu.glutathioneBrightening",
  "Ngăn rụng & mọc tóc": "header.menu.hairLoss",
  "Chống lão hóa CoQ10": "header.menu.coq10AntiAging",
  "Đường huyết - Tiểu đường": "header.menu.bloodSugarDiabetes",
  "Dây thìa canh hạ đường": "header.menu.gymnema",
  "Đường ăn kiêng": "header.menu.dietSugar",
  "Sữa y học tiểu đường": "header.menu.diabeticMilk",
  "Que thử đường huyết": "header.menu.glucoseStrips",
  "Khổ qua rừng thảo dược": "header.menu.bitterMelon",
  "Tim mạch - Huyết áp": "header.menu.heartBloodPressure",
  "Coenzyme Q10 tim mạch": "header.menu.coq10Heart",
  "Giảm mỡ máu": "header.menu.cholesterol",
  "Ổn định huyết áp": "header.menu.bloodPressure",
  "Omega 3 tinh khiết": "header.menu.pureOmega3",
  "Tỏi đen lên men": "header.menu.blackGarlic",
  "Hô hấp - Tai mũi họng": "header.menu.respiratoryEnt",
  "Bổ phổi giảm ho": "header.menu.lungCough",
  "Xịt họng keo ong": "header.menu.propolisSpray",
  "Viên ngậm thông họng": "header.menu.throatLozenges",
  "Xịt mũi nước biển sâu": "header.menu.seaWaterSpray",
  "Xông mũi họng tinh dầu": "header.menu.essentialOilVapor",
  "Cơ xương khớp": "header.menu.bonesJoints",
  "Collagen Type 2 sụn khớp": "header.menu.collagenType2",
  "Sụn vi cá mập": "header.menu.sharkCartilage",
  "Cao dán giảm đau": "header.menu.painPatch",
  "Dược mỹ phẩm": "header.menu.dermocosmetics",
  "Chăm sóc da mặt": "header.menu.facialCare",
  "Sữa rửa mặt": "header.menu.facialCleanser",
  "Kem chống nắng": "header.menu.sunscreen",
  "Serum phục hồi B5": "header.menu.b5Serum",
  "Nước tẩy trang": "header.menu.micellarWater",
  "Xịt khoáng làm dịu": "header.menu.thermalMist",
  "Chăm sóc cơ thể & Tóc": "header.menu.bodyHairCare",
  "Sữa tắm dưỡng ẩm": "header.menu.moisturizingWash",
  "Dầu gội trị gàu": "header.menu.antiDandruffShampoo",
  "Dưỡng thể": "header.menu.bodyLotion",
  "Lăn khử mùi": "header.menu.deodorant",
  "Dưỡng móng & tay": "header.menu.handNailCare",
  "Thuốc": "header.menu.medicines",
  "Thuốc kê đơn (Rx)": "header.menu.prescriptionRx",
  "Kháng sinh đường uống": "header.menu.oralAntibiotics",
  "Thuốc tim mạch huyết áp": "header.menu.cardioMeds",
  "Kháng đông & mạch máu": "header.menu.anticoagulants",
  "Thuốc hướng thần kinh": "header.menu.psychotropic",
  "Thuốc tiểu đường insulin": "header.menu.diabetesInsulin",
  "Thuốc không kê đơn (OTC)": "header.menu.otcMeds",
  "Giảm đau & Hạ sốt": "header.menu.painReliefFever",
  "Thuốc ho cảm cúm": "header.menu.coughColdFlu",
  "Dạ dày & Tiêu chảy": "header.menu.stomachDiarrhea",
  "Chống dị ứng mề đay": "header.menu.allergyHives",
  "Miếng dán Salonpas": "header.menu.salonpasPatch",
  "Chăm sóc cá nhân": "header.menu.personalCare",
  "Vệ sinh hàng ngày": "header.menu.dailyHygiene",
  "Dung dịch vệ sinh phụ nữ": "header.menu.feminineWash",
  "Nước súc miệng diệt khuẩn": "header.menu.mouthwash",
  "Băng vệ sinh thảo dược": "header.menu.herbalPads",
  "Bao cao su & Gel bôi trơn": "header.menu.condomsLube",
  "Khăn ướt kháng khuẩn": "header.menu.antibacterialWipes",
  "Thiết bị y tế": "header.menu.medicalDevices",
  "Dụng cụ theo dõi sức khỏe": "header.menu.healthMonitors",
  "Máy đo huyết áp Omron": "header.menu.omronBp",
  "Máy & Que thử đường huyết": "header.menu.glucoseMeterStrips",
  "Nhiệt kế hồng ngoại": "header.menu.infraredThermometer",
  "Máy đo nồng độ SpO2": "header.menu.spo2Meter",
  "Khẩu trang y tế 4 lớp": "header.menu.medicalMask4Layer",
  "Tiêm chủng": "header.menu.vaccination",
  "Tư vấn AI & Bệnh": "header.menu.aiConsultNav",
  "Hệ thống nhà thuốc": "header.menu.pharmacyLocations",
  "Canxi": "header.trending.calcium",
  "Omega 3": "header.trending.omega3",
  "Kẽm": "header.trending.zinc",
  "Sắt": "header.trending.iron",
  "Thuốc nhỏ mắt": "header.trending.eyeDrops",
  "Men vi sinh": "header.trending.probiotics",
  "Dung dịch vệ sinh": "header.trending.feminineWash",
  "Vitamin C": "header.trending.vitaminC",
};

export function CustomerHeader({ cartIconRef }: CustomerHeaderProps = {}) {
  const { t, i18n } = useTranslation("common");
  const currentLng = i18n.resolvedLanguage || i18n.language || "vi";
  const isEnglish = currentLng.toLowerCase().startsWith("en");
  const trMenu = (label: string) => {
    const key = HEADER_MENU_LABEL_KEYS[label];
    return key ? t(key) : label;
  };
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const searchContainerRef = useRef<HTMLDivElement>(null);

  // Active Dropdown state for navigation menu
  const [hoveredMenuId, setHoveredMenuId] = useState<string | null>(null);
  const [activeSubGroupIndex, setActiveSubGroupIndex] = useState<number>(0);

  // User & Auth State
  const [userRole, setUserRole] = useState<string>("");
  const [token, setToken] = useState<string>("");
  const [loyalty, setLoyalty] = useState<{ points: number; tier: string; fullName?: string } | null>(null);
  const [showProfileDropdown, setShowProfileDropdown] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Cart & Wishlist State
  const [cartCount, setCartCount] = useState(0);
  const [wishlistCount, setWishlistCount] = useState(0);
  const [headerToast, setHeaderToast] = useState<{ message: string; type: 'success' | 'warning' | 'error' } | null>(null);

  const showHeaderToast = (message: string, type: 'success' | 'warning' | 'error' = 'success') => {
    setHeaderToast({ message, type });
    setTimeout(() => setHeaderToast(null), 3500);
  };

  // Search Auto-complete State
  const [searchQuery, setSearchQuery] = useState(searchParams.get("search") || "");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [suggestedMedicines, setSuggestedMedicines] = useState<any[]>(DEFAULT_SUGGESTED_MEDICINES);
  const [showSearchDropdown, setShowSearchDropdown] = useState(false);
  const [isSearchingLive, setIsSearchingLive] = useState(false);
  const searchRequestIdRef = useRef(0);

  // Modals State
  const [isPrescriptionModalOpen, setIsPrescriptionModalOpen] = useState(false);
  const [prescriptionSubmitted, setPrescriptionSubmitted] = useState(false);
  const [prescriptionForm, setPrescriptionForm] = useState({
    fullName: "",
    phoneNumber: "",
    address: "",
    note: "",
    file: null as File | null
  });

  const [addedItems, setAddedItems] = useState<{ [key: string]: boolean }>({});
  const [showLoginRequiredModal, setShowLoginRequiredModal] = useState(false);

  // Sync search input if URL changes
  useEffect(() => {
    setSearchQuery(searchParams.get("search") || "");
  }, [searchParams]);

  // Tích hợp Voice-to-Text Hybrid vào thanh tìm kiếm sản phẩm (hỗ trợ cả Chrome, Brave, Safari)
  const {
    isListening: isSearchListening,
    isTranscribingBE: isSearchTranscribing,
    voiceError: searchVoiceError,
    toggleVoiceInput: toggleSearchVoiceInput,
  } = useVoiceInput({
    currentText: searchQuery,
    onTextChange: (newText) => {
      setSearchQuery(newText);
      setShowSearchDropdown(true);
    },
    onTranscribeComplete: (finalText) => {
      setSearchQuery(finalText);
      setShowSearchDropdown(true);
    },
  });

  // Hiển thị toast cảnh báo nếu microphone bị chặn hoặc có lỗi nhận diện giọng nói
  useEffect(() => {
    if (searchVoiceError) {
      showHeaderToast(searchVoiceError, "warning");
    }
  }, [searchVoiceError]);

  // Auth & Loyalty Loading
  const syncAuthState = () => {
    const curToken = localStorage.getItem("token") || "";
    const curRole = localStorage.getItem("userRole") || "";
    setToken(curToken);
    setUserRole(curRole);

    if (curToken) {
      userService.getLoyaltyInfo()
        .then((data) => {
          if (data && !data.error) {
            setLoyalty(data);
          }
        })
        .catch((err) => console.error("Error reading loyalty:", err));
    } else {
      setLoyalty(null);
    }
  };

  // Cart Count Loading
  const updateCartCount = async () => {
    try {
      const curToken = localStorage.getItem("token");
      if (!curToken) {
        const guestCartStr = localStorage.getItem("guest_cart");
        const items = guestCartStr ? JSON.parse(guestCartStr) : [];
        const count = items.reduce((acc: number, item: any) => acc + item.quantity, 0);
        setCartCount(count);
        return;
      }

      const cartData = await cartService.getCart();
      if (cartData && cartData.items) {
        const count = cartData.items.reduce((acc: number, item: any) => acc + item.quantity, 0);
        setCartCount(count);
      }
    } catch (err) {
      console.error("Error reading cart count:", err);
    }
  };

  // Wishlist Count Loading
  const updateWishlistCount = async () => {
    try {
      const res = await wishlistService.getWishlist();
      setWishlistCount(res?.totalCount || (Array.isArray(res?.items) ? res.items.length : 0));
    } catch (err) {
      console.error("Error reading wishlist count:", err);
    }
  };

  useEffect(() => {
    syncAuthState();
    updateCartCount();
    updateWishlistCount();

    window.addEventListener("cartUpdated", updateCartCount);
    window.addEventListener("wishlistUpdated", updateWishlistCount);
    window.addEventListener("loyaltyUpdated", syncAuthState);
    window.addEventListener(AUTH_TOKEN_CHANGED_EVENT, syncAuthState);
    const handleLoginRequired = () => setShowLoginRequiredModal(true);
    window.addEventListener(AUTH_LOGIN_REQUIRED_EVENT, handleLoginRequired);

    const handleClickOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setShowSearchDropdown(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      window.removeEventListener("cartUpdated", updateCartCount);
      window.removeEventListener("wishlistUpdated", updateWishlistCount);
      window.removeEventListener("loyaltyUpdated", syncAuthState);
      window.removeEventListener(AUTH_TOKEN_CHANGED_EVENT, syncAuthState);
      window.removeEventListener(AUTH_LOGIN_REQUIRED_EVENT, handleLoginRequired);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  // Tải danh sách dược phẩm gợi ý ban đầu (Tin dùng / Bán chạy) khi chưa gõ từ khóa
  useEffect(() => {
    let isMounted = true;
    const fetchInitialSuggestions = async () => {
      try {
        const resData = await medicineService.getMedicines({ limit: 4 });
        const items = resData?.data || (Array.isArray(resData) ? resData : []);
        if (isMounted && items.length > 0) {
          setSuggestedMedicines(items.slice(0, 4));
        }
      } catch (err) {
        // Giữ DEFAULT_SUGGESTED_MEDICINES nếu xảy ra lỗi
      }
    };
    fetchInitialSuggestions();
    return () => {
      isMounted = false;
    };
  }, []);

  // Live Auto-complete Search with Debounce & Race-condition Guard
  useEffect(() => {
    const currentReqId = ++searchRequestIdRef.current;
    setSearchResults([]);
    if (!searchQuery.trim()) {
      setIsSearchingLive(false);
      return;
    }

    setIsSearchingLive(true);
    const queryTerm = searchQuery.trim();

    const timer = setTimeout(async () => {
      try {
        const resData = await medicineService.getMedicines({
          limit: 6,
          search: queryTerm,
          directDb: true,
          bypassAiSearch: true, // Khớp chính xác từ khóa tìm kiếm (như "omega 3") trên Database Mongoose
        });

        // Chống race condition: Chỉ lưu kết quả nếu đây là request mới nhất
        if (currentReqId === searchRequestIdRef.current) {
          if (resData?.data) {
            setSearchResults(resData.data);
          } else if (Array.isArray(resData)) {
            setSearchResults(resData.slice(0, 6));
          }
        }
      } catch (err) {
        console.error("Live search error:", err);
      } finally {
        if (currentReqId === searchRequestIdRef.current) {
          setIsSearchingLive(false);
        }
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      searchRequestIdRef.current++;
    };
  }, [searchQuery]);

  // Submit Search
  const handleSearchSubmit = (e?: React.FormEvent, customQuery?: string) => {
    if (e) e.preventDefault();
    setShowSearchDropdown(false);
    const query = customQuery !== undefined ? customQuery : searchQuery;
    if (query.trim()) {
      navigate(`/customer/shop?search=${encodeURIComponent(query.trim())}`);
    } else {
      navigate("/customer/shop");
    }
  };

  // Quick Prescription Submit
  const handlePrescriptionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPrescriptionSubmitted(true);
    setTimeout(() => {
      setPrescriptionSubmitted(false);
      setIsPrescriptionModalOpen(false);
      setPrescriptionForm({ fullName: "", phoneNumber: "", address: "", note: "", file: null });
      showHeaderToast(t("prescriptionModal.successToast"), "success");
    }, 1200);
  };

  // Thêm vào giỏ hàng từ modal chi tiết (hỗ trợ cả khách vãng lai và thành viên)
  const handleAddToCart = async (med: any, qty: number = 1) => {
    const medId = med.id || med._id;

    try {
      await cartService.addProduct(med, qty);
      setAddedItems((prev) => ({ ...prev, [medId]: true }));
      setTimeout(() => setAddedItems((prev) => ({ ...prev, [medId]: false })), 1500);
    } catch (err: any) {
      showHeaderToast(getLocalizedErrorMessage(err, "header.account.addToCartError"), "warning");
    }
  };

  const handleLogout = async () => {
    await authService.logout();
    notifyAuthTokenChanged();
    setShowProfileDropdown(false);
    navigate("/auth/login");
  };

  const getUserDisplayName = () => {
    if (loyalty?.fullName) return loyalty.fullName;
    if (userRole && userRole !== "user") return t("header.account.adminLabel", { role: userRole.toUpperCase() });
    return t("header.account.customerFallback");
  };

  const getUserInitials = () => {
    if (userRole && userRole !== "user") return userRole.substring(0, 2).toUpperCase();
    if (loyalty?.fullName) {
      const parts = loyalty.fullName.trim().split(" ");
      return parts[parts.length - 1].substring(0, 2).toUpperCase();
    }
    return loyalty?.tier?.substring(0, 2) || "KH";
  };

  const currentCategoryParam = searchParams.get("category") || "";
  const activeCategoryGroup = navigationCategoryGroups.find((g) => g.id === hoveredMenuId);
  const currentSubGroup = activeCategoryGroup?.subGroups?.[activeSubGroupIndex] || activeCategoryGroup?.subGroups?.[0];

  return (
    <>
      {/* ========================================================================= */}
      {/* 1. TOP UTILITY BAR (LONG CHAU STANDARD) */}
      {/* ========================================================================= */}
      <div className="bg-[#0047a5] text-white text-[11px] font-medium py-1 px-4 border-b border-blue-800/40">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          {/* Left Highlights */}
          <div className="flex items-center gap-5">
            <span className="hidden sm:flex items-center gap-1.5 text-sky-100">
              <Smartphone size={12} className="text-sky-300" />
              <span>{t("header.utility.downloadApp")}</span>
            </span>
            <span className="hidden sm:inline-block text-blue-300/30">|</span>
            <a href="tel:18006928" className="flex items-center gap-1.5 hover:text-sky-200 transition-colors font-bold">
              <PhoneCall size={12} className="text-amber-400" />
              <span>{t("header.utility.consultPrefix")} <strong className="text-amber-300 font-black">1800 6928</strong> {t("header.utility.free")}</span>
            </a>
            <span className="hidden md:inline-block text-blue-300/30">|</span>
            <div className="hidden md:flex items-center gap-1.5 text-sky-100">
              <Truck size={12} className="text-sky-400" />
              <span>{t("header.utility.fastDeliveryPrefix")} <strong className="text-white">{t("header.utility.twoHours")}</strong> • {t("header.utility.freeShipping")}</span>
            </div>
            <span className="hidden lg:inline-block text-blue-300/30">|</span>
            <div className="hidden lg:flex items-center gap-1.5 text-sky-100">
              <ShieldCheck size={12} className="text-cyan-300" />
              <span>{t("header.utility.chainPrefix")} <strong className="text-white">{t("header.utility.gppMoh")}</strong></span>
            </div>
          </div>

          {/* Right Links */}
          <div className="flex items-center gap-4 text-sky-100">
            <button
              onClick={() => setIsPrescriptionModalOpen(true)}
              className="hover:text-white transition-colors flex items-center gap-1 font-bold cursor-pointer"
            >
              <FileText size={12} className="text-amber-300" /> {t("header.utility.sendPrescription")}
            </button>
            <span className="text-blue-300/30">|</span>
            <Link to="/customer/shop" className="hover:text-white transition-colors flex items-center gap-1">
              <MapPin size={12} className="text-sky-300" /> {t("header.utility.storeLocations")}
            </Link>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. MAIN BLUE HEADER BAR (LONG CHAU STANDARD) */}
      {/* ========================================================================= */}
      <header className="sticky top-0 z-40 bg-[#0057cd] text-white shadow-md">
        {/* Toast thông báo nội bộ */}
        {headerToast && (
          <div
            className={`fixed top-20 right-6 z-[200] text-xs font-bold px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-2 animate-in slide-in-from-top-3 ${
              headerToast.type === 'error' || headerToast.type === 'warning'
                ? 'bg-rose-950 text-white border-rose-800'
                : 'bg-slate-900 text-white border-slate-700'
            }`}
          >
            {headerToast.type === 'error' || headerToast.type === 'warning' ? (
              <AlertCircle size={16} className="text-amber-400 shrink-0" />
            ) : (
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
            )}
            <span>{headerToast.message}</span>
          </div>
        )}
        <div className="max-w-7xl mx-auto px-4 pt-3.5 pb-2.5 flex items-center justify-between gap-4">

          {/* Brand Logo (White highlight) */}
          <Link to="/" className="flex items-center gap-2.5 group shrink-0">
            <div className="p-1 rounded-2xl bg-white/10 backdrop-blur-xs group-hover:bg-white/20 transition-colors">
              <MascotLogoIcon size="md" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-bold tracking-widest text-sky-200 uppercase leading-none">{t("header.brandEyebrow")}</span>
              </div>
              <span className="font-black text-xl text-white tracking-tight leading-none mt-0.5">
                ABC PHARMACY
              </span>
            </div>
          </Link>

          {/* Center Smart Live Search Bar with Auto-Complete Dropdown & Trending Tags */}
          <div className="flex-1 min-w-0 max-w-2xl hidden md:flex flex-col gap-1.5 relative z-50" ref={searchContainerRef}>
            <form onSubmit={handleSearchSubmit} className="relative h-10 shrink-0 flex items-center z-50">
              <input
                type="text"
                placeholder={t("header.search.placeholder")}
                value={searchQuery}
                onFocus={() => setShowSearchDropdown(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setShowSearchDropdown(true);
                }}
                className={`w-full h-10 pl-5 ${isEnglish ? "pr-28" : "pr-36"} border-b bg-white text-slate-800 text-xs font-semibold placeholder:text-slate-400 outline-none transition-colors ${
                  showSearchDropdown
                    ? "rounded-t-[28px] rounded-b-none border-b border-slate-100 shadow-2xl"
                    : "rounded-full border-transparent shadow-sm focus:ring-2 focus:ring-amber-300"
                }`}
              />
              <div className="absolute right-2 flex items-center gap-1.5 text-slate-400">
                  <button
                    type="button"
                    aria-label={t("header.search.clearAria")}
                    disabled={!searchQuery}
                    onClick={() => {
                      setSearchQuery("");
                      setSearchResults([]);
                    }}
                    className={`p-1 text-slate-400 hover:text-slate-600 cursor-pointer ${searchQuery ? "visible" : "invisible"}`}
                  >
                    <X size={14} />
                  </button>
                {/* Ẩn nút tìm kiếm bằng giọng nói trên giao diện tiếng Anh (voice chỉ hỗ trợ tiếng Việt) */}
                {!isEnglish && (
                  <button
                    type="button"
                    title={
                      isSearchListening
                        ? t("header.search.voiceStop")
                        : isSearchTranscribing
                        ? t("header.search.voiceProcessing")
                        : t("header.search.voiceStart")
                    }
                    onClick={toggleSearchVoiceInput}
                    disabled={isSearchTranscribing}
                    className={`p-1.5 rounded-full cursor-pointer transition-all ${
                      isSearchListening
                        ? "bg-rose-500 text-white animate-pulse shadow-xs"
                        : isSearchTranscribing
                        ? "bg-blue-100 text-[#0057cd] cursor-wait"
                        : "text-slate-400 hover:text-[#0057cd] hover:bg-slate-100"
                    }`}
                  >
                    {isSearchTranscribing ? (
                      <Loader2 size={15} className="animate-spin text-[#0057cd]" />
                    ) : isSearchListening ? (
                      <Square size={13} className="fill-white text-white" />
                    ) : (
                      <Mic size={15} />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  title={t("header.search.scanPrescription")}
                  onClick={() => setIsPrescriptionModalOpen(true)}
                  className="p-1.5 hover:text-[#0057cd] hover:bg-slate-100 rounded-full cursor-pointer transition-colors"
                >
                  <ScanLine size={15} />
                </button>
                <button
                  type="submit"
                  aria-label={t("header.search.submitAria")}
                  className="bg-[#0047a5] hover:bg-[#003882] text-white p-1.5 rounded-full transition-all cursor-pointer"
                >
                  {isSearchingLive ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                </button>
              </div>
            </form>

            {/* Giữ chỗ hàng từ khóa (tự xuống dòng ở màn hình hẹp để không cắt tag cuối như Vitamin C). */}
              <div
                aria-hidden={showSearchDropdown}
                className={`min-h-4 shrink-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 leading-tight text-[10.5px] xl:text-[11px] text-sky-100 font-medium px-1 ${showSearchDropdown ? "invisible pointer-events-none" : "visible"}`}
              >
                {headerTrendingTags.map((tag, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSearchQuery(tag);
                      handleSearchSubmit(undefined, tag);
                    }}
                    className="hover:text-white hover:underline whitespace-nowrap transition-colors cursor-pointer text-sky-100/90"
                  >
                    {/* Chỉ dịch chữ hiển thị, giữ nguyên từ khóa tiếng Việt gửi khi tìm kiếm */}
                    {trMenu(tag)}
                  </button>
                ))}
              </div>

            {/* Live Search Auto-Complete Mega Dropdown - Liền mạch tràn màu trắng từ input */}
            {showSearchDropdown && (
              <div className="absolute top-10 inset-x-0 w-full bg-white text-slate-800 rounded-b-[28px] rounded-t-none shadow-2xl border border-slate-200/90 border-t-0 z-40 overflow-y-auto overscroll-contain text-left h-[min(560px,calc(100dvh-160px))] [scrollbar-gutter:stable] custom-scrollbar @container">
                
                {/* 2-Column Split Grid */}
                <div className="grid grid-cols-12 min-h-full">
                  
                  {/* Left Column (4/12 cols): Trending keywords, Popular categories, Hotline */}
                  <div className="hidden @min-[480px]:flex col-span-4 min-w-0 bg-slate-50/80 border-r border-slate-100 p-3.5 pb-4 flex-col justify-between">
                    <div className="space-y-3.5">
                      {/* Trending Keywords */}
                      <div>
                        <div className="flex items-center gap-1.5 text-[11px] font-black text-rose-600 uppercase tracking-wider mb-2">
                          <Flame size={14} className="text-rose-500 fill-rose-500" />
                          <span>{t("header.search.trendingTitle")}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {headerTrendingTags.map((tag, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setSearchQuery(tag);
                                setShowSearchDropdown(false);
                                navigate(`/customer/shop?search=${encodeURIComponent(tag)}`);
                              }}
                              className="px-2.5 py-1 bg-white hover:bg-blue-50 hover:text-[#0057cd] hover:border-blue-200 border border-slate-200/80 rounded-lg text-[11px] font-semibold text-slate-700 transition-all text-left truncate max-w-full cursor-pointer shadow-2xs"
                            >
                              {trMenu(tag)}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Quick Category Jump */}
                      <div className="pt-2 border-t border-slate-200/70">
                        <div className="flex items-center gap-1.5 text-[11px] font-black text-slate-700 uppercase tracking-wider mb-1.5">
                          <Pill size={13} className="text-[#0057cd]" />
                          <span>{t("header.search.popularCategories")}</span>
                        </div>
                        <div className="space-y-0.5">
                          {[
                            { name: t("header.popularCat.antibiotics"), val: "Thuốc kháng sinh" },
                            { name: t("header.popularCat.painFever"), val: "Thuốc giảm đau hạ sốt" },
                            { name: t("header.popularCat.respiratory"), val: "Thuốc trị ho cảm" },
                            { name: t("header.popularCat.digestive"), val: "Thuốc dạ dày" },
                            { name: t("header.popularCat.vitamins"), val: "Thuốc bổ" },
                            { name: t("header.popularCat.dermocosmetics"), val: "Dược mỹ phẩm" },
                          ].map((cat, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setShowSearchDropdown(false);
                                navigate(`/customer/shop?category=${encodeURIComponent(cat.val)}`);
                              }}
                              className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-xs font-semibold text-slate-600 hover:bg-blue-50 hover:text-[#0057cd] transition-colors text-left cursor-pointer"
                            >
                              <span className="truncate">{cat.name}</span>
                              <ChevronRight size={12} className="text-slate-400 shrink-0" />
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Pharmacist Consultation Tile */}
                    <div className="mt-3 p-2.5 bg-gradient-to-tr from-[#0057cd] to-sky-600 rounded-2xl text-white text-xs shadow-sm shrink-0">
                      <div className="flex items-center gap-1.5 font-bold mb-0.5">
                        <span className="text-amber-300">✨</span>
                        <span>{t("header.search.pharmacistTitle")}</span>
                      </div>
                      <p className="text-[10px] text-blue-100 mb-2 leading-relaxed">
                        {t("header.search.pharmacistDesc")}
                      </p>
                      <a
                        href="tel:18006928"
                        className="inline-flex items-center justify-center w-full py-1 bg-white text-[#0057cd] font-black rounded-xl text-[10px] uppercase tracking-wider shadow-sm hover:bg-blue-50 transition-colors"
                      >
                        <PhoneCall size={11} className="mr-1 text-sky-600" /> {t("header.search.callHotline")}
                      </a>
                    </div>
                  </div>

                  {/* Right Column (8/12 cols): Search Results / Product Cards */}
                  <div className="col-span-12 @min-[480px]:col-span-8 min-w-0 p-3.5 pb-3 flex flex-col justify-between bg-white @container">
                    <div className="flex-1 flex flex-col min-h-0">
                      {/* Top bar info */}
                      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-2 mb-2.5 border-b border-slate-100">
                        <span className="min-w-0 text-[11px] font-black text-slate-500 uppercase tracking-wider flex items-center gap-1.5 break-words [overflow-wrap:anywhere]">
                          <PackageSearch size={14} className="shrink-0 text-[#0057cd]" />
                          {searchQuery.trim() ? (
                            <span>{t("header.search.resultsFor", { query: searchQuery, count: searchResults.length })}</span>
                          ) : (
                            <span>{t("header.search.suggestedTitle")}</span>
                          )}
                        </span>
                        <span className="text-[11px] text-sky-600 font-bold flex items-center gap-1 shrink-0">
                          <CheckCircle2 size={12} /> {t("header.search.authenticBadge")}
                        </span>
                      </div>

                      {/* Loading state */}
                      {isSearchingLive ? (
                        <div className="py-16 text-center text-xs text-slate-400 font-bold flex flex-col items-center justify-center gap-2.5">
                          <Loader2 size={24} className="animate-spin text-emerald-600" />
                          <span>{t("header.search.loading")}</span>
                        </div>
                      ) : (searchQuery.trim() ? searchResults : suggestedMedicines).length > 0 ? (
                        /* 2-Column Product Grid with internal scroll */
                        <div className="grid grid-cols-1 @min-[540px]:grid-cols-2 gap-2.5">
                          {(searchQuery.trim() ? searchResults : suggestedMedicines).map((med) => {
                            const medId = med.id || med._id;
                            const isRx = med.drug_classification === "PRESCRIPTION_ANTIBIOTIC";
                            return (
                              <button
                                type="button"
                                key={medId}
                                onClick={() => {
                                  setShowSearchDropdown(false);
                                  navigate(`/customer/product/${medId}`);
                                }}
                                className="group min-w-0 p-3 rounded-2xl border border-slate-100 hover:border-blue-300 hover:bg-blue-50/40 transition-all cursor-pointer flex gap-3 items-center relative hover:shadow-md bg-white text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                              >
                                {/* Thumbnail */}
                                <div className="w-14 h-14 rounded-xl bg-slate-50 p-1 border border-slate-100 shrink-0 overflow-hidden flex items-center justify-center group-hover:scale-105 transition-transform">
                                  <img
                                    src={med.image || "https://images.unsplash.com/photo-1584017911766-d451b3d0e843?w=500&auto=format&fit=crop&q=60"}
                                    alt={med.name}
                                    className="w-full h-full object-contain"
                                  />
                                </div>

                                {/* Medicine Info */}
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-1 mb-0.5">
                                    <span className={`text-[8px] font-black px-1.5 py-0.2 rounded uppercase border shrink-0 ${isRx ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-sky-50 text-sky-700 border-sky-200"}`}>
                                      {isRx ? t("header.search.rxBadge") : t("header.search.otcBadge")}
                                    </span>
                                  </div>
                                  <h4 className="font-bold text-xs text-slate-900 group-hover:text-[#0057cd] line-clamp-1 leading-snug transition-colors" title={med.name}>
                                    {med.name}
                                  </h4>
                                  {getEnglishSubtitle(med, currentLng) && (
                                    <p className="text-[10px] text-slate-500 italic truncate">
                                      {getEnglishSubtitle(med, currentLng)}
                                    </p>
                                  )}
                                  {/* Cảnh báo rõ ràng khi kết quả tìm kiếm dùng bản dịch demo chưa được dược sĩ duyệt */}
                                  {isEnglish && isDemoEnglishTranslation(med) && (
                                    <p
                                      title={EN_DEMO_DISCLAIMER}
                                      className="mt-0.5 px-1.5 py-0.5 rounded-md bg-sky-50 border border-sky-200 text-sky-900 text-[9px] font-semibold leading-tight flex items-start gap-1"
                                    >
                                      <Info size={10} className="shrink-0 text-[#0057cd] mt-0.5" />
                                      <span>{EN_DEMO_DISCLAIMER}</span>
                                    </p>
                                  )}
                                  <p className="text-[10px] text-slate-500 truncate mt-0.5">
                                    {med.active_ingredient ? t("header.search.activeIngredient", { name: getLocalizedMedicineField(med, "active_ingredient", currentLng).text }) : (med.specification || t("header.search.mohStandard"))}
                                  </p>

                                  <div className="flex flex-col items-start mt-2 pt-2 border-t border-slate-100/80 gap-2">
                                    <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 min-w-0 max-w-full">
                                      <span className="text-xs font-mono tabular-nums font-semibold text-rose-600">
                                        {med.price ? formatVND(med.price, currentLng) : t("header.search.contactPrice")}
                                      </span>
                                      {med.price ? (
                                        <span className="text-[10px] text-slate-500 font-medium break-words [overflow-wrap:anywhere]">/ {med.unit ? translateUnitOrPackaging(med.unit, currentLng) : t("header.search.defaultUnit")}</span>
                                      ) : null}
                                    </div>
                                    <span className="self-end shrink-0 text-[11px] font-bold text-[#0057cd] whitespace-nowrap flex items-center group-hover:translate-x-0.5 transition-transform">
                                      {t("header.search.viewDetail")} <ChevronRight size={11} className="ml-0.5" />
                                    </span>
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      ) : searchQuery.trim() ? (
                        <div className="py-12 text-center text-xs text-slate-500 font-medium flex flex-col items-center justify-center gap-2">
                          <AlertCircle size={28} className="text-amber-500" />
                          <p className="text-sm font-bold text-slate-800">{t("header.search.emptyTitle")}</p>
                          <p className="text-[11px] text-slate-400 max-w-xs">
                            {t("header.search.emptyDesc", { query: searchQuery })}
                          </p>
                        </div>
                      ) : null}
                    </div>

                    {/* Bottom Action Footer - 1 hàng ngang duy nhất, tối ưu diện tích */}
                    <div className="shrink-0 pt-3 mt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-white">
                      <button
                        type="button"
                        onClick={() => {
                          setIsPrescriptionModalOpen(true);
                          setShowSearchDropdown(false);
                        }}
                        className="text-[11px] font-bold text-sky-700 hover:text-sky-800 flex items-center gap-1.5 py-1.5 px-3 rounded-xl bg-sky-50 hover:bg-sky-100 transition-colors cursor-pointer shrink-0"
                      >
                        <UploadCloud size={13} /> {t("header.search.sendPrescriptionBtn")}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleSearchSubmit()}
                        className="min-w-0 max-w-full py-2 px-3.5 bg-[#0057cd] hover:bg-[#0b5ed7] text-white rounded-xl text-[11px] font-black uppercase tracking-wider transition-all shadow-sm hover:shadow-md active:scale-95 cursor-pointer flex items-center justify-center gap-1"
                      >
                        <span className="break-words [overflow-wrap:anywhere]">{searchQuery ? t("header.search.viewAllResultsQuery", { query: searchQuery }) : t("header.search.viewAllResultsShop")}</span>
                        <ChevronRight size={13} className="shrink-0" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right Actions: Login & Pill-shaped Cart button */}
          <div className="flex items-center gap-3 shrink-0">
            {/* User Account / Profile */}
            {token ? (
              <div className="relative">
                <button
                  onClick={() => setShowProfileDropdown(!showProfileDropdown)}
                  className="flex items-center gap-2 p-1.5 hover:bg-white/10 rounded-2xl transition-all cursor-pointer"
                >
                  <div className="w-8 h-8 rounded-full bg-white text-[#0057cd] flex items-center justify-center font-black text-xs shadow-sm uppercase">
                    {getUserInitials()}
                  </div>
                  <div className="flex flex-col text-left hidden lg:flex">
                    <span className="text-xs font-bold text-white leading-tight truncate max-w-[120px]">
                      {getUserDisplayName()}
                    </span>
                    <span className="text-[10px] text-sky-200">
                      {userRole && userRole !== 'user' ? t("header.account.roleAccount", { role: userRole }) : t("header.account.tierLabel", { tier: loyalty?.tier || "Bronze" })}
                    </span>
                  </div>
                  <ChevronDown size={14} className="text-sky-200" />
                </button>

                {/* Profile Dropdown */}
                {showProfileDropdown && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowProfileDropdown(false)} />
                    <div className="absolute right-0 mt-2 w-64 bg-white text-slate-800 rounded-2xl shadow-2xl border border-slate-100 py-2 z-50 animate-in fade-in zoom-in-95 duration-200 text-left">
                      <div className="px-4 py-3 border-b border-slate-100">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{t("header.account.accountHeading")}</p>
                        <p className="text-sm font-black text-slate-900 truncate">{getUserDisplayName()}</p>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full inline-block mt-1 bg-sky-50 text-[#0057cd] border border-sky-200">
                          {userRole && userRole !== 'user'
                            ? t("header.account.adminLabel", { role: userRole.toUpperCase() })
                            : t("header.account.tierWithPoints", { tier: loyalty?.tier || "Bronze", points: formatNumber(loyalty?.points || 0, currentLng) })}
                        </span>
                      </div>

                      <div className="py-1">
                        {userRole && userRole !== 'user' && (
                          <Link
                            to={userRole === 'director' || userRole === 'head_branch' ? '/director' : userRole === 'admin' ? '/admin' : userRole === 'warehouse' ? '/warehouse' : userRole === 'branch' ? '/branch' : userRole === 'pharmacist' ? '/pharmacist' : '/admin'}
                            onClick={() => setShowProfileDropdown(false)}
                            className="flex items-center gap-2.5 px-4 py-2.5 text-xs font-black text-indigo-700 bg-indigo-50/70 hover:bg-indigo-100 transition-all mb-1"
                          >
                            <User size={15} className="text-indigo-600" />
                            <span>{t("header.account.adminDashboard", { role: userRole.toUpperCase() })}</span>
                          </Link>
                        )}
                        <Link
                          to="/customer/profile"
                          onClick={() => setShowProfileDropdown(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-xs font-bold text-[#0057cd] hover:bg-blue-50 transition-colors"
                        >
                          <User size={16} className="text-[#0057cd]" />
                          <span>{t("header.account.profilePoints")}</span>
                        </Link>
                        <Link
                          to="/customer/medical-record"
                          onClick={() => setShowProfileDropdown(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-xs font-bold text-teal-700 hover:bg-teal-50 transition-colors"
                        >
                          <HeartPulse size={16} className="text-teal-600" />
                          <span>{t("header.account.medicalRecord")}</span>
                        </Link>
                        <Link
                          to="/customer/orders"
                          onClick={() => setShowProfileDropdown(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                        >
                          <ClipboardList size={15} className="text-slate-400" />
                          <span>{t("header.account.orderHistory")}</span>
                        </Link>
                        <Link
                          to="/feedback"
                          onClick={() => setShowProfileDropdown(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-xs font-bold text-amber-600 hover:text-amber-700 hover:bg-amber-50 transition-all"
                        >
                          <Star size={15} className="fill-amber-500 text-amber-500" />
                          <span>{t("header.account.feedbackRewards")}</span>
                        </Link>
                      </div>

                      <div className="border-t border-slate-100 pt-1">
                        <button
                          onClick={handleLogout}
                          className="w-full text-left flex items-center gap-2.5 px-4 py-2.5 text-xs font-bold text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                        >
                          <LogOut size={15} />
                          <span>{t("header.account.logout")}</span>
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <Link
                to="/auth/login"
                className="flex items-center gap-2 py-2 px-3.5 hover:bg-white/10 rounded-full font-bold text-xs uppercase tracking-wider text-white transition-all"
              >
                <User size={16} />
                <span className="hidden sm:inline">{t("header.account.login")}</span>
              </Link>
            )}

            {/* Nút Yêu thích (Wishlist) */}
            <Link
              to="/customer/wishlist"
              className="flex items-center gap-2 bg-[#0047a5] hover:bg-[#003c8c] text-white px-3.5 py-2 rounded-full font-bold text-xs transition-all shadow-sm relative group cursor-pointer border-none outline-none"
              title={t("header.account.wishlistTitle")}
            >
              <div className="relative">
                <Heart size={18} className={wishlistCount > 0 ? "fill-rose-400 text-rose-400" : "text-white"} />
                {wishlistCount > 0 && (
                  <span className="absolute -top-2 -right-2.5 min-w-4.5 h-4.5 bg-rose-500 text-white text-[9px] font-black flex items-center justify-center rounded-full px-1 border border-white shadow-xs">
                    {wishlistCount}
                  </span>
                )}
              </div>
              <span className="hidden xl:inline">{t("header.account.wishlist")}</span>
            </Link>

            {/* Nút Giỏ hàng: Nếu chưa đăng nhập thì redirect sang trang đăng nhập */}
            <button
              ref={cartIconRef as any}
              id="cart-icon-btn"
              type="button"
              onClick={() => {
                const curToken = localStorage.getItem("token");
                if (!curToken) {
                  navigate("/auth/login?redirect=/customer/cart");
                } else {
                  navigate("/customer/cart");
                }
              }}
              className="flex items-center gap-2 bg-[#0047a5] hover:bg-[#003c8c] text-white px-4 py-2 rounded-full font-bold text-xs transition-all shadow-sm relative group cursor-pointer border-none outline-none"
            >
              <div className="relative">
                <ShoppingCart size={18} />
                {cartCount > 0 && (
                  <span className="absolute -top-2 -right-2.5 min-w-4.5 h-4.5 bg-rose-500 text-white text-[9px] font-black flex items-center justify-center rounded-full px-1 border border-white shadow-xs">
                    {cartCount}
                  </span>
                )}
              </div>
              <span className="hidden sm:inline">{t("header.account.cart")}</span>
            </button>

            {/* Nút chuyển đổi ngôn ngữ VI / EN */}
            <LanguageSwitcher variant="onPrimary" compact className="hidden sm:inline-flex" />

            {/* Mobile Hamburger Button */}
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={t("header.mobile.menuAria")}
              className="p-2 text-white hover:bg-white/10 md:hidden rounded-xl focus:outline-none"
            >
              {mobileMenuOpen ? <X size={22} /> : <Menu size={22} />}
            </button>
          </div>
        </div>

        {/* Mobile Search Bar (Only visible on screens < md) */}
        <div className="px-4 pb-2.5 md:hidden bg-[#0057cd]">
          <form onSubmit={handleSearchSubmit} className="relative flex items-center">
            <input
              type="text"
              placeholder={t("header.search.placeholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`w-full pl-4 ${isEnglish ? "pr-12" : "pr-20"} py-2 bg-white text-slate-800 rounded-full text-xs font-semibold placeholder:text-slate-400 outline-none`}
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {!isEnglish && (
                <button
                  type="button"
                  onClick={toggleSearchVoiceInput}
                  disabled={isSearchTranscribing}
                  className={`p-1 rounded-full text-xs transition-colors ${
                    isSearchListening
                      ? "bg-rose-500 text-white animate-pulse"
                      : isSearchTranscribing
                      ? "bg-blue-100 text-[#0057cd] cursor-wait"
                      : "text-slate-400 hover:text-[#0057cd]"
                  }`}
                  title={t("header.search.voiceStart")}
                >
                  {isSearchTranscribing ? (
                    <Loader2 size={13} className="animate-spin text-[#0057cd]" />
                  ) : isSearchListening ? (
                    <Square size={11} className="fill-white" />
                  ) : (
                    <Mic size={14} />
                  )}
                </button>
              )}
              <button
                type="submit"
                aria-label={t("header.search.submitAria")}
                className="bg-[#0047a5] text-white p-1 rounded-full text-xs"
              >
                <Search size={14} />
              </button>
            </div>
          </form>
        </div>

        {/* ========================================================================= */}
        {/* 3. CATEGORY NAVIGATION BAR WITH DROP MENU (LONG CHAU STANDARD) */}
        {/* ========================================================================= */}
        <div
          className="bg-white text-slate-800 border-t border-slate-200/80 shadow-xs relative z-40"
          onMouseLeave={() => setHoveredMenuId(null)}
        >
          <div className="max-w-7xl mx-auto px-4 flex items-center justify-between text-xs font-bold">
            <div className="flex items-center overflow-x-auto scrollbar-none py-1">
              
              {/* Render Navigation Category Items with Dropdown indicator */}
              {navigationCategoryGroups.map((group) => {
                const isHovered = hoveredMenuId === group.id;
                const isCurrentCategoryActive = group.categoryParam && currentCategoryParam === group.categoryParam;
                const isTabActive = hoveredMenuId ? isHovered : isCurrentCategoryActive;

                return (
                  <div
                    key={group.id}
                    className="relative"
                    onMouseEnter={() => {
                      if (group.hasDropdown) {
                        setHoveredMenuId(group.id);
                        setActiveSubGroupIndex(0);
                      } else {
                        setHoveredMenuId(null);
                      }
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setHoveredMenuId(null);
                        if (group.href) {
                          navigate(group.href);
                        } else if (group.categoryParam) {
                          navigate(`/customer/shop?category=${encodeURIComponent(group.categoryParam)}`);
                        }
                      }}
                      className={`px-3 py-2.5 flex items-center gap-1 transition-all whitespace-nowrap cursor-pointer text-xs font-bold border-b-2 -mb-[1px] ${
                        isTabActive
                          ? "text-[#0057cd] font-black border-emerald-600 bg-blue-50/40"
                          : "text-slate-700 hover:text-[#0057cd] border-transparent"
                      }`}
                    >
                      <span>{trMenu(group.name)}</span>
                      {group.hasDropdown && (
                        <ChevronDown
                          size={13}
                          className={`transition-transform duration-200 ${
                            isHovered ? "rotate-180 text-[#0057cd]" : "text-slate-400"
                          }`}
                        />
                      )}
                    </button>
                  </div>
                );
              })}

            </div>

            {/* Right badges */}
            <div className="hidden xl:flex items-center gap-4 pl-4 border-l border-slate-200 shrink-0 text-[11px] text-slate-500 font-medium">
              <span className="flex items-center gap-1 text-sky-700 font-bold"><Award size={13} className="text-amber-500" /> {t("header.badges.authentic")}</span>
              <span className="flex items-center gap-1 text-blue-700 font-bold"><Truck size={13} className="text-sky-500" /> {t("header.badges.fastDelivery")}</span>
            </div>
          </div>

          {/* Floating Mega Dropdown Menu (Centered w-[1080px], matching Long Chau standard) */}
          {hoveredMenuId && activeCategoryGroup?.hasDropdown && activeCategoryGroup.subGroups && currentSubGroup && (
            <div
              className="absolute top-full left-1/2 -translate-x-1/2 mt-0.5 w-[1080px] max-w-[96vw] bg-white rounded-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.3)] border border-slate-200/90 z-50 overflow-hidden flex flex-row min-h-[500px] animate-in fade-in zoom-in-95 duration-150 text-left before:content-[''] before:absolute before:-top-3 before:inset-x-0 before:h-4"
              onMouseEnter={() => setHoveredMenuId(activeCategoryGroup.id)}
              onMouseLeave={() => setHoveredMenuId(null)}
            >
              {/* Left Column: Sub-groups List (w-[270px], scrollbar hidden) */}
              <div className="w-[270px] shrink-0 bg-[#f8fafc] border-r border-slate-200/80 p-2.5 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden flex flex-col gap-0.5">
                {activeCategoryGroup.subGroups.map((sub, idx) => {
                  const IconComp = getSubCategoryIcon(sub.iconName);
                  const isActive = activeSubGroupIndex === idx;

                  return (
                    <button
                      key={idx}
                      type="button"
                      onMouseEnter={() => setActiveSubGroupIndex(idx)}
                      onClick={() => {
                        setHoveredMenuId(null);
                        if (sub.subCategoryParam) {
                          navigate(
                            `/customer/shop?category=${encodeURIComponent(
                              activeCategoryGroup.categoryParam || ""
                            )}&subCategory=${encodeURIComponent(sub.subCategoryParam)}`
                          );
                        } else {
                          navigate(
                            `/customer/shop?category=${encodeURIComponent(
                              activeCategoryGroup.categoryParam || ""
                            )}`
                          );
                        }
                      }}
                      className={`w-full text-left px-3.5 py-2.5 rounded-xl text-[13px] font-semibold transition-all flex items-center gap-3 cursor-pointer ${
                        isActive
                          ? "bg-[#e2e8f0] text-slate-900 font-bold shadow-xs"
                          : "text-slate-700 hover:bg-slate-200/50 hover:text-slate-900"
                      }`}
                    >
                      <span className="w-5 h-5 flex items-center justify-center shrink-0 text-[#0057cd]">
                        <IconComp size={16} />
                      </span>
                      <span className="truncate flex-1">{trMenu(sub.title)}</span>
                    </button>
                  );
                })}
              </div>

              {/* Right Column: Quick Cards & Best Seller Products */}
              <div className="flex-1 p-5 flex flex-col justify-between overflow-y-auto bg-white">
                <div>
                  {/* Top: 3x2 Grid of Quick-access Cards */}
                  <div className="grid grid-cols-3 gap-3 mb-4">
                    {currentSubGroup.quickCards?.map((card, cIdx) => (
                      <div
                        key={cIdx}
                        onClick={() => {
                          setHoveredMenuId(null);
                          if (card.isMore) {
                            if (currentSubGroup.subCategoryParam) {
                              navigate(
                                `/customer/shop?category=${encodeURIComponent(
                                  activeCategoryGroup.categoryParam || ""
                                )}&subCategory=${encodeURIComponent(currentSubGroup.subCategoryParam)}`
                              );
                            }
                          } else if (card.search) {
                            navigate(
                              `/customer/shop?category=${encodeURIComponent(
                                activeCategoryGroup.categoryParam || ""
                              )}&search=${encodeURIComponent(card.search)}`
                            );
                          }
                        }}
                        className="bg-[#f1f5f9] hover:bg-[#e2e8f0]/80 p-2.5 rounded-2xl flex items-center gap-3 transition-all cursor-pointer border border-slate-200/60 hover:shadow-xs group h-[64px]"
                      >
                        {card.isMore ? (
                          <div className="w-11 h-11 rounded-xl bg-white flex items-center justify-center text-slate-500 border border-slate-200/70 shrink-0 group-hover:scale-105 transition-transform">
                            <MoreHorizontal size={18} />
                          </div>
                        ) : (
                          <div className="w-11 h-11 rounded-xl bg-white p-1 flex items-center justify-center border border-slate-200/70 shrink-0 overflow-hidden group-hover:scale-105 transition-transform">
                            <img
                              src={card.image}
                              alt={card.title}
                              className="w-full h-full object-contain"
                              onError={(e) => {
                                // Tự động fallback về ảnh mặc định an toàn nếu link gặp sự cố
                                (e.currentTarget as HTMLImageElement).src =
                                  "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=150&auto=format&fit=crop&q=60";
                              }}
                            />
                          </div>
                        )}
                        <span className="text-xs font-bold text-slate-800 line-clamp-1 group-hover:text-[#0057cd] transition-colors">
                          {trMenu(card.title)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Bottom: Best Seller Section */}
                  <div className="pt-3 border-t border-slate-200/80">
                    {/* Header */}
                    <div className="flex items-center gap-2 mb-3">
                      <span className="text-sm font-black text-slate-900">{t("header.mega.bestSellers")}</span>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => {
                          setHoveredMenuId(null);
                          if (currentSubGroup.subCategoryParam) {
                            navigate(
                              `/customer/shop?category=${encodeURIComponent(
                                activeCategoryGroup.categoryParam || ""
                              )}&subCategory=${encodeURIComponent(currentSubGroup.subCategoryParam)}`
                            );
                          } else {
                            navigate(
                              `/customer/shop?category=${encodeURIComponent(
                                activeCategoryGroup.categoryParam || ""
                              )}`
                            );
                          }
                        }}
                        className="text-xs font-bold text-[#0057cd] hover:underline flex items-center gap-0.5 cursor-pointer"
                      >
                        {t("header.mega.viewAll")} <ChevronRight size={13} />
                      </button>
                    </div>

                    {/* 5-Column Product Cards Row */}
                    <div className="grid grid-cols-5 gap-3">
                      {currentSubGroup.bestSellers?.slice(0, 5).map((prod) => (
                        <div
                          key={prod.id}
                          onClick={() => {
                            setHoveredMenuId(null);
                            navigate(`/customer/shop?search=${encodeURIComponent(prod.name.split(" ")[0] || "")}`);
                          }}
                          className="group p-2.5 rounded-2xl bg-white border border-slate-100 hover:border-blue-200 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
                        >
                          {/* Thumbnail & Discount badge */}
                          <div className="relative w-full aspect-square rounded-xl bg-slate-50/60 p-2 flex items-center justify-center overflow-hidden mb-2">
                            {prod.discountPercent && (
                              <span className="absolute top-1 left-1 bg-rose-500 text-white text-[10px] font-black px-1.5 py-0.5 rounded-md shadow-xs z-10">
                                -{prod.discountPercent}%
                              </span>
                            )}
                            <img
                              src={prod.image}
                              alt={prod.name}
                              className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                              onError={(e) => {
                                // Tự động fallback về ảnh mặc định an toàn nếu link gặp sự cố
                                (e.currentTarget as HTMLImageElement).src =
                                  "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=150&auto=format&fit=crop&q=60";
                              }}
                            />
                          </div>

                          {/* Title & Price */}
                          <div className="flex-1 flex flex-col justify-between">
                            <h5 className="text-[11px] font-semibold text-slate-800 line-clamp-2 leading-tight group-hover:text-[#0057cd] transition-colors mb-2">
                              {prod.name}
                            </h5>
                            <div>
                              <div className="flex items-baseline gap-1">
                                <span className="text-xs font-black text-[#0057cd]">
                                  {formatVND(prod.price, currentLng)}
                                </span>
                                <span className="text-[10px] text-slate-400 font-medium">/ {prod.unit ? translateUnit(prod.unit, currentLng) : t("header.search.defaultUnit")}</span>
                              </div>
                              {prod.originalPrice && (
                                <div className="text-[10px] text-slate-400 line-through">
                                  {formatVND(prod.originalPrice, currentLng)}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Dark Backdrop Overlay Dimming the Content Below */}
        {hoveredMenuId && activeCategoryGroup?.hasDropdown && (
          <div
            className="fixed inset-0 top-[110px] bg-slate-900/60 backdrop-blur-[2px] z-30 transition-opacity duration-200"
            onClick={() => setHoveredMenuId(null)}
          />
        )}


        {/* Mobile Navigation Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-100 bg-white text-slate-800 px-4 py-4 space-y-2.5 shadow-xl animate-in slide-in-from-top-2 duration-150 max-h-[80vh] overflow-y-auto">
            <div className="font-black text-xs uppercase tracking-wider text-slate-400 mb-1">{t("header.mobile.categoriesTitle")}</div>
            {navigationCategoryGroups.map((group) => (
              <div key={group.id} className="border-b border-slate-100 pb-2">
                <button
                  onClick={() => {
                    setMobileMenuOpen(false);
                    if (group.href) navigate(group.href);
                    else if (group.categoryParam) navigate(`/customer/shop?category=${encodeURIComponent(group.categoryParam)}`);
                  }}
                  className="w-full text-left font-bold text-xs text-slate-800 py-1.5 flex items-center justify-between"
                >
                  <span>{trMenu(group.name)}</span>
                  <ChevronRight size={14} className="text-slate-400" />
                </button>
              </div>
            ))}

            <div className="pt-2 space-y-2">
              <button
                onClick={() => { setMobileMenuOpen(false); navigate("/customer/ai-consult"); }}
                className="w-full px-4 py-2.5 rounded-xl text-xs font-bold text-indigo-700 bg-indigo-50 text-left flex items-center gap-2"
              >
                <BrainCircuit size={15} /> {t("header.mobile.aiConsult")}
              </button>
              <button
                onClick={() => { setMobileMenuOpen(false); setIsPrescriptionModalOpen(true); }}
                className="w-full px-4 py-2.5 rounded-xl text-xs font-bold text-sky-700 bg-sky-50 text-left flex items-center gap-2"
              >
                <UploadCloud size={15} /> {t("header.mobile.quickPrescription")}
              </button>
              <button
                onClick={() => { setMobileMenuOpen(false); navigate("/customer/wishlist"); }}
                className="w-full px-4 py-2.5 rounded-xl text-xs font-bold text-rose-700 bg-rose-50 text-left flex items-center justify-between"
              >
                <div className="flex items-center gap-2">
                  <Heart size={15} className="fill-rose-500 text-rose-500" /> {t("header.mobile.wishlist")}
                </div>
                {wishlistCount > 0 && (
                  <span className="px-2 py-0.5 bg-rose-500 text-white text-[10px] font-black rounded-full">
                    {wishlistCount}
                  </span>
                )}
              </button>
              <div className="pt-1 flex justify-end">
                <LanguageSwitcher />
              </div>
            </div>

            {token ? (
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                <Link to="/customer/profile" onClick={() => setMobileMenuOpen(false)} className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 font-bold text-xs">
                    {getUserInitials()}
                  </div>
                  <div className="flex flex-col">
                    <span className="text-xs font-bold text-slate-800">{getUserDisplayName()}</span>
                    <span className="text-[10px] text-blue-500 font-medium">{t("header.account.profilePoints")}</span>
                  </div>
                </Link>
                <button
                  onClick={handleLogout}
                  className="px-4 py-2 bg-rose-50 text-rose-600 text-xs font-bold rounded-xl hover:bg-rose-100 transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <LogOut size={14} /> {t("header.account.logoutShort")}
                </button>
              </div>
            ) : (
              <div className="pt-3 border-t border-slate-100 flex items-center justify-center">
                <Link
                  to="/auth/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full bg-[#0057cd] hover:bg-[#0b5ed7] text-white text-center py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition-all"
                >
                  {t("header.account.login")}
                </Link>
              </div>
            )}
          </div>
        )}
      </header>

      {/* ========================================================================= */}
      {/* 4. QUICK PRESCRIPTION UPLOAD MODAL */}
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
                  {t("prescriptionModal.badge")}
                </span>
                <h3 className="text-xl font-black text-slate-900 mt-1">{t("prescriptionModal.title")}</h3>
                <p className="text-xs text-slate-500 font-medium">{t("prescriptionModal.subtitle")}</p>
              </div>
              <button
                onClick={() => setIsPrescriptionModalOpen(false)}
                aria-label={t("prescriptionModal.closeAria")}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
              >
                <XCircle size={22} />
              </button>
            </div>

            <form onSubmit={handlePrescriptionSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {t("prescriptionModal.fullNameLabel")} <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder={t("prescriptionModal.fullNamePlaceholder")}
                  value={prescriptionForm.fullName}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, fullName: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:border-emerald-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {t("prescriptionModal.phoneLabel")} <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  placeholder={t("prescriptionModal.phonePlaceholder")}
                  value={prescriptionForm.phoneNumber}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, phoneNumber: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:border-emerald-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {t("prescriptionModal.addressLabel")}
                </label>
                <input
                  type="text"
                  placeholder={t("prescriptionModal.addressPlaceholder")}
                  value={prescriptionForm.address}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, address: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:bg-white focus:border-emerald-600 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {t("prescriptionModal.fileLabel")}
                </label>
                <div className="border-2 border-dashed border-slate-200 hover:border-emerald-600 rounded-xl p-4 text-center cursor-pointer bg-slate-50 transition-colors">
                  <UploadCloud size={28} className="mx-auto text-slate-400 mb-1" />
                  <p className="text-xs font-bold text-slate-700">{t("prescriptionModal.dropzoneTitle")}</p>
                  <p className="text-[10px] text-slate-400 mt-0.5">{t("prescriptionModal.dropzoneHint")}</p>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    id="customer-prescription-upload"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        setPrescriptionForm({ ...prescriptionForm, file: e.target.files[0] });
                      }
                    }}
                  />
                  <label htmlFor="customer-prescription-upload" className="inline-block mt-2 px-3 py-1 bg-white border border-slate-200 text-[#0057cd] text-xs font-bold rounded-lg cursor-pointer">
                    {prescriptionForm.file ? t("prescriptionModal.selectedFile", { fileName: prescriptionForm.file.name }) : t("prescriptionModal.chooseFile")}
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {t("prescriptionModal.noteLabel")}
                </label>
                <textarea
                  rows={2}
                  placeholder={t("prescriptionModal.notePlaceholder")}
                  value={prescriptionForm.note}
                  onChange={(e) => setPrescriptionForm({ ...prescriptionForm, note: e.target.value })}
                  className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:bg-white focus:border-emerald-600 outline-none resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={prescriptionSubmitted}
                className="w-full py-3.5 bg-gradient-to-r from-sky-600 to-blue-700 hover:from-sky-700 hover:to-teal-700 text-white rounded-xl font-black text-xs uppercase tracking-wider shadow-lg shadow-sky-600/20 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {prescriptionSubmitted ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    <span>{t("prescriptionModal.submitting")}</span>
                  </>
                ) : (
                  <span>{t("prescriptionModal.submit")}</span>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Đã đồng bộ sang trang /customer/product/:id chuẩn Long Châu */}

      <LoginRequiredModal
        isOpen={showLoginRequiredModal}
        onClose={() => setShowLoginRequiredModal(false)}
        onLogin={() => {
          setShowLoginRequiredModal(false);
          const returnUrl = `${location.pathname}${location.search}`;
          navigate(`/auth/login?redirect=${encodeURIComponent(returnUrl)}`);
        }}
      />
    </>
  );
}
