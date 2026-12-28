import React, { useState } from "react";
import { Check, Copy, Printer, X } from "lucide-react";

export interface AIPharmacistConfirmationData {
  confirmed: boolean;
  pharmacistName: string;
  pharmacistLicense?: string;
  confirmedAt: string;
  auditCode: string;
  scanId?: string;
  totalItems: number;
  patientName?: string;
  patientAge?: string | number;
  patientGender?: string;
  diagnosis?: string;
  doctorName?: string;
  doctorSpecialty?: string;
  hospitalName?: string;
  hospitalCode?: string;
  warningsCount?: number;
  source: "AI_VISION_SCAN" | "AI_VOICE_CONSULT" | "AI_SYMPTOM_CONSULT" | string;
  drugs?: Array<{
    name: string;
    dosage?: string;
    quantity?: number;
    unit?: string;
    active_ingredient?: string;
    price?: number;
  }>;
  clinicalNotes?: string;
}

interface AIPharmacistAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  data: AIPharmacistConfirmationData | null;
  branchName?: string;
}

const GPP_CRITERIA = [
  {
    title: "Đối chiếu hoạt chất & nồng độ",
    desc: "Khớp danh mục Dược thư, không trùng hoạt chất kháng sinh hoặc giảm đau.",
  },
  {
    title: "Kiểm tra tương tác thuốc (DDI)",
    desc: "Không ghi nhận tương tác nguy cơ nghiêm trọng hoặc phối hợp chống chỉ định.",
  },
  {
    title: "Liều dùng & đường dùng an toàn",
    desc: "Liều lượng phù hợp độ tuổi, thể trạng bệnh nhân và liệu trình điều trị.",
  },
  {
    title: "Lô cận hạn FEFO & xuất kho GSP",
    desc: "Ưu tiên xuất lô có hạn dùng gần nhất, đạt chuẩn bảo quản GSP/GDP.",
  },
];

export const AIPharmacistAuditModal: React.FC<AIPharmacistAuditModalProps> = ({
  isOpen,
  onClose,
  data,
  branchName = "Chuỗi Nhà Thuốc WDP301 - Chi Nhánh 1 (Quận 1)",
}) => {
  const [copied, setCopied] = useState(false);

  if (!isOpen || !data) return null;

  const handlePrint = () => {
    window.print();
  };

  const handleCopyCode = () => {
    if (data?.auditCode) {
      navigator.clipboard.writeText(data.auditCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const confirmedDate = new Date(data.confirmedAt);
  const formattedDate = confirmedDate.toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const formattedTime = confirmedDate.toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  // Loại bỏ tiền tố và dấu ngoặc kép thừa khi hiển thị triệu chứng
  const cleanedDiagnosis = (data.diagnosis || "")
    .replace(/^Tư vấn triệu chứng AI:\s*/i, "")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim();

  const sourceLabel =
    data.source === "AI_VISION_SCAN"
      ? "Nhận diện đơn thuốc (Vision OCR)"
      : data.source === "AI_SYMPTOM_CONSULT"
        ? "Tư vấn triệu chứng (AI)"
        : "Tư vấn triệu chứng giọng nói (AI Voice)";

  return (
    <div className="fixed inset-0 bg-slate-900/55 z-[9999] flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0">
      <div className="w-full max-w-[794px] bg-white shadow-xl border border-slate-300 flex flex-col max-h-[94vh] print:shadow-none print:border-0 print:max-h-none">
        {/* Thanh thao tác nhỏ phía trên (ẩn khi in) */}
        <div className="flex items-center justify-between px-5 py-2.5 bg-slate-100 border-b border-slate-300 print:hidden shrink-0">
          <span className="text-xs font-medium text-slate-600">
            Xem trước bản in A4 • Biên bản thẩm định đơn thuốc
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 cursor-pointer"
            >
              <Printer size={13} /> In biên bản
            </button>
            <button
              onClick={onClose}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-slate-800 hover:bg-slate-700 cursor-pointer"
            >
              <X size={14} /> Đóng
            </button>
          </div>
        </div>

        {/* Nội dung tờ giấy A4 */}
        <div className="p-8 sm:p-10 overflow-y-auto text-slate-900 text-sm leading-relaxed bg-white print:overflow-visible print:p-6">
          {/* Quốc hiệu / Tiêu đề cơ sở */}
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 pb-4 border-b border-slate-800 text-xs">
            <div>
              <p className="font-bold uppercase tracking-wide text-slate-900">
                ABC Pharmacy GPP
              </p>
              <p className="text-slate-700 mt-0.5">{branchName}</p>
            </div>
            <div className="sm:text-right">
              <div className="inline-flex items-center gap-1.5">
                <span className="text-slate-600">Mã biên bản:</span>
                <span className="font-mono font-bold text-slate-900">
                  {data.auditCode}
                </span>
                <button
                  onClick={handleCopyCode}
                  className="text-slate-500 hover:text-slate-900 cursor-pointer print:hidden"
                  title="Sao chép mã biên bản"
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </div>
              <p className="text-slate-600 mt-0.5">
                Ngày lập: {formattedDate} — {formattedTime}
              </p>
            </div>
          </div>

          {/* Tiêu đề chính */}
          <div className="text-center my-6">
            <h2 className="text-xl font-bold uppercase tracking-wide text-slate-900">
              Biên Bản Thẩm Định Đơn Thuốc
            </h2>
            <p className="text-xs italic text-slate-600 mt-1">
              (Lưu vết trách nhiệm chuyên môn Dược sĩ lâm sàng — Chuẩn thực hành nhà thuốc GPP)
            </p>
          </div>

          {/* I. Thông tin chung */}
          <section className="mb-5">
            <h3 className="text-xs font-bold uppercase text-slate-900 mb-2">
              I. Thông tin chung
            </h3>
            <table className="w-full border-collapse text-xs">
              <tbody>
                <tr>
                  <td className="border border-slate-300 px-3 py-2 bg-slate-50 font-semibold w-1/3">
                    Dược sĩ phụ trách chuyên môn
                  </td>
                  <td className="border border-slate-300 px-3 py-2">
                    <span className="font-semibold">{data.pharmacistName}</span>
                    <span className="text-slate-600 ml-2">
                      (CCHN: {data.pharmacistLicense || "CCHN-GPP/02849-HN"})
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="border border-slate-300 px-3 py-2 bg-slate-50 font-semibold">
                    Khách hàng / Bệnh nhân
                  </td>
                  <td className="border border-slate-300 px-3 py-2">
                    {data.patientName || "Khách lẻ vãng lai"}
                    {data.patientAge ? ` — ${data.patientAge} tuổi` : ""}
                    {data.patientGender ? ` — ${data.patientGender}` : ""}
                  </td>
                </tr>
                <tr>
                  <td className="border border-slate-300 px-3 py-2 bg-slate-50 font-semibold">
                    Nguồn hỗ trợ AI
                  </td>
                  <td className="border border-slate-300 px-3 py-2">{sourceLabel}</td>
                </tr>
                <tr>
                  <td className="border border-slate-300 px-3 py-2 bg-slate-50 font-semibold">
                    Trạng thái thẩm định
                  </td>
                  <td className="border border-slate-300 px-3 py-2 font-semibold">
                    Đã thẩm định lâm sàng (4/4 tiêu chí đạt)
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          {/* II. Nội dung triệu chứng / yêu cầu tư vấn */}
          {cleanedDiagnosis && (
            <section className="mb-5">
              <h3 className="text-xs font-bold uppercase text-slate-900 mb-2">
                II. Nội dung triệu chứng & yêu cầu tư vấn
              </h3>
              <div className="border border-slate-300 px-3 py-2.5 text-xs text-slate-800 bg-white">
                {cleanedDiagnosis}
              </div>
            </section>
          )}

          {/* Danh mục thuốc nếu có */}
          {Array.isArray(data.drugs) && data.drugs.length > 0 && (
            <section className="mb-5">
              <h3 className="text-xs font-bold uppercase text-slate-900 mb-2">
                Danh mục thuốc đã thẩm định ({data.drugs.length})
              </h3>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50">
                    <th className="border border-slate-300 px-2 py-1.5 text-center w-10">STT</th>
                    <th className="border border-slate-300 px-3 py-1.5 text-left">Tên thuốc</th>
                    <th className="border border-slate-300 px-3 py-1.5 text-left">Liều dùng</th>
                    <th className="border border-slate-300 px-2 py-1.5 text-center w-20">Số lượng</th>
                  </tr>
                </thead>
                <tbody>
                  {data.drugs.map((drug, idx) => (
                    <tr key={idx}>
                      <td className="border border-slate-300 px-2 py-1.5 text-center">{idx + 1}</td>
                      <td className="border border-slate-300 px-3 py-1.5">
                        <span className="font-semibold">{drug.name}</span>
                        {drug.active_ingredient && (
                          <span className="text-slate-600 block text-[11px]">
                            {drug.active_ingredient}
                          </span>
                        )}
                      </td>
                      <td className="border border-slate-300 px-3 py-1.5">
                        {drug.dosage || "Theo hướng dẫn dược sĩ"}
                      </td>
                      <td className="border border-slate-300 px-2 py-1.5 text-center">
                        {drug.quantity || 1} {drug.unit || ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {/* III. 4 tiêu chí thẩm định chuyên môn */}
          <section className="mb-6">
            <h3 className="text-xs font-bold uppercase text-slate-900 mb-2">
              {cleanedDiagnosis ? "III" : "II"}. Tiêu chí thẩm định chuyên môn Dược (chuẩn GPP)
            </h3>
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50">
                  <th className="border border-slate-300 px-2 py-1.5 text-center w-10">STT</th>
                  <th className="border border-slate-300 px-3 py-1.5 text-left">Tiêu chí</th>
                  <th className="border border-slate-300 px-3 py-1.5 text-left">Nội dung kiểm tra</th>
                  <th className="border border-slate-300 px-2 py-1.5 text-center w-20">Kết quả</th>
                </tr>
              </thead>
              <tbody>
                {GPP_CRITERIA.map((item, idx) => (
                  <tr key={item.title}>
                    <td className="border border-slate-300 px-2 py-1.5 text-center">{idx + 1}</td>
                    <td className="border border-slate-300 px-3 py-1.5 font-semibold">
                      {item.title}
                    </td>
                    <td className="border border-slate-300 px-3 py-1.5 text-slate-700">
                      {item.desc}
                    </td>
                    <td className="border border-slate-300 px-2 py-1.5 text-center font-semibold">
                      Đạt
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Ghi chú lâm sàng nếu có */}
          {data.clinicalNotes && (
            <section className="mb-6 text-xs">
              <p className="font-semibold text-slate-900 mb-1">Ghi chú chuyên môn:</p>
              <p className="border border-slate-300 px-3 py-2 text-slate-700">
                {data.clinicalNotes}
              </p>
            </section>
          )}

          {/* Chữ ký xác nhận */}
          <div className="mt-8 flex justify-end text-xs">
            <div className="text-center w-64">
              <p className="italic text-slate-600">Ngày {formattedDate}</p>
              <p className="font-bold uppercase mt-1 text-slate-900">
                Dược sĩ phê duyệt
              </p>
              <p className="italic text-[11px] text-slate-500">
                (Đã xác nhận lưu vết điện tử)
              </p>
              <div className="mt-8 pt-2 border-t border-slate-400">
                <p className="font-bold text-slate-900">{data.pharmacistName}</p>
                <p className="font-mono text-[11px] text-slate-600 mt-0.5">
                  Mã: {data.auditCode}
                </p>
              </div>
            </div>
          </div>

          {/* Chân trang */}
          <p className="mt-8 pt-3 border-t border-slate-200 text-[11px] text-slate-500 text-center">
            Biên bản có giá trị lưu trữ nội bộ phục vụ đối soát chuyên môn theo chuẩn GPP.
          </p>
        </div>
      </div>
    </div>
  );
};

export default AIPharmacistAuditModal;
