import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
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

export function getDmChannelTitle(
  channel: DmChannel,
  currentUserId?: string | null,
): string {
  if (!channel.is_group) {
    return (
      channel.peer?.display_name?.trim() ||
      channel.peer?.username ||
      "Người dùng"
    );
  }
  const customName = channel.name?.trim();
  if (customName) return customName;

  const others = (channel.members ?? []).filter(
    (m) => !currentUserId || m.id !== currentUserId,
  );
  if (others.length === 0) return "Nhóm chat";
  const names = others
    .slice(0, 3)
    .map((m) => m.display_name?.trim() || m.username)
    .filter(Boolean);
  if (names.length === 0) return "Nhóm chat";
  return others.length > 3 ? `${names.join(", ")}...` : names.join(", ");
}

export interface DmTypingIndicator {
  user_id: string;
  username: string;
  display_name: string | null;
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
  hasNewerByChannel: Record<string, boolean>;
  loadingNewerByChannel: Record<string, boolean>;
  detachedNewCountByChannel: Record<string, number>;
  dmJumpNotice: string | null;
  dmScrollTarget: {
    dmChannelId: string;
    messageId: string;
    nonce: number;
  } | null;
  dmPresentScrollTarget: {
    dmChannelId: string;
    nonce: number;
  } | null;
  loadingDmMessagesChannelId: string | null;
  dmPinsByChannel: Record<string, DmMessage[]>;
  loadingDmPinsByChannel: Record<string, boolean>;
  dmPinsErrorByChannel: Record<string, string | null>;
  dmTypingByChannel: Record<string, DmTypingIndicator[]>;

  enterHome: (mode?: HomeMode) => void;
  exitHome: () => void;
  setActiveHomeMode: (mode: HomeMode) => void;
  setActiveFriendsTab: (tab: FriendsTab) => void;
  setDmJumpNotice: (notice: string | null) => void;
  clearDmJumpNotice: () => void;
  clearDmScrollTarget: () => void;
  clearDmPresentScrollTarget: () => void;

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
  upsertGroupDmChannel: (channel: DmChannel) => void;
  applyGroupDmUpdate: (channel: DmChannel) => void;
  applyGroupDmMemberRemoved: (
    dmChannelId: string,
    userId: string,
    currentUserId: string | null,
    newOwnerId: string | null,
  ) => void;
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
  jumpToMessage: (
    dmChannelId: string,
    messageId: string,
    token?: string | null,
  ) => Promise<boolean>;
  jumpToDmMessage: (
    dmChannelId: string,
    messageId: string,
    token?: string | null,
  ) => Promise<boolean>;
  loadNewerMessages: (
    dmChannelId: string,
    token?: string | null,
  ) => Promise<void>;
  loadNewerDmMessages: (
    dmChannelId: string,
    token?: string | null,
  ) => Promise<void>;
  jumpToPresent: (
    dmChannelId: string,
    token?: string | null,
  ) => Promise<void>;
  jumpDmToPresent: (
    dmChannelId: string,
    token?: string | null,
  ) => Promise<void>;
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
  loadDmPins: (token: string, dmChannelId: string) => Promise<void>;
  pinDmMessage: (
    token: string,
    dmChannelId: string,
    messageId: string,
  ) => Promise<void>;
  unpinDmMessage: (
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
let dmJumpReqSeq = 0;

function makeTypingTimerKey(dmChannelId: string, userId: string): string {
  return `${dmChannelId}:${userId}`;
}

function clearTypingTimerForUser(dmChannelId: string, userId: string): void {
  const key = makeTypingTimerKey(dmChannelId, userId);
  const prev = typingTimers.get(key);
  if (prev !== undefined) {
    window.clearTimeout(prev);
    typingTimers.delete(key);
  }
}

function clearTypingTimersForChannel(dmChannelId: string): void {
  const prefix = `${dmChannelId}:`;
  for (const [key, timer] of typingTimers.entries()) {
    if (key.startsWith(prefix)) {
      window.clearTimeout(timer);
      typingTimers.delete(key);
    }
  }
}

function omitChannelKey<T>(
  record: Record<string, T>,
  key: string,
): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function dedupeGroupMembers(members: PublicUserProfile[]): PublicUserProfile[] {
  const seen = new Set<string>();
  const out: PublicUserProfile[] = [];
  for (const m of members) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      out.push(m);
    }
  }
  return out;
}
let dmScrollNonce = 0;
const dmHistorySeq = new Map<string, number>();
const dmLoadNewerCooldownUntil = new Map<string, number>();

function getDmHistorySeq(dmChannelId: string): number {
  return dmHistorySeq.get(dmChannelId) ?? 0;
}

function bumpDmHistorySeq(dmChannelId: string): number {
  const next = (dmHistorySeq.get(dmChannelId) ?? 0) + 1;
  dmHistorySeq.set(dmChannelId, next);
  return next;
}

function resolveDmToken(override?: string | null): string | null {
  if (override) return override;
  if (typeof window !== "undefined") {
    return window.localStorage.getItem("zephord_jwt");
  }
  return null;
}

function buildMessagePreview(msg: DmMessage): string {
  if (msg.message_type === "call") {
    const status = msg.call_metadata?.status;
    if (status === "missed") return "📞 Cuộc gọi nhỡ";
    if (status === "declined") return "📞 Cuộc gọi đã bị từ chối";
    return "📞 Cuộc gọi thoại";
  }
  const clean = msg.content.trim();
  if (clean) return clean.slice(0, 120);
  if (msg.attachment_name) return `[Tệp] ${msg.attachment_name}`;
  if (msg.attachments && msg.attachments.length > 0) {
    return `[Tệp] ${msg.attachments[0].filename}`;
  }
  return "[Tệp đính kèm]";
}

function sortDmPinsDesc(pins: DmMessage[]): DmMessage[] {
  return [...pins].sort((a, b) => {
    const ta = Date.parse(a.pinned_at ?? a.created_at) || 0;
    const tb = Date.parse(b.pinned_at ?? b.created_at) || 0;
    return tb - ta;
  });
}

function patchProfile(
  peer: PublicUserProfile,
  event: Extract<ServerWsEvent, { type: "user_profile_updated" }>,
): PublicUserProfile {
  if (peer.id !== event.user_id) return peer;
  const nextStatus = (event.status as UserStatus) || peer.status;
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
    status: nextStatus,
    ...(nextStatus === "offline" ? { activity: null } : {}),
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
    activity: peer.activity ?? null,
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
  hasNewerByChannel: {},
  loadingNewerByChannel: {},
  detachedNewCountByChannel: {},
  dmJumpNotice: null,
  dmScrollTarget: null,
  dmPresentScrollTarget: null,
  loadingDmMessagesChannelId: null,
  dmPinsByChannel: {},
  loadingDmPinsByChannel: {},
  dmPinsErrorByChannel: {},
  dmTypingByChannel: {},

  enterHome: (mode) => {
    dmJumpReqSeq += 1;
    set((state) => ({
      isHomeActive: true,
      activeHomeMode: mode ?? state.activeHomeMode,
      dmJumpNotice: null,
    }));
  },

  exitHome: () => {
    dmJumpReqSeq += 1;
    set({ isHomeActive: false, dmJumpNotice: null, dmScrollTarget: null });
  },

  setActiveHomeMode: (mode) => set({ activeHomeMode: mode }),

  setActiveFriendsTab: (tab) => set({ activeFriendsTab: tab }),

  setDmJumpNotice: (notice) => set({ dmJumpNotice: notice }),
  clearDmJumpNotice: () => set({ dmJumpNotice: null }),
  clearDmScrollTarget: () => set({ dmScrollTarget: null }),
  clearDmPresentScrollTarget: () => set({ dmPresentScrollTarget: null }),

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
        dc.peer?.id === targetUserId
          ? { ...dc, is_blocked_by_me: false }
          : dc,
      ),
    }));
  },

  openDmWithUser: async (token, targetUserId) => {
    dmJumpReqSeq += 1;
    const channel = await api.getOrCreateDmChannel(token, targetUserId);
    set((state) => ({
      isHomeActive: true,
      activeHomeMode: "dm",
      activeDmChannelId: channel.id,
      dmJumpNotice: null,
      dmScrollTarget: null,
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

  upsertGroupDmChannel: (channel) => {
    const normalized: DmChannel = {
      ...channel,
      members: dedupeGroupMembers(channel.members ?? []),
    };
    set((state) => ({
      dmChannels: [
        normalized,
        ...state.dmChannels.filter((c) => c.id !== normalized.id),
      ],
    }));
  },

  applyGroupDmUpdate: (channel) => {
    const dedupedMembers = dedupeGroupMembers(channel.members ?? []);
    set((state) => {
      const exists = state.dmChannels.some((c) => c.id === channel.id);
      if (!exists) {
        return {
          dmChannels: [
            { ...channel, members: dedupedMembers },
            ...state.dmChannels,
          ],
        };
      }
      return {
        dmChannels: state.dmChannels.map((c) =>
          c.id === channel.id
            ? {
                ...c,
                name: channel.name,
                owner_id: channel.owner_id,
                icon_url: channel.icon_url,
                members: dedupedMembers,
                is_group: channel.is_group,
              }
            : c,
        ),
      };
    });
  },

  applyGroupDmMemberRemoved: (
    dmChannelId,
    userId,
    currentUserId,
    newOwnerId,
  ) => {
    if (currentUserId && userId === currentUserId) {
      clearTypingTimersForChannel(dmChannelId);
      set((state) => {
        const isClosingActive = state.activeDmChannelId === dmChannelId;
        return {
          dmChannels: state.dmChannels.filter((c) => c.id !== dmChannelId),
          activeDmChannelId: isClosingActive ? null : state.activeDmChannelId,
          activeHomeMode:
            isClosingActive && state.activeHomeMode === "dm"
              ? "friends"
              : state.activeHomeMode,
          dmMessagesByChannel: omitChannelKey(state.dmMessagesByChannel, dmChannelId),
          dmLoadedByChannel: omitChannelKey(state.dmLoadedByChannel, dmChannelId),
          dmHasMoreByChannel: omitChannelKey(state.dmHasMoreByChannel, dmChannelId),
          hasNewerByChannel: omitChannelKey(state.hasNewerByChannel, dmChannelId),
          loadingNewerByChannel: omitChannelKey(state.loadingNewerByChannel, dmChannelId),
          detachedNewCountByChannel: omitChannelKey(state.detachedNewCountByChannel, dmChannelId),
          dmPinsByChannel: omitChannelKey(state.dmPinsByChannel, dmChannelId),
          loadingDmPinsByChannel: omitChannelKey(state.loadingDmPinsByChannel, dmChannelId),
          dmPinsErrorByChannel: omitChannelKey(state.dmPinsErrorByChannel, dmChannelId),
          dmTypingByChannel: omitChannelKey(state.dmTypingByChannel, dmChannelId),
        };
      });
    } else {
      clearTypingTimerForUser(dmChannelId, userId);
      set((state) => {
        const prevTyping = state.dmTypingByChannel[dmChannelId];
        const nextChannelTyping = prevTyping
          ? prevTyping.filter((t) => t.user_id !== userId)
          : undefined;
        return {
          dmChannels: state.dmChannels.map((ch) =>
            ch.id === dmChannelId
              ? {
                  ...ch,
                  owner_id: newOwnerId ?? ch.owner_id,
                  members: (ch.members ?? []).filter((m) => m.id !== userId),
                }
              : ch,
          ),
          ...(prevTyping
            ? {
                dmTypingByChannel: {
                  ...state.dmTypingByChannel,
                  [dmChannelId]: nextChannelTyping!,
                },
              }
            : {}),
        };
      });
    }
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
                  ...(peerUser && !c.is_group
                    ? {
                        peer: toFullPublicProfile(
                          c.peer ? { ...c.peer, ...peerUser } : peerUser,
                        ),
                      }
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
        is_group: false,
        name: null,
        owner_id: null,
        icon_url: null,
        peer: toFullPublicProfile(resolvedPeer),
        members: [],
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
    dmJumpReqSeq += 1;
    get().ensureDmChannel(dmChannelId, fallbackPeer ?? null, { token });
    const channel = get().dmChannels.find((c) => c.id === dmChannelId);
    set((state) => ({
      isHomeActive: true,
      activeHomeMode: "dm",
      activeDmChannelId: dmChannelId,
      dmJumpNotice: null,
      dmScrollTarget: null,
      dmChannels: state.dmChannels.map((c) =>
        c.id === dmChannelId ? { ...c, unread_count: 0 } : c,
      ),
    }));
    const alreadyLoaded = Boolean(get().dmLoadedByChannel[dmChannelId]);
    if (!alreadyLoaded) {
      await get().loadDmMessages(token, dmChannelId);
    }
    if (
      !get().hasNewerByChannel[dmChannelId] &&
      ((channel?.unread_count ?? 0) > 0 || !alreadyLoaded)
    ) {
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
    const chSeq = bumpDmHistorySeq(dmChannelId);
    set({ loadingDmMessagesChannelId: dmChannelId });
    try {
      const messages = await api.getDmMessages(token, dmChannelId, {
        limit: 50,
      });
      if (chSeq !== getDmHistorySeq(dmChannelId)) return;
      dmLoadNewerCooldownUntil.delete(dmChannelId);
      set((state) => ({
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: state.hasNewerByChannel[dmChannelId]
            ? messages
            : mergeLoadedDmMessages(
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
        hasNewerByChannel: {
          ...state.hasNewerByChannel,
          [dmChannelId]: false,
        },
        loadingNewerByChannel: {
          ...state.loadingNewerByChannel,
          [dmChannelId]: false,
        },
        detachedNewCountByChannel: {
          ...state.detachedNewCountByChannel,
          [dmChannelId]: 0,
        },
      }));
    } finally {
      if (chSeq === getDmHistorySeq(dmChannelId)) {
        set((state) =>
          state.loadingDmMessagesChannelId === dmChannelId
            ? { loadingDmMessagesChannelId: null }
            : state,
        );
      }
    }
  },

  loadOlderDmMessages: async (token, dmChannelId) => {
    const current = get().dmMessagesByChannel[dmChannelId] ?? [];
    if (
      current.length === 0 ||
      get().loadingDmMessagesChannelId === dmChannelId
    ) {
      return;
    }
    const oldest = current[0];
    const chSeq = getDmHistorySeq(dmChannelId);
    set({ loadingDmMessagesChannelId: dmChannelId });
    try {
      const older = await api.getDmMessages(token, dmChannelId, {
        limit: 50,
        before: oldest.created_at,
      });
      if (chSeq !== getDmHistorySeq(dmChannelId)) return;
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
      if (chSeq === getDmHistorySeq(dmChannelId)) {
        set((state) =>
          state.loadingDmMessagesChannelId === dmChannelId
            ? { loadingDmMessagesChannelId: null }
            : state,
        );
      }
    }
  },

  jumpToMessage: async (dmChannelId, messageId, tokenOverride) => {
    const existing = get().dmMessagesByChannel[dmChannelId] ?? [];
    if (existing.some((m) => m.id === messageId)) {
      dmJumpReqSeq += 1;
      set({
        dmJumpNotice: null,
        dmScrollTarget: {
          dmChannelId,
          messageId,
          nonce: ++dmScrollNonce,
        },
      });
      return true;
    }

    const token = resolveDmToken(tokenOverride);
    if (!token) return false;

    const reqSeq = ++dmJumpReqSeq;
    const chSeq = bumpDmHistorySeq(dmChannelId);
    const limit = 50;

    set({
      dmJumpNotice: null,
      loadingDmMessagesChannelId: dmChannelId,
    });

    try {
      const aroundMsgs = await api.getDmMessages(token, dmChannelId, {
        around: messageId,
        limit,
      });
      if (reqSeq !== dmJumpReqSeq || chSeq !== getDmHistorySeq(dmChannelId)) {
        return false;
      }

      const anchorIdx = aroundMsgs.findIndex((m) => m.id === messageId);
      if (anchorIdx === -1) {
        set({
          dmJumpNotice: "Tin nhắn gốc không còn tồn tại hoặc đã bị xóa.",
        });
        return false;
      }

      const newerCount = aroundMsgs.length - 1 - anchorIdx;
      const hasNewer = newerCount >= Math.floor(limit / 2);
      dmLoadNewerCooldownUntil.delete(dmChannelId);

      set((state) => ({
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: aroundMsgs,
        },
        dmLoadedByChannel: {
          ...state.dmLoadedByChannel,
          [dmChannelId]: true,
        },
        dmHasMoreByChannel: {
          ...state.dmHasMoreByChannel,
          [dmChannelId]: true,
        },
        hasNewerByChannel: {
          ...state.hasNewerByChannel,
          [dmChannelId]: hasNewer,
        },
        loadingNewerByChannel: {
          ...state.loadingNewerByChannel,
          [dmChannelId]: false,
        },
        detachedNewCountByChannel: {
          ...state.detachedNewCountByChannel,
          [dmChannelId]: 0,
        },
        dmScrollTarget: {
          dmChannelId,
          messageId,
          nonce: ++dmScrollNonce,
        },
      }));
      return true;
    } catch (err) {
      if (reqSeq !== dmJumpReqSeq || chSeq !== getDmHistorySeq(dmChannelId)) {
        return false;
      }
      const notice =
        err instanceof ApiError && err.status === 404
          ? "Tin nhắn gốc không còn tồn tại hoặc đã bị xóa."
          : formatVietnameseError(err, "Không thể đi tới tin nhắn này.");
      set({ dmJumpNotice: notice });
      return false;
    } finally {
      if (chSeq === getDmHistorySeq(dmChannelId)) {
        set((state) =>
          state.loadingDmMessagesChannelId === dmChannelId
            ? { loadingDmMessagesChannelId: null }
            : state,
        );
      }
    }
  },

  jumpToDmMessage: async (dmChannelId, messageId, tokenOverride) => {
    return get().jumpToMessage(dmChannelId, messageId, tokenOverride);
  },

  loadNewerMessages: async (dmChannelId, tokenOverride) => {
    const state = get();
    if (
      !state.hasNewerByChannel[dmChannelId] ||
      state.loadingNewerByChannel[dmChannelId]
    ) {
      return;
    }
    const cooldown = dmLoadNewerCooldownUntil.get(dmChannelId) ?? 0;
    if (Date.now() < cooldown) return;

    const existing = state.dmMessagesByChannel[dmChannelId] ?? [];
    if (existing.length === 0) return;
    const lastId = existing[existing.length - 1].id;

    const token = resolveDmToken(tokenOverride);
    if (!token) return;

    const chSeq = getDmHistorySeq(dmChannelId);
    const limit = 50;

    set((s) => ({
      loadingNewerByChannel: {
        ...s.loadingNewerByChannel,
        [dmChannelId]: true,
      },
    }));

    try {
      const newer = await api.getDmMessages(token, dmChannelId, {
        after: lastId,
        limit,
      });
      if (chSeq !== getDmHistorySeq(dmChannelId)) return;

      const reachedPresent = newer.length < limit;

      set((s) => {
        const current = s.dmMessagesByChannel[dmChannelId] ?? [];
        const existingIds = new Set(current.map((m) => m.id));
        const uniqueNewer = newer.filter((m) => !existingIds.has(m.id));
        return {
          dmMessagesByChannel: {
            ...s.dmMessagesByChannel,
            [dmChannelId]:
              uniqueNewer.length > 0 ? [...current, ...uniqueNewer] : current,
          },
          hasNewerByChannel: {
            ...s.hasNewerByChannel,
            [dmChannelId]: !reachedPresent,
          },
          loadingNewerByChannel: {
            ...s.loadingNewerByChannel,
            [dmChannelId]: false,
          },
          ...(reachedPresent
            ? {
                detachedNewCountByChannel: {
                  ...s.detachedNewCountByChannel,
                  [dmChannelId]: 0,
                },
              }
            : {}),
        };
      });

      if (reachedPresent) {
        get().markDmReadIfNeeded(token, dmChannelId);
      }
    } catch (err) {
      if (chSeq !== getDmHistorySeq(dmChannelId)) return;
      dmLoadNewerCooldownUntil.set(dmChannelId, Date.now() + 1500);
      set((s) => ({
        loadingNewerByChannel: {
          ...s.loadingNewerByChannel,
          [dmChannelId]: false,
        },
        dmJumpNotice: formatVietnameseError(
          err,
          "Không thể tải thêm tin nhắn mới hơn.",
        ),
      }));
    }
  },

  loadNewerDmMessages: async (dmChannelId, tokenOverride) => {
    return get().loadNewerMessages(dmChannelId, tokenOverride);
  },

  jumpToPresent: async (dmChannelId, tokenOverride) => {
    const token = resolveDmToken(tokenOverride);
    if (!token) return;

    const reqSeq = ++dmJumpReqSeq;
    const chSeq = bumpDmHistorySeq(dmChannelId);
    dmLoadNewerCooldownUntil.delete(dmChannelId);

    set((s) => ({
      dmJumpNotice: null,
      dmScrollTarget: null,
      loadingDmMessagesChannelId: dmChannelId,
      loadingNewerByChannel: {
        ...s.loadingNewerByChannel,
        [dmChannelId]: false,
      },
    }));

    try {
      const latest = await api.getDmMessages(token, dmChannelId, { limit: 50 });
      if (reqSeq !== dmJumpReqSeq || chSeq !== getDmHistorySeq(dmChannelId)) {
        return;
      }

      set((state) => ({
        dmMessagesByChannel: {
          ...state.dmMessagesByChannel,
          [dmChannelId]: latest,
        },
        dmLoadedByChannel: {
          ...state.dmLoadedByChannel,
          [dmChannelId]: true,
        },
        dmHasMoreByChannel: {
          ...state.dmHasMoreByChannel,
          [dmChannelId]: latest.length >= 50,
        },
        hasNewerByChannel: {
          ...state.hasNewerByChannel,
          [dmChannelId]: false,
        },
        loadingNewerByChannel: {
          ...state.loadingNewerByChannel,
          [dmChannelId]: false,
        },
        detachedNewCountByChannel: {
          ...state.detachedNewCountByChannel,
          [dmChannelId]: 0,
        },
        dmPresentScrollTarget: {
          dmChannelId,
          nonce: ++dmScrollNonce,
        },
        dmChannels: state.dmChannels.map((c) =>
          c.id === dmChannelId ? { ...c, unread_count: 0 } : c,
        ),
      }));
      void api.markDmRead(token, dmChannelId).catch(() => {});
    } catch (err) {
      if (reqSeq !== dmJumpReqSeq || chSeq !== getDmHistorySeq(dmChannelId)) {
        return;
      }
      set({
        dmJumpNotice: formatVietnameseError(
          err,
          "Không thể tải tin nhắn mới nhất.",
        ),
      });
    } finally {
      if (chSeq === getDmHistorySeq(dmChannelId)) {
        set((state) =>
          state.loadingDmMessagesChannelId === dmChannelId
            ? { loadingDmMessagesChannelId: null }
            : state,
        );
      }
    }
  },

  jumpDmToPresent: async (dmChannelId, tokenOverride) => {
    return get().jumpToPresent(dmChannelId, tokenOverride);
  },

  sendDmMessage: async (token, dmChannelId, payload) => {
    const msg = await api.sendDmMessage(token, dmChannelId, payload);
    const wasDetached = Boolean(get().hasNewerByChannel[dmChannelId]);
    if (wasDetached) {
      await get().jumpToPresent(dmChannelId, token);
    }
    set((state) => {
      const list = state.dmMessagesByChannel[dmChannelId] ?? [];
      const nextList = state.hasNewerByChannel[dmChannelId]
        ? list
        : upsertDmMessageList(list, msg);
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
      const pins = state.dmPinsByChannel[dmChannelId];
      if (!list && !pins) return state;
      return {
        ...(list
          ? {
              dmMessagesByChannel: {
                ...state.dmMessagesByChannel,
                [dmChannelId]: list.map((m) =>
                  m.id === updated.id ? updated : m,
                ),
              },
            }
          : {}),
        ...(pins
          ? {
              dmPinsByChannel: {
                ...state.dmPinsByChannel,
                [dmChannelId]: pins.map((m) =>
                  m.id === updated.id ? updated : m,
                ),
              },
            }
          : {}),
      };
    });
  },

  deleteDmMessage: async (token, dmChannelId, messageId) => {
    await api.deleteDmMessage(token, dmChannelId, messageId);
    set((state) => {
      const list = state.dmMessagesByChannel[dmChannelId];
      const pins = state.dmPinsByChannel[dmChannelId];
      return {
        ...(list
          ? {
              dmMessagesByChannel: {
                ...state.dmMessagesByChannel,
                [dmChannelId]: list.filter((m) => m.id !== messageId),
              },
            }
          : {}),
        ...(pins
          ? {
              dmPinsByChannel: {
                ...state.dmPinsByChannel,
                [dmChannelId]: pins.filter((m) => m.id !== messageId),
              },
            }
          : {}),
      };
    });
  },

  loadDmPins: async (token, dmChannelId) => {
    set((state) => ({
      loadingDmPinsByChannel: {
        ...state.loadingDmPinsByChannel,
        [dmChannelId]: true,
      },
      dmPinsErrorByChannel: {
        ...state.dmPinsErrorByChannel,
        [dmChannelId]: null,
      },
    }));
    try {
      const pins = await api.getDmPins(token, dmChannelId);
      set((state) => ({
        dmPinsByChannel: {
          ...state.dmPinsByChannel,
          [dmChannelId]: sortDmPinsDesc(pins),
        },
      }));
    } catch (err) {
      set((state) => ({
        dmPinsErrorByChannel: {
          ...state.dmPinsErrorByChannel,
          [dmChannelId]: formatVietnameseError(
            err,
            "Không thể tải danh sách tin nhắn đã ghim.",
          ),
        },
      }));
    } finally {
      set((state) => ({
        loadingDmPinsByChannel: {
          ...state.loadingDmPinsByChannel,
          [dmChannelId]: false,
        },
      }));
    }
  },

  pinDmMessage: async (token, dmChannelId, messageId) => {
    try {
      const updated = await api.pinDmMessage(token, dmChannelId, messageId);
      set((state) => {
        const list = state.dmMessagesByChannel[dmChannelId];
        const prevPins = state.dmPinsByChannel[dmChannelId];
        const nextList = list
          ? list.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    pinned_at: updated?.pinned_at ?? new Date().toISOString(),
                    pinned_by: updated?.pinned_by ?? m.pinned_by ?? null,
                  }
                : m,
            )
          : undefined;
        const baseMsg =
          updated && updated.id
            ? updated
            : nextList?.find((m) => m.id === messageId);
        const nextPins = baseMsg
          ? sortDmPinsDesc([
              baseMsg,
              ...(prevPins ?? []).filter((m) => m.id !== messageId),
            ])
          : prevPins;
        return {
          ...(nextList
            ? {
                dmMessagesByChannel: {
                  ...state.dmMessagesByChannel,
                  [dmChannelId]: nextList,
                },
              }
            : {}),
          ...(nextPins
            ? {
                dmPinsByChannel: {
                  ...state.dmPinsByChannel,
                  [dmChannelId]: nextPins,
                },
              }
            : {}),
        };
      });
    } catch (err) {
      throw new Error(formatVietnameseError(err, "Không thể ghim tin nhắn."));
    }
  },

  unpinDmMessage: async (token, dmChannelId, messageId) => {
    try {
      await api.unpinDmMessage(token, dmChannelId, messageId);
      set((state) => {
        const list = state.dmMessagesByChannel[dmChannelId];
        const prevPins = state.dmPinsByChannel[dmChannelId];
        return {
          ...(list
            ? {
                dmMessagesByChannel: {
                  ...state.dmMessagesByChannel,
                  [dmChannelId]: list.map((m) =>
                    m.id === messageId
                      ? { ...m, pinned_at: null, pinned_by: null }
                      : m,
                  ),
                },
              }
            : {}),
          ...(prevPins
            ? {
                dmPinsByChannel: {
                  ...state.dmPinsByChannel,
                  [dmChannelId]: prevPins.filter((m) => m.id !== messageId),
                },
              }
            : {}),
        };
      });
    } catch (err) {
      throw new Error(
        formatVietnameseError(err, "Không thể bỏ ghim tin nhắn."),
      );
    }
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
        const patchPeer = (peer: PublicUserProfile): PublicUserProfile =>
          peer.id === event.user_id
            ? {
                ...peer,
                status: nextStatus,
                ...(nextStatus === "offline" ? { activity: null } : {}),
              }
            : peer;
        set((state) => ({
          friends: state.friends.map((f) =>
            f.peer.id === event.user_id ? { ...f, peer: patchPeer(f.peer) } : f,
          ),
          incomingRequests: state.incomingRequests.map((r) =>
            r.peer.id === event.user_id ? { ...r, peer: patchPeer(r.peer) } : r,
          ),
          outgoingRequests: state.outgoingRequests.map((r) =>
            r.peer.id === event.user_id ? { ...r, peer: patchPeer(r.peer) } : r,
          ),
          dmChannels: state.dmChannels.map((dc) => {
            const nextPeer =
              dc.peer && dc.peer.id === event.user_id
                ? patchPeer(dc.peer)
                : dc.peer;
            const hasMember = dc.members?.some((m) => m.id === event.user_id);
            const nextMembers = hasMember
              ? dc.members.map(patchPeer)
              : dc.members;
            return nextPeer !== dc.peer || nextMembers !== dc.members
              ? { ...dc, peer: nextPeer, members: nextMembers }
              : dc;
          }),
        }));
        break;
      }

      case "user_activity_updated": {
        set((state) => ({
          friends: state.friends.map((f) =>
            f.peer.id === event.user_id
              ? { ...f, peer: { ...f.peer, activity: event.activity } }
              : f,
          ),
          incomingRequests: state.incomingRequests.map((r) =>
            r.peer.id === event.user_id
              ? { ...r, peer: { ...r.peer, activity: event.activity } }
              : r,
          ),
          outgoingRequests: state.outgoingRequests.map((r) =>
            r.peer.id === event.user_id
              ? { ...r, peer: { ...r.peer, activity: event.activity } }
              : r,
          ),
          dmChannels: state.dmChannels.map((dc) => {
            const nextPeer =
              dc.peer && dc.peer.id === event.user_id
                ? { ...dc.peer, activity: event.activity }
                : dc.peer;
            const hasMember = dc.members?.some((m) => m.id === event.user_id);
            const nextMembers = hasMember
              ? dc.members.map((m) =>
                  m.id === event.user_id
                    ? { ...m, activity: event.activity }
                    : m,
                )
              : dc.members;
            return nextPeer !== dc.peer || nextMembers !== dc.members
              ? { ...dc, peer: nextPeer, members: nextMembers }
              : dc;
          }),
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
          dmChannels: state.dmChannels.map((dc) => {
            const nextPeer =
              dc.peer && dc.peer.id === event.user_id
                ? patchProfile(dc.peer, event)
                : dc.peer;
            const hasMember = dc.members?.some((m) => m.id === event.user_id);
            const nextMembers = hasMember
              ? dc.members.map((m) => patchProfile(m, event))
              : dc.members;
            return nextPeer !== dc.peer || nextMembers !== dc.members
              ? { ...dc, peer: nextPeer, members: nextMembers }
              : dc;
          }),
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
              dc.peer?.id === event.blocked_id
            ) {
              return { ...dc, is_blocked_by_me: event.blocked };
            }
            if (
              event.blocked_id === currentUserId &&
              dc.peer?.id === event.blocker_id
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

      case "dm_group_created": {
        get().upsertGroupDmChannel(event.channel);
        break;
      }

      case "dm_group_updated": {
        get().applyGroupDmUpdate(event.channel);
        break;
      }

      case "dm_group_member_removed": {
        get().applyGroupDmMemberRemoved(
          event.dm_channel_id,
          event.user_id,
          currentUserId,
          event.new_owner_id,
        );
        break;
      }

      case "dm_message_created": {
        const { dm_channel_id, message } = event;
        const state = get();
        const isDetachedDm = Boolean(state.hasNewerByChannel[dm_channel_id]);
        const isWindowFocusedAndVisible =
          document.visibilityState === "visible" && document.hasFocus();
        const isViewingThisDm =
          state.isHomeActive &&
          state.activeHomeMode === "dm" &&
          state.activeDmChannelId === dm_channel_id &&
          isWindowFocusedAndVisible;
        const isFromOther =
          currentUserId !== null && message.sender_id !== currentUserId;

        if (isViewingThisDm && !isDetachedDm && isFromOther && token) {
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

        clearTypingTimerForUser(dm_channel_id, message.sender_id);

        set((prev) => {
          const isDetached = Boolean(prev.hasNewerByChannel[dm_channel_id]);
          const prevList = prev.dmMessagesByChannel[dm_channel_id];
          const prevTyping = prev.dmTypingByChannel[dm_channel_id] ?? [];
          const nextChannelTyping = prevTyping.filter(
            (t) => t.user_id !== message.sender_id,
          );
          const ch = prev.dmChannels.find((c) => c.id === dm_channel_id);
          const nextChannels = ch
            ? [
                {
                  ...ch,
                  last_message_at: message.created_at,
                  last_message_preview: buildMessagePreview(message),
                  unread_count:
                    isFromOther && (!isViewingThisDm || isDetached)
                      ? ch.unread_count + 1
                      : 0,
                },
                ...prev.dmChannels.filter((c) => c.id !== dm_channel_id),
              ]
            : prev.dmChannels;

          if (isDetached) {
            return {
              dmChannels: nextChannels,
              detachedNewCountByChannel: {
                ...prev.detachedNewCountByChannel,
                [dm_channel_id]:
                  (prev.detachedNewCountByChannel[dm_channel_id] ?? 0) + 1,
              },
              dmTypingByChannel: {
                ...prev.dmTypingByChannel,
                [dm_channel_id]: nextChannelTyping,
              },
            };
          }

          const nextList = prevList
            ? upsertDmMessageList(prevList, message)
            : [message];
          return {
            dmMessagesByChannel: {
              ...prev.dmMessagesByChannel,
              [dm_channel_id]: nextList,
            },
            dmChannels: nextChannels,
            dmTypingByChannel: {
              ...prev.dmTypingByChannel,
              [dm_channel_id]: nextChannelTyping,
            },
          };
        });

        if (isFromOther && !isViewingThisDm) {
          playNotificationPing();
          const peer =
            (existingChannel?.peer?.id === message.sender_id
              ? existingChannel.peer
              : null) ??
            existingChannel?.members?.find((m) => m.id === message.sender_id) ??
            state.friends.find((f) => f.peer.id === message.sender_id)?.peer;
          const senderName =
            peer?.display_name || peer?.username || "Người dùng";
          const title = existingChannel?.is_group
            ? `${senderName} (${getDmChannelTitle(existingChannel, currentUserId)})`
            : `${senderName} (Tin nhắn riêng)`;
          void sendNativeNotification({
            title,
            body: buildMessagePreview(message),
          });
        }
        break;
      }

      case "dm_message_updated": {
        const { dm_channel_id, message } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          const pins = state.dmPinsByChannel[dm_channel_id];
          if (!list && !pins) return state;
          return {
            ...(list
              ? {
                  dmMessagesByChannel: {
                    ...state.dmMessagesByChannel,
                    [dm_channel_id]: list.map((m) =>
                      m.id === message.id ? message : m,
                    ),
                  },
                }
              : {}),
            ...(pins
              ? {
                  dmPinsByChannel: {
                    ...state.dmPinsByChannel,
                    [dm_channel_id]: pins.map((m) =>
                      m.id === message.id ? message : m,
                    ),
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "dm_message_deleted": {
        const { dm_channel_id, message_id } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          const pins = state.dmPinsByChannel[dm_channel_id];
          if (!list && !pins) return state;
          return {
            ...(list
              ? {
                  dmMessagesByChannel: {
                    ...state.dmMessagesByChannel,
                    [dm_channel_id]: list.filter((m) => m.id !== message_id),
                  },
                }
              : {}),
            ...(pins
              ? {
                  dmPinsByChannel: {
                    ...state.dmPinsByChannel,
                    [dm_channel_id]: pins.filter((m) => m.id !== message_id),
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "dm_message_pin_update": {
        const {
          dm_channel_id,
          message_id,
          is_pinned,
          pinned_at,
          pinned_by,
          message,
        } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          const nextList = list
            ? list.map((m) =>
                m.id === message_id
                  ? {
                      ...m,
                      pinned_at: is_pinned ? pinned_at : null,
                      pinned_by: is_pinned ? pinned_by : null,
                    }
                  : m,
              )
            : undefined;
          const prevPins = state.dmPinsByChannel[dm_channel_id];
          let nextPins = prevPins;
          if (is_pinned) {
            const existing =
              message ??
              nextList?.find((m) => m.id === message_id) ??
              prevPins?.find((m) => m.id === message_id);
            if (existing) {
              const pinnedMsg: DmMessage = {
                ...existing,
                pinned_at: pinned_at ?? existing.pinned_at ?? new Date().toISOString(),
                pinned_by: pinned_by ?? existing.pinned_by ?? null,
              };
              nextPins = sortDmPinsDesc([
                pinnedMsg,
                ...(prevPins ?? []).filter((m) => m.id !== message_id),
              ]);
            }
          } else if (prevPins) {
            nextPins = prevPins.filter((m) => m.id !== message_id);
          }

          return {
            ...(nextList
              ? {
                  dmMessagesByChannel: {
                    ...state.dmMessagesByChannel,
                    [dm_channel_id]: nextList,
                  },
                }
              : {}),
            ...(nextPins !== prevPins
              ? {
                  dmPinsByChannel: {
                    ...state.dmPinsByChannel,
                    [dm_channel_id]: nextPins!,
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "dm_reaction_updated": {
        const { dm_channel_id, message_id, reactions } = event;
        set((state) => {
          const list = state.dmMessagesByChannel[dm_channel_id];
          const pins = state.dmPinsByChannel[dm_channel_id];
          if (!list && !pins) return state;
          return {
            ...(list
              ? {
                  dmMessagesByChannel: {
                    ...state.dmMessagesByChannel,
                    [dm_channel_id]: list.map((m) =>
                      m.id === message_id ? { ...m, reactions } : m,
                    ),
                  },
                }
              : {}),
            ...(pins
              ? {
                  dmPinsByChannel: {
                    ...state.dmPinsByChannel,
                    [dm_channel_id]: pins.map((m) =>
                      m.id === message_id ? { ...m, reactions } : m,
                    ),
                  },
                }
              : {}),
          };
        });
        break;
      }

      case "dm_typing": {
        if (event.user_id === currentUserId) break;
        const { dm_channel_id, user_id, username, display_name } = event;
        clearTypingTimerForUser(dm_channel_id, user_id);
        const timerKey = makeTypingTimerKey(dm_channel_id, user_id);
        const timer = window.setTimeout(() => {
          typingTimers.delete(timerKey);
          set((state) => {
            const list = state.dmTypingByChannel[dm_channel_id];
            if (!list || list.length === 0) return state;
            return {
              dmTypingByChannel: {
                ...state.dmTypingByChannel,
                [dm_channel_id]: list.filter((u) => u.user_id !== user_id),
              },
            };
          });
        }, 4000);
        typingTimers.set(timerKey, timer);

        set((state) => {
          const prev = state.dmTypingByChannel[dm_channel_id] ?? [];
          const idx = prev.findIndex((u) => u.user_id === user_id);
          const nextItem: DmTypingIndicator = { user_id, username, display_name };
          const nextList =
            idx >= 0
              ? prev.map((u, i) => (i === idx ? nextItem : u))
              : [...prev, nextItem];
          return {
            dmTypingByChannel: {
              ...state.dmTypingByChannel,
              [dm_channel_id]: nextList,
            },
          };
        });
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
      const nextDmHasNewer: Record<string, boolean> = {};
      const nextDmDetachedNew: Record<string, number> = {};
      for (const cid of Object.keys(state.dmMessagesByChannel)) {
        if (cid !== keepId) {
          dmHistorySeq.delete(cid);
          dmLoadNewerCooldownUntil.delete(cid);
        }
      }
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
          if (keepId in state.hasNewerByChannel) {
            nextDmHasNewer[keepId] = state.hasNewerByChannel[keepId];
          }
          if (keepId in state.detachedNewCountByChannel) {
            nextDmDetachedNew[keepId] = state.detachedNewCountByChannel[keepId];
          }
        }
      }

      for (const [key, timer] of typingTimers.entries()) {
        if (!keepId || !key.startsWith(`${keepId}:`)) {
          window.clearTimeout(timer);
          typingTimers.delete(key);
        }
      }
      const nextDmTyping =
        keepId && state.dmTypingByChannel[keepId]?.length
          ? { [keepId]: state.dmTypingByChannel[keepId] }
          : {};

      return {
        dmMessagesByChannel: nextDmMessages,
        dmLoadedByChannel: nextDmLoaded,
        dmHasMoreByChannel: nextDmHasMore,
        hasNewerByChannel: nextDmHasNewer,
        loadingNewerByChannel: {},
        detachedNewCountByChannel: nextDmDetachedNew,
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
    dmJumpReqSeq = 0;
    dmScrollNonce = 0;
    dmHistorySeq.clear();
    dmLoadNewerCooldownUntil.clear();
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
      hasNewerByChannel: {},
      loadingNewerByChannel: {},
      detachedNewCountByChannel: {},
      dmJumpNotice: null,
      dmScrollTarget: null,
      dmPresentScrollTarget: null,
      loadingDmMessagesChannelId: null,
      dmPinsByChannel: {},
      loadingDmPinsByChannel: {},
      dmPinsErrorByChannel: {},
      dmTypingByChannel: {},
    });
  },
}));

export function jumpToDmMessage(
  dmChannelId: string,
  messageId: string,
  token?: string | null,
): Promise<boolean> {
  return useSocialStore
    .getState()
    .jumpToDmMessage(dmChannelId, messageId, token);
}
