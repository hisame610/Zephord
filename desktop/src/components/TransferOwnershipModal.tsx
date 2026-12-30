import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Eye, EyeOff, Loader2, ShieldAlert, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import type { ServerMember } from "../types/api";

interface TransferOwnershipModalProps {
  open: boolean;
  serverId: string;
  serverName: string;
  targetMember: ServerMember;
  token: string;
  onClose: () => void;
  onTransferred: () => void;
}

export function TransferOwnershipModal({
  open,
  serverId,
  serverName,
  targetMember,
  token,
  onClose,
  onTransferred,
}: TransferOwnershipModalProps) {
  const transferServerOwnership = useChatStore(
    (s) => s.transferServerOwnership,
  );
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const targetDisplayName = getMemberDisplayName(targetMember);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setShowPassword(false);
    setError(null);
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, serverId, targetMember.user_id]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submittingRef.current) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    if (!password) {
      setError("Vui lòng nhập mật khẩu hiện tại để xác nhận.");
      passwordInputRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await transferServerOwnership(
        token,
        serverId,
        targetMember.user_id,
        password,
        `Đã chuyển quyền chủ sở hữu máy chủ "${serverName}" cho ${targetDisplayName}.`,
      );
      setPassword("");
      onTransferred();
    } catch (err) {
      setError(
        formatVietnameseError(
          err,
          "Không thể chuyển quyền chủ sở hữu máy chủ.",
        ),
      );
      setPassword("");
      window.requestAnimationFrame(() => {
        passwordInputRef.current?.focus();
        passwordInputRef.current?.select();
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (!submittingRef.current) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-rose-500/40 bg-[#130d1f] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-rose-500/20 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
              <ShieldAlert className="h-4 w-4" />
            </span>
            <h3 className="text-base font-bold text-white">
              Xác nhận chuyển quyền chủ sở hữu
            </h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 px-5 py-4">
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-3 text-xs leading-relaxed text-amber-200">
            <div className="mb-1 flex items-center gap-1.5 font-bold text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>Cảnh báo quan trọng</span>
            </div>
            Bạn sẽ ngay lập tức mất quyền Chủ sở hữu máy chủ{" "}
            <strong className="text-white">{serverName}</strong> và chuyển toàn
            quyền cho{" "}
            <strong className="text-white">
              {targetDisplayName} (@{targetMember.username})
            </strong>
            . Hành động này không thể tự hoàn tác.
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-[#c4b5fd]">
              Mật khẩu tài khoản hiện tại
            </label>
            <div className="relative">
              <input
                ref={passwordInputRef}
                type={showPassword ? "text" : "password"}
                autoFocus
                autoComplete="current-password"
                disabled={submitting}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Nhập mật khẩu để xác nhận"
                className="w-full rounded-xl border border-purple-500/25 bg-[#1a1229] py-2.5 pr-10 pl-3.5 text-sm text-white placeholder-[#6f5f99] outline-none focus:border-[#d946ef] disabled:opacity-60"
              />
              <button
                type="button"
                tabIndex={-1}
                disabled={submitting}
                onClick={() => setShowPassword((prev) => !prev)}
                title={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-[#9a8ec2] transition hover:text-white disabled:opacity-50"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl border border-purple-500/20 bg-[#1c152b] px-4 py-2 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#251c38] disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting || !password}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {submitting ? "Đang chuyển quyền..." : "Xác nhận chuyển quyền"}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
