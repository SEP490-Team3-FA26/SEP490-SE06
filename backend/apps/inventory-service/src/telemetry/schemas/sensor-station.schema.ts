import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true, collection: 'sensor_stations' })
export class SensorStation extends Document {
  @Prop({ type: String, required: true, unique: true, index: true })
  deviceId: string; // Ví dụ: ESP32S3_2884855FFFFC

  @Prop({ type: String, required: true, default: 'Trạm Quan Trắc GSP' })
  name: string;

  @Prop({ type: String, default: 'WAREHOUSE', enum: ['WAREHOUSE', 'BRANCH'], index: true })
  targetType: 'WAREHOUSE' | 'BRANCH';

  @Prop({ type: String, default: 'CENTRAL_WH', index: true })
  targetId: string; // CENTRAL_WH hoặc mã chi nhánh BR-001

  @Prop({ type: String, default: 'Kho Tổng Trung Tâm' })
  facilityName: string;

  @Prop({ type: Number, default: 15.0 })
  tempMin: number; // Chuẩn GSP tối thiểu 15°C

  @Prop({ type: Number, default: 30.0 })
  tempMax: number; // Chuẩn GSP tối đa 30°C

  @Prop({ type: Number, default: 70.0 })
  humMax: number; // Chuẩn GSP độ ẩm tối đa 70% RH

  @Prop({ type: Number, default: 50.0 })
  fireThreshold: number; // Ngưỡng cảnh báo hỏa hoạn khẩn cấp (mặc định 50°C)

  @Prop({ type: String, default: 'ACTIVE', enum: ['ACTIVE', 'REVOKED'], index: true })
  status: 'ACTIVE' | 'REVOKED';

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  @Prop({ type: String, select: false })
  secretEncrypted?: string;

  @Prop({ type: String })
  secretKeyPrefix?: string;

  @Prop({ type: String })
  provisionedBy?: string;

  @Prop({ type: Date })
  lastSeenAt: Date;

  @Prop({ type: Object })
  lastMetrics: any;
}

export const SensorStationSchema = SchemaFactory.createForClass(SensorStation);
SensorStationSchema.index({ targetType: 1, targetId: 1 });
