import { Controller, Logger } from '@nestjs/common';
import { MessagePattern, EventPattern, Payload } from '@nestjs/microservices';
import { TelemetryService } from './telemetry.service';

@Controller()
export class TelemetryController {
  private readonly logger = new Logger(TelemetryController.name);

  constructor(private readonly telemetryService: TelemetryService) {}

  // Lắng nghe sự kiện Ingest Telemetry từ API Gateway (kèm stationMeta đã xác thực mTLS)
  @EventPattern('sensor.telemetry.ingest')
  async handleIngest(@Payload() payload: any) {
    try {
      const data = typeof payload === 'string' ? JSON.parse(payload) : payload;
      await this.telemetryService.handleIngestEvent(data);
    } catch (err) {
      this.logger.error('Lỗi khi xử lý sự kiện sensor.telemetry.ingest:', err);
    }
  }

  // Lấy chỉ số quan trắc mới nhất theo deviceId đã được API Gateway xác thực quyền
  @MessagePattern('inventory.sensor.get_latest')
  async getLatest(
    @Payload()
    payload: {
      deviceId?: string;
      trustedByGateway?: boolean;
    },
  ) {
    return await this.telemetryService.getLatest(
      payload?.deviceId,
      payload?.trustedByGateway,
    );
  }

  // Lấy dữ liệu chuỗi thời gian lịch sử theo deviceId đã được API Gateway xác thực quyền
  @MessagePattern('inventory.sensor.get_history')
  async getHistory(
    @Payload()
    payload: {
      deviceId?: string;
      range?: string;
      from?: string | number;
      to?: string | number;
      trustedByGateway?: boolean;
    },
  ) {
    return await this.telemetryService.getHistory(
      payload?.deviceId,
      payload?.range || '1h',
      payload?.from,
      payload?.to,
      payload?.trustedByGateway,
    );
  }
}
