import { Injectable, Logger } from "@nestjs/common";
import { Subject, Observable } from "rxjs";
import { filter, map } from "rxjs/operators";

export interface SseEventMessage {
  event?: string;
  data: any;
  targetRoom?: string; // 'all' | 'admin' | 'warehouse' | 'branch-{id}' | 'user-{id}'
}

export interface ConnectedSseUser {
  userId: string;
  email: string;
  role: string;
  branchId?: string;
  rooms: Set<string>;
}

@Injectable()
export class SseService {
  private readonly logger = new Logger(SseService.name);
  private eventSubject = new Subject<SseEventMessage>();
  private activeClientsCount = 0;

  /**
   * Đăng ký một client kết nối SSE và trả về Observable stream tương ứng
   */
  registerClient(user: {
    userId: string;
    email: string;
    role: string;
    branchId?: string;
    isBranchPIC?: boolean;
  }): Observable<MessageEvent> {
    const role = String(user.role || "").toLowerCase();
    // Chỉ cấp room cho người dùng đã xác thực; khách ẩn danh không được tham gia room nội bộ hay 'all'
    const userRooms = new Set<string>();
    const staffRoles = new Set([
      "admin",
      "head_branch",
      "director",
      "warehouse",
      "warehouse_manager",
      "warehouse_staff",
      "branch",
      "pharmacist",
      "accountant",
      "marketing",
    ]);

    if (role && role !== "guest") {
      userRooms.add("all");
    }
    if (staffRoles.has(role)) {
      userRooms.add("staff");
    }
    if (role === "admin" || role === "head_branch" || role === "director") {
      userRooms.add("admin");
      userRooms.add("warehouse");
    }
    if (
      role === "warehouse" ||
      role === "warehouse_manager" ||
      role === "warehouse_staff"
    ) {
      userRooms.add("warehouse");
    }
    if (role === "pharmacist" && user.isBranchPIC) {
      userRooms.add("pic");
    }
    if ((role === "branch" || role === "pharmacist") && user.branchId) {
      userRooms.add(`branch-${user.branchId}`);
    }
    if (role === "branch" && user.branchId) {
      userRooms.add(`branch-manager-${user.branchId}`);
    }
    if (user.userId && user.userId !== "anonymous") {
      userRooms.add(`user-${user.userId}`);
    }

    this.activeClientsCount++;
    this.logger.log(
      `🔌 [SSE] Client connected: ${user.email} (${user.role}) → Rooms: ${Array.from(userRooms).join(", ")} (Total active: ${this.activeClientsCount})`,
    );

    return this.eventSubject.asObservable().pipe(
      filter((msg: SseEventMessage) => {
        // Bắt buộc kiểm tra quyền room (kể cả 'all') để khách ẩn danh không nhận broadcast nội bộ
        const room = msg.targetRoom || "all";
        return userRooms.has(room);
      }),
      map((msg: SseEventMessage) => {
        return {
          type: msg.event || "message",
          data: msg.data,
        } as unknown as MessageEvent;
      }),
    );
  }

  clientDisconnected(email: string) {
    this.activeClientsCount = Math.max(0, this.activeClientsCount - 1);
    this.logger.log(
      `👋 [SSE] Client disconnected: ${email} (Remaining active: ${this.activeClientsCount})`,
    );
  }

  /**
   * Phát sự kiện tới toàn bộ client
   */
  emit(event: string, data: any) {
    this.eventSubject.next({
      event,
      data,
      targetRoom: "all",
    });
  }

  /**
   * Phát sự kiện tới một Room cụ thể (admin, warehouse, branch-xxx, user-xxx)
   */
  emitTo(targetRoom: string, event: string, data: any) {
    this.eventSubject.next({
      event,
      data,
      targetRoom,
    });
  }
}
