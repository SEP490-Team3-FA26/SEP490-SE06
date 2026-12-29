import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type SensorStationDocument = SensorStation & Document;

export type IotDeviceStatus =
  | 'AWAITING_ENROLL'
  | 'PENDING_APPROVAL'
  | 'ACTIVE'
  | 'REVOKED';

export interface IotOtaTarget {
  version: string;
  url: string;
  sha256: string;
  signature: string;
  issuedAt: Date;
}

export interface PendingCsrCandidate {
  fingerprint: string;
  csrPem: string;
  fwVersion?: string;
  submittedIpHash?: string;
  submittedAt: Date;
}

/**
 * Single Source of Truth cho toàn bộ trạm cảm biến IoT ESP32-S3 (Zero-Trust PKI X.509v3 mTLS).
 * Lưu duy nhất tại API Gateway DB — không nhân bản sang inventory-service để triệt tiêu split-brain.
 */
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

  @Prop({ type: Number, default: 10.0 })
  tempMin?: number;

  @Prop({ type: Number, default: 30.0 })
  tempMax?: number;

  @Prop({ type: Number, default: 90.0 })
  humMax?: number;

  @Prop({ type: Number, default: 50.0 })
  fireThreshold?: number;

  @Prop({
    type: String,
    default: 'AWAITING_ENROLL',
    enum: ['AWAITING_ENROLL', 'PENDING_APPROVAL', 'ACTIVE', 'REVOKED'],
    index: true,
  })
  status?: IotDeviceStatus;

  @Prop({ type: Boolean, default: false })
  isActive?: boolean;

  @Prop({ type: Date })
  enrollExpiresAt?: Date;

  @Prop({ type: String, select: false })
  pendingCsrPem?: string;

  @Prop({ type: String })
  pendingFingerprint?: string;

  @Prop({
    type: [
      {
        fingerprint: { type: String, required: true },
        csrPem: { type: String, required: true },
        fwVersion: { type: String },
        submittedIpHash: { type: String },
        submittedAt: { type: Date, required: true },
      },
    ],
    default: [],
    select: false,
  })
  pendingCsrCandidates?: PendingCsrCandidate[];

  @Prop({ type: [String], default: [] })
  pendingCandidateFingerprints?: string[];

  @Prop({ type: String })
  publicKeyPem?: string;

  @Prop({ type: String, select: false })
  certPem?: string;

  @Prop({ type: String, index: true })
  certSerial?: string;

  @Prop({ type: String })
  certFingerprint?: string;

  @Prop({ type: Date })
  certExpiresAt?: Date;

  @Prop({ type: Date })
  certDeliveredAt?: Date;

  @Prop({ type: [String], default: [] })
  revokedCertSerials?: string[];

  @Prop({ type: Number, default: 1 })
  configVersion?: number;

  @Prop({ type: String })
  fwVersion?: string;

  @Prop({ type: Boolean, default: false })
  online?: boolean;

  @Prop({
    type: {
      version: { type: String },
      url: { type: String },
      sha256: { type: String },
      signature: { type: String },
      issuedAt: { type: Date },
    },
    _id: false,
  })
  otaTarget?: IotOtaTarget;

  @Prop({ type: String })
  provisionedBy?: string;

  @Prop({ type: Date })
  lastSeenAt?: Date;

  @Prop({ type: Object })
  lastMetrics?: any;
}

export const SensorStationSchema = SchemaFactory.createForClass(SensorStation);
SensorStationSchema.index({ targetType: 1, targetId: 1 });
