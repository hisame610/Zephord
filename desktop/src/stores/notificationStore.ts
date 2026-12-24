import { create } from "zustand";
import { api } from "../lib/api";
import { sendNativeNotification } from "../lib/nativeNotify";
import { playNotificationPing } from "../lib/uiSounds";
import type {
  InboxNotification,
  ServerWithChannels,
  ServerWsEvent,
} from "../types/api";
import { useAuthStore } from "./authStore";

const LEGACY_MUTED_CHANNELS_STORAGE_KEY = "zephord_muted_channels";
const LEGACY_MUTED_SERVERS_STORAGE_KEY = "zephord_muted_servers";
const MUTED_SERVERS_STORAGE_PREFIX = "zephord_muted_servers:";

function loadIdList(key: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

function saveIdList(key: string, ids: string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors
  }
}

function removeStorageKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function getMutedServersKey(userId: string): string {
  return `${MUTED_SERVERS_STORAGE_PREFIX}${userId}`;
}

function loadUserMutedServers(userId: string | null): string[] {
  if (!userId || typeof window === "undefined") return [];
  const scopedKey = getMutedServersKey(userId);
  try {
    const raw = window.localStorage.getItem(scopedKey);
    if (raw !== null) {
      return loadIdList(scopedKey);
    }
    const legacy = loadIdList(LEGACY_MUTED_SERVERS_STORAGE_KEY);
    if (legacy.length > 0) {
      saveIdList(scopedKey, legacy);
    }
    removeStorageKey(LEGACY_MUTED_SERVERS_STORAGE_KEY);
    removeStorageKey(LEGACY_MUTED_CHANNELS_STORAGE_KEY);
    return legacy;
  } catch {
    return [];
  }
}

const markReadTimers = new Map<string, number>();

function scheduleDebouncedMarkChannelRead(
  channelId: string,
  token: string,
  markFn: (channelId: string, token?: string | null) => Promise<void>,
): void {
  const existing = markReadTimers.get(channelId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }
  const timer = window.setTimeout(() => {
    markReadTimers.delete(channelId);
    void markFn(channelId, token);
  }, 600);
  markReadTimers.set(channelId, timer);
}

export interface PendingJumpMessage {
  channelId: string;
  messageId: string;
}

interface NotificationState {
  activeUserId: string | null;
  unreadByChannel: Record<string, boolean>;
  mentionsByChannel: Record<string, number>;
  channelToServer: Record<string, string>;
  inboxItems: InboxNotification[];
  mutedChannelIds: string[];
  mutedServerIds: string[];
  isLoadingInbox: boolean;
  pendingJumpMessage: PendingJumpMessage | null;

  setActiveUser: (userId: string | null) => void;
  clearUserStorage: (userId: string) => void;
  syncChannelToServer: (servers: ServerWithChannels[]) => void;
  fetchReadStates: (token?: string | null) => Promise<void>;
  fetchInbox: (token?: string | null) => Promise<void>;
  markChannelRead: (
    channelId: string,
    token?: string | null,
  ) => Promise<void>;
  markServerRead: (serverId: string, token?: string | null) => Promise<void>;
  markInboxItemRead: (id: string, token?: string | null) => Promise<void>;
  markAllInboxRead: (token?: string | null) => Promise<void>;
  setChannelMuted: (channelId: string, muted: boolean) => void;
  toggleMuteChannel: (channelId: string) => void;
  toggleMuteServer: (serverId: string) => void;
  setPendingJumpMessage: (target: PendingJumpMessage | null) => void;
  reset: () => void;
  handleWsEvent: (
    event: ServerWsEvent,
    currentUserId: string | null,
    token: string | null,
    activeChannelId: string | null,
  ) => void;
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  activeUserId: null,
  unreadByChannel: {},
  mentionsByChannel: {},
  channelToServer: {},
  inboxItems: [],
  mutedChannelIds: [],
  mutedServerIds: [],
  isLoadingInbox: false,
  pendingJumpMessage: null,

  setActiveUser: (userId) => {
    removeStorageKey(LEGACY_MUTED_CHANNELS_STORAGE_KEY);
    if (!userId) {
      set({
        activeUserId: null,
        mutedChannelIds: [],
        mutedServerIds: [],
      });
      return;
    }
    set((state) => ({
      activeUserId: userId,
      mutedChannelIds: state.activeUserId === userId ? state.mutedChannelIds : [],
      mutedServerIds: loadUserMutedServers(userId),
    }));
  },

  clearUserStorage: (userId) => {
    if (!userId) return;
    removeStorageKey(getMutedServersKey(userId));
    removeStorageKey(LEGACY_MUTED_CHANNELS_STORAGE_KEY);
    removeStorageKey(LEGACY_MUTED_SERVERS_STORAGE_KEY);
  },

  syncChannelToServer: (servers) => {
    const nextMap: Record<string, string> = {};
    const nextMutedChannels: string[] = [];
    for (const server of servers) {
      for (const ch of server.channels) {
        nextMap[ch.id] = server.id;
        if (ch.muted) {
          nextMutedChannels.push(ch.id);
        }
      }
    }
    set({
      channelToServer: nextMap,
      mutedChannelIds: nextMutedChannels,
    });
  },

  fetchReadStates: async (token) => {
    const resolvedToken = token ?? useAuthStore.getState().token;
    if (!resolvedToken) return;
    try {
      const items = await api.getReadStates(resolvedToken);
      const nextUnread: Record<string, boolean> = {};
      const nextMentions: Record<string, number> = {};
      const nextMap: Record<string, string> = { ...get().channelToServer };

      for (const item of items) {
        nextUnread[item.channel_id] = item.has_unread;
        nextMentions[item.channel_id] = item.mention_count;
        nextMap[item.channel_id] = item.server_id;
      }

      set({
        unreadByChannel: nextUnread,
        mentionsByChannel: nextMentions,
        channelToServer: nextMap,
      });
    } catch (err) {
      console.warn("Không thể tải trạng thái chưa đọc:", err);
    }
  },

  fetchInbox: async (token) => {
    const resolvedToken = token ?? useAuthStore.getState().token;
    if (!resolvedToken) return;
    set({ isLoadingInbox: true });
    try {
      const items = await api.getInbox(resolvedToken, false);
      set({ inboxItems: items, isLoadingInbox: false });
    } catch (err) {
      console.warn("Không thể tải hộp thư thông báo:", err);
      set({ isLoadingInbox: false });
    }
  },

  markChannelRead: async (channelId, token) => {
    const resolvedToken = token ?? useAuthStore.getState().token;
    set((state) => ({
      unreadByChannel: {
        ...state.unreadByChannel,
        [channelId]: false,
      },
      mentionsByChannel: {
        ...state.mentionsByChannel,
        [channelId]: 0,
      },
      inboxItems: state.inboxItems.map((item) =>
        item.channel_id === channelId && !item.is_read
          ? { ...item, is_read: true }
          : item,
      ),
    }));

    if (!resolvedToken) return;
    try {
      await api.markChannelRead(resolvedToken, channelId);
    } catch (err) {
      console.warn("Không thể đánh dấu đã đọc kênh:", err);
    }
  },

  markServerRead: async (serverId, token) => {
    const resolvedToken = token ?? useAuthStore.getState().token;
    set((state) => {
      const nextUnread = { ...state.unreadByChannel };
      const nextMentions = { ...state.mentionsByChannel };
      for (const [channelId, sid] of Object.entries(state.channelToServer)) {
        if (sid === serverId) {
          nextUnread[channelId] = false;
          nextMentions[channelId] = 0;
        }
      }
      return {
        unreadByChannel: nextUnread,
        mentionsByChannel: nextMentions,
        inboxItems: state.inboxItems.map((item) =>
          item.server_id === serverId && !item.is_read
            ? { ...item, is_read: true }
            : item,
        ),
      };
    });

    if (!resolvedToken) return;
    try {
      await api.markServerRead(resolvedToken, serverId);
    } catch (err) {
      console.warn("Không thể đánh dấu đã đọc máy chủ:", err);
    }
  },

  markInboxItemRead: async (id, token) => {
    const resolvedToken = token ?? useAuthStore.getState().token;
    const target = get().inboxItems.find((item) => item.id === id);

    set((state) => {
      const nextMentions = { ...state.mentionsByChannel };
      if (target && !target.is_read) {
        const cur = nextMentions[target.channel_id] ?? 0;
        if (cur > 0) {
          nextMentions[target.channel_id] = cur - 1;
        }
      }
      return {
        mentionsByChannel: nextMentions,
        inboxItems: state.inboxItems.map((item) =>
          item.id === id ? { ...item, is_read: true } : item,
        ),
      };
    });

    if (!resolvedToken) return;
    try {
      await api.markInboxItemRead(resolvedToken, id);
    } catch (err) {
      console.warn("Không thể đánh dấu đã đọc thông báo:", err);
    }
  },

  markAllInboxRead: async (token) => {
    const resolvedToken = token ?? useAuthStore.getState().token;
    set((state) => {
      const clearedMentions: Record<string, number> = {};
      for (const cid of Object.keys(state.mentionsByChannel)) {
        clearedMentions[cid] = 0;
      }
      return {
        mentionsByChannel: clearedMentions,
        inboxItems: state.inboxItems.map((item) =>
          item.is_read ? item : { ...item, is_read: true },
        ),
      };
    });

    if (!resolvedToken) return;
    try {
      await api.markAllInboxRead(resolvedToken);
    } catch (err) {
      console.warn("Không thể đánh dấu đọc tất cả hộp thư:", err);
    }
  },

  setChannelMuted: (channelId, muted) => {
    set((state) => {
      const exists = state.mutedChannelIds.includes(channelId);
      if (muted && exists) return state;
      if (!muted && !exists) return state;
      const next = muted
        ? [...state.mutedChannelIds, channelId]
        : state.mutedChannelIds.filter((id) => id !== channelId);
      return { mutedChannelIds: next };
    });
  },

  toggleMuteChannel: (channelId) => {
    const prevMuted = get().mutedChannelIds.includes(channelId);
    const nextMuted = !prevMuted;
    get().setChannelMuted(channelId, nextMuted);
    const token = useAuthStore.getState().token;
    if (token) {
      void api
        .updateChannelNotification(token, channelId, nextMuted)
        .then((updated) => {
          get().setChannelMuted(channelId, updated.muted);
        })
        .catch(() => {
          get().setChannelMuted(channelId, prevMuted);
        });
    }
  },

  toggleMuteServer: (serverId) => {
    set((state) => {
      const exists = state.mutedServerIds.includes(serverId);
      const next = exists
        ? state.mutedServerIds.filter((id) => id !== serverId)
        : [...state.mutedServerIds, serverId];
      const uid = state.activeUserId ?? useAuthStore.getState().user?.id ?? null;
      if (uid) {
        saveIdList(getMutedServersKey(uid), next);
      }
      return { mutedServerIds: next };
    });
  },

  setPendingJumpMessage: (target) => {
    set({ pendingJumpMessage: target });
  },

  reset: () => {
    for (const timer of markReadTimers.values()) {
      window.clearTimeout(timer);
    }
    markReadTimers.clear();
    removeStorageKey(LEGACY_MUTED_CHANNELS_STORAGE_KEY);
    removeStorageKey(LEGACY_MUTED_SERVERS_STORAGE_KEY);
    set({
      activeUserId: null,
      unreadByChannel: {},
      mentionsByChannel: {},
      channelToServer: {},
      inboxItems: [],
      mutedChannelIds: [],
      mutedServerIds: [],
      isLoadingInbox: false,
      pendingJumpMessage: null,
    });
  },

  handleWsEvent: (event, currentUserId, token, activeChannelId) => {
    switch (event.type) {
      case "message_created": {
        const msg = event.message;
        const isFromOther = currentUserId
          ? msg.author_id !== currentUserId
          : true;
        if (!isFromOther) return;

        const state = get();
        const serverId = event.server_id ?? state.channelToServer[msg.channel_id];
        const isMuted =
          state.mutedChannelIds.includes(msg.channel_id) ||
          (serverId ? state.mutedServerIds.includes(serverId) : false);

        const isViewingVisible =
          activeChannelId === msg.channel_id &&
          typeof document !== "undefined" &&
          document.visibilityState === "visible";

        if (isViewingVisible) {
          if (token) {
            scheduleDebouncedMarkChannelRead(
              msg.channel_id,
              token,
              get().markChannelRead,
            );
          }
          return;
        }

        if (!isMuted) {
          set((prev) => ({
            unreadByChannel: {
              ...prev.unreadByChannel,
              [msg.channel_id]: true,
            },
          }));
        }
        break;
      }

      case "notification_created": {
        const state = get();
        const isMuted =
          state.mutedChannelIds.includes(event.channel_id) ||
          state.mutedServerIds.includes(event.server_id);
        const isViewingVisible =
          activeChannelId === event.channel_id &&
          typeof document !== "undefined" &&
          document.visibilityState === "visible";

        const newItem: InboxNotification = {
          id: event.id,
          server_id: event.server_id,
          server_name: event.server_name,
          channel_id: event.channel_id,
          channel_name: event.channel_name,
          message_id: event.message_id,
          kind: event.kind,
          content_preview: event.content_preview,
          is_read: isViewingVisible,
          created_at: event.created_at,
          actor: event.actor,
        };

        set((prev) => {
          const filtered = prev.inboxItems.filter((i) => i.id !== event.id);
          const nextInbox = [newItem, ...filtered].slice(0, 50);
          if (isViewingVisible || isMuted) {
            return { inboxItems: nextInbox };
          }
          return {
            inboxItems: nextInbox,
            mentionsByChannel: {
              ...prev.mentionsByChannel,
              [event.channel_id]:
                (prev.mentionsByChannel[event.channel_id] ?? 0) + 1,
            },
          };
        });

        if (isViewingVisible && token) {
          scheduleDebouncedMarkChannelRead(
            event.channel_id,
            token,
            get().markChannelRead,
          );
        }

        if (!isMuted && (!isViewingVisible || document.hidden || !document.hasFocus())) {
          playNotificationPing();
          const actorName =
            event.actor.display_name || event.actor.username || "Ai đó";
          void sendNativeNotification({
            title: `${actorName} trong #${event.channel_name}`,
            body: event.content_preview || "Đã nhắc đến bạn trong một tin nhắn",
            channelId: event.channel_id,
            serverId: event.server_id,
          });
        }
        break;
      }

      case "channel_created": {
        set((prev) => ({
          channelToServer: {
            ...prev.channelToServer,
            [event.channel.id]: event.server_id,
          },
          mutedChannelIds: event.channel.muted
            ? prev.mutedChannelIds.includes(event.channel.id)
              ? prev.mutedChannelIds
              : [...prev.mutedChannelIds, event.channel.id]
            : prev.mutedChannelIds,
        }));
        break;
      }

      case "channel_deleted": {
        set((prev) => {
          const { [event.channel_id]: _u, ...restUnread } = prev.unreadByChannel;
          const { [event.channel_id]: _m, ...restMentions } =
            prev.mentionsByChannel;
          const { [event.channel_id]: _c, ...restMap } = prev.channelToServer;
          return {
            unreadByChannel: restUnread,
            mentionsByChannel: restMentions,
            channelToServer: restMap,
            mutedChannelIds: prev.mutedChannelIds.filter(
              (id) => id !== event.channel_id,
            ),
            inboxItems: prev.inboxItems.filter(
              (item) => item.channel_id !== event.channel_id,
            ),
          };
        });
        break;
      }

      case "server_deleted": {
        set((prev) => {
          const nextUnread: Record<string, boolean> = {};
          const nextMentions: Record<string, number> = {};
          const nextMap: Record<string, string> = {};
          for (const [cid, sid] of Object.entries(prev.channelToServer)) {
            if (sid !== event.server_id) {
              nextMap[cid] = sid;
              if (cid in prev.unreadByChannel) {
                nextUnread[cid] = prev.unreadByChannel[cid];
              }
              if (cid in prev.mentionsByChannel) {
                nextMentions[cid] = prev.mentionsByChannel[cid];
              }
            }
          }
          return {
            unreadByChannel: nextUnread,
            mentionsByChannel: nextMentions,
            channelToServer: nextMap,
            inboxItems: prev.inboxItems.filter(
              (item) => item.server_id !== event.server_id,
            ),
          };
        });
        break;
      }
    }
  },
}));
