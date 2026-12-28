import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  Optional,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import Redis from 'ioredis';
import {
  IotDeviceStatus,
  IotOtaTarget,
  PendingCsrCandidate,
  SensorStation,
  SensorStationDocument,
} from './schemas/sensor-station.schema';
import { RedisService } from '../redis/redis.service';
import {
  IotPkiService,
  IOT_DEVICE_ID_REGEX,
  isReservedIotDeviceId,
} from '../../utils/security/iot-pki.service';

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
  configVersion: number;
  status: IotDeviceStatus;
  otaTarget?: IotOtaTarget;
}

export interface IotCommandPublisher {
  publishDeviceConfig(station: VerifiedStationContext): void;
  publishOtaCommand(deviceId: string, ota: IotOtaTarget): void;
  publishRevokedNotice(deviceId: string, reason: string): void | Promise<void>;
  clearRetainedDeviceTopics?(deviceId: string): void;
  onDeviceLifecycleReset?(deviceId: string): void;
}

const DEVICE_ID_REGEX = IOT_DEVICE_ID_REGEX;
const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_REGEX = /^[a-fA-F0-9]{64}$/;
const ENROLL_WINDOW_MS = 15 * 60 * 1000; // Cửa sổ đăng ký 15 phút
const CERT_DELIVERY_WINDOW_MS = 60 * 1000; // Cửa sổ tải chứng chỉ tối đa 60 giây sau lần giao đầu tiên
const MAX_PENDING_CSR_CANDIDATES = 10; // Tối đa 10 ứng viên CSR trong cửa sổ 15 phút
const MAX_PENDING_CSR_PER_IP = 2; // Mỗi nguồn IP chỉ được giữ tối đa 2 ứng viên CSR (chống 1 attacker lấp kín slot)
const REVOKE_NOTICE_GRACE_MS = 250; // Độ trễ ngắn cho Mosquitto chuyển tiếp gói QoS 1 revoked tới ESP32 trước khi CRL kích hoạt restart broker
const DEFAULT_OTA_ALLOWED_HOSTS = ['abcpharmacy.store', 'www.abcpharmacy.store'];
const CRL_RENEWAL_INTERVAL_MS = 24 * 60 * 60 * 1000; // Gia hạn crl.pem định kỳ mỗi 24 giờ tránh hết hạn CRL
const REDIS_CONTROL_CHANNEL = 'iot:device:control';
const MAX_STATION_CACHE_ENTRIES = 500;
const MAX_NEGATIVE_CACHE_ENTRIES = 200;

@Injectable()
export class IotDeviceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IotDeviceService.name);

  // Cache ngắn hạn thông tin trạm hợp lệ (giới hạn cứng chống Memory DoS, đồng bộ <10ms qua Redis Pub/Sub)
  private readonly stationCache = new Map<string, { doc: any; expireAt: number }>();

  // Cache riêng cho deviceId không tồn tại (chống ID flooding đẩy trạm thật khỏi cache)
  private readonly negativeStationCache = new Map<string, number>();

  // Giãn cách cập nhật lastSeenAt trên Gateway DB (15s/lần)
  private readonly lastSeenUpdateMap = new Map<string, number>();

  // Subscriber Redis Pub/Sub lắng nghe lệnh vô hiệu hóa cache đa replica
  private pubSubSubscriber: Redis | null = null;

  // Timer gia hạn crl.pem định kỳ 24 giờ/lần chống hết hạn nextUpdate trên Mosquitto
  private crlRenewalTimer: ReturnType<typeof setInterval> | null = null;

  // Publisher MQTT được IotMqttService đăng ký để đẩy lệnh xuống ESP32-S3 (không tạo circular DI)
  private commandPublisher: IotCommandPublisher | null = null;

  // Khóa chống Race Condition khi duyệt CSR đồng thời (ngăn ký trùng 2 cert làm rơi serial khỏi CRL)
  private readonly inFlightApprovals = new Set<string>();

  constructor(
    @InjectModel(SensorStation.name)
    private readonly stationModel: Model<SensorStationDocument>,
    private readonly pkiService: IotPkiService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  public registerCommandPublisher(publisher: IotCommandPublisher): void {
    this.commandPublisher = publisher;
  }

  async onModuleInit(): Promise<void> {
    this.initControlSubscriber();
    if (process.env.NODE_ENV !== 'test') {
      try {
        await this.syncCrlFromDatabase();
      } catch (err: any) {
        this.logger.warn(`[IoT-PKI] Bo qua dong bo CRL khoi dong: ${err?.message}`);
      }
      try {
        await this.syncRevokedFlagsToRedis();
      } catch (err: any) {
        this.logger.warn(`[IoT-Revoke] Bo qua dong bo co Redis iot:revoked khoi dong: ${err?.message}`);
      }
      this.crlRenewalTimer = setInterval(() => {
        void this.syncCrlFromDatabase().catch((err: any) => {
          this.logger.warn(`[IoT-PKI] Loi gia han dinh ky crl.pem: ${err?.message}`);
        });
      }, CRL_RENEWAL_INTERVAL_MS);
      this.crlRenewalTimer.unref();
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.crlRenewalTimer) {
      clearInterval(this.crlRenewalTimer);
      this.crlRenewalTimer = null;
    }
    if (this.pubSubSubscriber) {
      try {
        await this.pubSubSubscriber.unsubscribe(REDIS_CONTROL_CHANNEL);
        this.pubSubSubscriber.disconnect();
      } catch {
        // Bỏ qua lỗi khi shutdown
      }
      this.pubSubSubscriber = null;
    }
  }

  private initControlSubscriber(): void {
    const baseClient = this.redisService?.getClient?.();
    if (!baseClient || typeof baseClient.duplicate !== 'function') return;
    if (process.env.NODE_ENV === 'test' && process.env.IOT_TEST_ENABLE_PUBSUB !== 'true') return;

    try {
      const sub = baseClient.duplicate();
      this.pubSubSubscriber = sub;
      sub.on('error', (err) => {
        this.logger.warn(`[IoT-PubSub] Loi Redis subscriber: ${err?.message}`);
      });
      sub.subscribe(REDIS_CONTROL_CHANNEL).catch((err) => {
        this.logger.warn(`[IoT-PubSub] Khong the subscribe ${REDIS_CONTROL_CHANNEL}: ${err?.message}`);
      });
      sub.on('message', (channel: string, rawMsg: string) => {
        if (channel !== REDIS_CONTROL_CHANNEL) return;
        try {
          const parsed = JSON.parse(rawMsg);
          if (parsed?.deviceId) {
            const targetId = String(parsed.deviceId);
            this.invalidateCache(targetId);
            if (['APPROVE', 'REOPEN', 'REVOKE', 'DELETE'].includes(String(parsed.action || ''))) {
              this.commandPublisher?.onDeviceLifecycleReset?.(targetId);
            }
          } else {
            this.invalidateCache();
          }
        } catch {
          this.invalidateCache();
        }
      });
    } catch (err: any) {
      this.logger.warn(`[IoT-PubSub] Khong khoi tao duoc Redis subscriber: ${err?.message}`);
    }
  }

  private async publishControlEvent(action: string, deviceId: string): Promise<void> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return;
    try {
      await client.publish(
        REDIS_CONTROL_CHANNEL,
        JSON.stringify({ action, deviceId, ts: Date.now() }),
      );
    } catch (err: any) {
      this.logger.warn(`[IoT-PubSub] Loi publish ${action} cho ${deviceId}: ${err?.message}`);
    }
  }

  private async markRevokedInRedis(deviceId: string): Promise<void> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return;
    try {
      await client.set(`iot:revoked:${deviceId}`, '1');
      await client.del(`iot:seq:${deviceId}`);
      await client.del(`iot:fire_seq:${deviceId}`);
    } catch (err: any) {
      this.logger.warn(`[IoT-Revoke] Loi dat co Redis iot:revoked:${deviceId}: ${err?.message}`);
    }
  }

  private async clearRevokedInRedis(deviceId: string): Promise<void> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return;
    try {
      await client.del(`iot:revoked:${deviceId}`);
      await client.del(`iot:seq:${deviceId}`);
      await client.del(`iot:fire_seq:${deviceId}`);
    } catch (err: any) {
      this.logger.warn(`[IoT-Revoke] Loi xoa co Redis iot:revoked:${deviceId}: ${err?.message}`);
    }
  }

  private async publishRevokedNoticeWithGrace(deviceId: string, reason: string): Promise<void> {
    if (!this.commandPublisher) return;
    await this.commandPublisher.publishRevokedNotice(deviceId, reason);
    if (process.env.NODE_ENV !== 'test') {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, REVOKE_NOTICE_GRACE_MS);
        t.unref?.();
      });
    }
  }

  /**
   * Kiểm tra thu hồi tức thời 0ms trong Redis (bảo vệ khoảng trễ trước khi Mosquitto reload CRL)
   */
  public async isDeviceRevokedInRedis(deviceId: string): Promise<boolean> {
    const state = await this.checkDeviceRevokedInRedis(deviceId);
    return state === 'REVOKED';
  }

  /**
   * Trả về trạng thái đầy đủ ('REVOKED' | 'OK' | 'UNAVAILABLE') để IotMqttService
   * chuyển sang fail-closed (bỏ qua stationCache, truy vấn thẳng MongoDB) khi Redis mất kết nối.
   */
  public async checkDeviceRevokedInRedis(
    deviceId: string,
  ): Promise<'REVOKED' | 'OK' | 'UNAVAILABLE'> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return 'UNAVAILABLE';
    try {
      const val = await client.get(`iot:revoked:${deviceId}`);
      return val === '1' ? 'REVOKED' : 'OK';
    } catch {
      return 'UNAVAILABLE';
    }
  }

  /**
   * Sau khi ESP32-S3 kết nối mTLS online thành công lần đầu, xóa sạch certPem khỏi MongoDB
   * để endpoint /enroll/status không bao giờ phát lại chứng chỉ lần thứ hai.
   */
  public async markCertProvisionedOnline(deviceId: string): Promise<void> {
    if (!deviceId) return;
    try {
      await this.stationModel
        .updateOne(
          { deviceId, status: 'ACTIVE' },
          { $unset: { certPem: 1 } },
        )
        .exec();
    } catch (err: any) {
      this.logger.warn(`[IoT-PKI] Loi don dep certPem sau khi online cho ${deviceId}: ${err?.message}`);
    }
  }

  /**
   * Đồng bộ lại toàn bộ cờ `iot:revoked:<deviceId>` từ MongoDB vào Redis lúc khởi động
   * (phòng trường hợp Redis vừa restart trước chu kỳ RDB snapshot 60s).
   */
  public async syncRevokedFlagsToRedis(): Promise<void> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return;
    if (typeof this.stationModel.find !== 'function') return;

    const query = this.stationModel.find({ status: 'REVOKED' });
    const docs =
      typeof query?.select === 'function'
        ? await query.select('deviceId').lean().exec()
        : await query;
    if (!Array.isArray(docs) || docs.length === 0) return;

    for (const d of docs) {
      if (d?.deviceId) {
        await client.set(`iot:revoked:${d.deviceId}`, '1');
      }
    }
    this.logger.log(`[IoT-Revoke] Da dong bo ${docs.length} co iot:revoked:* tu MongoDB vao Redis`);
  }

  /**
   * Đồng bộ toàn bộ danh sách serial đã thu hồi từ MongoDB vào file crl.pem (có giữ lại serial cũ trong crl.pem)
   */
  public async syncCrlFromDatabase(extraSerials: string[] = []): Promise<void> {
    const allSerials: string[] = [...extraSerials];
    if (typeof this.stationModel.find === 'function') {
      const query = this.stationModel.find({
        revokedCertSerials: { $exists: true, $ne: [] },
      });
      const docs =
        typeof query?.select === 'function'
          ? await query.select('revokedCertSerials').lean().exec()
          : await query;
      if (Array.isArray(docs)) {
        for (const d of docs) {
          if (Array.isArray(d?.revokedCertSerials)) {
            allSerials.push(...d.revokedCertSerials);
          }
        }
      }
    }
    await this.pkiService.rebuildCrl(allSerials, { mergeExisting: true });
  }

  public invalidateCache(deviceId?: string): void {
    if (deviceId) {
      this.stationCache.delete(deviceId);
      this.negativeStationCache.delete(deviceId);
    } else {
      this.stationCache.clear();
      this.negativeStationCache.clear();
    }
  }

  // Ghi nhận lastSeenAt & lastMetrics vào Gateway DB (giãn cách 15s)
  public touchLastSeen(deviceId: string, metrics?: any): void {
    if (!deviceId) return;
    const now = Date.now();
    if (this.lastSeenUpdateMap.size > MAX_STATION_CACHE_ENTRIES) {
      for (const [k, ts] of this.lastSeenUpdateMap.entries()) {
        if (now - ts > 60_000) this.lastSeenUpdateMap.delete(k);
      }
      while (this.lastSeenUpdateMap.size >= MAX_STATION_CACHE_ENTRIES) {
        const oldestKey = this.lastSeenUpdateMap.keys().next().value;
        if (!oldestKey) break;
        this.lastSeenUpdateMap.delete(oldestKey);
      }
    }
    const lastTs = this.lastSeenUpdateMap.get(deviceId) || 0;
    if (now - lastTs < 15_000) return;
    this.lastSeenUpdateMap.set(deviceId, now);

    this.stationModel
      .updateOne(
        { deviceId },
        {
          $set: {
            online: true,
            lastSeenAt: new Date(now),
            ...(metrics ? { lastMetrics: metrics } : {}),
          },
        },
      )
      .exec()
      .catch((err: any) =>
        this.logger.warn(`[IoT-Presence] Loi cap nhat lastSeenAt cho ${deviceId}: ${err?.message}`),
      );
  }

  // Cập nhật trạng thái Online/Offline (MQTT LWT) và phiên bản firmware
  public async updatePresence(
    deviceId: string,
    params: { online: boolean; fwVersion?: string },
  ): Promise<void> {
    if (!deviceId) return;
    const update: Record<string, any> = {
      online: Boolean(params.online),
      lastSeenAt: new Date(),
    };
    if (params.fwVersion && typeof params.fwVersion === 'string') {
      update.fwVersion = params.fwVersion.trim().slice(0, 32);
    }
    try {
      await this.stationModel.updateOne({ deviceId }, { $set: update }).exec();
      this.invalidateCache(deviceId);
    } catch (err: any) {
      this.logger.warn(`[IoT-Presence] Loi cap nhat trang thai LWT cho ${deviceId}: ${err?.message}`);
    }
  }

  private toPublicStation(doc: any) {
    if (!doc) return null;
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    // Tuyệt đối không lộ PEM CSR chờ duyệt hay PEM cert nội bộ trên API danh sách
    delete obj.pendingCsrPem;
    delete obj.pendingCsrCandidates;
    delete obj.certPem;
    delete obj.secretEncrypted;
    delete obj.secretKeyPrefix;

    const status: IotDeviceStatus = obj.status || (obj.isActive ? 'ACTIVE' : 'AWAITING_ENROLL');
    let certDaysRemaining: number | null = null;
    let certExpiringSoon = false;
    if (status === 'ACTIVE' && obj.certExpiresAt) {
      const expiresMs = new Date(obj.certExpiresAt).getTime();
      if (!Number.isNaN(expiresMs)) {
        certDaysRemaining = Math.ceil((expiresMs - Date.now()) / (24 * 60 * 60 * 1000));
        certExpiringSoon = certDaysRemaining <= 30;
      }
    }
    return {
      ...obj,
      targetType: obj.targetType || 'WAREHOUSE',
      targetId: obj.targetId || 'CENTRAL_WH',
      facilityName:
        obj.facilityName ||
        (obj.targetType === 'BRANCH' ? `Chi nhánh ${obj.targetId}` : 'Kho Tổng Trung Tâm'),
      tempMin: Number(obj.tempMin ?? 10.0),
      tempMax: Number(obj.tempMax ?? 30.0),
      humMax: Number(obj.humMax ?? 90.0),
      fireThreshold: Number(obj.fireThreshold ?? 50.0),
      configVersion: Number(obj.configVersion ?? 1),
      status,
      isActive: status === 'ACTIVE',
      online: Boolean(obj.online),
      certDaysRemaining,
      certExpiringSoon,
      revokedCertSerials: Array.isArray(obj.revokedCertSerials) ? obj.revokedCertSerials : [],
      pendingCandidateFingerprints: Array.isArray(obj.pendingCandidateFingerprints)
        ? obj.pendingCandidateFingerprints
        : obj.pendingFingerprint
          ? [obj.pendingFingerprint]
          : [],
    };
  }

  private toVerifiedContext(doc: any): VerifiedStationContext {
    const targetType: 'WAREHOUSE' | 'BRANCH' =
      doc.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE';
    const targetId = doc.targetId || 'CENTRAL_WH';
    const status: IotDeviceStatus = doc.status || (doc.isActive ? 'ACTIVE' : 'REVOKED');
    return {
      deviceId: doc.deviceId,
      name: doc.name || `Trạm Quan Trắc GSP (${doc.deviceId})`,
      targetType,
      targetId,
      facilityName:
        doc.facilityName ||
        (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm'),
      tempMin: Number(doc.tempMin ?? 10.0),
      tempMax: Number(doc.tempMax ?? 30.0),
      humMax: Number(doc.humMax ?? 90.0),
      fireThreshold: Number(doc.fireThreshold ?? 50.0),
      configVersion: Number(doc.configVersion ?? 1),
      status,
      ...(doc.otaTarget?.version ? { otaTarget: doc.otaTarget } : {}),
    };
  }

  private async getStationDocCached(deviceId: string): Promise<any | null> {
    const now = Date.now();
    const cached = this.stationCache.get(deviceId);
    if (cached && now < cached.expireAt) {
      return cached.doc;
    }

    const negExp = this.negativeStationCache.get(deviceId);
    if (negExp && now < negExp) {
      return null;
    }

    const doc = await this.stationModel.findOne({ deviceId }).lean().exec();

    if (!doc) {
      this.stationCache.delete(deviceId);
      if (this.negativeStationCache.size >= MAX_NEGATIVE_CACHE_ENTRIES) {
        for (const [k, exp] of this.negativeStationCache.entries()) {
          if (now >= exp) this.negativeStationCache.delete(k);
        }
        while (this.negativeStationCache.size >= MAX_NEGATIVE_CACHE_ENTRIES) {
          const oldestKey = this.negativeStationCache.keys().next().value;
          if (!oldestKey) break;
          this.negativeStationCache.delete(oldestKey);
        }
      }
      this.negativeStationCache.set(deviceId, now + 15_000);
      return null;
    }

    this.negativeStationCache.delete(deviceId);
    if (this.stationCache.size >= MAX_STATION_CACHE_ENTRIES) {
      for (const [k, v] of this.stationCache.entries()) {
        if (now >= v.expireAt) this.stationCache.delete(k);
      }
      while (this.stationCache.size >= MAX_STATION_CACHE_ENTRIES) {
        const oldestKey = this.stationCache.keys().next().value;
        if (!oldestKey) break;
        this.stationCache.delete(oldestKey);
      }
    }

    this.stationCache.set(deviceId, { doc, expireAt: now + 15_000 });
    return doc;
  }

  public async getStationContext(
    deviceId: string,
    options?: { bypassCache?: boolean },
  ): Promise<VerifiedStationContext | null> {
    const doc = options?.bypassCache
      ? await this.stationModel.findOne({ deviceId }).lean().exec()
      : await this.getStationDocCached(deviceId);
    if (!doc) return null;
    return this.toVerifiedContext(doc);
  }

  private timingSafeEqualStr(a: string, b: string): boolean {
    if (!a || !b || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  }

  // =========================================================================
  // LUỒNG ĐĂNG KÝ CHỨNG CHỈ ZERO-TRUST PKI (WINDOWED CSR + FINGERPRINT APPROVAL)
  // =========================================================================
  async submitEnrollCsr(
    deviceId: string,
    csrPem: string,
    fwVersion?: string,
    clientIp?: string,
  ) {
    const cleanId = String(deviceId || '').trim();
    if (!DEVICE_ID_REGEX.test(cleanId) || isReservedIotDeviceId(cleanId)) {
      throw new BadRequestException('deviceId không hợp lệ hoặc nằm trong danh sách bị cấm');
    }

    const query = this.stationModel.findOne({ deviceId: cleanId });
    const existing =
      typeof query?.select === 'function'
        ? await query.select('+pendingCsrPem +pendingCsrCandidates').exec()
        : await query.exec();
    if (!existing) {
      throw new ForbiddenException('Cửa sổ đăng ký thiết bị không mở hoặc thiết bị chưa được khai báo');
    }

    const nowMs = Date.now();
    const expiresAtMs = existing.enrollExpiresAt ? new Date(existing.enrollExpiresAt).getTime() : 0;
    const isWindowOpen =
      (existing.status === 'AWAITING_ENROLL' || existing.status === 'PENDING_APPROVAL') &&
      Boolean(expiresAtMs) &&
      expiresAtMs > nowMs;

    if (!isWindowOpen) {
      throw new ForbiddenException('Cửa sổ đăng ký thiết bị không mở hoặc đã hết hạn (15 phút)');
    }

    const verified = await this.pkiService.verifyAndParseCsr(csrPem, cleanId);
    const cleanFw =
      fwVersion && typeof fwVersion === 'string' ? fwVersion.trim().slice(0, 32) : undefined;
    const normalizedIp = String(clientIp || '').trim();
    const ipHash =
      normalizedIp && normalizedIp !== 'unknown'
        ? crypto.createHash('sha256').update(normalizedIp).digest('hex').slice(0, 16)
        : undefined;

    // Chống Enrollment Squatting DoS:
    // - Cho phép tối đa 10 ứng viên CSR trong cửa sổ 15 phút
    // - Mỗi nguồn IP chỉ được giữ tối đa 2 ứng viên CSR để 1 kẻ tấn công KHÔNG THỂ lấp kín slot và khóa thiết bị thật!
    const candidates: PendingCsrCandidate[] = Array.isArray(existing.pendingCsrCandidates)
      ? [...existing.pendingCsrCandidates]
      : [];
    if (candidates.length === 0 && existing.pendingCsrPem && existing.pendingFingerprint) {
      candidates.push({
        fingerprint: existing.pendingFingerprint,
        csrPem: existing.pendingCsrPem,
        fwVersion: existing.fwVersion,
        submittedAt: new Date(nowMs),
      });
    }

    const normNewFp = this.pkiService.normalizeFingerprint(verified.fingerprint);
    const existingIdx = candidates.findIndex(
      (c) => this.pkiService.normalizeFingerprint(c.fingerprint) === normNewFp,
    );

    if (existingIdx >= 0) {
      candidates[existingIdx] = {
        fingerprint: verified.fingerprint,
        csrPem: csrPem.trim(),
        fwVersion: cleanFw || candidates[existingIdx].fwVersion,
        submittedIpHash: ipHash || candidates[existingIdx].submittedIpHash,
        submittedAt: new Date(nowMs),
      };
    } else {
      if (ipHash) {
        const sameIpCount = candidates.filter((c) => c.submittedIpHash === ipHash).length;
        if (sameIpCount >= MAX_PENDING_CSR_PER_IP) {
          throw new ForbiddenException(
            'Nguồn mạng này đã đạt giới hạn tối đa ứng viên CSR trong cửa sổ đăng ký hiện tại',
          );
        }
      }
      if (candidates.length >= MAX_PENDING_CSR_CANDIDATES) {
        throw new ForbiddenException(
          'Cửa sổ đăng ký đã đạt giới hạn tối đa ứng viên CSR — vui lòng yêu cầu Admin IT mở lại cửa sổ mới',
        );
      }
      candidates.push({
        fingerprint: verified.fingerprint,
        csrPem: csrPem.trim(),
        fwVersion: cleanFw,
        submittedIpHash: ipHash,
        submittedAt: new Date(nowMs),
      });
    }

    existing.pendingCsrCandidates = candidates;
    existing.pendingCandidateFingerprints = candidates.map((c) => c.fingerprint);
    // Giữ nguyên pendingFingerprint của ứng viên đầu tiên thay vì để CSR gửi sau ghi đè trên bảng tổng quan
    if (!existing.pendingFingerprint || candidates.length === 1) {
      existing.pendingCsrPem = candidates[0].csrPem;
      existing.pendingFingerprint = candidates[0].fingerprint;
    }
    existing.status = 'PENDING_APPROVAL';
    existing.isActive = false;
    // Không ghi đè existing.fwVersion từ CSR chưa xác thực (chỉ cập nhật từ ứng viên được Admin chọn khi duyệt)

    await existing.save();
    this.invalidateCache(cleanId);
    await this.publishControlEvent('ENROLL_REQUEST', cleanId);

    this.logger.log(
      `[IoT-Enroll] Nhan CSR hop le tu ${cleanId} (${verified.keyAlgorithm}), Fingerprint=${verified.fingerprint} (candidates=${candidates.length}) -> Cho Admin IT duyet`,
    );

    return {
      status: 'PENDING_APPROVAL',
      deviceId: cleanId,
      fingerprint: verified.fingerprint,
    };
  }

  async approveEnroll(
    deviceId: string,
    adminIdentifier: string,
    expectedFingerprint?: string,
  ) {
    if (isReservedIotDeviceId(deviceId)) {
      throw new BadRequestException(`Không thể duyệt định danh đặc quyền bị cấm: ${deviceId}`);
    }

    // Chống Race Condition (double-click / 2 Admin duyệt đồng thời tạo 2 cert hợp lệ làm lọt serial khỏi CRL)
    if (this.inFlightApprovals.has(deviceId)) {
      throw new ConflictException(`Yêu cầu phê duyệt chứng chỉ cho ${deviceId} đang được xử lý`);
    }
    this.inFlightApprovals.add(deviceId);

    const redisClient = this.redisService?.getClient?.();
    const lockKey = `iot:approve:lock:${deviceId}`;
    let redisLockAcquired = false;
    if (redisClient && redisClient.status === 'ready') {
      try {
        const lockRes = await redisClient.set(lockKey, '1', 'EX', 15, 'NX');
        if (lockRes !== 'OK') {
          this.inFlightApprovals.delete(deviceId);
          throw new ConflictException(`Yêu cầu phê duyệt chứng chỉ cho ${deviceId} đang được xử lý ở phiên khác`);
        }
        redisLockAcquired = true;
      } catch (err) {
        if (err instanceof ConflictException) throw err;
      }
    }

    try {
      const existing = await this.stationModel
        .findOne({ deviceId })
        .select('+pendingCsrPem +pendingCsrCandidates')
        .exec();
      if (!existing) {
        throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
      }

      const candidates: PendingCsrCandidate[] = Array.isArray(existing.pendingCsrCandidates)
        ? existing.pendingCsrCandidates
        : [];
      if (candidates.length === 0 && existing.pendingCsrPem && existing.pendingFingerprint) {
        candidates.push({
          fingerprint: existing.pendingFingerprint,
          csrPem: existing.pendingCsrPem,
          fwVersion: existing.fwVersion,
          submittedAt: new Date(),
        });
      }

      if (existing.status !== 'PENDING_APPROVAL' || candidates.length === 0) {
        throw new BadRequestException(
          `Thiết bị ${deviceId} không có yêu cầu CSR đang chờ duyệt (trạng thái hiện tại: ${existing.status})`,
        );
      }

      const expiresAtMs = existing.enrollExpiresAt ? new Date(existing.enrollExpiresAt).getTime() : 0;
      if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
        throw new BadRequestException(
          `Cửa sổ đăng ký 15 phút của thiết bị ${deviceId} đã hết hạn. Vui lòng mở lại cửa sổ đăng ký mới (reopen-enroll)!`,
        );
      }

      const normExpected = expectedFingerprint
        ? this.pkiService.normalizeFingerprint(expectedFingerprint)
        : '';
      if (normExpected.length !== 16) {
        throw new BadRequestException(
          `Bắt buộc cung cấp chính xác SHA-256 SPKI Key Fingerprint (16 ký tự hex) đối chiếu từ phần cứng ESP32-S3 khi duyệt ${deviceId}!`,
        );
      }

      const selectedCandidate = candidates.find((c) =>
        this.timingSafeEqualStr(
          normExpected,
          this.pkiService.normalizeFingerprint(c.fingerprint),
        ),
      );
      if (!selectedCandidate) {
        throw new BadRequestException(
          `Fingerprint xác nhận (${expectedFingerprint}) không khớp với bất kỳ CSR nào đang chờ duyệt của ${deviceId}`,
        );
      }

      const signed = await this.pkiService.signDeviceCertificate(
        deviceId,
        selectedCandidate.csrPem,
        180,
      );

      existing.status = 'ACTIVE';
      existing.isActive = true;
      existing.publicKeyPem = signed.publicKeyPem;
      existing.certPem = signed.certPem;
      existing.certSerial = signed.serialNumber;
      existing.certFingerprint = signed.fingerprint;
      existing.certExpiresAt = signed.expiresAt;
      existing.certDeliveredAt = undefined;
      existing.pendingCsrPem = undefined;
      existing.pendingFingerprint = undefined;
      existing.pendingCsrCandidates = [];
      existing.pendingCandidateFingerprints = [];
      existing.enrollExpiresAt = undefined;
      if (selectedCandidate.fwVersion) {
        existing.fwVersion = selectedCandidate.fwVersion;
      }

      await existing.save();

      await this.clearRevokedInRedis(deviceId);
      this.invalidateCache(deviceId);
      this.commandPublisher?.onDeviceLifecycleReset?.(deviceId);
      await this.publishControlEvent('APPROVE', deviceId);

      const ctx = this.toVerifiedContext(existing);
      this.commandPublisher?.publishDeviceConfig(ctx);

      this.logger.log(
        `[IoT-PKI] Admin ${adminIdentifier} da duyet & ky X.509 Client Cert cho ${deviceId} (serial=${signed.serialNumber}, fp=${signed.fingerprint})`,
      );

      return this.toPublicStation(existing);
    } finally {
      this.inFlightApprovals.delete(deviceId);
      if (redisLockAcquired && redisClient && redisClient.status === 'ready') {
        await redisClient.del(lockKey).catch(() => {});
      }
    }
  }

  async getEnrollStatus(deviceId: string, fingerprint: string) {
    const cleanId = String(deviceId || '').trim();
    const normFp = this.pkiService.normalizeFingerprint(fingerprint);
    if (!DEVICE_ID_REGEX.test(cleanId) || isReservedIotDeviceId(cleanId) || normFp.length !== 16) {
      return { status: 'REJECTED' as const };
    }

    const existing = await this.stationModel
      .findOne({ deviceId: cleanId })
      .select('+certPem')
      .exec();
    if (!existing) {
      return { status: 'REJECTED' as const };
    }

    if (existing.status === 'PENDING_APPROVAL') {
      const expiresAtMs = existing.enrollExpiresAt ? new Date(existing.enrollExpiresAt).getTime() : 0;
      if (expiresAtMs > 0 && expiresAtMs <= Date.now()) {
        return { status: 'REJECTED' as const };
      }
      const fpList: string[] = Array.isArray(existing.pendingCandidateFingerprints) &&
        existing.pendingCandidateFingerprints.length > 0
        ? existing.pendingCandidateFingerprints
        : existing.pendingFingerprint
          ? [existing.pendingFingerprint]
          : [];
      const matchedPending = fpList.some((fp) =>
        this.timingSafeEqualStr(normFp, this.pkiService.normalizeFingerprint(fp)),
      );
      if (!matchedPending) {
        return { status: 'REJECTED' as const };
      }
      return { status: 'PENDING_APPROVAL' as const };
    }

    if (existing.status === 'ACTIVE' && existing.certPem && existing.certFingerprint) {
      const certNorm = this.pkiService.normalizeFingerprint(existing.certFingerprint);
      if (!this.timingSafeEqualStr(normFp, certNorm)) {
        return { status: 'REJECTED' as const };
      }

      const nowMs = Date.now();
      if (existing.certDeliveredAt) {
        const elapsed = nowMs - new Date(existing.certDeliveredAt).getTime();
        if (elapsed > CERT_DELIVERY_WINDOW_MS) {
          return { status: 'REJECTED' as const };
        }
      } else {
        existing.certDeliveredAt = new Date(nowMs);
        await existing.save();
      }

      await this.pkiService.ensurePkiBootstrapped();
      return {
        status: 'ACTIVE' as const,
        certPem: existing.certPem,
        caCertPem: this.pkiService.getCaCertPem(),
        mqttUri: process.env.IOT_MQTT_PUBLIC_URI || 'mqtts://mqtt.abcpharmacy.store:8883',
        config: {
          v: Number(existing.configVersion ?? 1),
          tempMin: Number(existing.tempMin ?? 10.0),
          tempMax: Number(existing.tempMax ?? 30.0),
          humMax: Number(existing.humMax ?? 90.0),
          fireThreshold: Number(existing.fireThreshold ?? 50.0),
        },
      };
    }

    return { status: 'REJECTED' as const };
  }

  // =========================================================================
  // QUẢN TRỊ VÒNG ĐỜI THIẾT BỊ IOT DÀNH RIÊNG CHO ADMIN IT
  // =========================================================================
  async listDevices() {
    const docs = await this.stationModel.find().sort({ createdAt: -1 }).lean().exec();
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
    if (isReservedIotDeviceId(deviceId)) {
      throw new BadRequestException(
        `Mã thiết bị "${deviceId}" trùng với định danh đặc quyền hệ thống và bị cấm sử dụng`,
      );
    }

    const targetType: 'WAREHOUSE' | 'BRANCH' =
      dto.targetType === 'BRANCH' ? 'BRANCH' : 'WAREHOUSE';
    const targetId =
      targetType === 'WAREHOUSE' ? 'CENTRAL_WH' : String(dto.targetId || '').trim();

    if (targetType === 'BRANCH' && !targetId) {
      throw new BadRequestException('Vui lòng chọn mã chi nhánh (targetId) cho thiết bị cơ sở');
    }

    const existing = await this.stationModel.findOne({ deviceId }).lean().exec();
    if (existing) {
      throw new ConflictException(`Thiết bị ${deviceId} đã tồn tại trong hệ thống`);
    }

    const tempMin = Number(dto.tempMin ?? 10.0);
    const tempMax = Number(dto.tempMax ?? 30.0);
    const humMax = Number(dto.humMax ?? 90.0);
    const fireThreshold = Number(dto.fireThreshold ?? 50.0);

    if (tempMin >= tempMax) {
      throw new BadRequestException('Nhiệt độ tối thiểu (tempMin) phải nhỏ hơn ngưỡng tối đa (tempMax)');
    }
    if (fireThreshold <= tempMax || fireThreshold > 100) {
      throw new BadRequestException('Ngưỡng báo cháy (fireThreshold) phải lớn hơn tempMax và <= 100°C');
    }

    const enrollExpiresAt = new Date(Date.now() + ENROLL_WINDOW_MS);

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
      status: 'AWAITING_ENROLL',
      isActive: false,
      online: false,
      configVersion: 1,
      enrollExpiresAt,
      revokedCertSerials: [],
      provisionedBy: adminIdentifier,
    });

    this.invalidateCache(deviceId);
    this.logger.log(
      `[IoT-Provision] Admin ${adminIdentifier} mo cua so dang ky 15p cho ${deviceId} -> ${targetType}:${targetId}`,
    );

    return this.toPublicStation(created);
  }

  async reopenEnroll(deviceId: string, adminIdentifier: string) {
    const existing = await this.stationModel.findOne({ deviceId }).exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }

    const extraRevoked: string[] = [];
    if (existing.certSerial) {
      const prevSerial = existing.certSerial.toUpperCase();
      const currentList = Array.isArray(existing.revokedCertSerials)
        ? existing.revokedCertSerials
        : [];
      if (!currentList.includes(prevSerial)) {
        currentList.push(prevSerial);
      }
      existing.revokedCertSerials = currentList;
      extraRevoked.push(prevSerial);

      await this.markRevokedInRedis(deviceId);
      await this.publishRevokedNoticeWithGrace(
        deviceId,
        'Chứng chỉ cũ đã bị thu hồi để cấp phát lại (re-enroll)',
      );
    }

    existing.status = 'AWAITING_ENROLL';
    existing.isActive = false;
    existing.online = false;
    existing.enrollExpiresAt = new Date(Date.now() + ENROLL_WINDOW_MS);
    existing.pendingCsrPem = undefined;
    existing.pendingFingerprint = undefined;
    existing.pendingCsrCandidates = [];
    existing.pendingCandidateFingerprints = [];
    existing.publicKeyPem = undefined;
    existing.certPem = undefined;
    existing.certSerial = undefined;
    existing.certFingerprint = undefined;
    existing.certExpiresAt = undefined;
    existing.certDeliveredAt = undefined;

    await existing.save();

    if (extraRevoked.length > 0) {
      await this.syncCrlFromDatabase(extraRevoked);
    }

    this.invalidateCache(deviceId);
    this.commandPublisher?.onDeviceLifecycleReset?.(deviceId);
    await this.publishControlEvent('REOPEN', deviceId);

    this.logger.warn(
      `[IoT-PKI] Admin ${adminIdentifier} mo lai cua so dang ky 15p cho ${deviceId} (revoked=${extraRevoked.join(',') || 'none'})`,
    );
    return this.toPublicStation(existing);
  }

  async revokeDevice(deviceId: string, adminIdentifier: string) {
    const existing = await this.stationModel.findOne({ deviceId }).exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }

    const extraRevoked: string[] = [];
    if (existing.certSerial) {
      const serial = existing.certSerial.toUpperCase();
      const currentList = Array.isArray(existing.revokedCertSerials)
        ? existing.revokedCertSerials
        : [];
      if (!currentList.includes(serial)) {
        currentList.push(serial);
      }
      existing.revokedCertSerials = currentList;
      extraRevoked.push(serial);
    }

    existing.status = 'REVOKED';
    existing.isActive = false;
    existing.online = false;
    existing.pendingCsrPem = undefined;
    existing.pendingFingerprint = undefined;
    existing.pendingCsrCandidates = [];
    existing.pendingCandidateFingerprints = [];
    existing.certPem = undefined;
    existing.enrollExpiresAt = undefined;

    await existing.save();

    await this.markRevokedInRedis(deviceId);
    // Phát thông báo revoked xuống thiết bị đang kết nối và đợi broker chuyển tiếp TRƯỚC khi ghi lại CRL kích hoạt restart Mosquitto
    await this.publishRevokedNoticeWithGrace(
      deviceId,
      'Thiết bị đã bị Admin IT thu hồi chứng chỉ vĩnh viễn (CRL)',
    );
    await this.syncCrlFromDatabase(extraRevoked);
    this.invalidateCache(deviceId);
    this.commandPublisher?.onDeviceLifecycleReset?.(deviceId);
    await this.publishControlEvent('REVOKE', deviceId);

    this.logger.warn(
      `[IoT-PKI] Admin ${adminIdentifier} da thu hoi vinh vien ${deviceId} (CRL serial=${extraRevoked.join(',') || 'none'})`,
    );
    return this.toPublicStation(existing);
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
        : dto.targetId !== undefined
          ? dto.targetId.trim()
          : existing.targetId;

    if (nextTargetType === 'BRANCH' && !nextTargetId) {
      throw new BadRequestException('Thiếu mã chi nhánh (targetId) khi gán cho cơ sở chi nhánh');
    }

    const nextTempMin = dto.tempMin !== undefined ? Number(dto.tempMin) : Number(existing.tempMin ?? 10.0);
    const nextTempMax = dto.tempMax !== undefined ? Number(dto.tempMax) : Number(existing.tempMax ?? 30.0);
    const nextHumMax = dto.humMax !== undefined ? Number(dto.humMax) : Number(existing.humMax ?? 90.0);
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
    existing.configVersion = Number(existing.configVersion ?? 1) + 1;

    await existing.save();
    this.invalidateCache(deviceId);
    await this.publishControlEvent('UPDATE', deviceId);

    if (existing.status === 'ACTIVE') {
      this.commandPublisher?.publishDeviceConfig(this.toVerifiedContext(existing));
    }

    return this.toPublicStation(existing);
  }

  private getAllowedOtaHosts(): Set<string> {
    const raw = (process.env.IOT_OTA_ALLOWED_HOSTS || '').trim();
    const list = raw
      ? raw
          .split(',')
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean)
      : DEFAULT_OTA_ALLOWED_HOSTS;
    return new Set(list);
  }

  private getOtaSigningPublicKey(): crypto.KeyObject | null {
    const rawPem = (process.env.IOT_OTA_SIGNING_PUBKEY_PEM || '').trim();
    if (!rawPem) return null;
    const normalizedPem = rawPem.replace(/\\n/g, '\n');
    const pubKey = crypto.createPublicKey(normalizedPem);
    const details = pubKey.asymmetricKeyDetails || {};
    if (
      pubKey.asymmetricKeyType !== 'ec' ||
      (details.namedCurve !== 'prime256v1' && details.namedCurve !== 'P-256')
    ) {
      throw new BadRequestException('IOT_OTA_SIGNING_PUBKEY_PEM phải là khóa công khai ECDSA P-256');
    }
    return pubKey;
  }

  private compareSemver(a: string, b: string): number {
    const parse = (v: string) => {
      const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v.trim());
      if (!m) return null;
      return { maj: Number(m[1]), min: Number(m[2]), pat: Number(m[3]), pre: m[4] || '' };
    };
    const pa = parse(a);
    const pb = parse(b);
    if (!pa || !pb) return -1;
    if (pa.maj !== pb.maj) return pa.maj > pb.maj ? 1 : -1;
    if (pa.min !== pb.min) return pa.min > pb.min ? 1 : -1;
    if (pa.pat !== pb.pat) return pa.pat > pb.pat ? 1 : -1;
    if (!pa.pre && pb.pre) return 1;
    if (pa.pre && !pb.pre) return -1;
    if (pa.pre !== pb.pre) return pa.pre > pb.pre ? 1 : -1;
    return 0;
  }

  async triggerOta(
    deviceId: string,
    dto: { version: string; url: string; sha256: string; signature: string },
    adminIdentifier: string,
  ) {
    const existing = await this.stationModel.findOne({ deviceId }).exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }
    if (existing.status !== 'ACTIVE') {
      throw new BadRequestException(
        `Chỉ có thể gửi lệnh Signed OTA cho thiết bị đang hoạt động (ACTIVE). Trạng thái hiện tại: ${existing.status}`,
      );
    }

    const version = String(dto.version || '').trim();
    if (!SEMVER_REGEX.test(version)) {
      throw new BadRequestException('Phiên bản firmware (version) phải đúng định dạng SemVer (ví dụ: 5.0.1)');
    }
    if (existing.fwVersion && SEMVER_REGEX.test(existing.fwVersion.trim())) {
      if (this.compareSemver(version, existing.fwVersion) <= 0) {
        throw new BadRequestException(
          `Chặn hạ cấp (Anti-Downgrade): phiên bản OTA (${version}) phải lớn hơn phiên bản hiện tại (${existing.fwVersion})`,
        );
      }
    }

    const urlStr = String(dto.url || '').trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlStr);
    } catch {
      throw new BadRequestException('URL firmware không hợp lệ');
    }
    if (parsedUrl.protocol !== 'https:') {
      throw new BadRequestException('Signed OTA bắt buộc sử dụng giao thức HTTPS');
    }
    if (parsedUrl.port && parsedUrl.port !== '443') {
      throw new BadRequestException(`URL firmware OTA chỉ được phép dùng cổng HTTPS chuẩn 443 (nhận được :${parsedUrl.port})`);
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new BadRequestException('URL firmware OTA không được chứa thông tin xác thực nhúng');
    }
    const allowedHosts = this.getAllowedOtaHosts();
    const targetHost = parsedUrl.hostname.toLowerCase();
    if (!allowedHosts.has(targetHost)) {
      throw new BadRequestException(
        `Tên miền tải OTA (${targetHost}) không nằm trong danh sách cho phép (${Array.from(allowedHosts).join(', ')})`,
      );
    }

    const sha256 = String(dto.sha256 || '').trim().toLowerCase();
    if (!SHA256_HEX_REGEX.test(sha256)) {
      throw new BadRequestException('Mã băm sha256 phải gồm đúng 64 ký tự hex');
    }

    const signature = String(dto.signature || '').trim();
    if (!signature || !/^[A-Za-z0-9+/=]+$/.test(signature)) {
      throw new BadRequestException('Chữ ký ECDSA OTA (signature Base64) không hợp lệ');
    }
    const sigBuf = Buffer.from(signature, 'base64');
    if (sigBuf.length < 64 || sigBuf.length > 76 || sigBuf[0] !== 0x30) {
      throw new BadRequestException(
        'Chữ ký ECDSA P-256 ASN.1 DER không đúng cấu trúc mật mã học',
      );
    }

    // Xác minh mật mã học chữ ký ràng buộc version + sha256 (`ABC_OTA_V1\n<version>\n<sha256>\n`)
    // Production bắt buộc fail-closed nếu chưa cấu hình IOT_OTA_SIGNING_PUBKEY_PEM
    const otaPubKey = this.getOtaSigningPublicKey();
    if (!otaPubKey) {
      if (process.env.NODE_ENV === 'production') {
        throw new BadRequestException(
          'Máy chủ chưa cấu hình IOT_OTA_SIGNING_PUBKEY_PEM để xác minh chữ ký Signed OTA trên Production',
        );
      }
    } else {
      const signingPayload = Buffer.from(`ABC_OTA_V1\n${version}\n${sha256}\n`, 'utf8');
      const sigValid = crypto.verify(
        'sha256',
        signingPayload,
        { key: otaPubKey, dsaEncoding: 'der' },
        sigBuf,
      );
      if (!sigValid) {
        throw new BadRequestException(
          'Chữ ký số ECDSA P-256 không khớp với cặp (version, sha256) của gói OTA!',
        );
      }
    }

    const otaTarget: IotOtaTarget = {
      version,
      url: urlStr,
      sha256,
      signature,
      issuedAt: new Date(),
    };

    existing.otaTarget = otaTarget;
    await existing.save();
    this.invalidateCache(deviceId);

    this.commandPublisher?.publishOtaCommand(deviceId, otaTarget);
    this.logger.log(
      `[IoT-OTA] Admin ${adminIdentifier} da phat lenh Signed OTA v${version} toi ${deviceId}`,
    );

    return {
      device: this.toPublicStation(existing),
      ota: otaTarget,
    };
  }

  async deleteDevice(deviceId: string, adminIdentifier: string) {
    const existing = await this.stationModel.findOne({ deviceId }).lean().exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy thiết bị IoT: ${deviceId}`);
    }

    const serialsToRevoke: string[] = [];
    if (existing.certSerial) serialsToRevoke.push(existing.certSerial.toUpperCase());
    if (Array.isArray(existing.revokedCertSerials)) {
      serialsToRevoke.push(...existing.revokedCertSerials);
    }

    await this.markRevokedInRedis(deviceId);
    await this.publishRevokedNoticeWithGrace(deviceId, 'Thiết bị đã bị gỡ khỏi hệ thống');
    // Xóa sạch retained messages (/cmd và /status) trên Mosquitto để tránh thiết bị tái cấp phát cùng deviceId ăn lại configVersion cũ
    this.commandPublisher?.clearRetainedDeviceTopics?.(deviceId);

    await this.stationModel.deleteOne({ deviceId }).exec();

    if (serialsToRevoke.length > 0) {
      await this.syncCrlFromDatabase(serialsToRevoke);
    }

    this.invalidateCache(deviceId);
    this.commandPublisher?.onDeviceLifecycleReset?.(deviceId);
    await this.publishControlEvent('DELETE', deviceId);

    this.logger.warn(
      `[IoT-Provision] Admin ${adminIdentifier} da thu hoi CRL & xoa thiet bi IoT ${deviceId}`,
    );
    return { deleted: true, deviceId };
  }

  // =========================================================================
  // PHÂN QUYỀN & CÔ LẬP CƠ SỞ (SINGLE SOURCE OF TRUTH TẠI GATEWAY - FAIL-CLOSED)
  // =========================================================================
  private buildScopeFilter(userRole?: string, userBranchId?: string): Record<string, any> | null {
    const role = String(userRole || '').toLowerCase().trim();
    if (!role) return null;
    if (role === 'admin' || role === 'director' || role === 'head_branch') {
      return {};
    }
    if (role === 'warehouse' || role === 'warehouse_manager' || role === 'warehouse_staff') {
      return { targetType: 'WAREHOUSE' };
    }
    if (role === 'branch' || role === 'pharmacist') {
      const cleanBranch = String(userBranchId || '').trim();
      if (!cleanBranch) return null;
      return { targetType: 'BRANCH', targetId: cleanBranch };
    }
    return null;
  }

  private isStationAllowedForUser(
    station: any,
    userRole?: string,
    userBranchId?: string,
  ): boolean {
    const role = String(userRole || '').toLowerCase().trim();
    if (!role) return false;
    if (role === 'admin' || role === 'director' || role === 'head_branch') {
      return true;
    }
    if (role === 'warehouse' || role === 'warehouse_manager' || role === 'warehouse_staff') {
      return (station?.targetType || 'WAREHOUSE') === 'WAREHOUSE';
    }
    if (role === 'branch' || role === 'pharmacist') {
      const cleanBranch = String(userBranchId || '').trim();
      if (!cleanBranch) return false;
      return (
        station?.targetType === 'BRANCH' &&
        String(station?.targetId || '').trim() === cleanBranch
      );
    }
    return false;
  }

  async getAuthorizedStations(userRole?: string, userBranchId?: string) {
    const scopeFilter = this.buildScopeFilter(userRole, userBranchId);
    if (scopeFilter === null) {
      return [];
    }
    const docs = await this.stationModel
      .find(scopeFilter)
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    return docs.map((d) => this.toPublicStation(d));
  }

  async resolveAuthorizedStation(
    deviceId?: string,
    userRole?: string,
    userBranchId?: string,
  ): Promise<{ forbidden?: boolean; station?: any; targetDeviceId?: string }> {
    const scopeFilter = this.buildScopeFilter(userRole, userBranchId);
    if (scopeFilter === null) {
      return { forbidden: true };
    }

    const role = String(userRole || '').toLowerCase().trim();
    const isGlobalRole = role === 'admin' || role === 'director' || role === 'head_branch';

    if (deviceId && deviceId.trim().length > 0) {
      const requestedId = deviceId.trim();
      const doc = await this.stationModel.findOne({ deviceId: requestedId }).lean().exec();

      if (doc && !this.isStationAllowedForUser(doc, userRole, userBranchId)) {
        return { forbidden: true };
      }
      if (!doc && !isGlobalRole) {
        return { forbidden: true };
      }
      return {
        station: doc ? this.toPublicStation(doc) : null,
        targetDeviceId: requestedId,
      };
    }

    const latestActive = await this.stationModel
      .findOne({ ...scopeFilter, status: 'ACTIVE' })
      .sort({ lastSeenAt: -1, updatedAt: -1 })
      .lean()
      .exec();

    if (latestActive?.deviceId) {
      return {
        station: this.toPublicStation(latestActive),
        targetDeviceId: latestActive.deviceId,
      };
    }

    const fallbackStation = await this.stationModel
      .findOne(scopeFilter)
      .sort({ lastSeenAt: -1, updatedAt: -1 })
      .lean()
      .exec();

    if (fallbackStation?.deviceId) {
      return {
        station: this.toPublicStation(fallbackStation),
        targetDeviceId: fallbackStation.deviceId,
      };
    }

    return { station: null, targetDeviceId: undefined };
  }
}
