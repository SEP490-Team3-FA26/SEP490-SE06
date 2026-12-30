// hr.controller.spec.ts - Kiểm thử HrController chuẩn WDP301/SEP490
// Tuân thủ Test-Coupled Mandate: phân chia rõ 3 nhóm [Normal Values], [Boundary Values], [Abnormal Values]
// Chú thích mã nguồn: Tiếng Việt 100%

import { Test, TestingModule } from '@nestjs/testing';
import { HrController } from '../../../apps/api-gateway/src/controllers/branch/hr.controller';
import { CloudinaryStorageService } from '../../../apps/api-gateway/src/modules/storage/cloudinary-storage.service';
import { of } from 'rxjs';

describe('HrController', () => {
  let controller: HrController;

  const mockKafkaUserClient = {
    send: jest.fn(),
    emit: jest.fn(),
    subscribeToResponseOf: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
  };

  const mockKafkaOrderClient = {
    send: jest.fn(),
    emit: jest.fn(),
    subscribeToResponseOf: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
  };

  const mockCloudinaryService = {
    uploadImage: jest.fn().mockResolvedValue({ secure_url: 'https://cloudinary.com/test.jpg' }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HrController],
      providers: [
        { provide: 'USER_SERVICE', useValue: mockKafkaUserClient },
        { provide: 'ORDER_SERVICE', useValue: mockKafkaOrderClient },
        { provide: CloudinaryStorageService, useValue: mockCloudinaryService },
      ],
    }).compile();

    controller = module.get<HrController>(HrController);
  });

  describe('getColleagues', () => {
    // =========================================================================
    // 1. [Normal Values] - Luồng nghiệp vụ chuẩn, thành công
    // =========================================================================
    it('T-HR-01: [Normal Values] Lấy danh sách đồng nghiệp cùng chi nhánh thành công, tự động loại bỏ chính user', async () => {
      const mockEmployees = [
        { _id: 'emp-01', fullName: 'DS. Lê Hải Yến', role: 'pharmacist', branchId: 'BR-001' },
        { _id: 'emp-02', fullName: 'DS. Nguyễn Văn An', role: 'pharmacist', branchId: 'BR-001' },
        { _id: 'current-user-id', fullName: 'Tôi (Người Đăng Nhập)', role: 'pharmacist', branchId: 'BR-001' },
      ];
      mockKafkaUserClient.send.mockReturnValue(of(mockEmployees));

      const req = { user: { sub: 'current-user-id', branchId: 'BR-001' } };
      const result = await controller.getColleagues(req);

      expect(mockKafkaUserClient.send).toHaveBeenCalledWith('user.admin.employee.list', { branchId: 'BR-001' });
      expect(result).toHaveLength(2);
      expect(result.some((c: any) => c._id === 'current-user-id')).toBe(false);
      expect(result[0]._id).toBe('emp-01');
      expect(result[1]._id).toBe('emp-02');
    });

    it('T-HR-02: [Normal Values] Lấy số lượng thông báo HR chưa đọc của user', async () => {
      mockKafkaUserClient.send.mockReturnValue(of({ count: 5 }));

      const req = { user: { sub: 'emp-01' } };
      const result = await controller.unreadCount(req);

      expect(mockKafkaUserClient.send).toHaveBeenCalledWith('hr.notification.unread_count', { userId: 'emp-01' });
      expect(result).toEqual({ count: 5 });
    });

    // =========================================================================
    // 2. [Boundary Values] - Giá trị biên, rỗng, 1 phần tử, fallback toàn hệ thống
    // =========================================================================
    it('T-HR-03: [Boundary Values] Khi chi nhánh chỉ có 1 nhân viên (chính user), KHÔNG fallback lộ nhân sự chi nhánh khác', async () => {
      mockKafkaUserClient.send.mockReturnValueOnce(
        of([{ _id: 'only-me', fullName: 'Chính Tôi', role: 'pharmacist', branchId: 'BR-001' }]),
      );

      const req = { user: { sub: 'only-me', branchId: 'BR-001' } };
      const result = await controller.getColleagues(req);

      expect(mockKafkaUserClient.send).toHaveBeenCalledTimes(1);
      expect(mockKafkaUserClient.send).toHaveBeenCalledWith('user.admin.employee.list', { branchId: 'BR-001' });
      expect(result).toEqual([]);
    });

    it('T-HR-04: [Boundary Values] Khi user không có branchId (null/undefined), gọi trực tiếp toàn chuỗi', async () => {
      mockKafkaUserClient.send.mockReturnValue(
        of([
          { _id: 'director-1', fullName: 'Giám Đốc', role: 'director' },
          { _id: 'emp-01', fullName: 'DS. Lê Hải Yến', role: 'pharmacist' },
        ])
      );

      const req = { user: { sub: 'director-1', branchId: undefined } };
      const result = await controller.getColleagues(req);

      expect(mockKafkaUserClient.send).toHaveBeenCalledWith('user.admin.employee.list', {});
      expect(result).toHaveLength(1);
      expect(result[0]._id).toBe('emp-01');
    });

    it('T-HR-05: [Boundary Values] Khi cả chi nhánh và toàn hệ thống đều rỗng, trả về mảng rỗng an toàn', async () => {
      mockKafkaUserClient.send.mockReturnValue(of([]));

      const req = { user: { sub: 'user-alone', branchId: 'BR-EMPTY' } };
      const result = await controller.getColleagues(req);

      expect(result).toEqual([]);
    });

    // =========================================================================
    // 3. [Abnormal Values] - Dữ liệu dị thường, bọc object { data: [...] }, null
    // =========================================================================
    it('T-HR-06: [Abnormal Values] Xử lý an toàn khi Kafka trả về bọc object { data: [...] } thay vì mảng trực tiếp', async () => {
      mockKafkaUserClient.send.mockReturnValue(
        of({
          data: [
            { id: 'emp-99', fullName: 'DS. Phạm Thị Thảo', role: 'pharmacist' },
            { id: 'user-caller', fullName: 'Người Gọi', role: 'pharmacist' },
          ],
        })
      );

      const req = { user: { id: 'user-caller', branchId: 'BR-001' } };
      const result = await controller.getColleagues(req);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('emp-99');
    });

    it('T-HR-07: [Abnormal Values] Xử lý an toàn khi Kafka trả về null/undefined', async () => {
      mockKafkaUserClient.send.mockReturnValue(of(null));

      const req = { user: { sub: 'user-err' } };
      const result = await controller.getColleagues(req);

      expect(result).toEqual([]);
    });
  });

  // =========================================================================
  // KIỂM THỬ CHỐNG GIẢ MẠO ...data (#9) & KHÓA CHI NHÁNH DUYỆT ĐỔI CA (#34)
  // =========================================================================
  describe('Cross-branch & identity spoofing protection (#9, #34)', () => {
    it('[Normal Values] managerRespond chuyển tiếp managerBranchId và managerRole từ JWT', async () => {
      mockKafkaUserClient.send.mockReturnValue(of({ status: 'approved' }));
      const req = { user: { sub: 'mgr-1', branchId: 'BR-001', role: 'branch' } };
      await controller.managerRespond(req, '507f1f77bcf86cd799439011', { response: 'approved' });
      expect(mockKafkaUserClient.send).toHaveBeenCalledWith('hr.swap.manager_respond', {
        swapId: '507f1f77bcf86cd799439011',
        managerId: 'mgr-1',
        managerBranchId: 'BR-001',
        managerRole: 'branch',
        response: 'approved',
        rejectReason: undefined,
      });
    });

    it('[Boundary Values] admin toàn chuỗi được truyền branchId đích khi tạo ca làm việc', async () => {
      mockKafkaUserClient.send.mockReturnValue(of({ ok: true }));
      const req = { user: { sub: 'admin-1', branchId: 'CENTRAL_WH', role: 'admin' } };
      await controller.createShift(req, { name: 'Ca Tối', branchId: 'BR-002' });
      expect(mockKafkaUserClient.send).toHaveBeenCalledWith(
        'hr.shift.create',
        expect.objectContaining({ name: 'Ca Tối', branchId: 'BR-002' }),
      );
    });

    it('[Abnormal Values] branch không thể giả mạo branchId/managerId/userId/employeeId qua ...data', async () => {
      mockKafkaUserClient.send.mockReturnValue(of({ ok: true }));
      const req = {
        user: { sub: 'real-u1', email: 'real@abc.vn', branchId: 'BR-001', role: 'branch' },
      };
      const validId = '507f1f77bcf86cd799439011';

      await controller.createShift(req, { name: 'Ca', branchId: 'BR-999' });
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.shift.create',
        expect.objectContaining({ branchId: 'BR-001' }),
      );

      await controller.updateShift(req, validId, { shiftId: 'spoof', branchId: 'BR-999' });
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.shift.update',
        expect.objectContaining({ shiftId: validId, branchId: 'BR-001' }),
      );

      await controller.upsertSchedule(req, { branchId: 'BR-999', managerId: 'spoof-mgr' });
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.schedule.upsert',
        expect.objectContaining({ branchId: 'BR-001', managerId: 'real-u1' }),
      );

      await controller.submitCertificate(req, { userId: 'spoof-u', branchId: 'BR-999' });
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.certificate.submit',
        expect.objectContaining({ userId: 'real-u1', branchId: 'BR-001' }),
      );

      await controller.updateCertificate(req, validId, { userId: 'spoof-u', certificateId: 'spoof' });
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.certificate.update',
        expect.objectContaining({ userId: 'real-u1', certificateId: validId }),
      );

      await controller.attendanceCheckIn(req, {
        latitude: 10.7,
        longitude: 106.6,
        employeeId: 'spoof-u',
        employeeEmail: 'spoof@x.com',
        branchId: 'BR-999',
      } as any);
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.attendance.check_in',
        expect.objectContaining({
          employeeId: 'real-u1',
          employeeEmail: 'real@abc.vn',
          branchId: 'BR-001',
        }),
      );

      await controller.attendanceCheckOut(req, {
        employeeId: 'spoof-u',
        employeeEmail: 'spoof@x.com',
        branchId: 'BR-999',
      } as any);
      expect(mockKafkaUserClient.send).toHaveBeenLastCalledWith(
        'hr.attendance.check_out',
        expect.objectContaining({
          employeeId: 'real-u1',
          employeeEmail: 'real@abc.vn',
          branchId: 'BR-001',
        }),
      );
    });
  });
});
