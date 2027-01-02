import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Medicine } from './schemas/medicine.schema';
import { MedicineBatch } from './schemas/medicine-batch.schema';
import { MedicineLocation } from './schemas/medicine-location.schema';
import { BranchInventory } from './schemas/branch-inventory.schema';
import { BranchStockBalance } from './schemas/branch-stock-balance.schema';
import { InventoryCheck } from './schemas/inventory-check.schema';
import { InventoryTransaction } from '../purchase/schemas/inventory-transaction.schema';
import { DispatchOrder } from '../dispatch/schemas/dispatch-order.schema';
import { NationalPharmaService } from '../national-pharma/national-pharma.service';
import { MedicineMapper } from './medicine.mapper';
import { buildSequentialBatchNo } from './batch-naming.helper';
import {
  DEFAULT_BIN_CAPACITY,
  LOW_STOCK_RATIO,
  MAIN_WAREHOUSE_ZONES,
  RESERVE_RACKS,
  claimMainLocationSlot,
  findAvailableBinOrReserve,
  pickLeastLoadedReserveSlot,
  syncBinLocationsStatus,
} from './warehouse-location.helper';

interface StockCheckInput {
  branchId: string;
  performedBy: string;
  notes?: string;
  items: { batchId?: string; medicineId: string; batchNo: string; actualStock: number; reason?: string }[];
}

@Injectable()
export class MedicineService implements OnModuleInit {
  private readonly logger = new Logger(MedicineService.name);

  constructor(
    @InjectModel(Medicine.name) private readonly medicineModel: Model<Medicine>,
    @InjectModel(MedicineBatch.name) private readonly batchModel: Model<MedicineBatch>,
    @InjectModel(MedicineLocation.name) private readonly locationModel: Model<MedicineLocation>,
    @InjectModel(BranchInventory.name) private readonly branchInvModel: Model<BranchInventory>,
    @InjectModel(BranchStockBalance.name) private readonly balanceModel: Model<BranchStockBalance>,
    @InjectModel(InventoryCheck.name) private readonly checkModel: Model<InventoryCheck>,
    @InjectModel(InventoryTransaction.name) private readonly txnModel: Model<InventoryTransaction>,
    private readonly nationalPharmaService: NationalPharmaService,
    @Optional() @InjectModel(DispatchOrder.name) private readonly dispatchOrderModel?: Model<DispatchOrder>,
  ) { }

  onModuleInit() {
    this.syncMedicineStocksInBackground().catch((error) => {
      this.logger.error('Failed to synchronize stock in background:', error);
    });
  }

  private async syncMedicineStocksInBackground() {
    this.logger.log('Starting background stock synchronization for all medicines...');
    const startTime = Date.now();
    try {
      // 1. Fetch all medicines with only _id and stock
      const medicines = await this.medicineModel.find({}, { _id: 1, stock: 1 }).lean().exec();

      // 2. Chỉ lấy các lô ACTIVE còn tồn của Kho Tổng (CENTRAL_WH) để đồng bộ medicines.stock
      const activeBatches = await this.batchModel.find(
        { branchId: 'CENTRAL_WH', status: 'ACTIVE', stock: { $gt: 0 } },
        { medicineId: 1, stock: 1 }
      ).lean().exec();

      // 3. Aggregate active batch stocks in memory by medicineId
      const batchStockMap = new Map<string, number>();
      for (const batch of activeBatches) {
        if (batch.medicineId) {
          const medId = batch.medicineId.toString();
          batchStockMap.set(medId, (batchStockMap.get(medId) || 0) + batch.stock);
        }
      }

      // 4. Compare cached stock and build bulkWrite ops for mismatches
      const bulkOps = [];
      for (const med of medicines) {
        const medId = med._id.toString();
        const actualStock = batchStockMap.get(medId) || 0;
        const currentStock = med.stock || 0;

        if (currentStock !== actualStock) {
          bulkOps.push({
            updateOne: {
              filter: { _id: med._id },
              update: { $set: { stock: actualStock } }
            }
          });
        }
      }

      // 5. Execute bulkWrite if there are mismatched stocks
      if (bulkOps.length > 0) {
        this.logger.log(`Found ${bulkOps.length} medicines with mismatched stock. Syncing...`);
        await this.medicineModel.bulkWrite(bulkOps);
        this.logger.log(`Bulk stock synchronization completed successfully in ${Date.now() - startTime}ms.`);
      }

      // 6. Rà soát và tự động khắc phục các bản ghi tồn kho âm trong BranchStockBalance và Medicines
      const negativeBalances = await this.balanceModel.updateMany(
        { totalStock: { $lt: 0 } },
        { $set: { totalStock: 0, status: 'OUT_OF_STOCK', lastSyncedAt: new Date() } }
      ).exec();
      if (negativeBalances.modifiedCount > 0) {
        this.logger.warn(`Đã tự động sửa ${negativeBalances.modifiedCount} bản ghi tồn kho chi nhánh bị âm về 0.`);
      }

      const negativeMedicines = await this.medicineModel.updateMany(
        { stock: { $lt: 0 } },
        { $set: { stock: 0, status: 'Out of Stock' } }
      ).exec();
      if (negativeMedicines.modifiedCount > 0) {
        this.logger.warn(`Đã tự động sửa ${negativeMedicines.modifiedCount} dược phẩm có tồn kho âm về 0.`);
      }
    } catch (error) {
      this.logger.error('Failed to run background stock synchronization:', error);
    }
  }

  async getMedicineFilters() {
    try {
      this.logger.log('📨 [Inventory MS] Nhận yêu cầu lấy bộ lọc thuốc');
      const categories = await this.medicineModel.distinct('category').exec();
      const classifications = await this.medicineModel.distinct('drug_classification').exec();
      return {
        categories: (categories || []).filter(c => Boolean(c) && typeof c === 'string'),
        classifications: (classifications || []).filter(c => Boolean(c) && typeof c === 'string')
      };
    } catch (error) {
      this.logger.error('Lỗi lấy bộ lọc thuốc, trả về bộ lọc mặc định:', error);
      return {
        categories: ['Kháng sinh', 'Hạ sốt & Giảm đau', 'Tim mạch', 'Tiêu hóa', 'Thực phẩm chức năng', 'Vật tư y tế'],
        classifications: ['PRESCRIPTION', 'NON_PRESCRIPTION', 'SUPPLEMENT']
      };
    }
  }

  // Truy vấn trực tiếp từ MongoDB để đếm số lượng SKU thực tế của các danh mục con
  async getSubCategoryCounts(payload: { category?: string; items: { id: string; searchKeyword?: string; categoryValue?: string }[] }) {
    try {
      const counts: Record<string, number> = {};
      const { category, items } = payload || {};
      if (!Array.isArray(items)) return counts;

      await Promise.all(
        items.map(async (item) => {
          if (!item?.id) return;
          const query: any = {};
          if (item.categoryValue) {
            query.category = item.categoryValue;
          } else {
            if (category) {
              query.category = category;
            }
            if (item.searchKeyword) {
              const safeSearch = item.searchKeyword.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
              query.$or = [
                { name: { $regex: safeSearch, $options: 'i' } },
                { active_ingredient: { $regex: safeSearch, $options: 'i' } },
              ];
            }
          }
          const count = await this.medicineModel.countDocuments(query).exec();
          counts[item.id] = count;
        })
      );
      return counts;
    } catch (error) {
      this.logger.error('Lỗi khi đếm số lượng sub-category từ DB:', error);
      return {};
    }
  }

  async createMedicine(data: any) {
    try {
      this.logger.log(`[createMedicine] Creating new medicine: ${data?.name}`);
      if (!data?.name) {
        throw new RpcException('Tên dược phẩm không được để trống');
      }

      const sku = data.sku || Math.floor(100000 + Math.random() * 900000).toString();
      const barcode = data.barcode || sku;
      const drug_classification = data.drug_classification || 'NORMAL';
      const category = data.category || 'Thuốc thường';
      const unit = data.unit || 'Hộp';
      const price = Number(data.price) || 0;
      const safetyStock = Number(data.safetyStock) || 50;
      const reorderPoint = Number(data.reorderPoint) || 100;
      const initialStock = Number(data.stock) || 0;

      const is_medicine = data.is_medicine !== undefined ? Boolean(data.is_medicine) : true;
      const national_drug_code = data.national_drug_code || data.registration_number || '';
      const national_sync_status = !is_medicine ? 'NOT_REQUIRED' : (data.national_sync_status || 'SYNCED');
      const national_synced_at = is_medicine && national_sync_status === 'SYNCED' ? new Date() : undefined;

      const newMedicine = new this.medicineModel({
        ...data,
        sku,
        barcode,
        drug_classification,
        category,
        unit,
        price,
        safetyStock,
        reorderPoint,
        stock: initialStock,
        status: data.status || 'ACTIVE',
        is_medicine,
        national_drug_code,
        national_sync_status,
        national_synced_at,
      });

      const saved = await newMedicine.save();

      // Nếu có tồn kho khởi tạo, tự động tìm ô trống chuẩn GSP (không ghi đè nhầm vào A-A1-T1-B1)
      if (initialStock > 0) {
        const expDate = data.expiry_date ? new Date(data.expiry_date) : new Date('2027-12-31');
        const medIdStr = saved._id.toString();
        let targetLocation: any = null;

        if (this.locationModel) {
          const existingLoc = await this.locationModel.findOne({ medicineId: medIdStr }).lean().exec();
          if (existingLoc) {
            targetLocation = {
              zone: existingLoc.zone,
              rack: existingLoc.rack,
              shelf: Number(existingLoc.shelf),
              bin: Number(existingLoc.bin),
              slotType: 'MAIN' as const,
            };
          } else {
            targetLocation = await findAvailableBinOrReserve(this.batchModel, this.locationModel, category);
            if (targetLocation.slotType === 'MAIN') {
              await this.locationModel.findOneAndUpdate(
                { medicineId: medIdStr },
                {
                  $set: {
                    medicineId: medIdStr,
                    medicineName: saved.name,
                    unit: saved.unit || 'Hộp',
                    zone: targetLocation.zone,
                    rack: targetLocation.rack,
                    shelf: targetLocation.shelf,
                    bin: targetLocation.bin,
                    binStatus: 'OCCUPIED',
                  },
                },
                { upsert: true, new: true },
              ).exec();
            }
          }
        }

        // Ưu tiên mã lô do người dùng truyền vào; nếu bỏ trống thì sinh mã lô tuần tự LOT-YYMM-<SKU>-01 (tránh mã INIT cũ)
        const requestedBatchNo = String(data.batchNo || '').trim();
        const initialBatchNo =
          requestedBatchNo ||
          buildSequentialBatchNo(saved.sku || medIdStr.substring(0, 6), []);

        await this.batchModel.create({
          medicineId: medIdStr,
          branchId: 'CENTRAL_WH',
          batchNo: initialBatchNo,
          expDate,
          mfgDate: new Date(),
          stock: initialStock,
          importPrice: Math.round(price * 0.7),
          supplierId: data.supplierId || null,
          status: 'ACTIVE',
          ...(targetLocation ? { location: targetLocation } : {}),
        });

        if (this.locationModel && targetLocation?.slotType === 'MAIN') {
          await syncBinLocationsStatus(this.batchModel, this.locationModel, [targetLocation]);
        }
      }

      this.logger.log(`[createMedicine] Successfully created medicine with ID: ${saved._id}`);
      return {
        ...saved.toObject(),
        id: saved._id.toString(),
      };
    } catch (error) {
      this.logger.error(`[createMedicine] Error creating medicine: ${error.message}`, error.stack);
      throw new RpcException(error.message || 'Lỗi khi tạo dược phẩm mới');
    }
  }

  async updateMedicine(id: string, updateData: any) {
    try {
      this.logger.log(`[updateMedicine] Updating medicine with ID: "${id}"`);
      const existing = await this.medicineModel.findById(id).exec();
      if (!existing) {
        throw new RpcException(`Không tìm thấy dược phẩm với ID: ${id}`);
      }

      const { _id, id: medId, ...cleanData } = updateData;
      if (cleanData.price !== undefined) cleanData.price = Number(cleanData.price);
      if (cleanData.safetyStock !== undefined) cleanData.safetyStock = Number(cleanData.safetyStock);
      if (cleanData.reorderPoint !== undefined) cleanData.reorderPoint = Number(cleanData.reorderPoint);

      if (cleanData.is_medicine !== undefined) {
        cleanData.is_medicine = Boolean(cleanData.is_medicine);
        if (!cleanData.is_medicine) {
          cleanData.national_sync_status = 'NOT_REQUIRED';
        }
      }

      if (cleanData.national_sync_status === 'SYNCED' && !cleanData.national_synced_at) {
        cleanData.national_synced_at = new Date();
      }

      const updated = await this.medicineModel.findByIdAndUpdate(
        id,
        { $set: cleanData },
        { new: true }
      ).exec();

      this.logger.log(`[updateMedicine] Successfully updated medicine "${updated?.name}"`);
      return {
        ...updated?.toObject(),
        id: updated?._id.toString(),
      };
    } catch (error) {
      this.logger.error(`[updateMedicine] Error updating medicine "${id}": ${error.message}`, error.stack);
      throw new RpcException(error.message || 'Lỗi khi cập nhật thông tin dược phẩm');
    }
  }

  async getMedicineById(id: string) {
    try {
      if (!id || typeof id !== 'string') {
        throw new RpcException({ message: `Mã thuốc "${id}" không hợp lệ`, statusCode: 400 });
      }
      this.logger.debug(`[getMedicineById] Querying medicine from MongoDB: "${id}"`);

      let medicine: any = null;
      if (id.match(/^[0-9a-fA-F]{24}$/)) {
        medicine = await this.medicineModel.findById(id).exec();
      }

      // Hỗ trợ tra cứu theo SKU, code, barcode nếu id không phải ObjectId hoặc không tìm thấy bằng ObjectId
      if (!medicine) {
        medicine = await this.medicineModel.findOne({
          $or: [
            { sku: id },
            { code: id },
            { barcode: id },
            { national_drug_code: id },
          ],
        }).exec();
      }

      if (!medicine) {
        this.logger.warn(`[getMedicineById] Medicine with ID/SKU "${id}" NOT found in MongoDB!`);
        throw new RpcException({ message: `Medicine with ID ${id} not found in database`, statusCode: 404 });
      }
      const actualId = medicine._id.toString();
      this.logger.debug(`[getMedicineById] Found medicine: "${medicine.name}" (ID: ${actualId})`);

      // Chỉ lấy danh sách lô hàng khả dụng tại Kho Tổng (tránh cộng nhầm lô chi nhánh)
      const batches = await this.batchModel.find({
        branchId: { $in: ['CENTRAL_WH', null, ''] },
        medicineId: actualId,
        status: 'ACTIVE',
        stock: { $gt: 0 },
      }).exec();
      const totalStock = batches.reduce((sum, b) => sum + b.stock, 0);
      this.logger.debug(`[getMedicineById] Found ${batches.length} active batches. Total stock: ${totalStock}`);

      // Tìm hạn dùng gần nhất
      const earliestExpiryStr = MedicineMapper.calculateEarliestExpiry(batches);

      const medObj = medicine.toObject();
      // Chỉ trả về translation_en đã APPROVED hoặc bản demo gắn nhãn DEMO-UNREVIEWED (chặn DRAFT thường/REJECTED)
      const approvedTranslationEn = MedicineMapper.pickDisplayableTranslationEn(medObj.translation_en);
      delete medObj.translation_en;
      const result = {
        ...medObj,
        id: medObj._id.toString(),
        stock: totalStock,
        expiry: earliestExpiryStr,
        status: totalStock > 0 ? 'In Stock' : 'Out of Stock',
        minStock: medicine.safetyStock ?? medicine.reorderPoint ?? 0,
        ...(approvedTranslationEn ? { translation_en: approvedTranslationEn } : {}),
      };
      this.logger.debug(`[getMedicineById] Returning medicine: "${result.name}" (ID: ${result.id}, Stock: ${result.stock}, Status: ${result.status})`);
      return result;
    } catch (error) {
      if (error instanceof RpcException) throw error;
      this.logger.error(`[getMedicineById] Error fetching medicine by ID "${id}": ${error.message}`, error.stack);
      throw new RpcException({ message: error.message || 'Lỗi lấy chi tiết thuốc', statusCode: 500 });
    }
  }

  async updateMedicineStatus(id: string, status: string, stock?: number) {
    try {
      const medicine = await this.medicineModel.findById(id).exec();
      if (!medicine) {
        throw new RpcException({ statusCode: 404, message: 'Medicine not found' });
      }

      // Cập nhật tồn kho trên lô chưa hủy có hạn dùng sớm nhất; nếu chưa có lô nào thì tạo lô tuần tự mới (không dùng INIT-BATCH)
      if (stock !== undefined) {
        const targetBatch = await this.batchModel
          .findOne({ medicineId: id, status: { $ne: 'DISPOSED' } })
          .sort({ expDate: 1 })
          .exec();
        if (targetBatch) {
          targetBatch.stock = stock;
          targetBatch.status =
            targetBatch.expDate && targetBatch.expDate < new Date() ? 'EXPIRED' : 'ACTIVE';
          await targetBatch.save();
        } else {
          const existingBatches = await this.batchModel
            .find({ medicineId: id })
            .select('batchNo')
            .lean()
            .exec();
          const newBatchNo = buildSequentialBatchNo(
            medicine.sku || String(id).substring(0, 6),
            existingBatches.map((b: any) => b.batchNo),
          );
          const fallbackExp = medicine.expiry_date
            ? new Date(medicine.expiry_date)
            : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
          const newBatch = new this.batchModel({
            medicineId: id,
            branchId: 'CENTRAL_WH',
            batchNo: newBatchNo,
            mfgDate: new Date(),
            expDate: fallbackExp,
            stock: stock,
            status: fallbackExp < new Date() ? 'EXPIRED' : 'ACTIVE',
          });
          await newBatch.save();
        }
      }

      // Lấy tồn kho cập nhật mới
      const batches = await this.batchModel.find({ medicineId: id, status: 'ACTIVE', stock: { $gt: 0 } }).exec();
      const totalStock = batches.reduce((sum, b) => sum + b.stock, 0);

      // Cập nhật status và stock cho medicine
      const updatedMedicine = await this.medicineModel.findByIdAndUpdate(
        id,
        { $set: { status, stock: totalStock } },
        { new: true }
      ).exec();

      const earliestExpiryStr = MedicineMapper.calculateEarliestExpiry(batches);

      const medObj = updatedMedicine.toObject();
      return {
        ...medObj,
        id: medObj._id.toString(),
        stock: totalStock,
        expiry: earliestExpiryStr,
        status: totalStock > 0 ? 'In Stock' : 'Out of Stock',
        minStock: updatedMedicine.safetyStock ?? updatedMedicine.reorderPoint ?? 0
      };
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi cập nhật trạng thái thuốc');
    }
  }

  async updateMedicinePriceTiers(id: string, priceTiers: { minQuantity: number; price: number }[]) {
    try {
      const medicine = await this.medicineModel.findById(id).exec();
      if (!medicine) {
        throw new RpcException('Medicine not found');
      }

      // Sắp xếp priceTiers tăng dần theo số lượng tối thiểu để lưu
      const sortedTiers = (priceTiers || []).sort((a, b) => a.minQuantity - b.minQuantity);

      medicine.priceTiers = sortedTiers;
      await medicine.save();

      return {
        success: true,
        message: 'Cập nhật giá bậc thang thành công',
        priceTiers: medicine.priceTiers,
      };
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi cập nhật giá bậc thang');
    }
  }


  async getBranchMedicines(query: any) {
    // Tách biệt hàm xử lý riêng cho branch để có thể dễ dàng custom
    // (ví dụ: chỉ hiện các thuốc đang có lô hàng ở branch)
    // Hiện tại tạm thời gọi lại listMedicines với branchId bắt buộc.
    if (!query.branchId) {
      throw new RpcException('Yêu cầu branchId để lấy danh sách thuốc chi nhánh');
    }

    // Nếu có từ khóa tìm kiếm, tự động điều hướng sang hàm tìm kiếm chuyên biệt của chi nhánh
    if (query.search && String(query.search).trim() !== '') {
      return this.searchBranchMedicines(query);
    }

    if (query.branchStockOnly === 'true' || query.branchStockOnly === true) {
      // Lấy danh sách medicineIds có tồn kho ở chi nhánh từ branch_inventories, branch_stock_balances hoặc legacy batches
      const branchQueryFilter = this.inventoryCheckBranchFilter(query.branchId);
      const [branchInvs, balances, branchBatches] = await Promise.all([
        this.branchInvModel.find({ ...branchQueryFilter, stock: { $gt: 0 } }).select('medicineId').lean().exec(),
        this.balanceModel.find({ ...branchQueryFilter, totalStock: { $gt: 0 } }).select('medicineId').lean().exec(),
        this.batchModel.find({ ...branchQueryFilter, stock: { $gt: 0 } }).select('medicineId').lean().exec(),
      ]);
      const medicineIds = [...new Set([
        ...branchInvs.map(b => b.medicineId),
        ...balances.map(b => b.medicineId),
        ...branchBatches.map(b => b.medicineId),
      ])];
      
      if (medicineIds.length === 0) {
        return { data: [], total: 0, page: query.page || 1, limit: query.limit || 10, totalPages: 0 };
      }
      
      query.medicineIds = medicineIds;
      if (!query.search) {
        query.bypassAiSearch = true; // Chỉ bypass AI search khi không có từ khoá tìm kiếm
      }
    }

    return this.listMedicines(query);
  }

  /**
   * Chuẩn hóa branchId thành mã định danh chính xác duy nhất (Canonical Branch Code)
   * Giúp câu truy vấn database khớp tuyệt đối { branchId: code }, tận dụng B-Tree Index (IXSCAN),
   * triệt tiêu hoàn toàn nguy cơ quét toàn bảng (COLLSCAN) và lỗ hổng ReDoS.
   */
  private normalizeBranchCode(branchId?: string | null): string {
    if (!branchId) return 'CENTRAL_WH';
    const trimmed = String(branchId).trim();
    if (trimmed.toUpperCase() === 'CENTRAL_WH' || trimmed === 'KHO_TONG') return 'CENTRAL_WH';
    const matchNum = trimmed.match(/\d+/);
    if (matchNum) {
      const num = parseInt(matchNum[0], 10);
      return `BR-${String(num).padStart(3, '0')}`;
    }
    return trimmed.toUpperCase();
  }

  /**
   * API CHUYÊN BIỆT: TÌM KIẾM DƯỢC PHẨM TẠI CHI NHÁNH (DEDICATED BRANCH SEARCH)
   * Đảm bảo tính toán 100% chuẩn xác tồn kho chi nhánh, tuyệt đối cấm rò rỉ tồn tổng.
   * Áp dụng Hybrid Search: Barcode/SKU O(1) -> AI Vector (Qdrant) -> Fallback Mongoose Regex,
   * kết hợp nạp số dư từ branch_stock_balances và branch_inventories.
   */
  async searchBranchMedicines(query: {
    branchId: string;
    search?: string;
    keyword?: string;
    page?: number;
    limit?: number;
    branchStockOnly?: boolean;
    category?: string;
    classification?: string;
    minPrice?: number;
    maxPrice?: number;
  }) {
    if (!query.branchId) {
      throw new RpcException('Yêu cầu branchId để tìm kiếm thuốc tại chi nhánh');
    }

    const branchId = String(query.branchId).trim();
    const rawSearch = (query.search || query.keyword || '').trim();
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 100);
    const skip = (page - 1) * limit;

    // Nếu không có từ khóa tìm kiếm, chuyển tiếp sang lấy danh sách chi nhánh thông thường
    if (!rawSearch) {
      return this.getBranchMedicines({ ...query, branchId, page, limit });
    }

    // =========================================================================
    // BƯỚC 1: LỌC DANH SÁCH THUỐC CÓ TỒN TẠI CHI NHÁNH NẾU BẬT branchStockOnly
    // =========================================================================
    let branchAllowedIds: string[] | null = null;
    const branchQueryFilter = this.inventoryCheckBranchFilter(branchId);
    if (query.branchStockOnly === true || String(query.branchStockOnly) === 'true') {
      const [branchInvs, balances, branchBatches] = await Promise.all([
        this.branchInvModel.find({ ...branchQueryFilter, stock: { $gt: 0 } }).select('medicineId').lean().exec(),
        this.balanceModel.find({ ...branchQueryFilter, totalStock: { $gt: 0 } }).select('medicineId').lean().exec(),
        this.batchModel.find({ ...branchQueryFilter, stock: { $gt: 0 } }).select('medicineId').lean().exec(),
      ]);
      branchAllowedIds = [...new Set([
        ...branchInvs.map((b) => b.medicineId),
        ...balances.map((b) => b.medicineId),
        ...branchBatches.map((b) => b.medicineId),
      ])];

      if (branchAllowedIds.length === 0) {
        return {
          data: [],
          total: 0,
          totalPages: 0,
          page,
          limit,
          pagination: { total: 0, totalPages: 0, page, limit },
        };
      }
    }

    // =========================================================================
    // BƯỚC 2: TÌM KIẾM ỨNG VIÊN (CANDIDATE RETRIEVAL)
    // 2.1. Fast-Path Barcode & SKU (O(1))
    // =========================================================================
    const isNumericBarcode = /^[0-9]{8,14}$/.test(rawSearch);
    const isSkuPattern = /^MED-[A-Z0-9-]+$/i.test(rawSearch);
    let candidateMeds: any[] = [];
    let totalCount = 0;

    if (isNumericBarcode || isSkuPattern) {
      const fastFilter: any = {
        $or: [{ barcode: rawSearch }, { sku: rawSearch.toUpperCase() }],
      };
      if (branchAllowedIds && branchAllowedIds.length > 0) {
        fastFilter._id = { $in: branchAllowedIds };
      }
      candidateMeds = await this.medicineModel.find(fastFilter).lean().exec();
      totalCount = candidateMeds.length;
    }

    // 2.2. Tìm kiếm qua Mongoose Multi-word Regex bản địa hiệu năng cao
    if (candidateMeds.length === 0) {
      const words = rawSearch.split(/[\s\-]+/).filter(Boolean);
      const safePattern =
        words.length > 0
          ? words.map((w) => w.replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&')).join('.*')
          : rawSearch.replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&');

      const filterQuery: any = {
        $or: [
          { name: { $regex: safePattern, $options: 'i' } },
          { active_ingredient: { $regex: safePattern, $options: 'i' } },
          { sku: { $regex: safePattern, $options: 'i' } },
          { barcode: { $regex: safePattern, $options: 'i' } },
          // Tìm thêm trên bản dịch tiếng Anh đã APPROVED hoặc DEMO-UNREVIEWED
          ...MedicineMapper.buildDisplayableTranslationSearchClauses(safePattern),
        ],
      };

      const andConditions: any[] = [];
      if (query.category) andConditions.push({ category: query.category });
      if (query.classification) andConditions.push({ drug_classification: query.classification });
      if (query.minPrice !== undefined || query.maxPrice !== undefined) {
        const pCond: any = {};
        if (query.minPrice !== undefined) pCond.$gte = query.minPrice;
        if (query.maxPrice !== undefined) pCond.$lte = query.maxPrice;
        andConditions.push({ price: pCond });
      }
      if (branchAllowedIds && branchAllowedIds.length > 0) {
        andConditions.push({ _id: { $in: branchAllowedIds } });
      }

      if (andConditions.length > 0) {
        filterQuery.$and = andConditions;
      }

      const [dbList, count] = await Promise.all([
        this.medicineModel.find(filterQuery).select('-thong_tin_chi_tiet -cong_dung -luu_y -cach_dung -description -translation_en.cong_dung -translation_en.cach_dung -translation_en.chong_chi_dinh -translation_en.tac_dung_phu -translation_en.canh_bao').skip(skip).limit(limit).lean().exec(),
        this.medicineModel.countDocuments(filterQuery).exec(),
      ]);
      candidateMeds = dbList;
      totalCount = count;
    }

    if (candidateMeds.length === 0) {
      return {
        data: [],
        total: 0,
        totalPages: 0,
        page,
        limit,
        pagination: { total: 0, totalPages: 0, page, limit },
      };
    }

    // =========================================================================
    // BƯỚC 3: NẠP TỒN KHO CHI NHÁNH CHÍNH XÁC 100% (BRANCH STOCK ENRICHMENT)
    // =========================================================================
    const medIds = candidateMeds.map((m) => m._id.toString());
    const canonicalBranchId = this.normalizeBranchCode(branchId);
    const branchCandidates = Array.from(new Set([canonicalBranchId, branchId].filter(Boolean)));
    const batchFilter: any = {
      medicineId: { $in: medIds },
      branchId: branchCandidates.length === 1 ? canonicalBranchId : { $in: branchCandidates },
    };

    const [balances, branchInvs, batches] = await Promise.all([
      this.balanceModel.find({ ...branchQueryFilter, medicineId: { $in: medIds } }).lean().exec(),
      this.branchInvModel
        .find({ ...branchQueryFilter, medicineId: { $in: medIds }, status: 'ACTIVE', stock: { $gt: 0 } })
        .lean()
        .exec(),
      this.batchModel.find(batchFilter).lean().exec(),
    ]);

    const balancesMap = new Map<string, number>();
    for (const b of balances) {
      balancesMap.set(b.medicineId, b.totalStock);
    }

    const invMap = new Map<string, any[]>();
    for (const inv of branchInvs) {
      const list = invMap.get(inv.medicineId) || [];
      list.push(inv);
      invMap.set(inv.medicineId, list);
    }

    const batchesByMedId = MedicineMapper.groupBatchesByMedicineId(batches);

    // =========================================================================
    // BƯỚC 4: MAPPING VÀ CHẶN HOÀN TOÀN RÒ RỈ TỒN TỔNG (ZERO LEAK GUARANTEE)
    // =========================================================================
    const mappedData = candidateMeds.map((med) => {
      const medId = med._id.toString();
      const medBatches = batchesByMedId.get(medId) || [];
      const branchInvsForMed = invMap.get(medId) || [];
      const hasBalance = balancesMap.has(medId);
      const balanceStockVal = balancesMap.get(medId);

      // Nếu không có bản ghi balance và không có lô hàng nào ở chi nhánh, gán dứt khoát 0 (không fallback tồn chuỗi)
      const safeBalanceStock = hasBalance
        ? balanceStockVal
        : branchInvsForMed.length > 0
        ? branchInvsForMed.reduce((sum, b) => sum + Number(b.stock || 0), 0)
        : 0;

      return MedicineMapper.toListItemDto(med, medBatches, {
        dbMed: med,
        branchId,
        specificBranchInvs: branchInvsForMed,
        balanceStock: safeBalanceStock,
      });
    });

    // =========================================================================
    // BƯỚC 5: SMART RE-RANKING (Thuốc còn hàng tại chi nhánh xếp trước)
    // =========================================================================
    mappedData.sort((a, b) => {
      if (a.stock > 0 && b.stock <= 0) return -1;
      if (a.stock <= 0 && b.stock > 0) return 1;
      return 0;
    });

    const totalPages = Math.ceil(totalCount / limit);
    return {
      data: mappedData,
      total: totalCount,
      totalPages,
      page,
      limit,
      pagination: {
        total: totalCount,
        totalPages,
        page,
        limit,
      },
    };
  }

  async listMedicines(query: {
    page?: number;
    limit?: number;
    search?: string;
    category?: string;
    classification?: string;
    targetGroup?: string;
    minPrice?: number;
    maxPrice?: number;
    flavour?: string;
    country?: string;
    brand?: string;
    indication?: string;
    brandOrigin?: string;
    branchId?: string;
    medicineIds?: string[];
    bypassAiSearch?: boolean;
  }) {
    try {
      const page = query.page || 1;
      const limit = query.limit || 10;
      const search = query.search || '';
      const category = query.category || '';
      const classification = query.classification || '';
      const targetGroup = query.targetGroup || '';
      const minPrice = query.minPrice;
      const maxPrice = query.maxPrice;
      const flavour = query.flavour || '';
      const country = query.country || '';
      const brand = query.brand || '';
      const indication = query.indication || '';
      const brandOrigin = query.brandOrigin || '';
      const skip = (page - 1) * limit;

      // Xây dựng các điều kiện lọc tiêu chuẩn
      const conditions: any[] = [];
      if (query.medicineIds && query.medicineIds.length > 0) {
        conditions.push({ _id: { $in: query.medicineIds } });
      }
      if (category) conditions.push({ category });
      if (classification) conditions.push({ drug_classification: classification });
      if (targetGroup) {
        conditions.push({ 'thong_tin_chi_tiet.Đối tượng sử dụng': { $regex: targetGroup, $options: 'i' } });
      }
      if (minPrice !== undefined || maxPrice !== undefined) {
        const priceCond: any = {};
        if (minPrice !== undefined) priceCond.$gte = minPrice;
        if (maxPrice !== undefined) priceCond.$lte = maxPrice;
        conditions.push({ price: priceCond });
      }
      if (flavour) {
        conditions.push({ 'thong_tin_chi_tiet.Mùi vị/ Mùi hương': { $regex: flavour, $options: 'i' } });
      }
      if (country) {
        conditions.push({ 'thong_tin_chi_tiet.Nước sản xuất': { $regex: country, $options: 'i' } });
      }
      if (brand) {
        conditions.push({
          $or: [
            { manufacturer: { $regex: brand, $options: 'i' } },
            { 'thong_tin_chi_tiet.Nhà sản xuất': { $regex: brand, $options: 'i' } }
          ]
        });
      }
      if (indication) {
        conditions.push({
          $or: [
            { cong_dung: { $regex: indication, $options: 'i' } },
            { 'thong_tin_chi_tiet.Chỉ định': { $regex: indication, $options: 'i' } }
          ]
        });
      }
      if (brandOrigin) {
        conditions.push({ 'thong_tin_chi_tiet.Xuất xứ thương hiệu': { $regex: brandOrigin, $options: 'i' } });
      }

      // Xoá logic filter cứng `stock > 0` theo branchId ở đây để
      // các thuốc hết hàng (stock = 0) vẫn được trả về trong kết quả tìm kiếm.
      // Khi đó, UI sẽ hiển thị Tồn kho: 0 và cho phép user bấm "Gợi ý thay thế".
      if (search && !query.bypassAiSearch) {
        // TÌM KIẾM VECTOR QUA AI SERVICE kèm cơ chế dự phòng Mongoose Regex
        let aiServiceUrl = `http://ai-service:8000/api/ai/medicines?search=${encodeURIComponent(search)}&page=${page}&limit=${limit}`;
        if (category) aiServiceUrl += `&category=${encodeURIComponent(category)}`;
        if (classification) aiServiceUrl += `&classification=${encodeURIComponent(classification)}`;

        let mappedAiData: any[] = [];
        let aiTotal = 0;
        let useFallback = query.bypassAiSearch || false;

        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout
          const response = await fetch(aiServiceUrl, {
            headers: {
              'X-Internal-Token': process.env.INTERNAL_SERVICE_TOKEN || '',
            },
            signal: controller.signal,
          });
          clearTimeout(timeoutId);
          if (!response.ok) {
            useFallback = true;
          } else {

            const resJson = await response.json();
            let aiData = resJson.data || [];

            // Áp dụng các bộ lọc nâng cao trực tiếp trên bộ nhớ cho dữ liệu từ AI (escape regex chống ReDoS)
            const safeRegex = (raw: string) =>
              new RegExp(String(raw).slice(0, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            if (targetGroup || minPrice !== undefined || maxPrice !== undefined || flavour || country || brand || indication || brandOrigin) {
              aiData = aiData.filter((med: any) => {
                if (targetGroup) {
                  const val = med.thong_tin_chi_tiet?.['Đối tượng sử dụng'] || '';
                  if (!safeRegex(targetGroup).test(val)) return false;
                }
                if (minPrice !== undefined && med.price < minPrice) return false;
                if (maxPrice !== undefined && med.price > maxPrice) return false;
                if (flavour) {
                  const val = med.thong_tin_chi_tiet?.['Mùi vị/ Mùi hương'] || '';
                  if (!safeRegex(flavour).test(val)) return false;
                }
                if (country) {
                  const val = med.thong_tin_chi_tiet?.['Nước sản xuất'] || '';
                  if (!safeRegex(country).test(val)) return false;
                }
                if (brand) {
                  const val1 = med.manufacturer || '';
                  const val2 = med.thong_tin_chi_tiet?.['Nhà sản xuất'] || '';
                  const brandRegex = safeRegex(brand);
                  if (!brandRegex.test(val1) && !brandRegex.test(val2)) return false;
                }
                if (indication) {
                  const val1 = med.cong_dung || '';
                  const val2 = med.thong_tin_chi_tiet?.['Chỉ định'] || '';
                  const indicationRegex = safeRegex(indication);
                  if (!indicationRegex.test(val1) && !indicationRegex.test(val2)) return false;
                }
                if (brandOrigin) {
                  const val = med.thong_tin_chi_tiet?.['Xuất xứ thương hiệu'] || '';
                  if (!safeRegex(brandOrigin).test(val)) return false;
                }
                return true;
              });
            }

            aiTotal = resJson.total !== undefined ? resJson.total : aiData.length;
            if (targetGroup || minPrice !== undefined || maxPrice !== undefined || flavour || country || brand || indication || brandOrigin) {
              aiTotal = aiData.length;
            }

            if (aiData.length === 0 && !targetGroup && minPrice === undefined && maxPrice === undefined && !flavour && !country && !brand && !indication && !brandOrigin) {
              useFallback = true;
            } else {
              // Lọc đối chiếu kết quả từ AI với cơ sở dữ liệu thực tế để tránh trả về thuốc không tồn tại
              const rawAiMedIds = aiData.map((med: any) => (med._id || med.id || '').toString()).filter(id => id);
              const existingMeds = await this.medicineModel.find({ _id: { $in: rawAiMedIds } }).select('_id stock price barcode sku units').lean().exec();
              const existingMedIds = new Set(existingMeds.map(m => m._id.toString()));
              const existingMedMap = new Map(existingMeds.map(m => [m._id.toString(), m]));

              aiData = aiData.filter((med: any) => existingMedIds.has((med._id || med.id || '').toString()));
              if (query.medicineIds && query.medicineIds.length > 0) {
                const allowedSet = new Set(query.medicineIds.map(id => id.toString()));
                aiData = aiData.filter((med: any) => allowedSet.has((med._id || med.id || '').toString()));
              }
              const aiMedIds = aiData.map((med: any) => (med._id || med.id || '').toString());

              // Truy vấn lô hàng cho các kết quả từ AI Service
              const batchFilter: any = { medicineId: { $in: aiMedIds } };
              if (query.branchId) {
                if (query.branchId === 'CENTRAL_WH') {
                  batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
                } else {
                  const canonicalBranchId = this.normalizeBranchCode(query.branchId);
                  const branchCandidates = Array.from(new Set([canonicalBranchId, query.branchId].filter(Boolean)));
                  batchFilter.branchId = branchCandidates.length === 1 ? canonicalBranchId : { $in: branchCandidates };
                }
              }
              const aiBatches = await this.batchModel
                .find(batchFilter)
                .select('medicineId branchId batchNo expDate stock status')
                .lean()
                .exec();
              const aiBatchesByMedId = MedicineMapper.groupBatchesByMedicineId(aiBatches);

              // Truy vấn bảng cân bằng kho và tồn kho vật lý chi nhánh cho kết quả AI Search
              const aiBranchBalancesMap = new Map<string, number>();
              const aiBranchInvMap = new Map<string, any[]>();
              if (query.branchId && query.branchId !== 'CENTRAL_WH' && query.branchId !== 'all') {
                const branchQueryFilter = this.inventoryCheckBranchFilter(query.branchId);
                const [balances, branchInvs] = await Promise.all([
                  this.balanceModel.find({
                    ...branchQueryFilter,
                    medicineId: { $in: aiMedIds }
                  }).lean().exec(),
                  this.branchInvModel.find({
                    ...branchQueryFilter,
                    medicineId: { $in: aiMedIds },
                    status: 'ACTIVE',
                    stock: { $gt: 0 }
                  }).lean().exec()
                ]);

                for (const bal of balances) {
                  aiBranchBalancesMap.set(bal.medicineId, bal.totalStock);
                }
                for (const binv of branchInvs) {
                  const list = aiBranchInvMap.get(binv.medicineId) || [];
                  list.push(binv);
                  aiBranchInvMap.set(binv.medicineId, list);
                }
              }

              mappedAiData = aiData.map((med: any) => {
                const medId = (med._id || med.id || '').toString();
                const dbMed = existingMedMap.get(medId);
                const medBatches = aiBatchesByMedId.get(medId) || [];
                return MedicineMapper.toListItemDto(med, medBatches, {
                  dbMed,
                  branchId: query.branchId,
                  specificBranchInvs: aiBranchInvMap.get(medId) || [],
                  balanceStock: aiBranchBalancesMap.get(medId),
                });
              });
            }
          }
        } catch (fetchError) {
          this.logger.error(`AI Service failed or returned error: ${fetchError.message}. Using Mongoose fallback search.`);
          useFallback = true;
        }

        if (useFallback) {
          this.logger.log(`Executing fallback Mongoose regex search for "${search}"`);
          const filterQuery: any = {};
          const conditionsCopy = [...conditions];
          // Chuẩn hóa từ khóa tìm kiếm: hỗ trợ tìm đa từ thông minh (ví dụ: "omega 3" khớp "Omega-3", "Omega 3")
          const searchWords = search.trim().split(/[\s\-]+/).filter(Boolean);
          const safeSearchPattern = searchWords.length > 0
            ? searchWords.map(w => w.replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&')).join('.*')
            : search.replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&');
          conditionsCopy.push({
            $or: [
              { name: { $regex: safeSearchPattern, $options: 'i' } },
              { active_ingredient: { $regex: safeSearchPattern, $options: 'i' } },
              { sku: { $regex: safeSearchPattern, $options: 'i' } },
              { barcode: { $regex: safeSearchPattern, $options: 'i' } },
              // Tìm thêm trên bản dịch tiếng Anh đã APPROVED hoặc DEMO-UNREVIEWED
              ...MedicineMapper.buildDisplayableTranslationSearchClauses(safeSearchPattern),
            ]
          });
          filterQuery.$and = conditionsCopy;

          const [data, total] = await Promise.all([
            this.medicineModel.find(filterQuery).select('-thong_tin_chi_tiet -cong_dung -luu_y -cach_dung -description -translation_en.cong_dung -translation_en.cach_dung -translation_en.chong_chi_dinh -translation_en.tac_dung_phu -translation_en.canh_bao').skip(skip).limit(Number(limit)).lean().exec(),
            this.medicineModel.countDocuments(filterQuery).exec(),
          ]);

          const medIds = data.map(med => med._id.toString());
          const batchFilter: any = { medicineId: { $in: medIds } };
          if (query.branchId) {
            if (query.branchId === 'CENTRAL_WH') {
              batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
            } else {
              const canonicalBranchId = this.normalizeBranchCode(query.branchId);
              const branchCandidates = Array.from(new Set([canonicalBranchId, query.branchId].filter(Boolean)));
              batchFilter.branchId = branchCandidates.length === 1 ? canonicalBranchId : { $in: branchCandidates };
            }
          }
          const allBatches = await this.batchModel
            .find(batchFilter)
            .select('medicineId branchId batchNo expDate stock status')
            .lean()
            .exec();

          // Truy vấn bảng cân bằng kho và tồn kho vật lý chi nhánh cho Mongoose Fallback Search
          const fallbackBranchBalancesMap = new Map<string, number>();
          const fallbackBranchInvMap = new Map<string, any[]>();
          if (query.branchId && query.branchId !== 'CENTRAL_WH' && query.branchId !== 'all') {
            const branchQueryFilter = this.inventoryCheckBranchFilter(query.branchId);
            const [balances, branchInvs] = await Promise.all([
              this.balanceModel.find({
                ...branchQueryFilter,
                medicineId: { $in: medIds }
              }).lean().exec(),
              this.branchInvModel.find({
                ...branchQueryFilter,
                medicineId: { $in: medIds },
                status: 'ACTIVE',
                stock: { $gt: 0 }
              }).lean().exec()
            ]);

            for (const bal of balances) {
              fallbackBranchBalancesMap.set(bal.medicineId, bal.totalStock);
            }
            for (const binv of branchInvs) {
              const list = fallbackBranchInvMap.get(binv.medicineId) || [];
              list.push(binv);
              fallbackBranchInvMap.set(binv.medicineId, list);
            }
          }

          const batchesByMedId = MedicineMapper.groupBatchesByMedicineId(allBatches);

          const mappedData = data.map((med) => {
            const medId = med._id.toString();
            const medBatches = batchesByMedId.get(medId) || [];
            return MedicineMapper.toListItemDto(med, medBatches, {
              branchId: query.branchId,
              specificBranchInvs: fallbackBranchInvMap.get(medId) || [],
              balanceStock: fallbackBranchBalancesMap.get(medId),
            });
          });

          return {
            data: mappedData,
            total,
            totalPages: Math.ceil(total / Number(limit)),
            page: Number(page),
            limit: Number(limit),
            pagination: {
              total,
              totalPages: Math.ceil(total / Number(limit)),
              page: Number(page),
              limit: Number(limit),
            },
          };
        }

        return {
          data: mappedAiData,
          total: aiTotal,
          totalPages: Math.ceil(aiTotal / Number(limit)),
          page: Number(page),
          limit: Number(limit),
          pagination: {
            total: aiTotal,
            totalPages: Math.ceil(aiTotal / Number(limit)),
            page: Number(page),
            limit: Number(limit),
          },
        };
      } else {
        // CUỘN TRANG PHÂN TRANG MONGOOSE (Chế độ mặc định / Dự phòng khi không dùng AI)
        const filterQuery: any = {};
        const conditionsCopy = [...conditions];
        if (search) {
          // Chuẩn hóa từ khóa tìm kiếm: hỗ trợ tìm đa từ thông minh (ví dụ: "omega 3" khớp "Omega-3", "Omega 3")
          const searchWords = search.trim().split(/[\s\-]+/).filter(Boolean);
          const safeSearchPattern = searchWords.length > 0
            ? searchWords.map(w => w.replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&')).join('.*')
            : search.replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&');
          conditionsCopy.push({
            $or: [
              { name: { $regex: safeSearchPattern, $options: 'i' } },
              { active_ingredient: { $regex: safeSearchPattern, $options: 'i' } },
              { sku: { $regex: safeSearchPattern, $options: 'i' } },
              { barcode: { $regex: safeSearchPattern, $options: 'i' } },
              // Tìm thêm trên bản dịch tiếng Anh đã APPROVED hoặc DEMO-UNREVIEWED
              ...MedicineMapper.buildDisplayableTranslationSearchClauses(safeSearchPattern),
            ]
          });
        }
        if (conditionsCopy.length > 0) {
          filterQuery.$and = conditionsCopy;
        }

        const [data, total] = await Promise.all([
          this.medicineModel.find(filterQuery).select('-thong_tin_chi_tiet -cong_dung -luu_y -cach_dung -description -translation_en.cong_dung -translation_en.cach_dung -translation_en.chong_chi_dinh -translation_en.tac_dung_phu -translation_en.canh_bao').skip(skip).limit(Number(limit)).lean().exec(),
          this.medicineModel.countDocuments(filterQuery).exec(),
        ]);

        // Truy vấn lô hàng cho toàn bộ danh sách kết quả hiển thị
        const medIds = data.map(med => med._id.toString());
        const batchFilter: any = { medicineId: { $in: medIds } };
        if (query.branchId && query.branchId !== 'all') {
          const bId = String(query.branchId).trim();
          if (bId === 'CENTRAL_WH') {
            batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
          } else {
            const canonicalBranchId = this.normalizeBranchCode(bId);
            const branchCandidates = Array.from(new Set([canonicalBranchId, bId].filter(Boolean)));
            batchFilter.branchId = branchCandidates.length === 1 ? canonicalBranchId : { $in: branchCandidates };
          }
        } else if (!query.branchId) {
          batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
        }
        const allBatches = await this.batchModel
          .find(batchFilter)
          .select('medicineId branchId batchNo expDate stock status')
          .lean()
          .exec();

        // =========================================================================
        // KIẾN TRÚC PHÂN TÁCH KHO VẬT LÝ (Phương án 2):
        // Nếu có branchId, ưu tiên truy vấn collection vật lý riêng branch_inventories & bảng số dư branch_stock_balances
        // =========================================================================
        const branchBalancesMap = new Map<string, number>();
        const branchInvMap = new Map<string, any[]>();

        if (query.branchId && query.branchId !== 'CENTRAL_WH' && query.branchId !== 'all') {
          const branchQueryFilter = this.inventoryCheckBranchFilter(query.branchId);
          const [balances, branchInvs] = await Promise.all([
            this.balanceModel.find({
              ...branchQueryFilter,
              medicineId: { $in: medIds }
            }).lean().exec(),
            this.branchInvModel.find({
              ...branchQueryFilter,
              medicineId: { $in: medIds },
              status: 'ACTIVE',
              stock: { $gt: 0 }
            }).lean().exec()
          ]);

          for (const bal of balances) {
            branchBalancesMap.set(bal.medicineId, bal.totalStock);
          }
          for (const binv of branchInvs) {
            const list = branchInvMap.get(binv.medicineId) || [];
            list.push(binv);
            branchInvMap.set(binv.medicineId, list);
          }
        }

        const batchesByMedId = MedicineMapper.groupBatchesByMedicineId(allBatches);

        const mappedData = data.map((med) => {
          const medId = med._id.toString();
          const medBatches = batchesByMedId.get(medId) || [];
          return MedicineMapper.toListItemDto(med, medBatches, {
            branchId: query.branchId,
            specificBranchInvs: branchInvMap.get(medId) || [],
            balanceStock: branchBalancesMap.get(medId),
          });
        });

        return {
          data: mappedData,
          total,
          totalPages: Math.ceil(total / Number(limit)),
          page: Number(page),
          limit: Number(limit),
          pagination: {
            total,
            totalPages: Math.ceil(total / Number(limit)),
            page: Number(page),
            limit: Number(limit),
          },
        };
      }
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi danh sách thuốc');
    }
  }

  /**
   * Thống kê tổng quan tồn kho theo chi nhánh hoặc toàn chuỗi.
   * Sử dụng MongoDB Aggregation ($facet) để tính toán trực tiếp tại DB,
   * tránh tải hàng chục nghìn lô hàng về RAM Node.js gây OOM / 504 Timeout.
   */
  async getInventoryStats(branchId?: string) {
    try {
      const today = new Date();
      const ninetyDaysFromNow = new Date();
      ninetyDaysFromNow.setDate(today.getDate() + 90);

      const batchQuery: any = { stock: { $gt: 0 } };
      if (branchId && branchId !== 'all') {
        if (branchId === 'CENTRAL_WH') {
          batchQuery.branchId = { $in: ['CENTRAL_WH', null, ''] };
        } else {
          batchQuery.branchId = branchId;
        }
      }

      const [medicines, batchAgg] = await Promise.all([
        this.medicineModel.find().select('price').lean().exec(),
        this.batchModel.aggregate([
          { $match: batchQuery },
          {
            $facet: {
              // Gom nhóm tổng tồn kho đang hoạt động theo từng mã thuốc
              activeByMed: [
                { $match: { status: 'ACTIVE', stock: { $gt: 0 } } },
                { $group: { _id: '$medicineId', stock: { $sum: '$stock' } } },
              ],
              // Đếm trực tiếp số lô hết hạn và sắp hết hạn tại DB
              expiryStats: [
                {
                  $group: {
                    _id: null,
                    expiredCount: {
                      $sum: { $cond: [{ $lt: ['$expDate', today] }, 1, 0] },
                    },
                    soonToExpireCount: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $gte: ['$expDate', today] },
                              { $lte: ['$expDate', ninetyDaysFromNow] },
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        ]).exec(),
      ]);

      const totalMedicines = medicines.length;
      const medPriceMap = new Map(medicines.map((m) => [m._id.toString(), m.price || 0]));

      const facetResult = batchAgg?.[0] || {};
      const activeByMed: Array<{ _id: string; stock: number }> = facetResult.activeByMed || [];
      const expirySummary = facetResult.expiryStats?.[0] || {
        expiredCount: 0,
        soonToExpireCount: 0,
      };

      let totalStock = 0;
      let totalValue = 0;
      let lowStockCount = 0;
      let inStockMedCount = 0;

      for (const item of activeByMed) {
        // Bỏ qua batch mồ côi không còn tồn tại thuốc tương ứng để tránh lệch số liệu tồn kho
        if (!medPriceMap.has(item._id)) continue;
        const medStock = item.stock || 0;
        if (medStock <= 0) continue;

        inStockMedCount++;
        totalStock += medStock;
        const price = medPriceMap.get(item._id) || 0;
        totalValue += price * medStock;

        if (medStock <= 50) {
          lowStockCount++;
        }
      }

      const outOfStockCount = Math.max(0, totalMedicines - inStockMedCount);

      return {
        totalMedicines,
        totalStock,
        totalValue,
        lowStockCount,
        outOfStockCount,
        expiredCount: expirySummary.expiredCount || 0,
        soonToExpireCount: expirySummary.soonToExpireCount || 0,
      };
    } catch (error) {
      throw new RpcException({
        message: error.message || 'Lỗi thống kê hàng tồn kho',
        statusCode: 500,
      });
    }
  }

  async getExpirationReport(branchId?: string) {
    try {
      const today = new Date();
      const ninetyDaysFromNow = new Date();
      ninetyDaysFromNow.setDate(today.getDate() + 90);

      const batchFilter: any = {
        stock: { $gt: 0 },
        expDate: { $lte: ninetyDaysFromNow },
        status: { $ne: 'DISPOSED' }
      };
      if (branchId && branchId !== 'all') {
        if (branchId === 'CENTRAL_WH') {
          batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
        } else {
          batchFilter.branchId = branchId;
        }
      }

      // Hỗ trợ cả kho chi nhánh (branch_inventories) và kho tổng (batches)
      // Sắp xếp theo hạn dùng tăng dần và giới hạn tối đa 500 lô để chống tràn RAM & gói tin Kafka 1MB
      const isBranchWarehouse = Boolean(branchId && branchId !== 'CENTRAL_WH' && branchId !== 'all');
      const batches = isBranchWarehouse
        ? await this.branchInvModel
            .find(batchFilter)
            .select('medicineId batchNo expDate stock status branchId')
            .sort({ expDate: 1 })
            .limit(500)
            .lean()
            .exec()
        : await this.batchModel
            .find(batchFilter)
            .select('medicineId batchNo expDate stock status branchId location')
            .sort({ expDate: 1 })
            .limit(500)
            .lean()
            .exec();

      const medIds = [...new Set(batches.map(b => b.medicineId))];
      // Truy vấn đầy đủ thông tin hình ảnh, hoạt chất, số đăng ký và quy cách dược phẩm
      const medicines = await this.medicineModel.find({ _id: { $in: medIds } })
        .select('name category unit price image images active_ingredient registration_number barcode brand country')
        .lean()
        .exec();
      const medMap = new Map<string, any>(medicines.map(m => [m._id.toString(), m]));

      const report = batches
        .map(b => {
          const med: any = medMap.get(b.medicineId);
          const expDate = new Date(b.expDate);

          let status = 'ACTIVE';
          if (expDate < today) {
            status = 'EXPIRED';
          } else if (expDate <= ninetyDaysFromNow) {
            status = 'SOON_TO_EXPIRE';
          }

          const medImage = med?.image || (Array.isArray(med?.images) && med.images[0]) || '';
          const medImages = Array.isArray(med?.images) && med.images.length > 0 ? med.images : (medImage ? [medImage] : []);

          return {
            id: b._id.toString(),
            medicineId: b.medicineId,
            medicineName: med ? med.name : 'Thuốc không xác định',
            category: med ? med.category : 'Chưa phân loại',
            unit: med ? med.unit : 'Hộp',
            batchNo: b.batchNo,
            expDate: expDate.toISOString().split('T')[0],
            stock: b.stock,
            status: status,
            batchStatus: b.status,
            price: med ? med.price : 0,
            image: medImage,
            images: medImages,
            active_ingredient: med?.active_ingredient || '',
            registrationNumber: med?.registration_number || '',
            barcode: med?.barcode || '',
            brand: med?.brand || med?.manufacturer || '',
            country: med?.country || med?.country_of_origin || '',
            branchId: b.branchId || (isBranchWarehouse ? branchId : 'CENTRAL_WH'),
            location: (b as any).location || null,
          };
        })
        .filter(item => item.status === 'EXPIRED' || item.status === 'SOON_TO_EXPIRE')
        .sort((a, b) => new Date(a.expDate).getTime() - new Date(b.expDate).getTime());

      return report;
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi lấy báo cáo hết hạn');
    }
  }

  async handleExpirationAction(data: {
    batchId?: string;
    branchId?: string;
    medicineId?: string;
    batchNo?: string;
    action: 'DISPOSE' | 'RETURN_SUPPLIER' | 'DISCOUNT';
    quantity: number;
    notes?: string;
    discountPrice?: number;
    performedBy?: string;
  }) {
    try {
      const { batchId, action, quantity, notes, discountPrice, performedBy, medicineId, batchNo } = data;
      this.logger.log(`Handling expiration action: ${action} for batch ${batchId || batchNo} (branch: ${data.branchId || 'CENTRAL_WH'})`);

      if (batchId ? !Types.ObjectId.isValid(batchId) : !medicineId || !batchNo) {
        throw new RpcException({ message: 'Cần chọn ID lô hoặc mã thuốc và số lô', statusCode: 400 });
      }

      // Xác định ngữ cảnh kho chi nhánh hay kho tổng
      const isCentral = !data.branchId || data.branchId === 'CENTRAL_WH';
      let batch: any = null;
      let isBranchBatch = false;

      if (!isCentral) {
        // Tìm kiếm lô trong kho chi nhánh tương ứng
        const branchFilter = {
          branchId: data.branchId,
          ...(batchId ? { _id: batchId } : { medicineId, batchNo }),
        };
        const branchBatches = await this.branchInvModel.find(branchFilter).limit(2).exec();
        if (branchBatches.length > 1) {
          throw new RpcException({ message: 'Số lô bị trùng trong kho chi nhánh. Vui lòng chọn theo ID lô.', statusCode: 409 });
        }
        if (branchBatches.length === 1) {
          batch = branchBatches[0];
          isBranchBatch = true;
        }
      }

      // Nếu không tìm thấy ở kho chi nhánh hoặc thao tác tại Kho Tổng, tìm trong batchModel
      if (!batch) {
        const batchFilter = {
          ...this.inventoryCheckBranchFilter(data.branchId),
          ...(batchId ? { _id: batchId } : { medicineId, batchNo }),
        };
        const batches = await this.batchModel.find(batchFilter).limit(2).exec();
        if (batches.length > 1) {
          throw new RpcException({ message: 'Số lô bị trùng trong kho. Vui lòng chọn theo ID lô.', statusCode: 409 });
        }
        batch = batches[0];
      }

      if (!batch) {
        throw new RpcException('Không tìm thấy lô thuốc này trong kho');
      }

      const medicine = await this.medicineModel.findById(batch.medicineId).exec();
      if (!medicine) {
        throw new RpcException('Không tìm thấy dược phẩm tương ứng');
      }

      const effectiveBranchId = batch.branchId || data.branchId || 'CENTRAL_WH';

      if (action === 'DISPOSE') {
        // Không được phép xuất hủy phần hàng đang giữ chỗ trong giỏ Tote (reservedQty)
        const reservedQty = isBranchBatch ? 0 : Math.max(0, Number(batch.reservedQty || 0));
        const availableForDispose = Math.max(0, Number(batch.stock || 0) - reservedQty);
        if (availableForDispose <= 0 && Number(batch.stock || 0) > 0 && reservedQty > 0) {
          throw new RpcException({
            statusCode: 409,
            message: `Lô ${batch.batchNo} đang có ${reservedQty} đơn vị được giữ chỗ trên phiếu xuất. Vui lòng trả hàng về khay trước khi xuất hủy.`,
          });
        }
        const actualDeduct = Math.min(availableForDispose, quantity);
        if (actualDeduct <= 0) {
          throw new RpcException('Số lượng hủy không hợp lệ hoặc lô hàng đã hết');
        }

        const stockBefore = batch.stock;
        batch.stock -= actualDeduct;
        if (batch.stock === 0) {
          batch.status = 'DISPOSED';
        }
        await batch.save();

        const txn = new this.txnModel({
          type: 'DISPOSE',
          medicineId: batch.medicineId,
          medicineName: medicine.name,
          batchNo: batch.batchNo,
          batchId: batch._id ? batch._id.toString() : batchId,
          branchId: effectiveBranchId,
          quantityChange: -actualDeduct,
          stockBefore,
          stockAfter: batch.stock,
          referenceType: 'EXPIRED_DISPOSAL',
          performedBy: performedBy || 'Quản lý',
          notes: notes || 'Xuất hủy thuốc hết hạn/cận hạn',
        });
        await txn.save();

        if (!isBranchBatch) {
          await this.syncMedicineStock(batch.medicineId);
          if (this.locationModel && batch.location) {
            await syncBinLocationsStatus(this.batchModel, this.locationModel, [batch.location]);
          }
        }

        // Tự động liên thông CSDL Dược Quốc gia (BPMN 3 - Xuất hủy thuốc hết hạn theo Thông tư 11/2025)
        try {
          await this.nationalPharmaService.syncDisposal({
            medicineId: batch.medicineId,
            batchNo: batch.batchNo,
            quantity: actualDeduct,
            expDate: batch.expDate,
            branchId: effectiveBranchId,
            notes: notes || 'Xuất hủy thuốc hết hạn/cận hạn',
          });
        } catch (gppErr: any) {
          this.logger.warn(`[CSDL Dược Disposal Warning] ${gppErr.message}`);
        }

        return {
          success: true,
          message: `Đã xuất hủy thành công ${actualDeduct} đơn vị của lô ${batch.batchNo}.`,
          data: batch
        };

      } else if (action === 'RETURN_SUPPLIER') {
        // Không được phép xuất trả nhà cung cấp phần hàng đang giữ chỗ trong giỏ Tote (reservedQty)
        const reservedQty = isBranchBatch ? 0 : Math.max(0, Number(batch.reservedQty || 0));
        const availableForReturn = Math.max(0, Number(batch.stock || 0) - reservedQty);
        if (availableForReturn <= 0 && Number(batch.stock || 0) > 0 && reservedQty > 0) {
          throw new RpcException({
            statusCode: 409,
            message: `Lô ${batch.batchNo} đang có ${reservedQty} đơn vị được giữ chỗ trên phiếu xuất. Vui lòng trả hàng về khay trước khi trả nhà cung cấp.`,
          });
        }
        const actualDeduct = Math.min(availableForReturn, quantity);
        if (actualDeduct <= 0) {
          throw new RpcException('Số lượng trả hàng không hợp lệ hoặc lô hàng đã hết');
        }

        const stockBefore = batch.stock;
        batch.stock -= actualDeduct;
        if (batch.stock === 0) {
          batch.status = 'DISPOSED';
        }
        await batch.save();

        const txn = new this.txnModel({
          type: 'ADJUSTMENT',
          medicineId: batch.medicineId,
          medicineName: medicine.name,
          batchNo: batch.batchNo,
          batchId: batch._id ? batch._id.toString() : batchId,
          branchId: effectiveBranchId,
          quantityChange: -actualDeduct,
          stockBefore,
          stockAfter: batch.stock,
          referenceType: 'SUPPLIER_RETURN',
          performedBy: performedBy || 'Quản lý',
          notes: notes || 'Gửi trả nhà cung cấp do cận hạn/hết hạn',
        });
        await txn.save();

        if (!isBranchBatch) {
          await this.syncMedicineStock(batch.medicineId);
          if (this.locationModel && batch.location) {
            await syncBinLocationsStatus(this.batchModel, this.locationModel, [batch.location]);
          }
        }

        // Tự động liên thông CSDL Dược Quốc gia (BPMN 3 - Xuất trả nhà cung cấp)
        try {
          await this.nationalPharmaService.syncReturnToSupplier({
            medicineId: batch.medicineId,
            batchNo: batch.batchNo,
            quantity: actualDeduct,
            expDate: batch.expDate,
            branchId: effectiveBranchId,
            notes: notes || 'Gửi trả nhà cung cấp do cận hạn/hết hạn',
          });
        } catch (gppErr: any) {
          this.logger.warn(`[CSDL Dược Return Warning] ${gppErr.message}`);
        }

        return {
          success: true,
          message: `Đã xuất trả nhà cung cấp thành công ${actualDeduct} đơn vị của lô ${batch.batchNo}.`,
          data: batch
        };

      } else if (action === 'DISCOUNT') {
        const today = new Date();
        if (batch.status !== 'ACTIVE' || new Date(batch.expDate) <= today) {
          throw new RpcException('Không thể áp dụng khuyến mãi cho lô thuốc đã hết hạn hoặc không ở trạng thái ACTIVE');
        }
        const now = new Date();
        const limit = new Date(now);
        limit.setDate(limit.getDate() + 90);
        if (batch.status !== 'ACTIVE' || batch.stock <= 0 || !batch.expDate ||
            batch.expDate <= now || batch.expDate > limit) {
          throw new RpcException({ message: 'Chỉ được giảm giá lô cận hạn còn đủ điều kiện bán', statusCode: 400 });
        }
        if (!Number.isSafeInteger(discountPrice) || discountPrice <= 0 || discountPrice >= medicine.price) {
          throw new RpcException({ message: 'Giá khuyến mãi phải thấp hơn giá hiện tại và lớn hơn 0', statusCode: 400 });
        }

        const oldPrice = batch.expiryDiscountPrice ?? medicine.price;
        let updated: any = null;

        if (isBranchBatch) {
          // Cập nhật giá khuyến mãi trực tiếp trên kho chi nhánh
          updated = await this.branchInvModel.findOneAndUpdate(
            { _id: batch._id, status: 'ACTIVE', expDate: { $gt: now, $lte: limit }, stock: { $gt: 0 } },
            { $set: { expiryDiscountPrice: discountPrice } },
            { new: true },
          ).exec();
        } else {
          // Cập nhật giá khuyến mãi trên Kho Tổng
          updated = await this.batchModel.findOneAndUpdate(
            { _id: batch._id, status: 'ACTIVE', expDate: { $gt: now, $lte: limit }, stock: { $gt: 0 } },
            { $set: { expiryDiscountPrice: discountPrice } },
            { new: true },
          ).exec();

          // Khi Kho Tổng áp dụng khuyến mãi cho lô cận hạn, tự động đồng bộ giá khuyến mãi này cho các kho chi nhánh có cùng lô cận hạn
          try {
            await this.branchInvModel.updateMany(
              { medicineId: batch.medicineId, batchNo: batch.batchNo, status: 'ACTIVE', expDate: { $gt: now, $lte: limit } },
              { $set: { expiryDiscountPrice: discountPrice } }
            ).exec();
            this.logger.log(`[Expiration Action] Đã đồng bộ giá khuyến mãi ${discountPrice}đ cho lô ${batch.batchNo} (${medicine.name}) sang toàn bộ chi nhánh`);
          } catch (syncErr: any) {
            this.logger.warn(`[Sync Branch Discount Warning] ${syncErr.message}`);
          }
        }

        if (!updated) {
          throw new RpcException({ message: 'Lô đã thay đổi trạng thái hoặc tồn kho', statusCode: 409 });
        }

        const txn = new this.txnModel({
          type: 'ADJUSTMENT',
          medicineId: batch.medicineId,
          medicineName: medicine.name,
          batchNo: batch.batchNo,
          batchId: batch._id ? batch._id.toString() : batchId,
          branchId: effectiveBranchId,
          quantityChange: 0,
          stockBefore: batch.stock,
          stockAfter: batch.stock,
          referenceType: 'PRICE_DISCOUNT',
          performedBy: performedBy || 'Quản lý',
          notes: notes || `Thiết lập giá khuyến mãi cận hạn: ${oldPrice?.toLocaleString('vi-VN')}đ -> ${discountPrice?.toLocaleString('vi-VN')}đ`,
        });
        await txn.save();

        return {
          success: true,
          message: `Đã áp dụng giảm giá cho lô ${batch.batchNo} của ${medicine.name}.`,
          data: updated
        };
      } else {
        throw new RpcException('Hành động không hợp lệ');
      }
    } catch (err) {
      if (err instanceof RpcException) throw err;
      throw new RpcException(err.message || 'Lỗi xử lý đề xuất hết hạn');
    }
  }

  private async syncMedicineStock(medicineId: string) {
    const activeBatches = await this.batchModel.find({
      branchId: 'CENTRAL_WH',
      medicineId,
      status: 'ACTIVE',
      stock: { $gt: 0 }
    }).exec();
    const totalStock = activeBatches.reduce((sum, b) => sum + b.stock, 0);
    await this.medicineModel.findByIdAndUpdate(medicineId, {
      $set: {
        stock: totalStock,
        status: totalStock > 0 ? 'In Stock' : 'Out of Stock'
      }
    }).exec();
  }


  async getMedicinesByIds(ids: string[]) {
    try {
      this.logger.log(`Fetching multiple medicines by IDs: ${ids.join(', ')}`);
      const medicines = await this.medicineModel.find({ _id: { $in: ids } }).exec();
      const batches = await this.batchModel.find({
        medicineId: { $in: ids },
        status: 'ACTIVE',
        stock: { $gt: 0 }
      }).exec();

      const batchesByMedId = new Map<string, MedicineBatch[]>();
      for (const batch of batches) {
        const list = batchesByMedId.get(batch.medicineId) || [];
        list.push(batch);
        batchesByMedId.set(batch.medicineId, list);
      }

      return medicines.map((med) => {
        const medId = med._id.toString();
        const medBatches = batchesByMedId.get(medId) || [];
        const totalStock = medBatches.reduce((sum, b) => sum + b.stock, 0);

        const earliestExpiryStr = MedicineMapper.calculateEarliestExpiry(medBatches);

        const medObj = med.toObject();
        return {
          ...medObj,
          id: medId,
          stock: totalStock,
          expiry: earliestExpiryStr,
          status: totalStock > 0 ? 'In Stock' : 'Out of Stock',
          minStock: med.safetyStock ?? med.reorderPoint ?? 0
        };
      });
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi lấy danh sách chi tiết thuốc');
    }
  }

  private inventoryCheckBranchFilter(branchId = 'CENTRAL_WH') {
    const normalized = this.normalizeBranchCode(branchId);
    if (normalized === 'CENTRAL_WH') {
      return { branchId: { $in: ['CENTRAL_WH', null, ''] } };
    }
    const raw = String(branchId || '').trim();
    const candidates = Array.from(new Set([normalized, raw].filter(Boolean)));
    return { branchId: candidates.length === 1 ? candidates[0] : { $in: candidates } };
  }

  async listInventoryCheckBatches(branchId: string) {
    const normalizedBranchId = this.normalizeBranchCode(branchId);
    const filter = this.inventoryCheckBranchFilter(branchId);
    const batchFilter = { ...filter, status: { $ne: 'DISPOSED' } };
    const fields = 'medicineId batchNo stock expDate status';
    const batches = normalizedBranchId === 'CENTRAL_WH'
      ? await this.batchModel.find(batchFilter).select(fields).lean().exec()
      : await this.branchInvModel.find(batchFilter).select(fields).lean().exec();
    const medicineIds = [...new Set(batches.map(batch => batch.medicineId))];
    const medicines = await this.medicineModel.find({ _id: { $in: medicineIds } })
      .select('name unit image images category price registration_number barcode').sort({ name: 1 }).lean().exec();
    const grouped = new Map<string, (typeof batches[number])[]>();
    for (const batch of batches) {
      const list = grouped.get(batch.medicineId) ?? [];
      list.push(batch);
      grouped.set(batch.medicineId, list);
    }
    return medicines.map(medicine => {
      // Sắp xếp lô hàng theo thứ tự ưu tiên: lô còn tồn (> 0) lên trước, sau đó ưu tiên cận hạn nhất (FEFO)
      const sortedBatches = (grouped.get(medicine._id.toString()) ?? []).slice().sort((a, b) => {
        const aInStock = Number(a.stock || 0) > 0 ? 1 : 0;
        const bInStock = Number(b.stock || 0) > 0 ? 1 : 0;
        if (aInStock !== bInStock) return bInStock - aInStock;
        const aExp = a.expDate ? new Date(a.expDate).getTime() : Number.MAX_SAFE_INTEGER;
        const bExp = b.expDate ? new Date(b.expDate).getTime() : Number.MAX_SAFE_INTEGER;
        return aExp - bExp;
      });
      return {
        id: medicine._id.toString(),
        name: medicine.name,
        unit: medicine.unit,
        image: (medicine as any).image || ((medicine as any).images && (medicine as any).images[0]) || '',
        category: (medicine as any).category || '',
        price: (medicine as any).price || 0,
        registrationNumber: (medicine as any).registration_number || '',
        barcode: (medicine as any).barcode || '',
        batches: sortedBatches.map(batch => ({
          id: batch._id.toString(),
          batchNo: batch.batchNo,
          stock: batch.stock,
          expDate: batch.expDate,
          status: batch.status,
        })),
      };
    });
  }

  private async resolveInventoryCheckBatch(
    branchId: string,
    item: { batchId?: string; medicineId: string; batchNo: string },
    session?: ClientSession,
  ) {
    if (item.batchId && !Types.ObjectId.isValid(item.batchId)) {
      throw new RpcException({ message: 'ID lô kiểm kê không hợp lệ', statusCode: 400 });
    }
    const normalizedBranchId = this.normalizeBranchCode(branchId);
    const filter = {
      ...this.inventoryCheckBranchFilter(branchId),
      medicineId: item.medicineId,
      batchNo: item.batchNo,
      ...(item.batchId ? { _id: item.batchId } : {}),
    };
    const matches = normalizedBranchId === 'CENTRAL_WH'
      ? await this.batchModel.find(filter).limit(2).session(session ?? null).exec()
      : await this.branchInvModel.find(filter).limit(2).session(session ?? null).exec();
    if (matches.length !== 1) {
      throw new RpcException({
        message: matches.length
          ? `Số lô "${item.batchNo}" bị trùng. Vui lòng chọn lại lô theo ID.`
          : `Không tìm thấy lô "${item.batchNo}" trong kho kiểm kê.`,
        statusCode: 409,
      });
    }
    return matches[0];
  }

  async createInventoryCheck(data: StockCheckInput) {
    if (!Array.isArray(data.items) || data.items.length === 0) {
      throw new RpcException({ message: 'Biên bản phải có ít nhất một lô kiểm kê', statusCode: 400 });
    }

    const branchId = data.branchId || 'CENTRAL_WH';

    // Quy tắc kiểm kê định kỳ Kho Tổng (Mục 5.6): Chặn kiểm kê nếu còn phiếu xuất đang PICKING hoặc STAGED
    if (branchId === 'CENTRAL_WH' && this.dispatchOrderModel) {
      const blockingOrders = await this.dispatchOrderModel
        .find({ status: { $in: ['PICKING', 'STAGED'] } })
        .select('dispatchCode status')
        .lean()
        .exec();

      if (blockingOrders.length > 0) {
        const codes = blockingOrders.map((o: any) => `${o.dispatchCode} (${o.status})`).join(', ');
        throw new RpcException({
          statusCode: 409,
          message: `Không thể kiểm kê Kho Tổng khi vẫn còn phiếu xuất đang nhặt hoặc tập kết ngoài khay: ${codes}. Vui lòng xuất xong hoặc trả hàng về khay trước.`,
        });
      }
    }
    const seen = new Set<string>();
    const items = [];
    for (const item of data.items) {
      const rawReason = item?.reason ?? (item as any)?.discrepancyReason;
      if (!item || !Types.ObjectId.isValid(item.medicineId) || typeof item.batchNo !== 'string' ||
          !item.batchNo.trim() || !Number.isSafeInteger(item.actualStock) || item.actualStock < 0 ||
          (rawReason != null && typeof rawReason !== 'string')) {
        throw new RpcException({ message: 'Thông tin lô hoặc số lượng kiểm kê không hợp lệ', statusCode: 400 });
      }
      const batch = await this.resolveInventoryCheckBatch(branchId, item);
      const batchId = batch._id.toString();
      if (seen.has(batchId) || batch.status === 'DISPOSED') {
        throw new RpcException({ message: 'Lô đã bị hủy hoặc bị trùng trong biên bản', statusCode: 400 });
      }
      seen.add(batchId);

      const difference = item.actualStock - batch.stock;
      const reason = (typeof rawReason === 'string' ? rawReason : '').trim();
      if (difference !== 0 && !reason) {
        throw new RpcException({ message: `Cần ghi lý do chênh lệch cho lô ${batch.batchNo}`, statusCode: 400 });
      }
      const medicine = await this.medicineModel.findById(item.medicineId).select('name').lean().exec();
      items.push({
        batchId,
        batchNo: batch.batchNo,
        expDate: batch.expDate,
        medicineId: item.medicineId,
        medicineName: medicine?.name || 'Thuốc không xác định',
        systemStock: batch.stock,
        actualStock: item.actualStock,
        difference,
        reason,
      });
    }

    const id = new Types.ObjectId();
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const check = await this.checkModel.create({
      _id: id,
      checkCode: `IC-${dateStr}-${id.toHexString().slice(-12).toUpperCase()}`,
      branchId,
      status: 'DRAFT',
      items,
      performedBy: data.performedBy,
      notes: typeof data.notes === 'string' ? data.notes.trim() : '',
    });
    return { success: true, message: `Đã lưu nháp biên bản kiểm kê ${check.checkCode}.`, data: check.toObject() };
  }

  // Cập nhật biên bản kiểm kê kho ở trạng thái nháp (DRAFT) mà không tạo rác bản ghi mới
  async updateInventoryCheck(data: { id: string; branchId?: string; items?: any[]; notes?: string; performedBy?: string }) {
    if (!data?.id || !Types.ObjectId.isValid(data.id)) {
      throw new RpcException({ message: 'ID biên bản không hợp lệ', statusCode: 400 });
    }
    const branchId = data.branchId || 'CENTRAL_WH';
    const check = await this.checkModel.findOne({ _id: data.id, ...this.inventoryCheckBranchFilter(branchId) }).exec();
    if (!check) {
      throw new RpcException({ message: 'Không tìm thấy biên bản trong kho kiểm kê', statusCode: 404 });
    }
    if (check.status !== 'DRAFT') {
      throw new RpcException({ message: 'Chỉ có thể cập nhật biên bản kiểm kê ở trạng thái nháp (DRAFT)', statusCode: 409 });
    }

    if (Array.isArray(data.items) && data.items.length > 0) {
      const seen = new Set<string>();
      const updatedItems = [];
      for (const item of data.items) {
        const rawReason = item?.reason ?? (item as any)?.discrepancyReason;
        if (!item || !Types.ObjectId.isValid(item.medicineId) || typeof item.batchNo !== 'string' ||
            !item.batchNo.trim() || !Number.isSafeInteger(item.actualStock) || item.actualStock < 0 ||
            (rawReason != null && typeof rawReason !== 'string')) {
          throw new RpcException({ message: 'Thông tin lô hoặc số lượng kiểm kê không hợp lệ', statusCode: 400 });
        }
        const batch = await this.resolveInventoryCheckBatch(branchId, item);
        const batchId = batch._id.toString();
        if (seen.has(batchId) || batch.status === 'DISPOSED') {
          throw new RpcException({ message: 'Lô đã bị hủy hoặc bị trùng trong biên bản', statusCode: 400 });
        }
        seen.add(batchId);

        const difference = item.actualStock - batch.stock;
        const reason = (typeof rawReason === 'string' ? rawReason : '').trim();
        if (difference !== 0 && !reason) {
          throw new RpcException({ message: `Cần ghi lý do chênh lệch cho lô ${batch.batchNo}`, statusCode: 400 });
        }
        const medicine = await this.medicineModel.findById(item.medicineId).select('name').lean().exec();
        updatedItems.push({
          batchId,
          batchNo: batch.batchNo,
          expDate: batch.expDate,
          medicineId: item.medicineId,
          medicineName: medicine?.name || 'Thuốc không xác định',
          systemStock: batch.stock,
          actualStock: item.actualStock,
          difference,
          reason,
        });
      }
      check.items = updatedItems as any;
    }

    if (typeof data.notes === 'string') {
      check.notes = data.notes.trim();
    }
    if (data.performedBy) {
      check.performedBy = data.performedBy;
    }

    await check.save();
    return { success: true, message: `Đã cập nhật biên bản kiểm kê ${check.checkCode}.`, data: check.toObject() };
  }

  // Lấy danh sách biên bản kiểm kê kho (giới hạn an toàn tránh quá tải Kafka)
  async listInventoryChecks(queryOrBranchId?: any) {
    const branchId = typeof queryOrBranchId === 'string' ? queryOrBranchId : queryOrBranchId?.branchId;
    const limit = Math.min(Math.max(1, Number(queryOrBranchId?.limit) || 50), 100);
    return this.checkModel.find(this.inventoryCheckBranchFilter(branchId)).sort({ createdAt: -1 }).limit(limit).lean().exec();
  }

  async getInventoryCheckById(id: string, branchId?: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new RpcException({ message: 'ID biên bản không hợp lệ', statusCode: 400 });
    }
    const check = await this.checkModel.findOne({ _id: id, ...this.inventoryCheckBranchFilter(branchId) }).lean().exec();
    if (!check) {
      throw new RpcException({ message: 'Không tìm thấy biên bản trong kho kiểm kê', statusCode: 404 });
    }
    return check;
  }

  private async executeCompleteInventoryCheck(id: string, branchId = 'CENTRAL_WH', approvedBy?: string, session?: ClientSession) {
    const normalizedBranch = this.normalizeBranchCode(branchId);
    // Quy tắc kiểm kê định kỳ Kho Tổng: Chặn hoàn tất kiểm kê nếu có phiếu xuất đang PICKING hoặc STAGED
    if (normalizedBranch === 'CENTRAL_WH' && this.dispatchOrderModel) {
      const blockingQ = this.dispatchOrderModel
        .find({ status: { $in: ['PICKING', 'STAGED'] } })
        .select('dispatchCode status');
      if (session) blockingQ.session(session);
      const blockingOrders = await blockingQ.lean().exec();
      if (blockingOrders.length > 0) {
        const codes = blockingOrders.map((o: any) => `${o.dispatchCode} (${o.status})`).join(', ');
        throw new RpcException({
          statusCode: 409,
          message: `Không thể hoàn tất kiểm kê Kho Tổng khi vẫn còn phiếu xuất đang nhặt hoặc tập kết ngoài khay: ${codes}.`,
        });
      }
    }

    const query = this.checkModel.findOne({
      _id: id, ...this.inventoryCheckBranchFilter(branchId),
    });
    if (session) query.session(session);
    const current = await query.exec();
    if (!current) {
      throw new RpcException({ message: 'Không tìm thấy biên bản trong kho kiểm kê', statusCode: 404 });
    }
    if (current.status !== 'DRAFT' || !current.items.length) {
      throw new RpcException({ message: 'Biên bản không còn ở trạng thái nháp hợp lệ', statusCode: 409 });
    }

    const seen = new Set<string>();
    const touchedLocations: any[] = [];
    for (const item of current.items) {
      const batch = await this.resolveInventoryCheckBatch(branchId, item, session);
      const batchId = batch._id.toString();
      const rawReason = item?.reason ?? (item as any)?.discrepancyReason;
      if (seen.has(batchId) || !Number.isSafeInteger(item.actualStock) || item.actualStock < 0 ||
          (item.actualStock !== item.systemStock && !rawReason?.trim())) {
        throw new RpcException({ message: 'Dữ liệu bản nháp không hợp lệ. Vui lòng lập lại biên bản.', statusCode: 409 });
      }
      if (batch.stock !== item.systemStock || batch.status === 'DISPOSED') {
        throw new RpcException({ message: `Tồn lô ${batch.batchNo} đã thay đổi. Vui lòng kiểm kê lại.`, statusCode: 409 });
      }
      const batchReservedQty = normalizedBranch === 'CENTRAL_WH' ? Math.max(0, Number((batch as any).reservedQty || 0)) : 0;
      if (item.actualStock < batchReservedQty) {
        throw new RpcException({
          statusCode: 409,
          message: `Không thể điều chỉnh tồn lô ${batch.batchNo} xuống ${item.actualStock} vì đang có ${batchReservedQty} đơn vị được giữ chỗ trong giỏ xuất kho.`,
        });
      }
      seen.add(batchId);
      if (item.actualStock === item.systemStock) continue;

      batch.stock = item.actualStock;
      if (batch.status === 'ACTIVE' && batch.expDate < new Date()) batch.status = 'EXPIRED';
      if (session) {
        await batch.save({ session });
      } else {
        await batch.save();
      }
      if ((batch as any).location) {
        touchedLocations.push((batch as any).location);
      }
      const txn = new this.txnModel({
        type: 'ADJUSTMENT',
        medicineId: item.medicineId,
        medicineName: item.medicineName,
        batchNo: item.batchNo,
        batchId,
        branchId,
        quantityChange: item.actualStock - item.systemStock,
        stockBefore: item.systemStock,
        stockAfter: item.actualStock,
        referenceId: current._id.toString(),
        referenceType: 'INVENTORY_CHECK',
        performedBy: approvedBy || current.performedBy,
        notes: `Điều chỉnh theo biên bản ${current.checkCode}. Lý do: ${rawReason?.trim() || ''}`,
      });
      if (session) {
        await txn.save({ session });
      } else {
        await txn.save();
      }
    }

    const medicineIds = new Set(current.items.map(item => item.medicineId));
    for (const medicineId of medicineIds) {
      await this.syncStockAfterCheck(medicineId, branchId, session);
    }
    if (this.normalizeBranchCode(branchId) === 'CENTRAL_WH' && this.locationModel && touchedLocations.length > 0) {
      await syncBinLocationsStatus(this.batchModel, this.locationModel, touchedLocations, session);
    }
    current.status = 'COMPLETED';
    current.approvedBy = approvedBy;
    current.approvedAt = new Date();
    current.nationalSyncStatus = 'PENDING';
    return session ? current.save({ session }) : current.save();
  }

  async completeInventoryCheck(id: string, branchId = 'CENTRAL_WH', approvedBy?: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new RpcException({ message: 'ID biên bản không hợp lệ', statusCode: 400 });
    }
    let check: any;
    try {
      check = await this.checkModel.db.transaction(async session => {
        return this.executeCompleteInventoryCheck(id, branchId, approvedBy, session);
      });
    } catch (txError: any) {
      const msg = txError?.message || '';
      if (msg.includes('replica set') || msg.includes('Transactions are not supported') || msg.includes('Transaction numbers are only allowed')) {
        this.logger.warn(`MongoDB standalone mode: ${msg}. Thực thi cân bằng kho không transaction.`);
        check = await this.executeCompleteInventoryCheck(id, branchId, approvedBy);
      } else {
        throw txError;
      }
    }

    try {
      const sync = await this.nationalPharmaService.syncStockTaking(check, branchId);
      const fields = {
        nationalFacilityCode: sync.facilityCode,
        nationalSyncCode: sync.syncCode,
        nationalSyncStatus: sync.syncStatus,
        nationalSyncedAt: sync.syncedAt,
        nationalSyncMessage: sync.message,
      };
      await this.checkModel.updateOne({ _id: check._id }, { $set: fields }).exec();
      check.set(fields);
    } catch (error: any) {
      this.logger.warn(`Không thể đồng bộ biên bản ${check.checkCode}: ${error.message}`);
    }

    return {
      success: true,
      message: `Đã hoàn tất biên bản kiểm kê ${check.checkCode}.`,
      data: check.toObject ? check.toObject() : check,
    };
  }

  private async syncStockAfterCheck(medicineId: string, branchId: string, session?: ClientSession) {
    const normalizedBranchId = this.normalizeBranchCode(branchId);
    if (normalizedBranchId === 'CENTRAL_WH') {
      // Chỉ cộng dồn các lô ACTIVE thuộc phạm vi Kho Tổng (CENTRAL_WH), không gộp nhầm lô chi nhánh
      const q = this.batchModel.find({
        ...this.inventoryCheckBranchFilter('CENTRAL_WH'),
        medicineId,
        status: 'ACTIVE',
        stock: { $gt: 0 },
      }).select('stock');
      if (session) q.session(session);
      const batches = await q.lean().exec();
      const stock = batches.reduce((sum, batch) => sum + batch.stock, 0);
      await this.medicineModel.updateOne({ _id: medicineId }, {
        $set: { stock, status: stock > 0 ? 'In Stock' : 'Out of Stock' },
      }, session ? { session } : {}).exec();
      return;
    }

    // Chi nhánh bán lẻ: chỉ cộng dồn các lô ACTIVE thuộc đúng chi nhánh kiểm kê
    const q = this.branchInvModel.find({
      ...this.inventoryCheckBranchFilter(branchId),
      medicineId,
      status: 'ACTIVE',
      stock: { $gt: 0 },
    }).select('stock');
    if (session) q.session(session);
    const batches = await q.lean().exec();
    const totalStock = batches.reduce((sum, batch) => sum + batch.stock, 0);
    await this.balanceModel.updateOne({ branchId: normalizedBranchId, medicineId }, {
      $set: { totalStock, status: totalStock > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK', lastSyncedAt: new Date() },
    }, session ? { session, upsert: true } : { upsert: true }).exec();
  }

  /**
   * Báo cáo các dược phẩm có tồn kho thấp hơn hoặc bằng ngưỡng an toàn.
   * Dùng MongoDB Aggregation để gom tổng tồn theo medicineId và giới hạn số lượng trả về
   * nhằm tránh tải hàng chục nghìn lô hàng về RAM gây OOM / vượt ngưỡng Kafka 1MB.
   */
  async getLowStockReport(branchId?: string) {
    try {
      const batchFilter: any = { stock: { $gt: 0 }, status: 'ACTIVE' };
      if (branchId && branchId !== 'all') {
        if (branchId === 'CENTRAL_WH') {
          batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
        } else {
          batchFilter.branchId = branchId;
        }
      }

      const [stockAgg, medicines] = await Promise.all([
        this.batchModel
          .aggregate([
            { $match: batchFilter },
            { $group: { _id: '$medicineId', totalStock: { $sum: '$stock' } } },
          ])
          .exec(),
        this.medicineModel
          .find()
          .select('name category unit price image active_ingredient safetyStock reorderPoint')
          .lean()
          .exec(),
      ]);

      const stockMap = new Map<string, number>();
      for (const item of stockAgg) {
        stockMap.set(item._id, item.totalStock || 0);
      }

      const lowStockMedicines: Array<{ med: any; stock: number; minStock: number }> = [];

      for (const med of medicines) {
        const medId = med._id.toString();
        const stock = stockMap.get(medId) || 0;
        const minStock = (med as any).safetyStock ?? (med as any).reorderPoint ?? 0;

        if (stock <= minStock) {
          lowStockMedicines.push({ med, stock, minStock });
        }
      }

      // Ưu tiên thuốc có tồn kho thấp nhất và giới hạn tối đa 200 bản ghi để bảo vệ Kafka 1MB
      lowStockMedicines.sort((a, b) => a.stock - b.stock);
      const limitedLowStock = lowStockMedicines.slice(0, 200);
      const lowStockMedIds = limitedLowStock.map((item) => item.med._id.toString());

      const medBatchesFilter: any = {
        medicineId: { $in: lowStockMedIds },
        stock: { $gt: 0 },
        status: 'ACTIVE',
      };
      if (branchId && branchId !== 'all') {
        if (branchId === 'CENTRAL_WH') {
          medBatchesFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
        } else {
          medBatchesFilter.branchId = branchId;
        }
      }

      // Chỉ truy vấn các lô còn tồn kho của top 200 thuốc sắp hết hàng, giới hạn 1000 lô
      const allMedBatches = lowStockMedIds.length > 0
        ? await this.batchModel
            .find(medBatchesFilter)
            .select('medicineId batchNo expDate stock status')
            .sort({ expDate: 1 })
            .limit(1000)
            .lean()
            .exec()
        : [];

      const batchesMap = new Map<string, any[]>();
      for (const b of allMedBatches) {
        const list = batchesMap.get(b.medicineId) || [];
        list.push(b);
        batchesMap.set(b.medicineId, list);
      }

      const report = limitedLowStock.map(({ med, stock, minStock }) => {
        const medId = med._id.toString();
        const medBatches = batchesMap.get(medId) || [];
        return {
          id: medId,
          name: med.name,
          category: med.category || 'Chưa phân loại',
          price: med.price ?? 0,
          stock: stock,
          minStock: minStock,
          status: stock > 0 ? 'In Stock' : 'Out of Stock',
          unit: med.unit || 'Hộp',
          image: med.image,
          active_ingredient: med.active_ingredient || '',
          batches: medBatches.map((b) => ({
            batchNo: b.batchNo,
            expDate: b.expDate,
            stock: b.stock,
            status: b.status,
          })),
        };
      });

      return report;
    } catch (error) {
      throw new RpcException({
        message: error.message || 'Lỗi lấy báo cáo thuốc sắp hết hàng',
        statusCode: 500,
      });
    }
  }

  /**
   * Lấy danh sách thuốc rút gọn kèm tồn kho, SKU, hoạt chất và giá trần đồng bộ với Kho Tổng / Chi nhánh.
   */
  async getMedicinesDropdown(branchId?: string) {
    try {
      const targetBranch = branchId || 'all';
      const batchFilter: any = {
        stock: { $gt: 0 },
        $or: [
          { status: 'ACTIVE' },
          { status: { $exists: false } },
          { status: null },
          { status: '' },
        ],
      };

      if (targetBranch !== 'all') {
        if (targetBranch === 'CENTRAL_WH') {
          batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
        } else {
          const canonicalBranchId = this.normalizeBranchCode(targetBranch);
          const branchCandidates = Array.from(new Set([canonicalBranchId, targetBranch].filter(Boolean)));
          batchFilter.branchId = branchCandidates.length === 1 ? canonicalBranchId : { $in: branchCandidates };
        }
      }

      const isSpecificBranch = Boolean(targetBranch && targetBranch !== 'CENTRAL_WH' && targetBranch !== 'all');
      const branchQueryFilter = isSpecificBranch ? this.inventoryCheckBranchFilter(targetBranch) : null;

      // Truy vấn song song danh mục thuốc, lô hàng còn tồn và số dư kho chi nhánh (nếu lọc chi nhánh lẻ)
      const [medicines, batches, balances, branchInvs] = await Promise.all([
        this.medicineModel
          .find()
          .select(
            'name unit units price sku barcode active_ingredient registration_number national_drug_code national_drug_id supplierId image images thong_tin_chi_tiet category drug_classification country brand targetGroup packaging safetyStock reorderPoint declaredPrice declared_price gppCeilingPrice',
          )
          .lean()
          .exec(),
        this.batchModel.find(batchFilter).select('medicineId batchNo stock status branchId expDate').lean().exec(),
        isSpecificBranch && this.balanceModel && branchQueryFilter
          ? this.balanceModel.find(branchQueryFilter).select('medicineId totalStock').lean().exec()
          : Promise.resolve([]),
        isSpecificBranch && this.branchInvModel && branchQueryFilter
          ? this.branchInvModel
              .find({ ...branchQueryFilter, status: 'ACTIVE', stock: { $gt: 0 } })
              .select('medicineId batchNo stock expDate status')
              .lean()
              .exec()
          : Promise.resolve([]),
      ]);

      const batchesByMedId = MedicineMapper.groupBatchesByMedicineId(batches || []);

      const balanceMap = new Map<string, number>();
      for (const bal of balances || []) {
        if (bal?.medicineId) {
          balanceMap.set(String(bal.medicineId), Number(bal.totalStock || 0));
        }
      }

      const branchInvMap = new Map<string, any[]>();
      for (const binv of branchInvs || []) {
        if (!binv?.medicineId) continue;
        const key = String(binv.medicineId);
        const list = branchInvMap.get(key) || [];
        list.push(binv);
        branchInvMap.set(key, list);
      }

      return medicines.map((med) => {
        const medId = med._id.toString();
        const details = (med as any).thong_tin_chi_tiet || {};
        const img =
          (med as any).image ||
          ((med as any).images && (med as any).images.length > 0 ? (med as any).images[0] : '');
        const packSpec = details['Quy cách'] || details['Quy cách đóng gói'] || '';
        const country = (med as any).country || details['Nước sản xuất'] || details['Xuất xứ'] || '';
        const brand = (med as any).brand || details['Nhà sản xuất'] || details['Thương hiệu'] || '';
        const targetGroup = (med as any).targetGroup || details['Đối tượng sử dụng'] || '';

        const medBatches = batchesByMedId.get(medId) || [];
        const activeBatches = MedicineMapper.filterActiveBatches(medBatches);
        const specificBranchInvs = branchInvMap.get(medId) || [];
        const { totalStock } = MedicineMapper.computeStockAndExpiry(med, activeBatches, {
          branchId: targetBranch,
          specificBranchInvs,
          balanceStock: balanceMap.get(medId),
          allBatches: medBatches,
        });

        const sku = (med as any).sku || (medId ? medId.slice(-6).toUpperCase() : '');
        const barcode =
          (med as any).barcode ||
          ((med as any).units && (med as any).units[0]?.barcode) ||
          '';
        const activeIngredient =
          (med as any).active_ingredient || details['Hoạt chất'] || details['Thành phần'] || '';
        const safetyStock = Number((med as any).safetyStock ?? 50);
        const reorderPoint = Number((med as any).reorderPoint ?? safetyStock);
        const registrationNumber = (med as any).registration_number || details['Số đăng ký'] || '';
        const nationalDrugCode = (med as any).national_drug_code || registrationNumber || '';
        const declaredRaw =
          (med as any).declaredPrice || (med as any).declared_price || (med as any).gppCeilingPrice;
        const declaredPrice = declaredRaw && Number(declaredRaw) > 0 ? Number(declaredRaw) : undefined;

        return {
          _id: medId,
          id: medId,
          name: med.name,
          sku,
          barcode,
          active_ingredient: activeIngredient,
          activeIngredient,
          ingredient: activeIngredient,
          registrationNumber,
          registration_number: registrationNumber,
          national_drug_code: nationalDrugCode,
          unit: med.unit || 'Hộp',
          price: med.price || 0,
          declaredPrice,
          stock: totalStock,
          minStock: safetyStock,
          safetyStock,
          reorderPoint,
          status: totalStock > 0 ? 'In Stock' : 'Out of Stock',
          supplierId: med.supplierId || '',
          image: img,
          thong_tin_chi_tiet: packSpec || country ? { 'Quy cách': packSpec, 'Nước sản xuất': country } : undefined,
          category: (med as any).category || details['Danh mục'] || '',
          drug_classification: (med as any).drug_classification || '',
          country,
          brand,
          targetGroup,
          batches: medBatches.map((b: any) => ({
            batchNo: b.batchNo,
            stock: b.stock,
          })),
        };
      });
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi lấy danh sách chọn thuốc');
    }
  }
  async findAlternatives(medicineId: string, branchId: string): Promise<any> {
    try {
      this.logger.log(`Finding alternatives for medicine ${medicineId} at branch ${branchId}`);
      if (!medicineId || !/^[0-9a-fA-F]{24}$/.test(medicineId)) {
        throw new RpcException({ message: `Mã thuốc "${medicineId}" không hợp lệ`, statusCode: 400 });
      }
      const medicine = await this.medicineModel.findById(medicineId).lean().exec();
      if (!medicine) {
        throw new RpcException({ message: 'Medicine not found', statusCode: 404 });
      }

      // Theo quy chuẩn Dược lâm sàng & GPP: Thuốc thay thế (Generic substitution) BẮT BUỘC PHẢI CÙNG HOẠT CHẤT (active_ingredient).
      // Tuyệt đối không gợi ý theo category vì rất nguy hiểm (ví dụ paracetamol thay bằng aspirin/ibuprofen).
      const rawActive = (medicine.active_ingredient || '').trim();
      if (!rawActive) {
        this.logger.warn(`Medicine ${medicine.name} (${medicineId}) does not have active_ingredient. Cannot suggest alternatives.`);
        return [];
      }

      const escapedActive = rawActive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const query: any = {
        _id: { $ne: medicine._id },
        active_ingredient: { $regex: new RegExp(`^${escapedActive}$`, 'i') }
      };

      const alternatives = await this.medicineModel.find(query).lean().exec();
      if (alternatives.length === 0) {
        return [];
      }

      // Filter theo tồn kho tại chi nhánh hiện tại (stock > 0)
      const altIds = alternatives.map(a => a._id.toString());
      const batches = await this.batchModel.find({
        medicineId: { $in: altIds },
        branchId: branchId || 'CENTRAL_WH',
        status: 'ACTIVE',
        stock: { $gt: 0 }
      }).lean().exec();

      const stockByMedId = new Map<string, number>();
      for (const b of batches) {
        stockByMedId.set(b.medicineId, (stockByMedId.get(b.medicineId) || 0) + b.stock);
      }

      const availableAlternatives = alternatives
        .filter(a => stockByMedId.has(a._id.toString()))
        .map(a => ({
          ...a,
          id: a._id.toString(),
          price: a.price ?? 0,
          stock: stockByMedId.get(a._id.toString())
        }))
        .sort((a, b) => {
          // 1. Ưu tiên thuốc cùng dạng bào chế (dosage_form) lên trước
          const aMatchesForm = medicine.dosage_form && a.dosage_form && a.dosage_form.toLowerCase() === medicine.dosage_form.toLowerCase();
          const bMatchesForm = medicine.dosage_form && b.dosage_form && b.dosage_form.toLowerCase() === medicine.dosage_form.toLowerCase();
          if (aMatchesForm && !bMatchesForm) return -1;
          if (!aMatchesForm && bMatchesForm) return 1;

          // 2. Tiếp theo ưu tiên thuốc có tồn kho nhiều nhất
          return (b.stock || 0) - (a.stock || 0);
        });

      return availableAlternatives;
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({ message: error.message || 'Lỗi tìm thuốc thay thế', statusCode: 500 });
    }
  }

  async updateMedicinePrice(id: string, price: number) {
    try {
      const medicine = await this.medicineModel.findById(id).exec();
      if (!medicine) {
        throw new RpcException('Medicine not found');
      }

      medicine.price = price;
      await medicine.save();

      return {
        success: true,
        message: 'Cập nhật giá thuốc thành công',
        price: medicine.price,
      };
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi cập nhật giá thuốc');
    }
  }

  async getSafeStockChain(query: {
    serviceLevel?: number;
    periodDays?: number;
    branchId?: string;
    page?: number;
    limit?: number;
  }) {
    try {
      const serviceLevel = query.serviceLevel ? Number(query.serviceLevel) : 0.95;
      // Giới hạn tham số đầu vào để tránh truy vấn quá tải MongoDB và Kafka payload 1MB
      const periodDays = Math.min(Math.max(1, Number(query.periodDays) || 30), 365);
      const branchId = query.branchId;
      const page = Math.max(1, Number(query.page) || 1);
      const limit = Math.min(Math.max(1, Number(query.limit) || 20), 100);
      const skip = (page - 1) * limit;

      const endDate = new Date();
      const startDate = new Date();
      startDate.setDate(endDate.getDate() - periodDays);

      const filterQuery: any = {};
      const [medicines, total] = await Promise.all([
        this.medicineModel.find(filterQuery).skip(skip).limit(limit).lean().exec(),
        this.medicineModel.countDocuments(filterQuery).exec()
      ]);

      const medIds = medicines.map(med => med._id.toString());

      // Bulk queries:
      // 1. Lấy các lô hàng đang hoạt động (chỉ chọn các trường cần thiết)
      const batchQuery: any = { medicineId: { $in: medIds } };
      if (branchId) batchQuery.branchId = branchId;
      const allActiveBatches = await this.batchModel
        .find(batchQuery)
        .select('medicineId branchId batchNo stock expDate')
        .lean()
        .exec();

      // Group batches by medicineId
      const batchesByMedMap = new Map<string, any[]>();
      for (const batch of allActiveBatches) {
        if (!batch.medicineId) continue;
        const mId = batch.medicineId.toString();
        const list = batchesByMedMap.get(mId) || [];
        list.push(batch);
        batchesByMedMap.set(mId, list);
      }

      // 2. Query transactions for demand calculation in bulk
      const txnQuery: any = {
        medicineId: { $in: medIds },
        type: { $in: ['SALE_EXPORT', 'DISPOSE'] },
        createdAt: { $gte: startDate, $lte: endDate }
      };

      if (branchId) {
        const branchBatches = await this.batchModel.find({ branchId, medicineId: { $in: medIds } }).select('batchNo').lean().exec();
        const batchNos = branchBatches.map(b => b.batchNo);
        txnQuery.batchNo = { $in: batchNos };
      }

      const allExportTxns = await this.txnModel
        .find(txnQuery)
        .select('medicineId batchNo quantityChange createdAt stockBefore stockAfter')
        .sort({ createdAt: 1 })
        .lean()
        .exec();

      // Group transactions by medicineId
      const txnsByMedMap = new Map<string, any[]>();
      for (const txn of allExportTxns) {
        const mId = txn.medicineId.toString();
        const list = txnsByMedMap.get(mId) || [];
        list.push(txn);
        txnsByMedMap.set(mId, list);
      }

      // 3. Lead Time: Giới hạn khoảng thời gian, projection và trần bản ghi khi query POs & GRNs
      let purchaseOrders = [];
      let grns = [];
      try {
        const db = this.medicineModel.db;
        const lookbackDate = new Date();
        lookbackDate.setDate(lookbackDate.getDate() - Math.max(periodDays, 90));

        purchaseOrders = await db.collection('purchaseorders').find(
          {
            status: 'COMPLETED',
            'items.medicineId': { $in: medIds },
            createdAt: { $gte: lookbackDate },
          },
          { projection: { _id: 1, items: 1, createdAt: 1 } },
        ).sort({ createdAt: -1 }).limit(500).toArray();

        const poIds = purchaseOrders.map(po => po._id.toString());
        if (poIds.length > 0) {
          grns = await db.collection('goodsreceiptnotes').find(
            {
              poId: { $in: poIds },
              status: 'COMPLETED',
            },
            { projection: { _id: 1, poId: 1, createdAt: 1 } },
          ).limit(500).toArray();
        }
      } catch (err) {
        this.logger.error('Failed to query purchase orders and grns in bulk', err);
      }

      // Group POs by medicineId
      const posByMedMap = new Map<string, any[]>();
      for (const po of purchaseOrders) {
        for (const item of po.items || []) {
          if (!item.medicineId) continue;
          const list = posByMedMap.get(item.medicineId) || [];
          list.push(po);
          posByMedMap.set(item.medicineId, list);
        }
      }

      const data = [];

      for (const med of medicines) {
        const medId = med._id.toString();

        // 1. Get batches & currentStock
        const activeBatches = batchesByMedMap.get(medId) || [];
        const currentStock = activeBatches.reduce((sum, b) => sum + (b.stock || 0), 0);

        // 2. Query transactions for demand calculation
        const exportTxns = txnsByMedMap.get(medId) || [];

        // 3. Compute daily demand array & statistics
        const dailyDemandMap: Record<string, number> = {};
        const d = new Date(startDate);
        while (d <= endDate) {
          const dateStr = d.toISOString().split('T')[0];
          dailyDemandMap[dateStr] = 0;
          d.setDate(d.getDate() + 1);
        }
        exportTxns.forEach(t => {
          const dateStr = new Date((t as any).createdAt).toISOString().split('T')[0];
          if (dailyDemandMap[dateStr] !== undefined) {
            dailyDemandMap[dateStr] += Math.abs(t.quantityChange);
          }
        });
        const dailyDemands = Object.values(dailyDemandMap);
        const totalExported = dailyDemands.reduce((a, b) => a + b, 0);
        const avgDailyDemand = dailyDemands.length > 0 ? totalExported / dailyDemands.length : 0;
        const variance = dailyDemands.length > 0
          ? dailyDemands.reduce((sum, val) => sum + Math.pow(val - avgDailyDemand, 2), 0) / dailyDemands.length
          : 0;
        const stdDevDemand = Math.sqrt(variance);

        // 4. Lead Time: Calculate from bulk POs & GRNs
        let avgLeadTimeDays = 5;
        let stdDevLeadTimeDays = 1.2;

        const medPOs = posByMedMap.get(medId) || [];
        const leadTimes = medPOs.map(po => {
          const grn = grns.find(g => g.poId === po._id.toString());
          if (!grn) return null;
          const poTime = new Date(po.createdAt).getTime();
          const grnTime = new Date(grn.createdAt).getTime();
          return (grnTime - poTime) / (1000 * 60 * 60 * 24);
        }).filter((val): val is number => val !== null && val >= 0);

        if (leadTimes.length > 0) {
          avgLeadTimeDays = leadTimes.reduce((sum, val) => sum + val, 0) / leadTimes.length;
          const ltVariance = leadTimes.reduce((sum, val) => sum + Math.pow(val - avgLeadTimeDays, 2), 0) / leadTimes.length;
          stdDevLeadTimeDays = Math.sqrt(ltVariance);
        }

        // 5. Turnover calculation
        const firstTxn = exportTxns[0];
        const lastTxn = exportTxns[exportTxns.length - 1];
        const openingStock = firstTxn ? firstTxn.stockBefore : currentStock;
        const closingStock = lastTxn ? lastTxn.stockAfter : currentStock;
        const avgInventory = (openingStock + closingStock) / 2;
        const inventoryTurnoverRate = avgInventory > 0 ? totalExported / avgInventory : 0;
        const daysInInventory = inventoryTurnoverRate > 0 ? periodDays / inventoryTurnoverRate : periodDays;

        // 6. Safety Stock & ROP & EOQ
        const Z_TABLE = { 0.90: 1.28, 0.95: 1.65, 0.98: 2.05, 0.99: 2.33 };
        const Z = Z_TABLE[serviceLevel] || 1.65;

        const safetyStock = Z * Math.sqrt(
          avgLeadTimeDays * Math.pow(stdDevDemand, 2) +
          Math.pow(avgDailyDemand, 2) * Math.pow(stdDevLeadTimeDays, 2)
        );
        const reorderPoint = (avgDailyDemand * avgLeadTimeDays) + safetyStock;

        const annualDemand = avgDailyDemand * 365;
        const orderingCost = 200000;
        const unitCost = med.price || 10000;
        const holdingCost = 0.05 * unitCost;
        const eoq = holdingCost > 0 ? Math.sqrt((2 * annualDemand * orderingCost) / holdingCost) : 0;

        // 7. Stock status assessment
        let stockStatus: 'CRITICAL' | 'LOW' | 'SAFE' | 'OVERSTOCK';
        if (currentStock <= 0) {
          stockStatus = 'CRITICAL';
        } else if (currentStock < safetyStock) {
          stockStatus = 'LOW';
        } else if (currentStock < reorderPoint) {
          stockStatus = 'SAFE';
        } else if (eoq > 0 && currentStock > eoq * 3) {
          stockStatus = 'OVERSTOCK';
        } else {
          stockStatus = 'SAFE';
        }

        const branchBreakdown = activeBatches.map(b => ({
          branchId: b.branchId || 'CENTRAL_WH',
          batchNo: b.batchNo || 'UNKNOWN-BATCH',
          stock: b.stock || 0,
          expDate: b.expDate ? new Date(b.expDate).toISOString() : null
        }));

        data.push({
          medicineId: medId,
          medicineName: med.name,
          category: med.category || 'Chưa phân loại',
          unit: med.unit || 'Hộp',
          currentStock,
          stockStatus,
          demand: {
            totalExported,
            avgDailyDemand: Number(avgDailyDemand.toFixed(2)),
            stdDevDemand: Number(stdDevDemand.toFixed(2)),
          },
          leadTime: {
            avgDays: Number(avgLeadTimeDays.toFixed(2)),
            stdDevDays: Number(stdDevLeadTimeDays.toFixed(2)),
          },
          turnover: {
            openingStock,
            closingStock,
            avgInventory: Number(avgInventory.toFixed(2)),
            inventoryTurnoverRate: Number(inventoryTurnoverRate.toFixed(2)),
            daysInInventory: Number(daysInInventory.toFixed(2)),
          },
          thresholds: {
            safetyStock: Math.ceil(safetyStock),
            reorderPoint: Math.ceil(reorderPoint),
            eoq: Math.ceil(eoq),
            serviceLevel: (serviceLevel * 100) + '%',
          },
          branchBreakdown,
        });
      }

      return {
        data,
        total,
        page,
        limit,
        periodDays,
        serviceLevel
      };
    } catch (error) {
      this.logger.error('Failed to get safe stock chain:', error);
      throw new RpcException(error.message || 'Lỗi lấy báo cáo tồn kho an toàn');
    }
  }

  async getAnomalyDetection(query: {
    periodDays?: number;
    zScoreThreshold?: number;
  }) {
    try {
      const periodDays = query.periodDays ? Number(query.periodDays) : 60;
      const zScoreThreshold = query.zScoreThreshold ? Number(query.zScoreThreshold) : 3;

      const endDate = new Date();
      const startDate = new Date();
      startDate.setDate(endDate.getDate() - periodDays);

      const transactions = await this.txnModel.find({
        type: { $in: ['SALE_EXPORT', 'DISPOSE', 'ADJUSTMENT'] },
        createdAt: { $gte: startDate, $lte: endDate }
      }).lean().exec();

      const txnsByMed: Record<string, any[]> = {};
      for (const t of transactions) {
        if (!txnsByMed[t.medicineId]) txnsByMed[t.medicineId] = [];
        txnsByMed[t.medicineId].push(t);
      }

      const anomalies = [];
      let summaryHigh = 0;
      let summaryMedium = 0;
      let summarySpikeExport = 0;
      let summaryLargeAdjustment = 0;

      for (const [medId, txs] of Object.entries(txnsByMed)) {
        const quantities = txs.map(t => Math.abs(t.quantityChange));
        const total = quantities.reduce((a, b) => a + b, 0);
        const mean = total / quantities.length;
        const variance = quantities.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / quantities.length;
        const stdDev = Math.sqrt(variance);

        if (stdDev === 0) continue;

        for (const t of txs) {
          const qty = Math.abs(t.quantityChange);
          const zScore = (qty - mean) / stdDev;

          if (zScore > zScoreThreshold) {
            const severity = zScore > 4 ? 'HIGH' : 'MEDIUM';
            const anomalyType = t.type === 'ADJUSTMENT' ? 'LARGE_ADJUSTMENT' : 'SPIKE_EXPORT';

            if (severity === 'HIGH') summaryHigh++;
            else summaryMedium++;

            if (anomalyType === 'LARGE_ADJUSTMENT') summaryLargeAdjustment++;
            else summarySpikeExport++;

            const med = await this.medicineModel.findById(medId).select('name category').lean().exec();

            anomalies.push({
              id: t._id.toString(),
              medicineId: medId,
              medicineName: med ? med.name : t.medicineName || 'Thuốc không xác định',
              category: med ? med.category : 'Chưa phân loại',
              anomalyType,
              severity,
              transactionType: t.type,
              quantityChange: t.quantityChange,
              detectedAt: new Date((t as any).createdAt).toISOString(),
              referenceId: t.referenceId || null,
              referenceType: t.referenceType || null,
              performedBy: t.performedBy || 'System',
              statistics: {
                avgDailyExport: Number(mean.toFixed(2)),
                stdDev: Number(stdDev.toFixed(2)),
                zScore: Number(zScore.toFixed(2)),
                upperThreshold: Number((mean + zScoreThreshold * stdDev).toFixed(2)),
                lowerThreshold: Number(Math.max(0, mean - zScoreThreshold * stdDev).toFixed(2)),
              },
              description: `${t.type === 'ADJUSTMENT' ? 'Biến động kiểm kê/điều chỉnh' : 'Số lượng xuất kho'} đột biến: ${qty} đơn vị (Z-Score = ${zScore.toFixed(2)})`
            });
          }
        }
      }

      anomalies.sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime());

      return {
        data: anomalies,
        total: anomalies.length,
        periodDays,
        zScoreThreshold,
        analyzedAt: new Date().toISOString(),
        summary: {
          high: summaryHigh,
          medium: summaryMedium,
          spikeExport: summarySpikeExport,
          largeAdjustment: summaryLargeAdjustment,
        }
      };
    } catch (error) {
      this.logger.error('Failed to detect anomalies:', error);
      throw new RpcException(error.message || 'Lỗi phát hiện bất thường tồn kho');
    }
  }

  async getWarehouseMap() {
    try {
      this.logger.log('Fetching warehouse map aggregation...');
      
      const today = new Date();
      const ninetyDaysFromNow = new Date();
      ninetyDaysFromNow.setDate(today.getDate() + 90);

      const pipeline: any[] = [
        {
          $match: {
            branchId: 'CENTRAL_WH',
            status: { $in: ['ACTIVE', 'EXPIRED', 'QUARANTINED'] }
          }
        },
        {
          $group: {
            _id: {
              zone: {
                $cond: [
                  { $eq: ['$location.slotType', 'RESERVE'] },
                  'RESERVE',
                  { $ifNull: ['$location.zone', 'A'] }
                ]
              },
              rack: { $ifNull: ['$location.rack', 'A1'] },
              shelf: { $toInt: { $ifNull: ['$location.shelf', 1] } }
            },
            totalStock: { $sum: '$stock' },
            batchCount: { $sum: 1 },
            minExpDate: { $min: '$expDate' },
            expiredBatchCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $ne: ['$expDate', null] },
                      { $lt: ['$expDate', today] }
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            nearExpiryBatchCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $ne: ['$status', 'QUARANTINED'] },
                      { $ne: ['$expDate', null] },
                      { $gte: ['$expDate', today] },
                      { $lte: ['$expDate', ninetyDaysFromNow] }
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            nearExpiryStock: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $ne: ['$status', 'QUARANTINED'] },
                      { $ne: ['$expDate', null] },
                      { $gte: ['$expDate', today] },
                      { $lte: ['$expDate', ninetyDaysFromNow] }
                    ]
                  },
                  '$stock',
                  0
                ]
              }
            },
            quarantinedBatchCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $eq: ['$status', 'QUARANTINED'] }
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            quarantinedStock: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $eq: ['$status', 'QUARANTINED'] }
                    ]
                  },
                  '$stock',
                  0
                ]
              }
            },
            lowStockBatchCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $lt: ['$stock', Math.round(DEFAULT_BIN_CAPACITY * LOW_STOCK_RATIO)] },
                      { $ne: ['$status', 'QUARANTINED'] },
                      {
                        $or: [
                          { $eq: ['$expDate', null] },
                          { $gte: ['$expDate', today] }
                        ]
                      }
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            expiredStock: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $ne: ['$expDate', null] },
                      { $lt: ['$expDate', today] }
                    ]
                  },
                  '$stock',
                  0
                ]
              }
            },
            activeStock: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gt: ['$stock', 0] },
                      { $ne: ['$status', 'QUARANTINED'] },
                      {
                        $or: [
                          { $eq: ['$expDate', null] },
                          { $gte: ['$expDate', today] }
                        ]
                      }
                    ]
                  },
                  '$stock',
                  0
                ]
              }
            },
            medicineIds: { $addToSet: '$medicineId' }
          }
        },
        {
          $group: {
            _id: {
              zone: '$_id.zone',
              rack: '$_id.rack'
            },
            shelves: {
              $push: {
                shelf: '$_id.shelf',
                totalStock: '$totalStock',
                activeStock: '$activeStock',
                expiredStock: '$expiredStock',
                nearExpiryStock: '$nearExpiryStock',
                quarantinedStock: '$quarantinedStock',
                batchCount: '$batchCount',
                expiredBatchCount: '$expiredBatchCount',
                nearExpiryBatchCount: '$nearExpiryBatchCount',
                quarantinedBatchCount: '$quarantinedBatchCount',
                lowStockBatchCount: '$lowStockBatchCount',
                minExpDate: '$minExpDate',
                medicineIds: '$medicineIds'
              }
            }
          }
        },
        {
          $group: {
            _id: '$_id.zone',
            racks: {
              $push: {
                rack: '$_id.rack',
                shelves: '$shelves'
              }
            }
          }
        },
        {
          $project: {
            _id: 0,
            zone: '$_id',
            racks: 1
          }
        },
        { $sort: { zone: 1 as const } }
      ];

      const rawZones = await this.batchModel.aggregate(pipeline as any).exec();
      const plannedLocs = this.locationModel
        ? await this.locationModel
            .find({ zone: { $in: [...MAIN_WAREHOUSE_ZONES] } })
            .select('zone rack shelf medicineId')
            .limit(2000)
            .lean()
            .exec()
        : [];

      // Thu thập tất cả medicineId duy nhất để lấy danh mục (category)
      const allMedIds = new Set<string>();
      rawZones.forEach((z: any) => {
        z.racks?.forEach((r: any) => {
          r.shelves?.forEach((s: any) => {
            if (Array.isArray(s.medicineIds)) {
              s.medicineIds.forEach((id: any) => {
                if (id) allMedIds.add(String(id));
              });
            }
          });
        });
      });
      plannedLocs.forEach((loc: any) => {
        if (loc.medicineId) allMedIds.add(String(loc.medicineId));
      });

      const medDocs = allMedIds.size > 0
        ? await this.medicineModel
            .find({ _id: { $in: Array.from(allMedIds) } })
            .select('_id category')
            .limit(5000)
            .lean()
            .exec()
        : [];

      const medCategoryMap = new Map<string, string>();
      medDocs.forEach((m: any) => {
        if (m._id && m.category) {
          medCategoryMap.set(String(m._id), m.category);
        }
      });

      // Gom category quy hoạch theo (zone-rack-shelf) để các tầng trống vẫn giữ được danh mục
      const plannedShelfCatsMap = new Map<string, Set<string>>();
      plannedLocs.forEach((loc: any) => {
        const cat = medCategoryMap.get(String(loc.medicineId));
        if (!cat) return;
        const k = `${loc.zone}-${loc.rack}-${Number(loc.shelf)}`;
        if (!plannedShelfCatsMap.has(k)) plannedShelfCatsMap.set(k, new Set<string>());
        plannedShelfCatsMap.get(k)!.add(cat);
      });

      // Định nghĩa tên khu theo chuẩn GSP
      const zoneLabels: Record<string, string> = {
        'A': 'Khu A',
        'B': 'Khu B',
        'C': 'Khu C',
        'D': 'Khu D',
        'E': 'Khu E',
        'F': 'Khu F',
        'RESERVE': 'Khu Dự Trữ'
      };

      const createEmptyShelf = (zoneCode: string, rackCode: string, shelfNum: number) => ({
        shelf: shelfNum,
        totalStock: 0,
        activeStock: 0,
        expiredStock: 0,
        nearExpiryStock: 0,
        quarantinedStock: 0,
        batchCount: 0,
        expiredBatchCount: 0,
        nearExpiryBatchCount: 0,
        quarantinedBatchCount: 0,
        lowStockBatchCount: 0,
        status: 'EMPTY',
        categories: Array.from(plannedShelfCatsMap.get(`${zoneCode}-${rackCode}-${shelfNum}`) || []),
        hasExpired: false,
        hasNearExpiry: false,
        hasLowStock: false,
        hasQuarantined: false,
      });

      const rawZoneMap = new Map<string, any>();
      rawZones.forEach((z: any) => rawZoneMap.set(String(z.zone), z));

      const orderedZoneCodes = [
        ...MAIN_WAREHOUSE_ZONES,
        'RESERVE',
        ...Array.from(rawZoneMap.keys()).filter(
          (zc) => !MAIN_WAREHOUSE_ZONES.includes(zc as any) && zc !== 'RESERVE',
        ),
      ];

      // Xử lý status, categories và pad đủ 4 kệ x 4 tầng cho từng khu
      const zones = orderedZoneCodes.map((zoneCode) => {
        const z = rawZoneMap.get(zoneCode) || { zone: zoneCode, racks: [] };
        const rackMap = new Map<string, any>();

        (z.racks || []).forEach((r: any) => {
          const shelfMap = new Map<number, any>();
          (r.shelves || []).forEach((s: any) => {
            const shelfNum = Number(s.shelf || 1);
            const hasExpired = (s.expiredBatchCount || 0) > 0;
            const hasNearExpiry = (s.nearExpiryBatchCount || 0) > 0;
            const hasLowStock = (s.lowStockBatchCount || 0) > 0;
            const hasQuarantined = (s.quarantinedBatchCount || 0) > 0;

            s.shelf = shelfNum;
            s.hasExpired = hasExpired;
            s.hasNearExpiry = hasNearExpiry;
            s.hasLowStock = hasLowStock;
            s.hasQuarantined = hasQuarantined;

            if ((s.totalStock || 0) === 0) {
              s.status = 'EMPTY';
            } else if ((s.activeStock || 0) === 0 && (s.expiredStock || 0) > 0) {
              s.status = 'EXPIRED';
            } else if ((s.activeStock || 0) === 0 && (s.quarantinedStock || 0) > 0) {
              s.status = 'QUARANTINED';
            } else if ((s.activeStock || 0) > 0 && (s.activeStock || 0) < Math.round(DEFAULT_BIN_CAPACITY * LOW_STOCK_RATIO)) {
              s.status = 'LOW_STOCK';
            } else if (hasNearExpiry && (s.nearExpiryStock || 0) >= (s.activeStock || 0) && (s.activeStock || 0) > 0) {
              // Toàn bộ tồn khả dụng trên tầng đang cận hạn -> hiện màu cam cảnh báo
              s.status = 'NEAR_EXPIRY';
            } else {
              s.status = 'NORMAL';
            }

            const shelfCats = new Set<string>(plannedShelfCatsMap.get(`${zoneCode}-${r.rack}-${shelfNum}`) || []);
            if (Array.isArray(s.medicineIds)) {
              s.medicineIds.forEach((id: any) => {
                const cat = medCategoryMap.get(String(id));
                if (cat) shelfCats.add(cat);
              });
            }
            s.categories = Array.from(shelfCats);
            delete s.medicineIds;
            shelfMap.set(shelfNum, s);
          });

          const fullShelves = [1, 2, 3, 4].map(
            (shelfNum) => shelfMap.get(shelfNum) || createEmptyShelf(zoneCode, r.rack, shelfNum),
          );
          rackMap.set(String(r.rack), { rack: String(r.rack), rackId: String(r.rack), shelves: fullShelves });
        });

        const expectedRacks =
          zoneCode === 'RESERVE'
            ? [...RESERVE_RACKS]
            : MAIN_WAREHOUSE_ZONES.includes(zoneCode as any)
            ? [1, 2, 3, 4].map((n) => `${zoneCode}${n}`)
            : [];

        for (const expectedRack of expectedRacks) {
          if (!rackMap.has(expectedRack)) {
            rackMap.set(expectedRack, {
              rack: expectedRack,
              rackId: expectedRack,
              shelves: [1, 2, 3, 4].map((shelfNum) => createEmptyShelf(zoneCode, expectedRack, shelfNum)),
            });
          }
        }

        const racks = Array.from(rackMap.values()).sort((a: any, b: any) =>
          String(a.rack).localeCompare(String(b.rack)),
        );
        const label = zoneLabels[zoneCode] || `Khu ${zoneCode}`;

        return {
          zone: zoneCode,
          zoneId: zoneCode,
          label,
          name: label,
          racks,
        };
      });

      return { zones };
    } catch (error) {
      this.logger.error('Failed to get warehouse map:', error);
      throw new RpcException(error.message || 'Lỗi lấy sơ đồ kho');
    }
  }

  async getShelfDetail(zone: string, rack: string, shelf: number) {
    try {
      this.logger.log(`Fetching shelf detail: Zone=${zone}, Rack=${rack}, Shelf=${shelf}`);

      const shelfNum = Number(shelf);
      const isReserveZone = zone === 'RESERVE';
      const filter: any = {
        branchId: 'CENTRAL_WH',
        'location.zone': zone,
        'location.rack': rack,
        'location.shelf': { $in: [shelfNum, String(shelf)] },
        stock: { $gt: 0 },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      };
      // Tách biệt rõ giữa lô kệ chính (MAIN) và Khu Dự Trữ (RESERVE)
      filter['location.slotType'] = isReserveZone ? 'RESERVE' : { $ne: 'RESERVE' };

      const batches = await this.batchModel.find(filter).limit(500).lean().exec();
      if (batches.length === 0) return [];

      const medicineIds = [...new Set(batches.map(b => b.medicineId))];
      const medicines = await this.medicineModel.find({ _id: { $in: medicineIds } })
        .select('name category unit price')
        .limit(500)
        .lean().exec();

      const medMap = new Map(medicines.map(m => [m._id.toString(), m]));
      const today = new Date();
      const ninetyDaysFromNow = new Date();
      ninetyDaysFromNow.setDate(today.getDate() + 90);

      // GROUP BY BIN: Kệ chính mỗi thùng 1 thuốc; Khu Dự Trữ tách rõ từng thuốc trong cùng 1 thùng
      const binMap = new Map<string, {
        bin: number;
        medicineId: string;
        medicineName: string;
        category: string;
        unit: string;
        price: number;
        totalStock: number;
        nearestExpDate: Date;
        representativeBatchId: string;
        representativeBatchNo: string;
        batchCount: number;
        batches: any[];
      }>();

      for (const b of batches) {
        const binNo: number = b.location?.bin || 1;
        const med = medMap.get(b.medicineId?.toString());
        const expDate = new Date(b.expDate);
        const mapKey = isReserveZone ? `${binNo}-${b.medicineId?.toString() || ''}` : `${binNo}`;

        // Tính trạng thái của từng lô riêng biệt
        const batchExpDate = new Date(b.expDate);
        const batchDays = Math.ceil((batchExpDate.getTime() - today.getTime()) / (1000 * 3600 * 24));
        let batchStatus = 'ACTIVE';
        if (b.status === 'QUARANTINED') {
          batchStatus = 'QUARANTINED';
        } else if (b.stock === 0) {
          batchStatus = 'OUT_OF_STOCK';
        } else if (batchExpDate < today) {
          batchStatus = 'EXPIRED';
        } else if (batchExpDate <= ninetyDaysFromNow) {
          batchStatus = 'NEAR_EXPIRY';
        } else if (b.stock < Math.round(DEFAULT_BIN_CAPACITY * LOW_STOCK_RATIO)) {
          batchStatus = 'LOW_STOCK';
        }

        const batchReservedQty = Math.max(0, Number((b as any).reservedQty || 0));
        const batchAvailableQty = Math.max(0, Number(b.stock || 0) - batchReservedQty);
        const batchItem = {
          _id: b._id.toString(),
          id: b._id.toString(),
          batchNo: b.batchNo,
          medicineId: b.medicineId?.toString() || '',
          medicineName: med?.name || 'Unknown',
          stock: b.stock,
          reservedQty: batchReservedQty,
          availableQty: batchAvailableQty,
          unit: med?.unit || 'Hộp',
          expDate: b.expDate ? new Date(b.expDate).toISOString().split('T')[0] : '',
          rawExpDate: b.expDate,
          daysUntilExpiry: batchDays,
          status: batchStatus,
        };

        const existing = binMap.get(mapKey);
        if (!existing) {
          binMap.set(mapKey, {
            bin: binNo,
            medicineId: b.medicineId?.toString() || '',
            medicineName: med?.name || 'Unknown',
            category: med?.category || '',
            unit: med?.unit || 'Hộp',
            price: (med as any)?.price || 0,
            totalStock: b.stock,
            nearestExpDate: expDate,
            representativeBatchId: b._id.toString(),
            representativeBatchNo: b.batchNo,
            batchCount: 1,
            batches: [batchItem],
          });
        } else {
          existing.totalStock += b.stock;
          existing.batchCount += 1;
          existing.batches.push(batchItem);
          if (expDate < existing.nearestExpDate) {
            existing.nearestExpDate = expDate;
            existing.representativeBatchId = b._id.toString();
            existing.representativeBatchNo = b.batchNo;
          }
        }
      }

      const result = Array.from(binMap.values()).map(binInfo => {
        const expDate = binInfo.nearestExpDate;
        const timeDiff = expDate.getTime() - today.getTime();
        const daysUntilExpiry = Math.ceil(timeDiff / (1000 * 3600 * 24));
        const allQuarantined = binInfo.batches.length > 0 && binInfo.batches.every((b) => b.status === 'QUARANTINED');
        let status = 'ACTIVE';
        if (binInfo.totalStock === 0) {
          status = 'OUT_OF_STOCK';
        } else if (allQuarantined) {
          status = 'QUARANTINED';
        } else if (expDate < today) {
          status = 'EXPIRED';
        } else if (expDate <= ninetyDaysFromNow) {
          status = 'NEAR_EXPIRY';
        } else if (binInfo.totalStock < Math.round(DEFAULT_BIN_CAPACITY * LOW_STOCK_RATIO)) {
          status = 'LOW_STOCK';
        }

        // Sắp xếp các lô theo thứ tự FEFO (hạn gần nhất xếp trước)
        const sortedBatches = binInfo.batches.sort((a, b) => {
          const tA = a.rawExpDate ? new Date(a.rawExpDate).getTime() : 0;
          const tB = b.rawExpDate ? new Date(b.rawExpDate).getTime() : 0;
          return tA - tB;
        });

        return {
          _id: binInfo.representativeBatchId,
          id: binInfo.representativeBatchId,
          batchId: binInfo.representativeBatchId,
          batchNo: binInfo.batchCount > 1
            ? `${binInfo.representativeBatchNo} (+${binInfo.batchCount - 1} lo)`
            : binInfo.representativeBatchNo,
          representativeBatchNo: binInfo.representativeBatchNo,
          medicineId: binInfo.medicineId,
          medicineName: binInfo.medicineName,
          category: binInfo.category,
          stock: binInfo.totalStock,
          unit: binInfo.unit,
          expDate: expDate.toISOString().split('T')[0],
          daysUntilExpiry,
          status,
          price: binInfo.price,
          bin: binInfo.bin,
          batchCount: binInfo.batchCount,
          batches: sortedBatches,
        };
      });

      result.sort((a, b) => a.bin - b.bin);
      this.logger.log(`[getShelfDetail] ${zone}/${rack}/T${shelf}: ${result.length} thung co hang (max 10)`);
      return result;

    } catch (error) {
      this.logger.error('Failed to get shelf detail:', error);
      throw new RpcException(error.message || 'Loi lay chi tiet ke hang');
    }
  }

  async syncLocations() {
    try {
      this.logger.log('Starting location synchronization for all batches...');
      const batches = await this.batchModel.find({
        branchId: 'CENTRAL_WH',
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
        $or: [
          { location: { $exists: false } },
          { location: null },
          { 'location.zone': { $exists: false } },
          { 'location.rack': { $exists: false } },
          { 'location.bin': { $exists: false } },
        ],
      }).limit(1000).exec();
      if (batches.length === 0) return { success: true, message: 'Tất cả lô hàng đã có vị trí.' };

      const medicineIds = [...new Set(batches.map(b => b.medicineId))];
      const medicines = await this.medicineModel.find({ _id: { $in: medicineIds } }).select('name unit category').limit(1000).lean().exec();
      const medMap = new Map(medicines.map(m => [m._id.toString(), m]));

      let updatedCount = 0;
      const touchedLocations: any[] = [];
      for (const batch of batches) {
        const med = medMap.get(String(batch.medicineId));
        const planned = this.locationModel
          ? await this.locationModel.findOne({ medicineId: String(batch.medicineId) }).lean().exec()
          : null;

        let targetLoc: any;
        if (planned) {
          targetLoc = {
            zone: planned.zone,
            rack: planned.rack,
            shelf: Number(planned.shelf),
            bin: Number(planned.bin),
            slotType: 'MAIN' as const,
          };
        } else {
          targetLoc = await findAvailableBinOrReserve(this.batchModel, this.locationModel, med?.category);
          if (this.locationModel && targetLoc.slotType === 'MAIN') {
            try {
              // Khóa slot trên MedicineLocation TRƯỚC khi ghi batch để chống race condition
              await claimMainLocationSlot(this.batchModel, this.locationModel, {
                medicineId: String(batch.medicineId),
                medicineName: med?.name || 'Dược phẩm',
                unit: med?.unit || 'Hộp',
                location: targetLoc,
                binStatus: (batch.stock || 0) > 0 ? 'OCCUPIED' : 'EMPTY',
                excludeBatchIds: [batch._id],
              });
            } catch (claimErr: any) {
              if (claimErr instanceof RpcException && (claimErr.getError() as any)?.statusCode === 409) {
                targetLoc = await pickLeastLoadedReserveSlot(this.batchModel);
              } else {
                throw claimErr;
              }
            }
          }
        }

        batch.location = targetLoc;
        await batch.save();
        if (targetLoc.slotType === 'MAIN') touchedLocations.push(targetLoc);
        updatedCount++;
      }

      if (this.locationModel && touchedLocations.length > 0) {
        await syncBinLocationsStatus(this.batchModel, this.locationModel, touchedLocations);
      }

      return { success: true, message: `Đã đồng bộ vị trí cho ${updatedCount} lô hàng.` };
    } catch (error) {
      this.logger.error('Failed to sync locations:', error);
      throw new RpcException(error.message || 'Lỗi đồng bộ vị trí kệ hàng');
    }
  }
  async warehouseSearch(q: string) {
    try {
      if (!q || q.trim() === '') return [];
      
      this.logger.log(`[WarehouseSearch] Searching for: "${q}"`);
      const trimmed = q.trim();
      // Thoát ký tự đặc biệt regex như (, ), [, ], +, * để không bị lỗi hoặc miss
      const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');

      const orClauses: any[] = [
        { name: regex },
        { sku: regex },
        { barcode: regex },
        { category: regex },
        { 'units.barcode': regex }
      ];
      if (Types.ObjectId.isValid(trimmed)) {
        orClauses.push({ _id: new Types.ObjectId(trimmed) });
      }

      const medicines = await this.medicineModel.find(
        { $or: orClauses },
        { name: 1, sku: 1, category: 1, barcode: 1, stock: 1, unit: 1 }
      ).limit(25).lean().exec();

      if (medicines.length === 0) return [];

      const medIds = medicines.map(m => m._id.toString());
      const medObjectIds = medIds.map(id => new Types.ObjectId(id));
      const allMedIds: any[] = [...medIds, ...medObjectIds];

      // 1. Lấy tất cả batch ở CENTRAL_WH của các thuốc tìm thấy (loại bỏ DELETED/REMOVED/DISPOSED)
      const centralBatches = await this.batchModel.find({
        medicineId: { $in: allMedIds },
        branchId: 'CENTRAL_WH',
        status: { $nin: ['DELETED', 'REMOVED', 'DISPOSED'] },
      }, { medicineId: 1, location: 1, batchNo: 1, stock: 1, status: 1, expDate: 1 }).limit(2000).lean().exec();
      const now = new Date();
      // Chỉ cộng vào tồn khả dụng các lô không bị cách ly và chưa hết hạn
      const isUsableBatch = (b: any) =>
        b?.status !== 'QUARANTINED' && (!b?.expDate || new Date(b.expDate) >= now);

      // Gom nhóm tọa độ các ô Khu Dự Trữ (RESERVE) đang có tồn khả dụng, sắp xếp ưu tiên theo FEFO
      const buildReserveLocations = (usableReserveList: any[]) => {
        const sorted = [...usableReserveList]
          .filter(b => (b.stock || 0) > 0)
          .sort((a, b) => {
            const ta = a.expDate ? new Date(a.expDate).getTime() : Number.MAX_SAFE_INTEGER;
            const tb = b.expDate ? new Date(b.expDate).getTime() : Number.MAX_SAFE_INTEGER;
            return ta - tb;
          });
        const binMap = new Map<string, {
          zone: string;
          rack: string;
          shelf: number;
          bin: number;
          stock: number;
          batchCount: number;
          nearestExpDate: Date | null;
          targetId: string;
        }>();
        for (const b of sorted) {
          const rack = String(b.location?.rack || 'RES1');
          const shelf = Number(b.location?.shelf || 1);
          const bin = Number(b.location?.bin || 1);
          const key = `${rack}-${shelf}-${bin}`;
          const existing = binMap.get(key) || {
            zone: 'RESERVE',
            rack,
            shelf,
            bin,
            stock: 0,
            batchCount: 0,
            nearestExpDate: b.expDate ? new Date(b.expDate) : null,
            targetId: `bin-RESERVE-${rack}-${shelf}-${bin}`,
          };
          existing.stock += Number(b.stock || 0);
          existing.batchCount += 1;
          binMap.set(key, existing);
        }
        return Array.from(binMap.values());
      };

      // 2. Lấy vị trí cố định từ medicinelocations (960 thùng chuẩn GSP)
      const fixedLocations = await this.locationModel.find({
        medicineId: { $in: allMedIds }
      }).limit(100).lean().exec();

      const fixedLocMap = new Map<string, any>();
      for (const fl of fixedLocations) {
        if (fl.medicineId) fixedLocMap.set(fl.medicineId.toString(), fl);
      }

      // 3. Gom batches theo medicineId
      const batchMap = new Map<string, any[]>();
      for (const b of centralBatches) {
        const mid = b.medicineId?.toString();
        if (!mid) continue;
        if (!batchMap.has(mid)) batchMap.set(mid, []);
        batchMap.get(mid).push(b);
      }

      const results = [];
      const seenLocKeys = new Set<string>();

      for (const med of medicines) {
        const mid = med._id.toString();
        const batches = batchMap.get(mid) || [];
        const fixedLoc = fixedLocMap.get(mid);

        // Phân loại lô MAIN và lô RESERVE
        const mainBatches = batches.filter(b => b.location?.slotType === 'MAIN' && b.location?.zone && b.location.zone !== 'RESERVE');
        const reserveBatches = batches.filter(b => b.location?.slotType === 'RESERVE' || b.location?.zone === 'RESERVE');

        if (mainBatches.length > 0) {
          const usableMainBatches = mainBatches.filter(isUsableBatch);
          const usableReserveBatches = reserveBatches.filter(isUsableBatch);
          // Ưu tiên lô khả dụng còn tồn > 0, fallback sang lô đầu tiên để vẫn giữ định vị kệ
          const bestBatch =
            usableMainBatches.find(b => (b.stock || 0) > 0) ||
            mainBatches.find(b => (b.stock || 0) > 0) ||
            mainBatches[0];
          const mainStock = usableMainBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const reserveStock = usableReserveBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const totalStock = mainStock + reserveStock;
          const physicalStock =
            mainBatches.reduce((acc, b) => acc + (b.stock || 0), 0) +
            reserveBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const reserveLocations = buildReserveLocations(usableReserveBatches);
          const targetId = bestBatch.location?.bin
            ? `bin-${bestBatch.location.zone}-${bestBatch.location.rack}-${bestBatch.location.shelf}-${bestBatch.location.bin}`
            : `${bestBatch.location.zone}-${bestBatch.location.rack}-${bestBatch.location.shelf}`;
          const locKey = `${mid}-${targetId}`;

          if (!seenLocKeys.has(locKey)) {
            seenLocKeys.add(locKey);
            results.push({
              medicineId: med._id,
              name: med.name,
              sku: med.sku,
              category: med.category,
              unit: med.unit || 'Hộp',
              location: bestBatch.location,
              targetId,
              stock: totalStock,
              physicalStock,
              mainStock,
              reserveStock,
              reserveLocations,
              status: totalStock > 0 ? (bestBatch.status || 'ACTIVE') : 'OUT_OF_STOCK',
            });
          }
        } else if (fixedLoc) {
          // Ô MAIN cố định hiện không có lô, nhưng vẫn phải kiểm tra tồn ở Khu Dự Trữ (RESERVE) để tránh báo sai hết hàng
          const usableReserveBatches = reserveBatches.filter(isUsableBatch);
          const reserveStock = usableReserveBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const physicalStock = reserveBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const reserveLocations = buildReserveLocations(usableReserveBatches);
          const targetId = fixedLoc.bin
            ? `bin-${fixedLoc.zone}-${fixedLoc.rack}-${fixedLoc.shelf}-${fixedLoc.bin}`
            : `${fixedLoc.zone}-${fixedLoc.rack}-${fixedLoc.shelf}`;
          const locKey = `${mid}-${targetId}`;

          if (!seenLocKeys.has(locKey)) {
            seenLocKeys.add(locKey);
            results.push({
              medicineId: med._id,
              name: med.name,
              sku: med.sku,
              category: med.category,
              unit: med.unit || fixedLoc.unit || 'Hộp',
              location: {
                zone: fixedLoc.zone,
                rack: fixedLoc.rack,
                shelf: fixedLoc.shelf,
                bin: fixedLoc.bin,
                slotType: 'MAIN'
              },
              targetId,
              stock: reserveStock,
              physicalStock,
              mainStock: 0,
              reserveStock,
              reserveLocations,
              status: reserveStock > 0 ? 'ACTIVE' : 'OUT_OF_STOCK',
            });
          }
        } else if (reserveBatches.length > 0) {
          // Thuốc nằm trong Khu Lưu Trữ Dự Trữ (RESERVE)
          const usableReserveBatches = reserveBatches.filter(isUsableBatch);
          const reserveLocations = buildReserveLocations(usableReserveBatches);
          const bestBatch =
            usableReserveBatches.find(b => (b.stock || 0) > 0) ||
            reserveBatches.find(b => (b.stock || 0) > 0) ||
            reserveBatches[0];
          const totalStock = usableReserveBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const physicalStock = reserveBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
          const targetId = bestBatch.location?.bin
            ? `bin-${bestBatch.location.zone || 'RESERVE'}-${bestBatch.location.rack || 'RES1'}-${bestBatch.location.shelf || 1}-${bestBatch.location.bin}`
            : 'RESERVE';
          const locKey = `${mid}-${targetId}`;

          if (!seenLocKeys.has(locKey)) {
            seenLocKeys.add(locKey);
            results.push({
              medicineId: med._id,
              name: med.name,
              sku: med.sku,
              category: med.category,
              unit: med.unit || 'Hộp',
              location: bestBatch.location || { zone: 'RESERVE', rack: 'RES1', shelf: 1, bin: 1, slotType: 'RESERVE' },
              targetId,
              stock: totalStock,
              physicalStock,
              mainStock: 0,
              reserveStock: totalStock,
              reserveLocations,
              status: totalStock > 0 ? (bestBatch.status || 'ACTIVE') : 'OUT_OF_STOCK',
              isReserve: true
            });
          }
        } else {
          // Thuốc có trong DB nhưng chưa được xếp kệ kho tổng (chỉ có ở chi nhánh bán lẻ hoặc mới tạo)
          const locKey = `${mid}-UNASSIGNED`;
          if (!seenLocKeys.has(locKey)) {
            seenLocKeys.add(locKey);
            results.push({
              medicineId: med._id,
              name: med.name,
              sku: med.sku,
              category: med.category,
              unit: med.unit || 'Hộp',
              location: null,
              targetId: null,
              stock: 0,
              status: 'NOT_IN_WAREHOUSE',
              unassigned: true
            });
          }
        }
      }

      return results;
    } catch (error) {
      this.logger.error('[WarehouseSearch] Error:', error);
      throw new RpcException(error.message || 'Lỗi tìm kiếm thuốc trong kho');
    }
  }

  // ==========================================
  // GS1 EAN-13 & BARCODE UTILITIES
  // ==========================================
  private calculateEAN13Checksum(code12: string): number {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += parseInt(code12[i], 10) * (i % 2 === 0 ? 1 : 3);
    }
    const remainder = sum % 10;
    return remainder === 0 ? 0 : 10 - remainder;
  }

  private generateValidEAN13(): string {
    const prefix = '893'; // GS1 Vietnam prefix
    const random9 = Math.floor(Math.random() * 1000000000).toString().padStart(9, '0');
    const code12 = prefix + random9;
    const checksum = this.calculateEAN13Checksum(code12);
    return code12 + checksum;
  }

  async getByBarcode(barcode: string, branchId?: string): Promise<any> {
    try {
      if (!barcode || barcode.trim() === '') {
        throw new RpcException('Mã vạch không được để trống');
      }

      const cleanBarcode = barcode.trim();
      this.logger.log(`[getByBarcode] Scanning barcode: "${cleanBarcode}", branchId: "${branchId || 'ALL'}"`);

      // 1. Search by primary barcode, sku, or packaging units barcode (including UPC-A / EAN-13 zero-prefix conversions)
      const searchCodes = [cleanBarcode];
      if (cleanBarcode.length === 12) {
        searchCodes.push('0' + cleanBarcode);
      } else if (cleanBarcode.length === 13 && cleanBarcode.startsWith('0')) {
        searchCodes.push(cleanBarcode.slice(1));
      }

      let medicine = await this.medicineModel.findOne({
        $or: [
          { barcode: { $in: searchCodes } },
          { sku: { $in: searchCodes } },
          { 'units.barcode': { $in: searchCodes } }
        ]
      }).lean().exec();

      if (!medicine) {
        return {
          success: false,
          found: false,
          message: `Không tìm thấy dược phẩm với mã vạch: ${cleanBarcode}`,
          barcode: cleanBarcode
        };
      }

      const medId = medicine._id.toString();
      const medIds: any[] = [medId];
      if (Types.ObjectId.isValid(medId)) {
        medIds.push(new Types.ObjectId(medId));
      }

      // 2. Truy vấn lô hàng khả dụng chuẩn xác theo Kiến trúc Phân tách Kho vật lý (đồng bộ với SalesService)
      const today = new Date();
      const rawBranch = String(branchId || '').trim();
      const isAll = !rawBranch || rawBranch.toUpperCase() === 'ALL';
      const normalizedBranch = isAll ? 'ALL' : this.normalizeBranchCode(rawBranch);
      const isSpecificRetailBranch = !isAll && normalizedBranch !== 'CENTRAL_WH';

      let batches: any[] = [];
      let isBranchInventoryUsed = false;

      if (isSpecificRetailBranch) {
        const branchQueryFilter = this.inventoryCheckBranchFilter(rawBranch);
        const [branchInvs, balanceDoc] = await Promise.all([
          this.branchInvModel
            .find({
              ...branchQueryFilter,
              medicineId: { $in: medIds },
              status: 'ACTIVE',
              expDate: { $gte: today },
              stock: { $gt: 0 },
            })
            .sort({ expDate: 1 })
            .lean()
            .exec(),
          this.balanceModel
            ? this.balanceModel
                .findOne({ ...branchQueryFilter, medicineId: { $in: medIds } })
                .lean()
                .exec()
            : Promise.resolve(null),
        ]);

        if (branchInvs.length > 0) {
          batches = branchInvs;
          isBranchInventoryUsed = true;
        } else if (!balanceDoc || Number((balanceDoc as any).totalStock || 0) > 0) {
          batches = await this.batchModel
            .find({
              ...branchQueryFilter,
              medicineId: { $in: medIds },
              status: 'ACTIVE',
              expDate: { $gte: today },
              stock: { $gt: 0 },
            })
            .sort({ expDate: 1 })
            .lean()
            .exec();
        }
      } else if (normalizedBranch === 'CENTRAL_WH') {
        batches = await this.batchModel
          .find({
            ...this.inventoryCheckBranchFilter('CENTRAL_WH'),
            medicineId: { $in: medIds },
            status: 'ACTIVE',
            expDate: { $gte: today },
            stock: { $gt: 0 },
          })
          .sort({ expDate: 1 })
          .lean()
          .exec();
      } else {
        batches = await this.batchModel
          .find({
            medicineId: { $in: medIds },
            status: 'ACTIVE',
            expDate: { $gte: today },
            stock: { $gt: 0 },
          })
          .sort({ expDate: 1 })
          .lean()
          .exec();
      }

      // 3. Trừ phần tồn kho đã giữ chỗ (reservedQty) trên Kho Tổng và lọc lô còn khả dụng thực tế
      const availableBatches = (batches || [])
        .map((b: any) => {
          const available = isBranchInventoryUsed
            ? Number(b.stock || 0)
            : Math.max(0, Number(b.stock || 0) - Number(b.reservedQty || 0));
          return { ...b, availableStock: available };
        })
        .filter((b: any) => b.availableStock > 0);

      const totalBranchStock = availableBatches.reduce((sum, b) => sum + b.availableStock, 0);
      const fefoBatch = availableBatches.length > 0 ? availableBatches[0] : null;

      // 4. Khớp đúng đơn vị quy cách theo mã vạch vừa quét (hỗ trợ chuẩn hóa 12/13 chữ số UPC-A/EAN-13)
      let matchedUnit = null;
      if (Array.isArray(medicine.units)) {
        matchedUnit =
          medicine.units.find((u: any) => searchCodes.includes(String(u?.barcode || '').trim())) || null;
      }

      return {
        success: true,
        found: true,
        medicine: {
          ...medicine,
          id: medId,
          _id: medId,
          stock: totalBranchStock,
          totalBranchStock,
        },
        batches: availableBatches,
        fefoBatch,
        totalBranchStock,
        matchedUnit,
        barcode: cleanBarcode
      };
    } catch (error) {
      this.logger.error(`[getByBarcode] Error scanning barcode ${barcode}:`, error);
      throw new RpcException(error.message || 'Lỗi tra cứu mã vạch');
    }
  }

  async generateBarcodeForMedicine(medicineId: string) {
    try {
      this.logger.log(`[generateBarcode] Generating new valid EAN-13 barcode for medicine: ${medicineId}`);
      let barcode = this.generateValidEAN13();
      
      // Ensure unique collision-free
      let existing = await this.medicineModel.findOne({ barcode }).lean().exec();
      let attempts = 0;
      while (existing && attempts < 10) {
        barcode = this.generateValidEAN13();
        existing = await this.medicineModel.findOne({ barcode }).lean().exec();
        attempts++;
      }

      const updated = await this.medicineModel.findByIdAndUpdate(
        medicineId,
        { $set: { barcode } },
        { new: true }
      ).lean().exec();

      if (!updated) {
        throw new RpcException(`Không tìm thấy dược phẩm với ID: ${medicineId}`);
      }

      return {
        success: true,
        message: 'Đã sinh mã vạch EAN-13 chuẩn thành công',
        medicine: updated,
        barcode
      };
    } catch (error) {
      this.logger.error(`[generateBarcode] Error:`, error);
      throw new RpcException(error.message || 'Lỗi sinh mã vạch');
    }
  }

  // ============================================================
  // 🏭 WAREHOUSE MAP — Sơ đồ kho 4 cấp: Khu → Kệ → Tầng → Thùng
  // ============================================================

  /**
   * Lấy layout kệ: 4 Tầng × 10 Thùng, kèm thông tin thuốc và tồn kho
   * Kafka topic: inventory.medicine.shelf.layout
   */
  async getShelfLayout(payload: { zone: string; rack: string }) {
    try {
      const { zone, rack } = payload;
      this.logger.log(`[getShelfLayout] zone=${zone}, rack=${rack}`);

      // Lấy tất cả MedicineLocation của kệ này
      const locations = await this.locationModel.find({ zone, rack }).limit(200).lean().exec();

      // Build map: shelf → bin → location
      const locationMap = new Map<string, any>();
      for (const loc of locations) {
        locationMap.set(`${loc.shelf}-${loc.bin}`, loc);
      }

      // Lấy tồn kho thực cho kệ này - Hỗ trợ cả kệ chính (MAIN) và kệ dự trữ (RESERVE)
      const isReserveZone = zone === 'RESERVE';
      const slotTypeFilter = isReserveZone ? 'RESERVE' : 'MAIN';

      const activeBatches = await this.batchModel.find({
        branchId: 'CENTRAL_WH',
        'location.zone': zone,
        'location.rack': rack,
        'location.slotType': slotTypeFilter,
        stock: { $gt: 0 },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      }).limit(500).lean().exec();

      // Tính tổng tồn vật lý, tồn khả dụng (loại bỏ QUARANTINED và EXPIRED), danh sách medicineIds theo từng bin
      const now = new Date();
      const binStockMap = new Map<string, {
        stock: number;
        usableStock: number;
        activeNonQuarantinedStock: number;
        nearestExpDate: Date | null;
        nearestUsableExpDate: Date | null;
        hasReserveBatch: boolean;
        hasQuarantined: boolean;
        medicineId?: string;
        medicineIds: Set<string>;
      }>();
      const medicineIdsToFetch = new Set<string>();

      for (const batch of activeBatches) {
        const binNo = Number(batch.location?.bin || 1);
        const key = `${Number(batch.location?.shelf || 1)}-${binNo}`;
        const current = binStockMap.get(key) || {
          stock: 0,
          usableStock: 0,
          activeNonQuarantinedStock: 0,
          nearestExpDate: null,
          nearestUsableExpDate: null,
          hasReserveBatch: false,
          hasQuarantined: false,
          medicineId: batch.medicineId,
          medicineIds: new Set<string>(),
        };
        const batchExpDate = batch.expDate ? new Date(batch.expDate) : null;
        const isExpiredBatch = Boolean(batchExpDate && batchExpDate < now);
        current.stock += batch.stock;
        if (batch.status === 'QUARANTINED') {
          current.hasQuarantined = true;
        } else {
          current.activeNonQuarantinedStock += batch.stock;
          if (!isExpiredBatch) {
            current.usableStock += batch.stock;
            if (batchExpDate && (!current.nearestUsableExpDate || batchExpDate < current.nearestUsableExpDate)) {
              current.nearestUsableExpDate = batchExpDate;
            }
          }
        }
        if (!current.medicineId && batch.medicineId) {
          current.medicineId = batch.medicineId;
        }
        if (batch.medicineId) {
          current.medicineIds.add(batch.medicineId.toString());
          medicineIdsToFetch.add(batch.medicineId.toString());
        }
        if (batch.status !== 'QUARANTINED' && batchExpDate && (!current.nearestExpDate || batchExpDate < current.nearestExpDate)) {
          current.nearestExpDate = batchExpDate;
        }
        binStockMap.set(key, current);
      }

      // Query thông tin các thuốc nếu chưa có trong location
      const fallbackMedMap = new Map<string, { name: string; unit: string }>();
      if (medicineIdsToFetch.size > 0) {
        const fetchedMeds = await this.medicineModel.find(
          { _id: { $in: Array.from(medicineIdsToFetch) } },
          { name: 1, unit: 1 }
        ).limit(500).lean().exec();
        for (const m of fetchedMeds) {
          fallbackMedMap.set(m._id.toString(), { name: m.name, unit: m.unit || 'Hộp' });
        }
      }

      // Kiểm tra lô RESERVE (lô cũ chờ xuất) theo medicineId - CHỈ Kho Tổng
      const reserveBatches = await this.batchModel.find({
        branchId: 'CENTRAL_WH',
        'location.slotType': 'RESERVE',
        stock: { $gt: 0 },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      }, { medicineId: 1 }).limit(5000).lean().exec();
      const reserveMedSet = new Set(reserveBatches.map(b => b.medicineId?.toString()));

      // Helper: tính status từ tồn vật lý, tồn khả dụng (loại bỏ EXPIRED/QUARANTINED), hạn dùng và sức chứa
      const getStatus = (
        physicalStock: number,
        usableStock: number,
        expDate: Date | null,
        maxCapacity: number,
        hasQuarantined: boolean,
        activeNonQuarantinedStock: number,
      ): string => {
        if (!physicalStock || physicalStock === 0) return 'EMPTY';
        if (usableStock === 0) {
          if (hasQuarantined && activeNonQuarantinedStock === 0) return 'QUARANTINED';
          return 'EXPIRED';
        }
        if (expDate) {
          const daysToExp = Math.floor((expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
          if (daysToExp <= 90) return 'NEAR_EXPIRY';
        }
        if (maxCapacity > 0 && usableStock / maxCapacity < LOW_STOCK_RATIO) return 'LOW_STOCK';
        return 'NORMAL';
      };

      // Build kết quả: 4 tầng, mỗi tầng 10 thùng
      const result = [];
      for (let shelf = 4; shelf >= 1; shelf--) {
        const bins = [];
        for (let bin = 1; bin <= 10; bin++) {
          const key = `${shelf}-${bin}`;
          const loc = locationMap.get(key);
          const stockInfo = binStockMap.get(key);
          const maxCap = loc?.maxCapacity || DEFAULT_BIN_CAPACITY;
          const physicalStock = stockInfo?.stock || 0;
          const usableStock = stockInfo?.usableStock || 0;
          const nearestExpDate = stockInfo?.nearestUsableExpDate || stockInfo?.nearestExpDate || null;
          const fallbackMed = stockInfo?.medicineId ? fallbackMedMap.get(stockInfo.medicineId.toString()) : null;
          const medId = stockInfo?.medicineId || loc?.medicineId || null;
          const distinctMedCount = stockInfo?.medicineIds?.size || 0;
          const baseMedName = fallbackMed?.name || loc?.medicineName || null;
          const medName =
            isReserveZone && distinctMedCount > 1 && baseMedName
              ? `${baseMedName} (+${distinctMedCount - 1} thuốc)`
              : baseMedName;
          const unit = fallbackMed?.unit || loc?.unit || null;
          const hasReserveBatch = medId ? reserveMedSet.has(medId.toString()) : false;

          bins.push({
            binNo: bin,
            medicineId: medId,
            medicineName: medName,
            medicineCount: distinctMedCount,
            unit: unit,
            currentStock: usableStock,
            physicalStock,
            maxCapacity: maxCap,
            status: (loc || physicalStock > 0)
              ? getStatus(
                  physicalStock,
                  usableStock,
                  nearestExpDate,
                  maxCap,
                  Boolean(stockInfo?.hasQuarantined),
                  stockInfo?.activeNonQuarantinedStock || 0,
                )
              : 'EMPTY',
            nearestExpDate,
            hasReserveBatch,
            hasQuarantined: Boolean(stockInfo?.hasQuarantined),
          });
        }
        result.push({ shelfNo: shelf, bins });
      }

      return result;
    } catch (error) {
      this.logger.error('[getShelfLayout] Error:', error);
      throw new RpcException(error.message || 'Lỗi lấy layout kệ');
    }
  }

  /**
   * Lấy danh sách lô đang ở Khu Dự Trữ (slotType = 'RESERVE')
   * Kafka topic: inventory.medicine.reserve.list
   */
  async getReserveBatches(payload: { branchId?: string }): Promise<any> {
    try {
      const branchId = payload?.branchId || 'CENTRAL_WH';
      this.logger.log(`[getReserveBatches] branchId=${branchId}`);

      const batches = await this.batchModel.find({
        branchId,
        'location.slotType': 'RESERVE',
        stock: { $gt: 0 },
        status: { $in: ['ACTIVE', 'EXPIRED', 'QUARANTINED'] },
      }).sort({ expDate: 1 }).limit(2000).lean().exec();

      // Enrich với tên thuốc
      const medicineIds = [...new Set(batches.map(b => b.medicineId))];
      const medicines = await this.medicineModel.find(
        { _id: { $in: medicineIds } },
        { name: 1, unit: 1 }
      ).limit(2000).lean().exec();
      const medMap = new Map(medicines.map(m => [m._id.toString(), m]));

      const now = new Date();
      return batches.map(b => {
        const med = medMap.get(b.medicineId?.toString());
        const daysToExp = b.expDate
          ? Math.floor((new Date(b.expDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
          : null;
        let status = 'NORMAL';
        if (b.status === 'QUARANTINED') status = 'QUARANTINED';
        else if (b.expDate && new Date(b.expDate) < now) status = 'EXPIRED';
        else if (daysToExp !== null && daysToExp <= 90) status = 'NEAR_EXPIRY';
        return {
          ...b,
          medicineName: med?.name || b.medicineId,
          unit: med?.unit || 'Hộp',
          status,
          daysToExpiry: daysToExp,
        };
      });
    } catch (error) {
      this.logger.error('[getReserveBatches] Error:', error);
      throw new RpcException(error.message || 'Lỗi lấy danh sách Khu Dự Trữ');
    }
  }

  /**
   * Lấy chi tiết thùng: lô MAIN + lô RESERVE của cùng thuốc đó
   * Kafka topic: inventory.medicine.bin.detail
   */
  async getBinDetail(payload: { zone: string; rack: string; shelf: number; bin: number }) {
    try {
      const { zone, rack, shelf, bin } = payload;
      this.logger.log(`[getBinDetail] ${zone}/${rack}/tang${shelf}/thung${bin}`);

      // Lấy thông tin vị trí cố định của thùng này (nếu có)
      const locationInfo = await this.locationModel.findOne({ zone, rack, shelf, bin }).lean().exec();

      // Phân biệt Khu Kệ Chính (MAIN) hay Khu Dự Trữ (RESERVE)
      const isReserveZone = zone === 'RESERVE';
      const targetSlotType = isReserveZone ? 'RESERVE' : 'MAIN';

      // Lấy các lô hàng thực tế trong thùng này tại Kho Tổng (CENTRAL_WH)
      const mainBatches = await this.batchModel.find({
        branchId: 'CENTRAL_WH',
        'location.zone': zone,
        'location.rack': rack,
        'location.shelf': Number(shelf),
        'location.bin': Number(bin),
        'location.slotType': targetSlotType,
        stock: { $gt: 0 },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      }).sort({ expDate: 1 }).limit(500).lean().exec();

      // Tìm thông tin thuốc: ưu tiên từ locationInfo, nếu không có (Khu Dự Trữ) thì lấy từ lô đầu tiên
      const primaryMedId = locationInfo?.medicineId || mainBatches[0]?.medicineId || null;
      let medicineInfo = null;
      if (primaryMedId) {
        medicineInfo = await this.medicineModel.findById(primaryMedId, { name: 1, unit: 1, barcode: 1 }).lean().exec();
      }

      // Lấy lô RESERVE của thuốc trong thùng chính (chỉ áp dụng khi xem kệ chính)
      let reserveBatches = [];
      if (!isReserveZone && primaryMedId) {
        reserveBatches = await this.batchModel.find({
          branchId: 'CENTRAL_WH',
          medicineId: primaryMedId,
          'location.slotType': 'RESERVE',
          stock: { $gt: 0 },
          status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
        }).sort({ expDate: 1 }).limit(500).lean().exec();
      }

      // Nếu trong Khu Dự Trữ có nhiều loại thuốc khác nhau trong cùng 1 thùng, lấy thêm tên thuốc
      const allMedIds = [...new Set(mainBatches.map(b => b.medicineId?.toString()).filter(Boolean))];
      const extraMeds = allMedIds.length > 0
        ? await this.medicineModel.find({ _id: { $in: allMedIds } }, { name: 1, unit: 1 }).limit(500).lean().exec()
        : [];
      const extraMedMap = new Map(extraMeds.map(m => [m._id.toString(), m]));

      const now = new Date();
      const enrichBatch = (b: any) => {
        const daysToExp = b.expDate
          ? Math.floor((new Date(b.expDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
          : null;
        let status = 'NORMAL';
        if (b.status === 'QUARANTINED') {
          status = 'QUARANTINED';
        } else if (b.expDate && new Date(b.expDate) < now) {
          status = 'EXPIRED';
        } else if (daysToExp !== null && daysToExp <= 90) {
          status = 'NEAR_EXPIRY';
        }

        const medObj = extraMedMap.get(b.medicineId?.toString()) || medicineInfo;
        const reservedQty = Math.max(0, Number((b as any).reservedQty || 0));
        const availableQty = Math.max(0, Number(b.stock || 0) - reservedQty);
        return {
          ...b,
          reservedQty,
          availableQty,
          status,
          daysToExpiry: daysToExp,
          overdueDays: (daysToExp !== null && daysToExp < 0) ? Math.abs(daysToExp) : null,
          medicineName: medObj?.name || (isReserveZone ? 'Thuốc dự trữ' : 'Dược phẩm'),
          unit: medObj?.unit || 'Hộp',
        };
      };

      const enrichedMainBatches = mainBatches.map(enrichBatch);
      const enrichedReserveBatches = reserveBatches.map(enrichBatch);
      const totalMainStock = enrichedMainBatches.reduce((s, b) => s + b.stock, 0);

      // Nếu là Khu Dự Trữ và chưa có locationInfo, tự tạo vị trí hiển thị chuẩn
      const effectiveLocation = locationInfo || {
        zone,
        rack,
        shelf: Number(shelf),
        bin: Number(bin),
        medicineId: primaryMedId,
        medicineName: medicineInfo?.name || (enrichedMainBatches[0]?.medicineName) || 'Khu Dự Trữ FEFO',
        unit: medicineInfo?.unit || enrichedMainBatches[0]?.unit || 'Hộp',
        maxCapacity: 200,
      };

      return {
        location: effectiveLocation,
        medicine: medicineInfo,
        mainBatches: enrichedMainBatches,
        reserveBatches: enrichedReserveBatches,
        totalMainStock,
        totalReserveStock: enrichedReserveBatches.reduce((s, b) => s + b.stock, 0),
        hasAlert: enrichedReserveBatches.length > 0 || enrichedMainBatches.some(b => b.status === 'EXPIRED'),
      };
    } catch (error) {
      this.logger.error('[getBinDetail] Error:', error);
      throw new RpcException(error.message || 'Lỗi lấy chi tiết thùng');
    }
  }

  /**
   * Gán thuốc vào vị trí thùng cố định (upsert MedicineLocation)
   * Kafka topic: inventory.medicine.location.assign (emit)
   */
  async assignMedicineLocation(payload: {
    medicineId: string;
    zone: string;
    rack: string;
    shelf: number;
    bin: number;
    maxCapacity?: number;
  }) {
    try {
      const { medicineId, zone, rack, shelf, bin, maxCapacity } = payload;
      this.logger.log(`[assignMedicineLocation] med=${medicineId} → ${zone}/${rack}/tang${shelf}/thung${bin}`);

      if (zone === 'RESERVE') {
        throw new RpcException({
          statusCode: 400,
          message: 'Không thể gán vị trí cố định vào Khu Dự Trữ (RESERVE). Khu Dự Trữ dùng để lưu trữ linh hoạt nhiều loại thuốc.',
        });
      }

      // Kiểm tra thuốc tồn tại
      const medicine = await this.medicineModel.findById(medicineId, { name: 1, unit: 1 }).lean().exec();
      if (!medicine) throw new RpcException({ statusCode: 404, message: `Không tìm thấy thuốc với ID ${medicineId}` });

      // Kiểm tra thùng đích có đang chứa lô hàng của thuốc khác hay không
      const conflictBatch = await this.batchModel.findOne({
        branchId: 'CENTRAL_WH',
        medicineId: { $ne: medicineId },
        'location.zone': zone,
        'location.rack': rack,
        'location.shelf': Number(shelf),
        'location.bin': Number(bin),
        'location.slotType': { $ne: 'RESERVE' },
        stock: { $gt: 0 },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      }).lean().exec();

      if (conflictBatch) {
        throw new RpcException({
          statusCode: 409,
          message: 'Thùng đích đang chứa tồn kho của thuốc khác. Vui lòng dọn thùng hoặc chọn thùng trống khác.',
        });
      }

      const existingStockBatches = await this.batchModel.find({
        branchId: 'CENTRAL_WH',
        medicineId,
        'location.zone': zone,
        'location.rack': rack,
        'location.shelf': Number(shelf),
        'location.bin': Number(bin),
        'location.slotType': { $ne: 'RESERVE' },
        stock: { $gt: 0 },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      }).select('stock').limit(500).lean().exec();
      const totalAtBin = existingStockBatches.reduce((sum, b: any) => sum + Number(b.stock || 0), 0);

      // Chiếm/kiểm tra khóa duy nhất trên MedicineLocation (chặn tách 1 thuốc ra 2 ô MAIN khi ô cũ vẫn còn hàng)
      const updated = await claimMainLocationSlot(this.batchModel, this.locationModel, {
        medicineId,
        medicineName: medicine.name,
        unit: medicine.unit || 'Hộp',
        location: {
          zone,
          rack,
          shelf: Number(shelf),
          bin: Number(bin),
          slotType: 'MAIN',
        },
        binStatus: totalAtBin > 0 ? 'OCCUPIED' : 'EMPTY',
        maxCapacity,
      });

      this.logger.log(`[assignMedicineLocation] Đã gán thuốc ${medicine.name} vào ${zone}/${rack}/T${shelf}/B${bin}`);
      return { success: true, location: updated };
    } catch (error) {
      this.logger.error('[assignMedicineLocation] Error:', error);
      if (error instanceof RpcException) throw error;
      // Lỗi duplicate key = vị trí đó đã có thuốc khác
      if (error.code === 11000) {
        throw new RpcException({
          statusCode: 409,
          message: 'Vị trí thùng này đã được gán cho thuốc khác. Vui lòng chọn thùng trống khác.',
        });
      }
      throw new RpcException(error.message || 'Lỗi gán vị trí thùng');
    }
  }

  /**
   * Khóa lô thuốc (QUARANTINED) — không cho xuất bán
   * Kafka topic: inventory.medicine.batch.quarantine (emit)
   */
  async quarantineBatch(payload: { batchId: string; reason?: string }) {
    try {
      const { batchId, reason } = payload;
      this.logger.log(`[quarantineBatch] Khóa lô batchId=${batchId}, reason=${reason}`);

      const batch = await this.batchModel.db.transaction(async session => {
        const centralFilter = this.inventoryCheckBranchFilter();
        const central = await this.batchModel.findOneAndUpdate(
          { _id: batchId, ...centralFilter },
          { $set: { status: 'QUARANTINED' } },
          { new: true, session },
        ).exec();
        if (central) {
          await this.syncStockAfterCheck(central.medicineId, 'CENTRAL_WH', session);
          if (this.locationModel && central.location) {
            await syncBinLocationsStatus(this.batchModel, this.locationModel, [central.location], session);
          }
          return central;
        }
        const legacy = await this.batchModel.findById(batchId).session(session).exec();
        const branchBatch = await this.branchInvModel.findOneAndUpdate(
          legacy ? { branchId: legacy.branchId, medicineId: legacy.medicineId, batchNo: legacy.batchNo }
            : { _id: batchId },
          { $set: { status: 'QUARANTINED' } },
          { new: true, session },
        ).exec();
        if (!branchBatch && !legacy) return null;
        const affected = branchBatch ?? legacy;
        await this.batchModel.updateMany({
          branchId: affected.branchId, medicineId: affected.medicineId, batchNo: affected.batchNo,
        }, { $set: { status: 'QUARANTINED' } }, { session }).exec();
        if (branchBatch) await this.syncStockAfterCheck(branchBatch.medicineId, branchBatch.branchId, session);
        return affected;
      });

      if (!batch) throw new RpcException(`Không tìm thấy lô ${batchId}`);

      this.logger.log(`[quarantineBatch] Đã khóa lô ${batch.batchNo} thành công`);
      return { success: true, batch };
    } catch (error) {
      this.logger.error('[quarantineBatch] Error:', error);
      throw new RpcException(error.message || 'Lỗi khóa lô thuốc');
    }
  }

  /**
   * Chuyển ô / Dồn kho thuốc giữa các thùng trong kho
   * Kafka topic: inventory.medicine.event.relocate_bin (emit)
   */
  async relocateBin(payload: {
    fromLocation: { zone: string; rack: string; shelf: number; bin: number };
    toLocation: { zone: string; rack: string; shelf: number; bin: number };
    batchId?: string;
    reason?: string;
  }) {
    try {
      const { fromLocation, toLocation, batchId, reason } = payload;
      const fromShelf = Number(fromLocation.shelf || 1);
      const fromBin = Number(fromLocation.bin || 1);
      const toShelf = Number(toLocation.shelf || 1);
      const toBin = Number(toLocation.bin || 1);

      this.logger.log(`[relocateBin] Chuyển ô từ ${fromLocation.zone}/${fromLocation.rack}/T${fromShelf}/B${fromBin} sang ${toLocation.zone}/${toLocation.rack}/T${toShelf}/B${toBin}`);

      // 1. Tìm các lô nguồn tại Kho Tổng (CENTRAL_WH)
      const query: any = {
        branchId: 'CENTRAL_WH',
        'location.zone': fromLocation.zone,
        'location.rack': fromLocation.rack,
        'location.shelf': fromShelf,
        'location.bin': fromBin,
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
        stock: { $gt: 0 },
      };
      if (batchId) {
        query._id = batchId;
      }

      const sourceBatches = await this.batchModel.find(query).limit(500).lean().exec();
      if (!sourceBatches || sourceBatches.length === 0) {
        this.logger.warn(`[relocateBin] Không tìm thấy lô thuốc nào hợp lệ tại vị trí nguồn`);
        return { success: false, message: 'Không tìm thấy lô thuốc tại vị trí nguồn' };
      }

      // Chặn dời ô nếu có lô đang được giữ chỗ trong giỏ xuất kho (reservedQty > 0) để tránh lệch QR khay trên Picking List
      const reservedBatches = sourceBatches.filter((b: any) => Math.max(0, Number(b?.reservedQty || 0)) > 0);
      if (reservedBatches.length > 0) {
        const batchList = reservedBatches.map((b: any) => `${b.batchNo} (giữ ${b.reservedQty})`).join(', ');
        throw new RpcException({
          statusCode: 409,
          message: `Không thể dời ô khi các lô sau đang được giữ chỗ trên phiếu xuất kho: ${batchList}. Vui lòng hoàn tất xuất kho hoặc trả hàng về khay trước.`,
        });
      }

      const distinctMedIds = new Set(sourceBatches.map(b => b.medicineId?.toString()).filter(Boolean));
      const isSourceReserve = fromLocation.zone === 'RESERVE';
      const isTargetReserve = toLocation.zone === 'RESERVE' || (toLocation as any).slotType === 'RESERVE';

      if (!isTargetReserve && distinctMedIds.size > 1) {
        throw new RpcException({
          statusCode: 400,
          message: 'Thùng nguồn đang chứa nhiều loại thuốc (Khu Dự Trữ). Vui lòng chọn chuyển từng lô cụ thể khi đưa lên kệ chính!',
        });
      }

      const sourceMedId = sourceBatches[0].medicineId?.toString();
      const plannedSourceOwner =
        sourceMedId && this.locationModel
          ? await this.locationModel.findOne({ medicineId: sourceMedId }).lean().exec()
          : null;

      // 2. Kiểm tra thùng đích (kể cả quy hoạch MedicineLocation đang EMPTY & tránh 1 thuốc chiếm 2 ô MAIN)
      if (!isTargetReserve) {
        const targetBatches = await this.batchModel.find({
          branchId: 'CENTRAL_WH',
          'location.zone': toLocation.zone,
          'location.rack': toLocation.rack,
          'location.shelf': toShelf,
          'location.bin': toBin,
          'location.slotType': { $ne: 'RESERVE' },
          status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
          stock: { $gt: 0 },
        }).select('medicineId').limit(100).lean().exec();

        if (targetBatches.length > 0) {
          const targetMedId = targetBatches[0].medicineId?.toString();
          if (targetMedId && targetMedId !== sourceMedId) {
            this.logger.error(`[relocateBin] Thùng đích đã chứa thuốc khác (${targetMedId} != ${sourceMedId}). Huỷ thao tác để tuân thủ 1 thùng 1 loại thuốc.`);
            throw new RpcException({
              statusCode: 409,
              message: 'Thùng đích đang chứa thuốc khác. Chuẩn GSP quy định mỗi thùng trên kệ chính chỉ chứa 1 loại thuốc!',
            });
          }
        }

        if (this.locationModel) {
          const plannedTargetOwner = await this.locationModel.findOne({
            zone: toLocation.zone,
            rack: toLocation.rack,
            shelf: toShelf,
            bin: toBin,
          }).lean().exec();

          if (plannedTargetOwner && String(plannedTargetOwner.medicineId) !== sourceMedId) {
            throw new RpcException({
              statusCode: 409,
              message: `Thùng đích đã được quy hoạch cố định cho thuốc "${plannedTargetOwner.medicineName}". Vui lòng chọn thùng trống chưa quy hoạch!`,
            });
          }

          // Nếu chuyển từ RESERVE lên Kệ chính sang ô khác với ô MAIN đang còn hàng của chính thuốc đó -> chặn tránh tách 1 thuốc ra 2 ô MAIN
          if (
            isSourceReserve &&
            plannedSourceOwner &&
            (plannedSourceOwner.zone !== toLocation.zone ||
              plannedSourceOwner.rack !== toLocation.rack ||
              Number(plannedSourceOwner.shelf) !== toShelf ||
              Number(plannedSourceOwner.bin) !== toBin)
          ) {
            const activeAtCurrentMain = await this.batchModel.countDocuments({
              branchId: 'CENTRAL_WH',
              medicineId: sourceMedId,
              'location.zone': plannedSourceOwner.zone,
              'location.rack': plannedSourceOwner.rack,
              'location.shelf': Number(plannedSourceOwner.shelf),
              'location.bin': Number(plannedSourceOwner.bin),
              'location.slotType': { $ne: 'RESERVE' },
              stock: { $gt: 0 },
              status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
            }).exec();

            if (activeAtCurrentMain > 0) {
              throw new RpcException({
                statusCode: 409,
                message: `Thuốc này đang có tồn kho tại ô Kệ chính ${plannedSourceOwner.zone}-${plannedSourceOwner.rack}-T${plannedSourceOwner.shelf}-B${plannedSourceOwner.bin}. Không thể tạo thêm ô Kệ chính thứ hai!`,
              });
            }
          }
        }
      }

      // 3. Thực thi chuyển vị trí các lô + đồng bộ MedicineLocation trong Transaction (hỗ trợ fallback standalone)
      const targetBatchIds = sourceBatches.map(b => b._id);
      const executeRelocate = async (session?: ClientSession) => {
        if (sourceMedId && this.locationModel) {
          const remainQuery = this.batchModel.countDocuments({
            _id: { $nin: targetBatchIds },
            branchId: 'CENTRAL_WH',
            medicineId: sourceMedId,
            'location.zone': fromLocation.zone,
            'location.rack': fromLocation.rack,
            'location.shelf': fromShelf,
            'location.bin': fromBin,
            stock: { $gt: 0 },
            status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
          });
          if (session) remainQuery.session(session);
          const remainingAtSource = await remainQuery.exec();

          const isMovingToSameBin =
            fromLocation.zone === toLocation.zone &&
            fromLocation.rack === toLocation.rack &&
            fromShelf === toShelf &&
            fromBin === toBin;

          // Nếu chuyển từ MAIN sang một ô MAIN khác mà ô MAIN nguồn vẫn còn lô tồn -> chặn tách 2 ô MAIN
          if (!isSourceReserve && !isTargetReserve && !isMovingToSameBin && remainingAtSource > 0) {
            throw new RpcException({
              statusCode: 409,
              message: 'Ô Kệ chính nguồn vẫn còn lô hàng khác. Theo chuẩn GSP, vui lòng dời toàn bộ lô ở ô nguồn khi chuyển sang ô Kệ chính mới!',
            });
          }

          // Chiếm khóa MedicineLocation TRƯỚC khi ghi batchModel để tránh race condition trên standalone MongoDB
          const shouldReassignMainLocation =
            !isTargetReserve && (isSourceReserve || remainingAtSource === 0);

          if (shouldReassignMainLocation) {
            const medQ = this.medicineModel.findById(sourceMedId, { name: 1, unit: 1 });
            if (session) medQ.session(session);
            const medDoc = await medQ.lean().exec();
            await claimMainLocationSlot(
              this.batchModel,
              this.locationModel,
              {
                medicineId: sourceMedId,
                medicineName: medDoc?.name || 'Dược phẩm',
                unit: medDoc?.unit || 'Hộp',
                location: {
                  zone: toLocation.zone,
                  rack: toLocation.rack,
                  shelf: toShelf,
                  bin: toBin,
                  slotType: 'MAIN',
                },
                binStatus: 'OCCUPIED',
                excludeBatchIds: targetBatchIds,
              },
              session,
            );
          }
        }

        const updateQuery = this.batchModel.updateMany(
          { _id: { $in: targetBatchIds } },
          {
            $set: {
              'location.zone': toLocation.zone,
              'location.rack': toLocation.rack,
              'location.shelf': toShelf,
              'location.bin': toBin,
              'location.slotType': isTargetReserve ? 'RESERVE' : 'MAIN',
            }
          }
        );
        if (session) updateQuery.session(session);
        await updateQuery.exec();

        if (sourceMedId && this.locationModel) {
          await syncBinLocationsStatus(
            this.batchModel,
            this.locationModel,
            [
              { zone: fromLocation.zone, rack: fromLocation.rack, shelf: fromShelf, bin: fromBin },
              ...(isTargetReserve ? [] : [{ zone: toLocation.zone, rack: toLocation.rack, shelf: toShelf, bin: toBin }]),
            ],
            session,
          );
        }
      };

      try {
        await this.batchModel.db.transaction(async session => {
          await executeRelocate(session);
        });
      } catch (txErr: any) {
        const msg = txErr?.message || '';
        if (msg.includes('replica set') || msg.includes('Transactions are not supported') || msg.includes('Transaction numbers are only allowed')) {
          await executeRelocate();
        } else {
          throw txErr;
        }
      }

      this.logger.log(`[relocateBin] Chuyển thành công ${targetBatchIds.length} lô thuốc sang ô mới (${reason || 'Dồn kho'})`);
      return { success: true, count: targetBatchIds.length };
    } catch (error) {
      this.logger.error('[relocateBin] Error:', error);
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi chuyển ô / dồn kho');
    }
  }

  /**
   * Truy vấn danh mục thuốc cuộn vô tận cho Mobile (Infinite Scroll / Keyset Pagination)
   * Xử lý bài toán 2000+ sản phẩm mượt mà, phân trang nhẹ nhàng (~20KB/page), không nghẽn RAM
   */
  async getMedicinesInfiniteScroll(query?: {
    cursor?: string;
    page?: number;
    limit?: number;
    search?: string;
    category?: string;
    branchId?: string;
    since?: string;
    otcOnly?: boolean | string;
  }) {
    try {
      const page = Math.max(Number(query?.page) || 1, 1);
      const limit = Math.min(Math.max(Number(query?.limit) || 20, 1), 100);
      const cursor = query?.cursor;
      const search = query?.search?.trim();
      const category = query?.category?.trim();
      const branchId = query?.branchId?.trim();
      const since = query?.since;
      const otcOnly = Boolean(query?.otcOnly === true || query?.otcOnly === 'true');

      const filter: any = {};

      // 1. Phân trang theo con trỏ Cursor (Keyset Pagination O(1))
      if (cursor && Types.ObjectId.isValid(cursor)) {
        filter._id = { $lt: new Types.ObjectId(cursor) };
      }

      // 2. Lọc theo mốc thời gian cập nhật (hỗ trợ Delta Sync)
      if (since) {
        const sinceDate = new Date(since);
        if (!isNaN(sinceDate.getTime())) {
          filter.updatedAt = { $gt: sinceDate };
        }
      }

      // 3. Lọc theo danh mục
      if (category && category !== 'ALL') {
        filter.category = category;
      }

      // 4. Lọc chỉ lấy thuốc không kê đơn OTC cho khách hàng (Tuân thủ GPP & Thông tư 07/2017/TT-BYT)
      if (otcOnly) {
        filter.$and = filter.$and || [];
        filter.$and.push({
          $or: [
            { prescription_status: 0 },
            { is_medicine: false },
            { drug_classification: { $nin: ['PRESCRIPTION_DRUG', 'RX', 'SPECIAL_CONTROL'] } },
          ],
        });
      }

      // 5. Lọc tìm kiếm từ khóa an toàn (Escape Regex chống ReDoS & NoSQL Injection)
      if (search) {
        const safeSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
          { name: { $regex: safeSearch, $options: 'i' } },
          { active_ingredient: { $regex: safeSearch, $options: 'i' } },
          { sku: { $regex: safeSearch, $options: 'i' } },
          { barcode: { $regex: safeSearch, $options: 'i' } },
        ];
      }

      // Truy vấn MongoDB với Strict Projection loại bỏ trường nặng nề (giữ lại image & images cho hiển thị UI)
      let queryBuilder = this.medicineModel
        .find(filter)
        .select('_id name barcode sku price stock category image images units drug_classification prescription_status is_medicine updatedAt')
        .sort({ _id: -1 })
        .limit(limit);

      if (!cursor && page > 1) {
        queryBuilder = queryBuilder.skip((page - 1) * limit);
      }

      // Tạo bộ lọc đếm chính xác (bỏ điều kiện con trỏ _id để đếm toàn bộ số lượng khớp truy vấn)
      const countFilter = { ...filter };
      delete countFilter._id;

      const [medicines, total] = await Promise.all([
        queryBuilder.lean().exec(),
        this.medicineModel.countDocuments(countFilter).exec(),
      ]);

      // Tính toán tồn kho thực tế theo chi nhánh
      let branchStockMap = new Map<string, number>();
      if (branchId && branchId !== 'all' && medicines.length > 0) {
        const medIds = medicines.map(m => m._id.toString());
        const batchFilter: any = {
          medicineId: { $in: medIds },
          status: 'ACTIVE',
        };
        if (branchId === 'CENTRAL_WH') {
          batchFilter.branchId = { $in: ['CENTRAL_WH', null, ''] };
        } else {
          batchFilter.branchId = branchId;
        }

        const batches = await this.batchModel
          .find(batchFilter)
          .select('medicineId stock')
          .lean()
          .exec();

        for (const b of batches) {
          const current = branchStockMap.get(b.medicineId) || 0;
          branchStockMap.set(b.medicineId, current + (b.stock || 0));
        }
      }

      const items = medicines.map((med: any) => {
        const id = med._id.toString();
        const effectiveStock = branchId && branchId !== 'all'
          ? (branchStockMap.get(id) ?? med.stock ?? 0)
          : (med.stock ?? 0);

        // Chuẩn hóa quy cách bao bì gọn nhẹ (Hộp / Vỉ / Viên) kèm mã vạch con
        const compactUnits = (med.units || []).map((u: any) => ({
          unitName: u.unitName,
          exchangeValue: u.exchangeValue || 1,
          price: u.price || 0,
          isBaseUnit: Boolean(u.isBaseUnit),
          barcode: u.barcode || '',
        }));

        const rawImages = Array.isArray(med.images) && med.images.length > 0
          ? med.images
          : (med.image ? [med.image] : []);

        return {
          id,
          _id: id,
          name: med.name,
          barcode: med.barcode || '',
          sku: med.sku || '',
          price: med.price || 0,
          stock: effectiveStock,
          category: med.category || '',
          image: med.image || (rawImages[0] || ''),
          images: rawImages,
          drugClassification: med.drug_classification || 'COMMON_SUPPLEMENT',
          prescriptionStatus: med.prescription_status ?? 0,
          isMedicine: med.is_medicine ?? true,
          units: compactUnits,
          updatedAt: med.updatedAt ? new Date(med.updatedAt).toISOString() : new Date().toISOString(),
        };
      });

      const nextCursor = items.length === limit ? items[items.length - 1].id : null;
      const hasMore = items.length === limit;

      return {
        data: items,
        items, // Giữ tương thích ngược
        nextCursor,
        hasMore,
        page,
        limit,
        total,
        serverTime: new Date().toISOString(),
      };
    } catch (error: any) {
      this.logger.error(`[getMedicinesInfiniteScroll] Lỗi truy vấn cuộn vô tận: ${error.message}`, error.stack);
      throw new RpcException(error.message || 'Lỗi hệ thống khi tải danh sách thuốc cuộn vô tận');
    }
  }

  /**
   * Lấy thống kê tồn kho thực tế, số lô sắp hết hạn và danh sách cảnh báo (alerts)
   * cho danh sách chi nhánh (Batch RPC).
   * Giới hạn tối đa 20 alerts/chi nhánh (10 sắp hết hạn + 10 sắp hết hàng) để gói tin Kafka < 1MB.
   */
  async getBatchStatsForBranches(
    branchCodes: string[]
  ): Promise<Record<string, { totalStock: number; expiringCount: number; lowStockCount: number; alerts: any[] }>> {
    const result: Record<string, { totalStock: number; expiringCount: number; lowStockCount: number; alerts: any[] }> = {};
    if (!branchCodes || branchCodes.length === 0) return result;

    for (const code of branchCodes) {
      result[code] = { totalStock: 0, expiringCount: 0, lowStockCount: 0, alerts: [] };
    }

    try {
      const thirtyDaysLater = new Date();
      thirtyDaysLater.setDate(thirtyDaysLater.getDate() + 30);

      // 1. Thống kê tổng tồn kho và số lô sắp/đã hết hạn trong 30 ngày
      const stockAgg = await this.batchModel.aggregate([
        {
          $match: {
            branchId: { $in: branchCodes },
            status: 'ACTIVE',
            stock: { $gt: 0 },
          },
        },
        {
          $group: {
            _id: '$branchId',
            totalStock: { $sum: '$stock' },
            expiringCount: {
              $sum: {
                $cond: [{ $lte: ['$expDate', thirtyDaysLater] }, 1, 0],
              },
            },
          },
        },
      ]).exec();

      for (const item of stockAgg) {
        if (result[item._id]) {
          result[item._id].totalStock = item.totalStock || 0;
          result[item._id].expiringCount = item.expiringCount || 0;
        }
      }

      // 2. Gom tồn kho theo từng thuốc ở mỗi chi nhánh để phát hiện thuốc dưới ngưỡng safetyStock
      const medStockAgg = await this.batchModel.aggregate([
        {
          $match: {
            branchId: { $in: branchCodes },
            status: 'ACTIVE',
            stock: { $gt: 0 },
          },
        },
        {
          $group: {
            _id: { branchId: '$branchId', medicineId: '$medicineId' },
            currentStock: { $sum: '$stock' },
          },
        },
      ]).exec();

      // 3. Lấy danh sách các lô sắp/đã hết hạn (giới hạn 100 bản ghi để tránh tràn tải)
      const expiringBatches = await this.batchModel
        .find({
          branchId: { $in: branchCodes },
          status: 'ACTIVE',
          stock: { $gt: 0 },
          expDate: { $lte: thirtyDaysLater },
        })
        .sort({ expDate: 1 })
        .limit(100)
        .lean()
        .exec();

      // 4. Nạp thông tin tên thuốc và safetyStock một lần duy nhất
      const medIdSet = new Set<string>();
      for (const item of medStockAgg) {
        if (item?._id?.medicineId) medIdSet.add(String(item._id.medicineId));
      }
      for (const b of expiringBatches) {
        if (b?.medicineId) medIdSet.add(String(b.medicineId));
      }

      const medMap = new Map<string, { name: string; safetyStock: number }>();
      if (medIdSet.size > 0) {
        const validIds = Array.from(medIdSet).filter((id) => Types.ObjectId.isValid(id));
        if (validIds.length > 0) {
          const meds = await this.medicineModel
            .find({ _id: { $in: validIds } })
            .select('name safetyStock')
            .lean()
            .exec();
          for (const m of meds) {
            medMap.set(String(m._id), {
              name: m.name || 'Sản phẩm chưa rõ tên',
              safetyStock: typeof m.safetyStock === 'number' && m.safetyStock > 0 ? m.safetyStock : 50,
            });
          }
        }
      }

      const nowLabel = new Date().toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
      let alertSeq = 1;

      // 5. Tạo cảnh báo sắp hết hàng (low_stock) cho từng chi nhánh (tối đa 10 mục/chi nhánh)
      for (const item of medStockAgg) {
        const bCode = item?._id?.branchId;
        const mId = String(item?._id?.medicineId || '');
        if (!bCode || !result[bCode]) continue;

        const medInfo = medMap.get(mId);
        const minStock = medInfo?.safetyStock ?? 50;
        const currentStock = Number(item.currentStock) || 0;

        if (currentStock < minStock) {
          result[bCode].lowStockCount += 1;
          const lowAlertsCount = result[bCode].alerts.filter((a) => a.type === 'low_stock').length;
          if (lowAlertsCount < 10) {
            result[bCode].alerts.push({
              id: alertSeq++,
              type: 'low_stock',
              item: medInfo?.name || `Thuốc #${mId.slice(-6)}`,
              current: currentStock,
              min: minStock,
              time: nowLabel,
            });
          }
        }
      }

      // 6. Tạo cảnh báo sắp/đã hết hạn (expiring) cho từng chi nhánh (tối đa 10 mục/chi nhánh)
      for (const batch of expiringBatches) {
        const bCode = batch.branchId;
        if (!bCode || !result[bCode]) continue;

        const expAlertsCount = result[bCode].alerts.filter((a) => a.type === 'expiring').length;
        if (expAlertsCount >= 10) continue;

        const medInfo = medMap.get(String(batch.medicineId));
        const medName = medInfo?.name || `Thuốc #${String(batch.medicineId).slice(-6)}`;
        const expDateStr = batch.expDate
          ? new Date(batch.expDate).toLocaleDateString('vi-VN')
          : 'Không rõ';

        result[bCode].alerts.push({
          id: alertSeq++,
          type: 'expiring',
          item: `${medName} (Lô ${batch.batchNo})`,
          expiryDate: expDateStr,
          time: nowLabel,
        });
      }

      return result;
    } catch (err: any) {
      this.logger.error(`[Inventory MS] Lỗi lấy batch thống kê lô thuốc chi nhánh: ${err.message}`);
      return result;
    }
  }

  /**
   * Lấy thống kê tồn kho thực tế và số lô sắp hết hạn theo chi nhánh
   * Phục vụ cho user-service thông qua Kafka RPC mà không cần kết nối chéo Database
   */
  async getBatchStatsByBranch(branchCode: string): Promise<{ totalStock: number; expiringCount: number }> {
    try {
      if (!branchCode) return { totalStock: 0, expiringCount: 0 };

      // 1. Tính tổng số tồn kho thực tế từ MedicineBatch
      const stockAggregate = await this.batchModel.aggregate([
        { $match: { branchId: branchCode, status: 'ACTIVE', stock: { $gt: 0 } } },
        { $group: { _id: null, total: { $sum: '$stock' } } },
      ]).exec();

      const totalStock = stockAggregate.length > 0 ? stockAggregate[0].total : 0;

      // 2. Đếm số lô thuốc hết hạn hoặc sắp hết hạn (< 30 ngày)
      const now = new Date();
      const thirtyDaysLater = new Date();
      thirtyDaysLater.setDate(now.getDate() + 30);

      const expiringCount = await this.batchModel.countDocuments({
        branchId: branchCode,
        status: 'ACTIVE',
        stock: { $gt: 0 },
        expDate: { $lte: thirtyDaysLater },
      }).exec();

      return { totalStock, expiringCount };
    } catch (err: any) {
      this.logger.error(`[Inventory MS] Lỗi lấy thống kê lô thuốc chi nhánh ${branchCode}: ${err.message}`);
      return { totalStock: 0, expiringCount: 0 };
    }
  }
}

