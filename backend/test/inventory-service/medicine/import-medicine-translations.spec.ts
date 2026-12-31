/**
 * Kiểm thử script nạp bản dịch tiếng Anh đã duyệt (import-medicine-translations.js)
 * và kiểm tra cấu trúc file nháp medicine_translation_en_draft.json.
 * Tuân thủ Test-Coupled Mandate với đầy đủ 3 nhóm giá trị:
 * [Normal Values], [Boundary Values], [Abnormal Values].
 */
import * as fs from 'fs';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const importer = require('../../../scripts/import-medicine-translations.js');

const DRAFT_JSON_PATH = path.resolve(
  __dirname,
  '../../../scripts/data/medicine_translation_en_draft.json',
);

describe('import-medicine-translations script & draft JSON', () => {
  const approvedItem = {
    _id: '6a21fb415c7da3137a16c8a6',
    sku: 'MED-16C8A6',
    originalNameVi: 'Viên nén bao phim Telfast BD 60mg',
    translation_en: {
      name: 'Telfast BD 60mg Film-Coated Tablets',
      active_ingredient: 'Fexofenadine HCl 60 mg',
      cong_dung: 'Seasonal allergic rhinitis.',
      cach_dung: '1 tablet twice daily.',
      chong_chi_dinh: '',
      tac_dung_phu: 'Drowsiness, headache.',
      canh_bao: '',
      status: 'APPROVED',
      reviewedBy: 'pharmacist.qa',
      reviewedAt: '2026-12-29T05:00:00.000Z',
    },
  };

  // 1. [Normal Values]
  it('[Normal Values] mặc định dry-run và chỉ lập kế hoạch $set.translation_en cho mục APPROVED', async () => {
    const argsDefault = importer.parseCliArgs(['--file', 'sample.json']);
    expect(argsDefault.apply).toBe(false);

    const plan = importer.planTranslationImport({ items: [approvedItem] });
    expect(plan.total).toBe(1);
    expect(plan.approvedCount).toBe(1);
    expect(plan.skippedCount).toBe(0);

    const updateDoc = plan.toUpdate[0].updateDoc;
    // Đảm bảo chỉ cập nhật duy nhất nhánh translation_en, không đụng dữ liệu gốc
    expect(Object.keys(updateDoc)).toEqual(['$set']);
    expect(Object.keys(updateDoc.$set)).toEqual(['translation_en']);
    expect(updateDoc.$set.translation_en.status).toBe('APPROVED');
    expect(updateDoc.$set.translation_en.reviewedBy).toBe('pharmacist.qa');
    expect(updateDoc.$set.translation_en.chong_chi_dinh).toBeUndefined();
    expect(updateDoc.$set.translation_en.canh_bao).toBeUndefined();

    const mockCollection = { updateOne: jest.fn() };
    const drySummary = await importer.executeTranslationPlan(mockCollection, plan, {
      apply: false,
    });
    expect(drySummary.mode).toBe('DRY_RUN');
    expect(mockCollection.updateOne).not.toHaveBeenCalled();

    const applySummary = await importer.executeTranslationPlan(mockCollection, plan, {
      apply: true,
    });
    expect(applySummary.mode).toBe('APPLY');
    expect(mockCollection.updateOne).toHaveBeenCalledTimes(1);
  });

  // 2. [Boundary Values]
  it('[Boundary Values] file nháp medicine_translation_en_draft.json có đúng 10 thuốc OTC, gồm Telfast BD 60mg và đều DRAFT', () => {
    const raw = JSON.parse(fs.readFileSync(DRAFT_JSON_PATH, 'utf8'));
    expect(Array.isArray(raw.items)).toBe(true);
    expect(raw.items).toHaveLength(10);

    const hasTelfastBd60 = raw.items.some((item: any) =>
      /Telfast BD 60mg/i.test(item.originalNameVi),
    );
    expect(hasTelfastBd60).toBe(true);

    for (const item of raw.items) {
      expect(item._id).toMatch(/^[0-9a-fA-F]{24}$/);
      expect(item.prescription_status).toBe(0);
      expect(item.translation_en.status).toBe('DRAFT');
      expect(item.translation_en.reviewedBy).toBe('');
      expect(item.translation_en.reviewedAt).toBeNull();

      // Đảm bảo không lọt cụm nội bộ kỹ thuật hoặc câu "No data" trong nội dung translation_en
      const serializedTr = JSON.stringify(item.translation_en);
      expect(serializedTr).not.toMatch(/source record|source db|source reference|no data/i);
    }

    // Chạy dry-run trên chính file nháp phải bỏ qua toàn bộ 10 mục chưa duyệt
    const plan = importer.planTranslationImport(raw);
    expect(plan.approvedCount).toBe(0);
    expect(plan.skippedCount).toBe(10);
  });

  it('[Boundary Values] bỏ qua _id trùng lặp trong cùng một file JSON', () => {
    const plan = importer.planTranslationImport({ items: [approvedItem, approvedItem] });
    expect(plan.approvedCount).toBe(1);
    expect(plan.skippedCount).toBe(1);
    expect(plan.skipped[0].status).toBe('DUPLICATE');
  });

  // 3. [Abnormal Values]
  it('[Abnormal Values] chặn DRAFT, REJECTED, thiếu reviewedBy, ObjectId sai, ngày sai và payload rỗng', () => {
    const plan = importer.planTranslationImport({
      items: [
        { ...approvedItem, translation_en: { ...approvedItem.translation_en, status: 'DRAFT' } },
        { ...approvedItem, translation_en: { ...approvedItem.translation_en, status: 'REJECTED' } },
        { ...approvedItem, translation_en: { ...approvedItem.translation_en, reviewedBy: '   ' } },
        { ...approvedItem, _id: 'invalid-id' },
        {
          ...approvedItem,
          translation_en: { ...approvedItem.translation_en, reviewedAt: 'not-a-date' },
        },
        {
          ...approvedItem,
          translation_en: {
            status: 'APPROVED',
            reviewedBy: 'pharmacist.qa',
            name: '   ',
            cong_dung: '',
          },
        },
        null,
      ],
    });
    expect(plan.approvedCount).toBe(0);
    expect(plan.skippedCount).toBe(7);

    expect(() => importer.planTranslationImport({ wrong: true })).toThrow();
  });

  it('[Normal Values] cờ --demo nạp đủ 10 mục DRAFT với reviewedBy = DEMO-UNREVIEWED và chỉ ghi translation_en', () => {
    const argsDemo = importer.parseCliArgs(['--demo', '--file', 'sample.json']);
    expect(argsDemo.demo).toBe(true);
    expect(argsDemo.apply).toBe(false);

    const raw = JSON.parse(fs.readFileSync(DRAFT_JSON_PATH, 'utf8'));
    const plan = importer.planTranslationImport(raw, { demo: true });
    expect(plan.mode).toBe('DEMO');
    expect(plan.approvedCount).toBe(10);
    expect(plan.skippedCount).toBe(0);

    for (const entry of plan.toUpdate) {
      expect(Object.keys(entry.updateDoc)).toEqual(['$set']);
      expect(Object.keys(entry.updateDoc.$set)).toEqual(['translation_en']);
      expect(entry.updateDoc.$set.translation_en.status).toBe('DRAFT');
      expect(entry.updateDoc.$set.translation_en.reviewedBy).toBe('DEMO-UNREVIEWED');
    }

    // Đảm bảo --demo không ghi đè APPROVED hay REJECTED
    const mixedPlan = importer.planTranslationImport(
      {
        items: [
          approvedItem,
          { ...approvedItem, _id: '6a21fb415c7da3137a16c8a7', translation_en: { ...approvedItem.translation_en, status: 'REJECTED' } },
        ],
      },
      { demo: true },
    );
    expect(mixedPlan.approvedCount).toBe(0);
    expect(mixedPlan.skippedCount).toBe(2);

    // Đảm bảo extractSafeDbHost không bao giờ lộ tài khoản/mật khẩu
    expect(importer.extractSafeDbHost('mongodb+srv://user:secretpass@cluster0.example.mongodb.net/WDP201?retryWrites=true')).toBe(
      'cluster0.example.mongodb.net',
    );

    // Đảm bảo ưu tiên MONGODB_INVENTORY_URI đúng với inventory-service và hỗ trợ --uri-env
    const resolvedDefault = importer.resolveMongoConnection({
      MONGODB_URI: 'mongodb+srv://u:p@atlas.example.com/WDP201',
      MONGODB_INVENTORY_URI: 'mongodb://u:p@localhost:27021/wdp301_inventory?authSource=admin',
    });
    expect(resolvedDefault.uriEnvKey).toBe('MONGODB_INVENTORY_URI');
    expect(resolvedDefault.dbName).toBe('wdp301_inventory');

    const resolvedOverride = importer.resolveMongoConnection(
      {
        MONGODB_INVENTORY_URI: 'mongodb://u:p@localhost:27021/wdp301_inventory',
      },
      'MISSING_KEY',
    );
    expect(resolvedOverride.uri).toBe('');
    expect(importer.parseCliArgs(['--uri-env', 'MONGODB_INVENTORY_URI']).uriEnv).toBe('MONGODB_INVENTORY_URI');
  });

  it('[Abnormal Values] chế độ --demo --apply chặn ghi đè bản ghi APPROVED/REJECTED đang có trong DB', async () => {
    const raw = JSON.parse(fs.readFileSync(DRAFT_JSON_PATH, 'utf8'));
    const twoDrafts = { items: raw.items.slice(0, 3) };
    const plan = importer.planTranslationImport(twoDrafts, { demo: true });
    expect(plan.mode).toBe('DEMO');
    expect(plan.toUpdate).toHaveLength(3);

    // Giả lập trạng thái thực tế trong DB:
    // - Mục 0: chưa có translation_en -> được cập nhật
    // - Mục 1: đã APPROVED trong DB -> BỊ BỎ QUA, không ghi đè
    // - Mục 2: đã REJECTED trong DB -> BỊ BỎ QUA, không ghi đè
    const fakeDb: Record<string, any> = {
      [plan.toUpdate[0].id]: { _id: plan.toUpdate[0].id },
      [plan.toUpdate[1].id]: {
        _id: plan.toUpdate[1].id,
        translation_en: { status: 'APPROVED', reviewedBy: 'pharmacist.qa' },
      },
      [plan.toUpdate[2].id]: {
        _id: plan.toUpdate[2].id,
        translation_en: { status: 'REJECTED', reviewedBy: 'pharmacist.qa' },
      },
    };

    const mockCollection = {
      updateOne: jest.fn(async (filter: any, updateDoc: any) => {
        const doc = fakeDb[filter._id];
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        const excluded = filter?.['translation_en.status']?.$nin;
        if (Array.isArray(excluded) && excluded.includes(doc.translation_en?.status)) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        doc.translation_en = updateDoc.$set.translation_en;
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      findOne: jest.fn(async (filter: any) => fakeDb[filter._id] || null),
    };

    const summary = await importer.executeTranslationPlan(mockCollection, plan, { apply: true });
    expect(summary.updatedCount).toBe(1);
    expect(summary.skippedProtectedIds).toEqual([plan.toUpdate[1].id, plan.toUpdate[2].id]);
    expect(summary.notFoundIds).toEqual([]);

    // Đảm bảo filter MongoDB luôn chứa điều kiện $nin bảo vệ APPROVED/REJECTED
    for (const call of mockCollection.updateOne.mock.calls) {
      expect(call[0]['translation_en.status']).toEqual({ $nin: ['APPROVED', 'REJECTED'] });
    }

    // Dữ liệu DB của mục APPROVED và REJECTED hoàn toàn nguyên vẹn
    expect(fakeDb[plan.toUpdate[0].id].translation_en.reviewedBy).toBe('DEMO-UNREVIEWED');
    expect(fakeDb[plan.toUpdate[1].id].translation_en.status).toBe('APPROVED');
    expect(fakeDb[plan.toUpdate[1].id].translation_en.reviewedBy).toBe('pharmacist.qa');
    expect(fakeDb[plan.toUpdate[2].id].translation_en.status).toBe('REJECTED');
    expect(fakeDb[plan.toUpdate[2].id].translation_en.reviewedBy).toBe('pharmacist.qa');
  });
});
