import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SensorStation, SensorStationDocument } from './schemas/sensor-station.schema';
import { RedisService } from '../redis/redis.service';
import {
  buildSecretPrefix,
  decryptDeviceSecret,
  encryptDeviceSecret,
  generateDeviceSecret,
  IotAuthDomain,
  verifyIotHmacSignature,
} from '../common/iot-crypto.helper';

export interface VerifiedStationContext {
  deviceId: string;
  name: string;
  targetType: 'WAREHOUSE' | 'BRANCH';
  targetId: string;
  facilityName: string;
  tempMin: number;
  tempMax: number;
  humMax: number;
  fireThreshold: number;
  status: 'ACTIVE' | 'REVOKED';
}

export interface DeviceAuthResult {
  ok: boolean;
  reason?: string;
  station?: VerifiedStationContext;
}

const DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{4,32}$/;
const NONCE_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_CLOCK_SKEW_SEC = 90; // Cho phép độ lệch đồng hồ tối đa 90s để chống Replay Attack mà vẫn ổn định mạng di động
const NONCE_TTL_SEC = 180;

@Injectable()
export class IotDeviceService {
  private readonly logger = new Logger(IotDeviceService.name);

  // Cache ngắn hạn thông tin trạm (bao gồm secretEncrypted) để xác thực nhanh không đập DB liên tục
  private readonly stationCache = new Map<
    string,
    { doc: any | null; expireAt: number }
  >();

  // Bộ nhớ dự phòng chống Replay Nonce khi Redis tạm thời không khả dụng
  private readonly localNonceCache = new Map<string, number>();

  constructor(
    @InjectModel(SensorStation.name)
    private readonly stationModel: Model<SensorStationDocument>,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  public invalidateCache(deviceId?: string) {
    if (deviceId) {
      this.stationCache.delete(deviceId);
    } else {
      this.stationCache.clear();
    }
  }

  private toPublicStation(doc: any) {
    if (!doc) return null;
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete obj.secretEncrypted;
    return {
      ...obj,
      targetType: obj.targetType || 'WAREHOUSE',
      targetId: obj.targetId || 'CENTRAL_WH',
      facilityName:
        obj.facilityName ||
        (obj.targetType === 'BRANCH' ? `Chi nhánh ${obj.targetId}` : 'Kho Tổng Trung Tâm'),
      tempMin: obj.tempMin ?? 15.0,
      tempMax: obj.tempMax ?? 30.0,
      humMax: obj.humMax ?? 70.0,
      fireThreshold: obj.fireThreshold ?? 50.0,
      status: obj.status || (obj.isActive === false ? 'REVOKED' : 'ACTIVE'),
      isActive: obj.status ? obj.status === 'ACTIVE' : obj.isActive !== false,
      hasSecret: Boolean(obj.secretKeyPrefix),
    };
  }

  private toVerifiedContext(doc: any): VerifiedStationContext {
    const targetType: 'WAREHOUSE' | 'BRANCH' =
      doc.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE';
    const targetId = doc.targetId || 'CENTRAL_WH';
    return {
      deviceId: doc.deviceId,
      name: doc.name || `Trạm Quan Trắc GSP (${doc.deviceId})`,
      targetType,
      targetId,
      facilityName:
        doc.facilityName ||
        (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm'),
      tempMin: Number(doc.tempMin ?? 15.0),
      tempMax: Number(doc.tempMax ?? 30.0),
      humMax: Number(doc.humMax ?? 70.0),
      fireThreshold: Number(doc.fireThreshold ?? 50.0),
      status: doc.status === 'REVOKED' || doc.isActive === false ? 'REVOKED' : 'ACTIVE',
    };
  }

  // Đọc đầy đủ cấu hình trạm (gồm secretEncrypted) với cache TTL 15 giây
  private async getStationWithSecret(deviceId: string): Promise<any | null> {
    const now = Date.now();
    const cached = this.stationCache.get(deviceId);
    if (cached && now < cached.expireAt) {
      return cached.doc;
    }

    const doc = await this.stationModel
      .findOne({ deviceId })
      .select('+secretEncrypted')
      .lean()
      .exec();

    // Dọn cache nếu quá nhiều phần tử (chống phình RAM)
    if (this.stationCache.size > 200) {
      for (const [k, v] of this.stationCache.entries()) {
        if (now >= v.expireAt) this.stationCache.delete(k);
      }
    }

    this.stationCache.set(deviceId, {
      doc: doc || null,
      expireAt: now + 15000,
    });
    return doc || null;
  }

  // Lấy ngữ cảnh trạm công khai (không trả secret) cho các luồng test alert / routing
  async getStationContext(deviceId: string): Promise<VerifiedStationContext | null> {
    const doc = await this.getStationWithSecret(deviceId);
    if (!doc) return null;
    return this.toVerifiedContext(doc);
  }

  // Kiểm tra và đánh dấu Nonce chống Replay Attack (ưu tiên Redis SET NX EX, fallback RAM)
  private async consumeNonce(deviceId: string, nonce: string): Promise<boolean> {
    const cacheKey = `iot:nonce:${deviceId}:${nonce}`;
    const redisClient = this.redisService?.getClient?.();

    if (redisClient && redisClient.status === 'ready') {
      try {
        const res = await redisClient.set(cacheKey, '1', 'EX', NONCE_TTL_SEC, 'NX');
        return res === 'OK';
      } catch (err: any) {
        this.logger.warn(`[IoT-Auth] Redis nonce check fallback sang RAM: ${err?.message}`);
      }
    }

    const now = Date.now();
    if (this.localNonceCache.size > 2000) {
      for (const [k, exp] of this.localNonceCache.entries()) {
        if (now >= exp) this.localNonceCache.delete(k);
      }
    }
    const existingExp = this.localNonceCache.get(cacheKey);
    if (existingExp && now < existingExp) {
      return false;
    }
    this.localNonceCache.set(cacheKey, now + NONCE_TTL_SEC * 1000);
    return true;
  }

  // =========================================================================
  // XÁC THỰC THIẾT BỊ ESP32-S3 (FAIL-CLOSED 100%: HMAC-SHA256 + ANTI-REPLAY)
  // Áp dụng đồng nhất cho WebSocket Upgrade, HTTP POST và HTTP Stream
  // =========================================================================
  async authenticateDevice(params: {
    deviceId: string;
    timestamp?: string;
    nonce?: string;
    signature?: string;
    bodyHash?: string;
    domain?: IotAuthDomain;
  }): Promise<DeviceAuthResult> {
    const deviceId = String(params.deviceId || '').trim();
    if (!deviceId || !DEVICE_ID_REGEX.test(deviceId)) {
      return { ok: false, reason: 'Mã thiết bị (X-Device-ID) không hợp lệ' };
    }

    const timestampStr = String(params.timestamp || '').trim();
    const nonce = String(params.nonce || '').trim();
    const signature = String(params.signature || '').trim();

    if (!timestampStr || !nonce || !signature) {
      return {
        ok: false,
        reason: 'Thiếu thông tin xác thực thiết bị (X-Timestamp, X-Nonce, X-Signature)',
      };
    }

    if (!/^\d{10,13}$/.test(timestampStr)) {
      return { ok: false, reason: 'X-Timestamp không đúng định dạng Unix Epoch' };
    }

    if (!NONCE_REGEX.test(nonce)) {
      return { ok: false, reason: 'X-Nonce không đúng định dạng an toàn (8-64 ký tự)' };
    }

    // Kiểm tra cửa sổ thời gian chống Replay Attack
    const rawTs = Number(timestampStr);
    const tsSec = timestampStr.length > 10 ? Math.floor(rawTs / 1000) : rawTs;
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsSec) > MAX_CLOCK_SKEW_SEC) {
      return {
        ok: false,
        reason: `X-Timestamp lệch quá giới hạn cho phép (±${MAX_CLOCK_SKEW_SEC}s)`,
      };
    }

    // Tra cứu thiết bị đã được Admin IT cấp phát trong MongoDB
    const stationDoc = await this.getStationWithSecret(deviceId);
    if (!stationDoc) {
      return {
        ok: false,
        reason: `Thiết bị ${deviceId} chưa được Admin IT cấp phát trên hệ thống`,
      };
    }

    if (stationDoc.status === 'REVOKED' || stationDoc.isActive === false) {
      return {
        ok: false,
        reason: `Thiết bị ${deviceId} đã bị thu hồi quyền hoạt động (REVOKED)`,
      };
    }

    const plainSecret = decryptDeviceSecret(stationDoc.secretEncrypted);
    if (!plainSecret) {
      return {
        ok: false,
        reason: `Thiết bị ${deviceId} chưa có khóa bí mật hợp lệ (vui lòng cấp lại khóa trên trang Admin IT)`,
      };
    }

    const isSigValid = verifyIotHmacSignature(
      plainSecret,
      deviceId,
      timestampStr,
      nonce,
      signature,
      params.bodyHash || '',
      params.domain || 'WS',
    );
    if (!isSigValid) {
      return { ok: false, reason: 'Chữ ký HMAC-SHA256 (X-Signature) không hợp lệ' };
    }

    const isFreshNonce = await this.consumeNonce(deviceId, nonce);
    if (!isFreshNonce) {
      return { ok: false, reason: 'Phát hiện tấn công phát lại (Replay Attack: trùng X-Nonce)' };
    }

    return {
      ok: true,
      station: this.toVerifiedContext(stationDoc),
    };
  }

  // =========================================================================
  // QUẢN TRỊ CẤP PHÁT THIẾT BỊ IOT DÀNH RIÊNG CHO ADMIN IT
  // =========================================================================
  async listDevices() {
    const docs = await this.stationModel
      .find()
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    return docs.map((d) => this.toPublicStation(d));
  }

  async provisionDevice(
    dto: {
      deviceId: string;
      name: string;
      targetType: 'WAREHOUSE' | 'BRANCH';
      targetId: string;
      facilityName?: string;
      tempMin?: number;
      tempMax?: number;
      humMax?: number;
      fireThreshold?: number;
    },
    adminIdentifier: string,
  ) {
    const deviceId = String(dto.deviceId || '').trim();
    if (!DEVICE_ID_REGEX.test(deviceId)) {
      throw new BadRequestException('Mã thiết bị (deviceId) phải dài 4-32 ký tự (A-Z, 0-9, _, -)');
    }

    const targetType: 'WAREHOUSE' | 'BRANCH' =
      dto.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE';
    const targetId =
      targetType === 'WAREHOUSE'
        ? 'CENTRAL_WH'
        : String(dto.targetId || '').trim();

    if (targetType === 'BRANCH' && !targetId) {
      throw new BadRequestException('Vui lòng chọn mã chi nhánh (targetId) cho thiết bị cơ sở');
    }

    const existing = await this.stationModel.findOne({ deviceId }).lean().exec();
    if (existing) {
      throw new ConflictException(`Thiết bị ${deviceId} đã tồn tại trong hệ thống`);
    }

    const tempMin = Number(dto.tempMin ?? 15.0);
    const tempMax = Number(dto.tempMax ?? 30.0);
    const humMax = Number(dto.humMax ?? 70.0);
    const fireThreshold = Number(dto.fireThreshold ?? 50.0);

    if (tempMin >= tempMax) {
      throw new BadRequestException('Nhiệt độ tối thiểu (tempMin) phải nhỏ hơn ngưỡng tối đa (tempMax)');
    }
    if (fireThreshold <= tempMax || fireThreshold > 100) {
      throw new BadRequestException('Ngưỡng báo cháy (fireThreshold) phải lớn hơn tempMax và <= 100°C');
    }

    const plainSecret = generateDeviceSecret();
    const secretEncrypted = encryptDeviceSecret(plainSecret);
    const secretKeyPrefix = buildSecretPrefix(plainSecret);

    const created = await this.stationModel.create({
      deviceId,
      name: dto.name.trim(),
      targetType,
      targetId,
      facilityName:
        dto.facilityName?.trim() ||
        (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm'),
      tempMin,
      tempMax,
      humMax,
      fireThreshold,
      status: 'ACTIVE',
      isActive: true,
      secretEncrypted,
      secretKeyPrefix,
      provisionedBy: adminIdentifier,
    });

    this.invalidateCache(deviceId);
    this.logger.log(
      `[IoT-Provision] Admin ${adminIdentifier} da cap phat ${deviceId} -> ${targetType}:${targetId} (fire>=${fireThreshold}C)`,
    );

    return {
      device: this.toPublicStation(created),
      deviceSecret: plainSecret, // Chỉ trả về 1 lần duy nhất khi cấp phát
    };
  }

  async updateDevice(
    deviceId: string,
    dto: {
      name?: string;
      targetType?: 'WAREHOUSE' | 'BRANCH';
      targetId?: string;
      facilityName?: string;
      tempMin?: number;
      tempMax?: number;
      humMax?: number;
      fireThreshold?: number;
      status?: 'ACTIVE' | 'REVOKED';
    },
  ) {
    const existing = await this.stationModel.findOne({ deviceId }).exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }

    const nextTargetType = dto.targetType ?? existing.targetType ?? 'WAREHOUSE';
    const nextTargetId =
      nextTargetType === 'WAREHOUSE'
        ? 'CENTRAL_WH'
        : (dto.targetId !== undefined ? dto.targetId.trim() : existing.targetId);

    if (nextTargetType === 'BRANCH' && !nextTargetId) {
      throw new BadRequestException('Thiếu mã chi nhánh (targetId) khi gán cho cơ sở chi nhánh');
    }

    const nextTempMin = dto.tempMin !== undefined ? Number(dto.tempMin) : Number(existing.tempMin ?? 15.0);
    const nextTempMax = dto.tempMax !== undefined ? Number(dto.tempMax) : Number(existing.tempMax ?? 30.0);
    const nextHumMax = dto.humMax !== undefined ? Number(dto.humMax) : Number(existing.humMax ?? 70.0);
    const nextFireThreshold =
      dto.fireThreshold !== undefined ? Number(dto.fireThreshold) : Number(existing.fireThreshold ?? 50.0);

    if (nextTempMin >= nextTempMax) {
      throw new BadRequestException('tempMin phải nhỏ hơn tempMax');
    }
    if (nextFireThreshold <= nextTempMax || nextFireThreshold > 100) {
      throw new BadRequestException('fireThreshold phải lớn hơn tempMax và <= 100°C');
    }

    if (dto.name !== undefined) existing.name = dto.name.trim();
    existing.targetType = nextTargetType;
    existing.targetId = nextTargetId;
    if (dto.facilityName !== undefined) {
      existing.facilityName = dto.facilityName.trim();
    } else if (nextTargetType === 'WAREHOUSE') {
      existing.facilityName = 'Kho Tổng Trung Tâm';
    }
    existing.tempMin = nextTempMin;
    existing.tempMax = nextTempMax;
    existing.humMax = nextHumMax;
    existing.fireThreshold = nextFireThreshold;

    if (dto.status !== undefined) {
      existing.status = dto.status;
      existing.isActive = dto.status === 'ACTIVE';
    }

    await existing.save();
    this.invalidateCache(deviceId);
    return this.toPublicStation(existing);
  }

  async rotateSecret(deviceId: string, adminIdentifier: string) {
    const existing = await this.stationModel.findOne({ deviceId }).exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }

    const plainSecret = generateDeviceSecret();
    existing.secretEncrypted = encryptDeviceSecret(plainSecret);
    existing.secretKeyPrefix = buildSecretPrefix(plainSecret);
    await existing.save();

    this.invalidateCache(deviceId);
    this.logger.warn(`[IoT-Provision] Admin ${adminIdentifier} da cap lai Device Secret cho ${deviceId}`);

    return {
      device: this.toPublicStation(existing),
      deviceSecret: plainSecret, // Chỉ trả về 1 lần duy nhất
    };
  }

  async setDeviceStatus(deviceId: string, status: 'ACTIVE' | 'REVOKED', adminIdentifier: string) {
    const existing = await this.stationModel.findOne({ deviceId }).exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }
    existing.status = status;
    existing.isActive = status === 'ACTIVE';
    await existing.save();

    this.invalidateCache(deviceId);
    this.logger.warn(`[IoT-Provision] Admin ${adminIdentifier} doi trang thai ${deviceId} -> ${status}`);
    return this.toPublicStation(existing);
  }

  async deleteDevice(deviceId: string, adminIdentifier: string) {
    const deleted = await this.stationModel.findOneAndDelete({ deviceId }).lean().exec();
    if (!deleted) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }
    this.invalidateCache(deviceId);
    this.logger.warn(`[IoT-Provision] Admin ${adminIdentifier} da xoa thiet bi IoT ${deviceId}`);
    return { deleted: true, deviceId };
  }
}
