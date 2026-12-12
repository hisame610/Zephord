import { create } from "zustand";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { hasMentionForUser } from "../lib/mentions";
import {
  computeRolePreviewChannelPermissions,
  hasPermission,
  PERM,
  type RolePreviewState,
} from "../lib/permissions";
import {
  playNotificationBeep,
  playSoundboardAudio,
  preloadSoundboardBuffers,
} from "../lib/sound";
import { wsClient, type WsConnectionStatus } from "../lib/ws";
import type {
  Attachment,
  Channel,
  ChannelKind,
  ChannelPermissionOverwrite,
  Invite,
  Message,
  Role,
  ServerMember,
  ServerSound,
  ServerWithChannels,
  ServerWsEvent,
  VoicePresenceState,
} from "../types/api";
import { useSettingsStore } from "./settingsStore";
import { useVoiceStore } from "./voiceStore";

export interface TypingUser {
  userId: string;
  username: string;
  expiresAt: number;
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
  servers: ServerWithChannels[];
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
  moderationNotice: string | null;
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
  loadingMessagesChannelId: string | null;
  loadingServers: boolean;
  typingByChannel: Record<string, TypingUser[]>;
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
  openMemberMenu: (userId: string) => void;
  closeMemberMenu: () => void;
  clearModerationNotice: () => void;
  consumePendingVoiceModeration: () => void;

  loadServers: (token: string) => Promise<void>;
  syncServersAndPermissions: (token: string) => Promise<void>;
  pruneInactiveChannelCaches: () => void;
  loadServerMembers: (token: string, serverId: string) => Promise<void>;
  loadServerRoles: (token: string, serverId: string) => Promise<void>;
  loadServerOverwrites: (
    token: string,
    serverId: string,
  ) => Promise<ChannelPermissionOverwrite[]>;
  setOverwritesForChannel: (
    serverId: string,
    channelId: string,
    overwrite: ChannelPermissionOverwrite,
  ) => void;
  startRolePreview: (
    token: string,
    serverId: string,
    roleId: string,
  ) => Promise<void>;
  stopRolePreview: () => void;
  loadServerSounds: (token: string, serverId: string) => Promise<void>;
  setRolesForServer: (serverId: string, roles: Role[]) => void;
  selectServer: (token: string, serverId: string) => Promise<void>;
  selectChannel: (token: string, channelId: string) => Promise<void>;
  markActiveChannelRead: () => void;
  loadOlderMessages: (token: string, channelId: string) => Promise<void>;
  loadPins: (token: string, channelId: string) => Promise<void>;

  createServer: (token: string, name: string) => Promise<ServerWithChannels>;
  joinServerByInvite: (token: string, code: string) => Promise<ServerWithChannels>;
  createChannel: (
    token: string,
    serverId: string,
    payload: { name: string; kind: ChannelKind },
  ) => Promise<Channel>;
  getServerInvite: (token: string, serverId: string) => Promise<Invite>;
  createInvite: (
    token: string,
    serverId: string,
    payload?: { max_uses?: number; expires_in_hours?: number },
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
  ) => boolean;
  editMessage: (messageId: string, content: string) => boolean;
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
let serversSyncTimer: number | null = null;
let soundToastTimer: number | null = null;
const recentSelfSoundPlays = new Map<string, number>();
let lastLocalSoundPlayAt = 0;
let channelCacheLru: string[] = [];
const lastChannelFetchAt = new Map<string, number>();
const inflightChannelFetches = new Set<string>();

function touchChannelLru(channelId: string): void {
  channelCacheLru = channelCacheLru.filter((id) => id !== channelId);
  channelCacheLru.push(channelId);
  if (channelCacheLru.length > MAX_CACHED_CHANNELS * 2) {
    channelCacheLru = channelCacheLru.slice(-MAX_CACHED_CHANNELS);
  }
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
    if (msg.optimistic) {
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
  },
  keepChannelId: string | null,
): {
  messagesByChannel: Record<string, Message[]>;
  pinsByChannel: Record<string, Message[]>;
  hasMoreByChannel: Record<string, boolean>;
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
      nextMessages[cid] =
        cid === keepChannelId ? list : trimMessageList(list);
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

  return {
    messagesByChannel: nextMessages,
    pinsByChannel: nextPins,
    hasMoreByChannel: nextHasMore,
  };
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
  return textChannel?.id ?? null;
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

export const useChatStore = create<ChatState>((set, get) => ({
  currentToken: null,
  currentUser: null,
  servers: [],
  membersByServer: {},
  rolesByServer: {},
  overwritesByServer: {},
  rolePreview: null,
  soundsByServer: {},
  activeSoundToast: null,
  inspectedMemberUserId: null,
  moderationNotice: null,
  pendingVoiceModeration: null,
  activeServerId: null,
  activeChannelId: null,
  messagesByChannel: {},
  pinsByChannel: {},
  loadingPinsChannelId: null,
  hasMoreByChannel: {},
  loadingMessagesChannelId: null,
  loadingServers: false,
  typingByChannel: {},
  mentionCountByChannel: {},
  voicePresenceByChannel: {},
  wsStatus: "disconnected",
  wsError: null,
  lastTypingSentAt: 0,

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
    if (serversSyncTimer !== null) {
      window.clearTimeout(serversSyncTimer);
      serversSyncTimer = null;
    }
    if (soundToastTimer !== null) {
      window.clearTimeout(soundToastTimer);
      soundToastTimer = null;
    }
    recentSelfSoundPlays.clear();
    lastLocalSoundPlayAt = 0;
    channelCacheLru = [];
    lastChannelFetchAt.clear();
    inflightChannelFetches.clear();
    set({
      currentToken: null,
      currentUser: null,
      servers: [],
      membersByServer: {},
      rolesByServer: {},
      overwritesByServer: {},
      rolePreview: null,
      soundsByServer: {},
      activeSoundToast: null,
      inspectedMemberUserId: null,
      moderationNotice: null,
      pendingVoiceModeration: null,
      activeServerId: null,
      activeChannelId: null,
      messagesByChannel: {},
      pinsByChannel: {},
      loadingPinsChannelId: null,
      hasMoreByChannel: {},
      loadingMessagesChannelId: null,
      loadingServers: false,
      typingByChannel: {},
      mentionCountByChannel: {},
      voicePresenceByChannel: {},
      wsStatus: "disconnected",
      wsError: null,
      lastTypingSentAt: 0,
    });
  },

  clearWsError: () => set({ wsError: null }),
  openMemberMenu: (userId) => set({ inspectedMemberUserId: userId }),
  closeMemberMenu: () => set({ inspectedMemberUserId: null }),
  clearModerationNotice: () => set({ moderationNotice: null }),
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

  loadServers: async (token) => {
    set({ loadingServers: true });
    try {
      const servers = await api.listServers(token);
      const currentServerId = get().activeServerId;
      const validServer =
        servers.find((s) => s.id === currentServerId) ?? servers[0] ?? null;

      const currentChannelId = get().activeChannelId;
      const channelBelongsToValidServer = validServer?.channels.some(
        (c) => c.id === currentChannelId,
      );
      const nextChannelId = channelBelongsToValidServer
        ? currentChannelId
        : pickDefaultTextChannel(validServer ?? undefined);

      set({
        servers,
        activeServerId: validServer?.id ?? null,
        activeChannelId: nextChannelId,
        loadingServers: false,
      });

      if (validServer) {
        void get().loadServerMembers(token, validServer.id);
        void get().loadServerRoles(token, validServer.id);
      }

      if (nextChannelId) {
        await get().selectChannel(token, nextChannelId);
      }

      if (validServer) {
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
      const prev = get();
      const currentServerId = prev.activeServerId;
      const validServer =
        servers.find((s) => s.id === currentServerId) ?? servers[0] ?? null;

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
        : pickDefaultTextChannel(validServer ?? undefined);

      set((state) => {
        let nextMessagesByChannel = state.messagesByChannel;
        let nextPinsByChannel = state.pinsByChannel;
        if (wasActiveChannelRevoked && prevChannelId) {
          const { [prevChannelId]: _m, ...restMessages } =
            state.messagesByChannel;
          const { [prevChannelId]: _p, ...restPins } = state.pinsByChannel;
          nextMessagesByChannel = restMessages;
          nextPinsByChannel = restPins;
        }
        return {
          servers,
          activeServerId: validServer?.id ?? null,
          activeChannelId: nextChannelId,
          messagesByChannel: nextMessagesByChannel,
          pinsByChannel: nextPinsByChannel,
          ...(wasActiveChannelRevoked
            ? { wsError: "Bạn không còn quyền xem kênh trước đó." }
            : {}),
        };
      });

      if (wasActiveChannelRevoked && nextChannelId) {
        await get().selectChannel(token, nextChannelId);
      } else if (!prevChannelId && nextChannelId) {
        await get().selectChannel(token, nextChannelId);
      }
    } catch (err) {
      console.warn("Failed to sync servers and permissions:", err);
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

  selectServer: async (token, serverId) => {
    const server = get().servers.find((s) => s.id === serverId);
    if (!server) return;
    const defaultChannelId = pickDefaultTextChannel(server);
    const prevPreview = get().rolePreview;
    set({
      activeServerId: serverId,
      activeChannelId: defaultChannelId,
      rolePreview:
        prevPreview && prevPreview.serverId === serverId ? prevPreview : null,
    });
    void get().loadServerMembers(token, serverId);
    void get().loadServerRoles(token, serverId);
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
    touchChannelLru(channelId);
    set((state) => ({
      activeChannelId: channelId,
      servers: clearChannelUnreadInServers(state.servers, channelId),
      mentionCountByChannel: {
        ...state.mentionCountByChannel,
        [channelId]: 0,
      },
    }));

    void api.markChannelRead(token, channelId).catch((err) => {
      console.warn("Failed to mark channel as read:", err);
    });

    const cached = get().messagesByChannel[channelId];
    if (cached !== undefined) {
      const lastFetched = lastChannelFetchAt.get(channelId) ?? 0;
      if (
        inflightChannelFetches.has(channelId) ||
        Date.now() - lastFetched < CHANNEL_REVALIDATE_COOLDOWN_MS
      ) {
        return;
      }

      inflightChannelFetches.add(channelId);
      try {
        const fresh = await api.getMessages(token, channelId, { limit: 50 });
        lastChannelFetchAt.set(channelId, Date.now());
        set((state) => {
          const prevList = state.messagesByChannel[channelId] ?? [];
          const mergedList = mergeLatestMessages(prevList, fresh);
          const lru = enforceChannelCacheLru(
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
            },
            state.activeChannelId,
          );
          return lru;
        });
      } catch (err) {
        console.warn("Background channel refresh failed:", err);
      } finally {
        inflightChannelFetches.delete(channelId);
      }
      return;
    }

    inflightChannelFetches.add(channelId);
    set({ loadingMessagesChannelId: channelId });
    try {
      const messages = await api.getMessages(token, channelId, { limit: 50 });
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
          },
          state.activeChannelId,
        );
        return {
          ...lru,
          loadingMessagesChannelId:
            state.loadingMessagesChannelId === channelId
              ? null
              : state.loadingMessagesChannelId,
        };
      });
    } catch (err) {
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
    set({ loadingMessagesChannelId: channelId });
    try {
      const older = await api.getMessages(token, channelId, {
        limit: 50,
        before: oldest.created_at,
      });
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
          loadingMessagesChannelId: null,
        };
      });
    } catch (err) {
      set({
        loadingMessagesChannelId: null,
        wsError: formatVietnameseError(err, "Không thể tải thêm tin nhắn."),
      });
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
    void get().loadServerMembers(token, server.id);
    void get().loadServerRoles(token, server.id);
    if (nextChannelId) {
      await get().selectChannel(token, nextChannelId);
    }
    return server;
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
    void get().loadServerMembers(token, server.id);
    void get().loadServerRoles(token, server.id);
    if (nextChannelId) {
      await get().selectChannel(token, nextChannelId);
    }
    return server;
  },

  createChannel: async (token, serverId, payload) => {
    const channel = await api.createChannel(token, serverId, payload);
    set((state) => ({
      servers: state.servers.map((server) =>
        server.id === serverId
          ? {
              ...server,
              channels: [...server.channels, channel].sort(
                (a, b) => a.position - b.position,
              ),
            }
          : server,
      ),
    }));
    if (channel.kind === "text") {
      await get().selectChannel(token, channel.id);
    }
    return channel;
  },

  getServerInvite: (token, serverId) => {
    return api.getServerInvite(token, serverId);
  },

  createInvite: (token, serverId, payload) => {
    return api.createInvite(token, serverId, payload);
  },

  togglePinMessage: async (token, channelId, message) => {
    try {
      if (message.is_pinned) {
        await api.unpinMessage(token, channelId, message.id);
      } else {
        await api.pinMessage(token, channelId, message.id);
      }
    } catch (err) {
      set({
        wsError: formatVietnameseError(
          err,
          "Không thể cập nhật trạng thái ghim tin nhắn.",
        ),
      });
    }
  },

  toggleChannelMute: async (token, channelId, muted) => {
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
    } catch (err) {
      set({
        wsError: formatVietnameseError(err, "Không thể cập nhật thông báo kênh."),
      });
    }
  },

  sendMessage: (
    channelId,
    content,
    replyToMessage = null,
    attachments = [],
  ) => {
    const attachmentIds = attachments.map((a) => a.id);
    const sent = wsClient.send({
      type: "send_message",
      channel_id: channelId,
      content,
      ...(replyToMessage ? { reply_to_id: replyToMessage.id } : {}),
      ...(attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
    });

    if (sent) {
      const { currentUser, activeServerId, membersByServer } = get();
      if (currentUser) {
        const myMember = activeServerId
          ? (membersByServer[activeServerId] ?? []).find(
              (m) => m.user_id === currentUser.id,
            )
          : undefined;
        const optimisticMsg: Message = {
          id: `optimistic-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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
          is_pinned: false,
          pinned_at: null,
          pinned_by: null,
          reactions: [],
          attachments,
          optimistic: true,
        };

        set((state) => ({
          messagesByChannel: {
            ...state.messagesByChannel,
            [channelId]: [
              ...(state.messagesByChannel[channelId] ?? []),
              optimisticMsg,
            ],
          },
        }));
      }
    }

    return sent;
  },

  editMessage: (messageId, content) => {
    return wsClient.send({
      type: "edit_message",
      message_id: messageId,
      content,
    });
  },

  deleteMessage: (messageId) => {
    return wsClient.send({
      type: "delete_message",
      message_id: messageId,
    });
  },

  toggleReaction: (channelId, messageId, emoji) => {
    return wsClient.send({
      type: "toggle_reaction",
      channel_id: channelId,
      message_id: messageId,
      emoji,
    });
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

        const alreadyExists = (messagesByChannel[msg.channel_id] ?? []).some(
          (m) => m.id === msg.id,
        );
        if (alreadyExists) break;

        const isFromOther = currentUser ? msg.author_id !== currentUser.id : true;
        const isViewingChannel =
          activeChannelId === msg.channel_id &&
          typeof document !== "undefined" &&
          document.visibilityState === "visible";

        let channelMuted = false;
        for (const server of servers) {
          const found = server.channels.find((c) => c.id === msg.channel_id);
          if (found) {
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

          let nextServers = state.servers;
          let nextMentionCount = state.mentionCountByChannel;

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

          let nextMessagesList: Message[];
          const optimisticIdx =
            currentUser && msg.author_id === currentUser.id
              ? existing.findIndex(
                  (m) => m.optimistic && m.content === msg.content,
                )
              : -1;

          if (optimisticIdx >= 0) {
            nextMessagesList = existing.map((m, idx) =>
              idx === optimisticIdx ? msg : m,
            );
          } else {
            nextMessagesList = [...existing, msg];
          }

          return {
            servers: nextServers,
            mentionCountByChannel: nextMentionCount,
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
          if (isViewingChannel && currentToken) {
            void api.markChannelRead(currentToken, msg.channel_id).catch(() => {});
          } else if (!channelMuted) {
            playNotificationBeep(isMention);
          }
        }
        break;
      }

      case "message_updated": {
        const msg = event.message;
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
              const filtered = existingPins.filter(
                (m) => m.id !== event.message_id,
              );
              nextPins = {
                pinsByChannel: {
                  ...state.pinsByChannel,
                  [event.channel_id]: [event.message, ...filtered],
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

      case "reaction_update": {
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
          void get().loadServers(currentToken);
          void get().loadServerRoles(currentToken, event.server_id);
        }
        break;
      }

      case "member_removed": {
        const { currentUser, currentToken } = get();
        const isSelf = currentUser && event.user_id === currentUser.id;
        if (isSelf) {
          const removedServer = get().servers.find((s) => s.id === event.server_id);
          const actionLabel =
            event.action === "ban" ? "cấm (Ban)" : "mời ra (Kick)";
          const reasonSuffix = event.reason ? ` — Lý do: ${event.reason}` : "";

          set((state) => {
            const remainingServers = state.servers.filter(
              (s) => s.id !== event.server_id,
            );
            const { [event.server_id]: _m, ...restMembers } = state.membersByServer;
            const { [event.server_id]: _r, ...restRoles } = state.rolesByServer;
            const wasActiveServer = state.activeServerId === event.server_id;
            const fallbackServer = wasActiveServer
              ? remainingServers[0] ?? null
              : null;
            const fallbackChannelId = wasActiveServer
              ? pickDefaultTextChannel(fallbackServer ?? undefined)
              : state.activeChannelId;

            return {
              servers: remainingServers,
              membersByServer: restMembers,
              rolesByServer: restRoles,
              inspectedMemberUserId: null,
              ...(wasActiveServer
                ? {
                    activeServerId: fallbackServer?.id ?? null,
                    activeChannelId: fallbackChannelId,
                  }
                : {}),
              moderationNotice: `Bạn đã bị ${actionLabel} khỏi server "${removedServer?.name ?? "Server"}"${reasonSuffix}`,
            };
          });

          const nextState = get();
          if (currentToken && nextState.activeServerId && nextState.activeChannelId) {
            void get().loadServerMembers(currentToken, nextState.activeServerId);
            void get().loadServerRoles(currentToken, nextState.activeServerId);
            void get().selectChannel(currentToken, nextState.activeChannelId);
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

      case "channel_created":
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
                display_name: event.display_name,
                avatar_url: event.avatar_url,
                status: event.status,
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
            if (
              msg.author.display_name === event.display_name &&
              msg.author.avatar_url === event.avatar_url
            ) {
              return null;
            }
            return {
              ...msg,
              author: {
                ...msg.author,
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

      case "error":
        set((state) => {
          const nextByChannel: Record<string, Message[]> = {};
          let changed = false;
          for (const [cid, list] of Object.entries(state.messagesByChannel)) {
            if (list.some((m) => m.optimistic)) {
              nextByChannel[cid] = list.filter((m) => !m.optimistic);
              changed = true;
            } else {
              nextByChannel[cid] = list;
            }
          }
          return {
            wsError: event.message,
            ...(changed ? { messagesByChannel: nextByChannel } : {}),
          };
        });
        break;
    }
  },
}));
