import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type SensorStationDocument = SensorStation & Document;

@Schema({ timestamps: true, collection: 'sensor_stations' })
export class SensorStation {
  @Prop({ type: String, required: true, unique: true, index: true })
  deviceId: string;

  @Prop({ type: String, default: 'Trạm Quan Trắc GSP' })
  name?: string;

  @Prop({ type: String, default: 'WAREHOUSE', enum: ['WAREHOUSE', 'BRANCH'], index: true })
  targetType?: 'WAREHOUSE' | 'BRANCH';

  @Prop({ type: String, default: 'CENTRAL_WH', index: true })
  targetId?: string;

  @Prop({ type: String, default: 'Kho Tổng Trung Tâm' })
  facilityName?: string;

  @Prop({ type: Number, default: 15.0 })
  tempMin?: number;

  @Prop({ type: Number, default: 30.0 })
  tempMax?: number;

  @Prop({ type: Number, default: 70.0 })
  humMax?: number;

  @Prop({ type: Number, default: 50.0 })
  fireThreshold?: number;

  @Prop({ type: String, default: 'ACTIVE', enum: ['ACTIVE', 'REVOKED'], index: true })
  status?: 'ACTIVE' | 'REVOKED';

  @Prop({ type: Boolean, default: true })
  isActive?: boolean;

  @Prop({ type: String, select: false })
  secretEncrypted?: string;

  @Prop({ type: String })
  secretKeyPrefix?: string;

  @Prop({ type: String })
  provisionedBy?: string;

  @Prop({ type: Date })
  lastSeenAt?: Date;

  @Prop({ type: Object })
  lastMetrics?: any;
}

export const SensorStationSchema = SchemaFactory.createForClass(SensorStation);
SensorStationSchema.index({ targetType: 1, targetId: 1 });
