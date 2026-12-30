// Tiện ích bản địa hóa dữ liệu thuốc trên giao diện khách hàng.
// - Giữ nguyên: tên gốc sản phẩm, thương hiệu, mã sản phẩm (SKU/barcode), số đăng ký, hàm lượng.
// - Trường nội dung y khoa tiếng Anh (translation_en) chỉ hiển thị khi status === 'APPROVED'.
//   Nếu chưa có hoặc chưa duyệt ở chế độ EN: hiển thị bản VI kèm ghi chú chuẩn theo yêu cầu.
// - Xuất xứ, dạng bào chế, quy cách đóng gói, đơn vị: dùng bảng ánh xạ chung; giá trị chưa có thì giữ nguyên.

export type TranslationApprovalStatus = 'DRAFT' | 'APPROVED' | 'REJECTED';

export interface MedicineEnglishTranslation {
  name?: string;
  active_ingredient?: string;
  cong_dung?: string;
  cach_dung?: string;
  chong_chi_dinh?: string;
  tac_dung_phu?: string;
  canh_bao?: string;
  status?: TranslationApprovalStatus;
  reviewedBy?: string;
  reviewedAt?: string | Date;
}

export const EN_UNAVAILABLE_NOTE =
  'English information not yet available, please ask our pharmacist';

export const EN_FIELD_NOT_AVAILABLE =
  'Not available, please ask our pharmacist';

export const DEMO_UNREVIEWED_MARKER = 'DEMO-UNREVIEWED';

export const EN_DEMO_DISCLAIMER =
  'English translation is for reference only. Please follow the Vietnamese label or ask our pharmacist.';

// Bảng ánh xạ chung: Xuất xứ / Nước sản xuất
export const ORIGIN_EN_MAP: Record<string, string> = {
  'Việt Nam': 'Vietnam',
  'Hoa Kỳ': 'United States',
  'Mỹ': 'United States',
  'Pháp': 'France',
  'Đức': 'Germany',
  'Nhật Bản': 'Japan',
  'Nhật': 'Japan',
  'Hàn Quốc': 'South Korea',
  'Ấn Độ': 'India',
  'Anh': 'United Kingdom',
  'Vương quốc Anh': 'United Kingdom',
  'Úc': 'Australia',
  'Thụy Sĩ': 'Switzerland',
  'Tây Ban Nha': 'Spain',
  'Ý': 'Italy',
  'Italia': 'Italy',
  'Bỉ': 'Belgium',
  'Hà Lan': 'Netherlands',
  'Canada': 'Canada',
  'Ba Lan': 'Poland',
  'Thái Lan': 'Thailand',
  'Malaysia': 'Malaysia',
  'Singapore': 'Singapore',
  'Trung Quốc': 'China',
  'Đài Loan': 'Taiwan',
  'Indonesia': 'Indonesia',
  'Đan Mạch': 'Denmark',
  'Na Uy': 'Norway',
  'Thụy Điển': 'Sweden',
  'Ireland': 'Ireland',
  'Hungary': 'Hungary',
  'Cộng hòa Séc': 'Czech Republic',
  'Séc': 'Czech Republic',
  'Hy Lạp': 'Greece',
  'Phần Lan': 'Finland',
  'Áo': 'Austria',
  'Bồ Đào Nha': 'Portugal',
  'Nga': 'Russia',
  'Slovenia': 'Slovenia',
  'Brazil': 'Brazil',
  'Mexico': 'Mexico',
  'New Zealand': 'New Zealand',
  'Hoa Kì': 'United States',
  'Thuỵ Sĩ': 'Switzerland',
  'Thuỵ Điển': 'Sweden',
  'Liên bang Nga': 'Russia',
  'Liên bang Đức': 'Germany',
  'Cộng hòa Liên bang Đức': 'Germany',
  'Cộng hòa Pháp': 'France',
  'Bắc Ireland': 'Northern Ireland',
  'Croatia': 'Croatia',
  'Romania': 'Romania',
  'Bulgaria': 'Bulgaria',
  'Slovakia': 'Slovakia',
  'Israel': 'Israel',
  'Thổ Nhĩ Kỳ': 'Turkey',
  'Ai Cập': 'Egypt',
  'Philippines': 'Philippines',
  'Pakistan': 'Pakistan',
  'Bangladesh': 'Bangladesh',
  'Argentina': 'Argentina',
  'Chile': 'Chile',
  'VN': 'Vietnam',
  'USA': 'United States',
  'US': 'United States',
  'UK': 'United Kingdom',
  'JP': 'Japan',
  'KR': 'South Korea',
  'FR': 'France',
  'DE': 'Germany',
};

// Bảng ánh xạ chung: Dạng bào chế
export const DOSAGE_FORM_EN_MAP: Record<string, string> = {
  'Viên nén': 'Tablet',
  'Viên nén bao phim': 'Film-coated tablet',
  'Viên nén bao đường': 'Sugar-coated tablet',
  'Viên nén sủi': 'Effervescent tablet',
  'Viên sủi': 'Effervescent tablet',
  'Viên nén nhai': 'Chewable tablet',
  'Viên nhai': 'Chewable tablet',
  'Viên nén ngậm': 'Lozenge',
  'Viên ngậm': 'Lozenge',
  'Viên nang': 'Capsule',
  'Viên nang cứng': 'Hard capsule',
  'Viên nang mềm': 'Soft capsule',
  'Viên hoàn': 'Herbal pill',
  'Viên đặt': 'Suppository',
  'Siro': 'Syrup',
  'Hỗn dịch': 'Suspension',
  'Hỗn dịch uống': 'Oral suspension',
  'Dung dịch': 'Solution',
  'Dung dịch uống': 'Oral solution',
  'Dung dịch nhỏ mắt': 'Eye drops',
  'Dung dịch nhỏ mũi': 'Nasal drops',
  'Dung dịch nhỏ tai': 'Ear drops',
  'Dung dịch tiêm': 'Injection solution',
  'Dung dịch súc miệng': 'Mouthwash',
  'Dung dịch súc họng súc miệng': 'Gargle & mouthwash solution',
  'Dung dịch nhỏ': 'Oral drops',
  'Dạng bột': 'Powder',
  'Dung dịch vệ sinh': 'Intimate wash',
  'Thuốc tiêm': 'Injection',
  'Thuốc bột': 'Powder',
  'Bột pha hỗn dịch': 'Powder for suspension',
  'Bột pha dung dịch': 'Powder for solution',
  'Cốm pha hỗn dịch': 'Granules for suspension',
  'Cốm': 'Granules',
  'Kem': 'Cream',
  'Kem bôi da': 'Topical cream',
  'Thuốc mỡ': 'Ointment',
  'Gel': 'Gel',
  'Gel bôi da': 'Topical gel',
  'Xịt mũi': 'Nasal spray',
  'Xịt họng': 'Throat spray',
  'Thuốc xịt': 'Spray',
  'Miếng dán': 'Patch',
  'Cao dán': 'Medicated patch',
  'Nhũ tương': 'Emulsion',
  'Dầu xoa': 'Medicated oil',
  'Trà túi lọc': 'Tea bags',
  'Gói pha uống': 'Oral sachet',
  'Viên nén / Dung dịch': 'Tablet / Solution',
  'Viên nén phân tán': 'Dispersible tablet',
  'Viên nén phóng thích kéo dài': 'Extended-release tablet',
  'Viên nén giải phóng kéo dài': 'Extended-release tablet',
  'Viên nén bao tan trong ruột': 'Enteric-coated tablet',
  'Viên bao phim': 'Film-coated tablet',
  'Viên bao đường': 'Sugar-coated tablet',
  'Viên nang cứng giải phóng chậm': 'Extended-release hard capsule',
  'Viên đặt âm đạo': 'Vaginal suppository',
  'Viên đặt trực tràng': 'Rectal suppository',
  'Viên nén uống': 'Oral tablet',
  'Viên nang uống': 'Oral capsule',
  'Bột pha tiêm': 'Powder for injection',
  'Bột pha uống': 'Oral powder',
  'Bột pha hỗn dịch uống': 'Powder for oral suspension',
  'Bột pha dung dịch uống': 'Powder for oral solution',
  'Cốm pha hỗn dịch uống': 'Granules for oral suspension',
  'Cốm pha uống': 'Oral granules',
  'Dung dịch nhỏ mắt, mũi': 'Eye & nasal drops',
  'Dung dịch dùng ngoài': 'Topical solution',
  'Dung dịch phun sương': 'Spray solution',
  'Thuốc nhỏ mắt': 'Eye drops',
  'Thuốc nhỏ mũi': 'Nasal drops',
  'Thuốc nhỏ tai': 'Ear drops',
  'Thuốc súc miệng': 'Mouthwash',
  'Hỗn dịch nhỏ mắt': 'Ophthalmic suspension',
  'Mỡ tra mắt': 'Eye ointment',
  'Thuốc phun mù': 'Aerosol spray',
  'Dầu gội': 'Shampoo',
  'Dầu gội dược liệu': 'Herbal shampoo',
  'Sữa rửa mặt': 'Facial cleanser',
  'Nước tẩy trang': 'Micellar water',
  'Kem dưỡng da': 'Skin cream',
  'Xịt khoáng': 'Facial mist',
};

// Bảng ánh xạ chung: Đơn vị tính
export const UNIT_EN_MAP: Record<string, string> = {
  'Hộp': 'Box',
  'Vỉ': 'Blister',
  'Viên': 'Tablet',
  'Viên nang': 'Capsule',
  'Viên nén': 'Tablet',
  'Chai': 'Bottle',
  'Lọ': 'Bottle',
  'Tuýp': 'Tube',
  'Ống': 'Ampoule',
  'Gói': 'Sachet',
  'Túi': 'Pouch',
  'Lon': 'Can',
  'Bộ': 'Set',
  'Cái': 'Piece',
  'Chiếc': 'Piece',
  'Miếng': 'Patch',
  'Cặp': 'Pair',
  'Hũ': 'Jar',
  'Bình': 'Canister',
  'Máy': 'Device',
  'Bút tiêm': 'Injection pen',
  'Dụng cụ': 'Device',
  'Thùng': 'Carton',
  'Que': 'Strip',
  'Cuộn': 'Roll',
  'Viên sủi': 'Effervescent tablet',
  'Viên ngậm': 'Lozenge',
  'Viên đặt': 'Suppository',
  'Đôi': 'Pair',
  'Liều': 'Dose',
  'Khay': 'Tray',
  'Tép': 'Unit-dose vial',
  'Bánh': 'Bar',
  'Chai xịt': 'Spray bottle',
  'Ống uống': 'Oral ampoule',
  'Ống tiêm': 'Syringe',
  'Tuýp bôi': 'Tube',
  'Miếng dán': 'Patch',
};

// Bảng ánh xạ chung: Danh mục thuốc / sản phẩm
export const CATEGORY_EN_MAP: Record<string, string> = {
  'Thuốc dị ứng': 'Allergy relief',
  'Thuốc chống dị ứng': 'Allergy relief',
  'Thuốc kháng sinh': 'Antibiotics (Rx)',
  'Thuốc giảm đau hạ sốt': 'Pain & fever relief',
  'Thuốc giảm đau, hạ sốt': 'Pain & fever relief',
  'Thuốc giảm đau': 'Pain relief',
  'Thuốc trị ho cảm': 'Cough, cold & respiratory',
  'Siro trị ho cảm': 'Cough & cold syrup',
  'Thuốc ho': 'Cough medicines',
  'Thuốc dạ dày': 'Stomach & digestive care',
  'Thuốc dạ dày, tiêu hóa': 'Stomach & digestive care',
  'Thuốc dạ dày, tiêu hoá': 'Stomach & digestive care',
  'Thuốc tiêu hóa': 'Digestive health',
  'Thuốc tiêu hoá': 'Digestive health',
  'Siro tiêu hóa': 'Digestive syrup',
  'Siro tiêu hoá': 'Digestive syrup',
  'Thuốc bổ': 'Vitamins & supplements',
  'Thuốc bổ, vitamin': 'Vitamins & supplements',
  'Thuốc bổ sung vitamin và khoáng chất': 'Vitamins & minerals',
  'Thuốc tim mạch huyết áp': 'Heart & blood pressure',
  'Thuốc tim mạch, huyết áp': 'Heart & blood pressure',
  'Thuốc tim mạch': 'Cardiovascular medicines',
  'Thuốc tiểu đường': 'Diabetes care',
  'Thuốc bảo vệ gan': 'Liver support',
  'Thuốc bù điện giải': 'Electrolyte rehydration',
  'Thuốc trị tiêu chảy': 'Diarrhea relief',
  'Thuốc sát khuẩn': 'Antiseptics',
  'Viên ngậm trị ho, viêm họng': 'Cough & sore throat lozenges',
  'Thuốc bôi ngoài da': 'Topical dermatology',
  'Thuốc bôi sẹo - liền sẹo': 'Scar care topical',
  'Thuốc nhỏ mắt': 'Eye drops',
  'Thuốc kê đơn': 'Prescription (Rx)',
  'Thuốc không kê đơn': 'Over-the-counter (OTC)',
  'Thuốc thường': 'General medicines',
  'Miếng dán giảm đau': 'Pain relief patches',
  'Dầu nóng xoa bóp': 'Medicated balm & oil',
  'Dầu nóng, xoa bóp': 'Medicated balm & oil',
  'Cao xoa': 'Medicated balm',
  'Dung dịch súc miệng': 'Mouthwash',
  'Bổ xương khớp': 'Bone & joint support',
  'Dinh dưỡng': 'Nutrition',
  'Probiotic': 'Probiotics',
  'TPCN': 'Supplements',
  'Thực phẩm chức năng': 'Supplements',
  'Thực phẩm bổ sung': 'Dietary supplements',
  'Dược mỹ phẩm': 'Dermocosmetics',
  'Mỹ phẩm': 'Cosmetics',
  'Mỹ phẩm có chống nắng': 'Sun care cosmetics',
  'Chăm sóc cá nhân': 'Personal care',
  'Thiết bị y tế': 'Medical devices',
  'Vitamin & Khoáng chất': 'Vitamins & minerals',
  'Miễn dịch': 'Immunity',
  'Sinh lý - Nội tiết tố': 'Vitality & hormones',
  'Mắt': 'Eye & vision',
  'Hỗ trợ tiêu hóa': 'Digestive support',
  'Hỗ trợ tiêu hoá': 'Digestive support',
  'Thần kinh não': 'Brain & nerves',
  'Làm đẹp': 'Beauty support',
  'Tiểu đường': 'Diabetes',
  'Tim mạch': 'Heart & blood pressure',
  'Hô hấp': 'Respiratory',
  'Cơ xương khớp': 'Bones & joints',
  'Chăm sóc da mặt': 'Facial care',
  'Chăm sóc cơ thể': 'Body care',
  'Vệ sinh hàng ngày': 'Daily hygiene',
  'Dụng cụ theo dõi': 'Health monitors',
};

// Lưu danh sách giá trị chưa có trong bảng ánh xạ để dễ rà soát & báo cáo (không sửa dữ liệu gốc)
const unmappedValues = {
  origin: new Set<string>(),
  dosageForm: new Set<string>(),
  unit: new Set<string>(),
  packaging: new Set<string>(),
  category: new Set<string>(),
};

function recordUnmapped(bucket: keyof typeof unmappedValues, raw: string) {
  const cleaned = raw.trim();
  if (cleaned) unmappedValues[bucket].add(cleaned);
}

export function getUnmappedMedicineTerms() {
  return {
    origin: [...unmappedValues.origin],
    dosageForm: [...unmappedValues.dosageForm],
    unit: [...unmappedValues.unit],
    packaging: [...unmappedValues.packaging],
    category: [...unmappedValues.category],
  };
}

function isEnglishMode(lng?: string): boolean {
  return Boolean(lng && lng.toLowerCase().startsWith('en'));
}

function lookupCaseInsensitive(map: Record<string, string>, raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (map[trimmed]) return map[trimmed];
  const lower = trimmed.toLowerCase();
  const matchedKey = Object.keys(map).find((k) => k.toLowerCase() === lower);
  return matchedKey ? map[matchedKey] : undefined;
}

/**
 * Trả về bản dịch tiếng Anh chỉ khi status === 'APPROVED'.
 */
export function getApprovedEnglishTranslation(med: any): MedicineEnglishTranslation | null {
  const tr = med?.translation_en;
  if (!tr || typeof tr !== 'object') return null;
  if (tr.status !== 'APPROVED') return null;
  return tr as MedicineEnglishTranslation;
}

/**
 * Kiểm tra xem thuốc có đang dùng bản dịch mẫu demo đồ án (chưa có dược sĩ duyệt) hay không.
 */
export function isDemoEnglishTranslation(med: any): boolean {
  const tr = med?.translation_en;
  return Boolean(
    tr &&
      typeof tr === 'object' &&
      tr.status === 'DRAFT' &&
      tr.reviewedBy === DEMO_UNREVIEWED_MARKER,
  );
}

/**
 * Trả về bản dịch tiếng Anh có thể hiển thị trên UI khách hàng:
 * - Bản đã duyệt (APPROVED)
 * - Bản demo đồ án (DRAFT + reviewedBy === 'DEMO-UNREVIEWED') — bắt buộc hiện kèm cảnh báo EN_DEMO_DISCLAIMER.
 */
export function getDisplayableEnglishTranslation(med: any): MedicineEnglishTranslation | null {
  const approved = getApprovedEnglishTranslation(med);
  if (approved) return approved;
  if (isDemoEnglishTranslation(med)) return med.translation_en as MedicineEnglishTranslation;
  return null;
}

/**
 * Lấy giá trị hiển thị cho các trường nội dung y khoa tùy chọn:
 * - Bản VI: giữ nguyên giá trị gốc như hiện tại.
 * - Bản EN: ưu tiên bản APPROVED hoặc bản DEMO-UNREVIEWED (kèm cờ isDemo); nếu không, fallback bản VI kèm cờ isFallbackToVi.
 */
export function getLocalizedMedicineField(
  med: any,
  field: Exclude<keyof MedicineEnglishTranslation, 'status' | 'reviewedBy' | 'reviewedAt'>,
  lng?: string,
): { text: string; isFallbackToVi: boolean; isDemo: boolean } {
  const viText = typeof med?.[field] === 'string' ? med[field].trim() : '';
  if (!isEnglishMode(lng)) {
    return { text: viText, isFallbackToVi: false, isDemo: false };
  }

  const displayableEn = getDisplayableEnglishTranslation(med);
  if (displayableEn) {
    const isDemo = isDemoEnglishTranslation(med);
    const enText = typeof displayableEn[field] === 'string' ? displayableEn[field]!.trim() : '';
    if (enText) {
      return { text: enText, isFallbackToVi: false, isDemo };
    }
    // Khi bản EN đã APPROVED/DEMO nhưng trường này để trống (thiếu dữ liệu gốc), không fallback tiếng Việt
    return { text: '', isFallbackToVi: false, isDemo };
  }

  return { text: viText, isFallbackToVi: true, isDemo: false };
}

/**
 * Lấy tên phụ tiếng Anh (chỉ khi đã APPROVED hoặc gắn nhãn DEMO-UNREVIEWED và đang ở chế độ EN).
 * Không bao giờ thay thế tên gốc sản phẩm.
 */
export function getEnglishSubtitle(med: any, lng?: string): string | null {
  if (!isEnglishMode(lng)) return null;
  const displayableEn = getDisplayableEnglishTranslation(med);
  const enName = typeof displayableEn?.name === 'string' ? displayableEn.name.trim() : '';
  return enName || null;
}

/**
 * Kiểm tra xem một thuốc khi hiển thị ở chế độ EN có thiếu bản dịch y khoa đã duyệt nào không.
 */
export function hasMissingApprovedEnglishInfo(med: any, lng?: string): boolean {
  if (!isEnglishMode(lng)) return false;
  const approvedEn = getApprovedEnglishTranslation(med);
  if (!approvedEn) return true;
  const requiredFields: Array<keyof MedicineEnglishTranslation> = [
    'active_ingredient',
    'cong_dung',
    'cach_dung',
    'tac_dung_phu',
  ];
  return requiredFields.some((f) => {
    const val = approvedEn[f];
    return typeof val !== 'string' || val.trim() === '';
  });
}

/**
 * Ánh xạ xuất xứ qua bảng dùng chung. Chưa có thì giữ nguyên và ghi nhận vào danh sách chưa ánh xạ.
 */
export function translateOrigin(raw: string | undefined | null, lng?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !isEnglishMode(lng)) return value;
  const mapped = lookupCaseInsensitive(ORIGIN_EN_MAP, value);
  if (!mapped) {
    recordUnmapped('origin', value);
    return value;
  }
  return mapped;
}

/**
 * Ánh xạ dạng bào chế qua bảng dùng chung. Chưa có thì giữ nguyên và ghi nhận.
 */
export function translateDosageForm(raw: string | undefined | null, lng?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !isEnglishMode(lng)) return value;
  const mapped = lookupCaseInsensitive(DOSAGE_FORM_EN_MAP, value);
  if (!mapped) {
    recordUnmapped('dosageForm', value);
    return value;
  }
  return mapped;
}

/**
 * Ánh xạ danh mục thuốc qua bảng dùng chung (chỉ đổi chữ hiển thị, giữ nguyên giá trị gốc gửi API).
 * Chưa có thì giữ nguyên và ghi nhận vào danh sách chưa ánh xạ.
 */
export function translateCategory(raw: string | undefined | null, lng?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !isEnglishMode(lng)) return value;
  const mapped = lookupCaseInsensitive(CATEGORY_EN_MAP, value);
  if (!mapped) {
    recordUnmapped('category', value);
    return value;
  }
  return mapped;
}

/**
 * Ánh xạ đơn vị qua bảng dùng chung. Chưa có thì giữ nguyên và ghi nhận.
 */
export function translateUnit(raw: string | undefined | null, lng?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !isEnglishMode(lng)) return value;
  const mapped = lookupCaseInsensitive(UNIT_EN_MAP, value);
  if (!mapped) {
    recordUnmapped('unit', value);
    return value;
  }
  return mapped;
}

function pluralizeEnUnit(unitEn: string, count: number): string {
  if (count === 1) return unitEn;
  const lower = unitEn.toLowerCase();
  if (lower.endsWith('x') || lower.endsWith('ch') || lower.endsWith('sh') || lower.endsWith('s')) {
    return `${unitEn}es`;
  }
  return `${unitEn}s`;
}

function resolvePackagingUnitEn(rawUnit: string): string | undefined {
  return lookupCaseInsensitive(UNIT_EN_MAP, rawUnit) || lookupCaseInsensitive(DOSAGE_FORM_EN_MAP, rawUnit);
}

/**
 * Ánh xạ quy cách đóng gói phổ biến sang tiếng Anh bằng mẫu chung.
 * Không khớp mẫu nào thì giữ nguyên chuỗi gốc tiếng Việt và ghi nhận vào danh sách chưa ánh xạ.
 */
export function translatePackagingSpec(raw: string | undefined | null, lng?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !isEnglishMode(lng)) return value;

  // Mẫu 0: Quy cách 3 tầng, ví dụ "Hộp 2 Vỉ x 10 Ống x 5ml"
  const mTriple = value.match(
    /^(Hộp|Lọ|Chai|Túi|Thùng|Bộ)\s+(\d+)\s+(vỉ|gói|khay|túi)\s*[x×]\s*(\d+)\s+(ống|tép|chai|lọ|tuýp|viên|gói|miếng)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(ml|g|mg|l|viên|miếng|gói)?$/i,
  );
  if (mTriple) {
    const container = lookupCaseInsensitive(UNIT_EN_MAP, mTriple[1]) || mTriple[1];
    const outerQty = Number(mTriple[2]);
    const outerUnit = resolvePackagingUnitEn(mTriple[3]) || mTriple[3];
    const midQty = Number(mTriple[4]);
    const midUnit = resolvePackagingUnitEn(mTriple[5]) || mTriple[5];
    const innerQty = mTriple[6].replace(',', '.');
    const innerUnitRaw = mTriple[7] || '';
    const innerUnit = innerUnitRaw
      ? /^(ml|g|mg|l)$/i.test(innerUnitRaw)
        ? innerUnitRaw.toLowerCase()
        : ` ${pluralizeEnUnit((resolvePackagingUnitEn(innerUnitRaw) || innerUnitRaw).toLowerCase(), Number(innerQty))}`
      : '';
    return `${container} of ${outerQty} ${pluralizeEnUnit(outerUnit.toLowerCase(), outerQty)} x ${midQty} ${pluralizeEnUnit(midUnit.toLowerCase(), midQty)} x ${innerQty}${innerUnit}`;
  }

  // Mẫu 1: "Hộp 10 vỉ x 10 viên" / "Hộp 2 Gói x 10 Miếng" / "Hộp 20 gói x 3g" / "Hộp 10 tép x 5ml"
  const mFull = value.match(
    /^(Hộp|Lọ|Chai|Túi|Thùng|Bộ)\s+(\d+)\s+(vỉ|gói|ống|tép|chai|lọ|tuýp|túi|miếng|cái|chiếc)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(viên nang mềm|viên nang cứng|viên nang|viên nén|viên sủi|viên ngậm|viên|miếng|gói|ml|g|mg|l|cái|chiếc)?$/i,
  );
  if (mFull) {
    const container = lookupCaseInsensitive(UNIT_EN_MAP, mFull[1]) || mFull[1];
    const outerQty = Number(mFull[2]);
    const outerUnit = resolvePackagingUnitEn(mFull[3]) || mFull[3];
    const innerQty = mFull[4].replace(',', '.');
    const innerUnitRaw = mFull[5] || '';
    const innerUnit = innerUnitRaw
      ? /^(ml|g|mg|l)$/i.test(innerUnitRaw)
        ? innerUnitRaw.toLowerCase()
        : pluralizeEnUnit((resolvePackagingUnitEn(innerUnitRaw) || innerUnitRaw).toLowerCase(), Number(innerQty))
      : '';
    return `${container} of ${outerQty} ${pluralizeEnUnit(outerUnit.toLowerCase(), outerQty)} x ${innerQty}${innerUnit ? (/^(ml|g|mg|l)$/.test(innerUnit) ? innerUnit : ` ${innerUnit}`) : ''}`;
  }

  // Mẫu 2: "Hộp 30 viên" / "Tuýp 10 viên" / "Lọ 60 viên" / "Hộp 10 vỉ" / "Hộp 50 chiếc" / "Hộp 20 viên nang mềm"
  const mSimple = value.match(
    /^(Hộp|Lọ|Chai|Tuýp|Túi|Gói|Bộ|Hũ|Thùng)\s+(\d+)\s+(viên nang mềm|viên nang cứng|viên nang|viên nén|viên sủi|viên ngậm|miếng dán|viên|vỉ|gói|ống|tép|chai|lọ|tuýp|miếng|túi|cái|chiếc)$/i,
  );
  if (mSimple) {
    const container = lookupCaseInsensitive(UNIT_EN_MAP, mSimple[1]) || mSimple[1];
    const qty = Number(mSimple[2]);
    const inner = resolvePackagingUnitEn(mSimple[3]) || mSimple[3];
    return `${container} of ${qty} ${pluralizeEnUnit(inner.toLowerCase(), qty)}`;
  }

  // Mẫu 3: "Chai 100ml" / "Tuýp 15g" / "Lọ 60ml" / "Hộp x 11ml" / "Lon 850g"
  const mVolume = value.match(
    /^(Chai|Lọ|Tuýp|Hộp|Lon|Hũ|Gói|Túi|Ống|Tép|Bình)\s+(?:[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(ml|g|mg|kg|l)$/i,
  );
  if (mVolume) {
    const container = lookupCaseInsensitive(UNIT_EN_MAP, mVolume[1]) || mVolume[1];
    const amount = mVolume[2].replace(',', '.');
    const unit = mVolume[3].toLowerCase();
    return `${container} ${amount}${unit}`;
  }

  recordUnmapped('packaging', value);
  return value;
}

/**
 * Hỗ trợ hiển thị trường `unit` có thể chứa đơn vị đơn ("Hộp") hoặc quy cách ngắn ("Tuýp 10 viên", "Hộp 15 vỉ").
 * Không khớp thì giữ nguyên chuỗi gốc tiếng Việt.
 */
export function translateUnitOrPackaging(raw: string | undefined | null, lng?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !isEnglishMode(lng)) return value;
  const unitMapped = lookupCaseInsensitive(UNIT_EN_MAP, value);
  if (unitMapped) return unitMapped;
  if (/\d/.test(value)) {
    return translatePackagingSpec(value, lng);
  }
  recordUnmapped('unit', value);
  return value;
}
