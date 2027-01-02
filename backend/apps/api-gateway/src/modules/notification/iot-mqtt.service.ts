import {
  Injectable,
  Inject,
  Logger,
  Optional,
  OnModuleInit,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import * as crypto from 'crypto';
import * as mqtt from 'mqtt';
import { AppWebsocketGateway } from '../websocket/websocket.gateway';
import { PushNotificationService } from './push-notification.service';
import { NotificationService } from './notification.service';
import {
  IotCommandPublisher,
  IotDeviceService,
  VerifiedStationContext,
} from './iot-device.service';
import { IotPkiService } from '../../utils/security/iot-pki.service';
import { IotOtaTarget } from './schemas/sensor-station.schema';
import { RedisService } from '../redis/redis.service';

const TOPIC_REGEX = /^abcpharmacy\/devices\/([A-Za-z0-9_-]{4,32})\/(telemetry|status)$/;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_BATCH_RECORDS = 100;
const TEMP_MIN_PHYSICAL = -40;
const TEMP_MAX_PHYSICAL = 125;
const HUM_MIN_PHYSICAL = 0;
const HUM_MAX_PHYSICAL = 100;
const ALERT_COOLDOWN_SEC = 30;
const parseFireCooldownSec = (raw?: string): number => {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 10;
  return Math.min(300, Math.max(5, Math.floor(parsed)));
};
const FIRE_ALERT_COOLDOWN_SEC = parseFireCooldownSec(process.env.IOT_FIRE_ALERT_COOLDOWN_SEC);
const ALERT_VIOLATION_WINDOW_SEC = 60;
const BATCH_LIVE_ALERT_WINDOW_SEC = 300; // Chỉ phát báo cháy/cảnh báo realtime cho bản ghi batch mới trong vòng 5 phút gần nhất
const MAX_LOCAL_SEQ_ENTRIES = 500;
const KAFKA_INGEST_NORMAL_INTERVAL_SEC = 60; // Khớp chu kỳ lưu MongoDB của TelemetryService khi bình thường
const KAFKA_INGEST_ALERT_INTERVAL_SEC = 30;  // Khớp chu kỳ lưu MongoDB của TelemetryService khi vi phạm GSP
const KAFKA_INGEST_FIRE_INTERVAL_SEC = 10;   // Chu kỳ lưu nhanh khi đang cháy kéo dài (phát ngay giây đầu + mỗi 10s)

/**
 * Redis Lua script nguyên tử chống TOCTOU Race Condition cho Anti-Replay (boot, seq).
 * Lưu bền vững KHÔNG đặt TTL để không bị volatile-lru evict hoặc hết hạn sau 24h cho phép replay batch 7 ngày.
 */
const ATOMIC_ADVANCE_SEQ_LUA = `
local key = KEYS[1]
local cur = redis.call('GET', key)
local curBoot = 0
local curSeq = 0
if cur then
  local sep = string.find(cur, ':')
  if sep then
    curBoot = tonumber(string.sub(cur, 1, sep - 1)) or 0
    curSeq = tonumber(string.sub(cur, sep + 1)) or 0
  else
    curSeq = tonumber(cur) or 0
  end
end
for i = 1, #ARGV, 2 do
  local b = tonumber(ARGV[i])
  local s = tonumber(ARGV[i + 1])
  if not b or not s or b < 0 or s <= 0 then
    return 0
  end
  if (b < curBoot) or (b == curBoot and s <= curSeq) then
    return 0
  end
  curBoot = b
  curSeq = s
end
redis.call('SET', key, tostring(curBoot) .. ':' .. tostring(curSeq))
return 1
`;

/**
 * Redis Lua script nguyên tử dành riêng cho Offline Batch:
 * 1. Bắt buộc nội bộ batch phải tăng nghiêm ngặt (chống payload trộn thứ tự/giả mạo).
 * 2. Bỏ qua các bản ghi đầu batch đã từng được Gateway nhận (do timeout PUBACK QoS 1 ở mạch ESP32)
 *    thay vì hủy sạch 19 bản ghi mới hợp lệ phía sau.
 * 3. Trả về vị trí 1-based của bản ghi mới đầu tiên (hoặc 0 nếu toàn bộ là replay/không hợp lệ).
 */
const ATOMIC_ADVANCE_BATCH_SEQ_LUA = `
-- BATCH_DEDUP_ADVANCE
local key = KEYS[1]
if #ARGV < 2 or (#ARGV % 2) ~= 0 then
  return 0
end
local prevB = -1
local prevS = 0
for i = 1, #ARGV, 2 do
  local b = tonumber(ARGV[i])
  local s = tonumber(ARGV[i + 1])
  if not b or not s or b < 0 or s <= 0 then
    return 0
  end
  if i > 1 and ((b < prevB) or (b == prevB and s <= prevS)) then
    return 0
  end
  prevB = b
  prevS = s
end
local cur = redis.call('GET', key)
local curBoot = 0
local curSeq = 0
if cur then
  local sep = string.find(cur, ':')
  if sep then
    curBoot = tonumber(string.sub(cur, 1, sep - 1)) or 0
    curSeq = tonumber(string.sub(cur, sep + 1)) or 0
  else
    curSeq = tonumber(cur) or 0
  end
end
local firstFreshIdx = 0
for i = 1, #ARGV, 2 do
  local b = tonumber(ARGV[i])
  local s = tonumber(ARGV[i + 1])
  if (b > curBoot) or (b == curBoot and s > curSeq) then
    firstFreshIdx = math.floor((i + 1) / 2)
    break
  end
end
if firstFreshIdx == 0 then
  return 0
end
redis.call('SET', key, tostring(prevB) .. ':' .. tostring(prevS))
return firstFreshIdx
`;

/**
 * Redis Lua script nguyên tử đếm vi phạm GSP liên tiếp (INCRBY + EXPIRE) tránh rơi TTL khi lỗi mạng giữa 2 lệnh.
 */
const ATOMIC_INCR_VIOLATION_LUA = `
-- VIOLATION_INCR_EXPIRE
local c = redis.call('INCRBY', KEYS[1], tonumber(ARGV[1]))
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
return c
`;

@Injectable()
export class IotMqttService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, IotCommandPublisher
{
  private readonly logger = new Logger(IotMqttService.name);
  private client: mqtt.MqttClient | null = null;
  private lastBrokerErrorLogAt = 0;
  // Bộ nhớ dự phòng watermark (boot, seq), fire_override watermark, cooldown & violation count khi Redis tạm mất kết nối
  private readonly localSeqWatermark = new Map<string, { boot: number; seq: number }>();
  private readonly localFireSeqWatermark = new Map<string, { boot: number; seq: number }>();
  private readonly localAlertCooldown = new Map<string, number>();
  private readonly localWsAlertCooldown = new Map<string, number>();
  private readonly localViolationCount = new Map<string, { count: number; expireAt: number }>();
  // Mốc emit Kafka gần nhất cho luồng 1Hz để giảm ~97% message dư thừa (WebSocket vẫn phát đủ 1Hz & Anti-Replay vẫn chạy đủ 1Hz)
  private readonly lastKafkaIngestMap = new Map<
    string,
    { timestamp: number; boot: number; alert: boolean; fire: boolean }
  >();

  public onDeviceLifecycleReset(deviceId: string): void {
    if (!deviceId) return;
    this.localSeqWatermark.delete(deviceId);
    this.localFireSeqWatermark.delete(deviceId);
    this.localAlertCooldown.delete(`fire:${deviceId}`);
    this.localAlertCooldown.delete(`gsp:${deviceId}`);
    this.localWsAlertCooldown.delete(deviceId);
    this.localViolationCount.delete(deviceId);
    this.lastKafkaIngestMap.delete(deviceId);
  }

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly wsGateway: AppWebsocketGateway,
    private readonly pushService: PushNotificationService,
    private readonly notificationService: NotificationService,
    private readonly iotDeviceService: IotDeviceService,
    private readonly pkiService: IotPkiService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.iotDeviceService.registerCommandPublisher(this);
  }

  /**
   * Chỉ mở kết nối MQTT Broker SAU KHI toàn bộ onModuleInit() (bao gồm AppGatewayModule đăng ký đủ
   * mọi Kafka .reply topic & connect()) đã hoàn tất, triệt tiêu hoàn toàn race condition làm .emit()
   * kích hoạt kết nối Kafka sớm và làm rớt các topic .reply.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.IOT_MQTT_DISABLED === 'true') {
      return;
    }

    await this.connectBroker();
  }

  onModuleDestroy(): void {
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // Bỏ qua lỗi khi đóng kết nối MQTT
      }
      this.client = null;
    }
  }

  private async connectBroker(): Promise<void> {
    const brokerUrl = process.env.IOT_MQTT_URL?.trim() || 'mqtts://mosquitto:8884';
    const isTlsBroker = brokerUrl.startsWith('mqtts://') || brokerUrl.startsWith('ssl://');
    if (process.env.NODE_ENV === 'production' && !isTlsBroker) {
      this.logger.error(
        `[IoT-MQTT-SEC] TU CHOI ket noi plaintext MQTT tren Production (${brokerUrl}) — bat buoc mqtts:// + mTLS!`,
      );
      return;
    }

    try {
      await this.pkiService.ensurePkiBootstrapped();
      const creds = this.pkiService.getGatewayCredentials();

      const clientId = `api-gateway-${crypto.randomBytes(4).toString('hex')}`;
      const options: mqtt.IClientOptions = {
        clientId,
        clean: true,
        reconnectPeriod: 5000,
        connectTimeout: 5000,
        keepalive: 30,
      };

      if (isTlsBroker) {
        options.ca = creds.ca;
        options.cert = creds.cert;
        options.key = creds.key;
        options.rejectUnauthorized = true;
      }

      const client = mqtt.connect(brokerUrl, options);
      this.client = client;

      client.on('connect', () => {
        this.logger.log(`[IoT-MQTT] Da ket noi mTLS thanh cong toi Mosquitto Broker (${brokerUrl})`);
        client.subscribe(
          ['abcpharmacy/devices/+/telemetry', 'abcpharmacy/devices/+/status'],
          { qos: 1 },
          (err) => {
            if (err) {
              this.logger.error(`[IoT-MQTT] Loi subscribe topic IoT: ${err.message}`);
            } else {
              this.logger.log(
                '[IoT-MQTT] Da dang ky lang nghe abcpharmacy/devices/+/telemetry & /status',
              );
            }
          },
        );
      });

      client.on('message', (topic: string, payload: Buffer, packet?: mqtt.IPublishPacket) => {
        const isRetained = Boolean(packet?.retain);
        void this.handleMqttMessage(topic, payload, isRetained).catch((err: any) => {
          this.logger.warn(`[IoT-MQTT] Loi xu ly message ${topic}: ${err?.message}`);
        });
      });

      client.on('error', (err: any) => {
        const now = Date.now();
        if (now - this.lastBrokerErrorLogAt > 30_000) {
          this.lastBrokerErrorLogAt = now;
          this.logger.warn(
            `[IoT-MQTT] Chua ket noi duoc Mosquitto (${brokerUrl}): ${err?.message || err} — se tu dong thu lai`,
          );
        }
      });
    } catch (err: any) {
      this.logger.warn(
        `[IoT-MQTT] Bo qua ket noi Mosquitto khoi dong (${brokerUrl}): ${err?.message || err}`,
      );
    }
  }

  // =========================================================================
  // ĐẨY LỆNH 2 CHIỀU TỪ GATEWAY XUỐNG ESP32-S3 (CONFIG / OTA / REVOKED)
  // =========================================================================
  public publishDeviceConfig(station: VerifiedStationContext): void {
    if (!this.client?.connected) return;
    const topic = `abcpharmacy/devices/${station.deviceId}/cmd`;
    const payload = JSON.stringify({
      type: 'config',
      v: Number(station.configVersion ?? 1),
      tempMin: Number(station.tempMin ?? 10.0),
      tempMax: Number(station.tempMax ?? 30.0),
      humMax: Number(station.humMax ?? 90.0),
      fireThreshold: Number(station.fireThreshold ?? 50.0),
    });
    this.client.publish(topic, payload, { qos: 1, retain: true }, (err) => {
      if (err) {
        this.logger.warn(`[IoT-MQTT] Loi gui config toi ${station.deviceId}: ${err.message}`);
      }
    });
  }

  public publishOtaCommand(deviceId: string, ota: IotOtaTarget): void {
    if (!this.client?.connected) {
      this.logger.warn(`[IoT-MQTT] Broker chua ket noi — lenh OTA v${ota.version} cho ${deviceId} chua duoc day`);
      return;
    }
    const topic = `abcpharmacy/devices/${deviceId}/cmd`;
    const payload = JSON.stringify({
      type: 'ota',
      version: ota.version,
      url: ota.url,
      sha256: ota.sha256,
      signature: ota.signature,
    });
    this.client.publish(topic, payload, { qos: 1, retain: false }, (err) => {
      if (err) {
        this.logger.warn(`[IoT-MQTT] Loi gui lenh OTA toi ${deviceId}: ${err.message}`);
      }
    });
  }

  public clearRetainedDeviceTopics(deviceId: string): void {
    if (!this.client?.connected || !deviceId) return;
    const topics = [
      `abcpharmacy/devices/${deviceId}/cmd`,
      `abcpharmacy/devices/${deviceId}/status`,
    ];
    for (const topic of topics) {
      this.client.publish(topic, '', { qos: 1, retain: true }, (err) => {
        if (err) {
          this.logger.warn(`[IoT-MQTT] Loi xoa retained topic ${topic}: ${err.message}`);
        }
      });
    }
  }

  private compareSemver(a: string, b: string): number {
    const parse = (v: string) => {
      const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(String(v || '').trim());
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

  public publishRevokedNotice(deviceId: string, reason: string): Promise<void> {
    if (!this.client?.connected) return Promise.resolve();
    const topic = `abcpharmacy/devices/${deviceId}/cmd`;
    const payload = JSON.stringify({
      type: 'revoked',
      reason,
    });
    // Tuyệt đối KHÔNG dùng retain: true cho thông báo revoked để tránh kẹt tin cũ trên broker
    // làm khóa nhầm thiết bị sau khi Admin IT re-enroll; thiết bị offline đã bị chặn ở tầng TLS bởi CRL.
    // Đợi tối đa 300ms để Broker nhận xong gói QoS 1 trước khi ghi CRL kích hoạt restart Mosquitto.
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const timer = setTimeout(done, 300);
      timer.unref?.();
      this.client!.publish(topic, payload, { qos: 1, retain: false }, (err) => {
        clearTimeout(timer);
        if (err) {
          this.logger.warn(`[IoT-MQTT] Loi gui thong bao revoked toi ${deviceId}: ${err.message}`);
        }
        done();
      });
    });
  }

  // =========================================================================
  // TIẾP NHẬN & XÁC THỰC MESSAGE TỪ MOSQUITTO (mTLS + CN ACL + REDIS 0MS REVOKE)
  // =========================================================================
  public async handleMqttMessage(
    topic: string,
    payloadBuf: Buffer,
    isRetained: boolean = false,
  ): Promise<void> {
    const match = TOPIC_REGEX.exec(topic);
    if (!match) return;

    if (!payloadBuf || payloadBuf.length === 0 || payloadBuf.length > MAX_PAYLOAD_BYTES) {
      return;
    }

    const topicDeviceId = match[1];
    const channelType = match[2] as 'telemetry' | 'status';

    let data: any;
    try {
      data = JSON.parse(payloadBuf.toString('utf8'));
    } catch {
      this.logger.warn(`[IoT-MQTT] JSON khong hop le tu ${topic}`);
      return;
    }

    if (!data || typeof data !== 'object') return;

    // Tuyệt đối không tin payload device_id nếu khác với CN trên topic (chống spoofing)
    const claimedId = data.device_id ?? data.deviceId;
    if (claimedId !== undefined && String(claimedId).trim() !== topicDeviceId) {
      this.logger.warn(
        `[IoT-MQTT-SEC] Phat hien gia mao device_id trong payload (${claimedId}) khac topic (${topicDeviceId}) -> Loai bo`,
      );
      return;
    }

    // Kiểm tra thu hồi tức thời 0ms trong Redis; nếu Redis tạm mất kết nối -> fail-closed (bỏ qua stationCache, đọc thẳng MongoDB)
    let bypassStationCache = false;
    if (typeof (this.iotDeviceService as any).checkDeviceRevokedInRedis === 'function') {
      const redisRevokeState = await this.iotDeviceService.checkDeviceRevokedInRedis(topicDeviceId);
      if (redisRevokeState === 'REVOKED') {
        this.logger.warn(
          `[IoT-MQTT-SEC] Tu choi goi tin tu thiet bi da bi thu hoi (Redis 0ms): ${topicDeviceId}`,
        );
        return;
      }
      if (redisRevokeState === 'UNAVAILABLE') {
        bypassStationCache = true;
      }
    } else {
      const isRevokedRedis = await this.iotDeviceService.isDeviceRevokedInRedis(topicDeviceId);
      if (isRevokedRedis) {
        this.logger.warn(
          `[IoT-MQTT-SEC] Tu choi goi tin tu thiet bi da bi thu hoi (Redis 0ms): ${topicDeviceId}`,
        );
        return;
      }
    }

    const station = await this.iotDeviceService.getStationContext(
      topicDeviceId,
      bypassStationCache ? { bypassCache: true } : undefined,
    );
    if (!station || station.status !== 'ACTIVE') {
      this.logger.warn(
        `[IoT-MQTT-SEC] Tu choi goi tin tu ${topicDeviceId} (trang thai=${station?.status || 'NOT_FOUND'})`,
      );
      return;
    }

    if (channelType === 'status') {
      await this.handleStatusMessage(station, data, isRetained);
      return;
    }

    // Chặn tuyệt đối gói retained trên /telemetry (tránh tái kích hoạt báo cháy cũ sau mỗi lần Gateway reconnect)
    if (isRetained) {
      this.logger.warn(
        `[IoT-MQTT-SEC] Loai bo goi tin telemetry co co retain=true tu ${station.deviceId}`,
      );
      return;
    }

    await this.handleTelemetryMessage(station, data);
  }

  private async handleStatusMessage(
    station: VerifiedStationContext,
    data: any,
    isRetained: boolean,
  ): Promise<void> {
    const online = Boolean(data.online);
    const fwVersion = data.fw_version || data.fwVersion;
    await this.iotDeviceService.updatePresence(station.deviceId, { online, fwVersion });

    if (online) {
      // KHÔNG reset watermark iot:seq từ payload /status để chặn client tự xóa Anti-Replay.
      // Thiết bị sau khi reboot hợp lệ sẽ tự tăng trường monotonic `boot` lưu trong NVS.
      if (!isRetained && typeof (this.iotDeviceService as any).markCertProvisionedOnline === 'function') {
        await this.iotDeviceService.markCertProvisionedOnline(station.deviceId);
      }
      this.publishDeviceConfig(station);

      // Nếu thiết bị vừa online lại mà đang có lệnh Signed OTA mới hơn phiên bản firmware hiện tại -> tự động phát lại (chống rơi gói khi offline)
      if (
        !isRetained &&
        station.otaTarget?.version &&
        station.otaTarget?.url &&
        station.otaTarget?.sha256 &&
        station.otaTarget?.signature
      ) {
        const needsOta =
          !fwVersion || this.compareSemver(station.otaTarget.version, String(fwVersion)) > 0;
        if (needsOta) {
          this.publishOtaCommand(station.deviceId, station.otaTarget);
        }
      }
    }
  }

  private validateAndNormalizeRecord(raw: any, nowSec: number, isBatch: boolean) {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Dữ liệu bản ghi cảm biến không hợp lệ');
    }

    const metrics = raw.metrics || {};
    const temp = Number(metrics.temperature);
    const hum = Number(metrics.humidity);

    if (!Number.isFinite(temp) || temp < TEMP_MIN_PHYSICAL || temp > TEMP_MAX_PHYSICAL) {
      throw new Error(`Giá trị nhiệt độ vượt biên vật lý: ${metrics.temperature}`);
    }
    if (!Number.isFinite(hum) || hum < HUM_MIN_PHYSICAL || hum > HUM_MAX_PHYSICAL) {
      throw new Error(`Giá trị độ ẩm vượt biên vật lý: ${metrics.humidity}`);
    }

    const safeNumber = (v: any, fallback = 0): number => {
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };

    const rawSeq = Number(raw.seq);
    if (!Number.isInteger(rawSeq) || rawSeq <= 0) {
      throw new Error(`Số thứ tự chống phát lại (seq) không hợp lệ: ${raw.seq}`);
    }
    const rawBoot = raw.boot !== undefined ? Number(raw.boot) : 0;
    if (!Number.isInteger(rawBoot) || rawBoot < 0) {
      throw new Error(`Chỉ số bootCount (boot) không hợp lệ: ${raw.boot}`);
    }

    // Bản ghi realtime luôn dùng thời gian chuẩn của máy chủ; bản ghi batch offline kẹp trong [now-7d, now+5m]
    let timestamp = nowSec;
    if (isBatch) {
      const tsRaw = Number(raw.timestamp);
      if (Number.isFinite(tsRaw) && tsRaw >= nowSec - 7 * 86400 && tsRaw <= nowSec + 300) {
        timestamp = Math.floor(tsRaw);
      }
    }

    return {
      timestamp,
      boot: rawBoot,
      seq: rawSeq,
      metrics: {
        temperature: Number(temp.toFixed(2)),
        humidity: Number(hum.toFixed(2)),
        dew_point: Number(safeNumber(metrics.dew_point ?? metrics.dewPoint, 0).toFixed(2)),
        vpd: Number(Math.max(0, safeNumber(metrics.vpd, 0)).toFixed(2)),
      },
      diagnostics: {
        chip_temp: Number(safeNumber(raw.diagnostics?.chip_temp ?? raw.diagnostics?.chipTemp, 0).toFixed(1)),
        cpu_load: Number(
          Math.min(100, Math.max(0, safeNumber(raw.diagnostics?.cpu_load ?? raw.diagnostics?.cpuLoad, 0))).toFixed(1),
        ),
        cpu0: Number(Math.min(100, Math.max(0, safeNumber(raw.diagnostics?.cpu0, 0))).toFixed(1)),
        cpu1: Number(Math.min(100, Math.max(0, safeNumber(raw.diagnostics?.cpu1, 0))).toFixed(1)),
        free_heap: Math.max(0, Math.floor(safeNumber(raw.diagnostics?.free_heap ?? raw.diagnostics?.freeHeap, 0))),
        uptime_sec: Math.max(0, Math.floor(safeNumber(raw.diagnostics?.uptime_sec ?? raw.diagnostics?.uptimeSec, 0))),
        wifi_rssi: Math.floor(safeNumber(raw.diagnostics?.wifi_rssi ?? raw.diagnostics?.wifiRssi, 0)),
      },
      status: {
        alert: Boolean(raw.status?.alert),
        sensor_valid: raw.status?.sensor_valid !== undefined ? Boolean(raw.status.sensor_valid) : true,
      },
    };
  }

  /**
   * Kiểm tra cặp số thứ tự đơn điệu tăng (boot, seq) nguyên tử bằng Redis Lua Script chống Replay & TOCTOU Race Condition.
   * - Từ chối tuyệt đối seq <= 0 hoặc mảng rỗng.
   * - Cho phép thiết bị reboot hợp lệ khi NVS boot tăng (boot_new > boot_cur), không cần reset qua /status.
   * - Khi Redis tạm mất kết nối, fallback sang localSeqWatermark (không fail-open).
   */
  private checkAndAdvanceLocalSeq(
    deviceId: string,
    pairs: Array<{ boot: number; seq: number }>,
    watermarkMap: Map<string, { boot: number; seq: number }> = this.localSeqWatermark,
  ): boolean {
    if (watermarkMap.size >= MAX_LOCAL_SEQ_ENTRIES && !watermarkMap.has(deviceId)) {
      const oldest = watermarkMap.keys().next().value;
      if (oldest) watermarkMap.delete(oldest);
    }
    const prev = watermarkMap.get(deviceId) || { boot: 0, seq: 0 };
    let curBoot = prev.boot;
    let curSeq = prev.seq;
    for (const p of pairs) {
      if (!Number.isInteger(p.boot) || p.boot < 0 || !Number.isInteger(p.seq) || p.seq <= 0) {
        return false;
      }
      if (p.boot < curBoot || (p.boot === curBoot && p.seq <= curSeq)) {
        return false;
      }
      curBoot = p.boot;
      curSeq = p.seq;
    }
    watermarkMap.set(deviceId, { boot: curBoot, seq: curSeq });
    return true;
  }

  private async checkAndAdvanceSeq(
    deviceId: string,
    pairs: Array<{ boot: number; seq: number }>,
    options?: { keyPrefix?: string; localMap?: Map<string, { boot: number; seq: number }> },
  ): Promise<boolean> {
    if (!Array.isArray(pairs) || pairs.length === 0) return false;
    for (const p of pairs) {
      if (!Number.isInteger(p.boot) || p.boot < 0 || !Number.isInteger(p.seq) || p.seq <= 0) {
        this.logger.warn(
          `[IoT-MQTT-SEC] Tu choi (boot=${p?.boot}, seq=${p?.seq}) khong hop le tu ${deviceId}`,
        );
        return false;
      }
    }

    const keyPrefix = options?.keyPrefix || 'iot:seq';
    const localMap = options?.localMap || this.localSeqWatermark;

    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') {
      const localOk = this.checkAndAdvanceLocalSeq(deviceId, pairs, localMap);
      if (!localOk) {
        this.logger.warn(
          `[IoT-MQTT-SEC] Phat hien Replay (local fallback) tu ${deviceId} -> Loai bo`,
        );
      }
      return localOk;
    }

    const key = `${keyPrefix}:${deviceId}`;
    try {
      if (typeof (client as any).eval === 'function') {
        const argv: string[] = [];
        for (const p of pairs) {
          argv.push(String(p.boot), String(p.seq));
        }
        const ok = await (client as any).eval(ATOMIC_ADVANCE_SEQ_LUA, 1, key, ...argv);
        if (Number(ok) !== 1) {
          this.logger.warn(
            `[IoT-MQTT-SEC] Phat hien Replay/Out-of-order (boot,seq) tu ${deviceId} -> Loai bo`,
          );
          return false;
        }
        const last = pairs[pairs.length - 1];
        localMap.set(deviceId, { boot: last.boot, seq: last.seq });
        return true;
      }

      // Fallback cho môi trường mock không cài đặt client.eval
      const rawPrev = await client.get(key);
      let curBoot = 0;
      let curSeq = 0;
      if (rawPrev !== null) {
        const parts = String(rawPrev).split(':');
        if (parts.length === 2) {
          curBoot = Number(parts[0]) || 0;
          curSeq = Number(parts[1]) || 0;
        } else {
          curSeq = Number(rawPrev) || 0;
        }
      }
      for (const p of pairs) {
        if (p.boot < curBoot || (p.boot === curBoot && p.seq <= curSeq)) {
          this.logger.warn(
            `[IoT-MQTT-SEC] Phat hien Replay/Out-of-order (${p.boot}:${p.seq} <= ${curBoot}:${curSeq}) tu ${deviceId} -> Loai bo`,
          );
          return false;
        }
        curBoot = p.boot;
        curSeq = p.seq;
      }
      await client.set(key, `${curBoot}:${curSeq}`);
      localMap.set(deviceId, { boot: curBoot, seq: curSeq });
      return true;
    } catch (err: any) {
      this.logger.warn(`[IoT-MQTT] Loi kiem tra Redis seq cho ${deviceId}, dung local fallback: ${err?.message}`);
      return this.checkAndAdvanceLocalSeq(deviceId, pairs, localMap);
    }
  }

  private filterAndAdvanceLocalBatchSeq(
    deviceId: string,
    pairs: Array<{ boot: number; seq: number }>,
  ): number {
    if (!Array.isArray(pairs) || pairs.length === 0) return -1;
    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[i];
      if (!Number.isInteger(p.boot) || p.boot < 0 || !Number.isInteger(p.seq) || p.seq <= 0) {
        return -1;
      }
      if (i > 0) {
        const prev = pairs[i - 1];
        if (p.boot < prev.boot || (p.boot === prev.boot && p.seq <= prev.seq)) {
          return -1;
        }
      }
    }
    if (this.localSeqWatermark.size >= MAX_LOCAL_SEQ_ENTRIES && !this.localSeqWatermark.has(deviceId)) {
      const oldest = this.localSeqWatermark.keys().next().value;
      if (oldest) this.localSeqWatermark.delete(oldest);
    }
    const cur = this.localSeqWatermark.get(deviceId) || { boot: 0, seq: 0 };
    const firstFresh = pairs.findIndex(
      (p) => p.boot > cur.boot || (p.boot === cur.boot && p.seq > cur.seq),
    );
    if (firstFresh < 0) return -1;
    const last = pairs[pairs.length - 1];
    this.localSeqWatermark.set(deviceId, { boot: last.boot, seq: last.seq });
    return firstFresh;
  }

  /**
   * Chống Replay & khử trùng lặp cục bộ cho batch offline (trả về chỉ số 0-based của bản ghi mới đầu tiên, hoặc -1 nếu loại bỏ).
   */
  private async filterAndAdvanceBatchSeq(
    deviceId: string,
    pairs: Array<{ boot: number; seq: number }>,
  ): Promise<number> {
    if (!Array.isArray(pairs) || pairs.length === 0) return -1;
    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[i];
      if (!Number.isInteger(p.boot) || p.boot < 0 || !Number.isInteger(p.seq) || p.seq <= 0) {
        return -1;
      }
      if (i > 0) {
        const prev = pairs[i - 1];
        if (p.boot < prev.boot || (p.boot === prev.boot && p.seq <= prev.seq)) {
          this.logger.warn(
            `[IoT-MQTT-SEC] Batch chua thu tu (boot,seq) khong don dieu tu ${deviceId} -> Loai bo`,
          );
          return -1;
        }
      }
    }

    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') {
      const idx = this.filterAndAdvanceLocalBatchSeq(deviceId, pairs);
      if (idx < 0) {
        this.logger.warn(`[IoT-MQTT-SEC] Phat hien Replay batch (local fallback) tu ${deviceId} -> Loai bo`);
      }
      return idx;
    }

    const key = `iot:seq:${deviceId}`;
    try {
      if (typeof (client as any).eval === 'function') {
        const argv: string[] = [];
        for (const p of pairs) {
          argv.push(String(p.boot), String(p.seq));
        }
        const firstFreshOneBased = Number(
          await (client as any).eval(ATOMIC_ADVANCE_BATCH_SEQ_LUA, 1, key, ...argv),
        );
        if (!Number.isInteger(firstFreshOneBased) || firstFreshOneBased <= 0) {
          this.logger.warn(
            `[IoT-MQTT-SEC] Phat hien Replay/Out-of-order batch (boot,seq) tu ${deviceId} -> Loai bo`,
          );
          return -1;
        }
        const last = pairs[pairs.length - 1];
        this.localSeqWatermark.set(deviceId, { boot: last.boot, seq: last.seq });
        return firstFreshOneBased - 1;
      }

      const rawPrev = await client.get(key);
      let curBoot = 0;
      let curSeq = 0;
      if (rawPrev !== null) {
        const parts = String(rawPrev).split(':');
        if (parts.length === 2) {
          curBoot = Number(parts[0]) || 0;
          curSeq = Number(parts[1]) || 0;
        } else {
          curSeq = Number(rawPrev) || 0;
        }
      }
      const firstFresh = pairs.findIndex(
        (p) => p.boot > curBoot || (p.boot === curBoot && p.seq > curSeq),
      );
      if (firstFresh < 0) {
        this.logger.warn(`[IoT-MQTT-SEC] Phat hien Replay batch tu ${deviceId} -> Loai bo`);
        return -1;
      }
      const last = pairs[pairs.length - 1];
      await client.set(key, `${last.boot}:${last.seq}`);
      this.localSeqWatermark.set(deviceId, { boot: last.boot, seq: last.seq });
      return firstFresh;
    } catch (err: any) {
      this.logger.warn(`[IoT-MQTT] Loi kiem tra Redis batch seq cho ${deviceId}, dung local fallback: ${err?.message}`);
      return this.filterAndAdvanceLocalBatchSeq(deviceId, pairs);
    }
  }

  private getTargetRealtimeRooms(station: VerifiedStationContext): {
    facilityRoom: string;
    managerRoom: string;
    viewerRooms: string[];
  } {
    const isBranch = station.targetType === 'BRANCH';
    const facilityRoom = isBranch ? `branch-${station.targetId}` : 'warehouse';
    const managerRoom = isBranch ? `branch-manager-${station.targetId}` : 'warehouse';
    return {
      facilityRoom,
      managerRoom,
      viewerRooms: [facilityRoom, 'admin'],
    };
  }

  /**
   * Lấy cờ cooldown tách biệt theo loại cảnh báo ('fire' = 10s mặc định, 'gsp' = 30s) bằng Redis nguyên tử (`SET key 1 EX ttl NX`),
   * fallback sang local bounded Map khi Redis tạm mất kết nối.
   * Tách key riêng đảm bảo cảnh báo quá nhiệt GSP vừa bắn KHÔNG BAO GIỜ chặn mất cuộc gọi báo cháy khẩn cấp!
   */
  private async acquireAlertCooldown(
    deviceId: string,
    scope: 'fire' | 'gsp' = 'gsp',
  ): Promise<boolean> {
    const cooldownSec = scope === 'fire' ? FIRE_ALERT_COOLDOWN_SEC : ALERT_COOLDOWN_SEC;
    const client = this.redisService?.getClient?.();
    if (client && client.status === 'ready') {
      try {
        const res = await client.set(
          `iot:alert:cd:${scope}:${deviceId}`,
          '1',
          'EX',
          cooldownSec,
          'NX',
        );
        return res === 'OK';
      } catch {
        // Fallback sang local bounded map
      }
    }
    const now = Date.now();
    if (this.localAlertCooldown.size >= MAX_LOCAL_SEQ_ENTRIES) {
      for (const [k, exp] of this.localAlertCooldown.entries()) {
        if (now >= exp) this.localAlertCooldown.delete(k);
      }
    }
    const localKey = `${scope}:${deviceId}`;
    const exp = this.localAlertCooldown.get(localKey) || 0;
    if (now < exp) return false;
    this.localAlertCooldown.set(localKey, now + cooldownSec * 1000);
    return true;
  }

  /**
   * Giãn cách phát sự kiện WebSocket `sensor:alert` tối thiểu 10s mỗi thiết bị để chống spam UI ở tần suất 1Hz
   * (không áp dụng cho `sensor:telemetry` và `fire:emergency`).
   */
  private shouldEmitWsAlert(deviceId: string): boolean {
    const now = Date.now();
    if (this.localWsAlertCooldown.size >= MAX_LOCAL_SEQ_ENTRIES) {
      for (const [k, exp] of this.localWsAlertCooldown.entries()) {
        if (now >= exp) this.localWsAlertCooldown.delete(k);
      }
    }
    const exp = this.localWsAlertCooldown.get(deviceId) || 0;
    if (now < exp) return false;
    this.localWsAlertCooldown.set(deviceId, now + 10_000);
    return true;
  }

  /**
   * Đếm số lần vi phạm liên tiếp bằng Redis (`INCR` + `EXPIRE 60`), fallback sang local bounded Map khi Redis mất kết nối.
   * Hỗ trợ `step > 1` cho batch offline chứa nhiều mẫu vi phạm liên tiếp.
   */
  private async incrementViolationCount(deviceId: string, step = 1): Promise<number> {
    const safeStep = Math.max(1, Math.min(3, Math.floor(step)));
    const client = this.redisService?.getClient?.();
    if (client && client.status === 'ready') {
      try {
        const key = `iot:alert:viol:${deviceId}`;
        if (typeof (client as any).eval === 'function') {
          const count = Number(
            await (client as any).eval(
              ATOMIC_INCR_VIOLATION_LUA,
              1,
              key,
              String(safeStep),
              String(ALERT_VIOLATION_WINDOW_SEC),
            ),
          );
          if (Number.isFinite(count) && count > 0) {
            return count;
          }
        }
        let count = 0;
        for (let i = 0; i < safeStep; i++) {
          count = await client.incr(key);
        }
        await client.expire(key, ALERT_VIOLATION_WINDOW_SEC);
        return count;
      } catch {
        // Fallback sang local bounded map
      }
    }
    const now = Date.now();
    const cur = this.localViolationCount.get(deviceId);
    const next = cur && now < cur.expireAt ? cur.count + safeStep : safeStep;
    this.localViolationCount.set(deviceId, {
      count: next,
      expireAt: now + ALERT_VIOLATION_WINDOW_SEC * 1000,
    });
    return next;
  }

  private async resetViolationCount(deviceId: string): Promise<void> {
    this.localViolationCount.delete(deviceId);
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return;
    try {
      await client.del(`iot:alert:viol:${deviceId}`);
    } catch {
      // ignore
    }
  }

  private async evaluateTemperatureAlerts(
    station: VerifiedStationContext,
    temp: number,
    hum?: number,
    violationStep = 1,
  ): Promise<void> {
    const { deviceId, name: stationName, targetType, targetId, facilityName } = station;
    const tempMin = Number(station.tempMin ?? 10.0);
    const tempThreshold = Number(station.tempMax ?? 30.0);
    const humThreshold = Number(station.humMax ?? 90.0);
    const fireThreshold = Number(station.fireThreshold ?? 50.0);

    const isFireEmergency = temp >= fireThreshold;
    const isOverTemp = temp > tempThreshold;
    const isUnderTemp = temp < tempMin;
    const isOverHum = hum !== undefined && Number.isFinite(hum) && hum > humThreshold;
    const isGspViolated = isOverTemp || isUnderTemp || isOverHum;

    const { facilityRoom, managerRoom } = this.getTargetRealtimeRooms(station);
    const facilityLabel =
      facilityName || (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm');

    if (isFireEmergency) {
      const cooldownAcquired = await this.acquireAlertCooldown(deviceId, 'fire');
      if (!cooldownAcquired) return;

      const nowMs = Date.now();
      const alertId = `fire_${deviceId}_${nowMs}`;
      this.logger.error(
        `[IOT FIRE EMERGENCY] ${facilityLabel} (${deviceId}) nhiet do ${temp}C >= ${fireThreshold}C -> Bao dong toi Quan ly co so`,
      );

      const title = `BÁO ĐỘNG HỎA HOẠN • ${facilityLabel.toUpperCase()}`;
      const body = `NGUY CẤP: Nhiệt độ tại ${facilityLabel} (${stationName}) đạt ${temp}°C (>= ${fireThreshold}°C)! Kiểm tra và xử lý ngay lập tức!`;

      this.pushService
        .sendToFacilityManager(targetType, targetId, {
          title,
          body,
          channelId: 'fire_emergency_ring_v8',
          sound: 'content://settings/system/ringtone',
          severity: 'EMERGENCY',
          data: {
            type: 'FIRE_EMERGENCY',
            alertId,
            deviceId,
            stationName,
            facilityName: facilityLabel,
            targetType,
            targetId,
            temp: String(temp),
            threshold: String(fireThreshold),
          },
        })
        .catch((e) => this.logger.error(`Loi gui push fire emergency: ${e?.message}`));

      if (this.wsGateway?.server) {
        this.wsGateway.server.to(managerRoom).emit('fire:emergency', {
          type: 'FIRE_EMERGENCY',
          alertId,
          title,
          body,
          deviceId,
          stationName,
          facilityName: facilityLabel,
          targetType,
          targetId,
          temp: String(temp),
          threshold: String(fireThreshold),
        });
      }

      this.notificationService
        .create({
          type: 'IOT_TEMPERATURE_ALERT',
          targetRooms: [facilityRoom, 'admin'],
          message: `NGUY CẤP: Phát hiện hỏa hoạn tại ${facilityLabel} (${stationName})! Nhiệt độ ${temp}°C vượt ngưỡng ${fireThreshold}°C.`,
        })
        .catch((e) => this.logger.warn(`Loi luu notification DB: ${e?.message}`));

      this.pushService
        .recordIotAlert({
          deviceId,
          stationName,
          targetType,
          targetId,
          currentValue: temp,
          thresholdValue: fireThreshold,
          severity: 'EMERGENCY',
        })
        .catch((e) => this.logger.warn(`Loi luu iot_alert DB: ${e?.message}`));
      return;
    }

    if (isGspViolated) {
      const count = await this.incrementViolationCount(deviceId, violationStep);
      if (count < 3) return;

      const cooldownAcquired = await this.acquireAlertCooldown(deviceId, 'gsp');
      if (!cooldownAcquired) return;

      let currentValue = temp;
      let thresholdValue = tempThreshold;
      let severity: 'WARNING' | 'CRITICAL' = 'WARNING';

      if (isOverTemp) {
        currentValue = temp;
        thresholdValue = tempThreshold;
        severity = temp > tempThreshold + 3.0 ? 'CRITICAL' : 'WARNING';
      } else if (isUnderTemp) {
        currentValue = temp;
        thresholdValue = tempMin;
        severity = temp < tempMin - 3.0 ? 'CRITICAL' : 'WARNING';
      } else {
        const humVal = Number(hum);
        currentValue = humVal;
        thresholdValue = humThreshold;
        severity = humVal > humThreshold + 10.0 ? 'CRITICAL' : 'WARNING';
      }

      // Vi phạm ngưỡng GSP chỉ ghi nhận kiểm toán & hiển thị trực quan trên dashboard;
      // KHÔNG gửi push/notification để tránh làm phiền — chỉ khi vượt ngưỡng cháy mới bung cuộc gọi + thông báo.
      this.logger.warn(
        `[IOT GSP AUDIT] ${facilityLabel} (${deviceId}) vi pham GSP (T=${temp}C, H=${hum ?? '--'}%) lien tuc ${count} mau -> Ghi log kiem toan (khong gui thong bao)`,
      );

      this.pushService
        .recordIotAlert({
          deviceId,
          stationName,
          targetType,
          targetId,
          currentValue,
          thresholdValue,
          severity,
        })
        .catch((e) => this.logger.warn(`Loi luu iot_alert DB: ${e?.message}`));
      return;
    }

    await this.resetViolationCount(deviceId);
  }

  /**
   * Quyết định có cần đẩy gói telemetry 1Hz xuống Kafka `sensor.telemetry.ingest` hay không:
   * - Luôn đẩy ngay (kèm `forcePersist: true` khi cần) nếu: gói đầu tiên sau khởi động/reset,
   *   thiết bị vừa reboot (`boot` đổi), chuyển trạng thái cảnh báo GSP (`alert` đổi),
   *   hoặc vừa bùng cháy / duy trì cháy mỗi 10s (`temp >= fireThreshold`).
   * - Ở trạng thái ổn định: đẩy theo chu kỳ 30s (khi đang cảnh báo) / 60s (khi bình thường) khớp đúng
   *   chu kỳ lưu MongoDB của `TelemetryService`, giữ nguyên 100% dữ liệu lưu trữ & giảm ~97% tải Kafka.
   */
  private evaluateLiveKafkaEmit(
    deviceId: string,
    record: { timestamp: number; boot: number },
    isAlert: boolean,
    isFire: boolean,
  ): { emit: boolean; forcePersist: boolean } {
    const prev = this.lastKafkaIngestMap.get(deviceId);
    const bootChanged = Boolean(prev && prev.boot !== record.boot);
    const alertChanged = Boolean(prev && prev.alert !== isAlert);
    const fireChanged = Boolean(prev && prev.fire !== isFire);
    const intervalSec = isFire
      ? KAFKA_INGEST_FIRE_INTERVAL_SEC
      : isAlert
      ? KAFKA_INGEST_ALERT_INTERVAL_SEC
      : KAFKA_INGEST_NORMAL_INTERVAL_SEC;
    const elapsedDue = !prev || record.timestamp - prev.timestamp >= intervalSec;
    const shouldEmit = !prev || bootChanged || alertChanged || fireChanged || elapsedDue;

    if (!shouldEmit) {
      return { emit: false, forcePersist: false };
    }

    if (this.lastKafkaIngestMap.size >= MAX_LOCAL_SEQ_ENTRIES && !this.lastKafkaIngestMap.has(deviceId)) {
      const oldestKey = this.lastKafkaIngestMap.keys().next().value;
      if (oldestKey) this.lastKafkaIngestMap.delete(oldestKey);
    }
    this.lastKafkaIngestMap.set(deviceId, {
      timestamp: record.timestamp,
      boot: record.boot,
      alert: isAlert,
      fire: isFire,
    });
    return {
      emit: true,
      forcePersist: bootChanged || fireChanged || isFire,
    };
  }

  private async handleTelemetryMessage(station: VerifiedStationContext, data: any): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const stationMeta = {
      targetType: station.targetType,
      targetId: station.targetId,
      tempMin: station.tempMin,
      tempMax: station.tempMax,
      humMax: station.humMax,
      fireThreshold: station.fireThreshold,
    };

    if (data.batch === true && Array.isArray(data.records)) {
      if (data.records.length === 0 || data.records.length > MAX_BATCH_RECORDS) {
        this.logger.warn(
          `[IoT-MQTT] Batch khong hop le (${data.records.length} ban ghi) tu ${station.deviceId}`,
        );
        return;
      }

      const normalizedRecords = data.records.map((r: any) =>
        this.validateAndNormalizeRecord(r, nowSec, true),
      );

      const firstFreshIdx = await this.filterAndAdvanceBatchSeq(
        station.deviceId,
        normalizedRecords.map((r: any) => ({ boot: r.boot, seq: r.seq })),
      );
      if (firstFreshIdx < 0) return;

      const freshRecords =
        firstFreshIdx > 0 ? normalizedRecords.slice(firstFreshIdx) : normalizedRecords;
      if (firstFreshIdx > 0) {
        this.logger.warn(
          `[IoT-MQTT] Bo qua ${firstFreshIdx} ban ghi trung lap QoS 1 o dau batch tu ${station.deviceId}, giu lai ${freshRecords.length} ban ghi moi`,
        );
      }

      for (const rec of freshRecords) {
        const t = rec.metrics.temperature;
        const h = rec.metrics.humidity;
        rec.status.alert =
          rec.status.alert ||
          t > station.tempMax ||
          t < station.tempMin ||
          h > station.humMax ||
          t >= station.fireThreshold;
      }

      const latest = freshRecords[freshRecords.length - 1];
      const { facilityRoom, viewerRooms } = this.getTargetRealtimeRooms(station);
      if (this.wsGateway?.server) {
        for (const room of viewerRooms) {
          this.wsGateway.server.to(room).emit('sensor:telemetry', {
            deviceId: station.deviceId,
            stationName: station.name,
            targetType: station.targetType,
            targetId: station.targetId,
            facilityName: station.facilityName,
            ...latest,
          });
        }
      }

      // Chỉ kích hoạt cảnh báo cháy/vi phạm GSP realtime cho các mẫu mới trong cửa sổ 5 phút gần nhất
      // (dữ liệu quá khứ cũ vẫn được lưu MongoDB kèm status.alert=true phục vụ kiểm toán GSP)
      const recentFreshRecords = freshRecords.filter(
        (r: any) => r.timestamp >= nowSec - BATCH_LIVE_ALERT_WINDOW_SEC,
      );
      if (recentFreshRecords.length > 0) {
        const recentFireAlerts = recentFreshRecords.filter(
          (r: any) => r.metrics.temperature >= station.fireThreshold,
        );
        if (
          recentFireAlerts.length > 0 &&
          this.wsGateway?.server &&
          this.shouldEmitWsAlert(station.deviceId)
        ) {
          const alertRec = recentFireAlerts[recentFireAlerts.length - 1];
          this.wsGateway.server.to(facilityRoom).emit('sensor:alert', {
            deviceId: station.deviceId,
            stationName: station.name,
            facilityName: station.facilityName,
            targetType: station.targetType,
            targetId: station.targetId,
            title: `BÁO ĐỘNG HỎA HOẠN • ${station.facilityName}`,
            metrics: alertRec.metrics,
            temp: alertRec.metrics.temperature,
            timestamp: alertRec.timestamp,
          });
        }

        const fireRec = recentFreshRecords.reduce(
          (best: any, r: any) =>
            r.metrics.temperature >= station.fireThreshold &&
            (!best || r.metrics.temperature > best.metrics.temperature)
              ? r
              : best,
          null,
        );
        if (fireRec) {
          await this.evaluateTemperatureAlerts(
            station,
            fireRec.metrics.temperature,
            fireRec.metrics.humidity,
            1,
          );
        } else {
          const isRecGspViolated = (r: any) =>
            r.metrics.temperature > station.tempMax ||
            r.metrics.temperature < station.tempMin ||
            r.metrics.humidity > station.humMax;
          let trailingViolations = 0;
          for (let i = recentFreshRecords.length - 1; i >= 0; i--) {
            if (isRecGspViolated(recentFreshRecords[i])) {
              trailingViolations++;
            } else {
              break;
            }
          }
          const latestRecent = recentFreshRecords[recentFreshRecords.length - 1];
          if (trailingViolations > 0) {
            await this.evaluateTemperatureAlerts(
              station,
              latestRecent.metrics.temperature,
              latestRecent.metrics.humidity,
              trailingViolations,
            );
          } else {
            await this.resetViolationCount(station.deviceId);
          }
        }
      }
      this.iotDeviceService.touchLastSeen(station.deviceId, latest.metrics);
      // Xóa mốc giãn cách live để gói 1Hz đầu tiên sau khi xả batch offline luôn được ghi nhận sạch sẽ
      this.lastKafkaIngestMap.delete(station.deviceId);

      this.inventoryClient.emit(
        'sensor.telemetry.ingest',
        JSON.stringify({
          deviceId: station.deviceId,
          isBatch: true,
          records: freshRecords,
          stationMeta,
          receivedAt: new Date().toISOString(),
        }),
      );
      return;
    }

    const normalizedRecord = this.validateAndNormalizeRecord(data, nowSec, false);
    const isFireOverride =
      data.fire_override === true && normalizedRecord.metrics.temperature >= station.fireThreshold;

    // Kênh báo cháy ưu tiên 0s khi mạch đang còn backlog offline:
    // - Dùng watermark chống replay độc lập `iot:fire_seq:<deviceId>` để KHÔNG làm nhảy `iot:seq:<deviceId>`,
    //   giúp toàn bộ backlog GSP tiền sự cố vẫn xả tuần tự lên MongoDB mà không bị loại bỏ!
    // - Chỉ kích hoạt khi nhiệt độ thực sự >= fireThreshold (không thể bị lợi dụng gửi gói thường bypass seq).
    const seqOk = await this.checkAndAdvanceSeq(
      station.deviceId,
      [{ boot: normalizedRecord.boot, seq: normalizedRecord.seq }],
      isFireOverride
        ? { keyPrefix: 'iot:fire_seq', localMap: this.localFireSeqWatermark }
        : undefined,
    );
    if (!seqOk) return;

    const temp = normalizedRecord.metrics.temperature;
    const hum = normalizedRecord.metrics.humidity;
    const isAlert =
      normalizedRecord.status.alert ||
      temp > station.tempMax ||
      temp < station.tempMin ||
      hum > station.humMax ||
      temp >= station.fireThreshold;
    normalizedRecord.status.alert = isAlert;

    if (this.wsGateway?.server) {
      const { facilityRoom, viewerRooms } = this.getTargetRealtimeRooms(station);
      const telemetryEvent = {
        deviceId: station.deviceId,
        stationName: station.name,
        targetType: station.targetType,
        targetId: station.targetId,
        facilityName: station.facilityName,
        ...normalizedRecord,
      };
      for (const room of viewerRooms) {
        this.wsGateway.server.to(room).emit('sensor:telemetry', telemetryEvent);
      }
      if (temp >= station.fireThreshold && this.shouldEmitWsAlert(station.deviceId)) {
        this.wsGateway.server.to(facilityRoom).emit('sensor:alert', {
          deviceId: station.deviceId,
          stationName: station.name,
          facilityName: station.facilityName,
          targetType: station.targetType,
          targetId: station.targetId,
          title: `BÁO ĐỘNG HỎA HOẠN • ${station.facilityName}`,
          metrics: normalizedRecord.metrics,
          temp: normalizedRecord.metrics.temperature,
          timestamp: normalizedRecord.timestamp,
        });
      }
    }

    await this.evaluateTemperatureAlerts(station, temp, hum, 1);
    this.iotDeviceService.touchLastSeen(station.deviceId, normalizedRecord.metrics);

    // Gói fire_override đã được ESP32 ghi vào cuối backlog để xả tuần tự qua batch, tránh ghi trùng vào MongoDB
    const isFire = temp >= station.fireThreshold;
    if (!isFireOverride) {
      const decision = this.evaluateLiveKafkaEmit(
        station.deviceId,
        normalizedRecord,
        isAlert,
        isFire,
      );
      if (decision.emit) {
        this.inventoryClient.emit(
          'sensor.telemetry.ingest',
          JSON.stringify({
            deviceId: station.deviceId,
            isBatch: false,
            forcePersist: decision.forcePersist,
            record: normalizedRecord,
            stationMeta,
            receivedAt: new Date().toISOString(),
          }),
        );
      }
    }
  }
}
