import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { PrescriptionOcrLog, PrescriptionOcrLogSchema } from './schemas/prescription-ocr-log.schema';
import { ConsultationAudioRecord, ConsultationAudioRecordSchema } from './schemas/consultation-audio-record.schema';
import { TranslationSession, TranslationSessionSchema } from './schemas/translation-session.schema';
import { TranslationMessage, TranslationMessageSchema } from './schemas/translation-message.schema';
import { AiClinicalController } from './ai-clinical.controller';
import { AiClinicalService } from './ai-clinical.service';
import { TranslationController } from './translation.controller';
import { TranslationService } from './translation.service';
import { S3StorageService } from '../storage/s3-storage.service';
import { WebsocketModule } from '../websocket/websocket.module';

// Dùng định danh cố định (mặc định "primary") thay vì HOSTNAME container ngẫu nhiên để tránh đẻ consumer group rác trên Kafka
const rawAiGatewayInstanceId = (process.env.GATEWAY_INSTANCE_ID || 'primary')
  .trim()
  .replace(/[^a-zA-Z0-9_-]/g, '');
const aiOrderGroupId = `api-gw-ai-order-group-${rawAiGatewayInstanceId || 'primary'}`;

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PrescriptionOcrLog.name, schema: PrescriptionOcrLogSchema },
      { name: ConsultationAudioRecord.name, schema: ConsultationAudioRecordSchema },
      { name: TranslationSession.name, schema: TranslationSessionSchema },
      { name: TranslationMessage.name, schema: TranslationMessageSchema },
    ]),
    ClientsModule.register([
      {
        name: 'ORDER_SERVICE',
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: 'api-gw-ai-order-client',
            brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: { groupId: aiOrderGroupId },
          producer: { allowAutoTopicCreation: true, maxMessageBytes: 10485760 },
        },
      },
    ]),
    WebsocketModule,
  ],
  controllers: [AiClinicalController, TranslationController],
  providers: [AiClinicalService, TranslationService, S3StorageService],
  exports: [AiClinicalService, TranslationService],
})
export class AiClinicalModule {}
