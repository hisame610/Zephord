import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  Ban,
  Clock,
  HeadphoneOff,
  Loader2,
  Mic,
  MicOff,
  MoveRight,
  Pencil,
  Shield,
  UserMinus,
  Volume2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  getHighestRolePosition,
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";
import type {
  ChannelPermissionOverwrite,
  Role,
  ServerMember,
  ServerWithChannels,
} from "../types/api";
import { Avatar } from "./Avatar";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";
import { ZephordSlider } from "./ui/ZephordSlider";

const EditNicknameModal = lazy(() => import("./EditNicknameModal"));

interface MemberActionMenuProps {
  server: ServerWithChannels;
}

const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

export function MemberActionMenu({ server }: MemberActionMenuProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const inspectedMemberUserId = useChatStore((s) => s.inspectedMemberUserId);
  const closeMemberMenu = useChatStore((s) => s.closeMemberMenu);
  const members = useChatStore(
    (s) => s.membersByServer[server.id] ?? EMPTY_MEMBERS,
  );
  const roles = useChatStore(
    (s) => s.rolesByServer[server.id] ?? EMPTY_ROLES,
  );
  const overwrites = useChatStore(
    (s) => s.overwritesByServer[server.id] ?? EMPTY_OVERWRITES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);
  const voicePresenceByChannel = useChatStore((s) => s.voicePresenceByChannel);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const loadServers = useChatStore((s) => s.loadServers);
  const voiceActiveChannelId = useVoiceStore((s) => s.activeChannelId);
  const setParticipantVolume = useVoiceStore((s) => s.setParticipantVolume);
  const userVolumes = useSettingsStore((s) => s.userVolumes);

  const [reason, setReason] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<"kick" | "ban" | null>(
    null,
  );
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false);

  useEffect(() => {
    setNicknameModalOpen(false);
  }, [inspectedMemberUserId]);

  useEffect(() => {
    if (!inspectedMemberUserId || confirmAction || nicknameModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeMemberMenu();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [inspectedMemberUserId, confirmAction, nicknameModalOpen, closeMemberMenu]);

  const target = useMemo(
    () =>
      inspectedMemberUserId
        ? members.find((m) => m.user_id === inspectedMemberUserId) ?? null
        : null,
    [members, inspectedMemberUserId],
  );

  const myMember = useMemo(
    () => members.find((m) => m.user_id === currentUser?.id) ?? null,
    [members, currentUser?.id],
  );

  const rolesMap = useMemo(() => {
    const map = new Map<string, Role>();
    for (const r of roles) map.set(r.id, r);
    return map;
  }, [roles]);

  const targetVoiceChannelId = useMemo(() => {
    if (!target) return null;
    for (const ch of server.channels) {
      if (ch.kind !== "voice") continue;
      const list = voicePresenceByChannel[ch.id] ?? [];
      if (list.some((p) => p.user_id === target.user_id)) {
        return ch.id;
      }
    }
    return null;
  }, [target, server.channels, voicePresenceByChannel]);

  if (!inspectedMemberUserId || !target) return null;

  const isSelf = currentUser?.id === target.user_id;
  const targetIsOwner = target.user_id === server.owner_id;
  const selfTimedOut = isTimedOut(myMember?.timeout_until);
  const isPreviewing = Boolean(
    rolePreview && rolePreview.serverId === server.id,
  );
  const { isEffectiveOwner, basePerms } = resolveEffectiveServerPermissions(
    server,
    currentUser?.id,
    roles,
    rolePreview,
  );

  const targetVoiceChannel = targetVoiceChannelId
    ? (server.channels.find((c) => c.id === targetVoiceChannelId) ?? null)
    : null;
  const effectiveVoicePerms = targetVoiceChannel
    ? resolveEffectiveChannelPermissions(
        server,
        targetVoiceChannel,
        currentUser?.id,
        roles,
        overwrites,
        rolePreview,
      ).channelPerms
    : basePerms;
  const canAccessTargetVoiceChannel =
    !targetVoiceChannel ||
    isEffectiveOwner ||
    hasPermission(basePerms, PERM.ADMINISTRATOR) ||
    hasPermission(effectiveVoicePerms, PERM.VIEW_CHANNEL);

  const actorHighest = isPreviewing
    ? getHighestRolePosition([rolePreview!.roleId], roles)
    : getHighestRolePosition(myMember?.role_ids, roles);
  const targetHighest = getHighestRolePosition(target.role_ids, roles);
  const outranksTarget =
    isEffectiveOwner || (!targetIsOwner && actorHighest > targetHighest);

  const canManageRoles =
    !selfTimedOut &&
    (isEffectiveOwner || hasPermission(basePerms, PERM.MANAGE_ROLES)) &&
    !targetIsOwner &&
    (isSelf || outranksTarget);
  const canEditNickname = isSelf
    ? !selfTimedOut
    : !selfTimedOut &&
      !targetIsOwner &&
      outranksTarget &&
      (isEffectiveOwner ||
        hasPermission(basePerms, PERM.ADMINISTRATOR) ||
        hasPermission(basePerms, PERM.MANAGE_SERVER) ||
        hasPermission(basePerms, PERM.TIMEOUT_MEMBERS));
  const canTimeout =
    !isSelf &&
    !selfTimedOut &&
    outranksTarget &&
    (isEffectiveOwner || hasPermission(basePerms, PERM.TIMEOUT_MEMBERS));
  const canKick =
    !isSelf &&
    !selfTimedOut &&
    outranksTarget &&
    (isEffectiveOwner || hasPermission(basePerms, PERM.KICK_MEMBERS));
  const canBan =
    !isSelf &&
    !selfTimedOut &&
    outranksTarget &&
    (isEffectiveOwner || hasPermission(basePerms, PERM.BAN_MEMBERS));
  const canMuteMembers =
    !isSelf &&
    !selfTimedOut &&
    !targetIsOwner &&
    outranksTarget &&
    canAccessTargetVoiceChannel &&
    (isEffectiveOwner ||
      hasPermission(effectiveVoicePerms, PERM.MUTE_MEMBERS));
  const canDeafenMembers =
    !isSelf &&
    !selfTimedOut &&
    !targetIsOwner &&
    outranksTarget &&
    canAccessTargetVoiceChannel &&
    (isEffectiveOwner ||
      hasPermission(effectiveVoicePerms, PERM.DEAFEN_MEMBERS));
  const canMoveMembers =
    !isSelf &&
    !selfTimedOut &&
    !targetIsOwner &&
    outranksTarget &&
    canAccessTargetVoiceChannel &&
    targetVoiceChannelId !== null &&
    (isEffectiveOwner ||
      hasPermission(effectiveVoicePerms, PERM.MOVE_MEMBERS));

  const assignableRoles = roles.filter(
    (r) =>
      !r.is_default &&
      (isEffectiveOwner ||
        (r.position < actorHighest &&
          (hasPermission(basePerms, PERM.ADMINISTRATOR) ||
            (r.permissions & ~basePerms) === 0))),
  );
  const targetAssignedRoles = target.role_ids
    .map((id) => rolesMap.get(id))
    .filter((r): r is Role => Boolean(r));
  const targetTimedOut = isTimedOut(target.timeout_until);
  const voiceChannels = server.channels.filter((c) => c.kind === "voice");

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (!token || busyAction) return;
    setBusyAction(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Thao tác thất bại");
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleRole = (roleId: string) =>
    runAction(`role:${roleId}`, async () => {
      if (!token) return;
      const has = target.role_ids.includes(roleId);
      const next = has
        ? target.role_ids.filter((id) => id !== roleId)
        : [...target.role_ids, roleId];
      await api.setMemberRoles(token, server.id, target.user_id, next);
      await loadServerMembers(token, server.id);
      if (isSelf) {
        await loadServers(token);
      }
    });

  const handleTimeout = (durationSeconds: number | null) =>
    runAction(`timeout:${durationSeconds ?? "clear"}`, async () => {
      if (!token) return;
      await api.timeoutMember(
        token,
        server.id,
        target.user_id,
        durationSeconds,
      );
      await loadServerMembers(token, server.id);
    });

  const handleVoiceMod = (payload: {
    server_muted?: boolean;
    server_deafened?: boolean;
    move_to_channel_id?: string | null;
  }) =>
    runAction("voice", async () => {
      if (!token) return;
      await api.voiceModeration(token, server.id, target.user_id, payload);
      await loadServerMembers(token, server.id);
    });

  const handleKick = async () => {
    await runAction("kick", async () => {
      if (!token) return;
      await api.kickMember(
        token,
        server.id,
        target.user_id,
        reason.trim() || null,
      );
      await loadServerMembers(token, server.id);
      setConfirmAction(null);
      closeMemberMenu();
    });
  };

  const handleBan = async () => {
    await runAction("ban", async () => {
      if (!token) return;
      await api.banMember(
        token,
        server.id,
        target.user_id,
        reason.trim() || null,
      );
      await loadServerMembers(token, server.id);
      setConfirmAction(null);
      closeMemberMenu();
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={closeMemberMenu}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-xl border border-[#3f4147] bg-[#2b2d31] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header / Member Profile */}
        <div className="flex items-start justify-between border-b border-[#1f2023] bg-[#232428] p-4">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar
              name={getMemberDisplayName(target)}
              avatarUrl={target.avatar_url}
              status={target.status}
              size="lg"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p
                  className="truncate text-base font-bold"
                  style={{ color: target.role_color ?? "#ffffff" }}
                >
                  {getMemberDisplayName(target)}
                </p>
                {targetIsOwner && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                    Chủ Server
                  </span>
                )}
              </div>
              <p className="truncate text-xs text-[#949ba4]">
                @{target.username}
              </p>

              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {targetTimedOut && (
                  <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    <Clock className="h-3 w-3" />
                    Đang bị tạm khóa
                  </span>
                )}
                {target.server_muted && (
                  <span className="inline-flex items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                    <MicOff className="h-3 w-3" />
                    Tắt mic máy chủ
                  </span>
                )}
                {target.server_deafened && (
                  <span className="inline-flex items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                    <HeadphoneOff className="h-3 w-3" />
                    Tắt loa máy chủ
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={closeMemberMenu}
            className="rounded-md p-1 text-[#949ba4] transition hover:bg-[#3f4147] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-4">
          {error && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {canEditNickname && (
            <div className="flex items-center justify-between rounded-lg border border-purple-500/20 bg-[#232428] px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">
                  Biệt danh máy chủ
                </div>
                <div className="truncate text-[11px] text-[#949ba4]">
                  {target.nickname?.trim()
                    ? `Hiện tại: ${target.nickname.trim()}`
                    : `Đang dùng tên gốc (${target.display_name || target.username})`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNicknameModalOpen(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-purple-500/30 bg-[#1b122b] px-2.5 py-1.5 text-xs font-semibold text-[#e9e3f5] transition hover:bg-purple-500/20 hover:text-white"
              >
                <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
                Đổi biệt danh
              </button>
            </div>
          )}

          {/* Assigned Roles Display / Editor */}
          <div>
            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
              <Shield className="h-3.5 w-3.5" />
              Vai trò
            </p>
            {canManageRoles ? (
              assignableRoles.length === 0 ? (
                <p className="text-xs text-[#80848e]">
                  Chưa có vai trò tùy chỉnh nào thấp hơn bạn.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {assignableRoles.map((role) => {
                    const active = target.role_ids.includes(role.id);
                    return (
                      <button
                        key={role.id}
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleToggleRole(role.id)}
                        className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                          active
                            ? "border-[#d946ef] bg-[#b545f0]/20 text-white"
                            : "border-purple-500/20 bg-[#161122] text-[#c4b5fd] hover:border-purple-400/50"
                        }`}
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: role.color ?? "#99aab5" }}
                        />
                        {role.name}
                        <span className="text-[10px] opacity-80">
                          {active ? "✓" : "+"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )
            ) : targetAssignedRoles.length === 0 ? (
              <p className="text-xs text-[#80848e]">Không có vai trò riêng</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {targetAssignedRoles.map((role) => (
                  <span
                    key={role.id}
                    className="flex items-center gap-1.5 rounded-md border border-[#3f4147] bg-[#1e1f22] px-2.5 py-1 text-xs font-medium text-[#dcddde]"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: role.color ?? "#99aab5" }}
                    />
                    {role.name}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Voice Volume Boost (0% - 200%) */}
          {!isSelf &&
            targetVoiceChannelId !== null &&
            targetVoiceChannelId === voiceActiveChannelId && (
              <div className="border-t border-[#3f4147]/70 pt-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
                  <span className="flex items-center gap-1.5">
                    <Volume2 className="h-3.5 w-3.5" />
                    Âm lượng cá nhân
                  </span>
                  <span
                    className={
                      (userVolumes[target.user_id] ?? 100) > 100
                        ? "text-amber-300"
                        : "text-white"
                    }
                  >
                    {userVolumes[target.user_id] ?? 100}%
                  </span>
                </div>
                <ZephordSlider
                  min={0}
                  max={200}
                  value={userVolumes[target.user_id] ?? 100}
                  onChange={(val) =>
                    setParticipantVolume(target.user_id, val)
                  }
                  ariaLabel={`Âm lượng cá nhân của ${target.display_name}`}
                />
              </div>
            )}

          {/* Timeout Actions */}
          {canTimeout && (
            <div className="border-t border-[#3f4147]/70 pt-3">
              <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
                <Clock className="h-3.5 w-3.5" />
                Tạm khóa thành viên
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleTimeout(60)}
                  className="rounded-md bg-[#383a40] px-2.5 py-1.5 text-xs font-medium text-[#dcddde] hover:bg-amber-500/20 hover:text-amber-300"
                >
                  1 phút
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleTimeout(300)}
                  className="rounded-md bg-[#383a40] px-2.5 py-1.5 text-xs font-medium text-[#dcddde] hover:bg-amber-500/20 hover:text-amber-300"
                >
                  5 phút
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleTimeout(3600)}
                  className="rounded-md bg-[#383a40] px-2.5 py-1.5 text-xs font-medium text-[#dcddde] hover:bg-amber-500/20 hover:text-amber-300"
                >
                  1 giờ
                </button>
                {targetTimedOut && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleTimeout(null)}
                    className="rounded-md bg-[#23a55a]/20 px-2.5 py-1.5 text-xs font-semibold text-[#23a55a] hover:bg-[#23a55a]/30"
                  >
                    Gỡ tạm khóa
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Voice Moderation */}
          {(canMuteMembers || canDeafenMembers || canMoveMembers) && (
            <div className="space-y-2.5 border-t border-[#3f4147]/70 pt-3">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
                <Volume2 className="h-3.5 w-3.5" />
                Kiểm duyệt phòng thoại
              </p>

              {(canMuteMembers || canDeafenMembers) && (
                <div className="grid grid-cols-2 gap-2">
                  {canMuteMembers && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        handleVoiceMod({ server_muted: !target.server_muted })
                      }
                      className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                        target.server_muted
                          ? "bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                          : "bg-[#383a40] text-[#dcddde] hover:bg-[#4e5058]"
                      }`}
                    >
                      {target.server_muted ? (
                        <>
                          <Mic className="h-3.5 w-3.5" />
                          Bỏ tắt mic máy chủ
                        </>
                      ) : (
                        <>
                          <MicOff className="h-3.5 w-3.5" />
                          Tắt mic máy chủ
                        </>
                      )}
                    </button>
                  )}

                  {canDeafenMembers && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        handleVoiceMod({
                          server_deafened: !target.server_deafened,
                        })
                      }
                      className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                        target.server_deafened
                          ? "bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                          : "bg-[#383a40] text-[#dcddde] hover:bg-[#4e5058]"
                      }`}
                    >
                      <HeadphoneOff className="h-3.5 w-3.5" />
                      {target.server_deafened
                        ? "Bỏ tắt loa máy chủ"
                        : "Tắt loa máy chủ"}
                    </button>
                  )}
                </div>
              )}

              {canMoveMembers && voiceChannels.length > 1 && (
                <div>
                  <p className="mb-1.5 flex items-center gap-1 text-xs text-[#b5bac1]">
                    <MoveRight className="h-3.5 w-3.5" />
                    Kéo sang phòng Voice khác:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {voiceChannels
                      .filter((c) => c.id !== targetVoiceChannelId)
                      .map((ch) => (
                        <button
                          key={ch.id}
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            handleVoiceMod({ move_to_channel_id: ch.id })
                          }
                          className="flex items-center gap-1 rounded-md bg-[#251c38] px-2.5 py-1 text-xs text-[#ede9fe] hover:bg-[var(--zp-accent)] hover:text-white"
                        >
                          <Volume2 className="h-3 w-3" />
                          {ch.name}
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Kick / Ban */}
          {(canKick || canBan) && (
            <div className="space-y-2.5 border-t border-[#3f4147]/70 pt-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-rose-300">
                Xử lý vi phạm
              </p>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Lý do đuổi / cấm (không bắt buộc)..."
                className="w-full rounded-md border border-[#1f2023] bg-[#1e1f22] px-3 py-1.5 text-xs text-white placeholder-[#72767d] outline-none focus:border-rose-500"
              />
              <div className="flex gap-2">
                {canKick && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setConfirmAction("kick")}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    {busyAction === "kick" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UserMinus className="h-3.5 w-3.5" />
                    )}
                    Đuổi khỏi máy chủ
                  </button>
                )}
                {canBan && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setConfirmAction("ban")}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {busyAction === "ban" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Ban className="h-3.5 w-3.5" />
                    )}
                    Cấm vĩnh viễn
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <ZephordConfirmModal
        open={confirmAction !== null}
        variant="danger"
        loading={busyAction === "kick" || busyAction === "ban"}
        title={
          confirmAction === "ban"
            ? `Cấm vĩnh viễn ${target.display_name || target.username}?`
            : `Đuổi ${target.display_name || target.username} khỏi máy chủ?`
        }
        description={
          confirmAction === "ban"
            ? `Thành viên này sẽ bị đuổi và không thể tham gia lại ${server.name} cho đến khi được gỡ cấm.`
            : `Thành viên này sẽ bị đuổi khỏi ${server.name}, nhưng vẫn có thể tham gia lại nếu có lời mời.`
        }
        confirmLabel={
          confirmAction === "ban" ? "Cấm vĩnh viễn" : "Đuổi khỏi máy chủ"
        }
        onCancel={() => {
          if (busyAction === null) setConfirmAction(null);
        }}
        onConfirm={() => {
          if (confirmAction === "ban") {
            void handleBan();
          } else if (confirmAction === "kick") {
            void handleKick();
          }
        }}
      />

      {nicknameModalOpen && (
        <Suspense fallback={null}>
          <EditNicknameModal
            open={nicknameModalOpen}
            serverId={server.id}
            targetId={isSelf ? "@me" : target.user_id}
            targetOriginalName={target.display_name || target.username}
            currentNickname={target.nickname ?? null}
            onClose={() => setNicknameModalOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
