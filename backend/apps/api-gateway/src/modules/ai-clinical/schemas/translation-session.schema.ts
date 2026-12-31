import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true, collection: 'translation_sessions' })
export class TranslationSession extends Document {
  // unique: true đã tự tạo unique index nên không cần khai báo index: true trùng lặp
  @Prop({ required: true, unique: true })
  sessionId: string;

  @Prop({ required: true, index: true })
  branchId: string;

  @Prop({ required: true, index: true })
  pharmacistId: string;

  @Prop({ default: '' })
  pharmacistName: string;

  @Prop({ required: true, default: 'en' })
  customerLanguage: string;

  @Prop({ required: true, default: 'vi' })
  pharmacistLanguage: string;

  @Prop({
    required: true,
    default: 'ACTIVE',
    enum: ['ACTIVE', 'ENDED', 'LINKED_TO_ORDER'],
    index: true,
  })
  status: string;

  @Prop({ default: 0 })
  messageCount: number;

  @Prop({ default: false })
  hasRedFlags: boolean;

  @Prop({ default: false })
  needsRxWarning: boolean;

  @Prop({ type: [String], default: [] })
  detectedAllergies: string[];

  @Prop({ default: '' })
  symptomSummaryVi: string;

  @Prop({ default: '' })
  note: string;

  @Prop()
  orderCode?: number;

  @Prop()
  endedAt?: Date;
}

export const TranslationSessionSchema = SchemaFactory.createForClass(TranslationSession);
// Đánh index sắp xếp phục vụ truy vấn phân trang theo chi nhánh, dược sĩ và trạng thái
TranslationSessionSchema.index({ branchId: 1, createdAt: -1 });
TranslationSessionSchema.index({ pharmacistId: 1, createdAt: -1 });
TranslationSessionSchema.index({ status: 1, createdAt: -1 });
// Ràng buộc duy nhất orderCode (chỉ áp dụng khi đã gắn đơn hàng) để chống nhiều phiên cùng trỏ 1 đơn
TranslationSessionSchema.index(
  { orderCode: 1 },
  { unique: true, partialFilterExpression: { orderCode: { $type: 'number' } } },
);
