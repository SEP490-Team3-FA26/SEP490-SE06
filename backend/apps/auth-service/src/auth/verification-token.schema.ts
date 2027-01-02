import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum TokenType {
  EMAIL_VERIFICATION = 'email_verification',
  PASSWORD_RESET = 'password_reset',
  TWO_FACTOR = 'two_factor',
  CHANGE_PASSWORD_OTP = 'change_password_otp',
}

@Schema({ timestamps: true })
export class VerificationToken extends Document {
  @Prop({ required: true, index: true })
  token: string;

  @Prop({ type: String, enum: TokenType, required: true })
  type: TokenType;

  @Prop({ required: true })
  expiresAt: Date;

  @Prop({ default: false })
  isUsed: boolean;

  @Prop({ type: Number, default: 0 })
  failedAttempts: number;

  @Prop({ type: String, required: true })
  userId: string;
}

export const VerificationTokenSchema = SchemaFactory.createForClass(VerificationToken);
// TTL index tự dọn token hết hạn và composite index tối ưu tra cứu OTP mới nhất
VerificationTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
VerificationTokenSchema.index({ userId: 1, type: 1, isUsed: 1, createdAt: -1 });
