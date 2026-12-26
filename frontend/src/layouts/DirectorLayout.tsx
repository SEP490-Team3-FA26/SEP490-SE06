import { BaseDashboardLayout } from "./BaseDashboardLayout";
import { LayoutDashboard, Banknote, BarChart3, Sparkles, PackageSearch, ShieldCheck, Tag, CreditCard, Link2, HeartHandshake, Pill, Activity, FileText, Mail, Building2, Users, Award, Clock, CalendarDays, UserCheck, ClipboardCheck, Package, ClipboardList, ArrowRightLeft, PackageCheck } from "lucide-react";

export function DirectorLayout() {
  const directorNavItems = [
    // Nhóm điều hành toàn chuỗi (Ban Giám Đốc)
    { name: "Tổng quan Điều hành", href: "/director", icon: <LayoutDashboard size={20} /> },
    { name: "Quản lý Chi nhánh", href: "/director/branches", icon: <Building2 size={20} /> },
    { name: "Danh mục Dược phẩm", href: "/director/master-data/products", icon: <Pill size={20} /> },
    { name: "Tra cứu Dược Quốc gia", href: "/director/inspector", icon: <Activity size={20} /> },
    { name: "CSKH & Đánh giá Chi nhánh", href: "/director/feedbacks", icon: <HeartHandshake size={20} /> },
    { name: "Chiến dịch Email Khách hàng", href: "/director/marketing/email-campaigns", icon: <Mail size={20} /> },
    { name: "Phê duyệt đơn nhập hàng", href: "/director/approvals", icon: <ShieldCheck size={20} /> },
    { name: "Duyệt Xuất Kho Tổng", href: "/director/dispatch-approvals", icon: <ShieldCheck size={20} /> },
    { name: "Báo cáo Tài chính", href: "/director/finance", icon: <Banknote size={20} /> },
    { name: "Báo cáo Thống kê & Mùa vụ", href: "/director/reports", icon: <BarChart3 size={20} /> },
    { name: "Mời báo giá Nhà cung cấp", href: "/director/rfq", icon: <FileText size={20} /> },
    { name: "Công nợ Nhà cung cấp", href: "/director/supplier-credit", icon: <CreditCard size={20} /> },
    { name: "Điều phối chuỗi cung ứng", href: "/director/supply-chain", icon: <Link2 size={20} /> },
    { name: "Dự báo nhu cầu nhập hàng", href: "/director/ai-forecast", icon: <Sparkles size={20} /> },
    { name: "Trợ lý phân tích kinh doanh", href: "/director/ai-insights", icon: <Sparkles size={20} /> },
    { name: "Bảng giá chuỗi", href: "/director/price-management", icon: <Tag size={20} /> },
    { name: "Giám sát Kho & Lô thuốc", href: "/director/lot-tracking", icon: <PackageSearch size={20} /> },
    { name: "Giám sát IoT Toàn chuỗi", href: "/director/telemetry", icon: <Activity size={20} /> },

    // Nhóm nghiệp vụ Quản lý Chi nhánh (Giám đốc kế thừa toàn bộ quyền xem & vận hành)
    { name: "Nhân sự Chi nhánh", href: "/director/employees", icon: <Users size={20} /> },
    { name: "Thẩm định Bằng cấp", href: "/director/certificates", icon: <Award size={20} /> },
    { name: "Quản lý Ca Làm Việc", href: "/director/shifts", icon: <Clock size={20} /> },
    { name: "Phân Công Lịch", href: "/director/schedule", icon: <CalendarDays size={20} /> },
    { name: "Duyệt Yêu Cầu Đổi Ca", href: "/director/shift-swaps", icon: <UserCheck size={20} /> },
    { name: "Duyệt Đơn Xin Nghỉ", href: "/director/leave-approvals", icon: <UserCheck size={20} /> },
    { name: "Lịch sử Điểm danh", href: "/director/attendance-history", icon: <ClipboardCheck size={20} /> },
    { name: "Kho hàng Chi nhánh", href: "/director/branch-inventory", icon: <Package size={20} /> },
    { name: "Biên bản kiểm kê", href: "/director/inventory/checks", icon: <ClipboardList size={20} /> },
    { name: "Chuyển kho liên chi nhánh", href: "/director/transfers", icon: <ArrowRightLeft size={20} /> },
    { name: "Nhận hàng về kho chi nhánh", href: "/director/receive-transfers", icon: <PackageCheck size={20} /> },
    { name: "Yêu cầu nhập thuốc", href: "/director/requisitions", icon: <ClipboardList size={20} /> },
    { name: "Bảng lương & Hoa hồng", href: "/director/payroll", icon: <Banknote size={20} /> },
    { name: "Hiệu suất bán hàng", href: "/director/kpi", icon: <Award size={20} /> },
  ];

  return <BaseDashboardLayout navItems={directorNavItems} userRole="director" />;
}
