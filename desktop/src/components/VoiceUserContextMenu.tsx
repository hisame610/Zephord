import {
  ChevronRight,
  HeadphoneOff,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  MoveRight,
  RotateCcw,
  Settings,
  Shield,
  UserCircle2,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  getHighestRolePosition,
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";
import type {
  ChannelPermissionOverwrite,
  Role,
  ServerMember,
  ServerWithChannels,
} from "../types/api";
import { Avatar } from "./Avatar";
import { ZephordSlider } from "./ui/ZephordSlider";

interface VoiceUserContextMenuProps {
  server: ServerWithChannels | null;
  onOpenVoiceSettings: () => void;
}

const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

export function VoiceUserContextMenu({
  server,
  onOpenVoiceSettings,
}: VoiceUserContextMenuProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);

  const menu = useChatStore((s) => s.voiceContextMenu);
  const closeVoiceContextMenu = useChatStore((s) => s.closeVoiceContextMenu);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);
  const openMemberMenu = useChatStore((s) => s.openMemberMenu);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const voicePresenceByChannel = useChatStore((s) => s.voicePresenceByChannel);

  const serverMembers = useChatStore((s) =>
    server ? (s.membersByServer[server.id] ?? EMPTY_MEMBERS) : EMPTY_MEMBERS,
  );
  const serverRoles = useChatStore((s) =>
    server ? (s.rolesByServer[server.id] ?? EMPTY_ROLES) : EMPTY_ROLES,
  );
  const serverOverwrites = useChatStore((s) =>
    server
      ? (s.overwritesByServer[server.id] ?? EMPTY_OVERWRITES)
      : EMPTY_OVERWRITES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);

  const userVolumes = useSettingsStore((s) => s.userVolumes);
  const localMutedUsers = useSettingsStore((s) => s.localMutedUsers);

  const isSelfMuted = useVoiceStore((s) => s.isMuted);
  const isSelfDeafened = useVoiceStore((s) => s.isDeafened);
  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const setParticipantVolume = useVoiceStore((s) => s.setParticipantVolume);
  const setParticipantLocalMuted = useVoiceStore(
    (s) => s.setParticipantLocalMuted,
  );

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );
  const [showMoveChannels, setShowMoveChannels] = useState(false);
  const [busyAction, setBusyAction] = useState<
    "mute" | "deafen" | "move" | null
  >(null);
  const [modError, setModError] = useState<string | null>(null);

  useEffect(() => {
    setShowMoveChannels(false);
    setBusyAction(null);
    setModError(null);
  }, [menu?.userId, menu?.x, menu?.y]);

  const updateMenuPosition = useCallback(() => {
    if (!menu) return;
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = 252;
    const measuredHeight = menuRef.current?.offsetHeight || 280;

    let left = menu.x;
    if (left + width + margin > vw) {
      left = Math.max(margin, menu.x - width);
    }
    left = Math.max(margin, Math.min(vw - width - margin, left));

    let top = menu.y;
    if (top + measuredHeight + margin > vh) {
      top = Math.max(margin, menu.y - measuredHeight);
    }
    top = Math.max(margin, Math.min(vh - measuredHeight - margin, top));

    setCoords({ top, left });
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) {
      setCoords(null);
      return;
    }
    updateMenuPosition();
  }, [menu, showMoveChannels, modError, updateMenuPosition]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      closeVoiceContextMenu();
    };

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeVoiceContextMenu();
      }
    };

    const handleResize = () => closeVoiceContextMenu();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDownCapture, true);
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [closeVoiceContextMenu, menu]);

  const targetMember = useMemo(() => {
    if (!menu) return null;
    return serverMembers.find((m) => m.user_id === menu.userId) ?? null;
  }, [menu, serverMembers]);

  const myMember = useMemo(() => {
    if (!currentUser) return null;
    return serverMembers.find((m) => m.user_id === currentUser.id) ?? null;
  }, [currentUser, serverMembers]);

  const targetVoiceChannelId = useMemo(() => {
    if (!menu || !server) return null;
    for (const ch of server.channels) {
      if (ch.kind !== "voice") continue;
      const list = voicePresenceByChannel[ch.id] ?? [];
      if (list.some((p) => p.user_id === menu.userId)) {
        return ch.id;
      }
    }
    return null;
  }, [menu, server, voicePresenceByChannel]);

  const otherVoiceChannels = useMemo(() => {
    if (!server) return [];
    return server.channels.filter(
      (c) => c.kind === "voice" && c.id !== targetVoiceChannelId,
    );
  }, [server, targetVoiceChannelId]);

  if (!menu) return null;

  const displayName =
    (menu.isLocal ? currentUser?.display_name : undefined) ||
    targetMember?.display_name ||
    menu.displayName;
  const avatarUrl =
    (menu.isLocal ? currentUser?.avatar_url : undefined) ??
    targetMember?.avatar_url ??
    menu.avatarUrl;
  const username =
    (menu.isLocal ? currentUser?.username : undefined) ??
    targetMember?.username ??
    null;

  const isLocallyMuted = !menu.isLocal && Boolean(localMutedUsers[menu.userId]);
  const savedVolume = userVolumes[menu.userId] ?? 100;
  const displayVolume = isLocallyMuted ? 0 : savedVolume;

  const isSelf =
    menu.isLocal || Boolean(currentUser && menu.userId === currentUser.id);
  const targetIsOwner = Boolean(server && menu.userId === server.owner_id);
  const selfTimedOut = isTimedOut(myMember?.timeout_until);
  const isPreviewingThisServer = Boolean(
    server && rolePreview && rolePreview.serverId === server.id,
  );

  const { isEffectiveOwner, basePerms } = resolveEffectiveServerPermissions(
    server,
    currentUser?.id,
    serverRoles,
    rolePreview,
  );
  const targetVoiceChannel =
    server && targetVoiceChannelId
      ? (server.channels.find((c) => c.id === targetVoiceChannelId) ?? null)
      : null;
  const effectiveVoicePerms = targetVoiceChannel
    ? resolveEffectiveChannelPermissions(
        server,
        targetVoiceChannel,
        currentUser?.id,
        serverRoles,
        serverOverwrites,
        rolePreview,
      ).channelPerms
    : basePerms;
  const canAccessTargetVoiceChannel =
    !targetVoiceChannel ||
    isEffectiveOwner ||
    hasPermission(basePerms, PERM.ADMINISTRATOR) ||
    hasPermission(effectiveVoicePerms, PERM.VIEW_CHANNEL);

  const actorHighest = isPreviewingThisServer
    ? getHighestRolePosition([rolePreview!.roleId], serverRoles)
    : getHighestRolePosition(myMember?.role_ids, serverRoles);
  const targetHighest = getHighestRolePosition(
    targetMember?.role_ids,
    serverRoles,
  );
  const outranksTarget =
    isEffectiveOwner || (!targetIsOwner && actorHighest > targetHighest);

  const canModerateVoiceTarget = Boolean(
    server &&
      !isSelf &&
      !selfTimedOut &&
      !targetIsOwner &&
      targetMember &&
      outranksTarget &&
      canAccessTargetVoiceChannel,
  );

  const canMuteMembers = Boolean(
    canModerateVoiceTarget &&
      (isEffectiveOwner ||
        hasPermission(effectiveVoicePerms, PERM.MUTE_MEMBERS)),
  );
  const canDeafenMembers = Boolean(
    canModerateVoiceTarget &&
      (isEffectiveOwner ||
        hasPermission(effectiveVoicePerms, PERM.DEAFEN_MEMBERS)),
  );
  const canMoveMembers = Boolean(
    canModerateVoiceTarget &&
      targetVoiceChannelId &&
      otherVoiceChannels.length > 0 &&
      (isEffectiveOwner ||
        hasPermission(effectiveVoicePerms, PERM.MOVE_MEMBERS)),
  );
  const canOpenModModal = Boolean(
    server &&
      !isSelf &&
      !selfTimedOut &&
      targetMember &&
      !targetIsOwner &&
      outranksTarget &&
      (isEffectiveOwner ||
        hasPermission(basePerms, PERM.MANAGE_ROLES) ||
        hasPermission(basePerms, PERM.TIMEOUT_MEMBERS) ||
        hasPermission(basePerms, PERM.KICK_MEMBERS) ||
        hasPermission(basePerms, PERM.BAN_MEMBERS)),
  );
  const hasVoiceModSection =
    canMuteMembers || canDeafenMembers || canMoveMembers || canOpenModModal;

  const runVoiceModeration = async (
    action: "mute" | "deafen" | "move",
    payload: {
      server_muted?: boolean;
      server_deafened?: boolean;
      move_to_channel_id?: string | null;
    },
  ) => {
    if (!token || !server || busyAction) return;
    setBusyAction(action);
    setModError(null);
    try {
      await api.voiceModeration(token, server.id, menu.userId, payload);
      await loadServerMembers(token, server.id);
      if (payload.move_to_channel_id) {
        closeVoiceContextMenu();
      }
    } catch (err) {
      setModError(
        formatVietnameseError(err, "Không thể thực hiện thao tác quản trị."),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenProfile = () => {
    const rect = menuRef.current?.getBoundingClientRect();
    const anchorRect = rect
      ? {
          top: rect.top,
          left: rect.left,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        }
      : {
          top: menu.y,
          left: menu.x,
          right: menu.x + 1,
          bottom: menu.y + 1,
          width: 1,
          height: 1,
        };
    const uid = menu.userId;
    closeVoiceContextMenu();
    openProfilePopout(uid, anchorRect);
  };

  return createPortal(
    <div
      ref={menuRef}
      data-zephord-context="voice-participant-menu"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{
        position: "fixed",
        top: coords ? coords.top : -9999,
        left: coords ? coords.left : -9999,
        width: 252,
        visibility: coords ? "visible" : "hidden",
      }}
      className="z-[9999] overflow-hidden rounded-xl border border-purple-500/30 bg-[#160f26] p-2.5 text-xs text-[#ede9fe] shadow-[0_18px_48px_rgba(0,0,0,0.78)]"
    >
      {/* Header: Avatar + Display Name */}
      <div className="flex items-center gap-2.5 border-b border-purple-500/15 px-1 pb-2.5">
        <Avatar
          name={displayName}
          avatarUrl={avatarUrl}
          size="sm"
          status={targetMember?.status}
          ringOffsetClass="ring-offset-[#160f26]"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-bold text-white">
            {displayName}
            {menu.isLocal ? " (Bạn)" : ""}
          </div>
          {username && (
            <div className="truncate text-[10px] text-[#9a8ec2]">
              @{username}
            </div>
          )}
        </div>
      </div>

      {/* Other User Controls: Volume 0-200% & Local Mute */}
      {!menu.isLocal && (
        <div className="space-y-2.5 border-b border-purple-500/15 py-2.5 px-1">
          <div
            onDoubleClick={() => setParticipantVolume(menu.userId, 100)}
            title="Nhấp đúp để đưa về 100%"
            className="space-y-1.5"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 font-semibold text-[#c4b5fd]">
                {displayVolume === 0 ? (
                  <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 text-[#e879f9]" />
                )}
                <span>Âm lượng người dùng</span>
              </span>
              <div className="flex items-center gap-1">
                <span
                  className={`font-mono text-[11px] font-bold ${
                    isLocallyMuted
                      ? "text-rose-300"
                      : savedVolume > 100
                        ? "text-amber-300"
                        : "text-[#e879f9]"
                  }`}
                >
                  {displayVolume}%
                </span>
                {(savedVolume !== 100 || isLocallyMuted) && (
                  <button
                    type="button"
                    title="Đặt lại 100%"
                    onClick={() => setParticipantVolume(menu.userId, 100)}
                    className="rounded p-0.5 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <ZephordSlider
              min={0}
              max={200}
              step={1}
              value={displayVolume}
              onChange={(val) => setParticipantVolume(menu.userId, val)}
              title="Kéo để chỉnh âm lượng · Nhấp đúp để đặt lại 100%"
              ariaLabel={`Âm lượng của ${displayName}`}
            />
          </div>

          {/* Local Mute Switch */}
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[#120d1d] px-2.5 py-2">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-white">
                Tắt tiếng người này
              </div>
              <div className="text-[10px] text-[#9a8ec2]">
                Chỉ tắt tiếng ở máy bạn
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isLocallyMuted}
              aria-label="Tắt tiếng người này ở máy bạn"
              onClick={() =>
                setParticipantLocalMuted(menu.userId, !isLocallyMuted)
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${
                isLocallyMuted
                  ? "border-[#d946ef] bg-gradient-to-r from-[#8b3dff] to-[#d946ef]"
                  : "border-purple-500/25 bg-[#1c152b]"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                  isLocallyMuted ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {/* Profile & Self Audio Actions */}
      <div className="space-y-1 pt-2">
        <button
          type="button"
          onClick={handleOpenProfile}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
        >
          <UserCircle2 className="h-3.5 w-3.5 shrink-0 text-[#c4b5fd]" />
          <span>Xem hồ sơ</span>
        </button>

        {menu.isLocal && (
          <>
            <button
              type="button"
              onClick={() => {
                void toggleMute();
                closeVoiceContextMenu();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
            >
              {isSelfMuted ? (
                <Mic className="h-3.5 w-3.5 shrink-0 text-[#23a55a]" />
              ) : (
                <MicOff className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              )}
              <span>{isSelfMuted ? "Mở Micro" : "Tắt Micro"}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void toggleDeafen();
                closeVoiceContextMenu();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
            >
              {isSelfDeafened ? (
                <Headphones className="h-3.5 w-3.5 shrink-0 text-[#23a55a]" />
              ) : (
                <HeadphoneOff className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              )}
              <span>{isSelfDeafened ? "Mở Tai nghe" : "Tắt Tai nghe"}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                closeVoiceContextMenu();
                onOpenVoiceSettings();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
            >
              <Settings className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
              <span>Cài đặt Giọng nói &amp; Âm thanh</span>
            </button>
          </>
        )}
      </div>

      {/* Server Voice Moderation (only if permitted) */}
      {hasVoiceModSection && targetMember && (
        <div className="mt-2 space-y-1 border-t border-purple-500/15 pt-2">
          <div className="px-2 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-[#9a8ec2]">
            Quản trị phòng thoại
          </div>

          {canMuteMembers && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runVoiceModeration("mute", {
                  server_muted: !targetMember.server_muted,
                })
              }
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
            >
              <span className="flex items-center gap-2">
                {targetMember.server_muted ? (
                  <Mic className="h-3.5 w-3.5 shrink-0 text-[#23a55a]" />
                ) : (
                  <MicOff className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                )}
                <span>
                  {targetMember.server_muted
                    ? "Bỏ tắt mic máy chủ"
                    : "Tắt mic máy chủ"}
                </span>
              </span>
              {busyAction === "mute" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
            </button>
          )}

          {canDeafenMembers && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runVoiceModeration("deafen", {
                  server_deafened: !targetMember.server_deafened,
                })
              }
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
            >
              <span className="flex items-center gap-2">
                <HeadphoneOff
                  className={`h-3.5 w-3.5 shrink-0 ${
                    targetMember.server_deafened
                      ? "text-[#23a55a]"
                      : "text-rose-400"
                  }`}
                />
                <span>
                  {targetMember.server_deafened
                    ? "Bỏ tắt loa máy chủ"
                    : "Tắt loa máy chủ"}
                </span>
              </span>
              {busyAction === "deafen" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
            </button>
          )}

          {canMoveMembers && (
            <div>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setShowMoveChannels((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
              >
                <span className="flex items-center gap-2">
                  <MoveRight className="h-3.5 w-3.5 shrink-0 text-[#c4b5fd]" />
                  <span>Di chuyển kênh thoại</span>
                </span>
                {busyAction === "move" ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#9a8ec2]" />
                ) : (
                  <ChevronRight
                    className={`h-3.5 w-3.5 text-[#9a8ec2] transition-transform ${
                      showMoveChannels ? "rotate-90" : ""
                    }`}
                  />
                )}
              </button>

              {showMoveChannels && (
                <div className="mt-1 space-y-0.5 rounded-lg bg-[#120d1d] p-1">
                  {otherVoiceChannels.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runVoiceModeration("move", {
                          move_to_channel_id: ch.id,
                        })
                      }
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
                    >
                      <Volume2 className="h-3 w-3 shrink-0" />
                      <span className="truncate">{ch.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {canOpenModModal && (
            <button
              type="button"
              onClick={() => {
                const uid = menu.userId;
                closeVoiceContextMenu();
                openMemberMenu(uid);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span>Kiểm duyệt &amp; Vai trò...</span>
            </button>
          )}

          {modError && (
            <div className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-300">
              {modError}
            </div>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
