import { Logger } from '@nestjs/common';
import { UserService } from '../../apps/user-service/src/user-service.service';

describe('UserService - toggleBanEmployee', () => {
  let service: UserService;
  let userModelMock: {
    findById: jest.Mock;
    findByIdAndUpdate: jest.Mock;
  };

  beforeEach(() => {
    userModelMock = {
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };
    service = Object.create(UserService.prototype);
    (service as any).userModel = userModelMock;
    (service as any).logger = new Logger('UserServiceTest');
  });

  describe('[Normal Values]', () => {
    it('nên khóa tài khoản bằng findByIdAndUpdate($set) thay vì save() để không bị lỗi validate email cũ', async () => {
      const saveSpy = jest.fn().mockRejectedValue(new Error('ValidationError: email invalid'));
      userModelMock.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          email: 'legacy-invalid-email',
          role: 'pharmacist',
          branchId: 'BR_Q1',
          isActive: true,
          isBranchPIC: false,
          save: saveSpy,
        }),
      });
      userModelMock.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          toObject: () => ({
            _id: '507f1f77bcf86cd799439011',
            email: 'legacy-invalid-email',
            isActive: false,
            passwordHash: 'secret-hash',
          }),
        }),
      });

      const res: any = await service.toggleBanEmployee('507f1f77bcf86cd799439011', 'admin');

      expect(saveSpy).not.toHaveBeenCalled();
      expect(userModelMock.findByIdAndUpdate).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        { $set: { isActive: false } },
        { new: true },
      );
      expect(res.isActive).toBe(false);
      expect(res.passwordHash).toBeUndefined();
    });
  });

  describe('[Boundary Values]', () => {
    it('nên trả về 404 khi bản ghi bị xóa ngay trước lúc cập nhật findByIdAndUpdate', async () => {
      userModelMock.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          role: 'pharmacist',
          branchId: 'BR_Q1',
          isActive: false,
          isBranchPIC: false,
        }),
      });
      userModelMock.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      const res: any = await service.toggleBanEmployee('507f1f77bcf86cd799439011', 'admin');
      expect(res).toMatchObject({ error: true, statusCode: 404 });
    });

    it('nên chặn 400 nếu cố khóa dược sĩ đang là PTCM đang hoạt động', async () => {
      userModelMock.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          role: 'pharmacist',
          branchId: 'BR_Q1',
          isActive: true,
          isBranchPIC: true,
        }),
      });

      const res: any = await service.toggleBanEmployee('507f1f77bcf86cd799439011', 'admin');
      expect(res).toMatchObject({ error: true, statusCode: 400 });
      expect(userModelMock.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('[Abnormal Values]', () => {
    it('nên chặn 403 khi branch cố khóa nhân viên thuộc chi nhánh khác (IDOR)', async () => {
      userModelMock.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          role: 'pharmacist',
          branchId: 'BR_Q3',
          isActive: true,
          isBranchPIC: false,
        }),
      });

      const res: any = await service.toggleBanEmployee('507f1f77bcf86cd799439011', 'branch', 'BR_Q1');
      expect(res).toMatchObject({ error: true, statusCode: 403 });
      expect(userModelMock.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('nên chặn 403 khi người không phải admin cố khóa tài khoản admin', async () => {
      userModelMock.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          role: 'admin',
          isActive: true,
          isBranchPIC: false,
        }),
      });

      const res: any = await service.toggleBanEmployee('507f1f77bcf86cd799439011', 'director');
      expect(res).toMatchObject({ error: true, statusCode: 403 });
      expect(userModelMock.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });
});
