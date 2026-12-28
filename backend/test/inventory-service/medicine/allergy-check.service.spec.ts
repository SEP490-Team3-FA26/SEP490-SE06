import { AllergyCheckService } from '../../../apps/inventory-service/src/medicine/allergy-check.service';

describe('AllergyCheckService (inventory-service)', () => {
  const service = new AllergyCheckService();

  it('[Normal Values] phát hiện dị ứng chéo Penicillin và loại bỏ Amoxicillin khỏi gợi ý thay thế khi mang thai + dị ứng Penicillin', () => {
    const res = service.checkCart({
      customerProfile: {
        allergies: ['Dị ứng Penicillin'],
        chronicConditions: ['Đang mang thai'],
      },
      cartItems: [
        { name: 'Augmentin 1g', activeIngredient: 'Amoxicillin' },
        { name: 'Ciprofloxacin 500mg', activeIngredient: 'Ciprofloxacin' },
      ],
    });

    expect(res.hasConflict).toBe(true);
    expect(res.severity).toBe('CRITICAL');
    // Không được gợi ý Amoxicillin cho bệnh nhân vừa mang thai vừa dị ứng Penicillin
    expect(res.safeAlternatives.some((a) => a.activeIngredient.toLowerCase().includes('amoxicillin'))).toBe(false);
    // Không được gợi ý Ciprofloxacin cho phụ nữ mang thai
    expect(res.safeAlternatives.some((a) => a.activeIngredient.toLowerCase().includes('ciprofloxacin'))).toBe(false);
  });

  it('[Boundary Values] giỏ hàng rỗng hoặc hồ sơ trống trả SAFE và không báo nhầm chuỗi gần giống', () => {
    expect(service.checkCart({ customerProfile: {}, cartItems: [] }).severity).toBe('SAFE');
    expect(service.checkCart({ customerProfile: {}, cartItems: [{ name: 'Vitamin C' }] }).severity).toBe('SAFE');

    // "trang thai binh thuong" không được match nhầm "mang thai"
    const res = service.checkCart({
      customerProfile: { chronicConditions: ['Trạng thái bình thường'] },
      cartItems: [{ name: 'Doxycycline 100mg', activeIngredient: 'Doxycycline' }],
    });
    expect(res.hasConflict).toBe(false);
  });

  it('[Abnormal Values] không gợi ý Paracetamol cho bệnh nhân vừa hen suyễn vừa suy gan', () => {
    const res = service.checkCart({
      customerProfile: { chronicConditions: ['Hen suyễn', 'Suy gan'] },
      cartItems: [{ name: 'Ibuprofen 400mg', activeIngredient: 'Ibuprofen' }],
    });

    expect(res.hasConflict).toBe(true);
    expect(res.severity).toBe('CRITICAL');
    expect(res.safeAlternatives.some((a) => a.activeIngredient.toLowerCase().includes('paracetamol'))).toBe(false);
  });
});
