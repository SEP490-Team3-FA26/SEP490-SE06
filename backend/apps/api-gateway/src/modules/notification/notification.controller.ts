import { Controller, Get, Post, Body, Patch, Delete, Query, Param, Req, UseGuards, Logger, ForbiddenException, NotFoundException, BadRequestException, HttpException, HttpStatus, Optional, Inject, forwardRef } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { NotificationService } from './notification.service';
import { PushNotificationService } from './push-notification.service';
import { IotDeviceService } from './iot-device.service';
import { AppWebsocketGateway } from '../websocket/websocket.gateway';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { assertValidObjectId } from '../../utils/security/object-id.validator';
import {
  RegisterDeviceTokenDto,
  UnregisterDeviceTokenDto,
  TestPushDto,
  TestIotAlertDto,
} from './dto/notification.dto';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('api/notifications')
@UseGuards(JwtAuthGuard)
export class NotificationController {
  private readonly logger = new Logger(NotificationController.name);
  // Rate-limit test báo cháy/quá nhiệt IoT: tối đa 3 lần / 5 phút mỗi cơ sở (chống spam cảnh báo khẩn cấp)
  private readonly testAlertRateMap = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly notificationService: NotificationService,
    private readonly pushService: PushNotificationService,
    @Optional() private readonly iotDeviceService?: IotDeviceService,
    @Optional() @Inject(forwardRef(() => AppWebsocketGateway)) private readonly wsGateway?: AppWebsocketGateway,
  ) {}

  @Get('me')
  @ApiOperation({ summary: 'Lấy notifications cho user hiện tại' })
  async getMyNotifications(
    @Query('unreadOnly') unreadOnly: string,
    @Query('limit') limit: string,
    @Query('offset') offset: string,
    @Req() req: any,
  ) {
    const user = req.user;
    const userId = user.sub || user._id;
    const notifications = await this.notificationService.findForUser(
      userId,
      user.role,
      user.branchId,
      {
        unreadOnly: unreadOnly === 'true',
        limit: limit ? parseInt(limit, 10) : 50,
        offset: offset ? parseInt(offset, 10) : 0,
        isBranchPIC: Boolean(user.isBranchPIC),
      },
    );

    // Transform: add `read` boolean field per user
    const result = notifications.map((n: any) => ({
      ...n,
      read: (n.readBy || []).includes(userId),
    }));

    return { success: true, data: result };
  }

  @Get('new')
  @ApiOperation({ summary: 'Polling: lấy notifications mới sau timestamp' })
  async getNewNotifications(@Query('after') after: string, @Req() req: any) {
    const user = req.user;
    const userId = user.sub || user._id;
    const afterDate = new Date(after || 0);

    const notifications = await this.notificationService.findNewSince(
      userId,
      user.role,
      user.branchId,
      afterDate,
      Boolean(user.isBranchPIC),
    );

    const result = notifications.map((n: any) => ({
      ...n,
      read: (n.readBy || []).includes(userId),
    }));

    return { success: true, data: result };
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Đếm notifications chưa đọc' })
  async getUnreadCount(@Req() req: any) {
    const user = req.user;
    const count = await this.notificationService.getUnreadCount(
      user.sub || user._id,
      user.role,
      user.branchId,
      Boolean(user.isBranchPIC),
    );
    return { success: true, data: count };
  }

  @Patch('mark-all-read')
  @ApiOperation({ summary: 'Đánh dấu tất cả đã đọc' })
  async markAllAsRead(@Req() req: any) {
    const user = req.user;
    await this.notificationService.markAllAsRead(
      user.sub || user._id,
      user.role,
      user.branchId,
      Boolean(user.isBranchPIC),
    );
    return { success: true, message: 'All notifications marked as read' };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Đánh dấu notification đã đọc (cô lập theo phòng người dùng chống IDOR)' })
  async markAsRead(@Param('id') id: string, @Req() req: any) {
    assertValidObjectId(id, 'Mã thông báo');
    const user = req.user;
    const notification = await this.notificationService.markAsRead(
      id,
      user.sub || user._id,
      user.role,
      user.branchId,
      Boolean(user.isBranchPIC),
    );
    if (!notification) {
      throw new ForbiddenException('Không tìm thấy hoặc bạn không có quyền truy cập thông báo này');
    }
    return { success: true, data: notification };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Xoá notification' })
  async deleteNotification(@Param('id') id: string, @Req() req: any) {
    assertValidObjectId(id, 'Mã thông báo');
    const user = req.user || {};
    const deleted = await this.notificationService.deleteForUser(
      id,
      user.role,
      user.branchId,
      Boolean(user.isBranchPIC),
    );
    if (!deleted) {
      throw new ForbiddenException('Không tìm thấy hoặc bạn không có quyền xóa thông báo này');
    }
    return { success: true, message: 'Notification deleted' };
  }

  @Post('devices/register')
  @ApiOperation({ summary: 'Đăng ký push token của thiết bị di động' })
  async registerDevice(@Body() body: RegisterDeviceTokenDto, @Req() req: any) {
    const pushToken = typeof body?.pushToken === 'string' ? body.pushToken.trim() : '';
    if (!pushToken || pushToken.length < 10 || pushToken.length > 512) {
      throw new BadRequestException('pushToken không hợp lệ');
    }
    const platform = ['android', 'ios', 'web'].includes(String(body?.platform))
      ? String(body.platform)
      : 'android';
    const deviceModel = typeof body?.deviceModel === 'string' ? body.deviceModel.slice(0, 100) : 'Unknown';

    const user = req.user;
    const userId = user.sub || user._id;
    const device = await this.pushService.registerToken({
      userId,
      role: user.role,
      branchId: user.branchId,
      pushToken,
      platform,
      deviceModel,
    });
    return { success: true, data: device };
  }

  @Post('devices/unregister')
  @ApiOperation({ summary: 'Hủy đăng ký push token khi đăng xuất (chỉ hủy token thuộc tài khoản hiện tại)' })
  async unregisterDevice(@Body() body: UnregisterDeviceTokenDto, @Req() req: any) {
    const user = req.user || {};
    const userId = user.sub || user._id;
    const ok = await this.pushService.unregisterToken(body.pushToken, userId, user.role);
    if (!ok) {
      throw new ForbiddenException('Không tìm thấy hoặc bạn không có quyền hủy đăng ký thiết bị này');
    }
    return { success: true, message: 'Device unregistered' };
  }

  @Post('test-push')
  @UseGuards(RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Gửi test thông báo đẩy đến điện thoại theo role' })
  async testPush(@Body() body: TestPushDto) {
    const role = body.role || 'warehouse';
    const title = body.title || 'TEST CÒI BÁO ĐỘNG KHO TỔNG';
    const message = body.body || 'Kiểm tra thông báo đẩy đến điện thoại thủ kho';

    const result = await this.pushService.sendToRole(role, {
      title,
      body: message,
      channelId: 'iot_temperature_critical',
      sound: 'default',
      data: {
        type: 'IOT_TEMPERATURE_ALERT',
        deviceId: 'TEST_DEVICE',
        temp: '41.5',
      },
    });

    return {
      success: true,
      message: `Đã gửi test push tới role ${role}`,
      result,
    };
  }

  @Post('test-iot-alert')
  @UseGuards(RolesGuard)
  @Roles('warehouse', 'warehouse_manager', 'branch', 'admin')
  @ApiOperation({ summary: 'Bắn test cảnh báo IoT (GSP hoặc Hỏa hoạn 50°C) tới đúng Quản lý cơ sở sở hữu trạm' })
  async testIotAlert(@Body() body: TestIotAlertDto, @Req() req: any) {
    const user = req.user;
    const role = String(user?.role || '').toLowerCase();
    if (!['warehouse', 'warehouse_manager', 'branch', 'admin'].includes(role)) {
      throw new ForbiddenException('Chỉ thủ kho, quản lý cơ sở hoặc admin mới có quyền test cảnh báo IoT');
    }
    const userBranchId = String(user?.branchId || '').trim();
    if (role === 'branch' && !userBranchId) {
      throw new ForbiddenException('Tài khoản quản lý cơ sở thiếu thông tin chi nhánh (branchId)');
    }

    const type = body.type === 'FIRE_EMERGENCY' ? 'FIRE_EMERGENCY' : 'GSP_WARNING';
    const requestedDeviceId = String(body?.deviceId || '').trim();
    const station =
      requestedDeviceId && this.iotDeviceService
        ? await this.iotDeviceService.getStationContext(requestedDeviceId)
        : null;

    if (requestedDeviceId && this.iotDeviceService && !station) {
      // Trả đồng nhất 403 cho role không phải admin để chặn dò quét deviceId (Enumeration Oracle)
      if (role !== 'admin') {
        throw new ForbiddenException('Bạn không có quyền thử nghiệm cảnh báo cho trạm cảm biến này');
      }
      throw new NotFoundException(`Không tìm thấy trạm cảm biến IoT ${requestedDeviceId} trên hệ thống`);
    }

    // Cô lập quyền test theo đúng cơ sở (chống IDOR bắn báo cháy sang chi nhánh khác)
    const targetType: 'WAREHOUSE' | 'BRANCH' = station
      ? station.targetType
      : role === 'branch'
        ? 'BRANCH'
        : 'WAREHOUSE';
    const targetId = station
      ? station.targetId
      : role === 'branch'
        ? userBranchId
        : 'CENTRAL_WH';

    if (role === 'branch' && (targetType !== 'BRANCH' || targetId !== userBranchId)) {
      throw new ForbiddenException('Bạn chỉ có thể thử nghiệm cảnh báo cho trạm thuộc chi nhánh mình');
    }
    if ((role === 'warehouse' || role === 'warehouse_manager') && targetType !== 'WAREHOUSE') {
      throw new ForbiddenException('Quản lý Kho Tổng chỉ có thể thử nghiệm cảnh báo cho trạm Kho Tổng');
    }

    // Rate-limit theo cơ sở (3 lần / 5 phút) chống spam báo cháy khẩn cấp
    const rlKey = `${targetType}:${targetId}`;
    const nowMs = Date.now();
    if (this.testAlertRateMap.size > 200) {
      for (const [k, v] of this.testAlertRateMap.entries()) {
        if (nowMs >= v.resetAt) this.testAlertRateMap.delete(k);
      }
    }
    const rlEntry = this.testAlertRateMap.get(rlKey);
    if (rlEntry && nowMs < rlEntry.resetAt) {
      if (rlEntry.count >= 3) {
        throw new HttpException(
          'Bạn đã gửi quá 3 lần thử nghiệm cảnh báo IoT trong 5 phút. Vui lòng thử lại sau.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      rlEntry.count += 1;
    } else {
      this.testAlertRateMap.set(rlKey, { count: 1, resetAt: nowMs + 5 * 60 * 1000 });
    }

    const deviceId = station?.deviceId || requestedDeviceId || 'ESP32S3_DEMO';
    const stationName = station?.name || `Trạm Quan Trắc GSP (${deviceId})`;
    const facilityName =
      station?.facilityName || (targetType === 'BRANCH' ? `Chi nhánh ${targetId}` : 'Kho Tổng Trung Tâm');
    const fireThreshold = station?.fireThreshold ?? 50.0;

    let title: string;
    let messageBody: string;
    let channelId: string;
    let sound: string;
    let severity: 'WARNING' | 'EMERGENCY';
    let dataPayload: Record<string, string>;

    if (type === 'FIRE_EMERGENCY') {
      title = `BÁO ĐỘNG HỎA HOẠN • ${facilityName.toUpperCase()} (TEST)`;
      messageBody = `THỬ NGHIỆM: Kích hoạt chuông báo động hỏa hoạn tại ${facilityName} (${stationName})!`;
      channelId = 'fire_emergency_ring_v8';
      sound = 'content://settings/system/ringtone';
      severity = 'EMERGENCY';
      dataPayload = {
        type: 'FIRE_EMERGENCY',
        deviceId,
        stationName,
        facilityName,
        targetType,
        targetId,
        temp: String((fireThreshold + 2).toFixed(1)),
        threshold: String(fireThreshold),
        isTest: 'true',
        alertId: `test_${Date.now()}`,
        timestamp: String(Date.now()),
      };
    } else {
      title = `CẢNH BÁO QUÁ NHIỆT GSP • ${facilityName} (TEST)`;
      messageBody = `THỬ NGHIỆM: Nhiệt độ tại ${facilityName} (${stationName}) vượt ngưỡng an toàn GSP!`;
      channelId = 'iot_temperature_critical';
      sound = 'default';
      severity = 'WARNING';
      dataPayload = {
        type: 'IOT_TEMPERATURE_ALERT',
        deviceId,
        stationName,
        facilityName,
        targetType,
        targetId,
        temp: '36.5',
        threshold: String(station?.tempMax ?? 30.0),
        isTest: 'true',
      };
    }

    // Phát Socket.IO fire:emergency TRƯỚC khi chờ Google FCM để cuộc gọi khẩn cấp bung tức thời (<100ms)
    if (type === 'FIRE_EMERGENCY' && this.wsGateway?.server) {
      const managerRoom = targetType === 'BRANCH' ? `branch-manager-${targetId}` : 'warehouse';
      this.wsGateway.server.to(managerRoom).emit('fire:emergency', {
        ...dataPayload,
        title,
        body: messageBody,
      });
    }

    const result = await this.pushService.sendToFacilityManager(targetType, targetId, {
      title,
      body: messageBody,
      channelId,
      sound,
      severity,
      data: dataPayload,
    });

    return {
      success: true,
      message: `Đã gửi thử nghiệm ${type} tới quản lý ${facilityName}`,
      type,
      deviceId,
      facilityName,
      result,
    };
  }
}

