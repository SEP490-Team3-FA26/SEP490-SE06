import { Controller, Logger } from '@nestjs/common';
import { MessagePattern, EventPattern, Payload } from '@nestjs/microservices';
import { TelemetryService } from './telemetry.service';

@Controller()
export class TelemetryController {
  private readonly logger = new Logger(TelemetryController.name);

  constructor(private readonly telemetryService: TelemetryService) {}

  // Lắng nghe sự kiện Ingest Telemetry từ API Gateway (Event-Driven phi chặn)
  @EventPattern('sensor.telemetry.ingest')
  async handleIngest(@Payload() payload: any) {
    try {
      const data = typeof payload === 'string' ? JSON.parse(payload) : payload;
      await this.telemetryService.handleIngestEvent(data);
    } catch (err) {
      this.logger.error('Lỗi khi xử lý sự kiện sensor.telemetry.ingest:', err);
    }
  }

  // Đồng bộ trạm ESP32 từ Admin IT (API Gateway) sang Inventory DB (chống Split-Brain DB)
  @EventPattern('sensor.station.synced')
  async handleStationSynced(@Payload() payload: any) {
    try {
      const data = typeof payload === 'string' ? JSON.parse(payload) : payload;
      await this.telemetryService.handleStationSynced(data);
    } catch (err) {
      this.logger.error('Lỗi khi đồng bộ sensor.station.synced:', err);
    }
  }

  // Đồng bộ xóa trạm ESP32 từ Admin IT sang Inventory DB
  @EventPattern('sensor.station.deleted')
  async handleStationDeleted(@Payload() payload: any) {
    try {
      const data = typeof payload === 'string' ? JSON.parse(payload) : payload;
      await this.telemetryService.handleStationDeleted(data?.deviceId);
    } catch (err) {
      this.logger.error('Lỗi khi đồng bộ sensor.station.deleted:', err);
    }
  }

  // Lấy chỉ số quan trắc mới nhất (có cô lập theo vai trò và cơ sở)
  @MessagePattern('inventory.sensor.get_latest')
  async getLatest(
    @Payload()
    payload: {
      deviceId?: string;
      userRole?: string;
      userBranchId?: string;
    },
  ) {
    return await this.telemetryService.getLatest(
      payload?.deviceId,
      payload?.userRole,
      payload?.userBranchId,
    );
  }

  // Lấy dữ liệu chuỗi thời gian lịch sử (có cô lập theo vai trò và cơ sở)
  @MessagePattern('inventory.sensor.get_history')
  async getHistory(
    @Payload()
    payload: {
      deviceId?: string;
      range?: string;
      from?: string | number;
      to?: string | number;
      userRole?: string;
      userBranchId?: string;
    },
  ) {
    return await this.telemetryService.getHistory(
      payload?.deviceId,
      payload?.range || '1h',
      payload?.from,
      payload?.to,
      payload?.userRole,
      payload?.userBranchId,
    );
  }

  // Lấy danh sách các trạm cảm biến trong phạm vi quyền của người dùng
  @MessagePattern('inventory.sensor.get_stations')
  async getStations(
    @Payload()
    payload?: {
      userRole?: string;
      userBranchId?: string;
    },
  ) {
    return await this.telemetryService.getStations(
      payload?.userRole,
      payload?.userBranchId,
    );
  }
}
