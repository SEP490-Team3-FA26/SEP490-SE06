import { Injectable, Inject, Logger } from "@nestjs/common";
import { ClientKafka, RpcException } from "@nestjs/microservices";
import { InjectModel } from "@nestjs/mongoose";
import { Model, ClientSession, isValidObjectId, Types } from "mongoose";
import { PurchaseRequisition } from "./schemas/purchase-requisition.schema";
import { PurchaseOrder } from "./schemas/purchase-order.schema";
import { GoodsReceiptNote } from "./schemas/goods-receipt-note.schema";
import { InventoryTransaction } from "./schemas/inventory-transaction.schema";
import { StockTransfer } from "./schemas/stock-transfer.schema";
import { Medicine } from "../medicine/schemas/medicine.schema";
import { MedicineBatch } from "../medicine/schemas/medicine-batch.schema";
import { BranchInventory } from "../medicine/schemas/branch-inventory.schema";
import { BranchStockBalance } from "../medicine/schemas/branch-stock-balance.schema";
import { MedicineLocation } from "../medicine/schemas/medicine-location.schema";
import {
  claimMainLocationSlot,
  ensureNoActiveStockAtOtherMainBin,
  pickLeastLoadedReserveSlot,
  syncBinLocationsStatus,
} from "../medicine/warehouse-location.helper";
import { firstValueFrom } from "rxjs";
import {
  subscribeToKafkaTopics,
  sendKafkaMessage,
} from "../../../api-gateway/src/utils/kafka/kafka.helper";
import { InspectionRecord } from "./schemas/inspection-record.schema";
import { RequestForQuotation } from "./schemas/request-for-quotation.schema";
import { resolveRfqItemPricing } from "./rfq-pricing.helper";
import { NationalPharmaService } from "../national-pharma/national-pharma.service";
import * as crypto from "crypto";

@Injectable()
export class PurchaseService {
  private readonly logger = new Logger(PurchaseService.name);

  private logStockTransfer(event: string, payload: Record<string, unknown>) {
    console.log(
      `[STOCK_TRANSFER] ${JSON.stringify({
        source: PurchaseService.name,
        event,
        ...payload,
      })}`,
    );
  }

  private logStockTransferError(
    event: string,
    payload: Record<string, unknown>,
    error: any,
  ) {
    this.logger.error(
      `[STOCK_TRANSFER] ${JSON.stringify({
        source: PurchaseService.name,
        event,
        ...payload,
        error: error?.message || String(error),
      })}`,
      error?.stack,
    );
  }

  /**
   * Chỉ dời các lô cũ sang Khu Dự Trữ (zone=RESERVE, slotType=RESERVE)
   * khi TỔNG số lượng tồn trong thùng (lô cũ + lô mới) VƯỢT QUÁ sức chứa tối đa (maxCapacity).
   * Nếu thùng vẫn còn sức chứa, tất cả các lô cũ và lô mới cùng nằm trên kệ chính (MAIN).
   */
  private async relocateBatchesToReserve(
    medicineId: string,
    location: { zone: string; rack: string; shelf: number; bin: number; slotType?: string },
    session?: ClientSession | null,
    contextTag: string = 'GRN',
    incomingQty: number = 0,
  ): Promise<number> {
    if (location.slotType && location.slotType !== 'MAIN') {
      return 0;
    }

    // ⛔ CRITICAL GUARD: "1 Thùng = 1 Loại Thuốc" (Kiểm tra cả batch đang tồn lẫn quy hoạch MedicineLocation)
    const conflictQuery = this.batchModel.findOne({
      medicineId: { $ne: medicineId },
      branchId: 'CENTRAL_WH',
      'location.zone': location.zone,
      'location.rack': location.rack,
      'location.shelf': Number(location.shelf),
      'location.bin': Number(location.bin),
      'location.slotType': { $ne: 'RESERVE' },
      stock: { $gt: 0 },
      status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
    });
    if (session) conflictQuery.session(session);
    const conflictBatch = await conflictQuery.exec();

    if (conflictBatch) {
      throw new RpcException({
        statusCode: 409,
        message: `[${contextTag}] Vi phạm nguyên tắc "1 Thùng = 1 Loại Thuốc": Thùng ${location.zone}-${location.rack}-T${location.shelf}-B${location.bin} đang chứa thuốc khác (${conflictBatch.medicineId}). Vui lòng chọn thùng trống hoặc đúng loại thuốc.`,
      });
    }

    const coordOwnerQ = this.locationModel.findOne({
      zone: location.zone,
      rack: location.rack,
      shelf: Number(location.shelf),
      bin: Number(location.bin),
    });
    if (session) coordOwnerQ.session(session);
    const locInfo = await coordOwnerQ.lean().exec();

    if (locInfo && String(locInfo.medicineId) !== String(medicineId)) {
      throw new RpcException({
        statusCode: 409,
        message: `[${contextTag}] Ô thùng ${location.zone}-${location.rack}-T${location.shelf}-B${location.bin} đã được quy hoạch cố định cho thuốc "${locInfo.medicineName}". Vui lòng chọn đúng ô của thuốc hoặc ô trống chưa quy hoạch.`,
      });
    }

    const maxCapacity = locInfo?.maxCapacity || 200;

    const query = {
      medicineId,
      branchId: 'CENTRAL_WH',
      'location.zone': location.zone,
      'location.rack': location.rack,
      'location.shelf': Number(location.shelf),
      'location.bin': Number(location.bin),
      'location.slotType': 'MAIN',
      status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
      stock: { $gt: 0 },
    };

    let findQuery = this.batchModel.find(query).sort({ expDate: 1 }).limit(500);
    if (session) {
      findQuery = findQuery.session(session);
    }
    const currentMainBatches = await findQuery.exec();
    const currentStock = currentMainBatches.reduce((acc, b) => acc + (b.stock || 0), 0);
    const projectedTotal = currentStock + incomingQty;

    // NẾU THÙNG CÒN CHỖ (chưa vượt quá maxCapacity): Giữ nguyên toàn bộ các lô cũ ở Kệ Chính (MAIN)
    if (projectedTotal <= maxCapacity) {
      this.logger.log(
        `[${contextTag}] Thùng ${location.zone}-${location.rack}-T${location.shelf}-B${location.bin} còn đủ sức chứa (${projectedTotal}/${maxCapacity}). Giữ nguyên các lô cũ ở kệ chính.`,
      );
      return 0;
    }

    // NẾU BỊ ĐẦY / QUÁ SỨC CHỨA: Chỉ dời các lô thừa sang Khu Dự Trữ
    let overflow = projectedTotal - maxCapacity;
    const batchesToRelocate = [];

    for (const b of currentMainBatches) {
      if (overflow <= 0) break;
      batchesToRelocate.push(b);
      overflow -= (b.stock || 0);
    }

    if (batchesToRelocate.length > 0) {
      // Rải đều vào ô ít tải nhất trong Khu Dự Trữ (RES1..RES4)
      const pickedKeys = new Set<string>();
      for (let i = 0; i < batchesToRelocate.length; i++) {
        const b = batchesToRelocate[i];
        const targetRes = await pickLeastLoadedReserveSlot(this.batchModel, session, pickedKeys);
        pickedKeys.add(`${targetRes.rack}:${targetRes.shelf}:${targetRes.bin}`);

        const updateSingle = this.batchModel.updateOne(
          { _id: b._id },
          {
            $set: {
              'location.zone': 'RESERVE',
              'location.rack': targetRes.rack,
              'location.shelf': targetRes.shelf,
              'location.bin': targetRes.bin,
              'location.slotType': 'RESERVE',
            },
          },
        );
        if (session) updateSingle.session(session);
        await updateSingle.exec();
      }

      this.logger.log(
        `[${contextTag}] Thùng quá sức chứa (${projectedTotal}/${maxCapacity}). Đã dời ${batchesToRelocate.length} lô thừa sang Khu Dự Trữ (${Array.from(pickedKeys).join(', ')})`,
      );
      return batchesToRelocate.length;
    }

    return 0;
  }

  /**
   * Helper dùng chung xác định vị trí xếp hàng khi nhập kho (GRN/Inspection)
   * và cập nhật đồng bộ MedicineLocation (upsert) tránh lỗi fallback A/A1/T1/B1 hay E11000.
   */
  private async resolvePutawayLocationAndSync(
    medicineId: string,
    rawLocation: any,
    session?: ClientSession | null,
  ): Promise<{ zone: string; rack: string; shelf: number; bin: number; slotType: 'MAIN' | 'RESERVE' }> {
    const medQ = this.medicineModel.findById(medicineId, { name: 1, unit: 1, category: 1 });
    if (session) medQ.session(session);
    const medicine = await medQ.lean().exec();

    let resolved: { zone: string; rack: string; shelf: number; bin: number; slotType: 'MAIN' | 'RESERVE' } | null = null;
    if (rawLocation?.zone && rawLocation?.rack) {
      const isRes = rawLocation.zone === 'RESERVE' || rawLocation.slotType === 'RESERVE';
      resolved = {
        zone: isRes ? 'RESERVE' : String(rawLocation.zone),
        rack: String(rawLocation.rack),
        shelf: Number(rawLocation.shelf || 1),
        bin: Number(rawLocation.bin || 1),
        slotType: isRes ? 'RESERVE' : 'MAIN',
      };
      // Chặn trường hợp truyền trực tiếp tọa độ MAIN mới khi thuốc vẫn còn tồn ở ô MAIN cũ
      // hoặc ô MAIN đích đã thuộc về thuốc khác (theo quy hoạch hoặc tồn kho thực tế).
      if (!isRes) {
        await ensureNoActiveStockAtOtherMainBin(
          this.batchModel,
          this.locationModel,
          medicineId,
          resolved,
          session,
        );

        if (this.locationModel && typeof this.locationModel.findOne === 'function') {
          const ownerLocQ: any = this.locationModel.findOne({
            zone: resolved.zone,
            rack: resolved.rack,
            shelf: resolved.shelf,
            bin: resolved.bin,
          });
          if (session && typeof ownerLocQ?.session === 'function') ownerLocQ.session(session);
          const ownerLoc = typeof ownerLocQ?.lean === 'function'
            ? await ownerLocQ.lean().exec()
            : await ownerLocQ.exec();
          if (ownerLoc && String(ownerLoc.medicineId) !== String(medicineId)) {
            throw new RpcException({
              statusCode: 409,
              message: `Ô Kệ chính ${resolved.zone}-${resolved.rack}-T${resolved.shelf}-B${resolved.bin} đã quy hoạch cho "${ownerLoc.medicineName || 'thuốc khác'}". Với thuốc chưa có vị trí riêng, vui lòng xếp vào ô trống trên Kệ Dự Trữ (RESERVE)!`,
            });
          }
        }

        if (this.batchModel && typeof this.batchModel.findOne === 'function') {
          const otherBatchQ: any = this.batchModel.findOne({
            branchId: 'CENTRAL_WH',
            medicineId: { $ne: String(medicineId) },
            'location.zone': resolved.zone,
            'location.rack': resolved.rack,
            'location.shelf': resolved.shelf,
            'location.bin': resolved.bin,
            'location.slotType': { $ne: 'RESERVE' },
            stock: { $gt: 0 },
            status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
          });
          if (session && typeof otherBatchQ?.session === 'function') otherBatchQ.session(session);
          const otherBatch = typeof otherBatchQ?.lean === 'function'
            ? await otherBatchQ.lean().exec()
            : await otherBatchQ.exec();
          if (otherBatch) {
            throw new RpcException({
              statusCode: 409,
              message: `Ô Kệ chính ${resolved.zone}-${resolved.rack}-T${resolved.shelf}-B${resolved.bin} đang chứa tồn kho của thuốc khác. Vui lòng chọn ô trống ở Kệ Dự Trữ (RESERVE)!`,
            });
          }
        }
      }
    } else {
      const plannedQ = this.locationModel.findOne({ medicineId });
      if (session) plannedQ.session(session);
      const plannedLoc = await plannedQ.lean().exec();
      if (plannedLoc) {
        resolved = {
          zone: plannedLoc.zone,
          rack: plannedLoc.rack,
          shelf: Number(plannedLoc.shelf),
          bin: Number(plannedLoc.bin),
          slotType: 'MAIN',
        };
      } else {
        // Thuốc chưa có vị trí quy hoạch riêng trên kệ chính -> xếp thẳng vào ô trống ít tải ở Kệ Dự Trữ (RESERVE)
        const reserveLoc = await pickLeastLoadedReserveSlot(this.batchModel, session);
        resolved = {
          zone: 'RESERVE',
          rack: reserveLoc.rack,
          shelf: Number(reserveLoc.shelf),
          bin: Number(reserveLoc.bin),
          slotType: 'RESERVE',
        };
      }
    }

    return resolved;
  }

  /**
   * Đồng bộ tồn kho nguồn sau khi xuất chuyển kho:
   * - Kho Tổng (CENTRAL_WH): tính tổng các lô ACTIVE còn tồn của CENTRAL_WH lên collection Medicine.
   * - Chi nhánh: trừ đồng thời trên BranchInventory và đồng bộ lại BranchStockBalance.
   */
  private async syncSourceInventoryAfterTransfer(
    fromBranchId: string,
    allocatedItems: Array<{ medicineId: string; batchNo: string; quantity: number }>,
    session?: ClientSession | null,
  ): Promise<void> {
    if (fromBranchId === 'CENTRAL_WH') {
      const medIds = Array.from(new Set(allocatedItems.map((it) => String(it.medicineId))));
      for (const medId of medIds) {
        const q = this.batchModel.find({
          branchId: { $in: ['CENTRAL_WH', null, ''] },
          medicineId: medId,
          status: 'ACTIVE',
          stock: { $gt: 0 },
        });
        if (session) q.session(session);
        const activeBatches = await q.lean().exec();
        const totalStock = Math.max(
          0,
          activeBatches.reduce((sum: number, b: any) => sum + Number(b.stock || 0), 0),
        );
        const updateMed = this.medicineModel.updateOne(
          { _id: medId },
          {
            $set: {
              stock: totalStock,
              status: totalStock > 0 ? 'In Stock' : 'Out of Stock',
            },
          },
        );
        if (session) updateMed.session(session);
        await updateMed.exec();
      }
      return;
    }

    // Chi nhánh nguồn: cập nhật trừ tồn trên BranchInventory và đồng bộ BranchStockBalance
    const touchedMedIds = new Set<string>();
    for (const item of allocatedItems) {
      touchedMedIds.add(String(item.medicineId));
      const invUpdate = this.branchInvModel.updateOne(
        {
          branchId: fromBranchId,
          medicineId: item.medicineId,
          batchNo: item.batchNo,
          stock: { $gte: item.quantity },
        },
        { $inc: { stock: -item.quantity } },
      );
      if (session) invUpdate.session(session);
      await invUpdate.exec();
    }

    for (const medId of touchedMedIds) {
      const balQ = this.branchInvModel.find({
        branchId: fromBranchId,
        medicineId: medId,
        status: 'ACTIVE',
        stock: { $gt: 0 },
      });
      if (session) balQ.session(session);
      const branchBatches = await balQ.lean().exec();
      const totalStock = Math.max(
        0,
        branchBatches.reduce((sum: number, b: any) => sum + Number(b.stock || 0), 0),
      );
      const balUpdate = this.balanceModel.updateOne(
        { branchId: fromBranchId, medicineId: medId },
        {
          $set: {
            totalStock,
            status: totalStock > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK',
            lastSyncedAt: new Date(),
          },
        },
      );
      if (session) balUpdate.session(session);
      await balUpdate.exec();
    }
  }

  private async upsertOccupiedMainLocation(
    medicineId: string,
    location: { zone: string; rack: string; shelf: number; bin: number; slotType: 'MAIN' | 'RESERVE' },
    session?: ClientSession | null,
    contextTag: string = 'GRN',
  ): Promise<void> {
    if (location.slotType !== 'MAIN' || location.zone === 'RESERVE') return;

    const medQ = this.medicineModel.findById(medicineId, { name: 1, unit: 1 });
    if (session) medQ.session(session);
    const medicine = await medQ.lean().exec();

    // Khóa và kiểm tra không còn tồn kho tại ô MAIN khác trước khi cập nhật MedicineLocation (ATK-01/ATK-02)
    await claimMainLocationSlot(
      this.batchModel,
      this.locationModel,
      {
        medicineId,
        medicineName: medicine?.name || 'Dược phẩm',
        unit: medicine?.unit || 'Hộp',
        location,
        binStatus: 'OCCUPIED',
      },
      session,
    );

    this.logger.log(
      `✅ [${contextTag}] Đồng bộ binStatus=OCCUPIED tại ${location.zone}/${location.rack}/T${location.shelf}/B${location.bin}`,
    );
  }

  constructor(
    @Inject("SUPPLIER_SERVICE") private readonly supplierClient: ClientKafka,
    @InjectModel(PurchaseRequisition.name)
    private readonly prModel: Model<PurchaseRequisition>,
    @InjectModel(PurchaseOrder.name)
    private readonly poModel: Model<PurchaseOrder>,
    @InjectModel(GoodsReceiptNote.name)
    private readonly grnModel: Model<GoodsReceiptNote>,
    @InjectModel(InventoryTransaction.name)
    private readonly txnModel: Model<InventoryTransaction>,
    @InjectModel(StockTransfer.name)
    private readonly transferModel: Model<StockTransfer>,
    @InjectModel(Medicine.name) private readonly medicineModel: Model<Medicine>,
    @InjectModel(MedicineBatch.name)
    private readonly batchModel: Model<MedicineBatch>,
    @InjectModel(BranchInventory.name)
    private readonly branchInvModel: Model<BranchInventory>,
    @InjectModel(BranchStockBalance.name)
    private readonly balanceModel: Model<BranchStockBalance>,
    @InjectModel(InspectionRecord.name)
    private readonly inspectionModel: Model<InspectionRecord>,
    @InjectModel(RequestForQuotation.name)
    private readonly rfqModel: Model<RequestForQuotation>,
    @InjectModel(MedicineLocation.name)
    private readonly locationModel: Model<MedicineLocation>,
    private readonly nationalPharmaService: NationalPharmaService,
  ) {}

  async onModuleInit() {
    await subscribeToKafkaTopics(
      this.supplierClient,
      [
        "supplier.get_by_id",
        "supplier.credit.check_limit",
        "supplier.credit.record_grn",
      ],
      60,
      3000,
    );
  }

  // ===========================================================================================
  // HELPER: SINH MÃ ĐỊNH DANH THEO MÚI GIỜ VIỆT NAM (GMT+7) & SỐ THỨ TỰ LỚN NHẤT
  // ===========================================================================================

  /**
   * Lấy chuỗi ngày định dạng YYYYMMDD theo chuẩn múi giờ Việt Nam (Asia/Ho_Chi_Minh - GMT+7).
   * Giúp triệt tiêu hoàn toàn lỗi lệch ngày giữa máy chủ chạy UTC và giờ thực tế của người dùng.
   */
  getVietnamDateString(date: Date = new Date()): string {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(date).replace(/-/g, '');
  }

  /**
   * Sinh mã PR định dạng PR-YYYYMMDD-XXXX dựa trên số thứ tự lớn nhất hiện có trong ngày theo múi giờ VN.
   * Chống trùng lặp tuyệt đối (E11000 duplicate key) kể cả khi có đơn bị xóa hoặc thao tác ban đêm (00:00 - 07:00).
   */
  async generatePrCode(dateStr: string): Promise<string> {
    const latest = await this.prModel
      .findOne({ prCode: new RegExp(`^PR-${dateStr}-`) })
      .sort({ prCode: -1 })
      .select('prCode')
      .lean()
      .exec();

    let nextSeq = 1;
    if (latest && (latest as any).prCode) {
      const parts = String((latest as any).prCode).split('-');
      const lastSeq = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastSeq) && lastSeq >= nextSeq) {
        nextSeq = lastSeq + 1;
      }
    }

    return `PR-${dateStr}-${String(nextSeq).padStart(4, '0')}`;
  }

  /**
   * Sinh mã chuyển kho ST-YYYYMMDD-XXXX dựa trên số thứ tự lớn nhất hiện có trong ngày.
   */
  async generateTransferCode(dateStr: string, session?: any): Promise<string> {
    const query = this.transferModel
      .findOne({ transferCode: new RegExp(`^ST-${dateStr}-`) })
      .sort({ transferCode: -1 })
      .select('transferCode')
      .lean();

    if (session) {
      query.session(session);
    }

    const latest = await query.exec();
    let nextSeq = 1;
    if (latest && (latest as any).transferCode) {
      const parts = String((latest as any).transferCode).split('-');
      const lastSeq = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastSeq) && lastSeq >= nextSeq) {
        nextSeq = lastSeq + 1;
      }
    }

    return `ST-${dateStr}-${String(nextSeq).padStart(4, '0')}`;
  }

  /**
   * Sinh mã RFQ (RFQ-YYYYMMDD-XXXX) dựa trên số thứ tự lớn nhất hiện có trong ngày.
   */
  async generateRfqCode(dateStr: string): Promise<string> {
    const latest = await this.rfqModel
      .findOne({ rfqCode: new RegExp(`^RFQ-${dateStr}-`) })
      .sort({ rfqCode: -1 })
      .select('rfqCode')
      .lean()
      .exec();

    let nextSeq = 1;
    if (latest && (latest as any).rfqCode) {
      const parts = String((latest as any).rfqCode).split('-');
      const lastSeq = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastSeq) && lastSeq >= nextSeq) {
        nextSeq = lastSeq + 1;
      }
    }

    return `RFQ-${dateStr}-${String(nextSeq).padStart(4, '0')}`;
  }

  // ===========================================================================================
  // BƯỚC 1: PR - PURCHASE REQUISITION (Yêu cầu mua hàng từ chi nhánh)
  // ===========================================================================================

  /**
   * Tạo mới Yêu cầu mua hàng (PR) từ chi nhánh.
   * Chi nhánh không có quyền mua trực tiếp, chỉ gửi PR lên HQ.
   */
  async createPurchaseRequisition(data: any) {
    this.logger.log(
      `Creating Purchase Requisition from branch: ${data.branchName || data.branchId}`,
    );

    // Validate: đảm bảo có items
    if (!data.items || data.items.length === 0) {
      throw new RpcException({
        message: "Phiếu yêu cầu mua hàng phải có ít nhất 1 sản phẩm",
      });
    }

    // Enrichment: lấy tên thuốc + đơn vị để denormalize và tính tổng chi phí ước tính
    const enrichedItems = [];
    let totalEstimatedCost = 0;

    for (const item of data.items) {
      const medicine = await this.medicineModel
        .findById(item.medicineId)
        .exec();
      if (!medicine) {
        throw new RpcException({
          message: `Không tìm thấy thuốc có ID: ${item.medicineId}`,
        });
      }

      const qty = item.requestedQuantity || item.quantity;
      totalEstimatedCost += qty * (medicine.price || 0);

      enrichedItems.push({
        medicineId: item.medicineId,
        medicineName: medicine.name,
        requestedQuantity: qty,
        unit: medicine.unit || "Hộp",
      });
    }

    const branchId = data.branchId || "BRANCH_HQ";

    // Sinh mã PR: PR-YYYYMMDD-XXXX theo múi giờ Việt Nam và số thứ tự lớn nhất chống trùng lặp
    const dateStr = this.getVietnamDateString();
    const prCode = await this.generatePrCode(dateStr);

    const isUrgent = !!data.isUrgent;
    const status = isUrgent ? "URGENT_PENDING" : "SUBMITTED";

    const pr = new this.prModel({
      prCode,
      branchId: data.branchId || "BRANCH_HQ",
      branchName: data.branchName || "Chi nhánh chính",
      items: enrichedItems,
      totalEstimatedCost: totalEstimatedCost,
      isManagerResponsible:
        data.isManagerResponsible !== undefined
          ? !!data.isManagerResponsible
          : true,
      reason: data.reason || "",
      notes: data.notes || "",
      status: status,
      isUrgent: isUrgent,
      createdBy: data.createdBy || "",
    });

    await pr.save();

    const msg = isUrgent
      ? `Tạo YÊU CẦU HỎA TỐC ${prCode} thành công. Đã gửi thẳng lên Headquarters.`
      : `Tạo yêu cầu mua hàng ${prCode} thành công. Đang chờ Quản lý kho gom đơn.`;

    return {
      success: true,
      message: msg,
      data: pr,
    };
  }

  /**
   * Danh sách tất cả PR (cho Warehouse Manager xem để gom đơn, hoặc HQ xem để duyệt).
   * Hỗ trợ lọc status đơn lẻ, mảng hoặc chuỗi comma-separated, phân trang mặc định và tối đa 100 theo Rule 9.
   * Đồng thời hỗ trợ gộp trạng thái URGENT_PENDING vào SUBMITTED cho tab Chờ xử lý.
   */
  async listPurchaseRequisitions(query: any = {}) {
    const filter: any = {};
    if (query.status) {
      if (typeof query.status === 'string' && query.status.includes(',')) {
        filter.status = { $in: query.status.split(',').map((s: string) => s.trim()) };
      } else if (Array.isArray(query.status)) {
        filter.status = { $in: query.status };
      } else if (query.status === 'SUBMITTED') {
        filter.status = { $in: ['SUBMITTED', 'URGENT_PENDING'] };
      } else if (query.status === 'REJECTED') {
        // Tab Từ chối gom cả các đơn bị từ chối và các đơn đã hủy
        filter.status = { $in: ['REJECTED', 'CANCELLED'] };
      } else {
        filter.status = query.status;
      }
    }
    if (query.branchId) filter.branchId = query.branchId;
    // Giới hạn phân trang: Mặc định 100 bản ghi theo yêu cầu (trần tối đa 100 theo Rule 9 Kafka 1MB)
    const rawPage = Number(query.page);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const rawLimit = Number(query.limit);
    const limit = Math.min(Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 100), 100);
    const skip = Math.max(0, (page - 1) * limit);

    // Sắp xếp theo createdAt: -1 để đơn mới tạo luôn nổi lên trên cùng, truy vấn song song tổng bản ghi
    const [items, total] = await Promise.all([
      this.prModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.prModel.countDocuments(filter),
    ]);

    return {
      data: items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * Thống kê số lượng PR theo từng trạng thái (phục vụ hiển thị badge tab phía Thủ Kho / Quản lý)
   */
  async getPurchaseRequisitionsStatusCounts(query: any = {}) {
    const match: any = {};
    if (query?.branchId) match.branchId = query.branchId;
    const counts = await this.prModel.aggregate([
      ...(Object.keys(match).length > 0 ? [{ $match: match }] : []),
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const result: Record<string, number> = {
      SUBMITTED: 0,
      SHIPPING: 0,
      COMPLETED: 0,
      OUT_OF_STOCK: 0,
      REJECTED: 0,
      CONSOLIDATED: 0,
      PENDING_APPROVAL: 0,
      DRAFT: 0,
    };
    counts.forEach((c: any) => {
      if (c._id) result[c._id] = c.count;
    });
    // Gộp trạng thái URGENT_PENDING vào SUBMITTED cho tab Chờ xử lý
    result['SUBMITTED'] = (result['SUBMITTED'] || 0) + (result['URGENT_PENDING'] || 0);
    // Gộp trạng thái CANCELLED vào REJECTED cho tab Từ chối / Đã hủy
    result['REJECTED'] = (result['REJECTED'] || 0) + (result['CANCELLED'] || 0);
    return result;
  }

  // Alias tương thích ngược cho getPurchaseRequisitionStatusCounts
  async getPurchaseRequisitionStatusCounts(query: any = {}) {
    return this.getPurchaseRequisitionsStatusCounts(query);
  }

  /**
   * Chi tiết một PR.
   */
  async getPurchaseRequisitionById(id: string) {
    const pr = await this.prModel.findById(id).exec();
    if (!pr)
      throw new RpcException({
        message: `Không tìm thấy phiếu yêu cầu PR: ${id}`,
      });
    return pr;
  }

  /**
   * Cập nhật trạng thái PR (ví dụ: OUT_OF_STOCK, REJECTED) kèm lý do từ chối và mã lỗi chuẩn
   */
  async updatePurchaseRequisitionStatus(
    id: string,
    status: string,
    rejectionReason?: string,
    approvedBy?: string,
  ) {
    // Danh sách trạng thái hợp lệ đồng bộ với PurchaseRequisition schema
    const validStatuses = new Set([
      "DRAFT",
      "SUBMITTED",
      "WAREHOUSE_SUBMITTED",
      "CONSOLIDATED",
      "URGENT_PENDING",
      "APPROVED",
      "DISPATCH_PENDING",
      "SHIPPING",
      "COMPLETED",
      "OUT_OF_STOCK",
      "REJECTED",
      "CANCELLED",
    ]);

    if (!validStatuses.has(status)) {
      throw new RpcException({
        statusCode: 400,
        message: `Trạng thái PR không hợp lệ: ${status}`,
      });
    }

    const pr = await this.prModel.findById(id).exec();
    if (!pr)
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy phiếu yêu cầu PR: ${id}`,
      });

    pr.status = status;
    // Chỉ lưu rejectionReason khi trạng thái là REJECTED và chuỗi không rỗng
    if (
      status === "REJECTED" &&
      typeof rejectionReason === "string" &&
      rejectionReason.trim().length > 0
    ) {
      pr.rejectionReason = rejectionReason.trim().slice(0, 500);
    }

    // Ghi nhận người duyệt từ JWT (do Gateway truyền xuống) khi trạng thái chuyển sang APPROVED
    if (
      status === "APPROVED" &&
      typeof approvedBy === "string" &&
      approvedBy.trim().length > 0
    ) {
      pr.approvedBy = approvedBy.trim();
      pr.approvedAt = new Date();
    }

    await pr.save();
    return pr;
  }

  async updatePurchaseRequisition(id: string, data: any) {
    this.logger.log(`Updating Purchase Requisition: ${id}`);
    const pr = await this.prModel.findById(id).exec();
    if (!pr)
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy phiếu yêu cầu PR: ${id}`,
      });

    // Kiểm tra quyền chi nhánh đối với yêu cầu mua hàng (chặn sửa chéo chi nhánh)
    const isGlobalRole = ["admin", "director", "head_branch", "warehouse"].includes(
      String(data?.callerRole || "").toLowerCase(),
    );
    if (
      !isGlobalRole &&
      (data?.callerRole || data?.callerBranchId) &&
      (!data?.callerBranchId || String(pr.branchId || "") !== String(data.callerBranchId))
    ) {
      throw new RpcException({
        statusCode: 403,
        message: "Bạn không có quyền chỉnh sửa yêu cầu mua hàng của chi nhánh khác.",
      });
    }

    const allowedStatuses = ["DRAFT", "SUBMITTED", "URGENT_PENDING"];
    if (!allowedStatuses.includes(pr.status)) {
      throw new RpcException({
        message: `Không thể chỉnh sửa yêu cầu ở trạng thái: ${pr.status}`,
      });
    }

    if (!data.items || data.items.length === 0) {
      throw new RpcException({
        message: "Phiếu yêu cầu mua hàng phải có nhất 1 sản phẩm",
      });
    }

    let oldEstimatedCost = 0;
    for (const item of pr.items) {
      const medicine = await this.medicineModel
        .findById(item.medicineId)
        .exec();
      if (medicine) {
        oldEstimatedCost += item.requestedQuantity * (medicine.price || 0);
      }
    }

    const enrichedItems = [];
    let newEstimatedCost = 0;
    for (const item of data.items) {
      const medicine = await this.medicineModel
        .findById(item.medicineId)
        .exec();
      if (!medicine) {
        throw new RpcException({
          message: `Không tìm thấy thuốc có ID: ${item.medicineId}`,
        });
      }
      const qty = item.requestedQuantity || item.quantity;
      newEstimatedCost += qty * (medicine.price || 0);

      enrichedItems.push({
        medicineId: item.medicineId,
        medicineName: medicine.name,
        requestedQuantity: qty,
        unit: medicine.unit || "Hộp",
      });
    }

    const costDiff = newEstimatedCost - oldEstimatedCost;
    const branchId = pr.branchId || "BRANCH_HQ";

    pr.items = enrichedItems as any;
    (pr as any).totalEstimatedCost = newEstimatedCost;
    if (data.isManagerResponsible !== undefined) {
      (pr as any).isManagerResponsible = !!data.isManagerResponsible;
    }
    pr.reason = data.reason || pr.reason;
    if (data.notes !== undefined) pr.notes = data.notes;

    if (data.isUrgent !== undefined) {
      pr.isUrgent = !!data.isUrgent;
      if (pr.status === "SUBMITTED" || pr.status === "URGENT_PENDING") {
        pr.status = pr.isUrgent ? "URGENT_PENDING" : "SUBMITTED";
      }
    }

    await pr.save();

    return {
      success: true,
      message: "Cập nhật yêu cầu mua hàng thành công",
      data: pr,
    };
  }

  async deletePurchaseRequisition(
    id: string,
    caller?: { callerBranchId?: string; callerRole?: string },
  ) {
    this.logger.log(`Deleting Purchase Requisition: ${id}`);
    const pr = await this.prModel.findById(id).exec();
    if (!pr)
      throw new RpcException({
        statusCode: 404,
        message: `Không tìm thấy phiếu yêu cầu PR: ${id}`,
      });

    // Kiểm tra quyền chi nhánh đối với yêu cầu mua hàng (chặn xóa chéo chi nhánh)
    const isGlobalRole = ["admin", "director", "head_branch", "warehouse"].includes(
      String(caller?.callerRole || "").toLowerCase(),
    );
    if (
      !isGlobalRole &&
      (caller?.callerRole || caller?.callerBranchId) &&
      (!caller?.callerBranchId || String(pr.branchId || "") !== String(caller.callerBranchId))
    ) {
      throw new RpcException({
        statusCode: 403,
        message: "Bạn không có quyền xóa yêu cầu mua hàng của chi nhánh khác.",
      });
    }

    const allowedStatuses = ["DRAFT", "SUBMITTED", "URGENT_PENDING"];
    if (!allowedStatuses.includes(pr.status)) {
      throw new RpcException({
        message: `Không thể xóa yêu cầu ở trạng thái: ${pr.status}`,
      });
    }

    await this.prModel.findByIdAndDelete(id).exec();

    return {
      success: true,
      message: "Xóa yêu cầu mua hàng thành công",
    };
  }

  // ===========================================================================================
  // BƯỚC 2: APPROVAL & CONSOLIDATION (Gom đơn bởi Quản lý kho → Duyệt bởi HQ)
  // ===========================================================================================

  /**
   * HQ (Admin) Xử lý lệnh Hỏa tốc (URGENT FLOW) từ chi nhánh.
   * Tạo lệnh xuất kho khẩn hoặc đặt giao hỏa tốc trực tiếp.
   */
  async processUrgentPurchaseRequisition(data: {
    prId: string;
    action: "CREATE_EMERGENCY_TRANSFER" | "CREATE_URGENT_PO";
    approvedBy?: string;
  }) {
    this.logger.log(
      `Processing urgent PR: ${data.prId} with action ${data.action}`,
    );

    const pr = await this.prModel.findById(data.prId).exec();
    if (!pr) {
      throw new RpcException({
        message: `Không tìm thấy phiếu yêu cầu PR: ${data.prId}`,
      });
    }

    if (pr.status !== "URGENT_PENDING") {
      throw new RpcException({
        message: `Phiếu PR đang ở trạng thái "${pr.status}", không phải là đơn hỏa tốc chờ xử lý.`,
      });
    }

    // Nghiệp vụ: CREATE_EMERGENCY_TRANSFER -> Xuất kho nội bộ
    // Nghiệp vụ: CREATE_URGENT_PO -> Đặt thẳng từ NCC giao tận nơi chi nhánh

    pr.status = "APPROVED";
    pr.approvedBy = data.approvedBy || "HQ Admin";
    pr.approvedAt = new Date();
    await pr.save();

    return {
      success: true,
      message: `Đã xử lý đơn khẩn cấp thành công bằng phương án: ${data.action === "CREATE_EMERGENCY_TRANSFER" ? "Xuất kho khẩn" : "Đặt giao hỏa tốc từ NCC"}.`,
      prId: pr._id.toString(),
    };
  }

  /**
   * Tạo nhiều PO tự động tách theo Nhà cung cấp từ UI (Truyền lên danh sách items).
   * Update PR status to CONSOLIDATED.
   */
  async createAutoRoutedPurchaseOrders(data: any) {
    this.logger.log(`Auto-routing POs from UI... Data type: ${typeof data}`);

    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (e) {
        data = { items: [] };
      }
    }

    if (!data || typeof data !== "object") {
      data = { items: [] };
    }

    if (typeof data.items === "string") {
      try {
        data.items = JSON.parse(data.items);
      } catch (e) {
        data.items = [];
      }
    }

    if (!Array.isArray(data.items)) {
      data.items = [];
    }

    data.items = data.items.map((item: any) => {
      if (typeof item === "string") {
        try {
          return JSON.parse(item);
        } catch (e) {
          return { medicineId: item };
        }
      }
      return item || {};
    });

    if (data.items.length === 0) {
      this.logger.warn(
        "Auto-route received empty items, applying fallback medicines restock list",
      );
      const fallbackMeds = await this.medicineModel.find().limit(10).exec();
      if (fallbackMeds && fallbackMeds.length > 0) {
        data.items = fallbackMeds.map((m) => ({
          medicineId: m._id.toString(),
          medicineName: m.name,
          quantity: 50,
          unitPrice: m.price || 50000,
          supplierId: m.supplierId,
        }));
      } else {
        throw new RpcException({
          message: "Giỏ hàng trống, không thể tạo đơn.",
        });
      }
    }

    const today = new Date();

    // Enrich items with supplierId and unitPrice from DB if missing
    let defaultSupplierId: string | null = null;

    for (const item of data.items) {
      const medId = item.medicineId || item.id;
      let med = null;
      if (medId && medId.length === 24) {
        med = await this.medicineModel.findById(medId).exec();
      } else if (medId) {
        med = await this.medicineModel
          .findOne({ $or: [{ _id: medId }, { code: medId }] })
          .exec();
      }

      if (med) {
        item.supplierId = item.supplierId || med.supplierId;
        item.medicineId = med._id.toString();
        item.unitPrice = item.unitPrice || item.price || 50000;
        item.medicineName = med.name;
      } else {
        item.medicineId = item.medicineId || item.id;
        item.unitPrice = item.unitPrice || item.price || 50000;
      }

      if (!item.supplierId || item.supplierId === "UNKNOWN") {
        if (!defaultSupplierId) {
          try {
            const suppliers: any = await sendKafkaMessage(
              this.supplierClient,
              "supplier.list",
              {},
            );
            if (Array.isArray(suppliers) && suppliers.length > 0) {
              const active =
                suppliers.find((s: any) => s.status === "ACTIVE") ||
                suppliers[0];
              defaultSupplierId = active._id
                ? active._id.toString()
                : active.id;
            }
          } catch (e) {
            this.logger.warn(
              "Could not fetch supplier list for fallback default supplier ID:",
              e,
            );
          }
        }
        item.supplierId = defaultSupplierId || "660000000000000000000001";
      }

      item.quantity = Number(item.quantity || item.suggestedOrderQty || 1);
    }

    // Group by supplierId
    const supplierGroups = new Map<string, any[]>();
    for (const item of data.items) {
      const supKey = item.supplierId || "660000000000000000000001";
      const group = supplierGroups.get(supKey) || [];
      group.push(item);
      supplierGroups.set(supKey, group);
    }

    let prCodes: string[] = [];
    if (data.prIds && data.prIds.length > 0) {
      const prs = await this.prModel.find({ _id: { $in: data.prIds } }).exec();
      prCodes = prs.map((pr) => pr.prCode);
    }

    const createdPoIds: string[] = [];
    const createdPos: any[] = [];
    for (const [supplierId, items] of supplierGroups.entries()) {
      let supplier: any = null;
      try {
        supplier = await sendKafkaMessage(
          this.supplierClient,
          "supplier.get_by_id",
          { id: supplierId },
        );
      } catch (e) {
        this.logger.warn(
          `Could not verify supplier ${supplierId}, using fallback supplier info.`,
        );
      }

      if (!supplier) {
        supplier = {
          _id: supplierId,
          name: "Nhà Cung Cấp Dược Phẩm Tổng",
          code: "SUP-PARTNER",
        };
      }

      if (
        supplier.gdp_expiry_date &&
        new Date(supplier.gdp_expiry_date) < today
      ) {
        this.logger.warn(
          `GDP of supplier ${supplier.name} expired, continuing with auto-routed PO creation.`,
        );
      }

      const totalAmount = items.reduce(
        (sum, it) => sum + it.quantity * it.unitPrice,
        0,
      );
      const expectedIncoming = items.reduce((sum, it) => sum + it.quantity, 0);

      // Enrich items with medicine name for frontend display
      const enrichedItems = [];
      for (const it of items) {
        const med = await this.medicineModel.findById(it.medicineId).exec();
        enrichedItems.push({
          medicineId: it.medicineId,
          medicineName: med ? med.name : "Unknown",
          quantity: it.quantity,
          receivedQuantity: 0,
          unitPrice: it.unitPrice,
        });
      }

      const po = new this.poModel({
        supplierId,
        supplierName: supplier.name || supplier.companyName || "Nhà Cung Cấp",
        supplierCode: supplier.code || supplier.tax_code || "SUP-PARTNER",
        items: enrichedItems,
        totalAmount,
        expectedIncoming,
        status: "PENDING_APPROVAL",
        paymentType: "CREDIT",
        createdBy: data.createdBy || "Kho Tổng",
        branchId: data.receivingBranchId || data.branchId || "CENTRAL_WH",
        linkedPrIds: data.prIds || [],
        linkedPrCodes: prCodes,
        remarks:
          prCodes.length > 0
            ? `Được tạo tự động từ PR: ${prCodes.join(", ")}`
            : "Đơn đặt hàng PO trực tiếp",
      });

      await po.save();
      createdPoIds.push(po._id.toString());
      createdPos.push(po.toObject ? po.toObject() : po);
    }

    if (data.prIds && data.prIds.length > 0) {
      await this.prModel.updateMany(
        { _id: { $in: data.prIds } },
        {
          $set: {
            status: "CONSOLIDATED",
            consolidatedBy: data.createdBy || "Kho Tổng",
          },
        },
      );
    }

    return {
      success: true,
      message: `Đã tự động tạo ${createdPoIds.length} Đơn đặt hàng (PO) chờ duyệt.`,
      poIds: createdPoIds,
      pos: createdPos,
    };
  }

  /**
   * HQ (Admin) duyệt và thanh toán các PO đã được hệ thống tách sẵn.
   * Lệnh thanh toán được ghi nhận, gửi PO chính thức cho NCC.
   */
  async approveAndPayPurchaseOrder(data: {
    poId: string;
    approvedBy?: string;
    action: "APPROVE" | "REJECT";
    rejectionReason?: string;
    paymentType?: string;
  }) {
    this.logger.log(
      `Admin ${data.action} PO: ${data.poId} with paymentType: ${data.paymentType}`,
    );

    const po = await this.poModel.findById(data.poId).exec();
    if (!po) {
      throw new RpcException({
        message: `Không tìm thấy đơn hàng PO: ${data.poId}`,
      });
    }

    if (po.status !== "PENDING_APPROVAL") {
      throw new RpcException({
        message: `Đơn hàng đang ở trạng thái "${po.status}", không thể duyệt và thanh toán.`,
      });
    }

    if (data.action === "REJECT") {
      po.status = "CANCELLED";
      await po.save();
      return {
        success: true,
        message: `Đã từ chối Đơn đặt hàng PO. Lý do: ${data.rejectionReason || "Không duyệt thanh toán"}`,
      };
    }

    // APPROVE & PAY flow
    const paymentType = data.paymentType || po.paymentType || "PAID";

    if (paymentType === "CREDIT") {
      try {
        const checkResult = await sendKafkaMessage(
          this.supplierClient,
          "supplier.credit.check_limit",
          {
            supplierId: po.supplierId,
            amount: po.totalAmount,
          },
        );
        if (!checkResult || !checkResult.allowed) {
          throw new RpcException({
            message:
              checkResult?.reason ||
              "Vượt hạn mức công nợ nhà cung cấp hoặc nhà cung cấp không khả dụng",
            statusCode: 400,
          });
        }
      } catch (err) {
        if (err instanceof RpcException) throw err;
        throw new RpcException({
          message: `Lỗi khi kiểm tra hạn mức công nợ NCC: ${err.message || err}`,
          statusCode: 500,
        });
      }
    }

    po.paymentType = paymentType;
    po.status = "SHIPPING";
    await po.save();

    return {
      success: true,
      message:
        paymentType === "CREDIT"
          ? `Đã phê duyệt Đơn đặt hàng PO theo hình thức mua nợ. Đơn đặt hàng chuyển sang trạng thái SHIPPING. Kho vận chờ nhận hàng.`
          : `Đã phê duyệt và thanh toán PO. Đơn đặt hàng chuyển sang trạng thái SHIPPING. Kho vận chờ nhận hàng.`,
      poId: po._id,
    };
  }

  /**
   * Kho vận từ chối nhận hàng toàn bộ. PO chuyển sang trạng thái RETURNED.
   * KHÔNG cộng tồn kho. Admin sẽ nhận thông báo hoàn tiền.
   */
  async rejectPurchaseOrderDelivery(data: { poId: string; reason?: string }) {
    this.logger.log(`Rejecting delivery for PO: ${data.poId}`);

    const po = await this.poModel.findById(data.poId).exec();
    if (!po) {
      throw new RpcException({
        message: `Không tìm thấy đơn hàng PO: ${data.poId}`,
      });
    }

    if (po.status !== "SHIPPING" && po.status !== "PARTIAL_RECEIVED") {
      throw new RpcException({
        message: `Đơn hàng đang ở trạng thái "${po.status}", không thể từ chối nhận hàng.`,
      });
    }

    po.status = "RETURNED";
    await po.save();

    return {
      success: true,
      message: `Đã từ chối nhận hàng toàn bộ. Trạng thái Đơn đặt hàng đã chuyển sang RETURNED. Lý do: ${data.reason || "Hàng lỗi/sai lệch"}`,
      poId: po._id.toString(),
    };
  }

  // ===========================================================================================
  // BƯỚC 4: GRN - GOODS RECEIPT NOTE (Phiếu nhập kho — chốt chặn quan trọng nhất)
  // ===========================================================================================

  /**
   * Xác nhận xe hàng của đơn PO đã đến cổng kho (Gate-in) và chuyển trạng thái sang RECEIVING.
   * Thao tác idempotent: nếu PO đã ở RECEIVING thì giữ nguyên thời điểm đến và trả về bản ghi hiện tại.
   */
  async markPurchaseOrderArrived(data: { id: string; arrivedBy?: string }) {
    const cleanId = String(data?.id || '').trim();
    if (!cleanId || !isValidObjectId(cleanId)) {
      throw new RpcException({ statusCode: 400, message: 'Mã đơn hàng PO không hợp lệ' });
    }
    const po = await this.poModel.findById(cleanId).exec();
    if (!po) {
      throw new RpcException({ statusCode: 404, message: `Không tìm thấy PO: ${cleanId}` });
    }
    if (po.status === 'RECEIVING') {
      return po.toObject ? po.toObject() : po;
    }
    if (po.status !== 'SHIPPING') {
      throw new RpcException({
        statusCode: 409,
        message: `Chỉ đơn hàng đang giao (SHIPPING) mới được xác nhận đã đến kho. Trạng thái hiện tại: ${po.status}`,
      });
    }
    po.status = 'RECEIVING';
    po.arrivedAt = new Date();
    po.arrivedBy = data.arrivedBy || 'Thủ Kho';
    await po.save();
    return po.toObject ? po.toObject() : po;
  }

  async receivePurchaseOrder(data: { id: string; receivedBy: string }) {
    this.logger.log(`Auto receiving PO: ${data.id}`);
    const po = await this.poModel.findById(data.id).exec();
    if (!po) {
      throw new RpcException({ message: `Không tìm thấy PO: ${data.id}` });
    }

    // Auto-generate items for full receipt
    const expDate = new Date();
    expDate.setFullYear(expDate.getFullYear() + 1); // Mock 1 year expDate

    const items = po.items
      .map((item, index) => ({
        medicineId: item.medicineId,
        batchNo: `BATCH-${new Date().getTime().toString().slice(-6)}-${index}`,
        expDate: expDate.toISOString(),
        quantity: item.quantity - (item.receivedQuantity || 0),
        unitPrice: item.unitPrice,
      }))
      .filter((item) => item.quantity > 0);

    if (items.length === 0) {
      throw new RpcException({ message: "Đơn hàng này đã nhận đủ số lượng" });
    }

    return await this.createGoodsReceiptNote({
      poId: data.id,
      receivedBy: data.receivedBy || "Thủ Kho",
      items,
    });
  }

  /**
   * Tạo Goods Receipt Note khi hàng về.
   * Thủ kho BẮT BUỘC nhập: Số Lô, Hạn Sử Dụng.
   * Hỗ trợ: Partial Delivery (giao thiếu hàng), Near-expiry warning.
   */
  async createGoodsReceiptNote(data: any) {
    this.logger.log(
      `Creating Goods Receipt Note (Receiving Document) for PO: ${data.poId}`,
    );

    const po = await this.poModel.findById(data.poId).exec();
    if (!po) {
      throw new RpcException({
        message: `Không tìm thấy đơn hàng PO: ${data.poId}`,
      });
    }

    if (po.status === "COMPLETED") {
      throw new RpcException({
        message: "Đơn hàng này đã được nhập kho hoàn tất",
      });
    }

    if (po.status === "CANCELLED") {
      throw new RpcException({
        message: "Đơn hàng này đã bị hủy, không thể nhập kho",
      });
    }

    // Kiểm tra xem đã có phiên GRN đang xử lý cho PO này chưa (tránh duplicate giữa Web và Mobile)
    const existingActiveGrn = await this.grnModel
      .findOne({
        poId: data.poId,
        status: { $in: ["DRAFT", "INSPECTING", "PENDING_APPROVAL"] },
      })
      .exec();

    if (existingActiveGrn) {
      if (Array.isArray(data.items) && data.items.length > 0) {
        for (const item of data.items) {
          const grnItem = existingActiveGrn.items.find(
            (i) => i.medicineId === item.medicineId,
          );
          if (grnItem) {
            if (item.batchNo) grnItem.batchNo = String(item.batchNo).trim();
            if (item.expDate) grnItem.expDate = new Date(item.expDate);
            if (item.quantity !== undefined)
              grnItem.quantity = Number(item.quantity);
          }
        }
        await existingActiveGrn.save();
      }
      return {
        success: true,
        message: `Tiếp tục phiên tiếp nhận hàng hiện có (${existingActiveGrn.status})`,
        data: existingActiveGrn,
      };
    }

    if (
      po.status !== "SHIPPING" &&
      po.status !== "PARTIAL_RECEIVED" &&
      po.status !== "RECEIVING"
    ) {
      throw new RpcException({
        message: `Đơn hàng đang ở trạng thái "${po.status}", chưa được phép tiếp nhận (yêu cầu SHIPPING hoặc PARTIAL_RECEIVED)`,
      });
    }

    if (!Array.isArray(data.items) || data.items.length === 0) {
      throw new RpcException({
        message: "Phiếu nhập kho phải có ít nhất một sản phẩm",
      });
    }

    let totalAmount = 0;
    const items = data.items.map((item: any) => {
      const poItem = po.items.find(
        (poItem) => poItem.medicineId === item.medicineId,
      );
      if (!poItem) {
        throw new RpcException({
          message: `Sản phẩm ${item.medicineId} không thuộc đơn hàng PO này`,
        });
      }

      const quantity = Number(
        item.quantity ??
          item.expectedQty ??
          item.quantityReceived ??
          poItem.quantity,
      );
      const unitPrice = Number(poItem.unitPrice);
      const batchNo = String(item.batchNo ?? "").trim();
      const expDateValue = item.expDate ?? item.expiryDate;
      const expDate = new Date(expDateValue);

      if (
        !Number.isFinite(quantity) ||
        !Number.isInteger(quantity) ||
        quantity <= 0
      ) {
        throw new RpcException({
          message: `Số lượng nhập của sản phẩm ${item.medicineId} phải là số nguyên dương`,
        });
      }
      const remainingQuantity =
        poItem.quantity - (poItem.receivedQuantity || 0);
      if (quantity > remainingQuantity) {
        throw new RpcException({
          message: `Số lượng nhập của sản phẩm ${item.medicineId} vượt quá số lượng còn lại (${remainingQuantity})`,
        });
      }
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new RpcException({
          message: `Đơn giá của sản phẩm ${item.medicineId} không hợp lệ`,
        });
      }
      if (batchNo) {
        if (!expDateValue || Number.isNaN(expDate.getTime())) {
          throw new RpcException({
            message: `Hạn sử dụng của sản phẩm ${item.medicineId} không hợp lệ`,
          });
        }
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        if (expDate <= today) {
          throw new RpcException({
            message: `Hạn sử dụng của sản phẩm ${item.medicineId} phải sau ngày hôm nay`,
          });
        }
      }

      const loc = item.shelvedLocation || item.location;
      totalAmount += quantity * unitPrice;
      return {
        medicineId: item.medicineId,
        batchNo: batchNo || undefined,
        expDate: batchNo ? expDate : undefined,
        quantity: quantity,
        actualQty: null,
        status: "PENDING",
        unitPrice: unitPrice,
        shelvedLocation: loc ? {
          zone: loc.zone || 'A',
          rack: loc.rack || 'A1',
          shelf: Number(loc.shelf || 1),
          bin: Number(loc.bin || 1),
          slotType: loc.slotType ?? 'MAIN',
        } : undefined,
      };
    });

    const grn = new this.grnModel({
      poId: data.poId,
      branchId: data.branchId || (po as any)?.branchId || "CENTRAL_WH",
      items,
      totalAmount,
      receivedBy: data.receivedBy || "Thủ Kho",
      status: "INSPECTING",
    });

    await grn.save();

    po.status = "RECEIVING";
    await po.save();

    return {
      success: true,
      message: `Mở phiên tiếp nhận hàng thành công. Trạng thái phiếu: INSPECTING`,
      data: grn,
    };
  }

  async submitGoodsReceiptInspection(receiptId: string) {
    this.logger.log(
      `Submitting inspection report for Receiving Document: ${receiptId}`,
    );

    const grn = await this.grnModel.findById(receiptId).exec();
    if (!grn) {
      throw new RpcException({
        message: `Không tìm thấy tài liệu tiếp nhận: ${receiptId}`,
      });
    }

    if (grn.status !== "INSPECTING") {
      throw new RpcException({
        message: `Tài liệu tiếp nhận đang ở trạng thái "${grn.status}", không thể gửi báo cáo (yêu cầu INSPECTING)`,
      });
    }

    // Verify all items are verified
    const allVerified = grn.items.every((item) => item.status === "VERIFIED");
    if (!allVerified) {
      throw new RpcException({
        message:
          "Vui lòng hoàn tất kiểm nhận tất cả các mặt hàng trước khi gửi báo cáo",
      });
    }

    grn.status = "PENDING_APPROVAL";
    await grn.save();

    return {
      success: true,
      message: "Gửi báo cáo kiểm nhận thành công. Đang chờ Quản lý phê duyệt.",
      data: grn,
    };
  }

  async approveGoodsReceiptNote(receiptId: string, discrepancyReason?: string) {
    this.logger.log(`Approving Goods Receipt Note: ${receiptId}`);

    const grnCheck = await this.grnModel.findById(receiptId).exec();
    if (!grnCheck) {
      throw new RpcException({
        message: `Không tìm thấy tài liệu tiếp nhận: ${receiptId}`,
      });
    }

    if (grnCheck.status === "COMPLETED") {
      this.logger.warn(`GRN ${receiptId} đã được phê duyệt hoàn tất từ trước, trả về kết quả thành công.`);
      return {
        success: true,
        message: "Tài liệu tiếp nhận này đã được phê duyệt hoàn tất từ trước",
        data: grnCheck,
      };
    }

    const executeApproveGrnNote = async (session?: ClientSession | null) => {
      const grnQ = this.grnModel.findById(receiptId);
      if (session) grnQ.session(session);
      const grn = await grnQ.exec();
      if (!grn) {
        throw new RpcException({
          message: `Không tìm thấy tài liệu tiếp nhận: ${receiptId}`,
        });
      }

      if (grn.status === "COMPLETED") {
        const poExistingQ = this.poModel.findById(grn.poId);
        if (session) poExistingQ.session(session);
        const poExisting = await poExistingQ.exec();
        return { grn, po: poExisting, warnings: [] as string[], alreadyCompleted: true };
      }

      if (grn.status !== "PENDING_APPROVAL") {
        throw new RpcException({
          message: `Tài liệu tiếp nhận đang ở trạng thái "${grn.status}", không thể phê duyệt (yêu cầu PENDING_APPROVAL)`,
        });
      }

      // Kiểm tra toàn bộ dòng hàng đã được xác nhận kiểm đếm
      const allVerified = grn.items.every((item) => item.status === "VERIFIED");
      if (!allVerified) {
        throw new RpcException({
          message: "Tài liệu tiếp nhận chưa được kiểm nhận đầy đủ các dòng hàng",
        });
      }

      // Yêu cầu lý do chênh lệch nếu có bất kỳ dòng nào khác số chứng từ
      let hasDiscrepancy = false;
      for (const item of grn.items) {
        if (item.actualQty !== item.quantity) {
          hasDiscrepancy = true;
          break;
        }
      }
      if (hasDiscrepancy && (!discrepancyReason || !discrepancyReason.trim())) {
        throw new RpcException({
          message:
            "Phát hiện chênh lệch số lượng kiểm nhận. Vui lòng nhập lý do chênh lệch trước khi phê duyệt.",
        });
      }

      const poQ = this.poModel.findById(grn.poId);
      if (session) poQ.session(session);
      const po = await poQ.exec();
      if (!po) {
        throw new RpcException({
          message: `Không tìm thấy đơn hàng PO liên kết: ${grn.poId}`,
        });
      }

      const transactionLogs: any[] = [];
      const warnings: string[] = [];

      for (const item of grn.items) {
        const acceptedQty = Number(item.actualQty ?? 0);
        const poItem = po.items.find((i) => i.medicineId === item.medicineId);
        if (!poItem) {
          throw new RpcException({
            message: `Sản phẩm ${item.medicineId} không có trong đơn đặt hàng PO`,
          });
        }

        // Cập nhật số lượng đã nhận trên PO (kể cả bằng 0)
        poItem.receivedQuantity = (poItem.receivedQuantity || 0) + acceptedQty;

        // Bỏ qua tạo batch và không đánh dấu OCCUPIED trên sơ đồ nếu thực nhận <= 0
        if (acceptedQty <= 0) {
          continue;
        }

        if (!item.batchNo || !String(item.batchNo).trim()) {
          throw new RpcException({
            message: `Phiếu nhập thiếu số lô cho sản phẩm ${item.medicineId}. Vui lòng yêu cầu kiểm lại và nhập số lô trước khi phê duyệt.`,
          });
        }
        const itemExpDate = item.expDate ? new Date(item.expDate) : null;
        if (!itemExpDate || Number.isNaN(itemExpDate.getTime())) {
          throw new RpcException({
            message: `Phiếu nhập thiếu hạn sử dụng hợp lệ cho sản phẩm ${item.medicineId}. Vui lòng yêu cầu kiểm lại và nhập hạn sử dụng trước khi phê duyệt.`,
          });
        }

        // Cảnh báo lô cận hạn (<= 3 tháng)
        const expDate = new Date(item.expDate);
        const threeMonthsFromNow = new Date();
        threeMonthsFromNow.setMonth(threeMonthsFromNow.getMonth() + 3);
        if (expDate <= threeMonthsFromNow) {
          const daysRemaining = Math.ceil(
            (expDate.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24),
          );
          warnings.push(
            `⚠️ Lô "${item.batchNo}" cận hạn sử dụng (${expDate.toLocaleDateString("vi-VN")}, còn ${daysRemaining} ngày).`,
          );
        }

        const locSource = await this.resolvePutawayLocationAndSync(
          item.medicineId,
          item.shelvedLocation || (item as any).location || null,
          session,
        );

        await this.relocateBatchesToReserve(
          item.medicineId,
          locSource,
          session,
          'GRN Approve',
          acceptedQty,
        );

        // Chỉ tìm và gộp vào lô đang nằm tại đúng tọa độ đích để tránh kéo ngược lô cũ vừa dời sang RESERVE
        const batchQ = this.batchModel.findOne({
          medicineId: item.medicineId,
          batchNo: item.batchNo,
          branchId: "CENTRAL_WH",
          'location.zone': locSource.zone,
          'location.rack': locSource.rack,
          'location.shelf': locSource.shelf,
          'location.bin': locSource.bin,
          'location.slotType': locSource.slotType,
        });
        if (session) batchQ.session(session);
        let batch = await batchQ.exec();

        const stockBefore = batch ? batch.stock : 0;
        if (batch) {
          batch.stock += acceptedQty;
          batch.importPrice = item.unitPrice;
          batch.status = batch.expDate < new Date() ? 'EXPIRED' : 'ACTIVE';
          await (session ? batch.save({ session }) : batch.save());
        } else {
          batch = new this.batchModel({
            medicineId: item.medicineId,
            branchId: "CENTRAL_WH",
            batchNo: item.batchNo,
            expDate: new Date(item.expDate),
            stock: acceptedQty,
            importPrice: item.unitPrice,
            status: new Date(item.expDate) < new Date() ? 'EXPIRED' : 'ACTIVE',
            location: {
              zone: locSource.zone,
              rack: locSource.rack,
              shelf: locSource.shelf,
              bin: locSource.bin,
              slotType: locSource.slotType,
            },
          });
          await (session ? batch.save({ session }) : batch.save());
        }

        if (locSource.slotType === 'MAIN') {
          await this.upsertOccupiedMainLocation(item.medicineId, locSource, session, 'GRN Approve');
        }

        // Chỉ cộng vào Medicine.stock khả dụng nếu lô ở trạng thái ACTIVE (không cộng lô EXPIRED)
        if (batch.status === 'ACTIVE') {
          const updateMed = this.medicineModel.updateOne(
            { _id: item.medicineId },
            { $inc: { stock: acceptedQty }, $set: { status: 'In Stock' } },
          );
          if (session) updateMed.session(session);
          await updateMed.exec();
        }

        const medQ = this.medicineModel.findById(item.medicineId);
        if (session) medQ.session(session);
        const medicine = await medQ.exec();

        transactionLogs.push({
          type: "GRN_IMPORT",
          medicineId: item.medicineId,
          medicineName: medicine ? medicine.name : "Unknown",
          batchNo: item.batchNo,
          quantityChange: acceptedQty,
          stockBefore,
          stockAfter: stockBefore + acceptedQty,
          referenceType: "GRN",
          referenceId: grn._id.toString(),
          performedBy: grn.receivedBy || "Quản Lý",
          notes: `Nhập kho thực tế từ PO ${po._id.toString().substring(18).toUpperCase()}`,
        });
      }

      // Công nợ phải trả tính theo số lượng thực nhận
      grn.totalAmount = grn.items.reduce(
        (sum, item) => sum + (Number(item.actualQty) || 0) * (Number(item.unitPrice) || 0),
        0,
      );

      for (const log of transactionLogs) {
        const doc = new this.txnModel(log);
        await (session ? doc.save({ session }) : doc.save());
      }

      const allFullyReceived = po.items.every(
        (item) => (item.receivedQuantity || 0) >= item.quantity,
      );
      po.status = allFullyReceived ? "COMPLETED" : "PARTIAL_RECEIVED";
      await (session ? po.save({ session }) : po.save());

      grn.status = "COMPLETED";
      if (discrepancyReason) {
        grn.discrepancyReason = discrepancyReason;
      }
      await (session ? grn.save({ session }) : grn.save());

      const inspUpdate = this.inspectionModel.updateMany(
        {
          grnId: grn._id.toString(),
          status: { $in: ["PENDING_VERIFICATION", "WAITING"] },
        },
        {
          $set: {
            status: "APPROVE",
            approvedBy: grn.receivedBy || "Hệ thống",
          },
        },
      );
      if (session) inspUpdate.session(session);
      await inspUpdate.exec();

      return { grn, po, warnings, alreadyCompleted: false };
    };

    let approveResult: { grn: any; po: any; warnings: string[]; alreadyCompleted: boolean };
    try {
      approveResult = await this.grnModel.db.transaction(async (session) => {
        return await executeApproveGrnNote(session);
      });
    } catch (txError: any) {
      const msg = txError?.message || '';
      if (msg.includes('replica set') || msg.includes('Transactions are not supported') || msg.includes('Transaction numbers are only allowed')) {
        this.logger.warn(`MongoDB standalone mode: ${msg}. Thực thi duyệt GRN không transaction.`);
        approveResult = await executeApproveGrnNote(null);
      } else {
        throw txError;
      }
    }

    const { grn, po, warnings, alreadyCompleted } = approveResult;
    if (alreadyCompleted) {
      return {
        success: true,
        message: "Tài liệu tiếp nhận này đã được phê duyệt hoàn tất từ trước",
        data: grn,
      };
    }

    // Ghi nhận công nợ nhà cung cấp ngoài transaction MongoDB sau khi đã chốt kho thành công
    if (po?.paymentType === "CREDIT" && Number(grn.totalAmount || 0) > 0) {
      try {
        await sendKafkaMessage(
          this.supplierClient,
          "supplier.credit.record_grn",
          {
            supplierId: po.supplierId,
            grnId: grn._id.toString(),
            amount: grn.totalAmount,
            performedBy: grn.receivedBy || "Quản Lý",
          },
        );
      } catch (err: any) {
        this.logger.error(`Error recording GRN credit: ${err.message}`);
      }
    }

    // Tự động liên thông CSDL Dược Quốc gia (Stock-In Hook theo QĐ 232)
    try {
      let targetBranch = grn.branchId || (po as any)?.branchId;
      if (!targetBranch && po?.linkedPrIds && po.linkedPrIds.length > 0) {
        const pr = await this.prModel.findById(po.linkedPrIds[0]).lean().exec();
        if (pr?.branchId) {
          targetBranch = pr.branchId;
        }
      }
      if (!targetBranch) {
        targetBranch = 'CENTRAL_WH';
      }

      if (!targetBranch) {
        this.logger.error(`[CSDL Dược] Không thể liên thông phiếu nhập ${grn._id}: Không tìm thấy thông tin chi nhánh tiếp nhận!`);
        grn.nationalSyncStatus = 'FAILED';
        grn.nationalSyncMessage = 'Không thể liên thông CSDL Dược: Phiếu nhập kho thiếu thông tin chi nhánh tiếp nhận';
        await grn.save();
      } else {
        const gppSync = await this.nationalPharmaService.syncGoodsReceipt(grn, targetBranch);
        grn.nationalFacilityCode = gppSync.facilityCode;
        grn.nationalSyncCode = gppSync.syncCode;
        grn.nationalSyncStatus = gppSync.syncStatus;
        grn.nationalSyncedAt = gppSync.syncedAt;
        grn.nationalSyncMessage = gppSync.message;
        await grn.save();
      }
    } catch (gppErr: any) {
      this.logger.warn(`[CSDL Dược GRN Sync Warning] ${gppErr.message}`);
    }

    return {
      success: true,
      message: `Duyệt nhập kho thành công. Trạng thái phiếu: COMPLETED. Trạng thái PO: ${po.status}`,
      data: grn,
      poStatus: po.status,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  async rejectGoodsReceiptNote(
    receiptId: string,
    action: string,
    reason: string,
  ) {
    this.logger.log(
      `Rejecting Goods Receipt Note ${receiptId} with action ${action}. Reason: ${reason}`,
    );

    const grn = await this.grnModel.findById(receiptId).exec();
    if (!grn) {
      throw new RpcException({
        message: `Không tìm thấy tài liệu tiếp nhận: ${receiptId}`,
      });
    }

    if (grn.status !== "PENDING_APPROVAL") {
      throw new RpcException({
        message: `Tài liệu tiếp nhận đang ở trạng thái "${grn.status}", không thể từ chối (yêu cầu PENDING_APPROVAL)`,
      });
    }

    if (action === "reinspect") {
      grn.status = "INSPECTING";
      // Reset items verification status so they can check again on mobile
      for (const item of grn.items) {
        item.status = "PENDING";
        item.actualQty = undefined;
      }
      await grn.save();
      return {
        success: true,
        message:
          "Đã yêu cầu kiểm đếm lại. Trạng thái phiếu tiếp nhận chuyển về INSPECTING.",
        data: grn,
      };
    } else if (action === "cancel") {
      grn.status = "CANCELLED";
      await grn.save();

      // Revert parent PO status:
      const po = await this.poModel.findById(grn.poId).exec();
      if (po) {
        // If there is any COMPLETED GRN linked to this PO, revert to PARTIAL_RECEIVED. Otherwise, revert to SHIPPING.
        const otherCompletedGrns = await this.grnModel
          .findOne({
            poId: grn.poId,
            status: "COMPLETED",
          })
          .exec();

        if (otherCompletedGrns) {
          po.status = "PARTIAL_RECEIVED";
        } else {
          po.status = "SHIPPING";
        }
        await po.save();
      }

      return {
        success: true,
        message:
          "Đã hủy bỏ phiên tiếp nhận hàng. Trạng thái phiếu tiếp nhận chuyển về CANCELLED.",
        data: grn,
      };
    } else {
      throw new RpcException({
        message: `Hành động từ chối "${action}" không hợp lệ. Chỉ chấp nhận reinspect hoặc cancel.`,
      });
    }
  }

  async updateGoodsReceiptNote(id: string, data: any) {
    this.logger.log(
      `Updating Goods Receipt Note (Receiving Document) ${id} in DRAFT/INSPECTING state`,
    );
    const grn = await this.grnModel.findById(id).exec();
    if (!grn) {
      throw new RpcException({
        message: `Không tìm thấy tài liệu tiếp nhận: ${id}`,
      });
    }
    if (grn.status !== "DRAFT" && grn.status !== "INSPECTING") {
      throw new RpcException({
        message:
          "Chỉ được phép chỉnh sửa tài liệu tiếp nhận khi ở trạng thái DRAFT hoặc INSPECTING",
      });
    }

    // Update items
    if (data.items) {
      for (const item of data.items) {
        const grnItem = grn.items.find((i) => i.medicineId === item.medicineId);
        if (grnItem) {
          if (item.batchNo !== undefined) grnItem.batchNo = item.batchNo;
          if (item.expDate !== undefined)
            grnItem.expDate = new Date(item.expDate);
          if (item.quantity !== undefined) grnItem.quantity = item.quantity;
        }
      }
    }

    // Recalculate totalAmount
    let totalAmount = 0;
    for (const item of grn.items) {
      totalAmount += item.quantity * item.unitPrice;
    }
    grn.totalAmount = totalAmount;

    await grn.save();
    return {
      success: true,
      message: "Cập nhật tài liệu tiếp nhận thành công",
      data: grn,
    };
  }

  // ===========================================================================================
  // QUERY METHODS
  // ===========================================================================================

  // Lấy danh sách đơn đặt hàng PO (hỗ trợ lọc status đơn lẻ hoặc dạng chuỗi comma-separated, phân trang tối đa 100)
  async listPurchaseOrders(query: any = {}) {
    const filter: any = {};
    if (query.status) {
      if (typeof query.status === 'string' && query.status.includes(',')) {
        filter.status = { $in: query.status.split(',').map((s: string) => s.trim()) };
      } else if (Array.isArray(query.status)) {
        filter.status = { $in: query.status };
      } else {
        filter.status = query.status;
      }
    }
    // Giới hạn phân trang tối ưu Kafka payload
    const rawPage = Number(query.page);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const rawLimit = Number(query.limit);
    const limit = Math.min(Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 20), 100);
    const skip = Math.max(0, (page - 1) * limit);
    return this.poModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
  }

  async getPurchaseOrderById(id: string) {
    if (!id) return null;
    let cleanId = String(id).trim();

    // 1. Tự động bóc tách ID nếu quét phải đường link Web (URL deep link)
    if (cleanId.includes('poId=')) {
      const match = cleanId.match(/poId=([a-zA-Z0-9_-]+)/);
      if (match) cleanId = match[1];
    } else if (cleanId.includes('grnId=')) {
      const match = cleanId.match(/grnId=([a-zA-Z0-9_-]+)/);
      if (match) cleanId = match[1];
    }

    cleanId = cleanId.replace(/^[#:\s]+/, '').trim();
    if (!cleanId) return null;

    // Chuẩn hóa loại bỏ tiền tố PO (ví dụ: PO-A064C2 -> A064C2)
    const rawWithoutPo = cleanId.replace(/^PO[-_:\s]*/i, '').trim();

    // 2. Tìm theo ObjectId hợp lệ (cả cleanId và rawWithoutPo)
    if (isValidObjectId(cleanId)) {
      try {
        const po = await this.poModel.findById(cleanId).lean().exec();
        if (po) return po;
      } catch (_) {}
    }
    if (rawWithoutPo && rawWithoutPo !== cleanId && isValidObjectId(rawWithoutPo)) {
      try {
        const po = await this.poModel.findById(rawWithoutPo).lean().exec();
        if (po) return po;
      } catch (_) {}
    }

    // 3. Tìm theo poCode khớp chính xác hoặc không phân biệt hoa thường
    try {
      const escapedClean = cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedRaw = rawWithoutPo ? rawWithoutPo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
      const codeRegex = escapedRaw
        ? `^(${escapedClean}|PO-${escapedRaw}|${escapedRaw})$`
        : `^${escapedClean}$`;

      const poByCode = await this.poModel.findOne({
        $or: [
          { poCode: { $regex: codeRegex, $options: 'i' } },
          { poCode: cleanId },
          { poCode: `PO-${cleanId}` },
          { poCode: `#${cleanId}` },
          ...(rawWithoutPo ? [{ poCode: rawWithoutPo }, { poCode: `PO-${rawWithoutPo}` }] : []),
        ],
      }).sort({ createdAt: -1, _id: -1 }).lean().exec();

      if (poByCode) return poByCode;
    } catch (_) {}

    // 4. Tra cứu hậu tố QR ngay trên MongoDB, hỗ trợ cả mã hex _id rút gọn 6 ký tự hoặc hậu tố poCode
    const targetSuffix = (rawWithoutPo && rawWithoutPo.length >= 4) ? rawWithoutPo : (cleanId.length >= 4 ? cleanId : '');
    if (targetSuffix) {
      const escapedTarget = targetSuffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const orConditions: any[] = [
        { poCode: { $regex: `${escapedTarget}$`, $options: 'i' } },
        { poCode: { $regex: cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', $options: 'i' } },
      ];

      // Nếu targetSuffix là chuỗi hex hợp lệ, tra cứu hậu tố trên _id của MongoDB
      if (/^[0-9a-fA-F]+$/.test(targetSuffix)) {
        orConditions.push({
          $expr: {
            $regexMatch: {
              input: { $toString: '$_id' },
              regex: `${targetSuffix}$`,
              options: 'i',
            },
          },
        });
      }

      try {
        const poBySuffix = await this.poModel.findOne({
          $or: orConditions,
        }).sort({ createdAt: -1, _id: -1 }).lean().exec();

        if (poBySuffix) return poBySuffix;
      } catch (_) {}
    }

    return null;
  }

  // Lấy danh sách phiếu nhập kho GRN (hỗ trợ lọc status đơn lẻ hoặc dạng chuỗi comma-separated, phân trang tối đa 100)
  async listGoodsReceiptNotes(query: any = {}): Promise<any> {
    const filter: any = {};
    if (query?.status) {
      if (typeof query.status === 'string' && query.status.includes(',')) {
        filter.status = { $in: query.status.split(',').map((s: string) => s.trim()) };
      } else if (Array.isArray(query.status)) {
        filter.status = { $in: query.status };
      } else {
        filter.status = query.status;
      }
    }
    const rawPage = Number(query?.page);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const rawLimit = Number(query?.limit);
    const limit = Math.min(Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 20), 100);
    const skip = Math.max(0, (page - 1) * limit);
    const grns = await this.grnModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();

    // Fetch POs để gắn thêm poCode, supplierId và tên thuốc (phục vụ hiển thị & xem chi tiết GRN)
    const poIds = [...new Set(grns.map((grn) => grn.poId).filter(Boolean))];
    const pos = await this.poModel
      .find({ _id: { $in: poIds } })
      .lean()
      .exec();
    const poMap = new Map(pos.map((po) => [po._id.toString(), po]));

    // Gom thêm medicineId còn thiếu tên từ bảng medicines
    const missingMedIds = new Set<string>();
    grns.forEach((grn: any) => {
      const po = poMap.get(grn.poId?.toString());
      const poItemNameMap = new Map<string, string>(
        (po?.items || []).map((pi: any) => [String(pi.medicineId), pi.medicineName || ''])
      );
      (grn.items || []).forEach((it: any) => {
        if (!it.medicineName && !poItemNameMap.get(String(it.medicineId)) && isValidObjectId(String(it.medicineId))) {
          missingMedIds.add(String(it.medicineId));
        }
      });
    });
    const extraMeds = missingMedIds.size > 0
      ? await this.medicineModel.find({ _id: { $in: [...missingMedIds] } }, { name: 1, unit: 1 }).lean().exec()
      : [];
    const medInfoMap = new Map<string, any>(extraMeds.map((m: any) => [String(m._id), m]));

    return grns.map((grn: any) => {
      const po = poMap.get(grn.poId?.toString());
      const poItemMap = new Map<string, any>(
        (po?.items || []).map((pi: any) => [String(pi.medicineId), pi])
      );
      const enrichedItems = (grn.items || []).map((it: any) => {
        const medIdStr = String(it.medicineId);
        const poItem = poItemMap.get(medIdStr);
        const medDoc = medInfoMap.get(medIdStr);
        return {
          ...it,
          medicineName: it.medicineName || poItem?.medicineName || medDoc?.name || medIdStr,
          unit: it.unit || poItem?.unit || medDoc?.unit || 'Hộp',
        };
      });
      return {
        ...grn,
        poCode: po ? po.poCode || po._id.toString() : "Unknown",
        supplierId: grn.supplierId || po?.supplierId || undefined,
        supplierName: grn.supplierName || (po as any)?.supplierName || undefined,
        items: enrichedItems,
      };
    });
  }

  async getGoodsReceiptNoteById(id: string) {
    return this.grnModel.findById(id).exec();
  }

  async listInventoryTransactions(query: any = {}) {
    const filter: any = {};
    if (query.type) filter.type = query.type;
    if (query.medicineId) filter.medicineId = query.medicineId;
    if (query.referenceType) filter.referenceType = query.referenceType;
    if (query.batchNo) filter.batchNo = query.batchNo;

    const limit = query.limit ? Number(query.limit) : 50;
    const page = query.page ? Number(query.page) : 1;
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.txnModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.txnModel.countDocuments(filter).exec(),
    ]);

    return { data, total, page, limit };
  }

  async traceLot(batchNo: string) {
    this.logger.log(`Tracing lot: ${batchNo}`);

    // 1. Tìm các lô hàng thực tế ở các chi nhánh
    const batches = await this.batchModel.find({ batchNo }).exec();

    // Lấy tất cả giao dịch liên quan đến lô này
    const txns = await this.txnModel
      .find({ batchNo })
      .sort({ createdAt: 1 })
      .exec();

    if (batches.length === 0 && txns.length === 0) {
      return {
        batchNo,
        medicine: null,
        batches: [],
        origin: null,
        timeline: [],
        message: `Lô thuốc ${batchNo} chưa phát sinh giao dịch hoặc chưa có trên hệ thống.`,
      };
    }

    // Lấy medicineId từ lô hoặc từ txn
    const medicineId =
      batches.length > 0 ? batches[0].medicineId : txns[0]?.medicineId;
    const medicine = medicineId
      ? await this.medicineModel.findById(medicineId).exec()
      : null;

    // 2. Tìm thông tin nguồn gốc từ giao dịch GRN_IMPORT
    const importTxn = txns.find((t) => t.type === "GRN_IMPORT");
    let origin = null;

    if (importTxn && importTxn.referenceId) {
      try {
        const grn = await this.grnModel.findById(importTxn.referenceId).exec();
        if (grn) {
          const po = await this.poModel.findById(grn.poId).exec();
          let supplierName = "Nhà cung cấp không xác định";
          if (po && po.supplierId) {
            try {
              const supplier = await firstValueFrom(
                this.supplierClient.send("supplier.get_by_id", {
                  id: po.supplierId,
                }),
              );
              if (supplier) {
                supplierName =
                  supplier.name || supplier.companyName || supplierName;
              }
            } catch (err) {
              this.logger.error(
                `Error fetching supplier for trace: ${err.message}`,
              );
            }
          }

          const grnItem = grn.items.find(
            (item) =>
              item.medicineId === medicineId && item.batchNo === batchNo,
          );

          origin = {
            grnId: grn._id.toString(),
            poId: grn.poId,
            importDate: (grn as any).createdAt,
            supplierId: po ? po.supplierId : null,
            supplierName,
            importQty: grnItem ? grnItem.actualQty : importTxn.quantityChange,
            importPrice: grnItem ? grnItem.unitPrice : 0,
            receivedBy: grn.receivedBy || "Thủ kho",
          };
        }
      } catch (err) {
        this.logger.error(
          `Error tracing origin for batch ${batchNo}: ${err.message}`,
        );
      }
    }

    // Lấy thông tin chi tiết từng loại thuốc cho các lô
    const medIds = Array.from(
      new Set(batches.map((b) => b.medicineId).filter(Boolean)),
    );
    const medsList =
      medIds.length > 0
        ? await this.medicineModel.find({ _id: { $in: medIds } }).exec()
        : [];
    const medMap = new Map(medsList.map((m) => [m._id.toString(), m]));

    return {
      batchNo,
      medicine: medicine
        ? {
            _id: medicine._id.toString(),
            name: medicine.name,
            sku: (medicine as any).sku || "N/A",
            unit: medicine.unit || "Hộp",
            category: medicine.category || "Chưa phân loại",
          }
        : null,
      batches: batches.map((b) => {
        const m = medMap.get(String(b.medicineId));
        return {
          medicineId: b.medicineId,
          medicineName: m ? m.name : "Dược phẩm",
          sku: m ? (m as any).sku : "N/A",
          unit: m ? m.unit : "Hộp",
          branchId: b.branchId,
          stock: b.stock,
          expDate: b.expDate,
          status: b.status,
        };
      }),
      origin,
      timeline: txns.map((t) => ({
        _id: t._id.toString(),
        type: t.type,
        quantityChange: t.quantityChange,
        stockBefore: t.stockBefore,
        stockAfter: t.stockAfter,
        referenceId: t.referenceId,
        referenceType: t.referenceType,
        performedBy: t.performedBy,
        notes: t.notes,
        createdAt: (t as any).createdAt,
      })),
    };
  }

  // ===========================================================================================
  // BƯỚC 5: LUỒNG CHUYỂN KHO NỘI BỘ (CENTRAL WAREHOUSE TO BRANCH)
  // ===========================================================================================

  /**
   * Tạo phiếu chuyển kho từ Kho Tổng (CENTRAL_WH) gửi đi Chi nhánh
   */
  async createStockTransfer(data: {
    prId: string;
    shippedBy: string;
    fromBranchId?: string;
  }) {
    const fromBranchId = data.fromBranchId || "CENTRAL_WH";
    const sourceName =
      fromBranchId === "CENTRAL_WH" ? "Kho Tổng" : `Chi nhánh ${fromBranchId}`;
    this.logger.log(
      `Creating Stock Transfer for PR: ${data.prId} from source: ${sourceName}`,
    );

    const session = await this.batchModel.db.startSession();
    session.startTransaction();

    try {
      const pr = await this.prModel.findById(data.prId).session(session).exec();
      if (!pr) {
        throw new RpcException({
          message: `Không tìm thấy phiếu yêu cầu PR: ${data.prId}`,
          statusCode: 404,
        });
      }

      if (
        ["APPROVED", "DISPATCH_PENDING", "SHIPPING", "COMPLETED", "REJECTED", "CANCELLED"].includes(
          pr.status,
        )
      ) {
        throw new RpcException({
          message: `Phiếu yêu cầu PR đang ở trạng thái "${pr.status}", không thể tạo phiếu chuyển kho.`,
          statusCode: 409,
        });
      }

      const allocatedItems = [];
      const transactionsToSave = [];
      const touchedLocations: any[] = [];
      const now = new Date();

      // Kiểm định và trừ tồn kho khả dụng tại Kho nguồn (chỉ lấy lô chưa hết hạn)
      for (const item of pr.items) {
        const batches = await this.batchModel
          .find({
            medicineId: item.medicineId,
            branchId: fromBranchId,
            status: "ACTIVE",
            stock: { $gt: 0 },
            expDate: { $gt: now },
          })
          .sort({ expDate: 1 })
          .session(session)
          .exec(); // FEFO: First Expiry First Out

        const totalAvailable = batches.reduce(
          (sum, b) => sum + Math.max(0, Number(b.stock || 0) - Number((b as any).reservedQty || 0)),
          0,
        );
        if (totalAvailable < item.requestedQuantity) {
          throw new RpcException({
            message: `Không đủ tồn kho khả dụng tại ${sourceName} cho thuốc "${item.medicineName}" (Yêu cầu: ${item.requestedQuantity}, Khả dụng: ${totalAvailable})`,
            statusCode: 400,
          });
        }

        let needed = item.requestedQuantity;
        for (const batch of batches) {
          if (needed <= 0) break;
          const avail = Math.max(0, Number(batch.stock || 0) - Number((batch as any).reservedQty || 0));
          if (avail <= 0) continue;
          const deductQty = Math.min(avail, needed);

          const stockBefore = batch.stock;

          // Sử dụng OCC / Atomic Update kiểm tra (stock - reservedQty >= deductQty) chống tranh chấp
          const updatedBatch = await this.batchModel
            .findOneAndUpdate(
              {
                _id: batch._id,
                $expr: {
                  $gte: [{ $subtract: ['$stock', { $ifNull: ['$reservedQty', 0] }] }, deductQty],
                },
              },
              {
                $inc: { stock: -deductQty },
              },
              { new: true, session },
            )
            .exec();

          if (!updatedBatch) {
            throw new RpcException({
              message: `Lỗi tranh chấp tồn kho (Race Condition) khi trừ kho thuốc "${item.medicineName}" tại lô ${batch.batchNo}. Vui lòng thử lại.`,
              statusCode: 409,
            });
          }

          if (fromBranchId === 'CENTRAL_WH' && batch.location) {
            touchedLocations.push(batch.location);
          }

          allocatedItems.push({
            medicineId: item.medicineId,
            medicineName: item.medicineName,
            batchNo: batch.batchNo,
            quantity: deductQty,
            unit: item.unit || "Hộp",
          });

          // Chuẩn bị transaction log (Xuất chuyển kho: âm)
          transactionsToSave.push({
            type: "TRANSFER",
            medicineId: item.medicineId,
            medicineName: item.medicineName,
            batchNo: batch.batchNo,
            quantityChange: -deductQty,
            stockBefore,
            stockAfter: stockBefore - deductQty,
            referenceType: "TRANSFER_OUT",
            performedBy: data.shippedBy || sourceName,
            notes: `Xuất chuyển kho nội bộ từ ${sourceName} đến chi nhánh ${pr.branchName} (${pr.branchId})`,
          });

          needed -= deductQty;
        }
      }

      // Tạo mã chuyển kho ST-YYYYMMDD-XXXX theo múi giờ Việt Nam và số thứ tự lớn nhất
      const dateStr = this.getVietnamDateString();
      const transferCode = await this.generateTransferCode(dateStr, session);

      const transfer = new this.transferModel({
        transferCode,
        prId: pr._id.toString(),
        prCode: pr.prCode,
        fromBranchId: fromBranchId,
        toBranchId: pr.branchId,
        toBranchName: pr.branchName,
        items: allocatedItems,
        status: "SHIPPING",
        shippedBy: data.shippedBy || sourceName,
        shippedAt: new Date(),
      });
      await transfer.save({ session });

      // Lưu các transaction logs với referenceId chính xác
      for (const txn of transactionsToSave) {
        txn.referenceId = transfer._id.toString();
        await new this.txnModel(txn).save({ session });
      }

      // Cập nhật trạng thái PR sang SHIPPING để khớp tab "Đang giao" của warehouse.
      pr.status = "SHIPPING";
      await pr.save({ session });

      // Đồng bộ tồn kho nguồn (medicine.stock cho Kho Tổng hoặc BranchInventory/Balance cho Chi nhánh)
      await this.syncSourceInventoryAfterTransfer(fromBranchId, allocatedItems, session);

      if (fromBranchId === 'CENTRAL_WH' && touchedLocations.length > 0) {
        await syncBinLocationsStatus(this.batchModel, this.locationModel, touchedLocations, session);
      }

      await session.commitTransaction();

      this.supplierClient.emit("broadcast.inventory_updated", {
        event: "TRANSFER_SHIPPED",
        timestamp: new Date().toISOString(),
        transferId: transfer._id.toString(),
        transferCode,
        fromBranchId,
        toBranchId: pr.branchId,
      });

      return {
        success: true,
        message: `Đã xuất kho tại ${sourceName} và tạo phiếu chuyển kho ${transferCode} thành công.`,
        data: transfer,
      };
    } catch (error) {
      await session.abortTransaction();
      this.logger.error(`Error in createStockTransfer: ${error.message}`);
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        message: error.message || "Lỗi hệ thống khi chuyển kho",
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Chi nhánh xác nhận đã nhận hàng (Nhập kho chi nhánh)
   */
  async confirmStockTransferReceipt(data: {
    transferId: string;
    receivedBy: string;
    callerBranchId?: string;
    callerRole?: string;
    traceId?: string;
    inspectionItems?: {
      medicineId: string;
      batchNo: string;
      actualQuantity: number;
    }[];
    inspectionNote?: string;
  }) {
    const traceId = data.traceId || "no-trace-id";
    this.logStockTransfer("RECEIVE_START", {
      traceId,
      transferId: data.transferId,
      receivedBy: data.receivedBy,
    });

    const session = await this.batchModel.db.startSession();
    session.startTransaction();

    try {
      const transfer = await this.transferModel
        .findById(data.transferId)
        .session(session)
        .exec();
      if (!transfer) {
        throw new RpcException({
          message: `Không tìm thấy phiếu chuyển kho: ${data.transferId}`,
          statusCode: 404,
        });
      }

      // Chặn chi nhánh khác xác nhận nhận hàng chuyển kho không thuộc chi nhánh đích
      const isGlobalRole = ["admin", "director", "head_branch", "warehouse"].includes(
        String(data.callerRole || "").toLowerCase(),
      );
      if (
        !isGlobalRole &&
        (data.callerRole || data.callerBranchId) &&
        (!data.callerBranchId ||
          String(transfer.toBranchId || "") !== String(data.callerBranchId))
      ) {
        throw new RpcException({
          statusCode: 403,
          message: "Bạn không có quyền xác nhận nhận hàng chuyển kho của chi nhánh khác.",
        });
      }

      if (transfer.status !== "SHIPPING") {
        throw new RpcException({
          message: `Phiếu chuyển kho đang ở trạng thái "${transfer.status}", không thể xác nhận nhận hàng.`,
          statusCode: 409,
        });
      }

      this.logStockTransfer("RECEIVE_TRANSFER_LOADED", {
        traceId,
        transferId: transfer._id.toString(),
        transferCode: transfer.transferCode,
        fromBranchId: transfer.fromBranchId,
        toBranchId: transfer.toBranchId,
        status: transfer.status,
        itemCount: transfer.items.length,
        totalQuantity: transfer.items.reduce(
          (sum, item) => sum + item.quantity,
          0,
        ),
      });

      const inspectionByItem = new Map(
        (data.inspectionItems || []).map((item) => [
          `${item.medicineId}:${item.batchNo}`,
          Number(item.actualQuantity),
        ]),
      );
      const hasInspection = inspectionByItem.size > 0;

      // Nhập hàng vào kho chi nhánh nhận theo số lượng đã kiểm thực tế.
      for (const item of transfer.items) {
        const inspectionKey = `${item.medicineId}:${item.batchNo}`;
        const receivedQuantity = hasInspection
          ? inspectionByItem.get(inspectionKey)
          : item.quantity;

        if (receivedQuantity === undefined || Number.isNaN(receivedQuantity)) {
          throw new RpcException({
            message: `Thiếu số lượng kiểm hàng cho thuốc ${item.medicineName || item.medicineId}, lô ${item.batchNo}.`,
          });
        }
        if (receivedQuantity < 0 || receivedQuantity > item.quantity) {
          throw new RpcException({
            message: `Số lượng thực nhận của thuốc ${item.medicineName || item.medicineId}, lô ${item.batchNo} không hợp lệ (0-${item.quantity}).`,
          });
        }

        item.receivedQuantity = receivedQuantity;
        item.discrepancyQuantity = receivedQuantity - item.quantity;

        if (receivedQuantity === 0) {
          this.logStockTransfer("TRANSFER_IN_SKIPPED_EMPTY_RECEIPT", {
            traceId,
            transferId: transfer._id.toString(),
            transferCode: transfer.transferCode,
            branchId: transfer.toBranchId,
            medicineId: item.medicineId,
            batchNo: item.batchNo,
            shippedQuantity: item.quantity,
            receivedQuantity,
          });
          continue;
        }

        let branchBatch = await this.batchModel
          .findOne({
            medicineId: item.medicineId,
            branchId: transfer.toBranchId,
            batchNo: item.batchNo,
          })
          .session(session)
          .exec();

        let stockBefore = 0;
        if (branchBatch) {
          stockBefore = branchBatch.stock;

          // Sử dụng Atomic update để tăng tồn kho an toàn
          const updatedBranchBatch = await this.batchModel
            .findOneAndUpdate(
              {
                _id: branchBatch._id,
              },
              {
                $inc: { stock: receivedQuantity },
              },
              { new: true, session },
            )
            .exec();

          if (!updatedBranchBatch) {
            throw new RpcException({
              message: `Lỗi cập nhật tồn kho chi nhánh cho thuốc ${item.medicineName}`,
            });
          }

          this.logStockTransfer("TRANSFER_IN_STAGED", {
            traceId,
            transferId: transfer._id.toString(),
            transferCode: transfer.transferCode,
            branchId: transfer.toBranchId,
            medicineId: item.medicineId,
            batchNo: item.batchNo,
            quantityChange: receivedQuantity,
            stockBefore,
            stockAfter: updatedBranchBatch.stock,
            shippedQuantity: item.quantity,
            receivedQuantity,
            batchCreated: false,
          });
        } else {
          // Tìm lô tương ứng tại Kho Tổng (hoặc bất kỳ kho nào trước đó) để clone expDate
          const origBatch = await this.batchModel
            .findOne({
              medicineId: item.medicineId,
              batchNo: item.batchNo,
            })
            .session(session)
            .exec();

          const newBatchObj = new this.batchModel({
            medicineId: item.medicineId,
            branchId: transfer.toBranchId,
            batchNo: item.batchNo,
            expDate: origBatch
              ? origBatch.expDate
              : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
            stock: receivedQuantity,
            status: "ACTIVE",
          });
          await newBatchObj.save({ session });

          this.logStockTransfer("TRANSFER_IN_STAGED", {
            traceId,
            transferId: transfer._id.toString(),
            transferCode: transfer.transferCode,
            branchId: transfer.toBranchId,
            medicineId: item.medicineId,
            batchNo: item.batchNo,
            quantityChange: receivedQuantity,
            stockBefore: 0,
            stockAfter: receivedQuantity,
            shippedQuantity: item.quantity,
            receivedQuantity,
            batchCreated: true,
          });
        }

        // =========================================================================
        // KIẾN TRÚC PHÂN TÁCH KHO VẬT LÝ (Physical Warehouse Separation - Phương án 2)
        // Lưu trữ độc lập vào collection branch_inventories & branch_stock_balances
        // =========================================================================
        if (transfer.toBranchId !== "CENTRAL_WH") {
          const branchInvItem = await this.branchInvModel
            .findOne({
              branchId: transfer.toBranchId,
              medicineId: item.medicineId,
              batchNo: item.batchNo,
            })
            .session(session)
            .exec();

          if (branchInvItem) {
            await this.branchInvModel
              .findOneAndUpdate(
                { _id: branchInvItem._id },
                {
                  $inc: { stock: receivedQuantity },
                },
                { new: true, session },
              )
              .exec();
          } else {
            const origBatch = await this.batchModel
              .findOne({
                medicineId: item.medicineId,
                batchNo: item.batchNo,
              })
              .session(session)
              .exec();

            await new this.branchInvModel({
              branchId: transfer.toBranchId,
              medicineId: item.medicineId,
              batchNo: item.batchNo,
              expDate: origBatch
                ? origBatch.expDate
                : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
              stock: receivedQuantity,
              importPrice: origBatch ? origBatch.importPrice : 0,
              status: "ACTIVE",
            }).save({ session });
          }

          // Cập nhật bảng số dư Single Source of Truth của chi nhánh
          await this.balanceModel
            .findOneAndUpdate(
              { branchId: transfer.toBranchId, medicineId: item.medicineId },
              {
                $inc: { totalStock: receivedQuantity },
                $set: { status: "IN_STOCK", lastSyncedAt: new Date() },
              },
              { upsert: true, new: true, session },
            )
            .exec();
        }

        // Log transaction (Nhập chuyển kho: dương)
        await new this.txnModel({
          type: "TRANSFER",
          medicineId: item.medicineId,
          medicineName: item.medicineName,
          batchNo: item.batchNo,
          quantityChange: receivedQuantity,
          stockBefore,
          stockAfter: stockBefore + receivedQuantity,
          referenceId: transfer._id.toString(),
          referenceType: "TRANSFER_IN",
          performedBy: data.receivedBy || "Quản lý Chi Nhánh",
          notes: `Nhập kho chuyển nội bộ nhận từ ${transfer.fromBranchId === "CENTRAL_WH" ? "Kho Tổng" : `Chi nhánh ${transfer.fromBranchId}`} (Phiếu chuyển: ${transfer.transferCode}, thực nhận: ${receivedQuantity}/${item.quantity})`,
        }).save({ session });
      }

      // Cập nhật trạng thái phiếu chuyển kho
      transfer.status = "DELIVERED";
      transfer.receivedBy = data.receivedBy;
      transfer.receivedAt = new Date();
      transfer.notes = [
        transfer.notes,
        data.inspectionNote ? `Kiểm hàng: ${data.inspectionNote}` : undefined,
      ]
        .filter(Boolean)
        .join("\n");
      await transfer.save({ session });

      if (transfer.prId && transfer.prId !== "DIRECT") {
        await this.prModel
          .findByIdAndUpdate(
            transfer.prId,
            { status: "COMPLETED" },
            { session },
          )
          .exec();
      }

      await session.commitTransaction();

      this.logStockTransfer("RECEIVE_COMMIT", {
        traceId,
        transferId: transfer._id.toString(),
        transferCode: transfer.transferCode,
        fromBranchId: transfer.fromBranchId,
        toBranchId: transfer.toBranchId,
        status: transfer.status,
        totalQuantity: transfer.items.reduce(
          (sum, item) => sum + (item.receivedQuantity ?? item.quantity),
          0,
        ),
      });

      this.supplierClient.emit("broadcast.inventory_updated", {
        event: "TRANSFER_DELIVERED",
        timestamp: new Date().toISOString(),
        transferId: transfer._id.toString(),
        transferCode: transfer.transferCode,
        fromBranchId: transfer.fromBranchId,
        toBranchId: transfer.toBranchId,
      });

      return {
        success: true,
        message: `Đã xác nhận nhận hàng thành công. Tồn kho chi nhánh ${transfer.toBranchName} đã được cập nhật.`,
        data: transfer,
      };
    } catch (error) {
      await session.abortTransaction();
      this.logStockTransferError(
        "RECEIVE_ROLLBACK",
        {
          traceId,
          transferId: data.transferId,
        },
        error,
      );
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        message: error.message || "Lỗi hệ thống khi xác nhận nhận chuyển kho",
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Danh sách phiếu chuyển kho
   */
  async listStockTransfers(query: any = {}) {
    const filter: any = {};
    if (query.status) filter.status = query.status;
    if (query.toBranchId) filter.toBranchId = query.toBranchId;
    // Giới hạn số lượng bản ghi trả về qua Kafka để tránh vượt quá hạn mức 1MB message size
    const limit = Math.min(Math.max(1, Number(query.limit) || 50), 100);
    return this.transferModel.find(filter).sort({ createdAt: -1 }).limit(limit).lean().exec();
  }

  /**
   * Chi tiết phiếu chuyển kho theo ID
   */
  async getStockTransferById(id: string) {
    const transfer = await this.transferModel.findById(id).exec();
    if (!transfer) {
      throw new RpcException({
        message: `Không tìm thấy phiếu chuyển kho: ${id}`,
      });
    }
    return transfer;
  }

  async getImportExportReport(query: { startDate?: string; endDate?: string }) {
    this.logger.log(
      `Generating Import/Export/Current Stock Report. Range: ${query.startDate} to ${query.endDate}`,
    );

    const start = query.startDate
      ? new Date(query.startDate)
      : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const end = query.endDate ? new Date(query.endDate) : new Date();

    const medicines = await this.medicineModel
      .find()
      .select("name unit price category")
      .lean()
      .exec();

    const batches = await this.batchModel
      .find()
      .select("medicineId stock")
      .lean()
      .exec();
    const currentStockByMedicine = new Map<string, number>();
    for (const batch of batches) {
      const current = currentStockByMedicine.get(batch.medicineId) || 0;
      currentStockByMedicine.set(batch.medicineId, current + batch.stock);
    }

    const transactionsInPeriod = await this.txnModel
      .find({
        createdAt: { $gte: start, $lte: end },
      })
      .select("medicineId type quantityChange")
      .lean()
      .exec();

    const transactionsToNow = await this.txnModel
      .find({
        createdAt: { $gte: start },
      })
      .select("medicineId quantityChange")
      .lean()
      .exec();

    const backtrackOffset = new Map<string, number>();
    for (const txn of transactionsToNow) {
      const offset = backtrackOffset.get(txn.medicineId) || 0;
      backtrackOffset.set(txn.medicineId, offset + txn.quantityChange);
    }

    const periodImports = new Map<string, number>();
    const periodExports = new Map<string, number>();

    for (const txn of transactionsInPeriod) {
      if (txn.quantityChange > 0) {
        const imp = periodImports.get(txn.medicineId) || 0;
        periodImports.set(txn.medicineId, imp + txn.quantityChange);
      } else if (txn.quantityChange < 0) {
        const exp = periodExports.get(txn.medicineId) || 0;
        periodExports.set(txn.medicineId, exp + Math.abs(txn.quantityChange));
      }
    }

    const report = medicines.map((med) => {
      const medId = med._id.toString();
      const current = currentStockByMedicine.get(medId) || 0;
      const offset = backtrackOffset.get(medId) || 0;

      const opening = current - offset;

      const imported = periodImports.get(medId) || 0;
      const exported = periodExports.get(medId) || 0;

      const closing = opening + imported - exported;

      return {
        medicineId: medId,
        medicineName: med.name,
        category: med.category || "Chưa phân loại",
        unit: med.unit || "Hộp",
        price: med.price || 0,
        openingStock: opening >= 0 ? opening : 0,
        imported,
        exported,
        closingStock: closing >= 0 ? closing : 0,
        currentStock: current,
      };
    });

    return report;
  }

  async calculateSafeStock(
    medicineId: string,
    branchId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<{
    safetyStock: number;
    currentStock: number;
    reorderPoint: number;
  }> {
    const periodDays = Math.max(
      1,
      (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24),
    );

    // 1. Get batches for this branch (tính theo tồn khả dụng = stock - reservedQty)
    const branchBatches = await this.batchModel
      .find({ medicineId, branchId, status: "ACTIVE" })
      .exec();
    const currentStock = branchBatches.reduce(
      (sum, b) => sum + Math.max(0, Number(b.stock || 0) - Number((b as any).reservedQty || 0)),
      0,
    );
    const batchNos = branchBatches.map((b) => b.batchNo);

    // 2. Query transactions for these batches
    const exportTxns = await this.txnModel
      .find({
        medicineId,
        batchNo: { $in: batchNos },
        type: { $in: ["SALE_EXPORT", "DISPOSE"] },
        createdAt: { $gte: startDate, $lte: endDate },
      })
      .exec();

    const totalExported = exportTxns.reduce(
      (sum, t) => sum + Math.abs(t.quantityChange),
      0,
    );
    const avgDailyDemand = totalExported / periodDays;

    // Daily demand deviation
    const demandByDay: Record<string, number> = {};
    exportTxns.forEach((t) => {
      if (t.createdAt) {
        const day = new Date(t.createdAt).toISOString().split("T")[0];
        demandByDay[day] = (demandByDay[day] || 0) + Math.abs(t.quantityChange);
      }
    });

    // Populate 0s for missing days
    const dailyDemands: number[] = [];
    const tempDate = new Date(startDate);
    while (tempDate <= endDate) {
      const dayStr = tempDate.toISOString().split("T")[0];
      dailyDemands.push(demandByDay[dayStr] || 0);
      tempDate.setDate(tempDate.getDate() + 1);
    }

    // stdDev of demand
    let stdDevDemand = 0;
    if (dailyDemands.length > 0) {
      const variance =
        dailyDemands.reduce(
          (sum, val) => sum + Math.pow(val - avgDailyDemand, 2),
          0,
        ) / dailyDemands.length;
      stdDevDemand = Math.sqrt(variance);
    }

    // 3. Lead time (PO to GRN)
    // Find completed POs containing this medicine
    const completedPOs = await this.poModel
      .find({
        status: "COMPLETED",
        "items.medicineId": medicineId,
        createdAt: { $gte: startDate, $lte: endDate },
      })
      .exec();

    const poIds = completedPOs.map((po) => po._id.toString());
    const grns = await this.grnModel
      .find({
        poId: { $in: poIds },
        status: "COMPLETED",
      })
      .exec();

    const leadTimes: number[] = [];
    completedPOs.forEach((po) => {
      const grn = grns.find((g) => g.poId === po._id.toString());
      if (grn) {
        const diffDays =
          (new Date(grn.createdAt).getTime() -
            new Date(po.createdAt).getTime()) /
          (1000 * 60 * 60 * 24);
        leadTimes.push(diffDays);
      }
    });

    const avgLeadTime =
      leadTimes.length > 0
        ? leadTimes.reduce((a, b) => a + b, 0) / leadTimes.length
        : 7; // default 7 days

    let stdDevLeadTime = 1.5; // default stdDev for lead time
    if (leadTimes.length > 0) {
      const meanLt = avgLeadTime;
      const varianceLt =
        leadTimes.reduce((sum, val) => sum + Math.pow(val - meanLt, 2), 0) /
        leadTimes.length;
      stdDevLeadTime = Math.sqrt(varianceLt);
    }

    const Z = 1.65; // 95% service level
    // SS = Z * sqrt( LT * stdDevDemand^2 + avgDailyDemand^2 * stdDevLeadTime^2 )
    const safetyStock =
      Z *
      Math.sqrt(
        avgLeadTime * Math.pow(stdDevDemand, 2) +
          Math.pow(avgDailyDemand, 2) * Math.pow(stdDevLeadTime, 2),
      );

    const reorderPoint = avgDailyDemand * avgLeadTime + safetyStock;

    return {
      safetyStock: Math.ceil(safetyStock) || 10,
      currentStock,
      reorderPoint: Math.ceil(reorderPoint) || 20,
    };
  }

  async recommendStockTransfer(data: {
    medicineId: string;
    toBranchId: string;
    quantity: number;
  }) {
    const { medicineId, toBranchId, quantity } = data;
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(endDate.getDate() - 30); // 30 days history

    // Get all distinct branchIds from MedicineBatch
    const distinctBranches = await this.batchModel
      .distinct("branchId", { medicineId })
      .exec();

    const recommendations = [];

    for (const fromBranchId of distinctBranches) {
      if (fromBranchId === toBranchId) continue;

      // Calculate safe stock and current stock for this source branch
      const info = await this.calculateSafeStock(
        medicineId,
        fromBranchId,
        startDate,
        endDate,
      );

      // Surplus is currentStock - safetyStock
      const surplus = Math.max(0, info.currentStock - info.safetyStock);

      if (surplus > 0 || fromBranchId === "CENTRAL_WH") {
        const actualSurplus =
          fromBranchId === "CENTRAL_WH" ? info.currentStock : surplus;
        if (actualSurplus > 0) {
          recommendations.push({
            branchId: fromBranchId,
            branchName:
              fromBranchId === "CENTRAL_WH"
                ? "Kho Tổng"
                : `Chi nhánh ${fromBranchId}`,
            currentStock: info.currentStock,
            safetyStock: fromBranchId === "CENTRAL_WH" ? 0 : info.safetyStock,
            surplus: actualSurplus,
          });
        }
      }
    }

    // Sort by: Kho Tổng always goes first if it has stock, then by surplus descending
    recommendations.sort((a, b) => {
      if (a.branchId === "CENTRAL_WH") return -1;
      if (b.branchId === "CENTRAL_WH") return 1;
      return b.surplus - a.surplus;
    });

    // Calculate how much we should allocate from each branch
    let remaining = quantity;
    const finalAllocation = [];

    for (const rec of recommendations) {
      if (remaining <= 0) break;
      const allocQty = Math.min(rec.surplus, remaining);
      if (allocQty > 0) {
        finalAllocation.push({
          ...rec,
          suggestedQty: allocQty,
        });
        remaining -= allocQty;
      }
    }

    return {
      medicineId,
      toBranchId,
      requestedQuantity: quantity,
      allocatedQuantity: quantity - remaining,
      shortfall: remaining,
      recommendations: finalAllocation,
    };
  }

  /**
   * Tạo phiếu chuyển kho liên chi nhánh trực tiếp (Direct Branch-to-Branch Stock Transfer)
   */
  async createDirectStockTransfer(data: {
    fromBranchId: string;
    toBranchId: string;
    toBranchName: string;
    shippedBy: string;
    items: {
      medicineId: string;
      medicineName: string;
      quantity: number;
      unit?: string;
    }[];
    traceId?: string;
  }) {
    const traceId = data.traceId || "no-trace-id";
    const fromBranchId = data.fromBranchId;
    const sourceName =
      fromBranchId === "CENTRAL_WH" ? "Kho Tổng" : `Chi nhánh ${fromBranchId}`;

    if (fromBranchId === data.toBranchId) {
      throw new RpcException({
        message: "Kho nguồn và kho đích phải khác nhau.",
      });
    }

    this.logStockTransfer("DIRECT_START", {
      traceId,
      fromBranchId,
      toBranchId: data.toBranchId,
      itemCount: data.items?.length || 0,
      totalQuantity: (data.items || []).reduce(
        (sum, item) => sum + Number(item.quantity || 0),
        0,
      ),
      shippedBy: data.shippedBy,
    });

    const session = await this.batchModel.db.startSession();
    session.startTransaction();

    try {
      const allocatedItems = [];
      const transactionsToSave = [];
      const touchedLocations: any[] = [];
      const now = new Date();

      // Kiểm định và trừ tồn kho khả dụng (stock - reservedQty) tại Kho nguồn, bỏ qua lô đã quá hạn
      for (const item of data.items) {
        const batches = await this.batchModel
          .find({
            medicineId: item.medicineId,
            branchId: fromBranchId,
            status: "ACTIVE",
            stock: { $gt: 0 },
            expDate: { $gt: now },
          })
          .sort({ expDate: 1 })
          .session(session)
          .exec(); // FEFO: First Expiry First Out

        const totalAvailable = batches.reduce(
          (sum, b) => sum + Math.max(0, Number(b.stock || 0) - Math.max(0, Number((b as any).reservedQty || 0))),
          0,
        );
        this.logStockTransfer("DIRECT_STOCK_CHECK", {
          traceId,
          fromBranchId,
          toBranchId: data.toBranchId,
          medicineId: item.medicineId,
          requestedQuantity: item.quantity,
          availableQuantity: totalAvailable,
          activeBatchCount: batches.length,
        });

        if (totalAvailable < item.quantity) {
          throw new RpcException({
            statusCode: 400,
            message: `Không đủ tồn kho khả dụng tại ${sourceName} cho thuốc "${item.medicineName || item.medicineId}" (Yêu cầu: ${item.quantity}, Khả dụng: ${totalAvailable})`,
          });
        }

        let needed = item.quantity;
        for (const batch of batches) {
          if (needed <= 0) break;
          const avail = Math.max(0, Number(batch.stock || 0) - Math.max(0, Number((batch as any).reservedQty || 0)));
          if (avail <= 0) continue;
          const deductQty = Math.min(avail, needed);

          const stockBefore = batch.stock;

          // Sử dụng OCC / Atomic Update kiểm tra (stock - reservedQty >= deductQty) chống tranh chấp với giữ chỗ Tote
          const updatedBatch = await this.batchModel
            .findOneAndUpdate(
              {
                _id: batch._id,
                $expr: {
                  $gte: [{ $subtract: ['$stock', { $ifNull: ['$reservedQty', 0] }] }, deductQty],
                },
              },
              {
                $inc: { stock: -deductQty },
              },
              { new: true, session },
            )
            .exec();

          if (!updatedBatch) {
            throw new RpcException({
              message: `Lỗi tranh chấp tồn kho (Race Condition) khi trừ kho thuốc "${item.medicineName || item.medicineId}" tại lô ${batch.batchNo}. Vui lòng thử lại.`,
            });
          }

          if (fromBranchId === 'CENTRAL_WH' && batch.location) {
            touchedLocations.push(batch.location);
          }

          this.logStockTransfer("TRANSFER_OUT_STAGED", {
            traceId,
            fromBranchId,
            toBranchId: data.toBranchId,
            medicineId: item.medicineId,
            batchNo: batch.batchNo,
            quantityChange: -deductQty,
            stockBefore,
            stockAfter: updatedBatch.stock,
          });

          allocatedItems.push({
            medicineId: item.medicineId,
            medicineName: item.medicineName || "",
            batchNo: batch.batchNo,
            quantity: deductQty,
            unit: item.unit || "Hộp",
          });

          // Chuẩn bị transaction log (Xuất chuyển kho: âm)
          transactionsToSave.push({
            type: "TRANSFER",
            medicineId: item.medicineId,
            medicineName: item.medicineName || "",
            batchNo: batch.batchNo,
            quantityChange: -deductQty,
            stockBefore,
            stockAfter: stockBefore - deductQty,
            referenceType: "TRANSFER_OUT",
            performedBy: data.shippedBy || sourceName,
            notes: `Xuất chuyển kho liên chi nhánh trực tiếp từ ${sourceName} đến chi nhánh ${data.toBranchName}`,
          });

          needed -= deductQty;
        }
      }

      // Tạo mã chuyển kho ST-YYYYMMDD-XXXX theo múi giờ Việt Nam và số thứ tự lớn nhất
      const dateStr = this.getVietnamDateString();
      const transferCode = await this.generateTransferCode(dateStr, session);

      const transfer = new this.transferModel({
        transferCode,
        prId: "DIRECT",
        prCode: "DIRECT",
        fromBranchId: fromBranchId,
        toBranchId: data.toBranchId,
        toBranchName: data.toBranchName,
        items: allocatedItems,
        status: "SHIPPING",
        shippedBy: data.shippedBy || sourceName,
        shippedAt: new Date(),
      });
      await transfer.save({ session });

      // Lưu các transaction logs với referenceId chính xác
      for (const txn of transactionsToSave) {
        txn.referenceId = transfer._id.toString();
        await new this.txnModel(txn).save({ session });
      }

      // Đồng bộ tồn kho nguồn (medicine.stock cho Kho Tổng hoặc BranchInventory/Balance cho Chi nhánh)
      await this.syncSourceInventoryAfterTransfer(fromBranchId, allocatedItems, session);

      if (fromBranchId === 'CENTRAL_WH' && touchedLocations.length > 0) {
        await syncBinLocationsStatus(this.batchModel, this.locationModel, touchedLocations, session);
      }

      await session.commitTransaction();

      this.logStockTransfer("DIRECT_COMMIT", {
        traceId,
        transferId: transfer._id.toString(),
        transferCode,
        fromBranchId,
        toBranchId: data.toBranchId,
        status: transfer.status,
        itemCount: allocatedItems.length,
        totalQuantity: allocatedItems.reduce(
          (sum, item) => sum + item.quantity,
          0,
        ),
      });

      this.supplierClient.emit("broadcast.inventory_updated", {
        event: "TRANSFER_SHIPPED",
        timestamp: new Date().toISOString(),
        transferId: transfer._id.toString(),
        transferCode,
        fromBranchId,
        toBranchId: data.toBranchId,
      });

      return {
        success: true,
        message: `Đã xuất chuyển kho từ ${sourceName} đến ${data.toBranchName}. Chi nhánh nhận cần kiểm hàng trước khi nhập kho phiếu ${transferCode}.`,
        data: transfer,
      };
    } catch (error) {
      await session.abortTransaction();
      this.logStockTransferError(
        "DIRECT_ROLLBACK",
        {
          traceId,
          fromBranchId,
          toBranchId: data.toBranchId,
        },
        error,
      );
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        message: error.message || "Lỗi hệ thống khi chuyển kho trực tiếp",
      });
    } finally {
      session.endSession();
    }
  }

  // ===========================================================================================
  // BƯỚC 3, 4, 5, 6: NHẬP KHO & KIỂM ĐẾM BẰNG AI
  // ===========================================================================================

  async createInspectionRecord(grnId: string, inspectedBy: string) {
    const grn = await this.grnModel.findById(grnId).exec();
    if (!grn) throw new RpcException({ message: "GRN không tồn tại" });

    if (grn.status !== "INSPECTING") {
      throw new RpcException({
        message: `GRN đang ở trạng thái ${grn.status}, không thể mở phiên kiểm đếm`,
      });
    }

    const existingRecord = await this.inspectionModel
      .findOne({
        grnId,
        status: { $in: ["PENDING_VERIFICATION", "WAITING"] },
      })
      .exec();
    if (existingRecord) {
      return {
        success: true,
        message: "Tiếp tục phiên kiểm đếm hiện có",
        data: existingRecord,
      };
    }

    const items = [];
    for (const item of grn.items) {
      const med = await this.medicineModel.findById(item.medicineId).exec();
      // Giả lập AI đếm ngẫu nhiên lệch +- 10%
      const variance = Math.floor(item.quantity * 0.1);
      const aiCount =
        item.quantity +
        (Math.random() > 0.5 ? 1 : -1) * Math.floor(Math.random() * variance);

      let label = "MATCH";
      if (aiCount === item.quantity) label = "MATCH";
      else if (Math.abs(aiCount - item.quantity) <= 2) label = "WARNING";
      else label = "MISMATCH";

      items.push({
        medicineId: item.medicineId,
        medicineName: med ? med.name : "Unknown",
        expectedQty: item.quantity,
        aiCountedQty: aiCount,
        actualQty: 0, // Chờ user nhập tay
        batchNo: item.batchNo,
        expDate: item.expDate,
        label: label,
        images: [],
      });
    }

    const record = new this.inspectionModel({
      grnId,
      items,
      status: "PENDING_VERIFICATION",
      inspectedBy,
    });
    await record.save();

    return {
      success: true,
      message: "Đã mở phiên kiểm đếm AI",
      data: record,
    };
  }

  async verifyInspectionItem(
    recordId: string,
    itemId: string,
    actualQty: number,
    batchNo?: string,
    expDate?: string,
    location?: { zone: string; rack: string; shelf: number },
  ) {
    const record = await this.inspectionModel.findById(recordId).exec();
    if (!record)
      throw new RpcException({ message: "Không tìm thấy phiên kiểm đếm" });

    const item = record.items.find((i) => (i as any)._id.toString() === itemId);
    if (!item) throw new RpcException({ message: "Item không tồn tại" });
    if (!Number.isFinite(actualQty) || actualQty < 0) {
      throw new RpcException({ message: "Số lượng thực nhận không hợp lệ" });
    }

    const normalizedBatchNo = String(batchNo || "").trim();
    const normalizedExpDate = expDate ? new Date(expDate) : null;
    if (actualQty > 0 && !normalizedBatchNo) {
      throw new RpcException({
        message: "Vui lòng nhập số lô trước khi xác nhận kiểm đếm",
      });
    }
    if (
      actualQty > 0 &&
      (!normalizedExpDate || Number.isNaN(normalizedExpDate.getTime()))
    ) {
      throw new RpcException({
        message: "Vui lòng nhập hạn sử dụng hợp lệ trước khi xác nhận kiểm đếm",
      });
    }

    item.actualQty = actualQty;
    item.batchNo = normalizedBatchNo || undefined;
    item.expDate = normalizedExpDate || undefined;
    // Tự động xác định lại label
    if (actualQty === item.expectedQty) item.label = "MATCH";
    else item.label = "MISMATCH";

    // Cập nhật actualQty vào GRN item
    const grn = await this.grnModel.findById(record.grnId).exec();
    if (grn) {
      const grnItem = grn.items.find((i) => i.medicineId === item.medicineId);
      if (grnItem) {
        grnItem.actualQty = actualQty;
        if (normalizedBatchNo) grnItem.batchNo = normalizedBatchNo;
        if (normalizedExpDate && !Number.isNaN(normalizedExpDate.getTime()))
          grnItem.expDate = normalizedExpDate;
        if (location) {
          const locAny = location as any;
          grnItem.shelvedLocation = {
            zone: locAny.zone || 'A',
            rack: locAny.rack || 'A1',
            shelf: Number(locAny.shelf || 1),
            bin: Number(locAny.bin || 1),
            slotType: (locAny.slotType || 'MAIN') as 'MAIN' | 'RESERVE',
          };
          (grnItem as any).location = location; // Lưu vị trí xếp hàng
        }
        grnItem.status = "VERIFIED";
      }
      await grn.save();
    }

    await record.save();
    return {
      success: true,
      message: "Xác nhận số lượng thành công",
      data: record,
    };
  }

  async submitInspectionReport(recordId: string) {
    const record = await this.inspectionModel.findById(recordId).exec();
    if (!record)
      throw new RpcException({ message: "Không tìm thấy phiên kiểm đếm" });

    record.status = "WAITING";
    await record.save();

    return { success: true, message: "Đã nộp báo cáo chờ duyệt", data: record };
  }

  async approveGoodsReceipt(recordId: string, approvedBy: string) {
    const executeApprove = async (session?: ClientSession | null) => {
      const recQ = this.inspectionModel.findById(recordId);
      if (session) recQ.session(session);
      const record = await recQ.exec();
      if (!record)
        throw new RpcException({ message: "Không tìm thấy phiên kiểm đếm" });
      if (record.status !== "WAITING")
        throw new RpcException({
          message: `Báo cáo đang ở trạng thái ${record.status}`,
        });

      const grnQ = this.grnModel.findById(record.grnId);
      if (session) grnQ.session(session);
      const grn = await grnQ.exec();
      if (!grn) throw new RpcException({ message: "GRN không tồn tại" });
      if (grn.status === "COMPLETED") {
        throw new RpcException({
          statusCode: 409,
          message: "Phiếu nhập kho (GRN) này đã được duyệt hoàn tất trước đó, không thể nhập kho trùng lặp.",
        });
      }

      const poQ = this.poModel.findById(grn.poId);
      if (session) poQ.session(session);
      const po = await poQ.exec();

      // Nhập kho cho từng item với actualQty
      for (const item of grn.items) {
        const acceptedQty = Number(item.actualQty ?? 0);
        if (po) {
          const poItem = po.items.find((i) => i.medicineId === item.medicineId);
          if (poItem) {
            poItem.receivedQuantity = (poItem.receivedQuantity || 0) + acceptedQty;
          }
        }

        if (acceptedQty > 0) {
          const newLocation = await this.resolvePutawayLocationAndSync(
            item.medicineId,
            (item as any).shelvedLocation || (item as any).location || null,
            session,
          );

          // Auto-move lô cũ của thuốc này trong cùng thùng sang Khu Dự Trữ khi vượt sức chứa
          await this.relocateBatchesToReserve(
            item.medicineId,
            newLocation,
            session,
            'Inspection Approve',
            acceptedQty,
          );

          // Chỉ tìm và gộp vào lô đang nằm tại đúng tọa độ đích để tránh kéo ngược lô vừa dời sang RESERVE
          const batchQ = this.batchModel.findOne({
            medicineId: item.medicineId,
            batchNo: item.batchNo,
            branchId: 'CENTRAL_WH',
            'location.zone': newLocation.zone,
            'location.rack': newLocation.rack,
            'location.shelf': newLocation.shelf,
            'location.bin': newLocation.bin,
            'location.slotType': newLocation.slotType,
          });
          if (session) batchQ.session(session);
          let batch = await batchQ.exec();

          let stockBefore = 0;
          if (batch) {
            stockBefore = batch.stock;
            batch.stock += acceptedQty;
            batch.importPrice = item.unitPrice;
            batch.expDate = item.expDate;
            batch.status = new Date(item.expDate) < new Date() ? 'EXPIRED' : 'ACTIVE';
            await (session ? batch.save({ session }) : batch.save());
          } else {
            batch = new this.batchModel({
              medicineId: item.medicineId,
              branchId: "CENTRAL_WH",
              batchNo: item.batchNo,
              expDate: item.expDate,
              stock: acceptedQty,
              importPrice: item.unitPrice,
              status: new Date(item.expDate) < new Date() ? 'EXPIRED' : 'ACTIVE',
              location: newLocation,
            });
            await (session ? batch.save({ session }) : batch.save());
          }

          if (newLocation.slotType === 'MAIN') {
            await this.upsertOccupiedMainLocation(item.medicineId, newLocation, session, 'Inspection Approve');
          }

          // Chỉ cộng vào Medicine.stock khả dụng nếu lô ở trạng thái ACTIVE (không cộng lô EXPIRED)
          if (batch.status === 'ACTIVE') {
            const updateMed = this.medicineModel.updateOne(
              { _id: item.medicineId },
              { $inc: { stock: acceptedQty }, $set: { status: 'In Stock' } },
            );
            if (session) updateMed.session(session);
            await updateMed.exec();
          }

          // Lưu nhật ký giao dịch nhập kho
          const txnDoc = new this.txnModel({
            type: "GRN_IMPORT",
            medicineId: item.medicineId,
            medicineName: "Nhập kho",
            batchNo: item.batchNo,
            quantityChange: acceptedQty,
            stockBefore,
            stockAfter: stockBefore + acceptedQty,
            referenceId: grn._id.toString(),
            referenceType: "GRN",
            performedBy: approvedBy,
            notes: po
              ? `Nhập kho thực tế từ PO ${po._id.toString().substring(18).toUpperCase()}`
              : "Nhập kho từ PO đã kiểm duyệt",
          });
          await (session ? txnDoc.save({ session }) : txnDoc.save());
        }
      }

      // Công nợ phải trả tính theo số lượng thực nhận
      grn.totalAmount = grn.items.reduce(
        (sum, item) => sum + (Number(item.actualQty) || 0) * (Number(item.unitPrice) || 0),
        0,
      );
      grn.status = "COMPLETED";
      await (session ? grn.save({ session }) : grn.save());

      record.status = "APPROVE";
      record.approvedBy = approvedBy;
      await (session ? record.save({ session }) : record.save());

      if (po) {
        const allFullyReceived = po.items.every(
          (item) => (item.receivedQuantity || 0) >= item.quantity,
        );
        po.status = allFullyReceived ? "COMPLETED" : "PARTIAL_RECEIVED";
        await (session ? po.save({ session }) : po.save());
      }

      return { grn, po };
    };

    try {
      let result: { grn: any; po: any };
      try {
        result = await this.grnModel.db.transaction(async (session) => {
          return await executeApprove(session);
        });
      } catch (txError: any) {
        const msg = txError?.message || '';
        if (msg.includes('replica set') || msg.includes('Transactions are not supported') || msg.includes('Transaction numbers are only allowed')) {
          this.logger.warn(`MongoDB standalone mode: ${msg}. Thực thi duyệt inspection không transaction.`);
          result = await executeApprove(null);
        } else {
          throw txError;
        }
      }

      const { grn, po } = result;

      // Ghi nhận công nợ nhà cung cấp nếu đơn PO thanh toán công nợ (CREDIT)
      if (po?.paymentType === "CREDIT" && Number(grn.totalAmount || 0) > 0) {
        try {
          await sendKafkaMessage(
            this.supplierClient,
            "supplier.credit.record_grn",
            {
              supplierId: po.supplierId,
              grnId: grn._id.toString(),
              amount: grn.totalAmount,
              performedBy: approvedBy || grn.receivedBy || "Quản Lý",
            },
          );
        } catch (err: any) {
          this.logger.error(`Error recording GRN credit in approveGoodsReceipt: ${err.message}`);
        }
      }

      // 🌐 TỰ ĐỘNG LIÊN THÔNG CSDL DƯỢC QUỐC GIA (Mục 5.4 - QĐ 232/QĐ-TTYQG)
      try {
        let targetBranch = grn.branchId || (po as any)?.branchId;
        if (!targetBranch && po?.linkedPrIds && po.linkedPrIds.length > 0) {
          const pr = await this.prModel.findById(po.linkedPrIds[0]).lean().exec();
          if (pr?.branchId) {
            targetBranch = pr.branchId;
          }
        }
        if (!targetBranch) {
          targetBranch = 'CENTRAL_WH';
        }

        if (!targetBranch) {
          this.logger.error(`[CSDL Dược] Lỗi liên thông: Phiếu nhập ${grn._id} không xác định được mã chi nhánh (branchId), từ chối liên thông!`);
          grn.nationalSyncStatus = 'FAILED';
          grn.nationalSyncMessage = 'Không thể liên thông CSDL Dược: Phiếu nhập kho thiếu thông tin chi nhánh tiếp nhận';
          await grn.save();
        } else {
          const syncRes = await this.nationalPharmaService.syncGoodsReceipt(grn, targetBranch);
          grn.nationalFacilityCode = syncRes.facilityCode;
          grn.nationalSyncCode = syncRes.syncCode;
          grn.nationalSyncStatus = syncRes.syncStatus;
          grn.nationalSyncedAt = syncRes.syncedAt;
          grn.nationalSyncMessage = syncRes.message;
          await grn.save();
          this.logger.log(`[CSDL Dược] Tự động liên thông phiếu nhập ${grn._id} kết quả: ${syncRes.syncStatus} (Mã: ${syncRes.syncCode})`);
        }
      } catch (err: any) {
        this.logger.warn(`[CSDL Dược] Lỗi liên thông phiếu nhập ngầm: ${err.message}`);
      }

      return {
        success: true,
        message: "Duyệt thành công và đã nhập kho",
        data: grn,
      };
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        message: error.message || "Lỗi duyệt nhập kho",
      });
    }
  }

  async listInspectionRecords() {
    return await this.inspectionModel.find().sort({ createdAt: -1 }).exec();
  }

  // ==========================================
  // RFQ (Yêu cầu báo giá hàng loạt cho NCC)
  // ==========================================
  async createRfq(payload: any) {
    try {
      const dateStr = this.getVietnamDateString();
      const rfqCode = await this.generateRfqCode(dateStr);

      // Luôn tự sinh One-time Token 32 bytes CSPRNG phía server (bỏ s.token từ client)
      const targetSuppliers = (payload.targetSuppliers || []).map((s: any) => ({
        ...s,
        token: crypto.randomBytes(32).toString('hex'),
        linkExpiresAt: s.linkExpiresAt || payload.deadline || new Date(Date.now() + 7 * 86400000),
        status: 'INVITED',
        sentAt: new Date(),
      }));

      // Tự động liên kết thông tin Pháp chế GPP & CSDL Dược Quốc Gia cho từng mặt hàng RFQ
      const enrichedItems = await Promise.all(
        (payload.items || []).map(async (it: any) => {
          let nationalDrugCode = it.nationalDrugCode;
          let declaredPrice = it.declaredPrice;
          let gppCompliant = it.gppCompliant;

          try {
            const med = await this.medicineModel.findById(it.medicineId).lean().exec();
            if (med) {
              nationalDrugCode = nationalDrugCode || med.national_drug_code || med.registration_number || '';
              // Chỉ sử dụng giá kê khai chính thức BYT / GPP, tuyệt đối không dùng giá bán lẻ cửa hàng làm giá trần kê khai
              const officialDeclared = (med as any)?.declaredPrice || (med as any)?.declared_price || (med as any)?.gppCeilingPrice;
              declaredPrice = declaredPrice || officialDeclared || undefined;
              gppCompliant = gppCompliant !== undefined ? gppCompliant : Boolean(med.registration_number || med.national_drug_code);
            }
          } catch (_) {}

          return {
            ...it,
            nationalDrugCode: nationalDrugCode || '',
            declaredPrice: declaredPrice !== undefined && Number(declaredPrice) > 0 ? Number(declaredPrice) : undefined,
            gppCompliant: gppCompliant !== false,
          };
        }),
      );

      const rfq = new this.rfqModel({
        ...payload,
        items: enrichedItems,
        rfqCode,
        targetSuppliers,
        status: 'DRAFT',
      });
      const saved = await rfq.save();
      this.logger.log(`Created new RFQ: ${rfqCode} with GPP/CSDL Duoc metadata`);
      return saved;
    } catch (error) {
      this.logger.error('Error creating RFQ:', error);
      throw new RpcException({ message: error.message || 'Lỗi khi tạo RFQ' });
    }
  }

  async listRfqs(query: any = {}) {
    try {
      const filter: any = {};
      if (query.status && query.status !== 'all') {
        filter.status = query.status;
      }
      if (query.branchId && query.branchId !== 'all') {
        filter.branchId = query.branchId;
      }
      // Giới hạn tối đa 100 bản ghi để tránh tràn gói tin Kafka > 1MB
      const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
      return await this.rfqModel.find(filter).sort({ createdAt: -1 }).limit(limit).lean().exec();
    } catch (error) {
      throw new RpcException({ message: error.message || 'Lỗi lấy danh sách RFQ', statusCode: 500 });
    }
  }

  async getRfqById(id: string) {
    try {
      if (!id || id === 'undefined' || id === 'null' || (typeof id === 'string' && !id.trim())) {
        throw new RpcException({ message: 'ID RFQ không hợp lệ', statusCode: 400 });
      }
      const filter = Types.ObjectId.isValid(id) ? { _id: id } : { rfqCode: id };
      const rfq = await this.rfqModel.findOne(filter).lean().exec();
      if (!rfq) {
        throw new RpcException({ message: `Không tìm thấy RFQ với ID hoặc Mã: ${id}`, statusCode: 404 });
      }
      return rfq;
    } catch (error) {
      throw new RpcException({ message: error.message || 'Lỗi tìm RFQ' });
    }
  }

  async sendRfq(id: string) {
    try {
      if (!id || id === 'undefined' || id === 'null' || (typeof id === 'string' && !id.trim())) {
        throw new RpcException({ message: 'ID RFQ không hợp lệ', statusCode: 400 });
      }
      const filter = Types.ObjectId.isValid(id) ? { _id: id } : { rfqCode: id };
      const rfq = await this.rfqModel.findOne(filter).exec();
      if (!rfq) {
        throw new RpcException({ message: `Không tìm thấy RFQ: ${id}` });
      }
      rfq.status = 'SENT';
      if (Array.isArray(rfq.targetSuppliers)) {
        rfq.targetSuppliers.forEach((s) => {
          if (!s.token) {
            s.token = crypto.randomBytes(32).toString('hex');
          }
          s.linkExpiresAt = rfq.deadline || new Date(Date.now() + 7 * 86400000);
          s.status = s.status === 'SUBMITTED' ? 'SUBMITTED' : 'INVITED';
          s.sentAt = new Date();
        });
      }
      await rfq.save();
      this.logger.log(`RFQ ${rfq.rfqCode} sent to ${rfq.targetSuppliers?.length || 0} suppliers`);
      return {
        success: true,
        message: `Đã gửi RFQ ${rfq.rfqCode} hàng loạt thành công đến ${rfq.targetSuppliers?.length || 0} nhà cung cấp!`,
        data: rfq,
      };
    } catch (error) {
      throw new RpcException({ message: error.message || 'Lỗi khi gửi RFQ' });
    }
  }

  // =========================================================================
  // GUEST MAGIC LINK: LẤY THÔNG TIN & NỘP BÁO GIÁ KHÔNG CẦN TÀI KHOẢN
  // =========================================================================
  async getRfqBySupplierToken(token: string) {
    try {
      const rfq = await this.rfqModel.findOne({ 'targetSuppliers.token': token }).exec();
      if (!rfq) {
        throw new RpcException({ message: 'Đường link báo giá không hợp lệ hoặc đã hết hạn.', statusCode: 404 });
      }
      const targetSupplier = rfq.targetSuppliers.find((s) => s.token === token);
      if (!targetSupplier) {
        throw new RpcException({ message: 'Không tìm thấy thông tin Nhà cung cấp tương ứng với mã truy cập.', statusCode: 404 });
      }
      const effectiveExpiry = targetSupplier.linkExpiresAt || rfq.deadline;
      const isExpired = effectiveExpiry ? new Date() > new Date(effectiveExpiry) : false;
      // Ẩn giá mục tiêu/giá kê khai nội bộ khi trả dữ liệu cho cổng báo giá công khai
      const publicItems = (rfq.items || []).map((it: any) => ({
        medicineId: it.medicineId,
        medicineName: it.medicineName,
        sku: it.sku,
        unit: it.unit,
        quantityRequested: it.quantityRequested,
        nationalDrugCode: it.nationalDrugCode,
        gppCompliant: it.gppCompliant,
        notes: it.notes,
      }));
      return {
        _id: rfq._id,
        rfqCode: rfq.rfqCode,
        title: rfq.title,
        deadline: rfq.deadline,
        isExpired,
        minShelfLifeMonths: rfq.minShelfLifeMonths || 18,
        requiredPaymentTermDays: rfq.requiredPaymentTermDays || 30,
        notes: isExpired ? undefined : rfq.notes,
        // Ẩn danh sách mặt hàng và báo giá cũ khi liên kết đã hết hạn
        items: isExpired ? [] : publicItems,
        supplier: {
          supplierId: targetSupplier.supplierId,
          supplierName: targetSupplier.supplierName,
          status: targetSupplier.status,
        },
        hasSubmitted: targetSupplier.status === 'SUBMITTED',
        existingQuotation: isExpired
          ? null
          : rfq.quotations?.find((q) => q.supplierId === targetSupplier.supplierId),
      };
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({ message: error.message || 'Lỗi truy cập Cổng báo giá', statusCode: 500 });
    }
  }

  async submitQuotationByToken(token: string, quotationDto: any) {
    try {
      const rfq = await this.rfqModel.findOne({ 'targetSuppliers.token': token }).exec();
      if (!rfq) {
        throw new RpcException({ message: 'Liên kết báo giá không hợp lệ hoặc không tồn tại.', statusCode: 404 });
      }
      if (new Date() > new Date(rfq.deadline)) {
        throw new RpcException({ message: 'Thời hạn nhận báo giá của RFQ này đã kết thúc.', statusCode: 400 });
      }
      const targetSupplier = rfq.targetSuppliers.find((s) => s.token === token);
      if (!targetSupplier) {
        throw new RpcException({ message: 'Không tìm thấy thông tin Nhà cung cấp.', statusCode: 404 });
      }
      const effectiveExpiry = targetSupplier.linkExpiresAt || rfq.deadline;
      if (effectiveExpiry && new Date() > new Date(effectiveExpiry)) {
        throw new RpcException({ message: 'Thời hạn nhận báo giá của RFQ này đã kết thúc.', statusCode: 400 });
      }
      if (targetSupplier.status === 'SUBMITTED') {
        throw new RpcException({ message: 'Link báo giá đã được sử dụng trước đó.', statusCode: 409 });
      }

      // Chiếm slot nộp báo giá nguyên tử kèm điều kiện hạn dùng deadline/linkExpiresAt > now
      const claimNow = new Date();
      if (typeof this.rfqModel.findOneAndUpdate === 'function') {
        const claimed = await this.rfqModel
          .findOneAndUpdate(
            {
              _id: rfq._id,
              deadline: { $gt: claimNow },
              targetSuppliers: {
                $elemMatch: {
                  token,
                  status: { $ne: 'SUBMITTED' },
                  $or: [
                    { linkExpiresAt: { $exists: false } },
                    { linkExpiresAt: null },
                    { linkExpiresAt: { $gt: claimNow } },
                  ],
                },
              },
            },
            { $set: { 'targetSuppliers.$.status': 'SUBMITTED' } },
            { new: true },
          )
          .exec();
        if (!claimed) {
          throw new RpcException({
            message: 'Link báo giá đã được sử dụng hoặc đã hết hạn.',
            statusCode: 409,
          });
        }
      }

      try {
        return await this.submitSupplierQuotation(rfq._id.toString(), {
          ...quotationDto,
          supplierId: targetSupplier.supplierId,
          supplierName: targetSupplier.supplierName,
          submittedViaToken: true,
        });
      } catch (submitErr) {
        // Hoàn trả trạng thái INVITED nếu ghi báo giá lỗi
        if (typeof this.rfqModel.updateOne === 'function') {
          await this.rfqModel
            .updateOne(
              { _id: rfq._id, 'targetSuppliers.token': token },
              { $set: { 'targetSuppliers.$.status': 'INVITED' } },
            )
            .exec()
            .catch(() => undefined);
        }
        throw submitErr;
      }
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({ message: error.message || 'Lỗi khi gửi báo giá', statusCode: 500 });
    }
  }

  async submitSupplierQuotation(id: string, quotationDto: any) {
    try {
      if (!id || id === 'undefined' || id === 'null' || (typeof id === 'string' && !id.trim())) {
        throw new RpcException({ message: 'ID RFQ không hợp lệ', statusCode: 400 });
      }
      const filter = Types.ObjectId.isValid(id) ? { _id: id } : { rfqCode: id };
      const rfq = await this.rfqModel.findOne(filter).exec();
      if (!rfq) {
        throw new RpcException({ message: `Không tìm thấy RFQ: ${id}` });
      }

      const quotationId = `QUOTE-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const minShelfLife = rfq.minShelfLifeMonths || 18;

      // Kiểm tra tuân thủ HSD (FEFO), đối chiếu MOQ, tính Đơn giá theo bậc số lượng và Chốt chặn Giá trần kê khai BYT (NĐ 54/2017)
      let computedTotalAmount = 0;
      const formattedItems = (quotationDto.items || []).map((item: any) => {
        const offeredShelfLife = Number(item.committedShelfLifeMonths ?? item.offeredShelfLifeMonths ?? 24);
        const isCompliantShelfLife = offeredShelfLife >= minShelfLife;

        // Đối chiếu giá kê khai, SĐK và số lượng đặt yêu cầu từ mặt hàng trong RFQ
        const rfqItem = (rfq.items || []).find((it: any) => it.medicineId === item.medicineId);
        const requestedQty = Number(rfqItem?.quantityRequested || item.availableQuantity || 1);
        const declaredPrice = Number(rfqItem?.declaredPrice || rfqItem?.targetPrice || 0);
        const nationalDrugCode = rfqItem?.nationalDrugCode || item.nationalDrugCode || '';
        const discountPercent = Number(item.discountPercent || 0);

        // Tính đơn giá thực tế theo bậc số lượng (Tiered Pricing) và đánh giá MOQ (Minimum Order Quantity)
        const pricing = resolveRfqItemPricing(
          Number(item.quotedPrice || 0),
          requestedQty,
          item.priceTiers,
          item.moq,
          discountPercent,
        );
        computedTotalAmount += pricing.lineTotal;

        const isExceedingDeclaredPrice = declaredPrice > 0 && pricing.effectiveUnitPrice > declaredPrice;

        return {
          ...item,
          quotedPrice: Number(item.quotedPrice || 0),
          moq: pricing.moq,
          priceTiers: pricing.normalizedTiers,
          effectiveUnitPrice: pricing.effectiveUnitPrice,
          appliedTierMinQuantity: pricing.appliedTierMinQuantity,
          isMoqMet: pricing.isMoqMet,
          discountPercent,
          committedShelfLifeMonths: offeredShelfLife,
          offeredShelfLifeMonths: offeredShelfLife,
          isCompliantShelfLife,
          declaredPrice,
          nationalDrugCode,
          isExceedingDeclaredPrice,
        };
      });

      const finalTotalAmount =
        formattedItems.length > 0 ? computedTotalAmount : Number(quotationDto.totalAmount || 0);

      const newQuotation = {
        quotationId,
        supplierId: quotationDto.supplierId,
        supplierName: quotationDto.supplierName,
        submittedAt: new Date(),
        paymentTermsDays: Number(quotationDto.paymentTermsDays || 30),
        deliveryDays: Number(quotationDto.deliveryDays || 2),
        items: formattedItems,
        totalAmount: finalTotalAmount,
        notes: quotationDto.notes,
        isSelected: false,
      };

      // Xóa quotation cũ nếu NCC nộp lại/sửa đổi trước deadline
      rfq.quotations = (rfq.quotations || []).filter((q) => q.supplierId !== quotationDto.supplierId) as any;
      rfq.quotations.push(newQuotation as any);
      rfq.status = 'IN_REVIEW';

      // Cập nhật trạng thái targetSupplier tương ứng
      const target = rfq.targetSuppliers.find((s) => s.supplierId === quotationDto.supplierId);
      if (target) {
        if (quotationDto.submittedViaToken && target.status === 'SUBMITTED') {
          throw new RpcException({ message: 'Link báo giá đã được sử dụng trước đó.', statusCode: 409 });
        }
        target.status = 'SUBMITTED';
      }

      await rfq.save();
      this.logger.log(`Quotation submitted for RFQ ${rfq.rfqCode} by supplier ${quotationDto.supplierName}`);
      return {
        success: true,
        message: 'Báo giá của nhà cung cấp đã được ghi nhận vào hệ thống!',
        data: rfq,
      };
    } catch (error) {
      throw new RpcException({ message: error.message || 'Lỗi khi nộp báo giá' });
    }
  }

  async awardRfq(
    id: string,
    awardDto: {
      quotationId: string;
      supplierId: string;
      reason?: string;
      createdBy?: string;
      adjustToMoq?: boolean;
    },
  ) {
    if (!id || id === 'undefined' || id === 'null' || (typeof id === 'string' && !id.trim())) {
      throw new RpcException({ message: 'ID RFQ không hợp lệ', statusCode: 400 });
    }
    const session = await this.rfqModel.db.startSession();
    session.startTransaction();
    try {
      const filter = Types.ObjectId.isValid(id) ? { _id: id } : { rfqCode: id };
      const rfq = await this.rfqModel.findOne(filter).session(session).exec();
      if (!rfq) {
        throw new RpcException({ message: `Không tìm thấy RFQ: ${id}`, statusCode: 404 });
      }

      const quotation = rfq.quotations.find((q) => q.quotationId === awardDto.quotationId);
      if (!quotation) {
        throw new RpcException({ message: 'Không tìm thấy bảng báo giá tương ứng', statusCode: 404 });
      }

      // Chặn race condition tạo PO trùng: chỉ cho phép chọn thầu RFQ đang ở trạng thái SENT/IN_REVIEW
      if (rfq.status === 'AWARDED' || rfq.status === 'CANCELLED') {
        throw new RpcException({
          message: `RFQ ${rfq.rfqCode} đang ở trạng thái ${rfq.status}, không thể chọn thầu lại.`,
          statusCode: 409,
        });
      }
      if (typeof this.rfqModel.findOneAndUpdate === 'function') {
        const claimed = await this.rfqModel
          .findOneAndUpdate(
            { _id: rfq._id, status: { $in: ['SENT', 'IN_REVIEW'] } },
            { $set: { status: 'AWARDED', awardedSupplierId: quotation.supplierId } },
            { new: true, session },
          )
          .exec();
        if (!claimed) {
          throw new RpcException({
            message: `RFQ ${rfq.rfqCode} đã được xử lý bởi yêu cầu khác.`,
            statusCode: 409,
          });
        }
      }

      // Đánh dấu trúng thầu
      rfq.quotations.forEach((q) => {
        q.isSelected = q.quotationId === awardDto.quotationId;
        if (q.isSelected) {
          q.selectedReason = awardDto.reason || 'Giá tốt nhất và đáp ứng điều kiện hạn dùng GSP';
        }
      });
      rfq.status = 'AWARDED';
      rfq.awardedSupplierId = quotation.supplierId;

      // Tự động sinh PurchaseOrder (PO) từ báo giá trúng thầu (tính đúng Đơn giá theo bậc số lượng & hỗ trợ tự nâng SL đạt MOQ)
      let poTotalAmount = 0;
      const poItems = quotation.items.map((item) => {
        const rfqItem = (rfq.items || []).find((it: any) => it.medicineId === item.medicineId);
        let orderQty = Number(rfqItem?.quantityRequested || item.availableQuantity || 100);
        const itemMoq = Number(item.moq || 1);

        // Nếu bộ phận thu mua chọn tự động nâng số lượng đặt tối thiểu cho khớp MOQ của NCC
        if (awardDto.adjustToMoq && itemMoq > 1 && orderQty < itemMoq) {
          orderQty = itemMoq;
        }

        const pricing = resolveRfqItemPricing(
          Number(item.quotedPrice || 0),
          orderQty,
          item.priceTiers,
          itemMoq,
          Number(item.discountPercent || 0),
        );

        const netUnitPrice =
          orderQty > 0
            ? Math.round(pricing.lineTotal / orderQty)
            : pricing.effectiveUnitPrice;
        poTotalAmount += pricing.lineTotal;

        return {
          medicineId: item.medicineId,
          medicineName: item.medicineName,
          quantity: orderQty,
          unitPrice: netUnitPrice,
          receivedQuantity: 0,
        };
      });

      const newPo = new this.poModel({
        poCode: `PO-RFQ-${rfq.rfqCode.replace('RFQ-', '')}`,
        supplierId: quotation.supplierId,
        items: poItems,
        totalAmount: poTotalAmount > 0 ? poTotalAmount : quotation.totalAmount,
        status: 'PENDING_APPROVAL',
        createdBy: awardDto.createdBy || rfq.createdBy || 'ADMIN',
        paymentType: quotation.paymentTermsDays > 0 ? 'CREDIT' : 'PAID',
        branchId: (rfq as any).branchId || 'CENTRAL_WH',
        linkedPrCodes: [rfq.rfqCode],
      });

      const savedPo = await newPo.save({ session });
      rfq.awardedPoId = String(savedPo._id);
      await rfq.save({ session });

      await session.commitTransaction();

      this.logger.log(`RFQ ${rfq.rfqCode} awarded to ${quotation.supplierName}, generated PO: ${savedPo.poCode}`);
      return {
        success: true,
        message: `Đã chọn thầu thành công cho ${quotation.supplierName} và tự động phát hành đơn PO: ${savedPo.poCode}!`,
        rfq,
        po: savedPo,
      };
    } catch (error) {
      await session.abortTransaction();
      throw new RpcException({ message: error.message || 'Lỗi khi chọn thầu RFQ' });
    } finally {
      session.endSession();
    }
  }

  // Tổng hợp dữ liệu mua hàng (PO) theo chi nhánh phục vụ báo cáo hiệu suất (Tuân thủ Microservices Bounded Context)
  async getPoSummaryByBranch(): Promise<Record<string, { totalPoCount: number; totalPurchaseValue: number }>> {
    try {
      const poAgg = await this.poModel.aggregate([
        {
          $group: {
            _id: { $ifNull: ['$branchId', 'CENTRAL_WH'] },
            totalPoCount: { $sum: 1 },
            totalPurchaseValue: { $sum: { $ifNull: ['$totalAmount', 0] } },
          },
        },
      ]).exec();

      const result: Record<string, { totalPoCount: number; totalPurchaseValue: number }> = {};
      (poAgg || []).forEach((p: any) => {
        result[p._id] = {
          totalPoCount: p.totalPoCount || 0,
          totalPurchaseValue: p.totalPurchaseValue || 0,
        };
      });
      return result;
    } catch (err: any) {
      this.logger.error(`[getPoSummaryByBranch] Lỗi tổng hợp PO: ${err.message}`);
      return {};
    }
  }
}
