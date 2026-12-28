import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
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

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PrescriptionOcrLog.name, schema: PrescriptionOcrLogSchema },
      { name: ConsultationAudioRecord.name, schema: ConsultationAudioRecordSchema },
      { name: TranslationSession.name, schema: TranslationSessionSchema },
      { name: TranslationMessage.name, schema: TranslationMessageSchema },
    ]),
    WebsocketModule,
  ],
  controllers: [AiClinicalController, TranslationController],
  providers: [AiClinicalService, TranslationService, S3StorageService],
  exports: [AiClinicalService, TranslationService],
})
export class AiClinicalModule {}
