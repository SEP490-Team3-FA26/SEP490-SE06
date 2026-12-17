import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import {
  FileText,
  Send,
  Plus,
  Search,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Info,
  Clock,
  Building2,
  Calendar,
  Layers,
  ChevronRight,
  X,
  Loader2,
  TrendingDown,
  DollarSign,
  ShieldAlert,
  Award,
  ExternalLink,
  Users,
  Package,
  Copy,
  Link,
  Share2,
  Filter,
  Check,
  Trash2,
  Warehouse,
  Zap,
  RotateCcw
} from 'lucide-react';
import {
  rfqService,
  RequestForQuotationData,
  CreateRfqPayload,
  SubmitQuotePayload,
  SupplierQuotation,
  QuotationPriceTier,
  calculateRfqItemTieredPricing
} from '../../services/purchase/rfq.service';
import { supplierService, Supplier } from '../../services/purchase/supplier.service';
import { medicineService } from '../../services/inventory/medicine.service';
import { useSocket } from '../../hooks/useSocket';

export function RFQManagement() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [rfqs, setRfqs] = useState<RequestForQuotationData[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [medicines, setMedicines] = useState<any[]>([]);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [showMatrixModal, setShowMatrixModal] = useState<boolean>(false);
  const [showAddQuoteModal, setShowAddQuoteModal] = useState<boolean>(false);
  const [selectedRfq, setSelectedRfq] = useState<RequestForQuotationData | null>(null);

  // Kết nối Realtime Socket.IO
  const { socket } = useSocket();

  // Quản lý thông báo Toast y tế chuẩn UI v2.0
  const [toasts, setToasts] = useState<
    { id: string; message: string; type: 'success' | 'error' | 'warning' | 'info' }[]
  >([]);

  const showToast = (
    message: string,
    type: 'success' | 'error' | 'warning' | 'info' = 'success'
  ) => {
    const id = Math.random().toString(36).substring(2, 9);
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Trạng thái modal xác nhận tùy chỉnh (thay thế hoàn toàn window.confirm)
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'primary' | 'danger' | 'warning';
    onConfirm: () => void;
  } | null>(null);

  const confirmAction = ({
    title,
    description,
    confirmText = 'Xác nhận',
    cancelText = 'Hủy bỏ',
    variant = 'primary',
    onConfirm,
  }: {
    title: string;
    description: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'primary' | 'danger' | 'warning';
    onConfirm: () => void;
  }) => {
    setConfirmDialog({
      isOpen: true,
      title,
      description,
      confirmText,
      cancelText,
      variant,
      onConfirm: () => {
        setConfirmDialog(null);
        onConfirm();
      },
    });
  };

  // Create Form State
  const [formTitle, setFormTitle] = useState<string>('');
  const [formDeadline, setFormDeadline] = useState<string>(
    new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0]
  );
  const [formMinShelfLife, setFormMinShelfLife] = useState<number>(18);
  const [formPaymentTerms, setFormPaymentTerms] = useState<number>(30);
  const [formNotes, setFormNotes] = useState<string>('');
  const [selectedMedicineIds, setSelectedMedicineIds] = useState<
    {
      medicineId: string;
      medicineName: string;
      sku: string;
      unit: string;
      currentStock?: number;
      quantityRequested: number;
      targetPrice: number;
      nationalDrugCode?: string;
      declaredPrice?: number;
    }[]
  >([]);
  const [selectedSupplierIds, setSelectedSupplierIds] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // States bộ lọc & tìm kiếm danh mục dược phẩm đồng bộ bên kho tổng (CENTRAL_WH)
  const [medSearchQuery, setMedSearchQuery] = useState<string>('');
  const [selectedMedCategory, setSelectedMedCategory] = useState<string>('all');
  const [medStockFilter, setMedStockFilter] = useState<'all' | 'out_of_stock' | 'low_stock'>('all');
  const [catalogDisplayLimit, setCatalogDisplayLimit] = useState<number>(50);

  // Manual Add Quote State (hỗ trợ MOQ & Đơn giá theo bậc số lượng)
  const [quoteSupplierId, setQuoteSupplierId] = useState<string>('');
  const [quotePaymentDays, setQuotePaymentDays] = useState<number>(30);
  const [quoteDeliveryDays, setQuoteDeliveryDays] = useState<number>(2);
  const [quoteNotes, setQuoteNotes] = useState<string>('');
  const [quoteItemPrices, setQuoteItemPrices] = useState<{
    [medId: string]: {
      price: number;
      shelfLife: number;
      qty: number;
      moq: number;
      priceTiers: QuotationPriceTier[];
    };
  }>({});

  // Trạng thái ẩn/hiện khung giải thích ngữ cảnh gửi link báo giá cho Bộ phận Sale NCC
  const [showWorkflowGuide, setShowWorkflowGuide] = useState<boolean>(true);

  // Modal xác nhận chọn thầu (hỗ trợ tùy chọn tự động nâng SL đạt MOQ khi sinh PO)
  const [awardModal, setAwardModal] = useState<{
    quotation: SupplierQuotation;
    unmetMoqItems: { medicineName: string; requestedQty: number; moq: number; unit: string }[];
    adjustToMoq: boolean;
  } | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      const [rfqList, suppList, medList] = await Promise.all([
        rfqService.getRfqs().catch(() => []),
        supplierService.getSuppliers().catch(() => []),
        medicineService.getMedicinesDropdown('CENTRAL_WH').catch(() => ({ data: [] })),
      ]);
      const validRfqs = Array.isArray(rfqList) ? rfqList : Array.isArray((rfqList as any)?.data) ? (rfqList as any).data : [];
      const validSupps = Array.isArray(suppList) ? suppList : Array.isArray((suppList as any)?.data) ? (suppList as any).data : [];
      const validMeds = Array.isArray(medList) ? medList : Array.isArray((medList as any)?.data) ? (medList as any).data : Array.isArray((medList as any)?.medicines) ? (medList as any).medicines : [];
      setRfqs(validRfqs);
      setSuppliers(validSupps);
      setMedicines(validMeds);
    } catch (err) {
      console.error('Lỗi khi tải dữ liệu RFQ:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Lắng nghe sự kiện Realtime Socket.IO khi NCC nộp báo giá để cập nhật ngay lập tức ma trận
  useEffect(() => {
    if (!socket) return;

    const handleRealtimeQuoteUpdate = async (data: any) => {
      console.log('⚡ [Realtime RFQ] Nhận thông báo báo giá mới từ server:', data);
      loadData();

      // Nếu đang xem chi tiết RFQ hoặc mở ma trận so sánh
      const currentId = selectedRfq?._id || selectedRfq?.id;
      if (currentId && currentId !== 'undefined') {
        try {
          const fresh = await rfqService.getRfqById(currentId);
          if (fresh) {
            setSelectedRfq(fresh);
            showToast('🎉 Nhà cung cấp vừa nộp báo giá! Bảng ma trận đã tự động cập nhật.', 'success');
          }
        } catch (_) {}
      }
    };

    socket.on('rfq_quote_submitted', handleRealtimeQuoteUpdate);
    socket.on('rfq_updated', handleRealtimeQuoteUpdate);
    socket.on('rfq_awarded', handleRealtimeQuoteUpdate);

    return () => {
      socket.off('rfq_quote_submitted', handleRealtimeQuoteUpdate);
      socket.off('rfq_updated', handleRealtimeQuoteUpdate);
      socket.off('rfq_awarded', handleRealtimeQuoteUpdate);
    };
  }, [socket, selectedRfq]);

  // Polling nhẹ tự động làm tươi dữ liệu mỗi 3.5s khi đang mở Modal Ma Trận để đảm bảo 100% realtime
  useEffect(() => {
    const currentId = selectedRfq?._id || selectedRfq?.id;
    if (!showMatrixModal || !currentId || currentId === 'undefined') return;
    const interval = setInterval(async () => {
      try {
        const fresh = await rfqService.getRfqById(currentId);
        if (fresh && JSON.stringify(fresh.quotations) !== JSON.stringify(selectedRfq?.quotations)) {
          setSelectedRfq(fresh);
          loadData();
        }
      } catch (_) {}
    }, 3500);

    return () => clearInterval(interval);
  }, [showMatrixModal, selectedRfq]);

  // Xử lý tự động prefill thuốc cần chào giá từ Kho hoặc AI Forecast qua sessionStorage hoặc URL query
  useEffect(() => {
    const openCreate = searchParams.get('openCreateRFQ');
    const urlPrefill = searchParams.get('prefillMeds');
    let prefillStr = urlPrefill;

    if (!prefillStr) {
      try {
        prefillStr = sessionStorage.getItem('rfq_prefill_meds');
      } catch (_) {}
    }

    if (openCreate === 'true') {
      if (prefillStr) {
        try {
          const decoded =
            typeof prefillStr === 'string' && prefillStr.startsWith('%')
              ? JSON.parse(decodeURIComponent(prefillStr))
              : typeof prefillStr === 'string'
              ? JSON.parse(prefillStr)
              : prefillStr;

          if (Array.isArray(decoded) && decoded.length > 0) {
            const prefillList = decoded.map((d: any) => ({
              medicineId: d.medicineId || d._id || d.id,
              medicineName: d.name || d.medicineName,
              sku: d.sku || d.barcode || '',
              unit: d.unit || 'Hộp',
              currentStock: Number(d.currentStock || d.stock || 0),
              quantityRequested: Number(d.suggestedOrderQty || d.quantityRequested || d.quantity || 100),
              targetPrice: Number(d.price || d.targetPrice || d.unitPrice || 0),
              nationalDrugCode: d.nationalDrugCode || d.registration_number || '',
              declaredPrice: Number(d.price || d.declaredPrice || d.targetPrice || 0),
            }));
            setSelectedMedicineIds(prefillList);
            setFormTitle(`Đợt chào giá nhập bổ sung kho (Chuẩn GPP) - ${new Date().toLocaleDateString('vi-VN')}`);
          }
        } catch (e) {
          console.error('Lỗi khi phân tích danh sách thuốc cần chào giá', e);
        } finally {
          try {
            sessionStorage.removeItem('rfq_prefill_meds');
          } catch (_) {}
        }
      }
      setShowCreateModal(true);
      setSearchParams(
        (prev) => {
          prev.delete('openCreateRFQ');
          prev.delete('prefillMeds');
          return prev;
        },
        { replace: true }
      );
    }
  }, [searchParams, medicines]);

  // Filtered RFQs
  const filteredRfqs = useMemo(() => {
    if (!Array.isArray(rfqs)) return [];
    return rfqs.filter((r) => {
      if (!r) return false;
      const matchSearch =
        r.rfqCode?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        r.title?.toLowerCase().includes(searchQuery.toLowerCase());
      const matchStatus = statusFilter === 'all' || r.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [rfqs, searchQuery, statusFilter]);

  // Statistics
  const stats = useMemo(() => {
    if (!Array.isArray(rfqs)) return { total: 0, active: 0, awarded: 0, draft: 0 };
    const total = rfqs.length;
    const active = rfqs.filter((r) => r && (r.status === 'SENT' || r.status === 'IN_REVIEW')).length;
    const awarded = rfqs.filter((r) => r && r.status === 'AWARDED').length;
    const draft = rfqs.filter((r) => r && r.status === 'DRAFT').length;
    return { total, active, awarded, draft };
  }, [rfqs]);

  // Handle Send RFQ Bulk (Sử dụng modal xác nhận tùy chỉnh thay thế window.confirm)
  const handleSendRfq = (id: string, code: string) => {
    confirmAction({
      title: 'Xác nhận phát tán RFQ đồng loạt',
      description: `Bạn có chắc chắn muốn gửi RFQ [${code}] đồng loạt đến tất cả NCC được mời? Hệ thống sẽ kích hoạt gửi thư mời và liên kết chào giá trực tuyến cho các nhà cung cấp.`,
      confirmText: 'Gửi RFQ ngay',
      variant: 'primary',
      onConfirm: async () => {
        try {
          await rfqService.sendRfq(id);
          showToast(`Đã gửi RFQ ${code} hàng loạt thành công!`, 'success');
          loadData();
        } catch (err: any) {
          showToast(`Lỗi gửi RFQ: ${err?.response?.data?.message || err.message}`, 'error');
        }
      },
    });
  };

  // Trích xuất danh sách danh mục (category) từ medicines
  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    if (Array.isArray(medicines)) {
      medicines.forEach((m) => {
        if (m?.category) set.add(m.category.trim());
      });
    }
    return Array.from(set).sort();
  }, [medicines]);

  // Ngưỡng tồn kho tối thiểu đồng bộ theo màn Kho Tổng (safetyStock / minStock mặc định 50)
  const getMinThreshold = (m: any) =>
    Number(m?.minStock ?? m?.safetyStock ?? m?.reorderPoint ?? 50);

  // Bộ lọc danh mục dược phẩm đồng bộ như bên kho
  const filteredCatalogMedicines = useMemo(() => {
    if (!Array.isArray(medicines)) return [];
    return medicines.filter((m) => {
      if (!m) return false;
      const q = medSearchQuery.toLowerCase().trim();
      const medId = String(m._id || m.id || '');
      const skuVal = String(m.sku || m.barcode || (medId ? medId.slice(-6).toUpperCase() : ''));
      const nameMatch = (m.name || '').toLowerCase().includes(q);
      const skuMatch = skuVal.toLowerCase().includes(q) || medId.toLowerCase().includes(q);
      const ingredientVal = m.active_ingredient || m.ingredient || m.activeIngredient || '';
      const ingredientMatch = ingredientVal.toLowerCase().includes(q);
      const regMatch = String(m.registration_number || m.national_drug_code || m.registrationNumber || '').toLowerCase().includes(q);
      const matchSearch = !q || nameMatch || skuMatch || ingredientMatch || regMatch;

      const matchCategory = selectedMedCategory === 'all' || (m.category || '').trim() === selectedMedCategory;

      const stock = Number(m.stock || 0);
      const minThreshold = getMinThreshold(m);
      let matchStock = true;
      if (medStockFilter === 'out_of_stock') {
        matchStock = stock <= 0;
      } else if (medStockFilter === 'low_stock') {
        matchStock = stock > 0 && stock <= minThreshold;
      }

      return matchSearch && matchCategory && matchStock;
    });
  }, [medicines, medSearchQuery, selectedMedCategory, medStockFilter]);

  // Đặt lại số dòng hiển thị về 50 mỗi khi thay đổi từ khóa hoặc bộ lọc
  useEffect(() => {
    setCatalogDisplayLimit(50);
  }, [medSearchQuery, selectedMedCategory, medStockFilter]);

  // Mở modal tạo RFQ và làm tươi tồn kho Kho Tổng (CENTRAL_WH) theo thời gian thực
  const openCreateModal = () => {
    setFormTitle(`Yêu cầu báo giá dược phẩm - ${new Date().toLocaleDateString('vi-VN')}`);
    setFormDeadline(new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0]);
    setFormMinShelfLife(18);
    setFormPaymentTerms(30);
    setFormNotes('');
    setMedSearchQuery('');
    setSelectedMedCategory('all');
    setMedStockFilter('all');
    setCatalogDisplayLimit(50);
    setSelectedMedicineIds([]);
    setSelectedSupplierIds([]);
    setShowCreateModal(true);

    medicineService
      .getMedicinesDropdown('CENTRAL_WH', true)
      .then((medList) => {
        const validMeds = Array.isArray(medList)
          ? medList
          : Array.isArray((medList as any)?.data)
          ? (medList as any).data
          : Array.isArray((medList as any)?.medicines)
          ? (medList as any).medicines
          : [];
        if (validMeds.length > 0) {
          setMedicines(validMeds);
        }
      })
      .catch(() => {});
  };

  // Thêm thuốc từ danh mục kho vào danh sách chào giá (Tự động lấy Giá trần chuẩn GPP / BYT)
  const handleAddMedicineToRfq = (medId: string) => {
    const med = medicines.find((m) => (m._id || m.id) === medId);
    if (!med) return;
    if (selectedMedicineIds.some((item) => item.medicineId === medId)) return;
    const stock = Number(med.stock || 0);
    const defaultQty = stock <= 0 ? 100 : 50;
    // Chỉ lấy giá kê khai chính thức GPP/BYT, không dùng giá bán lẻ của cửa hàng
    const declared = med.declaredPrice || med.declared_price || med.gppCeilingPrice;
    const gppCeilingPrice = declared && Number(declared) > 0 ? Number(declared) : undefined;
    const nationalDrugCode = med.national_drug_code || med.registration_number || med.registrationNumber || '';
    const resolvedSku = med.sku || med.barcode || (medId ? String(medId).slice(-6).toUpperCase() : '');

    setSelectedMedicineIds((prev) => [
      ...prev,
      {
        medicineId: medId,
        medicineName: med.name,
        sku: resolvedSku,
        unit: med.unit || (med.units?.[0]?.unitName) || 'Hộp',
        currentStock: stock,
        quantityRequested: defaultQty,
        targetPrice: gppCeilingPrice || 0,
        nationalDrugCode: nationalDrugCode,
        declaredPrice: gppCeilingPrice,
      },
    ]);
  };

  // Chọn hàng loạt các thuốc đang thiếu hụt (Hết hàng hoặc Tồn <= Ngưỡng an toàn) vào RFQ kèm Giá trần GPP
  const handleAddAllShortageMedicines = () => {
    const shortageMeds = medicines.filter((m) => {
      const stock = Number(m.stock || 0);
      const minThreshold = getMinThreshold(m);
      return stock <= minThreshold;
    });

    if (shortageMeds.length === 0) {
      showToast('Tất cả dược phẩm trong kho hiện tại đều đang ở mức an toàn!', 'info');
      return;
    }

    const newItems = shortageMeds
      .filter((m) => !selectedMedicineIds.some((it) => it.medicineId === (m._id || m.id)))
      .map((m) => {
        const mId = String(m._id || m.id || '');
        const stock = Number(m.stock || 0);
        // Chỉ lấy giá kê khai chính thức GPP/BYT, không fallback sang giá bán lẻ
        const declared = m.declaredPrice || m.declared_price || m.gppCeilingPrice;
        const gppPrice = declared && Number(declared) > 0 ? Number(declared) : undefined;
        const ndc = m.national_drug_code || m.registration_number || m.registrationNumber || '';
        const resolvedSku = m.sku || m.barcode || (mId ? mId.slice(-6).toUpperCase() : '');
        return {
          medicineId: mId,
          medicineName: m.name,
          sku: resolvedSku,
          unit: m.unit || (m.units?.[0]?.unitName) || 'Hộp',
          currentStock: stock,
          quantityRequested: stock <= 0 ? 100 : 50,
          targetPrice: gppPrice || 0,
          declaredPrice: gppPrice,
          nationalDrugCode: ndc,
        };
      });

    if (newItems.length === 0) {
      showToast('Tất cả các thuốc thiếu hụt đã có trong danh sách chào giá.', 'info');
      return;
    }

    setSelectedMedicineIds((prev) => [...prev, ...newItems]);
  };

  // Submit Create RFQ
  const handleCreateSubmit = async () => {
    if (!formTitle.trim()) {
      showToast('Vui lòng nhập tiêu đề RFQ', 'warning');
      return;
    }
    if (selectedMedicineIds.length === 0) {
      showToast('Vui lòng chọn ít nhất 1 mặt hàng thuốc cần báo giá', 'warning');
      return;
    }
    if (selectedSupplierIds.length === 0) {
      showToast('Vui lòng chọn ít nhất 1 Nhà cung cấp', 'warning');
      return;
    }

    const targetSuppliers = suppliers
      .filter((s) => selectedSupplierIds.includes(s._id || s.id || ''))
      .map((s: any) => ({
        supplierId: s._id || s.id || '',
        supplierName: s.name,
        email: s.contact_info || s.email || `${s._id}@pharma-supplier.vn`,
        phone: s.phone || s.salesRep?.phone || '0901234567',
        salesRepName: s.salesRep?.fullName || s.contactPerson || 'Trình dược viên',
        salesRepPhone: s.salesRep?.phone || s.phone || '',
      }));

    const payload: CreateRfqPayload = {
      title: formTitle,
      deadline: formDeadline,
      minShelfLifeMonths: Number(formMinShelfLife),
      requiredPaymentTermDays: Number(formPaymentTerms),
      items: selectedMedicineIds,
      targetSuppliers,
      notes: formNotes,
    };

    try {
      setIsSubmitting(true);
      await rfqService.createRfq(payload);
      showToast('Đã tạo thành công Yêu cầu báo giá (RFQ)!', 'success');
      setShowCreateModal(false);
      loadData();
    } catch (err: any) {
      showToast(`Lỗi tạo RFQ: ${err?.response?.data?.message || err.message}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Sao chép tin nhắn mời chào giá kèm Magic Link gửi qua Zalo/Email cho Bộ phận Sale NCC
  const handleCopyMagicLink = (target: any, rfq: RequestForQuotationData) => {
    if (!target.token) {
      showToast('Chưa có mã Token liên kết cho NCC này.', 'warning');
      return;
    }
    const origin = window.location.origin;
    const link = `${origin}/supplier-quote/${target.token}`;
    const message =
      `Kính gửi Anh/Chị ${target.salesRepName || 'Bộ phận Kinh doanh (Sale)'} - ${target.supplierName},\n\n` +
      `Phòng Thu Mua Hệ thống Chuỗi Nhà thuốc ABC Pharmacy trân trọng gửi lời mời tham gia báo giá cho đợt thu mua [${rfq.rfqCode} - ${rfq.title}].\n\n` +
      `👉 Truy cập Liên kết Chào giá Bảo mật riêng của Quý công ty (không cần đăng nhập tài khoản):\n${link}\n\n` +
      `📋 Nội dung cần khai báo trên link:\n` +
      `- Đơn giá cơ bản & Bảng đơn giá theo bậc số lượng (nếu có chính sách chiết khấu mua sỉ)\n` +
      `- Số lượng đặt hàng tối thiểu (MOQ - Minimum Order Quantity) cho từng mặt hàng\n` +
      `- Hạn sử dụng cam kết (yêu cầu ≥ ${rfq.minShelfLifeMonths || 18} tháng) & Thời hạn công nợ\n\n` +
      `⏰ Hạn chót nhận báo giá: ${new Date(rfq.deadline).toLocaleDateString('vi-VN')}\n` +
      `🔒 Lưu ý: Liên kết này gắn định danh riêng cho ${target.supplierName}, bảng giá được bảo mật tuyệt đối với các nhà cung cấp khác.\n` +
      `Trân trọng cảm ơn!`;
    navigator.clipboard.writeText(message);
    showToast(
      `Đã sao chép lời mời & link báo giá gửi Bộ phận Sale [${target.supplierName}]! Anh/chị có thể dán (Ctrl+V) vào Zalo hoặc Email.`,
      'success',
    );
  };

  // Sao chép riêng đường dẫn URL Magic Link cho Bộ phận Sale NCC
  const handleCopyDirectUrl = (target: any) => {
    if (!target.token) {
      showToast('Chưa có mã Token liên kết cho NCC này.', 'warning');
      return;
    }
    const link = `${window.location.origin}/supplier-quote/${target.token}`;
    navigator.clipboard.writeText(link);
    showToast(`Đã sao chép đường link báo giá trực tiếp của [${target.supplierName}]!`, 'info');
  };

  // Open Matrix Comparison
  const openMatrixModal = (rfq: RequestForQuotationData) => {
    setSelectedRfq(rfq);
    setShowMatrixModal(true);
  };

  // Open Add Quote (Khởi tạo đầy đủ MOQ và mảng bậc giá cho từng mặt hàng)
  const openAddQuoteModal = (rfq: RequestForQuotationData) => {
    if (!rfq) return;
    setSelectedRfq(rfq);
    setQuoteSupplierId(rfq.targetSuppliers?.[0]?.supplierId || '');
    setQuotePaymentDays(rfq.requiredPaymentTermDays || 30);
    setQuoteDeliveryDays(2);
    setQuoteNotes('');
    const initialItemPrices: {
      [medId: string]: {
        price: number;
        shelfLife: number;
        qty: number;
        moq: number;
        priceTiers: QuotationPriceTier[];
      };
    } = {};
    (rfq.items || []).forEach((item) => {
      if (!item) return;
      const basePrice = item.targetPrice ? Math.round(item.targetPrice * 0.95) : 45000;
      const reqQty = item.quantityRequested || 100;
      initialItemPrices[item.medicineId] = {
        price: basePrice,
        shelfLife: 24,
        qty: reqQty,
        moq: Math.min(reqQty, 50),
        priceTiers: [],
      };
    });
    setQuoteItemPrices(initialItemPrices);
    setShowAddQuoteModal(true);
  };

  // Submit Manual Quote (Tính tổng chuẩn xác dựa trên Đơn giá bậc thang & MOQ)
  const handleSubmitQuote = async () => {
    if (!selectedRfq || !quoteSupplierId) return;
    const supp = suppliers.find((s) => (s._id || s.id) === quoteSupplierId) || {
      name: selectedRfq.targetSuppliers?.find((s) => s.supplierId === quoteSupplierId)?.supplierName || 'NCC',
    };

    let total = 0;
    const items = (selectedRfq?.items || []).map((item) => {
      const entry = quoteItemPrices[item.medicineId];
      const p = entry?.price || 0;
      const shelf = entry?.shelfLife || 24;
      const qty = entry?.qty || item.quantityRequested || 0;
      const moq = Math.max(1, Number(entry?.moq || 1));
      const priceTiers = entry?.priceTiers || [];
      const pricing = calculateRfqItemTieredPricing(p, item.quantityRequested || qty, priceTiers, moq, 0);
      total += pricing.lineTotal;

      return {
        medicineId: item.medicineId,
        medicineName: item.medicineName,
        quotedPrice: p,
        moq: pricing.moq,
        priceTiers: pricing.normalizedTiers,
        offeredShelfLifeMonths: shelf,
        availableQuantity: qty,
        notes: 'Hàng chính hãng chuẩn GMP',
      };
    });

    const payload: SubmitQuotePayload = {
      supplierId: quoteSupplierId,
      supplierName: supp.name,
      paymentTermsDays: Number(quotePaymentDays),
      deliveryDays: Number(quoteDeliveryDays),
      items,
      totalAmount: total,
      notes: quoteNotes,
    };

    try {
      setIsSubmitting(true);
      const rfqId = selectedRfq._id || selectedRfq.id || '';
      await rfqService.submitQuotation(rfqId, payload);
      showToast('Đã ghi nhận báo giá NCC (kèm MOQ & bậc giá) thành công!', 'success');
      setShowAddQuoteModal(false);

      // Tự động làm tươi ngay lập tức selectedRfq để bảng ma trận nhảy số realtime không cần F5
      const freshRfq = await rfqService.getRfqById(rfqId);
      if (freshRfq) {
        setSelectedRfq(freshRfq);
      }
      loadData();
    } catch (err: any) {
      showToast(`Lỗi nộp báo giá: ${err?.response?.data?.message || err.message}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Mở modal xác nhận Chọn thầu & Kiểm tra điều kiện MOQ của báo giá được chọn
  const handleAward = (quotation: SupplierQuotation) => {
    if (!selectedRfq) return;
    const unmetMoqItems: { medicineName: string; requestedQty: number; moq: number; unit: string }[] = [];

    (selectedRfq.items || []).forEach((rfqItem) => {
      const qItem = quotation.items?.find((it) => it.medicineId === rfqItem.medicineId);
      if (!qItem) return;
      const moq = Number(qItem.moq || 1);
      const reqQty = Number(rfqItem.quantityRequested || 0);
      if (moq > 1 && reqQty < moq) {
        unmetMoqItems.push({
          medicineName: rfqItem.medicineName,
          requestedQty: reqQty,
          moq,
          unit: rfqItem.unit || 'Hộp',
        });
      }
    });

    setAwardModal({
      quotation,
      unmetMoqItems,
      adjustToMoq: unmetMoqItems.length > 0, // Mặc định bật gợi ý nâng SL lên bằng MOQ nếu có mặt hàng chưa đủ MOQ
    });
  };

  // Thực thi chọn thầu & phát hành PO (kèm cờ adjustToMoq)
  const confirmAwardExecution = async () => {
    if (!selectedRfq || !awardModal) return;
    const { quotation, adjustToMoq } = awardModal;
    try {
      setIsSubmitting(true);
      await rfqService.awardRfq(selectedRfq._id || selectedRfq.id || '', {
        quotationId: quotation.quotationId,
        supplierId: quotation.supplierId,
        adjustToMoq,
        reason: adjustToMoq
          ? 'Giá cạnh tranh, đáp ứng hạn dùng GSP và đã tự động điều chỉnh SL đặt đạt MOQ của NCC'
          : 'Giá cạnh tranh, đáp ứng đầy đủ yêu cầu Hạn dùng và thời hạn công nợ',
      });
      showToast(
        `Đã chọn thầu thành công cho ${quotation.supplierName} và phát hành Đơn đặt hàng PO${
          adjustToMoq ? ' (đã điều chỉnh SL khớp MOQ)' : ''
        }!`,
        'success',
      );
      setAwardModal(null);
      setShowMatrixModal(false);
      loadData();
    } catch (err: any) {
      showToast(`Lỗi chọn thầu: ${err?.response?.data?.message || err.message}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 animate-in fade-in duration-200">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl">
              <FileText size={24} />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                Mời Báo Giá Nhà Cung Cấp
                <span className="text-[10px] bg-blue-100 text-blue-800 font-mono px-2 py-0.5 rounded-full font-bold">
                  Thu mua tập trung
                </span>
              </h1>
              <p className="text-xs text-slate-500 font-medium">
                Gom nhu cầu thiếu hụt, gửi lời mời báo giá đồng loạt cho Nhà cung cấp và so sánh chọn thầu chống hàng cận hạn.
              </p>
            </div>
          </div>
        </div>

        <button
          onClick={openCreateModal}
          className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md shadow-blue-500/20 transition-all active:scale-95"
        >
          <Plus size={16} />
          Tạo đợt mời báo giá
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Tổng số RFQ</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{stats.total}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Tất cả phiên chào giá</p>
          </div>
          <div className="p-3 bg-slate-100 text-slate-600 rounded-xl">
            <Layers size={22} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-amber-500 uppercase tracking-wider">Đang chào giá</p>
            <p className="text-2xl font-black text-amber-600 mt-1">{stats.active}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Chờ NCC gửi bảng giá</p>
          </div>
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
            <Clock size={22} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-sky-500 uppercase tracking-wider">Đã chọn thầu</p>
            <p className="text-2xl font-black text-sky-600 mt-1">{stats.awarded}</p>
            <p className="text-[11px] text-sky-600 font-semibold mt-0.5">Đã tự động phát hành PO</p>
          </div>
          <div className="p-3 bg-sky-50 text-sky-600 rounded-xl">
            <Award size={22} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-indigo-500 uppercase tracking-wider">Tiết kiệm trung bình</p>
            <p className="text-2xl font-black text-indigo-600 mt-1">8.5%</p>
            <p className="text-[11px] text-indigo-600 font-semibold mt-0.5">Nhờ so sánh giá đa nguồn</p>
          </div>
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
            <TrendingDown size={22} />
          </div>
        </div>
      </div>

      {/* KHỐI GIẢI THÍCH NGỮ CẢNH GỬI LINK BÁO GIÁ CHO BỘ PHẬN SALE NCC & CHÍNH SÁCH MOQ / ĐƠN GIÁ THEO SỐ LƯỢNG */}
      <div className="bg-gradient-to-br from-blue-50/90 via-white to-indigo-50/60 border border-blue-200/80 rounded-2xl p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-100 text-blue-700 rounded-xl shrink-0">
              <Info size={18} />
            </div>
            <div>
              <h2 className="text-sm font-black text-slate-900">
                Ngữ cảnh Quy trình Gửi Link Báo Giá cho Bộ phận Sale Nhà cung cấp (Magic Link) & Chính sách MOQ
              </h2>
              <p className="text-[11px] text-slate-600">
                Áp dụng thực tế ngành Dược B2B: Bộ phận Sale / Trình dược viên của NCC nhận link qua Zalo/Email, không cần tài khoản hệ thống.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowWorkflowGuide((prev) => !prev)}
            className="text-[11px] font-bold text-blue-700 hover:bg-blue-100 px-3 py-1.5 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            {showWorkflowGuide ? 'Thu gọn' : 'Xem quy trình'}
          </button>
        </div>

        {showWorkflowGuide && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-1 text-xs">
            <div className="bg-white/95 border border-slate-200/80 rounded-xl p-3.5 space-y-1">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-[11px] font-black">
                1
              </span>
              <h3 className="font-bold text-slate-900 text-xs">Gửi Magic Link cho Sale NCC</h3>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Khi khởi tạo RFQ, hệ thống tự sinh <strong>mã truy cập bảo mật riêng</strong> cho từng NCC. Phòng Thu
                Mua copy lời mời gửi qua Zalo/Email trực tiếp cho nhân viên Sale (Trình dược viên) phụ trách.
              </p>
            </div>

            <div className="bg-white/95 border border-slate-200/80 rounded-xl p-3.5 space-y-1">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-indigo-600 text-white text-[11px] font-black">
                2
              </span>
              <h3 className="font-bold text-slate-900 text-xs">Cách ly giá & Không cần đăng nhập</h3>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Sale NCC bấm link là mở ngay biểu mẫu chào giá định danh theo công ty mình. Mỗi NCC chỉ thấy đúng danh
                mục mời thầu và <strong>không xem được giá đối thủ</strong>.
              </p>
            </div>

            <div className="bg-white/95 border border-amber-200/90 rounded-xl p-3.5 space-y-1">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-500 text-white text-[11px] font-black">
                3
              </span>
              <h3 className="font-bold text-slate-900 text-xs">Khai báo MOQ (SL đặt tối thiểu)</h3>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                <strong>MOQ (Minimum Order Quantity)</strong> là số lượng tối thiểu NCC yêu cầu đặt cho mỗi mặt hàng.
                Ma trận tự cảnh báo nếu SL đặt chưa đạt MOQ và hỗ trợ nâng SL khớp MOQ khi sinh PO.
              </p>
            </div>

            <div className="bg-white/95 border border-teal-200/90 rounded-xl p-3.5 space-y-1">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-teal-600 text-white text-[11px] font-black">
                4
              </span>
              <h3 className="font-bold text-slate-900 text-xs">Đơn giá theo bậc số lượng</h3>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                NCC khai báo nhiều mốc giá mua sỉ (VD: ≥ 100, ≥ 500 hộp). Hệ thống tự áp dụng{' '}
                <strong>đơn giá bậc thang tốt nhất</strong> và gợi ý tăng SL để đạt mức chiết khấu sâu hơn.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col sm:flex-row justify-between gap-3 items-center">
        <div className="relative w-full sm:w-80">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Tìm theo mã RFQ, tiêu đề..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <span className="text-xs text-slate-500 font-medium">Trạng thái:</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-700 font-semibold outline-none"
          >
            <option value="all">Tất cả trạng thái</option>
            <option value="DRAFT">Nháp (DRAFT)</option>
            <option value="SENT">Đã gửi NCC (SENT)</option>
            <option value="IN_REVIEW">Đang so sánh (IN_REVIEW)</option>
            <option value="AWARDED">Đã chọn thầu (AWARDED)</option>
          </select>
        </div>
      </div>

      {/* Table RFQ List */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-400 flex flex-col items-center gap-2">
            <Loader2 className="animate-spin text-emerald-600" size={28} />
            <span className="text-xs">Đang tải danh sách Yêu cầu báo giá...</span>
          </div>
        ) : filteredRfqs.length === 0 ? (
          <div className="p-12 text-center text-slate-400">
            <FileText size={40} className="mx-auto text-slate-300 mb-2" />
            <p className="text-sm font-bold text-slate-600">Chưa có Yêu cầu báo giá nào</p>
            <p className="text-xs text-slate-400 mt-1">Bấm nút "Tạo Yêu Cầu Báo Giá (RFQ)" để bắt đầu chào thầu.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4">Mã RFQ</th>
                  <th className="py-3.5 px-4">Tiêu đề yêu cầu</th>
                  <th className="py-3.5 px-4">Số mặt hàng</th>
                  <th className="py-3.5 px-4">NCC Mời / Nộp</th>
                  <th className="py-3.5 px-4">Hạn chót</th>
                  <th className="py-3.5 px-4">Ràng buộc HSD</th>
                  <th className="py-3.5 px-4">Trạng thái</th>
                  <th className="py-3.5 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {(filteredRfqs || []).map((rfq) => {
                  const itemsCount = rfq.items?.length || 0;
                  const suppliersCount = rfq.targetSuppliers?.length || 0;
                  const quotesCount = rfq.quotations?.length || 0;

                  return (
                    <tr key={rfq._id || rfq.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-4 font-mono font-bold text-blue-600">{rfq.rfqCode}</td>
                      <td className="py-3.5 px-4">
                        <span className="font-bold text-slate-900 block">{rfq.title}</span>
                        <span className="text-[11px] text-slate-400">Tạo bởi: {rfq.createdByName || 'Quản lý thu mua'}</span>
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-slate-700">
                        {itemsCount} loại thuốc
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="font-bold text-slate-800">{quotesCount}</span> / {suppliersCount} NCC
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        {new Date(rfq.deadline).toLocaleDateString('vi-VN')}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-flex items-center gap-1 bg-amber-50 text-amber-700 font-semibold px-2 py-0.5 rounded text-[11px] border border-amber-200">
                          ≥ {rfq.minShelfLifeMonths || 18} tháng
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        {rfq.status === 'DRAFT' && (
                          <span className="bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded-full text-[10px]">
                            Bản nháp
                          </span>
                        )}
                        {rfq.status === 'SENT' && (
                          <span className="bg-blue-100 text-blue-800 font-bold px-2 py-0.5 rounded-full text-[10px]">
                            Đã gửi NCC
                          </span>
                        )}
                        {rfq.status === 'IN_REVIEW' && (
                          <span className="bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full text-[10px]">
                            Đã có {quotesCount} báo giá
                          </span>
                        )}
                        {rfq.status === 'AWARDED' && (
                          <span className="bg-sky-100 text-sky-800 font-bold px-2 py-0.5 rounded-full text-[10px] flex items-center gap-1 w-fit">
                            <CheckCircle2 size={11} /> Đã chọn thầu
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                        {rfq.status === 'DRAFT' && (
                          <button
                            onClick={() => handleSendRfq(rfq._id || rfq.id || '', rfq.rfqCode)}
                            className="px-2.5 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1"
                          >
                            <Send size={13} /> Gửi NCC
                          </button>
                        )}
                        {rfq.status !== 'DRAFT' && (
                          <>
                            <button
                              onClick={() => openAddQuoteModal(rfq)}
                              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-colors"
                              title="Ghi nhận báo giá từ NCC gửi về"
                            >
                              + Báo giá
                            </button>
                            <button
                              onClick={() => openMatrixModal(rfq)}
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1 shadow-sm"
                            >
                              Ma trận so sánh
                              <ChevronRight size={14} />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL 1: TẠO RFQ MỚI (Portal gắn trực tiếp vào body, không bị Sidebar/Header che khuất) */}
      {showCreateModal && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-slate-900/70 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-100 w-full max-w-5xl my-auto flex flex-col max-h-[90vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-900 text-white shrink-0">
              <div className="flex items-center gap-2">
                <FileText size={20} className="text-blue-400" />
                <h3 className="font-bold text-sm">Tạo Yêu Cầu Báo Giá (RFQ) Hàng Loạt</h3>
              </div>
              <button onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors">
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Tiêu đề RFQ</label>
                <input
                  type="text"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  className="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-semibold outline-none focus:bg-white focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Hạn chót báo giá (Deadline)</label>
                  <input
                    type="date"
                    value={formDeadline}
                    onChange={(e) => setFormDeadline(e.target.value)}
                    className="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-semibold outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">HSD tối thiểu (Chống cận date)</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={6}
                      max={36}
                      value={formMinShelfLife}
                      onChange={(e) => setFormMinShelfLife(Number(e.target.value))}
                      className="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-bold text-amber-700 outline-none"
                    />
                    <span className="text-xs text-slate-500">tháng</span>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Yêu cầu công nợ</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={formPaymentTerms}
                      onChange={(e) => setFormPaymentTerms(Number(e.target.value))}
                      className="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-bold text-slate-800 outline-none"
                    />
                    <span className="text-xs text-slate-500">ngày</span>
                  </div>
                </div>
              </div>

              {/* DANH MỤC DƯỢC PHẨM ĐỒNG BỘ NHƯ BÊN KHO ĐỂ BÁO GIÁ */}
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5 uppercase tracking-wider">
                      <Warehouse size={15} className="text-blue-600" />
                      Danh Mục Dược Phẩm Bên Kho ({filteredCatalogMedicines.length}/{medicines.length})
                    </span>
                    <p className="text-[11px] text-slate-500">Tra cứu tồn kho thực tế và chọn các mặt hàng cần nhà cung cấp gửi báo giá</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddAllShortageMedicines}
                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-xs font-bold transition-colors shadow-sm"
                    title="Tự động chọn toàn bộ thuốc đang hết hàng hoặc sắp hết hàng vào danh sách chào giá"
                  >
                    <Zap size={13} className="text-amber-600" />
                    + Thêm tất cả thuốc thiếu hụt
                  </button>
                </div>

                {/* Thanh công cụ tìm kiếm và lọc danh mục như bên kho */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2 text-xs">
                  <div className="md:col-span-6 relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                    <input
                      type="text"
                      placeholder="Tìm theo tên thuốc, mã SKU, hoạt chất..."
                      value={medSearchQuery}
                      onChange={(e) => setMedSearchQuery(e.target.value)}
                      className="w-full pl-8 pr-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {medSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setMedSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  <div className="md:col-span-3">
                    <select
                      value={selectedMedCategory}
                      onChange={(e) => setSelectedMedCategory(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-700"
                    >
                      <option value="all">Tất cả nhóm dược lý</option>
                      {(availableCategories || []).map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-3 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setMedStockFilter('all')}
                      className={`flex-1 py-2 text-[11px] font-bold rounded-lg border transition-all ${
                        medStockFilter === 'all'
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Tất cả
                    </button>
                    <button
                      type="button"
                      onClick={() => setMedStockFilter('out_of_stock')}
                      className={`flex-1 py-2 text-[11px] font-bold rounded-lg border transition-all ${
                        medStockFilter === 'out_of_stock'
                          ? 'bg-red-600 text-white border-red-600'
                          : 'bg-white text-red-600 border-slate-200 hover:bg-red-50'
                      }`}
                      title="Thuốc có tồn kho bằng 0"
                    >
                      Hết hàng
                    </button>
                    <button
                      type="button"
                      onClick={() => setMedStockFilter('low_stock')}
                      className={`flex-1 py-2 text-[11px] font-bold rounded-lg border transition-all ${
                        medStockFilter === 'low_stock'
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-white text-amber-700 border-slate-200 hover:bg-amber-50'
                      }`}
                      title="Thuốc có tồn kho dưới ngưỡng an toàn ROP"
                    >
                      Sắp hết
                    </button>
                  </div>
                </div>

                {/* Bảng danh mục dược phẩm bên kho */}
                <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                  <div className="max-h-56 overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-100 text-slate-700 font-bold sticky top-0 z-10 text-[11px]">
                        <tr>
                          <th className="py-2 px-3">Tên dược phẩm & Hoạt chất</th>
                          <th className="py-2 px-3">SKU / Nhóm</th>
                          <th className="py-2 px-3 text-center">ĐVT</th>
                          <th className="py-2 px-3 text-center">Tồn kho</th>
                          <th className="py-2 px-3 text-right">Giá trần GPP / BYT</th>
                          <th className="py-2 px-3 text-right">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredCatalogMedicines.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="text-center py-6 text-slate-400 italic">
                              Không tìm thấy dược phẩm nào khớp với điều kiện lọc.
                            </td>
                          </tr>
                        ) : (
                          (filteredCatalogMedicines || []).slice(0, catalogDisplayLimit).map((med) => {
                            const medId = String(med._id || med.id || '');
                            const isSelected = selectedMedicineIds.some((it) => it.medicineId === medId);
                            const stock = Number(med.stock || 0);
                            const minThreshold = getMinThreshold(med);
                            const declared = med.declaredPrice || med.declared_price || med.gppCeilingPrice;
                            const gppPrice = declared && Number(declared) > 0 ? Number(declared) : undefined;
                            const ingredientDisplay = med.active_ingredient || med.ingredient || med.activeIngredient;
                            const skuDisplay = med.sku || med.barcode || (medId ? medId.slice(-6).toUpperCase() : 'N/A');

                            return (
                              <tr key={medId} className={`hover:bg-blue-50/40 transition-colors ${isSelected ? 'bg-blue-50/20' : ''}`}>
                                <td className="py-2 px-3">
                                  <span className="font-bold text-slate-900 block">{med.name}</span>
                                  {ingredientDisplay && (
                                    <span className="text-[10px] text-slate-500 block line-clamp-1">
                                      Hoạt chất: {ingredientDisplay}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3">
                                  <span className="font-mono text-[10px] text-slate-600 block">{skuDisplay}</span>
                                  <span className="text-[10px] text-blue-600 block line-clamp-1">{med.category || 'Chung'}</span>
                                </td>
                                <td className="py-2 px-3 text-center font-medium text-slate-700">
                                  {med.unit || (med.units?.[0]?.unitName) || 'Hộp'}
                                </td>
                                <td className="py-2 px-3 text-center">
                                  {stock <= 0 ? (
                                    <span className="bg-red-50 text-red-700 border border-red-200 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                      Hết hàng (0)
                                    </span>
                                  ) : stock <= minThreshold ? (
                                    <span className="bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                      Tồn thấp ({stock})
                                    </span>
                                  ) : (
                                    <span className="bg-sky-50 text-sky-700 border border-sky-200 px-1.5 py-0.5 rounded text-[10px] font-bold">
                                      Còn hàng ({stock})
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  {gppPrice ? (
                                    <>
                                      <span className="font-bold text-slate-800 block">
                                        {gppPrice.toLocaleString('vi-VN')} đ
                                      </span>
                                      <span className="text-[9px] text-teal-700 bg-teal-50 border border-teal-200 px-1 py-0.2 rounded font-mono font-bold inline-block">
                                        Trần GPP
                                      </span>
                                    </>
                                  ) : Number(med.price || 0) > 0 ? (
                                    <>
                                      <span className="text-[10px] text-slate-400 italic block">
                                        Chưa có trần BYT
                                      </span>
                                      <span className="text-[10px] font-semibold text-slate-600 block">
                                        Giá bán: {Number(med.price).toLocaleString('vi-VN')} đ
                                      </span>
                                    </>
                                  ) : (
                                    <span className="text-[10px] text-slate-400 italic block">
                                      Chưa xác định
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  {isSelected ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] text-sky-600 font-bold px-2 py-1 bg-sky-50 rounded">
                                      <Check size={13} /> Đã chọn
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleAddMedicineToRfq(medId)}
                                      className="px-2.5 py-1 bg-blue-50 hover:bg-blue-600 hover:text-white text-blue-700 font-bold rounded text-xs transition-colors inline-flex items-center gap-1 shadow-sm"
                                    >
                                      <Plus size={12} /> Thêm
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                  {filteredCatalogMedicines.length > catalogDisplayLimit && (
                    <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-600">
                      <span>
                        Đang hiển thị {Math.min(catalogDisplayLimit, filteredCatalogMedicines.length)} / {filteredCatalogMedicines.length} mặt hàng
                      </span>
                      <button
                        type="button"
                        onClick={() => setCatalogDisplayLimit((prev) => prev + 50)}
                        className="px-2.5 py-1 bg-white hover:bg-blue-50 text-blue-700 font-bold border border-blue-200 rounded transition-colors"
                      >
                        Xem thêm (+50)
                      </button>
                    </div>
                  )}
                </div>

                {/* DANH SÁCH CÁC MẶT HÀNG ĐÃ CHỌN ĐỂ YÊU CẦU BÁO GIÁ */}
                <div className="border-t border-slate-200 pt-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <Package size={14} className="text-indigo-600" />
                      Danh mục thuốc đã chọn gửi báo giá ({selectedMedicineIds.length} mặt hàng)
                    </span>
                    {selectedMedicineIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedMedicineIds([])}
                        className="text-[11px] text-red-600 hover:underline flex items-center gap-0.5"
                      >
                        <Trash2 size={11} /> Xóa tất cả
                      </button>
                    )}
                  </div>

                  {selectedMedicineIds.length === 0 ? (
                    <div className="bg-white p-5 rounded-lg border border-dashed border-slate-300 text-center text-slate-400 text-xs">
                      Chưa chọn dược phẩm nào. Hãy bấm <strong>"+ Thêm"</strong> từ danh mục kho ở trên.
                    </div>
                  ) : (
                    <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-slate-50 text-slate-600 font-bold text-[11px] border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-3 w-8">#</th>
                            <th className="py-2 px-3">Tên thuốc & Quy cách</th>
                            <th className="py-2 px-3 text-center">Tồn kho</th>
                            <th className="py-2 px-3 text-center w-28">SL cần chào</th>
                            <th className="py-2 px-3 text-right w-36">Giá trần mục tiêu</th>
                            <th className="py-2 px-3 text-right">Dự toán</th>
                            <th className="py-2 px-2 text-center w-8"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                          {(selectedMedicineIds || []).map((item, idx) => {
                            const subtotal = (item.quantityRequested || 0) * (item.targetPrice || 0);
                            return (
                              <tr key={item.medicineId} className="hover:bg-slate-50">
                                <td className="py-2.5 px-3 text-slate-400 font-bold">{idx + 1}</td>
                                <td className="py-2.5 px-3">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-bold text-slate-900">{item.medicineName}</span>
                                    {item.nationalDrugCode ? (
                                      <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-teal-50 text-teal-700 border border-teal-200" title="Mã Dược Quốc Gia / Số Đăng Ký BYT">
                                        Mã BYT: {item.nationalDrugCode}
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 text-slate-500">
                                        Chuẩn GPP
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2 mt-0.5 text-[10px] text-slate-400">
                                    <span>{item.sku ? `SKU: ${item.sku}` : 'SKU: Tự động'} • {item.unit}</span>
                                    {item.declaredPrice ? (
                                      <span className="text-sky-700 font-medium">
                                        • Giá trần BYT: {item.declaredPrice.toLocaleString('vi-VN')} đ
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-center font-mono text-[11px] text-slate-600">
                                  {item.currentStock !== undefined ? item.currentStock : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-center">
                                  <div className="flex items-center justify-center gap-1">
                                    <input
                                      type="number"
                                      min={1}
                                      value={item.quantityRequested}
                                      onChange={(e) => {
                                        const val = Math.max(1, parseInt(e.target.value) || 1);
                                        setSelectedMedicineIds((prev) =>
                                          prev.map((it) => (it.medicineId === item.medicineId ? { ...it, quantityRequested: val } : it))
                                        );
                                      }}
                                      className="w-16 px-2 py-1 text-xs border border-slate-300 rounded font-bold text-center focus:ring-1 focus:ring-blue-500"
                                    />
                                    <span className="text-[10px] text-slate-400">{item.unit}</span>
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  <div className="flex items-center justify-end gap-1">
                                    <input
                                      type="number"
                                      min={0}
                                      step={500}
                                      value={item.targetPrice || ''}
                                      onChange={(e) => {
                                        const val = Math.max(0, parseFloat(e.target.value) || 0);
                                        setSelectedMedicineIds((prev) =>
                                          prev.map((it) => (it.medicineId === item.medicineId ? { ...it, targetPrice: val } : it))
                                        );
                                      }}
                                      className="w-24 px-2 py-1 text-xs border border-slate-300 rounded font-bold text-right focus:ring-1 focus:ring-blue-500"
                                      placeholder="0"
                                    />
                                    <span className="text-[10px] text-slate-400">đ</span>
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right font-bold text-blue-700">
                                  {subtotal.toLocaleString('vi-VN')} đ
                                </td>
                                <td className="py-2.5 px-2 text-center">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedMedicineIds((prev) => prev.filter((it) => it.medicineId !== item.medicineId))}
                                    className="text-slate-400 hover:text-red-600 p-1 rounded hover:bg-red-50"
                                    title="Xóa khỏi đợt chào giá"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot className="bg-slate-50 border-t border-slate-200 font-bold text-xs">
                          <tr>
                            <td colSpan={3} className="py-2.5 px-3 text-slate-700 uppercase">
                              Tổng cộng ({selectedMedicineIds.length} loại thuốc):
                            </td>
                            <td className="py-2.5 px-3 text-center text-slate-900 font-black">
                              {selectedMedicineIds.reduce((sum, it) => sum + (it.quantityRequested || 0), 0).toLocaleString('vi-VN')}
                            </td>
                            <td className="py-2.5 px-3 text-right text-slate-500">Dự toán mục tiêu:</td>
                            <td className="py-2.5 px-3 text-right text-blue-900 font-black text-sm">
                              {selectedMedicineIds
                                .reduce((sum, it) => sum + (it.quantityRequested || 0) * (it.targetPrice || 0), 0)
                                .toLocaleString('vi-VN')}{' '}
                              đ
                            </td>
                            <td></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              {/* Danh sách NCC mời thầu */}
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2.5">
                <div className="space-y-1">
                  <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Users size={14} className="text-blue-600" />
                    Mời các Nhà cung cấp tham gia chào thầu ({selectedSupplierIds.length}):
                  </span>
                  <p className="text-[11px] text-slate-500">
                    Hệ thống sẽ tự sinh <strong>Magic Link bảo mật riêng</strong> gắn định danh cho bộ phận Sale / Trình
                    dược viên của từng NCC được chọn (Sale mở link điền MOQ & bảng đơn giá bậc thang không cần tài khoản).
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                  {(suppliers || []).map((s) => {
                    const sid = s._id || s.id || '';
                    const checked = selectedSupplierIds.includes(sid);
                    return (
                      <label key={sid} className="flex items-center gap-2 bg-white p-2 rounded-lg border border-slate-200 text-xs cursor-pointer hover:bg-blue-50/50">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedSupplierIds((prev) => [...prev, sid]);
                            else setSelectedSupplierIds((prev) => prev.filter((id) => id !== sid));
                          }}
                          className="rounded text-blue-600"
                        />
                        <span className="font-semibold text-slate-800 truncate">{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200 rounded-lg transition-colors"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleCreateSubmit}
                disabled={isSubmitting}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-md shadow-blue-500/20 disabled:opacity-50 transition-all cursor-pointer"
              >
                {isSubmitting ? 'Đang tạo...' : 'Lưu & Khởi Tạo RFQ'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* MODAL 2: MA TRẬN SO SÁNH BÁO GIÁ & CHỌN THẦU (QUOTATION MATRIX) */}
      {showMatrixModal && selectedRfq && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-slate-900/70 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-100 w-full max-w-5xl my-auto flex flex-col max-h-[90vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-slate-900 to-indigo-950 text-white shrink-0">
              <div>
                <h3 className="font-bold text-sm flex items-center gap-2">
                  Ma Trận So Sánh Báo Giá - {selectedRfq.rfqCode}
                  <span className="text-[10px] bg-indigo-500/30 text-indigo-200 px-2 py-0.5 rounded-full font-mono">
                    Ràng buộc HSD ≥ {selectedRfq.minShelfLifeMonths || 18} tháng
                  </span>
                </h3>
                <p className="text-xs text-slate-300">{selectedRfq.title}</p>
              </div>
              <button onClick={() => { setShowMatrixModal(false); setSelectedRfq(null); }} className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors">
                <X size={18} />
              </button>
            </div>

            {/* NỘI DUNG MA TRẬN SO SÁNH */}
            <div className="p-6 space-y-5 overflow-y-auto flex-1">
              {/* DANH SÁCH NCC & LINK BÁO GIÁ GỬI BỘ PHẬN SALE (MAGIC LINK) */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                    <Users size={15} className="text-indigo-600" />
                    Gửi Link Báo Giá Bảo Mật Cho Bộ Phận Sale NCC ({selectedRfq.targetSuppliers?.length || 0} NCC)
                  </span>
                  <span className="text-[11px] text-indigo-700 font-semibold">
                    Không cần đăng nhập • Cách ly giá giữa các NCC • Đồng bộ Realtime
                  </span>
                </div>

                {/* Hộp giải thích ngắn gọn ngữ cảnh gửi link cho Sale NCC */}
                <div className="bg-indigo-50/80 border border-indigo-200/80 rounded-lg px-3.5 py-2.5 text-[11px] text-indigo-950 flex items-start gap-2 leading-relaxed">
                  <Info size={14} className="text-indigo-600 shrink-0 mt-0.5" />
                  <span>
                    <strong>Ngữ cảnh gửi link:</strong> Nhân viên thu mua bấm <strong>"Copy Lời Mời (Zalo/Email)"</strong>{' '}
                    và gửi trực tiếp cho <strong>Nhân viên Kinh doanh (Sale) / Trình dược viên</strong> phụ trách của từng
                    NCC. Sale mở link sẽ thấy đúng danh mục cần mua của công ty mình, điền <strong>MOQ (SL tối thiểu)</strong>,{' '}
                    <strong>Đơn giá theo bậc số lượng</strong> và <strong>HSD cam kết</strong> rồi bấm gửi — dữ liệu lập tức
                    đổ về bảng so sánh bên dưới.
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {(selectedRfq?.targetSuppliers || []).map((target) => {
                    const quotation = selectedRfq.quotations?.find(
                      (q) => q.supplierId === target.supplierId
                    );
                    const hasSubmitted = Boolean(quotation || target.status === 'SUBMITTED');
                    return (
                      <div
                        key={target.supplierId}
                        className={`p-3.5 rounded-xl border flex flex-col justify-between gap-2.5 transition-all ${
                          hasSubmitted
                            ? 'bg-white border-sky-200 shadow-xs'
                            : 'bg-white border-slate-200 shadow-xs'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="font-bold text-xs text-slate-900 truncate" title={target.supplierName}>
                              {target.supplierName}
                            </span>
                            {hasSubmitted ? (
                              <span className="text-[10px] bg-sky-100 text-sky-800 font-bold px-2 py-0.5 rounded-full shrink-0">
                                Đã báo giá
                              </span>
                            ) : (
                              <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full shrink-0">
                                Đang chờ
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1">
                            Bộ phận Sale: <strong className="text-slate-700">{target.salesRepName || 'Trình dược viên'}</strong>
                            {target.salesRepPhone && (
                              <span className="font-mono text-indigo-600 block text-[10px]">
                                SĐT: {target.salesRepPhone}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-100 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopyMagicLink(target, selectedRfq)}
                            className="flex-1 py-1.5 px-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                            title="Sao chép đầy đủ tin nhắn mời chào giá và đường link gửi Zalo/Email cho Bộ phận Sale"
                          >
                            <Copy size={12} />
                            Copy Lời Mời
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyDirectUrl(target)}
                            className="py-1.5 px-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                            title="Chỉ sao chép đường link URL báo giá"
                          >
                            <Link size={12} />
                            URL
                          </button>
                          {target.token && (
                            <a
                              href={`/supplier-quote/${target.token}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg transition-colors"
                              title="Mở xem trước Cổng báo giá của Bộ phận Sale NCC này"
                            >
                              <ExternalLink size={13} />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* BẢNG MA TRẬN SO SÁNH GIÁ (TCO MATRIX) ĐỒNG BỘ 1-1 VỚI TẤT CẢ NCC ĐƯỢC MỜI */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
                <table className="w-full text-left border-collapse text-xs min-w-[700px]">
                  <thead>
                    <tr className="bg-slate-100/90 border-b border-slate-200">
                      <th className="py-3.5 px-4 font-bold text-slate-700 min-w-[240px] w-64">
                        Mặt hàng thuốc
                      </th>
                      <th className="py-3.5 px-3 font-bold text-slate-500 min-w-[90px] w-24 text-center">
                        Số lượng
                      </th>
                      {(selectedRfq?.targetSuppliers || []).map((target) => {
                        const quotation = selectedRfq.quotations?.find(
                          (q) => q.supplierId === target.supplierId
                        );
                        return (
                          <th
                            key={target.supplierId}
                            className={`py-3.5 px-4 border-l border-slate-200 min-w-[230px] ${
                              quotation ? 'bg-blue-50/50' : 'bg-slate-50/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-bold text-slate-900 block truncate" title={target.supplierName}>
                                {target.supplierName}
                              </span>
                              {quotation?.isSelected && (
                                <span className="text-[9px] bg-sky-600 text-white font-bold px-1.5 py-0.5 rounded shrink-0">
                                  TRÚNG THẦU
                                </span>
                              )}
                            </div>
                            {quotation ? (
                              <span className="text-[10px] text-slate-500 font-normal block mt-0.5">
                                Công nợ: {quotation.paymentTermsDays || 30} ngày • Giao: {quotation.deliveryDays || 2} ngày
                              </span>
                            ) : (
                              <span className="text-[10px] text-amber-600 font-medium block mt-0.5 italic">
                                ⏳ Đang chờ gửi báo giá
                              </span>
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selectedRfq?.items || []).map((item, itemIdx) => (
                      <tr key={item.medicineId || itemIdx} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3.5 px-4 font-bold text-slate-800">
                          <div className="text-slate-900 leading-snug">{item.medicineName}</div>
                          <div className="flex items-center gap-1.5 flex-wrap mt-1">
                            <span className="text-[10px] text-slate-500 font-medium bg-slate-100 px-1.5 py-0.5 rounded">
                              ĐVT: {item.unit || 'Hộp'}
                            </span>
                            {item.nationalDrugCode && (
                              <span className="px-1.5 py-0.5 bg-teal-50 text-teal-700 border border-teal-200 rounded font-mono text-[9px] font-bold">
                                SĐK BYT: {item.nationalDrugCode}
                              </span>
                            )}
                            {item.declaredPrice && item.declaredPrice > 0 ? (
                              <span className="text-[10px] text-sky-700 font-medium block w-full mt-0.5">
                                Trần kê khai BYT: {Number(item.declaredPrice).toLocaleString('vi-VN')} đ
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 font-semibold text-slate-700 text-center">
                          {(item.quantityRequested || 0).toLocaleString('vi-VN')}
                        </td>
                        {(selectedRfq?.targetSuppliers || []).map((target) => {
                          const quotation = selectedRfq.quotations?.find(
                            (q) => q.supplierId === target.supplierId
                          );
                          const qItem = quotation?.items?.find((it) => it.medicineId === item.medicineId);
                          const offeredMonths =
                            qItem?.offeredShelfLifeMonths ||
                            (qItem as any)?.committedShelfLifeMonths ||
                            (qItem as any)?.shelfLife ||
                            selectedRfq.minShelfLifeMonths ||
                            24;
                          const isCompliant = qItem?.isCompliantShelfLife !== false;
                          const pricing = qItem
                            ? calculateRfqItemTieredPricing(
                                qItem.quotedPrice,
                                item.quantityRequested || 0,
                                qItem.priceTiers,
                                qItem.moq,
                                qItem.discountPercent || 0,
                              )
                            : null;
                          const effectivePrice = pricing ? pricing.effectiveUnitPrice : Number(qItem?.quotedPrice || 0);
                          const isOverCeiling = Boolean(
                            qItem?.isExceedingDeclaredPrice ||
                            (item.declaredPrice && qItem && effectivePrice > item.declaredPrice)
                          );

                          return (
                            <td
                              key={target.supplierId}
                              className={`py-3.5 px-4 border-l border-slate-200 align-top ${
                                quotation ? 'bg-white' : 'bg-slate-50/30'
                              }`}
                            >
                              {qItem && pricing ? (
                                <div className="space-y-1.5">
                                  {/* Đơn giá thực tế áp dụng & So sánh giá gốc nếu ăn bậc giá */}
                                  <div className="flex items-center justify-between gap-1 flex-wrap">
                                    <div className="flex items-baseline gap-1.5 flex-wrap">
                                      <span className="font-extrabold text-slate-900 text-sm">
                                        {effectivePrice.toLocaleString('vi-VN')} đ
                                      </span>
                                      {pricing.appliedTierMinQuantity && effectivePrice !== Number(qItem.quotedPrice) && (
                                        <span className="text-[10px] text-slate-400 line-through font-medium">
                                          {Number(qItem.quotedPrice).toLocaleString('vi-VN')} đ
                                        </span>
                                      )}
                                    </div>
                                    {isOverCeiling && (
                                      <span
                                        className="text-[9px] bg-rose-100 text-rose-700 border border-rose-200 font-black px-1.5 py-0.5 rounded"
                                        title="Giá chào vượt mức kê khai trần theo Nghị định 54/2017"
                                      >
                                        Vượt trần BYT
                                      </span>
                                    )}
                                  </div>

                                  {/* Nhãn HSD & MOQ (Minimum Order Quantity) */}
                                  <div className="flex items-center gap-1 flex-wrap">
                                    {isCompliant ? (
                                      <span className="text-[10px] text-sky-700 bg-sky-50 px-1.5 py-0.5 rounded font-bold">
                                        HSD: {offeredMonths} tháng
                                      </span>
                                    ) : (
                                      <span className="text-[10px] text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded font-bold flex items-center gap-0.5">
                                        <AlertTriangle size={10} /> HSD {offeredMonths} th (Cận date!)
                                      </span>
                                    )}

                                    {/* Badge MOQ */}
                                    {pricing.isMoqMet ? (
                                      <span
                                        className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded font-bold"
                                        title={`Minimum Order Quantity: Tối thiểu ${pricing.moq} ${item.unit || 'Hộp'} — Đã đạt điều kiện`}
                                      >
                                        ✓ MOQ: {pricing.moq.toLocaleString('vi-VN')}
                                      </span>
                                    ) : (
                                      <span
                                        className="text-[10px] text-amber-800 bg-amber-50 border border-amber-300 px-1.5 py-0.5 rounded font-bold flex items-center gap-0.5"
                                        title={`SL yêu cầu (${item.quantityRequested}) thấp hơn MOQ (${pricing.moq}). Thiếu ${pricing.moqShortfall} ${item.unit || 'Hộp'}.`}
                                      >
                                        <AlertTriangle size={10} /> MOQ: {pricing.moq.toLocaleString('vi-VN')} (Thiếu {pricing.moqShortfall})
                                      </span>
                                    )}
                                  </div>

                                  {/* Bảng đơn giá theo bậc số lượng (nếu NCC có khai báo) */}
                                  {pricing.normalizedTiers.length > 0 && (
                                    <div className="pt-1 border-t border-slate-100 space-y-1">
                                      <span className="text-[9px] uppercase tracking-wider font-bold text-slate-400 block">
                                        Đơn giá theo SL:
                                      </span>
                                      <div className="flex flex-wrap gap-1">
                                        {pricing.normalizedTiers.map((tier, tIdx) => {
                                          const isActive = pricing.appliedTierMinQuantity === tier.minQuantity;
                                          return (
                                            <span
                                              key={tIdx}
                                              className={`text-[10px] px-1.5 py-0.5 rounded font-semibold border ${
                                                isActive
                                                  ? 'bg-teal-600 text-white border-teal-600'
                                                  : 'bg-slate-50 text-slate-600 border-slate-200'
                                              }`}
                                            >
                                              ≥{tier.minQuantity.toLocaleString('vi-VN')}: {tier.unitPrice.toLocaleString('vi-VN')}đ
                                            </span>
                                          );
                                        })}
                                      </div>
                                      {pricing.nextBetterTier && (
                                        <div className="text-[10px] text-indigo-700 bg-indigo-50/80 border border-indigo-100 rounded px-1.5 py-0.5 font-medium">
                                          💡 Đặt ≥ {pricing.nextBetterTier.minQuantity.toLocaleString('vi-VN')} giảm còn{' '}
                                          <strong>{pricing.nextBetterTier.unitPrice.toLocaleString('vi-VN')} đ</strong>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-400 text-xs italic block text-center py-2">
                                  — Chưa báo giá —
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}

                    {/* HÀNG TỔNG GIÁ TRỊ & NÚT CHỌN THẦU */}
                    <tr className="bg-slate-100/90 font-bold border-t-2 border-slate-300">
                      <td className="py-4 px-4 text-slate-900 uppercase tracking-wider font-extrabold">
                        TỔNG GIÁ TRỊ
                      </td>
                      <td className="py-4 px-3 text-slate-400 text-center">—</td>
                      {(selectedRfq?.targetSuppliers || []).map((target) => {
                        const quotation = selectedRfq.quotations?.find(
                          (q) => q.supplierId === target.supplierId
                        );
                        // Đếm số mặt hàng trong báo giá này chưa đạt MOQ của NCC
                        const unmetMoqCount = quotation
                          ? (selectedRfq.items || []).filter((rfqItem) => {
                              const qItem = quotation.items?.find((it) => it.medicineId === rfqItem.medicineId);
                              if (!qItem) return false;
                              return Number(qItem.moq || 1) > Number(rfqItem.quantityRequested || 0);
                            }).length
                          : 0;

                        return (
                          <td
                            key={target.supplierId}
                            className={`py-4 px-4 border-l border-slate-200 ${
                              quotation ? 'bg-blue-50/70' : 'bg-slate-50/50'
                            }`}
                          >
                            {quotation ? (
                              <div>
                                <div className="font-black text-base text-blue-900">
                                  {Number(quotation.totalAmount).toLocaleString('vi-VN')} đ
                                </div>
                                {unmetMoqCount > 0 && (
                                  <div className="text-[10px] text-amber-800 bg-amber-100/90 border border-amber-300 px-2 py-0.5 rounded-md font-bold inline-flex items-center gap-1 mt-1">
                                    <AlertTriangle size={10} />
                                    {unmetMoqCount} mặt hàng chưa đạt MOQ
                                  </div>
                                )}
                                <div className="mt-2.5">
                                  {selectedRfq.status === 'AWARDED' ? (
                                    quotation.isSelected ? (
                                      <span className="inline-flex items-center gap-1.5 text-sky-700 font-extrabold text-xs bg-sky-100/80 px-2.5 py-1 rounded-lg">
                                        <CheckCircle2 size={14} /> Đơn vị trúng thầu
                                      </span>
                                    ) : (
                                      <span className="text-slate-400 text-xs font-medium">Không chọn</span>
                                    )
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleAward(quotation)}
                                      disabled={isSubmitting}
                                      className="w-full py-2 px-3 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                    >
                                      <Award size={14} />
                                      Chọn Thầu & Sinh PO
                                    </button>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="text-center py-2 text-slate-400">
                                <span className="text-xs font-medium block">—</span>
                                <span className="text-[10px] text-amber-600 font-semibold block mt-1">
                                  Đang chờ nộp báo giá
                                </span>
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* MODAL 3: GHI NHẬN BÁO GIÁ NCC */}
      {showAddQuoteModal && selectedRfq && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-slate-900/70 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-100 w-full max-w-2xl my-auto flex flex-col max-h-[90vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-900 text-white shrink-0">
              <h3 className="font-bold text-sm">Ghi Nhận Báo Giá NCC - {selectedRfq.rfqCode}</h3>
              <button onClick={() => { setShowAddQuoteModal(false); setSelectedRfq(null); }} className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors">
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-1">
                  <label className="block font-bold text-slate-700 mb-1">Nhà cung cấp báo giá</label>
                  <select
                    value={quoteSupplierId}
                    onChange={(e) => setQuoteSupplierId(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-bold text-slate-800"
                  >
                    {(selectedRfq?.targetSuppliers || []).map((s) => (
                      <option key={s.supplierId} value={s.supplierId}>
                        {s.supplierName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Công nợ (ngày)</label>
                  <input
                    type="number"
                    value={quotePaymentDays}
                    onChange={(e) => setQuotePaymentDays(Number(e.target.value))}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Thời gian giao (ngày)</label>
                  <input
                    type="number"
                    value={quoteDeliveryDays}
                    onChange={(e) => setQuoteDeliveryDays(Number(e.target.value))}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-bold"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <label className="block font-bold text-slate-700">
                  Đơn giá cơ bản, MOQ (SL đặt tối thiểu), Đơn giá bậc thang & HSD cam kết từng mặt hàng:
                </label>
                {(selectedRfq?.items || []).map((item) => {
                  const entry = quoteItemPrices[item.medicineId] || {
                    price: 0,
                    shelfLife: 24,
                    qty: item.quantityRequested || 100,
                    moq: 1,
                    priceTiers: [],
                  };
                  const pricing = calculateRfqItemTieredPricing(
                    entry.price,
                    item.quantityRequested || 0,
                    entry.priceTiers,
                    entry.moq,
                    0,
                  );

                  return (
                    <div key={item.medicineId} className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex-1">
                          <span className="font-bold text-slate-800 block">{item.medicineName}</span>
                          <span className="text-[10px] text-slate-500">
                            SL yêu cầu: <strong>{(item.quantityRequested || 0).toLocaleString('vi-VN')}</strong> {item.unit || 'Hộp'} •
                            Đơn giá áp dụng: <strong className="text-blue-700">{pricing.effectiveUnitPrice.toLocaleString('vi-VN')} đ</strong>
                          </span>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <div>
                            <span className="text-[10px] text-slate-500 block">Đơn giá cơ bản:</span>
                            <input
                              type="number"
                              min={0}
                              value={entry.price || 0}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setQuoteItemPrices((prev) => ({
                                  ...prev,
                                  [item.medicineId]: { ...entry, price: val },
                                }));
                              }}
                              className="w-24 px-2 py-1 border rounded bg-white font-bold text-blue-700"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-500 block" title="Minimum Order Quantity">
                              MOQ (SL tối thiểu):
                            </span>
                            <input
                              type="number"
                              min={1}
                              value={entry.moq || 1}
                              onChange={(e) => {
                                const val = Math.max(1, Number(e.target.value));
                                setQuoteItemPrices((prev) => ({
                                  ...prev,
                                  [item.medicineId]: { ...entry, moq: val },
                                }));
                              }}
                              className={`w-20 px-2 py-1 border rounded bg-white font-bold text-center ${
                                pricing.isMoqMet ? 'text-emerald-700 border-slate-300' : 'text-amber-700 border-amber-400 bg-amber-50'
                              }`}
                            />
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-500 block">HSD (tháng):</span>
                            <input
                              type="number"
                              min={1}
                              value={entry.shelfLife || 24}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setQuoteItemPrices((prev) => ({
                                  ...prev,
                                  [item.medicineId]: { ...entry, shelfLife: val },
                                }));
                              }}
                              className="w-16 px-2 py-1 border rounded bg-white font-bold text-center"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Nhập nhanh bậc đơn giá theo số lượng trong Modal thủ công */}
                      <div className="pt-2 border-t border-slate-200/70 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold text-slate-600 flex items-center gap-1">
                            <Layers size={11} className="text-teal-600" />
                            Đơn giá theo bậc số lượng ({entry.priceTiers.length} bậc)
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextQty =
                                entry.priceTiers.length > 0
                                  ? entry.priceTiers[entry.priceTiers.length - 1].minQuantity * 2
                                  : Math.max(entry.moq || 1, item.quantityRequested || 100);
                              const nextPrice = Math.max(0, Math.round((entry.price * 0.95) / 100) * 100);
                              setQuoteItemPrices((prev) => ({
                                ...prev,
                                [item.medicineId]: {
                                  ...entry,
                                  priceTiers: [...entry.priceTiers, { minQuantity: nextQty, unitPrice: nextPrice }],
                                },
                              }));
                            }}
                            className="text-[10px] font-bold text-teal-700 hover:bg-teal-50 px-2 py-0.5 rounded border border-teal-200 cursor-pointer"
                          >
                            + Thêm bậc giá
                          </button>
                        </div>

                        {entry.priceTiers.length > 0 && (
                          <div className="space-y-1">
                            {entry.priceTiers.map((tier, tIdx) => (
                              <div key={tIdx} className="flex items-center gap-2 text-[11px] bg-white p-1.5 rounded border border-slate-200">
                                <span className="text-slate-500">Từ SL ≥</span>
                                <input
                                  type="number"
                                  min={1}
                                  value={tier.minQuantity}
                                  onChange={(e) => {
                                    const nextTiers = [...entry.priceTiers];
                                    nextTiers[tIdx] = { ...nextTiers[tIdx], minQuantity: Math.max(1, Number(e.target.value)) };
                                    setQuoteItemPrices((prev) => ({
                                      ...prev,
                                      [item.medicineId]: { ...entry, priceTiers: nextTiers },
                                    }));
                                  }}
                                  className="w-20 px-1.5 py-0.5 border rounded font-bold text-center"
                                />
                                <span className="text-slate-500">→ Giá:</span>
                                <input
                                  type="number"
                                  min={0}
                                  step={500}
                                  value={tier.unitPrice}
                                  onChange={(e) => {
                                    const nextTiers = [...entry.priceTiers];
                                    nextTiers[tIdx] = { ...nextTiers[tIdx], unitPrice: Math.max(0, Number(e.target.value)) };
                                    setQuoteItemPrices((prev) => ({
                                      ...prev,
                                      [item.medicineId]: { ...entry, priceTiers: nextTiers },
                                    }));
                                  }}
                                  className="w-24 px-1.5 py-0.5 border rounded font-bold text-right text-teal-700"
                                />
                                <span className="text-slate-400">đ</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextTiers = entry.priceTiers.filter((_, i) => i !== tIdx);
                                    setQuoteItemPrices((prev) => ({
                                      ...prev,
                                      [item.medicineId]: { ...entry, priceTiers: nextTiers },
                                    }));
                                  }}
                                  className="ml-auto text-slate-400 hover:text-rose-600 p-0.5 cursor-pointer"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="px-6 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddQuoteModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200 rounded-lg"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleSubmitQuote}
                disabled={isSubmitting}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold"
              >
                {isSubmitting ? 'Đang lưu...' : 'Lưu Báo Giá NCC'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* MODAL 4: XÁC NHẬN CHỌN THẦU & PHÁT HÀNH PO (CẢNH BÁO MOQ + TÙY CHỌN TỰ ĐỘNG NÂNG SL KHỚP MOQ) */}
      {typeof document !== 'undefined' && awardModal && createPortal(
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[99999] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full p-6 border border-slate-100 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-sky-50 text-sky-600 border border-sky-200 flex items-center justify-center shrink-0">
                <Award size={24} />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-black text-slate-900">
                  Xác nhận chọn thầu & Sinh Đơn đặt hàng (PO)
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Chọn Nhà cung cấp <strong>{awardModal.quotation.supplierName}</strong> với tổng giá trị chào thầu{' '}
                  <strong className="text-sky-700">
                    {Number(awardModal.quotation.totalAmount).toLocaleString('vi-VN')} đ
                  </strong>{' '}
                  (đã áp dụng bậc đơn giá theo số lượng).
                </p>
              </div>
            </div>

            {awardModal.unmetMoqItems.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-2.5 text-xs">
                <div className="flex items-start gap-2 text-amber-900 font-bold">
                  <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Có {awardModal.unmetMoqItems.length} mặt hàng có SL yêu cầu thấp hơn MOQ (Số lượng đặt tối thiểu) của NCC:
                  </span>
                </div>
                <ul className="space-y-1 pl-6 list-disc text-[11px] text-amber-900/90">
                  {awardModal.unmetMoqItems.map((it, idx) => (
                    <li key={idx}>
                      <strong>{it.medicineName}</strong>: SL yêu cầu {it.requestedQty.toLocaleString('vi-VN')} {it.unit} &lt; MOQ{' '}
                      <strong>{it.moq.toLocaleString('vi-VN')} {it.unit}</strong>
                    </li>
                  ))}
                </ul>
                <label className="flex items-start gap-2 bg-white/90 p-2.5 rounded-xl border border-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={awardModal.adjustToMoq}
                    onChange={(e) =>
                      setAwardModal((prev) => (prev ? { ...prev, adjustToMoq: e.target.checked } : null))
                    }
                    className="mt-0.5 rounded text-sky-600"
                  />
                  <span className="text-[11px] text-slate-700 leading-snug">
                    <strong>Tự động nâng số lượng đặt trên PO lên đúng mức MOQ</strong> của NCC (và tự động cập nhật
                    đơn giá bậc thang mới tương ứng nếu đạt mốc chiết khấu sâu hơn).
                  </span>
                </label>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setAwardModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={confirmAwardExecution}
                disabled={isSubmitting}
                className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-sky-600 hover:bg-sky-700 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                {isSubmitting ? 'Đang phát hành PO...' : 'Chốt Chọn Thầu & Sinh PO'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Modal xác nhận tùy chỉnh chuẩn UI y tế v2.0 (thay thế hoàn toàn window.confirm) */}
      {typeof document !== 'undefined' && confirmDialog && confirmDialog.isOpen && createPortal(
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[99999] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95 duration-200 border border-slate-100">
            <div className="flex items-start gap-4">
              <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                confirmDialog.variant === 'danger'
                  ? 'bg-rose-50 text-rose-600 border border-rose-200'
                  : 'bg-blue-50 text-[#0057cd] border border-blue-200'
              }`}>
                {confirmDialog.variant === 'danger' ? <AlertTriangle size={24} /> : <Send size={24} />}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-black text-slate-900 leading-snug">
                  {confirmDialog.title}
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  {confirmDialog.description}
                </p>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5 pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                {confirmDialog.cancelText || 'Hủy bỏ'}
              </button>
              <button
                type="button"
                onClick={confirmDialog.onConfirm}
                className={`px-5 py-2 rounded-xl text-xs font-bold text-white shadow-sm transition-colors cursor-pointer ${
                  confirmDialog.variant === 'danger'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-[#0057cd] hover:bg-[#00419e]'
                }`}
              >
                {confirmDialog.confirmText || 'Xác nhận'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* TOAST NOTIFICATION CONTAINER CHUẨN Y TẾ (Gắn trực tiếp vào body với z-[999999] để không bao giờ bị modal che) */}
      {typeof document !== 'undefined' && createPortal(
        <div className="fixed top-6 right-6 z-[999999] flex flex-col gap-2.5 max-w-sm w-full pointer-events-none">
          {(toasts || []).map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto flex items-start gap-3 p-4 rounded-2xl shadow-2xl border backdrop-blur-md transition-all animate-in slide-in-from-top-3 fade-in duration-200 ${
                t.type === 'error'
                  ? 'bg-rose-950/95 text-rose-100 border-rose-800'
                  : t.type === 'warning'
                  ? 'bg-amber-950/95 text-amber-100 border-amber-800'
                  : t.type === 'info'
                  ? 'bg-blue-950/95 text-blue-100 border-blue-800'
                  : 'bg-sky-950/95 text-sky-100 border-sky-800'
              }`}
            >
              <div className="shrink-0 mt-0.5">
                {t.type === 'error' && <AlertCircle size={18} className="text-rose-400" />}
                {t.type === 'warning' && <AlertTriangle size={18} className="text-amber-400" />}
                {t.type === 'info' && <Info size={18} className="text-blue-400" />}
                {t.type === 'success' && <CheckCircle2 size={18} className="text-sky-400" />}
              </div>
              <div className="flex-1 text-xs font-semibold leading-relaxed">
                {t.message}
              </div>
              <button
                type="button"
                onClick={() => removeToast(t.id)}
                className="shrink-0 text-white/50 hover:text-white transition-colors cursor-pointer p-0.5"
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}
