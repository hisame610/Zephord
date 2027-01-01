import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  BellOff,
  Calendar,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Eye,
  FolderPlus,
  Hash,
  HeadphoneOff,
  Lock,
  LogOut,
  MessageSquare,
  MicOff,
  Pencil,
  Plus,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  UserPlus,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useResizablePanel } from "../hooks/useResizablePanels";
import {
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import {
  getMemberDisplayName,
  useChatStore,
  type VoiceContextMenuState,
} from "../stores/chatStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useEventStore } from "../stores/eventStore";
import { useRoleMenuStore } from "../stores/roleMenuStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";
import type {
  Channel,
  ChannelCategory,
  ChannelKind,
  ChannelPermissionOverwrite,
  ChannelReorderItem,
  Role,
  RoleMenuResponse,
  ServerMember,
  ServerEventResponse,
  VoiceParticipantState,
  VoicePresenceState,
} from "../types/api";
import { Avatar } from "./Avatar";
import { GamingModePill } from "./GamingModePill";
import { ResizeHandle } from "./ResizeHandle";
import { UserPanel } from "./UserPanel";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const CategoryModal = lazy(() =>
  import("./CategoryModal").then((m) => ({ default: m.CategoryModal })),
);
const EditChannelModal = lazy(() =>
  import("./EditChannelModal").then((m) => ({ default: m.EditChannelModal })),
);
const EditNicknameModal = lazy(() => import("./EditNicknameModal"));
const ServerEventsModal = lazy(() => import("./ServerEventsModal"));
const SelfRolesModal = lazy(() => import("./SelfRolesModal"));

interface ChannelSidebarProps {
  onOpenCreateChannel: (kind: ChannelKind, categoryId?: string | null) => void;
  onOpenInvite: () => void;
  onOpenServerSettings: () => void;
  onOpenChannelPermissions: (channel: Channel) => void;
  onOpenGamingSettings: () => void;
}

const EMPTY_CATEGORIES: ChannelCategory[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_SERVER_EVENTS: ServerEventResponse[] = [];
const EMPTY_ROLE_MENUS: RoleMenuResponse[] = [];
const EMPTY_VOICE_PRESENCE: VoicePresenceState[] = [];
const EMPTY_WATCHED_IDS: string[] = [];
const EMPTY_VOICE_PARTICIPANTS: VoiceParticipantState[] = [];
const EMPTY_LK_MAP = new Map<string, VoiceParticipantState>();

function getCollapsedStorageKey(userId: string | null): string {
  return `zephord_collapsed_categories_${userId ?? "anon"}`;
}

function loadCollapsedCategories(userId: string | null): Set<string> {
  try {
    const raw = localStorage.getItem(getCollapsedStorageKey(userId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((x): x is string => typeof x === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function saveCollapsedCategories(userId: string | null, set: Set<string>): void {
  try {
    localStorage.setItem(
      getCollapsedStorageKey(userId),
      JSON.stringify(Array.from(set)),
    );
  } catch {
    // ignore storage errors
  }
}

type DragItem =
  | { kind: "channel"; channel: Channel }
  | { kind: "category"; categoryId: string };

type DropTarget =
  | { kind: "channel"; channelId: string; position: "before" | "after" }
  | { kind: "category-header"; categoryId: string; position: "before" | "after" }
  | { kind: "category-body"; categoryId: string }
  | { kind: "uncategorized" };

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
}

interface TextChannelRowProps {
  channel: Channel;
  isActive: boolean;
  isPrivate: boolean;
  mentionCount: number;
  canManageChannels: boolean;
  canManageChannelPerms: boolean;
  onSelectTextChannel: (channelId: string) => void;
  onOpenEditChannel: (channel: Channel) => void;
  onOpenChannelPermissions: (channel: Channel) => void;
  onToggleMute: (channelId: string, nextMuted: boolean) => void;
  onOpenContextMenu: (
    channel: Channel,
    x: number,
    y: number,
  ) => void;
}

const TextChannelRow = memo(function TextChannelRow({
  channel,
  isActive,
  isPrivate,
  mentionCount,
  canManageChannels,
  canManageChannelPerms,
  onSelectTextChannel,
  onOpenEditChannel,
  onOpenChannelPermissions,
  onToggleMute,
  onOpenContextMenu,
}: TextChannelRowProps) {
  const storeUnread = useNotificationStore((s) =>
    Boolean(s.unreadByChannel[channel.id]),
  );
  const storeMentions = useNotificationStore(
    (s) => s.mentionsByChannel[channel.id] ?? 0,
  );
  const localMuted = useNotificationStore((s) =>
    s.mutedChannelIds.includes(channel.id),
  );
  const isMuted = channel.muted || localMuted;
  const unreadCount = isActive ? 0 : channel.unread_count;
  const effectiveMentionCount = isActive
    ? 0
    : Math.max(mentionCount, storeMentions);
  const hasUnread = !isActive && !isMuted && (storeUnread || unreadCount > 0);

  return (
    <div
      data-zephord-contextmenu="channel-item"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenContextMenu(channel, e.clientX, e.clientY);
      }}
      className={`group relative flex items-center justify-between rounded-md transition ${
        isActive
          ? "bg-[#404249] text-white"
          : hasUnread
            ? "text-white hover:bg-[#35373c]"
            : isMuted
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
        className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-sm font-medium"
      >
        <Hash className="h-4 w-4 shrink-0 text-[#80848e]" />
        <span
          className={`truncate ${hasUnread ? "font-semibold text-white" : ""}`}
        >
          {channel.name}
        </span>
        {isPrivate && (
          <span title="Kênh riêng tư" className="shrink-0">
            <Lock className="h-3 w-3 text-[#949ba4]" />
          </span>
        )}
      </button>

      <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
        {canManageChannels ? (
          <button
            type="button"
            data-dnd-ignore="true"
            title="Chỉnh sửa kênh"
            onClick={(e) => {
              e.stopPropagation();
              onOpenEditChannel(channel);
            }}
            className="hidden rounded p-1 text-[#949ba4] transition hover:bg-[#4e5058] hover:text-white group-hover:block"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        ) : canManageChannelPerms ? (
          <button
            type="button"
            data-dnd-ignore="true"
            title="Phân quyền kênh"
            onClick={(e) => {
              e.stopPropagation();
              onOpenChannelPermissions(channel);
            }}
            className="hidden rounded p-1 text-[#949ba4] transition hover:bg-[#4e5058] hover:text-white group-hover:block"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        ) : null}

        <button
          type="button"
          data-dnd-ignore="true"
          title={isMuted ? "Bật thông báo kênh" : "Tắt thông báo kênh"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMute(channel.id, !isMuted);
          }}
          className={`rounded p-1 transition hover:bg-[#4e5058] hover:text-white ${
            isMuted
              ? "text-[#6d6f78]"
              : "hidden text-[#949ba4] group-hover:block"
          }`}
        >
          {isMuted ? (
            <BellOff className="h-3.5 w-3.5" />
          ) : (
            <Bell className="h-3.5 w-3.5" />
          )}
        </button>

        {effectiveMentionCount > 0 && (
          <span className="min-w-[18px] rounded-full bg-rose-500 px-1.5 py-0.5 text-center text-[11px] font-bold leading-none text-white">
            {effectiveMentionCount > 99 ? "99+" : effectiveMentionCount}
          </span>
        )}
      </div>
    </div>
  );
});

interface VoiceChannelRowProps {
  channel: Channel;
  isConnectedHere: boolean;
  isChatActive: boolean;
  isPrivate: boolean;
  canConnectVoice: boolean;
  canSpeakVoice: boolean;
  canStreamVideo: boolean;
  canUseSoundboard: boolean;
  canManageChannels: boolean;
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
  localMutedUsers: Record<string, boolean>;
  userVolumes: Record<string, number>;
  watchedStreamIds: string[];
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
  onOpenEditChannel: (channel: Channel) => void;
  onOpenChannelPermissions: (channel: Channel) => void;
  onOpenContextMenu: (channel: Channel, x: number, y: number) => void;
  onOpenProfilePopout: (userId: string, anchorRect: DOMRect) => void;
  onOpenVoiceContextMenu: (menu: VoiceContextMenuState) => void;
  onQuickToggleStream: (streamId: string) => void;
}

const VoiceChannelRow = memo(function VoiceChannelRow({
  channel,
  isConnectedHere,
  isChatActive,
  isPrivate,
  canConnectVoice,
  canSpeakVoice,
  canStreamVideo,
  canUseSoundboard,
  canManageChannels,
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
  localMutedUsers,
  userVolumes,
  watchedStreamIds,
  onJoinVoice,
  onOpenVoiceStage,
  onOpenChannelChat,
  onOpenEditChannel,
  onOpenChannelPermissions,
  onOpenContextMenu,
  onOpenProfilePopout,
  onOpenVoiceContextMenu,
  onQuickToggleStream,
}: VoiceChannelRowProps) {
  const localMuted = useNotificationStore((s) =>
    s.mutedChannelIds.includes(channel.id),
  );
  const isMuted = Boolean(channel.muted || localMuted);
  const unreadCount = isChatActive ? 0 : channel.unread_count;
  const effectiveMentionCount = isChatActive ? 0 : mentionCount;
  const hasUnread = unreadCount > 0 && !isMuted;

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
        name: getMemberDisplayName(
          memberInfo,
          item.display_name || item.username,
        ),
        avatarUrl: resolvedAvatar,
        roleColor: memberInfo?.role_color ?? null,
        isLocal,
        isSpeaking: lk?.isSpeaking ?? false,
        isMuted: lk ? lk.isMuted : item.muted,
        isDeafened: item.deafened,
        isScreenSharing: lk?.isScreenSharing ?? false,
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
          name: getMemberDisplayName(memberInfo, lk.name),
          avatarUrl: resolvedAvatar,
          roleColor: memberInfo?.role_color ?? null,
          isLocal: lk.isLocal,
          isSpeaking: lk.isSpeaking,
          isMuted: lk.isMuted,
          isDeafened: false,
          isScreenSharing: lk.isScreenSharing,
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
      <div
        data-zephord-contextmenu="channel-item"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenContextMenu(channel, e.clientX, e.clientY);
        }}
        className="group flex items-center justify-between gap-1 rounded-md transition hover:bg-[#35373c]"
      >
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
          <div className="flex min-w-0 items-center gap-1.5">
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
            {isPrivate && canConnectVoice && (
              <span title="Phòng thoại riêng tư" className="shrink-0">
                <Lock className="h-3 w-3 text-[#949ba4]" />
              </span>
            )}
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
            data-dnd-ignore="true"
            title={`Mở chat phòng thoại ${channel.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenChannelChat(channel.id);
            }}
            className={`relative rounded p-1 transition hover:bg-[#4e5058] ${
              isChatActive
                ? "flex bg-[var(--zp-accent)] text-white"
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

          {canManageChannels ? (
            <button
              type="button"
              data-dnd-ignore="true"
              title="Chỉnh sửa phòng thoại"
              onClick={(e) => {
                e.stopPropagation();
                onOpenEditChannel(channel);
              }}
              className="hidden rounded p-1 text-[#949ba4] transition hover:bg-[#4e5058] hover:text-white group-hover:block"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          ) : canManageChannelPerms ? (
            <button
              type="button"
              data-dnd-ignore="true"
              title="Phân quyền kênh thoại"
              onClick={(e) => {
                e.stopPropagation();
                onOpenChannelPermissions(channel);
              }}
              className="hidden rounded p-1 text-[#949ba4] transition hover:bg-[#4e5058] hover:text-white group-hover:block"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {mergedMembers.length > 0 && (
        <div data-dnd-ignore="true" className="mt-1 space-y-0.5 pl-6 pr-1">
          {mergedMembers.map((member) => {
            const isLocallyMuted =
              !member.isLocal &&
              (Boolean(localMutedUsers[member.userId]) ||
                (userVolumes[member.userId] ?? 100) === 0);

            return (
              <button
                key={member.userId}
                type="button"
                data-zephord-context="voice-participant"
                title={
                  member.isLocal
                    ? "Chuột trái xem hồ sơ · Chuột phải tùy chọn thoại"
                    : "Chuột phải để chỉnh âm lượng & tùy chọn"
                }
                onClick={(e) =>
                  onOpenProfilePopout(
                    member.userId,
                    e.currentTarget.getBoundingClientRect(),
                  )
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onOpenVoiceContextMenu({
                    userId: member.userId,
                    displayName: member.name,
                    avatarUrl: member.avatarUrl,
                    isLocal: member.isLocal,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-[#35373c]/60"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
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
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {member.isScreenSharing && (() => {
                    const streamId = `${member.userId}:screen_share`;
                    const isWatchingThis =
                      isConnectedHere && watchedStreamIds.includes(streamId);
                    return (
                      <span
                        role="button"
                        tabIndex={0}
                        title={
                          isWatchingThis
                            ? "Đang xem luồng này · Bấm để ngừng xem"
                            : "Bấm để xem trực tiếp ngay"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuickToggleStream(streamId);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            onQuickToggleStream(streamId);
                          }
                        }}
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold leading-none text-white transition ${
                          isWatchingThis
                            ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] ring-1 ring-pink-300/80 shadow-sm shadow-fuchsia-500/30"
                            : "bg-gradient-to-r from-[#EC4899]/85 to-[#D946EF]/85 hover:brightness-110"
                        }`}
                      >
                        {isWatchingThis && <Eye className="h-2.5 w-2.5 shrink-0" />}
                        TRỰC TIẾP
                      </span>
                    );
                  })()}
                  {isLocallyMuted && (
                    <span title="Bạn đang tắt tiếng người này">
                      <VolumeX className="h-3.5 w-3.5 text-pink-300" />
                    </span>
                  )}
                  {(member.isMuted || member.isDeafened) && (
                    <MicOff className="h-3.5 w-3.5 text-rose-400" />
                  )}
                  {member.isDeafened && (
                    <HeadphoneOff className="h-3.5 w-3.5 text-rose-400" />
                  )}
                </div>
              </button>
            );
          })}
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
  onOpenGamingSettings,
}: ChannelSidebarProps) {
  const { width, setWidth, resetWidth } = useResizablePanel("leftSidebar");
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const currentUserId = currentUser?.id ?? null;
  const currentUserAvatarUrl = currentUser?.avatar_url ?? null;

  const servers = useChatStore((s) => s.servers);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const activeChannelId = useChatStore((s) => s.activeChannelId);
  const activeServerMembers = useChatStore((s) =>
    s.activeServerId
      ? (s.membersByServer[s.activeServerId] ?? EMPTY_MEMBERS)
      : EMPTY_MEMBERS,
  );
  const activeCategories = useChatStore((s) =>
    s.activeServerId
      ? (s.categoriesByServer[s.activeServerId] ?? EMPTY_CATEGORIES)
      : EMPTY_CATEGORIES,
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
  const hasOverwritesLoaded = useChatStore((s) =>
    Boolean(s.activeServerId && s.overwritesByServer[s.activeServerId] !== undefined),
  );
  const rolePreview = useChatStore((s) => s.rolePreview);
  const mentionCountByChannel = useChatStore((s) => s.mentionCountByChannel);
  const voicePresenceByChannel = useChatStore((s) => s.voicePresenceByChannel);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const toggleChannelMute = useChatStore((s) => s.toggleChannelMute);
  const leaveServer = useChatStore((s) => s.leaveServer);
  const deleteChannel = useChatStore((s) => s.deleteChannel);
  const deleteCategory = useChatStore((s) => s.deleteCategory);
  const reorderServerChannels = useChatStore((s) => s.reorderServerChannels);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);
  const openVoiceContextMenu = useChatStore((s) => s.openVoiceContextMenu);

  const voiceChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const voiceParticipants = useVoiceStore((s) => s.participants);
  const voiceVideoCount = useVoiceStore((s) => s.videoTracks.length);
  const watchedStreamIds = useVoiceStore((s) => s.watchedStreamIds);
  const joinVoiceChannel = useVoiceStore((s) => s.joinVoiceChannel);
  const setShowVoiceStage = useVoiceStore((s) => s.setShowVoiceStage);
  const toggleWatchStream = useVoiceStore((s) => s.toggleWatchStream);
  const userVolumes = useSettingsStore((s) => s.userVolumes);
  const localMutedUsers = useSettingsStore((s) => s.localMutedUsers);
  const unreadByChannel = useNotificationStore((s) => s.unreadByChannel);
  const mentionsByChannel = useNotificationStore((s) => s.mentionsByChannel);
  const mutedChannelIds = useNotificationStore((s) => s.mutedChannelIds);
  const markChannelRead = useNotificationStore((s) => s.markChannelRead);
  const serverEvents = useEventStore((s) =>
    activeServerId
      ? (s.eventsByServer[activeServerId] ?? EMPTY_SERVER_EVENTS)
      : EMPTY_SERVER_EVENTS,
  );
  const hasLoadedUpcomingEvents = useEventStore((s) =>
    Boolean(activeServerId && s.loadedUpcomingByServer[activeServerId]),
  );
  const roleMenus = useRoleMenuStore((s) =>
    activeServerId
      ? (s.menusByServer[activeServerId] ?? EMPTY_ROLE_MENUS)
      : EMPTY_ROLE_MENUS,
  );
  const hasLoadedRoleMenus = useRoleMenuStore((s) =>
    Boolean(activeServerId && s.loadedByServer[activeServerId]),
  );
  const { activeEventCount, scheduledEventCount } = useMemo(() => {
    let activeCount = 0;
    let scheduledCount = 0;
    for (const ev of serverEvents) {
      if (ev.status === "active") activeCount += 1;
      else if (ev.status === "scheduled") scheduledCount += 1;
    }
    return {
      activeEventCount: activeCount,
      scheduledEventCount: scheduledCount,
    };
  }, [serverEvents]);

  const [channelContextMenu, setChannelContextMenu] = useState<{
    channel: Channel;
    x: number;
    y: number;
  } | null>(null);
  const [categoryContextMenu, setCategoryContextMenu] = useState<{
    category: ChannelCategory;
    x: number;
    y: number;
  } | null>(null);
  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [leavingServer, setLeavingServer] = useState(false);
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null);
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false);
  const [eventsModalOpen, setEventsModalOpen] = useState(false);
  const [roleMenusModalOpen, setRoleMenusModalOpen] = useState(false);
  const [deletingContextChannel, setDeletingContextChannel] =
    useState<Channel | null>(null);
  const [deletingChannelLoading, setDeletingChannelLoading] = useState(false);
  const [categoryModalState, setCategoryModalState] = useState<{
    open: boolean;
    category: ChannelCategory | null;
  }>({ open: false, category: null });
  const [deletingCategory, setDeletingCategory] =
    useState<ChannelCategory | null>(null);
  const [deletingCategoryLoading, setDeletingCategoryLoading] = useState(false);
  const [collapsedCategoryIds, setCollapsedCategoryIds] = useState<Set<string>>(
    () => loadCollapsedCategories(currentUserId),
  );
  const [draggedItem, setDraggedItem] = useState<DragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingDragRef = useRef<{
    item: DragItem;
    startX: number;
    startY: number;
  } | null>(null);
  const draggedItemRef = useRef<DragItem | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const autoScrollVelocityRef = useRef(0);
  const isFlatModeRef = useRef(true);
  const commitDropRef = useRef<(item: DragItem, target: DropTarget) => void>(
    () => {},
  );

  useEffect(() => {
    setCollapsedCategoryIds(loadCollapsedCategories(currentUserId));
  }, [currentUserId]);

  const clearDragState = useCallback(() => {
    pendingDragRef.current = null;
    draggedItemRef.current = null;
    dropTargetRef.current = null;
    autoScrollVelocityRef.current = 0;
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
    setDraggedItem(null);
    setDropTarget(null);
  }, []);

  useEffect(() => {
    setServerMenuOpen(false);
    setConfirmLeaveOpen(false);
    setEventsModalOpen(false);
    setRoleMenusModalOpen(false);
    setEditingChannel(null);
    setDeletingContextChannel(null);
    setCategoryContextMenu(null);
    setCategoryModalState({ open: false, category: null });
    setDeletingCategory(null);
    clearDragState();
  }, [activeServerId, clearDragState]);

  useEffect(() => {
    if (!token || !activeServerId || hasLoadedUpcomingEvents) return;
    void useEventStore
      .getState()
      .fetchServerEvents(activeServerId, "upcoming", token)
      .catch(() => {});
  }, [token, activeServerId, hasLoadedUpcomingEvents]);

  useEffect(() => {
    if (!token || !activeServerId || hasLoadedRoleMenus) return;
    void useRoleMenuStore
      .getState()
      .fetchRoleMenus(activeServerId, token)
      .catch(() => {});
  }, [token, activeServerId, hasLoadedRoleMenus]);

  useEffect(() => {
    const handleClickCapture = (e: MouseEvent) => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("click", handleClickCapture, true);
    return () => {
      window.removeEventListener("click", handleClickCapture, true);
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      if (autoScrollRafRef.current !== null) {
        window.cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!serverMenuOpen) return;
    const handleClose = () => setServerMenuOpen(false);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setServerMenuOpen(false);
    };
    window.addEventListener("click", handleClose);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleClose);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [serverMenuOpen]);

  useEffect(() => {
    if (!channelContextMenu && !categoryContextMenu) return;
    const handleClose = () => {
      setChannelContextMenu(null);
      setCategoryContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setChannelContextMenu(null);
        setCategoryContextMenu(null);
      }
    };
    window.addEventListener("click", handleClose);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleClose);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [channelContextMenu, categoryContextMenu]);

  const handleOpenChannelContextMenu = useCallback(
    (channel: Channel, clientX: number, clientY: number) => {
      const x = Math.min(clientX, window.innerWidth - 220);
      const y = Math.min(clientY, window.innerHeight - 210);
      setCategoryContextMenu(null);
      setChannelContextMenu({ channel, x, y });
    },
    [],
  );

  const handleOpenCategoryContextMenu = useCallback(
    (category: ChannelCategory, clientX: number, clientY: number) => {
      const x = Math.min(clientX, window.innerWidth - 210);
      const y = Math.min(clientY, window.innerHeight - 140);
      setChannelContextMenu(null);
      setCategoryContextMenu({ category, x, y });
    },
    [],
  );

  const toggleCategoryCollapse = useCallback(
    (categoryId: string) => {
      setCollapsedCategoryIds((prev) => {
        const next = new Set(prev);
        if (next.has(categoryId)) {
          next.delete(categoryId);
        } else {
          next.add(categoryId);
        }
        saveCollapsedCategories(currentUserId, next);
        return next;
      });
    },
    [currentUserId],
  );

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId) ?? null,
    [servers, activeServerId],
  );

  const isRealOwner = Boolean(
    activeServer && currentUserId && activeServer.owner_id === currentUserId,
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

  const { visibleChannels, textChannels, voiceChannels } = useMemo(() => {
    const visible =
      activeServer?.channels.filter((ch) => {
        if (isOwner) return true;
        const perms = channelPermMap.get(ch.id) ?? ch.my_permissions;
        return hasPermission(perms, PERM.VIEW_CHANNEL);
      }) ?? [];
    const sorted = [...visible].sort(
      (a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at),
    );
    return {
      visibleChannels: sorted,
      textChannels: sorted.filter((c) => c.kind === "text"),
      voiceChannels: sorted.filter((c) => c.kind === "voice"),
    };
  }, [activeServer, isOwner, channelPermMap]);

  const { uncategorizedChannels, channelsByCategoryId } = useMemo(() => {
    const uncategorized: Channel[] = [];
    const byCat = new Map<string, Channel[]>();
    for (const cat of activeCategories) {
      byCat.set(cat.id, []);
    }
    for (const ch of visibleChannels) {
      if (ch.category_id && byCat.has(ch.category_id)) {
        byCat.get(ch.category_id)!.push(ch);
      } else {
        uncategorized.push(ch);
      }
    }
    return { uncategorizedChannels: uncategorized, channelsByCategoryId: byCat };
  }, [visibleChannels, activeCategories]);

  const privateChannelIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeServer) return set;
    const everyoneRole = activeRoles.find((r) => r.is_default);
    for (const ch of activeServer.channels) {
      if (hasOverwritesLoaded && everyoneRole) {
        const denied = activeOverwrites.some(
          (o) =>
            o.channel_id === ch.id &&
            o.role_id === everyoneRole.id &&
            (o.deny_bits & PERM.VIEW_CHANNEL) !== 0,
        );
        if (denied) set.add(ch.id);
      } else if (ch.is_private) {
        set.add(ch.id);
      }
    }
    return set;
  }, [activeServer, activeRoles, activeOverwrites, hasOverwritesLoaded]);

  const canManageChannels = Boolean(
    activeServer &&
      (isOwner || hasPermission(basePerms, PERM.MANAGE_CHANNELS)),
  );
  const canOpenServerSettings = Boolean(
    activeServer &&
      (isOwner ||
        hasPermission(basePerms, PERM.ADMINISTRATOR) ||
        hasPermission(basePerms, PERM.MANAGE_SERVER) ||
        hasPermission(basePerms, PERM.MANAGE_ROLES) ||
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
  const canManageLayout = canManageChannels && !selfTimedOut;
  const canManageRoleMenus = Boolean(
    activeServer &&
      (isOwner ||
        (!selfTimedOut &&
          (hasPermission(basePerms, PERM.ADMINISTRATOR) ||
            hasPermission(basePerms, PERM.MANAGE_ROLES)))),
  );

  const handleQuickToggleStream = useCallback(
    (streamId: string) => {
      toggleWatchStream(streamId);
      setShowVoiceStage(true);
    },
    [toggleWatchStream, setShowVoiceStage],
  );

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

  const handleOpenEditChannel = useCallback((channel: Channel) => {
    setEditingChannel(channel);
  }, []);

  const handleSelectEventVoiceChannel = useCallback(
    (channelId: string) => {
      if (!activeServer || (!isOwner && selfTimedOut)) return;
      const ch = activeServer.channels.find(
        (c) => c.id === channelId && c.kind === "voice",
      );
      if (!ch) return;
      const effChannelPerms = channelPermMap.get(ch.id) ?? ch.my_permissions;
      if (!isOwner && !hasPermission(effChannelPerms, PERM.CONNECT_VOICE)) {
        return;
      }
      handleJoinVoice(ch, {
        canSpeak: isOwner || hasPermission(effChannelPerms, PERM.SPEAK_VOICE),
        canStream: isOwner || hasPermission(effChannelPerms, PERM.STREAM_VIDEO),
        canUseSoundboard:
          isOwner || hasPermission(effChannelPerms, PERM.USE_SOUNDBOARD),
      });
    },
    [activeServer, selfTimedOut, channelPermMap, isOwner, handleJoinVoice],
  );

  const handleConfirmLeaveServer = async () => {
    if (!token || !activeServer) return;
    setLeavingServer(true);
    try {
      await leaveServer(token, activeServer.id);
      setConfirmLeaveOpen(false);
    } catch (err) {
      setConfirmLeaveOpen(false);
      useChatStore.setState({
        wsError:
          err instanceof Error
            ? err.message
            : "Không thể rời khỏi máy chủ.",
      });
    } finally {
      setLeavingServer(false);
    }
  };

  const handleConfirmDeleteContextChannel = async () => {
    if (!token || !deletingContextChannel) return;
    setDeletingChannelLoading(true);
    try {
      await deleteChannel(token, deletingContextChannel.id);
      setDeletingContextChannel(null);
    } catch (err) {
      setDeletingContextChannel(null);
      useChatStore.setState({
        wsError:
          err instanceof Error ? err.message : "Không thể xóa kênh.",
      });
    } finally {
      setDeletingChannelLoading(false);
    }
  };

  const handleConfirmDeleteCategory = async () => {
    if (!token || !activeServer || !deletingCategory) return;
    setDeletingCategoryLoading(true);
    try {
      await deleteCategory(token, activeServer.id, deletingCategory.id);
      setDeletingCategory(null);
    } catch {
      setDeletingCategory(null);
    } finally {
      setDeletingCategoryLoading(false);
    }
  };

  const commitChannelMove = useCallback(
    (
      draggedChannel: Channel,
      targetCategoryId: string | null,
      insertIndex: number,
    ) => {
      if (!token || !activeServer || !canManageLayout) return;
      const isFlatMode = activeCategories.length === 0;

      if (isFlatMode) {
        const list = (
          draggedChannel.kind === "text" ? textChannels : voiceChannels
        ).filter((c) => c.id !== draggedChannel.id);
        const clamped = Math.max(0, Math.min(insertIndex, list.length));
        list.splice(clamped, 0, draggedChannel);
        const updates: ChannelReorderItem[] = list.map((ch, idx) => ({
          id: ch.id,
          position: idx,
          category_id: ch.category_id ?? null,
        }));
        const prevById = new Map(activeServer.channels.map((ch) => [ch.id, ch]));
        const hasChange = updates.some((u) => {
          const prev = prevById.get(u.id);
          return (
            !prev ||
            prev.position !== u.position ||
            (prev.category_id ?? null) !== (u.category_id ?? null)
          );
        });
        if (!hasChange) return;
        void reorderServerChannels(token, activeServer.id, {
          channels: updates,
        }).catch(() => {});
        return;
      }

      const sourceCategoryId = draggedChannel.category_id ?? null;
      const getGroupList = (catId: string | null) =>
        catId === null
          ? [...uncategorizedChannels]
          : [...(channelsByCategoryId.get(catId) ?? [])];

      const targetList = getGroupList(targetCategoryId).filter(
        (c) => c.id !== draggedChannel.id,
      );
      const clamped = Math.max(0, Math.min(insertIndex, targetList.length));
      targetList.splice(clamped, 0, {
        ...draggedChannel,
        category_id: targetCategoryId,
      });

      const updates: ChannelReorderItem[] = targetList.map((ch, idx) => ({
        id: ch.id,
        position: idx,
        category_id: targetCategoryId,
      }));

      if (sourceCategoryId !== targetCategoryId) {
        const sourceList = getGroupList(sourceCategoryId).filter(
          (c) => c.id !== draggedChannel.id,
        );
        sourceList.forEach((ch, idx) => {
          updates.push({
            id: ch.id,
            position: idx,
            category_id: sourceCategoryId,
          });
        });
      }

      if (updates.length > 0) {
        const prevById = new Map(activeServer.channels.map((ch) => [ch.id, ch]));
        const hasChange = updates.some((u) => {
          const prev = prevById.get(u.id);
          return (
            !prev ||
            prev.position !== u.position ||
            (prev.category_id ?? null) !== (u.category_id ?? null)
          );
        });
        if (!hasChange) return;
        void reorderServerChannels(token, activeServer.id, {
          channels: updates,
        }).catch(() => {});
      }
    },
    [
      token,
      activeServer,
      canManageLayout,
      activeCategories.length,
      textChannels,
      voiceChannels,
      uncategorizedChannels,
      channelsByCategoryId,
      reorderServerChannels,
    ],
  );

  const commitCategoryMove = useCallback(
    (draggedCatId: string, targetCatId: string, position: "before" | "after") => {
      if (!token || !activeServer || !canManageLayout) return;
      if (draggedCatId === targetCatId) return;
      const list = activeCategories.filter((c) => c.id !== draggedCatId);
      const draggedCat = activeCategories.find((c) => c.id === draggedCatId);
      if (!draggedCat) return;
      const targetIdx = list.findIndex((c) => c.id === targetCatId);
      if (targetIdx === -1) return;
      const insertIdx = position === "before" ? targetIdx : targetIdx + 1;
      list.splice(insertIdx, 0, draggedCat);
      const updates = list.map((cat, idx) => ({ id: cat.id, position: idx }));
      const prevPosById = new Map(
        activeCategories.map((cat) => [cat.id, cat.position]),
      );
      if (!updates.some((u) => prevPosById.get(u.id) !== u.position)) return;
      void reorderServerChannels(token, activeServer.id, {
        categories: updates,
      }).catch(() => {});
    },
    [token, activeServer, canManageLayout, activeCategories, reorderServerChannels],
  );

  isFlatModeRef.current = activeCategories.length === 0;
  commitDropRef.current = (item: DragItem, target: DropTarget) => {
    if (!canManageLayout) return;
    if (item.kind === "channel") {
      if (target.kind === "channel") {
        const targetChannel = visibleChannels.find(
          (c) => c.id === target.channelId,
        );
        if (!targetChannel) return;
        const targetCatId = targetChannel.category_id ?? null;
        const groupList =
          activeCategories.length === 0
            ? (targetChannel.kind === "text" ? textChannels : voiceChannels).filter(
                (c) => c.id !== item.channel.id,
              )
            : (targetCatId === null
                ? uncategorizedChannels
                : channelsByCategoryId.get(targetCatId) ?? []
              ).filter((c) => c.id !== item.channel.id);
        const idx = groupList.findIndex((c) => c.id === targetChannel.id);
        const insertIdx =
          idx === -1
            ? groupList.length
            : target.position === "before"
              ? idx
              : idx + 1;
        commitChannelMove(item.channel, targetCatId, insertIdx);
        return;
      }
      if (target.kind === "category-body") {
        const catChannels = channelsByCategoryId.get(target.categoryId) ?? [];
        commitChannelMove(item.channel, target.categoryId, catChannels.length);
        return;
      }
      if (target.kind === "uncategorized") {
        commitChannelMove(item.channel, null, uncategorizedChannels.length);
      }
      return;
    }
    if (item.kind === "category" && target.kind === "category-header") {
      commitCategoryMove(item.categoryId, target.categoryId, target.position);
    }
  };

  useEffect(() => {
    if (!canManageLayout) {
      clearDragState();
      return;
    }

    const isSameDropTarget = (
      a: DropTarget | null,
      b: DropTarget | null,
    ): boolean => {
      if (a === b) return true;
      if (!a || !b || a.kind !== b.kind) return false;
      if (a.kind === "uncategorized" && b.kind === "uncategorized") return true;
      if (a.kind === "category-body" && b.kind === "category-body") {
        return a.categoryId === b.categoryId;
      }
      if (a.kind === "channel" && b.kind === "channel") {
        return a.channelId === b.channelId && a.position === b.position;
      }
      if (a.kind === "category-header" && b.kind === "category-header") {
        return a.categoryId === b.categoryId && a.position === b.position;
      }
      return false;
    };

    const updateDropTarget = (next: DropTarget | null) => {
      if (!isSameDropTarget(dropTargetRef.current, next)) {
        dropTargetRef.current = next;
        setDropTarget(next);
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      let activeDrag = draggedItemRef.current;
      if (!activeDrag) {
        const pending = pendingDragRef.current;
        if (!pending) return;
        const dist = Math.hypot(
          e.clientX - pending.startX,
          e.clientY - pending.startY,
        );
        if (dist < 6) return;
        activeDrag = pending.item;
        pendingDragRef.current = null;
        draggedItemRef.current = activeDrag;
        setDraggedItem(activeDrag);
      }

      const container = scrollContainerRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        const edgeSize = 36;
        const maxSpeed = 8;
        if (e.clientY < rect.top + edgeSize && e.clientY >= rect.top - 24) {
          const ratio = Math.min(1, (rect.top + edgeSize - e.clientY) / edgeSize);
          autoScrollVelocityRef.current = -Math.max(
            2,
            Math.round(ratio * maxSpeed),
          );
        } else if (
          e.clientY > rect.bottom - edgeSize &&
          e.clientY <= rect.bottom + 24
        ) {
          const ratio = Math.min(
            1,
            (e.clientY - (rect.bottom - edgeSize)) / edgeSize,
          );
          autoScrollVelocityRef.current = Math.max(
            2,
            Math.round(ratio * maxSpeed),
          );
        } else {
          autoScrollVelocityRef.current = 0;
        }
        if (
          autoScrollVelocityRef.current !== 0 &&
          autoScrollRafRef.current === null
        ) {
          const step = () => {
            const el = scrollContainerRef.current;
            const v = autoScrollVelocityRef.current;
            if (!el || v === 0 || !draggedItemRef.current) {
              autoScrollRafRef.current = null;
              return;
            }
            el.scrollTop += v;
            autoScrollRafRef.current = window.requestAnimationFrame(step);
          };
          autoScrollRafRef.current = window.requestAnimationFrame(step);
        }
      }

      const elements = document.elementsFromPoint(e.clientX, e.clientY);
      let dndEl: HTMLElement | null = null;
      for (const el of elements) {
        if (el instanceof HTMLElement && el.dataset.dndKind) {
          dndEl = el;
          break;
        }
      }

      if (!dndEl) {
        updateDropTarget(null);
        return;
      }

      const dndKind = dndEl.dataset.dndKind;
      const dndId = dndEl.dataset.dndId ?? "";

      if (activeDrag.kind === "channel") {
        if (dndKind === "channel") {
          if (dndId === activeDrag.channel.id) {
            updateDropTarget(null);
            return;
          }
          if (
            isFlatModeRef.current &&
            dndEl.dataset.dndChannelKind !== activeDrag.channel.kind
          ) {
            updateDropTarget(null);
            return;
          }
          const rect = dndEl.getBoundingClientRect();
          const pos =
            e.clientY < rect.top + rect.height / 2 ? "before" : "after";
          updateDropTarget({ kind: "channel", channelId: dndId, position: pos });
          return;
        }
        if (dndKind === "category") {
          updateDropTarget({ kind: "category-body", categoryId: dndId });
          return;
        }
        if (dndKind === "uncategorized") {
          updateDropTarget({ kind: "uncategorized" });
          return;
        }
        updateDropTarget(null);
        return;
      }

      if (activeDrag.kind === "category") {
        if (dndKind === "category" && dndId !== activeDrag.categoryId) {
          const rect = dndEl.getBoundingClientRect();
          const pos =
            e.clientY < rect.top + rect.height / 2 ? "before" : "after";
          updateDropTarget({
            kind: "category-header",
            categoryId: dndId,
            position: pos,
          });
          return;
        }
        updateDropTarget(null);
      }
    };

    const finishPointerDrag = () => {
      const activeDrag = draggedItemRef.current;
      const target = dropTargetRef.current;
      if (activeDrag) {
        suppressClickRef.current = true;
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false;
          suppressClickTimerRef.current = null;
        }, 0);
        if (target) {
          commitDropRef.current(activeDrag, target);
        }
      }
      clearDragState();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        (draggedItemRef.current || pendingDragRef.current)
      ) {
        clearDragState();
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", finishPointerDrag);
    window.addEventListener("pointercancel", finishPointerDrag);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishPointerDrag);
      window.removeEventListener("pointercancel", finishPointerDrag);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [canManageLayout, clearDragState]);

  const startPointerDrag = useCallback(
    (e: React.PointerEvent, item: DragItem) => {
      if (!canManageLayout || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-dnd-ignore="true"]')) return;
      pendingDragRef.current = {
        item,
        startX: e.clientX,
        startY: e.clientY,
      };
    },
    [canManageLayout],
  );

  const shouldShowWhenCollapsed = useCallback(
    (channel: Channel) => {
      if (channel.id === activeChannelId) return true;
      const isMuted = Boolean(
        channel.muted || mutedChannelIds.includes(channel.id),
      );
      const hasMention =
        (mentionCountByChannel[channel.id] ?? 0) > 0 ||
        (mentionsByChannel[channel.id] ?? 0) > 0;
      const hasUnread =
        !isMuted &&
        (Boolean(unreadByChannel[channel.id]) || channel.unread_count > 0);
      if (hasMention || hasUnread) return true;
      if (channel.kind === "voice") {
        const hasUsers = (voicePresenceByChannel[channel.id]?.length ?? 0) > 0;
        const isConnected =
          voiceChannelId === channel.id &&
          voiceConnectionState !== "disconnected";
        if (hasUsers || isConnected) return true;
      }
      return false;
    },
    [
      activeChannelId,
      mutedChannelIds,
      mentionCountByChannel,
      mentionsByChannel,
      unreadByChannel,
      voicePresenceByChannel,
      voiceChannelId,
      voiceConnectionState,
    ],
  );

  const renderChannelRow = (channel: Channel) => {
    const isDropBefore =
      dropTarget?.kind === "channel" &&
      dropTarget.channelId === channel.id &&
      dropTarget.position === "before";
    const isDropAfter =
      dropTarget?.kind === "channel" &&
      dropTarget.channelId === channel.id &&
      dropTarget.position === "after";

    const isConnectedHere =
      voiceChannelId === channel.id && voiceConnectionState !== "disconnected";
    const effChannelPerms =
      channelPermMap.get(channel.id) ?? channel.my_permissions;
    const canConnectVoice =
      !selfTimedOut &&
      (isOwner || hasPermission(effChannelPerms, PERM.CONNECT_VOICE));
    const canSpeakVoice =
      isOwner || hasPermission(effChannelPerms, PERM.SPEAK_VOICE);
    const canStreamVideo =
      isOwner || hasPermission(effChannelPerms, PERM.STREAM_VIDEO);
    const canUseSoundboard =
      isOwner || hasPermission(effChannelPerms, PERM.USE_SOUNDBOARD);

    return (
      <div
        key={channel.id}
        data-dnd-kind="channel"
        data-dnd-id={channel.id}
        data-dnd-cat-id={channel.category_id ?? ""}
        data-dnd-channel-kind={channel.kind}
        onPointerDown={(e) => {
          e.stopPropagation();
          startPointerDrag(e, { kind: "channel", channel });
        }}
        className={`relative ${
          draggedItem?.kind === "channel" && draggedItem.channel.id === channel.id
            ? "opacity-50"
            : ""
        }`}
      >
        {isDropBefore && (
          <div className="pointer-events-none absolute -top-0.5 right-1 left-1 z-20 h-0.5 rounded-full bg-[#e879f9] shadow-[0_0_8px_#e879f9]" />
        )}
        {channel.kind === "text" ? (
          <TextChannelRow
            channel={channel}
            isActive={channel.id === activeChannelId}
            isPrivate={privateChannelIds.has(channel.id)}
            mentionCount={mentionCountByChannel[channel.id] ?? 0}
            canManageChannels={canManageChannels}
            canManageChannelPerms={canManageChannelPerms}
            onSelectTextChannel={handleSelectTextChannel}
            onOpenEditChannel={handleOpenEditChannel}
            onOpenChannelPermissions={onOpenChannelPermissions}
            onToggleMute={handleToggleChannelMute}
            onOpenContextMenu={handleOpenChannelContextMenu}
          />
        ) : (
          <VoiceChannelRow
            channel={channel}
            isConnectedHere={isConnectedHere}
            isChatActive={channel.id === activeChannelId}
            isPrivate={privateChannelIds.has(channel.id)}
            canConnectVoice={canConnectVoice}
            canSpeakVoice={canSpeakVoice}
            canStreamVideo={canStreamVideo}
            canUseSoundboard={canUseSoundboard}
            canManageChannels={canManageChannels}
            canManageChannelPerms={canManageChannelPerms}
            selfTimedOut={selfTimedOut}
            mentionCount={mentionCountByChannel[channel.id] ?? 0}
            voiceVideoCount={isConnectedHere ? voiceVideoCount : 0}
            currentUserId={currentUserId}
            currentUserAvatarUrl={currentUserAvatarUrl}
            wsPresence={
              voicePresenceByChannel[channel.id] ?? EMPTY_VOICE_PRESENCE
            }
            voiceParticipants={
              isConnectedHere ? voiceParticipants : EMPTY_VOICE_PARTICIPANTS
            }
            livekitByIdentity={
              isConnectedHere ? livekitByIdentity : EMPTY_LK_MAP
            }
            serverMemberMap={serverMemberMap}
            localMutedUsers={localMutedUsers}
            userVolumes={userVolumes}
            watchedStreamIds={
              isConnectedHere ? watchedStreamIds : EMPTY_WATCHED_IDS
            }
            onJoinVoice={handleJoinVoice}
            onOpenVoiceStage={handleOpenVoiceStage}
            onOpenChannelChat={handleOpenChannelChat}
            onOpenEditChannel={handleOpenEditChannel}
            onOpenChannelPermissions={onOpenChannelPermissions}
            onOpenContextMenu={handleOpenChannelContextMenu}
            onOpenProfilePopout={openProfilePopout}
            onOpenVoiceContextMenu={openVoiceContextMenu}
            onQuickToggleStream={handleQuickToggleStream}
          />
        )}
        {isDropAfter && (
          <div className="pointer-events-none absolute right-1 -bottom-0.5 left-1 z-20 h-0.5 rounded-full bg-[#e879f9] shadow-[0_0_8px_#e879f9]" />
        )}
      </div>
    );
  };

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col bg-[#2b2d31]"
    >
      <ResizeHandle
        edge="right"
        width={width}
        onResize={setWidth}
        onReset={resetWidth}
      />
      <div className="relative flex h-12 shrink-0 items-center justify-between border-b border-[#1e1f22] px-3">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (!activeServer) return;
            setServerMenuOpen((prev) => !prev);
          }}
          className={`flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-1.5 py-1 text-left text-sm font-bold text-white transition ${
            activeServer
              ? "cursor-pointer hover:bg-[#35373c]"
              : "cursor-default"
          }`}
        >
          <span className="truncate">
            {activeServer ? activeServer.name : "Zephord"}
          </span>
          {activeServer && (
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-[#b5bac1] transition-transform ${
                serverMenuOpen ? "rotate-180 text-white" : ""
              }`}
            />
          )}
        </button>

        {activeServer && canCreateInvite && (
          <button
            type="button"
            title="Mời bạn bè"
            onClick={onOpenInvite}
            className="ml-1 shrink-0 rounded p-1.5 text-[#b5bac1] transition hover:bg-[#35373c] hover:text-white"
          >
            <UserPlus className="h-4 w-4" />
          </button>
        )}

        {serverMenuOpen && activeServer && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute top-12 right-2 left-2 z-40 space-y-0.5 rounded-xl border border-[#b545f0]/30 bg-[#160f26] p-1.5 shadow-2xl"
          >
            {canCreateInvite && (
              <button
                type="button"
                onClick={() => {
                  setServerMenuOpen(false);
                  onOpenInvite();
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold text-[#e879f9] transition hover:bg-[#2a1d44] hover:text-white"
              >
                <span>Mời mọi người</span>
                <UserPlus className="h-3.5 w-3.5" />
              </button>
            )}

            {canOpenServerSettings && (
              <button
                type="button"
                onClick={() => {
                  setServerMenuOpen(false);
                  onOpenServerSettings();
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
              >
                <span>Cài đặt Máy chủ</span>
                <Settings className="h-3.5 w-3.5 text-[#b4a7d6]" />
              </button>
            )}

            {canManageChannels && (
              <button
                type="button"
                onClick={() => {
                  setServerMenuOpen(false);
                  onOpenCreateChannel("text");
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
              >
                <span>Tạo kênh mới</span>
                <Plus className="h-3.5 w-3.5 text-[#b4a7d6]" />
              </button>
            )}

            {canManageLayout && (
              <button
                type="button"
                onClick={() => {
                  setServerMenuOpen(false);
                  setCategoryModalState({ open: true, category: null });
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
              >
                <span>Tạo danh mục</span>
                <FolderPlus className="h-3.5 w-3.5 text-[#b4a7d6]" />
              </button>
            )}

            {!selfTimedOut && (
              <button
                type="button"
                onClick={() => {
                  setServerMenuOpen(false);
                  setNicknameModalOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
              >
                <span>Đổi biệt danh máy chủ</span>
                <Pencil className="h-3.5 w-3.5 text-[#b4a7d6]" />
              </button>
            )}

            {!isRealOwner && (
              <>
                {(canCreateInvite ||
                  canOpenServerSettings ||
                  canManageChannels) && (
                  <div className="my-1 h-[1px] bg-purple-500/20" />
                )}
                <button
                  type="button"
                  onClick={() => {
                    setServerMenuOpen(false);
                    setConfirmLeaveOpen(true);
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold text-rose-400 transition hover:bg-rose-500/20 hover:text-rose-200"
                >
                  <span>Rời máy chủ</span>
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            {isRealOwner &&
              !canCreateInvite &&
              !canOpenServerSettings &&
              !canManageChannels && (
                <div className="px-2.5 py-1.5 text-xs text-[#9A8EC2]">
                  {activeServer.name}
                </div>
              )}
          </div>
        )}
      </div>

      {activeServer && (
        <div className="shrink-0 border-b border-white/10 px-2 py-1.5">
          <button
            type="button"
            onClick={() => setEventsModalOpen(true)}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-[#d4cbe8] transition hover:bg-[#2a1d44]/70 hover:text-white"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Calendar className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
              <span className="truncate">Sự kiện</span>
            </span>
            {activeEventCount > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span>Đang diễn ra</span>
              </span>
            ) : scheduledEventCount > 0 ? (
              <span className="shrink-0 rounded-full border border-purple-400/30 bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#e879f9]">
                {scheduledEventCount} sự kiện
              </span>
            ) : null}
          </button>
          {(roleMenus.length > 0 || canManageRoleMenus) && (
            <button
              type="button"
              onClick={() => setRoleMenusModalOpen(true)}
              className="mt-0.5 flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-[#d4cbe8] transition hover:bg-[#2a1d44]/70 hover:text-white"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
                <span className="truncate">Vai trò</span>
              </span>
              {roleMenus.length > 0 && (
                <span className="shrink-0 rounded-full border border-purple-400/30 bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#e879f9]">
                  {roleMenus.length}
                </span>
              )}
            </button>
          )}
        </div>
      )}

      <div
        ref={scrollContainerRef}
        className={`flex-1 overflow-y-auto px-2 py-3 ${
          draggedItem ? "cursor-grabbing select-none" : ""
        }`}
      >
        {!activeServer ? (
          <div className="px-2 py-6 text-center text-xs text-[#949ba4]">
            Chưa có Máy chủ nào. Bấm dấu + ở cột trái để tạo hoặc tham gia.
          </div>
        ) : activeCategories.length === 0 ? (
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
                {textChannels.map((channel) => renderChannelRow(channel))}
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
                {voiceChannels.map((channel) => renderChannelRow(channel))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Uncategorized Channels / Drop Zone */}
            {(uncategorizedChannels.length > 0 ||
              (canManageLayout && draggedItem?.kind === "channel")) && (
              <div
                data-dnd-kind="uncategorized"
                className={`space-y-0.5 rounded-lg transition ${
                  dropTarget?.kind === "uncategorized"
                    ? "bg-[#b545f0]/10 ring-1 ring-[#e879f9]/70"
                    : ""
                }`}
              >
                {uncategorizedChannels.length === 0 &&
                canManageLayout &&
                draggedItem?.kind === "channel" ? (
                  <div className="px-2 py-2 text-center text-[11px] font-medium text-[#e879f9]">
                    Thả vào đây để gỡ khỏi danh mục
                  </div>
                ) : (
                  uncategorizedChannels.map((channel) =>
                    renderChannelRow(channel),
                  )
                )}
              </div>
            )}

            {/* Categorized Channels */}
            {activeCategories.map((category) => {
              const isCollapsed = collapsedCategoryIds.has(category.id);
              const catChannels = channelsByCategoryId.get(category.id) ?? [];
              const shownChannels = isCollapsed
                ? catChannels.filter(shouldShowWhenCollapsed)
                : catChannels;
              const isCatDropBefore =
                dropTarget?.kind === "category-header" &&
                dropTarget.categoryId === category.id &&
                dropTarget.position === "before";
              const isCatDropAfter =
                dropTarget?.kind === "category-header" &&
                dropTarget.categoryId === category.id &&
                dropTarget.position === "after";
              const isCatBodyDrop =
                dropTarget?.kind === "category-body" &&
                dropTarget.categoryId === category.id;

              return (
                <div key={category.id} className="relative space-y-0.5">
                  {isCatDropBefore && (
                    <div className="pointer-events-none absolute -top-1 right-1 left-1 z-20 h-0.5 rounded-full bg-[#e879f9] shadow-[0_0_8px_#e879f9]" />
                  )}
                  <div
                    data-dnd-kind="category"
                    data-dnd-id={category.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      startPointerDrag(e, {
                        kind: "category",
                        categoryId: category.id,
                      });
                    }}
                    onContextMenu={(e) => {
                      if (!canManageLayout) return;
                      e.preventDefault();
                      e.stopPropagation();
                      handleOpenCategoryContextMenu(
                        category,
                        e.clientX,
                        e.clientY,
                      );
                    }}
                    className={`group flex items-center justify-between rounded-md px-1 py-1 transition ${
                      draggedItem?.kind === "category" &&
                      draggedItem.categoryId === category.id
                        ? "opacity-50"
                        : ""
                    } ${
                      isCatBodyDrop
                        ? "bg-[#b545f0]/15 ring-1 ring-[#e879f9]/80"
                        : "hover:bg-[#35373c]/60"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleCategoryCollapse(category.id)}
                      className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] font-bold uppercase tracking-wider text-[#949ba4] transition hover:text-[#dbdee1]"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate">{category.name}</span>
                    </button>

                    {canManageLayout && (
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          data-dnd-ignore="true"
                          title="Đổi tên danh mục"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCategoryModalState({ open: true, category });
                          }}
                          className="hidden rounded p-0.5 text-[#949ba4] hover:text-white group-hover:block"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          data-dnd-ignore="true"
                          title="Tạo kênh trong danh mục"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenCreateChannel("text", category.id);
                          }}
                          className="rounded p-0.5 text-[#949ba4] hover:text-white"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {isCatDropAfter && (
                    <div className="pointer-events-none absolute right-1 -bottom-1 left-1 z-20 h-0.5 rounded-full bg-[#e879f9] shadow-[0_0_8px_#e879f9]" />
                  )}

                  {shownChannels.length > 0 && (
                    <div className="space-y-0.5">
                      {shownChannels.map((channel) => renderChannelRow(channel))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <GamingModePill onOpenGamingSettings={onOpenGamingSettings} />
      <UserPanel />

      {channelContextMenu &&
        createPortal(
          <div
            data-zephord-contextmenu="channel-popup"
            style={{
              left: channelContextMenu.x,
              top: channelContextMenu.y,
            }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-52 rounded-lg border border-[#b545f0]/30 bg-[#160f26] p-1.5 shadow-xl"
          >
            <div className="truncate px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#9A8EC2]">
              {channelContextMenu.channel.kind === "text" ? "#" : ""}
              {channelContextMenu.channel.name}
            </div>
            <button
              type="button"
              onClick={() => {
                void markChannelRead(channelContextMenu.channel.id, token);
                setChannelContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
            >
              <CheckCheck className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Đánh dấu đã đọc</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const target = channelContextMenu.channel;
                const isCurrentlyMuted = Boolean(
                  target.muted || mutedChannelIds.includes(target.id),
                );
                setChannelContextMenu(null);
                handleToggleChannelMute(target.id, !isCurrentlyMuted);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
            >
              {channelContextMenu.channel.muted ||
              mutedChannelIds.includes(channelContextMenu.channel.id) ? (
                <>
                  <Bell className="h-3.5 w-3.5 text-[#e879f9]" />
                  <span>Bật thông báo</span>
                </>
              ) : (
                <>
                  <BellOff className="h-3.5 w-3.5 text-[#9A8EC2]" />
                  <span>Tắt thông báo</span>
                </>
              )}
            </button>

            {(canManageChannels || canManageChannelPerms) && (
              <>
                <div className="my-1 h-[1px] bg-purple-500/20" />
                {canManageChannels && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = channelContextMenu.channel;
                      setChannelContextMenu(null);
                      setEditingChannel(target);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
                    <span>Chỉnh sửa kênh</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const target = channelContextMenu.channel;
                    setChannelContextMenu(null);
                    onOpenChannelPermissions(target);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
                >
                  <Shield className="h-3.5 w-3.5 text-[#c4b5fd]" />
                  <span>Phân quyền kênh</span>
                </button>
                {canManageChannels && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = channelContextMenu.channel;
                      setChannelContextMenu(null);
                      setDeletingContextChannel(target);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-semibold text-rose-400 transition hover:bg-rose-500/20 hover:text-rose-200"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Xóa kênh</span>
                  </button>
                )}
              </>
            )}
          </div>,
          document.body,
        )}

      {categoryContextMenu &&
        createPortal(
          <div
            data-zephord-contextmenu="category-popup"
            style={{
              left: categoryContextMenu.x,
              top: categoryContextMenu.y,
            }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-48 rounded-lg border border-[#b545f0]/30 bg-[#160f26] p-1.5 shadow-xl"
          >
            <div className="truncate px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#9A8EC2]">
              {categoryContextMenu.category.name}
            </div>
            <button
              type="button"
              onClick={() => {
                const target = categoryContextMenu.category;
                setCategoryContextMenu(null);
                setCategoryModalState({ open: true, category: target });
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
            >
              <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Đổi tên danh mục</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const target = categoryContextMenu.category;
                setCategoryContextMenu(null);
                setDeletingCategory(target);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-semibold text-rose-400 transition hover:bg-rose-500/20 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Xóa danh mục</span>
            </button>
          </div>,
          document.body,
        )}

      {categoryModalState.open && (
        <Suspense fallback={null}>
          <CategoryModal
            open={categoryModalState.open}
            serverId={activeServer?.id ?? null}
            category={categoryModalState.category}
            onClose={() =>
              setCategoryModalState({ open: false, category: null })
            }
          />
        </Suspense>
      )}

      {editingChannel && (
        <Suspense fallback={null}>
          <EditChannelModal
            channel={editingChannel}
            onClose={() => setEditingChannel(null)}
            onOpenPermissions={onOpenChannelPermissions}
          />
        </Suspense>
      )}

      {nicknameModalOpen && activeServer && (
        <Suspense fallback={null}>
          <EditNicknameModal
            open={nicknameModalOpen}
            serverId={activeServer.id}
            targetId="@me"
            targetOriginalName={
              myMember?.display_name ||
              myMember?.username ||
              currentUser?.display_name ||
              currentUser?.username ||
              "Bạn"
            }
            currentNickname={myMember?.nickname ?? null}
            onClose={() => setNicknameModalOpen(false)}
          />
        </Suspense>
      )}

      {eventsModalOpen && activeServer && (
        <Suspense fallback={null}>
          <ServerEventsModal
            open={eventsModalOpen}
            serverId={activeServer.id}
            serverName={activeServer.name}
            onClose={() => setEventsModalOpen(false)}
            onSelectVoiceChannel={handleSelectEventVoiceChannel}
          />
        </Suspense>
      )}

      {roleMenusModalOpen && activeServer && (
        <Suspense fallback={null}>
          <SelfRolesModal
            open={roleMenusModalOpen}
            serverId={activeServer.id}
            serverName={activeServer.name}
            onClose={() => setRoleMenusModalOpen(false)}
          />
        </Suspense>
      )}

      <ZephordConfirmModal
        open={Boolean(deletingCategory)}
        title="Xóa danh mục"
        description={`Bạn có chắc chắn muốn xóa danh mục "${
          deletingCategory?.name ?? ""
        }" không? Các kênh bên trong sẽ không bị xóa mà được chuyển ra ngoài danh mục.`}
        confirmLabel="Xóa danh mục"
        cancelLabel="Hủy"
        variant="danger"
        loading={deletingCategoryLoading}
        onConfirm={() => void handleConfirmDeleteCategory()}
        onCancel={() => {
          if (!deletingCategoryLoading) setDeletingCategory(null);
        }}
      />

      <ZephordConfirmModal
        open={confirmLeaveOpen && Boolean(activeServer) && !isRealOwner}
        title="Rời máy chủ"
        description={`Bạn có chắc chắn muốn rời khỏi máy chủ "${
          activeServer?.name ?? ""
        }" không? Bạn sẽ cần mã mời mới nếu muốn tham gia lại.`}
        confirmLabel="Rời máy chủ"
        cancelLabel="Hủy"
        variant="danger"
        loading={leavingServer}
        onConfirm={() => void handleConfirmLeaveServer()}
        onCancel={() => {
          if (!leavingServer) setConfirmLeaveOpen(false);
        }}
      />

      <ZephordConfirmModal
        open={Boolean(deletingContextChannel)}
        title="Xóa kênh"
        description={`Bạn có chắc chắn muốn xóa ${
          deletingContextChannel?.kind === "text"
            ? `kênh #${deletingContextChannel?.name ?? ""}`
            : `phòng thoại "${deletingContextChannel?.name ?? ""}"`
        } không? Toàn bộ tin nhắn và dữ liệu trong kênh này sẽ bị xóa vĩnh viễn và không thể khôi phục.`}
        confirmLabel="Xóa kênh"
        cancelLabel="Hủy"
        variant="danger"
        loading={deletingChannelLoading}
        onConfirm={() => void handleConfirmDeleteContextChannel()}
        onCancel={() => {
          if (!deletingChannelLoading) setDeletingContextChannel(null);
        }}
      />
    </aside>
  );
}
