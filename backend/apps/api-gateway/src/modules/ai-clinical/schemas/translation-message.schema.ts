import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true, collection: 'translation_messages' })
export class TranslationMessage extends Document {
  @Prop({ required: true, index: true })
  sessionId: string;

  @Prop({ required: true, index: true })
  branchId: string;

  @Prop({ required: true, enum: ['customer', 'pharmacist'] })
  speakerRole: string;

  @Prop({ required: true })
  sourceLang: string;

  @Prop({ required: true })
  targetLang: string;

  @Prop({ required: true })
  originalText: string;

  @Prop({ required: true })
  translatedText: string;

  @Prop({ default: '' })
  symptomSummaryVi: string;

  @Prop({
    type: [
      {
        original: { type: String, default: '' },
        translated: { type: String, default: '' },
      },
    ],
    default: [],
  })
  medicalTerms: Array<{ original: string; translated: string }>;

  @Prop({ type: [String], default: [] })
  redFlags: string[];

  @Prop({ type: [String], default: [] })
  detectedAllergies: string[];

  @Prop({ default: false })
  needsRxWarning: boolean;

  @Prop({ default: '' })
  suggestedFollowUp: string;

  @Prop({ default: '' })
  suggestedFollowUpTranslated: string;

  @Prop({
    type: [
      {
        medicine_id: { type: String, default: '' },
        name: { type: String, default: '' },
        active_ingredient: { type: String, default: '' },
        stock: { type: Number, default: 0 },
        price: { type: Number, default: 0 },
        unit: { type: String, default: 'Hộp' },
        is_rx: { type: Boolean, default: false },
        score: { type: Number, default: 0 },
      },
    ],
    default: [],
  })
  inStockMedicines: Array<{
    medicine_id: string;
    name: string;
    active_ingredient: string;
    stock: number;
    price: number;
    unit: string;
    is_rx: boolean;
    score: number;
  }>;

  @Prop({ default: false })
  ragContextUsed: boolean;

  @Prop({ default: 0 })
  processingTimeMs: number;
}

export const TranslationMessageSchema = SchemaFactory.createForClass(TranslationMessage);
// Index sắp xếp tin nhắn tăng dần theo thời gian trong từng phiên dịch
TranslationMessageSchema.index({ sessionId: 1, createdAt: 1 });
