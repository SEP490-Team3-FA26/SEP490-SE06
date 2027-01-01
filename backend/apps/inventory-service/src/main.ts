import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { InventoryServiceModule } from './inventory-service.module';

import { TelemetryConsumerModule } from './telemetry/telemetry-consumer.module';

import { CompressionTypes } from 'kafkajs';

const FATAL_KAFKA_ERRORS = new Set([
  'KafkaJSNumberOfRetriesExceeded',
  'KafkaJSNonRetriableError',
]);

function attachKafkaCrashGuard(app: any, label: string) {
  const consumer = app?.server?.consumer;
  if (!consumer || typeof consumer.on !== 'function' || !consumer.events?.CRASH) return;
  consumer.on(consumer.events.CRASH, (event: any) => {
    const willRestart = Boolean(event?.payload?.restart);
    console.error(`❌ [${label}] Kafka consumer CRASH (restart=${willRestart}):`, event?.payload?.error?.message || event?.payload?.error);
    if (!willRestart) {
      process.exit(1);
    }
  });
}

process.on('unhandledRejection', (reason: any) => {
  if (FATAL_KAFKA_ERRORS.has(reason?.name)) {
    console.error('❌ [Inventory MS] Fatal KafkaJS rejection — thoát process để khởi động lại:', reason);
    process.exit(1);
  }
  console.warn('⚠️ [Inventory MS] Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  // Thoát process để Docker (restart: unless-stopped) khởi động lại sạch sẽ thay vì sống zombie báo healthy
  console.error('❌ [Inventory MS] Uncaught Exception — thoát process để khởi động lại:', err);
  process.exit(1);
});

async function bootstrap() {
  process.env.KAFKAJS_NO_PARTITIONER_WARNING = '1';
  const kafkaBrokers = (process.env.KAFKA_BROKERS || 'localhost:9092').split(',');
  const kafkaBaseGroup = process.env.KAFKA_GROUP_ID || 'wdp301-consumers';

  let retries = 20;
  while (retries > 0) {
    let app: any = null;
    let telemetryApp: any = null;
    try {
      console.log('🔄 Đang kết nối tới Kafka (Inventory MS)...');

      // 1. Khởi động Microservice chính cho nghiệp vụ CRUD / User RPC (Consumer Group: ...-inventory)
      app = await NestFactory.createMicroservice<MicroserviceOptions>(
        InventoryServiceModule,
        {
          transport: Transport.KAFKA,
          options: {
            client: {
              clientId: 'inventory-crud-service',
              brokers: kafkaBrokers,
              connectionTimeout: 10000,
              retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
              logLevel: 0,
            },
            consumer: {
              groupId: process.env.KAFKA_INVENTORY_GROUP_ID || `${kafkaBaseGroup}-inventory`,
              sessionTimeout: 45000,
              heartbeatInterval: 3000,
              rebalanceTimeout: 60000,
            },
            producer: {
              allowAutoTopicCreation: true,
              maxInFlightRequests: 1,
              maxMessageBytes: 10485760,
            },
            send: {
              compression: CompressionTypes.GZIP,
            },
            subscribe: {
              allowAutoTopicCreation: true,
            },
          } as any,
          // Quy chuẩn môi trường Production: Chỉ ghi log WARN và ERROR, ẩn toàn bộ log thông thường/debug
          logger: process.env.NODE_ENV === 'production' ? ['warn', 'error'] : ['log', 'warn', 'error', 'debug'],
        },
      );
      await app.listen();
      attachKafkaCrashGuard(app, 'Inventory CRUD MS');
      console.log(`🚀 Inventory CRUD Microservice khởi động thành công (Group: ${kafkaBaseGroup}-inventory)!`);

      // 2. Khởi động Microservice riêng biệt cho IoT Telemetry Ingestion (Consumer Group: ...-telemetry)
      // Áp dụng Consumer Group Isolation: Tách riêng luồng dữ liệu stream lưu lượng cao
      // để không gây Head-of-Line Blocking cho các request CRUD của người dùng.
      telemetryApp = await NestFactory.createMicroservice<MicroserviceOptions>(
        TelemetryConsumerModule,
        {
          transport: Transport.KAFKA,
          options: {
            client: {
              clientId: 'inventory-telemetry-service',
              brokers: kafkaBrokers,
              connectionTimeout: 10000,
              retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
              logLevel: 0,
            },
            consumer: {
              groupId: `${kafkaBaseGroup}-telemetry`,
            },
            producer: {
              maxInFlightRequests: 1,
              maxMessageBytes: 10485760,
            },
            subscribe: {
              allowAutoTopicCreation: true,
            },
          } as any,
          logger: ['error', 'warn'],
        },
      );
      await telemetryApp.listen();
      attachKafkaCrashGuard(telemetryApp, 'Inventory Telemetry MS');
      console.log(`📡 Telemetry Ingestion Microservice khởi động thành công (Group: ${kafkaBaseGroup}-telemetry)!`);

      break;
    } catch (error) {
      // Đóng sạch microservice đã mở một phần trước khi retry để tránh rò rỉ consumer/connection
      if (telemetryApp) {
        try { await telemetryApp.close(); } catch {}
      }
      if (app) {
        try { await app.close(); } catch {}
      }
      console.error('❌ Lỗi khởi động Inventory MS:', error);
      console.log('🔄 Kafka chưa sẵn sàng, đang thử lại sau 5s...');
      retries--;
      if (retries === 0) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

bootstrap();
