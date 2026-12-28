import { Controller, Get, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Request, Response } from 'express';
import { timingSafeEqual } from 'crypto';
import { MetricsService } from './metrics.service';
import { ApiExcludeEndpoint } from '@nestjs/swagger';

@Controller('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @ApiExcludeEndpoint() // Không hiển thị trên Swagger UI
  async getMetrics(@Req() req: Request, @Res() res: Response): Promise<void> {
    // Bắt buộc cấu hình METRICS_TOKEN ở môi trường production (fail-closed) và so sánh hằng thời gian
    const configuredToken = process.env.METRICS_TOKEN?.trim();
    if (!configuredToken && process.env.NODE_ENV === 'production') {
      throw new UnauthorizedException('Metrics endpoint disabled: METRICS_TOKEN is not configured');
    }
    if (configuredToken) {
      const provided = String(req.headers['x-metrics-token'] || '').trim();
      const a = Buffer.from(configuredToken, 'utf8');
      const b = Buffer.from(provided, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new UnauthorizedException('Invalid metrics scrape token');
      }
    }
    res.setHeader('Content-Type', this.metricsService.getContentType());
    const metrics = await this.metricsService.getMetrics();
    res.send(metrics);
  }
}
