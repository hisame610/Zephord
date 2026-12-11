import { useEffect, useMemo, useState } from "react";
import { Check, Hash, Loader2, Slash, Volume2, X } from "lucide-react";
import { api } from "../lib/api";
import { CHANNEL_OVERWRITE_ITEMS } from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type {
  Channel,
  ChannelPermissionOverwrite,
  Role,
  ServerWithChannels,
} from "../types/api";

interface ChannelPermissionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  server: ServerWithChannels;
  channel: Channel | null;
}

type OverwriteState = "deny" | "inherit" | "allow";

const EMPTY_ROLES: Role[] = [];

export function ChannelPermissionsModal({
  isOpen,
  onClose,
  server,
  channel,
}: ChannelPermissionsModalProps) {
  const token = useAuthStore((s) => s.token);
  const roles = useChatStore(
    (s) => s.rolesByServer[server.id] ?? EMPTY_ROLES,
  );
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const loadServers = useChatStore((s) => s.loadServers);

  const [overwrites, setOverwrites] = useState<ChannelPermissionOverwrite[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [allowBits, setAllowBits] = useState(0);
  const [denyBits, setDenyBits] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !token || !channel) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSaved(false);
    void loadServerRoles(token, server.id);

    api
      .listChannelOverwrites(token, channel.id)
      .then((list) => {
        if (!cancelled) setOverwrites(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Không thể tải phân quyền kênh",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, token, channel, server.id, loadServerRoles]);

  useEffect(() => {
    if (!roles.length) {
      setSelectedRoleId(null);
      return;
    }
    if (!selectedRoleId || !roles.some((r) => r.id === selectedRoleId)) {
      const everyone = roles.find((r) => r.is_default);
      setSelectedRoleId(everyone?.id ?? roles[0].id);
    }
  }, [roles, selectedRoleId]);

  const selectedRole = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) ?? null,
    [roles, selectedRoleId],
  );

  useEffect(() => {
    if (!selectedRoleId) return;
    const ow = overwrites.find((o) => o.role_id === selectedRoleId);
    setAllowBits(ow?.allow_bits ?? 0);
    setDenyBits(ow?.deny_bits ?? 0);
    setSaved(false);
    setError(null);
  }, [selectedRoleId, overwrites]);

  if (!isOpen || !channel) return null;

  const getBitState = (bit: number): OverwriteState => {
    if ((allowBits & bit) !== 0) return "allow";
    if ((denyBits & bit) !== 0) return "deny";
    return "inherit";
  };

  const setBitState = (bit: number, next: OverwriteState) => {
    setSaved(false);
    if (next === "allow") {
      setAllowBits((prev) => prev | bit);
      setDenyBits((prev) => prev & ~bit);
    } else if (next === "deny") {
      setDenyBits((prev) => prev | bit);
      setAllowBits((prev) => prev & ~bit);
    } else {
      setAllowBits((prev) => prev & ~bit);
      setDenyBits((prev) => prev & ~bit);
    }
  };

  const handleSave = async () => {
    if (!token || !selectedRoleId || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const updated = await api.upsertChannelOverwrite(
        token,
        channel.id,
        selectedRoleId,
        {
          allow_bits: allowBits,
          deny_bits: denyBits,
        },
      );
      setOverwrites((prev) => {
        const exists = prev.some((o) => o.role_id === updated.role_id);
        return exists
          ? prev.map((o) => (o.role_id === updated.role_id ? updated : o))
          : [...prev, updated];
      });
      await loadServers(token);
      setSaved(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Không thể lưu phân quyền kênh",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        className="flex h-[75vh] w-full max-w-3xl overflow-hidden rounded-xl border border-[#3f4147] bg-[#313338] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Role Picker */}
        <div className="flex w-56 shrink-0 flex-col border-r border-[#1f2023] bg-[#2b2d31] p-3">
          <div className="mb-3 px-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
              Phân quyền kênh
            </p>
            <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-white">
              {channel.kind === "voice" ? (
                <Volume2 className="h-4 w-4 shrink-0 text-[#80848e]" />
              ) : (
                <Hash className="h-4 w-4 shrink-0 text-[#80848e]" />
              )}
              <span className="truncate">{channel.name}</span>
            </div>
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto">
            {roles.map((role) => {
              const hasCustom = overwrites.some(
                (o) =>
                  o.role_id === role.id &&
                  (o.allow_bits !== 0 || o.deny_bits !== 0),
              );
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setSelectedRoleId(role.id)}
                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm transition ${
                    selectedRoleId === role.id
                      ? "bg-[#404249] text-white"
                      : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: role.color ?? "#99aab5" }}
                    />
                    <span className="truncate font-medium">{role.name}</span>
                  </span>
                  {hasCustom && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#5865f2]" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Permission Overwrites */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-[#26272b] px-5 py-3.5">
            <div>
              <h2 className="text-base font-bold text-white">
                Ghi đè quyền cho {selectedRole?.name ?? "..."}
              </h2>
              <p className="text-xs text-[#949ba4]">
                Từ chối (✕) · Kế thừa từ vai trò (/) · Cho phép (✓)
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-[#949ba4] transition hover:bg-[#404249] hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {error && (
            <div className="mx-5 mt-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex-1 space-y-2.5 overflow-y-auto p-5">
            {loading ? (
              <div className="flex items-center justify-center py-10 text-sm text-[#949ba4]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Đang tải phân quyền...
              </div>
            ) : (
              CHANNEL_OVERWRITE_ITEMS.map((item) => {
                const state = getBitState(item.bit);
                return (
                  <div
                    key={item.bit}
                    className="flex items-center justify-between gap-4 rounded-lg border border-[#3f4147]/70 bg-[#2b2d31]/80 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white">
                        {item.label}
                      </p>
                      <p className="text-xs text-[#949ba4]">
                        {item.description}
                      </p>
                    </div>

                    <div className="flex shrink-0 overflow-hidden rounded-md border border-[#1f2023] bg-[#1e1f22]">
                      <button
                        type="button"
                        title="Từ chối"
                        onClick={() => setBitState(item.bit, "deny")}
                        className={`px-2.5 py-1.5 transition ${
                          state === "deny"
                            ? "bg-rose-600 text-white"
                            : "text-[#949ba4] hover:bg-[#35373c] hover:text-rose-300"
                        }`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Kế thừa"
                        onClick={() => setBitState(item.bit, "inherit")}
                        className={`border-x border-[#1f2023] px-2.5 py-1.5 transition ${
                          state === "inherit"
                            ? "bg-[#4e5058] text-white"
                            : "text-[#949ba4] hover:bg-[#35373c] hover:text-white"
                        }`}
                      >
                        <Slash className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Cho phép"
                        onClick={() => setBitState(item.bit, "allow")}
                        className={`px-2.5 py-1.5 transition ${
                          state === "allow"
                            ? "bg-[#23a55a] text-white"
                            : "text-[#949ba4] hover:bg-[#35373c] hover:text-[#23a55a]"
                        }`}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-[#26272b] bg-[#2b2d31] px-5 py-3">
            {saved && (
              <span className="flex items-center gap-1 text-xs font-medium text-[#23a55a]">
                <Check className="h-3.5 w-3.5" />
                Đã lưu phân quyền
              </span>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loading || !selectedRoleId}
              className="flex items-center gap-1.5 rounded-md bg-[#23a55a] px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-[#1a8a48] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Lưu phân quyền
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
