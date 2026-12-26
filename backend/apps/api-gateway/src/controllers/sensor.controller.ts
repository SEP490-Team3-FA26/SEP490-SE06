import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Headers,
  Query,
  Param,
  Inject,
  OnModuleInit,
  HttpStatus,
  Logger,
  Req,
  Res,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Request, Response } from 'express';
import * as crypto from 'crypto';
import { Socket } from 'net';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../common/kafka.helper';
import { sha256Hex } from '../common/iot-crypto.helper';
import { AppWebsocketGateway } from '../websocket/websocket.gateway';
import {
  ProvisionIotDeviceDto,
  SensorIngestDto,
  UpdateIotDeviceDto,
} from '../dto/sensor-telemetry.dto';
import { PushNotificationService } from '../notification/push-notification.service';
import { NotificationService } from '../notification/notification.service';
import { IotDeviceService, VerifiedStationContext } from '../notification/iot-device.service';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from '../decorators/roles.decorator';

const MAX_BATCH_RECORDS = 100;
const MAX_WS_CONNECTIONS_PER_DEVICE = 2;
const MAX_WS_FRAMES_PER_SEC = 5;
const TEMP_MIN_PHYSICAL = -40;
const TEMP_MAX_PHYSICAL = 125;
const HUM_MIN_PHYSICAL = 0;
const HUM_MAX_PHYSICAL = 100;

@ApiTags('IoT Telemetry Sensor')
@Controller(['api/sensor', 'api/sensors'])
export class SensorController implements OnModuleInit {
  private readonly logger = new Logger(SensorController.name);

  // Bộ đệm đếm số mẫu vi phạm liên tiếp nhằm debounce cảnh báo quá nhiệt GSP
  private readonly consecutiveViolations = new Map<string, { count: number; updatedAt: number }>();

  // Cooldown tối thiểu 30s giữa các lần bắn push notification (dọn mục hết hạn thay vì clear toàn bộ)
  private readonly lastPushTimeMap = new Map<string, number>();

  // Quản lý các socket WebSocket đang mở theo từng deviceId để giới hạn kết nối và thu hồi tức thời
  private readonly activeDeviceSockets = new Map<string, Set<Socket>>();

  private upgradeHookAttached = false;

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly wsGateway: AppWebsocketGateway,
    private readonly pushService: PushNotificationService,
    private readonly notificationService: NotificationService,
    private readonly iotDeviceService: IotDeviceService,
    private readonly httpAdapterHost: HttpAdapterHost,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.sensor.get_latest',
      'inventory.sensor.get_history',
      'inventory.sensor.get_stations',
    ]);

    // Trì hoãn 1s để HTTP server và Socket.IO khởi tạo hoàn tất trước khi bọc listener
    setTimeout(() => this.attachRawWebSocketTunnel(), 1000);
  }

  // Phát sự kiện đồng bộ cấu hình trạm (KHÔNG kèm secret) sang inventory-service tránh split-brain DB
  private emitStationSyncEvent(station: any) {
    if (!station?.deviceId || !this.inventoryClient?.emit) return;
    const syncPayload = {
      deviceId: station.deviceId,
      name: station.name,
      targetType: station.targetType || 'WAREHOUSE',
      targetId: station.targetId || 'CENTRAL_WH',
      facilityName: station.facilityName,
      tempMin: station.tempMin ?? 15.0,
      tempMax: station.tempMax ?? 30.0,
      humMax: station.humMax ?? 70.0,
      fireThreshold: station.fireThreshold ?? 50.0,
      status: station.status || (station.isActive === false ? 'REVOKED' : 'ACTIVE'),
      isActive: station.status ? station.status === 'ACTIVE' : station.isActive !== false,
      secretKeyPrefix: station.secretKeyPrefix,
      provisionedBy: station.provisionedBy,
    };
    this.inventoryClient.emit('sensor.station.synced', JSON.stringify(syncPayload));
  }

  private emitStationDeleteEvent(deviceId: string) {
    if (!deviceId || !this.inventoryClient?.emit) return;
    this.inventoryClient.emit('sensor.station.deleted', JSON.stringify({ deviceId }));
  }

  // Ngắt ngay lập tức mọi WebSocket đang hoạt động của 1 thiết bị khi Admin IT thu hồi / xoay vòng khóa
  private kickActiveSockets(deviceId: string, reason: string) {
    const sockets = this.activeDeviceSockets.get(deviceId);
    if (!sockets || sockets.size === 0) return;

    this.logger?.warn(`[WS-Tunnel] Ngat ket noi ${sockets.size} socket cua ${deviceId}: ${reason}`);
    for (const sock of sockets) {
      try {
        if (!sock.destroyed && sock.writable) {
          this.sendWsTextFrame(sock, JSON.stringify({ status: 'revoked', message: reason }) + '\n');
          sock.end();
        }
        sock.destroy();
      } catch {
        // Bỏ qua lỗi đóng socket đã ngắt
      }
    }
    this.activeDeviceSockets.delete(deviceId);
  }

  // Dọn các bản ghi cooldown cũ quá 5 phút (không bao giờ clear toàn bộ để chống bypass cooldown)
  private pruneStaleMaps(nowMs: number) {
    if (this.lastPushTimeMap.size > 500) {
      for (const [key, ts] of this.lastPushTimeMap.entries()) {
        if (nowMs - ts > 5 * 60 * 1000) this.lastPushTimeMap.delete(key);
      }
    }
    if (this.consecutiveViolations.size > 500) {
      for (const [key, entry] of this.consecutiveViolations.entries()) {
        if (nowMs - entry.updatedAt > 5 * 60 * 1000) this.consecutiveViolations.delete(key);
      }
    }
  }

  // Xác thực các giá trị vật lý hợp lệ của gói tin cảm biến SHT31 (chống dữ liệu rác / NaN / DoS)
  private validateAndNormalizeRecord(raw: any, nowSec: number) {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Dữ liệu bản ghi cảm biến không hợp lệ');
    }

    const metrics = raw.metrics || {};
    const temp = Number(metrics.temperature);
    const hum = Number(metrics.humidity);

    if (!Number.isFinite(temp) || temp < TEMP_MIN_PHYSICAL || temp > TEMP_MAX_PHYSICAL) {
      throw new Error(
        `Giá trị nhiệt độ không hợp lệ (${metrics.temperature}), yêu cầu trong [${TEMP_MIN_PHYSICAL}, ${TEMP_MAX_PHYSICAL}]°C`,
      );
    }
    if (!Number.isFinite(hum) || hum < HUM_MIN_PHYSICAL || hum > HUM_MAX_PHYSICAL) {
      throw new Error(
        `Giá trị độ ẩm không hợp lệ (${metrics.humidity}), yêu cầu trong [${HUM_MIN_PHYSICAL}, ${HUM_MAX_PHYSICAL}]%`,
      );
    }

    const safeNumber = (v: any, fallback = 0): number => {
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };

    const tsRaw = Number(raw.timestamp);
    // Chống giả mạo mốc thời gian quá xa tương lai (> 5 phút)
    const timestamp =
      Number.isFinite(tsRaw) && tsRaw > 1700000000 && tsRaw <= nowSec + 300
        ? Math.floor(tsRaw)
        : nowSec;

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

  // Tính danh sách phòng Socket.IO/SSE nội bộ được phép nhận sự kiện của trạm:
  // - facilityRoom: phòng chung của cơ sở (warehouse hoặc branch-<id>)
  // - managerRoom: phòng RIÊNG CHỈ chứa Quản lý cơ sở (warehouse hoặc branch-manager-<id>, KHÔNG lẫn Dược sĩ)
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

  // =========================================================================
  // ĐƯỜNG ỐNG WEBSOCKET TUNNEL (1-REQUEST RFC6455 CÓ XÁC THỰC HMAC-SHA256)
  // =========================================================================
  private attachRawWebSocketTunnel() {
    if (this.upgradeHookAttached) return;
    const httpServer = this.httpAdapterHost?.httpAdapter?.getHttpServer();
    if (!httpServer) return;

    this.upgradeHookAttached = true;
    const existingListeners = httpServer.listeners('upgrade');
    httpServer.removeAllListeners('upgrade');

    httpServer.on('upgrade', (req: any, socket: Socket, head: Buffer) => {
      const url = String(req.url || '');
      if (
        url === '/api/sensor' ||
        url.startsWith('/api/sensor?') ||
        url === '/api/sensors' ||
        url.startsWith('/api/sensors?')
      ) {
        void this.handleEsp32WebSocketUpgrade(req, socket, head);
      } else {
        for (const listener of existingListeners) {
          listener.call(httpServer, req, socket, head);
        }
      }
    });

    this.logger.log('[WS-Tunnel] Da kich hoat cong WebSocket bao mat HMAC-SHA256 tai /api/sensor');
  }

  private sendWsTextFrame(socket: Socket, text: string) {
    if (socket.destroyed || !socket.writable) return;
    const payload = Buffer.from(text, 'utf8');
    const len = payload.length;
    let header: Buffer;

    if (len < 126) {
      header = Buffer.from([0x81, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      return;
    }
    socket.write(Buffer.concat([header, payload]));
  }

  private async handleEsp32WebSocketUpgrade(req: any, socket: Socket, head: Buffer) {
    const rawDeviceId = req.headers?.['x-device-id'] as string;
    const deviceId = rawDeviceId ? String(rawDeviceId).trim() : '';

    // 1. Xác thực Fail-Closed bằng HMAC-SHA256 với Domain Separator 'WS' + Anti-Replay
    const authResult = this.iotDeviceService
      ? await this.iotDeviceService.authenticateDevice({
          deviceId,
          timestamp: req.headers?.['x-timestamp'] as string,
          nonce: req.headers?.['x-nonce'] as string,
          signature: req.headers?.['x-signature'] as string,
          bodyHash: '',
          domain: 'WS',
        })
      : { ok: false, reason: 'Dịch vụ xác thực thiết bị chưa sẵn sàng' };

    if (!authResult.ok || !authResult.station) {
      this.logger.warn(
        `[WS-Tunnel-SEC] Tu choi ket noi WebSocket tu ${deviceId || 'UNKNOWN'}: ${authResult.reason}`,
      );
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\n' +
          'Content-Type: application/json\r\n' +
          'Connection: close\r\n\r\n' +
          JSON.stringify({ statusCode: 401, message: authResult.reason || 'Unauthorized' }),
      );
      socket.destroy();
      return;
    }

    const wsKey = req.headers?.['sec-websocket-key'];
    if (!wsKey || typeof wsKey !== 'string' || wsKey.length < 16) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    // 2. Giới hạn tối đa số kết nối đồng thời trên 1 deviceId (đá kết nối cũ nhất nếu vượt trần)
    let socketSet = this.activeDeviceSockets.get(deviceId);
    if (!socketSet) {
      socketSet = new Set<Socket>();
      this.activeDeviceSockets.set(deviceId, socketSet);
    }
    while (socketSet.size >= MAX_WS_CONNECTIONS_PER_DEVICE) {
      const oldest = socketSet.values().next().value as Socket | undefined;
      if (!oldest) break;
      socketSet.delete(oldest);
      try {
        oldest.destroy();
      } catch {
        // ignore
      }
    }
    socketSet.add(socket);

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15000);

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
    );

    const initialStation = authResult.station;
    this.logger.log(
      `[WS-Tunnel] Tram ${deviceId} (${initialStation.targetType}:${initialStation.targetId}) xac thuc HMAC thanh cong`,
    );

    let rxBuffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    let rateWindowSec = Math.floor(Date.now() / 1000);
    let frameCountInWindow = 0;
    // Chuỗi Promise tuần tự hóa xử lý frame (tránh race condition trên rxBuffer giữa các chunk TCP)
    let frameProcessingChain: Promise<void> = Promise.resolve();

    const cleanupSocket = () => {
      const set = this.activeDeviceSockets.get(deviceId);
      if (set) {
        set.delete(socket);
        if (set.size === 0) this.activeDeviceSockets.delete(deviceId);
      }
    };

    const handleParsedTextFrame = async (jsonStr: string) => {
      if (socket.destroyed) return;

      const curSec = Math.floor(Date.now() / 1000);
      if (curSec !== rateWindowSec) {
        rateWindowSec = curSec;
        frameCountInWindow = 0;
      }
      frameCountInWindow++;
      if (frameCountInWindow > MAX_WS_FRAMES_PER_SEC) {
        this.sendWsTextFrame(
          socket,
          JSON.stringify({ status: 'rate_limited', message: 'Vượt tốc độ gửi gói tin cho phép' }) + '\n',
        );
        return;
      }

      const liveStation = await this.iotDeviceService.getStationContext(deviceId);
      if (!liveStation || liveStation.status !== 'ACTIVE') {
        this.sendWsTextFrame(
          socket,
          JSON.stringify({ status: 'revoked', message: 'Thiết bị đã bị thu hồi quyền hoạt động' }) + '\n',
        );
        socket.end();
        return;
      }

      try {
        const item = JSON.parse(jsonStr);
        if (item.batch === true && Array.isArray(item.records)) {
          const ack = await this.processBatchRecords(liveStation, item.records);
          this.sendWsTextFrame(socket, JSON.stringify(ack) + '\n');
        } else {
          const ack = await this.processSingleRecord(liveStation, item);
          this.sendWsTextFrame(socket, JSON.stringify(ack) + '\n');
        }
      } catch (err: any) {
        this.sendWsTextFrame(
          socket,
          JSON.stringify({ status: 'client_error', message: err?.message || 'Invalid payload' }) + '\n',
        );
      }
    };

    socket.on('data', (chunk: Buffer) => {
      // Parse toàn bộ frame ĐỒNG BỘ để không bao giờ xảy ra data race trên rxBuffer
      rxBuffer = Buffer.concat([rxBuffer, chunk]);

      if (rxBuffer.length > 256 * 1024) {
        this.logger.warn(`[WS-Tunnel-SEC] Tran bo dem 256KB tu ${deviceId} -> Ngat ket noi`);
        socket.destroy();
        return;
      }

      const extractedPayloads: string[] = [];

      while (rxBuffer.length >= 2) {
        const opcode = rxBuffer[0] & 0x0f;
        const isMasked = (rxBuffer[1] & 0x80) !== 0;
        let payloadLen = rxBuffer[1] & 0x7f;
        let offset = 2;

        if (!isMasked) {
          socket.destroy();
          return;
        }

        if (payloadLen === 126) {
          if (rxBuffer.length < 4) break;
          payloadLen = rxBuffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (rxBuffer.length < 10) break;
          payloadLen = Number(rxBuffer.readBigUInt64BE(2));
          offset = 10;
        }

        if (payloadLen > 128 * 1024) {
          socket.destroy();
          return;
        }

        const maskOffset = offset;
        offset += 4;

        if (rxBuffer.length < offset + payloadLen) {
          break;
        }

        const payloadBuf = Buffer.from(rxBuffer.subarray(offset, offset + payloadLen));
        const mask = rxBuffer.subarray(maskOffset, maskOffset + 4);
        for (let i = 0; i < payloadLen; i++) {
          payloadBuf[i] ^= mask[i & 3];
        }

        rxBuffer = rxBuffer.subarray(offset + payloadLen);

        if (opcode === 0x08) {
          socket.end();
          return;
        } else if (opcode === 0x09) {
          if (!socket.destroyed && socket.writable) {
            socket.write(Buffer.from([0x8a, 0x00]));
          }
          continue;
        } else if (opcode === 0x01 || opcode === 0x02) {
          const jsonStr = payloadBuf.toString('utf8').trim();
          if (jsonStr) extractedPayloads.push(jsonStr);
        }
      }

      for (const text of extractedPayloads) {
        frameProcessingChain = frameProcessingChain
          .then(() => handleParsedTextFrame(text))
          .catch((err) => this.logger.warn(`[WS-Tunnel] Loi xu ly frame ${deviceId}: ${err?.message}`));
      }
    });

    socket.on('close', () => {
      cleanupSocket();
      this.logger.log(`[WS-Tunnel] Tram ${deviceId} da dong ket noi WebSocket`);
    });

    socket.on('error', (err: any) => {
      cleanupSocket();
      this.logger.warn(`[WS-Tunnel] Loi socket tu tram ${deviceId}: ${err?.message}`);
    });
  }

  // =========================================================================
  // LOGIC ĐÁNH GIÁ CẢNH BÁO NHIỆT ĐỘ (HỎA HOẠN >= 50°C / QUÁ NHIỆT GSP)
  // ĐỊNH TUYẾN CHÍNH XÁC TỚI QUẢN LÝ CỦA ĐÚNG CƠ SỞ SỞ HỮU TRẠM ESP32
  // =========================================================================
  private async evaluateTemperatureAlerts(
    station: VerifiedStationContext,
    temp: number,
  ): Promise<void> {
    const nowMs = Date.now();
    this.pruneStaleMaps(nowMs);

    const { deviceId, name: stationName, targetType, targetId, facilityName } = station;
    const tempThreshold = Number(station.tempMax ?? 30.0);
    const fireThreshold = Number(station.fireThreshold ?? 50.0);

    const isFireEmergency = temp >= fireThreshold;
    const isOverTemp = temp > tempThreshold;

    const { facilityRoom, managerRoom } = this.getTargetRealtimeRooms(station);
    const facilityLabel =
      facilityName || (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm');

    if (isFireEmergency) {
      const lastPush = this.lastPushTimeMap.get(deviceId) || 0;
      const isCooldownElapsed = nowMs - lastPush >= 30 * 1000;

      if (isCooldownElapsed) {
        this.lastPushTimeMap.set(deviceId, nowMs);
        const alertId = `fire_${deviceId}_${nowMs}`;
        this.logger.error(
          `[IOT FIRE EMERGENCY] ${facilityLabel} (${deviceId}) nhiet do ${temp}C >= ${fireThreshold}C -> Kich hoat cuoc goi bao dong toi Quan ly co so`,
        );

        const title = `BÁO ĐỘNG HỎA HOẠN • ${facilityLabel.toUpperCase()}`;
        const body = `NGUY CẤP: Nhiệt độ tại ${facilityLabel} (${stationName}) đạt ${temp}°C (>= ${fireThreshold}°C)! Kiểm tra và xử lý ngay lập tức!`;

        // 1. Bắn Push Notification dạng cuộc gọi đến CHỈ cho Quản lý của ĐÚNG cơ sở đó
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

        // 2. Phát sự kiện Socket.IO fire:emergency CHỈ tới phòng Quản lý cơ sở (KHÔNG gọi nhầm máy Dược sĩ)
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

        // 3. Lưu thông báo In-App cho cơ sở đó + Ban Giám Đốc ('admin' room)
        this.notificationService
          .create({
            type: 'IOT_TEMPERATURE_ALERT',
            targetRooms: [facilityRoom, 'admin'],
            message: `NGUY CẤP: Phát hiện hỏa hoạn tại ${facilityLabel} (${stationName})! Nhiệt độ ${temp}°C vượt ngưỡng ${fireThreshold}°C.`,
          })
          .catch((e) => this.logger.warn(`Loi luu notification DB: ${e?.message}`));

        // 4. Lưu hồ sơ sự cố vào iot_alerts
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
      }
    } else if (isOverTemp) {
      const prev = this.consecutiveViolations.get(deviceId);
      const count = (prev?.count || 0) + 1;
      this.consecutiveViolations.set(deviceId, { count, updatedAt: nowMs });

      const isDebounced = count >= 3;
      const lastPush = this.lastPushTimeMap.get(deviceId) || 0;
      const isCooldownElapsed = nowMs - lastPush >= 30 * 1000;

      if (isDebounced && isCooldownElapsed) {
        this.lastPushTimeMap.set(deviceId, nowMs);
        this.logger.warn(
          `[IOT PUSH TRIGGERED] ${facilityLabel} (${deviceId}) nhiet do ${temp}C > ${tempThreshold}C lien tuc ${count}s -> Ban canh bao GSP`,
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
      }
    } else {
      this.consecutiveViolations.set(deviceId, { count: 0, updatedAt: nowMs });
    }
  }

  // =========================================================================
  // XỬ LÝ MỘT BẢN GHI TELEMETRY ĐƠN LẺ (CÔ LẬP ROOM THEO CƠ SỞ)
  // =========================================================================
  private async processSingleRecord(station: VerifiedStationContext, raw: any) {
    const nowSec = Math.floor(Date.now() / 1000);
    const normalizedRecord = this.validateAndNormalizeRecord(raw, nowSec);

    const temp = normalizedRecord.metrics.temperature;
    const hum = normalizedRecord.metrics.humidity;
    const isAlert =
      normalizedRecord.status.alert ||
      temp > station.tempMax ||
      hum > station.humMax ||
      temp >= station.fireThreshold;
    normalizedRecord.status.alert = isAlert;

    const kafkaPayload = {
      deviceId: station.deviceId,
      isBatch: false,
      record: normalizedRecord,
      receivedAt: new Date().toISOString(),
    };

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

    this.inventoryClient.emit('sensor.telemetry.ingest', JSON.stringify(kafkaPayload));

    return {
      status: 'ok',
      seq: normalizedRecord.seq,
      server_time: nowSec,
    };
  }

  // =========================================================================
  // XỬ LÝ TẬP BẢN GHI TELEMETRY BATCH (GIỚI HẠN <= 100 BẢN GHI/LẦN)
  // =========================================================================
  private async processBatchRecords(station: VerifiedStationContext, rawRecords: any[]) {
    if (!Array.isArray(rawRecords) || rawRecords.length === 0) {
      throw new Error('Danh sách records batch rỗng');
    }
    if (rawRecords.length > MAX_BATCH_RECORDS) {
      throw new Error(`Số bản ghi batch vượt quá giới hạn tối đa ${MAX_BATCH_RECORDS}`);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const normalizedRecords = rawRecords.map((r) => this.validateAndNormalizeRecord(r, nowSec));

    const kafkaPayload = {
      deviceId: station.deviceId,
      isBatch: true,
      records: normalizedRecords,
      receivedAt: new Date().toISOString(),
    };

    this.logger.log(`[Batch-Ingest] Received ${normalizedRecords.length} records from ${station.deviceId}`);

    if (normalizedRecords.length > 0) {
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

      // Đánh giá nhiệt độ cực đại trong toàn bộ batch (tránh bỏ sót đỉnh cháy khi thiết bị vừa mất mạng)
      const maxTempInBatch = normalizedRecords.reduce(
        (max, r) => Math.max(max, r.metrics.temperature),
        normalizedRecords[0].metrics.temperature,
      );
      await this.evaluateTemperatureAlerts(station, maxTempInBatch);
    }

    this.inventoryClient.emit('sensor.telemetry.ingest', JSON.stringify(kafkaPayload));

    return {
      status: 'ok',
      batch: true,
      received_count: normalizedRecords.length,
      server_time: nowSec,
    };
  }

  // =========================================================================
  // TIẾP NHẬN TELEMETRY TỪ ESP32-S3 QUA HTTP POST (FAIL-CLOSED HMAC + RAW BODY)
  // =========================================================================
  @Post()
  @ApiOperation({ summary: 'Tiếp nhận telemetry có chữ ký HMAC-SHA256 từ trạm cảm biến ESP32-S3' })
  async ingestTelemetry(
    @Req() req: Request,
    @Res() res: Response,
    @Headers('x-device-id') headerDeviceId?: string,
    @Headers('x-batch-mode') headerBatchMode?: string,
    @Headers('x-stream-mode') _headerStreamMode?: string,
    @Body() dto?: SensorIngestDto,
  ) {
    const rawDeviceId = headerDeviceId || dto?.device_id || (req.headers?.['x-device-id'] as string);
    const deviceId = rawDeviceId ? String(rawDeviceId).trim() : '';

    // Ưu tiên tính SHA-256 trên rawBody nguyên bản trước khi ValidationPipe transform để khớp tuyệt đối client
    const rawBodyBuf = (req as any)?.rawBody as Buffer | undefined;
    const bodyHash =
      rawBodyBuf && rawBodyBuf.length > 0
        ? sha256Hex(rawBodyBuf)
        : dto && Object.keys(dto).length > 0
          ? sha256Hex(JSON.stringify(dto))
          : '';

    const authResult = this.iotDeviceService
      ? await this.iotDeviceService.authenticateDevice({
          deviceId,
          timestamp: req.headers?.['x-timestamp'] as string,
          nonce: req.headers?.['x-nonce'] as string,
          signature: req.headers?.['x-signature'] as string,
          bodyHash,
          domain: 'POST',
        })
      : { ok: false, reason: 'Invalid or missing device authentication headers' };

    if (!authResult.ok || !authResult.station) {
      this.logger?.warn(
        `[HTTP-Ingest-SEC] Tu choi telemetry tu ${deviceId || 'UNKNOWN'}: ${authResult.reason}`,
      );
      return res.status(HttpStatus.UNAUTHORIZED).json({
        statusCode: HttpStatus.UNAUTHORIZED,
        message: authResult.reason || 'Unauthorized IoT device',
      });
    }

    const station = authResult.station;

    try {
      const isBatch =
        dto?.batch === true ||
        headerBatchMode === 'true' ||
        req.headers?.['x-batch-mode'] === 'true';

      if (isBatch) {
        const result = await this.processBatchRecords(station, dto?.records || []);
        return res.status(HttpStatus.OK).json(result);
      }

      const result = await this.processSingleRecord(station, dto || {});
      return res.status(HttpStatus.OK).json({
        ...result,
        batch: false,
        received_count: 1,
      });
    } catch (err: any) {
      return res.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        status: 'client_error',
        message: err?.message || 'Dữ liệu telemetry không hợp lệ',
      });
    }
  }

  // =========================================================================
  // API QUẢN TRỊ & CẤP PHÁT THIẾT BỊ ESP32 DÀNH RIÊNG CHO ADMIN IT
  // =========================================================================
  @Get('admin/devices')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Danh sách toàn bộ thiết bị ESP32 đã cấp phát' })
  async adminListDevices() {
    const data = await this.iotDeviceService.listDevices();
    return { success: true, data };
  }

  @Post('admin/devices')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Cấp phát thiết bị ESP32 mới cho Kho Tổng hoặc Chi nhánh (trả Device Secret 1 lần)' })
  async adminProvisionDevice(@Body() dto: ProvisionIotDeviceDto, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const result = await this.iotDeviceService.provisionDevice(dto, adminId);
    this.emitStationSyncEvent(result.device);
    return {
      success: true,
      message: `Đã cấp phát thiết bị ${result.device.deviceId} thành công`,
      data: result.device,
      deviceSecret: result.deviceSecret,
    };
  }

  @Patch('admin/devices/:deviceId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Cập nhật cơ sở sở hữu, ngưỡng nhiệt độ / cháy hoặc trạng thái thiết bị ESP32' })
  async adminUpdateDevice(
    @Param('deviceId') deviceId: string,
    @Body() dto: UpdateIotDeviceDto,
  ) {
    const updated = await this.iotDeviceService.updateDevice(deviceId, dto);
    this.emitStationSyncEvent(updated);
    if (dto.status === 'REVOKED') {
      this.kickActiveSockets(deviceId, 'Thiết bị đã bị Admin IT thu hồi quyền hoạt động');
    }
    return {
      success: true,
      message: `Đã cập nhật thiết bị ${deviceId}`,
      data: updated,
    };
  }

  @Post('admin/devices/:deviceId/rotate-secret')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Cấp lại khóa bí mật (Rotate Secret) và ngắt kết nối cũ của ESP32' })
  async adminRotateSecret(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const result = await this.iotDeviceService.rotateSecret(deviceId, adminId);
    this.emitStationSyncEvent(result.device);
    this.kickActiveSockets(deviceId, 'Device Secret đã được xoay vòng, yêu cầu kết nối lại với khóa mới');
    return {
      success: true,
      message: `Đã xoay vòng Device Secret cho ${deviceId}`,
      data: result.device,
      deviceSecret: result.deviceSecret,
    };
  }

  @Post('admin/devices/:deviceId/revoke')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Thu hồi quyền hoạt động (Revoke) và ngắt kết nối ESP32 ngay lập tức' })
  async adminRevokeDevice(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const updated = await this.iotDeviceService.setDeviceStatus(deviceId, 'REVOKED', adminId);
    this.emitStationSyncEvent(updated);
    this.kickActiveSockets(deviceId, 'Thiết bị đã bị Admin IT thu hồi');
    return {
      success: true,
      message: `Đã thu hồi thiết bị ${deviceId}`,
      data: updated,
    };
  }

  @Post('admin/devices/:deviceId/activate')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Kích hoạt lại thiết bị ESP32' })
  async adminActivateDevice(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const updated = await this.iotDeviceService.setDeviceStatus(deviceId, 'ACTIVE', adminId);
    this.emitStationSyncEvent(updated);
    return {
      success: true,
      message: `Đã kích hoạt lại thiết bị ${deviceId}`,
      data: updated,
    };
  }

  @Delete('admin/devices/:deviceId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Xóa thiết bị ESP32 khỏi danh sách cấp phát' })
  async adminDeleteDevice(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    this.kickActiveSockets(deviceId, 'Thiết bị đã bị gỡ khỏi hệ thống');
    const result = await this.iotDeviceService.deleteDevice(deviceId, adminId);
    this.emitStationDeleteEvent(deviceId);
    return {
      success: true,
      message: `Đã xóa thiết bị ${deviceId}`,
      data: result,
    };
  }

  // =========================================================================
  // API TRUY VẤN DÀNH CHO DASHBOARD FRONTEND (RBAC + CÔ LẬP CƠ SỞ CHỐNG IDOR)
  // =========================================================================
  @Get(['latest', 'telemetry'])
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'warehouse_manager', 'warehouse_staff', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy chỉ số quan trắc mới nhất của trạm cảm biến (cô lập theo cơ sở)' })
  async getLatest(@Query('deviceId') deviceId: string | undefined, @Req() req: any) {
    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.sensor.get_latest', {
      deviceId,
      userRole: req.user?.role,
      userBranchId: req.user?.branchId,
    });
    if (res?.forbidden) {
      throw new ForbiddenException(res.message || 'Bạn không có quyền xem dữ liệu cảm biến của cơ sở khác');
    }
    return res;
  }

  @Get('history')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'warehouse_manager', 'warehouse_staff', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy dữ liệu chuỗi thời gian lịch sử (cô lập theo cơ sở)' })
  async getHistory(
    @Query('deviceId') deviceId: string | undefined,
    @Query('range') range: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Req() req: any,
  ) {
    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.sensor.get_history', {
      deviceId,
      range: range || '1h',
      from,
      to,
      userRole: req.user?.role,
      userBranchId: req.user?.branchId,
    });
    if (res?.forbidden) {
      throw new ForbiddenException(res.message || 'Bạn không có quyền truy cập lịch sử cảm biến của cơ sở khác');
    }
    return res;
  }

  @Get('stations')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'warehouse_manager', 'warehouse_staff', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Danh sách các trạm quan trắc IoT trong phạm vi quyền của người dùng' })
  async getStations(@Req() req: any) {
    return await sendKafkaMessage(this.inventoryClient, 'inventory.sensor.get_stations', {
      userRole: req.user?.role,
      userBranchId: req.user?.branchId,
    });
  }
}
