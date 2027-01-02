import { Controller } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';
import { PurchaseService } from './purchase.service';

@Controller()
export class PurchaseController {
  constructor(private readonly purchaseService: PurchaseService) {}

  // ===========================================================================================
  // BƯỚC 1: PR - PURCHASE REQUISITION
  // ===========================================================================================

  @MessagePattern('inventory.pr.create')
  async createPurchaseRequisition(@Payload() data: any) {
    try {
      return await this.purchaseService.createPurchaseRequisition(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi tạo phiếu yêu cầu mua hàng');
    }
  }

  @MessagePattern('inventory.pr.list')
  async listPurchaseRequisitions(@Payload() query: any) {
    try {
      return await this.purchaseService.listPurchaseRequisitions(query);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        statusCode: 500,
        message: error.message || 'Lỗi hệ thống khi lấy danh sách PR',
      });
    }
  }

  // Lắng nghe topic lấy số lượng yêu cầu PR theo trạng thái phục vụ badge sub-tab
  @MessagePattern('inventory.pr.status_counts')
  async getPurchaseRequisitionsStatusCounts(@Payload() query: any) {
    try {
      return await this.purchaseService.getPurchaseRequisitionsStatusCounts(query);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        statusCode: 500,
        message: error.message || 'Lỗi hệ thống khi lấy số lượng PR theo trạng thái',
      });
    }
  }

  @MessagePattern('inventory.pr.get_by_id')
  async getPurchaseRequisitionById(@Payload() data: { id: string }) {
    try {
      return await this.purchaseService.getPurchaseRequisitionById(data.id);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy chi tiết PR');
    }
  }

  @MessagePattern('inventory.pr.update_status')
  async updatePurchaseRequisitionStatus(
    @Payload() data: { id: string; status: string; rejectionReason?: string; approvedBy?: string },
  ) {
    try {
      return await this.purchaseService.updatePurchaseRequisitionStatus(
        data.id,
        data.status,
        data.rejectionReason,
        data.approvedBy,
      );
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi cập nhật trạng thái PR');
    }
  }

  @MessagePattern('inventory.pr.update')
  async updatePurchaseRequisition(@Payload() data: any) {
    try {
      return await this.purchaseService.updatePurchaseRequisition(data.id, data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi cập nhật nội dung PR');
    }
  }

  @MessagePattern('inventory.pr.delete')
  async deletePurchaseRequisition(
    @Payload() data: { id: string; callerBranchId?: string; callerRole?: string },
  ) {
    try {
      return await this.purchaseService.deletePurchaseRequisition(data.id, {
        callerBranchId: data.callerBranchId,
        callerRole: data.callerRole,
      });
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi xóa PR');
    }
  }

  // ===========================================================================================
  // BƯỚC 2: APPROVAL & CONSOLIDATION
  // ===========================================================================================



  @MessagePattern('inventory.po.approve_pay')
  async approveAndPayPurchaseOrder(@Payload() data: any) {
    try {
      return await this.purchaseService.approveAndPayPurchaseOrder(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi duyệt và thanh toán PO');
    }
  }

  @MessagePattern('inventory.pr.process_urgent')
  async processUrgentPurchaseRequisition(@Payload() data: any) {
    try {
      return await this.purchaseService.processUrgentPurchaseRequisition(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi xử lý PR hỏa tốc');
    }
  }

  // ===========================================================================================
  // BƯỚC 3: PO - PURCHASE ORDER
  // ===========================================================================================

  @MessagePattern('inventory.po.auto_route')
  async createAutoRoutedPurchaseOrders(@Payload() data: any) {
    try {
      return await this.purchaseService.createAutoRoutedPurchaseOrders(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi tạo đơn tự động tách');
    }
  }



  @MessagePattern('inventory.po.list')
  async listPurchaseOrders(@Payload() query: any) {
    try {
      return await this.purchaseService.listPurchaseOrders(query);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy danh sách đơn nhập');
    }
  }

  @MessagePattern('inventory.po.get_by_id')
  async getPurchaseOrderById(@Payload() data: { id: string }) {
    try {
      return await this.purchaseService.getPurchaseOrderById(data.id);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy chi tiết đơn nhập');
    }
  }

  @MessagePattern('inventory.po.reject_delivery')
  async rejectPurchaseOrderDelivery(@Payload() data: any) {
    try {
      return await this.purchaseService.rejectPurchaseOrderDelivery(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi từ chối nhận hàng PO');
    }
  }

  @MessagePattern('inventory.po.mark_arrived')
  async markPurchaseOrderArrived(@Payload() data: { id: string; arrivedBy?: string }) {
    try {
      return await this.purchaseService.markPurchaseOrderArrived(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({
        statusCode: 500,
        message: error.message || 'Lỗi hệ thống khi xác nhận xe hàng đã đến kho',
      });
    }
  }

  @MessagePattern('inventory.po.receive')
  async receivePurchaseOrder(@Payload() data: any) {
    try {
      return await this.purchaseService.receivePurchaseOrder(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi nhận hàng PO');
    }
  }

  // ===========================================================================================
  // BƯỚC 4: GRN - GOODS RECEIPT NOTE
  // ===========================================================================================

  @MessagePattern('inventory.grn.create')
  async createGoodsReceiptNote(@Payload() data: any) {
    try {
      return await this.purchaseService.createGoodsReceiptNote(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi tạo phiếu nhập kho');
    }
  }

  @MessagePattern('inventory.grn.list')
  async listGoodsReceiptNotes(@Payload() query?: any): Promise<any> {
    try {
      return await this.purchaseService.listGoodsReceiptNotes(query);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy danh sách phiếu nhập kho');
    }
  }

  @MessagePattern('inventory.grn.get_by_id')
  async getGoodsReceiptNoteById(@Payload() data: { id: string }) {
    try {
      return await this.purchaseService.getGoodsReceiptNoteById(data.id);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy chi tiết phiếu nhập kho');
    }
  }

  @MessagePattern('inventory.grn.submit_inspection')
  async submitGoodsReceiptInspection(@Payload() data: { id: string }) {
    try {
      return await this.purchaseService.submitGoodsReceiptInspection(data.id);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi gửi báo cáo kiểm nhận');
    }
  }

  @MessagePattern('inventory.grn.approve')
  async approveGoodsReceiptNote(@Payload() data: { id: string; discrepancyReason?: string }) {
    try {
      return await this.purchaseService.approveGoodsReceiptNote(data.id, data.discrepancyReason);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi phê duyệt nhập kho');
    }
  }

  @MessagePattern('inventory.grn.reject')
  async rejectGoodsReceiptNote(@Payload() data: { id: string; action: string; reason: string }) {
    try {
      return await this.purchaseService.rejectGoodsReceiptNote(data.id, data.action, data.reason);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi từ chối phiếu tiếp nhận');
    }
  }

  @MessagePattern('inventory.grn.update')
  async updateGoodsReceiptNote(@Payload() data: any) {
    try {
      return await this.purchaseService.updateGoodsReceiptNote(data.id, data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi cập nhật tài liệu tiếp nhận');
    }
  }

  // ===========================================================================================
  // INVENTORY TRANSACTIONS (Nhật ký biến động kho)
  // ===========================================================================================

  @MessagePattern('inventory.transactions.list')
  async listInventoryTransactions(@Payload() query: any) {
    try {
      return await this.purchaseService.listInventoryTransactions(query);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy nhật ký biến động kho');
    }
  }

  @MessagePattern('inventory.transactions.trace')
  async traceLot(@Payload() data: { batchNo: string }) {
    try {
      return await this.purchaseService.traceLot(data.batchNo);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi truy xuất nguồn gốc lô thuốc');
    }
  }

  @MessagePattern('inventory.reports.import_export')
  async getImportExportReport(@Payload() query: { startDate?: string; endDate?: string }) {
    try {
      return await this.purchaseService.getImportExportReport(query);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy báo cáo nhập xuất tồn');
    }
  }

  // ===========================================================================================
  // BƯỚC 5: LUỒNG CHUYỂN KHO NỘI BỘ (STOCK TRANSFER)
  // ===========================================================================================

  @MessagePattern('inventory.transfer.create')
  async createStockTransfer(@Payload() data: { prId: string; shippedBy: string; fromBranchId?: string }) {
    try {
      return await this.purchaseService.createStockTransfer(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi tạo phiếu chuyển kho');
    }
  }

  @MessagePattern('inventory.transfer.recommend')
  async recommendStockTransfer(@Payload() data: { medicineId: string; toBranchId: string; quantity: number }) {
    try {
      return await this.purchaseService.recommendStockTransfer(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi tính toán gợi ý điều phối');
    }
  }

  @MessagePattern('inventory.transfer.create_direct')
  async createDirectStockTransfer(
    @Payload() data: {
      fromBranchId: string;
      toBranchId: string;
      toBranchName: string;
      shippedBy: string;
      items: { medicineId: string; medicineName: string; quantity: number; unit?: string }[];
      traceId?: string;
    }
  ) {
    try {
      return await this.purchaseService.createDirectStockTransfer(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi tạo chuyển kho trực tiếp');
    }
  }

  @MessagePattern('inventory.transfer.receive')
  async confirmStockTransferReceipt(
    @Payload() data: {
      transferId: string;
      receivedBy: string;
      callerBranchId?: string;
      callerRole?: string;
      traceId?: string;
      inspectionItems?: { medicineId: string; batchNo: string; actualQuantity: number }[];
      inspectionNote?: string;
    },
  ) {
    try {
      return await this.purchaseService.confirmStockTransferReceipt(data);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi xác nhận nhận hàng');
    }
  }

  @MessagePattern('inventory.transfer.list')
  async listStockTransfers(@Payload() query: any) {
    try {
      return await this.purchaseService.listStockTransfers(query);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy danh sách chuyển kho');
    }
  }

  @MessagePattern('inventory.transfer.get_by_id')
  async getStockTransferById(@Payload() data: { id: string }) {
    try {
      return await this.purchaseService.getStockTransferById(data.id);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException(error.message || 'Lỗi hệ thống khi lấy chi tiết chuyển kho');
    }
  }

  // ===========================================================================================
  // INSPECTION & GRN ENDPOINTS
  // ===========================================================================================



  @MessagePattern('inventory.inspection.create')
  async createInspectionRecord(@Payload() data: { grnId: string; inspectedBy: string }) {
    try {
      return await this.purchaseService.createInspectionRecord(data.grnId, data.inspectedBy);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi mở phiên kiểm đếm');
    }
  }

  @MessagePattern('inventory.inspection.verify_item')
  async verifyInspectionItem(@Payload() data: { recordId: string; itemId: string; actualQty: number; batchNo?: string; expDate?: string; location?: { zone: string; rack: string; shelf: number } }) {
    try {
      return await this.purchaseService.verifyInspectionItem(data.recordId, data.itemId, data.actualQty, data.batchNo, data.expDate, data.location);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi xác nhận số lượng kiểm đếm');
    }
  }

  @MessagePattern('inventory.inspection.submit')
  async submitInspectionReport(@Payload() data: { recordId: string }) {
    try {
      return await this.purchaseService.submitInspectionReport(data.recordId);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi nộp báo cáo kiểm đếm');
    }
  }



  @MessagePattern('inventory.inspection.list')
  async listInspectionRecords() {
    try {
      return await this.purchaseService.listInspectionRecords();
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi lấy danh sách kiểm đếm');
    }
  }

  // ==========================================
  // RFQ (Yêu cầu báo giá NCC hàng loạt)
  // ==========================================
  @MessagePattern('inventory.rfq.create')
  async createRfq(@Payload() payload: any) {
    try {
      return await this.purchaseService.createRfq(payload);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi tạo RFQ');
    }
  }

  @MessagePattern('inventory.rfq.list')
  async listRfqs(@Payload() query: any) {
    try {
      return await this.purchaseService.listRfqs(query);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi lấy danh sách RFQ');
    }
  }

  @MessagePattern('inventory.rfq.get_by_id')
  async getRfqById(@Payload() id: string) {
    try {
      return await this.purchaseService.getRfqById(id);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi lấy chi tiết RFQ');
    }
  }

  @MessagePattern('inventory.rfq.send')
  async sendRfq(@Payload() id: string) {
    try {
      return await this.purchaseService.sendRfq(id);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi gửi RFQ hàng loạt');
    }
  }

  @MessagePattern('inventory.rfq.submit_quote')
  async submitQuotation(@Payload() payload: { id: string; quotation: any }) {
    try {
      return await this.purchaseService.submitSupplierQuotation(payload.id, payload.quotation);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi nộp báo giá NCC');
    }
  }

  @MessagePattern('inventory.rfq.award')
  async awardRfq(@Payload() payload: { id: string; award: any }) {
    try {
      return await this.purchaseService.awardRfq(payload.id, payload.award);
    } catch (error) {
      throw new RpcException(error.message || 'Lỗi chọn thầu RFQ');
    }
  }

  @MessagePattern('inventory.rfq.get_by_token')
  async getRfqByToken(@Payload() payload: { token: string }) {
    try {
      return await this.purchaseService.getRfqBySupplierToken(payload.token);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({ message: error.message || 'Lỗi truy cập RFQ bằng Token', statusCode: 500 });
    }
  }

  @MessagePattern('inventory.rfq.submit_by_token')
  async submitQuotationByToken(@Payload() payload: { token: string; quotation: any }) {
    try {
      return await this.purchaseService.submitQuotationByToken(payload.token, payload.quotation);
    } catch (error) {
      if (error instanceof RpcException) throw error;
      throw new RpcException({ message: error.message || 'Lỗi gửi báo giá qua Token', statusCode: 500 });
    }
  }

  // Tổng hợp dữ liệu mua hàng (PO) theo chi nhánh (Event-Driven Microservices)
  @MessagePattern('inventory.po.summary_by_branch')
  async getPoSummaryByBranch() {
    try {
      return await this.purchaseService.getPoSummaryByBranch();
    } catch (error: any) {
      throw new RpcException(error.message || 'Lỗi khi tổng hợp PO theo chi nhánh');
    }
  }
}
