// socket.service.ts - WebSocket Realtime Connection via Socket.IO
// Tuân thủ Quy chuẩn Bounded Context, quản lý vòng đời AppState và dọn dẹp listeners
import { io, Socket } from 'socket.io-client';
import { AppState, AppStateStatus } from 'react-native';
import { ApiService } from './api.service';
import { FireEmergencyNotifeeService } from './fireEmergencyNotifee.service';

export type SocketNotificationHandler = (notification: any) => void;

class SocketServiceClass {
  private socket: Socket | null = null;
  private isConnected: boolean = false;
  private listeners: SocketNotificationHandler[] = [];
  private currentToken: string = '';
  private appStateSubscription: any = null;
  private hasLoggedSocketError: boolean = false;

  constructor() {
    this.setupAppStateListener();
  }

  public get connected(): boolean {
    return this.isConnected;
  }

  private setupAppStateListener(): void {
    this.appStateSubscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active' && this.currentToken) {
        if (!this.socket) {
          this.initSocket(this.currentToken);
        } else if (!this.isConnected) {
          // Chỉ đánh thức lại socket đang ngắt thay vì hủy tạo mới làm gián đoạn quá trình reconnect
          this.socket.connect();
        }
      }
    });
  }

  public initSocket(token: string): void {
    if (!token) {
      console.warn('⚠️ Cannot init Socket: Token is empty');
      return;
    }

    this.currentToken = token;

    if (this.socket) {
      this.socket.disconnect();
      this.socket.removeAllListeners();
      this.socket = null;
    }

    const baseUrl = ApiService.baseUrl;

    try {
      this.socket = io(baseUrl, {
        path: '/socket.io',
        // Chuẩn Engine.IO v4: bắt đầu bằng polling để kết nối tức thời rồi tự nâng cấp lên WebSocket,
        // tránh lỗi kẹt vĩnh viễn ở polling khi handshake WebSocket đầu tiên rớt trên mạng di động
        transports: ['polling', 'websocket'],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        reconnectionAttempts: Infinity,
        timeout: 10000,
        auth: { token },
      });

      this.setupListeners();
      this.socket.connect();
    } catch (e) {
      console.error('❌ Error during socket initialization:', e);
    }
  }

  private setupListeners(): void {
    if (!this.socket) return;

    this.socket.on('connect', () => {
      this.isConnected = true;
      this.hasLoggedSocketError = false;
    });

    this.socket.on('disconnect', () => {
      this.isConnected = false;
    });

    this.socket.on('connect_error', (err) => {
      if (!this.hasLoggedSocketError) {
        this.hasLoggedSocketError = true;
        console.warn('[SocketService] Kết nối Socket.IO lỗi (sẽ tự thử lại):', err?.message || err);
      }
    });

    // Các sự kiện chuẩn Bounded Context theo Playbook v2.0
    this.socket.on('new_pr_notification', (data) => this.handleIncomingNotification('NEW_PR', data));
    this.socket.on('pr_updated', (data) => this.handleIncomingNotification('PR_UPDATED', data));
    this.socket.on('pr_approved_notification', (data) => this.handleIncomingNotification('PR_APPROVED', data));
    this.socket.on('pr_rejected_notification', (data) => this.handleIncomingNotification('PR_REJECTED', data));
    this.socket.on('new_po_notification', (data) => this.handleIncomingNotification('NEW_PO', data));
    this.socket.on('grn_completed_notification', (data) => this.handleIncomingNotification('GRN_COMPLETED', data));
    this.socket.on('order:paid', (data) => this.handleIncomingNotification('ORDER_PAID', data));
    this.socket.on('notification', (data) => this.handleIncomingNotification('GENERAL', data));

    // Sự kiện realtime luồng Xuất Kho Tổng (In-App Socket.IO Only)
    this.socket.on('dispatch_order_created', (data) => this.handleIncomingNotification('DISPATCH_CREATED', data));
    this.socket.on('dispatch_order_approved', (data) => this.handleIncomingNotification('DISPATCH_APPROVED', data));
    this.socket.on('dispatch_order_updated', (data) => this.handleIncomingNotification('DISPATCH_UPDATED', data));
    this.socket.on('dispatch_order_dispatched', (data) => this.handleIncomingNotification('DISPATCH_COMPLETED', data));
    this.socket.on('dispatch_order_stale_alert', (data) => this.handleIncomingNotification('DISPATCH_STALE', data));
    this.socket.on('dispatch_action_rejected', (data) => this.handleIncomingNotification('DISPATCH_ACTION_REJECTED', data));
    this.socket.on('transfer_shipped', (data) => this.handleIncomingNotification('TRANSFER_SHIPPED', data));

    // Cảnh báo cảm biến IoT và Báo cháy theo đúng cơ sở sở hữu
    this.socket.on('sensor:telemetry', (data) => this.handleIncomingNotification('SENSOR_TELEMETRY', data));
    this.socket.on('sensor:alert', (data) => {
      // Cảnh báo quá nhiệt GSP thông thường chỉ đẩy vào luồng thông báo (không bật nhầm cuộc gọi báo cháy)
      this.handleIncomingNotification('SENSOR_ALERT', data);
    });
    this.socket.on('fire:emergency', (data) => {
      this.handleIncomingNotification('FIRE_EMERGENCY', data);
      FireEmergencyNotifeeService.triggerFireEmergencyAlarm({
        title: data?.title || 'BÁO ĐỘNG HỎA HOẠN KHẨN CẤP',
        body: data?.body || 'KÍCH HOẠT CHUÔNG BÁO ĐỘNG HỎA HOẠN KHẨN CẤP!',
        deviceId: data?.deviceId || 'ESP32',
        stationName: data?.stationName,
        facilityName: data?.facilityName,
        threshold: data?.threshold ? String(data.threshold) : '50.0',
        temp: String(data?.temp || '50.0'),
        isTest: data?.isTest ?? false,
        alertId: data?.alertId ? String(data.alertId) : undefined,
      });
    });
  }

  private handleIncomingNotification(type: string, data: any): void {
    let notification: any = {};
    if (typeof data === 'object' && data !== null) {
      notification = { ...data, type, timestamp: data.timestamp || data.createdAt || new Date().toISOString() };
    } else {
      notification = { type, message: String(data), timestamp: new Date().toISOString() };
    }

    this.listeners.forEach((listener) => {
      try {
        listener(notification);
      } catch (err) {
        console.error('Error executing notification listener:', err);
      }
    });
  }

  public subscribe(handler: SocketNotificationHandler): () => void {
    this.listeners.push(handler);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== handler);
    };
  }

  public disconnect(): void {
    if (this.socket) {
      this.socket.disconnect();
      this.socket.removeAllListeners();
      this.socket = null;
    }
    // Giữ nguyên danh sách listeners đã đăng ký (NotificationContext, IotEnvironmentMonitorCard...)
    // để đổi tài khoản (logout -> login) không bị mất kết nối realtime
    this.currentToken = '';
    this.isConnected = false;
  }
}

export const SocketService = new SocketServiceClass();
export default SocketService;
