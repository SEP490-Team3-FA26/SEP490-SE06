import { Controller, Logger, Optional, Inject } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { AppWebsocketGateway } from './websocket.gateway';
import { NotificationService } from '../notification/notification.service';
import { bumpWarehouseMapCacheVersion } from '../../utils/cache/warehouse-map-cache.helper';

@Controller()
export class WebsocketController {
  private readonly logger = new Logger(WebsocketController.name);

  constructor(
    private readonly websocketGateway: AppWebsocketGateway,
    @Optional() private readonly notificationService?: NotificationService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
  ) {}

  /**
   * Xóa bộ nhớ đệm danh sách/chi tiết phiếu xuất kho sau khi microservice xử lý xong sự kiện Kafka,
   * triệt tiêu tình trạng stale cache 5 phút khi client gọi GET ngay sau HTTP 202 Accepted.
   */
  private async invalidateDispatchCaches(dispatchOrderId?: string, bumpMap = false): Promise<void> {
    if (!this.cacheManager) return;
    try {
      const tasks: Array<Promise<any>> = [
        this.cacheManager.del('dispatch:orders:list:ALL').catch(() => undefined),
      ];
      if (dispatchOrderId) {
        tasks.push(
          this.cacheManager.del(`dispatch:orders:detail:${dispatchOrderId}`).catch(() => undefined),
        );
      }
      if (bumpMap) {
        tasks.push(bumpWarehouseMapCacheVersion(this.cacheManager));
      }
      await Promise.all(tasks);
    } catch {
      // Bỏ qua lỗi cache để không làm gián đoạn luồng realtime
    }
  }

  @EventPattern('notification.expiry_scan_alert')
  async handleExpiryScanAlert(@Payload() data: any) {
    const expiredCount = Number(data?.expiredCount || 0);
    const redLockedCount = Number(data?.redLockedCount || 0);
    const yellowAlertCount = Number(data?.yellowAlertCount || 0);
    const scannedAt = data?.scannedAt || new Date().toISOString();
    const globalMessage = `Quét hạn dùng tự động: khóa ${expiredCount} lô hết hạn (EXPIRED), khóa ${redLockedCount} lô cận hạn đỏ <3 tháng (QUARANTINED), ${yellowAlertCount} lô cảnh báo vàng <6 tháng.`;
    this.logger.warn(`⏰ [ExpiryScan] ${globalMessage}`);

    const branchIdRegex = /^[A-Za-z0-9_-]{1,64}$/;
    const server = this.websocketGateway?.server;

    // 1. Gửi tổng hợp toàn chuỗi CHỈ tới admin và warehouse (kho tổng)
    const globalPayload = {
      type: 'EXPIRY_SCAN_ALERT',
      message: globalMessage,
      expiredCount,
      redLockedCount,
      yellowAlertCount,
      sampleExpiredBatches: Array.isArray(data?.sampleExpiredBatches)
        ? data.sampleExpiredBatches.slice(0, 50)
        : [],
      sampleRedBatches: Array.isArray(data?.sampleRedBatches)
        ? data.sampleRedBatches.slice(0, 50)
        : [],
      sampleYellowBatches: Array.isArray(data?.sampleYellowBatches)
        ? data.sampleYellowBatches.slice(0, 50)
        : [],
      scannedAt,
    };
    if (typeof server?.to === 'function') {
      server.to('admin').emit('expiry_scan_alert', globalPayload);
      server.to('warehouse').emit('expiry_scan_alert', globalPayload);
    }
    if (this.notificationService) {
      await this.notificationService
        .create({
          type: 'EXPIRY_SCAN_ALERT',
          targetRooms: ['admin', 'warehouse'],
          message: globalMessage,
        })
        .catch((err) => this.logger.warn(`Không lưu được thông báo expiry_scan_alert: ${err?.message}`));
    }

    // 2. Gửi thông báo ĐÃ CÔ LẬP theo từng chi nhánh (tuyệt đối KHÔNG rò rỉ batchNo của CENTRAL_WH hay chi nhánh khác)
    const byBranch: Record<string, any> =
      data?.byBranch && typeof data.byBranch === 'object' ? data.byBranch : {};
    const validBranchIds = Array.isArray(data?.affectedBranchIds)
      ? data.affectedBranchIds.filter(
          (bId: any) =>
            typeof bId === 'string' &&
            bId !== 'CENTRAL_WH' &&
            branchIdRegex.test(bId),
        )
      : [];

    for (const bId of validBranchIds) {
      const bucket = byBranch[bId];
      if (!bucket) continue;
      const bExp = Number(bucket.expiredCount || 0);
      const bRed = Number(bucket.redLockedCount || 0);
      const bYel = Number(bucket.yellowAlertCount || 0);
      const branchMessage = `Cảnh báo hạn dùng tại chi nhánh ${bId}: phát hiện lô hết hạn/cận hạn (mẫu: EXPIRED=${bExp}, Đỏ<3T=${bRed}, Vàng<6T=${bYel}).`;
      const branchPayload = {
        type: 'EXPIRY_SCAN_ALERT',
        branchId: bId,
        message: branchMessage,
        expiredCount: bExp,
        redLockedCount: bRed,
        yellowAlertCount: bYel,
        sampleExpiredBatches: Array.isArray(bucket.sampleExpiredBatches)
          ? bucket.sampleExpiredBatches.slice(0, 50)
          : [],
        sampleRedBatches: Array.isArray(bucket.sampleRedBatches)
          ? bucket.sampleRedBatches.slice(0, 50)
          : [],
        sampleYellowBatches: Array.isArray(bucket.sampleYellowBatches)
          ? bucket.sampleYellowBatches.slice(0, 50)
          : [],
        scannedAt,
      };
      if (typeof server?.to === 'function') {
        server.to(`branch-${bId}`).emit('expiry_scan_alert', branchPayload);
      }
      if (this.notificationService) {
        await this.notificationService
          .create({
            type: 'EXPIRY_SCAN_ALERT',
            targetRooms: [`branch-${bId}`],
            message: branchMessage,
          })
          .catch((err) =>
            this.logger.warn(`Không lưu được thông báo expiry_scan_alert cho ${bId}: ${err?.message}`),
          );
      }
    }

    if (this.cacheManager && (expiredCount > 0 || redLockedCount > 0)) {
      const keys = [
        'medicines:expiration_report:all',
        'medicines:expiration_report:CENTRAL_WH',
        'medicines:stats:all',
        'medicines:stats:CENTRAL_WH',
        ...validBranchIds.flatMap((bId: string) => [
          `medicines:expiration_report:${bId}`,
          `medicines:stats:${bId}`,
        ]),
      ];
      await Promise.all(keys.map((k) => this.cacheManager.del(k).catch(() => undefined)));
    }
  }

  @EventPattern('broadcast.inventory_updated')
  async handleInventoryUpdated(@Payload() data: any) {
    this.logger.log('📦 Forwarding broadcast.inventory_updated to authorized internal Socket.IO rooms');
    const server = this.websocketGateway?.server;
    const branchIdRegex = /^[A-Za-z0-9_-]{1,64}$/;
    // Hợp nhất mọi định dạng branch field từ các service (expiry-cron, dispatch, purchase, sales)
    const rawBranchCandidates: unknown[] = [
      ...(Array.isArray(data?.affectedBranchIds) ? data.affectedBranchIds : []),
      data?.branchId,
      data?.fromBranchId,
      data?.toBranchId,
    ];
    const affectedBranches = Array.from(
      new Set(
        rawBranchCandidates.filter(
          (b): b is string => typeof b === 'string' && branchIdRegex.test(b),
        ),
      ),
    );

    // Không phát dữ liệu kho nội bộ tới socket khách hàng (chỉ admin, warehouse, và chi nhánh liên quan / staff nội bộ)
    if (typeof server?.to === 'function') {
      server.to('admin').emit('inventory_updated', data);
      server.to('warehouse').emit('inventory_updated', data);
      if (affectedBranches.length > 0) {
        for (const bId of affectedBranches) {
          if (bId !== 'CENTRAL_WH') {
            server.to(`branch-${bId}`).emit('inventory_updated', data);
          }
        }
      } else {
        // Giữ tương thích cho các emitter nội bộ cũ chưa gắn branchId mà không lộ ra socket khách hàng
        server.to('staff').emit('inventory_updated', data);
      }
    }

    // Tự động xóa bộ nhớ đệm (Cache Eviction) của API Gateway để dữ liệu Sơ đồ kho & Tồn kho luôn mới nhất
    if (this.cacheManager) {
      try {
        const cacheKeys = [
          'medicines:warehouse-map',
          'medicines:dropdown:all',
          'medicines:dropdown:CENTRAL_WH',
          'medicines:stats:all',
          'medicines:stats:CENTRAL_WH',
          'medicines:expiration_report:all',
          'medicines:expiration_report:CENTRAL_WH',
          'medicines:filters:all',
          'medicines:reserve-batches:CENTRAL_WH',
          'medicines:reserve-batches:all',
          ...affectedBranches.flatMap((bId) => [
            `medicines:stats:${bId}`,
            `medicines:expiration_report:${bId}`,
            `medicines:dropdown:${bId}`,
          ]),
        ];
        await Promise.all(cacheKeys.map((k) => this.cacheManager.del(k).catch(() => undefined)));
        this.logger.log('🧹 Đã tự động dọn sạch cache API Gateway khi có biến động kho thực tế');
      } catch (e) {}
    }
  }

  @EventPattern('broadcast.dashboard_updated')
  handleDashboardUpdated(@Payload() data: any) {
    this.logger.log('📊 Forwarding broadcast.dashboard_updated to admin/warehouse rooms');
    const server = this.websocketGateway?.server;
    if (typeof server?.to === 'function') {
      server.to('admin').emit('dashboard_updated', data);
      server.to('warehouse').emit('dashboard_updated', data);
    }
  }

  @EventPattern('notification.new_pr')
  handleNewPRNotification(@Payload() data: any) {
    this.logger.log(`🔔 New PR notification: ${data.prCode} from ${data.branchName}`);
    // Emit to warehouse room only (NOT admin)
    this.websocketGateway.server.to('warehouse').emit('new_pr_notification', {
      type: 'NEW_PR',
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.pr_approved')
  handlePRApprovedNotification(@Payload() data: any) {
    this.logger.log(`✅ PR approved notification: ${data.prCode}`);
    // Emit to specific branch
    if (data.branchId) {
      this.websocketGateway.server.to(`branch-${data.branchId}`).emit('pr_approved_notification', {
        type: 'PR_APPROVED',
        ...data,
        timestamp: new Date().toISOString(),
      });
    }
  }

  @EventPattern('notification.pr_rejected')
  handlePRRejectedNotification(@Payload() data: any) {
    this.logger.log(`❌ PR rejected notification: ${data.prCode}`);
    // Emit to specific branch
    if (data.branchId) {
      this.websocketGateway.server.to(`branch-${data.branchId}`).emit('pr_rejected_notification', {
        type: 'PR_REJECTED',
        ...data,
        timestamp: new Date().toISOString(),
      });
    }
  }

  @EventPattern('notification.new_po')
  handleNewPONotification(@Payload() data: any) {
    this.logger.log(`📦 New PO notification: ${data.supplierId || 'Unknown supplier'}`);
    // Emit to admin room ONLY (NOT warehouse)
    this.websocketGateway.server.to('admin').emit('new_po_notification', {
      type: 'NEW_PO',
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.grn_completed')
  handleGRNCompletedNotification(@Payload() data: any) {
    this.logger.log(`📥 GRN completed notification: ${data.grnId}`);
    // Emit to admin and warehouse
    this.websocketGateway.server.to('admin').emit('grn_completed_notification', {
      type: 'GRN_COMPLETED',
      ...data,
      timestamp: new Date().toISOString(),
    });
    this.websocketGateway.server.to('warehouse').emit('grn_completed_notification', {
      type: 'GRN_COMPLETED',
      ...data,
      timestamp: new Date().toISOString(),
    });
    
    // Also notify branch if specified
    if (data.branchId) {
      this.websocketGateway.server.to(`branch-${data.branchId}`).emit('grn_completed_notification', {
        type: 'GRN_COMPLETED',
        ...data,
        timestamp: new Date().toISOString(),
      });
    }
  }

  // =========================================================================
  // SỰ KIỆN REALTIME LUỒNG XUẤT KHO TỔNG (In-App Socket.IO & SSE Only)
  // =========================================================================

  @EventPattern('notification.dispatch_created')
  async handleDispatchCreated(@Payload() data: any) {
    await this.invalidateDispatchCaches(data?.dispatchOrderId);
    const needsPic = Boolean(data?.hasControlledDrugs);
    const targetRooms = needsPic ? ['pic'] : ['admin'];
    const msg = needsPic
      ? `Phiếu xuất kiểm soát đặc biệt ${data?.dispatchCode} đang chờ Dược sĩ PIC duyệt.`
      : `Phiếu xuất kho ${data?.dispatchCode} (${data?.toBranchName || 'Xuất hủy'}) đang chờ Giám đốc duyệt.`;

    try {
      await this.notificationService?.create({
        type: 'DISPATCH_CREATED',
        targetRooms,
        message: msg,
        dispatchOrderId: data?.dispatchOrderId,
        dispatchCode: data?.dispatchCode,
        branchId: data?.toBranchId,
        branchName: data?.toBranchName,
        itemsCount: data?.itemsCount,
        createdBy: data?.createdByName || data?.createdBy,
      });
    } catch (e: any) {
      this.logger.warn(`Không lưu được thông báo DISPATCH_CREATED: ${e?.message}`);
    }

    for (const room of targetRooms) {
      this.websocketGateway.server.to(room).emit('dispatch_order_created', {
        type: 'DISPATCH_CREATED',
        message: msg,
        ...data,
        timestamp: new Date().toISOString(),
      });
    }
    this.websocketGateway.server.to('warehouse').emit('dispatch_order_updated', {
      action: 'CREATED',
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.dispatch_approved')
  async handleDispatchApproved(@Payload() data: any) {
    await this.invalidateDispatchCaches(data?.dispatchOrderId);
    const msg = `Phiếu xuất ${data?.dispatchCode} đã được ${data?.approvedByName || 'Quản lý'} phê duyệt. Thủ kho có thể vào kệ nhặt hàng.`;
    try {
      await this.notificationService?.create({
        type: 'DISPATCH_APPROVED',
        targetRooms: ['warehouse'],
        message: msg,
        dispatchOrderId: data?.dispatchOrderId,
        dispatchCode: data?.dispatchCode,
        approvedBy: data?.approvedByName,
      });
    } catch {}

    this.websocketGateway.server.to('warehouse').emit('dispatch_order_approved', {
      type: 'DISPATCH_APPROVED',
      message: msg,
      ...data,
      timestamp: new Date().toISOString(),
    });
    this.websocketGateway.server.to('warehouse').emit('dispatch_order_updated', {
      action: 'APPROVED',
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.dispatch_rejected')
  async handleDispatchRejected(@Payload() data: any) {
    await this.invalidateDispatchCaches(data?.dispatchOrderId);
    const msg = `Phiếu xuất ${data?.dispatchCode} đã bị từ chối: ${data?.reason || 'Không đạt yêu cầu'}`;
    try {
      await this.notificationService?.create({
        type: 'DISPATCH_REJECTED',
        targetRooms: ['warehouse'],
        message: msg,
        dispatchOrderId: data?.dispatchOrderId,
        dispatchCode: data?.dispatchCode,
        rejectionReason: data?.reason,
      });
    } catch {}

    this.websocketGateway.server.to('warehouse').emit('dispatch_order_updated', {
      type: 'DISPATCH_REJECTED',
      action: 'REJECTED',
      message: msg,
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.dispatch_updated')
  async handleDispatchUpdated(@Payload() data: any) {
    await this.invalidateDispatchCaches(data?.dispatchOrderId, true);
    this.websocketGateway.server.to('warehouse').emit('dispatch_order_updated', {
      ...data,
      timestamp: new Date().toISOString(),
    });
    this.websocketGateway.server.to('admin').emit('dispatch_order_updated', {
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.dispatch_dispatched')
  async handleDispatchCompleted(@Payload() data: any) {
    await this.invalidateDispatchCaches(data?.dispatchOrderId, true);
    const whMsg = `Phiếu xuất ${data?.dispatchCode} đã xác nhận xuất kho thật thành công.`;
    try {
      await this.notificationService?.create({
        type: 'DISPATCH_COMPLETED',
        targetRooms: ['warehouse', 'admin'],
        message: whMsg,
        dispatchOrderId: data?.dispatchOrderId,
        dispatchCode: data?.dispatchCode,
        transferId: data?.stockTransferId,
        transferCode: data?.stockTransferCode,
      });
    } catch {}

    this.websocketGateway.server.to('warehouse').emit('dispatch_order_dispatched', {
      type: 'DISPATCH_COMPLETED',
      message: whMsg,
      ...data,
      timestamp: new Date().toISOString(),
    });

    if (data?.toBranchId && data?.stockTransferCode) {
      const brMsg = `Kho Tổng đã xuất chuyển hàng mã ${data.stockTransferCode}. Khi xe đến hãy quét QR tiếp nhận.`;
      try {
        await this.notificationService?.create({
          type: 'TRANSFER_SHIPPED',
          targetRooms: [`branch-${data.toBranchId}`],
          message: brMsg,
          branchId: data.toBranchId,
          branchName: data.toBranchName,
          transferId: data.stockTransferId,
          transferCode: data.stockTransferCode,
        });
      } catch {}

      this.websocketGateway.server.to(`branch-${data.toBranchId}`).emit('transfer_shipped', {
        type: 'TRANSFER_SHIPPED',
        message: brMsg,
        ...data,
        timestamp: new Date().toISOString(),
      });
    }
  }

  @EventPattern('notification.dispatch_stale')
  async handleDispatchStale(@Payload() data: any) {
    const codes = Array.isArray(data?.dispatchCodes) ? data.dispatchCodes.join(', ') : '';
    const msg = `Cảnh báo phiếu treo > 4 giờ (hàng đang nằm trong giỏ): ${codes}`;
    try {
      await this.notificationService?.create({
        type: 'DISPATCH_STALE',
        targetRooms: ['warehouse'],
        message: msg,
      });
    } catch {}

    this.websocketGateway.server.to('warehouse').emit('dispatch_order_stale_alert', {
      type: 'DISPATCH_STALE',
      message: msg,
      ...data,
      timestamp: new Date().toISOString(),
    });
  }

  @EventPattern('notification.dispatch_error')
  handleDispatchError(@Payload() data: any) {
    if (data?.userId) {
      this.websocketGateway.server.to(`user-${data.userId}`).emit('dispatch_action_rejected', {
        type: 'DISPATCH_ACTION_REJECTED',
        ...data,
        timestamp: new Date().toISOString(),
      });
    }
  }
}
