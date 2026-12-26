import { BaseDashboardLayout } from "./BaseDashboardLayout";
import { LayoutDashboard, Settings, Building2, PackageSearch, ShieldCheck, Tag, Users, Database, HeartHandshake, Mail, Cpu } from "lucide-react";

export function AdminLayout() {
  const adminNavItems = [
    { name: "Tổng quan Hệ thống", href: "/admin", icon: <LayoutDashboard size={20} /> },
    { name: "Quản lý chi nhánh", href: "/admin/branches", icon: <Building2 size={20} /> },
    { name: "Đánh giá & CSKH Chi nhánh", href: "/admin/feedbacks", icon: <HeartHandshake size={20} /> },
    { name: "Quản lý nhân viên & Phân quyền", href: "/admin/employees", icon: <Users size={20} /> },
    { name: "Khuyến mãi & Mã giảm giá", href: "/admin/vouchers", icon: <Tag size={20} /> },
    { name: "Chiến dịch Email Khách hàng", href: "/admin/marketing/email-campaigns", icon: <Mail size={20} /> },
    {
      name: "Quản trị Dược phẩm & NCC",
      icon: <Settings size={20} />,
      subItems: [
        { name: "Danh mục Dược phẩm", href: "/admin/master-data/products" },
        { name: "Hồ sơ Nhà cung cấp", href: "/admin/master-data/suppliers" },
        { name: "Mời báo giá Nhà cung cấp", href: "/admin/rfq" },
      ]
    },
    { name: "Bảng giá chuỗi", href: "/admin/price-management", icon: <Tag size={20} /> },
    {
      name: "Quản trị Kho tổng",
      icon: <PackageSearch size={20} />,
      subItems: [
        { name: "Tổng quan kho", href: "/admin/inventory" },
        { name: "Nhập / Xuất kho", href: "/admin/inventory/import" },
        { name: "Biên bản kiểm kê", href: "/admin/inventory/checks" },
        { name: "Lịch sử hủy thuốc", href: "/admin/inventory/dispose" },
        { name: "Truy xuất Lô thuốc", href: "/admin/inventory/lot-tracking" },
      ]
    },
    { name: "Nhật ký hoạt động", href: "/admin/audit-logs", icon: <ShieldCheck size={20} /> },
    { name: "Cấp phát Thiết bị IoT", href: "/admin/iot-devices", icon: <Cpu size={20} /> },
    { name: "Quản trị Token & Chi phí AI", href: "/admin/ai-tokens", icon: <Cpu size={20} /> },
    { name: "Lưu trữ Y tế 50 năm", href: "/admin/data-retention", icon: <Database size={20} /> },
    { name: "Cấu hình hệ thống", href: "/admin/settings", icon: <Settings size={20} /> },
  ];

  return <BaseDashboardLayout navItems={adminNavItems} userRole="admin" />;
}

