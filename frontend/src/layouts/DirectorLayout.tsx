import { BaseDashboardLayout } from "./BaseDashboardLayout";
import {
  LayoutDashboard,
  Building2,
  ShieldCheck,
  PackageSearch,
  BarChart3,
  HeartHandshake,
  Users,
} from "lucide-react";

export function DirectorLayout() {
  // Gom nhóm 31 mục điều hướng thành 6 nhóm thu gọn để không bị dài và cắt chữ (...)
  const directorNavItems = [
    { name: "Tổng quan Điều hành", href: "/director", icon: <LayoutDashboard size={20} /> },
    {
      name: "Chi nhánh & Danh mục",
      icon: <Building2 size={20} />,
      subItems: [
        { name: "Quản lý Chi nhánh", href: "/director/branches" },
        { name: "Danh mục Dược phẩm", href: "/director/master-data/products" },
        { name: "Bảng giá chuỗi", href: "/director/price-management" },
        { name: "Tra cứu Dược QG", href: "/director/inspector" },
      ],
    },
    {
      name: "Mua hàng & Phê duyệt",
      icon: <ShieldCheck size={20} />,
      subItems: [
        { name: "Duyệt đơn nhập hàng", href: "/director/approvals" },
        { name: "Duyệt xuất kho tổng", href: "/director/dispatch-approvals" },
        { name: "Mời báo giá NCC", href: "/director/rfq" },
        { name: "Công nợ NCC", href: "/director/supplier-credit" },
        { name: "Điều phối cung ứng", href: "/director/supply-chain" },
      ],
    },
    {
      name: "Kho & Điều chuyển",
      icon: <PackageSearch size={20} />,
      subItems: [
        { name: "Giám sát Kho & Lô", href: "/director/lot-tracking" },
        { name: "Giám sát IoT Toàn chuỗi", href: "/director/telemetry" },
        { name: "Kho hàng Chi nhánh", href: "/director/branch-inventory" },
        { name: "Biên bản kiểm kê", href: "/director/inventory/checks" },
        { name: "Yêu cầu nhập thuốc", href: "/director/requisitions" },
        { name: "Chuyển kho liên CN", href: "/director/transfers" },
        { name: "Nhận hàng về CN", href: "/director/receive-transfers" },
      ],
    },
    {
      name: "Tài chính & Báo cáo AI",
      icon: <BarChart3 size={20} />,
      subItems: [
        { name: "Báo cáo Tài chính", href: "/director/finance" },
        { name: "Thống kê & Mùa vụ", href: "/director/reports" },
        { name: "Dự báo nhập hàng AI", href: "/director/ai-forecast" },
        { name: "Trợ lý phân tích AI", href: "/director/ai-insights" },
        { name: "Hiệu suất bán hàng", href: "/director/kpi" },
      ],
    },
    {
      name: "CSKH & Marketing",
      icon: <HeartHandshake size={20} />,
      subItems: [
        { name: "CSKH & Đánh giá", href: "/director/feedbacks" },
        { name: "Chiến dịch Email", href: "/director/marketing/email-campaigns" },
      ],
    },
    {
      name: "Nhân sự & Lương",
      icon: <Users size={20} />,
      subItems: [
        { name: "Nhân sự Chi nhánh", href: "/director/employees" },
        { name: "Thẩm định Bằng cấp", href: "/director/certificates" },
        { name: "Ca làm việc", href: "/director/shifts" },
        { name: "Phân công lịch", href: "/director/schedule" },
        { name: "Duyệt đổi ca", href: "/director/shift-swaps" },
        { name: "Duyệt đơn xin nghỉ", href: "/director/leave-approvals" },
        { name: "Lịch sử điểm danh", href: "/director/attendance-history" },
        { name: "Bảng lương & Hoa hồng", href: "/director/payroll" },
      ],
    },
  ];

  return <BaseDashboardLayout navItems={directorNavItems} userRole="director" />;
}
