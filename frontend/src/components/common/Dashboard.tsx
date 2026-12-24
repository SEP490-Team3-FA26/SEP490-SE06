import { ReactNode, useState, useEffect, useCallback } from "react";
import {
  Users,
  ArrowUpRight,
  ArrowDownRight,
  DollarSign,
  Activity,
  Package,
  Building2,
  AlertTriangle,
  ChevronRight,
  Clock,
  RotateCcw,
  ShoppingCart,
  ScanBarcode,
  History,
  ArrowRightLeft,
  Search,
  Sparkles,
  ShieldCheck,
  TrendingUp,
  FileCheck2,
  CheckCircle2,
  Boxes,
  Layers,
  BarChart3,
  ClipboardCheck,
  PlusCircle,
  ExternalLink,
  Loader2
} from "lucide-react";
import { Link } from "react-router-dom";
import { medicineService } from "../../services/inventory/medicine.service";
import { reportService } from "../../services/report/report.service";
import { branchService } from "../../services/admin/branch.service";
import { employeeService } from "../../services/admin/employee.service";
import { purchaseOrderService } from "../../services/purchase/purchaseOrder.service";
import { goodsReceiptService } from "../../services/purchase/goodsReceipt.service";
import { sensorTelemetryService } from "../../services/inventory/sensorTelemetry.service";
import { supplierService } from "../../services/purchase/supplier.service";
import { auditService } from "../../services/audit/audit.service";
import { useSocket } from "../../hooks/useSocket";

// Định dạng tiền tệ VNĐ gọn nhẹ cho thẻ KPI
const formatCurrencyVND = (value: number) => `${Math.round(value || 0).toLocaleString("vi-VN")}đ`;

// Định dạng doanh thu rút gọn (ví dụ: 18.4M, 3.45 Tỷ) cho card chi nhánh
const formatCompactRevenue = (value: number) => {
  if (!value) return "0đ";
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)} Tỷ`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return `${value.toLocaleString("vi-VN")}đ`;
};

export function DashboardHome() {
  const [role, setRole] = useState(() => localStorage.getItem("userRole") || "admin");
  const [branchId, setBranchId] = useState<string | undefined>(() => {
    try {
      const user = JSON.parse(localStorage.getItem("userDetails") || "{}");
      return user?.branchId || localStorage.getItem("branchId") || undefined;
    } catch {
      return localStorage.getItem("branchId") || undefined;
    }
  });
  const [stats, setStats] = useState<any>(null);
  const [lowStockList, setLowStockList] = useState<any[]>([]);
  const [expiringList, setExpiringList] = useState<any[]>([]);
  const [revenueAnalytics, setRevenueAnalytics] = useState<any>(null);
  const [summaryData, setSummaryData] = useState<any>(null);
  const [branchesList, setBranchesList] = useState<any[]>([]);
  const [employeesList, setEmployeesList] = useState<any[]>([]);
  const [pendingPOs, setPendingPOs] = useState<any[]>([]);
  const [pendingGRNs, setPendingGRNs] = useState<any[]>([]);
  const [latestSensor, setLatestSensor] = useState<any>(null);
  const [suppliersCount, setSuppliersCount] = useState<number>(0);
  const [auditTotal, setAuditTotal] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [selectedPeriod, setSelectedPeriod] = useState<"day" | "week" | "month">("month");

  const { isConnected, onEvent, offEvent } = useSocket();

  useEffect(() => {
    setRole(localStorage.getItem("userRole") || "admin");
    try {
      const user = JSON.parse(localStorage.getItem("userDetails") || "{}");
      setBranchId(user?.branchId || localStorage.getItem("branchId") || undefined);
    } catch {
      setBranchId(localStorage.getItem("branchId") || undefined);
    }
  }, []);

  // Tải dữ liệu thực tế từ API Gateway theo vai trò và kỳ báo cáo
  const fetchRealData = useCallback(async () => {
    setLoading(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const scopedBranch = role === "admin" || role === "director" || role === "head_branch" ? undefined : branchId;

      const [
        lowStockData,
        expiringData,
        analyticsRes,
        summaryRes,
      ] = await Promise.all([
        medicineService.getLowStockReport(scopedBranch).catch(() => []),
        medicineService.getExpirationReport(scopedBranch).catch(() => []),
        reportService.getRevenueAnalytics({
          period: selectedPeriod,
          date: today,
          branchId: scopedBranch,
        }).catch(() => null),
        reportService.getDashboardSummary(scopedBranch).catch(() => null),
      ]);

      const resolvedSummary = summaryRes?.success ? summaryRes.data : summaryRes;
      // Tái sử dụng inventory từ dashboard/summary để tránh gọi trùng API /api/medicines/stats
      setStats(resolvedSummary?.inventory || null);
      setLowStockList(Array.isArray(lowStockData) ? lowStockData : lowStockData?.data || []);
      setExpiringList(Array.isArray(expiringData) ? expiringData : expiringData?.data || []);
      setRevenueAnalytics(analyticsRes?.success ? analyticsRes.data : analyticsRes);
      setSummaryData(resolvedSummary);

      // Tải thêm dữ liệu chuyên biệt theo từng vai trò
      if (role === "admin" || role === "director" || role === "head_branch") {
        const [branchesRes, employeesRes, poRes, suppliersRes, auditRes] = await Promise.all([
          branchService.getBranches().catch(() => []),
          employeeService.getEmployees().catch(() => []),
          purchaseOrderService.getPurchaseOrders(undefined, { limit: 50, page: 1 }).catch(() => []),
          supplierService.getSuppliers().catch(() => []),
          role === "admin" ? auditService.getAuditLogs({ page: 1, limit: 1 }).catch(() => null) : Promise.resolve(null),
        ]);

        const parsedBranches = Array.isArray(branchesRes) ? branchesRes : branchesRes?.data || [];
        const parsedEmployees = Array.isArray(employeesRes) ? employeesRes : employeesRes?.data || [];
        const parsedPOs = Array.isArray(poRes) ? poRes : poRes?.data || poRes?.items || [];
        const parsedSuppliers = Array.isArray(suppliersRes) ? suppliersRes : suppliersRes?.data || [];

        setBranchesList(parsedBranches);
        setEmployeesList(parsedEmployees);
        setPendingPOs(
          parsedPOs.filter((po: any) =>
            ["PENDING", "WAITING_APPROVAL", "DRAFT", "SUBMITTED"].includes(String(po?.status || "").toUpperCase())
          )
        );
        setSuppliersCount(parsedSuppliers.length);
        if (auditRes && typeof auditRes.total === "number") {
          setAuditTotal(auditRes.total);
        }
      } else if (role === "branch") {
        const employeesRes = await employeeService.getEmployees(scopedBranch ? { branchId: scopedBranch } : undefined).catch(() => []);
        setEmployeesList(Array.isArray(employeesRes) ? employeesRes : employeesRes?.data || []);
      } else if (role === "warehouse") {
        const [grnRes, sensorRes] = await Promise.all([
          goodsReceiptService.getGoodsReceipts({ limit: 50, page: 1 }).catch(() => []),
          sensorTelemetryService.getLatest().catch(() => null),
        ]);
        const parsedGRNs = Array.isArray(grnRes) ? grnRes : grnRes?.data || grnRes?.items || [];
        setPendingGRNs(
          parsedGRNs.filter((grn: any) =>
            ["PENDING", "DRAFT", "INSPECTING", "WAITING_APPROVAL"].includes(String(grn?.status || "").toUpperCase())
          )
        );
        setLatestSensor(sensorRes);
      }
    } catch (error) {
      console.error("Lỗi khi tải dữ liệu Dashboard:", error);
    } finally {
      setLoading(false);
    }
  }, [role, branchId, selectedPeriod]);

  useEffect(() => {
    fetchRealData();
  }, [fetchRealData]);

  // Cập nhật real-time khi có sự kiện hệ thống qua Socket.IO
  useEffect(() => {
    const handleDashboardUpdate = () => {
      fetchRealData();
    };

    onEvent('broadcast.dashboard_updated', handleDashboardUpdate);

    return () => {
      offEvent('broadcast.dashboard_updated', handleDashboardUpdate);
    };
  }, [onEvent, offEvent, fetchRealData]);

  // Tổng hợp các chỉ số thực từ API theo kỳ báo cáo đã chọn
  const periodLabel = selectedPeriod === "day" ? "Hôm nay" : selectedPeriod === "week" ? "7 ngày qua" : "Tháng này";
  const ordersList: any[] = Array.isArray(revenueAnalytics?.orders) ? revenueAnalytics.orders : [];
  const netRevenue = revenueAnalytics?.summary?.netRevenue ?? summaryData?.revenue?.netRevenue ?? 0;
  const totalOrdersCount = ordersList.length > 0 ? ordersList.length : (summaryData?.revenue?.totalOrders ?? 0);
  const avgOrderValue = totalOrdersCount > 0 ? Math.round(netRevenue / totalOrdersCount) : (summaryData?.revenue?.avgOrder ?? 0);
  const uniqueCustomersCount = new Set(
    ordersList.map((o: any) => o.patientPhone || o.patientName).filter(Boolean)
  ).size;
  const returnedOrdersCount = ordersList.filter((o: any) =>
    ["RETURNED", "CANCELLED", "REFUNDED"].includes(String(o?.status || "").toUpperCase())
  ).length;

  const activeEmployeesCount = employeesList.filter((e: any) => e?.isActive !== false).length;
  const activeBranchesCount = branchesList.filter((b: any) => b?.isActive !== false).length;
  const totalMedicinesCount = stats?.totalMedicines ?? stats?.total ?? summaryData?.inventory?.totalMedicines ?? 0;
  const lowStockCount = stats?.lowStockCount ?? summaryData?.inventory?.lowStockCount ?? lowStockList.length;
  const expiringCount = stats?.expiringCount ?? summaryData?.inventory?.soonToExpireCount ?? expiringList.length;

  const pendingPOValue = pendingPOs.reduce((sum: number, po: any) => sum + Number(po?.totalAmount || po?.total || 0), 0);
  const sensorMetrics = latestSensor?.data?.metrics || latestSensor?.station?.lastMetrics;
  const sensorReadingText = sensorMetrics
    ? `${Number(sensorMetrics.temperature).toFixed(1)}°C / ${Math.round(sensorMetrics.humidity)}%`
    : "Chưa có tín hiệu";
  const sensorInRange = sensorMetrics ? !latestSensor?.data?.status?.alert : false;

  const getDashboardData = () => {
    switch (role) {
      case "pharmacist":
        return {
          title: "Bàn thu ngân & Bán hàng (POS)",
          subtitle: "Chào mừng bạn. Dữ liệu đơn hàng, doanh thu và cảnh báo kho được đồng bộ trực tiếp từ hệ thống.",
          badge: "Quầy bán hàng trực tiếp",
          stats: [
            {
              title: `Doanh thu (${periodLabel})`,
              value: formatCurrencyVND(netRevenue),
              icon: <ShoppingCart size={20} />,
              trend: `${totalOrdersCount} đơn hoàn thành`,
              trendUp: netRevenue > 0,
              subtitle: `Giá trị TB: ${formatCurrencyVND(avgOrderValue)}/đơn`
            },
            {
              title: `Đơn hàng (${periodLabel})`,
              value: `${totalOrdersCount} đơn`,
              icon: <Package size={20} />,
              trend: returnedOrdersCount > 0 ? `${returnedOrdersCount} đơn hoàn/hủy` : "Không có đơn hoàn",
              trendUp: returnedOrdersCount === 0,
              subtitle: `Tổng đơn phát sinh trong kỳ`
            },
            {
              title: "Khách hàng giao dịch",
              value: `${uniqueCustomersCount} khách`,
              icon: <Users size={20} />,
              trend: `${totalOrdersCount} lượt mua hàng`,
              trendUp: uniqueCustomersCount > 0,
              subtitle: "Thống kê theo SĐT / tên khách"
            },
            {
              title: "Cảnh báo kho & Hạn dùng",
              value: `${expiringCount + lowStockCount} mục`,
              icon: <ShieldCheck size={20} />,
              trend: expiringCount > 0 ? `${expiringCount} lô cận hạn` : "Kho đạt chuẩn FEFO",
              trendUp: expiringCount === 0 && lowStockCount === 0,
              subtitle: `${lowStockCount} mặt hàng dưới định mức`
            },
          ],
          actions: [
            {
              id: "retail-pos",
              name: "Bán lẻ (Tạo đơn mới)",
              desc: "Lập hóa đơn nhanh, quét mã vạch và thanh toán PayOS / Tiền mặt",
              icon: <ShoppingCart size={22} />,
              color: "bg-blue-500 text-white",
              bgCard: "hover:border-blue-300",
              badge: "POS Bán Hàng",
              link: "/pharmacist/sales"
            },
            {
              id: "scan-prescription",
              name: "Quét đơn thuốc điện tử",
              desc: "Nhận diện mã đơn quốc gia, phân tích hoạt chất & cảnh báo tương tác AI",
              icon: <ScanBarcode size={22} />,
              color: "bg-sky-500 text-white",
              bgCard: "hover:border-sky-300",
              badge: "AI OCR",
              link: "/pharmacist/sales"
            },
            {
              id: "returns",
              name: "Xử lý đổi / trả hàng",
              desc: "Tra cứu hóa đơn cũ, hoàn tiền và cập nhật số lượng tồn lô kho",
              icon: <RotateCcw size={22} />,
              color: "bg-rose-500 text-white",
              bgCard: "hover:border-rose-300",
              badge: "Hoàn trả",
              link: "/pharmacist/sales"
            },
            {
              id: "member-lookup",
              name: "Tra cứu thẻ thành viên",
              desc: "Kiểm tra điểm tích lũy, chiết khấu hạng thẻ và áp dụng voucher",
              icon: <Users size={22} />,
              color: "bg-indigo-500 text-white",
              bgCard: "hover:border-indigo-300",
              badge: "Khách VIP",
              link: "/pharmacist/sales"
            },
          ]
        };
      case "branch":
        return {
          title: "Quản lý Chi nhánh Cơ sở",
          subtitle: "Theo dõi tình hình kinh doanh, doanh số và tồn kho thực tế tại chi nhánh của bạn.",
          badge: "Chi nhánh hoạt động",
          stats: [
            {
              title: `Doanh thu Chi nhánh (${periodLabel})`,
              value: formatCurrencyVND(netRevenue),
              icon: <DollarSign size={20} />,
              trend: `TB ${formatCurrencyVND(avgOrderValue)}/đơn`,
              trendUp: netRevenue > 0,
              subtitle: `Kỳ báo cáo: ${periodLabel}`
            },
            {
              title: `Đơn hàng (${periodLabel})`,
              value: `${totalOrdersCount} đơn`,
              icon: <ShoppingCart size={20} />,
              trend: `${uniqueCustomersCount} khách giao dịch`,
              trendUp: totalOrdersCount > 0,
              subtitle: returnedOrdersCount > 0 ? `${returnedOrdersCount} đơn hoàn/hủy` : "Tỷ lệ hoàn tất tốt"
            },
            {
              title: "Thuốc dưới ngưỡng an toàn",
              value: `${lowStockCount} loại`,
              icon: <Package size={20} />,
              trend: lowStockCount > 0 ? "Cần bổ sung kho" : "Tồn kho ổn định",
              trendUp: lowStockCount === 0,
              subtitle: `${expiringCount} lô cận hạn cần lưu ý`
            },
            {
              title: "Nhân sự Chi nhánh",
              value: `${activeEmployeesCount} / ${employeesList.length}`,
              icon: <Users size={20} />,
              trend: `${employeesList.length} tài khoản thuộc cơ sở`,
              trendUp: activeEmployeesCount > 0,
              subtitle: "Đang hoạt động trên hệ thống"
            },
          ],
          actions: [
            {
              id: "revenue-dashboard",
              name: "Báo cáo Doanh thu",
              desc: "Xem biểu đồ doanh thu theo giờ, theo nhóm thuốc và dược sĩ bán hàng",
              icon: <Activity size={22} />,
              color: "bg-blue-500 text-white",
              bgCard: "hover:border-blue-300",
              badge: "Doanh số",
              link: "/admin/reports"
            },
            {
              id: "branch-stockcheck",
              name: "Kiểm kê kho chi nhánh",
              desc: "Tạo phiên kiểm kê thực tế theo quầy, đối chiếu chênh lệch và điều chỉnh",
              icon: <Search size={22} />,
              color: "bg-amber-500 text-white",
              bgCard: "hover:border-amber-300",
              badge: "Kiểm kê",
              link: "/branch/inventory/checks"
            },
            {
              id: "stock-transfer",
              name: "Yêu cầu chuyển kho",
              desc: "Tạo phiếu đề xuất điều chuyển hàng từ kho tổng hoặc chi nhánh lân cận",
              icon: <ArrowRightLeft size={22} />,
              color: "bg-indigo-500 text-white",
              bgCard: "hover:border-indigo-300",
              badge: "Điều phối",
              link: "/warehouse/inventory/export"
            },
            {
              id: "staff-report",
              name: "Báo cáo nhân viên",
              desc: "Đánh giá doanh số từng nhân sự và lịch phân ca làm việc chi nhánh",
              icon: <Users size={22} />,
              color: "bg-sky-500 text-white",
              bgCard: "hover:border-sky-300",
              badge: "Nhân sự",
              link: "/admin/employees"
            },
          ]
        };
      case "warehouse":
        return {
          title: "Quản trị Kho Dược Tổng (GSP)",
          subtitle: "Theo dõi nhập xuất, nhiệt độ bảo quản, hạn dùng và dự báo tồn kho AI.",
          badge: "Kho Trung Tâm GSP",
          stats: [
            { title: "Thuốc cận hạn (< 30 ngày)", value: `${expiringCount} mục`, icon: <AlertTriangle size={20} />, trend: expiringCount > 0 ? "Cần xử lý luân chuyển" : "Không có lô cận hạn", trendUp: expiringCount === 0, subtitle: "FEFO priority mode" },
            { title: "Mặt hàng dưới định mức", value: `${lowStockCount} mục`, icon: <Package size={20} />, trend: lowStockCount > 0 ? "Đề xuất lập PO tự động" : "Đủ định mức an toàn", trendUp: lowStockCount === 0, subtitle: "Cảnh báo tồn kho tối thiểu" },
            { title: "Phiếu nhập kho chờ xử lý", value: `${pendingGRNs.length} phiếu`, icon: <TrendingUp size={20} />, trend: pendingGRNs.length > 0 ? "Cần nghiệm thu GSP" : "Đã xử lý toàn bộ", trendUp: pendingGRNs.length === 0, subtitle: "Dữ liệu từ Goods Receipt" },
            { title: "Nhiệt độ & Độ ẩm kho", value: sensorReadingText, icon: <Activity size={20} />, trend: sensorMetrics ? (sensorInRange ? "Chuẩn GSP WHO" : "Cảnh báo vượt ngưỡng") : "Chờ dữ liệu cảm biến", trendUp: sensorInRange, subtitle: latestSensor?.station?.name || "Cảm biến IoT Real-time" },
          ],
          actions: [
            {
              id: "inventory-checks",
              name: "Biên Bản Kiểm Kê Định Kỳ",
              desc: "Kiểm đếm thực tế, đối soát sai lệch tồn kho và xử lý hao hụt theo quy chuẩn",
              icon: <ClipboardCheck size={22} />,
              color: "bg-sky-600 text-white",
              bgCard: "hover:border-sky-300",
              badge: "Kiểm kê",
              link: "/warehouse/inventory/checks"
            },
            {
              id: "warehouse-map",
              name: "Sơ Đồ Kho & Vị Trí Kệ",
              desc: "Bản đồ nhiệt 2D/3D trực quan vị trí lô thuốc theo khu vực A-B-C và kệ lưu trữ",
              icon: <Layers size={22} />,
              color: "bg-blue-600 text-white",
              bgCard: "hover:border-blue-300",
              badge: "Bản đồ kho",
              link: "/warehouse/inventory/map"
            },
            {
              id: "lot-tracking-gsp",
              name: "Truy Vết Lô & Hạn Dùng FEFO",
              desc: "Quản lý chi tiết từng số lô, hạn dùng, nhà sản xuất và điều kiện bảo quản",
              icon: <History size={22} />,
              color: "bg-indigo-500 text-white",
              bgCard: "hover:border-indigo-300",
              badge: "Lot Tracking",
              link: "/warehouse/lot-tracking"
            },
            {
              id: "min-stock-alert",
              name: "Dự báo Nhu cầu & Auto PO",
              desc: "Thuật toán AI tự động gợi ý số lượng đặt hàng và tạo đơn PO nháp",
              icon: <Sparkles size={22} />,
              color: "bg-rose-500 text-white",
              bgCard: "hover:border-rose-300",
              badge: "AI Forecast",
              link: "/warehouse/ai-forecast"
            },
          ]
        };
      case "director":
      case "head_branch":
        return {
          title: "Trung tâm Điều hành Ban Giám Đốc",
          subtitle: "Báo cáo chiến lược, phê duyệt đơn hàng PO, kiểm soát hạn mức ngân sách & dự báo chuỗi cung ứng AI.",
          badge: "Ban Giám Đốc Chuỗi",
          stats: [
            {
              title: `Doanh thu Toàn Chuỗi (${periodLabel})`,
              value: formatCurrencyVND(netRevenue),
              icon: <DollarSign size={22} />,
              trend: `${totalOrdersCount} đơn hàng hoàn tất`,
              trendUp: netRevenue > 0,
              subtitle: `Giá trị TB: ${formatCurrencyVND(avgOrderValue)}/đơn`,
              color: "from-blue-600 to-indigo-600"
            },
            {
              title: "Đơn Mua Hàng (PO) Chờ Duyệt",
              value: `${pendingPOs.length} đơn PO`,
              icon: <FileCheck2 size={22} />,
              trend: `Tổng trị giá: ${formatCurrencyVND(pendingPOValue)}`,
              trendUp: pendingPOs.length === 0,
              subtitle: pendingPOs.length > 0 ? "Cần Giám Đốc phê duyệt" : "Không có PO tồn đọng",
              color: "from-amber-600 to-orange-600"
            },
            {
              title: "Hệ thống Chi nhánh Hoạt động",
              value: `${activeBranchesCount} / ${branchesList.length} Cơ sở`,
              icon: <Building2 size={22} />,
              trend: `${activeEmployeesCount} nhân sự đang hoạt động`,
              trendUp: activeBranchesCount > 0,
              subtitle: "Tỷ lệ cơ sở vận hành trực tuyến",
              progress: branchesList.length > 0 ? Math.round((activeBranchesCount / branchesList.length) * 100) : 0,
              color: "from-sky-600 to-blue-700"
            },
            {
              title: "Cảnh báo Chuỗi Cung Ứng",
              value: `${lowStockCount + expiringCount} cảnh báo`,
              icon: <Sparkles size={22} />,
              trend: `${lowStockCount} thiếu hụt | ${expiringCount} cận hạn`,
              trendUp: lowStockCount + expiringCount === 0,
              subtitle: `${totalMedicinesCount} SKU đang giám sát`,
              color: "from-purple-600 to-pink-600"
            },
          ],
          actions: [
            {
              id: "po-approvals",
              name: "Phê duyệt Mua hàng (PO)",
              desc: "Kiểm tra và ký duyệt các đơn đặt hàng dược phẩm từ chi nhánh và kho tổng",
              icon: <FileCheck2 size={24} />,
              color: "bg-gradient-to-br from-indigo-500 to-violet-600 text-white",
              badge: "Cần phê duyệt",
              badgeColor: "bg-indigo-100 text-indigo-700 border-indigo-200",
              link: "/director/approvals"
            },
            {
              id: "director-finance",
              name: "Báo cáo Tài chính & Dòng tiền",
              desc: "Tổng hợp doanh thu chuỗi, chi phí vận hành và biên lợi nhuận ròng P&L",
              icon: <DollarSign size={24} />,
              color: "bg-gradient-to-br from-blue-500 to-indigo-600 text-white",
              badge: "Tài chính",
              badgeColor: "bg-blue-100 text-blue-700 border-blue-200",
              link: "/director/finance"
            },
            {
              id: "chain-reports",
              name: "Báo cáo Doanh số & Mùa vụ",
              desc: "So sánh hiệu suất tăng trưởng giữa các chi nhánh và dự báo theo mùa",
              icon: <BarChart3 size={24} />,
              color: "bg-gradient-to-br from-cyan-500 to-blue-600 text-white",
              badge: "Báo cáo BI",
              badgeColor: "bg-cyan-100 text-cyan-700 border-cyan-200",
              link: "/director/reports"
            },
            {
              id: "ai-forecast-exec",
              name: "Dự báo Nhu cầu (AI Forecast)",
              desc: "Mô hình Machine Learning phân tích xu hướng tiêu thụ dược phẩm",
              icon: <Sparkles size={24} />,
              color: "bg-gradient-to-br from-purple-500 to-indigo-600 text-white",
              badge: "AI Engine",
              badgeColor: "bg-purple-100 text-purple-700 border-purple-200",
              link: "/director/ai-forecast"
            },
            {
              id: "supply-chain-exec",
              name: "Giám sát Chuỗi Cung ứng",
              desc: "Bản đồ nhiệt tồn kho toàn hệ thống và điều phối thuốc khẩn cấp giữa các cơ sở",
              icon: <Layers size={24} />,
              color: "bg-gradient-to-br from-teal-500 to-sky-600 text-white",
              badge: "Supply Chain",
              badgeColor: "bg-teal-100 text-teal-700 border-teal-200",
              link: "/director/supply-chain"
            },
          ]
        };
      case "admin":
      default:
        return {
          title: "Trung tâm Quản trị Hệ thống (Admin HQ)",
          subtitle: "Quản trị người dùng, phân quyền nhân sự, cơ sở chi nhánh, danh mục master data và nhật ký kiểm toán hệ thống.",
          badge: "Quản trị viên Hệ thống",
          stats: [
            {
              title: "Nhân sự & Chi nhánh",
              value: `${activeEmployeesCount} / ${employeesList.length} Nhân sự`,
              icon: <Users size={22} />,
              trend: `${activeBranchesCount} / ${branchesList.length} Chi nhánh hoạt động`,
              trendUp: activeEmployeesCount > 0,
              subtitle: "Số liệu trực tiếp từ HR & Branch",
              progress: employeesList.length > 0 ? Math.round((activeEmployeesCount / employeesList.length) * 100) : 0,
              color: "from-blue-600 to-indigo-600"
            },
            {
              title: `Doanh thu Hệ thống (${periodLabel})`,
              value: formatCurrencyVND(netRevenue),
              icon: <ShieldCheck size={22} />,
              trend: `${totalOrdersCount} đơn hàng trong kỳ`,
              trendUp: netRevenue > 0,
              subtitle: `Trung bình ${formatCurrencyVND(avgOrderValue)}/đơn`,
              color: "from-sky-600 to-blue-700"
            },
            {
              title: "Danh mục Dược phẩm & NCC",
              value: `${totalMedicinesCount.toLocaleString("vi-VN")} Thuốc`,
              icon: <Package size={22} />,
              trend: `${suppliersCount} Nhà cung cấp liên kết`,
              trendUp: totalMedicinesCount > 0,
              subtitle: `${lowStockCount} SKU dưới định mức an toàn`,
              color: "from-purple-600 to-pink-600"
            },
            {
              title: "Nhật ký Kiểm toán (Audit)",
              value: `${auditTotal.toLocaleString("vi-VN")} Bản ghi`,
              icon: <History size={22} />,
              trend: `${pendingPOs.length} PO đang chờ duyệt`,
              trendUp: true,
              subtitle: "Lưu trữ & truy vết hệ thống",
              color: "from-rose-600 to-orange-600"
            },
          ],
          actions: [
            {
              id: "role-management",
              name: "Quản lý Nhân sự & Phân quyền",
              desc: "Cấu hình tài khoản, phân quyền Role chuyên sâu và quản lý thông tin nhân viên",
              icon: <Users size={24} />,
              color: "bg-gradient-to-br from-slate-600 to-slate-800 text-white",
              badge: "Nhân sự",
              badgeColor: "bg-slate-100 text-slate-700 border-slate-300",
              link: "/admin/employees"
            },
            {
              id: "audit-logs",
              name: "Nhật ký Hệ thống & Audit",
              desc: "Truy vết toàn diện lịch sử thay đổi giá, thao tác người dùng và cảnh báo an ninh",
              icon: <History size={24} />,
              color: "bg-gradient-to-br from-rose-500 to-pink-600 text-white",
              badge: "Bảo mật",
              badgeColor: "bg-rose-100 text-rose-700 border-rose-200",
              link: "/admin/audit-logs"
            },
          ]
        };
    }
  };

  const data = getDashboardData();

  // Danh sách thuốc sắp hết hàng lấy trực tiếp từ API (không dùng mock fallback)
  const displayLowStock = lowStockList.slice(0, 6).map((item, index) => ({
    id: item.id || item._id || String(index),
    item: item.name || "Thuốc",
    branch: item.branchName || "Kho trung tâm",
    current: item.stock ?? item.stockQuantity ?? 0,
    min: item.minStock ?? item.minStockThreshold ?? 50,
    unit: item.unit || "Hộp",
    status: (item.stock ?? item.stockQuantity ?? 0) === 0 ? "Hết hàng" : "Sắp hết",
    badgeClass: (item.stock ?? item.stockQuantity ?? 0) === 0 ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-amber-50 text-amber-700 border-amber-200"
  }));

  // Danh sách lô thuốc cận hạn / hết hạn lấy trực tiếp từ API (không dùng mock fallback)
  const displayExpiring = expiringList.slice(0, 6).map((item, index) => ({
    id: item.id || item._id || String(index),
    item: item.medicineName || item.name || "Thuốc",
    branch: item.batchNo ? `Lô: ${item.batchNo} (${item.unit || 'ĐV'})` : "Lô thuốc",
    expiryDate: item.expDate || item.expiryDate ? new Date(item.expDate || item.expiryDate).toLocaleDateString('vi-VN') : "Chưa rõ",
    time: item.status === 'EXPIRED' ? 'Đã hết hạn' : 'Hệ thống AI',
    badgeText: item.status === 'EXPIRED' ? 'Hết hạn' : 'Gần hết hạn',
    badgeClass: item.status === 'EXPIRED' ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-amber-50 text-amber-700 border-amber-200"
  }));

  // Tổng hợp doanh số và đơn hàng thực tế theo từng chi nhánh từ danh sách chi nhánh + đơn hàng trong kỳ
  const branchSalesByCode = ordersList.reduce((acc: Record<string, { sales: number; orders: number }>, order: any) => {
    const key = order.branchId || order.branchCode || "UNKNOWN";
    if (!acc[key]) acc[key] = { sales: 0, orders: 0 };
    acc[key].sales += Number(order.net ?? order.totalAmount ?? 0);
    acc[key].orders += 1;
    return acc;
  }, {});

  const branchesSummary = branchesList.slice(0, 4).map((b: any) => {
    const codeKey = b.branchCode || b._id || b.id;
    const matched = branchSalesByCode[codeKey] || branchSalesByCode[b._id] || { sales: 0, orders: 0 };
    return {
      id: b._id || b.id || codeKey,
      name: b.name || `Chi nhánh ${codeKey}`,
      sales: formatCompactRevenue(matched.sales),
      orders: matched.orders,
      status: b.isActive !== false ? "Hoạt động" : "Tạm ngưng",
      isActive: b.isActive !== false,
    };
  });

  return (
    <div className="space-y-8 pb-12 p-6 lg:p-8 bg-[#faf8ff] min-h-screen">
      {/* ─── 1. TOP HERO HEADER & SYSTEM STATUS ─── */}
      <div className="bg-gradient-to-r from-white via-white to-blue-50/50 p-6 md:p-8 rounded-3xl border border-slate-200/80 shadow-sm relative overflow-hidden">
        <div className="absolute right-0 top-0 w-96 h-full bg-gradient-to-l from-blue-500/5 to-transparent pointer-events-none" />

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 relative z-10">
          <div className="space-y-2">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-[#0057cd]/10 text-[#0057cd] border border-emerald-600/20 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#0057cd] animate-ping inline-block" />
                {data.badge}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200 flex items-center gap-1">
                <CheckCircle2 size={13} className="text-sky-600" />
                {isConnected ? "Real-time Live Sync" : "Đã đồng bộ máy chủ"}
              </span>
              <span className="text-xs text-slate-400 font-medium hidden sm:inline">
                Cập nhật lần cuối: {new Date().toLocaleTimeString('vi-VN')}
              </span>
              {loading && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0057cd]">
                  <Loader2 size={13} className="animate-spin" />
                  Đang đồng bộ...
                </span>
              )}
            </div>

            <h1 className="text-2xl lg:text-3xl font-extrabold text-slate-900 tracking-tight">
              {data.title}
            </h1>
            <p className="text-slate-500 text-sm max-w-3xl leading-relaxed">
              {data.subtitle}
            </p>
          </div>

          {/* Time & Quick Actions Buttons */}
          <div className="flex items-center gap-3 self-start lg:self-center flex-wrap">
            <div className="bg-slate-100/80 p-1.5 rounded-2xl flex items-center gap-1 border border-slate-200/60">
              <button
                onClick={() => setSelectedPeriod("day")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${selectedPeriod === "day" ? "bg-white text-[#0057cd] shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
              >
                Hôm nay
              </button>
              <button
                onClick={() => setSelectedPeriod("week")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${selectedPeriod === "week" ? "bg-white text-[#0057cd] shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
              >
                7 ngày
              </button>
              <button
                onClick={() => setSelectedPeriod("month")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${selectedPeriod === "month" ? "bg-white text-[#0057cd] shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
              >
                Tháng này
              </button>
            </div>

            <Link
              to="/admin/reports"
              className="px-4 py-2.5 bg-[#0057cd] hover:bg-[#0046a8] text-white text-xs font-bold rounded-2xl transition-all shadow-md shadow-blue-500/20 flex items-center gap-2"
            >
              <TrendingUp size={15} />
              Xem báo cáo chuyên sâu
            </Link>
          </div>
        </div>
      </div>

      {/* ─── 2. EXECUTIVE KPI CARDS (HIGH IMPACT) ─── */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">
            <Activity size={14} className="text-[#0057cd]" />
            Chỉ số Điều hành & Hiệu suất Vận hành
          </h2>
          <span className="text-xs font-semibold text-slate-500">Kỳ báo cáo: Tháng {new Date().getMonth() + 1}/{new Date().getFullYear()}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {data.stats.map((stat: any, i: number) => (
            <div
              key={i}
              className="bg-white p-6 rounded-3xl border border-slate-200/90 shadow-sm hover:shadow-md hover:border-slate-300 transition-all flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-bold text-slate-500 tracking-wide">{stat.title}</h3>
                  <div className="p-2.5 rounded-2xl bg-slate-50 text-[#0057cd] border border-slate-100 group-hover:scale-110 transition-transform">
                    {stat.icon}
                  </div>
                </div>

                <div className="text-2xl lg:text-3xl font-black text-slate-900 mb-2 tracking-tight">
                  {stat.value}
                </div>
              </div>

              <div className="space-y-2.5 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between text-xs">
                  <span className={`flex items-center gap-1 font-bold ${stat.trendUp ? "text-sky-600" : "text-rose-600"}`}>
                    {stat.trendUp ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                    {stat.trend}
                  </span>
                  {stat.progress && (
                    <span className="font-bold text-slate-400">{stat.progress}%</span>
                  )}
                </div>

                {stat.progress ? (
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full bg-gradient-to-r ${stat.color || 'from-[#0057cd] to-blue-400'}`}
                      style={{ width: `${Math.min(stat.progress, 100)}%` }}
                    />
                  </div>
                ) : null}

                {stat.subtitle && (
                  <p className="text-[11px] text-slate-400 font-medium truncate">{stat.subtitle}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ─── 3. FEATURE QUICK NAVIGATION HUB (RICH ACTION TILES) ─── */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Boxes size={14} className="text-[#0057cd]" />
              Trung tâm Chức năng Điều hành (Role-based Hub)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">Truy cập nhanh các phân hệ nghiệp vụ quan trọng</p>
          </div>
          <span className="text-xs font-bold text-[#0057cd] bg-blue-50 px-3 py-1 rounded-full border border-blue-100">
            {data.actions.length} Phân hệ khả dụng
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-5">
          {data.actions.map((action: any, i: number) => (
            <Link
              key={i}
              to={action.link || "#"}
              className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-sm hover:shadow-xl hover:-translate-y-1 transition-all flex flex-col justify-between group relative overflow-hidden"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between">
                  <div className={`p-3.5 rounded-2xl shadow-sm ${action.color} group-hover:scale-105 transition-transform`}>
                    {action.icon}
                  </div>
                  {action.badge && (
                    <span className={`text-[10px] font-extrabold px-2.5 py-1 rounded-full border ${action.badgeColor || 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                      {action.badge}
                    </span>
                  )}
                </div>

                <div>
                  <h3 className="text-sm font-bold text-slate-900 group-hover:text-[#0057cd] transition-colors leading-snug">
                    {action.name}
                  </h3>
                  <p className="text-xs text-slate-500 font-medium mt-1.5 leading-relaxed line-clamp-2">
                    {action.desc || "Xem chi tiết và thao tác phân hệ nghiệp vụ."}
                  </p>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-slate-400 group-hover:text-[#0057cd] transition-colors">
                <span>Khám phá ngay</span>
                <ChevronRight size={16} className="group-hover:translate-x-1 transition-transform" />
              </div>
            </Link>
          ))}
        </div>
      </div>

      {/* ─── 4. REAL-TIME HEALTH & ALERT HUB (2-COLUMN CARDS) ─── */}
      {(role !== "pharmacist") && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Column 1: Cảnh Báo Tồn Kho */}
          <div className="bg-white rounded-3xl border border-slate-200/90 shadow-sm overflow-hidden flex flex-col h-[460px]">
            <div className="px-6 py-5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-amber-100 text-amber-700 rounded-xl">
                  <RotateCcw size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">Cảnh Báo Tồn Kho & Cần Bổ Sung</h3>
                  <p className="text-[11px] text-slate-500">Thuốc dưới ngưỡng tồn kho an toàn</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 bg-amber-100 text-amber-800 text-xs font-bold rounded-lg border border-amber-200">
                  {lowStockList.length} mục
                </span>
                <Link to="/warehouse/ai-forecast" className="text-xs font-bold text-[#0057cd] hover:underline flex items-center gap-1">
                  Đặt hàng <ExternalLink size={12} />
                </Link>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 divide-y divide-slate-100 p-2">
              {displayLowStock.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400">
                  <CheckCircle2 size={32} className="text-emerald-500 mb-2" />
                  <p className="text-sm font-semibold text-slate-600">Tồn kho an toàn</p>
                  <p className="text-xs mt-1">Hiện chưa có mặt hàng nào dưới ngưỡng tối thiểu.</p>
                </div>
              ) : (
                displayLowStock.map(alert => (
                  <div key={alert.id} className="p-4 hover:bg-slate-50/80 rounded-2xl transition-colors flex items-start gap-4">
                    <div className="p-2.5 bg-amber-50 text-amber-600 rounded-2xl shrink-0 mt-0.5 border border-amber-100">
                      <AlertTriangle size={18} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex justify-between items-start gap-2">
                        <h4 className="font-bold text-slate-800 text-sm truncate">{alert.item}</h4>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${alert.badgeClass}`}>
                          {alert.status}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 font-medium mt-0.5 flex items-center gap-1">
                        <Building2 size={11} className="text-slate-400" />
                        {alert.branch}
                      </div>
                      <div className="mt-2.5 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 text-slate-600">
                          <span className="bg-slate-100 font-semibold px-2 py-0.5 rounded-md text-[11px]">
                            Tồn hiện tại: <b className="text-amber-600">{alert.current}</b> / Min: <b>{alert.min}</b> {alert.unit || 'đv'}
                          </span>
                        </div>
                        <Link
                          to="/warehouse/ai-forecast"
                          className="text-[11px] font-bold text-[#0057cd] hover:text-[#0041a8] flex items-center gap-1"
                        >
                          <PlusCircle size={12} /> Tạo PO nháp
                        </Link>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Column 2: AI Cảnh Báo Hết Hạn */}
          <div className="bg-white rounded-3xl border border-slate-200/90 shadow-sm overflow-hidden flex flex-col h-[460px]">
            <div className="px-6 py-5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-rose-100 text-rose-700 rounded-xl">
                  <Clock size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">AI Cảnh Báo Lô Thuốc Cận Hạn</h3>
                  <p className="text-[11px] text-slate-500">Giám sát HSD và đề xuất phương án xử lý</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 bg-rose-100 text-rose-800 text-xs font-bold rounded-lg border border-rose-200">
                  {expiringList.length} lô
                </span>
                <Link to="/warehouse/lot-tracking" className="text-xs font-bold text-[#0057cd] hover:underline flex items-center gap-1">
                  Tra cứu <ExternalLink size={12} />
                </Link>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 divide-y divide-slate-100 p-2">
              {displayExpiring.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400">
                  <CheckCircle2 size={32} className="text-emerald-500 mb-2" />
                  <p className="text-sm font-semibold text-slate-600">Hạn dùng ổn định</p>
                  <p className="text-xs mt-1">Hiện chưa có lô thuốc nào sắp hết hạn hoặc quá hạn.</p>
                </div>
              ) : (
                displayExpiring.map(alert => (
                  <div key={alert.id} className="p-4 hover:bg-slate-50/80 rounded-2xl transition-colors flex items-start gap-4">
                    <div className="p-2.5 bg-rose-50 text-rose-600 rounded-2xl shrink-0 mt-0.5 border border-rose-100">
                      <Clock size={18} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex justify-between items-start gap-2">
                        <h4 className="font-bold text-slate-800 text-sm truncate">{alert.item}</h4>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${alert.badgeClass}`}>
                          {alert.badgeText}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 font-medium mt-0.5 flex items-center gap-1">
                        <Building2 size={11} className="text-slate-400" />
                        {alert.branch}
                      </div>
                      <div className="mt-2.5 flex items-center justify-between text-xs">
                        <span className="text-slate-600 text-[11px] bg-slate-100 px-2 py-0.5 rounded-md font-semibold">
                          Hạn dùng: <b className="text-rose-600">{alert.expiryDate}</b>
                        </span>
                        <span className="text-slate-400 italic text-[11px] flex items-center gap-1">
                          <Sparkles size={11} className="text-purple-500" /> {alert.time}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── 5. CHAIN HEALTH & BRANCH PULSE (BOTTOM WIDGET) ─── */}
      {(role === "admin" || role === "director" || role === "head_branch") && (
        <div className="bg-white p-6 lg:p-8 rounded-3xl border border-slate-200/90 shadow-sm space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                <Building2 size={18} className="text-[#0057cd]" />
                Tình hình Hoạt động Các Chi nhánh Trọng điểm
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">Giám sát doanh số trong ngày và độ ổn định hệ thống POS từng điểm bán</p>
            </div>
            <Link
              to={role === "director" || role === "head_branch" ? "/director/reports" : "/admin/branches"}
              className="text-xs font-bold text-[#0057cd] hover:underline flex items-center gap-1 self-start sm:self-auto"
            >
              {role === "director" || role === "head_branch" ? "Xem báo cáo doanh số toàn chuỗi" : `Quản lý toàn bộ ${branchesList.length} chi nhánh`} <ChevronRight size={14} />
            </Link>
          </div>

          {branchesSummary.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-2xl">
              Chưa có dữ liệu chi nhánh từ hệ thống.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {branchesSummary.map((b, idx) => (
                <div key={b.id || idx} className="p-4 rounded-2xl border border-slate-100 bg-slate-50/60 hover:bg-white hover:border-slate-300 hover:shadow-md transition-all">
                  <div className="flex items-start justify-between mb-3">
                    <div className="w-8 h-8 rounded-xl bg-blue-50 text-[#0057cd] flex items-center justify-center font-black text-xs">
                      0{idx + 1}
                    </div>
                    <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${b.isActive ? "text-sky-700 bg-sky-50 border-sky-200" : "text-slate-500 bg-slate-100 border-slate-200"}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${b.isActive ? "bg-sky-500" : "bg-slate-400"}`} />
                      {b.status}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-800 text-xs line-clamp-1 mb-2">{b.name}</h4>
                  <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-200/60">
                    <span className="text-slate-500 font-medium">Doanh số: <b className="text-slate-900">{b.sales}</b></span>
                    <span className="text-slate-500 font-medium">Đơn: <b className="text-[#0057cd]">{b.orders}</b></span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StatCard({
  title,
  value,
  icon,
  trend,
  trendUp
}: {
  key?: any;
  title: string;
  value: string;
  icon: ReactNode;
  trend: string;
  trendUp: boolean;
}) {
  return (
    <div className="bg-white p-6 rounded-3xl border border-slate-200/90 shadow-sm flex flex-col hover:border-slate-300 transition-all">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-[11px] font-bold text-slate-500 uppercase tracking-widest">{title}</h3>
        <div className={`p-2.5 rounded-2xl bg-slate-50 text-slate-600`}>{icon}</div>
      </div>
      <div className="text-3xl font-black text-slate-900 mb-2 tracking-tight">{value}</div>
      <div className={`text-xs flex items-center gap-1.5 font-bold ${trendUp ? "text-sky-700 bg-sky-50 border border-sky-100 self-start px-2.5 py-1 rounded-lg" : "text-rose-700 bg-rose-50 border border-rose-100 self-start px-2.5 py-1 rounded-lg"}`}>
        {trendUp ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
        {trend}
      </div>
    </div>
  );
}
