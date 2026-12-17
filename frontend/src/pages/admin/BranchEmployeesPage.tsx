import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Search,
  Shield,
  Users,
  XCircle,
} from "lucide-react";
import { branchService } from "../../services/admin/branch.service";
import { Employee, employeeService } from "../../services/admin/employee.service";

const ROLE_LABELS: Record<string, { label: string; color: string }> = {
  branch: { label: "Quản lý chi nhánh", color: "bg-indigo-100 text-indigo-700 border-indigo-200" },
  pharmacist: { label: "Dược sĩ", color: "bg-sky-100 text-sky-700 border-sky-200" },
  warehouse: { label: "Nhân viên kho", color: "bg-amber-100 text-amber-700 border-amber-200" },
  director: { label: "Ban Giám đốc", color: "bg-purple-100 text-purple-700 border-purple-200" },
  admin: { label: "Quản trị viên", color: "bg-slate-200 text-slate-800 border-slate-300" },
};

/**
 * Trang xem danh sách và thông tin chi tiết nhân viên thuộc một chi nhánh cụ thể.
 * Hỗ trợ điều hướng qua lại mượt mà từ trang Quản lý Chi nhánh (Admin & Giám đốc).
 */
export function BranchEmployeesPage() {
  const { branchCode = "" } = useParams<{ branchCode: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  const [branchInfo, setBranchInfo] = useState<any>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("ALL");

  // Xác định đường dẫn gốc theo vai trò hiện tại (/director hoặc /admin)
  const basePath = location.pathname.startsWith("/director") ? "/director" : "/admin";

  const handleBackToBranches = () => {
    navigate(`${basePath}/branches`);
  };

  useEffect(() => {
    let isMounted = true;

    const loadBranchAndEmployees = async () => {
      if (!branchCode) {
        setError("Thiếu mã chi nhánh cần tra cứu.");
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);

        // Gọi song song thông tin chi nhánh và danh sách nhân viên theo branchId
        const [branchRes, empRes] = await Promise.all([
          branchService.getBranchById(branchCode).catch(() => null),
          employeeService.getEmployees({ branchId: branchCode }),
        ]);

        if (!isMounted) return;

        const empList = Array.isArray(empRes) ? empRes : empRes?.data || [];
        setBranchInfo(branchRes?.data || branchRes || null);
        setEmployees(empList);
      } catch (err: any) {
        if (!isMounted) return;
        setError(
          err?.response?.data?.message ||
            err?.message ||
            "Không thể tải danh sách nhân viên của chi nhánh."
        );
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadBranchAndEmployees();
    return () => {
      isMounted = false;
    };
  }, [branchCode]);

  const filteredEmployees = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return employees.filter((emp) => {
      const matchRole =
        roleFilter === "ALL" || (emp.role || "").toLowerCase() === roleFilter;
      if (!matchRole) return false;
      if (!q) return true;
      return (
        (emp.fullName || "").toLowerCase().includes(q) ||
        (emp.email || "").toLowerCase().includes(q) ||
        (emp.phone || emp.phoneNumber || "").toLowerCase().includes(q)
      );
    });
  }, [employees, searchTerm, roleFilter]);

  const stats = useMemo(() => {
    const activeCount = employees.filter((e) => e.isActive !== false && e.isApproved !== "rejected").length;
    const pendingCount = employees.filter((e) => e.isApproved === "pending").length;
    const pharmacistCount = employees.filter((e) => (e.role || "").toLowerCase() === "pharmacist").length;
    return { total: employees.length, activeCount, pendingCount, pharmacistCount };
  }, [employees]);

  return (
    <div className="space-y-6">
      {/* Thanh điều hướng trên cùng kèm nút Back rõ ràng */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-start sm:items-center gap-4">
          <button
            type="button"
            onClick={handleBackToBranches}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-sm transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft size={16} />
            <span>Quay lại Chi nhánh</span>
          </button>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Building2 size={18} className="text-[#0057cd]" />
              <h1 className="text-xl font-black text-slate-900">
                {branchInfo?.name || `Chi nhánh ${branchCode}`}
              </h1>
              <span className="px-2.5 py-0.5 rounded-lg bg-blue-50 text-[#0057cd] border border-blue-200 font-mono text-xs font-bold">
                {branchCode}
              </span>
            </div>
            {branchInfo?.address && (
              <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
                <MapPin size={13} className="shrink-0 text-slate-400" />
                <span>{branchInfo.address}</span>
                {branchInfo?.manager && (
                  <span className="ml-2 text-slate-600 font-medium">
                    • Quản lý: <strong>{branchInfo.manager}</strong>
                  </span>
                )}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Thẻ thống kê nhanh nhân sự chi nhánh */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 flex items-center gap-1.5">
            <Users size={14} className="text-[#0057cd]" /> Tổng nhân sự
          </div>
          <div className="text-2xl font-black text-slate-900 mt-1">{stats.total}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 flex items-center gap-1.5">
            <CheckCircle2 size={14} className="text-emerald-600" /> Đang làm việc
          </div>
          <div className="text-2xl font-black text-emerald-700 mt-1">{stats.activeCount}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 flex items-center gap-1.5">
            <Shield size={14} className="text-sky-600" /> Dược sĩ chuyên môn
          </div>
          <div className="text-2xl font-black text-sky-700 mt-1">{stats.pharmacistCount}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 flex items-center gap-1.5">
            <Clock size={14} className="text-amber-600" /> Chờ phê duyệt
          </div>
          <div className="text-2xl font-black text-amber-700 mt-1">{stats.pendingCount}</div>
        </div>
      </div>

      {/* Bộ lọc tìm kiếm & Bảng danh sách nhân viên */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between bg-slate-50/60">
          <div className="relative flex-1 max-w-md">
            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm nhân viên theo tên, email hoặc SĐT..."
              className="w-full pl-10 pr-4 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-[#0057cd]"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {[
              { value: "ALL", label: "Tất cả" },
              { value: "branch", label: "Quản lý CN" },
              { value: "pharmacist", label: "Dược sĩ" },
              { value: "warehouse", label: "Kho" },
            ].map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setRoleFilter(item.value)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                  roleFilter === item.value
                    ? "bg-[#0057cd] text-white"
                    : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500 gap-2">
            <Loader2 size={28} className="animate-spin text-[#0057cd]" />
            <span className="text-sm font-medium">Đang tải danh sách nhân sự...</span>
          </div>
        ) : error ? (
          <div className="p-8 text-center text-rose-600 font-medium text-sm">{error}</div>
        ) : filteredEmployees.length === 0 ? (
          <div className="py-16 text-center text-slate-400">
            <Users size={40} className="mx-auto mb-2 opacity-40" />
            <p className="text-sm font-medium">
              {employees.length === 0
                ? "Chi nhánh này chưa có nhân viên nào được phân bổ."
                : "Không tìm thấy nhân viên phù hợp với bộ lọc."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3.5 px-5">Nhân viên</th>
                  <th className="py-3.5 px-4">Vai trò</th>
                  <th className="py-3.5 px-4">Liên hệ</th>
                  <th className="py-3.5 px-4">Trạng thái</th>
                  <th className="py-3.5 px-5 text-right">Ngày tham gia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredEmployees.map((emp) => {
                  const roleKey = (emp.role || "").toLowerCase();
                  const roleMeta = ROLE_LABELS[roleKey] || {
                    label: emp.role || "Nhân viên",
                    color: "bg-slate-100 text-slate-700 border-slate-200",
                  };
                  const phone = emp.phone || emp.phoneNumber;
                  const isBanned = emp.isActive === false;

                  return (
                    <tr key={emp._id || emp.id || emp.email} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-5">
                        <div className="font-bold text-slate-900">{emp.fullName || "Chưa cập nhật"}</div>
                        <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                          <Mail size={12} /> {emp.email}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`inline-flex px-2.5 py-1 rounded-lg text-xs font-bold border ${roleMeta.color}`}>
                          {roleMeta.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        {phone ? (
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <Phone size={13} className="text-slate-400" /> {phone}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs italic">Chưa có SĐT</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {isBanned ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold">
                            <XCircle size={12} /> Đã khóa
                          </span>
                        ) : emp.isApproved === "pending" ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-xs font-bold">
                            <Clock size={12} /> Chờ duyệt
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
                            <CheckCircle2 size={12} /> Hoạt động
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right text-xs text-slate-500 font-mono">
                        {emp.createdAt
                          ? new Date(emp.createdAt).toLocaleDateString("vi-VN")
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
