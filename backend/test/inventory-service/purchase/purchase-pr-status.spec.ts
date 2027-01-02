/// <reference types="jest" />
import { RpcException } from '@nestjs/microservices';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PurchaseService } from '../../../apps/inventory-service/src/purchase/purchase.service';
import { UpdatePurchaseRequisitionStatusDto } from '../../../apps/api-gateway/src/dto/warehouse/purchase-requisition.dto';

describe('PurchaseRequisition Status & Rejection Reason (UC39-TC1/TC2)', () => {
  const createServiceWithPrModel = (mockDoc: any) => {
    const prModel: any = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(mockDoc),
      }),
    };
    const svc = Object.create(PurchaseService.prototype) as PurchaseService;
    (svc as any).prModel = prModel;
    return { svc, prModel };
  };

  describe('[Normal Values]', () => {
    it('lưu trạng thái REJECTED kèm rejectionReason vào DB', async () => {
      const mockDoc: any = {
        _id: '507f1f77bcf86cd799439011',
        status: 'SUBMITTED',
        rejectionReason: '',
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = createServiceWithPrModel(mockDoc);

      const res = await svc.updatePurchaseRequisitionStatus(
        '507f1f77bcf86cd799439011',
        'REJECTED',
        '  Kho vượt định mức ngân sách tháng  ',
      );

      expect(res.status).toBe('REJECTED');
      expect(res.rejectionReason).toBe('Kho vượt định mức ngân sách tháng');
      expect(mockDoc.save).toHaveBeenCalledTimes(1);
    });

    it('cho phép chuyển sang trạng thái hợp lệ OUT_OF_STOCK không cần lý do', async () => {
      const mockDoc: any = {
        _id: '507f1f77bcf86cd799439011',
        status: 'SUBMITTED',
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = createServiceWithPrModel(mockDoc);

      const res = await svc.updatePurchaseRequisitionStatus(
        '507f1f77bcf86cd799439011',
        'OUT_OF_STOCK',
      );

      expect(res.status).toBe('OUT_OF_STOCK');
      expect(mockDoc.save).toHaveBeenCalledTimes(1);
    });

    it('lưu approvedBy từ Gateway và đặt approvedAt khi chuyển sang APPROVED', async () => {
      const mockDoc: any = {
        _id: '507f1f77bcf86cd799439011',
        status: 'SUBMITTED',
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = createServiceWithPrModel(mockDoc);

      const res = await svc.updatePurchaseRequisitionStatus(
        '507f1f77bcf86cd799439011',
        'APPROVED',
        undefined,
        '  507f1f77bcf86cd799439099  ',
      );

      expect(res.status).toBe('APPROVED');
      expect(res.approvedBy).toBe('507f1f77bcf86cd799439099');
      expect(res.approvedAt).toBeInstanceOf(Date);
    });

    it('không ghi đè rejectionReason khi chuyển sang trạng thái khác REJECTED', async () => {
      const mockDoc: any = {
        _id: '507f1f77bcf86cd799439011',
        status: 'SUBMITTED',
        rejectionReason: '',
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = createServiceWithPrModel(mockDoc);

      const res = await svc.updatePurchaseRequisitionStatus(
        '507f1f77bcf86cd799439011',
        'APPROVED',
        'Lý do giả mạo',
        '507f1f77bcf86cd799439099',
      );

      expect(res.status).toBe('APPROVED');
      expect(res.rejectionReason).toBe('');
    });

    it('DTO hợp lệ với REJECTED + rejectionReason hoặc WAREHOUSE_SUBMITTED + warehouseSubmittedBy', async () => {
      const dto1 = plainToInstance(UpdatePurchaseRequisitionStatusDto, {
        status: 'REJECTED',
        rejectionReason: 'Hết hạn mức',
      });
      const dto2 = plainToInstance(UpdatePurchaseRequisitionStatusDto, {
        status: 'WAREHOUSE_SUBMITTED',
        warehouseSubmittedBy: 'Thủ Kho',
      });
      expect(await validate(dto1)).toHaveLength(0);
      expect(await validate(dto2)).toHaveLength(0);
    });
  });

  describe('[Boundary Values]', () => {
    it('chấp nhận rejectionReason đúng 500 ký tự và cắt khoảng trắng dư', async () => {
      const mockDoc: any = {
        _id: '507f1f77bcf86cd799439011',
        status: 'SUBMITTED',
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = createServiceWithPrModel(mockDoc);
      const exact500 = 'a'.repeat(500);

      const res = await svc.updatePurchaseRequisitionStatus(
        '507f1f77bcf86cd799439011',
        'REJECTED',
        exact500,
      );

      expect(res.rejectionReason).toHaveLength(500);
    });

    it('bỏ qua rejectionReason chỉ gồm khoảng trắng, không ghi đè lý do cũ', async () => {
      const mockDoc: any = {
        _id: '507f1f77bcf86cd799439011',
        status: 'REJECTED',
        rejectionReason: 'Lý do cũ',
        save: jest.fn().mockResolvedValue(true),
      };
      const { svc } = createServiceWithPrModel(mockDoc);

      await svc.updatePurchaseRequisitionStatus(
        '507f1f77bcf86cd799439011',
        'REJECTED',
        '   ',
      );

      expect(mockDoc.rejectionReason).toBe('Lý do cũ');
    });
  });

  describe('[Abnormal Values]', () => {
    it('trả RpcException statusCode 400 khi status không thuộc enum hợp lệ', async () => {
      const { svc, prModel } = createServiceWithPrModel(null);

      try {
        await svc.updatePurchaseRequisitionStatus('507f1f77bcf86cd799439011', 'INVALID_STATUS');
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 400 });
        expect(prModel.findById).not.toHaveBeenCalled();
      }
    });

    it('trả RpcException statusCode 404 khi không tìm thấy PR', async () => {
      const { svc } = createServiceWithPrModel(null);

      try {
        await svc.updatePurchaseRequisitionStatus('507f1f77bcf86cd799439011', 'REJECTED', 'Test');
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 404 });
      }
    });

    it('DTO chặn status rác, rejectionReason vượt 500 ký tự và trường approvedBy từ client', async () => {
      const badStatus = plainToInstance(UpdatePurchaseRequisitionStatusDto, {
        status: 'HACKED',
      });
      const tooLong = plainToInstance(UpdatePurchaseRequisitionStatusDto, {
        status: 'REJECTED',
        rejectionReason: 'x'.repeat(501),
      });
      const spoofedApprover = plainToInstance(UpdatePurchaseRequisitionStatusDto, {
        status: 'APPROVED',
        approvedBy: 'fake-admin-id',
      });
      expect((await validate(badStatus)).length).toBeGreaterThan(0);
      expect((await validate(tooLong)).length).toBeGreaterThan(0);
      expect(
        (await validate(spoofedApprover, { whitelist: true, forbidNonWhitelisted: true })).length,
      ).toBeGreaterThan(0);
    });
  });
});
