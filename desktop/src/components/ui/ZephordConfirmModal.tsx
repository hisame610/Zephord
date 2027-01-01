import { AlertTriangle, X } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";

interface ZephordConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "default" | "danger";
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ZephordConfirmModal({
  open,
  title,
  description,
  confirmLabel = "Xác nhận",
  cancelLabel = "Hủy",
  variant = "default",
  loading = false,
  onConfirm,
  onCancel,
}: ZephordConfirmModalProps) {
  useEffect(() => {
    if (!open) return;

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!loading) onCancel();
      }
    };

    window.addEventListener("keydown", handleKeyDownCapture, true);
    return () => window.removeEventListener("keydown", handleKeyDownCapture, true);
  }, [loading, onCancel, open]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (!loading) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-purple-500/30 bg-[#160f26] shadow-[0_24px_60px_rgba(0,0,0,0.8)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 px-5 py-4">
          <div className="flex items-center gap-2.5">
            {variant === "danger" && (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
                <AlertTriangle className="h-4 w-4" />
              </span>
            )}
            <h3 className="text-base font-bold text-white">{title}</h3>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            aria-label="Đóng"
            className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 py-4 text-sm leading-relaxed text-[#c4b5fd]">
          {description}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-purple-500/15 bg-[#120d1d] px-5 py-3.5">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="rounded-xl border border-purple-500/20 bg-[#1c152b] px-4 py-2 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#251c38] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className={`rounded-xl px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60 ${
              variant === "danger"
                ? "bg-rose-600 hover:bg-rose-500"
                : "btn-accent-gradient"
            }`}
          >
            {loading ? "Đang xử lý..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
