import { Injectable, Logger, OnModuleInit, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as path from 'path';
import * as fs from 'fs';
import { initializeApp, cert, getApps, App } from 'firebase-admin/app';
import { getMessaging, Messaging } from 'firebase-admin/messaging';
import { DeviceToken, DeviceTokenDocument } from './schemas/device-token.schema';
import { IotAlert, IotAlertDocument } from './schemas/iot-alert.schema';
import { SensorStation, SensorStationDocument } from './schemas/sensor-station.schema';

export interface PushPayload {
  title: string;
  body: string;
  channelId?: string;
  sound?: string;
  data?: Record<string, string>;
  severity?: 'WARNING' | 'CRITICAL' | 'EMERGENCY';
}

@Injectable()
export class PushNotificationService implements OnModuleInit {
  private readonly logger = new Logger(PushNotificationService.name);
  private firebaseApp: App | null = null;
  private messaging: Messaging | null = null;

  constructor(
    @InjectModel(DeviceToken.name)
    private readonly deviceTokenModel: Model<DeviceTokenDocument>,
    @InjectModel(IotAlert.name)
    private readonly iotAlertModel: Model<IotAlertDocument>,
    @InjectModel(SensorStation.name)
    private readonly stationModel: Model<SensorStationDocument>,
  ) {}

  onModuleInit() {
    this.initFirebase();
  }

  // Khoi tao Firebase Admin SDK bang service-account-key.json
  private initFirebase() {
    try {
      if (getApps().length > 0) {
        this.firebaseApp = getApps()[0];
        this.messaging = getMessaging(this.firebaseApp);
        this.logger.log('Firebase Admin SDK da duoc khoi tao truoc do');
        return;
      }

      // Ho tro doc tu bien moi truong FIREBASE_SERVICE_ACCOUNT_JSON hoac FIREBASE_SERVICE_ACCOUNT_BASE64
      const envJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      const envBase64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
      if (envJson || envBase64) {
        const rawJson = envJson || Buffer.from(envBase64!, 'base64').toString('utf8');
        const serviceAccount = JSON.parse(rawJson);
        this.firebaseApp = initializeApp({
          credential: cert(serviceAccount),
        });
        this.messaging = getMessaging(this.firebaseApp);
        this.logger.log(`Firebase Admin khoi tao thanh cong tu ENV voi du an: ${serviceAccount.project_id}`);
        return;
      }

      // Tim kiem file service-account-key.json o cac thu muc tiem nang
      const candidatePaths = [
        path.resolve(process.cwd(), 'service-account-key.json'),
        path.resolve(process.cwd(), 'backend', 'service-account-key.json'),
        path.resolve(__dirname, '../../../../service-account-key.json'),
        path.resolve(__dirname, '../../../../../service-account-key.json'),
      ];

      let keyPath: string | null = null;
      for (const p of candidatePaths) {
        if (fs.existsSync(p)) {
          keyPath = p;
          break;
        }
      }

      if (!keyPath) {
        this.logger.warn('Khong tim thay file service-account-key.json, tinh nang FCM tam thoi chua kich hoat');
        return;
      }

      const serviceAccount = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
      this.firebaseApp = initializeApp({
        credential: cert(serviceAccount),
      });
      this.messaging = getMessaging(this.firebaseApp);
      this.logger.log(`Firebase Admin khoi tao thanh cong voi du an: ${serviceAccount.project_id}`);
    } catch (err: any) {
      this.logger.error(`Loi khoi tao Firebase Admin: ${err?.message || err}`);
    }
  }

  // Dang ky hoac cap nhat device token tu mobile (chong FCM Token Hijacking tu tai khoan khac)
  async registerToken(data: {
    userId: string;
    role: string;
    branchId?: string;
    pushToken: string;
    platform?: string;
    deviceModel?: string;
  }): Promise<DeviceToken> {
    const { userId, role, branchId, pushToken, platform, deviceModel } = data;
    if (!pushToken) {
      throw new Error('Push token khong duoc de trong');
    }

    // Chặn hành vi cướp token đang hoạt động của user khác (ví dụ role 'user' ghi đè token của Quản lý Kho/Chi nhánh)
    const existing = await this.deviceTokenModel.findOne({ pushToken }).lean();
    if (existing && existing.isActive && existing.userId && String(existing.userId) !== String(userId)) {
      this.logger.warn(
        `[FCM-SEC] Chan ghi de pushToken dang hoat dong thuoc user ${existing.userId} (${existing.role}) boi user ${userId} (${role})`,
      );
      throw new ForbiddenException(
        'Thiết bị đang gắn với phiên đăng nhập của tài khoản khác. Vui lòng đăng xuất tài khoản cũ trước.',
      );
    }

    const tokenType = pushToken.startsWith('ExponentPushToken') ? 'EXPO' : 'FCM';

    const updated = await this.deviceTokenModel.findOneAndUpdate(
      { pushToken },
      {
        $set: {
          userId,
          role,
          branchId: branchId || null,
          tokenType,
          platform: platform || 'android',
          deviceModel: deviceModel || 'Unknown',
          isActive: true,
          lastActiveAt: new Date(),
        },
      },
      { upsert: true, new: true },
    );

    this.logger.log(`Da dang ky thiet bi: role=${role}, type=${tokenType}, token=${pushToken.substring(0, 20)}...`);
    return updated;
  }

  // Huy kich hoat token khi logout (bat buoc dung chu so huu userId chong IDOR, tru admin)
  async unregisterToken(pushToken: string, userId?: string, role?: string): Promise<boolean> {
    if (!pushToken) return false;
    const normalizedRole = String(role || '').toLowerCase();
    // Bắt buộc có userId nếu không phải admin để tránh bỏ qua kiểm tra chủ sở hữu khi userId rỗng
    if (normalizedRole !== 'admin' && !userId) {
      return false;
    }
    const filter: Record<string, any> =
      normalizedRole === 'admin' ? { pushToken } : { pushToken, userId };
    const result = await this.deviceTokenModel.updateOne(filter, { $set: { isActive: false } });
    // Xử lý chính xác matchedCount === 0 là false (không coi số 0 là falsy rồi fallback về true)
    const modified = typeof result?.matchedCount === 'number' ? result.matchedCount > 0 : Boolean(result);
    this.logger.log(`Da huy kich hoat token: ${pushToken.substring(0, 20)}... (matched=${result?.matchedCount ?? 0})`);
    return modified;
  }

  // Gui push den tat ca cac thiet bi cua mot Role cu the (vi du: 'warehouse')
  async sendToRole(role: string, payload: PushPayload): Promise<{ sent: number; failed: number }> {
    const devices = await this.deviceTokenModel.find({ role, isActive: true }).lean();
    if (!devices || devices.length === 0) {
      this.logger.warn(`Khong tim thay thiet bi nao dang hoat dong cho role: ${role}`);
      return { sent: 0, failed: 0 };
    }

    return this.dispatchPush(devices, payload);
  }

  // Gui push khan cap (cuoc goi bao chay) DUNG toi Quan ly cua co so so huu tram ESP32
  // - WAREHOUSE -> role 'warehouse' (Quan ly Kho Tong)
  // - BRANCH    -> role 'branch' va branchId === targetId (CHI Quan ly dung chi nhanh do)
  async sendToFacilityManager(
    targetType: 'WAREHOUSE' | 'BRANCH' | string,
    targetId: string,
    payload: PushPayload,
  ): Promise<{ sent: number; failed: number }> {
    const query =
      targetType === 'BRANCH'
        ? { role: 'branch', branchId: targetId, isActive: true }
        : { role: { $in: ['warehouse', 'warehouse_manager'] }, isActive: true };

    const devices = await this.deviceTokenModel.find(query).lean();
    if (!devices || devices.length === 0) {
      this.logger.warn(
        `Khong tim thay thiet bi mobile nao cho quan ly co so ${targetType}:${targetId}`,
      );
      return { sent: 0, failed: 0 };
    }

    this.logger.log(
      `[IOT-PUSH] Phat canh bao toi ${devices.length} thiet bi quan ly co so ${targetType}:${targetId}`,
    );
    return this.dispatchPush(devices, payload);
  }

  // Dieu phoi gui qua ca Firebase (FCM) va Expo dua tren loai token
  private async dispatchPush(
    devices: any[],
    payload: PushPayload,
  ): Promise<{ sent: number; failed: number }> {
    const fcmTokens: string[] = [];
    const expoTokens: string[] = [];

    for (const d of devices) {
      if (d.tokenType === 'EXPO' || d.pushToken.startsWith('ExponentPushToken')) {
        expoTokens.push(d.pushToken);
      } else {
        fcmTokens.push(d.pushToken);
      }
    }

    let sent = 0;
    let failed = 0;

    // Lazy re-init neu file service-account-key.json duoc docker cp vao container sau khi onModuleInit da chay
    if (fcmTokens.length > 0 && !this.messaging) {
      this.initFirebase();
    }

    // 1. Gui qua Firebase Admin cho Android FCM
    if (fcmTokens.length > 0 && this.messaging) {
      try {
        const isFireEmergency = payload.data?.type === 'FIRE_EMERGENCY';
        const channelId =
          payload.channelId || (isFireEmergency ? 'fire_emergency_ring_v8' : 'iot_temperature_critical');
        const sound =
          payload.sound || (isFireEmergency ? 'content://settings/system/ringtone' : 'default');

        // Với sự kiện FIRE_EMERGENCY: tuyệt đối KHÔNG đưa key 'title' và 'body' vào data payload,
        // để tránh native code của expo-notifications tự động render thêm 1 thông báo trùng lặp.
        // Toàn bộ tiêu đề và nội dung được đưa vào 'alertTitle' và 'alertBody' cho Notifee hiển thị độc quyền.
        // Đính kèm alertId duy nhất cho từng lần gửi để Android OS không gom/triệt tiêu âm thanh cảnh báo lặp lại.
        const uniqueAlertId = payload.data?.alertId || `fire_${Date.now()}`;
        const rawData: Record<string, any> = isFireEmergency
          ? {
              ...(payload.data || {}),
              alertId: uniqueAlertId,
              timestamp: String(Date.now()),
              alertTitle: payload.title,
              alertBody: payload.body,
              channelId,
              sound,
            }
          : {
              ...(payload.data || {}),
              title: payload.title,
              body: payload.body,
              channelId,
              sound,
            };

        const fcmData: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawData)) {
          if (v !== undefined && v !== null) {
            fcmData[k] = String(v);
          }
        }

        const multicastMessage: any = {
          tokens: fcmTokens,
          android: {
            priority: 'high',
            ...(isFireEmergency ? { ttl: 60000 } : {}),
          },
          data: fcmData,
        };

        // Nếu KHÔNG PHẢI báo cháy khẩn cấp, giữ lại trường notification chuẩn cho các tin thông thường
        if (!isFireEmergency) {
          multicastMessage.notification = {
            title: payload.title,
            body: payload.body,
          };
          multicastMessage.android.notification = {
            channelId,
            sound,
            defaultVibrateTimings: true,
            priority: 'high',
            visibility: 'public',
          };
          multicastMessage.apns = {
            payload: {
              aps: {
                sound: 'default',
                badge: 1,
              },
            },
          };
        }

        const res = await this.messaging.sendEachForMulticast(multicastMessage);

        sent += res.successCount;
        failed += res.failureCount;

        // Tu dong don dep cac token khong con hop le
        const invalidTokens: string[] = [];
        res.responses.forEach((resp, idx) => {
          if (!resp.success) {
            const errorCode = resp.error?.code;
            if (
              errorCode === 'messaging/registration-token-not-registered' ||
              errorCode === 'messaging/invalid-registration-token'
            ) {
              invalidTokens.push(fcmTokens[idx]);
            }
          }
        });

        if (invalidTokens.length > 0) {
          await this.deviceTokenModel.updateMany(
            { pushToken: { $in: invalidTokens } },
            { $set: { isActive: false } },
          );
          this.logger.log(`Da vo hieu hoa ${invalidTokens.length} token FCM het han`);
        }
      } catch (err: any) {
        this.logger.error(`Loi khi gui FCM Multicast: ${err?.message || err}`);
        failed += fcmTokens.length;
      }
    }

    // 2. Gui qua Expo Push API cho may iOS demo
    if (expoTokens.length > 0) {
      try {
        const messages = expoTokens.map((token) => ({
          to: token,
          sound: payload.sound || 'default',
          title: payload.title,
          body: payload.body,
          data: payload.data || {},
          priority: 'high',
          channelId: payload.channelId || 'iot_temperature_critical',
        }));

        const expoRes = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Accept-encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(messages),
        });

        if (expoRes.ok) {
          sent += expoTokens.length;
        } else {
          failed += expoTokens.length;
        }
      } catch (err: any) {
        this.logger.error(`Loi khi gui Expo Push API: ${err?.message || err}`);
        failed += expoTokens.length;
      }
    }

    this.logger.log(`Ket qua phat push: thanh cong ${sent}, that bai ${failed}`);
    return { sent, failed };
  }

  // Luu ban ghi vao collection iot_alerts
  async recordIotAlert(data: {
    deviceId: string;
    stationName: string;
    targetType?: string;
    targetId: string;
    currentValue: number;
    thresholdValue: number;
    severity?: 'WARNING' | 'CRITICAL' | 'EMERGENCY';
  }) {
    try {
      const code = `ALT-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      return await this.iotAlertModel.create({
        alertCode: code,
        deviceId: data.deviceId,
        stationName: data.stationName,
        targetType: data.targetType || 'WAREHOUSE',
        targetId: data.targetId,
        currentValue: data.currentValue,
        thresholdValue: data.thresholdValue,
        severity: data.severity || 'CRITICAL',
        status: 'TRIGGERED',
        triggeredAt: new Date(),
      });
    } catch (e: any) {
      this.logger.warn(`Loi luu iot_alert: ${e?.message}`);
      return null;
    }
  }
}
