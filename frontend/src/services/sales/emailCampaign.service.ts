import api from '../core/api';

// ===================================================================
// Interfaces định nghĩa kiểu dữ liệu Email Marketing
// ===================================================================

export interface FeaturedProductData {
  productId?: string;
  name: string;
  imageUrl: string;
  originalPrice: number;
  salePrice: number;
  productUrl?: string;
}

export interface EmailCampaignData {
  _id?: string;
  title: string;
  subject: string;
  preheader?: string;
  bannerUrl: string;
  greetingText?: string;
  mainContentHtml: string;
  promotionId?: string;
  voucherCode?: string;
  discountSummary?: string;
  promotionStartDate?: string;
  promotionEndDate?: string;
  featuredProducts?: FeaturedProductData[];
  ctaButtonText?: string;
  ctaButtonUrl: string;
  termsAndConditions?: string;
  targetAudience?: 'ALL' | 'VIP';
  sendMode?: 'IMMEDIATE' | 'SCHEDULED';
  scheduledAt: string;
  status?: 'DRAFT' | 'SCHEDULED' | 'PROCESSING' | 'COMPLETED' | 'PARTIAL_FAILED' | 'CANCELLED';
  stats?: {
    totalRecipients: number;
    sentCount: number;
    failedCount: number;
    skippedCount?: number;
  };
  createdAt?: string;
}

export interface EmailCampaignPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedEmailCampaignsResponse {
  data: EmailCampaignData[];
  pagination: EmailCampaignPagination;
}

export interface CampaignStatsData {
  _id: string;
  title: string;
  status: string;
  scheduledAt: string;
  stats: {
    totalRecipients: number;
    sentCount: number;
    failedCount: number;
    skippedCount?: number;
  };
  realtimeStats: {
    sentCount: number;
    failedCount: number;
    pendingCount: number;
    skippedCount?: number;
  };
}

/**
 * Lọc chỉ giữ các trường được phép gửi lên DTO API Gateway (chặn lỗi forbidNonWhitelisted 400).
 */
function sanitizeCampaignPayload(data: Partial<EmailCampaignData>): Record<string, any> {
  const allowedKeys: Array<keyof EmailCampaignData> = [
    'title',
    'subject',
    'preheader',
    'bannerUrl',
    'greetingText',
    'mainContentHtml',
    'promotionId',
    'voucherCode',
    'discountSummary',
    'promotionStartDate',
    'promotionEndDate',
    'featuredProducts',
    'ctaButtonText',
    'ctaButtonUrl',
    'termsAndConditions',
    'targetAudience',
    'sendMode',
    'scheduledAt',
    'status',
  ];

  const clean: Record<string, any> = {};
  for (const key of allowedKeys) {
    const val = data[key];
    if (val === undefined) continue;
    // Chỉ cho phép gửi status DRAFT hoặc SCHEDULED từ giao diện tạo/sửa
    if (key === 'status' && val !== 'DRAFT' && val !== 'SCHEDULED') continue;
    clean[key] = val;
  }
  return clean;
}

export interface AsyncAcceptedResponse {
  status: string;
  message: string;
}

// ===================================================================
// Service layer cho Email Marketing Campaign
// Toàn bộ HTTP request đi qua API Gateway (/api/marketing/campaigns/email)
// ===================================================================
export const emailCampaignService = {
  /**
   * Lấy danh sách chiến dịch email có phân trang (mặc định limit 20, tối đa 100)
   */
  async getCampaigns(params?: {
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<PaginatedEmailCampaignsResponse> {
    const cleanParams: Record<string, any> = {
      page: params?.page ?? 1,
      limit: Math.min(Math.max(params?.limit ?? 20, 1), 100),
    };
    if (params?.status && params.status !== 'ALL') {
      cleanParams.status = params.status;
    }

    const response = await api.get('/api/marketing/campaigns/email', { params: cleanParams });
    const raw = response.data;

    if (Array.isArray(raw)) {
      return {
        data: raw,
        pagination: {
          page: cleanParams.page,
          limit: cleanParams.limit,
          total: raw.length,
          totalPages: raw.length > 0 ? 1 : 0,
        },
      };
    }

    const list = Array.isArray(raw?.data) ? raw.data : [];
    return {
      data: list,
      pagination: raw?.pagination || {
        page: cleanParams.page,
        limit: cleanParams.limit,
        total: list.length,
        totalPages: list.length > 0 ? 1 : 0,
      },
    };
  },

  /**
   * Lấy chi tiết 1 chiến dịch email theo ID
   */
  async getCampaignById(id: string): Promise<EmailCampaignData> {
    const response = await api.get(`/api/marketing/campaigns/email/${id}`);
    return response.data;
  },

  /**
   * Tạo chiến dịch email mới (DRAFT hoặc SCHEDULED)
   * Trả về chiến dịch đã lưu vào DB (không phải 202 Accepted — lưu đồng bộ)
   */
  async createCampaign(data: Omit<EmailCampaignData, '_id' | 'status' | 'stats' | 'createdAt'>): Promise<EmailCampaignData> {
    const response = await api.post('/api/marketing/campaigns/email', sanitizeCampaignPayload(data));
    return response.data;
  },

  /**
   * Cập nhật thông tin chiến dịch email
   */
  async updateCampaign(id: string, data: Partial<EmailCampaignData>): Promise<EmailCampaignData> {
    const response = await api.put(`/api/marketing/campaigns/email/${id}`, sanitizeCampaignPayload(data));
    return response.data;
  },

  /**
   * Kích hoạt gửi ngay hoặc Retry chiến dịch PARTIAL_FAILED
   * Trả về 202 Accepted — Kafka Event bất đồng bộ
   */
  async triggerCampaign(id: string): Promise<AsyncAcceptedResponse> {
    const response = await api.post(`/api/marketing/campaigns/email/${id}/trigger`);
    return response.data;
  },

  /**
   * Gửi email thử nghiệm tới 1 địa chỉ bất kỳ để Admin preview
   */
  async sendTestEmail(id: string, testEmail: string): Promise<{ success: boolean; messageId?: string }> {
    const response = await api.post(`/api/marketing/campaigns/email/${id}/send-test`, {
      testEmail,
    });
    return response.data;
  },

  /**
   * Lấy thống kê tiến độ gửi real-time của chiến dịch
   * Dùng để hiển thị Progress Bar & số liệu
   */
  async getCampaignStats(id: string): Promise<CampaignStatsData> {
    const response = await api.get(`/api/marketing/campaigns/email/${id}/stats`);
    return response.data;
  },

  /**
   * Hủy lịch phát tán chiến dịch email (SCHEDULED -> CANCELLED)
   */
  async cancelCampaign(id: string): Promise<EmailCampaignData> {
    const response = await api.post(`/api/marketing/campaigns/email/${id}/cancel`);
    return response.data;
  },

  /**
   * Xóa chiến dịch Email Newsletter vĩnh viễn
   */
  async deleteCampaign(id: string): Promise<{ success: boolean; message: string }> {
    const response = await api.delete(`/api/marketing/campaigns/email/${id}`);
    return response.data;
  },
};
