import { Injectable, Logger, Inject, Optional, OnModuleInit, OnApplicationShutdown } from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { Model, Connection, Types } from 'mongoose';
import { ClientKafka } from '@nestjs/microservices';
import { lastValueFrom, timeout } from 'rxjs';
import { User } from '../../auth-service/src/auth/user.schema';
import { Medicine } from '../../inventory-service/src/medicine/schemas/medicine.schema';
import { Cart } from './schemas/cart.schema';
import { Wishlist } from './schemas/wishlist.schema';
import { AuditLog, AuditLogDocument } from './schemas/audit-log.schema';
import { Branch, BranchDocument } from './schemas/branch.schema';
import { BranchFeedback, BranchFeedbackDocument } from './schemas/branch-feedback.schema';
import { CustomerSegment, CustomerSegmentDocument } from './schemas/customer-segment.schema';
import { StaffTransferRequest } from './schemas/staff-transfer-request.schema';
import { StaffNotification } from './schemas/staff-notification.schema';
import { WorkSchedule } from './schemas/work-schedule.schema';
import { ShiftSwapRequest } from './schemas/shift-swap-request.schema';
import { LeaveRequest, LeaveStatus } from './schemas/leave-request.schema';
import * as path from 'path';
import * as fs from 'fs';
import * as zlib from 'zlib';
import { randomUUID } from 'crypto';

import { ExportJob } from './interfaces/export-job.interface';
import { ExportJobStatusDto } from './dto/export-job-status.dto';
import { RpcException } from '@nestjs/microservices';
import * as bcrypt from 'bcryptjs';
import { subscribeToKafkaTopics } from '../../api-gateway/src/utils/kafka/kafka.helper';
import {
  MEDICAL_ENCRYPTION_VERSION,
  computeClinicalProfileHash,
  decryptClinicalSnapshot,
  decryptMedicalArray,
  decryptMedicalString,
  encryptClinicalSnapshot,
  encryptMedicalArray,
  encryptMedicalString,
  verifyClinicalProfileHash,
} from './utils/medical-crypto.util';

@Injectable()
export class UserService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(UserService.name);

  // Biến quản lý gom nhóm (batching) Audit Log trên RAM để giảm số lần ghi lẻ xuống MongoDB
  // Hàng đợi tạm chứa các bản ghi log chưa được ghi vào DB
  private logBuffer: any[] = [];
  // Ngưỡng số lượng: đủ 50 bản ghi thì tự động xả (flush) xuống DB một lần
  private readonly bufferSizeLimit = 50;
  // Ngưỡng dung lượng: đủ 5MB thì tự động xả ngay để tránh tràn bộ nhớ RAM
  private readonly bufferBytesLimit = 5 * 1024 * 1024; // 5MB
  // Tổng dung lượng byte hiện tại của các log đang nằm trong logBuffer
  private currentBufferBytes = 0;
  // ID của bộ hẹn giờ setInterval (flush định kỳ mỗi 150ms), dùng để dọn dẹp khi tắt service
  private flushInterval: NodeJS.Timeout = null;

  // Bảng lưu trạng thái tiến độ các job xuất file Audit Log chạy nền theo jobId
  private exportJobs = new Map<string, ExportJob>();

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Cart.name)
    private readonly cartModel: Model<Cart>,
    @InjectModel(Wishlist.name)
    private readonly wishlistModel: Model<Wishlist>,
    @InjectModel(Medicine.name)
    private readonly medicineModel: Model<any>,
    @InjectModel(AuditLog.name)
    private readonly auditLogModel: Model<AuditLogDocument>,
    @InjectModel(Branch.name)
    private readonly branchModel: Model<BranchDocument>,
    @InjectModel(BranchFeedback.name)
    private readonly feedbackModel: Model<BranchFeedbackDocument>,
    @InjectModel(CustomerSegment.name)
    private readonly segmentModel: Model<CustomerSegmentDocument>,
    @InjectModel(StaffTransferRequest.name)
    private readonly staffTransferRequestModel: Model<StaffTransferRequest>,
    @InjectModel(StaffNotification.name)
    private readonly staffNotificationModel: Model<StaffNotification>,
    @InjectModel(WorkSchedule.name)
    private readonly workScheduleModel: Model<WorkSchedule>,
    @InjectModel(ShiftSwapRequest.name)
    private readonly shiftSwapRequestModel: Model<ShiftSwapRequest>,
    @InjectModel(LeaveRequest.name)
    private readonly leaveRequestModel: Model<LeaveRequest>,
    @InjectConnection()
    private readonly connection: Connection,
    @Inject('INVENTORY_SERVICE')
    private readonly inventoryClient: ClientKafka,
    @Inject('AUTH_SERVICE')
    private readonly authClient: ClientKafka,
    @Optional()
    @Inject('ORDER_SERVICE')
    private readonly orderClient?: ClientKafka,
  ) { }

  /**
   * Hook chạy một lần khi module khởi động:
   * - Đăng ký các topic Kafka phản hồi từ inventory-service và orders-service.
   * - Khởi động bộ hẹn giờ xả Audit Log định kỳ mỗi 150ms.
   * - Kết nối lại Kafka với cơ chế retry (chờ Kafka broker sẵn sàng trong Docker).
   */
  async onModuleInit() {
    // Đăng ký lắng nghe kết quả trả về từ các topic của inventory-service
    this.inventoryClient.subscribeToResponseOf('inventory.medicine.get_by_id');
    this.inventoryClient.subscribeToResponseOf('inventory.medicine.get_by_ids');
    this.inventoryClient.subscribeToResponseOf('inventory.po.summary_by_branch');
    this.inventoryClient.subscribeToResponseOf('inventory.sale.rfm_aggregate_12m');
    this.inventoryClient.subscribeToResponseOf('inventory.batch.stats_by_branch');
    this.inventoryClient.subscribeToResponseOf('inventory.sale.revenue_by_staff');
    // Kết nối tới orders-service nếu module này được inject (tùy chọn)
    if (this.orderClient) {
      this.orderClient.subscribeToResponseOf('orders.summary_by_branch');
      this.orderClient.subscribeToResponseOf('orders.rfm.aggregate_12m');
      try {
        await this.orderClient.connect();
      } catch (err: any) {
        this.logger.warn(`Không thể kết nối Kafka orderClient trong UserService: ${err?.message}`);
      }
    }

    // Hẹn giờ xả Audit Log định kỳ mỗi 150ms để log không bị kẹt lâu trên RAM khi lưu lượng thấp
    this.flushInterval = setInterval(() => {
      this.flushLogs().catch((err) => this.logger.error('Error in periodic flushLogs', err));
    }, 150);

    // Thử kết nối Kafka tới INVENTORY_SERVICE tối đa 20 lần (mỗi lần cách nhau 3 giây)
    const retries = 20;
    const delay = 3000;
    for (let i = 0; i < retries; i++) {
      try {
        await this.inventoryClient.connect();
        this.logger.log('Successfully connected ClientKafka for INVENTORY_SERVICE');
        break; // Thoát vòng lặp nhưng vẫn tiếp tục chạy các bước khởi tạo phía dưới
      } catch (err: any) {
        if (i === retries - 1) {
          this.logger.error('Failed to connect to INVENTORY_SERVICE via Kafka after retries', err);
          throw err;
        }
        this.logger.warn(`Kafka INVENTORY_SERVICE connection attempt ${i + 1} failed. Retrying in ${delay}ms...`);
        try { await this.inventoryClient.close(); } catch (e) { }
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    // Đảm bảo đăng ký đầy đủ topic phản hồi và sẵn sàng gửi/nhận tin qua Kafka
    await subscribeToKafkaTopics(
      this.inventoryClient,
      [
        'inventory.medicine.get_by_id',
        'inventory.medicine.get_by_ids',
        'inventory.batch.stats_by_branch',
      ],
      60,
      3000,
    );
    this.logger.log('Successfully connected ClientKafka for INVENTORY_SERVICE');
  }

  /**
   * Hook chạy khi ứng dụng tắt (graceful shutdown):
   * - Hủy bộ hẹn giờ flushInterval để tránh rò rỉ tài nguyên.
   * - Ghi nốt toàn bộ Audit Log còn nằm trong RAM xuống MongoDB để không mất dữ liệu.
   */
  async onApplicationShutdown() {
    this.logger.log('UserService shutting down. Flushing remaining audit logs...');
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
    }
    await this.flushLogs();
  }


  async editProfile(userId: string, data: { fullName?: string; phone?: string; address?: string }) {
    this.logger.log(`Editing profile for user ${userId}`);

    const user = await this.userModel.findById(userId);
    if (!user) {
      return { error: true, message: 'Không tìm thấy tài khoản người dùng!', statusCode: 404 };
    }

    if (typeof data.fullName === 'string' && data.fullName.trim()) {
      user.fullName = data.fullName.trim();
    }
    if (data.phone !== undefined) {
      const cleanedPhone = String(data.phone || '').replace(/[\s.-]+/g, '').trim();
      if (!cleanedPhone) {
        user.phone = undefined;
      } else {
        const normalizedPhone = cleanedPhone.startsWith('+84') && cleanedPhone.length === 12
          ? `0${cleanedPhone.slice(3)}`
          : cleanedPhone.startsWith('84') && cleanedPhone.length === 11
            ? `0${cleanedPhone.slice(2)}`
            : cleanedPhone;
        if (!/^(03|05|07|08|09)\d{8}$/.test(normalizedPhone)) {
          return {
            error: true,
            statusCode: 400,
            message: 'Số điện thoại Việt Nam không hợp lệ (10 chữ số, đầu 03/05/07/08/09).',
          };
        }
        user.phone = normalizedPhone;
      }
    }
    if (data.address !== undefined) {
      user.address = String(data.address || '').trim();
    }

    try {
      await user.save();
    } catch (err: any) {
      if (err?.code === 11000) {
        return {
          error: true,
          statusCode: 409,
          message: 'Số điện thoại này đã được đăng ký cho tài khoản khác!',
        };
      }
      if (err?.name === 'ValidationError') {
        return {
          error: true,
          statusCode: 400,
          message: err.message || 'Thông tin hồ sơ không hợp lệ!',
        };
      }
      throw err;
    }

    // Đồng bộ hồ sơ an toàn (chỉ 3 trường fullName, phone, address) sang Auth Service (wdp301_auth)
    try {
      this.authClient.emit('auth.user.profile_updated', {
        userId: user._id.toString(),
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        address: user.address,
      });
    } catch (syncErr: any) {
      this.logger.warn(`Không thể bắn event auth.user.profile_updated: ${syncErr?.message}`);
    }

    const result = user.toObject();
    delete result.passwordHash;
    return result;
  }

  async changeAvatar(userId: string, avatarUrl: string) {
    this.logger.log(`Changing avatar for user ${userId}`);

    const user = await this.userModel.findById(userId);
    if (!user) {
      return { error: true, message: 'User not found', statusCode: 404 };
    }

    user.avatarUrl = avatarUrl;
    await user.save();

    const result = user.toObject();
    delete result.passwordHash;
    return result;
  }

  // --- CART OPERATIONS ---

  async getCart(userId: string) {
    this.logger.log(`Fetching cart for user ${userId}`);
    let cart = await this.cartModel.findOne({ userId }).exec();
    if (!cart) {
      cart = new this.cartModel({ userId, items: [] });
      await cart.save();
    }

    if (cart.items.length === 0) {
      return { items: [], totalQuantity: 0 };
    }

    const itemIds = cart.items.map((it) => it.medicineId);
    let medicineDetails: any[] = [];

    try {
      medicineDetails = await this.medicineModel.find({ _id: { $in: itemIds } }).lean().exec();
    } catch (dbErr: any) {
      this.logger.warn(`Direct DB medicine query failed, trying Kafka fallback: ${dbErr.message}`);
    }

    if (!medicineDetails || medicineDetails.length === 0) {
      try {
        const kafkaRes: any = await lastValueFrom(
          this.inventoryClient.send('inventory.medicine.get_by_ids', { ids: itemIds }).pipe(
            require('rxjs').timeout(3000)
          )
        );
        if (Array.isArray(kafkaRes)) {
          medicineDetails = kafkaRes;
        }
      } catch (err: any) {
        this.logger.error(`Failed to fetch medicine details via Kafka RPC: ${err.message}`);
      }
    }

    const medicineMap = new Map<string, any>(
      medicineDetails.map((med) => [med._id ? med._id.toString() : (med.id ? med.id.toString() : ''), med])
    );

    let hasHealed = false;
    const enrichedItems = [];

    for (const item of cart.items) {
      const med = medicineMap.get(item.medicineId);
      if (!med) {
        // Auto-healing: Medicine has been deleted from the catalog, so remove it from user's cart
        hasHealed = true;
        continue;
      }

      const currentStock = med.stock !== undefined ? med.stock : 999;
      let finalQty = item.quantity;

      // Cap quantity if it exceeds current stock
      if (finalQty > currentStock && currentStock > 0) {
        finalQty = currentStock;
        hasHealed = true;
      }

      let currentPrice = med.price || 0;
      if (med.priceTiers && med.priceTiers.length > 0) {
        const applicableTiers = [...med.priceTiers].sort((a: any, b: any) => b.minQuantity - a.minQuantity);
        for (const tier of applicableTiers) {
          if (finalQty >= tier.minQuantity) {
            currentPrice = tier.price;
            break;
          }
        }
      }

      const priceChanged = currentPrice !== item.addedPrice;

      enrichedItems.push({
        id: item.medicineId,
        name: med.name,
        active_ingredient: med.active_ingredient || '',
        category: med.category || 'Chưa phân loại',
        unit: med.unit || 'Viên',
        image: med.image || '',
        price: currentPrice,
        addedPrice: item.addedPrice || currentPrice,
        priceChanged,
        stock: currentStock,
        quantity: finalQty,
      });

      // Update quantity or pricing in the DB item if adjusted/healed
      item.quantity = finalQty;
    }

    // Filter out items with 0 quantity (out of stock/depleted items capped to 0) or deleted items
    const validItems = cart.items.filter((it) => {
      const med = medicineMap.get(it.medicineId);
      return med && it.quantity > 0;
    });

    if (hasHealed) {
      cart.items = validItems as any;
      await cart.save();
    }

    const totalQuantity = enrichedItems.reduce((sum, it) => sum + it.quantity, 0);

    return {
      items: enrichedItems,
      totalQuantity,
    };
  }

  async addToCart(userId: string, medicineId: string, quantity: number) {
    let medicine: any;

    try {
      medicine = await this.medicineModel.findById(medicineId).lean().exec();
    } catch (dbErr: any) {
      this.logger.warn(`Direct DB lookup for medicine ${medicineId} failed: ${dbErr.message}`);
    }

    if (!medicine) {
      try {
        if (this.inventoryClient && typeof this.inventoryClient.send === 'function') {
          medicine = await lastValueFrom(
            this.inventoryClient.send('inventory.medicine.get_by_id', { id: medicineId }).pipe(
              require('rxjs').timeout(3000)
            )
          );
        }
      } catch (err: any) {
        this.logger.error(`[addToCart] Error calling inventory.medicine.get_by_id for ID ${medicineId}: ${err.message}`);
      }
    }

    if (!medicine) {
      return { error: true, message: 'Thuốc không tồn tại hoặc đã ngừng kinh doanh', statusCode: 404 };
    }

    // Tuân thủ quy định Bộ Y Tế & GPP: Tuyệt đối cấm đặt mua trực tuyến thuốc kê đơn (Rx)
    const isRx = Boolean(
      medicine.prescription_status === 1 ||
      medicine.prescriptionStatus === 1 ||
      medicine.is_prescription === true ||
      medicine.isPrescription === true ||
      medicine.drug_classification === 'PRESCRIPTION' ||
      medicine.drug_classification === 'PRESCRIPTION_ANTIBIOTIC' ||
      medicine.drugClassification === 'PRESCRIPTION' ||
      medicine.drugClassification === 'PRESCRIPTION_ANTIBIOTIC'
    );

    if (isRx) {
      return {
        error: true,
        message: 'Thuốc kê đơn (Rx) không được phép đặt mua trực tuyến theo quy định của Bộ Y Tế. Quý khách vui lòng mua trực tiếp tại quầy thuốc.',
        statusCode: 400,
      };
    }

    const currentStock = medicine.stock !== undefined ? medicine.stock : 999;
    if (currentStock <= 0) {
      return { error: true, message: 'Thuốc hiện tại đã hết hàng. Vui lòng chọn sản phẩm khác.', statusCode: 400 };
    }

    let cart = await this.cartModel.findOne({ userId }).exec();
    if (!cart) {
      cart = new this.cartModel({ userId, items: [] });
    }

    const existingIndex = cart.items.findIndex((it) => it.medicineId === medicineId);
    if (existingIndex > -1) {
      const newQty = cart.items[existingIndex].quantity + quantity;
      if (newQty > currentStock && currentStock > 0) {
        return { error: true, message: `Chỉ còn ${currentStock} sản phẩm khả dụng trong kho!`, statusCode: 400 };
      }
      cart.items[existingIndex].quantity = newQty;

      // Update addedPrice to reflect new tiered price if applicable
      let currentPrice = medicine.price;
      if (medicine.priceTiers && medicine.priceTiers.length > 0) {
        const applicableTiers = [...medicine.priceTiers].sort((a: any, b: any) => b.minQuantity - a.minQuantity);
        for (const tier of applicableTiers) {
          if (newQty >= tier.minQuantity) {
            currentPrice = tier.price;
            break;
          }
        }
      }
      cart.items[existingIndex].addedPrice = currentPrice;

    } else {
      if (quantity > currentStock && currentStock > 0) {
        return { error: true, message: `Chỉ còn ${currentStock} sản phẩm khả dụng trong kho!`, statusCode: 400 };
      }

      let initialPrice = medicine.price;
      if (medicine.priceTiers && medicine.priceTiers.length > 0) {
        const applicableTiers = [...medicine.priceTiers].sort((a: any, b: any) => b.minQuantity - a.minQuantity);
        for (const tier of applicableTiers) {
          if (quantity >= tier.minQuantity) {
            initialPrice = tier.price;
            break;
          }
        }
      }

      cart.items.push({
        medicineId,
        quantity,
        addedPrice: initialPrice,
      } as any);
    }

    await cart.save();
    return { success: true, message: 'Thêm vào giỏ hàng thành công!' };
  }

  async updateCartItem(userId: string, medicineId: string, quantity: number) {
    this.logger.log(`Updating quantity for medicine ${medicineId} in cart for user ${userId} to ${quantity}`);
    const cart = await this.cartModel.findOne({ userId }).exec();
    if (!cart) {
      return { error: true, message: 'Giỏ hàng không tồn tại', statusCode: 404 };
    }

    const existingIndex = cart.items.findIndex((it) => it.medicineId === medicineId);
    if (existingIndex === -1) {
      return { error: true, message: 'Thuốc không có trong giỏ hàng', statusCode: 404 };
    }

    if (quantity <= 0) {
      cart.items.splice(existingIndex, 1);
      await cart.save();
      return { success: true, message: 'Đã xóa sản phẩm khỏi giỏ hàng' };
    }

    let medicine: any;
    try {
      medicine = await this.medicineModel.findById(medicineId).lean().exec();
    } catch {
      // Fallback
    }

    if (!medicine) {
      try {
        if (this.inventoryClient && typeof this.inventoryClient.send === 'function') {
          medicine = await lastValueFrom(
            this.inventoryClient.send('inventory.medicine.get_by_id', { id: medicineId }).pipe(
              require('rxjs').timeout(3000)
            )
          );
        }
      } catch (err: any) {
        // Continue with existing cart state
      }
    }

    const currentStock = medicine && medicine.stock !== undefined ? medicine.stock : 999;
    if (quantity > currentStock && currentStock > 0) {
      return { error: true, message: `Chỉ còn ${currentStock} sản phẩm khả dụng trong kho!`, statusCode: 400 };
    }

    cart.items[existingIndex].quantity = quantity;

    // Update addedPrice to reflect new tiered price if applicable
    if (medicine) {
      let currentPrice = medicine.price;
      if (medicine.priceTiers && medicine.priceTiers.length > 0) {
        const applicableTiers = [...medicine.priceTiers].sort((a: any, b: any) => b.minQuantity - a.minQuantity);
        for (const tier of applicableTiers) {
          if (quantity >= tier.minQuantity) {
            currentPrice = tier.price;
            break;
          }
        }
      }
      cart.items[existingIndex].addedPrice = currentPrice;
    }

    await cart.save();
    return { success: true, message: 'Cập nhật số lượng giỏ hàng thành công!' };
  }

  async deleteCartItem(userId: string, medicineId: string) {
    this.logger.log(`Deleting medicine ${medicineId} from cart for user ${userId}`);
    const cart = await this.cartModel.findOne({ userId }).exec();
    if (!cart) {
      return { error: true, message: 'Giỏ hàng không tồn tại', statusCode: 404 };
    }

    cart.items = cart.items.filter((it) => it.medicineId !== medicineId) as any;
    await cart.save();
    return { success: true, message: 'Đã xóa sản phẩm khỏi giỏ hàng' };
  }

  async clearCart(userId: string) {
    this.logger.log(`Clearing cart for user ${userId}`);
    const cart = await this.cartModel.findOne({ userId }).exec();
    if (cart) {
      cart.items = [];
      await cart.save();
    }
    return { success: true, message: 'Làm trống giỏ hàng thành công!' };
  }

  // =========================================================================
  // WISHLIST OPERATIONS (Quản lý danh sách sản phẩm yêu thích)
  // =========================================================================

  /**
   * Lấy danh sách sản phẩm yêu thích của người dùng (kèm chi tiết thuốc và tự động dọn rác)
   * @param userId ID định danh người dùng
   */
  async getWishlist(userId: string) {
    this.logger.log(`[Wishlist] Lấy danh sách yêu thích cho người dùng: ${userId}`);
    if (!userId) {
      return { items: [], totalCount: 0 };
    }

    let wishlist = await this.wishlistModel.findOne({ userId }).exec();
    if (!wishlist) {
      wishlist = new this.wishlistModel({ userId, items: [] });
      await wishlist.save();
    }

    if (!wishlist.items || wishlist.items.length === 0) {
      return { items: [], totalCount: 0 };
    }

    const itemIds = wishlist.items.map((it) => it.medicineId);
    let medicineDetails: any[] = [];

    // 1. Ưu tiên truy vấn trực tiếp từ MongoDB thông qua Model Medicine
    try {
      medicineDetails = await this.medicineModel.find({ _id: { $in: itemIds } }).lean().exec();
    } catch (dbErr: any) {
      this.logger.warn(`[Wishlist] Truy vấn trực tiếp DB thất bại, fallback sang Kafka RPC: ${dbErr.message}`);
    }

    // 2. Dự phòng: Gửi yêu cầu qua Kafka RPC nếu không tìm thấy trong database nội bộ
    if (!medicineDetails || medicineDetails.length === 0) {
      try {
        const kafkaRes: any = await lastValueFrom(
          this.inventoryClient.send('inventory.medicine.get_by_ids', { ids: itemIds }).pipe(
            require('rxjs').timeout(3000)
          )
        );
        if (Array.isArray(kafkaRes)) {
          medicineDetails = kafkaRes;
        }
      } catch (err: any) {
        this.logger.error(`[Wishlist] Lỗi gọi Kafka topic inventory.medicine.get_by_ids: ${err.message}`);
      }
    }

    // Tạo Map tra cứu thuốc theo ID để tối ưu tốc độ map O(1)
    const medicineMap = new Map<string, any>(
      medicineDetails.map((med) => [med._id ? med._id.toString() : (med.id ? med.id.toString() : ''), med])
    );

    let hasHealed = false;
    const enrichedItems = [];

    for (const item of wishlist.items) {
      const med = medicineMap.get(item.medicineId);
      if (!med) {
        // Tự động dọn rác (Auto-healing): Thuốc đã bị xóa khỏi danh mục sản phẩm của hệ thống
        hasHealed = true;
        continue;
      }

      enrichedItems.push({
        id: item.medicineId,
        _id: item.medicineId,
        name: med.name,
        active_ingredient: med.active_ingredient || '',
        category: med.category || 'Dược phẩm',
        unit: med.unit || 'Hộp',
        image: med.image || '',
        price: med.price || 0,
        stock: med.stock !== undefined ? med.stock : 999,
        dosage_form: med.dosage_form || '',
        registration_number: med.registration_number || '',
        description: med.description || '',
        prescription_required: med.prescription_required || false,
        addedAt: item.addedAt || new Date(),
      });
    }

    // Cập nhật lại cơ sở dữ liệu nếu có thuốc bị xóa khỏi hệ thống
    if (hasHealed) {
      wishlist.items = wishlist.items.filter((it) => medicineMap.has(it.medicineId)) as any;
      await wishlist.save();
    }

    return {
      items: enrichedItems,
      totalCount: enrichedItems.length,
    };
  }

  /**
   * Thêm sản phẩm vào danh sách yêu thích
   * @param userId ID định danh người dùng
   * @param medicineId ID sản phẩm thuốc
   */
  async addToWishlist(userId: string, medicineId: string) {
    this.logger.log(`[Wishlist] Người dùng ${userId} thêm thuốc ${medicineId} vào yêu thích`);
    if (!userId || !medicineId) {
      return { error: true, message: 'Dữ liệu không hợp lệ (thiếu userId hoặc medicineId)', statusCode: 400 };
    }

    // 1. Kiểm tra sản phẩm có tồn tại và còn kinh doanh hay không
    let medicine: any;
    try {
      medicine = await this.medicineModel.findById(medicineId).lean().exec();
    } catch (dbErr: any) {
      this.logger.warn(`[Wishlist] Truy vấn DB kiểm tra thuốc thất bại: ${dbErr.message}`);
    }

    if (!medicine) {
      try {
        if (this.inventoryClient && typeof this.inventoryClient.send === 'function') {
          medicine = await lastValueFrom(
            this.inventoryClient.send('inventory.medicine.get_by_id', { id: medicineId }).pipe(
              require('rxjs').timeout(3000)
            )
          );
        }
      } catch (err: any) {
        this.logger.error(`[Wishlist] Không thể lấy thông tin thuốc qua Kafka: ${err.message}`);
      }
    }

    if (!medicine) {
      return { error: true, message: 'Sản phẩm thuốc không tồn tại hoặc đã ngừng kinh doanh', statusCode: 404 };
    }

    // 2. Tìm hoặc khởi tạo danh sách yêu thích
    let wishlist = await this.wishlistModel.findOne({ userId }).exec();
    if (!wishlist) {
      wishlist = new this.wishlistModel({ userId, items: [] });
    }

    // 3. Kiểm tra tính trùng lặp (Idempotent)
    const exists = wishlist.items.some((it) => it.medicineId === medicineId);
    if (exists) {
      return {
        success: true,
        alreadyExists: true,
        message: 'Sản phẩm đã nằm trong danh sách yêu thích của bạn',
        totalCount: wishlist.items.length,
      };
    }

    wishlist.items.push({ medicineId, addedAt: new Date() } as any);
    await wishlist.save();

    return {
      success: true,
      message: 'Đã thêm sản phẩm vào danh sách yêu thích thành công',
      totalCount: wishlist.items.length,
    };
  }

  /**
   * Xóa một sản phẩm khỏi danh sách yêu thích
   * @param userId ID người dùng
   * @param medicineId ID sản phẩm thuốc cần xóa
   */
  async removeFromWishlist(userId: string, medicineId: string) {
    this.logger.log(`[Wishlist] Người dùng ${userId} xóa thuốc ${medicineId} khỏi yêu thích`);
    if (!userId || !medicineId) {
      return { error: true, message: 'Dữ liệu không hợp lệ', statusCode: 400 };
    }

    const wishlist = await this.wishlistModel.findOne({ userId }).exec();
    if (!wishlist) {
      return { success: true, message: 'Đã xóa sản phẩm khỏi danh sách yêu thích', totalCount: 0 };
    }

    wishlist.items = wishlist.items.filter((it) => it.medicineId !== medicineId) as any;
    await wishlist.save();

    return {
      success: true,
      message: 'Đã xóa sản phẩm khỏi danh sách yêu thích',
      totalCount: wishlist.items.length,
    };
  }

  /**
   * Dọn sạch toàn bộ sản phẩm trong danh sách yêu thích của người dùng
   * @param userId ID người dùng
   */
  async clearWishlist(userId: string) {
    this.logger.log(`[Wishlist] Dọn sạch danh sách yêu thích của người dùng ${userId}`);
    if (!userId) {
      return { error: true, message: 'Thiếu thông tin người dùng', statusCode: 400 };
    }

    const wishlist = await this.wishlistModel.findOne({ userId }).exec();
    if (wishlist) {
      wishlist.items = [];
      await wishlist.save();
    }

    return {
      success: true,
      message: 'Đã làm trống danh sách sản phẩm yêu thích thành công!',
      totalCount: 0,
    };
  }

  getMemberTier(accumulatedPoints: number): { name: string; multiplier: number } {
    if (accumulatedPoints >= 10000) return { name: 'Diamond', multiplier: 2.0 };
    if (accumulatedPoints >= 5000) return { name: 'Gold', multiplier: 1.5 };
    if (accumulatedPoints >= 1000) return { name: 'Silver', multiplier: 1.2 };
    return { name: 'Bronze', multiplier: 1.0 };
  }

  async getLoyaltyInfo(userId: string) {
    this.logger.log(`Getting loyalty info for user ${userId}`);
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new RpcException({ message: 'Mã người dùng không hợp lệ', statusCode: 400 });
    }

    try {
      const user = await this.userModel.findById(userId);
      if (!user) {
        throw new RpcException({ message: 'User not found', statusCode: 404 });
      }
      const accPoints = user.accumulatedPoints || 0;
      const currentPoints = user.points || 0;
      const tierInfo = this.getMemberTier(accPoints);

      return {
        userId: user._id.toString(),
        fullName: user.fullName,
        phone: user.phone || '',
        email: user.email,
        points: currentPoints,
        accumulatedPoints: accPoints,
        tier: tierInfo.name,
        multiplier: tierInfo.multiplier,
        conversionRate: 1, // 1 point = 1 VND
      };
    } catch (err: any) {
      if (err instanceof RpcException) throw err;
      this.logger.error(`Lỗi khi lấy thông tin tích lũy của user ${userId}: ${err.message}`, err.stack);
      throw new RpcException({
        message: err.message || 'Lỗi hệ thống khi lấy thông tin điểm tích lũy',
        statusCode: 500,
      });
    }
  }

  async lookupLoyaltyByPhone(phone: string) {
    this.logger.log(`Looking up loyalty for phone ${phone}`);
    const user = await this.userModel.findOne({ phone }).exec();
    if (!user) {
      return { error: true, message: 'Khách hàng chưa đăng ký thành viên', statusCode: 404 };
    }
    const accPoints = user.accumulatedPoints || 0;
    const currentPoints = user.points || 0;
    const tierInfo = this.getMemberTier(accPoints);

    return {
      userId: user._id.toString(),
      fullName: user.fullName,
      phone: user.phone,
      email: user.email,
      points: currentPoints,
      accumulatedPoints: accPoints,
      tier: tierInfo.name,
      multiplier: tierInfo.multiplier,
      conversionRate: 1,
      // Hồ sơ y khoa & tiền sử dị ứng theo chuẩn UC-107 (đã giải mã + kiểm tra toàn vẹn)
      ...this.buildDecryptedClinicalProfile(user),
    };
  }

  /**
   * Giải mã hồ sơ y khoa & lịch sử chỉnh sửa từ document MongoDB, đồng thời kiểm tra HMAC toàn vẹn.
   * Fail-safe y tế: nếu chữ ký toàn vẹn không khớp vẫn trả dữ liệu kèm integrityVerified=false
   * và ghi log cảnh báo để dược sĩ không bị mất thông tin dị ứng khi tư vấn.
   */
  private buildDecryptedClinicalProfile(user: any) {
    const userId = user?._id ? user._id.toString() : '';
    const decrypted = {
      allergies: decryptMedicalArray(user.allergies),
      allergicMedicines: decryptMedicalArray(user.allergicMedicines),
      allergicIngredients: decryptMedicalArray(user.allergicIngredients),
      chronicConditions: decryptMedicalArray(user.chronicConditions),
      bloodType: decryptMedicalString(user.bloodType),
      medicalNotes: decryptMedicalString(user.medicalNotes),
    };

    const integrityVerified = verifyClinicalProfileHash(
      userId,
      decrypted,
      user.clinicalProfileIntegrityHash,
    );
    if (integrityVerified === false) {
      this.logger.error(
        `[SECURITY] Phát hiện hồ sơ y khoa có dấu hiệu chỉnh sửa trái phép ngoài DB: userId=${userId}`,
      );
    }

    const decryptedHistory = Array.isArray(user.clinicalProfileHistory)
      ? [...user.clinicalProfileHistory]
          .slice(-20)
          .reverse()
          .map((entry: any) => ({
            ...entry,
            previous: decryptClinicalSnapshot(entry?.previous),
            next: decryptClinicalSnapshot(entry?.next),
          }))
      : [];

    return {
      ...decrypted,
      hasCompletedHealthOnboarding: user.hasCompletedHealthOnboarding || false,
      integrityVerified,
      encryptionVersion: user.clinicalProfileEncryptionVersion || null,
      clinicalProfileHistory: decryptedHistory,
    };
  }

  /**
   * Lấy chi tiết hồ sơ bệnh án & tiền sử y khoa theo User ID (dành cho người dùng tự xem)
   */
  async getClinicalProfileByUserId(userId: string) {
    this.logger.log(`Lấy hồ sơ bệnh án theo userId=${userId}`);
    const user = await this.userModel.findById(userId).exec();
    if (!user) {
      return { error: true, message: 'Không tìm thấy hồ sơ người dùng', statusCode: 404 };
    }
    const accPoints = user.accumulatedPoints || 0;
    const currentPoints = user.points || 0;
    const tierInfo = this.getMemberTier(accPoints);

    return {
      userId: user._id.toString(),
      fullName: user.fullName,
      phone: user.phone,
      email: user.email,
      points: currentPoints,
      accumulatedPoints: accPoints,
      tier: tierInfo.name,
      ...this.buildDecryptedClinicalProfile(user),
    };
  }

  /**
   * Cập nhật hồ sơ bệnh án, tiền sử dị ứng & bệnh nền (dành cho Khách hàng & Dược sĩ).
   * Tự động lưu lịch sử thay đổi before/after để không bao giờ mất dấu vết dị ứng cũ.
   */
  async updateClinicalProfile(data: {
    phone?: string;
    userId?: string;
    allergies?: string[];
    allergicMedicines?: string[];
    allergicIngredients?: string[];
    chronicConditions?: string[];
    bloodType?: string;
    medicalNotes?: string;
    hasCompletedHealthOnboarding?: boolean;
    source?: string;
    reason?: string;
    updatedBy?: {
      userId?: string;
      name?: string;
      role?: string;
      branchId?: string;
    };
  }) {
    this.logger.log(`Cập nhật hồ sơ bệnh án: phone=${data.phone}, userId=${data.userId}`);
    let user;
    if (data.userId) {
      user = await this.userModel.findById(data.userId).exec();
    } else if (data.phone) {
      user = await this.userModel.findOne({ phone: data.phone.trim() }).exec();
    }

    if (!user) {
      return { error: true, message: 'Không tìm thấy hồ sơ người dùng để cập nhật bệnh án', statusCode: 404 };
    }

    // Giải mã giá trị hiện tại trước khi so sánh để tránh ghi lịch sử sai do lệch ciphertext vs plaintext
    const currentPlain: Record<string, any> = {
      allergies: decryptMedicalArray(user.allergies),
      allergicMedicines: decryptMedicalArray(user.allergicMedicines),
      allergicIngredients: decryptMedicalArray(user.allergicIngredients),
      chronicConditions: decryptMedicalArray(user.chronicConditions),
      bloodType: decryptMedicalString(user.bloodType),
      medicalNotes: decryptMedicalString(user.medicalNotes),
    };

    // Lưu vết before/after cho từng trường y khoa có thay đổi thực tế
    const trackedFields = [
      'allergies',
      'allergicMedicines',
      'allergicIngredients',
      'chronicConditions',
      'bloodType',
      'medicalNotes',
    ] as const;

    const previous: Record<string, any> = {};
    const next: Record<string, any> = {};
    const changedFields: string[] = [];

    for (const field of trackedFields) {
      if (data[field] === undefined) continue;
      const oldVal = Array.isArray(currentPlain[field])
        ? [...currentPlain[field]]
        : (currentPlain[field] ?? null);
      const newVal = Array.isArray(data[field])
        ? [...(data[field] as string[])]
        : (data[field] ?? null);
      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        previous[field] = oldVal;
        next[field] = newVal;
        changedFields.push(field);
      }
    }

    // Tổng hợp hồ sơ dạng rõ sau khi cập nhật
    const nextPlain = {
      allergies: data.allergies !== undefined ? data.allergies : currentPlain.allergies,
      allergicMedicines:
        data.allergicMedicines !== undefined
          ? data.allergicMedicines
          : currentPlain.allergicMedicines,
      allergicIngredients:
        data.allergicIngredients !== undefined
          ? data.allergicIngredients
          : currentPlain.allergicIngredients,
      chronicConditions:
        data.chronicConditions !== undefined
          ? data.chronicConditions
          : currentPlain.chronicConditions,
      bloodType: data.bloodType !== undefined ? data.bloodType : currentPlain.bloodType,
      medicalNotes: data.medicalNotes !== undefined ? data.medicalNotes : currentPlain.medicalNotes,
    };

    // Mã hóa 2 chiều (AES-256-GCM) toàn bộ 6 trường y khoa trước khi lưu DB
    user.allergies = encryptMedicalArray(nextPlain.allergies);
    user.allergicMedicines = encryptMedicalArray(nextPlain.allergicMedicines);
    user.allergicIngredients = encryptMedicalArray(nextPlain.allergicIngredients);
    user.chronicConditions = encryptMedicalArray(nextPlain.chronicConditions);
    user.bloodType = encryptMedicalString(nextPlain.bloodType);
    user.medicalNotes = encryptMedicalString(nextPlain.medicalNotes);

    // Gắn mã băm toàn vẹn HMAC-SHA256 (ràng buộc theo userId) và phiên bản mã hóa
    const userIdStr = user._id.toString();
    user.clinicalProfileIntegrityHash = computeClinicalProfileHash(userIdStr, nextPlain);
    user.clinicalProfileEncryptionVersion = MEDICAL_ENCRYPTION_VERSION;

    // Ghi thêm bản ghi lịch sử chỉnh sửa (chỉ append, mã hóa luôn previous/next, giữ rõ updatedBy ai chỉnh sửa)
    if (changedFields.length > 0) {
      const existingHistory = Array.isArray(user.clinicalProfileHistory)
        ? [...user.clinicalProfileHistory]
        : [];
      existingHistory.push({
        updatedAt: new Date(),
        updatedBy: data.updatedBy || { role: 'unknown' },
        source: data.source || 'UNKNOWN',
        reason: data.reason || '',
        changedFields,
        previous: encryptClinicalSnapshot(previous),
        next: encryptClinicalSnapshot(next),
      });
      user.clinicalProfileHistory = existingHistory;
    }

    // Cập nhật trạng thái hoàn thành onboarding y tế
    if (data.hasCompletedHealthOnboarding !== undefined) {
      user.hasCompletedHealthOnboarding = data.hasCompletedHealthOnboarding;
    } else {
      user.hasCompletedHealthOnboarding = true; // Mặc định khi lưu hồ sơ thì đánh dấu đã hoàn thành
    }

    await user.save();

    return {
      success: true,
      userId: userIdStr,
      fullName: user.fullName,
      phone: user.phone,
      email: user.email,
      ...this.buildDecryptedClinicalProfile(user),
    };
  }

  async updatePoints(data: { phone?: string; userId?: string; pointsDelta: number; accumulatedDelta?: number; operationKey?: string }) {
    this.logger.log(`Updating points: phone=${data.phone}, userId=${data.userId}, delta=${data.pointsDelta}`);
    let user;
    if (data.userId) {
      user = await this.userModel.findById(data.userId);
    } else if (data.phone) {
      user = await this.userModel.findOne({ phone: data.phone });
    }

    if (!user) {
      return { error: true, message: 'User not found', statusCode: 404 };
    }

    const delta = Number(data.pointsDelta);
    if (!Number.isFinite(delta)) {
      throw new RpcException({ message: 'Biến động điểm phải là số hợp lệ', statusCode: 400 });
    }
    const filter: any = { _id: user._id };
    if (delta < 0) filter.points = { $gte: -delta };
    if (data.operationKey) filter.loyaltyOperationKeys = { $ne: data.operationKey };
    const increments: any = { points: delta };
    if (Number(data.accumulatedDelta) > 0) increments.accumulatedPoints = Number(data.accumulatedDelta);
    const update: any = { $inc: increments };
    if (data.operationKey) update.$addToSet = { loyaltyOperationKeys: data.operationKey };
    const originalUser = user;
    user = await this.userModel.findOneAndUpdate(filter, update, { new: true }).exec();
    if (!user) {
      if (data.operationKey) {
        const alreadyApplied = await this.userModel.findOne({
          _id: originalUser._id,
          loyaltyOperationKeys: data.operationKey,
        }).exec();
        if (alreadyApplied) {
          return { success: true, duplicate: true, points: alreadyApplied.points, accumulatedPoints: alreadyApplied.accumulatedPoints, tier: alreadyApplied.tier };
        }
      }
      throw new RpcException({ message: 'Không đủ điểm tích lũy để thực hiện giao dịch', statusCode: 409 });
    }
    const tierInfo = this.getMemberTier(user.accumulatedPoints || 0);
    await this.userModel.updateOne({ _id: user._id }, { $set: { tier: tierInfo.name } }).exec();
    return {
      success: true,
      points: user.points,
      accumulatedPoints: user.accumulatedPoints,
      tier: tierInfo.name,
      multiplier: tierInfo.multiplier,
    };
  }

  // --- AUDIT LOG OPERATIONS ---

  async createAuditLog(data: any) {
    // Calculate approximate size of document in bytes for the 5MB memory limit
    const jsonStr = JSON.stringify(data);
    const sizeBytes = Buffer.byteLength(jsonStr);

    this.logBuffer.push(data);
    this.currentBufferBytes += sizeBytes;

    // Flush immediately if either constraint is met: 50 logs OR 5MB of buffer size
    if (this.logBuffer.length >= this.bufferSizeLimit || this.currentBufferBytes >= this.bufferBytesLimit) {
      this.logger.log(`Audit log buffer limits hit (Size: ${this.logBuffer.length}, Bytes: ${this.currentBufferBytes}). Flushing now.`);
      this.flushLogs().catch((err) => this.logger.error('Error during immediate flushLogs', err));
    }

    return { success: true };
  }

  async flushLogs() {
    if (this.logBuffer.length === 0) {
      return;
    }

    // Shallow copy buffer and reset state
    const logsToWrite = [...this.logBuffer];
    this.logBuffer = [];
    this.currentBufferBytes = 0;

    try {
      // Map logs to bulkWrite insertOne operations
      const bulkOps = logsToWrite.map((log) => ({
        insertOne: {
          document: log,
        },
      }));

      const startTime = Date.now();
      // ordered: false skips duplicates (Unique Index constraints) and writes other unique items
      const result = await this.auditLogModel.bulkWrite(bulkOps, { ordered: false });
      const duration = Date.now() - startTime;

      this.logger.log(`Successfully bulk-wrote ${result.insertedCount} audit logs (Duration: ${duration}ms).`);
    } catch (err: any) {
      // Catch and ignore expected Duplicate Key warnings since they represent idempotency blocks
      this.logger.warn(`Bulk write completed with skipped items (e.g. duplicate key blocks). Details: ${err.message}`);
    }

    // Broadcast the batch of successfully saved logs to audit.persisted Kafka topic
    try {
      this.inventoryClient.emit('audit.persisted', logsToWrite);
    } catch (emitErr: any) {
      this.logger.error('Failed to emit audit.persisted events to Kafka', emitErr);
    }
  }

  async listAuditLogs(query: { page?: number; limit?: number; search?: string; role?: string; module?: string; eventType?: string; severity?: string; status?: string; afterEventId?: string }) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 50;
    const skip = (page - 1) * limit;

    const filter: any = {};

    // Exact filters
    if (query.role) filter.role = query.role;
    if (query.eventType) filter.eventType = query.eventType;
    if (query.severity) filter.severity = query.severity;
    if (query.status) filter.status = query.status;

    // Support module scope filtering (array or single string)
    if (query.module) {
      if (query.module.includes(',')) {
        filter.module = { $in: query.module.split(',') };
      } else {
        filter.module = query.module;
      }
    }

    // High performance text index search (removes slow regex matching)
    if (query.search) {
      filter.$text = { $search: query.search };
    }

    // Support cursor-based catch up query after a specific log event
    if (query.afterEventId) {
      const referenceLog = await this.auditLogModel.findOne({ auditEventId: query.afterEventId }).exec();
      if (referenceLog) {
        filter._id = { $gt: referenceLog._id };
      }
    }

    try {
      const total = await this.auditLogModel.countDocuments(filter).exec();
      const items = await this.auditLogModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec();

      return { items, total, page, limit };
    } catch (err: any) {
      this.logger.error('Failed to list audit logs', err);
      return { error: true, message: err.message };
    }
  }

  async exportAuditLogs(query: any) {
    const jobId = randomUUID();

    // Initialize background export job
    this.exportJobs.set(jobId, {
      id: jobId,
      status: 'PENDING',
      createdAt: new Date(),
    });

    // Run export in background (non-blocking)
    this.runExportJob(jobId, query).catch((err) => {
      this.logger.error(`Export Job ${jobId} failed`, err);
    });

    return { jobId, status: 'PENDING' };
  }

  async getExportJobStatus(jobId: string): Promise<ExportJobStatusDto> {
    const job = this.exportJobs.get(jobId);
    if (!job) {
      throw new RpcException({ message: 'Export job not found', statusCode: 404 });
    }
    return job;
  }

  private async runExportJob(jobId: string, query: any) {
    const job = this.exportJobs.get(jobId);
    if (!job) return;

    job.status = 'PROCESSING';
    this.logger.log(`Starting export job ${jobId}`);

    const filter: any = {};
    if (query.role) filter.role = query.role;
    if (query.eventType) filter.eventType = query.eventType;
    if (query.severity) filter.severity = query.severity;
    if (query.status) filter.status = query.status;
    if (query.module) {
      if (query.module.includes(',')) {
        filter.module = { $in: query.module.split(',') };
      } else {
        filter.module = query.module;
      }
    }
    if (query.search) {
      filter.$text = { $search: query.search };
    }

    // Exclude large payload and before/after fields from exports for optimal file sizing
    const cursor = this.auditLogModel.find(filter)
      .select('-payload -diff')
      .sort({ createdAt: -1 })
      .cursor();

    const tempDir = path.resolve(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const filename = `audit-export-${jobId}.csv.gz`;
    const filePath = path.join(tempDir, filename);

    const writeStream = fs.createWriteStream(filePath);
    const gzip = zlib.createGzip();

    gzip.pipe(writeStream);

    // CSV Headers
    const headers = [
      'Time (UTC)',
      'Correlation ID',
      'Request ID',
      'Session ID',
      'User Email',
      'Role',
      'Module',
      'Action Code',
      'Action Name',
      'Event Type',
      'Entity Type',
      'Entity ID',
      'Entity Name',
      'Version',
      'Status',
      'Severity',
      'IP Address',
      'Browser',
      'OS',
      'Device',
      'Summary'
    ].join(',') + '\n';

    gzip.write(headers);

    let count = 0;
    try {
      for (let doc = await cursor.next(); doc != null; doc = await cursor.next()) {
        const row = [
          doc.createdAt ? doc.createdAt.toISOString() : '',
          doc.correlationId || '',
          doc.requestId || '',
          doc.sessionId || '',
          doc.username || '',
          doc.role || '',
          doc.module || '',
          doc.actionCode || '',
          doc.actionName || '',
          doc.eventType || '',
          doc.entityType || '',
          doc.entityId || '',
          doc.entityName || '',
          doc.entityVersion != null ? String(doc.entityVersion) : '',
          doc.status || '',
          doc.severity || '',
          doc.ip || '',
          doc.browser || '',
          doc.os || '',
          doc.device || '',
          doc.summary || ''
        ];

        // Format CSV Row with RFC 4180 escaping
        const escapedRow = row.map((val) => {
          const str = String(val);
          if (str.includes(',') || str.includes('"') || str.includes('\n')) {
            return '"' + str.replace(/"/g, '--') + '"'; // sanitize quotes
          }
          return str;
        }).join(',') + '\n';

        gzip.write(escapedRow);
        count++;
      }

      gzip.end();

      await new Promise<void>((resolve, reject) => {
        writeStream.on('finish', () => resolve());
        writeStream.on('error', (err) => reject(err));
      });

      job.status = 'COMPLETED';
      job.filename = filename;
      job.totalRecords = count;
      this.logger.log(`Export job ${jobId} finished successfully. Wrote ${count} records.`);
    } catch (err: any) {
      this.logger.error(`Error processing export job ${jobId}`, err);
      job.status = 'FAILED';
      job.error = err.message;
      try {
        gzip.end();
        writeStream.end();
      } catch (e) { }
    }
  }

  // --- ADMIN EMPLOYEE MANAGEMENT ---

  async createEmployee(data: any) {
    this.logger.log(`Creating new employee: ${data.email}, phone: ${data.phone}, requesterRole: ${data.requesterRole}`);
    const existing = await this.userModel.findOne({ email: data.email }).exec();
    if (existing) {
      return { error: true, message: 'Email đã tồn tại', statusCode: 409 };
    }

    // Validate unique phone number if provided
    if (data.phone) {
      const existingPhone = await this.userModel.findOne({ phone: data.phone.trim() }).exec();
      if (existingPhone) {
        return { error: true, message: 'Số điện thoại đã tồn tại', statusCode: 409 };
      }
    }

    // Kiểm tra quyền deny-by-default và chặn nâng quyền admin/director từ người gọi không phải admin
    const reqRole = String(data.requesterRole || '').toLowerCase();
    if (!['admin', 'director', 'branch'].includes(reqRole)) {
      return { error: true, message: 'Không có thẩm quyền tạo tài khoản nhân sự', statusCode: 403 };
    }
    const targetRole = String(data.role || '').toLowerCase();
    if (reqRole !== 'admin' && ['admin', 'director'].includes(targetRole)) {
      return { error: true, message: 'Không có quyền tạo tài khoản admin hoặc director', statusCode: 403 };
    }
    // Ràng buộc phân quyền: Quản lý chi nhánh chỉ được tạo Dược sĩ cho cơ sở của mình
    if (reqRole === 'branch') {
      if (!data.requesterBranchId) {
        return { error: true, message: 'Tài khoản quản lý không có thông tin chi nhánh', statusCode: 403 };
      }
      data.branchId = data.requesterBranchId;
      data.role = 'pharmacist';
    }

    const rawPassword = data.password && data.password.trim().length > 0 ? data.password.trim() : randomUUID().replace(/-/g, '').slice(0, 16);
    const passwordHash = await bcrypt.hash(rawPassword, 12);

    const newUser = new this.userModel({
      email: data.email,
      phone: data.phone?.trim() || undefined,
      passwordHash,
      fullName: data.fullName,
      role: data.role,
      branchId: data.branchId || null,
      isActive: true,       // Quản lý cơ sở chịu trách nhiệm cao nhất, nhân viên kích hoạt hoạt động ngay
      isEmailVerified: true,
      isApproved: 'approved',
    });

    await newUser.save();

    // Auto sync manager field in Branch when branch manager is created
    if (data.role === 'branch' && data.branchId) {
      await this.syncManagerToBranch(data.branchId, data.fullName);
    }

    // Đồng bộ tài khoản nhân sự sang Auth Service và phát sự kiện gửi email chào mừng
    // Gửi kèm _id gốc của user-service để 2 database giữ cùng ObjectId, tránh lệch sub khi điểm danh/phân ca
    try {
      this.authClient.emit('auth.employee.welcome_reset_password', {
        _id: newUser._id.toString(),
        email: data.email,
        fullName: data.fullName,
        branchId: data.branchId,
        role: data.role,
        phone: data.phone,
        passwordHash, // Đính kèm chuỗi băm mật khẩu để Auth Service lưu vào Auth DB
        password: rawPassword, // Đính kèm mật khẩu gốc để gửi email/OTP
      });
    } catch (err: any) {
      this.logger.warn(`Lỗi phát sự kiện đồng bộ nhân viên sang Auth Service: ${err.message}`);
    }

    const result = newUser.toObject();
    delete result.passwordHash;
    return result;
  }

  // --- DIEU CHUYEN NHAN SU GIUA CAC CHI NHANH ---

  async lookupEmployees(query: string) {
    if (!query || query.trim().length < 2) return [];
    const q = query.trim();
    // Escape ky tu dac biet cua regex de tranh loi cu phap va ReDoS
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    const employees = await this.userModel
      .find({
        role: 'pharmacist',
        $or: [{ email: regex }, { phone: regex }, { fullName: regex }],
      })
      .select('_id fullName email phone role branchId isActive isApproved')
      .limit(15)
      .lean()
      .exec();
    return employees;
  }

  async getEmployeeUpcomingShifts(employeeId: string, branchId: string) {
    if (!branchId || !employeeId) return [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const schedules = await this.workScheduleModel
      .find({
        branchId,
        weekEnd: { $gte: today },
        status: 'published',
      })
      .lean()
      .exec();

    const upcomingShifts: any[] = [];
    for (const sched of schedules) {
      for (const a of (sched.assignments || [])) {
        if (String(a.employeeId) === String(employeeId)) {
          const shiftDate = new Date(a.date);
          if (shiftDate >= today) {
            upcomingShifts.push({
              date: a.date,
              dateStr: shiftDate.toISOString().split('T')[0],
              shiftId: a.shiftId,
              shiftName: a.shiftName,
              shiftStart: a.shiftStart,
              shiftEnd: a.shiftEnd,
              scheduleId: (sched as any)._id?.toString(),
            });
          }
        }
      }
    }
    return upcomingShifts;
  }

  async createTransferRequest(data: {
    employeeId: string;
    note?: string;
    requesterId: string;
    requesterName: string;
    requesterBranchId: string;
  }) {
    if (!data.requesterBranchId) {
      return { error: true, message: 'Tai khoan quan ly khong co thong tin chi nhanh', statusCode: 403 };
    }

    const employee = await this.userModel.findById(data.employeeId).exec();
    if (!employee) {
      return { error: true, message: 'Khong tim thay thong tin nhan vien', statusCode: 404 };
    }

    if (employee.role === 'admin' || employee.role === 'warehouse') {
      return { error: true, message: 'Khong the tiep nhan nhan su vai tro quan tri he thong hoac thu kho', statusCode: 403 };
    }

    if (employee.branchId === data.requesterBranchId) {
      return { error: true, message: 'Nhan vien nay da truc thuoc chi nhanh cua ban', statusCode: 400 };
    }

    // Kiem tra neu dang co yeu cau pending cho nhan vien nay
    const existingPending = await this.staffTransferRequestModel.findOne({
      employeeId: data.employeeId,
      status: 'pending',
    }).exec();

    if (existingPending) {
      return { error: true, message: 'Nhan vien nay dang co mot yeu cau dieu chuyen cho duyet', statusCode: 409 };
    }

    const newRequest = await this.staffTransferRequestModel.create({
      employeeId: data.employeeId,
      employeeName: employee.fullName,
      employeeEmail: employee.email,
      fromBranchId: employee.branchId || undefined,
      toBranchId: data.requesterBranchId,
      requesterId: data.requesterId,
      requesterName: data.requesterName,
      status: 'pending',
      note: data.note || '',
    });

    // Thong bao in-app cho nhan vien
    try {
      await this.staffNotificationModel.create({
        recipientId: employee._id.toString(),
        branchId: data.requesterBranchId,
        type: 'staff_transfer_request',
        title: 'Yeu cau dieu chuyen cong tac',
        message: `Quan ly ${data.requesterName} gui yeu cau tiep nhan ban vao chi nhanh ${data.requesterBranchId}. Vui long phan hoi.`,
        relatedId: newRequest._id.toString(),
      });
    } catch (err: any) {
      this.logger.warn(`Loi tao thong bao dieu chuyen: ${err.message}`);
    }

    return newRequest.toObject ? newRequest.toObject() : newRequest;
  }

  async listTransferRequests(filter: { userId?: string; role?: string; branchId?: string; status?: string }) {
    const query: any = {};
    if (filter.status) {
      query.status = filter.status;
    }

    if (filter.role === 'pharmacist' && filter.userId) {
      query.employeeId = filter.userId;
    } else if (filter.role === 'branch' && filter.branchId) {
      query.$or = [{ toBranchId: filter.branchId }, { fromBranchId: filter.branchId }];
    }

    const requests = await this.staffTransferRequestModel.find(query).sort({ createdAt: -1 }).lean().exec();
    return requests;
  }

  async respondTransferRequest(data: {
    requestId: string;
    userId: string;
    role: string;
    branchId?: string;
    action: 'approve' | 'reject';
    responseNote?: string;
    scheduleResolution?: 'cancel_upcoming_shifts' | 'defer';
  }) {
    const request = await this.staffTransferRequestModel.findById(data.requestId).exec();
    if (!request) {
      return { error: true, message: 'Khong tim thay yeu cau dieu chuyen', statusCode: 404 };
    }

    if (request.status !== 'pending') {
      return { error: true, message: 'Yeu cau nay da duoc xu ly truoc do', statusCode: 400 };
    }

    // Kiem tra quyen: chinh nhan vien do hoac quan ly chi nhanh cu hoac admin
    const isEmployee = String(request.employeeId) === String(data.userId);
    const isOldManager = Boolean(request.fromBranchId && request.fromBranchId === data.branchId);
    const isAdmin = data.role === 'admin';

    if (!isEmployee && !isOldManager && !isAdmin) {
      return { error: true, message: 'Ban khong co quyen phan hoi yeu cau dieu chuyen nay', statusCode: 403 };
    }

    if (data.action === 'approve') {
      const fromBranch = request.fromBranchId;
      const upcomingShifts = fromBranch ? await this.getEmployeeUpcomingShifts(request.employeeId, fromBranch) : [];

      // Neu con ca truc chua hoan thanh va chua lua chon cach xu ly -> Bat buoc tra ve canh bao de nguoi dung lua chon
      if (upcomingShifts.length > 0 && !data.scheduleResolution) {
        return {
          hasConflict: true,
          code: 'HAS_UPCOMING_SHIFTS',
          message: `Nhan vien dang co ${upcomingShifts.length} ca truc sap toi tai chi nhanh cu. Vui long chon giai phap xu ly lich lam viec.`,
          upcomingShiftsCount: upcomingShifts.length,
          upcomingShifts,
        };
      }

      // LUA CHON 1: Tam thoi khong chuyen cho den khi nhan vien xong het lich
      if (upcomingShifts.length > 0 && data.scheduleResolution === 'defer') {
        const deferMsg = data.responseNote || `Tam hoan dieu chuyen: Nhan su se hoan thanh not ${upcomingShifts.length} ca truc tai co so hien tai truoc khi chuyen giao.`;
        request.responseNote = deferMsg;
        await request.save();

        try {
          await this.staffNotificationModel.create({
            recipientId: request.requesterId,
            branchId: request.toBranchId,
            type: 'staff_transfer_deferred',
            title: 'Tam hoan dieu chuyen cho xong ca truc',
            message: `Yeu cau tiep nhan nhan vien ${request.employeeName} tam hoan chuyen giao cho den khi nhan vien hoan thanh ${upcomingShifts.length} ca truc con lai tai co so cu.`,
            relatedId: request._id.toString(),
          });
        } catch (err: any) {
          this.logger.warn(`Loi tao thong bao tam hoan: ${err.message}`);
        }

        return {
          success: true,
          deferred: true,
          message: `Da tam hoan dieu chuyen. Nhan vien se hoan thanh het ${upcomingShifts.length} ca truc con lai tai chi nhanh cu truoc khi chuyen giao.`,
          request: request.toObject ? request.toObject() : request,
        };
      }

      // LUA CHON 2: Huy tat ca lich sap toi cua nhan vien do va chuyen ngay (Cover tat ca truong hop)
      if (upcomingShifts.length > 0 && data.scheduleResolution === 'cancel_upcoming_shifts') {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        // 1. Huy ca truc sap toi trong work_schedules cua fromBranch
        const schedulesToUpdate = await this.workScheduleModel
          .find({
            branchId: fromBranch,
            weekEnd: { $gte: today },
          })
          .exec();

        let cancelledShiftCount = 0;
        for (const sched of schedulesToUpdate) {
          let modified = false;
          const remainingAssignments: any[] = [];
          for (const a of (sched.assignments || [])) {
            if (String(a.employeeId) === String(request.employeeId) && new Date(a.date) >= today) {
              cancelledShiftCount++;
              modified = true;
            } else {
              remainingAssignments.push(a);
            }
          }
          if (modified) {
            sched.assignments = remainingAssignments;
            await sched.save();
          }
        }

        // 2. Huy cac don doi ca (shift_swap_requests) dang pending cua nhan vien tai fromBranch
        try {
          await this.shiftSwapRequestModel
            .updateMany(
              {
                branchId: fromBranch,
                status: 'pending',
                $or: [{ requesterId: request.employeeId }, { targetId: request.employeeId }],
              },
              {
                $set: {
                  status: 'rejected',
                  responseNote: 'Tu dong huy do nhan su da duoc dieu chuyen sang chi nhanh moi',
                },
              }
            )
            .exec();
        } catch (err: any) {
          this.logger.warn(`Loi huy shift swap: ${err.message}`);
        }

        // 3. Huy cac don nghi phep (leave_requests) dang PENDING cua nhan vien tu hom nay tro di tai fromBranch
        try {
          const todayStr = today.toISOString().split('T')[0];
          await this.leaveRequestModel
            .updateMany(
              {
                branchId: fromBranch,
                requesterId: request.employeeId,
                status: LeaveStatus.PENDING,
                shiftDate: { $gte: todayStr },
              },
              {
                $set: {
                  status: LeaveStatus.CANCELLED,
                  rejectionReason: 'Tu dong huy do nhan su da duoc dieu chuyen sang chi nhanh moi',
                },
              }
            )
            .exec();
        } catch (err: any) {
          this.logger.warn(`Loi huy leave request: ${err.message}`);
        }

        // 4. Ban thong bao canh bao cho quan ly chi nhanh cu vao xep nguoi thay the
        try {
          await this.staffNotificationModel.create({
            recipientId: request.fromBranchId,
            branchId: request.fromBranchId,
            type: 'staff_schedule_alert',
            title: 'Canh bao khuyet nhan su ca truc',
            message: `Nhan vien ${request.employeeName} da duoc dieu chuyen sang ${request.toBranchId}. He thong da tu dong huy ${cancelledShiftCount} ca truc sap toi. Vui long vao phan cong nhan su thay the ngay.`,
            relatedId: request._id.toString(),
          });
        } catch (err: any) {
          this.logger.warn(`Loi tao thong bao canh bao khuyet ca: ${err.message}`);
        }
      }

      // Chinh thuc cap nhat branchId sang chi nhanh moi
      request.status = 'approved';
      request.resolvedBy = data.userId;
      request.resolvedAt = new Date();
      if (data.responseNote) request.responseNote = data.responseNote;
      await request.save();

      await this.userModel
        .findByIdAndUpdate(request.employeeId, {
          $set: {
            branchId: request.toBranchId,
            role: 'pharmacist',
            isActive: true,
            isApproved: 'approved',
          },
        })
        .exec();

      try {
        await this.staffNotificationModel.create({
          recipientId: request.requesterId,
          branchId: request.toBranchId,
          type: 'staff_transfer_approved',
          title: 'Yeu cau tiep nhan duoc chap thuan',
          message: `Nhan vien ${request.employeeName} da chinh thuc duoc dieu chuyen vao chi nhanh ${request.toBranchId}.`,
          relatedId: request._id.toString(),
        });
      } catch (err: any) {
        this.logger.warn(`Loi tao thong bao chap thuan: ${err.message}`);
      }

      return request.toObject ? request.toObject() : request;
    } else {
      // Action === 'reject'
      request.status = 'rejected';
      request.resolvedBy = data.userId;
      request.resolvedAt = new Date();
      if (data.responseNote) request.responseNote = data.responseNote;
      await request.save();

      try {
        await this.staffNotificationModel.create({
          recipientId: request.requesterId,
          branchId: request.toBranchId,
          type: 'staff_transfer_rejected',
          title: 'Yeu cau tiep nhan bi tu choi',
          message: `Yeu cau tiep nhan nhan vien ${request.employeeName} da bi tu choi.`,
          relatedId: request._id.toString(),
        });
      } catch (err: any) {
        this.logger.warn(`Loi tao thong bao tu choi: ${err.message}`);
      }

      return request.toObject ? request.toObject() : request;
    }
  }

  async approveEmployee(id: string, action: 'approve' | 'reject', requesterRole?: string) {
    this.logger.log(`Admin ${action}ing employee: ${id}`);
    // Ràng buộc deny-by-default: chỉ admin hoặc director mới có thẩm quyền duyệt/từ chối nhân sự
    const reqRole = String(requesterRole || '').toLowerCase();
    if (!['admin', 'director'].includes(reqRole)) {
      return { error: true, message: 'Không có thẩm quyền phê duyệt tài khoản nhân sự', statusCode: 403 };
    }
    const employee = await this.userModel.findById(id).exec();
    if (!employee) {
      return { error: true, message: 'Nhân viên không tồn tại', statusCode: 404 };
    }

    if (action === 'approve') {
      employee.isApproved = 'approved';
      employee.isActive = true;
    } else {
      employee.isApproved = 'rejected';
      employee.isActive = false;
    }

    await employee.save();
    const result = employee.toObject();
    delete result.passwordHash;
    return result;
  }

  async listEmployees(query: any) {
    this.logger.log('Admin listing employees');
    const ALLOWED_EMPLOYEE_ROLES = [
      'admin',
      'director',
      'head_branch',
      'warehouse',
      'branch',
      'pharmacist',
      'moh_inspector',
    ];
    const reqRole = String(query?.requesterRole || '').toLowerCase();
    const isBranchScoped = ['branch', 'pharmacist'].includes(reqRole);

    // Mặc định chỉ trả tài khoản nhân sự, tuyệt đối không trả role 'user' (khách hàng)
    const filter: any = { role: { $ne: 'user' } };
    if (query?.role) {
      const requestedRole = String(query.role).toLowerCase().trim();
      if (!ALLOWED_EMPLOYEE_ROLES.includes(requestedRole)) {
        return { error: true, message: 'Vai trò nhân viên không hợp lệ', statusCode: 400 };
      }
      filter.role = requestedRole;
    }

    // Dược sĩ / quản lý chi nhánh luôn bị khóa trong chi nhánh, không cho bỏ qua bằng unassigned=true
    if (!isBranchScoped && (query?.unassigned === 'true' || query?.unassigned === true)) {
      filter.branchId = { $in: [null, ''] };
    } else if (query?.branchId) {
      const branchConditions: any[] = [{ branchId: query.branchId }, { branchId: String(query.branchId) }];
      if (Types.ObjectId.isValid(query.branchId)) {
        branchConditions.push({ branchId: new Types.ObjectId(query.branchId) });
      }
      filter.$or = branchConditions;
    }

    // Giới hạn phân trang nhằm tránh tràn gói tin Kafka 1MB
    const safePage = Math.max(1, Number(query?.page) || 1);
    const safeLimit = Math.min(Math.max(1, Number(query?.limit) || 20), 100);
    const skip = (safePage - 1) * safeLimit;

    // Ẩn các trường nhạy cảm bổ sung khi người gọi là dược sĩ
    const projection =
      reqRole === 'pharmacist'
        ? '-passwordHash -salary -baseSalary -bankAccount -bankName -taxCode -idCardNumber -medicalNotes'
        : '-passwordHash';

    const employees = await this.userModel
      .find(filter)
      .select(projection)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean()
      .exec();
    return employees;
  }

  async getEmployeeById(id: string) {
    this.logger.log(`Admin fetching employee: ${id}`);
    const employee = await this.userModel.findById(id).select('-passwordHash').exec();
    if (!employee) {
      return { error: true, message: 'Nhân viên không tồn tại', statusCode: 404 };
    }
    return employee;
  }

  async updateEmployee(id: string, data: any) {
    this.logger.log(`Updating employee: ${id}`);
    const employee = await this.userModel.findById(id).exec();
    if (!employee) {
      return { error: true, message: 'Nhân viên không tồn tại', statusCode: 404 };
    }

    // Ràng buộc bảo mật deny-by-default & chống nâng quyền lên admin/director
    const reqRole = String(data.requesterRole || '').toLowerCase();
    if (!['admin', 'director', 'branch'].includes(reqRole)) {
      return { error: true, message: 'Không có thẩm quyền cập nhật nhân sự', statusCode: 403 };
    }
    const existingRole = String(employee.role || '').toLowerCase();
    const nextRole = data.role !== undefined ? String(data.role).toLowerCase() : existingRole;
    if (reqRole !== 'admin' && (['admin', 'director'].includes(existingRole) || ['admin', 'director'].includes(nextRole))) {
      return { error: true, message: 'Bạn không có quyền chỉnh sửa hoặc gán vai trò admin/director', statusCode: 403 };
    }
    // Ràng buộc bảo mật IDOR: Quản lý chi nhánh chỉ được cập nhật nhân sự thuộc cơ sở của mình
    if (reqRole === 'branch') {
      if (!data.requesterBranchId || employee.branchId !== data.requesterBranchId) {
        return { error: true, message: 'Bạn không có quyền chỉnh sửa nhân sự của chi nhánh khác', statusCode: 403 };
      }
      data.branchId = data.requesterBranchId;
      data.role = 'pharmacist';
    }

    const oldBranchId = employee.branchId;
    if (data.fullName) employee.fullName = data.fullName;
    if (data.role) employee.role = data.role;
    if (data.branchId !== undefined) employee.branchId = data.branchId;
    if (data.password && data.password.trim().length >= 6) {
      employee.passwordHash = await bcrypt.hash(data.password.trim(), 12);
    }
    if (data.phone !== undefined) {
      if (data.phone) {
        const existingPhone = await this.userModel.findOne({
          phone: data.phone.trim(),
          _id: { $ne: id },
        }).exec();
        if (existingPhone) {
          return { error: true, message: 'Số điện thoại đã tồn tại', statusCode: 409 };
        }
        employee.phone = data.phone.trim();
      } else {
        employee.set('phone', undefined);
      }
    }

    await employee.save();

    // Đồng bộ thông tin nhân sự sang Auth Service (đính kèm _id để đồng nhất danh tính giữa 2 DB)
    try {
      this.authClient.emit('auth.employee.sync', {
        _id: employee._id.toString(),
        email: employee.email,
        fullName: employee.fullName,
        branchId: employee.branchId,
        role: employee.role,
        phone: employee.phone,
        passwordHash: employee.passwordHash,
      });
    } catch (err: any) {
      this.logger.warn(`Lỗi đồng bộ cập nhật nhân sự sang Auth Service: ${err.message}`);
    }

    // Auto sync manager field in Branch when branch manager changes
    const finalRole = data.role || employee.role;
    if (finalRole === 'branch') {
      const newBranchId = data.branchId !== undefined ? data.branchId : oldBranchId;
      const managerName = data.fullName || employee.fullName;
      if (newBranchId) {
        await this.syncManagerToBranch(newBranchId, managerName);
      }
    }

    const result = employee.toObject();
    delete result.passwordHash;
    return result;
  }

  // Get user details by phone number (excluding password hash)
  async getUserByPhone(phone: string) {
    if (!phone) return null;
    const user = await this.userModel.findOne({ phone: phone.trim() }).select('-passwordHash').exec();
    return user;
  }

  /**
   * Cập nhật field `manager` trong Branch document khi quản lý chi nhánh thay đổi.
   * Chỉ cập nhật nếu người dùng là role 'branch' và có branchId hợp lệ.
   */
  private async syncManagerToBranch(branchId: string, managerName: string): Promise<void> {
    try {
      await this.branchModel.updateOne(
        { branchCode: branchId },
        { $set: { manager: managerName } },
      ).exec();
      this.logger.log(`✅ Synced manager "${managerName}" → branch [${branchId}]`);
    } catch (err) {
      this.logger.error(`❌ Failed to sync manager to branch [${branchId}]:`, err);
    }
  }

  async toggleBanEmployee(id: string, requesterRole?: string, requesterBranchId?: string) {
    this.logger.log(`Toggling ban for employee: ${id}`);
    const employee = await this.userModel.findById(id).exec();
    if (!employee) {
      return { error: true, message: 'Nhân viên không tồn tại', statusCode: 404 };
    }

    // Ràng buộc bảo mật deny-by-default: không cho phép người không phải admin khóa tài khoản admin
    const reqRole = String(requesterRole || '').toLowerCase();
    if (!['admin', 'director', 'branch'].includes(reqRole)) {
      return { error: true, message: 'Không có thẩm quyền khóa/mở khóa tài khoản nhân sự', statusCode: 403 };
    }
    if (reqRole !== 'admin' && String(employee.role || '').toLowerCase() === 'admin') {
      return { error: true, message: 'Không có quyền khóa tài khoản admin', statusCode: 403 };
    }
    // Ràng buộc bảo mật IDOR: Quản lý chi nhánh chỉ được thao tác với nhân sự trong cơ sở mình
    if (reqRole === 'branch') {
      if (!requesterBranchId || employee.branchId !== requesterBranchId) {
        return { error: true, message: 'Bạn không có quyền thao tác với nhân viên của chi nhánh khác', statusCode: 403 };
      }
    }

    // Ràng buộc chuẩn GPP: Nếu nhân sự này đang là PTCM và chuẩn bị bị khóa
    if (employee.isActive && employee.isBranchPIC) {
      return {
        error: true,
        message: 'Dược sĩ này đang là Phụ trách chuyên môn (PTCM) của chi nhánh. Vui lòng chuyển giao vai trò PTCM cho nhân sự khác trước khi khóa tài khoản.',
        statusCode: 400,
      };
    }

    // Toggle trạng thái isActive bằng $set để tránh Mongoose validate lại các trường cũ như email không hợp lệ
    const updatedEmployee = await this.userModel
      .findByIdAndUpdate(
        id,
        { $set: { isActive: !employee.isActive } },
        { new: true },
      )
      .exec();

    if (!updatedEmployee) {
      return { error: true, message: 'Nhân viên không tồn tại', statusCode: 404 };
    }

    // Đồng bộ trạng thái khóa/mở khóa sang Auth Service để thu hồi JWT
    if (this.authClient && typeof this.authClient.emit === 'function') {
      try {
        this.authClient.emit('auth.employee.status_sync', {
          _id: updatedEmployee._id ? updatedEmployee._id.toString() : id,
          email: updatedEmployee.email,
          isActive: updatedEmployee.isActive,
          role: updatedEmployee.role,
          branchId: updatedEmployee.branchId,
        });
      } catch (err: any) {
        this.logger.warn(`Lỗi đồng bộ trạng thái khóa nhân sự sang Auth Service: ${err.message}`);
      }
    }

    const result = updatedEmployee.toObject();
    delete result.passwordHash;
    return result;
  }

  async deleteEmployee(id: string, requesterRole?: string, requesterBranchId?: string) {
    this.logger.log(`Deleting employee: ${id}`);
    const employee = await this.userModel.findById(id).exec();
    if (!employee) {
      return { error: true, message: 'Nhân viên không tồn tại', statusCode: 404 };
    }

    // Ràng buộc bảo mật deny-by-default: chỉ admin mới được xóa tài khoản nhân sự
    const reqRole = String(requesterRole || '').toLowerCase();
    if (reqRole !== 'admin') {
      return { error: true, message: 'Chỉ admin mới có thẩm quyền xóa tài khoản nhân viên', statusCode: 403 };
    }

    // Ràng buộc chuẩn GPP: Không được xóa trực tiếp nhân sự đang là PTCM cơ sở
    if (employee.isBranchPIC) {
      return {
        error: true,
        message: 'Không thể xóa Dược sĩ đang đứng tên Phụ trách chuyên môn (PTCM) của chi nhánh. Vui lòng chỉ định PTCM mới trước khi xóa.',
        statusCode: 400,
      };
    }

    await this.userModel.findByIdAndDelete(id).exec();

    // Đồng bộ sự kiện xóa nhân sự sang Auth Service để khóa và thu hồi toàn bộ JWT
    if (this.authClient && typeof this.authClient.emit === 'function') {
      try {
        this.authClient.emit('auth.employee.status_sync', {
          _id: employee._id ? employee._id.toString() : id,
          email: employee.email,
          isActive: false,
          deleted: true,
        });
      } catch (err: any) {
        this.logger.warn(`Lỗi đồng bộ xóa nhân sự sang Auth Service: ${err.message}`);
      }
    }

    return { success: true, message: 'Xóa nhân viên thành công' };
  }

  // =========================================================================
  // 🌟 KHÁCH HÀNG ĐÁNH GIÁ TRẢI NGHIỆM CHI NHÁNH & CSKH (LOYALTY INTEGRATED)
  // =========================================================================

  async createFeedback(data: any): Promise<any> {
    const {
      orderCode,
      orderId,
      branchId,
      branchName,
      customerPhone,
      customerName,
      rating,
      tags,
      comment,
      images,
      pharmacistId,
      pharmacistName,
    } = data;

    if (!orderCode || !customerPhone || !rating) {
      throw new RpcException('Thiếu thông tin bắt buộc: orderCode, customerPhone hoặc rating');
    }

    // 1. Kiểm tra đơn hàng đã đánh giá chưa (Khóa mỗi đơn hàng chỉ đánh giá 1 lần)
    const existingFeedback = await this.feedbackModel.findOne({ orderCode }).exec();
    if (existingFeedback) {
      return {
        success: false,
        alreadyReviewed: true,
        message: 'Hóa đơn này đã được gửi đánh giá trước đó.',
        feedback: existingFeedback,
      };
    }

    // 2. Chống gian lận / Farm điểm: Kiểm tra tần suất trong ngày của SĐT
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayFeedbackCount = await this.feedbackModel.countDocuments({
      customerPhone,
      createdAt: { $gte: startOfDay },
    });

    let rewardPoints = 0;
    let rewardMessage = '';
    const isAbuse = todayFeedbackCount >= 1; // Giới hạn 1 lần nhận điểm thưởng / ngày

    if (!isAbuse) {
      rewardPoints = 1000; // Đánh giá cơ bản được 1.000 điểm (= 1.000 VNĐ)
      if ((comment && comment.trim().length >= 30) || (images && images.length > 0)) {
        rewardPoints += 1000; // Nhận xét có tâm / có ảnh quầy được thêm 1.000 điểm (tối đa 2.000 điểm)
      }
      rewardMessage = `Bạn đã nhận được +${rewardPoints.toLocaleString('vi-VN')} điểm thưởng vào tài khoản thành viên!`;
    } else {
      rewardMessage = 'Cảm ơn bạn đã đóng góp ý kiến! Điểm thưởng đánh giá được áp dụng tối đa 1 lần mỗi ngày.';
    }

    // 3. Cập nhật điểm cho User & Tính Hạng thành viên (Tiering)
    let updatedCustomer: any = null;
    let customerTier = 'Bronze';
    try {
      if (rewardPoints > 0) {
        updatedCustomer = await this.updatePoints({
          phone: customerPhone,
          pointsDelta: rewardPoints,
          accumulatedDelta: rewardPoints,
        });
        customerTier = updatedCustomer?.tier || this.getMemberTier(updatedCustomer?.accumulatedPoints || 0).name;
      } else {
        const user = await this.userModel.findOne({ phone: customerPhone }).exec();
        if (user) {
          customerTier = this.getMemberTier(user.accumulatedPoints || 0).name;
        }
      }
    } catch (e: any) {
      this.logger.warn(`Không thể cập nhật điểm thưởng cho SĐT ${customerPhone}: ${e.message}`);
    }

    // 4. Phát sinh mã voucher giảm giá cho lần mua sau (Retention Voucher)
    const cleanBranchId = branchId || 'BR01';
    const issuedVoucherCode = `THANKS-${cleanBranchId.replace(/[^A-Za-z0-9]/g, '')}-${Date.now().toString().slice(-4)}`;

    const numRating = Number(rating);
    const isNegative = numRating <= 2;

    const newFeedback = new this.feedbackModel({
      orderId: orderId || orderCode,
      orderCode,
      branchId: cleanBranchId,
      branchName: branchName || 'Chi nhánh nhà thuốc ABC',
      pharmacistId,
      pharmacistName,
      customerPhone,
      customerName: updatedCustomer?.name || customerName || 'Khách hàng thân thiết',
      customerTier,
      rating: numRating,
      tags: Array.isArray(tags) ? tags : [],
      comment,
      images: Array.isArray(images) ? images : [],
      rewardPointsEarned: rewardPoints,
      issuedVoucherCode,
      isNegative,
      status: isNegative ? 'PENDING' : 'CLOSED',
    });

    const saved = await newFeedback.save();

    return {
      success: true,
      message: 'Gửi đánh giá dịch vụ thành công!',
      rewardPointsEarned: rewardPoints,
      rewardMessage,
      customerTier,
      currentPoints: updatedCustomer?.points || 0,
      voucher: {
        code: issuedVoucherCode,
        discountAmount: 5000,
        minOrderValue: 100000,
        description: 'Giảm 5.000đ cho đơn hàng kế tiếp từ 100.000đ tại chi nhánh',
        expiryDays: 14,
      },
      feedback: saved,
    };
  }

  async getFeedbacksByBranch(params: {
    branchId: string;
    status?: string;
    rating?: number;
    page?: number;
    limit?: number;
  }): Promise<any> {
    const { branchId, status, rating, page = 1, limit = 20 } = params;
    const query: any = { branchId };
    if (status) query.status = status;
    if (rating) query.rating = Number(rating);

    const skip = (page - 1) * limit;
    const [feedbacks, total, stats] = await Promise.all([
      this.feedbackModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
      this.feedbackModel.countDocuments(query),
      this.feedbackModel.aggregate([
        { $match: { branchId } },
        {
          $group: {
            _id: null,
            avgRating: { $avg: '$rating' },
            totalFeedbacks: { $sum: 1 },
            count1: { $sum: { $cond: [{ $eq: ['$rating', 1] }, 1, 0] } },
            count2: { $sum: { $cond: [{ $eq: ['$rating', 2] }, 1, 0] } },
            count3: { $sum: { $cond: [{ $eq: ['$rating', 3] }, 1, 0] } },
            count4: { $sum: { $cond: [{ $eq: ['$rating', 4] }, 1, 0] } },
            count5: { $sum: { $cond: [{ $eq: ['$rating', 5] }, 1, 0] } },
            unresolvedNegative: {
              $sum: {
                $cond: [
                  { $and: [{ $lte: ['$rating', 2] }, { $eq: ['$status', 'PENDING'] }] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
    ]);

    const statData = stats[0] || {
      avgRating: 5.0,
      totalFeedbacks: 0,
      count1: 0,
      count2: 0,
      count3: 0,
      count4: 0,
      count5: 0,
      unresolvedNegative: 0,
    };

    return {
      feedbacks,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      stats: {
        avgRating: Math.round(statData.avgRating * 10) / 10,
        totalFeedbacks: statData.totalFeedbacks,
        ratingBreakdown: {
          1: statData.count1,
          2: statData.count2,
          3: statData.count3,
          4: statData.count4,
          5: statData.count5,
        },
        unresolvedNegative: statData.unresolvedNegative,
      },
    };
  }

  async resolveFeedback(id: string, resolutionData: any): Promise<any> {
    const feedback = await this.feedbackModel.findById(id).exec();
    if (!feedback) {
      throw new RpcException(`Không tìm thấy đánh giá với ID ${id}`);
    }

    feedback.status = 'RESOLVED';
    feedback.resolution = {
      handledBy: resolutionData.handledBy,
      handledByName: resolutionData.handledByName || 'Trưởng chi nhánh',
      actionTaken: resolutionData.actionTaken || 'CALLED_CUSTOMER',
      notes: resolutionData.notes || '',
      resolvedAt: new Date(),
      customerSatisfied: resolutionData.customerSatisfied ?? true,
    };

    return feedback.save();
  }

  async getChainFeedbackSummary(): Promise<any> {
    const summary = await this.feedbackModel.aggregate([
      {
        $group: {
          _id: '$branchId',
          branchName: { $first: '$branchName' },
          avgRating: { $avg: '$rating' },
          totalFeedbacks: { $sum: 1 },
          negativeCount: { $sum: { $cond: [{ $lte: ['$rating', 2] }, 1, 0] } },
          resolvedCount: { $sum: { $cond: [{ $eq: ['$status', 'RESOLVED'] }, 1, 0] } },
        },
      },
      { $sort: { avgRating: -1 } },
    ]);

    return summary.map((s) => ({
      branchId: s._id,
      branchName: s.branchName,
      avgRating: Math.round(s.avgRating * 10) / 10,
      totalFeedbacks: s.totalFeedbacks,
      negativeCount: s.negativeCount,
      resolvedCount: s.resolvedCount,
      resolutionRate:
        s.negativeCount > 0 ? Math.round((s.resolvedCount / s.negativeCount) * 100) : 100,
    }));
  }

  async getFeedbacksByCustomerPhone(customerPhone: string): Promise<any[]> {
    if (!customerPhone) return [];
    return this.feedbackModel
      .find({ customerPhone }, { orderCode: 1, rating: 1, comment: 1, createdAt: 1 })
      .lean()
      .exec();
  }

  // =========================================================================
  // BÁO CÁO HIỆU SUẤT NHÂN VIÊN BÁN HÀNG & CHẤT LƯỢNG PHỤC VỤ (CSAT & PERFORMANCE)
  // =========================================================================

  /**
   * Báo cáo hiệu suất nhân viên bán hàng:
   * - Top nhân viên thường xuyên nhận được 5 sao (Top 5-star Sellers)
   * - Danh sách nhân viên thường bị 1 sao, 2 sao (At-risk Staff)
   * - Tổng hợp các lý do/tags phàn nàn phổ biến nhất
   */
  async getStaffPerformanceReport(query?: {
    branchId?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<any> {
    const match: any = {};
    if (query?.branchId && query.branchId !== 'all') {
      match.branchId = query.branchId;
    }
    if (query?.startDate || query?.endDate) {
      match.createdAt = {};
      if (query.startDate) match.createdAt.$gte = new Date(query.startDate);
      if (query.endDate) match.createdAt.$lte = new Date(query.endDate);
    }

    const staffStats = await this.feedbackModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            pharmacistId: { $ifNull: ['$pharmacistId', '$pharmacistName'] },
            pharmacistName: { $ifNull: ['$pharmacistName', 'Dược sĩ tại quầy'] },
            branchId: '$branchId',
            branchName: '$branchName',
          },
          totalFeedbacks: { $sum: 1 },
          avgRating: { $avg: '$rating' },
          fiveStarCount: { $sum: { $cond: [{ $eq: ['$rating', 5] }, 1, 0] } },
          fourStarCount: { $sum: { $cond: [{ $eq: ['$rating', 4] }, 1, 0] } },
          threeStarCount: { $sum: { $cond: [{ $eq: ['$rating', 3] }, 1, 0] } },
          twoStarCount: { $sum: { $cond: [{ $eq: ['$rating', 2] }, 1, 0] } },
          oneStarCount: { $sum: { $cond: [{ $eq: ['$rating', 1] }, 1, 0] } },
          negativeCount: { $sum: { $cond: [{ $lte: ['$rating', 2] }, 1, 0] } },
          tagsList: { $push: '$tags' },
        },
      },
      {
        $project: {
          _id: 0,
          pharmacistId: '$_id.pharmacistId',
          pharmacistName: '$_id.pharmacistName',
          branchId: '$_id.branchId',
          branchName: '$_id.branchName',
          totalFeedbacks: 1,
          avgRating: { $round: ['$avgRating', 1] },
          fiveStarCount: 1,
          fourStarCount: 1,
          threeStarCount: 1,
          twoStarCount: 1,
          oneStarCount: 1,
          negativeCount: 1,
          fiveStarRatio: {
            $round: [
              { $multiply: [{ $divide: ['$fiveStarCount', { $max: [1, '$totalFeedbacks'] }] }, 100] },
              1,
            ],
          },
          negativeRatio: {
            $round: [
              { $multiply: [{ $divide: ['$negativeCount', { $max: [1, '$totalFeedbacks'] }] }, 100] },
              1,
            ],
          },
          tagsList: 1,
        },
      },
    ]);

    // Trích xuất các tags phổ biến cho từng nhân viên
    const processedStaff = (staffStats || []).map((s: any) => {
      const tagCounts: Record<string, number> = {};
      (s.tagsList || []).flat().forEach((t: string) => {
        if (t) tagCounts[t] = (tagCounts[t] || 0) + 1;
      });
      const topTags = Object.entries(tagCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([tag, count]) => ({ tag, count }));

      const { tagsList, ...rest } = s;
      return {
        ...rest,
        topTags,
      };
    });

    // 1. Top người bán hàng thường xuyên được 5 sao (sắp xếp theo số lượt 5* và tỷ lệ 5*)
    const topFiveStarStaff = [...processedStaff]
      .filter((s: any) => s.fiveStarCount > 0)
      .sort((a: any, b: any) => b.fiveStarCount - a.fiveStarCount || b.avgRating - a.avgRating);

    // 2. Nhân viên bán hàng thường bị 1* 2* (sắp xếp theo số lượng tiêu cực và tỷ lệ tiêu cực)
    const atRiskStaff = [...processedStaff]
      .filter((s: any) => s.negativeCount > 0)
      .sort((a: any, b: any) => b.negativeCount - a.negativeCount || b.negativeRatio - a.negativeRatio);

    return {
      success: true,
      totalStaffEvaluated: processedStaff.length,
      topFiveStarStaff,
      atRiskStaff,
      allStaff: processedStaff.sort((a: any, b: any) => b.totalFeedbacks - a.totalFeedbacks),
    };
  }

  /**
   * Báo cáo hiệu suất từng chi nhánh:
   * - Đánh giá chất lượng phục vụ tốt/xấu
   * - Điểm CSAT, tỷ lệ hài lòng, tỷ lệ khiếu nại, tỷ lệ giải quyết SLA
   * - Bổ sung dữ liệu mua hàng (PO/GRN) và bán hàng theo chi nhánh
   */
  async getBranchPerformanceReport(query?: {
    branchId?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<any> {
    const match: any = {};
    if (query?.branchId && query.branchId !== 'all') {
      match.branchId = query.branchId;
    }
    if (query?.startDate || query?.endDate) {
      match.createdAt = {};
      if (query.startDate) match.createdAt.$gte = new Date(query.startDate);
      if (query.endDate) match.createdAt.$lte = new Date(query.endDate);
    }

    // 1. Tổng hợp CSAT phản hồi theo chi nhánh
    const feedbackByBranch = await this.feedbackModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$branchId',
          branchName: { $first: '$branchName' },
          totalFeedbacks: { $sum: 1 },
          avgRating: { $avg: '$rating' },
          fiveStarCount: { $sum: { $cond: [{ $eq: ['$rating', 5] }, 1, 0] } },
          fourStarCount: { $sum: { $cond: [{ $eq: ['$rating', 4] }, 1, 0] } },
          threeStarCount: { $sum: { $cond: [{ $eq: ['$rating', 3] }, 1, 0] } },
          negativeCount: { $sum: { $cond: [{ $lte: ['$rating', 2] }, 1, 0] } },
          resolvedCount: { $sum: { $cond: [{ $eq: ['$status', 'RESOLVED'] }, 1, 0] } },
        },
      },
    ]);

    // 2. Lấy dữ liệu mua hàng (Purchase Orders) theo chi nhánh qua Kafka (Event-Driven Microservices, Zero Cross-DB Access)
    let purchaseByBranch: Record<string, { totalPoCount: number; totalPurchaseValue: number }> = {};
    try {
      const poRes = await lastValueFrom(
        this.inventoryClient.send('inventory.po.summary_by_branch', {}).pipe(
          require('rxjs').timeout(3000),
        ),
      );
      if (poRes && typeof poRes === 'object') {
        purchaseByBranch = poRes as any;
      }
    } catch (e: any) {
      this.logger.warn(`Không thể lấy dữ liệu mua hàng qua Kafka: ${e.message}`);
    }

    // 3. Lấy dữ liệu bán hàng (Orders) theo chi nhánh qua Kafka (Event-Driven Microservices, Zero Cross-DB Access)
    let salesByBranch: Record<string, { totalOrders: number; totalSalesRevenue: number }> = {};
    try {
      if (this.orderClient) {
        const salesRes = await lastValueFrom(
          this.orderClient.send('orders.summary_by_branch', {}).pipe(
            require('rxjs').timeout(3000),
          ),
        );
        if (salesRes && typeof salesRes === 'object') {
          salesByBranch = salesRes as any;
        }
      }
    } catch (e: any) {
      this.logger.warn(`Không thể lấy dữ liệu bán hàng qua Kafka: ${e.message}`);
    }

    // Lấy danh sách toàn bộ chi nhánh để không bỏ sót chi nhánh chưa có đánh giá
    const branches = await this.branchModel.find().lean().exec();
    const branchMap = new Map<string, any>(branches.map((b: any) => [b.branchCode || b._id.toString(), b]));

    // Hợp nhất dữ liệu thành bảng báo cáo hiệu suất chi nhánh
    const allBranchCodes = new Set<string>([
      ...branches.map((b: any) => b.branchCode || b._id.toString()),
      ...feedbackByBranch.map((f: any) => f._id),
    ]);

    const feedbackMap = new Map<string, any>(feedbackByBranch.map((f: any) => [f._id, f]));

    const performanceList = Array.from(allBranchCodes).map((code) => {
      const fb = feedbackMap.get(code);
      const br = branchMap.get(code);
      const po = purchaseByBranch[code] || { totalPoCount: 0, totalPurchaseValue: 0 };
      const sl = salesByBranch[code] || { totalOrders: 0, totalSalesRevenue: 0 };

      const totalFeedbacks = fb?.totalFeedbacks || 0;
      const avgRating = totalFeedbacks > 0 ? Math.round((fb?.avgRating || 5) * 10) / 10 : 5.0;
      const fiveStarCount = fb?.fiveStarCount || 0;
      const fourStarCount = fb?.fourStarCount || 0;
      const negativeCount = fb?.negativeCount || 0;
      const resolvedCount = fb?.resolvedCount || 0;

      const positiveRatio = totalFeedbacks > 0
        ? Math.round(((fiveStarCount + fourStarCount) / totalFeedbacks) * 1000) / 10
        : 100;
      const negativeRatio = totalFeedbacks > 0
        ? Math.round((negativeCount / totalFeedbacks) * 1000) / 10
        : 0;
      const resolutionRate = negativeCount > 0
        ? Math.round((resolvedCount / negativeCount) * 100)
        : 100;

      // Xếp hạng chất lượng dịch vụ:
      let serviceQuality = 'GOOD';
      let serviceQualityLabel = 'Tốt';
      let serviceBadgeColor = 'text-emerald-700 bg-emerald-50 border-emerald-200';

      if (totalFeedbacks > 0) {
        if (avgRating >= 4.7 && positiveRatio >= 90) {
          serviceQuality = 'EXCELLENT';
          serviceQualityLabel = 'Xuất sắc ⭐';
          serviceBadgeColor = 'text-amber-700 bg-amber-50 border-amber-200';
        } else if (avgRating >= 4.0 && positiveRatio >= 75) {
          serviceQuality = 'GOOD';
          serviceQualityLabel = 'Tốt';
          serviceBadgeColor = 'text-emerald-700 bg-emerald-50 border-emerald-200';
        } else if (avgRating >= 3.0) {
          serviceQuality = 'AVERAGE';
          serviceQualityLabel = 'Trung bình';
          serviceBadgeColor = 'text-blue-700 bg-blue-50 border-blue-200';
        } else {
          serviceQuality = 'POOR';
          serviceQualityLabel = 'Cần chấn chỉnh ⚠️';
          serviceBadgeColor = 'text-rose-700 bg-rose-50 border-rose-200';
        }
      }

      return {
        branchId: code,
        branchName: br?.name || fb?.branchName || `Chi nhánh ${code}`,
        manager: br?.manager || 'Chưa gán',
        totalFeedbacks,
        avgRating,
        fiveStarCount,
        negativeCount,
        positiveRatio,
        negativeRatio,
        resolutionRate,
        serviceQuality,
        serviceQualityLabel,
        serviceBadgeColor,
        // Dữ liệu mua hàng & bán hàng
        procurement: {
          totalPoCount: po.totalPoCount,
          totalPurchaseValue: po.totalPurchaseValue,
        },
        sales: {
          totalOrders: sl.totalOrders,
          totalSalesRevenue: sl.totalSalesRevenue,
        },
      };
    });

    // Lọc theo query branchId nếu có
    const filteredList = query?.branchId && query.branchId !== 'all'
      ? performanceList.filter((b) => b.branchId === query.branchId)
      : performanceList;

    return {
      success: true,
      chainAverageRating: filteredList.length > 0
        ? Math.round((filteredList.reduce((sum, b) => sum + b.avgRating, 0) / filteredList.length) * 10) / 10
        : 5.0,
      totalBranches: filteredList.length,
      excellentBranchesCount: filteredList.filter((b) => b.serviceQuality === 'EXCELLENT').length,
      poorBranchesCount: filteredList.filter((b) => b.serviceQuality === 'POOR').length,
      branches: filteredList.sort((a, b) => b.avgRating - a.avgRating || b.totalFeedbacks - a.totalFeedbacks),
    };
  }

  // =========================================================================
  // RFM CUSTOMER SEGMENTATION ENGINE
  // =========================================================================

  async calculateRFMSegments() {
    this.logger.log('Bắt đầu tính toán phân cụm khách hàng RFM Thích Ứng qua Kafka (Adaptive Pharmacy RFM)...');

    const oneYearAgo = new Date();
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    const sinceDateIso = oneYearAgo.toISOString();

    // Danh mục từ khóa bệnh mãn tính bao quát (tiếng Việt có dấu, không dấu và tên hoạt chất/biệt dược thông dụng)
    const chronicKeywords = [
      'tiểu đường', 'đái tháo đường', 'huyết áp', 'tim mạch', 'mỡ máu', 'lipid', 'gout', 'gút',
      'hen suyễn', 'copd', 'khớp', 'viêm khớp', 'thoái hóa khớp', 'metformin', 'amlodipine',
      'losartan', 'atorvastatin', 'glucophage', 'concor', 'lipitor', 'januvia', 'micardis',
      'plavix', 'crestor', 'rosuvastatin', 'telmisartan', 'gliclazide', 'diamicron',
      'coversyl', 'bisoprolol', 'allopurinol', 'febuxostat',
    ];

    // Hàm tải phân trang dữ liệu RFM từ từng microservice qua Kafka nhằm chặn tràn tải 1MB
    const fetchPagedRfm = async (
      client: ClientKafka | undefined,
      topic: string,
      sourceLabel: string,
    ): Promise<{ items: any[]; voucherCodes: string[] }> => {
      if (!client) {
        this.logger.warn(`[calculateRFMSegments] Thiếu Kafka client cho nguồn ${sourceLabel}`);
        return { items: [], voucherCodes: [] };
      }
      const allItems: any[] = [];
      let voucherCodes: string[] = [];
      let page = 1;
      let totalPages = 1;

      try {
        do {
          const res: any = await lastValueFrom(
            client
              .send(topic, {
                sinceDate: sinceDateIso,
                chronicKeywords,
                page,
                limit: 1000,
              })
              .pipe(timeout(20000)),
          );
          if (res && Array.isArray(res.items)) {
            allItems.push(...res.items);
          }
          if (page === 1 && res && Array.isArray(res.voucherCodes)) {
            voucherCodes = res.voucherCodes.filter(Boolean);
          }
          totalPages = Math.max(1, Number(res?.totalPages || 1));
          page += 1;
        } while (page <= totalPages && page <= 50);
      } catch (err: any) {
        this.logger.warn(`[calculateRFMSegments] Không thể lấy dữ liệu RFM từ ${sourceLabel}: ${err?.message}`);
      }

      return { items: allItems, voucherCodes };
    };

    // 1. Thu thập song song dữ liệu Online + Voucher từ orders-service và POS từ inventory-service qua Kafka
    const [onlineResult, posResult] = await Promise.all([
      fetchPagedRfm(this.orderClient, 'orders.rfm.aggregate_12m', 'orders-service'),
      fetchPagedRfm(this.inventoryClient, 'inventory.sale.rfm_aggregate_12m', 'inventory-service'),
    ]);

    const voucherCodes = onlineResult.voucherCodes;
    const pickVoucher = (preferredKeywords: string[], defaultFallback = 'TUVANPOS') => {
      for (const kw of preferredKeywords) {
        const found = voucherCodes.find((c: string) => c.toUpperCase().includes(kw.toUpperCase()));
        if (found) return found;
      }
      return voucherCodes[0] || defaultFallback;
    };

    // 2. Hợp nhất lịch sử mua hàng từ 2 kênh Online và Quầy POS theo từng số điện thoại khách hàng
    const customerMap = new Map<
      string,
      {
        _id: string;
        fullName: string;
        primaryBranchId: string;
        lastOrderDate: Date;
        totalOrders: number;
        totalSpent: number;
        hasPrescription: boolean;
        hasChronicKeywords: boolean;
      }
    >();

    for (const row of [...onlineResult.items, ...posResult.items]) {
      const phone = String(row?.phone || '').trim();
      if (!phone || ['0', '0900000000', 'GUEST_RETAIL'].includes(phone)) continue;

      const rowDate = row?.lastOrderDate ? new Date(row.lastOrderDate) : new Date(0);
      const validRowDate = Number.isNaN(rowDate.getTime()) ? new Date(0) : rowDate;

      const existing = customerMap.get(phone);
      if (!existing) {
        customerMap.set(phone, {
          _id: phone,
          fullName: row.fullName || '',
          primaryBranchId: row.primaryBranchId || 'BR-001',
          lastOrderDate: validRowDate,
          totalOrders: Number(row.totalOrders || 0),
          totalSpent: Number(row.totalSpent || 0),
          hasPrescription: Boolean(row.hasPrescription),
          hasChronicKeywords: Boolean(row.hasChronicKeywords),
        });
      } else {
        existing.totalOrders += Number(row.totalOrders || 0);
        existing.totalSpent += Number(row.totalSpent || 0);
        existing.hasPrescription = existing.hasPrescription || Boolean(row.hasPrescription);
        existing.hasChronicKeywords = existing.hasChronicKeywords || Boolean(row.hasChronicKeywords);
        if (validRowDate >= existing.lastOrderDate) {
          existing.lastOrderDate = validRowDate;
          if (row.fullName) existing.fullName = row.fullName;
          if (row.primaryBranchId) existing.primaryBranchId = row.primaryBranchId;
        }
      }
    }

    const aggregated = Array.from(customerMap.values());
    this.logger.log(`Đã tổng hợp thành công ${aggregated.length} khách hàng có lịch sử mua hàng từ cả Online lẫn Quầy POS qua Kafka.`);

    const now = new Date();

    for (const item of aggregated) {
      const phone = item._id;
      const lastDate = new Date(item.lastOrderDate);
      const recencyDays = Math.max(0, Math.floor((now.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24)));
      const totalOrders12M = item.totalOrders || 1;
      const totalSpent12M = item.totalSpent || 0;
      const avgOrderValue = Math.round(totalSpent12M / totalOrders12M);

      const hasPrescription = Boolean(item.hasPrescription);
      const hasChronicKeywords = Boolean(item.hasChronicKeywords);
      const isChronic = hasChronicKeywords || (hasPrescription && totalOrders12M >= 2);
      const customerType = isChronic ? 'CHRONIC_PATIENT' : 'GENERAL_RETAIL';

      // 3. Chấm điểm R (Recency) theo đặc thù chu kỳ dùng thuốc ngành Dược
      let rScore = 1;
      if (isChronic) {
        if (recencyDays <= 25) rScore = 5;
        else if (recencyDays <= 35) rScore = 4;
        else if (recencyDays <= 50) rScore = 3;
        else if (recencyDays <= 75) rScore = 2;
        else rScore = 1;
      } else {
        if (recencyDays <= 20) rScore = 5;
        else if (recencyDays <= 45) rScore = 4;
        else if (recencyDays <= 90) rScore = 3;
        else if (recencyDays <= 150) rScore = 2;
        else rScore = 1;
      }

      // 4. Chấm điểm F (Frequency) thực tế trong 12 tháng
      let fScore = 1;
      if (totalOrders12M >= 8) fScore = 5;
      else if (totalOrders12M >= 5) fScore = 4;
      else if (totalOrders12M >= 3) fScore = 3;
      else if (totalOrders12M >= 2) fScore = 2;
      else fScore = 1;

      // 5. Chấm điểm M (Monetary) phân vị ngành Dược bán lẻ
      let mScore = 1;
      if (totalSpent12M >= 3000000) mScore = 5;
      else if (totalSpent12M >= 1500000) mScore = 4;
      else if (totalSpent12M >= 700000) mScore = 3;
      else if (totalSpent12M >= 300000) mScore = 2;
      else mScore = 1;

      const rfmScoreStr = `${rScore}${fScore}${mScore}`;

      let segment = 'POTENTIAL_LOYALIST';
      let recommendedVoucher = pickVoucher(['WELCOME', 'TUVANPOS', '30K'], 'TUVANPOS');
      let predictedRefillDate: Date | undefined = undefined;

      // 6. Phân cụm và liên kết voucher thực tế
      if (rScore >= 4 && fScore >= 4 && mScore >= 4) {
        segment = 'CHAMPIONS';
        recommendedVoucher = pickVoucher(['VIP', 'DIAMOND', '50%', 'SUMMER30', '30K'], 'SUMMER30');
      } else if (isChronic && (rScore >= 3 || fScore >= 3)) {
        segment = 'LOYAL_CHRONIC';
        recommendedVoucher = pickVoucher(['TIMMACH', 'NGUOICAOTUOI', 'CHRONIC', '30K'], 'TIMMACH2026');
        predictedRefillDate = new Date(lastDate.getTime() + 30 * 24 * 60 * 60 * 1000);
      } else if (rScore <= 2 && (fScore >= 2 || mScore >= 3 || isChronic)) {
        segment = 'AT_RISK';
        recommendedVoucher = pickVoucher(['NGUOICAOTUOI', '30K', 'TUVANPOS', 'WINBACK'], 'NGUOICAOTUOI');
        if (isChronic) {
          predictedRefillDate = new Date(lastDate.getTime() + 30 * 24 * 60 * 60 * 1000);
        }
      } else if (rScore === 1 && fScore === 1) {
        segment = 'HIBERNATING';
        recommendedVoucher = pickVoucher(['30K', 'TUVANPOS', 'WELCOME'], 'TUVANPOS');
      } else {
        segment = 'POTENTIAL_LOYALIST';
        recommendedVoucher = pickVoucher(['TUVANPOS', '30K', '1710'], 'TUVANPOS');
      }

      await this.segmentModel.findOneAndUpdate(
        { phone },
        {
          $set: {
            fullName: item.fullName || 'Khách hàng',
            primaryBranchId: item.primaryBranchId || 'BR-001',
            customerType,
            lastOrderDate: lastDate,
            recencyDays,
            totalOrders12M,
            totalSpent12M,
            avgOrderValue,
            rScore,
            fScore,
            mScore,
            rfmScoreStr,
            segment,
            predictedRefillDate,
            recommendedVoucher,
            lastEvaluatedAt: new Date(),
          },
        },
        { upsert: true, new: true }
      );
    }

    this.logger.log('Hoàn thành tính toán phân cụm RFM thích ứng thành công.');
    return { success: true, totalProcessed: aggregated.length };
  }

  async getCustomerSegmentByPhone(phone: string) {
    if (!phone) return null;
    const seg = await this.segmentModel.findOne({ phone }).lean();
    if (seg) return seg;

    return {
      phone,
      fullName: 'Khách hàng mới',
      segment: 'POTENTIAL_LOYALIST',
      customerType: 'GENERAL_RETAIL',
      rScore: 1,
      fScore: 1,
      mScore: 1,
      rfmScoreStr: '111',
      totalOrders12M: 0,
      totalSpent12M: 0,
      recencyDays: 0,
      avgOrderValue: 0,
      recommendedVoucher: 'TUVANPOS',
    };
  }

  async getRFMOverview(branchId?: string) {
    const filter: any = {};
    if (branchId) filter.primaryBranchId = branchId;

    const segments = await this.segmentModel.find(filter).lean();
    const summary: Record<string, { count: number; totalRevenue: number; avgSpent: number }> = {
      CHAMPIONS: { count: 0, totalRevenue: 0, avgSpent: 0 },
      LOYAL_CHRONIC: { count: 0, totalRevenue: 0, avgSpent: 0 },
      POTENTIAL_LOYALIST: { count: 0, totalRevenue: 0, avgSpent: 0 },
      AT_RISK: { count: 0, totalRevenue: 0, avgSpent: 0 },
      HIBERNATING: { count: 0, totalRevenue: 0, avgSpent: 0 },
    };

    segments.forEach((s: any) => {
      const segName = s.segment || 'POTENTIAL_LOYALIST';
      if (!summary[segName]) {
        summary[segName] = { count: 0, totalRevenue: 0, avgSpent: 0 };
      }
      summary[segName].count++;
      summary[segName].totalRevenue += s.totalSpent12M || 0;
    });

    Object.keys(summary).forEach((k) => {
      if (summary[k].count > 0) {
        summary[k].avgSpent = Math.round(summary[k].totalRevenue / summary[k].count);
      }
    });

    return {
      totalCustomers: segments.length,
      segments: summary,
    };
  }

  async getAtRiskCustomers(query?: { branchId?: string; limit?: number }) {
    const filter: any = { segment: 'AT_RISK' };
    if (query?.branchId) filter.primaryBranchId = query.branchId;

    const limit = query?.limit || 50;
    return await this.segmentModel
      .find(filter)
      .sort({ totalSpent12M: -1 })
      .limit(limit)
      .lean();
  }

  /**
   * Đồng bộ bản ghi user từ auth-service sang wdp301_user (idempotent theo _id).
   * Dùng $setOnInsert để không ghi đè điểm thưởng hay hồ sơ lâm sàng hiện có.
   */
  async syncUserFromAuth(data: {
    id: string;
    email: string;
    fullName?: string;
    role?: string;
    phone?: string;
    avatarUrl?: string;
    googleId?: string;
    isActive?: boolean;
    isEmailVerified?: boolean;
    isApproved?: string;
    branchId?: string | null;
    branchName?: string | null;
    isBranchPIC?: boolean;
  }) {
    if (!data?.id || !Types.ObjectId.isValid(data.id)) {
      return;
    }

    const objectId = new Types.ObjectId(data.id);
    const updateSet: Record<string, any> = {};
    if (data.avatarUrl) updateSet.avatarUrl = data.avatarUrl;
    if (data.phone) updateSet.phone = data.phone;
    if (data.googleId) updateSet.googleId = data.googleId;

    const updateDoc: Record<string, any> = {
      $setOnInsert: {
        _id: objectId,
        email: (data.email || '').toLowerCase().trim(),
        fullName: data.fullName || 'Người dùng ABC Pharmacy',
        passwordHash: 'SYNCED_FROM_AUTH',
        role: data.role || 'user',
        isActive: data.isActive ?? true,
        isEmailVerified: data.isEmailVerified ?? true,
        isApproved: data.isApproved || 'approved',
        branchId: data.branchId || undefined,
        branchName: data.branchName || undefined,
        isBranchPIC: Boolean(data.isBranchPIC),
        points: 0,
        accumulatedPoints: 0,
        tier: 'MEMBER',
      },
    };
    if (Object.keys(updateSet).length > 0) {
      updateDoc.$set = updateSet;
    }

    try {
      await this.userModel.findOneAndUpdate(
        { _id: objectId },
        updateDoc,
        { upsert: true, new: true },
      ).exec();
    } catch (err: any) {
      // Bỏ qua lỗi trùng key nếu user đã tồn tại theo email/phone với _id khác
      if (err?.code !== 11000) {
        this.logger.error(`syncUserFromAuth thất bại cho user ${data.id}: ${err.message}`);
      }
    }
  }
}

