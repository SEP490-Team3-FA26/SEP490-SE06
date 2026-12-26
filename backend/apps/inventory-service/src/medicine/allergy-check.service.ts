import { Injectable } from '@nestjs/common';

export interface PatientAllergyProfile {
  allergies?: string[];
  allergicMedicines?: string[];
  allergicIngredients?: string[];
  chronicConditions?: string[];
  bloodType?: string;
  medicalNotes?: string;
}

export interface AllergyCheckCartItem {
  id?: string;
  _id?: string;
  medicineId?: string;
  name: string;
  activeIngredient?: string;
  contraindications?: string;
  indications?: string;
  category?: string;
  price?: number;
}

export interface SafeAlternative {
  name: string;
  activeIngredient: string;
  indication: string;
  reason: string;
}

export interface AllergyConflict {
  medicineName: string;
  activeIngredient: string;
  conflictType: 'ALLERGY_MEDICINE' | 'ALLERGY_INGREDIENT' | 'CROSS_REACTIVITY' | 'CONTRAINDICATION_CHRONIC';
  severity: 'CRITICAL' | 'HIGH' | 'MODERATE';
  reason: string;
  clinicalExplanation: string;
  suggestedAction: string;
  safeAlternatives: SafeAlternative[];
}

interface PatientFlags {
  allergies: string[];
  allergicMeds: string[];
  allergicIngredients: string[];
  chronicConditions: string[];
  isPenicillinAllergic: boolean;
  isSulfaAllergic: boolean;
  isNsaidAllergic: boolean;
  hasStomachUlcer: boolean;
  hasHypertension: boolean;
  hasAsthma: boolean;
  hasLiverFailure: boolean;
  isPregnant: boolean;
}

/**
 * Service kiểm tra chéo dị ứng & chống chỉ định lâm sàng cho giỏ hàng (UC-107).
 * Đặt tại inventory-service để giữ API Gateway mỏng, dễ đọc và dễ kiểm thử đơn vị.
 */
@Injectable()
export class AllergyCheckService {
  /** Chuẩn hóa chuỗi tiếng Việt không dấu, viết thường để so khớp ổn định. */
  private normalize(str?: string): string {
    if (!str) return '';
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .trim();
  }

  /** Phân tích cờ bệnh lý & dị ứng từ hồ sơ bệnh nhân (dùng ranh giới từ để giảm bắt nhầm). */
  private buildPatientFlags(profile: PatientAllergyProfile): PatientFlags {
    const allergies = (profile.allergies || []).map((x) => this.normalize(x)).filter(Boolean);
    const allergicMeds = (profile.allergicMedicines || []).map((x) => this.normalize(x)).filter(Boolean);
    const allergicIngredients = (profile.allergicIngredients || []).map((x) => this.normalize(x)).filter(Boolean);
    const chronicConditions = (profile.chronicConditions || []).map((x) => this.normalize(x)).filter(Boolean);

    const hasAllergy = (re: RegExp) => allergies.some((a) => re.test(a));
    const hasCondition = (re: RegExp) => chronicConditions.some((c) => re.test(c));

    return {
      allergies,
      allergicMeds,
      allergicIngredients,
      chronicConditions,
      isPenicillinAllergic: hasAllergy(/\b(penicillin|beta-?lactam|khang sinh)\b/),
      isSulfaAllergic: hasAllergy(/\b(sulfa|sulfonamide)\b/),
      isNsaidAllergic: hasAllergy(/\b(nsaid|aspirin|giam dau)\b/),
      hasStomachUlcer: hasCondition(/\b(da day|loet|tieu hoa|stomach)\b/),
      hasHypertension: hasCondition(/\b(huyet ap|hypertension|tim mach)\b/),
      hasAsthma: hasCondition(/\b(hen|asthma|phe quan)\b/),
      hasLiverFailure: hasCondition(/\b(suy gan|xo gan|viem gan|liver|men gan cao)\b/),
      isPregnant: hasCondition(/\b(mang thai|co thai|mang bau|cho con bu|pregnant)\b/),
    };
  }

  /** Lọc bỏ thuốc thay thế nếu chính nó cũng xung đột với dị ứng hoặc bệnh nền của bệnh nhân. */
  private filterSafeAlternatives(alternatives: SafeAlternative[], flags: PatientFlags): SafeAlternative[] {
    return alternatives.filter((alt) => {
      const nameNorm = this.normalize(alt.name);
      const ingNorm = this.normalize(alt.activeIngredient);
      if (flags.allergicMeds.some((m) => nameNorm.includes(m))) return false;
      if (flags.allergicIngredients.some((i) => ingNorm.includes(i) || nameNorm.includes(i))) return false;
      if (flags.isPenicillinAllergic && /\b(amoxicillin|ampicillin|penicillin)\b/.test(ingNorm)) return false;
      if (flags.isSulfaAllergic && /\b(sulfamethoxazole|sulfa)\b/.test(ingNorm)) return false;
      if (flags.hasLiverFailure && /\bparacetamol\b/.test(ingNorm)) return false;
      if (flags.isPregnant && /\b(ciprofloxacin|levofloxacin|doxycycline|tetracycline)\b/.test(ingNorm)) return false;
      return true;
    });
  }

  /** Kiểm tra toàn bộ xung đột dị ứng & bệnh nền cho 1 sản phẩm trong giỏ hàng. */
  private checkItemConflicts(item: AllergyCheckCartItem, flags: PatientFlags): AllergyConflict[] {
    const conflicts: AllergyConflict[] = [];
    const medNameNorm = this.normalize(item.name);
    const ingredientNorm = this.normalize(item.activeIngredient);
    const itemContraNorm = this.normalize(item.contraindications);

    const pushConflict = (conflict: AllergyConflict) => {
      conflicts.push({
        ...conflict,
        safeAlternatives: this.filterSafeAlternatives(conflict.safeAlternatives, flags),
      });
    };

    // 1. Dị ứng trực tiếp theo tên thuốc
    for (const allergicMed of flags.allergicMeds) {
      if (medNameNorm.includes(allergicMed) || allergicMed.includes(medNameNorm)) {
        pushConflict({
          medicineName: item.name,
          activeIngredient: item.activeIngredient || 'N/A',
          conflictType: 'ALLERGY_MEDICINE',
          severity: 'CRITICAL',
          reason: `Trùng với thuốc từng bị dị ứng: "${item.name}"`,
          clinicalExplanation:
            'Bệnh nhân có tiền sử dị ứng trực tiếp với thuốc này. Tái sử dụng có thể gây phản ứng quá mẫn nghiêm trọng hoặc sốc phản vệ.',
          suggestedAction: 'CHỐNG CHỈ ĐỊNH TUYỆT ĐỐI. Dược sĩ cần ngừng bán và đổi sang nhóm an toàn.',
          safeAlternatives: [],
        });
      }
    }

    // 2. Dị ứng trực tiếp theo hoạt chất
    for (const allergicIng of flags.allergicIngredients) {
      if (ingredientNorm.includes(allergicIng) || medNameNorm.includes(allergicIng)) {
        pushConflict({
          medicineName: item.name,
          activeIngredient: item.activeIngredient || allergicIng,
          conflictType: 'ALLERGY_INGREDIENT',
          severity: 'CRITICAL',
          reason: `Thuốc chứa hoạt chất dị ứng: "${allergicIng}"`,
          clinicalExplanation: `Sản phẩm "${item.name}" chứa hoạt chất "${item.activeIngredient || allergicIng}" trùng với tiền sử dị ứng đã khai báo.`,
          suggestedAction: 'CHỐNG CHỈ ĐỊNH: Tuyệt đối không phân phối sản phẩm chứa hoạt chất này.',
          safeAlternatives: [],
        });
      }
    }

    // 3. Dị ứng chéo theo nhóm dược lý
    const isPenicillinClass =
      /\b(amoxicillin|ampicillin|penicillin|oxacillin)\b/.test(ingredientNorm) ||
      /\b(augmentin|klamentin|amox)\b/.test(medNameNorm);
    if (flags.isPenicillinAllergic && isPenicillinClass) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'Amoxicillin / Beta-lactam',
        conflictType: 'CROSS_REACTIVITY',
        severity: 'CRITICAL',
        reason: 'Phản ứng dị ứng chéo với nhóm Penicillin / Beta-lactam',
        clinicalExplanation: `Thuốc "${item.name}" thuộc nhóm Beta-lactam, có nguy cơ cao gây dị ứng chéo ở bệnh nhân dị ứng Penicillin.`,
        suggestedAction: 'Thay thế bằng kháng sinh nhóm Macrolid hoặc nhóm khác theo chỉ định bác sĩ/dược sĩ.',
        safeAlternatives: [
          {
            name: 'Azithromycin 500mg',
            activeIngredient: 'Azithromycin',
            indication: 'Nhiễm khuẩn đường hô hấp, tai mũi họng',
            reason: 'Kháng sinh nhóm Macrolid an toàn hơn cho bệnh nhân dị ứng Penicillin.',
          },
          {
            name: 'Clarithromycin 500mg',
            activeIngredient: 'Clarithromycin',
            indication: 'Nhiễm trùng hô hấp, da và mô mềm',
            reason: 'Không thuộc nhóm Beta-lactam.',
          },
        ],
      });
    }

    const isSulfaClass =
      ingredientNorm.includes('sulfamethoxazole') || /\b(bactrim|cotrimoxazol)\b/.test(medNameNorm);
    if (flags.isSulfaAllergic && isSulfaClass) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'Sulfamethoxazole',
        conflictType: 'CROSS_REACTIVITY',
        severity: 'CRITICAL',
        reason: 'Dị ứng chéo với phân nhóm Sulfonamid',
        clinicalExplanation: `Bệnh nhân dị ứng Sulfa có nguy cơ phản ứng da nặng khi dùng "${item.name}".`,
        suggestedAction: 'Dừng sử dụng Sulfonamid, đổi sang nhóm kháng sinh khác.',
        safeAlternatives: [
          {
            name: 'Ciprofloxacin 500mg',
            activeIngredient: 'Ciprofloxacin',
            indication: 'Nhiễm khuẩn đường tiết niệu, tiêu hóa',
            reason: 'Nhóm Fluoroquinolone không chứa nhân Sulfa.',
          },
        ],
      });
    }

    const isNsaidClass =
      /\b(ibuprofen|diclofenac|meloxicam|celecoxib|aspirin|naproxen)\b/.test(ingredientNorm) ||
      /\b(panadol extra|alaxan)\b/.test(medNameNorm);
    if (flags.isNsaidAllergic && isNsaidClass) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'NSAID',
        conflictType: 'CROSS_REACTIVITY',
        severity: 'HIGH',
        reason: 'Phản ứng dị ứng chéo với thuốc kháng viêm không steroid (NSAID)',
        clinicalExplanation: `Thuốc "${item.name}" có thể gây mề đay, phù mạch hoặc co thắt phế quản ở bệnh nhân dị ứng NSAID/Aspirin.`,
        suggestedAction: 'Tham khảo Paracetamol đơn chất liều phù hợp để giảm đau, hạ sốt.',
        safeAlternatives: [
          {
            name: 'Paracetamol 500mg',
            activeIngredient: 'Paracetamol',
            indication: 'Giảm đau, hạ sốt',
            reason: 'Không gây phản ứng chéo với nhóm NSAID.',
          },
        ],
      });
    }

    // 4. Chống chỉ định với bệnh lý nền
    if (flags.hasStomachUlcer && isNsaidClass) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'NSAID',
        conflictType: 'CONTRAINDICATION_CHRONIC',
        severity: 'HIGH',
        reason: 'Chống chỉ định với tiền sử Viêm loét dạ dày - tá tràng',
        clinicalExplanation: `Thuốc kháng viêm "${item.name}" gây kích ứng niêm mạc dạ dày, nguy cơ tái phát loét hoặc xuất huyết tiêu hóa.`,
        suggestedAction: 'Ưu tiên Paracetamol hoặc tham vấn bác sĩ về thuốc bảo vệ dạ dày (PPI).',
        safeAlternatives: [
          {
            name: 'Paracetamol 500mg',
            activeIngredient: 'Paracetamol',
            indication: 'Hạ sốt, giảm đau nhẹ đến vừa',
            reason: 'Ít kích ứng niêm mạc đường tiêu hóa.',
          },
        ],
      });
    }

    const isDecongestant =
      /\b(pseudoephedrine|phenylephrine|ephedrine)\b/.test(ingredientNorm) ||
      /\b(decolgen|tiffy)\b/.test(medNameNorm);
    if (flags.hasHypertension && isDecongestant) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'Pseudoephedrine / Phenylephrine',
        conflictType: 'CONTRAINDICATION_CHRONIC',
        severity: 'HIGH',
        reason: 'Chống chỉ định thuốc co mạch với bệnh nhân Tăng huyết áp',
        clinicalExplanation: `Thuốc "${item.name}" chứa hoạt chất gây co mạch, có thể làm tăng huyết áp kịch phát.`,
        suggestedAction: 'Đổi sang xịt mũi nước biển sâu hoặc kháng Histamin H1 thế hệ 2.',
        safeAlternatives: [
          {
            name: 'Xịt mũi nước biển sâu',
            activeIngredient: 'Nước biển tự nhiên',
            indication: 'Vệ sinh mũi, giảm nghẹt mũi',
            reason: 'Tác dụng tại chỗ, không gây tăng huyết áp.',
          },
          {
            name: 'Loratadine 10mg',
            activeIngredient: 'Loratadine',
            indication: 'Viêm mũi dị ứng',
            reason: 'Kháng histamin thế hệ 2 không gây co mạch.',
          },
        ],
      });
    }

    if (flags.hasAsthma && (isNsaidClass || ingredientNorm.includes('aspirin'))) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'NSAID / Aspirin',
        conflictType: 'CONTRAINDICATION_CHRONIC',
        severity: 'CRITICAL',
        reason: 'Nguy cơ khởi phát cơn hen nhạy cảm với Aspirin / NSAID',
        clinicalExplanation: `Bệnh nhân hen suyễn có nguy cơ co thắt phế quản nặng khi dùng "${item.name}".`,
        suggestedAction: 'Dừng ngay NSAID và tham vấn dược sĩ/bác sĩ chuyên khoa.',
        safeAlternatives: [
          {
            name: 'Paracetamol 500mg',
            activeIngredient: 'Paracetamol',
            indication: 'Giảm đau, hạ sốt',
            reason: 'Không kích thích phản ứng leukotriene ở phế quản.',
          },
        ],
      });
    }

    const hasParacetamol =
      ingredientNorm.includes('paracetamol') ||
      medNameNorm.includes('panadol extra') ||
      medNameNorm.includes('efferalgan codein');
    if (flags.hasLiverFailure && hasParacetamol) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'Paracetamol',
        conflictType: 'CONTRAINDICATION_CHRONIC',
        severity: 'CRITICAL',
        reason: 'Cảnh báo độc tính gan ở bệnh nhân có tiền sử suy/bệnh gan',
        clinicalExplanation:
          'Paracetamol chuyển hóa qua gan; bệnh nhân suy gan cần thận trọng tuyệt đối và kiểm tra liều với bác sĩ/dược sĩ.',
        suggestedAction: 'Giới hạn liều hoặc chọn biện pháp hỗ trợ ngoài da không chuyển hóa qua gan.',
        safeAlternatives: [
          {
            name: 'Miếng dán hạ sốt / Hạ nhiệt vật lý',
            activeIngredient: 'Hydrogel làm mát',
            indication: 'Hạ sốt hỗ trợ',
            reason: 'Tác dụng ngoài da, không qua chuyển hóa tại gan.',
          },
        ],
      });
    }

    const isTeratogenic =
      /\b(ciprofloxacin|levofloxacin|doxycycline|tetracycline|isotretinoin|warfarin)\b/.test(ingredientNorm) ||
      /\b(phu nu co thai|mang thai)\b/.test(itemContraNorm);
    if (flags.isPregnant && isTeratogenic) {
      pushConflict({
        medicineName: item.name,
        activeIngredient: item.activeIngredient || 'Nhóm chống chỉ định thai kỳ',
        conflictType: 'CONTRAINDICATION_CHRONIC',
        severity: 'CRITICAL',
        reason: 'CHỐNG CHỈ ĐỊNH TUYỆT ĐỐI CHO PHỤ NỮ MANG THAI',
        clinicalExplanation: `Thuốc "${item.name}" có nguy cơ ảnh hưởng xấu đến sự phát triển của thai nhi.`,
        suggestedAction: 'Dược sĩ không tự ý cấp phát. Cần bác sĩ chỉ định thuốc thay thế an toàn thai kỳ.',
        safeAlternatives: [
          {
            name: 'Amoxicillin 500mg',
            activeIngredient: 'Amoxicillin',
            indication: 'Nhiễm khuẩn hô hấp, tai mũi họng',
            reason: 'Thường được xếp loại an toàn thai kỳ (tự động loại trừ nếu bệnh nhân dị ứng Penicillin).',
          },
        ],
      });
    }

    return conflicts;
  }

  /** Điểm vào chính: kiểm tra dị ứng & chống chỉ định cho toàn bộ giỏ hàng. */
  checkCart(body: { customerProfile?: PatientAllergyProfile; cartItems?: AllergyCheckCartItem[] }) {
    const profile = body?.customerProfile || {};
    const cartItems = body?.cartItems || [];

    if (cartItems.length === 0) {
      return {
        hasConflict: false,
        severity: 'SAFE',
        conflicts: [],
        safeAlternatives: [],
        message: 'Giỏ hàng rỗng, không có nguy cơ dị ứng.',
      };
    }

    const flags = this.buildPatientFlags(profile);
    if (
      flags.allergies.length === 0 &&
      flags.allergicMeds.length === 0 &&
      flags.allergicIngredients.length === 0 &&
      flags.chronicConditions.length === 0
    ) {
      return {
        hasConflict: false,
        severity: 'SAFE',
        conflicts: [],
        safeAlternatives: [],
        message: 'Hồ sơ bệnh nhân không ghi nhận tiền sử dị ứng hay bệnh lý nền xung đột.',
      };
    }

    const conflicts = cartItems.flatMap((item) => this.checkItemConflicts(item, flags));
    const hasConflict = conflicts.length > 0;
    const isCritical = conflicts.some((c) => c.severity === 'CRITICAL');
    const isHigh = conflicts.some((c) => c.severity === 'HIGH');
    const severity = isCritical ? 'CRITICAL' : isHigh ? 'HIGH' : hasConflict ? 'MODERATE' : 'SAFE';

    const safeAlternatives: SafeAlternative[] = [];
    for (const conflict of conflicts) {
      for (const alt of conflict.safeAlternatives) {
        if (!safeAlternatives.some((ex) => ex.name === alt.name)) {
          safeAlternatives.push(alt);
        }
      }
    }

    return {
      hasConflict,
      severity,
      conflicts,
      safeAlternatives,
      disclaimer: 'Kết quả chỉ hỗ trợ cảnh báo lâm sàng; quyết định cấp phát cần dược sĩ chuyên môn kiểm duyệt.',
      message: hasConflict
        ? `Phát hiện ${conflicts.length} xung đột dị ứng và chống chỉ định y khoa nghiêm trọng với giỏ hàng!`
        : 'Kiểm tra lâm sàng hoàn tất: Giỏ hàng an toàn với tiền sử dị ứng và bệnh lý của bệnh nhân.',
    };
  }
}
