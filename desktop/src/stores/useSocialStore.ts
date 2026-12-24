import { create } from "zustand";
import { api } from "../lib/api";
import { sendNativeNotification } from "../lib/nativeNotify";
import { playNotificationPing } from "../lib/uiSounds";
import type {
  ActiveDmCall,
  BlockedUserItem,
  DmChannel,
  DmMessage,
  DmPeerLike,
  FriendshipItem,
  PublicUserProfile,
  ServerWsEvent,
  UserStatus,
} from "../types/api";
import { useDmCallStore } from "./useDmCallStore";

export type HomeMode = "friends" | "dm";
export type FriendsTab = "online" | "all" | "pending" | "blocked" | "add";

export interface DmTypingIndicator {
  user_id: string;
  username: string;
  display_name: string | null;
}

export interface DmCallNotice {
  id: string;
  message: string;
  dmChannelId: string;
}

interface SocialState {
  isHomeActive: boolean;
  activeHomeMode: HomeMode;
  activeFriendsTab: FriendsTab;

  friends: FriendshipItem[];
  incomingRequests: FriendshipItem[];
  outgoingRequests: FriendshipItem[];
  blockedUsers: BlockedUserItem[];
  loadingFriends: boolean;

  dmChannels: DmChannel[];
  loadingDms: boolean;
  activeDmChannelId: string | null;
  dmMessagesByChannel: Record<string, DmMessage[]>;
  dmLoadedByChannel: Record<string, boolean>;
  dmHasMoreByChannel: Record<string, boolean>;
  loadingDmMessagesChannelId: string | null;
  dmTypingByChannel: Record<string, DmTypingIndicator | null>;
  dmCallNotice: DmCallNotice | null;

  enterHome: (mode?: HomeMode) => void;
  exitHome: () => void;
  setActiveHomeMode: (mode: HomeMode) => void;
  setActiveFriendsTab: (tab: FriendsTab) => void;
  clearDmCallNotice: () => void;

  loadSocialData: (token: string) => Promise<void>;
  refreshFriends: (token: string) => Promise<void>;
  refreshDmChannels: (token: string) => Promise<void>;

  sendFriendRequest: (
    token: string,
    payload: { username?: string; target_user_id?: string },
  ) => Promise<FriendshipItem>;
  acceptFriendRequest: (token: string, friendshipId: string) => Promise<void>;
  removeFriend: (token: string, targetUserId: string) => Promise<void>;
  blockUser: (token: string, targetUserId: string) => Promise<void>;
  unblockUser: (token: string, targetUserId: string) => Promise<void>;

  openDmWithUser: (token: string, targetUserId: string) => Promise<DmChannel>;
  ensureDmChannel: (
    channelId: string,
    peerUser?: DmPeerLike | null,
    options?: {
      token?: string | null;
      channelData?: DmChannel | null;
      activeCall?: ActiveDmCall | null;
    },
  ) => void;
  selectDmChannel: (
    token: string,
    dmChannelId: string,
    fallbackPeer?: DmPeerLike | null,
  ) => Promise<void>;
  markDmReadIfNeeded: (token: string, dmChannelId: string) => void;
  loadDmMessages: (token: string, dmChannelId: string) => Promise<void>;
  loadOlderDmMessages: (token: string, dmChannelId: string) => Promise<void>;
  sendDmMessage: (
    token: string,
    dmChannelId: string,
    payload: {
      content: string;
      reply_to_id?: string | null;
      attachment_ids?: string[];
    },
  ) => Promise<DmMessage>;
  editDmMessage: (
    token: string,
    dmChannelId: string,
    messageId: string,
    content: string,
  ) => Promise<void>;
  deleteDmMessage: (
    token: string,
    dmChannelId: string,
    messageId: string,
  ) => Promise<void>;
  toggleDmReaction: (
    token: string,
    dmChannelId: string,
    messageId: string,
    emoji: string,
  ) => Promise<void>;
  markDmRead: (token: string, dmChannelId: string) => Promise<void>;
  sendDmTyping: (token: string, dmChannelId: string) => Promise<void>;
  startQuickDmCall: (
    token: string,
    targetUserId: string,
    options?: { withScreenShare?: boolean },
  ) => Promise<void>;

  handleWsEvent: (
    event: ServerWsEvent,
    currentUserId: string | null,
    token: string | null,
  ) => void;
  flushInactiveDmCaches: () => number;
  reset: () => void;
}

const typingTimers = new Map<string, number>();

function buildMessagePreview(msg: DmMessage): string {
  const clean = msg.content.trim();
  if (clean) return clean.slice(0, 120);
  if (msg.attachment_name) return `[Tệp] ${msg.attachment_name}`;
  if (msg.attachments && msg.attachments.length > 0) {
    return `[Tệp] ${msg.attachments[0].filename}`;
  }
  return "[Tệp đính kèm]";
}

function patchProfile(
  peer: PublicUserProfile,
  event: Extract<ServerWsEvent, { type: "user_profile_updated" }>,
): PublicUserProfile {
  if (peer.id !== event.user_id) return peer;
  return {
    ...peer,
    ...(event.username !== undefined ? { username: event.username } : {}),
    display_name: event.display_name,
    avatar_url: event.avatar_url,
    ...(event.banner_url !== undefined ? { banner_url: event.banner_url } : {}),
    ...(event.banner_color !== undefined
      ? { banner_color: event.banner_color }
      : {}),
    ...(event.bio !== undefined ? { bio: event.bio } : {}),
    ...(event.pronouns !== undefined ? { pronouns: event.pronouns } : {}),
    status: (event.status as UserStatus) || peer.status,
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
}

export function toFullPublicProfile(peer: DmPeerLike): PublicUserProfile {
  return {
    id: peer.id,
    username: peer.username,
    display_name: peer.display_name ?? null,
    avatar_url: peer.avatar_url ?? null,
    banner_url: peer.banner_url ?? null,
    banner_color: peer.banner_color ?? "#2b1848",
    bio: peer.bio ?? "",
    pronouns: peer.pronouns ?? "",
    status: (peer.status as UserStatus) || "online",
    custom_status_text: peer.custom_status_text ?? "",
    custom_status_emoji: peer.custom_status_emoji ?? "",
    custom_status_expires_at: peer.custom_status_expires_at ?? null,
    profile_accent_color: peer.profile_accent_color ?? "#c026d3",
    created_at: peer.created_at ?? new Date().toISOString(),
  };
}

function upsertDmMessageList(
  existing: DmMessage[],
  incoming: DmMessage,
): DmMessage[] {
  const idx = existing.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = [...existing];
    next[idx] = incoming;
    return next;
  }
  return [...existing, incoming];
}

function mergeLoadedDmMessages(
  fetched: DmMessage[],
  existing: DmMessage[] | undefined,
): DmMessage[] {
  if (!existing || existing.length === 0) {
    return fetched;
  }
  const hasFullPage = fetched.length >= 50;
  const oldestFetchedTs =
    hasFullPage && fetched.length > 0
      ? Date.parse(fetched[0].created_at)
      : Number.NEGATIVE_INFINITY;

  const byId = new Map<string, DmMessage>();
  for (const msg of fetched) {
    byId.set(msg.id, msg);
  }
  for (const msg of existing) {
    if (byId.has(msg.id)) {
      const current = byId.get(msg.id)!;
      const msgEdited = msg.edited_at ? Date.parse(msg.edited_at) : 0;
      const curEdited = current.edited_at ? Date.parse(current.edited_at) : 0;
      if (msgEdited > curEdited) {
        byId.set(msg.id, msg);
      }
      continue;
    }
    const msgTs = Date.parse(msg.created_at);
    if (
      !hasFullPage ||
      !Number.isFinite(oldestFetchedTs) ||
      !Number.isFinite(msgTs) ||
      msgTs >= oldestFetchedTs
    ) {
      byId.set(msg.id, msg);
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ta = Date.parse(a.created_at);
    const tb = Date.parse(b.created_at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.id.localeCompare(b.id);
  });
}

export const useSocialStore = create<SocialState>((set, get) => ({
  isHomeActive: false,
  activeHomeMode: "friends",
  activeFriendsTab: "online",

  friends: [],
  incomingRequests: [],
  outgoingRequests: [],
  blockedUsers: [],
  loadingFriends: false,

  dmChannels: [],
  loadingDms: false,
  activeDmChannelId: null,
  dmMessagesByChannel: {},
  dmLoadedByChannel: {},
  dmHasMoreByChannel: {},
  loadingDmMessagesChannelId: null,
  dmTypingByChannel: {},
  dmCallNotice: null,

  enterHome: (mode) =>
    set((state) => ({
      isHomeActive: true,
      activeHomeMode: mode ?? state.activeHomeMode,
    })),

  exitHome: () => set({ isHomeActive: false }),

  setActiveHomeMode: (mode) => set({ activeHomeMode: mode }),

  setActiveFriendsTab: (tab) => set({ activeFriendsTab: tab }),

  clearDmCallNotice: () => set({ dmCallNotice: null }),

  loadSocialData: async (token) => {
    set({ loadingFriends: true, loadingDms: true });
    try {
      const [friendsRes, dmsRes] = await Promise.all([
        api.getFriends(token),
        api.listDmChannels(token),
      ]);
      set({
        friends: friendsRes.friends,
        incomingRequests: friendsRes.incoming_requests,
        outgoingRequests: friendsRes.outgoing_requests,
        blockedUsers: friendsRes.blocked_users,
        dmChannels: dmsRes,
      });
    } finally {
      set({ loadingFriends: false, loadingDms: false });
    }
  },

  refreshFriends: async (token) => {
    const friendsRes = await api.getFriends(token);
    set({
      friends: friendsRes.friends,
      incomingRequests: friendsRes.incoming_requests,
      outgoingRequests: friendsRes.outgoing_requests,
      blockedUsers: friendsRes.blocked_users,
    });
  },

  refreshDmChannels: async (token) => {
    const dmsRes = await api.listDmChannels(token);
    set((state) => {
      const localById = new Map(state.dmChannels.map((c) => [c.id, c]));
      const merged = dmsRes.map((serverCh) => {
        const localCh = localById.get(serverCh.id);
        return {
          ...serverCh,
          active_call: serverCh.active_call ?? localCh?.active_call ?? null,
        };
      });
      return { dmChannels: merged };
    });
  },

  sendFriendRequest: async (token, payload) => {
    const item = await api.sendFriendRequest(token, payload);
    set((state) => {
      if (item.status === "accepted") {
        return {
          friends: [
            item,
            ...state.friends.filter((f) => f.peer.id !== item.peer.id),
          ],
          incomingRequests: state.incomingRequests.filter(
            (r) => r.peer.id !== item.peer.id,
          ),
          outgoingRequests: state.outgoingRequests.filter(
            (r) => r.peer.id !== item.peer.id,
          ),
        };
      }
      return {
        outgoingRequests: [
          item,
          ...state.outgoingRequests.filter((r) => r.peer.id !== item.peer.id),
        ],
      };
    });
    return item;
  },

  acceptFriendRequest: async (token, friendshipId) => {
    const item = await api.acceptFriendRequest(token, friendshipId);
    set((state) => ({
      friends: [
        item,
        ...state.friends.filter((f) => f.peer.id !== item.peer.id),
      ],
      incomingRequests: state.incomingRequests.filter(
        (r) => r.id !== friendshipId && r.peer.id !== item.peer.id,
      ),
      outgoingRequests: state.outgoingRequests.filter(
        (r) => r.id !== friendshipId && r.peer.id !== item.peer.id,
      ),
    }));
  },

  removeFriend: async (token, targetUserId) => {
    await api.removeFriend(token, targetUserId);
    set((state) => ({
      friends: state.friends.filter((f) => f.peer.id !== targetUserId),
      incomingRequests: state.incomingRequests.filter(
        (r) => r.peer.id !== targetUserId,
      ),
      outgoingRequests: state.outgoingRequests.filter(
        (r) => r.peer.id !== targetUserId,
      ),
    }));
  },

  blockUser: async (token, targetUserId) => {
    await api.blockUser(token, targetUserId);
    await get().loadSocialData(token);
  },

  unblockUser: async (token, targetUserId) => {
    await api.unblockUser(token, targetUserId);
    set((state) => ({
      blockedUsers: state.blockedUsers.filter(
        (b) => b.user.id !== targetUserId,
      ),
      dmChannels: state.dmChannels.map((dc) =>
        dc.peer.id === targetUserId
          ? { ...dc, is_blocked_by_me: false }
          : dc,
      ),
    }));
  },

  openDmWithUser: async (token, targetUserId) => {
    const channel = await api.getOrCreateDmChannel(token, targetUserId);
    set((state) => ({
      isHomeActive: true,
      activeHomeMode: "dm",
      activeDmChannelId: channel.id,
      dmChannels: [
        { ...channel, unread_count: 0 },
        ...state.dmChannels.filter((c) => c.id !== channel.id),
      ],
    }));
    await get().loadDmMessages(token, channel.id);
    if (channel.unread_count > 0) {
      void api.markDmRead(token, channel.id).catch(() => {});
    }
    return channel;
  },

  ensureDmChannel: (channelId, peerUser, options) => {
    const existing = get().dmChannels.find((c) => c.id === channelId);
    const channelData = options?.channelData ?? null;
    const nowIso = new Date().toISOString();

    if (channelData) {
      set((state) => {
        const current = state.dmChannels.find((c) => c.id === channelId);
        const merged: DmChannel = {
          ...channelData,
          active_call:
            channelData.active_call ??
            options?.activeCall ??
            current?.active_call ??
            null,
        };
        return {
          dmChannels: [
            merged,
            ...state.dmChannels.filter((c) => c.id !== channelId),
          ],
        };
      });
      return;
    }

    if (existing) {
      if (peerUser || options?.activeCall) {
        set((state) => ({
          dmChannels: state.dmChannels.map((c) =>
            c.id === channelId
              ? {
                  ...c,
                  ...(peerUser
                    ? { peer: toFullPublicProfile({ ...c.peer, ...peerUser }) }
                    : {}),
                  ...(options?.activeCall
                    ? { active_call: options.activeCall }
                    : {}),
                }
              : c,
          ),
        }));
      }
      return;
    }

    const resolvedPeer = peerUser ?? null;
    if (resolvedPeer) {
      const placeholder: DmChannel = {
        id: channelId,
        peer: toFullPublicProfile(resolvedPeer),
        last_message_at: nowIso,
        last_message_preview: null,
        unread_count: 0,
        is_blocked_by_me: false,
        is_blocked_by_peer: false,
        active_call: options?.activeCall ?? null,
        created_at: nowIso,
      };
      set((state) => {
        if (state.dmChannels.some((c) => c.id === channelId)) {
          return state;
        }
        return {
          dmChannels: [placeholder, ...state.dmChannels],
        };
      });
    }

    if (options?.token) {
      void get()
        .refreshDmChannels(options.token)
        .catch(() => {});
    }
  },

  selectDmChannel: async (token, dmChannelId, fallbackPeer) => {
    get().ensureDmChannel(dmChannelId, fallbackPeer ?? null, { token });
    const channel = get().dmChannels.find((c) => c.id === dmChannelId);
    set((state) => ({
      isHomeActive: true,
      activeHomeMode: "dm",
      activeDmChannelId: dmChannelId,
      dmChannels: state.dmChannels.map((c) =>
        c.id === dmChannelId ? { ...c, unread_count: 0 } : c,
      ),
    }));
    const alreadyLoaded = Boolean(get().dmLoadedByChannel[dmChannelId]);
    if (!alreadyLoaded) {
      await get().loadDmMessages(token, dmChannelId);
    }
    if ((channel?.unread_count ?? 0) > 0 || !alreadyLoaded) {
      void api.markDmRead(token, dmChannelId).catch(() => {});
    }
  },

  markDmReadIfNeeded: (token, dmChannelId) => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) {
      return;
    }
    const state = get();
    const isViewingThisDm =
      state.isHomeActive &&
      state.activeHomeMode === "dm" &&
      state.activeDmChannelId === dmChannelId;
    if (!isViewingThisDm) return;

    const channel = state.dmChannels.find((c) => c.id === dmChannelId);
    if (!channel || channel.unread_count <= 0) return;

    set((prev) => ({
      dmChannels: prev.dmChannels.map((c) =>
        c.id === dmChannelId ? { ...c, unread_count: 0 } : c,
      ),
    }));
    void api.markDmRead(token, dmChannelId).catch(() => {});
  },

  loadDmMessages: async (token, dmChannelId) => {
    set({ loadingDmMessagesChannelId: dmChannelId });
    try {
      const messages = await api.getDmMessages(token, dmChannelId, {
        limit: 50,
      });
      set((state) => ({
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: mergeLoadedDmMessages(
            messages,
            state.dmMessagesByChannel[dmChannelId],
          ),
        },
        dmLoadedByChannel: {
          ...state.dmLoadedByChannel,
          [dmChannelId]: true,
        },
        dmHasMoreByChannel: {
          ...state.dmHasMoreByChannel,
          [dmChannelId]: messages.length >= 50,
        },
      }));
    } finally {
      set((state) =>
        state.loadingDmMessagesChannelId === dmChannelId
          ? { loadingDmMessagesChannelId: null }
          : state,
      );
    }
  },

  loadOlderDmMessages: async (token, dmChannelId) => {
    const current = get().dmMessagesByChannel[dmChannelId] ?? [];
    if (current.length === 0) return;
    const oldest = current[0];
    set({ loadingDmMessagesChannelId: dmChannelId });
    try {
      const older = await api.getDmMessages(token, dmChannelId, {
        limit: 50,
        before: oldest.created_at,
      });
      set((state) => {
        const existing = state.dmMessagesByChannel[dmChannelId] ?? [];
        const existingIds = new Set(existing.map((m) => m.id));
        const prepended = older.filter((m) => !existingIds.has(m.id));
        return {
          dmMessagesByChannel: {
            ...state.dmMessagesByChannel,
            [dmChannelId]: [...prepended, ...existing],
          },
          dmHasMoreByChannel: {
            ...state.dmHasMoreByChannel,
            [dmChannelId]: older.length >= 50,
          },
        };
      });
    } finally {
      set((state) =>
        state.loadingDmMessagesChannelId === dmChannelId
          ? { loadingDmMessagesChannelId: null }
          : state,
      );
    }
  },

  sendDmMessage: async (token, dmChannelId, payload) => {
    const msg = await api.sendDmMessage(token, dmChannelId, payload);
    set((state) => {
      const list = state.dmMessagesByChannel[dmChannelId] ?? [];
      const nextList = upsertDmMessageList(list, msg);
      const existingCh = state.dmChannels.find((c) => c.id === dmChannelId);
      const nextChannels = existingCh
        ? [
            {
              ...existingCh,
              last_message_at: msg.created_at,
              last_message_preview: buildMessagePreview(msg),
              unread_count: 0,
            },
            ...state.dmChannels.filter((c) => c.id !== dmChannelId),
          ]
        : state.dmChannels;
      return {
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: nextList,
        },
        dmChannels: nextChannels,
      };
    });
    return msg;
  },

  editDmMessage: async (token, dmChannelId, messageId, content) => {
    const updated = await api.editDmMessage(
      token,
      dmChannelId,
      messageId,
      content,
    );
    set((state) => {
      const list = state.dmMessagesByChannel[dmChannelId];
      if (!list) return state;
      return {
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: list.map((m) => (m.id === updated.id ? updated : m)),
        },
      };
    });
  },

  deleteDmMessage: async (token, dmChannelId, messageId) => {
    await api.deleteDmMessage(token, dmChannelId, messageId);
    set((state) => {
      const list = state.dmMessagesByChannel[dmChannelId];
      if (!list) return state;
      return {
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: list.filter((m) => m.id !== messageId),
        },
      };
    });
  },

  toggleDmReaction: async (token, dmChannelId, messageId, emoji) => {
    const reactions = await api.toggleDmReaction(
      token,
      dmChannelId,
      messageId,
      emoji,
    );
    set((state) => {
      const list = state.dmMessagesByChannel[dmChannelId];
      if (!list) return state;
      return {
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: list.map((m) =>
            m.id === messageId ? { ...m, reactions } : m,
          ),
        },
      };
    });
  },

  markDmRead: async (token, dmChannelId) => {
    set((state) => ({
      dmChannels: state.dmChannels.map((c) =>
        c.id === dmChannelId ? { ...c, unread_count: 0 } : c,
      ),
    }));
    await api.markDmRead(token, dmChannelId);
  },

  sendDmTyping: async (token, dmChannelId) => {
    await api.sendDmTyping(token, dmChannelId);
  },

  startQuickDmCall: async (token, targetUserId, options) => {
    await useDmCallStore.getState().startCall(token, targetUserId, options);
  },

  handleWsEvent: (event, currentUserId, token) => {
    switch (event.type) {
      case "user_presence_updated": {
        const nextStatus = (event.status as UserStatus) || "offline";
        set((state) => ({
          friends: state.friends.map((f) =>
            f.peer.id === event.user_id
              ? { ...f, peer: { ...f.peer, status: nextStatus } }
              : f,
          ),
          incomingRequests: state.incomingRequests.map((r) =>
            r.peer.id === event.user_id
              ? { ...r, peer: { ...r.peer, status: nextStatus } }
              : r,
          ),
          outgoingRequests: state.outgoingRequests.map((r) =>
            r.peer.id === event.user_id
              ? { ...r, peer: { ...r.peer, status: nextStatus } }
              : r,
          ),
          dmChannels: state.dmChannels.map((dc) =>
            dc.peer.id === event.user_id
              ? { ...dc, peer: { ...dc.peer, status: nextStatus } }
              : dc,
          ),
        }));
        break;
      }

      case "user_profile_updated": {
        set((state) => ({
          friends: state.friends.map((f) =>
            f.peer.id === event.user_id
              ? { ...f, peer: patchProfile(f.peer, event) }
              : f,
          ),
          incomingRequests: state.incomingRequests.map((r) =>
            r.peer.id === event.user_id
              ? { ...r, peer: patchProfile(r.peer, event) }
              : r,
          ),
          outgoingRequests: state.outgoingRequests.map((r) =>
            r.peer.id === event.user_id
              ? { ...r, peer: patchProfile(r.peer, event) }
              : r,
          ),
          blockedUsers: state.blockedUsers.map((b) =>
            b.user.id === event.user_id
              ? { ...b, user: patchProfile(b.user, event) }
              : b,
          ),
          dmChannels: state.dmChannels.map((dc) =>
            dc.peer.id === event.user_id
              ? { ...dc, peer: patchProfile(dc.peer, event) }
              : dc,
          ),
        }));
        break;
      }

      case "friend_request_received": {
        const incoming = event.friendship;
        set((state) => ({
          incomingRequests: [
            incoming,
            ...state.incomingRequests.filter(
              (r) => r.id !== incoming.id && r.peer.id !== incoming.peer.id,
            ),
          ],
        }));
        const senderName =
          incoming.peer.display_name || incoming.peer.username || "Người dùng";
        void sendNativeNotification({
          title: "Lời mời kết bạn mới",
          body: `${senderName} muốn kết bạn với bạn trên Zephord`,
        });
        break;
      }

      case "friend_request_accepted": {
        const accepted = event.friendship;
        set((state) => ({
          friends: [
            accepted,
            ...state.friends.filter((f) => f.peer.id !== accepted.peer.id),
          ],
          incomingRequests: state.incomingRequests.filter(
            (r) => r.id !== accepted.id && r.peer.id !== accepted.peer.id,
          ),
          outgoingRequests: state.outgoingRequests.filter(
            (r) => r.id !== accepted.id && r.peer.id !== accepted.peer.id,
          ),
        }));
        break;
      }

      case "friend_removed": {
        set((state) => ({
          friends: state.friends.filter(
            (f) =>
              f.peer.id !== event.user_id && f.peer.id !== event.peer_id,
          ),
          incomingRequests: state.incomingRequests.filter(
            (r) =>
              r.peer.id !== event.user_id && r.peer.id !== event.peer_id,
          ),
          outgoingRequests: state.outgoingRequests.filter(
            (r) =>
              r.peer.id !== event.user_id && r.peer.id !== event.peer_id,
          ),
        }));
        break;
      }

      case "user_block_updated": {
        if (token) {
          void get().loadSocialData(token).catch(() => {});
        }
        set((state) => ({
          dmChannels: state.dmChannels.map((dc) => {
            if (
              event.blocker_id === currentUserId &&
              dc.peer.id === event.blocked_id
            ) {
              return { ...dc, is_blocked_by_me: event.blocked };
            }
            if (
              event.blocked_id === currentUserId &&
              dc.peer.id === event.blocker_id
            ) {
              return { ...dc, is_blocked_by_peer: event.blocked };
            }
            return dc;
          }),
        }));
        break;
      }

      case "dm_channel_created": {
        get().ensureDmChannel(event.channel.id, event.channel.peer, {
          channelData: event.channel,
        });
        break;
      }

      case "dm_message_created": {
        const { dm_channel_id, message } = event;
        const state = get();
        const isWindowFocusedAndVisible =
          document.visibilityState === "visible" && document.hasFocus();
        const isViewingThisDm =
          state.isHomeActive &&
          state.activeHomeMode === "dm" &&
          state.activeDmChannelId === dm_channel_id &&
          isWindowFocusedAndVisible;
        const isFromOther =
          currentUserId !== null && message.sender_id !== currentUserId;

        if (isViewingThisDm && isFromOther && token) {
          void api.markDmRead(token, dm_channel_id).catch(() => {});
        }

        const existingChannel = state.dmChannels.find(
          (c) => c.id === dm_channel_id,
        );
        if (!existingChannel) {
          const friendPeer =
            state.friends.find((f) => f.peer.id === message.sender_id)?.peer ??
            null;
          get().ensureDmChannel(dm_channel_id, friendPeer, { token });
        }

        const prevTimer = typingTimers.get(dm_channel_id);
        if (prevTimer !== undefined) {
          window.clearTimeout(prevTimer);
          typingTimers.delete(dm_channel_id);
        }

        set((prev) => {
          const prevList = prev.dmMessagesByChannel[dm_channel_id];
          const nextList = prevList
            ? upsertDmMessageList(prevList, message)
            : [message];
          const ch = prev.dmChannels.find((c) => c.id === dm_channel_id);
          const nextChannels = ch
            ? [
                {
                  ...ch,
                  last_message_at: message.created_at,
                  last_message_preview: buildMessagePreview(message),
                  unread_count:
                    isFromOther && !isViewingThisDm ? ch.unread_count + 1 : 0,
                },
                ...prev.dmChannels.filter((c) => c.id !== dm_channel_id),
              ]
            : prev.dmChannels;
          return {
            dmMessagesByChannel: {
              ...prev.dmMessagesByChannel,
              [dm_channel_id]: nextList,
            },
            dmChannels: nextChannels,
            dmTypingByChannel: {
              ...prev.dmTypingByChannel,
              [dm_channel_id]: null,
            },
          };
        });

        if (isFromOther && !isViewingThisDm) {
          playNotificationPing();
          const peer =
            existingChannel?.peer ??
            state.friends.find((f) => f.peer.id === message.sender_id)?.peer;
          const senderName =
            peer?.display_name || peer?.username || "Người dùng";
          void sendNativeNotification({
            title: `${senderName} (Tin nhắn riêng)`,
            body: buildMessagePreview(message),
          });
        }
        break;
      }

      case "dm_message_updated": {
        const { dm_channel_id, message } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          if (!list) return state;
          return {
            dmMessagesByChannel: {
              ...state.dmMessagesByChannel,
              [dm_channel_id]: list.map((m) =>
                m.id === message.id ? message : m,
              ),
            },
          };
        });
        break;
      }

      case "dm_message_deleted": {
        const { dm_channel_id, message_id } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          if (!list) return state;
          return {
            dmMessagesByChannel: {
              ...state.dmMessagesByChannel,
              [dm_channel_id]: list.filter((m) => m.id !== message_id),
            },
          };
        });
        break;
      }

      case "dm_reaction_updated": {
        const { dm_channel_id, message_id, reactions } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          if (!list) return state;
          return {
            dmMessagesByChannel: {
              ...state.dmMessagesByChannel,
              [dm_channel_id]: list.map((m) =>
                m.id === message_id ? { ...m, reactions } : m,
              ),
            },
          };
        });
        break;
      }

      case "dm_typing": {
        if (event.user_id === currentUserId) break;
        const { dm_channel_id, user_id, username, display_name } = event;
        const prevTimer = typingTimers.get(dm_channel_id);
        if (prevTimer !== undefined) {
          window.clearTimeout(prevTimer);
        }
        const timer = window.setTimeout(() => {
          typingTimers.delete(dm_channel_id);
          set((state) => ({
            dmTypingByChannel: {
              ...state.dmTypingByChannel,
              [dm_channel_id]: null,
            },
          }));
        }, 4000);
        typingTimers.set(dm_channel_id, timer);

        set((state) => ({
          dmTypingByChannel: {
            ...state.dmTypingByChannel,
            [dm_channel_id]: { user_id, username, display_name },
          },
        }));
        break;
      }

      case "dm_call_incoming": {
        get().ensureDmChannel(event.dm_channel_id, event.caller, {
          token,
          activeCall: {
            call_id: event.call_id,
            dm_channel_id: event.dm_channel_id,
            caller_id: event.caller.id,
            callee_id: currentUserId ?? "",
            status: "ringing",
            started_at: event.started_at,
            accepted_at: null,
          },
        });
        break;
      }

      case "dm_call_accepted": {
        set((state) => ({
          dmChannels: state.dmChannels.map((dc) =>
            dc.id === event.dm_channel_id && dc.active_call
              ? {
                  ...dc,
                  active_call: {
                    ...dc.active_call,
                    status: "active",
                    accepted_at: event.accepted_at,
                  },
                }
              : dc,
          ),
          dmCallNotice:
            state.dmCallNotice?.dmChannelId === event.dm_channel_id
              ? null
              : state.dmCallNotice,
        }));
        break;
      }

      case "dm_call_declined":
      case "dm_call_ended":
      case "dm_call_missed": {
        set((state) => ({
          dmChannels: state.dmChannels.map((dc) =>
            dc.id === event.dm_channel_id ? { ...dc, active_call: null } : dc,
          ),
          dmCallNotice:
            state.dmCallNotice?.dmChannelId === event.dm_channel_id
              ? null
              : state.dmCallNotice,
        }));
        break;
      }
    }
  },

  flushInactiveDmCaches: () => {
    let flushedCount = 0;
    set((state) => {
      const keepId = state.activeDmChannelId;
      for (const cid of Object.keys(state.dmMessagesByChannel)) {
        if (cid !== keepId) {
          flushedCount += 1;
        }
      }

      const nextDmMessages: Record<string, DmMessage[]> = {};
      const nextDmLoaded: Record<string, boolean> = {};
      const nextDmHasMore: Record<string, boolean> = {};
      if (keepId) {
        const activeList = state.dmMessagesByChannel[keepId];
        if (activeList !== undefined) {
          if (state.dmLoadedByChannel[keepId]) {
            nextDmLoaded[keepId] = true;
          }
          if (activeList.length > 40) {
            nextDmMessages[keepId] = activeList.slice(-40);
            nextDmHasMore[keepId] = true;
          } else {
            nextDmMessages[keepId] = activeList;
            if (keepId in state.dmHasMoreByChannel) {
              nextDmHasMore[keepId] = state.dmHasMoreByChannel[keepId];
            }
          }
        }
      }

      const nextDmTyping =
        keepId && state.dmTypingByChannel[keepId]
          ? { [keepId]: state.dmTypingByChannel[keepId] }
          : {};

      return {
        dmMessagesByChannel: nextDmMessages,
        dmLoadedByChannel: nextDmLoaded,
        dmHasMoreByChannel: nextDmHasMore,
        dmTypingByChannel: nextDmTyping,
      };
    });
    return flushedCount;
  },

  reset: () => {
    for (const timer of typingTimers.values()) {
      window.clearTimeout(timer);
    }
    typingTimers.clear();
    set({
      isHomeActive: false,
      activeHomeMode: "friends",
      activeFriendsTab: "online",
      friends: [],
      incomingRequests: [],
      outgoingRequests: [],
      blockedUsers: [],
      loadingFriends: false,
      dmChannels: [],
      loadingDms: false,
      activeDmChannelId: null,
      dmMessagesByChannel: {},
      dmLoadedByChannel: {},
      dmHasMoreByChannel: {},
      loadingDmMessagesChannelId: null,
      dmTypingByChannel: {},
      dmCallNotice: null,
    });
  },
}));
