import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  BellOff,
  Hash,
  HeadphoneOff,
  Lock,
  MessageSquare,
  MicOff,
  Plus,
  RotateCcw,
  Settings,
  UserPlus,
  Volume2,
} from "lucide-react";
import {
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
  Channel,
  ChannelKind,
  ChannelPermissionOverwrite,
  Role,
  ServerMember,
  VoiceParticipantState,
  VoicePresenceState,
} from "../types/api";
import { Avatar } from "./Avatar";
import { UserPanel } from "./UserPanel";

interface ChannelSidebarProps {
  onOpenCreateChannel: (kind: ChannelKind) => void;
  onOpenInvite: () => void;
  onOpenServerSettings: () => void;
  onOpenChannelPermissions: (channel: Channel) => void;
}

const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_VOICE_PRESENCE: VoicePresenceState[] = [];
const EMPTY_VOICE_PARTICIPANTS: VoiceParticipantState[] = [];
const EMPTY_LK_MAP = new Map<string, VoiceParticipantState>();

interface MergedVoiceMember {
  userId: string;
  name: string;
  avatarUrl: string | null;
  roleColor: string | null;
  isLocal: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  isDeafened: boolean;
  isScreenSharing: boolean;
  volume: number;
  inLiveKitRoom: boolean;
}

interface TextChannelRowProps {
  channel: Channel;
  isActive: boolean;
  mentionCount: number;
  canManageChannelPerms: boolean;
  onSelectTextChannel: (channelId: string) => void;
  onOpenChannelPermissions: (channel: Channel) => void;
  onToggleMute: (channelId: string, nextMuted: boolean) => void;
}

const TextChannelRow = memo(function TextChannelRow({
  channel,
  isActive,
  mentionCount,
  canManageChannelPerms,
  onSelectTextChannel,
  onOpenChannelPermissions,
  onToggleMute,
}: TextChannelRowProps) {
  const unreadCount = isActive ? 0 : channel.unread_count;
  const effectiveMentionCount = isActive ? 0 : mentionCount;
  const hasUnread = unreadCount > 0 && !channel.muted;

  return (
    <div
      className={`group relative flex items-center justify-between rounded-md transition ${
        isActive
          ? "bg-[#404249] text-white"
          : hasUnread
            ? "text-white hover:bg-[#35373c]"
            : channel.muted
              ? "text-[#6d6f78] hover:bg-[#35373c] hover:text-[#949ba4]"
              : "text-[#949ba4] hover:bg-[#35373c] hover:text-[#dbdee1]"
      }`}
    >
      {hasUnread && (
        <span className="absolute -left-2 h-2 w-1 rounded-r-full bg-white" />
      )}

      <button
        type="button"
        onClick={() => onSelectTextChannel(channel.id)}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm font-medium"
      >
        <Hash className="h-4 w-4 shrink-0 text-[#80848e]" />
        <span className={`truncate ${hasUnread ? "font-semibold" : ""}`}>
          {channel.name}
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
        {canManageChannelPerms && (
          <button
            type="button"
            title="Phân quyền kênh"
            onClick={(e) => {
              e.stopPropagation();
              onOpenChannelPermissions(channel);
            }}
            className="hidden rounded p-1 text-[#949ba4] transition hover:bg-[#4e5058] hover:text-white group-hover:block"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          title={channel.muted ? "Bật thông báo kênh" : "Tắt thông báo kênh"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMute(channel.id, !channel.muted);
          }}
          className={`rounded p-1 transition hover:bg-[#4e5058] hover:text-white ${
            channel.muted
              ? "text-[#6d6f78]"
              : "hidden text-[#949ba4] group-hover:block"
          }`}
        >
          {channel.muted ? (
            <BellOff className="h-3.5 w-3.5" />
          ) : (
            <Bell className="h-3.5 w-3.5" />
          )}
        </button>

        {effectiveMentionCount > 0 ? (
          <span className="min-w-[18px] rounded-full bg-rose-500 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white">
            {effectiveMentionCount > 99 ? "99+" : effectiveMentionCount}
          </span>
        ) : hasUnread ? (
          <span className="min-w-[18px] rounded-full bg-[#dbdee1] px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-[#1e1f22]">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </div>
    </div>
  );
});

interface VoiceChannelRowProps {
  channel: Channel;
  isConnectedHere: boolean;
  isChatActive: boolean;
  canConnectVoice: boolean;
  canSpeakVoice: boolean;
  canStreamVideo: boolean;
  canUseSoundboard: boolean;
  canManageChannelPerms: boolean;
  selfTimedOut: boolean;
  mentionCount: number;
  voiceVideoCount: number;
  currentUserId: string | null;
  currentUserAvatarUrl: string | null;
  wsPresence: VoicePresenceState[];
  voiceParticipants: VoiceParticipantState[];
  livekitByIdentity: Map<string, VoiceParticipantState>;
  serverMemberMap: Map<string, ServerMember>;
  onJoinVoice: (
    channel: Channel,
    perms: {
      canSpeak: boolean;
      canStream: boolean;
      canUseSoundboard: boolean;
    },
  ) => void;
  onOpenVoiceStage: () => void;
  onOpenChannelChat: (channelId: string) => void;
  onOpenChannelPermissions: (channel: Channel) => void;
  onOpenMemberMenu: (userId: string) => void;
  onSetParticipantVolume: (userId: string, volume: number) => void;
  onOpenVoiceContextMenu: (menu: {
    userId: string;
    name: string;
    isLocal: boolean;
    x: number;
    y: number;
  }) => void;
}

const VoiceChannelRow = memo(function VoiceChannelRow({
  channel,
  isConnectedHere,
  isChatActive,
  canConnectVoice,
  canSpeakVoice,
  canStreamVideo,
  canUseSoundboard,
  canManageChannelPerms,
  selfTimedOut,
  mentionCount,
  voiceVideoCount,
  currentUserId,
  currentUserAvatarUrl,
  wsPresence,
  voiceParticipants,
  livekitByIdentity,
  serverMemberMap,
  onJoinVoice,
  onOpenVoiceStage,
  onOpenChannelChat,
  onOpenChannelPermissions,
  onOpenMemberMenu,
  onSetParticipantVolume,
  onOpenVoiceContextMenu,
}: VoiceChannelRowProps) {
  const unreadCount = isChatActive ? 0 : channel.unread_count;
  const effectiveMentionCount = isChatActive ? 0 : mentionCount;
  const hasUnread = unreadCount > 0 && !channel.muted;

  const mergedMembers = useMemo<MergedVoiceMember[]>(() => {
    const members: MergedVoiceMember[] = [];
    const seenIds = new Set<string>();

    for (const item of wsPresence) {
      const lk = isConnectedHere
        ? livekitByIdentity.get(item.user_id)
        : undefined;
      seenIds.add(item.user_id);
      const isLocal = item.user_id === currentUserId;
      const memberInfo = serverMemberMap.get(item.user_id);
      const resolvedAvatar =
        (isLocal ? currentUserAvatarUrl : undefined) ??
        item.avatar_url ??
        memberInfo?.avatar_url ??
        null;
      members.push({
        userId: item.user_id,
        name: item.display_name || item.username,
        avatarUrl: resolvedAvatar,
        roleColor: memberInfo?.role_color ?? null,
        isLocal,
        isSpeaking: lk?.isSpeaking ?? false,
        isMuted: lk ? lk.isMuted : item.muted,
        isDeafened: item.deafened,
        isScreenSharing: lk?.isScreenSharing ?? false,
        volume: lk?.volume ?? 100,
        inLiveKitRoom: Boolean(lk),
      });
    }

    if (isConnectedHere) {
      for (const lk of voiceParticipants) {
        if (seenIds.has(lk.identity)) continue;
        const memberInfo = serverMemberMap.get(lk.identity);
        const resolvedAvatar =
          (lk.isLocal ? currentUserAvatarUrl : undefined) ??
          memberInfo?.avatar_url ??
          null;
        members.push({
          userId: lk.identity,
          name: lk.name,
          avatarUrl: resolvedAvatar,
          roleColor: memberInfo?.role_color ?? null,
          isLocal: lk.isLocal,
          isSpeaking: lk.isSpeaking,
          isMuted: lk.isMuted,
          isDeafened: false,
          isScreenSharing: lk.isScreenSharing,
          volume: lk.volume,
          inLiveKitRoom: true,
        });
      }
    }

    return members;
  }, [
    wsPresence,
    isConnectedHere,
    livekitByIdentity,
    currentUserId,
    currentUserAvatarUrl,
    serverMemberMap,
    voiceParticipants,
  ]);

  return (
    <div>
      <div className="group flex items-center justify-between gap-1 rounded-md transition hover:bg-[#35373c]">
        <button
          type="button"
          onClick={() => {
            if (isConnectedHere) {
              if (voiceVideoCount > 0) {
                onOpenVoiceStage();
              }
              return;
            }
            if (!canConnectVoice) {
              useVoiceStore.setState({
                error: selfTimedOut
                  ? "Bạn đang bị Timeout nên tạm thời không thể vào phòng Voice."
                  : "Bạn không có quyền kết nối vào kênh thoại này.",
              });
              return;
            }
            onJoinVoice(channel, {
              canSpeak: canSpeakVoice,
              canStream: canStreamVideo,
              canUseSoundboard,
            });
          }}
          className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm font-medium transition ${
            isConnectedHere
              ? "bg-[#404249] text-white"
              : !canConnectVoice
                ? "cursor-not-allowed text-[#6d6f78]"
                : "text-[#949ba4] hover:text-[#dbdee1]"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {!canConnectVoice ? (
              <Lock className="h-4 w-4 shrink-0 text-[#6d6f78]" />
            ) : (
              <Volume2
                className={`h-4 w-4 shrink-0 ${
                  isConnectedHere ? "text-[#23a55a]" : "text-[#80848e]"
                }`}
              />
            )}
            <span className="truncate">{channel.name}</span>
          </div>
          {mergedMembers.length > 0 && (
            <span className="shrink-0 rounded bg-[#1e1f22] px-1.5 py-0.5 text-[10px] font-semibold text-[#b5bac1]">
              {mergedMembers.length}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-0.5 pr-1">
          <button
            type="button"
            title={`Mở chat phòng thoại ${channel.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenChannelChat(channel.id);
            }}
            className={`relative rounded p-1 transition hover:bg-[#4e5058] ${
              isChatActive
                ? "flex bg-[#5865f2] text-white"
                : hasUnread || effectiveMentionCount > 0
                  ? "flex text-white"
                  : "hidden text-[#949ba4] hover:text-white group-hover:flex"
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            {(effectiveMentionCount > 0 || (hasUnread && !isChatActive)) && (
              <span
                className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ${
                  effectiveMentionCount > 0 ? "bg-rose-500" : "bg-white"
                }`}
              />
            )}
          </button>

          {canManageChannelPerms && (
            <button
              type="button"
              title="Phân quyền kênh thoại"
              onClick={(e) => {
                e.stopPropagation();
                onOpenChannelPermissions(channel);
              }}
              className="hidden rounded p-1 text-[#949ba4] transition hover:bg-[#4e5058] hover:text-white group-hover:block"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {mergedMembers.length > 0 && (
        <div className="mt-1 space-y-1.5 pl-6 pr-1">
          {mergedMembers.map((member) => (
            <div
              key={member.userId}
              data-zephord-contextmenu="true"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpenVoiceContextMenu({
                  userId: member.userId,
                  name: member.name,
                  isLocal: member.isLocal,
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
              className="rounded-md px-1.5 py-1 hover:bg-[#35373c]/60"
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenMemberMenu(member.userId)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <Avatar
                    name={member.name}
                    avatarUrl={member.avatarUrl}
                    size="xs"
                    speaking={member.isSpeaking}
                  />
                  <span
                    className={`truncate text-xs ${
                      member.isSpeaking
                        ? "font-semibold text-white"
                        : "text-[#b5bac1]"
                    }`}
                    style={
                      !member.isSpeaking && member.roleColor
                        ? { color: member.roleColor }
                        : undefined
                    }
                  >
                    {member.name}
                    {member.isLocal ? " (Bạn)" : ""}
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  {member.isScreenSharing && (
                    <span className="rounded bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-1.5 py-0.5 text-[9px] font-bold leading-none text-white">
                      TRỰC TIẾP
                    </span>
                  )}
                  {(member.isMuted || member.isDeafened) && (
                    <MicOff className="h-3.5 w-3.5 text-rose-400" />
                  )}
                  {member.isDeafened && (
                    <HeadphoneOff className="h-3.5 w-3.5 text-rose-400" />
                  )}
                </div>
              </div>

              {isConnectedHere && !member.isLocal && member.inLiveKitRoom && (
                <div className="mt-1 flex items-center gap-2 pl-8">
                  <input
                    type="range"
                    min={0}
                    max={200}
                    value={member.volume}
                    onChange={(e) =>
                      onSetParticipantVolume(
                        member.userId,
                        Number(e.target.value),
                      )
                    }
                    title={`Âm lượng: ${member.volume}% (tối đa 200%)`}
                    className="h-1 flex-1 cursor-pointer accent-[#5865f2]"
                  />
                  <span
                    className={`w-8 text-right text-[10px] ${
                      member.volume > 100
                        ? "font-semibold text-amber-300"
                        : "text-[#949ba4]"
                    }`}
                  >
                    {member.volume}%
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export function ChannelSidebar({
  onOpenCreateChannel,
  onOpenInvite,
  onOpenServerSettings,
  onOpenChannelPermissions,
}: ChannelSidebarProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentUserAvatarUrl = useAuthStore((s) => s.user?.avatar_url ?? null);

  const servers = useChatStore((s) => s.servers);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const activeChannelId = useChatStore((s) => s.activeChannelId);
  const activeServerMembers = useChatStore((s) =>
    s.activeServerId
      ? (s.membersByServer[s.activeServerId] ?? EMPTY_MEMBERS)
      : EMPTY_MEMBERS,
  );
  const activeRoles = useChatStore((s) =>
    s.activeServerId
      ? (s.rolesByServer[s.activeServerId] ?? EMPTY_ROLES)
      : EMPTY_ROLES,
  );
  const activeOverwrites = useChatStore((s) =>
    s.activeServerId
      ? (s.overwritesByServer[s.activeServerId] ?? EMPTY_OVERWRITES)
      : EMPTY_OVERWRITES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);
  const mentionCountByChannel = useChatStore((s) => s.mentionCountByChannel);
  const voicePresenceByChannel = useChatStore((s) => s.voicePresenceByChannel);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const toggleChannelMute = useChatStore((s) => s.toggleChannelMute);
  const openMemberMenu = useChatStore((s) => s.openMemberMenu);

  const voiceChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const voiceParticipants = useVoiceStore((s) => s.participants);
  const voiceVideoCount = useVoiceStore((s) => s.videoTracks.length);
  const joinVoiceChannel = useVoiceStore((s) => s.joinVoiceChannel);
  const setParticipantVolume = useVoiceStore((s) => s.setParticipantVolume);
  const setShowVoiceStage = useVoiceStore((s) => s.setShowVoiceStage);
  const userVolumes = useSettingsStore((s) => s.userVolumes);

  const [voiceContextMenu, setVoiceContextMenu] = useState<{
    userId: string;
    name: string;
    isLocal: boolean;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!voiceContextMenu) return;
    const close = () => setVoiceContextMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
    };
  }, [voiceContextMenu]);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId) ?? null,
    [servers, activeServerId],
  );

  const { isEffectiveOwner: isOwner, basePerms } = useMemo(
    () =>
      resolveEffectiveServerPermissions(
        activeServer,
        currentUserId,
        activeRoles,
        rolePreview,
      ),
    [activeServer, currentUserId, activeRoles, rolePreview],
  );

  const channelPermMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!activeServer) return map;
    for (const ch of activeServer.channels) {
      const { channelPerms } = resolveEffectiveChannelPermissions(
        activeServer,
        ch,
        currentUserId,
        activeRoles,
        activeOverwrites,
        rolePreview,
      );
      map.set(ch.id, channelPerms);
    }
    return map;
  }, [activeServer, currentUserId, activeRoles, activeOverwrites, rolePreview]);

  const { textChannels, voiceChannels } = useMemo(() => {
    const visible =
      activeServer?.channels.filter((ch) => {
        if (isOwner) return true;
        const perms = channelPermMap.get(ch.id) ?? ch.my_permissions;
        return hasPermission(perms, PERM.VIEW_CHANNEL);
      }) ?? [];
    return {
      textChannels: visible.filter((c) => c.kind === "text"),
      voiceChannels: visible.filter((c) => c.kind === "voice"),
    };
  }, [activeServer, isOwner, channelPermMap]);

  const canManageChannels = Boolean(
    activeServer &&
      (isOwner || hasPermission(basePerms, PERM.MANAGE_CHANNELS)),
  );
  const canOpenServerSettings = Boolean(
    activeServer &&
      (isOwner ||
        hasPermission(basePerms, PERM.MANAGE_ROLES) ||
        hasPermission(basePerms, PERM.MANAGE_SERVER) ||
        hasPermission(basePerms, PERM.BAN_MEMBERS)),
  );
  const canManageChannelPerms = Boolean(
    activeServer &&
      (canManageChannels || hasPermission(basePerms, PERM.MANAGE_ROLES)),
  );
  const canCreateInvite = Boolean(
    activeServer &&
      (isOwner || hasPermission(basePerms, PERM.CREATE_INVITE)),
  );

  const serverMemberMap = useMemo(() => {
    const map = new Map<string, ServerMember>();
    for (const m of activeServerMembers) {
      map.set(m.user_id, m);
    }
    return map;
  }, [activeServerMembers]);

  const myMember = currentUserId ? serverMemberMap.get(currentUserId) : undefined;
  const selfTimedOut = isTimedOut(myMember?.timeout_until);

  const livekitByIdentity = useMemo(() => {
    if (voiceParticipants.length === 0) return EMPTY_LK_MAP;
    const map = new Map<string, VoiceParticipantState>();
    for (const participant of voiceParticipants) {
      map.set(participant.identity, participant);
    }
    return map;
  }, [voiceParticipants]);

  const handleSelectTextChannel = useCallback(
    (channelId: string) => {
      setShowVoiceStage(false);
      if (token) void selectChannel(token, channelId);
    },
    [setShowVoiceStage, token, selectChannel],
  );

  const handleOpenChannelChat = useCallback(
    (channelId: string) => {
      if (token) void selectChannel(token, channelId);
    },
    [token, selectChannel],
  );

  const handleToggleChannelMute = useCallback(
    (channelId: string, nextMuted: boolean) => {
      if (token) void toggleChannelMute(token, channelId, nextMuted);
    },
    [token, toggleChannelMute],
  );

  const handleOpenVoiceStage = useCallback(() => {
    setShowVoiceStage(true);
  }, [setShowVoiceStage]);

  const handleJoinVoice = useCallback(
    (
      channel: Channel,
      perms: {
        canSpeak: boolean;
        canStream: boolean;
        canUseSoundboard: boolean;
      },
    ) => {
      if (!token || !activeServer) return;
      void joinVoiceChannel(token, activeServer.id, channel, {
        serverMuted: myMember?.server_muted,
        serverDeafened: myMember?.server_deafened,
        canSpeak: perms.canSpeak,
        canStream: perms.canStream,
        canUseSoundboard: perms.canUseSoundboard,
      });
    },
    [
      token,
      activeServer,
      joinVoiceChannel,
      myMember?.server_muted,
      myMember?.server_deafened,
    ],
  );

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col bg-[#2b2d31]">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#1e1f22] px-4">
        <button
          type="button"
          onClick={() => {
            if (activeServer && canOpenServerSettings) {
              onOpenServerSettings();
            }
          }}
          className={`min-w-0 flex-1 truncate text-left text-sm font-bold text-white ${
            activeServer && canOpenServerSettings
              ? "cursor-pointer hover:text-[#dbdee1]"
              : "cursor-default"
          }`}
        >
          {activeServer ? activeServer.name : "Zephord"}
        </button>
        {activeServer && (
          <div className="flex shrink-0 items-center gap-1">
            {canOpenServerSettings && (
              <button
                type="button"
                title="Cài đặt Máy chủ"
                onClick={onOpenServerSettings}
                className="rounded p-1 text-[#b5bac1] transition hover:bg-[#35373c] hover:text-white"
              >
                <Settings className="h-4 w-4" />
              </button>
            )}
            {canCreateInvite && (
              <button
                type="button"
                title="Mời bạn bè"
                onClick={onOpenInvite}
                className="rounded p-1 text-[#b5bac1] transition hover:bg-[#35373c] hover:text-white"
              >
                <UserPlus className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-3">
        {!activeServer ? (
          <div className="px-2 py-6 text-center text-xs text-[#949ba4]">
            Chưa có Máy chủ nào. Bấm dấu + ở cột trái để tạo hoặc tham gia.
          </div>
        ) : (
          <div className="space-y-5">
            {/* Text Channels */}
            <div>
              <div className="mb-1 flex items-center justify-between px-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
                  Kênh văn bản
                </span>
                {canManageChannels && (
                  <button
                    type="button"
                    title="Tạo kênh văn bản"
                    onClick={() => onOpenCreateChannel("text")}
                    className="rounded p-0.5 text-[#949ba4] hover:text-white"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="space-y-0.5">
                {textChannels.map((channel) => (
                  <TextChannelRow
                    key={channel.id}
                    channel={channel}
                    isActive={channel.id === activeChannelId}
                    mentionCount={mentionCountByChannel[channel.id] ?? 0}
                    canManageChannelPerms={canManageChannelPerms}
                    onSelectTextChannel={handleSelectTextChannel}
                    onOpenChannelPermissions={onOpenChannelPermissions}
                    onToggleMute={handleToggleChannelMute}
                  />
                ))}
              </div>
            </div>

            {/* Voice Channels */}
            <div>
              <div className="mb-1 flex items-center justify-between px-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
                  Kênh thoại
                </span>
                {canManageChannels && (
                  <button
                    type="button"
                    title="Tạo kênh thoại"
                    onClick={() => onOpenCreateChannel("voice")}
                    className="rounded p-0.5 text-[#949ba4] hover:text-white"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {voiceChannels.map((channel) => {
                  const isConnectedHere =
                    voiceChannelId === channel.id &&
                    voiceConnectionState !== "disconnected";
                  const effChannelPerms =
                    channelPermMap.get(channel.id) ?? channel.my_permissions;
                  const canConnectVoice =
                    !selfTimedOut &&
                    (isOwner ||
                      hasPermission(effChannelPerms, PERM.CONNECT_VOICE));
                  const canSpeakVoice =
                    isOwner ||
                    hasPermission(effChannelPerms, PERM.SPEAK_VOICE);
                  const canStreamVideo =
                    isOwner ||
                    hasPermission(effChannelPerms, PERM.STREAM_VIDEO);
                  const canUseSoundboard =
                    isOwner ||
                    hasPermission(effChannelPerms, PERM.USE_SOUNDBOARD);

                  return (
                    <VoiceChannelRow
                      key={channel.id}
                      channel={channel}
                      isConnectedHere={isConnectedHere}
                      isChatActive={channel.id === activeChannelId}
                      canConnectVoice={canConnectVoice}
                      canSpeakVoice={canSpeakVoice}
                      canStreamVideo={canStreamVideo}
                      canUseSoundboard={canUseSoundboard}
                      canManageChannelPerms={canManageChannelPerms}
                      selfTimedOut={selfTimedOut}
                      mentionCount={mentionCountByChannel[channel.id] ?? 0}
                      voiceVideoCount={isConnectedHere ? voiceVideoCount : 0}
                      currentUserId={currentUserId}
                      currentUserAvatarUrl={currentUserAvatarUrl}
                      wsPresence={
                        voicePresenceByChannel[channel.id] ??
                        EMPTY_VOICE_PRESENCE
                      }
                      voiceParticipants={
                        isConnectedHere
                          ? voiceParticipants
                          : EMPTY_VOICE_PARTICIPANTS
                      }
                      livekitByIdentity={
                        isConnectedHere ? livekitByIdentity : EMPTY_LK_MAP
                      }
                      serverMemberMap={serverMemberMap}
                      onJoinVoice={handleJoinVoice}
                      onOpenVoiceStage={handleOpenVoiceStage}
                      onOpenChannelChat={handleOpenChannelChat}
                      onOpenChannelPermissions={onOpenChannelPermissions}
                      onOpenMemberMenu={openMemberMenu}
                      onSetParticipantVolume={setParticipantVolume}
                      onOpenVoiceContextMenu={setVoiceContextMenu}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      <UserPanel />

      {voiceContextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            left: Math.min(voiceContextMenu.x, window.innerWidth - 230),
            top: Math.min(voiceContextMenu.y, window.innerHeight - 170),
          }}
          className="fixed z-50 w-56 rounded-lg border border-[#1e1f22] bg-[#1e1f22] p-3 shadow-2xl"
        >
          <div className="mb-2 truncate text-xs font-bold text-white">
            {voiceContextMenu.name}
          </div>

          {!voiceContextMenu.isLocal && (
            <div className="mb-3 space-y-1.5 border-b border-[#2b2d31] pb-2.5">
              <div className="flex items-center justify-between text-[11px] text-[#b5bac1]">
                <span>Âm lượng</span>
                <div className="flex items-center gap-1.5">
                  <span
                    className={
                      (userVolumes[voiceContextMenu.userId] ?? 100) > 100
                        ? "font-semibold text-amber-300"
                        : "text-white"
                    }
                  >
                    {userVolumes[voiceContextMenu.userId] ?? 100}%
                  </span>
                  <button
                    type="button"
                    title="Đặt lại 100%"
                    onClick={() =>
                      setParticipantVolume(voiceContextMenu.userId, 100)
                    }
                    className="rounded p-0.5 text-[#949ba4] hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                value={userVolumes[voiceContextMenu.userId] ?? 100}
                onChange={(e) =>
                  setParticipantVolume(
                    voiceContextMenu.userId,
                    Number(e.target.value),
                  )
                }
                className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              const uid = voiceContextMenu.userId;
              setVoiceContextMenu(null);
              openMemberMenu(uid);
            }}
            className="w-full rounded bg-[#2b2d31] px-2.5 py-1.5 text-left text-xs font-medium text-[#dbdee1] hover:bg-[#5865f2] hover:text-white"
          >
            Hồ sơ & Kiểm duyệt
          </button>
        </div>
      )}
    </aside>
  );
}
