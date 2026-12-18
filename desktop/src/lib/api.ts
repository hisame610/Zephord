import { formatVietnameseError } from "./errorMessages";
import type {
  ActiveDmCall,
  Attachment,
  AuthResponse,
  Channel,
  ChannelKind,
  ChannelPermissionOverwrite,
  ChannelReadStateResponse,
  ChannelUnreadStateItem,
  DmCallTokenResponse,
  DmChannel,
  DmMessage,
  DmMessageSearchItem,
  FriendsOverviewResponse,
  FriendshipItem,
  GifSearchResponse,
  InboxNotification,
  Invite,
  Message,
  MessageReactionSummary,
  MessageSearchResponse,
  MyServerEmoji,
  OtpActionResponse,
  PublicUserProfile,
  QrInitResponse,
  QrScanResponse,
  QrStatusResponse,
  Role,
  SearchHasFilter,
  ServerBan,
  ServerEmoji,
  ServerMember,
  ServerMessageSearchItem,
  ServerSound,
  ServerWithChannels,
  UpdateProfilePayload,
  User,
  VoiceTokenResponse,
} from "../types/api";

const rawApiUrl = (import.meta.env.VITE_API_URL ?? "").trim();
const rawWsUrl = (import.meta.env.VITE_WS_URL ?? "").trim();
const rawWebUrl = (import.meta.env.VITE_WEB_URL ?? "").trim();

export const API_BASE_URL = (rawApiUrl || "http://127.0.0.1:3000").replace(
  /\/+$/,
  "",
);

export const WS_BASE_URL = (
  rawWsUrl ||
  (rawApiUrl
    ? `${API_BASE_URL.replace(/^http/i, "ws")}/ws`
    : "ws://127.0.0.1:3000/ws")
).replace(/\/+$/, "");

export const WEB_BASE_URL = (
  rawWebUrl ||
  (typeof window !== "undefined"
    ? window.location.origin
    : "https://zephord.onrender.com")
).replace(/\/+$/, "");

console.info("[Zephord] API:", API_BASE_URL, "| WS:", WS_BASE_URL);

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (
    options.body !== undefined &&
    !(options.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers,
    });
  } catch (err) {
    throw new Error(
      formatVietnameseError(
        err,
        "Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng hoặc thử lại sau.",
      ),
    );
  }

  if (!response.ok) {
    let rawMessage = `HTTP ${response.status}`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data?.error) {
        rawMessage = data.error;
      }
    } catch {
      // Fallback to status text if error body is not JSON
    }
    const localized = formatVietnameseError({
      status: response.status,
      message: rawMessage,
    });
    throw new ApiError(response.status, localized);
  }

  return (await response.json()) as T;
}

export const api = {
  register(payload: {
    username: string;
    email: string;
    password: string;
    display_name?: string;
  }): Promise<AuthResponse> {
    return request<AuthResponse>("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  requestRegisterOtp(payload: {
    username: string;
    email: string;
    password: string;
    display_name?: string;
  }): Promise<OtpActionResponse> {
    return request<OtpActionResponse>("/api/v1/auth/register/request-otp", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  verifyRegisterOtp(payload: {
    email: string;
    code: string;
  }): Promise<AuthResponse> {
    return request<AuthResponse>("/api/v1/auth/register/verify-otp", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  resendRegisterOtp(payload: { email: string }): Promise<OtpActionResponse> {
    return request<OtpActionResponse>("/api/v1/auth/register/resend-otp", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  login(payload: { identifier: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  me(token: string): Promise<User> {
    return request<User>("/api/v1/auth/me", { method: "GET" }, token);
  },

  initQrLogin(): Promise<QrInitResponse> {
    return request<QrInitResponse>("/api/v1/auth/qr/init", {
      method: "POST",
    });
  },

  getQrLoginStatus(ticket: string): Promise<QrStatusResponse> {
    return request<QrStatusResponse>(
      `/api/v1/auth/qr/status/${encodeURIComponent(ticket)}`,
      { method: "GET" },
    );
  },

  scanQrLogin(token: string, ticket: string): Promise<QrScanResponse> {
    return request<QrScanResponse>(
      `/api/v1/auth/qr/scan/${encodeURIComponent(ticket)}`,
      { method: "POST" },
      token,
    );
  },

  approveQrLogin(token: string, ticket: string): Promise<{ status: string }> {
    return request<{ status: string }>(
      `/api/v1/auth/qr/approve/${encodeURIComponent(ticket)}`,
      { method: "POST" },
      token,
    );
  },

  cancelQrLogin(token: string, ticket: string): Promise<{ status: string }> {
    return request<{ status: string }>(
      `/api/v1/auth/qr/cancel/${encodeURIComponent(ticket)}`,
      { method: "POST" },
      token,
    );
  },

  getUserProfile(token: string, userId: string): Promise<PublicUserProfile> {
    return request<PublicUserProfile>(
      `/api/v1/users/${encodeURIComponent(userId)}/profile`,
      { method: "GET" },
      token,
    );
  },

  updateProfile(token: string, payload: UpdateProfilePayload): Promise<User> {
    return request<User>(
      "/api/v1/users/me",
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  uploadBanner(token: string, file: File): Promise<User> {
    const formData = new FormData();
    formData.append("file", file);
    return request<User>(
      "/api/v1/users/me/banner",
      {
        method: "POST",
        body: formData,
      },
      token,
    );
  },

  changePassword(
    token: string,
    payload: { current_password: string; new_password: string },
  ): Promise<{ message: string }> {
    return request<{ message: string }>(
      "/api/v1/users/me/change-password",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  changeUsername(
    token: string,
    payload: { new_username: string; current_password: string },
  ): Promise<{ user: User; token: string }> {
    return request<{ user: User; token: string }>(
      "/api/v1/users/me/username",
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  deleteAccount(
    token: string,
    payload: { current_password: string; confirm_username: string },
  ): Promise<{ message: string }> {
    return request<{ message: string }>(
      "/api/v1/users/me/delete",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  uploadFile(token: string, file: File): Promise<Attachment> {
    const formData = new FormData();
    formData.append("file", file);
    return request<Attachment>(
      "/api/v1/uploads",
      {
        method: "POST",
        body: formData,
      },
      token,
    );
  },

  listServers(token: string): Promise<ServerWithChannels[]> {
    return request<ServerWithChannels[]>(
      "/api/v1/servers",
      { method: "GET" },
      token,
    );
  },

  listServerMembers(token: string, serverId: string): Promise<ServerMember[]> {
    return request<ServerMember[]>(
      `/api/v1/servers/${serverId}/members`,
      { method: "GET" },
      token,
    );
  },

  createServer(
    token: string,
    payload: { name: string; icon_url?: string | null },
  ): Promise<ServerWithChannels> {
    return request<ServerWithChannels>(
      "/api/v1/servers",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  createChannel(
    token: string,
    serverId: string,
    payload: { name: string; kind: ChannelKind },
  ): Promise<Channel> {
    return request<Channel>(
      `/api/v1/servers/${serverId}/channels`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  getServerInvite(token: string, serverId: string): Promise<Invite> {
    return request<Invite>(
      `/api/v1/servers/${serverId}/invites`,
      { method: "GET" },
      token,
    );
  },

  createInvite(
    token: string,
    serverId: string,
    payload: { max_uses?: number; expires_in_hours?: number } = {},
  ): Promise<Invite> {
    return request<Invite>(
      `/api/v1/servers/${serverId}/invites`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  joinInvite(token: string, code: string): Promise<ServerWithChannels> {
    return request<ServerWithChannels>(
      `/api/v1/invites/${encodeURIComponent(code)}/join`,
      { method: "POST" },
      token,
    );
  },

  getMessages(
    token: string,
    channelId: string,
    params?: { limit?: number; before?: string },
  ): Promise<Message[]> {
    const search = new URLSearchParams();
    search.set("limit", String(params?.limit ?? 50));
    if (params?.before) {
      search.set("before", params.before);
    }
    return request<Message[]>(
      `/api/v1/channels/${channelId}/messages?${search.toString()}`,
      { method: "GET" },
      token,
    );
  },

  listPins(token: string, channelId: string): Promise<Message[]> {
    return request<Message[]>(
      `/api/v1/channels/${channelId}/pins`,
      { method: "GET" },
      token,
    );
  },

  pinMessage(
    token: string,
    channelId: string,
    messageId: string,
  ): Promise<Message> {
    return request<Message>(
      `/api/v1/channels/${channelId}/pins/${messageId}`,
      { method: "PUT" },
      token,
    );
  },

  unpinMessage(
    token: string,
    channelId: string,
    messageId: string,
  ): Promise<Message> {
    return request<Message>(
      `/api/v1/channels/${channelId}/pins/${messageId}`,
      { method: "DELETE" },
      token,
    );
  },

  markChannelRead(
    token: string,
    channelId: string,
  ): Promise<ChannelReadStateResponse> {
    return request<ChannelReadStateResponse>(
      `/api/v1/channels/${channelId}/read`,
      { method: "POST" },
      token,
    );
  },

  getReadStates(token: string): Promise<ChannelUnreadStateItem[]> {
    return request<ChannelUnreadStateItem[]>(
      "/api/v1/read-states",
      { method: "GET" },
      token,
    );
  },

  markServerRead(
    token: string,
    serverId: string,
  ): Promise<{ server_id: string; marked_read: boolean }> {
    return request<{ server_id: string; marked_read: boolean }>(
      `/api/v1/servers/${serverId}/read`,
      { method: "POST" },
      token,
    );
  },

  getInbox(token: string, unreadOnly = false): Promise<InboxNotification[]> {
    const query = unreadOnly ? "?unread_only=true" : "";
    return request<InboxNotification[]>(
      `/api/v1/inbox${query}`,
      { method: "GET" },
      token,
    );
  },

  markInboxItemRead(
    token: string,
    notificationId: string,
  ): Promise<{ id: string; is_read: boolean }> {
    return request<{ id: string; is_read: boolean }>(
      `/api/v1/inbox/${notificationId}/read`,
      { method: "POST" },
      token,
    );
  },

  markAllInboxRead(token: string): Promise<{ updated_count: number }> {
    return request<{ updated_count: number }>(
      "/api/v1/inbox/read-all",
      { method: "POST" },
      token,
    );
  },

  updateChannelNotification(
    token: string,
    channelId: string,
    muted: boolean,
  ): Promise<ChannelReadStateResponse> {
    return request<ChannelReadStateResponse>(
      `/api/v1/channels/${channelId}/notification`,
      {
        method: "PATCH",
        body: JSON.stringify({ muted }),
      },
      token,
    );
  },

  createVoiceToken(
    token: string,
    channelId: string,
  ): Promise<VoiceTokenResponse> {
    return request<VoiceTokenResponse>(
      `/api/v1/channels/${channelId}/voice-token`,
      { method: "POST" },
      token,
    );
  },

  createScreenToken(
    token: string,
    channelId: string,
  ): Promise<VoiceTokenResponse> {
    return request<VoiceTokenResponse>(
      "/api/v1/voice/screen-token",
      {
        method: "POST",
        body: JSON.stringify({ channel_id: channelId }),
      },
      token,
    );
  },

  listRoles(token: string, serverId: string): Promise<Role[]> {
    return request<Role[]>(`/api/v1/servers/${serverId}/roles`, {}, token);
  },

  createRole(
    token: string,
    serverId: string,
    payload: {
      name: string;
      color?: string | null;
      permissions?: number;
      position?: number;
      hoist?: boolean;
    },
  ): Promise<Role> {
    return request<Role>(
      `/api/v1/servers/${serverId}/roles`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  updateRole(
    token: string,
    serverId: string,
    roleId: string,
    payload: {
      name?: string;
      color?: string | null;
      clear_color?: boolean;
      permissions?: number;
      position?: number;
      hoist?: boolean;
    },
  ): Promise<Role> {
    return request<Role>(
      `/api/v1/servers/${serverId}/roles/${roleId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  reorderRoles(
    token: string,
    serverId: string,
    roleIds: string[],
  ): Promise<Role[]> {
    return request<Role[]>(
      `/api/v1/servers/${serverId}/roles/reorder`,
      {
        method: "PATCH",
        body: JSON.stringify({ role_ids: roleIds }),
      },
      token,
    );
  },

  deleteRole(
    token: string,
    serverId: string,
    roleId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(
      `/api/v1/servers/${serverId}/roles/${roleId}`,
      { method: "DELETE" },
      token,
    );
  },

  setMemberRoles(
    token: string,
    serverId: string,
    userId: string,
    roleIds: string[],
  ): Promise<ServerMember> {
    return request<ServerMember>(
      `/api/v1/servers/${serverId}/members/${userId}/roles`,
      {
        method: "PUT",
        body: JSON.stringify({ role_ids: roleIds }),
      },
      token,
    );
  },

  listChannelOverwrites(
    token: string,
    channelId: string,
  ): Promise<ChannelPermissionOverwrite[]> {
    return request<ChannelPermissionOverwrite[]>(
      `/api/v1/channels/${channelId}/overwrites`,
      {},
      token,
    );
  },

  listServerOverwrites(
    token: string,
    serverId: string,
  ): Promise<ChannelPermissionOverwrite[]> {
    return request<ChannelPermissionOverwrite[]>(
      `/api/v1/servers/${serverId}/overwrites`,
      {},
      token,
    );
  },

  upsertChannelOverwrite(
    token: string,
    channelId: string,
    roleId: string,
    payload: { allow_bits: number; deny_bits: number },
  ): Promise<ChannelPermissionOverwrite> {
    return request<ChannelPermissionOverwrite>(
      `/api/v1/channels/${channelId}/overwrites/${roleId}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  kickMember(
    token: string,
    serverId: string,
    userId: string,
    reason?: string | null,
  ): Promise<{ kicked: boolean; user_id: string }> {
    return request<{ kicked: boolean; user_id: string }>(
      `/api/v1/servers/${serverId}/members/${userId}/kick`,
      {
        method: "POST",
        body: JSON.stringify({ reason: reason ?? null }),
      },
      token,
    );
  },

  listBans(token: string, serverId: string): Promise<ServerBan[]> {
    return request<ServerBan[]>(`/api/v1/servers/${serverId}/bans`, {}, token);
  },

  banMember(
    token: string,
    serverId: string,
    userId: string,
    reason?: string | null,
  ): Promise<{ banned: boolean; user_id: string }> {
    return request<{ banned: boolean; user_id: string }>(
      `/api/v1/servers/${serverId}/bans/${userId}`,
      {
        method: "POST",
        body: JSON.stringify({ reason: reason ?? null }),
      },
      token,
    );
  },

  unbanMember(
    token: string,
    serverId: string,
    userId: string,
  ): Promise<{ unbanned: boolean; user_id: string }> {
    return request<{ unbanned: boolean; user_id: string }>(
      `/api/v1/servers/${serverId}/bans/${userId}`,
      { method: "DELETE" },
      token,
    );
  },

  timeoutMember(
    token: string,
    serverId: string,
    userId: string,
    durationSeconds: number | null,
  ): Promise<ServerMember> {
    return request<ServerMember>(
      `/api/v1/servers/${serverId}/members/${userId}/timeout`,
      {
        method: "PATCH",
        body: JSON.stringify({ duration_seconds: durationSeconds }),
      },
      token,
    );
  },

  voiceModeration(
    token: string,
    serverId: string,
    userId: string,
    payload: {
      server_muted?: boolean;
      server_deafened?: boolean;
      move_to_channel_id?: string | null;
    },
  ): Promise<ServerMember> {
    return request<ServerMember>(
      `/api/v1/servers/${serverId}/members/${userId}/voice-moderation`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  listSounds(token: string, serverId: string): Promise<ServerSound[]> {
    return request<ServerSound[]>(
      `/api/v1/servers/${serverId}/sounds`,
      {},
      token,
    );
  },

  uploadSound(
    token: string,
    serverId: string,
    payload: { name: string; emoji?: string; file: File },
  ): Promise<ServerSound> {
    const formData = new FormData();
    formData.append("name", payload.name);
    if (payload.emoji?.trim()) {
      formData.append("emoji", payload.emoji.trim());
    }
    formData.append("file", payload.file);
    return request<ServerSound>(
      `/api/v1/servers/${serverId}/sounds`,
      {
        method: "POST",
        body: formData,
      },
      token,
    );
  },

  deleteSound(
    token: string,
    serverId: string,
    soundId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(
      `/api/v1/servers/${serverId}/sounds/${soundId}`,
      { method: "DELETE" },
      token,
    );
  },

  // --- Server Emojis ---
  listMyEmojis(token: string): Promise<MyServerEmoji[]> {
    return request<MyServerEmoji[]>("/api/v1/emojis/mine", {}, token);
  },

  listServerEmojis(token: string, serverId: string): Promise<ServerEmoji[]> {
    return request<ServerEmoji[]>(
      `/api/v1/servers/${serverId}/emojis`,
      {},
      token,
    );
  },

  uploadServerEmoji(
    token: string,
    serverId: string,
    name: string,
    file: File,
  ): Promise<ServerEmoji> {
    const formData = new FormData();
    formData.append("name", name.trim());
    formData.append("file", file);
    return request<ServerEmoji>(
      `/api/v1/servers/${serverId}/emojis`,
      {
        method: "POST",
        body: formData,
      },
      token,
    );
  },

  deleteServerEmoji(
    token: string,
    serverId: string,
    emojiId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(
      `/api/v1/servers/${serverId}/emojis/${emojiId}`,
      { method: "DELETE" },
      token,
    );
  },

  // --- Friends & Blocks ---
  getFriends(token: string): Promise<FriendsOverviewResponse> {
    return request<FriendsOverviewResponse>("/api/v1/friends", {}, token);
  },

  sendFriendRequest(
    token: string,
    payload: { username?: string; target_user_id?: string },
  ): Promise<FriendshipItem> {
    return request<FriendshipItem>(
      "/api/v1/friends/request",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  acceptFriendRequest(
    token: string,
    friendshipId: string,
  ): Promise<FriendshipItem> {
    return request<FriendshipItem>(
      `/api/v1/friends/${friendshipId}/accept`,
      { method: "POST" },
      token,
    );
  },

  removeFriend(token: string, targetUserId: string): Promise<void> {
    return request<void>(
      `/api/v1/friends/${targetUserId}`,
      { method: "DELETE" },
      token,
    );
  },

  blockUser(
    token: string,
    targetUserId: string,
  ): Promise<{ blocked: boolean; blocked_id: string }> {
    return request<{ blocked: boolean; blocked_id: string }>(
      `/api/v1/users/${targetUserId}/block`,
      { method: "POST" },
      token,
    );
  },

  unblockUser(token: string, targetUserId: string): Promise<void> {
    return request<void>(
      `/api/v1/users/${targetUserId}/block`,
      { method: "DELETE" },
      token,
    );
  },

  // --- Direct Messages & 1-1 Calls ---
  listDmChannels(token: string): Promise<DmChannel[]> {
    return request<DmChannel[]>("/api/v1/dms", {}, token);
  },

  getOrCreateDmChannel(
    token: string,
    targetUserId: string,
  ): Promise<DmChannel> {
    return request<DmChannel>(
      "/api/v1/dms",
      {
        method: "POST",
        body: JSON.stringify({ target_user_id: targetUserId }),
      },
      token,
    );
  },

  getDmMessages(
    token: string,
    dmChannelId: string,
    params?: { limit?: number; before?: string },
  ): Promise<DmMessage[]> {
    const query = new URLSearchParams();
    if (params?.limit) query.set("limit", String(params.limit));
    if (params?.before) query.set("before", params.before);
    const qs = query.toString();
    return request<DmMessage[]>(
      `/api/v1/dms/${dmChannelId}/messages${qs ? `?${qs}` : ""}`,
      {},
      token,
    );
  },

  sendDmMessage(
    token: string,
    dmChannelId: string,
    payload: {
      content: string;
      reply_to_id?: string | null;
      attachment_ids?: string[];
      attachment_url?: string | null;
      attachment_name?: string | null;
      attachment_type?: string | null;
    },
  ): Promise<DmMessage> {
    return request<DmMessage>(
      `/api/v1/dms/${dmChannelId}/messages`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  editDmMessage(
    token: string,
    dmChannelId: string,
    messageId: string,
    content: string,
  ): Promise<DmMessage> {
    return request<DmMessage>(
      `/api/v1/dms/${dmChannelId}/messages/${messageId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ content }),
      },
      token,
    );
  },

  deleteDmMessage(
    token: string,
    dmChannelId: string,
    messageId: string,
  ): Promise<void> {
    return request<void>(
      `/api/v1/dms/${dmChannelId}/messages/${messageId}`,
      { method: "DELETE" },
      token,
    );
  },

  toggleDmReaction(
    token: string,
    dmChannelId: string,
    messageId: string,
    emoji: string,
  ): Promise<MessageReactionSummary[]> {
    return request<MessageReactionSummary[]>(
      `/api/v1/dms/${dmChannelId}/messages/${messageId}/reactions`,
      {
        method: "POST",
        body: JSON.stringify({ emoji }),
      },
      token,
    );
  },

  markDmRead(token: string, dmChannelId: string): Promise<void> {
    return request<void>(
      `/api/v1/dms/${dmChannelId}/read`,
      { method: "POST" },
      token,
    );
  },

  sendDmTyping(token: string, dmChannelId: string): Promise<void> {
    return request<void>(
      `/api/v1/dms/${dmChannelId}/typing`,
      { method: "POST" },
      token,
    );
  },

  startDmCall(token: string, dmChannelId: string): Promise<ActiveDmCall> {
    return request<ActiveDmCall>(
      `/api/v1/dms/${dmChannelId}/call/start`,
      { method: "POST" },
      token,
    );
  },

  acceptDmCall(token: string, dmChannelId: string): Promise<ActiveDmCall> {
    return request<ActiveDmCall>(
      `/api/v1/dms/${dmChannelId}/call/accept`,
      { method: "POST" },
      token,
    );
  },

  declineDmCall(token: string, dmChannelId: string): Promise<void> {
    return request<void>(
      `/api/v1/dms/${dmChannelId}/call/decline`,
      { method: "POST" },
      token,
    );
  },

  endDmCall(token: string, dmChannelId: string): Promise<void> {
    return request<void>(
      `/api/v1/dms/${dmChannelId}/call/end`,
      { method: "POST" },
      token,
    );
  },

  getDmCallState(
    token: string,
    dmChannelId: string,
  ): Promise<{ active_call: ActiveDmCall | null }> {
    return request<{ active_call: ActiveDmCall | null }>(
      `/api/v1/dms/${dmChannelId}/call/state`,
      {},
      token,
    );
  },

  createDmCallToken(
    token: string,
    dmChannelId: string,
    isScreenShare = false,
  ): Promise<DmCallTokenResponse> {
    return request<DmCallTokenResponse>(
      `/api/v1/dms/${dmChannelId}/call/token`,
      {
        method: "POST",
        body: JSON.stringify({ is_screen_share: isScreenShare }),
      },
      token,
    );
  },

  searchServerMessages(
    token: string,
    serverId: string,
    params: {
      q?: string;
      channel_id?: string;
      author_id?: string;
      has?: SearchHasFilter;
      limit?: number;
      offset?: number;
    },
  ): Promise<MessageSearchResponse<ServerMessageSearchItem>> {
    const query = new URLSearchParams();
    if (params.q?.trim()) query.set("q", params.q.trim());
    if (params.channel_id) query.set("channel_id", params.channel_id);
    if (params.author_id) query.set("author_id", params.author_id);
    if (params.has) query.set("has", params.has);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    return request<MessageSearchResponse<ServerMessageSearchItem>>(
      `/api/v1/servers/${serverId}/messages/search?${query.toString()}`,
      { method: "GET" },
      token,
    );
  },

  searchDmMessages(
    token: string,
    dmChannelId: string,
    params: {
      q?: string;
      author_id?: string;
      has?: SearchHasFilter;
      limit?: number;
      offset?: number;
    },
  ): Promise<MessageSearchResponse<DmMessageSearchItem>> {
    const query = new URLSearchParams();
    if (params.q?.trim()) query.set("q", params.q.trim());
    if (params.author_id) query.set("author_id", params.author_id);
    if (params.has) query.set("has", params.has);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    return request<MessageSearchResponse<DmMessageSearchItem>>(
      `/api/v1/dms/${dmChannelId}/messages/search?${query.toString()}`,
      { method: "GET" },
      token,
    );
  },

  trendingGifs(token: string): Promise<GifSearchResponse> {
    return request<GifSearchResponse>(
      "/api/v1/gifs/trending",
      { method: "GET" },
      token,
    );
  },

  searchGifs(token: string, q: string): Promise<GifSearchResponse> {
    const query = new URLSearchParams();
    if (q.trim()) query.set("q", q.trim());
    return request<GifSearchResponse>(
      `/api/v1/gifs/search?${query.toString()}`,
      { method: "GET" },
      token,
    );
  },
};
