import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from "@nestjs/websockets";
import { Logger } from "@nestjs/common";
import { Server, Socket } from "socket.io";
import { JwtService } from "@nestjs/jwt";
import { SseService } from "./sse.service";

const DEFAULT_PROD_WS_ORIGINS = [
  "https://abcpharmacy.store",
  "https://www.abcpharmacy.store",
];

function isAllowedWsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const isProd = process.env.NODE_ENV === "production";
  const configured = [
    ...(process.env.CORS_ALLOWED_ORIGINS || "").split(","),
    ...(process.env.CORS_ORIGINS || "").split(","),
  ]
    .map((o) => o.trim())
    .filter(Boolean);
  const allowed = new Set<string>(
    isProd
      ? [...DEFAULT_PROD_WS_ORIGINS, ...configured]
      : [
          ...DEFAULT_PROD_WS_ORIGINS,
          ...configured,
          "http://localhost:3000",
          "http://localhost:5173",
          "http://127.0.0.1:3000",
        ],
  );
  if (allowed.has(origin)) return true;
  if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    return true;
  }
  return false;
}

@WebSocketGateway({
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      return callback(null, isAllowedWsOrigin(origin));
    },
    credentials: true,
  },
})
export class AppWebsocketGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer() server: Server;
  private logger: Logger = new Logger("AppWebsocketGateway");

  constructor(
    private readonly jwtService: JwtService,
    private readonly sseService: SseService,
  ) {}

  afterInit(server: Server) {
    this.logger.log("🚀 WebSocket Gateway & SSE Bridge Initialized");

    // Tạo Proxy bao bọc server để tự động phát sang SSE mỗi khi có event
    if (server) {
      const originalEmit = server.emit.bind(server);
      const originalTo = server.to.bind(server);
      const originalIn = server.in.bind(server);

      // Broadcast toàn cục
      server.emit = (event: string, ...args: any[]) => {
        this.sseService.emit(event, args[0]);
        return originalEmit(event, ...args);
      };

      // Phát theo Room (admin, warehouse, branch-xxx, user-xxx)
      const wrapTarget = (room: string | string[], originalFn: any) => {
        const target = originalFn(room);
        const originalTargetEmit = target.emit.bind(target);

        target.emit = (event: string, ...args: any[]) => {
          const roomName = Array.isArray(room) ? room[0] : room;
          this.sseService.emitTo(roomName, event, args[0]);
          return originalTargetEmit(event, ...args);
        };
        return target;
      };

      server.to = (room: string | string[]) => wrapTarget(room, originalTo);
      server.in = (room: string | string[]) => wrapTarget(room, originalIn);
    }
  }

  handleConnection(client: Socket, ...args: any[]) {
    try {
      // Extract token from handshake auth or query (chỉ chấp nhận chuỗi hợp lệ)
      const rawToken =
        client.handshake.auth?.token || client.handshake.query?.token;
      const token = typeof rawToken === "string" ? rawToken.trim() : "";

      if (token) {
        // Verify JWT token
        const decoded = this.jwtService.verify(token);

        // Chặn token tạm 2FA bước 1 kết nối Socket.IO vào các phòng nội bộ (chống bypass 2FA)
        if (decoded?.is2faPending === true) {
          this.logger.warn(
            `⚠️  Rejecting 2FA-pending Socket.IO token, disconnecting: ${client.id}`,
          );
          client.disconnect(true);
          return;
        }

        const role =
          typeof decoded.role === "string" ? decoded.role.toLowerCase() : "";
        const { branchId, email, fullName } = decoded;
        const userId = decoded.sub || decoded._id;

        // Store user data in socket
        client.data.user = { userId, role, branchId, email, fullName };

        this.logger.log(`🔌 User connecting: ${email} with role: ${role}`);

        // Join rooms based on role
        if (role === "admin" || role === "head_branch" || role === "director") {
          client.join("admin");
          this.logger.log(
            `👤 Admin/Director connected: ${email} (${client.id}) → joined room 'admin'`,
          );
        }

        if (role === "warehouse" || role === "warehouse_manager" || role === "warehouse_staff") {
          client.join("warehouse");
          this.logger.log(
            `📦 Warehouse connected: ${email} (${client.id}) → joined room 'warehouse'`,
          );
        }

        if (role === "branch" && branchId) {
          client.join(`branch-${branchId}`);
          // Phòng riêng CHỈ dành cho Quản lý chi nhánh để nhận cuộc gọi báo động hỏa hoạn khẩn cấp (không lẫn Dược sĩ)
          client.join(`branch-manager-${branchId}`);
          this.logger.log(
            `🏪 Branch connected: ${email} from ${branchId} (${client.id}) → joined room 'branch-${branchId}', 'branch-manager-${branchId}'`,
          );
        }

        if (role === "pharmacist" && branchId) {
          client.join(`branch-${branchId}`);
          this.logger.log(
            `💊 Pharmacist connected: ${email} from ${branchId} (${client.id}) → joined room 'branch-${branchId}'`,
          );
        }

        // Dược sĩ phụ trách chuyên môn (PIC) tham gia phòng 'pic' để nhận thông báo duyệt thuốc đặc biệt / hủy
        if (role === "pharmacist" && (decoded.isBranchPIC || decoded.isPIC)) {
          client.join("pic");
          this.logger.log(
            `🛡️ PIC Pharmacist connected: ${email} (${client.id}) → joined room 'pic'`,
          );
        }

        // Join personal room for targeted messages
        if (userId) {
          client.join(`user-${userId}`);
        }

        // Log all rooms this client joined
        const rooms = Array.from(client.rooms);
        this.logger.log(
          `✅ Client ${email} joined ${rooms.length} rooms: ${rooms.join(", ")}`,
        );
      } else {
        this.logger.warn(`⚠️  Client connected without token -> disconnecting: ${client.id}`);
        client.disconnect(true);
        return;
      }
    } catch (error) {
      this.logger.error(`❌ Connection error: ${error.message}`);
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    const user = client.data.user;
    if (user) {
      this.logger.log(`👋 Client disconnected: ${user.email} (${client.id})`);
    } else {
      this.logger.log(`👋 Client disconnected: ${client.id}`);
    }
  }
}
