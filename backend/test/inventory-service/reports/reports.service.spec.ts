import { ReportsService } from '../../../apps/inventory-service/src/reports/reports.service';

describe('ReportsService.getForecastDataset', () => {
  let service: ReportsService;
  let reportModel: any;
  let saleModel: any;
  let poModel: any;
  let medicineModel: any;
  let batchModel: any;

  beforeEach(() => {
    reportModel = {};
    saleModel = {
      aggregate: jest.fn(),
    };
    poModel = {
      find: jest.fn(),
    };
    medicineModel = {
      find: jest.fn(),
    };
    batchModel = {
      find: jest.fn(),
    };

    service = new ReportsService(
      reportModel,
      saleModel,
      poModel,
      medicineModel,
      batchModel,
    );
  });

  // Helper tạo chain query Mongoose lean().exec()
  const makeLeanExec = (data: any) => ({
    lean: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(data),
    }),
  });

  describe('[Normal Values]', () => {
    it('trả về forecast dataset kèm projection tối ưu cho PO và Batch', async () => {
      medicineModel.find.mockReturnValue(
        makeLeanExec([
          {
            _id: 'med-1',
            name: 'Paracetamol 500mg',
            category: 'Giảm đau',
            unit: 'Hộp',
            price: 25000,
            safetyStock: 50,
            stock: 10,
          },
        ]),
      );
      saleModel.aggregate.mockResolvedValue([{ _id: 'med-1', totalSold: 60 }]);
      poModel.find.mockReturnValue(
        makeLeanExec([
          { items: [{ medicineId: 'med-1', quantity: 100, receivedQuantity: 40 }] },
        ]),
      );
      batchModel.find.mockReturnValue(
        makeLeanExec([{ medicineId: 'med-1', stock: 30 }]),
      );

      const result = await service.getForecastDataset(30, 'branch-1');

      expect(poModel.find).toHaveBeenCalledWith(
        expect.any(Object),
        'items.medicineId items.quantity items.receivedQuantity',
      );
      expect(batchModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'ACTIVE', branchId: 'branch-1' }),
        'medicineId stock',
      );
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        medicineId: 'med-1',
        currentStock: 30,
        totalSold: 60,
        averageDailySales: 2,
        expectedIncoming: 60,
        minStock: 50,
      });
    });
  });

  describe('[Boundary Values]', () => {
    it('xử lý danh sách thuốc rỗng và không lọc branchId khi truyền "all"', async () => {
      medicineModel.find.mockReturnValue(makeLeanExec([]));
      saleModel.aggregate.mockResolvedValue([]);
      poModel.find.mockReturnValue(makeLeanExec([]));
      batchModel.find.mockReturnValue(makeLeanExec([]));

      const result = await service.getForecastDataset(30, 'all');

      expect(batchModel.find).toHaveBeenCalledWith(
        { status: 'ACTIVE' },
        'medicineId stock',
      );
      expect(result).toEqual([]);
    });

    it('không trả số lượng incoming âm khi receivedQuantity lớn hơn quantity', async () => {
      medicineModel.find.mockReturnValue(
        makeLeanExec([{ _id: 'med-2', name: 'Vitamin C', price: 15000, stock: 5 }]),
      );
      saleModel.aggregate.mockResolvedValue([]);
      poModel.find.mockReturnValue(
        makeLeanExec([
          { items: [{ medicineId: 'med-2', quantity: 20, receivedQuantity: 50 }] },
        ]),
      );
      batchModel.find.mockReturnValue(makeLeanExec([]));

      const result = await service.getForecastDataset(30);

      expect(result[0].expectedIncoming).toBe(0);
      expect(result[0].currentStock).toBe(5);
    });
  });

  describe('[Abnormal Values]', () => {
    it('trả về mảng rỗng khi MongoDB medicineModel ném lỗi', async () => {
      medicineModel.find.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockRejectedValue(new Error('Mongo timeout')),
        }),
      });
      saleModel.aggregate.mockResolvedValue([]);
      poModel.find.mockReturnValue(makeLeanExec([]));
      batchModel.find.mockReturnValue(makeLeanExec([]));

      const result = await service.getForecastDataset(30, 'branch-1');

      expect(result).toEqual([]);
    });

    it('bỏ qua lỗi riêng lẻ từ saleModel.aggregate và poModel.find', async () => {
      medicineModel.find.mockReturnValue(
        makeLeanExec([{ _id: 'med-3', name: 'Amoxicillin', price: 30000, stock: 12 }]),
      );
      saleModel.aggregate.mockRejectedValue(new Error('Aggregate error'));
      poModel.find.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockRejectedValue(new Error('PO error')),
        }),
      });
      batchModel.find.mockReturnValue(makeLeanExec([]));

      const result = await service.getForecastDataset(30);

      expect(result).toHaveLength(1);
      expect(result[0].totalSold).toBe(0);
      expect(result[0].expectedIncoming).toBe(0);
    });
  });
});
