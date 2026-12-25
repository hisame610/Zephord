import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Loader2, Pencil, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import type { UserStatus } from "../types/api";
import { Avatar } from "./Avatar";

const STATUS_OPTIONS: {
  value: UserStatus;
  label: string;
  dotClass: string;
}[] = [
  { value: "online", label: "Trực tuyến", dotClass: "bg-[#23a55a]" },
  { value: "idle", label: "Vắng mặt", dotClass: "bg-[#f0b232]" },
  { value: "dnd", label: "Không làm phiền", dotClass: "bg-rose-500" },
  { value: "offline", label: "Ẩn", dotClass: "bg-[#80848e]" },
];

interface QuickStatusPopoutProps {
  anchorRect: DOMRect;
  onClose: () => void;
}

export function QuickStatusPopout({
  anchorRect,
  onClose,
}: QuickStatusPopoutProps) {
  const user = useAuthStore((s) => s.user);
  const updateProfile = useAuthStore((s) => s.updateProfile);

  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [customStatusInput, setCustomStatusInput] = useState(
    () => user?.custom_status_text ?? "",
  );
  const [copiedUsername, setCopiedUsername] = useState(false);

  const popoutRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCustomStatusInput(user?.custom_status_text ?? "");
  }, [user?.custom_status_text]);

  useEffect(() => {
    const isInsidePopoutOrTrigger = (target: EventTarget | null) => {
      if (!(target instanceof Node)) return false;
      if (popoutRef.current?.contains(target)) return true;
      if (
        target instanceof HTMLElement &&
        target.closest('[data-zephord-context="user-status-trigger"]')
      ) {
        return true;
      }
      if (
        target.parentElement?.closest(
          '[data-zephord-context="user-status-trigger"]',
        )
      ) {
        return true;
      }
      return false;
    };

    const handlePointerDown = (e: MouseEvent) => {
      if (isInsidePopoutOrTrigger(e.target)) return;
      onClose();
    };
    const handleContextMenu = (e: MouseEvent) => {
      if (isInsidePopoutOrTrigger(e.target)) return;
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    const handleResize = () => {
      onClose();
    };

    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("contextmenu", handleContextMenu, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("contextmenu", handleContextMenu, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [onClose]);

  if (!user || typeof document === "undefined") return null;

  const selfDisplayName = (user.display_name || "").trim() || user.username;

  const handleSelectStatus = async (nextStatus: UserStatus) => {
    if (savingStatus || user.status === nextStatus) return;
    setSavingStatus(true);
    setStatusError(null);
    try {
      await updateProfile({ status: nextStatus });
    } catch (err) {
      setStatusError(
        formatVietnameseError(err, "Không thể cập nhật trạng thái."),
      );
    } finally {
      setSavingStatus(false);
    }
  };

  const handleSaveCustomStatus = async (nextTextRaw: string) => {
    if (savingStatus) return;
    const trimmed = nextTextRaw.trim();
    if (trimmed.length > 128) {
      setStatusError("Trạng thái tùy chỉnh không được vượt quá 128 ký tự.");
      return;
    }
    setSavingStatus(true);
    setStatusError(null);
    try {
      await updateProfile({
        custom_status_text: trimmed,
        ...(trimmed.length === 0
          ? { custom_status_emoji: "", custom_status_expires_at: null }
          : {}),
      });
    } catch (err) {
      setStatusError(
        formatVietnameseError(err, "Không thể lưu trạng thái tùy chỉnh."),
      );
    } finally {
      setSavingStatus(false);
    }
  };

  const handleCopyUsername = () => {
    const handleText = `@${user.username}`;
    void navigator.clipboard?.writeText(handleText).then(() => {
      setCopiedUsername(true);
      window.setTimeout(() => setCopiedUsername(false), 1800);
    });
  };

  const popoutWidth = 264;
  const left = Math.max(
    8,
    Math.min(anchorRect.right + 10, window.innerWidth - popoutWidth - 12),
  );
  const bottom = Math.max(
    10,
    Math.min(window.innerHeight - anchorRect.bottom, window.innerHeight - 120),
  );

  return createPortal(
    <div
      ref={popoutRef}
      style={{ left, bottom }}
      className="fixed z-[9990] max-h-[calc(100vh-20px)] w-[264px] overflow-y-auto rounded-2xl border border-purple-500/30 bg-[#160f26] p-3 shadow-[0_18px_48px_rgba(0,0,0,0.82)]"
    >
      <div className="flex items-center gap-2.5 border-b border-purple-500/20 pb-2.5">
        <Avatar
          name={selfDisplayName}
          avatarUrl={user.avatar_url}
          size="md"
          status={user.status}
          ringOffsetClass="ring-offset-[#160f26]"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold text-white">
            {selfDisplayName}
          </div>
          <button
            type="button"
            onClick={handleCopyUsername}
            title="Sao chép tên người dùng"
            className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-[#b4a7d6] transition hover:text-white"
          >
            <span className="truncate">@{user.username}</span>
            {copiedUsername ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 text-[#4ade80]">
                <Check className="h-3 w-3" />
                Đã sao chép
              </span>
            ) : (
              <Copy className="h-3 w-3 shrink-0 opacity-70" />
            )}
          </button>
        </div>
      </div>

      {statusError && (
        <div className="mt-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
          {statusError}
        </div>
      )}

      <div className="mt-2.5 space-y-0.5">
        {STATUS_OPTIONS.map((opt) => {
          const active = user.status === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={savingStatus}
              onClick={() => void handleSelectStatus(opt.value)}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                active
                  ? "bg-[#2e2246] text-white"
                  : "text-[#c4b5fd] hover:bg-[#251c38] hover:text-white"
              }`}
            >
              <span className="flex items-center gap-2">
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${opt.dotClass}`}
                />
                <span>{opt.label}</span>
              </span>
              {active && <Check className="h-3.5 w-3.5 text-[#e879f9]" />}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 border-t border-purple-500/20 pt-2.5">
        <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-[#9a8ec2]">
          Trạng thái tùy chỉnh
        </label>
        <div className="flex items-center gap-1">
          <input
            type="text"
            maxLength={128}
            disabled={savingStatus}
            value={customStatusInput}
            onChange={(e) => setCustomStatusInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSaveCustomStatus(customStatusInput);
              }
            }}
            placeholder="Đang làm gì đó..."
            className="min-w-0 flex-1 rounded-lg border border-purple-500/25 bg-[#120d1d] px-2.5 py-1.5 text-xs text-white placeholder-[#7c6ea8] outline-none focus:border-[#d946ef] disabled:opacity-60"
          />
          {(customStatusInput.trim().length > 0 ||
            Boolean(user.custom_status_text)) && (
            <button
              type="button"
              disabled={savingStatus}
              title="Xóa trạng thái tùy chỉnh"
              onClick={() => {
                setCustomStatusInput("");
                void handleSaveCustomStatus("");
              }}
              className="rounded-lg bg-[#251c38] p-1.5 text-[#9a8ec2] transition hover:bg-[#352850] hover:text-rose-300 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={savingStatus}
            title="Lưu trạng thái tùy chỉnh"
            onClick={() => void handleSaveCustomStatus(customStatusInput)}
            className="rounded-lg bg-[#b545f0] p-1.5 text-white transition hover:bg-[#c026d3] disabled:opacity-50"
          >
            {savingStatus ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      <div className="mt-2.5 border-t border-purple-500/20 pt-2">
        <button
          type="button"
          onClick={() => {
            onClose();
            window.dispatchEvent(
              new CustomEvent("zephord:open-user-settings", {
                detail: "profile",
              }),
            );
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
        >
          <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
          <span>Chỉnh sửa hồ sơ</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
