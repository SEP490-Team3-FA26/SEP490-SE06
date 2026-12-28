import api from '../core/api';

export interface SupportedLanguage {
  code: string;
  name: string;
  native_name: string;
  bcp47: string;
}

export interface MedicalTerm {
  original: string;
  translated: string;
}

export interface InStockBranchMedicine {
  medicine_id: string;
  name: string;
  active_ingredient: string;
  stock: number;
  price: number;
  unit: string;
  is_rx: boolean;
  score: number;
}

export interface TranslationMessageItem {
  _id: string;
  sessionId: string;
  branchId: string;
  speakerRole: 'customer' | 'pharmacist';
  sourceLang: string;
  targetLang: string;
  originalText: string;
  translatedText: string;
  symptomSummaryVi?: string;
  medicalTerms: MedicalTerm[];
  redFlags: string[];
  detectedAllergies: string[];
  needsRxWarning: boolean;
  suggestedFollowUp?: string;
  suggestedFollowUpTranslated?: string;
  inStockMedicines?: InStockBranchMedicine[];
  ragContextUsed?: boolean;
  processingTimeMs?: number;
  createdAt: string;
}

export interface TranslationSessionItem {
  _id?: string;
  sessionId: string;
  branchId: string;
  pharmacistId: string;
  pharmacistName: string;
  customerLanguage: string;
  pharmacistLanguage: string;
  status: 'ACTIVE' | 'ENDED' | 'LINKED_TO_ORDER';
  messageCount: number;
  hasRedFlags: boolean;
  needsRxWarning: boolean;
  detectedAllergies: string[];
  symptomSummaryVi: string;
  note?: string;
  orderCode?: number;
  createdAt?: string;
  updatedAt?: string;
}

export const translationService = {
  async getLanguages(): Promise<{ success: boolean; languages: SupportedLanguage[] }> {
    const res = await api.get('/api/ai/translation/languages');
    return res.data;
  },

  async createSession(customerLanguage = 'auto', note = '') {
    const res = await api.post('/api/ai/translation/sessions', {
      customerLanguage,
      note,
    });
    return res.data as { success: boolean; data: TranslationSessionItem };
  },

  async listSessions(params?: { status?: string; search?: string; page?: number; limit?: number }) {
    const res = await api.get('/api/ai/translation/sessions', { params });
    return res.data as {
      success: boolean;
      data: TranslationSessionItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };
  },

  async getSessionMessages(sessionId: string, page = 1, limit = 50) {
    const res = await api.get(`/api/ai/translation/sessions/${sessionId}/messages`, {
      params: { page, limit },
    });
    return res.data as {
      success: boolean;
      data: TranslationMessageItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };
  },

  async translateText(
    sessionId: string,
    payload: {
      text: string;
      speakerRole: 'customer' | 'pharmacist';
      sourceLang?: string;
      targetLang?: string;
    },
  ) {
    const res = await api.post(`/api/ai/translation/sessions/${sessionId}/text`, payload);
    return res.data as {
      success: boolean;
      data: TranslationMessageItem;
      session: Partial<TranslationSessionItem>;
    };
  },

  async translateAudio(sessionId: string, formData: FormData) {
    const res = await api.post(`/api/ai/translation/sessions/${sessionId}/audio`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data as {
      success: boolean;
      message?: string;
      data: TranslationMessageItem | null;
      session?: Partial<TranslationSessionItem>;
    };
  },

  async updateLanguage(sessionId: string, customerLanguage: string) {
    const res = await api.patch(`/api/ai/translation/sessions/${sessionId}/language`, {
      customerLanguage,
    });
    return res.data as { success: boolean; data: TranslationSessionItem };
  },

  async endSession(sessionId: string) {
    const res = await api.patch(`/api/ai/translation/sessions/${sessionId}/end`);
    return res.data as { success: boolean; data: TranslationSessionItem };
  },

  async linkOrder(sessionId: string, orderCode: number) {
    const res = await api.patch(`/api/ai/translation/sessions/${sessionId}/link-order`, {
      orderCode,
    });
    return res.data as { success: boolean; data: TranslationSessionItem };
  },
};
