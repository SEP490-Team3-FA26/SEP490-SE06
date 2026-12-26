import React from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

interface QuickRepliesProps {
  options?: string[];
  onSelect: (option: string) => void;
  disabled?: boolean;
}

export const QuickReplies: React.FC<QuickRepliesProps> = ({
  options,
  onSelect,
  disabled = false,
}) => {
  const { t } = useTranslation("ai");
  const defaultList = [
    t("quickReplies.option1"),
    t("quickReplies.option2"),
    t("quickReplies.option3"),
    t("quickReplies.option4"),
  ];
  const safeOptions = options || defaultList;

  return (
    <div className="w-full">
      <div className="flex items-center gap-1.5 mb-2 px-1 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
        <Sparkles size={11} className="text-amber-500" />
        <span>{t("quickReplies.heading")}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(safeOptions || []).map((opt, idx) => (
          <button
            key={idx}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(opt)}
            className="text-xs font-normal px-3 py-1 rounded-full bg-white hover:bg-slate-50 text-slate-600 hover:text-blue-700 border border-slate-200/80 hover:border-blue-200 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 shadow-2xs"
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  );
};
