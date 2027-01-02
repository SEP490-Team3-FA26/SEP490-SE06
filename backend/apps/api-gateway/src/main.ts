import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppGatewayModule } from './app.module';
import { Request, Response } from 'express';
import { nosqlSanitizeMiddleware } from './utils/security/nosql-sanitize';
import { AuditFallbackProcessor } from './core/processors/audit-fallback.processor';
import { Transport } from '@nestjs/microservices';
import { exec } from 'child_process';
import * as os from 'os';

import { attachKafkaConsumerCrashGuard } from './utils/kafka/kafka.helper';

const FATAL_KAFKA_ERRORS = new Set([
  'KafkaJSNumberOfRetriesExceeded',
  'KafkaJSNonRetriableError',
]);

// Chặn crash process API Gateway khi phát sinh Promise rejection thông thường, nhưng thoát ngay khi KafkaJS chết không thể hồi phục
process.on('unhandledRejection', (reason: any) => {
  if (FATAL_KAFKA_ERRORS.has(reason?.name)) {
    console.error('❌ [API Gateway] Fatal KafkaJS rejection — thoát process để khởi động lại:', reason);
    process.exit(1);
  }
  console.warn('⚠️ [API Gateway] Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  // Ghi log lỗi nghiêm trọng và thoát process để Docker/Orchestrator khởi động lại container sạch sẽ
  console.error('❌ [API Gateway] Uncaught Exception — đang thoát process để khởi động lại:', err);
  process.exit(1);
});

function checkDiskSpace(): Promise<boolean> {
  return new Promise((resolve) => {
    const isWin = os.platform() === 'win32';
    const cmd = isWin ? 'wmic logicaldisk get freespace' : 'df -B1 .';
    exec(cmd, (err, stdout) => {
      if (err) {
        resolve(true); // default to ok to avoid false-positives
        return;
      }
      try {
        if (isWin) {
          const lines = stdout.trim().split('\r\n').filter(l => l.trim().length > 0);
          // The output format is:
          // FreeSpace
          // 418182772736
          // Skip header and find number
          const freeBytes = Number(lines[1]?.trim());
          resolve(isNaN(freeBytes) || freeBytes > 500 * 1024 * 1024); // > 500MB free space
        } else {
          const lines = stdout.trim().split('\n');
          const cols = lines[1]?.split(/\s+/);
          const freeBytes = Number(cols[3]); // Available column
          resolve(isNaN(freeBytes) || freeBytes > 500 * 1024 * 1024);
        }
      } catch (e) {
        resolve(true);
      }
    });
  });
}

async function bootstrap() {
  process.env.KAFKAJS_NO_PARTITIONER_WARNING = '1';
  let retries = 10;
  while (retries > 0) {
    try {
      const app = await NestFactory.create(AppGatewayModule, {
        logger: ['error', 'warn'], // Chỉ log error, warn
        bodyParser: false, // Đăng ký express.json tập trung (kèm rawBody cho webhook + NoSQL sanitize)
      });

      // Connect Kafka microservice listener to consume broadcast events (like audit.persisted)
      app.connectMicroservice({
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: 'api-gateway-listener',
            brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
          },
          consumer: {
            groupId: 'api-gateway-listener-group',
            sessionTimeout: 45000,
            heartbeatInterval: 3000,
            rebalanceTimeout: 60000,
          },
        },
      });

      await app.startAllMicroservices();
      for (const ms of app.getMicroservices()) {
        attachKafkaConsumerCrashGuard((ms as any)?.server?.consumer, 'API Gateway Listener');
      }

      // Global Validation Pipe — tự động validate DTO bằng class-validator
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,     // Bỏ qua các field không khai báo trong DTO
          transform: true,     // Tự động convert kiểu dữ liệu
          forbidNonWhitelisted: true, // Trả lỗi nếu client gửi thêm field lạ
        }),
      );

      // CORS chặt chẽ theo danh sách trắng (hỗ trợ cả CORS_ALLOWED_ORIGINS và CORS_ORIGINS) — chặn hoàn toàn wildcard ở Production
      const isProd = process.env.NODE_ENV === 'production';
      const defaultAllowedOrigins = [
        'https://abcpharmacy.store',
        'https://www.abcpharmacy.store',
      ];
      const envOrigins = [
        ...(process.env.CORS_ALLOWED_ORIGINS || '').split(','),
        ...(process.env.CORS_ORIGINS || '').split(','),
      ]
        .map((o) => o.trim())
        .filter(Boolean);
      const allowedOrigins = new Set<string>(
        isProd
          ? [...defaultAllowedOrigins, ...envOrigins]
          : [
              ...defaultAllowedOrigins,
              ...envOrigins,
              'http://localhost:3000',
              'http://localhost:5173',
              'http://127.0.0.1:3000',
            ],
      );

      app.enableCors({
        origin: (origin, callback) => {
          // Cho phép request không có Origin (Mobile App, health probe, ESP32 HTTPS enroll)
          if (!origin) return callback(null, true);
          if (allowedOrigins.has(origin)) return callback(null, true);
          // Môi trường dev cho phép localhost / 127.0.0.1
          if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
            return callback(null, true);
          }
          return callback(null, false);
        },
        credentials: true,
      });

      // ─── Health Check Endpoints (v5) ─────────────────────────────
      const expressApp = app.getHttpAdapter().getInstance();
      // Ẩn header tiết lộ công nghệ backend (Express)
      expressApp.disable('x-powered-by');
      // Tin cậy 1 lớp reverse proxy (Nginx) để req.ip phản ánh đúng IP người dùng thật
      expressApp.set('trust proxy', 1);
      const path = require('path');
      const express = require('express');
      // Lưu rawBody phục vụ xác thực chữ ký HMAC cho webhook (Resend/Svix); giữ giới hạn 10mb khớp Nginx cho upload ảnh Base64 (AI chat, HR, GRN Vision)
      expressApp.use(
        express.json({
          limit: '10mb',
          verify: (req: any, _res: Response, buf: Buffer) => {
            req.rawBody = buf;
          },
        }),
      );
      expressApp.use(express.urlencoded({ limit: '10mb', extended: true }));
      // Bổ sung HTTP Security Headers cơ bản (không cần cài thêm package helmet)
      expressApp.use((_req: Request, res: Response, next: any) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
        if (process.env.NODE_ENV === 'production') {
          res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
        }
        next();
      });
      // Chặn toàn cục MongoDB Operator Injection ($ne, $gt, $where, dấu chấm) trên body/query/params
      expressApp.use(nosqlSanitizeMiddleware);
      expressApp.use('/public', express.static(path.join(process.cwd(), 'public')));

      // Legacy health check
      expressApp.get('/health', (_req: Request, res: Response) => {
        res.status(200).json({
          status: 'ok',
          service: 'api-gateway',
          version: process.env.APP_VERSION || '1.0.0',
          timestamp: new Date().toISOString(),
        });
      });

      // Liveness Probe - checks if API Gateway process is active
      expressApp.get('/health/live', (_req: Request, res: Response) => {
        res.status(200).json({
          status: 'ok',
          service: 'api-gateway',
          timestamp: new Date().toISOString(),
        });
      });

      // Readiness Probe - checks critical infrastructure dependencies & disk capacity
      expressApp.get('/health/ready', async (_req: Request, res: Response) => {
        try {
          const fallbackProcessor = app.get(AuditFallbackProcessor);
          const queueSize = await fallbackProcessor.getQueueSize();
          const dlqSize = await fallbackProcessor.getDlqSize();
          const diskOk = await checkDiskSpace();

          // Readiness fails if disk space is critical or fallback queue overflows (>1000 items)
          const isReady = diskOk && queueSize < 1000;

          res.status(isReady ? 200 : 503).json({
            status: isReady ? 'ready' : 'not_ready',
            checks: {
              redisFallbackQueue: queueSize,
              redisDlq: dlqSize,
              diskSpace: diskOk ? 'ok' : 'low',
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: any) {
          // Không rò rỉ err.message nội bộ qua health probe công khai
          res.status(500).json({
            status: 'error',
            message: 'Health check failed',
            timestamp: new Date().toISOString(),
          });
        }
      });

      // Cấu hình tài liệu Swagger API (Chỉ kích hoạt ở môi trường phát triển hoặc khi được bật rõ ràng bằng ENABLE_SWAGGER=true)
      const isSwaggerEnabled = process.env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true';
      if (isSwaggerEnabled) {
        const config = new DocumentBuilder()
          .setTitle('WDP301 API Gateway')
          .setDescription('🏥 Hệ thống quản lý chuỗi nhà thuốc WDP301 — API Documentation')
          .setVersion('1.0')
          .addBearerAuth()  // Thêm nút "Authorize" trên Swagger UI để test JWT
          .addTag('🔐 Authentication', 'Đăng nhập, Đăng ký, Đăng xuất')
          .build();

        const document = SwaggerModule.createDocument(app, config);
        SwaggerModule.setup('api/docs', app, document);
        console.log('📖 Swagger API Documentation đang khả dụng tại /api/docs');
      } else {
        console.log('🔒 Swagger API Documentation đã được vô hiệu hóa trên môi trường Production để bảo mật.');
      }

      const port = process.env.PORT || 4000;

      // Đã khởi tạo duy nhất 1 Kafka microservice consumer (api-gateway-listener-group) phía trên để tránh nhân đôi sự kiện
      await app.listen(port, '0.0.0.0');
      console.log(`\n🚀 API Gateway running at: http://localhost:${port}`);
      console.log(`📚 Swagger Docs at:        http://localhost:${port}/api/docs\n`);
      break;
    } catch (err) {
      console.error(`❌ Lỗi khởi động API Gateway. Thử lại sau 5s... (${retries} lần thử còn lại)`, err);
      retries--;
      if (retries === 0) throw err;
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

bootstrap();
