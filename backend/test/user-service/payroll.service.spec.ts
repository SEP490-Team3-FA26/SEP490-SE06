/// <reference types="jest" />
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { RpcException } from '@nestjs/microservices';
import { of, throwError } from 'rxjs';
import { PayrollService } from '../../apps/user-service/src/payroll.service';
import { Payroll, PayrollStatus } from '../../apps/user-service/src/schemas/payroll.schema';
import { Attendance } from '../../apps/user-service/src/schemas/attendance.schema';
import { User } from '../../apps/auth-service/src/auth/user.schema';
import { StaffCertificate, CertificateStatus } from '../../apps/user-service/src/schemas/staff-certificate.schema';

describe('PayrollService (Unit & Security Tests)', () => {
  let service: PayrollService;

  const mockPayrollModel: any = {
    findOne: jest.fn(),
    findById: jest.fn(),
    find: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };

  const mockAttendanceModel: any = {
    find: jest.fn(),
  };

  const mockUserModel: any = {
    find: jest.fn(),
  };

  const mockCertificateModel: any = {
    find: jest.fn(),
  };

  const mockInventoryClient: any = {
    send: jest.fn(),
    emit: jest.fn(),
    subscribeToResponseOf: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PayrollService,
        { provide: getModelToken(Payroll.name), useValue: mockPayrollModel },
        { provide: getModelToken(Attendance.name), useValue: mockAttendanceModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        { provide: getModelToken(StaffCertificate.name), useValue: mockCertificateModel },
        { provide: 'INVENTORY_SERVICE', useValue: mockInventoryClient },
      ],
    }).compile();

    service = module.get<PayrollService>(PayrollService);
  });

  describe('T-07 & INV-04: Cross-branch IDOR / BOLA Prevention', () => {
    it('should reject calculation when manager branch does not match target branch', async () => {
      await expect(
        service.calculateMonthlyPayroll({
          branchId: 'BR-002',
          month: 10,
          year: 2026,
          requesterBranchId: 'BR-001',
          requesterRole: 'branch',
        }),
      ).rejects.toThrow(RpcException);
    });

    it('should reject viewing payroll detail when manager accesses another branch payroll', async () => {
      mockPayrollModel.findById.mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue({ _id: 'pay-2', branchId: 'BR-002' }) }),
      });

      await expect(
        service.getPayrollDetail('pay-2', 'BR-001', 'branch'),
      ).rejects.toThrow(RpcException);
    });
  });

  describe('Segregation of Duties (SoD) Approval Authorization', () => {
    it('[Abnormal Values] should reject branch manager from approving payroll (403 SoD)', async () => {
      try {
        await service.approvePayroll('pay-1', '507f1f77bcf86cd799439011', 'branch', 'BR-001');
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 403 });
      }
    });

    it('[Abnormal Values] should reject branch manager when trying to approve payroll of another branch (403 SoD)', async () => {
      try {
        await service.approvePayroll('pay-2', '507f1f77bcf86cd799439011', 'branch', 'BR-001');
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 403 });
      }
    });

    it('[Abnormal Values] should reject approval when requester role is unauthorized or missing (403)', async () => {
      try {
        await service.approvePayroll('pay-1', '507f1f77bcf86cd799439011', 'pharmacist');
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 403 });
      }
      await expect(
        service.approvePayroll('pay-1', '507f1f77bcf86cd799439011', undefined),
      ).rejects.toThrow(RpcException);
    });

    it('[Boundary Values] should reject re-approving an already APPROVED payroll (409)', async () => {
      mockPayrollModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: 'pay-1', status: PayrollStatus.APPROVED }),
      });

      try {
        await service.approvePayroll('pay-1', '507f1f77bcf86cd799439011', 'director');
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 409 });
      }
    });

    it('[Normal Values] should allow director or admin to approve any branch payroll', async () => {
      const mockPayrollDoc: any = {
        _id: 'pay-1',
        branchId: 'BR-001',
        status: PayrollStatus.SUBMITTED,
        save: jest.fn().mockResolvedValue(true),
        toObject: jest.fn().mockReturnValue({ _id: 'pay-1', status: PayrollStatus.APPROVED }),
      };

      mockPayrollModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(mockPayrollDoc),
      });

      const res = await service.approvePayroll('pay-1', '507f1f77bcf86cd799439011', 'director');
      expect(mockPayrollDoc.status).toBe(PayrollStatus.APPROVED);
      expect(res.status).toBe(PayrollStatus.APPROVED);
    });
  });

  describe('T-09 & INV-03: Immutability of Approved Payroll', () => {
    it('should reject recalculation when payroll is already APPROVED', async () => {
      mockPayrollModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ status: PayrollStatus.APPROVED }),
      });

      await expect(
        service.calculateMonthlyPayroll({
          branchId: 'BR-001',
          month: 10,
          year: 2026,
          requesterBranchId: 'BR-001',
          requesterRole: 'branch',
        }),
      ).rejects.toThrow(RpcException);
    });

    it('should reject manual adjustments when payroll is APPROVED', async () => {
      mockPayrollModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          branchId: 'BR-001',
          status: PayrollStatus.APPROVED,
        }),
      });

      await expect(
        service.adjustPayrollItem({
          payrollId: 'pay-1',
          employeeId: 'emp-1',
          manualAdjustment: 500000,
          requesterBranchId: 'BR-001',
          requesterRole: 'branch',
        }),
      ).rejects.toThrow(RpcException);
    });
  });

  describe('T-06: Comprehensive Pharmacy Payroll Formula Verification', () => {
    it('should correctly calculate salary including base, CCHN allowance, PIC allowance, meal and 1% POS commission', async () => {
      // 1. Existing payroll check -> null
      mockPayrollModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      // 2. Employee: base 7.500.000, isBranchPIC: true
      const mockEmp = {
        _id: '507f1f77bcf86cd799439011',
        fullName: 'Dược sĩ Nguyễn Văn Test',
        role: 'pharmacist',
        baseSalary: 7500000,
        isBranchPIC: true,
      };

      mockUserModel.find.mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue([mockEmp]) }),
      });

      // 3. Attendances: 26 ca đúng hạn
      const mockAttendances = Array.from({ length: 26 }, (_, i) => ({
        _id: `att-${i}`,
        date: `2026-10-${String(i + 1).padStart(2, '0')}`,
        status: 'CHECKED_IN',
      }));

      mockAttendanceModel.find.mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue(mockAttendances) }),
      });

      // 4. Approved Certificate: CCHN Đại học phụ cấp 1.500.000
      mockCertificateModel.find.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue([
            { title: 'Chứng chỉ hành nghề Dược', monthlyAllowance: 1500000, status: CertificateStatus.DA_DUYET },
          ]),
        }),
      });

      // 5. Doanh số POS cá nhân 50.000.000 VNĐ lấy từ inventory-service qua Kafka -> Hoa hồng 1% = 500.000 VNĐ
      mockInventoryClient.send.mockReturnValue(
        of({
          '507f1f77bcf86cd799439011': 50000000,
        }),
      );

      mockPayrollModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockImplementation(() => {
            return { success: true };
          }),
        }),
      });

      await service.calculateMonthlyPayroll({
        branchId: 'BR-001',
        month: 10,
        year: 2026,
        requesterBranchId: 'BR-001',
        requesterRole: 'branch',
      });

      expect(mockPayrollModel.findOneAndUpdate).toHaveBeenCalled();
      const saveCallArgs = mockPayrollModel.findOneAndUpdate.mock.calls[0][1].$set;
      const item = saveCallArgs.items[0];

      // Kỳ vọng công thức:
      // - Tiêu chuẩn 26 ca / 26 ca làm = 7.500.000 đ
      expect(item.standardSalary).toBe(7500000);
      // - Phụ cấp bằng cấp / CCHN = 1.500.000 đ
      expect(item.certificateAllowance).toBe(1500000);
      // - Phụ cấp Dược sĩ PTCM = 3.000.000 đ
      expect(item.picAllowance).toBe(3000000);
      // - Cơm trưa: 26 ca * 35.000 = 910.000 đ
      expect(item.mealAllowance).toBe(26 * 35000);
      // - Hoa hồng bán lẻ POS: 1% * 50.000.000 = 500.000 đ
      expect(item.commissionAmount).toBe(500000);
      // - Tổng Gross = 7.500.000 + 1.500.000 + 3.000.000 + 910.000 + 500.000 = 13.410.000 đ
      expect(item.grossSalary).toBe(7500000 + 1500000 + 3000000 + 910000 + 500000);
      expect(item.netSalary).toBe(item.grossSalary);
    });

    it('should calculate Pro-rata CCHN & PIC allowance = 0 when actualShifts is 0 and deduplicate same-day shifts', async () => {
      mockPayrollModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      const empZero = {
        _id: '507f1f77bcf86cd799439021',
        fullName: 'Dược sĩ 0 Ca',
        role: 'pharmacist',
        baseSalary: 7500000,
        isBranchPIC: true,
      };
      const empDupDay = {
        _id: '507f1f77bcf86cd799439022',
        fullName: 'Dược sĩ Trùng Ca Ngày',
        role: 'pharmacist',
        baseSalary: 7800000, // 300.000 đ/ca
        isBranchPIC: false,
      };

      mockUserModel.find.mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue([empZero, empDupDay]) }),
      });

      // empZero: 0 ca; empDupDay: 2 bản ghi cùng ngày 2026-11-07 (1 bản ghi DEFAULT, 1 bản ghi ca cụ thể) -> chỉ tính 1 ca thực tế
      mockAttendanceModel.find
        .mockReturnValueOnce({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        })
        .mockReturnValueOnce({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { _id: 'a1', date: '2026-11-07', shiftId: 'DEFAULT', status: 'CHECKED_IN', lateMinutes: 0 },
              { _id: 'a2', date: '2026-11-07', shiftId: 'shift-123', status: 'LATE', lateMinutes: 15 },
            ]),
          }),
        });

      mockCertificateModel.find.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue([
            { title: 'CCHN Dược', monthlyAllowance: 2600000, status: CertificateStatus.DA_DUYET },
          ]),
        }),
      });

      mockInventoryClient.send.mockReturnValue(of({}));

      mockPayrollModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue({ success: true }) }),
      });

      await service.calculateMonthlyPayroll({
        branchId: 'BR-004',
        month: 11,
        year: 2026,
        mealAllowanceRate: 50000,
        requesterBranchId: 'BR-004',
        requesterRole: 'branch',
      });

      const saved = mockPayrollModel.findOneAndUpdate.mock.calls[0][1].$set;
      const itemZero = saved.items[0];
      const itemDup = saved.items[1];

      // Nhân sự 0 ca: phụ cấp CCHN và PTCM thực nhận phải bằng 0 (nhưng lưu định mức gốc để hiển thị)
      expect(itemZero.actualShifts).toBe(0);
      expect(itemZero.baseCertificateAllowance).toBe(2600000);
      expect(itemZero.certificateAllowance).toBe(0);
      expect(itemZero.basePicAllowance).toBe(3000000);
      expect(itemZero.picAllowance).toBe(0);
      expect(itemZero.netSalary).toBe(0);

      // Nhân sự bị trùng 2 bản ghi trong cùng 1 ngày 2026-11-07: chỉ được tính 1 ca thực tế (ưu tiên bản ghi shift-123)
      expect(itemDup.actualShifts).toBe(1);
      expect(itemDup.lateCount).toBe(1);
      // CCHN định mức 2.600.000 / 26 ca * 1 ca = 100.000 đ
      expect(itemDup.certificateAllowance).toBe(100000);
      expect(itemDup.penalties).toBe(50000);
    });
  });

  describe('Kafka POS Revenue Integration (Loại bỏ truy cập chéo DB salesorders)', () => {
    const setupEmployeesMock = (employees: any[]) => {
      mockPayrollModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });
      mockUserModel.find.mockReturnValue({ lean: () => ({ exec: jest.fn().mockResolvedValue(employees) }) });
      mockAttendanceModel.find.mockReturnValue({ lean: () => ({ exec: jest.fn().mockResolvedValue([]) }) });
      mockCertificateModel.find.mockReturnValue({ lean: () => ({ exec: jest.fn().mockResolvedValue([]) }) });
      mockPayrollModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({ exec: jest.fn().mockResolvedValue({ success: true }) }),
      });
    };

    describe('[Normal Values] Tổng hợp 1 lần qua Kafka cho nhiều nhân viên', () => {
      it('Gửi đúng payload nhận diện trùng tên và tính hoa hồng 1% cho từng nhân viên chỉ với 1 lần gọi Kafka', async () => {
        setupEmployeesMock([
          { _id: '507f1f77bcf86cd799439031', fullName: 'Dược sĩ An', role: 'pharmacist', baseSalary: 7500000 },
          { _id: '507f1f77bcf86cd799439032', fullName: 'Dược sĩ Bình', role: 'pharmacist', baseSalary: 7500000 },
          { _id: '507f1f77bcf86cd799439033', fullName: 'Dược sĩ Bình', role: 'pharmacist', baseSalary: 7500000 },
        ]);
        mockInventoryClient.send.mockReturnValue(
          of({
            '507f1f77bcf86cd799439031': 100000000,
            '507f1f77bcf86cd799439032': 25000000,
          }),
        );

        await service.calculateMonthlyPayroll({
          branchId: 'BR-001',
          month: 12,
          year: 2026,
          requesterBranchId: 'BR-001',
          requesterRole: 'branch',
        });

        expect(mockInventoryClient.send).toHaveBeenCalledTimes(1);
        expect(mockInventoryClient.send).toHaveBeenCalledWith(
          'inventory.sale.revenue_by_staff',
          expect.objectContaining({
            branchId: 'BR-001',
            employees: [
              { empId: '507f1f77bcf86cd799439031', fullName: 'Dược sĩ An', isUniqueNameInBranch: true },
              { empId: '507f1f77bcf86cd799439032', fullName: 'Dược sĩ Bình', isUniqueNameInBranch: false },
              { empId: '507f1f77bcf86cd799439033', fullName: 'Dược sĩ Bình', isUniqueNameInBranch: false },
            ],
          }),
        );
        const saved = mockPayrollModel.findOneAndUpdate.mock.calls[0][1].$set;
        expect(saved.items[0].personalSalesRevenue).toBe(100000000);
        expect(saved.items[0].commissionAmount).toBe(1000000);
        expect(saved.items[1].commissionAmount).toBe(250000);
        expect(saved.items[2].commissionAmount).toBe(0);
      });
    });

    describe('[Boundary Values] Doanh số biên bằng 0 hoặc làm tròn đơn vị', () => {
      it('Trả về hoa hồng 0 khi inventory-service báo doanh số bằng 0', async () => {
        setupEmployeesMock([
          { _id: '507f1f77bcf86cd799439041', fullName: 'Dược sĩ Biên', role: 'pharmacist', baseSalary: 7500000 },
        ]);
        mockInventoryClient.send.mockReturnValue(of({ '507f1f77bcf86cd799439041': 0 }));

        await service.calculateMonthlyPayroll({
          branchId: 'BR-001',
          month: 1,
          year: 2026,
          requesterBranchId: 'BR-001',
          requesterRole: 'branch',
        });

        const saved = mockPayrollModel.findOneAndUpdate.mock.calls[0][1].$set;
        expect(saved.items[0].personalSalesRevenue).toBe(0);
        expect(saved.items[0].commissionAmount).toBe(0);
      });
    });

    describe('[Abnormal Values] Sự cố Kafka hoặc timeout từ inventory-service', () => {
      it('Không làm sập quá trình tính lương mà fallback hoa hồng về 0 khi Kafka inventory-service lỗi', async () => {
        setupEmployeesMock([
          { _id: '507f1f77bcf86cd799439051', fullName: 'Dược sĩ Dự Phòng', role: 'pharmacist', baseSalary: 7500000 },
        ]);
        mockInventoryClient.send.mockReturnValue(throwError(() => new Error('Kafka timeout')));

        await service.calculateMonthlyPayroll({
          branchId: 'BR-001',
          month: 2,
          year: 2026,
          requesterBranchId: 'BR-001',
          requesterRole: 'branch',
        });

        expect(mockPayrollModel.findOneAndUpdate).toHaveBeenCalled();
        const saved = mockPayrollModel.findOneAndUpdate.mock.calls[0][1].$set;
        expect(saved.items[0].personalSalesRevenue).toBe(0);
        expect(saved.items[0].commissionAmount).toBe(0);
      });
    });
  });
});
