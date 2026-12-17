import api from '../core/api';

// Thông tin tổng quan trần token theo từng nhà cung cấp AI
export interface ProviderTokenSummary {
  provider: string;
  ceiling_tokens: number;
  used_tokens: number;
  remaining_tokens: number;
  usage_percent: number;
  requests: number;
  estimated_cost_usd: number;
  estimated_cost_vnd: number;
  live_rate_limit_tokens: number | null;
  live_rate_remaining_tokens: number | null;
  live_rate_reset: string | null;
}

export interface UserModelUsedItem {
  provider: string;
  model: string;
  requests: number;
  total_tokens: number;
}

// Thống kê tiêu thụ token theo từng tài khoản người dùng
export interface UserTokenUsageItem {
  user_id: string;
  user_name: string;
  user_role: string;
  branch_id: string | null;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  estimated_cost_vnd: number;
  model_count?: number;
  models_used?: UserModelUsedItem[];
  last_used_at: string | null;
}

export interface DailyTokenTrendItem {
  date: string;
  requests: number;
  success_requests?: number;
  error_requests?: number;
  success_rate?: number;
  error_429?: number;
  error_404?: number;
  error_5xx?: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface ModelUserBreakdownItem {
  user_id: string;
  user_name: string;
  user_role: string;
  requests: number;
  total_tokens: number;
  last_used_at: string | null;
}

export interface ModelTokenUsageItem {
  provider: string;
  model: string;
  category?: string;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  estimated_cost_vnd: number;
  last_used_at: string | null;
  rpm_used?: number;
  rpm_limit?: number;
  tpm_used?: number;
  tpm_limit?: number;
  rpd_used?: number;
  rpd_limit?: number;
  users: ModelUserBreakdownItem[];
}

export interface AiTokenSummaryResponse {
  period_days: number;
  usd_to_vnd_rate: number;
  totals: {
    total_requests: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
    estimated_cost_vnd: number;
    projected_monthly_cost_usd: number;
    projected_monthly_cost_vnd: number;
  };
  providers: ProviderTokenSummary[];
  by_model: ModelTokenUsageItem[];
  by_user: UserTokenUsageItem[];
  daily_trend: DailyTokenTrendItem[];
}

export interface AiTokenLogItem {
  provider: string;
  model: string;
  operation: string;
  status?: string;
  error_code?: number | null;
  error_type?: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  ceiling_tokens?: number;
  tokens_before?: number;
  tokens_deducted?: number;
  tokens_after?: number;
  estimated_cost_usd: number;
  rate_limit_limit_tokens: number | null;
  rate_limit_remaining_tokens: number | null;
  rate_limit_reset: string | null;
  user_id: string;
  user_name: string;
  user_role: string;
  branch_id: string | null;
  endpoint: string;
  created_at: string;
}

export interface AiTokenLogsResponse {
  items: AiTokenLogItem[];
  total: number;
  page: number;
  limit: number;
  total_pages: number;
}

export interface LiveProviderQuotaItem {
  provider: string;
  configured: boolean;
  key_masked?: string | null;
  status: string;
  http_status?: number;
  limit_requests?: string | null;
  remaining_requests?: string | null;
  limit_tokens?: string | null;
  remaining_tokens?: string | null;
  reset_tokens?: string | null;
  reset_requests?: string | null;
  balance_display?: string | null;
  available_models_count?: number;
  limit_usd?: number | null;
  remaining_usd?: number | null;
  usage_usd?: number | null;
  message: string;
}

export interface LiveProviderQuotaResponse {
  checked_at: string;
  triggered_by_user_id?: string;
  triggered_by_user_name?: string;
  triggered_by_user_role?: string;
  providers: LiveProviderQuotaItem[];
}

export interface QuotaPingHistoryResponse {
  items: LiveProviderQuotaResponse[];
  total: number;
  page: number;
  limit: number;
  total_pages: number;
}

export const aiTokenUsageService = {
  // Lấy thống kê trần token, chi phí dự báo và bảng xếp hạng người dùng
  async getSummary(days = 30): Promise<AiTokenSummaryResponse> {
    const res = await api.get('/api/prescriptions/admin/token-usage/summary', {
      params: { days },
    });
    return res.data?.data ?? res.data;
  },

  // Lấy nhật ký tiêu thụ token thực tế có phân trang
  async getLogs(params: {
    page?: number;
    limit?: number;
    provider?: string;
    userId?: string;
  }): Promise<AiTokenLogsResponse> {
    const res = await api.get('/api/prescriptions/admin/token-usage/logs', {
      params,
    });
    return res.data?.data ?? res.data;
  },

  // Ping trực tiếp server các nhà cung cấp để kiểm tra quota/số dư hiện tại
  async getLiveQuota(): Promise<LiveProviderQuotaResponse> {
    const res = await api.get('/api/prescriptions/admin/token-usage/live-quota');
    return res.data?.data ?? res.data;
  },

  // Truy xuất lịch sử các lần ping quota trực tiếp có phân trang
  async getPingHistory(page = 1, limit = 10): Promise<QuotaPingHistoryResponse> {
    const res = await api.get('/api/prescriptions/admin/token-usage/ping-history', {
      params: { page, limit },
    });
    return res.data?.data ?? res.data;
  },

  // Quét & đồng bộ lịch sử hội thoại AI trước đây vào nhật ký sử dụng
  async backfillHistory(): Promise<{
    scanned_messages: number;
    inserted: number;
    skipped_existing: number;
    distinct_users: number;
  }> {
    const res = await api.post('/api/prescriptions/admin/token-usage/backfill');
    return res.data?.data ?? res.data;
  },
};
