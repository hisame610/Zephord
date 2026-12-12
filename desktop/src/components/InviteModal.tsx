import { useEffect, useState } from "react";
import { Check, Copy, Sparkles, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { Invite } from "../types/api";

interface InviteModalProps {
  serverId: string | null;
  serverName: string;
  onClose: () => void;
}

function formatRemaining24h(expiresAt: string | null): string {
  if (!expiresAt) return "Có hiệu lực trong 24 giờ";
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return "Mã mời sắp hết hạn và sẽ tự làm mới khi mở lại";
  }
  const totalMinutes = Math.max(1, Math.ceil(diffMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) {
    return `Có hiệu lực trong 24 giờ (còn ${hours} giờ ${mins} phút)`;
  }
  if (hours > 0) {
    return `Có hiệu lực trong 24 giờ (còn ${hours} giờ)`;
  }
  return `Có hiệu lực trong 24 giờ (còn ${mins} phút)`;
}

export function InviteModal({
  serverId,
  serverName,
  onClose,
}: InviteModalProps) {
  const token = useAuthStore((s) => s.token);
  const getServerInvite = useChatStore((s) => s.getServerInvite);

  const [invite, setInvite] = useState<Invite | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!serverId || !token) return;
    let cancelled = false;
    setInvite(null);
    setCopied(false);
    setLoading(true);
    setError(null);

    getServerInvite(token, serverId)
      .then((res) => {
        if (!cancelled) setInvite(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(formatVietnameseError(err, "Không thể tải mã mời."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [serverId, token, getServerInvite]);

  if (!serverId) return null;

  const handleCopy = async () => {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-base font-bold text-white">
              Mời bạn bè vào {serverName}
            </h2>
            {invite?.is_permanent && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#b545f0]/45 bg-[#b545f0]/20 px-2.5 py-0.5 text-[11px] font-semibold text-[#e879f9]">
                <Sparkles className="h-3 w-3" />
                Mã mời vĩnh viễn
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mb-4 text-sm text-[#b5bac1]">
          {invite?.is_permanent
            ? "Chia sẻ mã mời cố định bên dưới để bạn bè tham gia máy chủ bất cứ lúc nào."
            : "Chia sẻ mã mời dưới đây để bạn bè tham gia máy chủ:"}
        </p>

        {error && (
          <div className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
            {error}
          </div>
        )}

        <div className="flex items-center gap-2 rounded-md bg-[#1e1f22] p-2">
          <input
            type="text"
            readOnly
            value={loading ? "Đang tải mã mời..." : (invite?.code ?? "")}
            className="flex-1 bg-transparent px-2 text-sm font-mono text-white outline-none"
          />
          <button
            type="button"
            onClick={handleCopy}
            disabled={!invite || loading}
            className="flex items-center gap-1.5 rounded bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#4752c4] disabled:opacity-50"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" />
                Đã chép
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Sao chép
              </>
            )}
          </button>
        </div>

        {invite && !invite.is_permanent && (
          <div className="mt-3 space-y-1 rounded-lg border border-[#3f4147]/70 bg-[#2b2d31] px-3 py-2 text-xs">
            <div className="font-medium text-[#dbdee1]">
              {formatRemaining24h(invite.expires_at)}
            </div>
            <p className="text-[11px] leading-relaxed text-[#949ba4]">
              Máy chủ hoạt động trên 100 giờ sẽ tự động mở khóa mã mời vĩnh viễn
              (còn{" "}
              <strong className="text-[#dbdee1]">
                {invite.hours_until_permanent} giờ
              </strong>
              ).
            </p>
          </div>
        )}

        <div className="mt-4 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#404249] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#4e5058]"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
