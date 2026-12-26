import React, { useState, useEffect } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CornerDownLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "../i18n/format";

export interface PaginationProps {
  currentPage: number;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  totalPages: number;
  totalItems: number;
  unitName?: string;
  /** Bật dịch đa ngôn ngữ (chỉ bật ở trang khách hàng; nội bộ giữ mặc định false -> luôn tiếng Việt) */
  enableI18n?: boolean;
}

export function Pagination({
  currentPage,
  setCurrentPage,
  totalPages,
  totalItems,
  unitName,
  enableI18n = false,
}: PaginationProps) {
  const { t, i18n } = useTranslation("shop", { lng: enableI18n ? undefined : "vi" });
  const activeLng = enableI18n ? (i18n.resolvedLanguage || i18n.language || "vi") : "vi";
  const resolvedUnit = unitName ?? t("pagination.defaultUnit");
  const [inputPage, setInputPage] = useState<string>(currentPage.toString());

  // Sync input value when currentPage changes from outside
  useEffect(() => {
    setInputPage(currentPage.toString());
  }, [currentPage]);

  if (totalPages <= 1) return null;

  const handleJump = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const pageNum = parseInt(inputPage, 10);
    if (!isNaN(pageNum) && pageNum >= 1 && pageNum <= totalPages) {
      setCurrentPage(pageNum);
    } else {
      // Reset to current page if input is invalid
      setInputPage(currentPage.toString());
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      handleJump();
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 mt-4 bg-white/70 backdrop-blur-sm rounded-2xl border border-slate-200/60 px-5 py-3 shadow-sm text-slate-600">
      {/* Thông tin số trang */}
      <div className="text-xs font-semibold text-slate-500">
        {t("pagination.showingPage")}{" "}
        <span className="font-bold text-sky-600">{currentPage}</span>
        {" "}
        /{" "}
        <span className="font-bold text-sky-600">{totalPages}</span>
        <span className="ml-1 text-slate-400 font-normal">
          ({formatNumber(totalItems, activeLng)} {resolvedUnit})
        </span>
      </div>

      {/* Nút điều hướng phân trang */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Về trang đầu */}
        <button
          onClick={() => setCurrentPage(1)}
          disabled={currentPage === 1}
          aria-label={t("pagination.firstPageAria")}
          className="p-2 bg-white/80 border border-slate-200/80 rounded-xl text-slate-600 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm transition-all cursor-pointer"
        >
          <ChevronsLeft size={16} />
        </button>

        {/* Lùi một trang */}
        <button
          onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
          disabled={currentPage === 1}
          aria-label={t("pagination.prevPageAria")}
          className="px-3.5 py-2 bg-white/80 border border-slate-200/80 rounded-xl text-xs font-bold text-slate-700 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm transition-all flex items-center gap-1 cursor-pointer"
        >
          <ChevronLeft size={16} />
          <span>{t("pagination.prev")}</span>
        </button>

        {/* Nhập số trang nhảy trực tiếp */}
        <form
          onSubmit={handleJump}
          className="flex items-center gap-1.5 bg-white/80 border border-slate-200/80 px-3 py-1.5 rounded-xl shadow-sm"
        >
          <span className="text-xs font-medium text-slate-500">{t("pagination.pageLabel")}</span>
          <input
            type="number"
            min={1}
            max={totalPages}
            value={inputPage}
            onChange={(e) => setInputPage(e.target.value)}
            onKeyDown={handleKeyDown}
            className="w-14 px-1.5 py-0.5 text-center text-xs font-black text-sky-700 bg-slate-50 border border-slate-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-400 focus:bg-white transition-all"
          />
          <span className="text-xs font-semibold text-slate-400">/ {totalPages}</span>
          <button
            type="submit"
            aria-label={t("pagination.jumpAria")}
            className="ml-1 px-2 py-1 bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-600 hover:to-blue-700 text-white text-[11px] font-bold rounded-lg transition-all flex items-center gap-1 shadow-sm cursor-pointer"
          >
            <span>{t("pagination.go")}</span>
            <CornerDownLeft size={12} />
          </button>
        </form>

        {/* Sang trang sau */}
        <button
          onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
          disabled={currentPage === totalPages}
          aria-label={t("pagination.nextPageAria")}
          className="px-3.5 py-2 bg-white/80 border border-slate-200/80 rounded-xl text-xs font-bold text-slate-700 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm transition-all flex items-center gap-1 cursor-pointer"
        >
          <span>{t("pagination.next")}</span>
          <ChevronRight size={16} />
        </button>

        {/* Đến trang cuối */}
        <button
          onClick={() => setCurrentPage(totalPages)}
          disabled={currentPage === totalPages}
          aria-label={t("pagination.lastPageAria")}
          className="p-2 bg-white/80 border border-slate-200/80 rounded-xl text-slate-600 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm transition-all cursor-pointer"
        >
          <ChevronsRight size={16} />
        </button>
      </div>
    </div>
  );
}
