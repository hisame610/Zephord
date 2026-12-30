import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Pencil, RotateCcw, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";

const MAX_NICKNAME_CHARS = 32;
const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;

export interface EditNicknameModalProps {
  open: boolean;
  serverId: string;
  /** `"@me"` for self, or target user UUID */
  targetId: string;
  /** Original display name or username of target (shown in title & placeholder) */
  targetOriginalName: string;
  currentNickname: string | null;
  onClose: () => void;
}

export function EditNicknameModal({
  open,
  serverId,
  targetId,
  targetOriginalName,
  currentNickname,
  onClose,
}: EditNicknameModalProps) {
  const token = useAuthStore((s) => s.token);
  const updateMemberNickname = useChatStore((s) => s.updateMemberNickname);

  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submittingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setValue(currentNickname ?? "");
    setError(null);
    setSaving(false);
    submittingRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, currentNickname]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submittingRef.current) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const trimmed = value.trim();
  const charCount = Array.from(trimmed).length;
  const hasControlChars = CONTROL_CHAR_REGEX.test(value);
  const isOverLimit = charCount > MAX_NICKNAME_CHARS;
  const isSelfTarget = targetId === "@me";

  const submitNickname = async (nextNickname: string | null) => {
    if (submittingRef.current) return;
    if (!token) {
      setError("Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại.");
      return;
    }

    if (nextNickname !== null) {
      if (CONTROL_CHAR_REGEX.test(nextNickname)) {
        setError("Biệt danh không được chứa ký tự điều khiển.");
        return;
      }
      if (Array.from(nextNickname).length > MAX_NICKNAME_CHARS) {
        setError(`Biệt danh tối đa ${MAX_NICKNAME_CHARS} ký tự.`);
        return;
      }
    }

    submittingRef.current = true;
    setSaving(true);
    setError(null);

    try {
      await updateMemberNickname(token, serverId, targetId, nextNickname);
      onClose();
    } catch (err) {
      setError(
        formatVietnameseError(
          err,
          "Không thể cập nhật biệt danh máy chủ. Vui lòng thử lại.",
        ),
      );
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (hasControlChars) {
      setError("Biệt danh không được chứa ký tự điều khiển.");
      return;
    }
    if (isOverLimit) {
      setError(`Biệt danh tối đa ${MAX_NICKNAME_CHARS} ký tự.`);
      return;
    }
    void submitNickname(trimmed ? trimmed : null);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submittingRef.current) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-nickname-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] text-[#f3efff] shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
      >
        <div className="flex items-center justify-between border-b border-purple-500/20 bg-[#1b122b] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#b545f0] to-[#ec4899] text-white shadow-sm">
              <Pencil className="h-4 w-4" />
            </div>
            <h2
              id="edit-nickname-title"
              className="truncate text-sm font-bold text-white"
            >
              {isSelfTarget
                ? "Đổi biệt danh máy chủ"
                : `Đổi biệt danh của ${targetOriginalName}`}
            </h2>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-[#b4a7d6] transition hover:bg-purple-500/20 hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4 p-5">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label
                htmlFor="server-nickname-input"
                className="text-xs font-semibold uppercase tracking-wide text-[#c4b5fd]"
              >
                Biệt danh
              </label>
              <span
                className={`font-mono text-[11px] ${
                  isOverLimit
                    ? "font-bold text-rose-400"
                    : charCount >= 28
                      ? "text-amber-300"
                      : "text-[#9A8EC2]"
                }`}
              >
                {charCount}/{MAX_NICKNAME_CHARS}
              </span>
            </div>

            <input
              ref={inputRef}
              id="server-nickname-input"
              type="text"
              value={value}
              onChange={(e) => {
                const next = e.target.value;
                if (CONTROL_CHAR_REGEX.test(next)) {
                  setError("Biệt danh không được chứa ký tự điều khiển.");
                } else if (error) {
                  setError(null);
                }
                setValue(next);
              }}
              placeholder={targetOriginalName}
              disabled={saving}
              className="w-full rounded-xl border border-purple-500/25 bg-[#1b122b] px-3.5 py-2.5 text-sm text-white placeholder-[#7c6f9f] outline-none transition focus:border-[#d946ef] disabled:opacity-60"
            />
            <p className="mt-1.5 text-[11px] text-[#9A8EC2]">
              Chỉ hiển thị trong máy chủ này. Để trống hoặc bấm &quot;Đặt lại
              tên gốc&quot; để dùng lại tên hiển thị mặc định (
              <span className="text-[#e9e3f5]">{targetOriginalName}</span>).
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-purple-500/20 pt-4">
            <button
              type="button"
              disabled={saving}
              onClick={() => void submitNickname(null)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#1b122b] px-3 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-purple-500/20 hover:text-white disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Đặt lại tên gốc
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="rounded-xl px-3.5 py-2 text-xs font-semibold text-[#b4a7d6] transition hover:bg-purple-500/15 hover:text-white disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving || isOverLimit || hasControlChars}
                className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Lưu
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

export default EditNicknameModal;
