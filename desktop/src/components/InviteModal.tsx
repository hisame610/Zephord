import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { hasPermission, PERM } from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { Invite } from "../types/api";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";

interface InviteModalProps {
  serverId: string | null;
  serverName: string;
  onClose: () => void;
}

const MAX_USES_OPTIONS: ZephordSelectOption[] = [
  { value: "0", label: "Không giới hạn" },
  { value: "1", label: "1 lượt" },
  { value: "5", label: "5 lượt" },
  { value: "10", label: "10 lượt" },
  { value: "25", label: "25 lượt" },
  { value: "50", label: "50 lượt" },
];

function formatInviteRemaining(expiresAt: string | null): string {
  if (!expiresAt) return "Không bao giờ hết hạn";
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return "Mã mời đã hết hạn";
  }
  const totalMinutes = Math.max(1, Math.ceil(diffMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) {
    return hours > 0
      ? `Hết hạn sau ${days} ngày ${hours} giờ`
      : `Hết hạn sau ${days} ngày`;
  }
  if (hours > 0 && mins > 0) {
    return `Hết hạn sau ${hours} giờ ${mins} phút`;
  }
  if (hours > 0) {
    return `Hết hạn sau ${hours} giờ`;
  }
  return `Hết hạn sau ${mins} phút`;
}

export function InviteModal({
  serverId,
  serverName,
  onClose,
}: InviteModalProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const server = useChatStore((s) =>
    serverId ? (s.servers.find((srv) => srv.id === serverId) ?? null) : null,
  );
  const getServerInvite = useChatStore((s) => s.getServerInvite);
  const createInvite = useChatStore((s) => s.createInvite);

  const [invite, setInvite] = useState<Invite | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [expiresOption, setExpiresOption] = useState<string>("24");
  const [maxUsesOption, setMaxUsesOption] = useState<string>("0");

  const canManageServer = Boolean(
    server &&
      ((currentUserId && server.owner_id === currentUserId) ||
        hasPermission(server.my_permissions, PERM.MANAGE_SERVER)),
  );
  const canCreatePermanent =
    canManageServer || (invite !== null && invite.hours_until_permanent === 0);

  const expireOptions = useMemo<ZephordSelectOption[]>(
    () => [
      { value: "0.5", label: "30 phút" },
      { value: "1", label: "1 giờ" },
      { value: "24", label: "24 giờ" },
      { value: "168", label: "7 ngày" },
      {
        value: "never",
        label: "Không hết hạn",
        ...(canCreatePermanent
          ? {}
          : {
              disabled: true,
              description:
                "Cần quyền Quản lý máy chủ hoặc máy chủ hoạt động đủ 100 giờ",
            }),
      },
    ],
    [canCreatePermanent],
  );

  useEffect(() => {
    if (!serverId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [serverId, onClose]);

  useEffect(() => {
    if (!serverId || !token) return;
    let cancelled = false;
    setInvite(null);
    setCopied(false);
    setLoading(true);
    setError(null);

    getServerInvite(token, serverId)
      .then((res) => {
        if (!cancelled) {
          setInvite(res);
          if (res.is_permanent) {
            setExpiresOption("never");
          } else {
            setExpiresOption("24");
          }
          setMaxUsesOption(res.max_uses ? String(res.max_uses) : "0");
        }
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

  const handleGenerateNewInvite = async () => {
    if (!token || !serverId) return;
    setGenerating(true);
    setError(null);
    setCopied(false);
    try {
      const expiresInHours =
        expiresOption === "never" ? null : Number(expiresOption);
      const maxUses = maxUsesOption === "0" ? null : Number(maxUsesOption);
      const created = await createInvite(token, serverId, {
        expires_in_hours: expiresInHours,
        max_uses: maxUses,
        force_new: true,
      });
      setInvite(created);
    } catch (err) {
      setError(formatVietnameseError(err, "Không thể tạo mã mời mới."));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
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
            ? "Chia sẻ mã mời bên dưới để bạn bè tham gia máy chủ bất cứ lúc nào."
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
            value={
              loading
                ? "Đang tải mã mời..."
                : generating
                  ? "Đang tạo mã mời mới..."
                  : (invite?.code ?? "")
            }
            className="flex-1 bg-transparent px-2 font-mono text-sm text-white outline-none"
          />
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!invite || loading || generating}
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

        {invite && (
          <div className="mt-3 space-y-1 rounded-lg border border-[#3f4147]/70 bg-[#2b2d31] px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-[#dbdee1]">
              <span>{formatInviteRemaining(invite.expires_at)}</span>
              <span className="text-[#c4b5fd]">
                Lượt dùng: {invite.uses} /{" "}
                {invite.max_uses !== null ? invite.max_uses : "Không giới hạn"}
              </span>
            </div>
            {!invite.is_permanent && invite.hours_until_permanent > 0 && (
              <p className="text-[11px] leading-relaxed text-[#949ba4]">
                Máy chủ hoạt động trên 100 giờ sẽ tự động mở khóa mã mời vĩnh viễn
                (còn{" "}
                <strong className="text-[#dbdee1]">
                  {invite.hours_until_permanent} giờ
                </strong>
                ).
              </p>
            )}
          </div>
        )}

        {/* Custom Invite Options */}
        <div className="mt-4 space-y-3 rounded-xl border border-[#3f4147]/70 bg-[#2b2d31] p-3.5">
          <div className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
            Tùy chọn mã mời mới
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[11px] font-semibold text-[#b5bac1]">
                Hết hạn sau
              </label>
              <ZephordSelect
                size="sm"
                value={expiresOption}
                options={expireOptions}
                onChange={setExpiresOption}
                ariaLabel="Hết hạn sau"
                className="w-full"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-semibold text-[#b5bac1]">
                Số lượt dùng tối đa
              </label>
              <ZephordSelect
                size="sm"
                value={maxUsesOption}
                options={MAX_USES_OPTIONS}
                onChange={setMaxUsesOption}
                ariaLabel="Số lượt dùng tối đa"
                className="w-full"
              />
            </div>
          </div>

          <button
            type="button"
            disabled={loading || generating}
            onClick={() => void handleGenerateNewInvite()}
            className="btn-accent-gradient flex w-full items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-white transition disabled:opacity-55"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Tạo mã mời mới</span>
          </button>
        </div>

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
