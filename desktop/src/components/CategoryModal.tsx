import { FormEvent, useEffect, useState } from "react";
import { FolderPlus, Loader2, Pencil, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { ChannelCategory } from "../types/api";

interface CategoryModalProps {
  open: boolean;
  serverId: string | null;
  category?: ChannelCategory | null;
  onClose: () => void;
}

export function CategoryModal({
  open,
  serverId,
  category = null,
  onClose,
}: CategoryModalProps) {
  const token = useAuthStore((s) => s.token);
  const createCategory = useChatStore((s) => s.createCategory);
  const updateCategory = useChatStore((s) => s.updateCategory);

  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isRename = Boolean(category);

  useEffect(() => {
    if (!open) return;
    setName(category?.name ?? "");
    setError(null);
    setSaving(false);
  }, [open, category]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, saving, onClose]);

  if (!open || !serverId) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || saving) return;

    const trimmed = name.trim();
    if (!trimmed) {
      setError("Vui lòng nhập tên danh mục.");
      return;
    }
    if (trimmed.length > 64) {
      setError("Tên danh mục không được vượt quá 64 ký tự.");
      return;
    }

    if (category && trimmed === category.name) {
      onClose();
      return;
    }

    setSaving(true);
    setError(null);
    try {
      if (category) {
        await updateCategory(token, serverId, category.id, trimmed);
      } else {
        await createCategory(token, serverId, trimmed);
      }
      onClose();
    } catch (err) {
      setError(
        formatVietnameseError(
          err,
          isRename
            ? "Không thể đổi tên danh mục."
            : "Không thể tạo danh mục mới.",
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {isRename ? (
              <Pencil className="h-5 w-5 text-[#e879f9]" />
            ) : (
              <FolderPlus className="h-5 w-5 text-[#e879f9]" />
            )}
            <h2 className="text-lg font-bold text-white">
              {isRename ? "Đổi tên danh mục" : "Tạo danh mục"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1 text-[#949ba4] transition hover:bg-[#404249] hover:text-white disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wide text-[#b5bac1]">
                Tên danh mục
              </label>
              <span className="font-mono text-[11px] text-[#949ba4]">
                {name.trim().length}/64
              </span>
            </div>
            <input
              type="text"
              autoFocus
              disabled={saving}
              maxLength={64}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Ví dụ: Kênh chung, Giải trí..."
              className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none focus:border-[#b545f0]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[#1e1f22] pt-4">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-xs font-semibold text-[#dbdee1] hover:underline disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isRename ? "Lưu thay đổi" : "Tạo danh mục"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
