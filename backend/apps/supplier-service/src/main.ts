import { NestFactory } from '@nestjs/core';
import { SupplierServiceModule } from './supplier-service.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';

const FATAL_KAFKA_ERRORS = new Set([
  'KafkaJSNumberOfRetriesExceeded',
  'KafkaJSNonRetriableError',
]);

function attachKafkaCrashGuard(app: any, label: string) {
  const microservices = typeof app?.getMicroservices === 'function' ? app.getMicroservices() : [app];
  for (const ms of microservices) {
    const consumer = ms?.server?.consumer;
    if (!consumer || typeof consumer.on !== 'function' || !consumer.events?.CRASH) continue;
    consumer.on(consumer.events.CRASH, (event: any) => {
      const willRestart = Boolean(event?.payload?.restart);
      console.error(`❌ [${label}] Kafka consumer CRASH (restart=${willRestart}):`, event?.payload?.error?.message || event?.payload?.error);
      if (!willRestart) {
        process.exit(1);
      }
    });
  }
}

process.on('unhandledRejection', (reason: any) => {
  if (FATAL_KAFKA_ERRORS.has(reason?.name)) {
    console.error('❌ [Supplier MS] Fatal KafkaJS rejection — thoát process để khởi động lại:', reason);
    process.exit(1);
  }
  console.warn('⚠️ [Supplier MS] Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  // Thoát process để Docker (restart: unless-stopped) khởi động lại sạch sẽ thay vì sống zombie báo healthy
  console.error('❌ [Supplier MS] Uncaught Exception — thoát process để khởi động lại:', err);
  process.exit(1);
});

async function bootstrap() {
  process.env.KAFKAJS_NO_PARTITIONER_WARNING = '1';
  let retries = 10;
  while (retries > 0) {
    try {
      console.log('🔄 Đang kết nối tới Kafka...');
      const app = await NestFactory.create(SupplierServiceModule, { logger: ['error', 'warn'] });

      app.connectMicroservice<MicroserviceOptions>({
        transport: Transport.KAFKA,
        options: {
          client: {
            brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: {
            groupId: 'supplier-consumer-group',
          },
          subscribe: {
            allowAutoTopicCreation: true,
          },
        } as any,
      });

      await app.startAllMicroservices();
      attachKafkaCrashGuard(app, 'Supplier MS');
      console.log('🚀 Supplier Microservice khởi động thành công!');
      break;
    } catch (err) {
      console.log('🔄 Kafka chưa sẵn sàng, đang thử lại sau 5s...');
      retries--;
      if (retries === 0) throw err;
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}
bootstrap();
