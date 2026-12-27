import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Query,
  Param,
  Inject,
  OnModuleInit,
  Req,
  UseGuards,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { sendKafkaMessage, subscribeToKafkaTopics } from '../common/kafka.helper';
import {
  EnrollRequestDto,
  ProvisionIotDeviceDto,
  TriggerOtaDto,
  UpdateIotDeviceDto,
} from '../dto/sensor-telemetry.dto';
import { IotDeviceService } from '../notification/iot-device.service';
import { RedisService } from '../redis/redis.service';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from '../decorators/roles.decorator';

const ENROLL_RATE_LIMIT_MAX = 30; // Tối đa 30 request / 60s mỗi IP+endpoint (hỗ trợ poll 5s/lần)
const ENROLL_RATE_LIMIT_WINDOW_SEC = 60;
const MAX_LOCAL_RATE_ENTRIES = 1000;

@ApiTags('IoT Telemetry Sensor')
@Controller(['api/sensor', 'api/sensors'])
export class SensorController implements OnModuleInit {
  private readonly localRateLimiter = new Map<string, { count: number; resetAt: number }>();

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    private readonly iotDeviceService: IotDeviceService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(this.inventoryClient, [
      'inventory.sensor.get_latest',
      'inventory.sensor.get_history',
    ]);
  }

  private async enforceEnrollRateLimit(req: any, bucket: string): Promise<void> {
    const ip =
      String(req?.ip || req?.headers?.['x-forwarded-for'] || 'unknown')
        .split(',')[0]
        .trim() || 'unknown';
    const key = `iot:rl:${bucket}:${ip}`;

    const redisClient = this.redisService?.getClient?.();
    if (redisClient && redisClient.status === 'ready') {
      try {
        const count = await redisClient.incr(key);
        if (count === 1) {
          await redisClient.expire(key, ENROLL_RATE_LIMIT_WINDOW_SEC);
        }
        if (count > ENROLL_RATE_LIMIT_MAX) {
          throw new HttpException(
            'Quá nhiều yêu cầu đăng ký thiết bị, vui lòng thử lại sau ít phút',
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
        return;
      } catch (err) {
        if (err instanceof HttpException) throw err;
      }
    }

    const now = Date.now();
    if (this.localRateLimiter.size >= MAX_LOCAL_RATE_ENTRIES) {
      for (const [k, entry] of this.localRateLimiter.entries()) {
        if (now >= entry.resetAt) this.localRateLimiter.delete(k);
      }
      while (this.localRateLimiter.size >= MAX_LOCAL_RATE_ENTRIES) {
        const oldest = this.localRateLimiter.keys().next().value;
        if (!oldest) break;
        this.localRateLimiter.delete(oldest);
      }
    }

    const entry = this.localRateLimiter.get(key);
    if (!entry || now >= entry.resetAt) {
      this.localRateLimiter.set(key, {
        count: 1,
        resetAt: now + ENROLL_RATE_LIMIT_WINDOW_SEC * 1000,
      });
      return;
    }

    entry.count += 1;
    if (entry.count > ENROLL_RATE_LIMIT_MAX) {
      throw new HttpException(
        'Quá nhiều yêu cầu đăng ký thiết bị, vui lòng thử lại sau ít phút',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  // =========================================================================
  // API ĐĂNG KÝ CHỨNG CHỈ X.509 CÔNG KHAI CHO ESP32-S3 (CHỈ MỞ TRONG CỬA SỔ 15 PHÚT)
  // =========================================================================
  @Post('enroll/request')
  @ApiOperation({ summary: '[ESP32-S3] Gửi PKCS#10 CSR PEM để xin cấp chứng chỉ X.509 mTLS' })
  async requestEnroll(@Body() dto: EnrollRequestDto, @Req() req: any) {
    await this.enforceEnrollRateLimit(req, 'enroll_req');
    return await this.iotDeviceService.submitEnrollCsr(dto.deviceId, dto.csrPem, dto.fwVersion);
  }

  @Get('enroll/status')
  @ApiOperation({ summary: '[ESP32-S3] Kiểm tra trạng thái duyệt CSR và nhận chứng chỉ X.509' })
  async getEnrollStatus(
    @Query('deviceId') deviceId: string,
    @Query('fingerprint') fingerprint: string,
    @Req() req: any,
  ) {
    await this.enforceEnrollRateLimit(req, 'enroll_status');
    return await this.iotDeviceService.getEnrollStatus(deviceId, fingerprint);
  }

  // =========================================================================
  // API QUẢN TRỊ PKI & CẤP PHÁT THIẾT BỊ ESP32 DÀNH RIÊNG CHO ADMIN IT
  // =========================================================================
  @Get('admin/devices')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Danh sách toàn bộ thiết bị ESP32-S3 và trạng thái chứng chỉ X.509' })
  async adminListDevices() {
    const data = await this.iotDeviceService.listDevices();
    return { success: true, data };
  }

  @Post('admin/devices')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Khai báo thiết bị ESP32-S3 mới và mở cửa sổ đăng ký CSR 15 phút' })
  async adminProvisionDevice(@Body() dto: ProvisionIotDeviceDto, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const device = await this.iotDeviceService.provisionDevice(dto, adminId);
    return {
      success: true,
      message: `Đã mở cửa sổ đăng ký 15 phút cho thiết bị ${device.deviceId}`,
      data: device,
    };
  }

  @Patch('admin/devices/:deviceId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Cập nhật cơ sở sở hữu và ngưỡng nhiệt độ/cháy (tự đồng bộ MQTT xuống mạch)' })
  async adminUpdateDevice(
    @Param('deviceId') deviceId: string,
    @Body() dto: UpdateIotDeviceDto,
  ) {
    const updated = await this.iotDeviceService.updateDevice(deviceId, dto);
    return {
      success: true,
      message: `Đã cập nhật thiết bị ${deviceId}`,
      data: updated,
    };
  }

  @Post('admin/devices/:deviceId/approve-enroll')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Phê duyệt Fingerprint và ký cấp chứng chỉ X.509 Client Cert cho ESP32-S3' })
  async adminApproveEnroll(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const approved = await this.iotDeviceService.approveEnroll(deviceId, adminId);
    return {
      success: true,
      message: `Đã duyệt và ký chứng chỉ X.509 cho thiết bị ${deviceId}`,
      data: approved,
    };
  }

  @Post('admin/devices/:deviceId/reopen-enroll')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Thu hồi chứng chỉ cũ vào CRL và mở lại cửa sổ đăng ký 15 phút' })
  async adminReopenEnroll(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const reopened = await this.iotDeviceService.reopenEnroll(deviceId, adminId);
    return {
      success: true,
      message: `Đã mở lại cửa sổ đăng ký 15 phút cho thiết bị ${deviceId}`,
      data: reopened,
    };
  }

  @Post('admin/devices/:deviceId/revoke')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Thu hồi vĩnh viễn chứng chỉ thiết bị vào X.509 CRL và Redis 0ms' })
  async adminRevokeDevice(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const revoked = await this.iotDeviceService.revokeDevice(deviceId, adminId);
    return {
      success: true,
      message: `Đã thu hồi vĩnh viễn thiết bị ${deviceId}`,
      data: revoked,
    };
  }

  @Post('admin/devices/:deviceId/ota')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Phát lệnh cập nhật Firmware Signed HTTPS OTA qua MQTT' })
  async adminTriggerOta(
    @Param('deviceId') deviceId: string,
    @Body() dto: TriggerOtaDto,
    @Req() req: any,
  ) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const result = await this.iotDeviceService.triggerOta(deviceId, dto, adminId);
    return {
      success: true,
      message: `Đã phát lệnh Signed OTA v${result.ota.version} tới thiết bị ${deviceId}`,
      data: result.device,
      ota: result.ota,
    };
  }

  @Delete('admin/devices/:deviceId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: '[Admin IT] Thu hồi chứng chỉ vào CRL và xóa thiết bị ESP32-S3' })
  async adminDeleteDevice(@Param('deviceId') deviceId: string, @Req() req: any) {
    const adminId = req.user?.email || req.user?.sub || 'admin';
    const result = await this.iotDeviceService.deleteDevice(deviceId, adminId);
    return {
      success: true,
      message: `Đã xóa thiết bị ${deviceId}`,
      data: result,
    };
  }

  // =========================================================================
  // API TRUY VẤN DÀNH CHO DASHBOARD FRONTEND (GATEWAY SINGLE SOURCE OF TRUTH + RBAC)
  // =========================================================================
  @Get('stations')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'warehouse_manager', 'warehouse_staff', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Danh sách các trạm quan trắc IoT trong phạm vi quyền của người dùng' })
  async getStations(@Req() req: any) {
    const data = await this.iotDeviceService.getAuthorizedStations(
      req.user?.role,
      req.user?.branchId,
    );
    return { success: true, data };
  }

  @Get(['latest', 'telemetry'])
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'director', 'head_branch', 'warehouse', 'warehouse_manager', 'warehouse_staff', 'branch', 'pharmacist')
  @ApiOperation({ summary: 'Lấy chỉ số quan trắc mới nhất của trạm cảm biến (cô lập theo cơ sở)' })
  async getLatest(@Query('deviceId') deviceId: string | undefined, @Req() req: any) {
    const resolved = await this.iotDeviceService.resolveAuthorizedStation(
      deviceId,
      req.user?.role,
      req.user?.branchId,
    );
    if (resolved.forbidden) {
      throw new ForbiddenException('Bạn không có quyền xem dữ liệu cảm biến của cơ sở khác');
    }
    if (!resolved.targetDeviceId) {
      return { success: true, station: null, data: null };
    }

    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.sensor.get_latest', {
      deviceId: resolved.targetDeviceId,
      trustedByGateway: true,
    });
    if (res?.forbidden) {
      throw new ForbiddenException(res.message || 'Bạn không có quyền xem dữ liệu cảm biến của cơ sở khác');
    }
    return {
      success: true,
      station: resolved.station,
      data: res?.data ?? null,
    };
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
    const resolved = await this.iotDeviceService.resolveAuthorizedStation(
      deviceId,
      req.user?.role,
      req.user?.branchId,
    );
    if (resolved.forbidden) {
      throw new ForbiddenException('Bạn không có quyền truy cập lịch sử cảm biến của cơ sở khác');
    }
    if (!resolved.targetDeviceId) {
      return {
        success: true,
        deviceId: '',
        range: range || '1h',
        from: 0,
        to: 0,
        count: 0,
        totalRaw: 0,
        records: [],
      };
    }

    const res = await sendKafkaMessage(this.inventoryClient, 'inventory.sensor.get_history', {
      deviceId: resolved.targetDeviceId,
      range: range || '1h',
      from,
      to,
      trustedByGateway: true,
    });
    if (res?.forbidden) {
      throw new ForbiddenException(res.message || 'Bạn không có quyền truy cập lịch sử cảm biến của cơ sở khác');
    }
    return res;
  }
}
