import { Module, OnModuleInit, Inject } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { CacheModule } from "@nestjs/cache-manager";
import { PassportModule } from "@nestjs/passport";
import { JwtModule } from "@nestjs/jwt";
import { ClientsModule, Transport, ClientKafka } from "@nestjs/microservices";
import { MongooseModule } from "@nestjs/mongoose";
import { SupplierController } from "./controllers/warehouse/procurement/supplier.controller";
import { PurchaseRequisitionController } from "./controllers/warehouse/procurement/purchase-requisition.controller";
import { PurchaseOrderController } from "./controllers/warehouse/procurement/purchase-order.controller";
import { GoodsReceiptController } from "./controllers/warehouse/procurement/goods-receipt.controller";
import { InventoryTransactionController } from "./controllers/warehouse/inventory/inventory-transaction.controller";
import { PrescriptionController } from "./controllers/customer/prescription.controller";
import { SalesController } from "./controllers/pharmacist/sales.controller";
import { UserController } from "./controllers/customer/user.controller";
import { MedicineController } from "./controllers/warehouse/inventory/medicine.controller";
import { AuthController } from "./controllers/public/auth.controller";
import { OrderController } from "./controllers/customer/order.controller";
import { VoucherController } from "./controllers/admin-director/voucher.controller";
import { BranchController } from "./controllers/branch/branch.controller";
import { PricingGatewayController } from "./controllers/branch/pricing.controller";
import { MediaController } from "./modules/storage/media.controller";
import { InventoryCheckController } from "./controllers/warehouse/inventory/inventory-check.controller";
import { SupplierCreditController } from "./controllers/warehouse/procurement/supplier-credit.controller";
import { StockTransferController } from "./controllers/warehouse/fulfillment/stock-transfer.controller";
import { AdminEmployeeController } from "./controllers/admin-director/admin-employee.controller";
import { ReportController } from "./controllers/admin-director/report.controller";
import { FinanceController } from "./controllers/admin-director/finance.controller";
import { SensorController } from "./controllers/warehouse/iot/sensor.controller";
import { HrController } from "./controllers/branch/hr.controller";
import { RfqController } from "./controllers/warehouse/procurement/rfq.controller";
import { RfqPortalController } from "./controllers/public/rfq-portal.controller";
import { MarketingCampaignController } from "./controllers/admin-director/marketing-campaign.controller";
import { RecommendationController } from "./controllers/customer/recommendation.controller";
import { EmailNewsletterController } from "./controllers/public/email-newsletter.controller";
import { DispatchOrderController } from "./controllers/warehouse/fulfillment/dispatch-order.controller";
import { ToteController } from "./controllers/warehouse/fulfillment/tote.controller";
import { ImageProxyController } from "./controllers/public/image-proxy.controller";
import {
  connectKafkaClient,
  ensureKafkaTopicsExist,
} from "./utils/kafka/kafka.helper";

import { FeedbackController } from "./controllers/customer/feedback.controller";
import { ProductReviewController } from "./controllers/customer/product-review.controller";
import { JwtAuthGuard } from "./core/guards/jwt-auth.guard";
import { JwtStrategy } from "./core/strategies/jwt.strategy";
import { GoogleStrategy } from "./core/strategies/google.strategy";
import { S3StorageService } from "./modules/storage/s3-storage.service";
import { CloudinaryStorageService } from "./modules/storage/cloudinary-storage.service";
import { ReportService } from "./utils/report/report.service";
import { WebsocketModule } from "./modules/websocket/websocket.module";
import { NotificationModule } from "./modules/notification/notification.module";
import { AiClinicalModule } from "./modules/ai-clinical/ai-clinical.module";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { AuditLogInterceptor } from "./core/interceptors/audit-log.interceptor";
import { RedactionService } from "./utils/security/redaction.service";
import { AuditFallbackProcessor } from "./core/processors/audit-fallback.processor";
import { IotMqttService } from "./modules/notification/iot-mqtt.service";
import { RedisModule } from "./modules/redis/redis.module";
import { MetricsModule } from "./modules/metrics/metrics.module";

// Định danh cố định theo instance (mặc định "primary") để tránh sinh hàng trăm consumer group UUID rác trên Kafka mỗi lần restart/deploy
const rawGatewayInstanceId = (process.env.GATEWAY_INSTANCE_ID || "primary")
  .trim()
  .replace(/[^a-zA-Z0-9_-]/g, "");
const gatewayInstanceId = rawGatewayInstanceId || "primary";

/**
 * Root Module của API Gateway
 * Chỉ chứa các module để routing và caching — không kết nối trực tiếp Database
 */
@Module({
  imports: [
    MetricsModule,
    // Đọc biến môi trường toàn cục
    ConfigModule.forRoot({ isGlobal: true }),

    // MongoDB connection cho API Gateway (Thông báo in-app, Device tokens, OCR logs)
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>("MONGODB_GATEWAY_URI") || config.get<string>("MONGODB_URI"),
      }),
      inject: [ConfigService],
    }),

    // Redis Cache (Cache-Aside Strategy)
    CacheModule.register({
      isGlobal: true,
      ttl: 3600,
    }),

    PassportModule.register({ defaultStrategy: "jwt" }),

    // JWT Module — cần để JwtStrategy có thể verify token
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => {
        const secret = process.env.JWT_SECRET || config.get<string>("JWT_SECRET");
        if (!secret) {
          throw new Error("Thiếu biến môi trường bắt buộc JWT_SECRET cho api-gateway");
        }
        return {
          secret,
          signOptions: {
            expiresIn: config.get<string>("JWT_EXPIRES_IN", "3600s"),
            issuer: config.get<string>("JWT_ISSUER", "wdp301-auth"),
            audience: config.get<string>("JWT_AUDIENCE", "wdp301-api"),
          },
        };
      },
      inject: [ConfigService],
    }),

    ClientsModule.register([
      {
        name: "SUPPLIER_SERVICE",
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: "api-gw-supplier-client",
            brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: { groupId: `api-gw-supplier-group-${gatewayInstanceId}` },
          producer: { allowAutoTopicCreation: true, maxMessageBytes: 10485760 },
        },
      },
      {
        name: "INVENTORY_SERVICE",
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: "api-gw-inventory-client",
            brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: { groupId: `api-gw-inventory-group-${gatewayInstanceId}` },
          producer: { allowAutoTopicCreation: true, maxMessageBytes: 10485760 },
        },
      },
      {
        name: "USER_SERVICE",
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: "api-gateway-user-client",
            brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: {
            groupId: `api-gateway-user-group-${gatewayInstanceId}`,
          },
          producer: { allowAutoTopicCreation: true, maxMessageBytes: 10485760 },
        },
      },
      {
        name: "KAFKA_SERVICE",
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: "api-gateway",
            brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: {
            groupId: `api-gateway-group-${gatewayInstanceId}`,
          },
          producer: { allowAutoTopicCreation: true, maxMessageBytes: 10485760 },
        },
      },
      {
        name: "ORDER_SERVICE",
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: "api-gw-order-client",
            brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
            connectionTimeout: 10000,
            retry: { initialRetryTime: 1000, maxRetryTime: 30000, retries: 30 },
            logLevel: 0,
          },
          consumer: { groupId: `api-gw-order-group-${gatewayInstanceId}` },
          producer: { allowAutoTopicCreation: true, maxMessageBytes: 10485760 },
        },
      },
    ]),
    WebsocketModule,
    NotificationModule,
    AiClinicalModule,
    RedisModule,
  ],
  controllers: [
    SupplierController,
    PurchaseRequisitionController,
    PurchaseOrderController,
    GoodsReceiptController,
    InventoryTransactionController,
    PrescriptionController,
    SalesController,
    UserController,
    MedicineController,
    AuthController,
    OrderController,
    VoucherController,
    BranchController,
    PricingGatewayController,
    MediaController,
    InventoryCheckController,
    SupplierCreditController,
    StockTransferController,
    AdminEmployeeController,
    ReportController,
    FinanceController,
    FeedbackController,
    ProductReviewController,
    HrController,
    RfqController,
    RfqPortalController,
    MarketingCampaignController,
    RecommendationController,
    EmailNewsletterController,
    SensorController,
    DispatchOrderController,
    ToteController,
    ImageProxyController,
  ],
  providers: [
    JwtAuthGuard,
    JwtStrategy,
    GoogleStrategy,
    S3StorageService,
    CloudinaryStorageService,
    ReportService,
    RedactionService,
    AuditFallbackProcessor,
    IotMqttService,
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditLogInterceptor,
    },
  ],
})
export class AppGatewayModule implements OnModuleInit {
  constructor(
    @Inject("INVENTORY_SERVICE") private readonly inventoryClient: ClientKafka,
    @Inject("SUPPLIER_SERVICE") private readonly supplierClient: ClientKafka,
    @Inject("USER_SERVICE") private readonly userClient: ClientKafka,
    @Inject("ORDER_SERVICE") private readonly orderClient: ClientKafka,
    @Inject("KAFKA_SERVICE") private readonly kafkaClient: ClientKafka,
  ) { }

  async onModuleInit() {
    // 1. INVENTORY_SERVICE Reply Topics
    const inventoryTopics = [
      "inventory.medicine.list",
      "product.review.create",
      "product.review.get_list",
      "product.review.get_summary",
      "product.review.get_by_customer",
      "product.review.vote_helpful",
      "inventory.medicine.subcategory_counts",
      "inventory.medicine.get_by_id",
      "inventory.medicine.update_status",
      "inventory.medicine.update_price_tiers",
      "inventory.medicine.get_filters",
      "inventory.medicine.stats",
      "inventory.medicine.expiration_report",
      "inventory.medicine.handle_expiration_action",
      "inventory.medicine.low_stock_report",
      "inventory.medicine.dropdown_list",
      "inventory.medicine.get_alternatives",
      "inventory.medicine.update_price",
      "inventory.medicine.safe_stock_chain",
      "inventory.medicine.detect_anomalies",
      "inventory.medicine.branch_list",
      "inventory.medicine.create",
      "inventory.medicine.update",
      "inventory.medicine.warehouse_map",
      "inventory.medicine.warehouse_search",
      "inventory.medicine.shelf_detail",
      "inventory.medicine.shelf.layout",
      "inventory.medicine.reserve.list",
      "inventory.medicine.bin.detail",
      "inventory.medicine.sync_locations",
      "inventory.medicine.get_by_barcode",
      "inventory.medicine.generate_barcode",
      "inventory.reports.forecast_dataset",
      "inventory.reports.seasonal_trends",
      "inventory.report.create",
      "inventory.report.list",
      "inventory.pr.create",
      "inventory.pr.list",
      "inventory.pr.status_counts",
      "inventory.pr.get_by_id",
      "inventory.pr.process_urgent",
      "inventory.rfq.create",
      "inventory.rfq.list",
      "inventory.rfq.get_by_id",
      "inventory.rfq.send",
      "inventory.rfq.submit_quote",
      "inventory.rfq.award",
      "inventory.rfq.get_by_token",
      "inventory.rfq.submit_by_token",
      "inventory.po.approve_pay",
      "inventory.po.auto_route",
      "inventory.po.list",
      "inventory.po.get_by_id",
      "inventory.po.reject_delivery",
      "inventory.grn.create",
      "inventory.grn.list",
      "inventory.grn.get_by_id",
      "inventory.grn.submit_inspection",
      "inventory.grn.approve",
      "inventory.grn.reject",
      "inventory.grn.update",
      "inventory.inspection.create",
      "inventory.inspection.verify_item",
      "inventory.inspection.submit",
      "inventory.inspection.list",
      "inventory.transactions.list",
      "inventory.prescription.get",
      "inventory.prescription.get_by_code",
      "inventory.medicine.allergy_check",
      "inventory.prescription.list",
      "inventory.sale.create",
      "inventory.sale.list",
      "inventory.sale.get",
      "inventory.sale.return",
      "inventory.sale.exchange",
      "inventory.transfer.create",
      "inventory.transfer.create_direct",
      "inventory.transfer.recommend",
      "inventory.transfer.receive",
      "inventory.transfer.list",
      "inventory.transfer.get_by_id",
      "inventory.sale.report",
      "inventory.sensor.get_latest",
      "inventory.sensor.get_history",
      "inventory.recommendation.for_you",
      "inventory.recommendation.recent_searches",
      // Kafka reply topics cho luồng Xuất Kho Tổng (Dispatch Orders & Totes)
      "dispatch.order.get.all",
      "dispatch.order.get.by.id",
      "dispatch.order.create",
      "tote.get.all",
      // Đăng ký bổ sung toàn bộ reply topics cho kiểm kê kho (Inventory Check)
      "inventory.check.create",
      "inventory.check.list",
      "inventory.check.get_by_id",
      "inventory.check.complete",
    ];

    // 2. SUPPLIER_SERVICE Reply Topics
    const supplierTopics = [
      "supplier.get_all",
      "supplier.get_by_id",
      "supplier.create",
      "supplier.update",
      "supplier.delete",
    ];

    // 3. USER_SERVICE Reply Topics
    const userTopics = [
      "user.edit_profile",
      "user.change_avatar",
      "user.cart.get",
      "user.cart.add",
      "user.cart.update",
      "user.cart.delete",
      "user.cart.clear",
      "user.loyalty.get",
      "user.loyalty.lookup",
      "user.loyalty.update_points",
      "user.audit.list",
      "user.audit.export",
      "user.audit.export_status",
      "user.branch.list",
      "user.branch.create",
      "user.branch.update",
      "user.branch.delete",
      "user.admin.employee.create",
      "user.admin.employee.list",
      "user.admin.employee.get",
      "user.admin.employee.update",
      "user.admin.employee.ban_unban",
      "user.admin.employee.delete",
      "user.admin.employee.approve",
      "user.feedback.create",
      "user.feedback.get_by_branch",
      "user.feedback.resolve",
      "user.feedback.chain_summary",
      "user.feedback.get_by_customer",
      "user.rfm.get_by_phone",
      "user.rfm.overview",
      "user.rfm.recalculate",
      "user.rfm.at_risk_list",
      "hr.shift.list",
      "hr.shift.create",
      "hr.shift.update",
      "hr.shift.toggle",
      "hr.schedule.get_week",
      "hr.schedule.upsert",
      "hr.schedule.publish",
      "hr.schedule.my_week",
      "hr.swap.list",
      "hr.swap.my_list",
      "hr.swap.create",
      "hr.swap.target_respond",
      "hr.swap.manager_respond",
      "hr.notification.list",
      "hr.notification.mark_read",
      "hr.notification.unread_count",
      "hr.certificate.submit",
      "hr.certificate.my_list",
      "hr.certificate.update",
      "hr.certificate.delete",
      "hr.certificate.branch_list",
      "hr.certificate.approve",
      "hr.certificate.reject",
      "hr.certificate.branch_summary",
      "user.branch.update_location",
      "hr.attendance.check_in",
      "hr.attendance.check_out",
      "hr.attendance.my_current_shift",
      "hr.attendance.verify_active_shift",
      "hr.attendance.branch_today",
      "hr.attendance.history",
      "hr.payroll.calculate",
      "hr.payroll.list",
      "hr.payroll.detail",
      "hr.payroll.adjust",
      "hr.payroll.submit",
      "hr.payroll.approve",
      "hr.payroll.my_payslip",
      // Kafka reply topics cho ban giao ca (Shift Handover) va quan ly nghi phep
      "hr.shift_handover.live_stats",
      "hr.shift_handover.submit",
      "hr.shift_handover.accept",
      "hr.shift_handover.history",
      "hr.shift_handover.detail",
      // Đăng ký sẵn reply topic báo cáo KPI dược sĩ tránh lỗi 504 do subscribe trễ
      "hr.pharmacist.kpi_report",
      "hr.leave.balance",
      "hr.leave.my_list",
      "hr.leave.branch_list",
      "hr.leave.create",
      "hr.leave.respond",
      "hr.leave.cancel",
      // Kafka reply topics cho hệ thống Email Newsletter Marketing
      "email.campaign.create",
      "email.campaign.update",
      "email.campaign.get.all",
      "email.campaign.get.by.id",
      "email.campaign.send_test",
      "email.campaign.stats",
      "email.campaign.cancel",
      "email.campaign.delete",
      "email.newsletter.unsubscribe",
    ];

    // 4. ORDER_SERVICE Reply Topics
    const orderTopics = [
      "orders.create",
      "orders.check",
      "orders.list",
      "orders.my-orders",
      "finance.expense.create",
      "finance.expense.list",
      "finance.cashflow.summary",
      "finance.payment_voucher.create",
      "finance.payment_voucher.list",
      "orders.payment.webhook_received",
      "orders.reconciliation.manual_override",
      "orders.reconciliation.get_discrepancies",
      "orders.reconciliation.summary",
      "orders.reconciliation.resolve",
      "orders.campaign.create",
      "orders.campaign.list",
      "orders.campaign.get_by_id",
      "orders.campaign.add_cost",
      "orders.campaign.analytics",
      "orders.shift.aggregate_sales",
      "orders.pharmacist.kpi_report",
    ];

    // 5. KAFKA_SERVICE Reply Topics
    const kafkaTopics = [
      "auth.login",
      "auth.register",
      "auth.google.login",
      "auth.validate.token",
      "auth.get.user.by.id",
      "auth.forgot.password",
      "auth.reset.password",
      "auth.2fa.generate",
      "auth.2fa.enable",
      "auth.2fa.disable",
      "auth.2fa.authenticate",
      "auth.verify.email",
      "auth.resend.verification",
    ];

    // Đăng ký đồng bộ toàn bộ .reply topic TRƯỚC khi await bất kỳ tác vụ bất đồng bộ nào (chống race condition)
    for (const t of inventoryTopics)
      this.inventoryClient.subscribeToResponseOf(t);
    for (const t of supplierTopics)
      this.supplierClient.subscribeToResponseOf(t);
    for (const t of userTopics) this.userClient.subscribeToResponseOf(t);
    for (const t of orderTopics) this.orderClient.subscribeToResponseOf(t);
    for (const t of kafkaTopics) this.kafkaClient.subscribeToResponseOf(t);

    const allTopics = [
      ...inventoryTopics,
      ...supplierTopics,
      ...userTopics,
      ...orderTopics,
      ...kafkaTopics,
    ];
    await ensureKafkaTopicsExist(allTopics);

    await Promise.all([
      connectKafkaClient(this.inventoryClient),
      connectKafkaClient(this.supplierClient),
      connectKafkaClient(this.userClient),
      connectKafkaClient(this.orderClient),
      connectKafkaClient(this.kafkaClient),
    ]);

    console.log(
      "🏁 [API Gateway] All global Kafka reply topics pre-subscribed & connected successfully.",
    );
  }
}
