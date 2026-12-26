import { Module, OnModuleInit, Inject, Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ClientsModule, Transport, ClientKafka } from '@nestjs/microservices';
import { User, UserSchema } from '../../auth-service/src/auth/user.schema';
import { UserServiceController } from './user-service.controller';
import { UserService } from './user-service.service';
import { Branch, BranchSchema } from './schemas/branch.schema';
import { BranchService } from './branch.service';
import { Cart, CartSchema } from './schemas/cart.schema';
import { Wishlist, WishlistSchema } from './schemas/wishlist.schema';
import { AuditLog, AuditLogSchema } from './schemas/audit-log.schema';
import { BranchFeedback, BranchFeedbackSchema } from './schemas/branch-feedback.schema';

import { MedicineBatch, MedicineBatchSchema } from '../../inventory-service/src/medicine/schemas/medicine-batch.schema';
import { Medicine, MedicineSchema } from '../../inventory-service/src/medicine/schemas/medicine.schema';
import { WorkShift, WorkShiftSchema } from './schemas/work-shift.schema';
import { WorkSchedule, WorkScheduleSchema } from './schemas/work-schedule.schema';
import { ShiftSwapRequest, ShiftSwapRequestSchema } from './schemas/shift-swap-request.schema';
import { StaffNotification, StaffNotificationSchema } from './schemas/staff-notification.schema';
import { CustomerSegment, CustomerSegmentSchema } from './schemas/customer-segment.schema';
import { StaffCertificate, StaffCertificateSchema } from './schemas/staff-certificate.schema';
import { CertificateService } from './certificate.service';
import { HrService } from './hr.service';
import { Attendance, AttendanceSchema } from './schemas/attendance.schema';
import { AttendanceService } from './attendance.service';
import { Payroll, PayrollSchema } from './schemas/payroll.schema';
import { PayrollService } from './payroll.service';
import { LeaveRequest, LeaveRequestSchema } from './schemas/leave-request.schema';
import { StaffTransferRequest, StaffTransferRequestSchema } from './schemas/staff-transfer-request.schema';
import { ShiftHandover, ShiftHandoverSchema } from './schemas/shift-handover.schema';
import { ShiftHandoverService } from './shift-handover.service';
// Import schemas và services cho hệ thống Email Marketing Newsletter
import { EmailCampaign, EmailCampaignSchema } from './schemas/email-campaign.schema';
import { EmailDeliveryLog, EmailDeliveryLogSchema } from './schemas/email-delivery-log.schema';
import { EmailMarketingService } from './email-marketing.service';
import { NewsletterCronService } from './newsletter-cron.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        uri: configService.get<string>('MONGODB_USER_URI') || configService.get<string>('MONGODB_URI'),
      }),
      inject: [ConfigService],
    }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Branch.name, schema: BranchSchema },
      { name: Cart.name, schema: CartSchema },
      { name: Wishlist.name, schema: WishlistSchema },
      { name: AuditLog.name, schema: AuditLogSchema },
      { name: BranchFeedback.name, schema: BranchFeedbackSchema },
      { name: MedicineBatch.name, schema: MedicineBatchSchema },
      { name: Medicine.name, schema: MedicineSchema },
      { name: WorkShift.name, schema: WorkShiftSchema },
      { name: WorkSchedule.name, schema: WorkScheduleSchema },
      { name: ShiftSwapRequest.name, schema: ShiftSwapRequestSchema },
      { name: StaffNotification.name, schema: StaffNotificationSchema },
      { name: CustomerSegment.name, schema: CustomerSegmentSchema },
      { name: StaffCertificate.name, schema: StaffCertificateSchema },
      { name: Attendance.name, schema: AttendanceSchema },
      { name: Payroll.name, schema: PayrollSchema },
      { name: LeaveRequest.name, schema: LeaveRequestSchema },
      { name: StaffTransferRequest.name, schema: StaffTransferRequestSchema },
      { name: ShiftHandover.name, schema: ShiftHandoverSchema },
      // Schema hệ thống Email Marketing
      { name: EmailCampaign.name, schema: EmailCampaignSchema },
      { name: EmailDeliveryLog.name, schema: EmailDeliveryLogSchema },
    ]),
    ClientsModule.registerAsync([
      {
        name: 'INVENTORY_SERVICE',
        imports: [ConfigModule],
        useFactory: async (config: ConfigService) => ({
          transport: Transport.KAFKA,
          options: {
            client: {
              clientId: 'user-service-inventory-client',
              brokers: (config.get<string>('KAFKA_BROKERS') || 'localhost:9092').split(','),
              connectionTimeout: 10000,
              retry: { initialRetryTime: 1000, retries: 10 },
              logLevel: 0,
            },
            consumer: { groupId: 'user-service-inventory-group' },
            producer: { allowAutoTopicCreation: true },
          },
        }),
        inject: [ConfigService],
      },
      {
        name: 'AUTH_SERVICE',
        imports: [ConfigModule],
        useFactory: async (config: ConfigService) => ({
          transport: Transport.KAFKA,
          options: {
            client: {
              clientId: 'user-to-auth-client',
              brokers: (config.get<string>('KAFKA_BROKERS') || 'localhost:9092').split(','),
              connectionTimeout: 10000,
              retry: { initialRetryTime: 1000, retries: 10 },
              logLevel: 0,
            },
            consumer: { groupId: 'user-to-auth-group' },
            producer: { allowAutoTopicCreation: true },
          },
        }),
        inject: [ConfigService],
      },
      {
        name: 'ORDER_SERVICE',
        imports: [ConfigModule],
        useFactory: async (config: ConfigService) => ({
          transport: Transport.KAFKA,
          options: {
            client: {
              clientId: 'user-to-order-client',
              brokers: (config.get<string>('KAFKA_BROKERS') || 'localhost:9092').split(','),
              connectionTimeout: 10000,
              retry: { initialRetryTime: 1000, retries: 10 },
              logLevel: 0,
            },
            consumer: { groupId: 'user-to-order-group' },
            producer: { allowAutoTopicCreation: true },
          },
        }),
        inject: [ConfigService],
      },
    ]),
  ],
  controllers: [UserServiceController],
  providers: [
    UserService,
    BranchService,
    HrService,
    CertificateService,
    AttendanceService,
    PayrollService,
    ShiftHandoverService,
    EmailMarketingService,
    NewsletterCronService,
  ],
  exports: [ShiftHandoverService],
})
export class UserServiceModule implements OnModuleInit {
  private readonly logger = new Logger(UserServiceModule.name);

  constructor(
    @Inject('INVENTORY_SERVICE') private readonly inventoryClient: ClientKafka,
    @Inject('ORDER_SERVICE') private readonly orderClient: ClientKafka,
  ) {}

  async onModuleInit() {
    try {
      // Đăng ký toàn bộ reply topic trước khi kết nối Kafka client
      this.inventoryClient.subscribeToResponseOf('inventory.batch.stats_by_branch');
      this.inventoryClient.subscribeToResponseOf('inventory.sale.revenue_by_staff');
      this.inventoryClient.subscribeToResponseOf('inventory.sale.rfm_aggregate_12m');
      await this.inventoryClient.connect();
    } catch (err: any) {
      this.logger.warn(`[UserServiceModule] Không thể kết nối Kafka Inventory client lúc khởi tạo: ${err.message}`);
    }

    try {
      this.orderClient.subscribeToResponseOf('orders.summary_by_branch');
      this.orderClient.subscribeToResponseOf('orders.rfm.aggregate_12m');
      this.orderClient.subscribeToResponseOf('orders.pharmacist.kpi_report');
      await this.orderClient.connect();
    } catch (err: any) {
      this.logger.warn(`[UserServiceModule] Không thể kết nối Kafka Orders client lúc khởi tạo: ${err.message}`);
    }
  }
}


