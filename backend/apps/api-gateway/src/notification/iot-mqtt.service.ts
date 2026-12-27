import {
  Injectable,
  Inject,
  Logger,
  Optional,
  OnModuleInit,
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
import { IotPkiService } from '../common/iot-pki.service';
import { IotOtaTarget } from './schemas/sensor-station.schema';
import { RedisService } from '../redis/redis.service';

const TOPIC_REGEX = /^abcpharmacy\/devices\/([A-Za-z0-9_-]{4,32})\/(telemetry|status)$/;
const MAX_PAYLOAD_BYTES = 128 * 1024;
const MAX_BATCH_RECORDS = 100;
const TEMP_MIN_PHYSICAL = -40;
const TEMP_MAX_PHYSICAL = 125;
const HUM_MIN_PHYSICAL = 0;
const HUM_MAX_PHYSICAL = 100;
const ALERT_COOLDOWN_SEC = 30;
const ALERT_VIOLATION_WINDOW_SEC = 60;
const SEQ_TTL_SEC = 86400;

@Injectable()
export class IotMqttService
  implements OnModuleInit, OnModuleDestroy, IotCommandPublisher
{
  private readonly logger = new Logger(IotMqttService.name);
  private client: mqtt.MqttClient | null = null;
  private lastBrokerErrorLogAt = 0;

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

      if (brokerUrl.startsWith('mqtts://') || brokerUrl.startsWith('ssl://')) {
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
      tempMin: Number(station.tempMin ?? 15.0),
      tempMax: Number(station.tempMax ?? 30.0),
      humMax: Number(station.humMax ?? 70.0),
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

  public publishRevokedNotice(deviceId: string, reason: string): void {
    if (!this.client?.connected) return;
    const topic = `abcpharmacy/devices/${deviceId}/cmd`;
    const payload = JSON.stringify({
      type: 'revoked',
      reason,
    });
    this.client.publish(topic, payload, { qos: 1, retain: true }, (err) => {
      if (err) {
        this.logger.warn(`[IoT-MQTT] Loi gui thong bao revoked toi ${deviceId}: ${err.message}`);
      }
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

    // Kiểm tra thu hồi tức thời 0ms trong Redis
    const isRevokedRedis = await this.iotDeviceService.isDeviceRevokedInRedis(topicDeviceId);
    if (isRevokedRedis) {
      this.logger.warn(`[IoT-MQTT-SEC] Tu choi goi tin tu thiet bi da bi thu hoi (Redis 0ms): ${topicDeviceId}`);
      return;
    }

    const station = await this.iotDeviceService.getStationContext(topicDeviceId);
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

    await this.handleTelemetryMessage(station, data);
  }

  private async resetDeviceSeq(deviceId: string): Promise<void> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return;
    try {
      await client.del(`iot:seq:${deviceId}`);
    } catch (err: any) {
      this.logger.warn(`[IoT-MQTT] Loi reset Redis seq cho ${deviceId}: ${err?.message}`);
    }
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
      // Chỉ reset watermark seq khi thiết bị vừa thiết lập phiên mTLS mới (không phải tin retain cũ trên broker)
      if (!isRetained) {
        await this.resetDeviceSeq(station.deviceId);
      }
      this.publishDeviceConfig(station);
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
      seq: Math.max(0, Math.floor(safeNumber(raw.seq, 0))),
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
   * Kiểm tra số thứ tự đơn điệu tăng (monotonic seq) trên Redis chống phát lại gói tin (Anti-Replay)
   */
  private async checkAndAdvanceSeq(deviceId: string, seqs: number[]): Promise<boolean> {
    const positiveSeqs = seqs.filter((s) => Number.isFinite(s) && s > 0);
    if (positiveSeqs.length === 0) return true;

    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return true;

    const key = `iot:seq:${deviceId}`;
    try {
      const rawPrev = await client.get(key);
      let runningLast = rawPrev !== null ? Number(rawPrev) : 0;
      if (!Number.isFinite(runningLast)) runningLast = 0;

      for (const s of positiveSeqs) {
        if (s <= runningLast) {
          this.logger.warn(
            `[IoT-MQTT-SEC] Phat hien Replay/Out-of-order seq=${s} <= lastSeq=${runningLast} tu ${deviceId} -> Loai bo`,
          );
          return false;
        }
        runningLast = s;
      }

      await client.set(key, String(runningLast), 'EX', SEQ_TTL_SEC);
      return true;
    } catch (err: any) {
      this.logger.warn(`[IoT-MQTT] Loi kiem tra Redis seq cho ${deviceId}: ${err?.message}`);
      return true;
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
   * Lấy cờ cooldown 30s hoàn toàn bằng Redis nguyên tử (`SET key 1 EX 30 NX`) — KHÔNG dùng RAM Map
   */
  private async acquireAlertCooldown(deviceId: string): Promise<boolean> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return true;
    try {
      const res = await client.set(`iot:alert:cd:${deviceId}`, '1', 'EX', ALERT_COOLDOWN_SEC, 'NX');
      return res === 'OK';
    } catch {
      return false;
    }
  }

  /**
   * Đếm số lần vi phạm liên tiếp bằng Redis (`INCR` + `EXPIRE 60`) — hoạt động đồng nhất trên mọi replica Gateway
   */
  private async incrementViolationCount(deviceId: string): Promise<number> {
    const client = this.redisService?.getClient?.();
    if (!client || client.status !== 'ready') return 3;
    try {
      const key = `iot:alert:viol:${deviceId}`;
      const count = await client.incr(key);
      await client.expire(key, ALERT_VIOLATION_WINDOW_SEC);
      return count;
    } catch {
      return 0;
    }
  }

  private async resetViolationCount(deviceId: string): Promise<void> {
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
  ): Promise<void> {
    const { deviceId, name: stationName, targetType, targetId, facilityName } = station;
    const tempThreshold = Number(station.tempMax ?? 30.0);
    const fireThreshold = Number(station.fireThreshold ?? 50.0);

    const isFireEmergency = temp >= fireThreshold;
    const isOverTemp = temp > tempThreshold;

    const { facilityRoom, managerRoom } = this.getTargetRealtimeRooms(station);
    const facilityLabel =
      facilityName || (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm');

    if (isFireEmergency) {
      const cooldownAcquired = await this.acquireAlertCooldown(deviceId);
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

    if (isOverTemp) {
      const count = await this.incrementViolationCount(deviceId);
      if (count < 3) return;

      const cooldownAcquired = await this.acquireAlertCooldown(deviceId);
      if (!cooldownAcquired) return;

      this.logger.warn(
        `[IOT PUSH TRIGGERED] ${facilityLabel} (${deviceId}) nhiet do ${temp}C > ${tempThreshold}C lien tuc ${count} mau -> Canh bao GSP`,
      );

      this.pushService
        .sendToFacilityManager(targetType, targetId, {
          title: `CẢNH BÁO QUÁ NHIỆT GSP • ${facilityLabel}`,
          body: `Nhiệt độ tại ${facilityLabel} (${stationName}) là ${temp}°C, vượt ngưỡng an toàn ${tempThreshold}°C!`,
          channelId: 'iot_temperature_critical',
          sound: 'default',
          severity: 'WARNING',
          data: {
            type: 'IOT_TEMPERATURE_ALERT',
            deviceId,
            stationName,
            facilityName: facilityLabel,
            targetType,
            targetId,
            temp: String(temp),
            threshold: String(tempThreshold),
          },
        })
        .catch((e) => this.logger.error(`Loi gui push alert: ${e?.message}`));

      this.notificationService
        .create({
          type: 'IOT_TEMPERATURE_ALERT',
          targetRooms: [facilityRoom, 'admin'],
          message: `Nhiệt độ tại ${facilityLabel} (${stationName}) đạt ${temp}°C, vượt ngưỡng GSP ${tempThreshold}°C!`,
        })
        .catch((e) => this.logger.warn(`Loi luu notification DB: ${e?.message}`));

      this.pushService
        .recordIotAlert({
          deviceId,
          stationName,
          targetType,
          targetId,
          currentValue: temp,
          thresholdValue: tempThreshold,
          severity: temp > tempThreshold + 3.0 ? 'CRITICAL' : 'WARNING',
        })
        .catch((e) => this.logger.warn(`Loi luu iot_alert DB: ${e?.message}`));
      return;
    }

    await this.resetViolationCount(deviceId);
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

      const seqOk = await this.checkAndAdvanceSeq(
        station.deviceId,
        normalizedRecords.map((r: any) => r.seq),
      );
      if (!seqOk) return;

      for (const rec of normalizedRecords) {
        const t = rec.metrics.temperature;
        const h = rec.metrics.humidity;
        rec.status.alert =
          rec.status.alert || t > station.tempMax || h > station.humMax || t >= station.fireThreshold;
      }

      const latest = normalizedRecords[normalizedRecords.length - 1];
      if (this.wsGateway?.server) {
        const { viewerRooms } = this.getTargetRealtimeRooms(station);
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

      const maxTempInBatch = normalizedRecords.reduce(
        (max: number, r: any) => Math.max(max, r.metrics.temperature),
        normalizedRecords[0].metrics.temperature,
      );
      await this.evaluateTemperatureAlerts(station, maxTempInBatch);
      this.iotDeviceService.touchLastSeen(station.deviceId, latest.metrics);

      this.inventoryClient.emit(
        'sensor.telemetry.ingest',
        JSON.stringify({
          deviceId: station.deviceId,
          isBatch: true,
          records: normalizedRecords,
          stationMeta,
          receivedAt: new Date().toISOString(),
        }),
      );
      return;
    }

    const normalizedRecord = this.validateAndNormalizeRecord(data, nowSec, false);
    const seqOk = await this.checkAndAdvanceSeq(station.deviceId, [normalizedRecord.seq]);
    if (!seqOk) return;

    const temp = normalizedRecord.metrics.temperature;
    const hum = normalizedRecord.metrics.humidity;
    const isAlert =
      normalizedRecord.status.alert ||
      temp > station.tempMax ||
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
      if (isAlert) {
        this.wsGateway.server.to(facilityRoom).emit('sensor:alert', {
          deviceId: station.deviceId,
          stationName: station.name,
          facilityName: station.facilityName,
          targetType: station.targetType,
          targetId: station.targetId,
          title: `CẢNH BÁO NHIỆT ĐỘ / ĐỘ ẨM • ${station.facilityName}`,
          metrics: normalizedRecord.metrics,
          temp: normalizedRecord.metrics.temperature,
          timestamp: normalizedRecord.timestamp,
        });
      }
    }

    await this.evaluateTemperatureAlerts(station, temp);
    this.iotDeviceService.touchLastSeen(station.deviceId, normalizedRecord.metrics);

    this.inventoryClient.emit(
      'sensor.telemetry.ingest',
      JSON.stringify({
        deviceId: station.deviceId,
        isBatch: false,
        record: normalizedRecord,
        stationMeta,
        receivedAt: new Date().toISOString(),
      }),
    );
  }
}
