import api from '../core/api';
import { API_ENDPOINTS } from '../../constants/apiEndpoints';

export interface RecommendedMedicine {
  _id: string;
  name: string;
  price: number;
  image?: string;
  category?: string;
  drug_classification?: string;
  stock?: number;
  unit?: string;
  cong_dung?: string;
}

export interface ChronicReminder {
  isDue: boolean;
  daysRemaining: number;
  patientName?: string;
  message: string;
  recommendedVoucher?: string;
  suggestedProducts: RecommendedMedicine[];
}

export interface RecommendationData {
  rfmSegment?: string;
  chronicReminder?: ChronicReminder | null;
  recentSearches: string[];
  recommendationReason: string;
  recommendationType: 'CROSS_SELL_HEALTH_BOOST' | 'CHRONIC_REFILL' | 'POPULAR_FAMILY_CARE';
  items: RecommendedMedicine[];
}

// Utility lấy hoặc sinh Device ID ẩn danh duy nhất cho khách vãng lai
export const getOrSetDeviceId = (): string => {
  const STORAGE_KEY = 'pharma_device_id';
  let deviceId = localStorage.getItem(STORAGE_KEY);
  if (!deviceId) {
    deviceId = 'dev_' + Math.random().toString(36).substring(2, 12) + '_' + Date.now().toString(36);
    localStorage.setItem(STORAGE_KEY, deviceId);
  }
  return deviceId;
};

export const recommendationService = {
  // Ghi nhận lịch sử tìm kiếm (Async Kafka Event)
  async logSearch(payload: {
    keyword: string;
    category?: string;
    phone?: string;
    userId?: string;
    deviceId?: string;
    resultsCount?: number;
  }): Promise<{ status: string; message: string }> {
    try {
      const deviceId = payload.deviceId || getOrSetDeviceId();
      const response = await api.post(API_ENDPOINTS.RECOMMENDATIONS.SEARCH_LOG, {
        ...payload,
        deviceId,
      });
      return response.data;
    } catch (err) {
      console.warn('Silent search log error:', err);
      return { status: 'Error', message: 'Failed to log search' };
    }
  },

  // Lấy danh sách sản phẩm gợi ý cá nhân hóa (Pharma-Smart Recommender)
  async getRecommendationsForYou(params?: {
    phone?: string;
    userId?: string;
    deviceId?: string;
    branchId?: string;
    cartKeywords?: string[];
    excludeIds?: string[];
  }): Promise<RecommendationData> {
    const deviceId = params?.deviceId || getOrSetDeviceId();
    const queryParams: Record<string, string | undefined> = {
      phone: params?.phone,
      userId: params?.userId,
      branchId: params?.branchId,
      deviceId,
    };
    if (params?.cartKeywords && params.cartKeywords.length > 0) {
      queryParams.cartKeywords = params.cartKeywords.slice(0, 10).join(',');
    }
    if (params?.excludeIds && params.excludeIds.length > 0) {
      queryParams.excludeIds = params.excludeIds.slice(0, 30).join(',');
    }
    const response = await api.get<RecommendationData>(API_ENDPOINTS.RECOMMENDATIONS.FOR_YOU, {
      params: queryParams,
    });
    return response.data;
  },

  // Lấy danh sách các từ khóa tìm kiếm gần đây
  async getRecentSearches(params?: {
    phone?: string;
    userId?: string;
    deviceId?: string;
  }): Promise<string[]> {
    const deviceId = params?.deviceId || getOrSetDeviceId();
    const response = await api.get<string[]>(API_ENDPOINTS.RECOMMENDATIONS.RECENT_SEARCHES, {
      params: {
        ...params,
        deviceId,
      },
    });
    return response.data || [];
  },

  // Xóa lịch sử tìm kiếm theo yêu cầu bảo mật cá nhân
  async clearRecentSearches(params?: {
    phone?: string;
    userId?: string;
    deviceId?: string;
  }): Promise<{ status: string; message: string }> {
    const deviceId = params?.deviceId || getOrSetDeviceId();
    const response = await api.delete(API_ENDPOINTS.RECOMMENDATIONS.RECENT_SEARCHES, {
      data: {
        ...params,
        deviceId,
      },
    });
    return response.data;
  },
};
