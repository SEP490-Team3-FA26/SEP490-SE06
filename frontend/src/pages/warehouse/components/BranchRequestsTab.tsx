import React, { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { Search, X, Package, Loader2, Building2, Calendar, Eye, Truck, ClipboardList, ShoppingCart, PackageX, RefreshCw, AlertTriangle, Download } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { StatusBadge, PR_STATUS } from "./WarehouseConstants";
import { useSocket } from "../../../hooks/useSocket";
import { purchaseRequisitionService } from "../../../services/purchase/purchaseRequisition.service";
import { stockTransferService } from "../../../services/inventory/stockTransfer.service";
import { dispatchOrderService } from "../../../services/inventory/dispatchOrder.service";
import { exportPrReport } from "../../../utils/exportPrReport";

export function BranchRequestsTab({
  branches,
  onMsg,
  onCreatePO,
  onDispatchCreated,
}: {
  branches: any[];
  onMsg: (m: { type: "success" | "error"; text: string } | null) => void;
  onCreatePO: (items: any[]) => void;
  onDispatchCreated?: () => void;
}) {
  const [prList, setPrList] = useState<any[]>([]);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedPrs, setSelectedPrs] = useState<string[]>([]);
  const [searchParams, setSearchParams] = useSearchParams();
  const statusFilter = searchParams.get("status") || "SUBMITTED";

  // Hàm chuyển sub-tab và reset lại danh sách PR đã chọn
  const setStatusFilter = (status: string) => {
    setSelectedPrs([]);
    setSearchParams(prev => {
      prev.set("status", status);
      return prev;
    });
  };

  // Cho phép chọn checkbox và gom tạo PO ở cả tab "Chờ xử lý" và "Hết hàng"
  const isSelectableStatus = statusFilter === "SUBMITTED" || statusFilter === "OUT_OF_STOCK";

  const [detailPr, setDetailPr] = useState<any>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [fromBranchId, setFromBranchId] = useState("CENTRAL_WH");
  const [outOfStockPrId, setOutOfStockPrId] = useState<string | null>(null);
  const [shipError, setShipError] = useState<{ prId: string; message: string } | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const STATUS_TABS = [
    { key: "SUBMITTED", label: "Chờ xử lý", color: "blue" },
    { key: "DISPATCH_PENDING", label: "Chờ xuất kho", color: "sky" },
    { key: "SHIPPING", label: "Đang giao", color: "indigo" },
    { key: "COMPLETED", label: "Hoàn thành", color: "sky" },
    { key: "OUT_OF_STOCK", label: "Hết hàng", color: "orange" },
    { key: "CONSOLIDATED", label: "Đã tạo PO", color: "violet" },
    { key: "REJECTED", label: "Từ chối", color: "rose" },
  ];

  // Tải thống kê số lượng theo từng trạng thái để hiển thị badge số lượng chính xác
  const fetchCounts = async () => {
    try {
      const counts = await purchaseRequisitionService.getStatusCounts();
      if (counts && typeof counts === "object") {
        setStatusCounts(counts);
      }
    } catch (e) {
      console.warn("Không thể tải thống kê số lượng PR:", e);
    }
  };

  // Tải danh sách yêu cầu cấp hàng theo đúng trạng thái của sub-tab đang chọn
  const fetchData = async (currentStatus?: string) => {
    setLoading(true);
    setFetchError(null);
    try {
      const activeStatus = currentStatus !== undefined ? currentStatus : statusFilter;
      const data = await purchaseRequisitionService.getPurchaseRequisitions(
        activeStatus,
        { limit: 100 }
      );
      const list = Array.isArray(data?.data || data) ? (data.data || data) : [];
      setPrList(list);
    } catch (e: any) {
      console.error(e);
      const errMsg = e.response?.data?.message || e.message || "Không thể tải danh sách yêu cầu cấp hàng từ máy chủ";
      setFetchError(errMsg);
    } finally { setLoading(false); }
  };

  // Re-fetch dữ liệu mỗi khi chuyển sub-tab
  useEffect(() => {
    fetchData(statusFilter);
    fetchCounts();
    setSelectedPrs([]);
  }, [statusFilter]);

  // Tải thống kê số lượng khi mở trang
  useEffect(() => {
    fetchCounts();
  }, []);

  // Lắng nghe realtime sự kiện cập nhật PR & cảnh báo từ chối lập phiếu qua Socket.IO
  const { onEvent, offEvent } = useSocket();
  useEffect(() => {
    const handlePrUpdated = () => {
      fetchData(statusFilter);
      fetchCounts();
    };
    const handleInventoryUpdated = (payload: any) => {
      if (payload?.event === 'PR_DISPATCH_PENDING' || payload?.event === 'DISPATCH_CONFIRMED') {
        fetchData(statusFilter);
        fetchCounts();
      }
    };
    const handleDispatchRejected = (payload: any) => {
      if (payload?.reason) {
        onMsg({ type: "error", text: payload.reason });
      }
    };
    onEvent('pr_updated', handlePrUpdated);
    onEvent('new_pr_notification', handlePrUpdated);
    onEvent('inventory_updated', handleInventoryUpdated);
    onEvent('dispatch_action_rejected', handleDispatchRejected);
    return () => {
      offEvent('pr_updated', handlePrUpdated);
      offEvent('new_pr_notification', handlePrUpdated);
      offEvent('inventory_updated', handleInventoryUpdated);
      offEvent('dispatch_action_rejected', handleDispatchRejected);
    };
  }, [statusFilter]);

  const filtered = prList.filter(pr => {
    const matchesStatus = statusFilter === "SUBMITTED"
      ? (pr.status === "SUBMITTED" || pr.status === "URGENT_PENDING")
      : statusFilter === "REJECTED"
      ? (pr.status === "REJECTED" || pr.status === "CANCELLED")
      : pr.status === statusFilter;
    const matchesSearch = (pr.prCode || "").toLowerCase().includes(search.toLowerCase()) ||
      (pr.branchName || "").toLowerCase().includes(search.toLowerCase());
    return matchesStatus && matchesSearch;
  });

  // Lập phiếu xuất kho 2 pha (chờ Giám đốc / Dược sĩ PIC duyệt) khi xuất từ Kho Tổng CENTRAL_WH
  const handleShip = async (prId: string) => {
    setActionLoading(true);
    try {
      if (fromBranchId === "CENTRAL_WH") {
        const res = await dispatchOrderService.createOrderSync({
          type: "TRANSFER",
          referenceId: prId,
        });
        const createdCode = res?.data?.dispatchCode;
        onMsg({
          type: "success",
          text: createdCode
            ? `Đã lập Phiếu Xuất Kho ${createdCode} (chờ Giám đốc / Dược sĩ PIC duyệt)!`
            : "Đã lập Phiếu Xuất Kho (chờ Giám đốc / Dược sĩ PIC duyệt)!",
        });
        setDetailPr(null);
        if (onDispatchCreated) {
          onDispatchCreated();
        } else {
          setStatusFilter("DISPATCH_PENDING");
          await fetchData("DISPATCH_PENDING");
          fetchCounts();
        }
      } else {
        await stockTransferService.createStockTransfer(prId, fromBranchId, "Thủ Kho");
        onMsg({ type: "success", text: "Đã xuất kho & chuyển hàng thành công!" });
        setDetailPr(null);
        fetchData(statusFilter);
        fetchCounts();
      }
    } catch (e: any) {
      const message = e.response?.data?.message || e.message || "Lỗi lập phiếu xuất kho";
      setDetailPr(null);
      setShipError({ prId, message });
      onMsg({ type: "error", text: message });
    } finally { setActionLoading(false); }
  };

  // Báo hết hàng
  const handleOutOfStock = async (prId: string) => {
    setActionLoading(true);
    try {
      await purchaseRequisitionService.updatePurchaseRequisitionStatus(prId, "OUT_OF_STOCK");
      onMsg({ type: "success", text: "Đã báo hết hàng. Thủ kho có thể chọn tạo PO ngay tại tab Hết hàng hoặc tab Mua hàng." });
      setDetailPr(null);
      setOutOfStockPrId(null);
      fetchData(statusFilter);
      fetchCounts();
    } catch (e: any) {
      onMsg({ type: "error", text: e.response?.data?.message || e.message || "Không thể cập nhật trạng thái" });
    } finally { setActionLoading(false); }
  };

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Sub-tabs */}
      <div className="flex gap-1 shrink-0 border-b border-slate-200 pb-0">
        {STATUS_TABS.map(t => {
          const count = statusCounts[t.key] !== undefined
            ? statusCounts[t.key]
            : prList.filter(pr =>
                t.key === "SUBMITTED"
                  ? (pr.status === "SUBMITTED" || pr.status === "URGENT_PENDING")
                  : t.key === "REJECTED"
                  ? (pr.status === "REJECTED" || pr.status === "CANCELLED")
                  : pr.status === t.key
              ).length;
          return (
            <button key={t.key} onClick={() => setStatusFilter(t.key)}
              className={`px-3 py-2 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 cursor-pointer ${statusFilter === t.key
                ? `bg-white border border-slate-200 border-b-white text-${t.color}-700 -mb-px`
                : "text-slate-500 hover:text-slate-700"
                }`}>
              {t.label}
              <span className={`px-2 py-0.5 rounded-full text-[10px] ${statusFilter === t.key ? `bg-${t.color}-100` : 'bg-slate-100 text-slate-400'}`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-3 shrink-0">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-2.5 text-slate-400" size={15} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Tìm mã PR hoặc chi nhánh..."
            className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
        </div>
        {isSelectableStatus && selectedPrs.length > 0 && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5">
            <span className="text-xs font-bold text-blue-700">Đã chọn {selectedPrs.length}</span>
            <button
              onClick={() => {
                const items = prList.filter(p => selectedPrs.includes(p._id)).flatMap(p =>
                  (p.items || []).map((it: any) => ({ ...it, prId: p._id, prCode: p.prCode }))
                );
                onCreatePO(items);
              }}
              className="px-3 py-1 bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold rounded-lg flex items-center gap-1 shadow-sm">
              <ShoppingCart size={12} /> Tạo PO mua hàng
            </button>
          </motion.div>
        )}
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm flex-1 overflow-auto">
        {loading && prList.length === 0 ? (
          <div className="flex flex-col items-center py-16 gap-3">
            <Loader2 className="animate-spin text-emerald-600" size={28} />
            <p className="text-slate-500 text-sm">Đang tải danh sách yêu cầu cấp hàng...</p>
          </div>
        ) : fetchError && prList.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
            <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mb-3">
              <AlertTriangle size={24} />
            </div>
            <p className="text-sm font-bold text-slate-800 mb-1">Không thể kết nối máy chủ</p>
            <p className="text-xs text-rose-600 mb-4 max-w-md">{fetchError}</p>
            <button
              onClick={() => void fetchData()}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-sm transition cursor-pointer"
            >
              <RefreshCw size={14} />
              <span>Thử lại ngay</span>
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center py-16 gap-3 text-slate-400">
            <ClipboardList size={36} />
            <p className="text-sm font-semibold">Không có yêu cầu nào ở trạng thái này.</p>
          </div>
        ) : (
          <table className="w-full text-sm text-left">
            <thead className="text-[11px] text-slate-500 font-bold uppercase tracking-wider bg-slate-50 border-b border-slate-200">
              <tr>
                {isSelectableStatus && (
                  <th className="px-4 py-3 w-10">
                    <input type="checkbox" className="rounded"
                      checked={selectedPrs.length === filtered.length && filtered.length > 0}
                      onChange={e => setSelectedPrs(e.target.checked ? filtered.map(p => p._id) : [])} />
                  </th>
                )}
                <th className="px-4 py-3">Mã PR</th>
                <th className="px-4 py-3">Ngày</th>
                <th className="px-4 py-3">Chi nhánh</th>
                <th className="px-4 py-3">Lý do</th>
                <th className="px-4 py-3 text-center">SP</th>
                <th className="px-4 py-3 text-center">Trạng thái</th>
                <th className="px-4 py-3 text-right">Hành động</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map(pr => (
                <tr key={pr._id} className="hover:bg-slate-50 transition-colors">
                  {isSelectableStatus && (
                    <td className="px-4 py-3">
                      <input type="checkbox" className="rounded"
                        checked={selectedPrs.includes(pr._id)}
                        onChange={() => setSelectedPrs(prev => prev.includes(pr._id)
                          ? prev.filter(x => x !== pr._id) : [...prev, pr._id])} />
                    </td>
                  )}
                  <td className="px-4 py-3 font-bold text-slate-900 font-mono text-xs">
                    <div className="flex items-center gap-1.5">
                      <span>{pr.prCode}</span>
                      {(pr.isUrgent || pr.status === "URGENT_PENDING") && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-700 whitespace-nowrap">
                          ⚡ Hỏa tốc
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    <Calendar size={12} className="inline mr-1 text-slate-400" />
                    {new Date(pr.createdAt).toLocaleDateString("vi-VN")}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-800">
                    <Building2 size={12} className="inline mr-1 text-slate-400" />
                    {pr.branchName}
                  </td>
                  <td className="px-4 py-3 text-slate-600 max-w-[140px] truncate">{pr.reason || "—"}</td>
                  <td className="px-4 py-3 text-center font-bold">{pr.items?.length || 0}</td>
                  <td className="px-4 py-3 text-center">
                    <StatusBadge map={PR_STATUS} status={pr.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex justify-end gap-1.5 items-center">
                      {(pr.status === "SUBMITTED" || pr.status === "URGENT_PENDING") && (
                        <>
                          <button
                            onClick={() => { setDetailPr(pr); setFromBranchId("CENTRAL_WH"); }}
                            title={fromBranchId === "CENTRAL_WH" ? "Lập phiếu xuất kho (Chờ duyệt)" : "Xuất kho → Giao hàng"}
                            className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg"
                          >
                            <Truck size={15} />
                          </button>
                          <button
                            onClick={() => setOutOfStockPrId(pr._id)}
                            title="Báo hết hàng"
                            className="p-1.5 text-orange-600 hover:bg-orange-50 rounded-lg"
                          >
                            <PackageX size={15} />
                          </button>
                        </>
                      )}
                      {pr.status === "OUT_OF_STOCK" && (
                        <button
                          onClick={() => {
                            const items = (pr.items || []).map((it: any) => ({ ...it, prId: pr._id, prCode: pr.prCode }));
                            onCreatePO(items);
                          }}
                          title="Tạo PO mua hàng"
                          className="p-1.5 text-violet-600 hover:bg-violet-50 rounded-lg transition-colors"
                        >
                          <ShoppingCart size={15} />
                        </button>
                      )}
                      <button
                        onClick={() => {
                          exportPrReport(pr);
                          onMsg({ type: "success", text: `Đã xuất báo cáo cho yêu cầu ${pr.prCode || ""} thành công!` });
                        }}
                        title="Xuất báo cáo"
                        className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg"
                      >
                        <Download size={15} />
                      </button>
                      <button onClick={() => setDetailPr(pr)} title="Xem chi tiết"
                        className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg">
                        <Eye size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Cảnh báo không thể xuất kho do thiếu tồn */}
      <AnimatePresence>
        {shipError && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setShipError(null)} />
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10 }}
              className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-orange-100"
            >
              <div className="p-5 bg-orange-50 border-b border-orange-100">
                <h3 className="font-black text-slate-900 flex items-center gap-2">
                  <PackageX size={20} className="text-orange-600" />
                  Không thể xuất kho
                </h3>
                <p className="text-xs font-bold text-orange-700 mt-1">Kho xuất hiện không đủ tồn để giao phiếu này.</p>
              </div>
              <div className="p-5 space-y-4">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-sm font-semibold text-slate-700 leading-relaxed">
                  {shipError.message}
                </div>
                <div className="text-xs font-bold text-slate-500 leading-relaxed">
                  Bạn có thể chọn kho xuất khác còn hàng, hoặc báo hết hàng để chuyển sang luồng tạo yêu cầu mua bổ sung.
                </div>
              </div>
              <div className="px-5 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
                <button
                  onClick={() => setShipError(null)}
                  className="px-4 py-2 bg-white border border-slate-200 text-slate-600 font-bold hover:bg-slate-100 rounded-xl text-sm"
                >
                  Chọn kho khác
                </button>
                <button
                  onClick={() => {
                    setOutOfStockPrId(shipError.prId);
                    setShipError(null);
                  }}
                  className="px-5 py-2 bg-orange-600 hover:bg-orange-700 text-white font-bold rounded-xl text-sm flex items-center gap-1.5"
                >
                  <PackageX size={14} />
                  Báo hết hàng
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Hộp thoại xác nhận Báo hết hàng */}
      <AnimatePresence>
        {outOfStockPrId && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setOutOfStockPrId(null)} />
            <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-2xl shadow-2xl w-full max-w-sm">
              <div className="p-5 border-b border-slate-100 bg-orange-50">
                <h3 className="font-black text-slate-900 flex items-center gap-2">
                  <PackageX size={18} className="text-orange-600" /> Báo Hết Hàng
                </h3>
                <p className="text-xs text-orange-700 mt-1">Kho không đủ hàng để xử lý yêu cầu này.</p>
              </div>
              <div className="p-5 text-sm text-slate-600">
                Xác nhận báo <strong>HẾT HÀNG</strong> cho yêu cầu này? Sau đó bạn có thể chọn tạo PO mua hàng ngay tại tab <strong>Hết hàng</strong> để gửi Admin duyệt nhập thêm hàng.
              </div>
              <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
                <button onClick={() => setOutOfStockPrId(null)} className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-100 rounded-xl text-sm">Hủy</button>
                <button onClick={() => handleOutOfStock(outOfStockPrId!)} disabled={actionLoading}
                  className="px-5 py-2 bg-orange-600 hover:bg-orange-700 text-white font-bold rounded-xl text-sm flex items-center gap-1.5">
                  {actionLoading ? <Loader2 size={14} className="animate-spin" /> : <PackageX size={14} />} Xác nhận Hết hàng
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Modal chi tiết PR / Xử lý xuất kho */}
      <AnimatePresence>
        {detailPr && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setDetailPr(null)} />
            <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-2xl shadow-2xl w-10/12 max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
              <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-blue-50 shrink-0">
                <div>
                  <h3 className="font-black text-slate-900 font-mono">{detailPr.prCode}</h3>
                  <p className="text-xs mt-0.5"><StatusBadge map={PR_STATUS} status={detailPr.status} /></p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      exportPrReport(detailPr);
                      onMsg({ type: "success", text: `Đã xuất báo cáo cho yêu cầu ${detailPr.prCode || ""} thành công!` });
                    }}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-xs transition-colors"
                    title="Xuất báo cáo yêu cầu nhập thuốc"
                  >
                    <Download size={14} /> Xuất báo cáo
                  </button>
                  <button onClick={() => setDetailPr(null)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full hover:bg-slate-100"><X size={18} /></button>
                </div>
              </div>
              <div className="p-5 space-y-4 overflow-y-auto flex-1">
                <div className="grid grid-cols-2 gap-3 text-sm bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <div><span className="text-slate-500 font-bold text-xs block">Chi nhánh</span><span className="font-semibold text-slate-800">{detailPr.branchName}</span></div>
                  <div><span className="text-slate-500 font-bold text-xs block">Ngày gửi</span><span className="font-semibold text-slate-800">{new Date(detailPr.createdAt).toLocaleString("vi-VN")}</span></div>
                  <div className="col-span-2"><span className="text-slate-500 font-bold text-xs block">Lý do</span><span className="font-semibold text-slate-800">{detailPr.reason || "—"}</span></div>
                </div>
                <h4 className="font-bold text-slate-700 text-sm flex items-center gap-2"><Package size={14} className="text-blue-600" />Sản phẩm yêu cầu ({detailPr.items?.length || 0})</h4>
                <div className="space-y-2">
                  {detailPr.items?.map((it: any, i: number) => (
                    <div key={i} className="flex justify-between items-center bg-slate-50 p-3 rounded-lg border border-slate-100">
                      <span className="font-semibold text-slate-800 text-sm">{it.medicineName || it.medicineId}</span>
                      <span className="font-bold text-blue-700 text-sm">×{it.requestedQuantity} {it.unit || "Hộp"}</span>
                    </div>
                  ))}
                </div>
              </div>
              {(detailPr.status === "SUBMITTED" || detailPr.status === "URGENT_PENDING") && (
                <div className="p-4 border-t border-slate-100 bg-slate-50 shrink-0 space-y-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500 whitespace-nowrap">Kho xuất:</span>
                    <select value={fromBranchId} onChange={e => setFromBranchId(e.target.value)}
                      className="flex-1 text-xs p-2 border border-slate-200 rounded-lg bg-white font-semibold outline-none focus:border-blue-500 shadow-sm">
                      <option value="CENTRAL_WH">Kho Tổng (CENTRAL_WH)</option>
                      {branches.map(b => (
                        <option key={b.branchCode} value={b.branchCode}>{b.name} ({b.branchCode})</option>
                      ))}
                    </select>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button onClick={() => { setDetailPr(null); setOutOfStockPrId(detailPr._id); }} disabled={actionLoading}
                      className="px-4 py-2 text-orange-600 font-bold hover:bg-orange-50 rounded-xl text-sm border border-transparent hover:border-orange-200 flex items-center gap-1.5">
                      <PackageX size={14} /> Báo hết hàng
                    </button>
                    <button onClick={() => handleShip(detailPr._id)} disabled={actionLoading}
                      className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-sm flex items-center gap-1.5">
                      {actionLoading ? <Loader2 size={14} className="animate-spin" /> : <Truck size={14} />}
                      {fromBranchId === "CENTRAL_WH" ? "Lập phiếu xuất kho" : "Xuất kho & Giao hàng"}
                    </button>
                  </div>
                </div>
              )}
              {detailPr.status === "OUT_OF_STOCK" && (
                <div className="p-4 border-t border-slate-100 bg-slate-50 shrink-0 flex justify-between items-center">
                  <span className="text-xs font-semibold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200">
                    Kho tổng không đủ tồn để đáp ứng yêu cầu này
                  </span>
                  <button
                    onClick={() => {
                      const items = (detailPr.items || []).map((it: any) => ({ ...it, prId: detailPr._id, prCode: detailPr.prCode }));
                      setDetailPr(null);
                      onCreatePO(items);
                    }}
                    className="px-5 py-2 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm flex items-center gap-1.5 shadow-sm"
                  >
                    <ShoppingCart size={14} /> Tạo PO mua hàng
                  </button>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
