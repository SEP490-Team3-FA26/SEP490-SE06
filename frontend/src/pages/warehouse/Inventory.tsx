import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Search, Filter, MoreHorizontal, AlertCircle, CheckCircle2, Loader2, Eye, X, Package, TrendingUp, Calendar, Truck, Tag, TrendingDown, Trash2, RotateCcw, Edit2 } from "lucide-react";
import { medicineService } from "../../services/inventory/medicine.service";
import { CreateMedicineModal } from "../../components/CreateMedicineModal";
import { EditMedicineModal } from "../../components/EditMedicineModal";

export function Inventory() {
  const navigate = useNavigate();
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [selectedClassification, setSelectedClassification] = useState("");
  const [filterOptions, setFilterOptions] = useState<{ categories: string[], classifications: string[] }>({ categories: [], classifications: [] });

  const [inventory, setInventory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [limit] = useState(10);
  const [total, setTotal] = useState(0);

  // New States
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingMedicine, setEditingMedicine] = useState<any>(null);
  const [selectedMedicine, setSelectedMedicine] = useState<any>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [fetchingDetails, setFetchingDetails] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);

  // Custom stats and reports states
  const [stats, setStats] = useState<any>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"inventory" | "expiration" | "low_stock" | "report">("inventory");
  const [expirationReport, setExpirationReport] = useState<any[]>([]);
  const [expirationLoading, setExpirationLoading] = useState(false);
  const [lowStockReport, setLowStockReport] = useState<any[]>([]);
  const [lowStockLoading, setLowStockLoading] = useState(false);
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  // Trạng thái mở menu thao tác mở rộng (...) trên từng dòng bảng tồn kho / sắp hết hàng
  const [openActionMenuKey, setOpenActionMenuKey] = useState<string | null>(null);

  // Import - Export - Stock Report States
  const [reportData, setReportData] = useState<any[]>([]);
  const [reportLoading, setReportLoading] = useState(false);
  const [startDate, setStartDate] = useState(
    new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0]
  );
  const [endDate, setEndDate] = useState(
    new Date().toISOString().split('T')[0]
  );

  // Tiered Pricing Modal States
  const [tieredPricingMedicine, setTieredPricingMedicine] = useState<any>(null);
  const [tieredPricingModalOpen, setTieredPricingModalOpen] = useState(false);
  const [tieredPricingList, setTieredPricingList] = useState<{ minQuantity: number; price: number }[]>([]);
  const [tieredPricingSaving, setTieredPricingSaving] = useState(false);
  const [newMinQty, setNewMinQty] = useState<string>("");
  const [newTierPrice, setNewTierPrice] = useState<string>("");

  // Quản lý thông báo Toast chuẩn hóa theo Playbook v2.0
  const [toasts, setToasts] = useState<
    { id: string; message: string; type: "success" | "error" | "warning" | "info" }[]
  >([]);

  const showToast = (
    message: string,
    type: "success" | "error" | "warning" | "info" = "success"
  ) => {
    const id = Math.random().toString(36).substring(2, 9);
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  };



  const fetchMedicineDetails = async (id: string) => {
    setFetchingDetails(true);
    setDetailModalOpen(true);
    try {
      const data = await medicineService.getMedicineById(id);
      setSelectedMedicine(data);
    } catch (error) {
      console.error("Failed to fetch details", error);
    } finally {
      setFetchingDetails(false);
    }
  };

  const handleStatusChange = async (id: string, newStatus: string) => {
    setUpdatingStatusId(id);
    try {
      await medicineService.updateMedicineStatus(id, newStatus);
      setInventory(prev => prev.map(item => item.id === id ? { ...item, status: newStatus } : item));
    } catch (error) {
      console.error("Failed to update status", error);
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const fetchStats = async () => {
    try {
      const data = await medicineService.getMedicineStats('CENTRAL_WH');
      setStats(data);
    } catch (err) {
      console.error("Failed to fetch stats", err);
    } finally {
      setStatsLoading(false);
    }
  };

  const fetchExpirationReport = async () => {
    setExpirationLoading(true);
    try {
      const data = await medicineService.getExpirationReport('CENTRAL_WH');
      setExpirationReport(data);
    } catch (err) {
      console.error("Failed to fetch expiration report", err);
    } finally {
      setExpirationLoading(false);
    }
  };

  const fetchLowStockReport = async () => {
    setLowStockLoading(true);
    try {
      const data = await medicineService.getLowStockReport('CENTRAL_WH');
      setLowStockReport(data || []);
    } catch (err) {
      console.error("Failed to fetch low stock report", err);
      setLowStockReport([]);
    } finally {
      setLowStockLoading(false);
    }
  };

  const fetchReportData = async () => {
    setReportLoading(true);
    try {
      const data = await medicineService.getImportExportReport(startDate, endDate);
      setReportData(data || []);
    } catch (err) {
      console.error("Failed to fetch inventory report", err);
      setReportData([]);
    } finally {
      setReportLoading(false);
    }
  };


  const openPriceTiersModal = (med: any) => {
    setTieredPricingMedicine(med);
    setTieredPricingList(med.priceTiers || []);
    setNewMinQty("");
    setNewTierPrice("");
    setTieredPricingModalOpen(true);
  };

  const handleSavePriceTiers = async () => {
    if (!tieredPricingMedicine) return;
    setTieredPricingSaving(true);
    try {
      await medicineService.updatePriceTiers(tieredPricingMedicine.id, tieredPricingList);
      setInventory(prev => prev.map(item => item.id === tieredPricingMedicine.id ? { ...item, priceTiers: tieredPricingList } : item));
      setTieredPricingModalOpen(false);
      showToast("Lưu cấu hình giá sỉ thành công!", "success");
    } catch (err) {
      console.error("Failed to save price tiers", err);
      showToast("Lỗi khi lưu cấu hình giá sỉ!", "error");
    } finally {
      setTieredPricingSaving(false);
    }
  };

  // Expiration Action Proposal States
  const [selectedExpirationBatch, setSelectedExpirationBatch] = useState<any>(null);
  const [expirationActionModalOpen, setExpirationActionModalOpen] = useState(false);
  const [expirationAction, setExpirationAction] = useState<'DISPOSE' | 'RETURN_SUPPLIER' | 'DISCOUNT'>('DISPOSE');
  const [expirationQty, setExpirationQty] = useState<number>(0);
  const [expirationNotes, setExpirationNotes] = useState<string>("");
  const [expirationDiscountPrice, setExpirationDiscountPrice] = useState<number>(0);
  const [expirationProcessing, setExpirationProcessing] = useState(false);

  const openExpirationActionModal = (batch: any) => {
    setSelectedExpirationBatch(batch);
    setExpirationAction('DISPOSE');
    setExpirationQty(batch.stock || 0);
    setExpirationNotes("");
    setExpirationDiscountPrice(Math.round((batch.price || 50000) * 0.7)); // Default 30% discount
    setExpirationActionModalOpen(true);
  };

  const handleConfirmExpirationAction = async () => {
    if (!selectedExpirationBatch) return;
    if (expirationQty <= 0 && expirationAction !== 'DISCOUNT') {
      showToast("Số lượng xử lý phải lớn hơn 0", "warning");
      return;
    }
    if (expirationAction === 'DISCOUNT' && (
      selectedExpirationBatch.status !== 'SOON_TO_EXPIRE' ||
      selectedExpirationBatch.batchStatus !== 'ACTIVE' ||
      !Number.isSafeInteger(expirationDiscountPrice) ||
      expirationDiscountPrice <= 0 ||
      expirationDiscountPrice >= selectedExpirationBatch.price
    )) {
      showToast("Chỉ giảm giá lô cận hạn còn bán được, với giá thấp hơn giá hiện tại", "warning");
      return;
    }

    setExpirationProcessing(true);
    try {
      await medicineService.handleExpirationAction({
        batchId: selectedExpirationBatch.id,
        action: expirationAction,
        quantity: expirationQty,
        notes: expirationNotes,
        discountPrice: expirationAction === 'DISCOUNT' ? expirationDiscountPrice : undefined,
        performedBy: "Quản lý",
        branchId: selectedExpirationBatch.branchId || 'CENTRAL_WH',
      });
      showToast("Xử lý đề xuất xử lý thuốc hết hạn thành công!", "success");
      setExpirationActionModalOpen(false);
      setSelectedExpirationBatch(null);
      // Delay 800ms để Kafka consumer ghi nhận DB trước khi re-fetch theo Playbook v2.0
      setTimeout(() => {
        fetchExpirationReport();
        fetchStats();
      }, 800);
    } catch (err: any) {
      console.error(err);
      showToast("Lỗi khi xử lý đề xuất: " + (err.response?.data?.message || err.message), "error");
    } finally {
      setExpirationProcessing(false);
    }
  };



  const getInventoryBasePath = () => {
    const path = window.location.pathname;
    if (path.startsWith('/warehouse')) return '/warehouse';
    if (path.startsWith('/director')) return '/director';
    return '/admin';
  };

  // Menu thao tác bổ sung cho nút (...) ở bảng tồn kho và bảng báo cáo sắp hết hàng
  const renderActionMenu = (item: any, menuKey: string) => {
    const basePath = getInventoryBasePath();
    const isOpen = openActionMenuKey === menuKey;
    return (
      <div className="relative inline-flex">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpenActionMenuKey(isOpen ? null : menuKey);
          }}
          className="text-slate-400 hover:text-slate-700 transition-colors p-1.5 rounded-lg hover:bg-slate-100 border border-transparent hover:border-slate-200 cursor-pointer"
          title="Thao tác khác"
          aria-expanded={isOpen}
        >
          <MoreHorizontal size={15} />
        </button>
        {isOpen && (
          <>
            <div
              className="fixed inset-0 z-20"
              onClick={(e) => {
                e.stopPropagation();
                setOpenActionMenuKey(null);
              }}
            />
            <div className="absolute right-0 top-full mt-1 w-52 rounded-xl bg-white border border-slate-200 shadow-xl z-30 py-1.5 text-left text-xs animate-in fade-in zoom-in-95 duration-100">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenActionMenuKey(null);
                  fetchMedicineDetails(item.id);
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 hover:bg-blue-50 hover:text-[#0057cd] font-semibold transition-colors cursor-pointer"
              >
                <Eye size={14} /> Xem chi tiết &amp; lô hạn
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenActionMenuKey(null);
                  setEditingMedicine(item);
                  setEditModalOpen(true);
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 hover:bg-amber-50 hover:text-amber-700 font-semibold transition-colors cursor-pointer"
              >
                <Edit2 size={14} /> Sửa thông tin thuốc
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenActionMenuKey(null);
                  openPriceTiersModal(item);
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 hover:bg-sky-50 hover:text-sky-700 font-semibold transition-colors cursor-pointer"
              >
                <Tag size={14} /> Cấu hình giá bán sỉ
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenActionMenuKey(null);
                  navigate(`${basePath}/inventory/lot-tracking`);
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 hover:bg-slate-50 font-semibold transition-colors cursor-pointer"
              >
                <Package size={14} /> Theo dõi lô thuốc
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenActionMenuKey(null);
                  navigate(basePath === '/warehouse' ? '/warehouse/inventory/import' : basePath === '/admin' ? '/admin/inventory/import' : '/director/inventory', {
                    state: basePath === '/warehouse'
                      ? {
                          prefillPrItems: [{ medicineId: item.id, quantity: Math.max(20, (item.minStock || 50) * 2 - (item.stock || 0)) }]
                        }
                      : undefined
                  });
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-amber-700 hover:bg-amber-50 font-semibold transition-colors cursor-pointer border-t border-slate-100 mt-1 pt-2"
              >
                <Truck size={14} /> {basePath === '/warehouse' ? 'Lập yêu cầu nhập hàng' : 'Kiểm tra tồn kho'}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  useEffect(() => {
    fetchStats();
  }, [inventory]);

  useEffect(() => {
    if (activeTab === "expiration") {
      fetchExpirationReport();
    } else if (activeTab === "low_stock") {
      fetchLowStockReport();
    } else if (activeTab === "report") {
      fetchReportData();
    }
  }, [activeTab, startDate, endDate]);

  // Fetch filter options on mount
  useEffect(() => {
    const fetchFilters = async () => {
      try {
        const data = await medicineService.getFilters();
        setFilterOptions(data);
      } catch (error) {
        console.error("Error fetching filters:", error);
      }
    };
    fetchFilters();
  }, []);

  // Debounce search term
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchTerm);
      setPage(1); // Reset to page 1 on new search
    }, 400);

    return () => clearTimeout(handler);
  }, [searchTerm]);

  // Reset page when filters change
  useEffect(() => {
    setPage(1);
  }, [selectedCategory, selectedClassification]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const result = await medicineService.getMedicines({
        branchId: 'CENTRAL_WH',
        search: debouncedSearch || undefined,
        page,
        limit,
        category: selectedCategory || undefined,
        classification: selectedClassification || undefined
      });
      setInventory(result.data);
      setTotal(result.pagination?.total || 0);
    } catch (error) {
      console.error("Error fetching inventory:", error);
    } finally {
      setLoading(false);
    }
  };

  // Fetch data from backend
  useEffect(() => {
    fetchData();
  }, [debouncedSearch, page, limit, selectedCategory, selectedClassification]);

  const totalPages = Math.ceil(total / limit);

  const renderPageNumbers = () => {
    const pages = [];
    const maxVisible = 5;

    if (totalPages <= maxVisible) {
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      pages.push(1);

      let start = Math.max(2, page - 1);
      let end = Math.min(totalPages - 1, page + 1);

      if (page <= 3) {
        end = 4;
      }
      if (page >= totalPages - 2) {
        start = totalPages - 3;
      }

      if (start > 2) {
        pages.push("ellipsis-1");
      }

      for (let i = start; i <= end; i++) {
        pages.push(i);
      }

      if (end < totalPages - 1) {
        pages.push("ellipsis-2");
      }

      pages.push(totalPages);
    }

    return pages.map((p, idx) => {
      if (typeof p === "string") {
        return (
          <span key={p} className="px-2 py-1 text-slate-400">
            ...
          </span>
        );
      }
      return (
        <button
          key={p}
          onClick={() => setPage(p)}
          disabled={loading}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${page === p
            ? "bg-[#0057cd] text-white shadow-sm"
            : "border border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
        >
          {p}
        </button>
      );
    });
  };

  return (
    <div className="flex flex-col gap-2 h-full bg-[#faf8ff] px-6 pt-4 pb-3 lg:px-8 overflow-hidden">
      <div className="flex flex-row justify-between items-center">
        <h1 className="text-xl font-bold text-slate-900 tracking-tight">Tổng Quan Kho</h1>
        <button 
          onClick={() => setShowCreateModal(true)}
          className="px-4 py-1.5 bg-[#0057cd] text-white font-bold rounded-xl hover:bg-[#00419e] transition-colors shadow-sm flex items-center gap-2 whitespace-nowrap text-sm"
        >
          <Plus size={16} />
          Thêm thuốc
        </button>
      </div>

      {/* Stats Cards - compact */}
      {!statsLoading && stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 animate-in fade-in duration-300">
          <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-sm flex items-center gap-3 hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0">
              <Package size={18} />
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Tổng loại thuốc</p>
              <p className="text-lg font-extrabold text-slate-900">{stats.totalMedicines}</p>
            </div>
          </div>

          <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-sm flex items-center gap-3 hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center flex-shrink-0">
              <TrendingUp size={18} />
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Tổng tồn kho</p>
              <p className="text-lg font-extrabold text-slate-900">{stats.totalStock.toLocaleString('vi-VN')} <span className="text-xs font-normal text-slate-400">đv</span></p>
            </div>
          </div>

          <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-sm flex items-center gap-3 hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center flex-shrink-0">
              <AlertCircle size={18} />
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Cần bổ sung hàng</p>
              <p className="text-xs font-extrabold text-slate-900">
                <span className="text-amber-600">{stats.lowStockCount} sắp hết</span>
                <span className="text-slate-300 mx-1">|</span>
                <span className="text-rose-600">{stats.outOfStockCount} hết</span>
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-sm flex items-center gap-3 hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center flex-shrink-0">
              <Calendar size={18} />
            </div>
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Hạn sử dụng lô</p>
              <p className="text-xs font-extrabold text-slate-900">
                <span className="text-amber-600">{stats.soonToExpireCount} cận hạn</span>
                <span className="text-slate-300 mx-1">|</span>
                <span className="text-rose-600">{stats.expiredCount} hết hạn</span>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tabs - compact */}
      <div className="flex bg-slate-100/70 p-1 rounded-xl w-fit border border-slate-200/40 backdrop-blur-sm gap-1">
        <button
          onClick={() => setActiveTab("inventory")}
          className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-extrabold text-xs transition-all duration-200 ${activeTab === "inventory"
            ? "bg-white text-[#0057cd] shadow-md shadow-slate-200/50"
            : "text-slate-500 hover:text-slate-800 hover:bg-white/30"
            }`}
        >
          <Package size={13} />
          Danh Sách Tồn Kho
        </button>
        <button
          onClick={() => setActiveTab("expiration")}
          className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-extrabold text-xs transition-all duration-200 relative ${activeTab === "expiration"
            ? "bg-white text-rose-600 shadow-md shadow-slate-200/50"
            : "text-slate-500 hover:text-slate-800 hover:bg-white/30"
            }`}
        >
          <Calendar size={13} />
          ⚠️ Cần Xử Lý (Cận/Hết Hạn)
          {stats?.expiredCount > 0 && (
            <span className="bg-rose-500 text-white text-[9px] font-black rounded-full px-1.5 py-0.5 shadow-sm shadow-rose-500/20">
              {stats.expiredCount}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab("low_stock")}
          className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-extrabold text-xs transition-all duration-200 relative ${activeTab === "low_stock"
            ? "bg-white text-[#0057cd] shadow-md shadow-slate-200/50"
            : "text-slate-500 hover:text-slate-800 hover:bg-white/30"
            }`}
        >
          <AlertCircle size={13} />
          Thuốc Cần Bổ Sung
          {(stats?.lowStockCount + stats?.outOfStockCount) > 0 && (
            <span className="bg-amber-500 text-white text-[9px] font-black rounded-full px-1.5 py-0.5 shadow-sm shadow-amber-500/20">
              {stats.lowStockCount + stats.outOfStockCount}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveTab("report")}
          className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-extrabold text-xs transition-all duration-200 relative ${activeTab === "report"
              ? "bg-white text-[#0057cd] shadow-md shadow-slate-200/50"
              : "text-slate-500 hover:text-slate-800 hover:bg-white/30"
            }`}
        >
          <TrendingDown size={13} />
          Báo Cáo Nhập - Xuất - Tồn
        </button>
      </div>

      {activeTab === "inventory" ? (
        <div className="flex-1 min-h-0 bg-white rounded-2xl border border-slate-100 shadow-xl shadow-slate-100/40 overflow-hidden flex flex-col transition-all duration-300 hover:shadow-2xl hover:shadow-slate-200/30">
          {/* Toolbar - compact */}
          <div className="px-4 py-3 border-b border-slate-100 flex flex-col md:flex-row gap-3 items-center justify-between bg-gradient-to-r from-slate-50/60 to-white">
            <div className="relative w-full md:w-72">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Search size={14} />
              </div>
              <input
                type="text"
                placeholder="Tìm kiếm theo mã, tên..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200/80 rounded-lg text-xs text-slate-800 placeholder-slate-400 focus:ring-4 focus:ring-blue-500/10 focus:border-emerald-600 outline-none transition-all shadow-sm"
              />
            </div>

            <div className="flex items-center gap-2 w-full md:w-auto">
              <div className="relative w-full sm:w-auto">
                <select
                  value={selectedClassification}
                  onChange={(e) => setSelectedClassification(e.target.value)}
                  className="w-full sm:w-auto pl-3 pr-8 py-2 bg-white border border-slate-200/80 text-slate-600 text-xs font-bold rounded-lg hover:bg-slate-50 transition-colors focus:ring-4 focus:ring-blue-500/10 focus:border-emerald-600 outline-none shadow-sm appearance-none cursor-pointer"
                >
                  <option value="">Tất cả phân loại</option>
                  {filterOptions.classifications.map(c => (
                    <option key={c} value={c}>
                      {c === 'PRESCRIPTION_ANTIBIOTIC' ? 'Kê đơn / Kháng sinh' :
                        c === 'COMMON_SUPPLEMENT' ? 'Không kê đơn / TPCN' : c}
                    </option>
                  ))}
                </select>
                <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400 text-[9px]">▼</div>
              </div>

              <div className="relative w-full sm:w-auto">
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="w-full sm:w-auto pl-3 pr-8 py-2 bg-white border border-slate-200/80 text-slate-600 text-xs font-bold rounded-lg hover:bg-slate-50 transition-colors focus:ring-4 focus:ring-blue-500/10 focus:border-emerald-600 outline-none shadow-sm appearance-none cursor-pointer"
                >
                  <option value="">Tất cả danh mục</option>
                  {filterOptions.categories.map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400 text-[9px]">▼</div>
              </div>
            </div>
          </div>

          {/* Table & Loading States */}
          <div className="overflow-x-auto overflow-y-auto relative flex-1 min-h-0 custom-scrollbar">
            {loading ? (
              <div className="absolute inset-0 bg-white/70 flex flex-col items-center justify-center gap-3 z-10">
                <Loader2 className="animate-spin text-emerald-600" size={32} />
                <p className="text-sm font-semibold text-slate-500">Đang tải danh sách thuốc...</p>
              </div>
            ) : null}

            <table className="w-full text-sm text-left border-collapse">
              <thead className="text-[10px] text-slate-400 uppercase bg-slate-50/60 border-b border-slate-100/80 tracking-wider">
                <tr>
                  <th scope="col" className="px-4 py-2 font-bold">Mã & Tên Thuốc</th>
                  <th scope="col" className="px-4 py-2 font-bold">Danh Mục & Hoạt Chất</th>
                  <th scope="col" className="px-4 py-2 font-bold text-center">Đồng bộ CSDL Dược</th>
                  <th scope="col" className="px-4 py-2 font-bold text-right">Giá Bán</th>
                  <th scope="col" className="px-4 py-2 font-bold text-center">Tồn Kho</th>
                  <th scope="col" className="px-4 py-2 font-bold">Trạng Thái</th>
                  <th scope="col" className="px-4 py-2 font-bold">Hạn Sử Dụng</th>
                  <th scope="col" className="px-4 py-2 font-bold text-right">Hành động</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100/80">
                {inventory.map((item) => (
                  <tr key={item.id} className="group bg-white hover:bg-slate-50/40 hover:shadow-[inset_4px_0_0_0_#0057cd] transition-all duration-200">
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-slate-900 flex items-center gap-2">
                        <div className="w-8 h-8 rounded-lg bg-slate-50 border border-slate-200/40 shadow-sm overflow-hidden flex-shrink-0 flex items-center justify-center p-0.5 group-hover:scale-105 transition-transform duration-200">
                          {item.image ? (
                            <img src={item.image} alt={item.name} className="w-full h-full object-contain" />
                          ) : (
                            <Package className="text-slate-400 w-4 h-4" />
                          )}
                        </div>
                        <div className="flex flex-col">
                          <div className="font-bold text-slate-800 max-w-xs truncate text-xs sm:text-sm" title={item.name}>{item.name}</div>
                          <div className="mt-1 font-mono text-[9px] text-slate-400 bg-slate-50 border border-slate-100/80 px-1.5 py-0.5 rounded-md w-fit">{item.id}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 max-w-[180px]">
                      <div className="truncate font-bold text-slate-700 text-xs sm:text-sm" title={item.category}>{item.category}</div>
                      {item.active_ingredient && (
                        <div className="text-[10px] text-[#0057cd] font-black truncate mt-1 bg-blue-50/60 px-2 py-0.5 rounded-md inline-block max-w-full border border-blue-100/40" title={item.active_ingredient}>
                          {item.active_ingredient}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <div className="flex flex-col items-center gap-1">
                        {item.is_medicine === false || item.national_sync_status === "NOT_REQUIRED" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                            Không đồng bộ
                          </span>
                        ) : item.national_sync_status === "UNSYNCED" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            Chưa đồng bộ
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                            Đã đồng bộ
                          </span>
                        )}
                        <span className="font-mono text-[9px] text-slate-500 font-bold">
                          {item.national_drug_code || item.registration_number || item.national_drug_id || (item.sku ? `VN-${item.sku.slice(0, 5)}` : "VN-16755-13")}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-900 font-black text-right whitespace-nowrap text-xs">
                      {item.price.toLocaleString("vi-VN")} ₫ <span className="text-slate-400 text-[10px] font-normal">/ {item.unit || 'Hộp'}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-col items-center justify-center gap-1.5">
                        <div className="flex items-center gap-1">
                          <span className={`font-black text-xs sm:text-sm ${item.stock <= item.minStock ? 'text-rose-600' : 'text-slate-800'}`}>
                            {item.stock}
                          </span>
                          <span className="text-[10px] text-slate-400 font-semibold">{item.unit || 'Hộp'}</span>
                        </div>
                        {/* Miniature progress bar */}
                        <div className="w-20 bg-slate-100 h-1.5 rounded-full overflow-hidden shadow-inner">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${item.stock <= 0 ? 'bg-rose-500 w-0' :
                              item.stock <= item.minStock ? 'bg-amber-500' : 'bg-sky-500'
                              }`}
                            style={{ width: `${Math.min(100, Math.max(0, (item.stock / (item.minStock || 50)) * 100))}%` }}
                          />
                        </div>
                        <span className="text-[9px] text-slate-400 font-semibold">Min: {item.minStock}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      {(() => {
                        const isNegative = item.stock < 0;
                        const isOutOfStock = item.stock <= 0;
                        const isLowStock = item.stock > 0 && item.stock <= item.minStock;
                        if (isNegative) return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300">
                            <AlertCircle size={12} className="text-rose-600" />
                            Lệch kho ({item.stock})
                          </span>
                        );
                        if (isOutOfStock) return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-100">
                            <AlertCircle size={12} className="text-rose-500" />
                            Hết hàng
                          </span>
                        );
                        if (isLowStock) return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-100">
                            <AlertCircle size={12} className="text-amber-500" />
                            Sắp hết
                          </span>
                        );
                        return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-sky-50 text-sky-700 border border-sky-100">
                            <CheckCircle2 size={12} className="text-sky-500" />
                            Sẵn sàng
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 relative">
                      {item.batches && item.batches.length > 1 ? (
                        <div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenDropdownId(openDropdownId === item.id ? null : item.id);
                            }}
                            className="flex items-center gap-1.5 bg-blue-50/60 text-[#0057cd] hover:bg-blue-50 hover:text-blue-700 text-xs font-extrabold rounded-lg px-3 py-1.5 transition-all border border-blue-100/50 shadow-sm whitespace-nowrap"
                          >
                            <span>{item.batches.length} Lô</span>
                            <span className="text-[9px]">▼</span>
                          </button>
                          {openDropdownId === item.id && (
                            <>
                              <div
                                className="fixed inset-0 z-20"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenDropdownId(null);
                                }}
                              />
                              <div className="absolute left-6 mt-1 w-64 rounded-xl bg-white border border-slate-200 shadow-xl z-30 p-2 py-3 space-y-2 text-xs divide-y divide-slate-100 text-left animate-in fade-in zoom-in-95 duration-100">
                                <div className="font-extrabold text-slate-700 px-2 pb-1 bg-slate-50 rounded">Hạn sử dụng chi tiết:</div>
                                <div className="pt-2 max-h-40 overflow-y-auto space-y-1 px-1 custom-scrollbar">
                                  {item.batches.map((b: any) => (
                                    <div key={b.batchNo} className="flex flex-col py-1 px-1 justify-between hover:bg-slate-50 rounded">
                                      <div className="flex justify-between font-bold text-slate-800">
                                        <span>Lô: {b.batchNo}</span>
                                        <span className={b.status === 'EXPIRED' ? 'text-rose-600' : 'text-slate-600'}>
                                          {b.stock} {item.unit || 'Hộp'}
                                        </span>
                                      </div>
                                      <div className="flex justify-between text-[11px] text-slate-500 mt-0.5">
                                        <span>Hạn: {new Date(b.expDate).toLocaleDateString("vi-VN")}</span>
                                        <span className={`font-semibold ${b.status === 'EXPIRED' ? 'text-rose-500' : 'text-sky-500'}`}>
                                          {b.status === 'EXPIRED' ? 'Hết hạn' : 'Hoạt động'}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      ) : (
                        <span className="font-extrabold text-slate-700 text-xs sm:text-sm">
                          {item.expiry ? new Date(item.expiry).toLocaleDateString("vi-VN") : 'N/A'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right flex justify-end gap-1">
                      {item.stock <= item.minStock && (
                        <button
                          onClick={() => {
                            const basePath = getInventoryBasePath();
                            const importPath = basePath === '/warehouse' ? '/warehouse/inventory/import' : basePath === '/admin' ? '/admin/inventory/import' : '/director/inventory';
                            navigate(importPath, {
                              state: {
                                prefillPrItems: [{ medicineId: item.id, quantity: Math.max(20, (item.minStock || 50) * 2 - item.stock) }]
                              }
                            });
                          }}
                          className="text-amber-600 hover:text-amber-800 transition-colors p-1.5 rounded-lg hover:bg-amber-50 border border-transparent hover:border-amber-100"
                          title="Nhập hàng ngay"
                        >
                          <Truck size={15} />
                        </button>
                      )}
                      <button
                        onClick={() => openPriceTiersModal(item)}
                        className="text-sky-600 hover:text-sky-800 transition-colors p-1.5 rounded-lg hover:bg-sky-50 border border-transparent hover:border-sky-100"
                        title="Cấu hình giá bán sỉ"
                      >
                        <Tag size={15} />
                      </button>
                      <button
                        onClick={() => {
                          setEditingMedicine(item);
                          setEditModalOpen(true);
                        }}
                        className="text-amber-600 hover:text-amber-800 transition-colors p-1.5 rounded-lg hover:bg-amber-50 border border-transparent hover:border-amber-100"
                        title="Sửa thông tin dược phẩm"
                      >
                        <Edit2 size={15} />
                      </button>
                      <button
                        onClick={() => fetchMedicineDetails(item.id)}
                        className="text-[#0057cd] hover:text-[#00419e] transition-colors p-1.5 rounded-lg hover:bg-blue-50 border border-transparent hover:border-blue-100"
                        title="Xem chi tiết"
                      >
                        <Eye size={15} />
                      </button>
                      {renderActionMenu(item, `inv-${item.id}`)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!loading && inventory.length === 0 && (
              <div className="text-center py-12">
                <p className="text-slate-500">Không tìm thấy thuốc nào khớp với từ khóa.</p>
              </div>
            )}
          </div>

          {/* Pagination - compact */}
          <div className="px-4 py-2.5 border-t border-slate-100 flex items-center justify-between bg-white text-sm">
            <span className="text-xs text-slate-500">
              Hiển thị <span className="font-semibold text-slate-800">{inventory.length > 0 ? (page - 1) * limit + 1 : 0}</span>–<span className="font-semibold text-slate-800">{(page - 1) * limit + inventory.length}</span> / <span className="font-semibold text-slate-800">{total}</span> thuốc
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1 || loading}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Trước
              </button>

              <div className="flex items-center gap-1">
                {renderPageNumbers()}
              </div>

              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page === totalPages || totalPages === 0 || loading}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Sau
              </button>
            </div>
          </div>
        </div>
      ) : activeTab === "expiration" ? (
        /* Expiration Report View */
        <div className="flex-1 min-h-0 bg-white rounded-2xl border border-slate-100 shadow-xl shadow-slate-100/40 overflow-hidden flex flex-col transition-all duration-300 hover:shadow-2xl hover:shadow-slate-200/30 animate-in fade-in duration-200">
          <div className="p-5 border-b border-slate-100 bg-gradient-to-r from-slate-50/60 to-white flex items-center gap-2">
            <AlertCircle className="text-[#0057cd]" size={16} />
            <h3 className="font-extrabold text-slate-800 text-xs sm:text-sm">Danh sách các lô thuốc hết hạn hoặc cận hạn sử dụng (trong vòng 90 ngày)</h3>
          </div>

          <div className="overflow-x-auto overflow-y-auto relative flex-1 min-h-0 custom-scrollbar">
            {expirationLoading ? (
              <div className="absolute inset-0 bg-white/70 flex flex-col items-center justify-center gap-3 z-10">
                <Loader2 className="animate-spin text-emerald-600" size={32} />
                <p className="text-sm font-semibold text-slate-500">Đang tải báo cáo hết hạn...</p>
              </div>
            ) : null}

            <table className="w-full text-sm text-left border-collapse">
              <thead className="text-[11px] text-slate-400 uppercase bg-slate-50/60 border-b border-slate-100/80 tracking-wider font-extrabold">
                <tr>
                  <th scope="col" className="px-5 py-4 font-bold">Tên Thuốc & Mã</th>
                  <th scope="col" className="px-4 py-4 font-bold">Số Lô</th>
                  <th scope="col" className="px-4 py-4 font-bold">Danh Mục</th>
                  <th scope="col" className="px-4 py-4 font-bold text-center">Tồn Lô</th>
                  <th scope="col" className="px-4 py-4 font-bold">Hạn Sử Dụng</th>
                  <th scope="col" className="px-4 py-4 font-bold">Vị Trí Kho</th>
                  <th scope="col" className="px-4 py-4 font-bold text-center">Trạng Thái</th>
                  <th scope="col" className="px-5 py-4 font-bold text-center">Thao tác xử lý</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!expirationLoading && expirationReport.map((batch) => (
                  <tr key={batch.id} className="group bg-white hover:bg-slate-50/50 hover:shadow-[inset_4px_0_0_0_#ef4444] transition-all duration-150">
                    <td className="px-5 py-4">
                      <div className="font-semibold text-slate-900 text-xs sm:text-sm">{batch.medicineName}</div>
                      <div className="mt-1 font-mono text-[9px] text-slate-400 bg-slate-50 border border-slate-100 px-1.5 py-0.5 rounded-md w-fit">{batch.medicineId}</div>
                    </td>
                    <td className="px-4 py-4 font-mono font-bold text-slate-600 text-xs">{batch.batchNo}</td>
                    <td className="px-4 py-4">
                      <span className="truncate font-semibold text-slate-600 text-xs sm:text-sm" title={batch.category}>{batch.category}</span>
                    </td>
                    <td className="px-4 py-4 text-center font-extrabold text-slate-800 text-xs sm:text-sm">
                      {batch.stock} <span className="text-slate-400 text-[10px] font-normal">/ {batch.unit}</span>
                    </td>
                    <td className="px-4 py-4 text-slate-600 font-bold text-xs sm:text-sm">
                      {new Date(batch.expDate).toLocaleDateString("vi-VN")}
                    </td>
                    <td className="px-4 py-4 text-xs">
                      {batch.location?.zone === 'RESERVE' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                          📦 Khu Dự Trữ
                        </span>
                      ) : batch.location?.zone ? (
                        <div className="font-mono text-slate-700 text-[11px]">
                          <span className="font-bold text-sky-700">Khu {batch.location.zone}</span>·{batch.location.rack}·T{batch.location.shelf}·<span className="font-bold text-indigo-700">B{batch.location.bin || 1}</span>
                        </div>
                      ) : (
                        <span className="text-slate-400 text-xs">—</span>
                      )}
                    </td>
                    <td className="px-4 py-4 text-center">
                      <span className={`px-3 py-1.5 rounded-full text-xs font-bold inline-block border shadow-sm whitespace-nowrap
                        ${batch.status === 'EXPIRED'
                          ? 'bg-rose-50 text-rose-700 border-rose-100'
                          : 'bg-amber-50 text-amber-700 border-amber-100'
                        }
                      `}>
                        {batch.status === 'EXPIRED' ? 'Đã hết hạn' : 'Sắp hết hạn'}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-center">
                      <button
                        onClick={() => openExpirationActionModal(batch)}
                        className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-black px-3.5 py-1.5 rounded-xl transition-all shadow-sm hover:shadow-md active:scale-95 inline-flex items-center gap-1 cursor-pointer"
                      >
                        Đề xuất
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!expirationLoading && expirationReport.length === 0 && (
              <div className="text-center py-12">
                <p className="text-slate-500 font-semibold">Tuyệt vời! Không có lô thuốc nào bị hết hạn hoặc sắp hết hạn.</p>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === "low_stock" ? (
        /* Low Stock Report View */
        <div className="flex-1 min-h-0 bg-white rounded-2xl border border-slate-100 shadow-xl shadow-slate-100/40 overflow-hidden flex flex-col transition-all duration-300 hover:shadow-2xl hover:shadow-slate-200/30 animate-in fade-in duration-200">
          <div className="p-5 border-b border-slate-100 bg-gradient-to-r from-slate-50/60 to-white flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="text-amber-500" size={16} />
              <h3 className="font-extrabold text-slate-800 text-xs sm:text-sm">Danh sách thuốc hết hàng hoặc sắp hết hàng (Dưới mức tối thiểu)</h3>
            </div>
            {!lowStockLoading && lowStockReport.length > 0 && (
              <button
                onClick={() => {
                  const basePath = getInventoryBasePath();
                  const importPath = basePath === '/warehouse' ? '/warehouse/inventory/import' : basePath === '/admin' ? '/admin/inventory/import' : '/director/inventory';
                  navigate(importPath, {
                    state: {
                      prefillPrItems: lowStockReport.map(item => ({ medicineId: item.id, quantity: Math.max(20, (item.minStock || 50) * 2 - item.stock) }))
                    }
                  });
                }}
                className="px-4 py-2 bg-[#0057cd] hover:bg-[#004bb1] text-white text-xs font-bold rounded-xl flex items-center gap-2 shadow-sm transition-all"
              >
                <Truck size={14} />
                Nhập Tất Cả Thuốc Này
              </button>
            )}
          </div>

          <div className="overflow-x-auto overflow-y-auto relative flex-1 min-h-0 custom-scrollbar">
            {lowStockLoading ? (
              <div className="absolute inset-0 bg-white/70 flex flex-col items-center justify-center gap-3 z-10">
                <Loader2 className="animate-spin text-emerald-600" size={32} />
                <p className="text-sm font-semibold text-slate-500">Đang tải danh sách thuốc...</p>
              </div>
            ) : null}

            <table className="w-full text-sm text-left border-collapse">
              <thead className="text-[10px] text-slate-400 uppercase bg-slate-50/60 border-b border-slate-100/80 tracking-wider">
                <tr>
                  <th scope="col" className="px-4 py-2 font-bold">Mã & Tên Thuốc</th>
                  <th scope="col" className="px-4 py-2 font-bold">Danh Mục & Hoạt Chất</th>
                  <th scope="col" className="px-4 py-2 font-bold text-right">Giá Bán</th>
                  <th scope="col" className="px-4 py-2 font-bold text-center">Tồn Kho</th>
                  <th scope="col" className="px-4 py-2 font-bold">Trạng Thái</th>
                  <th scope="col" className="px-4 py-2 font-bold">Hạn Sử Dụng</th>
                  <th scope="col" className="px-4 py-2 font-bold text-right">Hành động</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100/80">
                {!lowStockLoading && lowStockReport.map((item) => (
                  <tr key={item.id} className="group bg-white hover:bg-slate-50/40 hover:shadow-[inset_4px_0_0_0_#f59e0b] transition-all duration-200">
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-slate-900 flex items-center gap-2">
                        <div className="w-8 h-8 rounded-lg bg-slate-50 border border-slate-200/40 shadow-sm overflow-hidden flex-shrink-0 flex items-center justify-center p-0.5 group-hover:scale-105 transition-transform duration-200">
                          {item.image ? (
                            <img src={item.image} alt={item.name} className="w-full h-full object-contain" />
                          ) : (
                            <Package className="text-slate-400 w-4 h-4" />
                          )}
                        </div>
                        <div className="flex flex-col">
                          <div className="font-bold text-slate-800 max-w-xs truncate text-xs sm:text-sm" title={item.name}>{item.name}</div>
                          <div className="mt-1 font-mono text-[9px] text-slate-400 bg-slate-50 border border-slate-100/80 px-1.5 py-0.5 rounded-md w-fit">{item.id}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 max-w-[180px]">
                      <div className="truncate font-bold text-slate-700 text-xs sm:text-sm" title={item.category}>{item.category}</div>
                      {item.active_ingredient && (
                        <div className="text-[10px] text-[#0057cd] font-black truncate mt-1 bg-blue-50/60 px-2 py-0.5 rounded-md inline-block max-w-full border border-blue-100/40" title={item.active_ingredient}>
                          {item.active_ingredient}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-slate-900 font-black text-right whitespace-nowrap text-xs">
                      {item.price?.toLocaleString("vi-VN")} ₫ <span className="text-slate-400 text-[10px] font-normal">/ {item.unit || 'Hộp'}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-col items-center justify-center gap-1.5">
                        <div className="flex items-center gap-1">
                          <span className={`font-black text-xs sm:text-sm ${item.stock <= item.minStock ? 'text-rose-600' : 'text-slate-800'}`}>
                            {item.stock}
                          </span>
                          <span className="text-[10px] text-slate-400 font-semibold">{item.unit || 'Hộp'}</span>
                        </div>
                        {/* Miniature progress bar */}
                        <div className="w-20 bg-slate-100 h-1.5 rounded-full overflow-hidden shadow-inner">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${item.stock <= 0 ? 'bg-rose-500 w-0' :
                              item.stock <= item.minStock ? 'bg-amber-500' : 'bg-sky-500'
                              }`}
                            style={{ width: `${Math.min(100, Math.max(0, (item.stock / (item.minStock || 50)) * 100))}%` }}
                          />
                        </div>
                        <span className="text-[9px] text-slate-400 font-semibold">Min: {item.minStock}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      {(() => {
                        const isNegative = item.stock < 0;
                        const isOutOfStock = item.stock <= 0;
                        const isLowStock = item.stock > 0 && item.stock <= item.minStock;
                        if (isNegative) return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300">
                            <AlertCircle size={12} className="text-rose-600" />
                            Lệch kho ({item.stock})
                          </span>
                        );
                        if (isOutOfStock) return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-100">
                            <AlertCircle size={12} className="text-rose-500" />
                            Hết hàng
                          </span>
                        );
                        if (isLowStock) return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-100">
                            <AlertCircle size={12} className="text-amber-500" />
                            Sắp hết
                          </span>
                        );
                        return (
                          <span className="inline-flex items-center gap-1.5 pl-2 pr-3 py-1 rounded-full text-xs font-bold bg-sky-50 text-sky-700 border border-sky-100">
                            <CheckCircle2 size={12} className="text-sky-500" />
                            Sẵn sàng
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 relative">
                      {item.batches && item.batches.length > 1 ? (
                        <div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenDropdownId(openDropdownId === item.id ? null : item.id);
                            }}
                            className="flex items-center gap-1.5 bg-blue-50/60 text-[#0057cd] hover:bg-blue-50 hover:text-blue-700 text-xs font-extrabold rounded-lg px-3 py-1.5 transition-all border border-blue-100/50 shadow-sm whitespace-nowrap"
                          >
                            <span>{item.batches.length} Lô</span>
                            <span className="text-[9px]">▼</span>
                          </button>
                          {openDropdownId === item.id && (
                            <>
                              <div
                                className="fixed inset-0 z-20"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenDropdownId(null);
                                }}
                              />
                              <div className="absolute left-6 mt-1 w-64 rounded-xl bg-white border border-slate-200 shadow-xl z-30 p-2 py-3 space-y-2 text-xs divide-y divide-slate-100 text-left animate-in fade-in zoom-in-95 duration-100">
                                <div className="font-extrabold text-slate-700 px-2 pb-1 bg-slate-50 rounded">Hạn sử dụng chi tiết:</div>
                                <div className="pt-2 max-h-40 overflow-y-auto space-y-1 px-1 custom-scrollbar">
                                  {item.batches.map((b: any) => (
                                    <div key={b.batchNo} className="flex flex-col py-1 px-1 justify-between hover:bg-slate-50 rounded">
                                      <div className="flex justify-between font-bold text-slate-800">
                                        <span>Lô: {b.batchNo}</span>
                                        <span className={b.status === 'EXPIRED' ? 'text-rose-600' : 'text-slate-600'}>
                                          {b.stock} {item.unit || 'Hộp'}
                                        </span>
                                      </div>
                                      <div className="flex justify-between text-[11px] text-slate-500 mt-0.5">
                                        <span>Hạn: {new Date(b.expDate).toLocaleDateString("vi-VN")}</span>
                                        <span className={`font-semibold ${b.status === 'EXPIRED' ? 'text-rose-500' : 'text-sky-500'}`}>
                                          {b.status === 'EXPIRED' ? 'Hết hạn' : 'Hoạt động'}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      ) : (
                        <span className="font-extrabold text-slate-700 text-xs sm:text-sm">
                          {item.expiry ? new Date(item.expiry).toLocaleDateString("vi-VN") : 'N/A'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right flex justify-end gap-1">
                      {item.stock <= item.minStock && (
                        <button
                          onClick={() => {
                            const basePath = getInventoryBasePath();
                            const importPath = basePath === '/warehouse' ? '/warehouse/inventory/import' : basePath === '/admin' ? '/admin/inventory/import' : '/director/inventory';
                            navigate(importPath, {
                              state: {
                                prefillPrItems: [{ medicineId: item.id, quantity: Math.max(20, (item.minStock || 50) * 2 - item.stock) }]
                              }
                            });
                          }}
                          className="text-amber-600 hover:text-amber-800 transition-colors p-1.5 rounded-lg hover:bg-amber-50 border border-transparent hover:border-amber-100"
                          title="Nhập hàng ngay"
                        >
                          <Truck size={15} />
                        </button>
                      )}
                      <button
                        onClick={() => openPriceTiersModal(item)}
                        className="text-sky-600 hover:text-sky-800 transition-colors p-1.5 rounded-lg hover:bg-sky-50 border border-transparent hover:border-sky-100"
                        title="Cấu hình giá bán sỉ"
                      >
                        <Tag size={15} />
                      </button>
                      <button
                        onClick={() => fetchMedicineDetails(item.id)}
                        className="text-[#0057cd] hover:text-[#00419e] transition-colors p-1.5 rounded-lg hover:bg-blue-50 border border-transparent hover:border-blue-100"
                        title="Xem chi tiết"
                      >
                        <Eye size={15} />
                      </button>
                      {renderActionMenu(item, `low-${item.id}`)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!lowStockLoading && lowStockReport.length === 0 && (
              <div className="text-center py-12">
                <p className="text-slate-500 font-semibold">Tất cả các loại thuốc đều đủ số lượng tồn kho an toàn.</p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Import-Export-Stock Report View (Báo Cáo Nhập - Xuất - Tồn) */
        <div className="flex-1 min-h-0 bg-white rounded-2xl border border-slate-100 shadow-xl shadow-slate-100/40 overflow-hidden flex flex-col transition-all duration-300 hover:shadow-2xl hover:shadow-slate-200/30 animate-in fade-in duration-200">
          <div className="p-5 border-b border-slate-100 bg-gradient-to-r from-slate-50/60 to-white flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <TrendingDown className="text-[#0057cd]" size={16} />
              <h3 className="font-extrabold text-slate-800 text-xs sm:text-sm">Báo cáo tình hình Nhập - Xuất - Tồn dược phẩm</h3>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 bg-slate-100/80 px-3 py-1.5 rounded-xl border border-slate-200/40 text-xs">
                <span className="text-slate-500 font-medium">Từ ngày:</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="bg-transparent font-bold text-slate-800 outline-none border-none cursor-pointer focus:ring-0 p-0"
                />
              </div>
              <div className="flex items-center gap-1.5 bg-slate-100/80 px-3 py-1.5 rounded-xl border border-slate-200/40 text-xs">
                <span className="text-slate-500 font-medium">Đến ngày:</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="bg-transparent font-bold text-slate-800 outline-none border-none cursor-pointer focus:ring-0 p-0"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto overflow-y-auto relative flex-1 min-h-0 custom-scrollbar">
            {reportLoading ? (
              <div className="absolute inset-0 bg-white/70 flex flex-col items-center justify-center gap-3 z-10">
                <Loader2 className="animate-spin text-emerald-600" size={32} />
                <p className="text-sm font-semibold text-slate-500">Đang tổng hợp báo cáo...</p>
              </div>
            ) : null}

            <table className="w-full text-sm text-left border-collapse">
              <thead className="text-[10px] text-slate-400 uppercase bg-slate-50/60 border-b border-slate-100/80 tracking-wider font-extrabold sticky top-0 z-10 backdrop-blur-sm">
                <tr>
                  <th scope="col" className="px-6 py-4 font-bold">Dược Phẩm</th>
                  <th scope="col" className="px-6 py-4 font-bold">Danh Mục</th>
                  <th scope="col" className="px-6 py-4 font-bold text-center">Đơn Vị</th>
                  <th scope="col" className="px-6 py-4 font-bold text-center">Tồn Đầu Kỳ</th>
                  <th scope="col" className="px-6 py-4 font-bold text-center">Nhập Trong Kỳ</th>
                  <th scope="col" className="px-6 py-4 font-bold text-center">Xuất Trong Kỳ</th>
                  <th scope="col" className="px-6 py-4 font-bold text-center">Tồn Cuối Kỳ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!reportLoading && reportData.map((item: any) => (
                  <tr key={item.medicineId} className="group bg-white hover:bg-slate-50/40 hover:shadow-[inset_4px_0_0_0_#0057cd] transition-all duration-150">
                    <td className="px-6 py-4">
                      <div className="font-bold text-slate-800 text-xs sm:text-sm">{item.medicineName}</div>
                      <div className="mt-1 font-mono text-[9px] text-slate-400 bg-slate-50 border border-slate-100 px-1.5 py-0.5 rounded-md w-fit">{item.medicineId}</div>
                    </td>
                    <td className="px-6 py-4 font-semibold text-slate-600 text-xs sm:text-sm">
                      {item.category || 'Chưa phân loại'}
                    </td>
                    <td className="px-6 py-4 text-center text-slate-600 font-medium text-xs">
                      {item.unit || 'Hộp'}
                    </td>
                    <td className="px-6 py-4 text-center font-bold text-slate-700 text-xs sm:text-sm">
                      {item.openingStock?.toLocaleString('vi-VN') || 0}
                    </td>
                    <td className="px-6 py-4 text-center font-black text-sky-600 text-xs sm:text-sm">
                      +{item.importQty?.toLocaleString('vi-VN') || 0}
                    </td>
                    <td className="px-6 py-4 text-center font-black text-rose-600 text-xs sm:text-sm">
                      -{item.exportQty?.toLocaleString('vi-VN') || 0}
                    </td>
                    <td className="px-6 py-4 text-center font-extrabold text-[#0057cd] text-xs sm:text-sm">
                      {item.closingStock?.toLocaleString('vi-VN') || 0}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!reportLoading && reportData.length === 0 && (
              <div className="text-center py-12">
                <p className="text-slate-500 font-semibold">Không tìm thấy dữ liệu biến động kho trong khoảng thời gian đã chọn.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {detailModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-5xl max-h-[90vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white/80 backdrop-blur-md z-10">
              <h2 className="text-lg font-bold text-slate-900">Chi Tiết Thông Tin Dược Phẩm</h2>
              <button
                onClick={() => setDetailModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1">
              {fetchingDetails ? (
                <div className="flex flex-col items-center justify-center py-20 gap-3">
                  <Loader2 className="animate-spin text-emerald-600" size={32} />
                  <p className="text-slate-500 font-medium">Đang tải dữ liệu y khoa...</p>
                </div>
              ) : selectedMedicine ? (
                <div className="space-y-8">
                  <div className="flex flex-col sm:flex-row gap-6 items-start">
                    {selectedMedicine.image && (
                      <div className="w-32 h-32 rounded-xl border border-slate-200 overflow-hidden flex-shrink-0 p-2 bg-white shadow-sm">
                        <img src={selectedMedicine.image} alt={selectedMedicine.name} className="w-full h-full object-contain" />
                      </div>
                    )}
                    <div>
                      <h3 className="text-2xl font-bold text-slate-900 mb-2">{selectedMedicine.name}</h3>
                      <div className="flex flex-wrap gap-2 mb-4">
                        <span className="px-2.5 py-1 bg-blue-50 text-[#0057cd] text-xs font-bold rounded-md border border-blue-100">
                          {selectedMedicine.category || 'Chưa phân loại'}
                        </span>
                        <span className="px-2.5 py-1 bg-slate-100 text-slate-700 text-xs font-bold rounded-md border border-slate-200">
                          {selectedMedicine.drug_classification === 'PRESCRIPTION_ANTIBIOTIC' ? 'Kê đơn / Kháng sinh' : 'Không kê đơn'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-1">
                          <span className="text-slate-500">Mã SKU:</span>
                          <span className="font-semibold text-slate-900">{selectedMedicine._id?.toString()?.substring(0, 8).toUpperCase()}</span>
                        </div>
                        <div className="flex items-center justify-between border-b border-slate-100 pb-1">
                          <span className="text-slate-500">Hạn sử dụng:</span>
                          <span className="font-semibold text-slate-900">{selectedMedicine.expiry_date || 'N/A'}</span>
                        </div>
                        <div className="flex items-center justify-between border-b border-slate-100 pb-1">
                          <span className="text-slate-500">Tồn kho:</span>
                          <span className="font-semibold text-slate-900">{selectedMedicine.stock} {selectedMedicine.unit}</span>
                        </div>
                        <div className="flex items-center justify-between border-b border-slate-100 pb-1">
                          <span className="text-slate-500">Quy cách:</span>
                          <span className="font-semibold text-slate-900 max-w-[150px] truncate" title={selectedMedicine.thong_tin_chi_tiet?.['Quy cách']}>
                            {selectedMedicine.thong_tin_chi_tiet?.['Quy cách'] || 'N/A'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-6 sm:grid-cols-2">
                    <div className="bg-slate-50 rounded-xl p-5 border border-slate-200 shadow-sm flex flex-col max-h-[250px]">
                      <h4 className="font-bold text-slate-900 flex items-center gap-2 mb-3 shrink-0">
                        <div className="w-2 h-2 rounded-full bg-[#0057cd]"></div> Thành phần chính
                      </h4>
                      <div className="overflow-y-auto pr-2 custom-scrollbar">
                        <p className="text-sm text-slate-700 leading-relaxed">
                          {selectedMedicine.thong_tin_chi_tiet?.['Thành phần'] || 'Không có thông tin'}
                        </p>
                      </div>
                    </div>

                    <div className="bg-sky-50/50 rounded-xl p-5 border border-sky-100 shadow-sm flex flex-col max-h-[250px]">
                      <h4 className="font-bold text-sky-900 flex items-center gap-2 mb-3 shrink-0">
                        <div className="w-2 h-2 rounded-full bg-sky-500"></div> Công dụng
                      </h4>
                      <div className="overflow-y-auto pr-2 custom-scrollbar">
                        <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                          {selectedMedicine.cong_dung || 'Không có thông tin'}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="bg-amber-50/50 rounded-xl p-5 border border-amber-100 shadow-sm flex flex-col max-h-[250px]">
                    <h4 className="font-bold text-amber-900 flex items-center gap-2 mb-3 shrink-0">
                      <div className="w-2 h-2 rounded-full bg-amber-500"></div> Liều dùng & Cách dùng
                    </h4>
                    <div className="overflow-y-auto pr-2 custom-scrollbar">
                      <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                        {selectedMedicine.cach_dung || 'Theo chỉ định của bác sĩ'}
                      </p>
                    </div>
                  </div>

                  <div className="bg-rose-50/50 rounded-xl p-5 border border-rose-100 shadow-sm flex flex-col max-h-[300px]">
                    <h4 className="font-bold text-rose-900 flex items-center gap-2 mb-3 shrink-0">
                      <div className="w-2 h-2 rounded-full bg-rose-500"></div> Lưu ý & Chống chỉ định
                    </h4>
                    <div className="overflow-y-auto pr-2 custom-scrollbar">
                      <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                        {selectedMedicine.luu_y || 'Không có thông tin'}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-center text-slate-500 py-10">Không tìm thấy thông tin.</div>
              )}
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-2">
              <button
                onClick={() => {
                  if (selectedMedicine) {
                    setEditingMedicine(selectedMedicine);
                    setEditModalOpen(true);
                  }
                }}
                className="px-4 py-2 bg-amber-50 border border-amber-200 text-amber-700 font-bold rounded-lg hover:bg-amber-100 transition-colors shadow-sm flex items-center gap-1.5 text-sm"
              >
                <Edit2 size={15} />
                Sửa thông tin
              </button>
              <button
                onClick={() => setDetailModalOpen(false)}
                className="px-5 py-2 bg-white border border-slate-300 text-slate-700 font-bold rounded-lg hover:bg-slate-50 transition-colors shadow-sm text-sm"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tiered Pricing Modal */}
      {tieredPricingModalOpen && tieredPricingMedicine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white/80 backdrop-blur-md z-10">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Cấu Hình Giá Bán Sỉ (Bậc Thang)</h2>
                <p className="text-xs text-[#0057cd] font-bold mt-0.5">{tieredPricingMedicine.name}</p>
              </div>
              <button
                onClick={() => setTieredPricingModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="bg-slate-50 border border-slate-200/60 rounded-xl p-3 flex justify-between items-center text-xs">
                <span className="text-slate-500 font-medium">Giá bán chuẩn hiện tại:</span>
                <span className="font-extrabold text-slate-800">{tieredPricingMedicine.price?.toLocaleString("vi-VN")} ₫ / {tieredPricingMedicine.unit || 'Hộp'}</span>
              </div>

              {/* Tiers List */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-600 uppercase tracking-wider">Các bậc giá đã thiết lập</label>
                {tieredPricingList.length === 0 ? (
                  <div className="text-center py-4 bg-slate-50/50 border border-dashed border-slate-200 rounded-xl">
                    <p className="text-xs text-slate-400 font-medium">Chưa có cấu hình giá sỉ. Hệ thống sẽ áp dụng chiết khấu mặc định.</p>
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1 custom-scrollbar">
                    {tieredPricingList
                      .sort((a, b) => a.minQuantity - b.minQuantity)
                      .map((tier, idx) => (
                        <div key={idx} className="flex justify-between items-center bg-sky-50/40 border border-sky-100/60 px-3 py-2 rounded-xl text-xs">
                          <span className="font-bold text-slate-700">Mua từ {tier.minQuantity} {tieredPricingMedicine.unit || 'hộp'}</span>
                          <div className="flex items-center gap-3">
                            <span className="font-extrabold text-sky-700">{tier.price?.toLocaleString("vi-VN")} ₫</span>
                            <button
                              onClick={() => {
                                setTieredPricingList(prev => prev.filter((_, i) => i !== idx));
                              }}
                              className="text-rose-500 hover:text-rose-700 hover:bg-rose-50 p-1 rounded-lg transition-all"
                              title="Xóa bậc này"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* Add New Tier Form */}
              <div className="bg-slate-50/60 border border-slate-200/50 rounded-xl p-4 space-y-3">
                <h4 className="text-xs font-bold text-slate-700">Thêm bậc giá mới</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500">Số lượng tối thiểu</label>
                    <input
                      type="number"
                      placeholder="Ví dụ: 10"
                      value={newMinQty}
                      onChange={(e) => setNewMinQty(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs outline-none focus:border-emerald-600 transition-all"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500">Đơn giá bán sỉ (₫)</label>
                    <input
                      type="number"
                      placeholder="Ví dụ: 45000"
                      value={newTierPrice}
                      onChange={(e) => setNewTierPrice(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs outline-none focus:border-emerald-600 transition-all"
                    />
                  </div>
                </div>
                <button
                  onClick={() => {
                    const min = parseInt(newMinQty);
                    const pr = parseFloat(newTierPrice);
                    if (isNaN(min) || min <= 0) {
                      showToast("Vui lòng nhập số lượng tối thiểu hợp lệ (> 0)!", "warning");
                      return;
                    }
                    if (isNaN(pr) || pr <= 0) {
                      showToast("Vui lòng nhập đơn giá sỉ hợp lệ (> 0)!", "warning");
                      return;
                    }
                    if (tieredPricingList.some(t => t.minQuantity === min)) {
                      showToast(`Đã tồn tại cấu hình cho mức số lượng tối thiểu ${min}!`, "warning");
                      return;
                    }
                    setTieredPricingList(prev => [...prev, { minQuantity: min, price: pr }]);
                    setNewMinQty("");
                    setNewTierPrice("");
                    showToast("Đã thêm bậc giá mới!", "success");
                  }}
                  className="w-full py-2 bg-sky-600 hover:bg-sky-700 text-white font-bold rounded-lg text-xs shadow-sm transition-all"
                >
                  Thêm Bậc Giá
                </button>
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-2 shrink-0">
              <button
                onClick={() => setTieredPricingModalOpen(false)}
                className="px-4 py-2 bg-white border border-slate-300 text-slate-700 font-bold rounded-lg hover:bg-slate-50 transition-colors shadow-sm text-xs"
              >
                Hủy
              </button>
              <button
                onClick={handleSavePriceTiers}
                disabled={tieredPricingSaving}
                className="px-5 py-2 bg-[#0057cd] hover:bg-[#00419e] disabled:bg-slate-400 text-white font-bold rounded-lg transition-colors shadow-sm text-xs flex items-center gap-1.5"
              >
                {tieredPricingSaving && <Loader2 className="animate-spin" size={13} />}
                {tieredPricingSaving ? "Đang lưu..." : "Lưu cấu hình"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Expiration Action Proposal Modal */}
      {expirationActionModalOpen && selectedExpirationBatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200 border border-slate-100">
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/50 to-white">
              <div>
                <h2 className="text-lg font-black text-slate-900">Đề Xuất Xử Lý Thuốc Hết Hạn / Cận Hạn</h2>
                <p className="text-xs text-indigo-600 font-bold mt-0.5">Lô: {selectedExpirationBatch.batchNo} | Thuốc: {selectedExpirationBatch.medicineName}</p>
              </div>
              <button
                onClick={() => setExpirationActionModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-6">
              {/* Batch Info Card */}
              <div className="bg-slate-50 border border-slate-200/60 rounded-2xl p-4 grid grid-cols-2 gap-4 text-xs font-semibold text-slate-600">
                <div>
                  <span className="text-slate-400 block mb-0.5">Hạn sử dụng:</span>
                  <span className="text-slate-800 font-bold text-sm">{new Date(selectedExpirationBatch.expDate).toLocaleDateString("vi-VN")}</span>
                </div>
                <div>
                  <span className="text-slate-400 block mb-0.5">Tồn kho hiện tại của lô:</span>
                  <span className="text-slate-800 font-bold text-sm">{selectedExpirationBatch.stock} {selectedExpirationBatch.unit}</span>
                </div>
                <div>
                  <span className="text-slate-400 block mb-0.5">Đơn giá bán lẻ hiện tại:</span>
                  <span className="text-slate-800 font-bold text-sm">{selectedExpirationBatch.price?.toLocaleString("vi-VN")} ₫</span>
                </div>
                <div>
                  <span className="text-slate-400 block mb-0.5">Trạng thái:</span>
                  <span className={`px-2 py-0.5 rounded-full font-bold inline-block border ${
                    selectedExpirationBatch.status === 'EXPIRED'
                      ? 'bg-rose-50 text-rose-700 border-rose-100'
                      : 'bg-amber-50 text-amber-700 border-amber-100'
                  }`}>
                    {selectedExpirationBatch.status === 'EXPIRED' ? 'Đã hết hạn' : 'Sắp hết hạn'}
                  </span>
                </div>
              </div>

              {/* Action Selection Cards */}
              <div className="space-y-3">
                <label className="text-xs font-extrabold text-slate-700 uppercase tracking-wider block">Chọn hành động xử lý:</label>
                <div className="grid grid-cols-3 gap-3">
                  {/* Dispose Card */}
                  <button
                    onClick={() => {
                      setExpirationAction('DISPOSE');
                      setExpirationQty(selectedExpirationBatch.stock);
                    }}
                    className={`flex flex-col items-center justify-center p-4 rounded-2xl border text-center transition-all ${
                      expirationAction === 'DISPOSE'
                        ? 'border-rose-500 bg-rose-50/40 text-rose-700 shadow-sm ring-2 ring-rose-500/20'
                        : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-600'
                    }`}
                  >
                    <Trash2 size={24} className={expirationAction === 'DISPOSE' ? 'text-rose-600' : 'text-slate-400'} />
                    <span className="text-xs font-bold mt-2">Xuất hủy</span>
                  </button>

                  {/* Return Supplier Card */}
                  <button
                    onClick={() => {
                      setExpirationAction('RETURN_SUPPLIER');
                      setExpirationQty(selectedExpirationBatch.stock);
                    }}
                    className={`flex flex-col items-center justify-center p-4 rounded-2xl border text-center transition-all ${
                      expirationAction === 'RETURN_SUPPLIER'
                        ? 'border-amber-500 bg-amber-50/40 text-amber-700 shadow-sm ring-2 ring-amber-500/20'
                        : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-600'
                    }`}
                  >
                    <RotateCcw size={24} className={expirationAction === 'RETURN_SUPPLIER' ? 'text-amber-600' : 'text-slate-400'} />
                    <span className="text-xs font-bold mt-2">Gửi trả NCC</span>
                  </button>

                  {/* Discount Card */}
                  <button
                    onClick={() => setExpirationAction('DISCOUNT')}
                    disabled={selectedExpirationBatch.status !== 'SOON_TO_EXPIRE' ||
                      selectedExpirationBatch.batchStatus !== 'ACTIVE'}
                    className={`flex flex-col items-center justify-center p-4 rounded-2xl border text-center transition-all ${
                      expirationAction === 'DISCOUNT'
                        ? 'border-sky-500 bg-sky-50/40 text-sky-700 shadow-sm ring-2 ring-sky-500/20'
                        : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-600'
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <Tag size={24} className={expirationAction === 'DISCOUNT' ? 'text-sky-600' : 'text-slate-400'} />
                    <span className="text-xs font-bold mt-2">Khuyến mãi</span>
                  </button>
                </div>
              </div>

              {/* Dynamic Inputs Based on Selection */}
              <div className="space-y-4 pt-2 border-t border-slate-100">
                {expirationAction !== 'DISCOUNT' ? (
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 block">Số lượng xử lý ({selectedExpirationBatch.unit})</label>
                    <input
                      type="number"
                      max={selectedExpirationBatch.stock}
                      min={1}
                      value={expirationQty}
                      onChange={(e) => {
                        const val = parseInt(e.target.value) || 0;
                        setExpirationQty(Math.min(val, selectedExpirationBatch.stock));
                      }}
                      className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all font-bold"
                    />
                    <p className="text-[10px] text-slate-400 font-medium">Tối đa có thể xử lý: {selectedExpirationBatch.stock} {selectedExpirationBatch.unit}</p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 block">Đơn giá khuyến mãi mới (₫)</label>
                    <input
                      type="number"
                      min={1}
                      value={expirationDiscountPrice}
                      onChange={(e) => setExpirationDiscountPrice(parseInt(e.target.value) || 0)}
                      className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all font-bold text-sky-700 bg-sky-50/20"
                    />
                    <p className="text-[10px] text-slate-400 font-medium">Giá cũ: {selectedExpirationBatch.price?.toLocaleString("vi-VN")} ₫ (Gợi ý giảm 30%: {Math.round((selectedExpirationBatch.price || 50000) * 0.7).toLocaleString("vi-VN")} ₫)</p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 block">Ghi chú / Lý do xử lý</label>
                  <textarea
                    rows={3}
                    placeholder={
                      expirationAction === 'DISPOSE' ? 'Nhập lý do xuất hủy...' :
                      expirationAction === 'RETURN_SUPPLIER' ? 'Nhập lý do gửi trả nhà cung cấp...' :
                      'Nhập lý do/chi tiết khuyến mãi...'
                    }
                    value={expirationNotes}
                    onChange={(e) => setExpirationNotes(e.target.value)}
                    className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all resize-none font-medium"
                  />
                </div>
              </div>
            </div>

            <div className="p-5 border-t border-slate-100 bg-slate-50 flex justify-end gap-3 sticky bottom-0 z-10 shrink-0">
              <button
                onClick={() => setExpirationActionModalOpen(false)}
                disabled={expirationProcessing}
                className="px-5 py-2.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl hover:bg-slate-50 transition-colors shadow-sm text-sm"
              >
                Hủy bỏ
              </button>
              <button
                onClick={handleConfirmExpirationAction}
                disabled={expirationProcessing}
                className={`px-6 py-2.5 text-white font-extrabold rounded-xl transition-all shadow-sm text-sm flex items-center gap-2 ${
                  expirationAction === 'DISPOSE' ? 'bg-rose-600 hover:bg-rose-700' :
                  expirationAction === 'RETURN_SUPPLIER' ? 'bg-amber-600 hover:bg-amber-700' :
                  'bg-sky-600 hover:bg-sky-700'
                }`}
              >
                {expirationProcessing && <Loader2 className="animate-spin" size={16} />}
                {expirationProcessing ? "Đang xử lý..." : "Xác nhận xử lý"}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Create Medicine Modal */}
      <CreateMedicineModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onSuccess={() => {
          showToast("Đã tạo thuốc mới thành công!", "success");
          // Delayed 800ms re-fetch theo Playbook v2.0
          setTimeout(() => {
            fetchData();
            fetchStats();
          }, 800);
        }}
      />
      {/* Edit Medicine Modal */}
      <EditMedicineModal
        isOpen={editModalOpen}
        product={editingMedicine}
        onClose={() => {
          setEditModalOpen(false);
          setEditingMedicine(null);
        }}
        onSuccess={() => {
          showToast("Đã cập nhật thuốc thành công!", "success");
          // Delayed 800ms re-fetch theo Playbook v2.0
          setTimeout(() => {
            fetchData();
            fetchStats();
            if (selectedMedicine?.id) {
              fetchMedicineDetails(selectedMedicine.id);
            }
          }, 800);
        }}
      />



      {/* Toast Notification Container */}
      <div className="fixed bottom-6 right-6 z-[9999] flex flex-col gap-2.5 max-w-md w-full pointer-events-none">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`pointer-events-auto px-4.5 py-3.5 rounded-2xl shadow-2xl border text-xs font-bold tracking-wide transition-all ${
              toast.type === "error"
                ? "bg-rose-900/95 text-rose-100 border-rose-700/80"
                : toast.type === "warning"
                ? "bg-amber-900/95 text-amber-100 border-amber-700/80"
                : toast.type === "info"
                ? "bg-blue-900/95 text-blue-100 border-blue-700/80"
                : "bg-sky-950/95 text-sky-100 border-sky-700/80"
            }`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </div>
  );
}
