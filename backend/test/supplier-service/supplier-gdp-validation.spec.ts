/// <reference types="jest" />
import { BadRequestException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { SupplierServiceService } from '../../apps/supplier-service/src/supplier-service.service';
import { CreateSupplierDto, UpdateSupplierDto } from '../../apps/api-gateway/src/dto/warehouse/supplier.dto';

describe('Supplier GDP Active Guard & DTO Validation (UC50-TC1)', () => {
  const isoDateOffset = (days: number) => {
    const now = new Date();
    const utc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
    return utc.toISOString().split('T')[0];
  };

  const makeMockService = (existingDoc?: any) => {
    const savedDocs: any[] = [];
    const model: any = jest.fn().mockImplementation((payload: any) => ({
      ...payload,
      save: jest.fn().mockImplementation(async () => {
        savedDocs.push(payload);
        return payload;
      }),
    }));
    model.findById = jest.fn().mockImplementation(() => {
      const result = existingDoc ?? null;
      const promise: any = Promise.resolve(result);
      promise.exec = jest.fn().mockResolvedValue(result);
      return promise;
    });
    model.findByIdAndUpdate = jest.fn().mockReturnValue({
      exec: jest.fn().mockImplementation(async () => ({ ...existingDoc, updated: true })),
    });
    const service = new SupplierServiceService(model);
    return { service, model, savedDocs };
  };

  describe('[Normal Values]', () => {
    it('cho phép tạo NCC ACTIVE với chứng nhận GDP còn hạn', async () => {
      const { service, savedDocs } = makeMockService();
      const res = await service.create({
        name: 'NCC Test Hợp Lệ',
        gdp_certificate_number: 'GDP-001',
        gdp_expiry_date: isoDateOffset(365),
        status: 'ACTIVE',
      });
      expect(res.status).toBe('ACTIVE');
      expect(savedDocs).toHaveLength(1);
    });

    it('vẫn cho phép chuyển NCC ACTIVE đã hết hạn GDP sang INACTIVE', async () => {
      const expiredExisting = {
        _id: '507f1f77bcf86cd799439011',
        name: 'NCC Hết Hạn',
        status: 'ACTIVE',
        gdp_expiry_date: new Date(isoDateOffset(-10)),
      };
      const { service, model } = makeMockService(expiredExisting);
      await service.update('507f1f77bcf86cd799439011', { status: 'INACTIVE' });
      expect(model.findByIdAndUpdate).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        { $set: { status: 'INACTIVE' } },
        { new: true, runValidators: true },
      );
    });

    it('cho phép tạo NCC hết hạn GDP nếu ở trạng thái INACTIVE', async () => {
      const { service } = makeMockService();
      const res = await service.create({
        name: 'NCC Ngưng Hoạt Động',
        gdp_certificate_number: 'GDP-002',
        gdp_expiry_date: isoDateOffset(-5),
        status: 'INACTIVE',
      });
      expect(res.status).toBe('INACTIVE');
    });
  });

  describe('[Boundary Values]', () => {
    it('cho phép tạo NCC ACTIVE khi gdp_expiry_date đúng ngày hôm nay (UTC)', async () => {
      const { service } = makeMockService();
      const res = await service.create({
        name: 'NCC Hết Hạn Hôm Nay',
        gdp_certificate_number: 'GDP-003',
        gdp_expiry_date: isoDateOffset(0),
        status: 'ACTIVE',
      });
      expect(res.status).toBe('ACTIVE');
    });

    it('chặn tạo NCC ACTIVE khi gdp_expiry_date là ngày hôm qua (UTC)', async () => {
      const { service } = makeMockService();
      try {
        await service.create({
          name: 'NCC Hết Hạn Hôm Qua',
          gdp_certificate_number: 'GDP-004',
          gdp_expiry_date: isoDateOffset(-1),
        });
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 400 });
      }
    });

    it('validateSupplierForOrder đồng bộ đầu ngày UTC: cho phép hết hạn hôm nay, chặn hôm qua', async () => {
      const todaySupplier = {
        _id: '507f1f77bcf86cd799439011',
        status: 'ACTIVE',
        gdp_expiry_date: new Date(isoDateOffset(0)),
      };
      const yesterdaySupplier = {
        _id: '507f1f77bcf86cd799439012',
        status: 'ACTIVE',
        gdp_expiry_date: new Date(isoDateOffset(-1)),
      };

      const { service: okService } = makeMockService(todaySupplier);
      await expect(okService.validateSupplierForOrder('507f1f77bcf86cd799439011')).resolves.toBe(true);

      const { service: expiredService } = makeMockService(yesterdaySupplier);
      await expect(expiredService.validateSupplierForOrder('507f1f77bcf86cd799439012')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('[Abnormal Values]', () => {
    it('chặn cập nhật NCC đã hết hạn GDP lên ACTIVE với statusCode 400', async () => {
      const expiredInactive = {
        _id: '507f1f77bcf86cd799439011',
        name: 'NCC Hết Hạn',
        status: 'INACTIVE',
        gdp_expiry_date: new Date(isoDateOffset(-30)),
      };
      const { service, model } = makeMockService(expiredInactive);
      try {
        await service.update('507f1f77bcf86cd799439011', { status: 'ACTIVE' });
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 400 });
        expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
      }
    });

    it('trả 404 khi cập nhật NCC không tồn tại', async () => {
      const { service } = makeMockService(null);
      try {
        await service.update('507f1f77bcf86cd799439011', { contact_info: '0909' });
        fail('Phải ném RpcException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(RpcException);
        expect(err.getError()).toMatchObject({ statusCode: 404 });
      }
    });

    it('DTO chặn status rác, creditLimit âm, paymentTermDays âm và chuỗi toàn khoảng trắng', async () => {
      const badCreate = plainToInstance(CreateSupplierDto, {
        name: 'Bad Sup',
        gdp_certificate_number: 'GDP-X',
        gdp_expiry_date: 'not-a-date',
        creditLimit: -100,
      });
      const whitespaceCreate = plainToInstance(CreateSupplierDto, {
        name: '   ',
        gdp_certificate_number: '   ',
        gdp_expiry_date: isoDateOffset(10),
      });
      const badUpdate = plainToInstance(UpdateSupplierDto, {
        status: 'HACKED',
        paymentTermDays: -30,
      });
      expect((await validate(badCreate)).length).toBeGreaterThan(0);
      expect((await validate(whitespaceCreate)).length).toBeGreaterThanOrEqual(2);
      expect((await validate(badUpdate)).length).toBeGreaterThan(0);
    });
  });
});
