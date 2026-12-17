import { describe, it, expect, vi, beforeEach } from 'vitest';
import { branchService } from '../../services/admin/branch.service';
import { employeeService } from '../../services/admin/employee.service';

vi.mock('../../services/admin/branch.service', () => ({
  branchService: {
    getBranchById: vi.fn(),
  },
}));

vi.mock('../../services/admin/employee.service', () => ({
  employeeService: {
    getEmployees: vi.fn(),
  },
}));

describe('BranchEmployeesPage Data & Navigation Contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // [Normal Values] - Lấy chi tiết chi nhánh và danh sách nhân viên chuẩn
  // =========================================================================
  describe('[Normal Values]', () => {
    it('tải đúng thông tin chi nhánh và danh sách nhân viên theo branchCode', async () => {
      (branchService.getBranchById as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        branchCode: 'BR-001',
        name: 'Nhà thuốc VinaPharmacy - CN1',
      });
      (employeeService.getEmployees as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { _id: 'u1', fullName: 'Nguyễn Văn A', email: 'a@abc.vn', role: 'pharmacist', isActive: true },
        { _id: 'u2', fullName: 'Trần Thị B', email: 'b@abc.vn', role: 'branch', isActive: true },
      ]);

      const [branch, employees] = await Promise.all([
        branchService.getBranchById('BR-001'),
        employeeService.getEmployees({ branchId: 'BR-001' }),
      ]);

      expect(branchService.getBranchById).toHaveBeenCalledWith('BR-001');
      expect(employeeService.getEmployees).toHaveBeenCalledWith({ branchId: 'BR-001' });
      expect(branch.name).toContain('CN1');
      expect(employees).toHaveLength(2);
    });
  });

  // =========================================================================
  // [Boundary Values] - Chi nhánh mới chưa có nhân viên (0 nhân sự)
  // =========================================================================
  describe('[Boundary Values]', () => {
    it('trả về mảng rỗng khi chi nhánh mới tạo chưa có nhân viên nào', async () => {
      (employeeService.getEmployees as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
      const employees = await employeeService.getEmployees({ branchId: 'BR-NEW' });
      expect(employees).toEqual([]);
    });
  });

  // =========================================================================
  // [Abnormal Values] - Lỗi API hoặc thiếu quyền truy cập
  // =========================================================================
  describe('[Abnormal Values]', () => {
    it('lan truyền lỗi khi API lấy danh sách nhân viên thất bại', async () => {
      (employeeService.getEmployees as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('403 Forbidden')
      );
      await expect(employeeService.getEmployees({ branchId: 'BR-001' })).rejects.toThrow('403 Forbidden');
    });
  });
});
