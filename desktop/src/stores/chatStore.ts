import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { hasMentionForUser } from "../lib/mentions";
import {
  computeRolePreviewChannelPermissions,
  hasPermission,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
  type RolePreviewState,
} from "../lib/permissions";
import {
  playSoundboardAudio,
  preloadSoundboardBuffers,
} from "../lib/sound";
import { playNotificationPing } from "../lib/uiSounds";
import { wsClient, type WsConnectionStatus } from "../lib/ws";
import type {
  Attachment,
  CategoryPositionItem,
  Channel,
  ChannelCategory,
  ChannelKind,
  ChannelPermissionOverwrite,
  ChannelReorderItem,
  Invite,
  Message,
  PollVoteResponse,
  Role,
  ServerMember,
  ServerSound,
  ServerSummary,
  ServerWithChannels,
  ServerWsEvent,
  ThreadSummary,
  UserActivity,
  VoicePresenceState,
} from "../types/api";
import { useDmCallStore } from "./useDmCallStore";
import { useEmojiStore } from "./emojiStore";
import { useEventStore } from "./eventStore";
import { useGamingModeStore } from "./gamingModeStore";
import { useNotificationStore } from "./notificationStore";
import { useRoleMenuStore } from "./roleMenuStore";
import { useSettingsStore } from "./settingsStore";
import { useSocialStore } from "./useSocialStore";
import { useThreadStore } from "./threadStore";
import { useVoiceStore } from "./voiceStore";

export interface TypingUser {
  userId: string;
  username: string;
  expiresAt: number;
}

export interface ProfilePopoutAnchor {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface VoiceContextMenuState {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  isLocal: boolean;
  x: number;
  y: number;
}

export function getMemberDisplayName(
  member?: Pick<ServerMember, "nickname" | "display_name" | "username"> | null,
  fallback = "Người dùng",
): string {
  const nick = member?.nickname?.trim();
  if (nick) return nick;
  return member?.display_name || member?.username || fallback;
}

export interface ChatSessionUser {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
}

interface ChatState {
  currentToken: string | null;
  currentUser: ChatSessionUser | null;
  selfActivity: UserActivity | null | undefined;
  servers: ServerWithChannels[];
  categoriesByServer: Record<string, ChannelCategory[]>;
  membersByServer: Record<string, ServerMember[]>;
  rolesByServer: Record<string, Role[]>;
  overwritesByServer: Record<string, ChannelPermissionOverwrite[]>;
  rolePreview: RolePreviewState | null;
  soundsByServer: Record<string, ServerSound[]>;
  activeSoundToast: {
    id: string;
    emoji: string;
    name: string;
    triggeredByName: string;
  } | null;
  inspectedMemberUserId: string | null;
  profilePopout: {
    userId: string;
    anchorRect: ProfilePopoutAnchor;
  } | null;
  voiceContextMenu: VoiceContextMenuState | null;
  moderationNotice: string | null;
  actionNotice: string | null;
  pendingVoiceModeration: {
    server_id: string;
    server_muted: boolean;
    server_deafened: boolean;
    move_to_channel_id: string | null;
  } | null;
  activeServerId: string | null;
  activeChannelId: string | null;
  messagesByChannel: Record<string, Message[]>;
  pinsByChannel: Record<string, Message[]>;
  loadingPinsChannelId: string | null;
  hasMoreByChannel: Record<string, boolean>;
  hasNewerByChannel: Record<string, boolean>;
  loadingNewerByChannel: Record<string, boolean>;
  detachedNewCountByChannel: Record<string, number>;
  jumpNotice: string | null;
  scrollTarget: {
    channelId: string;
    messageId: string;
    nonce: number;
  } | null;
  presentScrollTarget: {
    channelId: string;
    nonce: number;
  } | null;
  loadingMessagesChannelId: string | null;
  loadingServers: boolean;
  typingByChannel: Record<string, TypingUser[]>;
  slowmodeUntilByChannel: Record<string, number>;
  mentionCountByChannel: Record<string, number>;
  voicePresenceByChannel: Record<string, VoicePresenceState[]>;
  wsStatus: WsConnectionStatus;
  wsError: string | null;
  lastTypingSentAt: number;

  setCurrentSession: (
    token: string | null,
    user: ChatSessionUser | null,
  ) => void;
  connectWs: (token: string) => void;
  disconnectWs: () => void;
  reset: () => void;
  clearWsError: () => void;
  clearJumpNotice: () => void;
  clearScrollTarget: () => void;
  clearPresentScrollTarget: () => void;
  setChannelSlowmodeUntil: (channelId: string, untilMs: number | null) => void;
  updateMemberNickname: (
    token: string,
    serverId: string,
    targetId: string,
    nickname: string | null,
  ) => Promise<{ server_id: string; user_id: string; nickname: string | null }>;
  openMemberMenu: (userId: string) => void;
  closeMemberMenu: () => void;
  openProfilePopout: (userId: string, anchorRect: ProfilePopoutAnchor) => void;
  closeProfilePopout: () => void;
  openVoiceContextMenu: (menu: VoiceContextMenuState) => void;
  closeVoiceContextMenu: () => void;
  clearModerationNotice: () => void;
  clearActionNotice: () => void;
  consumePendingVoiceModeration: () => void;

  loadServers: (token: string) => Promise<void>;
  syncServersAndPermissions: (token: string) => Promise<void>;
  pruneInactiveChannelCaches: () => void;
  flushInactiveChannelCaches: () => number;
  loadServerMembers: (token: string, serverId: string) => Promise<void>;
  loadServerRoles: (token: string, serverId: string) => Promise<void>;
  loadServerCategories: (token: string, serverId: string) => Promise<void>;
  loadServerOverwrites: (
    token: string,
    serverId: string,
  ) => Promise<ChannelPermissionOverwrite[]>;
  setOverwritesForChannel: (
    serverId: string,
    channelId: string,
    overwrite: ChannelPermissionOverwrite,
  ) => void;
  setServerOverwrites: (
    serverId: string,
    overwrites: ChannelPermissionOverwrite[],
  ) => void;
  startRolePreview: (
    token: string,
    serverId: string,
    roleId: string,
  ) => Promise<void>;
  stopRolePreview: () => void;
  loadServerSounds: (token: string, serverId: string) => Promise<void>;
  setRolesForServer: (serverId: string, roles: Role[]) => void;
  setMembersForServer: (serverId: string, members: ServerMember[]) => void;
  selectServer: (token: string, serverId: string) => Promise<void>;
  selectChannel: (token: string, channelId: string) => Promise<void>;
  markActiveChannelRead: () => void;
  loadOlderMessages: (token: string, channelId: string) => Promise<void>;
  jumpToMessage: (
    channelId: string,
    messageId: string,
    token?: string | null,
  ) => Promise<boolean>;
  loadNewerMessages: (
    channelId: string,
    token?: string | null,
  ) => Promise<void>;
  jumpToPresent: (
    channelId: string,
    token?: string | null,
  ) => Promise<void>;
  loadPins: (token: string, channelId: string) => Promise<void>;

  createServer: (token: string, name: string) => Promise<ServerWithChannels>;
  updateServer: (
    token: string,
    serverId: string,
    payload: {
      name?: string;
      icon_url?: string | null;
      clear_icon?: boolean;
    },
  ) => Promise<ServerSummary>;
  transferServerOwnership: (
    token: string,
    serverId: string,
    newOwnerId: string,
    password: string,
    successNotice?: string,
  ) => Promise<void>;
  leaveServer: (token: string, serverId: string) => Promise<void>;
  deleteServer: (
    token: string,
    serverId: string,
    confirmName: string,
  ) => Promise<void>;
  joinServerByInvite: (token: string, code: string) => Promise<ServerWithChannels>;
  createChannel: (
    token: string,
    serverId: string,
    payload: {
      name: string;
      kind: ChannelKind;
      topic?: string | null;
      category_id?: string | null;
      is_private?: boolean;
      allowed_role_ids?: string[];
    },
  ) => Promise<Channel>;
  updateChannel: (
    token: string,
    channelId: string,
    payload: {
      name?: string;
      topic?: string | null;
      category_id?: string | null;
      slowmode_seconds?: number;
    },
  ) => Promise<Channel>;
  deleteChannel: (token: string, channelId: string) => Promise<void>;
  createCategory: (
    token: string,
    serverId: string,
    name: string,
  ) => Promise<ChannelCategory>;
  updateCategory: (
    token: string,
    serverId: string,
    categoryId: string,
    name: string,
  ) => Promise<ChannelCategory>;
  deleteCategory: (
    token: string,
    serverId: string,
    categoryId: string,
  ) => Promise<void>;
  reorderServerChannels: (
    token: string,
    serverId: string,
    payload: {
      categories?: CategoryPositionItem[];
      channels?: ChannelReorderItem[];
    },
  ) => Promise<void>;
  getServerInvite: (token: string, serverId: string) => Promise<Invite>;
  createInvite: (
    token: string,
    serverId: string,
    payload?: {
      max_uses?: number | null;
      expires_in_hours?: number | null;
      force_new?: boolean;
    },
  ) => Promise<Invite>;

  togglePinMessage: (
    token: string,
    channelId: string,
    message: Message,
  ) => Promise<void>;
  toggleChannelMute: (
    token: string,
    channelId: string,
    muted: boolean,
  ) => Promise<void>;

  sendMessage: (
    channelId: string,
    content: string,
    replyToMessage?: Message | null,
    attachments?: Attachment[],
    existingTempId?: string,
  ) => boolean;
  retryMessage: (channelId: string, tempId: string) => void;
  dismissFailedMessage: (channelId: string, tempId: string) => void;
  editMessage: (messageId: string, content: string) => boolean;
  editingMessageId: string | null;
  setMessageThreadSummary: (
    channelId: string,
    messageId: string,
    threadSummary: ThreadSummary | null,
  ) => void;
  setEditingMessageId: (messageId: string | null) => void;
  applyPollBroadcastUpdate: (payload: {
    channel_id: string;
    message_id: string;
    poll_id: string;
    total_votes: number;
    closed_at: string | null;
    is_closed: boolean;
    options: Array<{ id: string; vote_count: number }>;
  }) => void;
  applyPollVoteResponse: (res: PollVoteResponse) => void;
  deleteMessage: (messageId: string) => boolean;
  toggleReaction: (
    channelId: string,
    messageId: string,
    emoji: string,
  ) => boolean;
  sendTyping: (channelId: string) => void;
  playSound: (serverId: string, channelId: string, soundId: string) => boolean;
  handleWsEvent: (event: ServerWsEvent) => void;
}

const MAX_CACHED_CHANNELS = 15;
const MAX_MESSAGES_PER_CACHED_CHANNEL = 60;
const CHANNEL_REVALIDATE_COOLDOWN_MS = 5000;

const typingTimers = new Map<string, number>();
const pendingMessageTimers = new Map<string, number>();
const pendingOpRollbacks = new Map<
  string,
  { targetKey: string; rollback: () => void; timer: number }
>();
let serversSyncTimer: number | null = null;
let soundToastTimer: number | null = null;
let wsNoticeTimer: number | null = null;
const recentSelfSoundPlays = new Map<string, number>();
let lastLocalSoundPlayAt = 0;
let channelCacheLru: string[] = [];
const lastChannelFetchAt = new Map<string, number>();
const inflightChannelFetches = new Set<string>();
let channelJumpReqSeq = 0;
let channelScrollNonce = 0;
const channelHistorySeq = new Map<string, number>();
const loadNewerCooldownUntil = new Map<string, number>();
const pendingPresentOptimistic = new Map<
  string,
  { channelId: string; msg: Message }
>();

function getChannelHistorySeq(channelId: string): number {
  return channelHistorySeq.get(channelId) ?? 0;
}

function bumpChannelHistorySeq(channelId: string): number {
  const next = (channelHistorySeq.get(channelId) ?? 0) + 1;
  channelHistorySeq.set(channelId, next);
  return next;
}

function resolveChatToken(
  override: string | null | undefined,
  currentToken: string | null,
): string | null {
  if (override) return override;
  if (currentToken) return currentToken;
  if (typeof window !== "undefined") {
    return window.localStorage.getItem("zephord_jwt");
  }
  return null;
}

function clearPendingOpByTarget(targetKey: string): void {
  for (const [opId, entry] of pendingOpRollbacks.entries()) {
    if (entry.targetKey === targetKey) {
      window.clearTimeout(entry.timer);
      pendingOpRollbacks.delete(opId);
    }
  }
}

function clearPendingMessageTimer(tempId: string): void {
  const timer = pendingMessageTimers.get(tempId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    pendingMessageTimers.delete(tempId);
  }
}

function touchChannelLru(channelId: string): void {
  channelCacheLru = channelCacheLru.filter((id) => id !== channelId);
  channelCacheLru.push(channelId);
  if (channelCacheLru.length > MAX_CACHED_CHANNELS * 2) {
    channelCacheLru = channelCacheLru.slice(-MAX_CACHED_CHANNELS);
  }
}

function sortCategories(list: ChannelCategory[]): ChannelCategory[] {
  return [...list].sort(
    (a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at),
  );
}

function sortChannels(list: Channel[]): Channel[] {
  return [...list].sort(
    (a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at),
  );
}

function trimMessageList(list: Message[]): Message[] {
  return list.length > MAX_MESSAGES_PER_CACHED_CHANNEL
    ? list.slice(-MAX_MESSAGES_PER_CACHED_CHANNEL)
    : list;
}

function mergeLatestMessages(
  existing: Message[],
  latest: Message[],
): Message[] {
  if (existing.length === 0) return latest;
  const byId = new Map<string, Message>();
  const latestOldestMs =
    latest.length > 0
      ? Date.parse(latest[0].created_at)
      : Number.POSITIVE_INFINITY;

  for (const msg of existing) {
    if (msg.optimistic || msg.sendFailed) {
      byId.set(msg.id, msg);
      continue;
    }
    const createdMs = Date.parse(msg.created_at);
    if (!Number.isNaN(createdMs) && createdMs < latestOldestMs) {
      byId.set(msg.id, msg);
    }
  }
  for (const msg of latest) {
    byId.set(msg.id, msg);
  }

  return Array.from(byId.values()).sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );
}

function enforceChannelCacheLru(
  state: {
    messagesByChannel: Record<string, Message[]>;
    pinsByChannel: Record<string, Message[]>;
    hasMoreByChannel: Record<string, boolean>;
    hasNewerByChannel?: Record<string, boolean>;
  },
  keepChannelId: string | null,
): {
  messagesByChannel: Record<string, Message[]>;
  pinsByChannel: Record<string, Message[]>;
  hasMoreByChannel: Record<string, boolean>;
  hasNewerByChannel?: Record<string, boolean>;
} {
  const orderedIds: string[] = [];
  for (let i = channelCacheLru.length - 1; i >= 0; i -= 1) {
    const cid = channelCacheLru[i];
    if (cid !== keepChannelId && !orderedIds.includes(cid)) {
      orderedIds.push(cid);
    }
  }
  for (const cid of Object.keys(state.messagesByChannel)) {
    if (cid !== keepChannelId && !orderedIds.includes(cid)) {
      orderedIds.push(cid);
    }
  }

  const keepSet = new Set<string>();
  if (keepChannelId) {
    keepSet.add(keepChannelId);
  }
  for (const cid of orderedIds) {
    if (keepSet.size >= MAX_CACHED_CHANNELS) break;
    keepSet.add(cid);
  }

  const nextMessages: Record<string, Message[]> = {};
  for (const cid of keepSet) {
    const list = state.messagesByChannel[cid];
    if (list) {
      const isDetached = Boolean(state.hasNewerByChannel?.[cid]);
      nextMessages[cid] =
        cid === keepChannelId || isDetached ? list : trimMessageList(list);
    }
  }

  const nextPins: Record<string, Message[]> = {};
  for (const cid of keepSet) {
    const pins = state.pinsByChannel[cid];
    if (pins) {
      nextPins[cid] = pins;
    }
  }

  const nextHasMore: Record<string, boolean> = {};
  for (const cid of keepSet) {
    if (cid in state.hasMoreByChannel) {
      nextHasMore[cid] = state.hasMoreByChannel[cid];
    }
  }

  const nextHasNewer: Record<string, boolean> | undefined =
    state.hasNewerByChannel ? {} : undefined;
  if (nextHasNewer && state.hasNewerByChannel) {
    for (const cid of keepSet) {
      if (cid in state.hasNewerByChannel) {
        nextHasNewer[cid] = state.hasNewerByChannel[cid];
      }
    }
  }

  return {
    messagesByChannel: nextMessages,
    pinsByChannel: nextPins,
    hasMoreByChannel: nextHasMore,
    ...(nextHasNewer ? { hasNewerByChannel: nextHasNewer } : {}),
  };
}

function insertMessageRestored(
  list: Message[],
  msg: Message,
  fallbackIndex: number,
): Message[] {
  if (list.some((m) => m.id === msg.id)) return list;
  const targetMs = Date.parse(msg.created_at);
  if (!Number.isNaN(targetMs)) {
    const nextIdx = list.findIndex((m) => {
      const ms = Date.parse(m.created_at);
      return !Number.isNaN(ms) && ms > targetMs;
    });
    if (nextIdx >= 0) {
      return [...list.slice(0, nextIdx), msg, ...list.slice(nextIdx)];
    }
    if (list.length > 0) {
      const lastMs = Date.parse(list[list.length - 1].created_at);
      if (!Number.isNaN(lastMs) && lastMs <= targetMs) {
        return [...list, msg];
      }
    }
  }
  const clamped = Math.max(0, Math.min(fallbackIndex, list.length));
  return [...list.slice(0, clamped), msg, ...list.slice(clamped)];
}

function takeFailedPresentOptimisticForChannel(
  channelId: string,
  fallbackError: string,
): Message[] {
  const restored: Message[] = [];
  for (const [tempKey, entry] of pendingPresentOptimistic.entries()) {
    if (entry.channelId !== channelId) continue;
    pendingPresentOptimistic.delete(tempKey);
    clearPendingMessageTimer(tempKey);
    restored.push(
      entry.msg.optimistic || entry.msg.sendFailed
        ? {
            ...entry.msg,
            optimistic: false,
            sendFailed: true,
            sendError: entry.msg.sendError ?? fallbackError,
          }
        : entry.msg,
    );
  }
  return restored;
}

function patchMessagesInChannels(
  byChannel: Record<string, Message[]>,
  targetChannelIds: Set<string> | null,
  matcher: (msg: Message) => Message | null,
): { next: Record<string, Message[]>; changed: boolean } {
  const next: Record<string, Message[]> = {};
  let anyChanged = false;

  for (const [cid, list] of Object.entries(byChannel)) {
    if (targetChannelIds && !targetChannelIds.has(cid)) {
      next[cid] = list;
      continue;
    }
    let listChanged = false;
    const updatedList = list.map((m) => {
      const patched = matcher(m);
      if (patched) {
        listChanged = true;
        return patched;
      }
      return m;
    });
    if (listChanged) {
      next[cid] = updatedList;
      anyChanged = true;
    } else {
      next[cid] = list;
    }
  }

  return { next, changed: anyChanged };
}

function pickDefaultTextChannel(server: ServerWithChannels | undefined): string | null {
  if (!server) return null;
  const textChannel = server.channels.find((c) => c.kind === "text");
  return textChannel?.id ?? server.channels[0]?.id ?? null;
}

function patchMessageThreadSummaryInState(
  state: ChatState,
  channelId: string,
  messageId: string,
  updater: (prev: ThreadSummary | null | undefined) => ThreadSummary | null,
): Partial<ChatState> | ChatState {
  const list = state.messagesByChannel[channelId];
  if (!list) return state;
  let changed = false;
  const nextList = list.map((m) => {
    if (m.id !== messageId) return m;
    changed = true;
    return { ...m, thread_summary: updater(m.thread_summary) };
  });
  if (!changed) return state;
  return {
    messagesByChannel: {
      ...state.messagesByChannel,
      [channelId]: nextList,
    },
  };
}

function purgeServerFromChatState(
  state: ChatState,
  serverId: string,
): Partial<ChatState> {
  useThreadStore.getState().purgeServerThreads(serverId);
  useEventStore.getState().purgeServerEvents(serverId);
  useRoleMenuStore.getState().purgeServerRoleMenus(serverId);
  const removedServer = state.servers.find((s) => s.id === serverId);
  const channelIds = new Set(removedServer?.channels.map((c) => c.id) ?? []);
  const remainingServers = state.servers.filter((s) => s.id !== serverId);

  const { [serverId]: _cat, ...restCategories } = state.categoriesByServer;
  const { [serverId]: _m, ...restMembers } = state.membersByServer;
  const { [serverId]: _r, ...restRoles } = state.rolesByServer;
  const { [serverId]: _ow, ...restOverwrites } = state.overwritesByServer;
  const { [serverId]: _snd, ...restSounds } = state.soundsByServer;

  const nextMessages: Record<string, Message[]> = {};
  for (const [cid, list] of Object.entries(state.messagesByChannel)) {
    if (!channelIds.has(cid)) {
      nextMessages[cid] = list;
    } else {
      lastChannelFetchAt.delete(cid);
    }
  }

  const nextPins: Record<string, Message[]> = {};
  for (const [cid, list] of Object.entries(state.pinsByChannel)) {
    if (!channelIds.has(cid)) nextPins[cid] = list;
  }

  const nextHasMore: Record<string, boolean> = {};
  for (const [cid, val] of Object.entries(state.hasMoreByChannel)) {
    if (!channelIds.has(cid)) nextHasMore[cid] = val;
  }

  const nextHasNewer: Record<string, boolean> = {};
  for (const [cid, val] of Object.entries(state.hasNewerByChannel)) {
    if (!channelIds.has(cid)) nextHasNewer[cid] = val;
  }

  const nextLoadingNewer: Record<string, boolean> = {};
  for (const [cid, val] of Object.entries(state.loadingNewerByChannel)) {
    if (!channelIds.has(cid)) nextLoadingNewer[cid] = val;
  }

  const nextDetachedNew: Record<string, number> = {};
  for (const [cid, val] of Object.entries(state.detachedNewCountByChannel)) {
    if (!channelIds.has(cid)) nextDetachedNew[cid] = val;
  }

  for (const cid of channelIds) {
    channelHistorySeq.delete(cid);
    loadNewerCooldownUntil.delete(cid);
  }

  const nextTyping: Record<string, TypingUser[]> = {};
  for (const [cid, list] of Object.entries(state.typingByChannel)) {
    if (!channelIds.has(cid)) nextTyping[cid] = list;
  }

  const nextMentions: Record<string, number> = {};
  for (const [cid, val] of Object.entries(state.mentionCountByChannel)) {
    if (!channelIds.has(cid)) nextMentions[cid] = val;
  }

  const nextVoicePresence: Record<string, VoicePresenceState[]> = {};
  for (const [cid, list] of Object.entries(state.voicePresenceByChannel)) {
    if (!channelIds.has(cid)) nextVoicePresence[cid] = list;
  }

  const wasActiveServer = state.activeServerId === serverId;
  const fallbackServer = wasActiveServer
    ? (remainingServers[0] ?? null)
    : null;
  const fallbackChannelId = wasActiveServer
    ? pickDefaultTextChannel(fallbackServer ?? undefined)
    : state.activeChannelId;

  useEmojiStore.getState().removeServerEmojis(serverId);

  return {
    servers: remainingServers,
    categoriesByServer: restCategories,
    membersByServer: restMembers,
    rolesByServer: restRoles,
    overwritesByServer: restOverwrites,
    soundsByServer: restSounds,
    messagesByChannel: nextMessages,
    pinsByChannel: nextPins,
    hasMoreByChannel: nextHasMore,
    hasNewerByChannel: nextHasNewer,
    loadingNewerByChannel: nextLoadingNewer,
    detachedNewCountByChannel: nextDetachedNew,
    typingByChannel: nextTyping,
    mentionCountByChannel: nextMentions,
    voicePresenceByChannel: nextVoicePresence,
    inspectedMemberUserId: null,
    rolePreview:
      state.rolePreview?.serverId === serverId ? null : state.rolePreview,
    ...(wasActiveServer
      ? {
          activeServerId: fallbackServer?.id ?? null,
          activeChannelId: fallbackChannelId,
        }
      : {}),
  };
}

function clearChannelUnreadInServers(
  servers: ServerWithChannels[],
  channelId: string,
): ServerWithChannels[] {
  return servers.map((server) => ({
    ...server,
    channels: server.channels.map((c) =>
      c.id === channelId ? { ...c, unread_count: 0 } : c,
    ),
  }));
}

function patchPollInMessageList(
  list: Message[] | undefined,
  patch: {
    message_id: string;
    poll_id: string;
    total_votes: number;
    closed_at: string | null;
    is_closed: boolean;
    options: Array<{ id: string; vote_count: number }>;
  },
  countsById: Map<string, number>,
  myOptionIds?: string[],
): Message[] | undefined {
  if (!list) return undefined;
  let changed = false;
  const next = list.map((m) => {
    if (m.id !== patch.message_id || !m.poll || m.poll.id !== patch.poll_id) {
      return m;
    }
    changed = true;
    return {
      ...m,
      poll: {
        ...m.poll,
        total_votes: patch.total_votes,
        closed_at: patch.closed_at,
        is_closed: patch.is_closed,
        options: m.poll.options.map((opt) => {
          const voteCount = countsById.get(opt.id);
          return voteCount === undefined ? opt : { ...opt, vote_count: voteCount };
        }),
        ...(myOptionIds !== undefined ? { my_option_ids: myOptionIds } : {}),
      },
    };
  });
  return changed ? next : undefined;
}

function patchPollInStore(
  state: Pick<ChatState, "messagesByChannel" | "pinsByChannel">,
  patch: {
    channel_id: string;
    message_id: string;
    poll_id: string;
    total_votes: number;
    closed_at: string | null;
    is_closed: boolean;
    options: Array<{ id: string; vote_count: number }>;
  },
  myOptionIds?: string[],
): Partial<ChatState> {
  const countsById = new Map(patch.options.map((o) => [o.id, o.vote_count]));
  const nextMsgs = patchPollInMessageList(
    state.messagesByChannel[patch.channel_id],
    patch,
    countsById,
    myOptionIds,
  );
  const nextPins = patchPollInMessageList(
    state.pinsByChannel[patch.channel_id],
    patch,
    countsById,
    myOptionIds,
  );
  if (!nextMsgs && !nextPins) return {};
  return {
    ...(nextMsgs
      ? {
          messagesByChannel: {
            ...state.messagesByChannel,
            [patch.channel_id]: nextMsgs,
          },
        }
      : {}),
    ...(nextPins
      ? {
          pinsByChannel: {
            ...state.pinsByChannel,
            [patch.channel_id]: nextPins,
          },
        }
      : {}),
  };
}

export const useChatStore = create<ChatState>((set, get) => ({
  currentToken: null,
  currentUser: null,
  selfActivity: undefined,
  servers: [],
  categoriesByServer: {},
  membersByServer: {},
  rolesByServer: {},
  overwritesByServer: {},
  rolePreview: null,
  soundsByServer: {},
  activeSoundToast: null,
  inspectedMemberUserId: null,
  profilePopout: null,
  voiceContextMenu: null,
  moderationNotice: null,
  actionNotice: null,
  pendingVoiceModeration: null,
  activeServerId: null,
  activeChannelId: null,
  messagesByChannel: {},
  pinsByChannel: {},
  loadingPinsChannelId: null,
  hasMoreByChannel: {},
  hasNewerByChannel: {},
  loadingNewerByChannel: {},
  detachedNewCountByChannel: {},
  jumpNotice: null,
  scrollTarget: null,
  presentScrollTarget: null,
  loadingMessagesChannelId: null,
  loadingServers: false,
  typingByChannel: {},
  slowmodeUntilByChannel: {},
  mentionCountByChannel: {},
  voicePresenceByChannel: {},
  wsStatus: "disconnected",
  wsError: null,
  lastTypingSentAt: 0,
  editingMessageId: null,

  setMessageThreadSummary: (channelId, messageId, threadSummary) =>
    set((state) =>
      patchMessageThreadSummaryInState(state, channelId, messageId, () => threadSummary),
    ),
  setEditingMessageId: (messageId) => set({ editingMessageId: messageId }),
  applyPollBroadcastUpdate: (payload) =>
    set((state) => patchPollInStore(state, payload)),
  applyPollVoteResponse: (res) =>
    set((state) => patchPollInStore(state, res, res.my_option_ids)),

  setCurrentSession: (token, user) => {
    set({ currentToken: token, currentUser: user });
  },

  connectWs: (token) => {
    wsClient.connect(token, {
      onStatusChange: (wsStatus) => set({ wsStatus }),
      onEvent: (event) => get().handleWsEvent(event),
    });
  },

  disconnectWs: () => {
    wsClient.disconnect();
  },

  reset: () => {
    wsClient.disconnect();
    for (const timer of typingTimers.values()) {
      window.clearTimeout(timer);
    }
    typingTimers.clear();
    for (const timer of pendingMessageTimers.values()) {
      window.clearTimeout(timer);
    }
    pendingMessageTimers.clear();
    for (const entry of pendingOpRollbacks.values()) {
      window.clearTimeout(entry.timer);
    }
    pendingOpRollbacks.clear();
    if (serversSyncTimer !== null) {
      window.clearTimeout(serversSyncTimer);
      serversSyncTimer = null;
    }
    if (soundToastTimer !== null) {
      window.clearTimeout(soundToastTimer);
      soundToastTimer = null;
    }
    if (wsNoticeTimer !== null) {
      window.clearTimeout(wsNoticeTimer);
      wsNoticeTimer = null;
    }
    recentSelfSoundPlays.clear();
    lastLocalSoundPlayAt = 0;
    channelCacheLru = [];
    lastChannelFetchAt.clear();
    inflightChannelFetches.clear();
    channelJumpReqSeq = 0;
    channelScrollNonce = 0;
    channelHistorySeq.clear();
    loadNewerCooldownUntil.clear();
    pendingPresentOptimistic.clear();
    useThreadStore.getState().reset();
    useEventStore.getState().reset();
    useRoleMenuStore.getState().reset();
    set({
      currentToken: null,
      currentUser: null,
      selfActivity: undefined,
      servers: [],
      categoriesByServer: {},
      membersByServer: {},
      rolesByServer: {},
      overwritesByServer: {},
      rolePreview: null,
      soundsByServer: {},
      activeSoundToast: null,
      inspectedMemberUserId: null,
      profilePopout: null,
      voiceContextMenu: null,
      moderationNotice: null,
      actionNotice: null,
      pendingVoiceModeration: null,
      activeServerId: null,
      activeChannelId: null,
      messagesByChannel: {},
      pinsByChannel: {},
      loadingPinsChannelId: null,
      hasMoreByChannel: {},
      hasNewerByChannel: {},
      loadingNewerByChannel: {},
      detachedNewCountByChannel: {},
      jumpNotice: null,
      scrollTarget: null,
      presentScrollTarget: null,
      loadingMessagesChannelId: null,
      loadingServers: false,
      typingByChannel: {},
      slowmodeUntilByChannel: {},
      mentionCountByChannel: {},
      voicePresenceByChannel: {},
      wsStatus: "disconnected",
      wsError: null,
      lastTypingSentAt: 0,
    });
  },

  clearWsError: () => set({ wsError: null }),
  clearJumpNotice: () => set({ jumpNotice: null }),
  clearScrollTarget: () => set({ scrollTarget: null }),
  clearPresentScrollTarget: () => set({ presentScrollTarget: null }),
  setChannelSlowmodeUntil: (channelId, untilMs) =>
    set((state) => {
      if (untilMs === null || untilMs <= Date.now()) {
        if (!(channelId in state.slowmodeUntilByChannel)) return state;
        const next = { ...state.slowmodeUntilByChannel };
        delete next[channelId];
        return { slowmodeUntilByChannel: next };
      }
      return {
        slowmodeUntilByChannel: {
          ...state.slowmodeUntilByChannel,
          [channelId]: untilMs,
        },
      };
    }),
  updateMemberNickname: async (token, serverId, targetId, nickname) => {
    const res = await api.updateMemberNickname(
      token,
      serverId,
      targetId,
      nickname,
    );
    set((state) => {
      const existing = state.membersByServer[res.server_id];
      if (!existing) return state;
      return {
        membersByServer: {
          ...state.membersByServer,
          [res.server_id]: existing.map((m) =>
            m.user_id === res.user_id ? { ...m, nickname: res.nickname } : m,
          ),
        },
      };
    });
    return res;
  },
  openMemberMenu: (userId) =>
    set({ inspectedMemberUserId: userId, profilePopout: null }),
  closeMemberMenu: () => set({ inspectedMemberUserId: null }),
  openProfilePopout: (userId, anchorRect) =>
    set({
      profilePopout: {
        userId,
        anchorRect: {
          top: anchorRect.top,
          left: anchorRect.left,
          right: anchorRect.right,
          bottom: anchorRect.bottom,
          width: anchorRect.width,
          height: anchorRect.height,
        },
      },
    }),
  closeProfilePopout: () => set({ profilePopout: null }),
  openVoiceContextMenu: (menu) => set({ voiceContextMenu: menu }),
  closeVoiceContextMenu: () => set({ voiceContextMenu: null }),
  clearModerationNotice: () => {
    if (wsNoticeTimer !== null) {
      window.clearTimeout(wsNoticeTimer);
      wsNoticeTimer = null;
    }
    set({ moderationNotice: null });
  },
  clearActionNotice: () => set({ actionNotice: null }),
  consumePendingVoiceModeration: () => set({ pendingVoiceModeration: null }),
  pruneInactiveChannelCaches: () =>
    set((state) => {
      const keepId = state.activeChannelId;
      const pruned = enforceChannelCacheLru(state, keepId);
      const nextTyping =
        keepId && state.typingByChannel[keepId]
          ? { [keepId]: state.typingByChannel[keepId] }
          : {};
      return {
        ...pruned,
        typingByChannel: nextTyping,
      };
    }),

  flushInactiveChannelCaches: () => {
    useEventStore.getState().flushInactiveEventRsvps();
    let flushedCount = 0;
    set((state) => {
      const keepId = state.activeChannelId;
      const prevKeys = Object.keys(state.messagesByChannel);
      for (const cid of prevKeys) {
        if (cid !== keepId) {
          flushedCount += 1;
          lastChannelFetchAt.delete(cid);
        }
      }
      channelCacheLru = keepId ? [keepId] : [];

      const nextMessages: Record<string, Message[]> = {};
      const nextHasMore: Record<string, boolean> = {};
      const nextHasNewer: Record<string, boolean> = {};
      const nextDetachedNew: Record<string, number> = {};
      const nextPins: Record<string, Message[]> = {};

      if (keepId) {
        const activeMsgs = state.messagesByChannel[keepId];
        if (activeMsgs !== undefined) {
          if (activeMsgs.length > 40) {
            nextMessages[keepId] = activeMsgs.slice(-40);
            nextHasMore[keepId] = true;
          } else {
            nextMessages[keepId] = activeMsgs;
            if (keepId in state.hasMoreByChannel) {
              nextHasMore[keepId] = state.hasMoreByChannel[keepId];
            }
          }
          if (keepId in state.hasNewerByChannel) {
            nextHasNewer[keepId] = state.hasNewerByChannel[keepId];
          }
          if (keepId in state.detachedNewCountByChannel) {
            nextDetachedNew[keepId] = state.detachedNewCountByChannel[keepId];
          }
        }
        if (state.pinsByChannel[keepId]) {
          nextPins[keepId] = state.pinsByChannel[keepId];
        }
      }

      const nextTyping =
        keepId && state.typingByChannel[keepId]
          ? { [keepId]: state.typingByChannel[keepId] }
          : {};

      return {
        messagesByChannel: nextMessages,
        pinsByChannel: nextPins,
        hasMoreByChannel: nextHasMore,
        hasNewerByChannel: nextHasNewer,
        loadingNewerByChannel: {},
        detachedNewCountByChannel: nextDetachedNew,
        typingByChannel: nextTyping,
      };
    });
    useThreadStore.getState().flushInactiveThreadMessages();
    return flushedCount;
  },

  loadServers: async (token) => {
    set({ loadingServers: true });
    try {
      const servers = await api.listServers(token);
      const isHomeActive = useSocialStore.getState().isHomeActive;
      const currentServerId = get().activeServerId;
      const validServer = isHomeActive
        ? currentServerId
          ? (servers.find((s) => s.id === currentServerId) ?? null)
          : null
        : (servers.find((s) => s.id === currentServerId) ?? servers[0] ?? null);

      const currentChannelId = get().activeChannelId;
      const channelBelongsToValidServer = Boolean(
        validServer &&
          currentChannelId &&
          validServer.channels.some((c) => c.id === currentChannelId),
      );
      const nextChannelId = channelBelongsToValidServer
        ? currentChannelId
        : isHomeActive
          ? null
          : pickDefaultTextChannel(validServer ?? undefined);

      set({
        servers,
        activeServerId: validServer?.id ?? null,
        activeChannelId: nextChannelId,
        loadingServers: false,
      });

      const notifStore = useNotificationStore.getState();
      notifStore.syncChannelToServer(servers);
      void notifStore.fetchReadStates(token);
      void notifStore.fetchInbox(token);

      const loadedEmojiServers = useEmojiStore.getState().loadedServerIds;
      for (const srv of servers) {
        if (!loadedEmojiServers[srv.id]) {
          void useEmojiStore.getState().fetchServerEmojis(srv.id, token);
        }
      }

      if (validServer) {
        void get().loadServerMembers(token, validServer.id);
        void get().loadServerRoles(token, validServer.id);
        void get().loadServerCategories(token, validServer.id);
      }

      if (nextChannelId && !isHomeActive) {
        await get().selectChannel(token, nextChannelId);
      }

      if (validServer && !useSettingsStore.getState().gamingMode) {
        const prefetchTargets = validServer.channels
          .filter(
            (c) =>
              c.kind === "text" &&
              c.id !== nextChannelId &&
              get().messagesByChannel[c.id] === undefined &&
              !inflightChannelFetches.has(c.id),
          )
          .slice(0, 3);
        for (const ch of prefetchTargets) {
          inflightChannelFetches.add(ch.id);
          void api
            .getMessages(token, ch.id, { limit: 50 })
            .then((msgs) => {
              lastChannelFetchAt.set(ch.id, Date.now());
              set((state) => {
                if (state.messagesByChannel[ch.id] !== undefined) return state;
                touchChannelLru(ch.id);
                const merged = enforceChannelCacheLru(
                  {
                    messagesByChannel: {
                      ...state.messagesByChannel,
                      [ch.id]: trimMessageList(msgs),
                    },
                    pinsByChannel: state.pinsByChannel,
                    hasMoreByChannel: {
                      ...state.hasMoreByChannel,
                      [ch.id]: msgs.length >= 50,
                    },
                  },
                  state.activeChannelId,
                );
                return merged;
              });
            })
            .catch(() => {})
            .finally(() => {
              inflightChannelFetches.delete(ch.id);
            });
        }
      }
    } catch (err) {
      set({
        loadingServers: false,
        wsError: formatVietnameseError(err, "Không thể tải danh sách server."),
      });
    }
  },

  loadServerMembers: async (token, serverId) => {
    try {
      const members = await api.listServerMembers(token, serverId);
      set((state) => {
        const server = state.servers.find((s) => s.id === serverId);
        const channelIds = server
          ? new Set(server.channels.map((c) => c.id))
          : null;
        const memberById = new Map(members.map((m) => [m.user_id, m]));

        const patchAuthor = (msg: Message): Message | null => {
          const m = memberById.get(msg.author_id);
          if (!m) return null;
          if (
            msg.author.role_color === m.role_color &&
            msg.author.display_name === m.display_name &&
            msg.author.avatar_url === m.avatar_url
          ) {
            return null;
          }
          return {
            ...msg,
            author: {
              ...msg.author,
              display_name: m.display_name,
              avatar_url: m.avatar_url,
              role_color: m.role_color,
            },
          };
        };

        const msgPatch = channelIds
          ? patchMessagesInChannels(
              state.messagesByChannel,
              channelIds,
              patchAuthor,
            )
          : { next: state.messagesByChannel, changed: false };
        const pinPatch = channelIds
          ? patchMessagesInChannels(state.pinsByChannel, channelIds, patchAuthor)
          : { next: state.pinsByChannel, changed: false };

        return {
          membersByServer: {
            ...state.membersByServer,
            [serverId]: members,
          },
          ...(msgPatch.changed ? { messagesByChannel: msgPatch.next } : {}),
          ...(pinPatch.changed ? { pinsByChannel: pinPatch.next } : {}),
        };
      });
    } catch (err) {
      console.warn("Failed to load server members:", err);
    }
  },

  syncServersAndPermissions: async (token) => {
    try {
      const servers = await api.listServers(token);
      useNotificationStore.getState().syncChannelToServer(servers);
      const isHomeActive = useSocialStore.getState().isHomeActive;
      const prev = get();
      const currentServerId = prev.activeServerId;
      const validServer = isHomeActive
        ? currentServerId
          ? (servers.find((s) => s.id === currentServerId) ?? null)
          : null
        : (servers.find((s) => s.id === currentServerId) ?? servers[0] ?? null);

      const prevChannelId = prev.activeChannelId;
      const prevServer = servers.find((s) => s.id === currentServerId) ?? null;
      const channelStillVisible = Boolean(
        validServer &&
          prevChannelId &&
          validServer.channels.some((c) => c.id === prevChannelId),
      );
      const wasActiveChannelRevoked = Boolean(
        prevServer && prevChannelId && !channelStillVisible,
      );
      const nextChannelId = channelStillVisible
        ? prevChannelId
        : isHomeActive
          ? null
          : pickDefaultTextChannel(validServer ?? undefined);

      const visibleChannelIds = new Set<string>();
      for (const srv of servers) {
        for (const ch of srv.channels) {
          visibleChannelIds.add(ch.id);
        }
      }
      const removedChannels: { serverId: string; channelId: string }[] = [];
      for (const srv of prev.servers) {
        for (const ch of srv.channels) {
          if (!visibleChannelIds.has(ch.id)) {
            removedChannels.push({ serverId: srv.id, channelId: ch.id });
          }
        }
      }
      for (const { serverId: srvId, channelId: chId } of removedChannels) {
        useThreadStore.getState().purgeChannelThreads(chId);
        useEventStore.getState().purgeChannelEvents(srvId, chId);
      }

      set((state) => {
        let nextMessagesByChannel = state.messagesByChannel;
        let nextPinsByChannel = state.pinsByChannel;
        let nextHasNewer = state.hasNewerByChannel;
        let nextLoadingNewer = state.loadingNewerByChannel;
        let nextDetachedNew = state.detachedNewCountByChannel;
        if (wasActiveChannelRevoked && prevChannelId) {
          const { [prevChannelId]: _m, ...restMessages } =
            state.messagesByChannel;
          const { [prevChannelId]: _p, ...restPins } = state.pinsByChannel;
          const { [prevChannelId]: _hn, ...restHasNewer } =
            state.hasNewerByChannel;
          const { [prevChannelId]: _ln, ...restLoadingNewer } =
            state.loadingNewerByChannel;
          const { [prevChannelId]: _dn, ...restDetachedNew } =
            state.detachedNewCountByChannel;
          nextMessagesByChannel = restMessages;
          nextPinsByChannel = restPins;
          nextHasNewer = restHasNewer;
          nextLoadingNewer = restLoadingNewer;
          nextDetachedNew = restDetachedNew;
          channelHistorySeq.delete(prevChannelId);
          loadNewerCooldownUntil.delete(prevChannelId);
        }
        return {
          servers,
          activeServerId: validServer?.id ?? null,
          activeChannelId: nextChannelId,
          messagesByChannel: nextMessagesByChannel,
          pinsByChannel: nextPinsByChannel,
          hasNewerByChannel: nextHasNewer,
          loadingNewerByChannel: nextLoadingNewer,
          detachedNewCountByChannel: nextDetachedNew,
          ...(wasActiveChannelRevoked && !isHomeActive
            ? { wsError: "Bạn không còn quyền xem kênh trước đó." }
            : {}),
        };
      });

      if (validServer) {
        void get().loadServerCategories(token, validServer.id);
        if (removedChannels.some((r) => r.serverId === validServer.id)) {
          void useEventStore
            .getState()
            .fetchServerEvents(validServer.id, "upcoming", token);
        }
      }

      if (!isHomeActive) {
        if (wasActiveChannelRevoked && nextChannelId) {
          await get().selectChannel(token, nextChannelId);
        } else if (!prevChannelId && nextChannelId) {
          await get().selectChannel(token, nextChannelId);
        }
      }
    } catch (err) {
      console.warn("Failed to sync servers and permissions:", err);
    }
  },

  loadServerCategories: async (token, serverId) => {
    try {
      const categories = await api.getCategories(token, serverId);
      set((state) => ({
        categoriesByServer: {
          ...state.categoriesByServer,
          [serverId]: sortCategories(categories),
        },
      }));
    } catch (err) {
      console.warn("Failed to load categories:", err);
    }
  },

  loadServerRoles: async (token, serverId) => {
    try {
      const roles = await api.listRoles(token, serverId);
      set((state) => ({
        rolesByServer: {
          ...state.rolesByServer,
          [serverId]: roles,
        },
      }));
    } catch (err) {
      console.warn("Failed to load server roles:", err);
    }
  },

  loadServerSounds: async (token, serverId) => {
    try {
      const sounds = await api.listSounds(token, serverId);
      set((state) => ({
        soundsByServer: {
          ...state.soundsByServer,
          [serverId]: sounds,
        },
      }));
      preloadSoundboardBuffers(sounds);
    } catch (err) {
      console.warn("Failed to load server sounds:", err);
    }
  },

  loadServerOverwrites: async (token, serverId) => {
    try {
      const overwrites = await api.listServerOverwrites(token, serverId);
      set((state) => ({
        overwritesByServer: {
          ...state.overwritesByServer,
          [serverId]: overwrites,
        },
      }));
      return overwrites;
    } catch (err) {
      console.warn("Failed to load server overwrites:", err);
      return get().overwritesByServer[serverId] ?? [];
    }
  },

  setOverwritesForChannel: (serverId, channelId, overwrite) => {
    set((state) => {
      const existing = state.overwritesByServer[serverId] ?? [];
      const found = existing.some(
        (o) => o.channel_id === channelId && o.role_id === overwrite.role_id,
      );
      const next = found
        ? existing.map((o) =>
            o.channel_id === channelId && o.role_id === overwrite.role_id
              ? overwrite
              : o,
          )
        : [...existing, overwrite];
      return {
        overwritesByServer: {
          ...state.overwritesByServer,
          [serverId]: next,
        },
      };
    });
  },

  setServerOverwrites: (serverId, overwrites) => {
    set((state) => ({
      overwritesByServer: {
        ...state.overwritesByServer,
        [serverId]: overwrites,
      },
    }));
  },

  startRolePreview: async (token, serverId, roleId) => {
    await Promise.all([
      get().loadServerRoles(token, serverId),
      get().loadServerOverwrites(token, serverId),
    ]);

    const state = get();
    const server = state.servers.find((s) => s.id === serverId);
    const roles = state.rolesByServer[serverId] ?? [];
    const overwrites = state.overwritesByServer[serverId] ?? [];
    const activeChannelId = state.activeChannelId;

    let nextChannelId = activeChannelId;
    if (server) {
      const currentCh = server.channels.find((c) => c.id === activeChannelId);
      const currentVisible = currentCh
        ? hasPermission(
            computeRolePreviewChannelPermissions(
              roles,
              overwrites,
              roleId,
              currentCh.id,
            ),
            PERM.VIEW_CHANNEL,
          )
        : false;
      if (!currentVisible) {
        const firstVisible = server.channels.find(
          (c) =>
            c.kind === "text" &&
            hasPermission(
              computeRolePreviewChannelPermissions(
                roles,
                overwrites,
                roleId,
                c.id,
              ),
              PERM.VIEW_CHANNEL,
            ),
        );
        nextChannelId = firstVisible?.id ?? null;
      }
    }

    set({
      rolePreview: { serverId, roleId },
      activeChannelId: nextChannelId,
    });

    if (nextChannelId && nextChannelId !== activeChannelId) {
      await get().selectChannel(token, nextChannelId);
    }
  },

  stopRolePreview: () => {
    const state = get();
    const server = state.servers.find((s) => s.id === state.activeServerId);
    let nextChannelId = state.activeChannelId;
    if (!nextChannelId && server) {
      nextChannelId = pickDefaultTextChannel(server);
    }
    set({
      rolePreview: null,
      activeChannelId: nextChannelId,
    });
    if (nextChannelId && state.currentToken && nextChannelId !== state.activeChannelId) {
      void get().selectChannel(state.currentToken, nextChannelId);
    }
  },

  setRolesForServer: (serverId, roles) => {
    set((state) => ({
      rolesByServer: {
        ...state.rolesByServer,
        [serverId]: roles,
      },
    }));
  },

  setMembersForServer: (serverId, members) => {
    set((state) => {
      const server = state.servers.find((s) => s.id === serverId);
      const channelIds = server
        ? new Set(server.channels.map((c) => c.id))
        : null;
      const memberById = new Map(members.map((m) => [m.user_id, m]));

      const patchAuthor = (msg: Message): Message | null => {
        const m = memberById.get(msg.author_id);
        if (!m) return null;
        if (
          msg.author.role_color === m.role_color &&
          msg.author.display_name === m.display_name &&
          msg.author.avatar_url === m.avatar_url
        ) {
          return null;
        }
        return {
          ...msg,
          author: {
            ...msg.author,
            display_name: m.display_name,
            avatar_url: m.avatar_url,
            role_color: m.role_color,
          },
        };
      };

      const msgPatch = channelIds
        ? patchMessagesInChannels(state.messagesByChannel, channelIds, patchAuthor)
        : { next: state.messagesByChannel, changed: false };
      const pinPatch = channelIds
        ? patchMessagesInChannels(state.pinsByChannel, channelIds, patchAuthor)
        : { next: state.pinsByChannel, changed: false };

      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: members,
        },
        ...(msgPatch.changed ? { messagesByChannel: msgPatch.next } : {}),
        ...(pinPatch.changed ? { pinsByChannel: pinPatch.next } : {}),
      };
    });
  },

  selectServer: async (token, serverId) => {
    const server = get().servers.find((s) => s.id === serverId);
    if (!server) return;
    useThreadStore.getState().closeThread();
    channelJumpReqSeq += 1;
    const defaultChannelId = pickDefaultTextChannel(server);
    const prevPreview = get().rolePreview;
    set({
      activeServerId: serverId,
      activeChannelId: defaultChannelId,
      jumpNotice: null,
      scrollTarget: null,
      rolePreview:
        prevPreview && prevPreview.serverId === serverId ? prevPreview : null,
    });
    void get().loadServerMembers(token, serverId);
    void get().loadServerRoles(token, serverId);
    void get().loadServerCategories(token, serverId);
    if (!useEmojiStore.getState().loadedServerIds[serverId]) {
      void useEmojiStore.getState().fetchServerEmojis(serverId, token);
    }
    if (!useEventStore.getState().loadedUpcomingByServer[serverId]) {
      void useEventStore.getState().fetchServerEvents(serverId, "upcoming", token);
    }
    if (defaultChannelId) {
      await get().selectChannel(token, defaultChannelId);
    }

    const prefetchTargets = server.channels
      .filter(
        (c) =>
          c.kind === "text" &&
          c.id !== defaultChannelId &&
          get().messagesByChannel[c.id] === undefined &&
          !inflightChannelFetches.has(c.id),
      )
      .slice(0, 3);
    for (const ch of prefetchTargets) {
      inflightChannelFetches.add(ch.id);
      void api
        .getMessages(token, ch.id, { limit: 50 })
        .then((msgs) => {
          lastChannelFetchAt.set(ch.id, Date.now());
          set((state) => {
            if (state.messagesByChannel[ch.id] !== undefined) return state;
            touchChannelLru(ch.id);
            return enforceChannelCacheLru(
              {
                messagesByChannel: {
                  ...state.messagesByChannel,
                  [ch.id]: trimMessageList(msgs),
                },
                pinsByChannel: state.pinsByChannel,
                hasMoreByChannel: {
                  ...state.hasMoreByChannel,
                  [ch.id]: msgs.length >= 50,
                },
              },
              state.activeChannelId,
            );
          });
        })
        .catch(() => {})
        .finally(() => {
          inflightChannelFetches.delete(ch.id);
        });
    }
  },

  selectChannel: async (token, channelId) => {
    useThreadStore.getState().closeThread();
    channelJumpReqSeq += 1;
    touchChannelLru(channelId);
    set((state) => ({
      activeChannelId: channelId,
      jumpNotice: null,
      scrollTarget: null,
      servers: clearChannelUnreadInServers(state.servers, channelId),
      mentionCountByChannel: {
        ...state.mentionCountByChannel,
        [channelId]: 0,
      },
    }));

    if (!get().hasNewerByChannel[channelId]) {
      void useNotificationStore.getState().markChannelRead(channelId, token);
    }

    const cached = get().messagesByChannel[channelId];
    if (cached !== undefined) {
      if (get().hasNewerByChannel[channelId]) {
        return;
      }
      const lastFetched = lastChannelFetchAt.get(channelId) ?? 0;
      if (
        !inflightChannelFetches.has(channelId) &&
        Date.now() - lastFetched >= CHANNEL_REVALIDATE_COOLDOWN_MS
      ) {
        const seqBefore = getChannelHistorySeq(channelId);
        inflightChannelFetches.add(channelId);
        void api
          .getMessages(token, channelId, { limit: 50 })
          .then((fresh) => {
            if (
              getChannelHistorySeq(channelId) !== seqBefore ||
              get().hasNewerByChannel[channelId]
            ) {
              return;
            }
            lastChannelFetchAt.set(channelId, Date.now());
            set((state) => {
              if (state.hasNewerByChannel[channelId]) return state;
              const prevList = state.messagesByChannel[channelId] ?? [];
              const mergedList = mergeLatestMessages(prevList, fresh);
              return enforceChannelCacheLru(
                {
                  messagesByChannel: {
                    ...state.messagesByChannel,
                    [channelId]: mergedList,
                  },
                  pinsByChannel: state.pinsByChannel,
                  hasMoreByChannel: {
                    ...state.hasMoreByChannel,
                    [channelId]:
                      state.hasMoreByChannel[channelId] ?? fresh.length >= 50,
                  },
                  hasNewerByChannel: state.hasNewerByChannel,
                },
                state.activeChannelId,
              );
            });
          })
          .catch((err) => {
            console.warn("Background channel refresh failed:", err);
          })
          .finally(() => {
            inflightChannelFetches.delete(channelId);
          });
      }
      return;
    }

    const chSeq = bumpChannelHistorySeq(channelId);
    inflightChannelFetches.add(channelId);
    set({ loadingMessagesChannelId: channelId });
    try {
      const messages = await api.getMessages(token, channelId, { limit: 50 });
      if (chSeq !== getChannelHistorySeq(channelId)) return;
      lastChannelFetchAt.set(channelId, Date.now());
      set((state) => {
        const lru = enforceChannelCacheLru(
          {
            messagesByChannel: {
              ...state.messagesByChannel,
              [channelId]: messages,
            },
            pinsByChannel: state.pinsByChannel,
            hasMoreByChannel: {
              ...state.hasMoreByChannel,
              [channelId]: messages.length >= 50,
            },
            hasNewerByChannel: {
              ...state.hasNewerByChannel,
              [channelId]: false,
            },
          },
          state.activeChannelId,
        );
        return {
          ...lru,
          detachedNewCountByChannel: {
            ...state.detachedNewCountByChannel,
            [channelId]: 0,
          },
          loadingMessagesChannelId:
            state.loadingMessagesChannelId === channelId
              ? null
              : state.loadingMessagesChannelId,
        };
      });
    } catch (err) {
      if (chSeq !== getChannelHistorySeq(channelId)) return;
      set((state) => ({
        loadingMessagesChannelId:
          state.loadingMessagesChannelId === channelId
            ? null
            : state.loadingMessagesChannelId,
        wsError: formatVietnameseError(err, "Không thể tải lịch sử tin nhắn."),
      }));
    } finally {
      inflightChannelFetches.delete(channelId);
    }
  },

  markActiveChannelRead: () => {
    if (useSocialStore.getState().isHomeActive) return;
    const { activeChannelId, currentToken } = get();
    if (!activeChannelId || !currentToken) return;
    set((state) => ({
      servers: clearChannelUnreadInServers(state.servers, activeChannelId),
      mentionCountByChannel: {
        ...state.mentionCountByChannel,
        [activeChannelId]: 0,
      },
    }));
    void api.markChannelRead(currentToken, activeChannelId).catch(() => {});
  },

  loadOlderMessages: async (token, channelId) => {
    const existing = get().messagesByChannel[channelId] ?? [];
    if (existing.length === 0 || get().loadingMessagesChannelId === channelId) {
      return;
    }
    const oldest = existing[0];
    const chSeq = getChannelHistorySeq(channelId);
    set({ loadingMessagesChannelId: channelId });
    try {
      const older = await api.getMessages(token, channelId, {
        limit: 50,
        before: oldest.created_at,
      });
      if (chSeq !== getChannelHistorySeq(channelId)) return;
      set((state) => {
        const current = state.messagesByChannel[channelId] ?? [];
        const existingIds = new Set(current.map((m) => m.id));
        const uniqueOlder = older.filter((m) => !existingIds.has(m.id));
        return {
          messagesByChannel: {
            ...state.messagesByChannel,
            [channelId]: [...uniqueOlder, ...current],
          },
          hasMoreByChannel: {
            ...state.hasMoreByChannel,
            [channelId]: older.length >= 50,
          },
          loadingMessagesChannelId:
            state.loadingMessagesChannelId === channelId
              ? null
              : state.loadingMessagesChannelId,
        };
      });
    } catch (err) {
      if (chSeq !== getChannelHistorySeq(channelId)) return;
      set((state) => ({
        loadingMessagesChannelId:
          state.loadingMessagesChannelId === channelId
            ? null
            : state.loadingMessagesChannelId,
        wsError: formatVietnameseError(err, "Không thể tải thêm tin nhắn."),
      }));
    }
  },

  jumpToMessage: async (channelId, messageId, tokenOverride) => {
    const existing = get().messagesByChannel[channelId] ?? [];
    if (existing.some((m) => m.id === messageId)) {
      channelJumpReqSeq += 1;
      set({
        jumpNotice: null,
        scrollTarget: {
          channelId,
          messageId,
          nonce: ++channelScrollNonce,
        },
      });
      return true;
    }

    const token = resolveChatToken(tokenOverride, get().currentToken);
    if (!token) return false;

    const reqSeq = ++channelJumpReqSeq;
    const chSeq = bumpChannelHistorySeq(channelId);
    const limit = 50;

    set({
      jumpNotice: null,
      loadingMessagesChannelId: channelId,
    });

    try {
      const aroundMsgs = await api.getMessages(token, channelId, {
        around: messageId,
        limit,
      });
      if (
        reqSeq !== channelJumpReqSeq ||
        chSeq !== getChannelHistorySeq(channelId)
      ) {
        return false;
      }

      const anchorIdx = aroundMsgs.findIndex((m) => m.id === messageId);
      if (anchorIdx === -1) {
        set({
          jumpNotice: "Tin nhắn gốc không còn tồn tại hoặc đã bị xóa.",
        });
        return false;
      }

      const newerCount = aroundMsgs.length - 1 - anchorIdx;
      const hasNewer = newerCount >= Math.floor(limit / 2);

      touchChannelLru(channelId);
      lastChannelFetchAt.set(channelId, Date.now());
      loadNewerCooldownUntil.delete(channelId);

      set((state) => {
        const lru = enforceChannelCacheLru(
          {
            messagesByChannel: {
              ...state.messagesByChannel,
              [channelId]: aroundMsgs,
            },
            pinsByChannel: state.pinsByChannel,
            hasMoreByChannel: {
              ...state.hasMoreByChannel,
              [channelId]: true,
            },
            hasNewerByChannel: {
              ...state.hasNewerByChannel,
              [channelId]: hasNewer,
            },
          },
          state.activeChannelId,
        );
        return {
          ...lru,
          loadingNewerByChannel: {
            ...state.loadingNewerByChannel,
            [channelId]: false,
          },
          detachedNewCountByChannel: {
            ...state.detachedNewCountByChannel,
            [channelId]: 0,
          },
          scrollTarget: {
            channelId,
            messageId,
            nonce: ++channelScrollNonce,
          },
        };
      });
      return true;
    } catch (err) {
      if (
        reqSeq !== channelJumpReqSeq ||
        chSeq !== getChannelHistorySeq(channelId)
      ) {
        return false;
      }
      const notice =
        err instanceof ApiError && err.status === 404
          ? "Tin nhắn gốc không còn tồn tại hoặc đã bị xóa."
          : formatVietnameseError(err, "Không thể đi tới tin nhắn này.");
      set({ jumpNotice: notice });
      return false;
    } finally {
      if (chSeq === getChannelHistorySeq(channelId)) {
        set((state) =>
          state.loadingMessagesChannelId === channelId
            ? { loadingMessagesChannelId: null }
            : state,
        );
      }
    }
  },

  loadNewerMessages: async (channelId, tokenOverride) => {
    const state = get();
    if (
      !state.hasNewerByChannel[channelId] ||
      state.loadingNewerByChannel[channelId]
    ) {
      return;
    }
    const cooldown = loadNewerCooldownUntil.get(channelId) ?? 0;
    if (Date.now() < cooldown) return;

    const existing = state.messagesByChannel[channelId] ?? [];
    let lastId: string | null = null;
    for (let i = existing.length - 1; i >= 0; i -= 1) {
      const candidate = existing[i];
      if (
        !candidate.optimistic &&
        !candidate.sendFailed &&
        !candidate.id.startsWith("temp-")
      ) {
        lastId = candidate.id;
        break;
      }
    }
    if (!lastId) return;

    const token = resolveChatToken(tokenOverride, state.currentToken);
    if (!token) return;

    const chSeq = getChannelHistorySeq(channelId);
    const limit = 50;

    set((s) => ({
      loadingNewerByChannel: {
        ...s.loadingNewerByChannel,
        [channelId]: true,
      },
    }));

    try {
      const newer = await api.getMessages(token, channelId, {
        after: lastId,
        limit,
      });
      if (chSeq !== getChannelHistorySeq(channelId)) return;

      const reachedPresent = newer.length < limit;
      lastChannelFetchAt.set(channelId, Date.now());

      set((s) => {
        const current = s.messagesByChannel[channelId] ?? [];
        const existingIds = new Set(current.map((m) => m.id));
        const uniqueNewer = newer.filter((m) => !existingIds.has(m.id));
        return {
          messagesByChannel: {
            ...s.messagesByChannel,
            [channelId]:
              uniqueNewer.length > 0 ? [...current, ...uniqueNewer] : current,
          },
          hasNewerByChannel: {
            ...s.hasNewerByChannel,
            [channelId]: !reachedPresent,
          },
          loadingNewerByChannel: {
            ...s.loadingNewerByChannel,
            [channelId]: false,
          },
          ...(reachedPresent
            ? {
                detachedNewCountByChannel: {
                  ...s.detachedNewCountByChannel,
                  [channelId]: 0,
                },
              }
            : {}),
        };
      });

      if (
        reachedPresent &&
        !useSocialStore.getState().isHomeActive &&
        get().activeChannelId === channelId
      ) {
        void useNotificationStore.getState().markChannelRead(channelId, token);
      }
    } catch (err) {
      if (chSeq !== getChannelHistorySeq(channelId)) return;
      loadNewerCooldownUntil.set(channelId, Date.now() + 1500);
      set((s) => ({
        loadingNewerByChannel: {
          ...s.loadingNewerByChannel,
          [channelId]: false,
        },
        wsError: formatVietnameseError(
          err,
          "Không thể tải thêm tin nhắn mới hơn.",
        ),
      }));
    }
  },

  jumpToPresent: async (channelId, tokenOverride) => {
    const token = resolveChatToken(tokenOverride, get().currentToken);
    if (!token) {
      const failedPending = takeFailedPresentOptimisticForChannel(
        channelId,
        "Phiên đăng nhập không khả dụng. Vui lòng thử lại.",
      );
      if (failedPending.length > 0) {
        set((state) => {
          const current = state.messagesByChannel[channelId] ?? [];
          const existingIds = new Set(
            current.map((m) => m.tempId ?? m.id),
          );
          const additions = failedPending.filter(
            (m) => !existingIds.has(m.tempId ?? m.id) && !existingIds.has(m.id),
          );
          return {
            wsError: "Không thể gửi tin nhắn lúc này. Vui lòng thử lại.",
            ...(additions.length > 0
              ? {
                  messagesByChannel: {
                    ...state.messagesByChannel,
                    [channelId]: [...current, ...additions],
                  },
                }
              : {}),
          };
        });
      }
      return;
    }

    const reqSeq = ++channelJumpReqSeq;
    const chSeq = bumpChannelHistorySeq(channelId);
    loadNewerCooldownUntil.delete(channelId);

    set((s) => ({
      jumpNotice: null,
      scrollTarget: null,
      loadingMessagesChannelId: channelId,
      loadingNewerByChannel: {
        ...s.loadingNewerByChannel,
        [channelId]: false,
      },
    }));

    try {
      const latest = await api.getMessages(token, channelId, { limit: 50 });
      if (
        reqSeq !== channelJumpReqSeq ||
        chSeq !== getChannelHistorySeq(channelId)
      ) {
        return;
      }

      const mergedLatest = [...latest];
      const latestIds = new Set(latest.map((m) => m.id));
      for (const [tempKey, entry] of pendingPresentOptimistic.entries()) {
        if (entry.channelId !== channelId) continue;
        pendingPresentOptimistic.delete(tempKey);
        if (latestIds.has(entry.msg.id)) {
          clearPendingMessageTimer(tempKey);
        } else {
          mergedLatest.push(entry.msg);
          latestIds.add(entry.msg.id);
        }
      }

      touchChannelLru(channelId);
      lastChannelFetchAt.set(channelId, Date.now());

      set((state) => {
        const lru = enforceChannelCacheLru(
          {
            messagesByChannel: {
              ...state.messagesByChannel,
              [channelId]: mergedLatest,
            },
            pinsByChannel: state.pinsByChannel,
            hasMoreByChannel: {
              ...state.hasMoreByChannel,
              [channelId]: latest.length >= 50,
            },
            hasNewerByChannel: {
              ...state.hasNewerByChannel,
              [channelId]: false,
            },
          },
          state.activeChannelId,
        );
        const isCurrentActive =
          !useSocialStore.getState().isHomeActive &&
          state.activeChannelId === channelId;
        return {
          ...lru,
          loadingNewerByChannel: {
            ...state.loadingNewerByChannel,
            [channelId]: false,
          },
          detachedNewCountByChannel: {
            ...state.detachedNewCountByChannel,
            [channelId]: 0,
          },
          presentScrollTarget: {
            channelId,
            nonce: ++channelScrollNonce,
          },
          ...(isCurrentActive
            ? {
                servers: clearChannelUnreadInServers(state.servers, channelId),
                mentionCountByChannel: {
                  ...state.mentionCountByChannel,
                  [channelId]: 0,
                },
              }
            : {}),
        };
      });

      if (
        !useSocialStore.getState().isHomeActive &&
        get().activeChannelId === channelId
      ) {
        void useNotificationStore.getState().markChannelRead(channelId, token);
      }
    } catch (err) {
      if (
        reqSeq !== channelJumpReqSeq ||
        chSeq !== getChannelHistorySeq(channelId)
      ) {
        return;
      }
      const errMsg = formatVietnameseError(
        err,
        "Không thể tải tin nhắn mới nhất.",
      );
      const restoredPending = takeFailedPresentOptimisticForChannel(
        channelId,
        errMsg,
      );
      set((state) => {
        if (restoredPending.length === 0) {
          return { wsError: errMsg };
        }
        const current = state.messagesByChannel[channelId] ?? [];
        const existingIds = new Set(current.map((m) => m.tempId ?? m.id));
        const additions = restoredPending.filter(
          (m) => !existingIds.has(m.tempId ?? m.id) && !existingIds.has(m.id),
        );
        return {
          wsError: errMsg,
          ...(additions.length > 0
            ? {
                messagesByChannel: {
                  ...state.messagesByChannel,
                  [channelId]: [...current, ...additions],
                },
              }
            : {}),
        };
      });
    } finally {
      if (chSeq === getChannelHistorySeq(channelId)) {
        set((state) =>
          state.loadingMessagesChannelId === channelId
            ? { loadingMessagesChannelId: null }
            : state,
        );
      }
    }
  },

  loadPins: async (token, channelId) => {
    set({ loadingPinsChannelId: channelId });
    try {
      const pins = await api.listPins(token, channelId);
      set((state) => ({
        pinsByChannel: {
          ...state.pinsByChannel,
          [channelId]: pins,
        },
        loadingPinsChannelId:
          state.loadingPinsChannelId === channelId
            ? null
            : state.loadingPinsChannelId,
      }));
    } catch (err) {
      set((state) => ({
        loadingPinsChannelId:
          state.loadingPinsChannelId === channelId
            ? null
            : state.loadingPinsChannelId,
        wsError: formatVietnameseError(
          err,
          "Không thể tải danh sách tin nhắn đã ghim.",
        ),
      }));
    }
  },

  createServer: async (token, name) => {
    const server = await api.createServer(token, { name });
    const nextChannelId = pickDefaultTextChannel(server);
    set((state) => ({
      servers: [...state.servers, server],
      activeServerId: server.id,
      activeChannelId: nextChannelId,
    }));
    void get().loadServerCategories(token, server.id);
    void get().loadServerMembers(token, server.id);
    void get().loadServerRoles(token, server.id);
    void useEmojiStore.getState().fetchServerEmojis(server.id, token);
    if (nextChannelId) {
      await get().selectChannel(token, nextChannelId);
    }
    return server;
  },

  updateServer: async (token, serverId, payload) => {
    const updated = await api.updateServer(token, serverId, payload);
    set((state) => ({
      servers: state.servers.map((srv) =>
        srv.id === serverId
          ? {
              ...srv,
              name: updated.name,
              icon_url: updated.icon_url,
              owner_id: updated.owner_id,
              updated_at: updated.updated_at,
            }
          : srv,
      ),
    }));
    return updated;
  },

  transferServerOwnership: async (
    token,
    serverId,
    newOwnerId,
    password,
    successNotice,
  ) => {
    await api.transferServerOwnership(token, serverId, newOwnerId, password);
    set((state) => ({
      servers: state.servers.map((srv) =>
        srv.id === serverId ? { ...srv, owner_id: newOwnerId } : srv,
      ),
          membersByServer: state.membersByServer[serverId]
        ? {
            ...state.membersByServer,
            [serverId]: state.membersByServer[serverId].map((m) =>
              m.user_id === newOwnerId
                ? { ...m, role: "owner", timeout_until: null }
                : m.role === "owner"
                  ? { ...m, role: "member" }
                  : m,
            ),
          }
        : state.membersByServer,
      ...(successNotice ? { actionNotice: successNotice } : {}),
    }));
    void get().syncServersAndPermissions(token);
    if (successNotice) {
      window.setTimeout(() => {
        set((state) =>
          state.actionNotice === successNotice
            ? { actionNotice: null }
            : state,
        );
      }, 5000);
    }
  },

  leaveServer: async (token, serverId) => {
    const wasActive = get().activeServerId === serverId;
    await api.leaveServer(token, serverId);
    set((state) => purgeServerFromChatState(state, serverId));
    const nextState = get();
    useNotificationStore.getState().syncChannelToServer(nextState.servers);
    if (wasActive) {
      if (nextState.activeServerId) {
        void get().loadServerCategories(token, nextState.activeServerId);
        void get().loadServerMembers(token, nextState.activeServerId);
        void get().loadServerRoles(token, nextState.activeServerId);
        if (nextState.activeChannelId) {
          void get().selectChannel(token, nextState.activeChannelId);
        }
      } else {
        useSocialStore.getState().enterHome("friends");
      }
    }
  },

  deleteServer: async (token, serverId, confirmName) => {
    const wasActive = get().activeServerId === serverId;
    await api.deleteServer(token, serverId, confirmName);
    set((state) => purgeServerFromChatState(state, serverId));
    const nextState = get();
    useNotificationStore.getState().syncChannelToServer(nextState.servers);
    if (wasActive) {
      if (nextState.activeServerId) {
        void get().loadServerCategories(token, nextState.activeServerId);
        void get().loadServerMembers(token, nextState.activeServerId);
        void get().loadServerRoles(token, nextState.activeServerId);
        if (nextState.activeChannelId) {
          void get().selectChannel(token, nextState.activeChannelId);
        }
      } else {
        useSocialStore.getState().enterHome("friends");
      }
    }
  },

  joinServerByInvite: async (token, code) => {
    const server = await api.joinInvite(token, code);
    const nextChannelId = pickDefaultTextChannel(server);
    set((state) => {
      const exists = state.servers.some((s) => s.id === server.id);
      return {
        servers: exists
          ? state.servers.map((s) => (s.id === server.id ? server : s))
          : [...state.servers, server],
        activeServerId: server.id,
        activeChannelId: nextChannelId,
      };
    });
    void get().loadServerCategories(token, server.id);
    void get().loadServerMembers(token, server.id);
    void get().loadServerRoles(token, server.id);
    void useEmojiStore.getState().fetchServerEmojis(server.id, token);
    if (nextChannelId) {
      await get().selectChannel(token, nextChannelId);
    }
    return server;
  },

  createChannel: async (token, serverId, payload) => {
    const prevServers = get().servers;
    const prevActiveChannelId = get().activeChannelId;
    const targetServer = prevServers.find((s) => s.id === serverId);
    const maxPosition =
      targetServer?.channels.reduce((acc, c) => Math.max(acc, c.position), -1) ?? -1;
    const tempChannelId = `temp-ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();

    const optimisticChannel: Channel = {
      id: tempChannelId,
      server_id: serverId,
      category_id: payload.category_id ?? null,
      name: payload.name,
      kind: payload.kind,
      topic: payload.topic ?? null,
      position: maxPosition + 1,
      is_private: Boolean(payload.is_private),
      created_at: nowIso,
      updated_at: nowIso,
      unread_count: 0,
      muted: false,
      my_permissions: targetServer?.my_permissions ?? 0,
    };

    set((state) => ({
      servers: state.servers.map((server) =>
        server.id === serverId
          ? {
              ...server,
              channels: sortChannels([...server.channels, optimisticChannel]),
            }
          : server,
      ),
      ...(payload.kind === "text"
        ? {
            activeChannelId: tempChannelId,
            messagesByChannel: {
              ...state.messagesByChannel,
              [tempChannelId]: [],
            },
          }
        : {}),
    }));

    try {
      const channel = await api.createChannel(token, serverId, payload);
      set((state) => {
        const nextServers = state.servers.map((server) => {
          if (server.id !== serverId) return server;
          const hasReal = server.channels.some((c) => c.id === channel.id);
          const mergedChannels = hasReal
            ? server.channels
                .filter((c) => c.id !== tempChannelId)
                .map((c) => (c.id === channel.id ? channel : c))
            : server.channels.map((c) =>
                c.id === tempChannelId ? channel : c,
              );
          return {
            ...server,
            channels: sortChannels(mergedChannels),
          };
        });

        const tempMsgs = state.messagesByChannel[tempChannelId];
        const { [tempChannelId]: _removed, ...restMsgs } =
          state.messagesByChannel;
        const nextMessagesByChannel =
          tempMsgs && tempMsgs.length > 0
            ? {
                ...restMsgs,
                [channel.id]: mergeLatestMessages(
                  state.messagesByChannel[channel.id] ?? [],
                  tempMsgs,
                ),
              }
            : state.messagesByChannel[channel.id] !== undefined
              ? restMsgs
              : {
                  ...restMsgs,
                  ...(payload.kind === "text" ? { [channel.id]: [] } : {}),
                };

        return {
          servers: nextServers,
          activeChannelId:
            state.activeChannelId === tempChannelId
              ? channel.id
              : state.activeChannelId,
          messagesByChannel: nextMessagesByChannel,
        };
      });

      if (channel.kind === "text") {
        lastChannelFetchAt.set(channel.id, Date.now());
        void api.markChannelRead(token, channel.id).catch(() => {});
      }
      if (
        payload.is_private &&
        get().overwritesByServer[serverId] !== undefined
      ) {
        void get().loadServerOverwrites(token, serverId);
      }
      return channel;
    } catch (err) {
      set((state) => {
        const { [tempChannelId]: _removed, ...restMsgs } =
          state.messagesByChannel;
        return {
          servers: prevServers,
          activeChannelId:
            state.activeChannelId === tempChannelId
              ? prevActiveChannelId
              : state.activeChannelId,
          messagesByChannel: restMsgs,
          wsError: formatVietnameseError(err, "Không thể tạo kênh."),
        };
      });
      throw err;
    }
  },

  updateChannel: async (token, channelId, payload) => {
    const updated = await api.updateChannel(token, channelId, payload);
    set((state) => {
      let nextSlowmodeUntil = state.slowmodeUntilByChannel;
      if (
        updated.slowmode_seconds === 0 &&
        channelId in state.slowmodeUntilByChannel
      ) {
        nextSlowmodeUntil = { ...state.slowmodeUntilByChannel };
        delete nextSlowmodeUntil[channelId];
      }
      return {
        slowmodeUntilByChannel: nextSlowmodeUntil,
        servers: state.servers.map((srv) =>
          srv.id === updated.server_id
            ? {
                ...srv,
                channels: sortChannels(
                  srv.channels.map((ch) =>
                    ch.id === channelId
                      ? {
                          ...ch,
                          category_id: updated.category_id ?? null,
                          name: updated.name,
                          topic: updated.topic ?? null,
                          position: updated.position,
                          ...(updated.is_private !== undefined
                            ? { is_private: updated.is_private }
                            : {}),
                          ...(updated.slowmode_seconds !== undefined
                            ? { slowmode_seconds: updated.slowmode_seconds }
                            : {}),
                          updated_at: updated.updated_at,
                        }
                      : ch,
                  ),
                ),
              }
            : srv,
        ),
      };
    });
    return updated;
  },

  deleteChannel: async (token, channelId) => {
    await api.deleteChannel(token, channelId);
    const voiceState = useVoiceStore.getState();
    if (voiceState.activeChannelId === channelId) {
      void voiceState.disconnect();
    }

    let nextChannelToSelect: string | null = null;
    let deletedServerId: string | null = null;
    let deletedChannelPrivate = false;
    set((state) => {
      const wasActive = state.activeChannelId === channelId;
      let targetServerId: string | null = null;
      const nextServers = state.servers.map((srv) => {
        const existingCh = srv.channels.find((c) => c.id === channelId);
        if (!existingCh) return srv;
        targetServerId = srv.id;
        deletedServerId = srv.id;
        const serverRoles = state.rolesByServer[srv.id];
        const serverOverwrites = state.overwritesByServer[srv.id];
        const everyoneRole = serverRoles?.find((r) => r.is_default);
        deletedChannelPrivate =
          serverOverwrites !== undefined && everyoneRole
            ? serverOverwrites.some(
                (o) =>
                  o.channel_id === channelId &&
                  o.role_id === everyoneRole.id &&
                  (o.deny_bits & PERM.VIEW_CHANNEL) !== 0,
              )
            : Boolean(existingCh.is_private);
        return {
          ...srv,
          channels: srv.channels.filter((c) => c.id !== channelId),
        };
      });

      const updatedTargetServer = targetServerId
        ? nextServers.find((s) => s.id === targetServerId)
        : undefined;
      const fallbackChannelId = wasActive
        ? pickDefaultTextChannel(updatedTargetServer)
        : state.activeChannelId;
      if (wasActive && fallbackChannelId) {
        nextChannelToSelect = fallbackChannelId;
      }

      lastChannelFetchAt.delete(channelId);
      channelHistorySeq.delete(channelId);
      loadNewerCooldownUntil.delete(channelId);
      const { [channelId]: _m, ...restMessages } = state.messagesByChannel;
      const { [channelId]: _p, ...restPins } = state.pinsByChannel;
      const { [channelId]: _h, ...restHasMore } = state.hasMoreByChannel;
      const { [channelId]: _hn, ...restHasNewer } = state.hasNewerByChannel;
      const { [channelId]: _ln, ...restLoadingNewer } =
        state.loadingNewerByChannel;
      const { [channelId]: _dn, ...restDetachedNew } =
        state.detachedNewCountByChannel;
      const { [channelId]: _t, ...restTyping } = state.typingByChannel;
      const { [channelId]: _mc, ...restMentions } = state.mentionCountByChannel;
      const { [channelId]: _vp, ...restVoice } = state.voicePresenceByChannel;

      const nextOverwrites =
        targetServerId && state.overwritesByServer[targetServerId]
          ? {
              ...state.overwritesByServer,
              [targetServerId]: state.overwritesByServer[targetServerId].filter(
                (o) => o.channel_id !== channelId,
              ),
            }
          : state.overwritesByServer;

      return {
        servers: nextServers,
        activeChannelId: fallbackChannelId,
        messagesByChannel: restMessages,
        pinsByChannel: restPins,
        hasMoreByChannel: restHasMore,
        hasNewerByChannel: restHasNewer,
        loadingNewerByChannel: restLoadingNewer,
        detachedNewCountByChannel: restDetachedNew,
        typingByChannel: restTyping,
        mentionCountByChannel: restMentions,
        voicePresenceByChannel: restVoice,
        overwritesByServer: nextOverwrites,
      };
    });

    useThreadStore.getState().purgeChannelThreads(channelId);
    if (deletedServerId) {
      if (deletedChannelPrivate) {
        useEventStore
          .getState()
          .purgeChannelEvents(deletedServerId, channelId);
      } else {
        useEventStore
          .getState()
          .detachDeletedChannel(deletedServerId, channelId);
      }
    }
    useNotificationStore.getState().syncChannelToServer(get().servers);
    if (nextChannelToSelect) {
      await get().selectChannel(token, nextChannelToSelect);
    }
  },

  createCategory: async (token, serverId, name) => {
    const prevCategories = get().categoriesByServer[serverId] ?? [];
    const maxPos = prevCategories.reduce(
      (acc, c) => Math.max(acc, c.position),
      -1,
    );
    const tempId = `temp-cat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const optimistic: ChannelCategory = {
      id: tempId,
      server_id: serverId,
      name,
      position: maxPos + 1,
      created_at: new Date().toISOString(),
    };

    set((state) => ({
      categoriesByServer: {
        ...state.categoriesByServer,
        [serverId]: sortCategories([...prevCategories, optimistic]),
      },
    }));

    try {
      const created = await api.createCategory(token, serverId, name);
      set((state) => {
        const current = state.categoriesByServer[serverId] ?? [];
        const hasReal = current.some((c) => c.id === created.id);
        const next = hasReal
          ? current
              .filter((c) => c.id !== tempId)
              .map((c) => (c.id === created.id ? created : c))
          : current.map((c) => (c.id === tempId ? created : c));
        return {
          categoriesByServer: {
            ...state.categoriesByServer,
            [serverId]: sortCategories(next),
          },
        };
      });
      return created;
    } catch (err) {
      set((state) => ({
        categoriesByServer: {
          ...state.categoriesByServer,
          [serverId]: prevCategories,
        },
        wsError: formatVietnameseError(err, "Không thể tạo danh mục."),
      }));
      throw err;
    }
  },

  updateCategory: async (token, serverId, categoryId, name) => {
    const prevCategories = get().categoriesByServer[serverId] ?? [];
    set((state) => ({
      categoriesByServer: {
        ...state.categoriesByServer,
        [serverId]: sortCategories(
          (state.categoriesByServer[serverId] ?? []).map((c) =>
            c.id === categoryId ? { ...c, name } : c,
          ),
        ),
      },
    }));

    try {
      const updated = await api.updateCategory(token, serverId, categoryId, name);
      set((state) => ({
        categoriesByServer: {
          ...state.categoriesByServer,
          [serverId]: sortCategories(
            (state.categoriesByServer[serverId] ?? []).map((c) =>
              c.id === categoryId ? updated : c,
            ),
          ),
        },
      }));
      return updated;
    } catch (err) {
      set((state) => ({
        categoriesByServer: {
          ...state.categoriesByServer,
          [serverId]: prevCategories,
        },
        wsError: formatVietnameseError(err, "Không thể cập nhật danh mục."),
      }));
      throw err;
    }
  },

  deleteCategory: async (token, serverId, categoryId) => {
    const prevCategories = get().categoriesByServer[serverId] ?? [];
    const prevServers = get().servers;

    set((state) => ({
      categoriesByServer: {
        ...state.categoriesByServer,
        [serverId]: (state.categoriesByServer[serverId] ?? []).filter(
          (c) => c.id !== categoryId,
        ),
      },
      servers: state.servers.map((srv) =>
        srv.id === serverId
          ? {
              ...srv,
              channels: srv.channels.map((ch) =>
                ch.category_id === categoryId ? { ...ch, category_id: null } : ch,
              ),
            }
          : srv,
      ),
    }));

    try {
      await api.deleteCategory(token, serverId, categoryId);
    } catch (err) {
      set((state) => ({
        categoriesByServer: {
          ...state.categoriesByServer,
          [serverId]: prevCategories,
        },
        servers: prevServers,
        wsError: formatVietnameseError(err, "Không thể xóa danh mục."),
      }));
      throw err;
    }
  },

  reorderServerChannels: async (token, serverId, payload) => {
    const prevCatPosMap = new Map(
      (get().categoriesByServer[serverId] ?? []).map((c) => [c.id, c.position]),
    );
    const prevChMap = new Map(
      (get().servers.find((s) => s.id === serverId)?.channels ?? []).map(
        (ch) => [ch.id, { position: ch.position, category_id: ch.category_id ?? null }],
      ),
    );
    const catPosMap = new Map(
      (payload.categories ?? []).map((c) => [c.id, c.position]),
    );
    const chMap = new Map(
      (payload.channels ?? []).map((c) => [c.id, c]),
    );

    set((state) => ({
      categoriesByServer: {
        ...state.categoriesByServer,
        [serverId]: sortCategories(
          (state.categoriesByServer[serverId] ?? []).map((cat) => {
            const nextPos = catPosMap.get(cat.id);
            return nextPos !== undefined ? { ...cat, position: nextPos } : cat;
          }),
        ),
      },
      servers: state.servers.map((srv) =>
        srv.id === serverId
          ? {
              ...srv,
              channels: sortChannels(
                srv.channels.map((ch) => {
                  const update = chMap.get(ch.id);
                  return update
                    ? {
                        ...ch,
                        position: update.position,
                        category_id: update.category_id,
                      }
                    : ch;
                }),
              ),
            }
          : srv,
      ),
    }));

    try {
      await api.reorderChannels(token, serverId, payload);
    } catch (err) {
      set((state) => ({
        categoriesByServer: {
          ...state.categoriesByServer,
          [serverId]: sortCategories(
            (state.categoriesByServer[serverId] ?? []).map((cat) => {
              const prevPos = prevCatPosMap.get(cat.id);
              return prevPos !== undefined ? { ...cat, position: prevPos } : cat;
            }),
          ),
        },
        servers: state.servers.map((srv) =>
          srv.id === serverId
            ? {
                ...srv,
                channels: sortChannels(
                  srv.channels.map((ch) => {
                    const prevCh = prevChMap.get(ch.id);
                    return prevCh
                      ? {
                          ...ch,
                          position: prevCh.position,
                          category_id: prevCh.category_id,
                        }
                      : ch;
                  }),
                ),
              }
            : srv,
        ),
        wsError: formatVietnameseError(err, "Không thể sắp xếp lại kênh."),
      }));
      throw err;
    }
  },

  getServerInvite: (token, serverId) => {
    return api.getServerInvite(token, serverId);
  },

  createInvite: (token, serverId, payload) => {
    return api.createInvite(token, serverId, payload);
  },

  togglePinMessage: async (token, channelId, message) => {
    const nextPinned = !message.is_pinned;
    const currentUser = get().currentUser;
    const prevChannelMsgs = get().messagesByChannel[channelId];
    const prevChannelPins = get().pinsByChannel[channelId];
    const nowIso = new Date().toISOString();

    const optimisticMsg: Message = {
      ...message,
      is_pinned: nextPinned,
      pinned_at: nextPinned ? nowIso : null,
      pinned_by: nextPinned ? (currentUser?.id ?? null) : null,
    };

    set((state) => {
      const existingMsgs = state.messagesByChannel[channelId];
      const existingPins = state.pinsByChannel[channelId];
      return {
        ...(existingMsgs
          ? {
              messagesByChannel: {
                ...state.messagesByChannel,
                [channelId]: existingMsgs.map((m) =>
                  m.id === message.id ? optimisticMsg : m,
                ),
              },
            }
          : {}),
        ...(existingPins
          ? {
              pinsByChannel: {
                ...state.pinsByChannel,
                [channelId]: nextPinned
                  ? [
                      optimisticMsg,
                      ...existingPins.filter((m) => m.id !== message.id),
                    ]
                  : existingPins.filter((m) => m.id !== message.id),
              },
            }
          : {}),
      };
    });

    try {
      if (message.is_pinned) {
        await api.unpinMessage(token, channelId, message.id);
      } else {
        await api.pinMessage(token, channelId, message.id);
      }
    } catch (err) {
      set((state) => ({
        ...(prevChannelMsgs !== undefined
          ? {
              messagesByChannel: {
                ...state.messagesByChannel,
                [channelId]: prevChannelMsgs,
              },
            }
          : {}),
        ...(prevChannelPins !== undefined
          ? {
              pinsByChannel: {
                ...state.pinsByChannel,
                [channelId]: prevChannelPins,
              },
            }
          : {}),
        wsError: formatVietnameseError(
          err,
          "Không thể cập nhật trạng thái ghim tin nhắn.",
        ),
      }));
    }
  },

  toggleChannelMute: async (token, channelId, muted) => {
    const prevServers = get().servers;
    let prevMuted = false;
    for (const srv of prevServers) {
      const found = srv.channels.find((c) => c.id === channelId);
      if (found) {
        prevMuted = found.muted;
        break;
      }
    }

    set((state) => ({
      servers: state.servers.map((server) => ({
        ...server,
        channels: server.channels.map((channel) =>
          channel.id === channelId ? { ...channel, muted } : channel,
        ),
      })),
    }));
    useNotificationStore.getState().setChannelMuted(channelId, muted);

    try {
      const updated = await api.updateChannelNotification(
        token,
        channelId,
        muted,
      );
      set((state) => ({
        servers: state.servers.map((server) => ({
          ...server,
          channels: server.channels.map((channel) =>
            channel.id === channelId
              ? { ...channel, muted: updated.muted }
              : channel,
          ),
        })),
      }));
      useNotificationStore.getState().setChannelMuted(channelId, updated.muted);
    } catch (err) {
      useNotificationStore.getState().setChannelMuted(channelId, prevMuted);
      set({
        servers: prevServers,
        wsError: formatVietnameseError(err, "Không thể cập nhật thông báo kênh."),
      });
    }
  },

  sendMessage: (
    channelId,
    content,
    replyToMessage = null,
    attachments = [],
    existingTempId,
  ) => {
    const tempId =
      existingTempId ??
      `temp-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const attachmentIds = attachments.map((a) => a.id);
    const { currentUser, activeServerId, membersByServer } = get();
    const myMember =
      currentUser && activeServerId
        ? (membersByServer[activeServerId] ?? []).find(
            (m) => m.user_id === currentUser.id,
          )
        : undefined;

    const sent = wsClient.send({
      type: "send_message",
      channel_id: channelId,
      content,
      ...(replyToMessage ? { reply_to_id: replyToMessage.id } : {}),
      ...(attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
      client_temp_id: tempId,
    });

    const isDetached = Boolean(get().hasNewerByChannel[channelId]);

    if (currentUser) {
      const optimisticMsg: Message = {
        id: tempId,
        tempId,
        channel_id: channelId,
        author_id: currentUser.id,
        content,
        edited_at: null,
        created_at: new Date().toISOString(),
        author: {
          id: currentUser.id,
          username: currentUser.username,
          display_name: currentUser.display_name,
          avatar_url: currentUser.avatar_url,
          role_color: myMember?.role_color ?? null,
        },
        reply_to: replyToMessage
          ? {
              id: replyToMessage.id,
              author_display_name:
                replyToMessage.author.display_name ||
                replyToMessage.author.username,
              content: replyToMessage.content,
            }
          : null,
        replyToOriginal: replyToMessage,
        is_pinned: false,
        pinned_at: null,
        pinned_by: null,
        reactions: [],
        attachments,
        optimistic: sent,
        sendFailed: !sent,
        sendError: sent ? undefined : "Mất kết nối máy chủ.",
      };

      if (isDetached) {
        pendingPresentOptimistic.set(tempId, {
          channelId,
          msg: optimisticMsg,
        });
        if (!sent) {
          set({
            wsError:
              "Mất kết nối máy chủ. Tin nhắn chưa được gửi — bạn có thể bấm Thử lại.",
          });
        }
      } else {
        set((state) => {
          const list = state.messagesByChannel[channelId] ?? [];
          const hasExisting = list.some(
            (m) => m.id === tempId || m.tempId === tempId,
          );
          return {
            ...(!sent
              ? {
                  wsError:
                    "Mất kết nối máy chủ. Tin nhắn chưa được gửi — bạn có thể bấm Thử lại.",
                }
              : {}),
            messagesByChannel: {
              ...state.messagesByChannel,
              [channelId]: hasExisting
                ? list.map((m) =>
                    m.id === tempId || m.tempId === tempId ? optimisticMsg : m,
                  )
                : [...list, optimisticMsg],
            },
          };
        });
      }
    } else if (!sent) {
      set({
        wsError: "Mất kết nối máy chủ. Không thể gửi tin nhắn.",
      });
    }

    clearPendingMessageTimer(tempId);
    if (sent) {
      const timer = window.setTimeout(() => {
        pendingMessageTimers.delete(tempId);
        const pendingDetached = pendingPresentOptimistic.get(tempId);
        pendingPresentOptimistic.delete(tempId);
        set((state) => {
          const list = state.messagesByChannel[channelId] ?? [];
          const found = list.some(
            (m) => (m.tempId === tempId || m.id === tempId) && m.optimistic,
          );
          if (found) {
            return {
              wsError: "Hết thời gian phản hồi từ máy chủ khi gửi tin nhắn.",
              messagesByChannel: {
                ...state.messagesByChannel,
                [channelId]: list.map((m) =>
                  m.tempId === tempId || m.id === tempId
                    ? {
                        ...m,
                        optimistic: false,
                        sendFailed: true,
                        sendError: "Hết thời gian phản hồi từ máy chủ.",
                      }
                    : m,
                ),
              },
            };
          }
          if (pendingDetached && pendingDetached.msg.optimistic) {
            const failedDetached: Message = {
              ...pendingDetached.msg,
              optimistic: false,
              sendFailed: true,
              sendError: "Hết thời gian phản hồi từ máy chủ.",
            };
            return {
              wsError: "Hết thời gian phản hồi từ máy chủ khi gửi tin nhắn.",
              messagesByChannel: {
                ...state.messagesByChannel,
                [channelId]: [...list, failedDetached],
              },
            };
          }
          return state;
        });
      }, 12_000);
      pendingMessageTimers.set(tempId, timer);
    }

    if (isDetached) {
      void get().jumpToPresent(channelId);
    }

    return true;
  },

  retryMessage: (channelId, tempId) => {
    const failed = (get().messagesByChannel[channelId] ?? []).find(
      (m) => m.tempId === tempId || m.id === tempId,
    );
    if (!failed) return;
    get().sendMessage(
      channelId,
      failed.content,
      failed.replyToOriginal ?? null,
      failed.attachments ?? [],
      tempId,
    );
  },

  dismissFailedMessage: (channelId, tempId) => {
    clearPendingMessageTimer(tempId);
    set((state) => {
      const list = state.messagesByChannel[channelId];
      if (!list) return state;
      return {
        messagesByChannel: {
          ...state.messagesByChannel,
          [channelId]: list.filter(
            (m) => m.id !== tempId && m.tempId !== tempId,
          ),
        },
      };
    });
  },

  editMessage: (messageId, content) => {
    const opId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const originalByChannel = new Map<
      string,
      { content: string; edited_at: string | null }
    >();
    for (const [cid, list] of Object.entries(get().messagesByChannel)) {
      const found = list.find((m) => m.id === messageId);
      if (found) {
        originalByChannel.set(cid, {
          content: found.content,
          edited_at: found.edited_at,
        });
      }
    }
    const originalPinByChannel = new Map<
      string,
      { content: string; edited_at: string | null }
    >();
    for (const [cid, list] of Object.entries(get().pinsByChannel)) {
      const found = list.find((m) => m.id === messageId);
      if (found) {
        originalPinByChannel.set(cid, {
          content: found.content,
          edited_at: found.edited_at,
        });
      }
    }
    const editedAt = new Date().toISOString();

    const patchEdit = (m: Message): Message | null =>
      m.id === messageId ? { ...m, content, edited_at: editedAt } : null;

    set((state) => {
      const msgPatch = patchMessagesInChannels(
        state.messagesByChannel,
        null,
        patchEdit,
      );
      const pinPatch = patchMessagesInChannels(
        state.pinsByChannel,
        null,
        patchEdit,
      );
      return {
        ...(msgPatch.changed ? { messagesByChannel: msgPatch.next } : {}),
        ...(pinPatch.changed ? { pinsByChannel: pinPatch.next } : {}),
      };
    });

    const sent = wsClient.send({
      type: "edit_message",
      message_id: messageId,
      content,
      client_temp_id: opId,
    });

    const rollback = () => {
      set((state) => {
        let msgsChanged = false;
        const nextMsgs = { ...state.messagesByChannel };
        for (const [cid, orig] of originalByChannel.entries()) {
          const currentList = nextMsgs[cid];
          if (!currentList) continue;
          let channelChanged = false;
          const patched = currentList.map((m) => {
            if (m.id !== messageId) return m;
            channelChanged = true;
            return {
              ...m,
              content: orig.content,
              edited_at: orig.edited_at,
            };
          });
          if (channelChanged) {
            nextMsgs[cid] = patched;
            msgsChanged = true;
          }
        }

        let pinsChanged = false;
        const nextPins = { ...state.pinsByChannel };
        for (const [cid, orig] of originalPinByChannel.entries()) {
          const currentPins = nextPins[cid];
          if (!currentPins) continue;
          let channelChanged = false;
          const patched = currentPins.map((m) => {
            if (m.id !== messageId) return m;
            channelChanged = true;
            return {
              ...m,
              content: orig.content,
              edited_at: orig.edited_at,
            };
          });
          if (channelChanged) {
            nextPins[cid] = patched;
            pinsChanged = true;
          }
        }

        if (!msgsChanged && !pinsChanged) return state;
        return {
          ...(msgsChanged ? { messagesByChannel: nextMsgs } : {}),
          ...(pinsChanged ? { pinsByChannel: nextPins } : {}),
        };
      });
    };

    if (!sent) {
      rollback();
      set({ wsError: "Mất kết nối máy chủ. Không thể sửa tin nhắn." });
      return false;
    }

    const timer = window.setTimeout(() => {
      pendingOpRollbacks.delete(opId);
    }, 10_000);
    pendingOpRollbacks.set(opId, {
      targetKey: `edit:${messageId}`,
      rollback,
      timer,
    });
    return true;
  },

  deleteMessage: (messageId) => {
    const opId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const removedMsgByChannel = new Map<
      string,
      { msg: Message; index: number }
    >();
    for (const [cid, list] of Object.entries(get().messagesByChannel)) {
      const index = list.findIndex((m) => m.id === messageId);
      if (index >= 0) {
        removedMsgByChannel.set(cid, { msg: list[index], index });
      }
    }
    const removedPinByChannel = new Map<
      string,
      { msg: Message; index: number }
    >();
    for (const [cid, list] of Object.entries(get().pinsByChannel)) {
      const index = list.findIndex((m) => m.id === messageId);
      if (index >= 0) {
        removedPinByChannel.set(cid, { msg: list[index], index });
      }
    }

    set((state) => {
      const nextMsgs: Record<string, Message[]> = {};
      let msgsChanged = false;
      for (const [cid, list] of Object.entries(state.messagesByChannel)) {
        if (!removedMsgByChannel.has(cid)) {
          nextMsgs[cid] = list;
          continue;
        }
        const filtered = list.filter((m) => m.id !== messageId);
        nextMsgs[cid] = filtered;
        if (filtered.length !== list.length) msgsChanged = true;
      }
      const nextPins: Record<string, Message[]> = {};
      let pinsChanged = false;
      for (const [cid, list] of Object.entries(state.pinsByChannel)) {
        if (!removedPinByChannel.has(cid)) {
          nextPins[cid] = list;
          continue;
        }
        const filtered = list.filter((m) => m.id !== messageId);
        nextPins[cid] = filtered;
        if (filtered.length !== list.length) pinsChanged = true;
      }
      return {
        ...(msgsChanged ? { messagesByChannel: nextMsgs } : {}),
        ...(pinsChanged ? { pinsByChannel: nextPins } : {}),
      };
    });

    const sent = wsClient.send({
      type: "delete_message",
      message_id: messageId,
      client_temp_id: opId,
    });

    const rollback = () => {
      set((state) => {
        let msgsChanged = false;
        const nextMsgs = { ...state.messagesByChannel };
        for (const [cid, saved] of removedMsgByChannel.entries()) {
          const currentList = nextMsgs[cid];
          if (!currentList) continue;
          const restored = insertMessageRestored(
            currentList,
            saved.msg,
            saved.index,
          );
          if (restored !== currentList) {
            nextMsgs[cid] = restored;
            msgsChanged = true;
          }
        }

        let pinsChanged = false;
        const nextPins = { ...state.pinsByChannel };
        for (const [cid, saved] of removedPinByChannel.entries()) {
          const currentPins = nextPins[cid];
          if (!currentPins || currentPins.some((m) => m.id === messageId)) {
            continue;
          }
          const clamped = Math.max(
            0,
            Math.min(saved.index, currentPins.length),
          );
          nextPins[cid] = [
            ...currentPins.slice(0, clamped),
            saved.msg,
            ...currentPins.slice(clamped),
          ];
          pinsChanged = true;
        }

        if (!msgsChanged && !pinsChanged) return state;
        return {
          ...(msgsChanged ? { messagesByChannel: nextMsgs } : {}),
          ...(pinsChanged ? { pinsByChannel: nextPins } : {}),
        };
      });
    };

    if (!sent) {
      rollback();
      set({ wsError: "Mất kết nối máy chủ. Không thể xóa tin nhắn." });
      return false;
    }

    const timer = window.setTimeout(() => {
      pendingOpRollbacks.delete(opId);
    }, 10_000);
    pendingOpRollbacks.set(opId, {
      targetKey: `delete:${messageId}`,
      rollback,
      timer,
    });
    return true;
  },

  toggleReaction: (channelId, messageId, emoji) => {
    const currentUserId = get().currentUser?.id;
    const opId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const prevMessages = get().messagesByChannel[channelId];
    const prevPins = get().pinsByChannel[channelId];

    if (currentUserId) {
      const applyOptimisticReaction = (m: Message): Message | null => {
        if (m.id !== messageId) return null;
        const reactions = m.reactions ?? [];
        const existingIdx = reactions.findIndex((r) => r.emoji === emoji);
        let nextReactions = reactions;
        if (existingIdx >= 0) {
          const target = reactions[existingIdx];
          if (target.me_reacted) {
            const nextCount = target.count - 1;
            const nextUsers = target.user_ids.filter((id) => id !== currentUserId);
            nextReactions =
              nextCount <= 0
                ? reactions.filter((_, i) => i !== existingIdx)
                : reactions.map((r, i) =>
                    i === existingIdx
                      ? {
                          ...r,
                          count: nextCount,
                          me_reacted: false,
                          user_ids: nextUsers,
                        }
                      : r,
                  );
          } else {
            nextReactions = reactions.map((r, i) =>
              i === existingIdx
                ? {
                    ...r,
                    count: r.count + 1,
                    me_reacted: true,
                    user_ids: r.user_ids.includes(currentUserId)
                      ? r.user_ids
                      : [...r.user_ids, currentUserId],
                  }
                : r,
            );
          }
        } else {
          nextReactions = [
            ...reactions,
            {
              emoji,
              count: 1,
              me_reacted: true,
              user_ids: [currentUserId],
            },
          ];
        }
        return { ...m, reactions: nextReactions };
      };

      set((state) => {
        const list = state.messagesByChannel[channelId];
        const pins = state.pinsByChannel[channelId];
        return {
          ...(list
            ? {
                messagesByChannel: {
                  ...state.messagesByChannel,
                  [channelId]: list.map(
                    (m) => applyOptimisticReaction(m) ?? m,
                  ),
                },
              }
            : {}),
          ...(pins
            ? {
                pinsByChannel: {
                  ...state.pinsByChannel,
                  [channelId]: pins.map(
                    (m) => applyOptimisticReaction(m) ?? m,
                  ),
                },
              }
            : {}),
        };
      });
    }

    const sent = wsClient.send({
      type: "toggle_reaction",
      channel_id: channelId,
      message_id: messageId,
      emoji,
      client_temp_id: opId,
    });

    const rollback = () => {
      set((state) => ({
        ...(prevMessages !== undefined
          ? {
              messagesByChannel: {
                ...state.messagesByChannel,
                [channelId]: prevMessages,
              },
            }
          : {}),
        ...(prevPins !== undefined
          ? {
              pinsByChannel: {
                ...state.pinsByChannel,
                [channelId]: prevPins,
              },
            }
          : {}),
      }));
    };

    if (!sent) {
      rollback();
      set({ wsError: "Mất kết nối máy chủ. Không thể thả cảm xúc." });
      return false;
    }

    const timer = window.setTimeout(() => {
      pendingOpRollbacks.delete(opId);
    }, 10_000);
    pendingOpRollbacks.set(opId, {
      targetKey: `reaction:${messageId}`,
      rollback,
      timer,
    });
    return true;
  },

  sendTyping: (channelId) => {
    const now = Date.now();
    if (now - get().lastTypingSentAt < 2000) return;
    if (wsClient.send({ type: "typing", channel_id: channelId })) {
      set({ lastTypingSentAt: now });
    }
  },

  playSound: (serverId, channelId, soundId) => {
    const now = Date.now();
    if (now - lastLocalSoundPlayAt < 1500) {
      return false;
    }

    const voiceState = useVoiceStore.getState();
    if (
      voiceState.connectionState !== "connected" ||
      voiceState.activeChannelId !== channelId ||
      voiceState.serverMuted ||
      voiceState.serverDeafened ||
      !voiceState.canUseSoundboard
    ) {
      return wsClient.send({
        type: "play_sound",
        server_id: serverId,
        channel_id: channelId,
        sound_id: soundId,
      });
    }

    const sent = wsClient.send({
      type: "play_sound",
      server_id: serverId,
      channel_id: channelId,
      sound_id: soundId,
    });

    if (sent) {
      lastLocalSoundPlayAt = now;
      recentSelfSoundPlays.set(soundId, now);
      const settings = useSettingsStore.getState();
      if (
        !voiceState.isDeafened &&
        !settings.soundboardMuted &&
        settings.soundboardVolume > 0
      ) {
        const sound = (get().soundsByServer[serverId] ?? []).find(
          (item) => item.id === soundId,
        );
        if (sound) {
          playSoundboardAudio(
            sound.audio_url,
            settings.soundboardVolume,
            settings.audioOutputId,
            sound.id,
          );
        }
      }
    }

    return sent;
  },

  handleWsEvent: (event) => {
    switch (event.type) {
      case "ready":
        set({ wsError: null });
        useGamingModeStore.getState().syncActivityToServer(true);
        break;

      case "voice_states_sync": {
        const grouped: Record<string, VoicePresenceState[]> = {};
        for (const item of event.states) {
          if (!grouped[item.channel_id]) {
            grouped[item.channel_id] = [];
          }
          grouped[item.channel_id].push(item);
        }
        set({ voicePresenceByChannel: grouped });
        break;
      }

      case "voice_state_update": {
        set((state) => {
          const next: Record<string, VoicePresenceState[]> = {};
          for (const [channelId, list] of Object.entries(
            state.voicePresenceByChannel,
          )) {
            const filtered = list.filter((p) => p.user_id !== event.user_id);
            if (filtered.length > 0) {
              next[channelId] = filtered;
            }
          }

          if (event.state) {
            const targetChannel = event.state.channel_id;
            next[targetChannel] = [...(next[targetChannel] ?? []), event.state];
          }

          return { voicePresenceByChannel: next };
        });
        break;
      }

      case "message_created": {
        const msg = event.message;
        const {
          currentUser,
          currentToken,
          activeChannelId,
          servers,
          messagesByChannel,
        } = get();

        const matchedPresentPending = Boolean(
          event.client_temp_id &&
            pendingPresentOptimistic.has(event.client_temp_id),
        );
        if (matchedPresentPending && event.client_temp_id) {
          clearPendingMessageTimer(event.client_temp_id);
          pendingPresentOptimistic.set(event.client_temp_id, {
            channelId: msg.channel_id,
            msg,
          });
        }

        const alreadyExists = (messagesByChannel[msg.channel_id] ?? []).some(
          (m) => m.id === msg.id,
        );
        if (alreadyExists) break;

        const isDetachedChannel = Boolean(
          get().hasNewerByChannel[msg.channel_id],
        );
        const isFromOther = currentUser ? msg.author_id !== currentUser.id : true;
        const isViewingChannel =
          !useSocialStore.getState().isHomeActive &&
          activeChannelId === msg.channel_id &&
          typeof document !== "undefined" &&
          document.visibilityState === "visible";

        let foundServer: ServerWithChannels | null = null;
        let foundChannel: Channel | null = null;
        let channelMuted = false;
        for (const server of servers) {
          const found = server.channels.find((c) => c.id === msg.channel_id);
          if (found) {
            foundServer = server;
            foundChannel = found;
            channelMuted = found.muted;
            break;
          }
        }

        const isMention =
          isFromOther &&
          hasMentionForUser(msg.content, currentUser?.username);

        set((state) => {
          const existing = state.messagesByChannel[msg.channel_id] ?? [];
          const currentTyping = state.typingByChannel[msg.channel_id] ?? [];
          const isDetached = Boolean(state.hasNewerByChannel[msg.channel_id]);

          let nextServers = state.servers;
          let nextMentionCount = state.mentionCountByChannel;
          let slowmodePatch:
            | { slowmodeUntilByChannel: Record<string, number> }
            | Record<string, never> = {};

          const foundSlowmodeSecs = foundChannel?.slowmode_seconds ?? 0;
          if (
            !isFromOther &&
            currentUser &&
            foundServer &&
            foundChannel &&
            foundChannel.kind === "text" &&
            foundSlowmodeSecs > 0
          ) {
            const serverRoles = state.rolesByServer[foundServer.id] ?? [];
            const serverOverwrites =
              state.overwritesByServer[foundServer.id] ?? [];
            const { isEffectiveOwner, basePerms } =
              resolveEffectiveServerPermissions(
                foundServer,
                currentUser.id,
                serverRoles,
                state.rolePreview,
              );
            const { channelPerms } = resolveEffectiveChannelPermissions(
              foundServer,
              foundChannel,
              currentUser.id,
              serverRoles,
              serverOverwrites,
              state.rolePreview,
            );
            const canBypassSlowmode =
              isEffectiveOwner ||
              hasPermission(basePerms, PERM.MANAGE_CHANNELS) ||
              hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
              hasPermission(channelPerms, PERM.MANAGE_CHANNELS) ||
              hasPermission(channelPerms, PERM.MANAGE_MESSAGES);
            if (!canBypassSlowmode) {
              slowmodePatch = {
                slowmodeUntilByChannel: {
                  ...state.slowmodeUntilByChannel,
                  [msg.channel_id]:
                    Date.now() + foundSlowmodeSecs * 1000,
                },
              };
            }
          }

          if (isFromOther && !isViewingChannel) {
            nextServers = state.servers.map((server) => ({
              ...server,
              channels: server.channels.map((c) =>
                c.id === msg.channel_id
                  ? { ...c, unread_count: c.unread_count + 1 }
                  : c,
              ),
            }));
            if (isMention) {
              nextMentionCount = {
                ...state.mentionCountByChannel,
                [msg.channel_id]:
                  (state.mentionCountByChannel[msg.channel_id] ?? 0) + 1,
              };
            }
          }

          if (isDetached) {
            return {
              servers: nextServers,
              mentionCountByChannel: nextMentionCount,
              ...slowmodePatch,
              ...(!matchedPresentPending
                ? {
                    detachedNewCountByChannel: {
                      ...state.detachedNewCountByChannel,
                      [msg.channel_id]:
                        (state.detachedNewCountByChannel[msg.channel_id] ?? 0) +
                        1,
                    },
                  }
                : {}),
              typingByChannel: {
                ...state.typingByChannel,
                [msg.channel_id]: currentTyping.filter(
                  (t) => t.userId !== msg.author_id,
                ),
              },
            };
          }

          let nextMessagesList: Message[];
          let matchedTempId: string | undefined;

          if (event.client_temp_id) {
            const tempIdx = existing.findIndex(
              (m) =>
                m.tempId === event.client_temp_id ||
                m.id === event.client_temp_id,
            );
            if (tempIdx >= 0) {
              matchedTempId = existing[tempIdx].tempId ?? existing[tempIdx].id;
              nextMessagesList = existing
                .map((m, idx) => (idx === tempIdx ? msg : m))
                .filter((m, idx) => m.id !== msg.id || idx === tempIdx);
            } else {
              nextMessagesList = [...existing, msg];
            }
          } else {
            const optimisticIdx =
              currentUser && msg.author_id === currentUser.id
                ? existing.findIndex(
                    (m) => m.optimistic && m.content === msg.content,
                  )
                : -1;

            if (optimisticIdx >= 0) {
              matchedTempId =
                existing[optimisticIdx].tempId ?? existing[optimisticIdx].id;
              nextMessagesList = existing.map((m, idx) =>
                idx === optimisticIdx ? msg : m,
              );
            } else {
              nextMessagesList = [...existing, msg];
            }
          }

          if (matchedTempId) {
            clearPendingMessageTimer(matchedTempId);
          }

          return {
            servers: nextServers,
            mentionCountByChannel: nextMentionCount,
            ...slowmodePatch,
            messagesByChannel: {
              ...state.messagesByChannel,
              [msg.channel_id]: nextMessagesList,
            },
            typingByChannel: {
              ...state.typingByChannel,
              [msg.channel_id]: currentTyping.filter(
                (t) => t.userId !== msg.author_id,
              ),
            },
          };
        });

        if (isFromOther) {
          if (isViewingChannel && !isDetachedChannel && currentToken) {
            void api.markChannelRead(currentToken, msg.channel_id).catch(() => {});
          } else if (!channelMuted && isMention) {
            playNotificationPing();
          }
        }
        break;
      }

      case "message_updated": {
        const msg = event.message;
        clearPendingOpByTarget(`edit:${msg.id}`);
        set((state) => {
          const existing = state.messagesByChannel[msg.channel_id];
          const existingPins = state.pinsByChannel[msg.channel_id];
          return {
            ...(existing
              ? {
                  messagesByChannel: {
                    ...state.messagesByChannel,
                    [msg.channel_id]: existing.map((m) =>
                      m.id === msg.id ? msg : m,
                    ),
                  },
                }
              : {}),
            ...(existingPins
              ? {
                  pinsByChannel: {
                    ...state.pinsByChannel,
                    [msg.channel_id]: existingPins.map((m) =>
                      m.id === msg.id ? msg : m,
                    ),
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "message_deleted": {
        clearPendingOpByTarget(`delete:${event.message_id}`);
        const prevState = get();
        const deletedMsg =
          prevState.messagesByChannel[event.channel_id]?.find(
            (m) => m.id === event.message_id,
          ) ??
          prevState.pinsByChannel[event.channel_id]?.find(
            (m) => m.id === event.message_id,
          );
        const fallbackThreadId = deletedMsg?.thread_summary?.id;
        set((state) => {
          const existing = state.messagesByChannel[event.channel_id];
          const existingPins = state.pinsByChannel[event.channel_id];
          return {
            ...(existing
              ? {
                  messagesByChannel: {
                    ...state.messagesByChannel,
                    [event.channel_id]: existing.filter(
                      (m) => m.id !== event.message_id,
                    ),
                  },
                }
              : {}),
            ...(existingPins
              ? {
                  pinsByChannel: {
                    ...state.pinsByChannel,
                    [event.channel_id]: existingPins.filter(
                      (m) => m.id !== event.message_id,
                    ),
                  },
                }
              : {}),
          };
        });
        useThreadStore
          .getState()
          .removeThreadByParentMessage(event.message_id, fallbackThreadId);
        break;
      }

      case "message_pin_update": {
        set((state) => {
          const existing = state.messagesByChannel[event.channel_id];
          const nextMessages = existing
            ? {
                messagesByChannel: {
                  ...state.messagesByChannel,
                  [event.channel_id]: existing.map((m) =>
                    m.id === event.message_id
                      ? {
                          ...m,
                          is_pinned: event.is_pinned,
                          pinned_at: event.pinned_at,
                          pinned_by: event.pinned_by,
                        }
                      : m,
                  ),
                },
              }
            : {};

          const existingPins = state.pinsByChannel[event.channel_id];
          let nextPins = {};
          if (existingPins) {
            if (event.is_pinned && event.message) {
              const myId = state.currentUser?.id ?? null;
              const cachedMsg =
                existing?.find((m) => m.id === event.message_id) ??
                existingPins.find((m) => m.id === event.message_id);
              const normalizedPinnedMessage: Message = {
                ...event.message,
                ...(event.message.poll && cachedMsg?.poll
                  ? {
                      poll: {
                        ...event.message.poll,
                        my_option_ids: cachedMsg.poll.my_option_ids,
                      },
                    }
                  : {}),
                reactions: event.message.reactions?.map((reaction) => ({
                  ...reaction,
                  me_reacted: Boolean(
                    myId && reaction.user_ids.includes(myId),
                  ),
                })),
              };
              const filtered = existingPins.filter(
                (m) => m.id !== event.message_id,
              );
              nextPins = {
                pinsByChannel: {
                  ...state.pinsByChannel,
                  [event.channel_id]: [normalizedPinnedMessage, ...filtered],
                },
              };
            } else {
              nextPins = {
                pinsByChannel: {
                  ...state.pinsByChannel,
                  [event.channel_id]: existingPins.filter(
                    (m) => m.id !== event.message_id,
                  ),
                },
              };
            }
          }

          return {
            ...nextMessages,
            ...nextPins,
          };
        });
        break;
      }

      case "poll_updated": {
        get().applyPollBroadcastUpdate(event);
        break;
      }

      case "reaction_update": {
        clearPendingOpByTarget(`reaction:${event.message_id}`);
        set((state) => {
          const existing = state.messagesByChannel[event.channel_id];
          const existingPins = state.pinsByChannel[event.channel_id];
          return {
            ...(existing
              ? {
                  messagesByChannel: {
                    ...state.messagesByChannel,
                    [event.channel_id]: existing.map((m) =>
                      m.id === event.message_id
                        ? { ...m, reactions: event.reactions }
                        : m,
                    ),
                  },
                }
              : {}),
            ...(existingPins
              ? {
                  pinsByChannel: {
                    ...state.pinsByChannel,
                    [event.channel_id]: existingPins.map((m) =>
                      m.id === event.message_id
                        ? { ...m, reactions: event.reactions }
                        : m,
                    ),
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "thread_created": {
        const { thread } = event;
        useThreadStore.getState().upsertThread(thread);
        set((state) =>
          patchMessageThreadSummaryInState(
            state,
            thread.channel_id,
            thread.parent_message_id,
            () => ({
              id: thread.id,
              title: thread.title,
              message_count: thread.message_count,
              is_archived: thread.is_archived,
              is_locked: thread.is_locked,
              last_message_at: thread.last_message_at,
            }),
          ),
        );
        break;
      }

      case "thread_updated": {
        const { thread } = event;
        useThreadStore.getState().upsertThread(thread);
        set((state) =>
          patchMessageThreadSummaryInState(
            state,
            thread.channel_id,
            thread.parent_message_id,
            () => ({
              id: thread.id,
              title: thread.title,
              message_count: thread.message_count,
              is_archived: thread.is_archived,
              is_locked: thread.is_locked,
              last_message_at: thread.last_message_at,
            }),
          ),
        );
        break;
      }

      case "thread_deleted": {
        useThreadStore.getState().removeThread(event.thread_id);
        set((state) =>
          patchMessageThreadSummaryInState(
            state,
            event.channel_id,
            event.parent_message_id,
            () => null,
          ),
        );
        break;
      }

      case "thread_message_created": {
        useThreadStore
          .getState()
          .onThreadMessageCreated(
            event.thread_id,
            event.message,
            event.message_count,
            event.last_message_at,
          );
        set((state) =>
          patchMessageThreadSummaryInState(
            state,
            event.channel_id,
            event.parent_message_id,
            (prev) =>
              prev
                ? {
                    ...prev,
                    message_count: event.message_count,
                    last_message_at: event.last_message_at,
                  }
                : null,
          ),
        );
        break;
      }

      case "thread_message_updated": {
        useThreadStore
          .getState()
          .onThreadMessageUpdated(event.thread_id, event.message);
        break;
      }

      case "thread_message_deleted": {
        useThreadStore
          .getState()
          .onThreadMessageDeleted(
            event.thread_id,
            event.message_id,
            event.message_count,
          );
        set((state) =>
          patchMessageThreadSummaryInState(
            state,
            event.channel_id,
            event.parent_message_id,
            (prev) =>
              prev
                ? {
                    ...prev,
                    message_count: event.message_count,
                  }
                : null,
          ),
        );
        break;
      }

      case "typing": {
        const key = `${event.channel_id}:${event.user_id}`;
        const existingTimer = typingTimers.get(key);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
        }

        const expiresAt = Date.now() + 3500;
        set((state) => {
          const current = state.typingByChannel[event.channel_id] ?? [];
          const filtered = current.filter((t) => t.userId !== event.user_id);
          return {
            typingByChannel: {
              ...state.typingByChannel,
              [event.channel_id]: [
                ...filtered,
                {
                  userId: event.user_id,
                  username: event.username,
                  expiresAt,
                },
              ],
            },
          };
        });

        const timer = window.setTimeout(() => {
          typingTimers.delete(key);
          set((state) => {
            const current = state.typingByChannel[event.channel_id] ?? [];
            return {
              typingByChannel: {
                ...state.typingByChannel,
                [event.channel_id]: current.filter(
                  (t) => t.userId !== event.user_id,
                ),
              },
            };
          });
        }, 3600);
        typingTimers.set(key, timer);
        break;
      }

      case "member_updated": {
        const { currentUser, currentToken } = get();
        set((state) => {
          const existing = state.membersByServer[event.server_id];
          const nextMembers = existing
            ? existing.map((m) =>
                m.user_id === event.user_id
                  ? {
                      ...m,
                      role_ids: event.role_ids,
                      role_color: event.role_color,
                      timeout_until: event.timeout_until,
                      server_muted: event.server_muted,
                      server_deafened: event.server_deafened,
                    }
                  : m,
              )
            : existing;

          return {
            ...(nextMembers
              ? {
                  membersByServer: {
                    ...state.membersByServer,
                    [event.server_id]: nextMembers,
                  },
                }
              : {}),
          };
        });

        if (currentUser && event.user_id === currentUser.id && currentToken) {
          void get().syncServersAndPermissions(currentToken);
          void get().loadServerRoles(currentToken, event.server_id);
        }
        break;
      }

      case "member_removed": {
        const { currentUser, currentToken } = get();
        const isSelf = currentUser && event.user_id === currentUser.id;
        if (isSelf) {
          const wasActiveServer = get().activeServerId === event.server_id;
          const removedServer = get().servers.find((s) => s.id === event.server_id);
          const isVoluntaryLeave = event.action === "leave";
          const actionLabel =
            event.action === "ban" ? "cấm (Ban)" : "mời ra (Kick)";
          const reasonSuffix = event.reason ? ` — Lý do: ${event.reason}` : "";

          set((state) => ({
            ...purgeServerFromChatState(state, event.server_id),
            ...(!isVoluntaryLeave && removedServer
              ? {
                  moderationNotice: `Bạn đã bị ${actionLabel} khỏi máy chủ "${removedServer.name}"${reasonSuffix}`,
                }
              : {}),
          }));

          const nextState = get();
          useNotificationStore.getState().syncChannelToServer(nextState.servers);
          if (wasActiveServer) {
            if (currentToken && nextState.activeServerId) {
              void get().loadServerCategories(currentToken, nextState.activeServerId);
              void get().loadServerMembers(currentToken, nextState.activeServerId);
              void get().loadServerRoles(currentToken, nextState.activeServerId);
              if (nextState.activeChannelId) {
                void get().selectChannel(currentToken, nextState.activeChannelId);
              }
            } else if (!nextState.activeServerId) {
              useSocialStore.getState().enterHome("friends");
            }
          }
        } else {
          set((state) => {
            const removedServer = state.servers.find(
              (s) => s.id === event.server_id,
            );
            const serverChannelIds = new Set(
              removedServer?.channels.map((c) => c.id) ?? [],
            );
            const nextPresence: Record<string, VoicePresenceState[]> = {};
            let presenceChanged = false;
            for (const [cid, list] of Object.entries(state.voicePresenceByChannel)) {
              if (
                serverChannelIds.has(cid) &&
                list.some((p) => p.user_id === event.user_id)
              ) {
                nextPresence[cid] = list.filter(
                  (p) => p.user_id !== event.user_id,
                );
                presenceChanged = true;
              } else {
                nextPresence[cid] = list;
              }
            }

            const existingMembers = state.membersByServer[event.server_id];
            return {
              ...(existingMembers
                ? {
                    membersByServer: {
                      ...state.membersByServer,
                      [event.server_id]: existingMembers.filter(
                        (m) => m.user_id !== event.user_id,
                      ),
                    },
                  }
                : {}),
              ...(presenceChanged ? { voicePresenceByChannel: nextPresence } : {}),
            };
          });
        }
        break;
      }

      case "voice_moderation_action": {
        const { currentUser } = get();
        set((state) => {
          const existingMembers = state.membersByServer[event.server_id];
          return {
            ...(existingMembers
              ? {
                  membersByServer: {
                    ...state.membersByServer,
                    [event.server_id]: existingMembers.map((m) =>
                      m.user_id === event.user_id
                        ? {
                            ...m,
                            server_muted: event.server_muted,
                            server_deafened: event.server_deafened,
                          }
                        : m,
                    ),
                  },
                }
              : {}),
            ...(currentUser && event.user_id === currentUser.id
              ? {
                  pendingVoiceModeration: {
                    server_id: event.server_id,
                    server_muted: event.server_muted,
                    server_deafened: event.server_deafened,
                    move_to_channel_id: event.move_to_channel_id,
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "channel_created": {
        const incoming = event.channel;
        set((state) => ({
          servers: state.servers.map((server) => {
            if (server.id !== event.server_id) return server;
            if (server.channels.some((c) => c.id === incoming.id)) {
              return server;
            }
            const nextCh: Channel = {
              ...incoming,
              unread_count: incoming.unread_count ?? 0,
              muted: incoming.muted ?? false,
              my_permissions: server.my_permissions,
            };
            return {
              ...server,
              channels: sortChannels([...server.channels, nextCh]),
            };
          }),
        }));
        const { currentToken } = get();
        if (currentToken) {
          if (serversSyncTimer !== null) {
            window.clearTimeout(serversSyncTimer);
          }
          serversSyncTimer = window.setTimeout(() => {
            serversSyncTimer = null;
            const latestToken = get().currentToken;
            if (latestToken) {
              void get().syncServersAndPermissions(latestToken);
            }
          }, 150);
        }
        break;
      }

      case "channel_updated": {
        const incoming = event.channel;
        set((state) => {
          let nextSlowmodeUntil = state.slowmodeUntilByChannel;
          const nextSlowmode = incoming.slowmode_seconds;
          if (
            nextSlowmode === 0 &&
            incoming.id in state.slowmodeUntilByChannel
          ) {
            nextSlowmodeUntil = { ...state.slowmodeUntilByChannel };
            delete nextSlowmodeUntil[incoming.id];
          } else if (typeof nextSlowmode === "number" && nextSlowmode > 0) {
            const existingUntil = state.slowmodeUntilByChannel[incoming.id] ?? 0;
            const now = Date.now();
            if (existingUntil > now) {
              const clamped = Math.min(existingUntil, now + nextSlowmode * 1000);
              if (clamped !== existingUntil) {
                nextSlowmodeUntil = {
                  ...state.slowmodeUntilByChannel,
                  [incoming.id]: clamped,
                };
              }
            }
          }
          return {
            slowmodeUntilByChannel: nextSlowmodeUntil,
            servers: state.servers.map((server) => {
              if (server.id !== event.server_id) return server;
              return {
                ...server,
                channels: sortChannels(
                  server.channels.map((ch) =>
                    ch.id === incoming.id
                      ? {
                          ...ch,
                          category_id: incoming.category_id ?? null,
                          name: incoming.name,
                          topic: incoming.topic ?? null,
                          position: incoming.position,
                          ...(incoming.is_private !== undefined
                            ? { is_private: incoming.is_private }
                            : {}),
                          ...(incoming.slowmode_seconds !== undefined
                            ? { slowmode_seconds: incoming.slowmode_seconds }
                            : {}),
                          updated_at: incoming.updated_at,
                        }
                      : ch,
                  ),
                ),
              };
            }),
          };
        });
        break;
      }

      case "category_created": {
        const incoming = event.category;
        set((state) => {
          const existing = state.categoriesByServer[event.server_id] ?? [];
          const hasIt = existing.some((c) => c.id === incoming.id);
          const next = hasIt
            ? existing.map((c) => (c.id === incoming.id ? incoming : c))
            : [...existing, incoming];
          return {
            categoriesByServer: {
              ...state.categoriesByServer,
              [event.server_id]: sortCategories(next),
            },
          };
        });
        break;
      }

      case "category_updated": {
        const incoming = event.category;
        set((state) => {
          const existing = state.categoriesByServer[event.server_id] ?? [];
          const hasIt = existing.some((c) => c.id === incoming.id);
          const next = hasIt
            ? existing.map((c) => (c.id === incoming.id ? incoming : c))
            : [...existing, incoming];
          return {
            categoriesByServer: {
              ...state.categoriesByServer,
              [event.server_id]: sortCategories(next),
            },
          };
        });
        break;
      }

      case "category_deleted": {
        set((state) => ({
          categoriesByServer: {
            ...state.categoriesByServer,
            [event.server_id]: (
              state.categoriesByServer[event.server_id] ?? []
            ).filter((c) => c.id !== event.category_id),
          },
          servers: state.servers.map((srv) =>
            srv.id === event.server_id
              ? {
                  ...srv,
                  channels: srv.channels.map((ch) =>
                    ch.category_id === event.category_id
                      ? { ...ch, category_id: null }
                      : ch,
                  ),
                }
              : srv,
          ),
        }));
        break;
      }

      case "channels_reordered": {
        const catPosMap = new Map(
          event.categories.map((c) => [c.id, c.position]),
        );
        const chMap = new Map(event.channels.map((c) => [c.id, c]));
        set((state) => ({
          categoriesByServer: {
            ...state.categoriesByServer,
            [event.server_id]: sortCategories(
              (state.categoriesByServer[event.server_id] ?? []).map((cat) => {
                const pos = catPosMap.get(cat.id);
                return pos !== undefined ? { ...cat, position: pos } : cat;
              }),
            ),
          },
          servers: state.servers.map((srv) =>
            srv.id === event.server_id
              ? {
                  ...srv,
                  channels: sortChannels(
                    srv.channels.map((ch) => {
                      const update = chMap.get(ch.id);
                      return update
                        ? {
                            ...ch,
                            position: update.position,
                            category_id: update.category_id,
                          }
                        : ch;
                    }),
                  ),
                }
              : srv,
          ),
        }));
        break;
      }

      case "channel_deleted": {
        useThreadStore.getState().purgeChannelThreads(event.channel_id);
        const voiceState = useVoiceStore.getState();
        if (voiceState.activeChannelId === event.channel_id) {
          void voiceState.disconnect();
        }

        let nextChannelToSelect: string | null = null;
        let deletedChannelPrivate = false;
        set((state) => {
          const targetServer = state.servers.find(
            (s) => s.id === event.server_id,
          );
          if (!targetServer) return state;

          const existingCh = targetServer.channels.find(
            (c) => c.id === event.channel_id,
          );
          const serverRoles = state.rolesByServer[event.server_id];
          const serverOverwrites = state.overwritesByServer[event.server_id];
          const everyoneRole = serverRoles?.find((r) => r.is_default);
          deletedChannelPrivate =
            serverOverwrites !== undefined && everyoneRole
              ? serverOverwrites.some(
                  (o) =>
                    o.channel_id === event.channel_id &&
                    o.role_id === everyoneRole.id &&
                    (o.deny_bits & PERM.VIEW_CHANNEL) !== 0,
                )
              : Boolean(existingCh?.is_private);

          const wasActive = state.activeChannelId === event.channel_id;
          const nextServers = state.servers.map((srv) =>
            srv.id === event.server_id
              ? {
                  ...srv,
                  channels: srv.channels.filter(
                    (c) => c.id !== event.channel_id,
                  ),
                }
              : srv,
          );
          const updatedTargetServer = nextServers.find(
            (s) => s.id === event.server_id,
          );
          const fallbackChannelId = wasActive
            ? pickDefaultTextChannel(updatedTargetServer)
            : state.activeChannelId;
          if (wasActive && fallbackChannelId) {
            nextChannelToSelect = fallbackChannelId;
          }

          lastChannelFetchAt.delete(event.channel_id);
          channelHistorySeq.delete(event.channel_id);
          loadNewerCooldownUntil.delete(event.channel_id);
          const { [event.channel_id]: _m, ...restMessages } =
            state.messagesByChannel;
          const { [event.channel_id]: _p, ...restPins } = state.pinsByChannel;
          const { [event.channel_id]: _h, ...restHasMore } =
            state.hasMoreByChannel;
          const { [event.channel_id]: _hn, ...restHasNewer } =
            state.hasNewerByChannel;
          const { [event.channel_id]: _ln, ...restLoadingNewer } =
            state.loadingNewerByChannel;
          const { [event.channel_id]: _dn, ...restDetachedNew } =
            state.detachedNewCountByChannel;
          const { [event.channel_id]: _t, ...restTyping } =
            state.typingByChannel;
          const { [event.channel_id]: _mc, ...restMentions } =
            state.mentionCountByChannel;
          const { [event.channel_id]: _vp, ...restVoice } =
            state.voicePresenceByChannel;

          const nextOverwrites = state.overwritesByServer[event.server_id]
            ? {
                ...state.overwritesByServer,
                [event.server_id]: state.overwritesByServer[
                  event.server_id
                ].filter((o) => o.channel_id !== event.channel_id),
              }
            : state.overwritesByServer;

          return {
            servers: nextServers,
            activeChannelId: fallbackChannelId,
            messagesByChannel: restMessages,
            pinsByChannel: restPins,
            hasMoreByChannel: restHasMore,
            hasNewerByChannel: restHasNewer,
            loadingNewerByChannel: restLoadingNewer,
            detachedNewCountByChannel: restDetachedNew,
            typingByChannel: restTyping,
            mentionCountByChannel: restMentions,
            voicePresenceByChannel: restVoice,
            overwritesByServer: nextOverwrites,
          };
        });

        if (deletedChannelPrivate) {
          useEventStore
            .getState()
            .purgeChannelEvents(event.server_id, event.channel_id);
        } else {
          useEventStore
            .getState()
            .detachDeletedChannel(event.server_id, event.channel_id);
        }

        const { currentToken } = get();
        if (currentToken && nextChannelToSelect) {
          void get().selectChannel(currentToken, nextChannelToSelect);
        }
        break;
      }

      case "server_updated": {
        const incoming = event.server;
        const { servers, currentToken } = get();
        const prevServer = servers.find((s) => s.id === event.server_id);
        const ownerChanged = Boolean(
          prevServer && prevServer.owner_id !== incoming.owner_id,
        );
        set((state) => ({
          servers: state.servers.map((srv) =>
            srv.id === event.server_id
              ? {
                  ...srv,
                  name: incoming.name,
                  icon_url: incoming.icon_url,
                  owner_id: incoming.owner_id,
                  updated_at: incoming.updated_at,
                }
              : srv,
          ),
          ...(ownerChanged && state.membersByServer[event.server_id]
            ? {
                membersByServer: {
                  ...state.membersByServer,
                  [event.server_id]: state.membersByServer[event.server_id].map(
                    (m) =>
                      m.user_id === incoming.owner_id
                        ? { ...m, role: "owner", timeout_until: null }
                        : m.user_id === prevServer?.owner_id ||
                            m.role === "owner"
                          ? { ...m, role: "member" }
                          : m,
                  ),
                },
              }
            : {}),
        }));
        if (ownerChanged && currentToken) {
          void get().syncServersAndPermissions(currentToken);
        }
        break;
      }

      case "server_deleted": {
        const { currentToken } = get();
        const wasActiveServer = get().activeServerId === event.server_id;
        const existingServer = get().servers.find(
          (s) => s.id === event.server_id,
        );
        if (!existingServer) break;

        set((state) => purgeServerFromChatState(state, event.server_id));

        const nextState = get();
        if (wasActiveServer) {
          if (currentToken && nextState.activeServerId) {
            void get().loadServerCategories(
              currentToken,
              nextState.activeServerId,
            );
            void get().loadServerMembers(
              currentToken,
              nextState.activeServerId,
            );
            void get().loadServerRoles(currentToken, nextState.activeServerId);
            if (nextState.activeChannelId) {
              void get().selectChannel(
                currentToken,
                nextState.activeChannelId,
              );
            }
          } else if (!nextState.activeServerId) {
            useSocialStore.getState().enterHome("friends");
          }
        }
        break;
      }

      case "channel_permissions_updated": {
        const { currentToken, overwritesByServer } = get();
        if (currentToken) {
          if (
            event.type === "channel_permissions_updated" &&
            overwritesByServer[event.server_id] !== undefined
          ) {
            void get().loadServerOverwrites(currentToken, event.server_id);
          }
          if (serversSyncTimer !== null) {
            window.clearTimeout(serversSyncTimer);
          }
          serversSyncTimer = window.setTimeout(() => {
            serversSyncTimer = null;
            const latestToken = get().currentToken;
            if (latestToken) {
              void get().syncServersAndPermissions(latestToken);
            }
          }, 150);
        }
        break;
      }

      case "roles_updated": {
        useRoleMenuStore.getState().invalidateServerRoleMenus(event.server_id);
        const { currentToken } = get();
        if (currentToken) {
          void get().loadServerRoles(currentToken, event.server_id);
          void get().loadServerMembers(currentToken, event.server_id);
          if (serversSyncTimer !== null) {
            window.clearTimeout(serversSyncTimer);
          }
          serversSyncTimer = window.setTimeout(() => {
            serversSyncTimer = null;
            const latestToken = get().currentToken;
            if (latestToken) {
              void get().syncServersAndPermissions(latestToken);
            }
          }, 150);
        }
        break;
      }

      case "member_nickname_updated": {
        set((state) => {
          const existing = state.membersByServer[event.server_id];
          if (!existing) return state;
          return {
            membersByServer: {
              ...state.membersByServer,
              [event.server_id]: existing.map((m) =>
                m.user_id === event.user_id
                  ? { ...m, nickname: event.nickname }
                  : m,
              ),
            },
          };
        });
        break;
      }

      case "member_roles_updated": {
        const { currentUser, currentToken } = get();
        set((state) => {
          const existing = state.membersByServer[event.server_id];
          const nextMembers = existing
            ? existing.map((m) =>
                m.user_id === event.user_id
                  ? {
                      ...m,
                      role_ids: event.role_ids,
                      role_color: event.role_color,
                    }
                  : m,
              )
            : existing;

          const server = state.servers.find((s) => s.id === event.server_id);
          const channelIds = server
            ? new Set(server.channels.map((c) => c.id))
            : null;
          const patchColor = (msg: Message): Message | null => {
            if (
              msg.author_id !== event.user_id ||
              msg.author.role_color === event.role_color
            ) {
              return null;
            }
            return {
              ...msg,
              author: {
                ...msg.author,
                role_color: event.role_color,
              },
            };
          };

          const msgPatch = channelIds
            ? patchMessagesInChannels(
                state.messagesByChannel,
                channelIds,
                patchColor,
              )
            : { next: state.messagesByChannel, changed: false };
          const pinPatch = channelIds
            ? patchMessagesInChannels(
                state.pinsByChannel,
                channelIds,
                patchColor,
              )
            : { next: state.pinsByChannel, changed: false };

          return {
            ...(nextMembers
              ? {
                  membersByServer: {
                    ...state.membersByServer,
                    [event.server_id]: nextMembers,
                  },
                }
              : {}),
            ...(msgPatch.changed ? { messagesByChannel: msgPatch.next } : {}),
            ...(pinPatch.changed ? { pinsByChannel: pinPatch.next } : {}),
          };
        });

        if (currentUser && event.user_id === currentUser.id && currentToken) {
          if (serversSyncTimer !== null) {
            window.clearTimeout(serversSyncTimer);
          }
          serversSyncTimer = window.setTimeout(() => {
            serversSyncTimer = null;
            const latestToken = get().currentToken;
            if (latestToken) {
              void get().syncServersAndPermissions(latestToken);
            }
          }, 150);
        }
        break;
      }

      case "member_joined": {
        set((state) => {
          const existing = state.membersByServer[event.server_id];
          if (!existing) return state;
          const exists = existing.some(
            (m) => m.user_id === event.member.user_id,
          );
          const updated = exists
            ? existing.map((m) =>
                m.user_id === event.member.user_id ? event.member : m,
              )
            : [...existing, event.member].sort((a, b) =>
                (a.display_name || a.username).localeCompare(
                  b.display_name || b.username,
                ),
              );
          return {
            membersByServer: {
              ...state.membersByServer,
              [event.server_id]: updated,
            },
          };
        });
        break;
      }

      case "user_profile_updated": {
        set((state) => {
          let membersChanged = false;
          const nextMembersByServer: Record<string, ServerMember[]> = {};
          for (const [sid, list] of Object.entries(state.membersByServer)) {
            let listChanged = false;
            const mapped = list.map((m) => {
              if (m.user_id !== event.user_id) return m;
              listChanged = true;
              return {
                ...m,
                ...(event.username !== undefined
                  ? { username: event.username }
                  : {}),
                display_name: event.display_name,
                avatar_url: event.avatar_url,
                ...(event.banner_url !== undefined
                  ? { banner_url: event.banner_url }
                  : {}),
                ...(event.banner_color !== undefined
                  ? { banner_color: event.banner_color }
                  : {}),
                ...(event.bio !== undefined ? { bio: event.bio } : {}),
                ...(event.pronouns !== undefined
                  ? { pronouns: event.pronouns }
                  : {}),
                status: event.status,
                ...(event.status === "offline" ? { activity: null } : {}),
                ...(event.custom_status_text !== undefined
                  ? { custom_status_text: event.custom_status_text }
                  : {}),
                ...(event.custom_status_emoji !== undefined
                  ? { custom_status_emoji: event.custom_status_emoji }
                  : {}),
                ...(event.custom_status_expires_at !== undefined
                  ? { custom_status_expires_at: event.custom_status_expires_at }
                  : {}),
                ...(event.profile_accent_color !== undefined
                  ? { profile_accent_color: event.profile_accent_color }
                  : {}),
              };
            });
            if (listChanged) {
              membersChanged = true;
              nextMembersByServer[sid] = mapped;
            } else {
              nextMembersByServer[sid] = list;
            }
          }

          let voiceChanged = false;
          const nextVoicePresence: Record<string, VoicePresenceState[]> = {};
          for (const [cid, list] of Object.entries(
            state.voicePresenceByChannel,
          )) {
            let listChanged = false;
            const mapped = list.map((v) => {
              if (v.user_id !== event.user_id) return v;
              listChanged = true;
              return {
                ...v,
                ...(event.username !== undefined
                  ? { username: event.username }
                  : {}),
                display_name: event.display_name,
                avatar_url: event.avatar_url,
              };
            });
            if (listChanged) {
              voiceChanged = true;
              nextVoicePresence[cid] = mapped;
            } else {
              nextVoicePresence[cid] = list;
            }
          }

          const patchProfile = (msg: Message): Message | null => {
            if (msg.author_id !== event.user_id) return null;
            const nextUsername = event.username ?? msg.author.username;
            if (
              msg.author.username === nextUsername &&
              msg.author.display_name === event.display_name &&
              msg.author.avatar_url === event.avatar_url
            ) {
              return null;
            }
            return {
              ...msg,
              author: {
                ...msg.author,
                username: nextUsername,
                display_name: event.display_name,
                avatar_url: event.avatar_url,
              },
            };
          };

          const msgPatch = patchMessagesInChannels(
            state.messagesByChannel,
            null,
            patchProfile,
          );
          const pinPatch = patchMessagesInChannels(
            state.pinsByChannel,
            null,
            patchProfile,
          );

          const nextCurrentUser =
            state.currentUser && state.currentUser.id === event.user_id
              ? {
                  ...state.currentUser,
                  username: event.username ?? state.currentUser.username,
                  display_name: event.display_name,
                  avatar_url: event.avatar_url,
                }
              : state.currentUser;

          return {
            ...(nextCurrentUser !== state.currentUser
              ? { currentUser: nextCurrentUser }
              : {}),
            ...(membersChanged ? { membersByServer: nextMembersByServer } : {}),
            ...(voiceChanged
              ? { voicePresenceByChannel: nextVoicePresence }
              : {}),
            ...(msgPatch.changed ? { messagesByChannel: msgPatch.next } : {}),
            ...(pinPatch.changed ? { pinsByChannel: pinPatch.next } : {}),
          };
        });
        break;
      }

      case "soundboard_updated": {
        const { currentToken, soundsByServer, activeServerId } = get();
        if (
          currentToken &&
          (Boolean(soundsByServer[event.server_id]) ||
            activeServerId === event.server_id)
        ) {
          void get().loadServerSounds(currentToken, event.server_id);
        }
        break;
      }

      case "server_emoji_created": {
        useEmojiStore
          .getState()
          .onEmojiCreated(event.server_id, event.emoji);
        break;
      }

      case "server_emoji_updated": {
        if ("emoji" in event && event.emoji) {
          useEmojiStore
            .getState()
            .onEmojiUpdated(event.server_id, event.emoji);
        } else {
          const { currentToken } = get();
          if (currentToken) {
            void useEmojiStore
              .getState()
              .fetchServerEmojis(event.server_id, currentToken);
            void useEmojiStore.getState().fetchMyEmojis(currentToken);
          }
        }
        break;
      }

      case "server_emoji_deleted": {
        useEmojiStore
          .getState()
          .onEmojiDeleted(event.server_id, event.emoji_id);
        break;
      }

      case "server_event_created": {
        useEventStore
          .getState()
          .onEventCreated(event.server_id, event.event);
        break;
      }

      case "server_event_updated": {
        useEventStore
          .getState()
          .onEventUpdated(event.server_id, event.event);
        break;
      }

      case "server_event_deleted": {
        useEventStore
          .getState()
          .removeEvent(event.server_id, event.event_id);
        break;
      }

      case "server_event_rsvp_updated": {
        useEventStore
          .getState()
          .onEventRsvpUpdated(event, get().currentUser?.id ?? null);
        break;
      }

      case "role_menu_created": {
        useRoleMenuStore
          .getState()
          .upsertMenu(event.server_id, event.menu);
        break;
      }

      case "role_menu_updated": {
        useRoleMenuStore
          .getState()
          .upsertMenu(event.server_id, event.menu);
        break;
      }

      case "role_menu_deleted": {
        useRoleMenuStore
          .getState()
          .removeMenu(event.server_id, event.menu_id);
        break;
      }

      case "sound_played": {
        const voiceState = useVoiceStore.getState();
        if (
          voiceState.connectionState !== "connected" ||
          voiceState.activeChannelId !== event.channel_id
        ) {
          break;
        }

        const currentUserId = get().currentUser?.id;
        const selfPlayedAt = recentSelfSoundPlays.get(event.sound_id);
        const isDuplicateSelfEcho =
          Boolean(currentUserId && event.triggered_by_user_id === currentUserId) &&
          selfPlayedAt !== undefined &&
          Date.now() - selfPlayedAt < 2500;
        if (isDuplicateSelfEcho) {
          recentSelfSoundPlays.delete(event.sound_id);
        }

        const settings = useSettingsStore.getState();
        if (
          !isDuplicateSelfEcho &&
          !voiceState.isDeafened &&
          !settings.soundboardMuted &&
          settings.soundboardVolume > 0
        ) {
          playSoundboardAudio(
            event.audio_url,
            settings.soundboardVolume,
            settings.audioOutputId,
            event.sound_id,
          );
        }

        if (soundToastTimer !== null) {
          window.clearTimeout(soundToastTimer);
        }
        const toastId = `${event.sound_id}-${Date.now()}`;
        set({
          activeSoundToast: {
            id: toastId,
            emoji: event.emoji,
            name: event.name,
            triggeredByName: event.triggered_by_name,
          },
        });
        soundToastTimer = window.setTimeout(() => {
          soundToastTimer = null;
          set((state) =>
            state.activeSoundToast?.id === toastId
              ? { activeSoundToast: null }
              : state,
          );
        }, 2000);
        break;
      }

      case "error": {
        const tempId = event.client_temp_id;
        const slowmodeMatch =
          /Kênh đang bật chế độ chậm\. Vui lòng đợi (\d+) giây/i.exec(
            event.message ?? "",
          );
        const slowmodeSecs = slowmodeMatch
          ? Number.parseInt(slowmodeMatch[1], 10)
          : 0;

        if (tempId) {
          const op = pendingOpRollbacks.get(tempId);
          if (op) {
            window.clearTimeout(op.timer);
            pendingOpRollbacks.delete(tempId);
            op.rollback();
            set({ wsError: event.message });
            break;
          }

          clearPendingMessageTimer(tempId);
          const pendingDetached = pendingPresentOptimistic.get(tempId);
          pendingPresentOptimistic.delete(tempId);
          set((state) => {
            const nextByChannel: Record<string, Message[]> = {};
            let changed = false;
            let matchedChannelId: string | null =
              pendingDetached?.channelId ?? null;
            for (const [cid, list] of Object.entries(state.messagesByChannel)) {
              const hasTarget = list.some(
                (m) => m.tempId === tempId || m.id === tempId,
              );
              if (hasTarget) {
                matchedChannelId = cid;
                nextByChannel[cid] = list.map((m) =>
                  m.tempId === tempId || m.id === tempId
                    ? {
                        ...m,
                        optimistic: false,
                        sendFailed: true,
                        sendError: event.message,
                      }
                    : m,
                );
                changed = true;
              } else {
                nextByChannel[cid] = list;
              }
            }
            if (!changed && pendingDetached) {
              const existingList =
                nextByChannel[pendingDetached.channelId] ??
                state.messagesByChannel[pendingDetached.channelId] ??
                [];
              nextByChannel[pendingDetached.channelId] = [
                ...existingList,
                {
                  ...pendingDetached.msg,
                  optimistic: false,
                  sendFailed: true,
                  sendError: event.message,
                },
              ];
              changed = true;
            }
            const targetSlowmodeCid = matchedChannelId ?? state.activeChannelId;
            return {
              wsError: event.message,
              ...(changed ? { messagesByChannel: nextByChannel } : {}),
              ...(slowmodeSecs > 0 && targetSlowmodeCid
                ? {
                    slowmodeUntilByChannel: {
                      ...state.slowmodeUntilByChannel,
                      [targetSlowmodeCid]: Date.now() + slowmodeSecs * 1000,
                    },
                  }
                : {}),
            };
          });
          break;
        }

        const noticeText = formatVietnameseError(
          event.message,
          event.message || "Không thể thực hiện thao tác.",
        );
        if (wsNoticeTimer !== null) {
          window.clearTimeout(wsNoticeTimer);
        }
        set((state) => ({
          wsError: noticeText,
          moderationNotice: noticeText,
          ...(slowmodeSecs > 0 && state.activeChannelId
            ? {
                slowmodeUntilByChannel: {
                  ...state.slowmodeUntilByChannel,
                  [state.activeChannelId]: Date.now() + slowmodeSecs * 1000,
                },
              }
            : {}),
        }));
        wsNoticeTimer = window.setTimeout(() => {
          wsNoticeTimer = null;
          set((state) =>
            state.moderationNotice === noticeText
              ? { moderationNotice: null }
              : state,
          );
        }, 4500);
        break;
      }

      case "user_presence_updated": {
        set((state) => {
          let membersChanged = false;
          const nextMembersByServer: Record<string, ServerMember[]> = {};
          for (const [sid, list] of Object.entries(state.membersByServer)) {
            let listChanged = false;
            const mapped = list.map((m) => {
              if (m.user_id !== event.user_id) return m;
              listChanged = true;
              return {
                ...m,
                status: event.status,
                ...(event.status === "offline" ? { activity: null } : {}),
              };
            });
            if (listChanged) membersChanged = true;
            nextMembersByServer[sid] = listChanged ? mapped : list;
          }
          const clearSelfActivity =
            event.status === "offline" &&
            state.currentUser?.id === event.user_id &&
            state.selfActivity !== null;
          if (!membersChanged && !clearSelfActivity) return state;
          return {
            ...(membersChanged ? { membersByServer: nextMembersByServer } : {}),
            ...(clearSelfActivity ? { selfActivity: null } : {}),
          };
        });
        break;
      }

      case "user_activity_updated": {
        set((state) => {
          let membersChanged = false;
          const nextMembersByServer: Record<string, ServerMember[]> = {};
          for (const [sid, list] of Object.entries(state.membersByServer)) {
            let listChanged = false;
            const mapped = list.map((m) => {
              if (m.user_id !== event.user_id) return m;
              listChanged = true;
              return { ...m, activity: event.activity };
            });
            if (listChanged) membersChanged = true;
            nextMembersByServer[sid] = listChanged ? mapped : list;
          }
          const isSelf = state.currentUser?.id === event.user_id;
          if (!membersChanged && !isSelf) return state;
          return {
            ...(membersChanged ? { membersByServer: nextMembersByServer } : {}),
            ...(isSelf ? { selfActivity: event.activity } : {}),
          };
        });
        break;
      }
    }

    useSocialStore
      .getState()
      .handleWsEvent(event, get().currentUser?.id ?? null, get().currentToken);
    useDmCallStore
      .getState()
      .handleWsEvent(event, get().currentUser?.id ?? null, get().currentToken);
    useNotificationStore
      .getState()
      .handleWsEvent(
        event,
        get().currentUser?.id ?? null,
        get().currentToken,
        useSocialStore.getState().isHomeActive ? null : get().activeChannelId,
      );
  },
}));

export function jumpToMessage(
  channelId: string,
  messageId: string,
  token?: string | null,
): Promise<boolean> {
  return useChatStore.getState().jumpToMessage(channelId, messageId, token);
}
