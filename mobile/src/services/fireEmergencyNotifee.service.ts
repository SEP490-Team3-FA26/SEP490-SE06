// fireEmergencyNotifee.service.ts - Dịch vụ báo động khẩn cấp mức Cuộc gọi đến (Messenger/Zalo CallStyle) trên Android APK
// Kết hợp Notifee CallStyle.forIncomingCall + Full-Screen Intent + Ringtone lặp liên tục (FLAG_INSISTENT) + Foreground Service
import { NativeModules, Platform, Vibration } from 'react-native';

export const AndroidImportance = {
  NONE: 0,
  MIN: 1,
  LOW: 2,
  DEFAULT: 3,
  HIGH: 4,
};

export const AndroidVisibility = {
  PRIVATE: 0,
  PUBLIC: 1,
  SECRET: -1,
};

export const AndroidCategory = {
  ALARM: 'alarm',
  CALL: 'call',
  ERR: 'err',
  EVENT: 'event',
  MSG: 'msg',
  REMINDER: 'reminder',
  SERVICE: 'service',
  STATUS: 'status',
};

export const EventType = {
  UNKNOWN: -1,
  DISMISSED: 0,
  PRESS: 1,
  ACTION_PRESS: 2,
  DELIVERED: 3,
  TRIGGER_NOTIFICATION_CREATED: 7,
};

export const FIRE_CHANNEL_ID = 'fire_emergency_ring_v8';
export const FIRE_NOTIFICATION_ID = 'fire_emergency_active_alert';

export type EmergencyCallState = 'RINGING' | 'ANSWERED';

export interface FireAlertPayload {
  title?: string;
  body?: string;
  deviceId?: string;
  stationName?: string;
  facilityName?: string;
  threshold?: string;
  temp?: string;
  isTest?: boolean;
  alertId?: string;
}

// Safe Lazy Loader cho Notifee (Tránh crash trong Jest hoặc môi trường không có NativeModule)
let notifeeInstance: any = null;
function getNotifee(): any {
  // Bảo vệ khi chạy trong môi trường Jest mock thiếu Platform
  if (!Platform || Platform.OS !== 'android') return null;
  if (!NativeModules || (!NativeModules.NotifeeApiModule && !(NativeModules as any).Notifee)) {
    return null;
  }
  if (!notifeeInstance) {
    try {
      const mod = require('react-native-notify-kit');
      notifeeInstance = mod.default || mod;
    } catch {
      notifeeInstance = null;
    }
  }
  return notifeeInstance;
}

class FireEmergencyNotifeeManager {
  private isAlarmActive: boolean = false;
  private currentCallState: EmergencyCallState = 'RINGING';
  private lastTriggerAtMs: number = 0;
  private lastAlertId: string = '';
  private channelsInitialized: boolean = false;
  private alertListeners: Set<(payload: FireAlertPayload | null) => void> = new Set();
  private currentPayload: FireAlertPayload | null = null;
  private currentNotificationId: string = FIRE_NOTIFICATION_ID;
  private handlersRegistered: boolean = false;

  constructor() {
    this.registerEventHandlers();
  }

  // Khởi tạo các notification channel khẩn cấp mức cao nhất (Ringtone + Bypass DND + Lockscreen Public)
  public async initChannels(force = false): Promise<void> {
    if (this.channelsInitialized && !force) return;
    const notifee = getNotifee();
    if (!notifee) return;

    try {
      // Dọn dẹp các channel cũ song song để không tốn thời gian tuần tự
      await Promise.all([
        notifee.deleteChannel('fire_emergency_ringtone_v7').catch(() => {}),
        notifee.deleteChannel('fire_emergency_siren_v6').catch(() => {}),
        notifee.deleteChannel('fire_emergency_alarm_v5').catch(() => {}),
        notifee.deleteChannel('fire_emergency_call_v4').catch(() => {}),
      ]);

      await notifee.createChannel({
        id: FIRE_CHANNEL_ID,
        name: 'Báo Động Hỏa Hoạn Khẩn Cấp (Đổ Chuông)',
        importance: AndroidImportance.HIGH,
        sound: 'content://settings/system/ringtone',
        vibration: true,
        // Notifee bắt buộc toàn bộ phần tử vibrationPattern phải là số dương (> 0) và số lượng chẵn;
        // số 0 khiến createChannel ném lỗi -> thiếu channel -> Android crash startForeground!
        vibrationPattern: [100, 1000, 500, 1000, 500, 1000],
        bypassDnd: true,
        lights: true,
        lightColor: '#DC2626',
        visibility: AndroidVisibility.PUBLIC,
      });
      this.channelsInitialized = true;
    } catch (err) {
      console.warn('Lỗi khởi tạo Notifee channel:', err);
    }
  }

  // Kích hoạt cuộc gọi báo động hỏa hoạn (Pop-up CallStyle 2 nút Đỏ/Xanh + Full-Screen Call UI + Loop Ringtone)
  public async triggerFireEmergencyAlarm(payload: FireAlertPayload): Promise<void> {
    const facilityLabel = payload.facilityName || 'Kho Tổng GSP';
    const normalizedPayload: FireAlertPayload = {
      title:
        payload.title ||
        (payload.facilityName
          ? `BÁO ĐỘNG HỎA HOẠN • ${payload.facilityName.toUpperCase()}`
          : 'BÁO ĐỘNG HỎA HOẠN KHO TỔNG'),
      body: payload.body || 'KÍCH HOẠT CHUÔNG BÁO ĐỘNG HỎA HOẠN KHẨN CẤP!',
      deviceId: payload.deviceId || 'KHO-TONG-GSP',
      stationName: payload.stationName || payload.deviceId || 'Trạm Quan Trắc GSP',
      facilityName: facilityLabel,
      threshold: payload.threshold || '50.0',
      temp: payload.temp || 'N/A',
      isTest: Boolean(payload.isTest),
      alertId: payload.alertId,
    };

    const now = Date.now();
    const incomingAlertId = normalizedPayload.alertId ? String(normalizedPayload.alertId) : '';
    const isDuplicateAlertId = Boolean(
      this.isAlarmActive && incomingAlertId && this.lastAlertId === incomingAlertId
    );
    // Nếu 2 sự kiện kích hoạt trùng nhau (cùng alertId từ Socket + FCM hoặc trong vòng 1.5s khi còi đang kêu)
    // -> chỉ cập nhật payload, tránh gọi rung/notification đè
    if (this.isAlarmActive && (isDuplicateAlertId || now - this.lastTriggerAtMs < 1500)) {
      this.currentPayload = normalizedPayload;
      this.notifyListeners(normalizedPayload);
      return;
    }

    this.isAlarmActive = true;
    this.currentCallState = 'RINGING';
    this.lastTriggerAtMs = now;
    this.lastAlertId = incomingAlertId;
    this.currentPayload = normalizedPayload;
    this.notifyListeners(normalizedPayload);

    // Kích hoạt rung dồn dập phần cứng
    try {
      Vibration.vibrate([0, 1000, 500, 1000, 500, 1000], true);
    } catch (e) {
      console.warn('Vibration error:', e);
    }

    const notifee = getNotifee();
    if (!notifee) return;

    this.registerEventHandlers();

    const title = normalizedPayload.title!;
    const body = `Nhiệt độ ${normalizedPayload.temp}°C (≥ ${normalizedPayload.threshold}°C) • ${normalizedPayload.stationName}`;
    const notificationData = {
      type: 'FIRE_EMERGENCY',
      title,
      body: normalizedPayload.body!,
      deviceId: String(normalizedPayload.deviceId || ''),
      stationName: String(normalizedPayload.stationName || ''),
      facilityName: String(normalizedPayload.facilityName || 'Kho Tổng GSP'),
      threshold: String(normalizedPayload.threshold || '50.0'),
      temp: String(normalizedPayload.temp || ''),
      isTest: String(Boolean(normalizedPayload.isTest)),
      alertId: String(normalizedPayload.alertId || ''),
    };

    const baseAndroidConfig = {
      channelId: FIRE_CHANNEL_ID,
      lightUpScreen: true,
      category: AndroidCategory.CALL,
      importance: AndroidImportance.HIGH,
      visibility: AndroidVisibility.PUBLIC,
      onlyAlertOnce: false, // Luôn phát chuông và rung cho mọi lượt báo động kể cả khi nhận liên tiếp
      loopSound: true, // Bật FLAG_INSISTENT để réo chuông liên tục không dứt như cuộc gọi đến
      sound: 'content://settings/system/ringtone',
      ongoing: true,
      autoCancel: false,
      color: '#DC2626',
      fullScreenAction: {
        id: 'default',
        launchActivity: 'default',
      },
      pressAction: {
        id: 'default',
        launchActivity: 'default',
      },
      // 2 actions tương ứng với NotificationCompat.CallStyle.forIncomingCall(caller, declineIntent, answerIntent)
      actions: [
        {
          title: 'TẮT CÒI',
          pressAction: {
            id: 'stop_alarm',
          },
        },
        {
          title: 'TIẾP NHẬN',
          pressAction: {
            id: 'answer_alarm',
            launchActivity: 'default',
          },
        },
      ],
    };

    try {
      if (!this.channelsInitialized) {
        await this.initChannels();
      }

      const targetNotifId = payload.alertId ? `fire_emergency_${payload.alertId}` : FIRE_NOTIFICATION_ID;
      const prevNotifId = this.currentNotificationId;
      this.currentNotificationId = targetNotifId;

      // Hủy song song notification cũ (nếu khác ID) để giảm độ trễ IPC xuống <50ms
      const cleanupOps: Promise<any>[] = [];
      if (prevNotifId && prevNotifId !== targetNotifId) {
        cleanupOps.push(notifee.cancelNotification(prevNotifId).catch(() => {}));
      }
      if (targetNotifId !== FIRE_NOTIFICATION_ID) {
        cleanupOps.push(notifee.cancelNotification(FIRE_NOTIFICATION_ID).catch(() => {}));
      }
      if (cleanupOps.length > 0) {
        await Promise.all(cleanupOps);
      }

      // Dùng High-Priority Full-Screen CallStyle (asForegroundService: false) đồng bộ với tầng Native,
      // tránh tuyệt đối crash CannotPostForegroundServiceNotificationException / ForegroundService trên Android 14/15/16 (targetSdk 36)
      await notifee.displayNotification({
        id: targetNotifId,
        title,
        subtitle: `${normalizedPayload.facilityName} • ABC Pharmacy`,
        body,
        data: notificationData,
        android: {
          ...baseAndroidConfig,
          asForegroundService: false,
        },
      });
    } catch (err) {
      console.warn('Lỗi hiển thị Notifee full-screen notification:', err);
    }
  }

  // Kiểm tra và mở trang cấp quyền Full-Screen Intent trên Android 14+ nếu hệ điều hành chưa cấp mặc định
  public async ensureFullScreenIntentPermission(): Promise<void> {
    const notifee = getNotifee();
    if (!notifee) return;
    try {
      if (typeof notifee.getNotificationSettings === 'function') {
        const settings = await notifee.getNotificationSettings();
        if (settings?.android?.fullScreenIntent === 0) {
          const { Linking } = require('react-native');
          if (Linking && typeof Linking.sendIntent === 'function') {
            await Linking.sendIntent('android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT', [
              { key: 'android.provider.extra.APP_PACKAGE', value: 'com.abcpharmacy.mobile' },
            ]).catch(() => {});
          }
        }
      }
    } catch {
      // Bỏ qua trên thiết bị Android < 14 hoặc môi trường test
    }
  }

  // Kiểm tra khi app mới khởi động (từ trạng thái Killed qua Full-Screen Intent hoặc bấm thông báo)
  public async checkPendingEmergencyOnLaunch(): Promise<void> {
    const notifee = getNotifee();
    if (!notifee) return;

    // Nếu người dùng đã nghe máy (ANSWERED), không ghi đè lại trạng thái RINGING từ timer trễ
    if (this.isAlarmActive && this.currentCallState === 'ANSWERED') {
      return;
    }

    try {
      // 1. Kiểm tra notification khởi chạy app (Initial Notification)
      if (typeof notifee.getInitialNotification === 'function') {
        const initial = await notifee.getInitialNotification();
        const data = initial?.notification?.data;
        const pressId = initial?.pressAction?.id;
        const notifId = initial?.notification?.id;
        const isFire =
          data?.type === 'FIRE_EMERGENCY' ||
          notifId === FIRE_NOTIFICATION_ID ||
          (typeof notifId === 'string' && notifId.startsWith('fire_emergency_'));
        if (isFire) {
          if (pressId === 'stop_alarm' || pressId === 'decline_alarm') {
            await this.stopAlarm();
            return;
          }
          const targetState: EmergencyCallState = pressId === 'answer_alarm' ? 'ANSWERED' : 'RINGING';
          this.restoreAlarmStateFromData(data, initial?.notification, targetState);
          if (targetState === 'ANSWERED') {
            await this.answerAlarm();
          }
          return;
        }
      }

      // 2. Kiểm tra danh sách thông báo đang hiển thị trên thanh trạng thái
      if (typeof notifee.getDisplayedNotifications === 'function') {
        const displayed = await notifee.getDisplayedNotifications();
        const activeFire = displayed?.find(
          (item: any) =>
            item?.id === FIRE_NOTIFICATION_ID ||
            (typeof item?.id === 'string' && item?.id.startsWith('fire_emergency_')) ||
            item?.notification?.data?.type === 'FIRE_EMERGENCY'
        );
        if (activeFire) {
          this.restoreAlarmStateFromData(activeFire?.notification?.data, activeFire?.notification, 'RINGING');
        }
      }
    } catch (err) {
      console.warn('checkPendingEmergencyOnLaunch warning:', err);
    }
  }

  private restoreAlarmStateFromData(
    data: any,
    notification?: any,
    callState: EmergencyCallState = 'RINGING'
  ): void {
    const facilityName = String(data?.facilityName || 'Kho Tổng GSP');
    const payload: FireAlertPayload = {
      title: String(data?.title || notification?.title || `BÁO ĐỘNG HỎA HOẠN • ${facilityName.toUpperCase()}`),
      body: String(data?.body || notification?.body || 'KÍCH HOẠT CHUÔNG BÁO ĐỘNG HỎA HOẠN KHẨN CẤP!'),
      deviceId: String(data?.deviceId || 'KHO-TONG-GSP'),
      stationName: String(data?.stationName || data?.deviceId || 'Trạm Quan Trắc GSP'),
      facilityName,
      threshold: String(data?.threshold || '50.0'),
      temp: String(data?.temp || 'N/A'),
      isTest: data?.isTest === 'true' || data?.isTest === true,
      alertId: data?.alertId ? String(data.alertId) : undefined,
    };

    this.isAlarmActive = true;
    this.currentCallState = callState;
    this.currentPayload = payload;
    this.notifyListeners(payload);
  }

  // Nghe máy / Tiếp nhận cuộc gọi báo cháy: dừng còi hú và rung để Thủ kho đọc hướng dẫn xử lý sự cố
  public async answerAlarm(): Promise<void> {
    this.currentCallState = 'ANSWERED';
    if (this.currentPayload) {
      this.notifyListeners({ ...this.currentPayload });
    }

    try {
      Vibration.cancel();
    } catch (_) {}

    const notifee = getNotifee();
    if (!notifee) return;

    try {
      await notifee.stopForegroundService().catch(() => {});
      if (this.currentNotificationId) {
        await notifee.cancelNotification(this.currentNotificationId).catch(() => {});
        await notifee.cancelDisplayedNotification(this.currentNotificationId).catch(() => {});
      }
      await notifee.cancelNotification(FIRE_NOTIFICATION_ID).catch(() => {});
      await notifee.cancelDisplayedNotification(FIRE_NOTIFICATION_ID).catch(() => {});
    } catch (err) {
      console.warn('Lỗi tắt chuông khi answerAlarm:', err);
    }
  }

  // Tắt còi báo động, dừng chuông réo, dừng rung, đóng màn hình cuộc gọi và giải phóng Foreground Service
  public async stopAlarm(): Promise<void> {
    this.isAlarmActive = false;
    this.currentCallState = 'RINGING';
    this.lastTriggerAtMs = 0;
    this.lastAlertId = '';
    this.channelsInitialized = false;
    this.currentPayload = null;
    this.notifyListeners(null);

    try {
      Vibration.cancel();
    } catch (_) {}

    const notifee = getNotifee();
    if (!notifee) return;

    try {
      await notifee.stopForegroundService().catch(() => {});
      if (this.currentNotificationId) {
        await notifee.cancelNotification(this.currentNotificationId).catch(() => {});
        await notifee.cancelDisplayedNotification(this.currentNotificationId).catch(() => {});
      }
      await notifee.cancelNotification(FIRE_NOTIFICATION_ID).catch(() => {});
      await notifee.cancelDisplayedNotification(FIRE_NOTIFICATION_ID).catch(() => {});
    } catch (err) {
      console.warn('Lỗi dừng Notifee alarm:', err);
    }
  }

  public getIsAlarmActive(): boolean {
    return this.isAlarmActive;
  }

  public getCallState(): EmergencyCallState {
    return this.currentCallState;
  }

  public getCurrentPayload(): FireAlertPayload | null {
    return this.currentPayload;
  }

  public subscribe(listener: (payload: FireAlertPayload | null) => void): () => void {
    this.alertListeners.add(listener);
    if (this.isAlarmActive && this.currentPayload) {
      listener(this.currentPayload);
    }
    return () => {
      this.alertListeners.delete(listener);
    };
  }

  private notifyListeners(payload: FireAlertPayload | null): void {
    this.alertListeners.forEach((fn) => {
      try {
        fn(payload);
      } catch (e) {
        console.warn('Listener error:', e);
      }
    });
  }

  private registerEventHandlers(): void {
    if (this.handlersRegistered) return;
    const notifee = getNotifee();
    if (!notifee) return;

    this.handlersRegistered = true;

    try {
      // Giữ Foreground Service sống liên tục cho đến khi stopForegroundService được gọi
      notifee.registerForegroundService(() => {
        return new Promise(() => {});
      });

      // Xử lý tương tác khi app đang chạy foreground
      notifee.onForegroundEvent(({ type, detail }: any) => {
        const pressId = detail?.pressAction?.id;
        const notifId = detail?.notification?.id;
        const isFireNotif =
          notifId === FIRE_NOTIFICATION_ID ||
          (typeof notifId === 'string' && notifId.startsWith('fire_emergency_')) ||
          detail?.notification?.data?.type === 'FIRE_EMERGENCY';

        if (
          (type === EventType.ACTION_PRESS && (pressId === 'stop_alarm' || pressId === 'decline_alarm')) ||
          (type === EventType.DISMISSED && isFireNotif)
        ) {
          this.stopAlarm();
        } else if (type === EventType.ACTION_PRESS && pressId === 'answer_alarm') {
          this.restoreAlarmStateFromData(detail?.notification?.data, detail?.notification, 'ANSWERED');
          this.answerAlarm();
        } else if ((type === EventType.PRESS || type === EventType.DELIVERED) && isFireNotif) {
          this.restoreAlarmStateFromData(
            detail?.notification?.data,
            detail?.notification,
            this.currentCallState
          );
        }
      });

      // Xử lý tương tác trực tiếp từ thanh thông báo khi app chạy ngầm / đang tắt
      notifee.onBackgroundEvent(async ({ type, detail }: any) => {
        const pressId = detail?.pressAction?.id;
        const notifId = detail?.notification?.id;
        const isFireNotif =
          notifId === FIRE_NOTIFICATION_ID ||
          (typeof notifId === 'string' && notifId.startsWith('fire_emergency_')) ||
          detail?.notification?.data?.type === 'FIRE_EMERGENCY';

        if (
          (type === EventType.ACTION_PRESS && (pressId === 'stop_alarm' || pressId === 'decline_alarm')) ||
          (type === EventType.DISMISSED && isFireNotif)
        ) {
          await this.stopAlarm();
        } else if (type === EventType.ACTION_PRESS && pressId === 'answer_alarm') {
          this.restoreAlarmStateFromData(detail?.notification?.data, detail?.notification, 'ANSWERED');
          await this.answerAlarm();
        }
      });
    } catch (err) {
      console.warn('Không thể đăng ký Notifee event handler native:', err);
    }
  }
}

export const FireEmergencyNotifeeService = new FireEmergencyNotifeeManager();
export default FireEmergencyNotifeeService;
