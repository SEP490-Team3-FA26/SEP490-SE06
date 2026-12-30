/**
 * Kiểm thử ánh xạ bản dịch tiếng Anh tùy chọn (translation_en) trong MedicineMapper.
 * Tuân thủ Test-Coupled Mandate với đầy đủ 3 nhóm giá trị:
 * [Normal Values], [Boundary Values], [Abnormal Values].
 */
import { MedicineMapper } from '../../../apps/inventory-service/src/medicine/medicine.mapper';
import { MedicineService } from '../../../apps/inventory-service/src/medicine/medicine.service';

describe('MedicineMapper - translation_en (optional & approval-gated)', () => {
  const baseMed = {
    _id: '507f1f77bcf86cd799439011',
    name: 'Panadol Extra Đỏ',
    registration_number: 'VD-21567-14',
    sku: 'SKU-PAN-01',
    active_ingredient: 'Paracetamol, Caffeine',
    price: 150000,
    unit: 'Hộp',
    category: 'Giảm đau hạ sốt',
  };

  // 1. [Normal Values]
  it('[Normal Values] trả về translation_en khi status là APPROVED và giữ nguyên dữ liệu gốc', () => {
    const dto = MedicineMapper.toListItemDto({
      ...baseMed,
      translation_en: {
        name: 'Panadol Extra Red',
        active_ingredient: 'Paracetamol, Caffeine',
        cong_dung: 'Relief of mild to moderate pain and fever.',
        cach_dung: 'Take 1-2 tablets every 4-6 hours as needed.',
        chong_chi_dinh: 'Hypersensitivity to paracetamol or caffeine.',
        tac_dung_phu: 'Rare allergic skin reactions.',
        canh_bao: 'Do not exceed 8 tablets in 24 hours.',
        status: 'APPROVED',
        reviewedBy: 'pharmacist-01',
        reviewedAt: '2026-12-27T00:00:00.000Z',
      },
    });

    expect(dto.name).toBe('Panadol Extra Đỏ');
    expect(dto.registration_number).toBe('VD-21567-14');
    expect(dto.sku).toBe('SKU-PAN-01');
    expect(dto.translation_en).toBeDefined();
    expect(dto.translation_en?.status).toBe('APPROVED');
    expect(dto.translation_en?.name).toBe('Panadol Extra Red');
    expect(dto.translation_en?.active_ingredient).toBe('Paracetamol, Caffeine');
    // API danh sách/tìm kiếm không được trả 5 trường dài để bảo vệ trần Kafka 1MB
    expect(dto.translation_en?.cong_dung).toBeUndefined();
    expect(dto.translation_en?.cach_dung).toBeUndefined();
    expect(dto.translation_en?.chong_chi_dinh).toBeUndefined();
    expect(dto.translation_en?.tac_dung_phu).toBeUndefined();
    expect(dto.translation_en?.canh_bao).toBeUndefined();
  });

  // 2. [Boundary Values]
  it('[Boundary Values] ẩn translation_en khi thuốc chưa có bản dịch hoặc mới ở trạng thái DRAFT', () => {
    const dtoNoTrans = MedicineMapper.toListItemDto(baseMed);
    expect(dtoNoTrans.translation_en).toBeUndefined();

    const dtoDraft = MedicineMapper.toListItemDto({
      ...baseMed,
      translation_en: {
        name: 'Draft Name',
        cong_dung: 'Draft text',
        status: 'DRAFT',
      },
    });
    expect(dtoDraft.translation_en).toBeUndefined();
  });

  it('[Boundary Values] ưu tiên translation_en đã APPROVED từ med hoặc dbMed context', () => {
    const dto = MedicineMapper.toListItemDto(baseMed, [], {
      dbMed: {
        translation_en: {
          name: 'Approved From DB',
          status: 'APPROVED',
        },
      },
    });
    expect(dto.translation_en?.name).toBe('Approved From DB');
  });

  // 3. [Abnormal Values]
  it('[Abnormal Values] không rò rỉ translation_en khi REJECTED, thiếu status hoặc sai kiểu', () => {
    const dtoRejected = MedicineMapper.toListItemDto({
      ...baseMed,
      translation_en: {
        name: 'Rejected Name',
        status: 'REJECTED',
      },
    });
    expect(dtoRejected.translation_en).toBeUndefined();

    const dtoMissingStatus = MedicineMapper.toListItemDto({
      ...baseMed,
      translation_en: {
        name: 'No Status',
      },
    });
    expect(dtoMissingStatus.translation_en).toBeUndefined();

    const dtoNull = MedicineMapper.toListItemDto({
      ...baseMed,
      translation_en: null,
    });
    expect(dtoNull.translation_en).toBeUndefined();
  });

  it('[Abnormal Values] getMedicineById không rò rỉ translation_en khi DRAFT hoặc REJECTED và vẫn trả APPROVED', async () => {
    const makeService = (docData: any) => {
      const medModel = {
        findById: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: { toString: () => docData._id },
            ...docData,
            toObject: () => ({ ...docData }),
          }),
        }),
      };
      const batchModel = {
        find: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      };
      const svc = Object.create(MedicineService.prototype);
      svc.medicineModel = medModel;
      svc.batchModel = batchModel;
      svc.logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() };
      return svc;
    };

    const svcDraft = makeService({
      ...baseMed,
      translation_en: { name: 'Should Hide', status: 'DRAFT' },
    });
    const detailDraft = await svcDraft.getMedicineById(baseMed._id);
    expect(detailDraft.name).toBe('Panadol Extra Đỏ');
    expect(detailDraft.translation_en).toBeUndefined();

    const svcRejected = makeService({
      ...baseMed,
      translation_en: { name: 'Should Hide Too', status: 'REJECTED' },
    });
    const detailRejected = await svcRejected.getMedicineById(baseMed._id);
    expect(detailRejected.translation_en).toBeUndefined();

    const svcApproved = makeService({
      ...baseMed,
      translation_en: {
        name: 'Panadol Extra Red',
        cong_dung: 'Relief of mild to moderate pain and fever.',
        cach_dung: 'Take 1-2 tablets every 4-6 hours.',
        status: 'APPROVED',
        reviewedBy: 'pharmacist-01',
      },
    });
    const detailApproved = await svcApproved.getMedicineById(baseMed._id);
    expect(detailApproved.translation_en?.status).toBe('APPROVED');
    expect(detailApproved.translation_en?.name).toBe('Panadol Extra Red');
    // Trang chi tiết phải giữ đầy đủ nội dung các trường dài
    expect(detailApproved.translation_en?.cong_dung).toBe('Relief of mild to moderate pain and fever.');
    expect(detailApproved.translation_en?.cach_dung).toBe('Take 1-2 tablets every 4-6 hours.');

    // Bản demo đồ án: chỉ trả về khi DRAFT kèm đúng marker DEMO-UNREVIEWED
    const svcDemo = makeService({
      ...baseMed,
      translation_en: {
        name: 'Panadol Extra Red Demo',
        status: 'DRAFT',
        reviewedBy: 'DEMO-UNREVIEWED',
      },
    });
    const detailDemo = await svcDemo.getMedicineById(baseMed._id);
    expect(detailDemo.translation_en?.status).toBe('DRAFT');
    expect(detailDemo.translation_en?.reviewedBy).toBe('DEMO-UNREVIEWED');

    // REJECTED kể cả có gắn DEMO-UNREVIEWED vẫn phải bị chặn hoàn toàn
    const svcRejectedDemo = makeService({
      ...baseMed,
      translation_en: {
        name: 'Blocked Rejected Demo',
        status: 'REJECTED',
        reviewedBy: 'DEMO-UNREVIEWED',
      },
    });
    const detailRejectedDemo = await svcRejectedDemo.getMedicineById(baseMed._id);
    expect(detailRejectedDemo.translation_en).toBeUndefined();
  });
});
