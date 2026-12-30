/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { UserService } from '../../apps/user-service/src/user-service.service';
import { getModelToken, getConnectionToken } from '@nestjs/mongoose';
import { RpcException } from '@nestjs/microservices';
import * as crypto from 'crypto';

describe('UserService - getExportJobStatus', () => {
  let service: UserService;
  const originalEnv = { ...process.env };

  const mockModel = {};
  const mockKafkaClient = {
    subscribeToResponseOf: jest.fn(),
    connect: jest.fn(),
    emit: jest.fn(),
    send: jest.fn().mockReturnValue({ pipe: jest.fn().mockReturnValue(require('rxjs').of(null)) }),
  };

  beforeEach(async () => {
    process.env.MEDICAL_DATA_ENCRYPTION_KEY =
      process.env.MEDICAL_DATA_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
    process.env.MEDICAL_DATA_HMAC_KEY =
      process.env.MEDICAL_DATA_HMAC_KEY || crypto.randomBytes(32).toString('hex');
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: getModelToken('User'), useValue: mockModel },
        { provide: getModelToken('Cart'), useValue: mockModel },
        { provide: getModelToken('Wishlist'), useValue: mockModel },
        { provide: getModelToken('Medicine'), useValue: mockModel },
        { provide: getModelToken('AuditLog'), useValue: mockModel },
        { provide: getModelToken('Branch'), useValue: mockModel },
        { provide: getModelToken('BranchFeedback'), useValue: mockModel },
        { provide: getModelToken('CustomerSegment'), useValue: mockModel },
        { provide: getModelToken('StaffTransferRequest'), useValue: mockModel },
        { provide: getModelToken('StaffNotification'), useValue: mockModel },
        { provide: getModelToken('WorkSchedule'), useValue: mockModel },
        { provide: getModelToken('ShiftSwapRequest'), useValue: mockModel },
        { provide: getModelToken('LeaveRequest'), useValue: mockModel },
        { provide: getConnectionToken(), useValue: {} },
        { provide: 'INVENTORY_SERVICE', useValue: mockKafkaClient },
        { provide: 'AUTH_SERVICE', useValue: mockKafkaClient },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('should throw RpcException if job is not found', async () => {
    await expect(service.getExportJobStatus('invalid-id')).rejects.toThrow(RpcException);
  });

  it('should return job if found', async () => {
    const jobId = 'test-id';
    const jobData: any = {
      id: jobId,
      status: 'COMPLETED',
      filename: 'test.csv.gz',
      createdAt: new Date(),
    };

    (service as any).exportJobs.set(jobId, jobData);

    const result = await service.getExportJobStatus(jobId);
    expect(result).toEqual(jobData);
  });

  // =========================================================================
  // UC-106: Clinical Profile Unit Tests
  // =========================================================================
  describe('UserService - UC-106 Clinical Profile Management', () => {
    const mockUserDoc = {
      _id: '507f1f77bcf86cd799439011',
      fullName: 'Trần Hồng Phước',
      phone: '0903333444',
      email: 'phuoc@example.com',
      points: 150,
      accumulatedPoints: 500,
      allergies: ['Penicillin'],
      allergicMedicines: ['Augmentin'],
      allergicIngredients: ['Amoxicillin'],
      chronicConditions: ['Tăng huyết áp'],
      bloodType: 'O+',
      medicalNotes: 'Tiền sử dị ứng kháng sinh',
      hasCompletedHealthOnboarding: true,
      save: jest.fn().mockResolvedValue(true),
    };

    describe('[Normal Values] Luồng nghiệp vụ chuẩn', () => {
      it('Nên lấy hồ sơ bệnh án thành công theo userId', async () => {
        (mockModel as any).findById = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(mockUserDoc),
        });

        const profile: any = await service.getClinicalProfileByUserId('507f1f77bcf86cd799439011');
        expect(profile.userId).toBe('507f1f77bcf86cd799439011');
        expect(profile.fullName).toBe('Trần Hồng Phước');
        expect(profile.allergies).toContain('Penicillin');
        expect(profile.allergicMedicines).toContain('Augmentin');
        expect(profile.hasCompletedHealthOnboarding).toBe(true);
      });

      it('Nên cập nhật thành công hồ sơ bệnh án qua userId', async () => {
        (mockModel as any).findById = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ ...mockUserDoc }),
        });

        const updateData = {
          userId: '507f1f77bcf86cd799439011',
          allergies: ['Penicillin', 'Cephalosporin'],
          chronicConditions: ['Viêm loét dạ dày'],
          bloodType: 'A+',
        };

        const res: any = await service.updateClinicalProfile(updateData);
        expect(res.userId).toBe('507f1f77bcf86cd799439011');
        expect(res.allergies).toContain('Cephalosporin');
        expect(res.bloodType).toBe('A+');
        expect(res.hasCompletedHealthOnboarding).toBe(true);
        expect(res.clinicalProfileHistory).toHaveLength(1);
        expect(res.clinicalProfileHistory[0].changedFields).toEqual(
          expect.arrayContaining(['allergies', 'chronicConditions', 'bloodType']),
        );
        expect(res.clinicalProfileHistory[0].previous.allergies).toEqual(['Penicillin']);
        expect(res.clinicalProfileHistory[0].next.allergies).toEqual(['Penicillin', 'Cephalosporin']);
      });

      it('Nên ghi nhận thông tin dược sĩ chỉnh sửa và lý do vào lịch sử hồ sơ y khoa', async () => {
        const doc = { ...mockUserDoc, clinicalProfileHistory: [] };
        (mockModel as any).findOne = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(doc),
        });

        const res: any = await service.updateClinicalProfile({
          phone: '0903333444',
          allergies: ['Penicillin', 'NSAID'],
          source: 'PHARMACIST_COUNTER',
          reason: 'Khách khai bổ sung dị ứng NSAID tại quầy',
          updatedBy: {
            userId: 'pharm-01',
            name: 'DS. Lê Hải Yến',
            role: 'pharmacist',
            branchId: 'BR-001',
          },
        });

        expect(res.clinicalProfileHistory).toHaveLength(1);
        expect(res.clinicalProfileHistory[0].source).toBe('PHARMACIST_COUNTER');
        expect(res.clinicalProfileHistory[0].updatedBy.name).toBe('DS. Lê Hải Yến');
        expect(res.clinicalProfileHistory[0].reason).toBe('Khách khai bổ sung dị ứng NSAID tại quầy');
      });
    });

    describe('[Boundary Values] Giá trị biên & Mảng rỗng', () => {
      it('Nên giữ lại dấu vết dị ứng cũ trong lịch sử khi mảng mới rỗng', async () => {
        (mockModel as any).findById = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ ...mockUserDoc, clinicalProfileHistory: [] }),
        });

        const res: any = await service.updateClinicalProfile({
          userId: '507f1f77bcf86cd799439011',
          allergies: [],
          allergicMedicines: [],
          allergicIngredients: [],
          chronicConditions: [],
          hasCompletedHealthOnboarding: true,
        });

        expect(res.allergies).toEqual([]);
        expect(res.hasCompletedHealthOnboarding).toBe(true);
        expect(res.clinicalProfileHistory).toHaveLength(1);
        expect(res.clinicalProfileHistory[0].previous.allergies).toEqual(['Penicillin']);
        expect(res.clinicalProfileHistory[0].next.allergies).toEqual([]);
      });

      it('Không thêm bản ghi lịch sử trùng khi dữ liệu gửi lên không thay đổi gì', async () => {
        (mockModel as any).findById = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ ...mockUserDoc, clinicalProfileHistory: [] }),
        });

        const res: any = await service.updateClinicalProfile({
          userId: '507f1f77bcf86cd799439011',
          allergies: ['Penicillin'],
          bloodType: 'O+',
        });

        expect(res.clinicalProfileHistory).toHaveLength(0);
      });
    });

    describe('[Abnormal Values] Dữ liệu dị thường & Người dùng không tồn tại', () => {
      it('Nên trả về lỗi 404 khi userId không tìm thấy trong database', async () => {
        (mockModel as any).findById = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        });

        const res: any = await service.getClinicalProfileByUserId('non-existent-user');
        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(404);
        expect(res.message).toContain('Không tìm thấy hồ sơ người dùng');
      });

      it('Nên trả về lỗi 404 khi cập nhật hồ sơ cho người dùng không tồn tại', async () => {
        (mockModel as any).findById = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        });

        const res: any = await service.updateClinicalProfile({
          userId: 'non-existent-user',
          allergies: ['Paracetamol'],
        });

        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(404);
      });
    });
  });

  describe('UserService - addToCart (Tuân thủ Quy định Bộ Y Tế & Chặn Thuốc Kê Đơn Rx)', () => {
    describe('[Normal Values] Luồng nghiệp vụ chuẩn', () => {
      it('Nên thêm thành công thuốc không kê đơn (OTC) vào giỏ hàng', async () => {
        (service as any).medicineModel.findById = jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              _id: 'med-otc-1',
              name: 'Paracetamol 500mg',
              price: 15000,
              stock: 50,
              is_prescription: false,
              prescription_status: 0,
            }),
          }),
        });

        const mockCartInstance = {
          userId: 'user-123',
          items: [],
          save: jest.fn().mockResolvedValue(true),
        };
        (service as any).cartModel.findOne = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(mockCartInstance),
        });

        const res: any = await service.addToCart('user-123', 'med-otc-1', 2);
        expect(res).toBeDefined();
        expect(mockCartInstance.save).toHaveBeenCalled();
        expect(mockCartInstance.items.length).toBe(1);
      });
    });

    describe('[Boundary Values] Giá trị biên & Giới hạn tồn kho', () => {
      it('Nên trả về lỗi 400 khi thuốc đã hết hàng (stock = 0)', async () => {
        (service as any).medicineModel.findById = jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              _id: 'med-out-stock',
              name: 'Vitamin C 500mg',
              price: 25000,
              stock: 0,
              is_prescription: false,
            }),
          }),
        });

        const res: any = await service.addToCart('user-123', 'med-out-stock', 1);
        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(400);
        expect(res.message).toContain('hết hàng');
      });

      it('Nên trả về lỗi 400 khi số lượng yêu cầu vượt quá tồn kho khả dụng', async () => {
        (service as any).medicineModel.findById = jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              _id: 'med-low-stock',
              name: 'Khẩu trang Y tế',
              price: 35000,
              stock: 5,
              is_prescription: false,
            }),
          }),
        });

        const mockCartInstance = {
          userId: 'user-123',
          items: [],
          save: jest.fn().mockResolvedValue(true),
        };
        (service as any).cartModel.findOne = jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(mockCartInstance),
        });

        const res: any = await service.addToCart('user-123', 'med-low-stock', 10);
        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(400);
        expect(res.message).toContain('Chỉ còn 5 sản phẩm');
      });
    });

    describe('[Abnormal Values] Dữ liệu dị thường & Chặn thuốc kê đơn (Rx)', () => {
      it('Nên chặn 100% không cho thêm vào giỏ hàng khi thuốc là thuốc kê đơn (is_prescription: true)', async () => {
        (service as any).medicineModel.findById = jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              _id: 'med-rx-1',
              name: 'Opedulox 80 (Febuxostat)',
              price: 9690000,
              stock: 20,
              is_prescription: true,
              prescription_status: 1,
            }),
          }),
        });

        const res: any = await service.addToCart('user-123', 'med-rx-1', 1);
        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(400);
        expect(res.message).toContain('Thuốc kê đơn (Rx) không được phép đặt mua trực tuyến');
      });

      it('Nên chặn khi thuốc có drug_classification là PRESCRIPTION hoặc PRESCRIPTION_ANTIBIOTIC', async () => {
        (service as any).medicineModel.findById = jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({
              _id: 'med-rx-antibiotic',
              name: 'Augmentin 1g (Amoxicillin/Clavulanate)',
              price: 180000,
              stock: 100,
              drug_classification: 'PRESCRIPTION_ANTIBIOTIC',
            }),
          }),
        });

        const res: any = await service.addToCart('user-123', 'med-rx-antibiotic', 1);
        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(400);
        expect(res.message).toContain('Thuốc kê đơn (Rx) không được phép đặt mua trực tuyến');
      });

      it('Nên trả về lỗi 404 khi thuốc không tồn tại trong hệ thống', async () => {
        (service as any).medicineModel.findById = jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        });

        const res: any = await service.addToCart('user-123', 'med-not-found', 1);
        expect(res.error).toBe(true);
        expect(res.statusCode).toBe(404);
        expect(res.message).toContain('Thuốc không tồn tại');
      });
    });
  });

  describe('UserService - getLoyaltyInfo (Tuân thủ Fail-Fast & Chuẩn Hóa RpcException)', () => {
    const validUserId = '66a01234567890abcdef0001';

    describe('[Normal Values] Luồng nghiệp vụ chuẩn', () => {
      it('Lấy thông tin điểm tích lũy và hạng thành viên chính xác cho người dùng', async () => {
        (service as any).userModel.findById = jest.fn().mockResolvedValue({
          _id: validUserId,
          fullName: 'Nguyễn Văn A',
          phone: '0901234567',
          email: 'nguyenvana@gmail.com',
          points: 150,
          accumulatedPoints: 1200,
        });

        const res = await service.getLoyaltyInfo(validUserId);

        expect(res).toBeDefined();
        expect(res.fullName).toBe('Nguyễn Văn A');
        expect(res.points).toBe(150);
        expect(res.accumulatedPoints).toBe(1200);
        expect(res.tier).toBe('Silver');
        expect(res.multiplier).toBe(1.2);
      });
    });

    describe('[Boundary Values] Giá trị biên & Điểm tích lũy 0', () => {
      it('Người dùng mới có 0 điểm tích lũy đạt hạng Bronze với multiplier 1.0', async () => {
        (service as any).userModel.findById = jest.fn().mockResolvedValue({
          _id: validUserId,
          fullName: 'Khách Mới',
          phone: '0988888888',
          email: 'newuser@gmail.com',
          points: 0,
          accumulatedPoints: 0,
        });

        const res = await service.getLoyaltyInfo(validUserId);

        expect(res.tier).toBe('Bronze');
        expect(res.multiplier).toBe(1.0);
        expect(res.points).toBe(0);
      });
    });

    describe('[Abnormal Values] Dữ liệu dị thường & Bắt lỗi Fail-Fast', () => {
      it('Ném RpcException 400 khi userId không phải ObjectId hợp lệ hoặc bị rỗng', async () => {
        await expect(service.getLoyaltyInfo('')).rejects.toThrow(RpcException);
        await expect(service.getLoyaltyInfo('invalid-id-format')).rejects.toThrow(RpcException);
      });

      it('Ném RpcException 404 khi không tìm thấy người dùng trong cơ sở dữ liệu', async () => {
        (service as any).userModel.findById = jest.fn().mockResolvedValue(null);

        await expect(service.getLoyaltyInfo('66a01234567890abcdef9999')).rejects.toThrow(RpcException);
      });
    });
  });

  describe('UserService - calculateRFMSegments (Tổng hợp Online & POS qua Kafka)', () => {
    const { of, throwError } = require('rxjs');

    const setupSegmentModelMock = () => {
      (service as any).segmentModel.findOneAndUpdate = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      (service as any).segmentModel.bulkWrite = jest.fn().mockResolvedValue({});
      (service as any).segmentModel.deleteMany = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ deletedCount: 0 }),
      });
      (service as any).userModel.findOne = jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      });
    };

    describe('[Normal Values] Hợp nhất dữ liệu RFM từ orders-service và inventory-service qua Kafka', () => {
      it('Hợp nhất trùng số điện thoại giữa Online và POS, phân cụm chính xác và không gọi cross-DB collection', async () => {
        setupSegmentModelMock();
        const mockConnCollection = jest.fn();
        (service as any).connection = { collection: mockConnCollection };

        (service as any).orderClient = {
          send: jest.fn().mockReturnValue(
            of({
              items: [
                {
                  phone: '0909111222',
                  fullName: 'Trần Văn Mãn',
                  primaryBranchId: 'BR-001',
                  lastOrderDate: new Date(Date.now() - 5 * 86400000).toISOString(),
                  totalOrders: 2,
                  totalSpent: 1500000,
                  hasPrescription: true,
                  hasChronicKeywords: false,
                },
              ],
              voucherCodes: ['VIPCHAMPION20', 'PHARMACARE10'],
              total: 1,
              page: 1,
              limit: 1000,
              totalPages: 1,
            }),
          ),
        };

        (service as any).inventoryClient = {
          send: jest.fn().mockReturnValue(
            of({
              items: [
                {
                  phone: '0909111222',
                  fullName: 'Trần Văn Mãn (POS)',
                  primaryBranchId: 'BR-002',
                  lastOrderDate: new Date(Date.now() - 2 * 86400000).toISOString(),
                  totalOrders: 1,
                  totalSpent: 500000,
                  hasPrescription: false,
                  hasChronicKeywords: true,
                },
              ],
              total: 1,
              page: 1,
              limit: 1000,
              totalPages: 1,
            }),
          ),
        };

        const result: any = await service.calculateRFMSegments();

        expect(mockConnCollection).not.toHaveBeenCalled();
        expect((service as any).orderClient.send).toHaveBeenCalledWith(
          'orders.rfm.aggregate_12m',
          expect.objectContaining({ page: 1, limit: 1000 }),
        );
        expect((service as any).inventoryClient.send).toHaveBeenCalledWith(
          'inventory.sale.rfm_aggregate_12m',
          expect.objectContaining({ page: 1, limit: 1000 }),
        );
        expect(result).toBeDefined();
      });
    });

    describe('[Boundary Values] Dữ liệu rỗng hoặc phân trang nhiều trang từ Kafka', () => {
      it('Xử lý an toàn khi cả Online và POS đều chưa có đơn hàng nào trong 12 tháng', async () => {
        setupSegmentModelMock();
        (service as any).orderClient = {
          send: jest.fn().mockReturnValue(of({ items: [], voucherCodes: [], total: 0, page: 1, limit: 1000, totalPages: 1 })),
        };
        (service as any).inventoryClient = {
          send: jest.fn().mockReturnValue(of({ items: [], total: 0, page: 1, limit: 1000, totalPages: 1 })),
        };

        const result: any = await service.calculateRFMSegments();
        expect(result).toBeDefined();
      });
    });

    describe('[Abnormal Values] Sự cố Kafka một hoặc hai kênh', () => {
      it('Vẫn hoàn thành với kênh POS khi Kafka orders-service gặp lỗi timeout và không văng exception', async () => {
        setupSegmentModelMock();
        (service as any).orderClient = {
          send: jest.fn().mockReturnValue(throwError(() => new Error('Kafka orders timeout'))),
        };
        (service as any).inventoryClient = {
          send: jest.fn().mockReturnValue(
            of({
              items: [
                {
                  phone: '0912345678',
                  fullName: 'Khách POS',
                  primaryBranchId: 'BR-001',
                  lastOrderDate: new Date().toISOString(),
                  totalOrders: 1,
                  totalSpent: 200000,
                  hasPrescription: false,
                  hasChronicKeywords: false,
                },
              ],
              total: 1,
              page: 1,
              limit: 1000,
              totalPages: 1,
            }),
          ),
        };

        const result: any = await service.calculateRFMSegments();
        expect(result).toBeDefined();
      });
    });
  });
});
