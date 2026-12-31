/// <reference types="jest" />
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import { MarketingCampaignController } from '../../../apps/api-gateway/src/controllers/admin-director/marketing-campaign.controller';
import {
  CreateEmailCampaignGatewayDto,
  EmailCampaignStatusDto,
  ListEmailCampaignQueryDto,
  SendTestEmailGatewayDto,
  UpdateEmailCampaignGatewayDto,
} from '../../../apps/api-gateway/src/dto/admin-director/email-campaign.dto';
import { ROLES_KEY } from '../../../apps/api-gateway/src/core/decorators/roles.decorator';

/**
 * =========================================================================
 * BÀI KIỂM THỬ: MarketingCampaignController (Đợt 2)
 * - Phân trang GET /api/marketing/campaigns/email
 * - ValidationPipe DTO (tạo/sửa/query status/send-test)
 * - Cache Redis TTL 300_000 ms & Cache Eviction khi sửa/hủy/xóa
 * - RBAC metadata cho role admin / director / head_branch
 * =========================================================================
 */
describe('MarketingCampaignController - Wave 2 Pagination, DTO & Cache Suite', () => {
  const VALID_ID = '6b0ee7bd576605ddf44c11fe';
  let controller: MarketingCampaignController;
  let mockOrderClient: any;
  let mockUserClient: any;
  let mockCache: { get: jest.Mock; set: jest.Mock; del: jest.Mock };

  const validationPipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  beforeEach(() => {
    mockOrderClient = {
      send: jest.fn(),
      emit: jest.fn(),
      subscribeToResponseOf: jest.fn(),
    };
    mockUserClient = {
      send: jest.fn(),
      emit: jest.fn(),
      subscribeToResponseOf: jest.fn(),
    };
    mockCache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    controller = new MarketingCampaignController(
      mockOrderClient,
      mockUserClient,
      mockCache as any,
    );
  });

  describe('[Normal Values] Phân trang, DTO hợp lệ & Cache-Aside TTL 300_000 ms', () => {
    it('Nên khai báo RBAC cho phép admin, director, head_branch ở cấp class', () => {
      const roles = Reflect.getMetadata(ROLES_KEY, MarketingCampaignController);
      expect(roles).toEqual(expect.arrayContaining(['admin', 'director', 'head_branch']));
    });

    it('listEmailCampaigns truyền đúng tham số phân trang mặc định (page=1, limit=20) qua Kafka', async () => {
      const expected = { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } };
      mockUserClient.send.mockReturnValue(of(expected));

      const res = await controller.listEmailCampaigns({});

      expect(mockUserClient.send).toHaveBeenCalledWith('email.campaign.get.all', {
        status: undefined,
        page: 1,
        limit: 20,
      });
      expect(res).toEqual(expected);
    });

    it('getEmailCampaignById cache miss phải lưu vào Redis với TTL đúng 300_000 ms (5 phút)', async () => {
      const campaign = { _id: VALID_ID, title: 'Tri ân Hội viên' };
      mockCache.get.mockResolvedValue(null);
      mockUserClient.send.mockReturnValue(of(campaign));

      const res = await controller.getEmailCampaignById(VALID_ID);

      expect(res).toEqual(campaign);
      expect(mockCache.set).toHaveBeenCalledWith(`email:campaign:${VALID_ID}`, campaign, 300_000);
    });

    it('updateEmailCampaign, cancelEmailCampaign, deleteEmailCampaign đều phải xóa cache Redis', async () => {
      mockUserClient.send.mockReturnValue(of({ ok: true }));

      await controller.updateEmailCampaign(VALID_ID, { title: 'Mới' });
      await controller.cancelEmailCampaign(VALID_ID);
      await controller.deleteEmailCampaign(VALID_ID);

      expect(mockCache.del).toHaveBeenCalledTimes(3);
      expect(mockCache.del).toHaveBeenNthCalledWith(1, `email:campaign:${VALID_ID}`);
      expect(mockCache.del).toHaveBeenNthCalledWith(2, `email:campaign:${VALID_ID}`);
      expect(mockCache.del).toHaveBeenNthCalledWith(3, `email:campaign:${VALID_ID}`);
    });

    it('CreateEmailCampaignGatewayDto chấp nhận payload hợp lệ', async () => {
      const parsed = await validationPipe.transform(
        {
          title: 'Sale Cuối Năm',
          subject: 'Giảm 20%',
          bannerUrl: 'https://abcpharmacy.store/banner.jpg',
          mainContentHtml: '<p>Nội dung</p>',
          ctaButtonUrl: 'https://abcpharmacy.store/',
          status: 'DRAFT',
          scheduledAt: '2026-12-31T10:00:00.000Z',
        },
        { type: 'body', metatype: CreateEmailCampaignGatewayDto },
      );

      expect(parsed.status).toBe(EmailCampaignStatusDto.DRAFT);
    });
  });

  describe('[Boundary Values] Cache hit, chuỗi rỗng tùy chọn & giới hạn phân trang', () => {
    it('getEmailCampaignById cache hit không gọi sang Kafka', async () => {
      const cached = { _id: VALID_ID, title: 'Từ cache' };
      mockCache.get.mockResolvedValue(cached);

      const res = await controller.getEmailCampaignById(VALID_ID);

      expect(res).toEqual(cached);
      expect(mockUserClient.send).not.toHaveBeenCalled();
    });

    it('UpdateEmailCampaignGatewayDto chuyển chuỗi rỗng promotionEndDate thành undefined', async () => {
      const parsed = await validationPipe.transform(
        { title: 'Cập nhật', promotionEndDate: '' },
        { type: 'body', metatype: UpdateEmailCampaignGatewayDto },
      );

      expect(parsed.promotionEndDate).toBeUndefined();
    });

    it('ListEmailCampaignQueryDto chấp nhận status=ALL (normalize undefined) và biên limit=100', async () => {
      const parsed = await validationPipe.transform(
        { status: 'ALL', page: '2', limit: '100' },
        { type: 'query', metatype: ListEmailCampaignQueryDto },
      );

      expect(parsed.status).toBeUndefined();
      expect(parsed.page).toBe(2);
      expect(parsed.limit).toBe(100);
    });
  });

  describe('[Abnormal Values] Chặn status sai, Mass Assignment & dữ liệu dị thường (400)', () => {
    it('ListEmailCampaignQueryDto từ chối status sai enum với HTTP 400', async () => {
      await expect(
        validationPipe.transform(
          { status: 'FAKE_STATUS' },
          { type: 'query', metatype: ListEmailCampaignQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('ListEmailCampaignQueryDto từ chối limit > 100 và page < 1 với HTTP 400', async () => {
      await expect(
        validationPipe.transform(
          { limit: '101' },
          { type: 'query', metatype: ListEmailCampaignQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validationPipe.transform(
          { page: '0' },
          { type: 'query', metatype: ListEmailCampaignQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('CreateEmailCampaignGatewayDto chặn tự gán status=COMPLETED và field lạ (Mass Assignment)', async () => {
      await expect(
        validationPipe.transform(
          {
            title: 'Hack',
            subject: 'Hack',
            bannerUrl: 'https://abcpharmacy.store/b.jpg',
            mainContentHtml: '<p>x</p>',
            ctaButtonUrl: 'https://abcpharmacy.store/',
            status: 'COMPLETED',
            scheduledAt: '2026-12-31T10:00:00.000Z',
          },
          { type: 'body', metatype: CreateEmailCampaignGatewayDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validationPipe.transform(
          {
            title: 'Hack',
            subject: 'Hack',
            bannerUrl: 'https://abcpharmacy.store/b.jpg',
            mainContentHtml: '<p>x</p>',
            ctaButtonUrl: 'https://abcpharmacy.store/',
            scheduledAt: '2026-12-31T10:00:00.000Z',
            stats: { sentCount: 999 },
          },
          { type: 'body', metatype: CreateEmailCampaignGatewayDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('SendTestEmailGatewayDto từ chối email sai định dạng với HTTP 400', async () => {
      await expect(
        validationPipe.transform(
          { testEmail: 'not-an-email' },
          { type: 'body', metatype: SendTestEmailGatewayDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
