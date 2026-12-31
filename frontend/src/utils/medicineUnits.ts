export interface MedicineUnitOption {
  unitName: string;
  exchangeValue?: number;
  price?: number;
  isBaseUnit?: boolean;
  barcode?: string;
}

const PACKAGE_ONLY_UNITS = new Set([
  'tuýp',
  'tuyp',
  'tube',
  'chai',
  'lọ',
  'lo',
  'bình',
  'binh',
  'ống',
  'ong',
]);

const normalize = (value: unknown) => String(value || '').trim().toLowerCase();

export const isPackageOnlyUnit = (unitName: unknown): boolean =>
  PACKAGE_ONLY_UNITS.has(normalize(unitName));

export const getUnitFactor = (unit?: MedicineUnitOption | null): number => {
  const factor = Number(unit?.exchangeValue);
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
};

export const buildUnitOptions = (medicine: any): MedicineUnitOption[] => {
  const source = Array.isArray(medicine?.units) && medicine.units.length > 0
    ? medicine.units
    : Array.isArray(medicine?.unitOptions) && medicine.unitOptions.length > 0
      ? medicine.unitOptions
      : [{
          unitName: medicine?.unit || 'Hộp',
          exchangeValue: 1,
          price: Number(medicine?.price) || 0,
          isBaseUnit: true,
        }];

  const unique = new Map<string, MedicineUnitOption>();
  source.forEach((raw: any) => {
    const unitName = String(raw?.unitName || raw?.name || '').trim();
    if (!unitName) return;
    const key = normalize(unitName);
    if (!unique.has(key)) {
      unique.set(key, {
        ...raw,
        unitName,
        exchangeValue: getUnitFactor(raw),
        price: Number.isFinite(Number(raw?.price)) ? Number(raw.price) : undefined,
      });
    }
  });

  return Array.from(unique.values());
};

/** The base unit is the smallest physical unit, not the array position or isBaseUnit flag. */
export const getBaseUnitOption = (medicineOrUnits: any): MedicineUnitOption => {
  const units = Array.isArray(medicineOrUnits)
    ? medicineOrUnits
    : buildUnitOptions(medicineOrUnits);
  return [...units].sort((a, b) => getUnitFactor(a) - getUnitFactor(b))[0] || {
    unitName: 'đơn vị',
    exchangeValue: 1,
  };
};

/** Lấy đơn vị đóng gói lớn nhất (VD: Hộp) để hiển thị số hộp nguyên tách biệt khỏi đơn vị bán đang chọn. */
export const getLargestUnitOption = (medicineOrUnits: any): MedicineUnitOption => {
  const units = Array.isArray(medicineOrUnits)
    ? medicineOrUnits
    : buildUnitOptions(medicineOrUnits);
  return [...units].sort((a, b) => getUnitFactor(b) - getUnitFactor(a))[0] || {
    unitName: 'Hộp',
    exchangeValue: 1,
  };
};

/**
 * Đổi đơn vị bán trong giỏ hàng:
 * - Giữ nguyên số lượng đang chọn (KHÔNG tự nhảy lại theo liều mặc định 2 viên/ngày x 7 ngày).
 * - Giữ nguyên packageUnit / unit gốc của thuốc để nhãn tồn kho không bị đổi chữ sai lệch.
 */
export const applyUnitChangeToCartItem = (item: any, unitName: string) => {
  const unitOptions =
    Array.isArray(item?.unitOptions) && item.unitOptions.length > 0
      ? item.unitOptions
      : buildUnitOptions(item);
  const opt =
    unitOptions.find((u: any) => u.unitName === unitName) || {
      unitName,
      exchangeValue: 1,
      price: item?.price,
    };
  const baseUnitOpt = getBaseUnitOption(unitOptions);
  const largestUnitOpt = getLargestUnitOption(unitOptions);
  const resolvedBaseUnit = item?.baseUnit || resolveBaseUnitLabel(item, baseUnitOpt);
  const preservedPackageUnit =
    item?.packageUnit || largestUnitOpt.unitName || item?.unit || 'Hộp';
  const preservedQty = Math.max(1, Number(item?.quantity) || 1);

  return {
    ...item,
    selectedUnit: opt.unitName,
    packageUnit: preservedPackageUnit,
    // Giữ nguyên unit gốc (đơn vị đóng gói lớn nhất) để badge tồn kho không trộn với selectedUnit
    unit: preservedPackageUnit,
    exchangeValue: getUnitFactor(opt),
    price: getUnitPrice(item, opt),
    baseUnit: resolvedBaseUnit,
    quantity: preservedQty,
    dosageInstructions: buildRetailDosageInstruction({
      unitName: opt.unitName,
      dosageForm: item?.dosage_form,
      medicineName: item?.name,
      dosePerTime: item?.dosePerTime || 1,
      timesPerDay: item?.timesPerDay || 2,
      durationDays: item?.durationDays || 7,
      baseUnitName: resolvedBaseUnit,
    }),
  };
};

export const getDefaultUnitOption = (medicine: any): MedicineUnitOption => {
  const units = buildUnitOptions(medicine);
  const preferred = normalize(medicine?.unit);
  return units.find(unit => normalize(unit.unitName) === preferred)
    || units.find(unit => isPackageOnlyUnit(unit.unitName))
    || getBaseUnitOption(units);
};

/** Resolve the price for the selected selling unit. */
export const getUnitPrice = (medicine: any, selectedUnit?: MedicineUnitOption | null): number => {
  const units = buildUnitOptions(medicine);
  const unit = selectedUnit || getDefaultUnitOption(medicine);
  const explicitPrice = Number(unit?.price);
  if (Number.isFinite(explicitPrice) && explicitPrice > 0) return Math.round(explicitPrice);

  const preferredName = normalize(medicine?.unit);
  const referenceUnit = units.find(item => normalize(item.unitName) === preferredName)
    || units.find(item => item.isBaseUnit)
    || [...units].sort((a, b) => getUnitFactor(b) - getUnitFactor(a))[0];
  const referenceFactor = getUnitFactor(referenceUnit);
  const referencePrice = Number(medicine?.price) || 0;
  return Math.round(referencePrice * getUnitFactor(unit) / referenceFactor);
};

export const calculateRetailQuantity = ({
  unit,
  dailyDose,
  durationDays,
  currentQuantity = 1,
}: {
  unit: MedicineUnitOption;
  dailyDose: number;
  durationDays: number;
  currentQuantity?: number;
}): number => {
  // A tube/bottle is sold as an intact package. Dosage frequency must not
  // turn a 7-day topical course into seven tubes.
  if (isPackageOnlyUnit(unit?.unitName)) return Math.max(1, Number(currentQuantity) || 1);
  const totalBaseUnits = Math.max(1, Math.ceil((Number(dailyDose) || 1) * (Number(durationDays) || 1)));
  return Math.max(1, Math.ceil(totalBaseUnits / getUnitFactor(unit)));
};

export const buildRetailDosageInstruction = ({
  unitName,
  dosageForm,
  medicineName,
  dosePerTime = 1,
  timesPerDay = 2,
  durationDays = 7,
  baseUnitName = 'viên',
}: {
  unitName?: string;
  dosageForm?: string;
  medicineName?: string;
  dosePerTime?: number;
  timesPerDay?: number;
  durationDays?: number;
  baseUnitName?: string;
}): string => {
  const unit = normalize(unitName);
  const form = normalize(dosageForm);
  const medName = normalize(medicineName);
  const days = Number(durationDays) || 1;
  const times = Number(timesPerDay) || 2;

  if (/cao dán|miếng dán|patch/.test(`${form} ${medName} ${unit}`)) {
    return `Dán ngoài da vùng đau nhức, ${times} lần/ngày - Dùng trong ${days} ngày`;
  }
  if (unit === 'tuýp' || unit === 'tuyp' || unit === 'tube' || /kem|cream|gel|mỡ|mo|ointment|bôi/.test(form)) {
    return `Bôi một lượng vừa đủ, ${times} lần/ngày - Dùng trong ${days} ngày`;
  }
  if (unit === 'chai' || unit === 'lọ' || unit === 'lo' || unit === 'ống' || unit === 'ong') {
    return `Dùng theo hướng dẫn trên nhãn/đơn thuốc - Dự kiến trong ${days} ngày`;
  }
  return `Uống ${Number(dosePerTime) || 1} ${baseUnitName}/lần, ${times} lần/ngày sau ăn - Dùng trong ${days} ngày`;
};

// Suy luận tên đơn vị cơ sở nhỏ nhất khi danh mục chỉ cấu hình quy cách hộp lớn
export const resolveBaseUnitLabel = (
  medicine: any,
  baseUnit?: MedicineUnitOption | null,
): string => {
  const unit = baseUnit || getBaseUnitOption(medicine);
  const factor = getUnitFactor(unit);
  const rawName = String(unit?.unitName || '').trim();
  if (factor === 1 && rawName) {
    return rawName;
  }
  const matchInParens = rawName.match(/\(\s*\d+\s+([^\d)]+)\s*\)/i);
  if (matchInParens && matchInParens[1]) {
    return matchInParens[1].trim();
  }
  const medText = normalize(`${medicine?.dosage_form || ''} ${medicine?.name || ''}`);
  if (/cao dán|miếng dán|patch/.test(medText)) {
    return 'Miếng';
  }
  return 'đơn vị lẻ';
};
