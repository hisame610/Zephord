import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Hash,
  Loader2,
  Lock,
  RotateCcw,
  Search,
  Slash,
  Volume2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  getHighestRolePosition,
  hasPermission,
  isTimedOut,
  PERM,
  TEXT_CHANNEL_OVERWRITE_ITEMS,
  VOICE_CHANNEL_OVERWRITE_ITEMS,
  type PermissionMeta,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type {
  Channel,
  ChannelPermissionOverwrite,
  Role,
  ServerMember,
  ServerWithChannels,
} from "../types/api";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

interface ChannelPermissionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  server: ServerWithChannels;
  channel: Channel | null;
}

type OverwriteState = "deny" | "inherit" | "allow";

const EMPTY_ROLES: Role[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];
const SERVER_LEVEL_OVERWRITE_MASK =
  PERM.ADMINISTRATOR |
  PERM.MANAGE_SERVER |
  PERM.MANAGE_ROLES |
  PERM.KICK_MEMBERS |
  PERM.BAN_MEMBERS |
  PERM.TIMEOUT_MEMBERS;

export function ChannelPermissionsModal({
  isOpen,
  onClose,
  server,
  channel,
}: ChannelPermissionsModalProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const roles = useChatStore(
    (s) => s.rolesByServer[server.id] ?? EMPTY_ROLES,
  );
  const members = useChatStore(
    (s) => s.membersByServer[server.id] ?? EMPTY_MEMBERS,
  );
  const cachedServerOverwrites = useChatStore(
    (s) => s.overwritesByServer[server.id] ?? EMPTY_OVERWRITES,
  );
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const loadServers = useChatStore((s) => s.loadServers);
  const setOverwritesForChannel = useChatStore(
    (s) => s.setOverwritesForChannel,
  );
  const setServerOverwrites = useChatStore((s) => s.setServerOverwrites);

  const cachedChannelOverwrites = useMemo(
    () =>
      channel
        ? cachedServerOverwrites.filter((o) => o.channel_id === channel.id)
        : EMPTY_OVERWRITES,
    [cachedServerOverwrites, channel],
  );
  const cachedOverwritesRef = useRef(cachedChannelOverwrites);
  cachedOverwritesRef.current = cachedChannelOverwrites;

  const [overwrites, setOverwrites] = useState<ChannelPermissionOverwrite[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [allowBits, setAllowBits] = useState(0);
  const [denyBits, setDenyBits] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<
    { type: "close" } | { type: "role"; roleId: string } | null
  >(null);
  const lastRoleSyncKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (pendingDiscardAction) return;
        requestClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, pendingDiscardAction, allowBits, denyBits, selectedRoleId]);

  useEffect(() => {
    if (!isOpen || !token || !channel) {
      lastRoleSyncKeyRef.current = null;
      return;
    }
    let cancelled = false;
    const cached = cachedOverwritesRef.current;
    if (cached.length > 0) {
      setOverwrites(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    setSaved(false);
    setSearchQuery("");
    void loadServerRoles(token, server.id);
    if (members.length === 0) {
      void loadServerMembers(token, server.id);
    }

    api
      .listChannelOverwrites(token, channel.id)
      .then((list) => {
        if (!cancelled) setOverwrites(list);
      })
      .catch((err) => {
        if (!cancelled && cached.length === 0) {
          setError(
            formatVietnameseError(err, "Không thể tải phân quyền kênh."),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    token,
    channel,
    server.id,
    members.length,
    loadServerRoles,
    loadServerMembers,
  ]);

  const sortedRoles = useMemo(
    () =>
      [...roles].sort((a, b) => {
        if (a.is_default !== b.is_default) return a.is_default ? 1 : -1;
        return b.position - a.position;
      }),
    [roles],
  );

  useEffect(() => {
    if (!sortedRoles.length) {
      setSelectedRoleId(null);
      return;
    }
    if (!selectedRoleId || !sortedRoles.some((r) => r.id === selectedRoleId)) {
      const everyone = sortedRoles.find((r) => r.is_default);
      setSelectedRoleId(everyone?.id ?? sortedRoles[0].id);
    }
  }, [sortedRoles, selectedRoleId]);

  const selectedRole = useMemo(
    () => sortedRoles.find((r) => r.id === selectedRoleId) ?? null,
    [sortedRoles, selectedRoleId],
  );

  useEffect(() => {
    if (!selectedRoleId || !channel) return;
    const syncKey = `${channel.id}:${selectedRoleId}`;
    const ow = overwrites.find((o) => o.role_id === selectedRoleId);
    if (lastRoleSyncKeyRef.current !== syncKey) {
      lastRoleSyncKeyRef.current = syncKey;
      setAllowBits(ow?.allow_bits ?? 0);
      setDenyBits(ow?.deny_bits ?? 0);
      setSaved(false);
      setError(null);
    }
  }, [selectedRoleId, channel, overwrites]);

  const currentRoleOverwrite = useMemo(
    () => overwrites.find((o) => o.role_id === selectedRoleId) ?? null,
    [overwrites, selectedRoleId],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (!selectedRoleId) return false;
    return (
      allowBits !== (currentRoleOverwrite?.allow_bits ?? 0) ||
      denyBits !== (currentRoleOverwrite?.deny_bits ?? 0)
    );
  }, [selectedRoleId, currentRoleOverwrite, allowBits, denyBits]);

  const filteredSections = useMemo(() => {
    if (!channel) return [];
    const q = searchQuery.trim().toLowerCase();
    const matches = (item: PermissionMeta) =>
      !q ||
      item.label.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q);

    if (channel.kind === "voice") {
      const voiceItems = VOICE_CHANNEL_OVERWRITE_ITEMS.filter(
        (item) => item.group !== "text" && matches(item),
      );
      const voiceChatItems = VOICE_CHANNEL_OVERWRITE_ITEMS.filter(
        (item) => item.group === "text" && matches(item),
      );
      return [
        { key: "voice-core", title: "Quyền phòng thoại", items: voiceItems },
        {
          key: "voice-chat",
          title: "Khung chat trong phòng thoại",
          items: voiceChatItems,
        },
      ].filter((sec) => sec.items.length > 0);
    }

    const textItems = TEXT_CHANNEL_OVERWRITE_ITEMS.filter(matches);
    return textItems.length > 0
      ? [{ key: "text-core", title: "Quyền kênh văn bản", items: textItems }]
      : [];
  }, [channel, searchQuery]);

  const isOwner = currentUser?.id === server.owner_id;
  const isAdminOrOwner =
    isOwner || hasPermission(server.my_permissions, PERM.ADMINISTRATOR);
  const myMember = useMemo(
    () => members.find((m) => m.user_id === currentUser?.id) ?? null,
    [members, currentUser?.id],
  );
  const selfTimedOut = isTimedOut(myMember?.timeout_until);
  const actorHighestPos = useMemo(
    () => getHighestRolePosition(myMember?.role_ids, roles),
    [myMember?.role_ids, roles],
  );
  const hasBaseManageRoles =
    isAdminOrOwner || hasPermission(server.my_permissions, PERM.MANAGE_ROLES);
  const canManageChannels =
    isAdminOrOwner ||
    hasPermission(server.my_permissions, PERM.MANAGE_CHANNELS) ||
    Boolean(
      channel && hasPermission(channel.my_permissions, PERM.MANAGE_CHANNELS),
    );

  const canEditOverwriteRole = useCallback(
    (role: Role | null | undefined): boolean => {
      if (!role || selfTimedOut || !hasBaseManageRoles) return false;
      if (isAdminOrOwner) return true;
      if (role.is_default) return true;
      return actorHighestPos > role.position;
    },
    [selfTimedOut, hasBaseManageRoles, isAdminOrOwner, actorHighestPos],
  );

  const callerOwnedPerms = useMemo(() => {
    if (isAdminOrOwner) return ~0;
    const chPerms = channel?.my_permissions ?? 0;
    const basePerms = server.my_permissions;
    return (
      ((chPerms & ~SERVER_LEVEL_OVERWRITE_MASK) |
        (chPerms & basePerms & SERVER_LEVEL_OVERWRITE_MASK)) &
      ~PERM.ADMINISTRATOR
    );
  }, [isAdminOrOwner, channel?.my_permissions, server.my_permissions]);

  const canEditSelectedRole = canEditOverwriteRole(selectedRole);

  const canModifyBit = useCallback(
    (bit: number): boolean => {
      if (!selectedRole || !canEditSelectedRole) return false;
      if (isAdminOrOwner) return true;
      if ((callerOwnedPerms & bit) === 0) return false;
      if (
        selectedRole.is_default &&
        bit === PERM.VIEW_CHANNEL &&
        ((currentRoleOverwrite?.deny_bits ?? 0) & PERM.VIEW_CHANNEL) !== 0 &&
        !canManageChannels
      ) {
        return false;
      }
      return true;
    },
    [
      selectedRole,
      canEditSelectedRole,
      isAdminOrOwner,
      callerOwnedPerms,
      currentRoleOverwrite?.deny_bits,
      canManageChannels,
    ],
  );

  if (!isOpen || !channel) return null;

  const getBitState = (bit: number): OverwriteState => {
    if ((allowBits & bit) !== 0) return "allow";
    if ((denyBits & bit) !== 0) return "deny";
    return "inherit";
  };

  const setBitState = (bit: number, next: OverwriteState) => {
    if (!canModifyBit(bit)) return;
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

  const handleSave = () => {
    if (!token || !selectedRoleId || !channel || !canEditSelectedRole) return;
    const targetRoleId = selectedRoleId;
    const targetChannelId = channel.id;
    const nextAllow = allowBits;
    const nextDeny = denyBits;
    const prevLocalOverwrites = overwrites;
    const prevStoreOverwrites =
      useChatStore.getState().overwritesByServer[server.id] ?? EMPTY_OVERWRITES;

    const optimisticOverwrite: ChannelPermissionOverwrite = {
      channel_id: targetChannelId,
      role_id: targetRoleId,
      allow_bits: nextAllow,
      deny_bits: nextDeny,
    };

    // 0ms Optimistic UI update
    setError(null);
    setOverwrites((prev) => {
      const exists = prev.some((o) => o.role_id === targetRoleId);
      return exists
        ? prev.map((o) =>
            o.role_id === targetRoleId ? optimisticOverwrite : o,
          )
        : [...prev, optimisticOverwrite];
    });
    setOverwritesForChannel(server.id, targetChannelId, optimisticOverwrite);
    setSaved(true);

    void api
      .upsertChannelOverwrite(token, targetChannelId, targetRoleId, {
        allow_bits: nextAllow,
        deny_bits: nextDeny,
      })
      .then((updated) => {
        setOverwrites((prev) => {
          const exists = prev.some((o) => o.role_id === updated.role_id);
          return exists
            ? prev.map((o) => (o.role_id === updated.role_id ? updated : o))
            : [...prev, updated];
        });
        setOverwritesForChannel(server.id, targetChannelId, updated);
        void loadServers(token);
      })
      .catch((err) => {
        setOverwrites(prevLocalOverwrites);
        setServerOverwrites(server.id, prevStoreOverwrites);
        setAllowBits(nextAllow);
        setDenyBits(nextDeny);
        setSaved(false);
        setError(formatVietnameseError(err, "Không thể lưu phân quyền kênh."));
      });
  };

  const requestClose = () => {
    if (hasUnsavedChanges) {
      setPendingDiscardAction({ type: "close" });
      return;
    }
    onClose();
  };

  const requestRoleSelect = (roleId: string) => {
    if (roleId === selectedRoleId) return;
    if (hasUnsavedChanges) {
      setPendingDiscardAction({ type: "role", roleId });
      return;
    }
    setSelectedRoleId(roleId);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      onClick={requestClose}
    >
      <div
        className="flex h-[86vh] w-full max-w-5xl overflow-hidden rounded-2xl border border-purple-500/20 bg-[#1C152B] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Role Selector */}
        <div className="flex w-64 shrink-0 flex-col border-r border-purple-500/15 bg-[#161122] p-4">
          <div className="mb-4 px-1">
            <p className="text-[11px] font-bold tracking-wider text-[#9A8EC2] uppercase">
              Phân quyền kênh
            </p>
            <div className="mt-1.5 flex items-center gap-2 text-base font-bold text-white">
              {channel.kind === "voice" ? (
                <Volume2 className="h-4 w-4 shrink-0 text-[#D946EF]" />
              ) : (
                <Hash className="h-4 w-4 shrink-0 text-[#D946EF]" />
              )}
              <span className="truncate">{channel.name}</span>
            </div>
            <p className="mt-1 text-xs text-[#9A8EC2]">
              {channel.kind === "voice"
                ? "Phòng thoại & chat trong phòng"
                : "Kênh văn bản"}
            </p>
          </div>

          <div className="mb-2 px-1 text-[11px] font-semibold tracking-wide text-[#9A8EC2] uppercase">
            Vai trò ({sortedRoles.length})
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto pr-1">
            {sortedRoles.length === 0 ? (
              <div className="px-2 py-6 text-center text-xs text-[#9A8EC2]">
                {loading ? "Đang tải vai trò..." : "Chưa có vai trò nào."}
              </div>
            ) : (
              sortedRoles.map((role) => {
              const hasCustom = overwrites.some(
                (o) =>
                  o.role_id === role.id &&
                  (o.allow_bits !== 0 || o.deny_bits !== 0),
              );
              const isSelected = selectedRoleId === role.id;
              const roleEditable = canEditOverwriteRole(role);
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => requestRoleSelect(role.id)}
                  title={
                    roleEditable
                      ? undefined
                      : "Không thể chỉnh sửa vai trò ngang hoặc cao hơn bạn"
                  }
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition ${
                    isSelected
                      ? "bg-[#B545F0]/20 text-white ring-1 ring-[#B545F0]/45"
                      : "text-[#B4A7D6] hover:bg-[#251C38] hover:text-white"
                  } ${!roleEditable ? "opacity-55" : ""}`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: role.color ?? "#99AAB5" }}
                    />
                    <span className="truncate font-medium">{role.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {!roleEditable && (
                      <Lock className="h-3.5 w-3.5 text-[#9A8EC2]" />
                    )}
                    {hasCustom && (
                      <span
                        title="Có ghi đè tùy chỉnh"
                        className="h-2 w-2 shrink-0 rounded-full bg-[#D946EF]"
                      />
                    )}
                  </span>
                </button>
              );
            })
            )}
          </div>
        </div>

        {/* Right Permission Overwrites */}
        <div className="flex min-w-0 flex-1 flex-col bg-[#1C152B]">
          <div className="flex items-center justify-between gap-4 border-b border-purple-500/15 px-6 py-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-lg font-bold text-white">
                  Ghi đè quyền cho{" "}
                  <span style={{ color: selectedRole?.color || "#E9E3F5" }}>
                    {selectedRole?.name ?? "..."}
                  </span>
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-[#9A8EC2]">
                Từ chối (✕) · Kế thừa từ vai trò (/) · Cho phép (✓)
              </p>
            </div>

            <button
              type="button"
              onClick={requestClose}
              className="group flex flex-col items-center gap-0.5 text-[#9A8EC2] transition hover:text-white"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full border border-purple-500/30 bg-[#251C38] group-hover:border-[#D946EF]">
                <X className="h-4 w-4" />
              </span>
              <span className="text-[10px] font-semibold tracking-wider uppercase">
                ESC
              </span>
            </button>
          </div>

          {/* Search & Quick Reset Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-purple-500/10 bg-[#161122]/60 px-6 py-3">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#9A8EC2]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm kiếm quyền hạn trong kênh này..."
                className="w-full rounded-lg border border-purple-500/20 bg-[#251C38] py-2 pr-8 pl-9 text-sm text-white placeholder-[#9A8EC2] outline-none focus:border-[#B545F0]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#9A8EC2] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {canEditSelectedRole && (allowBits !== 0 || denyBits !== 0) && (
              <button
                type="button"
                onClick={() => {
                  if (isAdminOrOwner) {
                    setAllowBits(0);
                    setDenyBits(0);
                  } else {
                    const prevAllow = currentRoleOverwrite?.allow_bits ?? 0;
                    const prevDeny = currentRoleOverwrite?.deny_bits ?? 0;
                    const allItems =
                      channel.kind === "voice"
                        ? VOICE_CHANNEL_OVERWRITE_ITEMS
                        : TEXT_CHANNEL_OVERWRITE_ITEMS;
                    let editableMask = 0;
                    for (const item of allItems) {
                      if (canModifyBit(item.bit)) {
                        editableMask |= item.bit;
                      }
                    }
                    setAllowBits(prevAllow & ~editableMask);
                    setDenyBits(prevDeny & ~editableMask);
                  }
                  setSaved(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/25 bg-[#251C38] px-3 py-2 text-xs font-medium text-[#E9E3F5] transition hover:border-[#B545F0] hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Đặt lại tất cả về Kế thừa
              </button>
            )}
          </div>

          {selectedRole && !canEditSelectedRole && (
            <div className="mx-6 mt-4 flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/12 px-4 py-2.5 text-xs text-amber-200">
              <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                {selfTimedOut
                  ? "Bạn đang bị tạm khóa (Timeout) nên không thể chỉnh sửa phân quyền kênh."
                  : !hasBaseManageRoles
                    ? "Bạn cần quyền Quản lý vai trò để chỉnh sửa quyền ghi đè của vai trò trên kênh."
                    : "Vai trò này có thứ bậc ngang hoặc cao hơn vai trò cao nhất của bạn nên chỉ có thể xem."}
              </span>
            </div>
          )}

          {error && (
            <div className="mx-6 mt-4 rounded-lg border border-rose-500/35 bg-rose-500/15 px-4 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
            {loading ? (
              <div className="flex items-center justify-center py-14 text-sm text-[#9A8EC2]">
                <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#B545F0]" />
                Đang tải phân quyền...
              </div>
            ) : filteredSections.length === 0 ? (
              <div className="py-14 text-center text-sm text-[#9A8EC2]">
                Không tìm thấy quyền nào khớp với &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : (
              filteredSections.map((section) => (
                <div key={section.key} className="space-y-2.5">
                  <h3 className="text-xs font-bold tracking-wider text-[#C4B5FD] uppercase">
                    {section.title}
                  </h3>

                  <div className="space-y-2.5">
                    {section.items.map((item) => {
                      const state = getBitState(item.bit);
                      const bitEditable = canModifyBit(item.bit);
                      const lockReason = !canEditSelectedRole
                        ? "Không thể chỉnh sửa vai trò này"
                        : "Bạn không sở hữu quyền này trong kênh";
                      return (
                        <div
                          key={item.bit}
                          title={bitEditable ? undefined : lockReason}
                          className={`flex items-center justify-between gap-4 rounded-xl border border-purple-500/15 bg-[#251C38]/75 px-4 py-3.5 transition ${
                            bitEditable
                              ? "hover:border-purple-500/30"
                              : "opacity-50"
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="flex items-center gap-1.5 text-sm font-semibold text-white">
                              <span>{item.label}</span>
                              {!bitEditable && (
                                <Lock className="h-3.5 w-3.5 shrink-0 text-[#9A8EC2]" />
                              )}
                            </p>
                            <p className="mt-0.5 text-xs leading-relaxed text-[#B4A7D6]">
                              {item.description}
                            </p>
                          </div>

                          <div className="flex shrink-0 overflow-hidden rounded-lg border border-purple-500/20 bg-[#161122]">
                            <button
                              type="button"
                              disabled={!bitEditable}
                              title={bitEditable ? "Từ chối" : lockReason}
                              onClick={() => setBitState(item.bit, "deny")}
                              className={`px-3 py-2 transition disabled:cursor-not-allowed ${
                                state === "deny"
                                  ? "bg-rose-600 text-white"
                                  : "text-[#9A8EC2] hover:bg-[#251C38] hover:text-rose-300"
                              }`}
                            >
                              <X className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              disabled={!bitEditable}
                              title={bitEditable ? "Kế thừa" : lockReason}
                              onClick={() => setBitState(item.bit, "inherit")}
                              className={`border-x border-purple-500/20 px-3 py-2 transition disabled:cursor-not-allowed ${
                                state === "inherit"
                                  ? "bg-[#3C2F57] text-white"
                                  : "text-[#9A8EC2] hover:bg-[#251C38] hover:text-white"
                              }`}
                            >
                              <Slash className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              disabled={!bitEditable}
                              title={bitEditable ? "Cho phép" : lockReason}
                              onClick={() => setBitState(item.bit, "allow")}
                              className={`px-3 py-2 transition disabled:cursor-not-allowed ${
                                state === "allow"
                                  ? "bg-[#23a55a] text-white"
                                  : "text-[#9A8EC2] hover:bg-[#251C38] hover:text-[#23a55a]"
                              }`}
                            >
                              <Check className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-purple-500/15 bg-[#161122] px-6 py-4">
            <div className="text-xs text-[#9A8EC2]">
              {hasUnsavedChanges ? (
                <span className="font-medium text-amber-300">
                  Có thay đổi chưa lưu cho vai trò {selectedRole?.name}
                </span>
              ) : saved ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-[#23a55a]">
                  <Check className="h-4 w-4" />
                  Đã lưu phân quyền cho vai trò {selectedRole?.name}
                </span>
              ) : (
                <span>Thay đổi sẽ áp dụng ngay cho mọi thành viên có vai trò này.</span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {hasUnsavedChanges && (
                <button
                  type="button"
                  onClick={() => {
                    setAllowBits(currentRoleOverwrite?.allow_bits ?? 0);
                    setDenyBits(currentRoleOverwrite?.deny_bits ?? 0);
                    setSaved(false);
                  }}
                  className="rounded-lg border border-purple-500/25 bg-[#251C38] px-3.5 py-2 text-xs font-semibold text-[#E9E3F5] transition hover:text-white"
                >
                  Đặt lại
                </button>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={loading || !selectedRoleId || !canEditSelectedRole}
                className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-5 py-2 text-sm font-semibold text-white shadow-lg transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Lưu phân quyền
              </button>
            </div>
          </div>
        </div>
      </div>

      <ZephordConfirmModal
        open={pendingDiscardAction !== null}
        variant="danger"
        title="Thay đổi chưa lưu"
        description="Bạn có thay đổi chưa lưu, bỏ qua và thoát?"
        confirmLabel="Bỏ qua và tiếp tục"
        cancelLabel="Ở lại chỉnh sửa"
        onCancel={() => setPendingDiscardAction(null)}
        onConfirm={() => {
          const action = pendingDiscardAction;
          setPendingDiscardAction(null);
          setAllowBits(currentRoleOverwrite?.allow_bits ?? 0);
          setDenyBits(currentRoleOverwrite?.deny_bits ?? 0);
          if (!action) return;
          if (action.type === "close") {
            onClose();
          } else if (action.type === "role") {
            setSelectedRoleId(action.roleId);
          }
        }}
      />
    </div>
  );
}
