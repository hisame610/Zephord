import { useEffect, useState } from "react";
import { Check, Copy, Loader2, RefreshCw, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { Invite } from "../types/api";

interface InviteModalProps {
  serverId: string | null;
  serverName: string;
  onClose: () => void;
}

export function InviteModal({
  serverId,
  serverName,
  onClose,
}: InviteModalProps) {
  const token = useAuthStore((s) => s.token);
  const createInvite = useChatStore((s) => s.createInvite);

  const [invite, setInvite] = useState<Invite | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generateInvite = async () => {
    if (!token || !serverId) return;
    setLoading(true);
    setError(null);
    try {
      const created = await createInvite(token, serverId, {
        expires_in_hours: 24,
      });
      setInvite(created);
    } catch (err) {
      setError(formatVietnameseError(err, "Không thể tạo mã mời."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (serverId) {
      setInvite(null);
      setCopied(false);
      void generateInvite();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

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
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-bold text-white">
            Mời bạn bè vào {serverName}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mb-4 text-sm text-[#b5bac1]">
          Chia sẻ mã mời dưới đây để người khác tham gia server (có hiệu lực 24
          giờ):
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
            value={loading ? "Đang tạo mã mời..." : (invite?.code ?? "")}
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

        <div className="mt-4 flex items-center justify-between">
          <button
            type="button"
            onClick={() => void generateInvite()}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs font-medium text-[#949ba4] hover:text-white disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Tạo mã mới
          </button>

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
