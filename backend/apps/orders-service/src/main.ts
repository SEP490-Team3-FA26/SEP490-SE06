import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { OrdersServiceModule } from './orders-service.module';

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
    console.error('❌ [Orders MS] Fatal KafkaJS rejection — thoát process để khởi động lại:', reason);
    process.exit(1);
  }
  console.warn('⚠️ [Orders MS] Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  // Thoát process để Docker (restart: unless-stopped) khởi động lại sạch sẽ thay vì sống zombie báo healthy
  console.error('❌ [Orders MS] Uncaught Exception — thoát process để khởi động lại:', err);
  process.exit(1);
});

async function bootstrap() {
  process.env.KAFKAJS_NO_PARTITIONER_WARNING = '1';
  let retries = 20;
  while (retries > 0) {
    try {
      console.log('🔄 Đang kết nối tới Kafka (Orders-Service)...');
      const app = await NestFactory.createMicroservice<MicroserviceOptions>(
        OrdersServiceModule,
        {
          transport: Transport.KAFKA,
          options: {
            client: {
              clientId: 'orders-service',
              brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
              connectionTimeout: 10000,
              retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
              logLevel: 0,
            },
            consumer: {
              groupId: (process.env.KAFKA_GROUP_ID || 'wdp301-consumers') + '-orders',
            },
            producer: {
              maxInFlightRequests: 1,
            },
            subscribe: {
              allowAutoTopicCreation: true,
            },
          } as any,
          logger: ['error', 'warn'],
        },
      );

      await app.listen();
      attachKafkaCrashGuard(app, 'Orders MS');
      console.log('🚀 Orders Microservice khởi động thành công!');
      break;
    } catch (error) {
      console.log('🔄 Kafka chưa sẵn sàng cho Orders-Service, đang thử lại sau 5s...');
      retries--;
      if (retries === 0) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

bootstrap();
