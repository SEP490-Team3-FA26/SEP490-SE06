import {
  isRxMedicine,
  extractSourceFields,
  extractStrengthTokens,
  extractDosageNumbers,
  extractAgeTokens,
  buildTranslationPrompt,
  validateTranslation,
  buildBatches,
  runBatchTranslation,
  parseCliArgs,
} from '../../../scripts/translate-medicines-batch';
import { planTranslationImport } from '../../../scripts/import-medicine-translations';

describe('translate-medicines-batch (batch planner & strict validator)', () => {
  const sampleOtc = {
    _id: '6a21fb415c7da3137a16c8a6',
    sku: 'MED-OTC-1',
    name: 'Viên nén Telfast BD 60mg (3 vỉ x 10 viên)',
    category: 'Thuốc dị ứng',
    prescription_status: 0,
    drug_classification: 'COMMON_SUPPLEMENT',
    active_ingredient: 'Fexofenadin hydroclorid 60 mg',
    cong_dung: 'Điều trị viêm mũi dị ứng cho người lớn và trẻ em từ 12 tuổi trở lên.',
    cach_dung: 'Uống 1 viên/lần, ngày 2 lần.',
    tac_dung_phu: 'Buồn ngủ, đau đầu.',
    thong_tin_chi_tiet: {
      'Thuốc cần kê toa': 'Không',
      'Trường hợp không dùng': 'Quá mẫn với hoạt chất.',
    },
  };

  const sampleOtcEnValid = {
    name: 'Telfast BD 60mg Tablets (3 blisters x 10 tablets)',
    active_ingredient: 'Fexofenadine hydrochloride 60 mg',
    cong_dung: 'Relief of allergic rhinitis in adults and children aged 12 years and older.',
    cach_dung: 'Take 1 tablet per dose, 2 times daily.',
    chong_chi_dinh: 'Hypersensitivity to the active ingredient.',
    tac_dung_phu: 'Drowsiness, headache.',
    canh_bao: '',
  };

  const sampleRxMislabeled = {
    _id: '6a21af453f850e1d8be5e9db',
    sku: 'MED-RX-1',
    name: 'Bột pha hỗn dịch Azismile 200mg/5ml (15ml)',
    category: 'Siro kháng sinh',
    prescription_status: 0, // Gắn nhầm 0 trong DB nhưng là kháng sinh kê đơn
    drug_classification: 'PRESCRIPTION_ANTIBIOTIC',
    active_ingredient: 'Azithromycin 200mg',
    cong_dung: 'Điều trị nhiễm khuẩn hô hấp.',
    cach_dung: 'Uống 1 lần/ngày trong 3 ngày.',
    tac_dung_phu: 'Tiêu chảy.',
    thong_tin_chi_tiet: { 'Thuốc cần kê toa': 'Có' },
  };

  describe('[Normal Values]', () => {
    it('chấp nhận bản dịch OTC khớp đầy đủ hàm lượng, số liều, độ tuổi và không còn chữ Việt', () => {
      const extracted = extractSourceFields(sampleOtc);
      expect(extracted.isRxStrict).toBe(false);
      expect(extracted.source.chong_chi_dinh).toBe('Quá mẫn với hoạt chất.');

      const result = validateTranslation(extracted, sampleOtcEnValid);
      expect(result.ok).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(result.sanitized.canh_bao).toBe('');
    });

    it('chỉ giữ name và active_ingredient cho thuốc kê đơn (kể cả khi bị gắn nhầm prescription_status = 0)', () => {
      expect(isRxMedicine(sampleRxMislabeled)).toBe(true);
      const extracted = extractSourceFields(sampleRxMislabeled);
      expect(extracted.allowedFields).toEqual(['name', 'active_ingredient']);
      expect(extracted.source.cong_dung).toBe('');

      const result = validateTranslation(extracted, {
        name: 'Azismile 200mg/5ml Oral Suspension Powder (15ml)',
        active_ingredient: 'Azithromycin 200mg',
        cong_dung: 'Should be stripped for Rx drugs.',
      });
      expect(result.ok).toBe(true);
      expect(result.sanitized.cong_dung).toBe('');
      expect(result.warnings.some((w: { code: string }) => w.code === 'RX_EXTRA_FIELD_STRIPPED')).toBe(true);
    });

    it('xuất kết quả tương thích trực tiếp với import-medicine-translations.js (--demo)', async () => {
      const run = await runBatchTranslation([sampleOtc], {
        callApi: true,
        batchSize: 50,
        translator: async () => sampleOtcEnValid,
      });
      expect(run.accepted).toHaveLength(1);
      expect(run.rejected).toHaveLength(0);

      const importPlan = planTranslationImport({ items: run.accepted }, { demo: true });
      expect(importPlan.approvedCount).toBe(1);
      expect(importPlan.toUpdate[0].updateDoc.$set.translation_en.reviewedBy).toBe('DEMO-UNREVIEWED');
    });
  });

  describe('[Boundary Values]', () => {
    it('chia đúng lô 50 thuốc và bỏ qua thuốc đã có translation_en trong DB hoặc skipIds', () => {
      const docs = Array.from({ length: 105 }, (_, i) => ({
        ...sampleOtc,
        _id: String(i + 1).padStart(24, '0'),
        sku: `MED-${i + 1}`,
        translation_en: i < 2 ? { status: 'DRAFT', name: 'Already done' } : undefined,
      }));
      const skipIds = new Set([String(3).padStart(24, '0'), String(4).padStart(24, '0')]);
      const built = buildBatches(docs, { batchSize: 50, skipIds });

      expect(built.skipped.alreadyInDb).toBe(2);
      expect(built.skipped.alreadyInFile).toBe(2);
      expect(built.eligibleCount).toBe(101);
      expect(built.batches.map((b: unknown[]) => b.length)).toEqual([50, 50, 1]);
    });

    it('chuẩn hóa đúng dấu phẩy thập phân VN, đơn vị UI/IU, µg/mcg và quy đổi once/twice/thrice/half khi tự kiểm', () => {
      expect(extractStrengthTokens('Vitamin D3 1000 UI, Biotin 0,15 mg, Acid folic 400 µg')).toEqual([
        '0.15mg',
        '1000iu',
        '400mcg',
      ]);
      expect(extractDosageNumbers('Uống 1 - 2 viên/lần, ngày 3 lần')).toEqual(['1', '2', '3']);
      expect(extractDosageNumbers('Take half a tablet twice daily or once before sleep, thrice max')).toEqual([
        '1',
        '1/2',
        '2',
        '3',
      ]);
      expect(extractAgeTokens('Trẻ từ 6 - 9 tuổi và trẻ 6 tháng tuổi')).toEqual(['6m', '6y', '9y']);
    });

    it('không sửa bản dịch gốc khi quy đổi once/twice/half lúc tự kiểm và không báo giả với "tác dụng không mong muốn"', () => {
      const adrOtc = {
        ...sampleOtc,
        cach_dung: 'Uống 1/2 viên/lần, ngày 2 lần.',
        tac_dung_phu: 'Khi dùng thuốc có thể gặp tác dụng không mong muốn (ADR) như buồn ngủ.',
      };
      const originalEn = {
        ...sampleOtcEnValid,
        cach_dung: 'Take half a tablet twice daily.',
        tac_dung_phu: 'Undesirable effects (ADR) such as drowsiness may occur.',
      };
      const res = validateTranslation(extractSourceFields(adrOtc), originalEn);
      expect(res.ok).toBe(true);
      expect(res.needsReview).toBe(false);
      // Tuyệt đối giữ nguyên văn bản dịch gốc, không bị đổi half/twice thành số
      expect(res.sanitized.cach_dung).toBe('Take half a tablet twice daily.');
    });

    it('prompt yêu cầu tên phụ tự nhiên (không bắt đầu bằng Medicine) và thuật ngữ body aches / skin darkening', () => {
      const prompt = buildTranslationPrompt(extractSourceFields(sampleOtc));
      expect(prompt.systemPrompt).toContain('NEVER start `name` with "Medicine"');
      expect(prompt.systemPrompt).toContain('body aches');
      expect(prompt.systemPrompt).toContain('skin darkening');
    });

    it('retry tự động khi gặp lỗi mạng tạm thời và hỗ trợ concurrency giữ đúng thứ tự kết quả', async () => {
      const docs = [
        { ...sampleOtc, _id: '000000000000000000000001', sku: 'SKU-1' },
        { ...sampleOtc, _id: '000000000000000000000002', sku: 'SKU-2' },
        { ...sampleOtc, _id: '000000000000000000000003', sku: 'SKU-3' },
      ];
      let attemptsSku2 = 0;
      const progressEvents: string[] = [];
      const res = await runBatchTranslation(docs, {
        callApi: true,
        concurrency: 2,
        maxRetries: 2,
        retryDelayMs: 0,
        translator: async (_prompt: unknown, _extracted: unknown, doc: { sku: string }) => {
          if (doc.sku === 'SKU-2' && attemptsSku2 === 0) {
            attemptsSku2 += 1;
            throw new Error('terminated');
          }
          return sampleOtcEnValid;
        },
        onProgress: (ev: { sku: string; statusLabel: string }) => {
          progressEvents.push(`${ev.sku}:${ev.statusLabel}`);
        },
      });
      expect(attemptsSku2).toBe(1);
      expect(res.accepted.map((i: { sku: string }) => i.sku)).toEqual(['SKU-1', 'SKU-2', 'SKU-3']);
      expect(res.rejected).toHaveLength(0);
      expect(progressEvents).toHaveLength(3);
      expect(parseCliArgs(['--concurrency', '4']).concurrency).toBe(4);
    });

    it('mặc định dry-run không gọi API dịch khi callApi = false', async () => {
      const translator = jest.fn();
      const run = await runBatchTranslation([sampleOtc], {
        callApi: false,
        translator,
      });
      expect(run.mode).toBe('DRY_RUN');
      expect(translator).not.toHaveBeenCalled();
      expect(run.batchCount).toBe(1);
    });
  });

  describe('[Abnormal Values]', () => {
    it('loại bản dịch còn chứa chữ tiếng Việt có dấu', () => {
      const extracted = extractSourceFields(sampleOtc);
      const res = validateTranslation(extracted, {
        ...sampleOtcEnValid,
        tac_dung_phu: 'Buồn ngủ, headache.',
      });
      expect(res.ok).toBe(false);
      expect(res.errors.some((e: { code: string }) => e.code === 'VIETNAMESE_TEXT_REMAINING')).toBe(true);
    });

    it('loại bản dịch lệch hàm lượng, thiếu số liều hoặc thiếu mốc độ tuổi', () => {
      const extracted = extractSourceFields(sampleOtc);
      const res = validateTranslation(extracted, {
        ...sampleOtcEnValid,
        active_ingredient: 'Fexofenadine hydrochloride 180 mg', // Lệch 60mg -> 180mg
        cach_dung: 'Take 1 tablet daily.', // Thiếu số lần 2
        cong_dung: 'Relief of allergic rhinitis in adults.', // Thiếu mốc 12 tuổi
      });
      expect(res.ok).toBe(false);
      const codes = res.errors.map((e: { code: string }) => e.code);
      expect(codes).toContain('STRENGTH_MISMATCH');
      expect(codes).toContain('DOSAGE_NUMBER_MISMATCH');
      expect(codes).toContain('AGE_MISMATCH');
    });

    it('loại bản dịch ngắn bất thường (nghi tóm tắt hoặc cắt cụt)', () => {
      const longSource = {
        ...sampleOtc,
        cong_dung:
          'Điều trị triệu chứng viêm mũi dị ứng theo mùa ở người lớn và trẻ em từ 12 tuổi trở lên, bao gồm hắt hơi, chảy nước mũi, ngứa mũi, ngứa vòm họng và ngứa mắt do dị ứng gây ra.',
      };
      const extracted = extractSourceFields(longSource);
      const res = validateTranslation(extracted, {
        ...sampleOtcEnValid,
        cong_dung: 'Allergy relief in 12 years old.',
      });
      expect(res.ok).toBe(false);
      expect(res.errors.some((e: { code: string }) => e.code === 'TOO_SHORT_TRANSLATION')).toBe(true);
    });

    it('đánh dấu cảnh báo (không loại) khi câu phủ định "không", "chống chỉ định", "không quá" nghi mất nghĩa', async () => {
      const negSource = {
        ...sampleOtc,
        cach_dung: 'Uống 1 viên/lần, ngày 2 lần, không quá 2 viên mỗi ngày và không dùng cùng nước cam.',
        thong_tin_chi_tiet: {
          'Thuốc cần kê toa': 'Không',
          'Trường hợp không dùng': 'Chống chỉ định cho người quá mẫn với thành phần thuốc.',
        },
      };
      const res = await runBatchTranslation([negSource], {
        callApi: true,
        translator: async () => ({
          ...sampleOtcEnValid,
          cach_dung: 'Take 1 tablet per dose, 2 times daily (2 tablets per day) with water.',
          chong_chi_dinh: 'People with hypersensitivity to the active ingredient.',
        }),
      });
      expect(res.accepted).toHaveLength(1);
      expect(res.rejected).toHaveLength(0);
      expect(res.accepted[0].needsReview).toBe(true);
      expect(res.accepted[0].reviewFlags.length).toBeGreaterThanOrEqual(2);
      expect(res.accepted[0].notes).toContain('không quá');
      expect(res.accepted[0].notes).toContain('chống chỉ định');
    });

    it('loại bản dịch bị rỗng khi dữ liệu gốc có nội dung và fail-closed Rx khi object bất thường', async () => {
      expect(isRxMedicine(null)).toBe(true);
      const run = await runBatchTranslation([sampleOtc], {
        callApi: true,
        translator: async () => ({ ...sampleOtcEnValid, cong_dung: '   ' }),
      });
      expect(run.accepted).toHaveLength(0);
      expect(run.rejected).toHaveLength(1);
      expect(run.rejected[0].errors[0].code).toBe('EMPTY_TRANSLATION_FIELD');
    });
  });
});
