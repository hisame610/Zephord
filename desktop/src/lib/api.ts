import { formatVietnameseError } from "./errorMessages";
import type {
  ActiveDmCall,
  Attachment,
  AuthResponse,
  CategoryPositionItem,
  Channel,
  ChannelCategory,
  ChannelKind,
  ChannelPermissionOverwrite,
  ChannelReadStateResponse,
  ChannelReorderItem,
  ChannelUnreadStateItem,
  DeleteRoleMenuResponse,
  DeleteServerEventResponse,
  DmCallTokenResponse,
  DmChannel,
  DmMessage,
  DmMessageSearchItem,
  FriendsOverviewResponse,
  FriendshipItem,
  GifSearchResponse,
  AuditLogCategory,
  AuditLogsResponse,
  InboxNotification,
  Invite,
  Message,
  MessagePaginationParams,
  MessageReactionSummary,
  MessageSearchResponse,
  MyServerEmoji,
  OtpActionResponse,
  PollVoteResponse,
  PublicUserProfile,
  QrInitResponse,
  QrScanResponse,
  QrStatusResponse,
  RemoveGroupDmMemberResponse,
  Role,
  RoleMenuItemInput,
  RoleMenuResponse,
  RoleMenuSelectionMode,
  SearchHasFilter,
  ServerBan,
  ServerEmoji,
  ServerEventResponse,
  ServerEventRsvpStatusResponse,
  ServerEventRsvpUser,
  ServerEventStatus,
  ServerInviteDetail,
  ServerMember,
  ServerMessageSearchItem,
  ServerSound,
  ServerSummary,
  ServerWithChannels,
  ThreadMessageResponse,
  ThreadResponse,
  ToggleSelfRoleResponse,
  UpdateProfilePayload,
  User,
  VoiceTokenResponse,
} from "../types/api";

const rawApiUrl = (import.meta.env.VITE_API_URL ?? "").trim();
const rawWsUrl = (import.meta.env.VITE_WS_URL ?? "").trim();
const rawWebUrl = (import.meta.env.VITE_WEB_URL ?? "").trim();

export type { PollVoteResponse };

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
  retryAfterSecs?: number;

  constructor(status: number, message: string, retryAfterSecs?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterSecs = retryAfterSecs;
  }
}

export const SESSION_EXPIRED_MESSAGE =
  "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.";

type UnauthorizedHandler = (message: string) => void | Promise<void>;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let isHandlingUnauthorized = false;
let lastHandledUnauthorizedToken: string | null = null;

export function registerUnauthorizedHandler(
  handler: UnauthorizedHandler | null,
): void {
  unauthorizedHandler = handler;
}

export function resetUnauthorizedGuard(): void {
  isHandlingUnauthorized = false;
  lastHandledUnauthorizedToken = null;
}

function isExcludedAuthEndpoint(path: string): boolean {
  return (
    /^\/api\/v1\/auth\/(?:login|register|forgot-password)(?:\/|$|\?)/.test(
      path,
    ) || /^\/api\/v1\/servers\/[^/]+\/transfer-ownership(?:\/|$|\?)/.test(path)
  );
}

function triggerUnauthorizedOnce(token: string): void {
  if (!unauthorizedHandler) return;
  if (isHandlingUnauthorized || lastHandledUnauthorizedToken === token) {
    return;
  }
  isHandlingUnauthorized = true;
  lastHandledUnauthorizedToken = token;
  Promise.resolve(unauthorizedHandler(SESSION_EXPIRED_MESSAGE))
    .catch((err) => {
      console.warn("Unauthorized handler error:", err);
    })
    .finally(() => {
      isHandlingUnauthorized = false;
    });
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
    let retryAfterSecs: number | undefined;
    try {
      const errText = await response.text();
      if (errText.trim()) {
        const data = JSON.parse(errText) as {
          error?: string;
          retry_after_secs?: number;
        };
        if (data?.error) {
          rawMessage = data.error;
        }
        if (
          typeof data?.retry_after_secs === "number" &&
          Number.isFinite(data.retry_after_secs) &&
          data.retry_after_secs > 0
        ) {
          retryAfterSecs = Math.ceil(data.retry_after_secs);
        }
      }
    } catch {
      // Fallback to status text if error body is not JSON
    }

    if (
      response.status === 401 &&
      Boolean(token) &&
      !isExcludedAuthEndpoint(path)
    ) {
      triggerUnauthorizedOnce(token as string);
      throw new ApiError(401, SESSION_EXPIRED_MESSAGE);
    }

    const localized = formatVietnameseError({
      status: response.status,
      message: rawMessage,
    });
    throw new ApiError(response.status, localized, retryAfterSecs);
  }

  if (
    response.status === 204 ||
    response.headers.get("content-length") === "0"
  ) {
    return undefined as T;
  }

  const rawBody = await response.text();
  if (!rawBody.trim()) {
    return undefined as T;
  }

  return JSON.parse(rawBody) as T;
}

function buildMessagePaginationQuery(
  params?: MessagePaginationParams,
): string {
  const search = new URLSearchParams();
  const rawLimit = params?.limit ?? 50;
  const clampedLimit = Math.min(50, Math.max(1, Math.trunc(rawLimit)));
  search.set("limit", String(clampedLimit));

  const around = params?.around?.trim();
  const after = params?.after?.trim();
  const before = params?.before?.trim();
  const cursorCount =
    Number(Boolean(around)) + Number(Boolean(after)) + Number(Boolean(before));
  if (cursorCount > 1) {
    throw new Error(
      "Chỉ được truyền tối đa một trong các tham số phân trang: before, after hoặc around.",
    );
  }

  if (around) {
    search.set("around", around);
  } else if (after) {
    search.set("after", after);
  } else if (before) {
    search.set("before", before);
  }

  return search.toString();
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

  forgotPasswordRequestOtp(payload: {
    email: string;
  }): Promise<OtpActionResponse> {
    return request<OtpActionResponse>(
      "/api/v1/auth/forgot-password/request-otp",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  forgotPasswordReset(payload: {
    email: string;
    otp: string;
    new_password: string;
  }): Promise<{ message: string }> {
    return request<{ message: string }>("/api/v1/auth/forgot-password/reset", {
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
  ): Promise<{ message: string; token?: string }> {
    return request<{ message: string; token?: string }>(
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

  updateServer(
    token: string,
    serverId: string,
    payload: {
      name?: string;
      icon_url?: string | null;
      clear_icon?: boolean;
    },
  ): Promise<ServerSummary> {
    return request<ServerSummary>(
      `/api/v1/servers/${serverId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  uploadServerIcon(
    token: string,
    serverId: string,
    file: File,
  ): Promise<{ icon_url: string }> {
    const formData = new FormData();
    formData.append("file", file);
    return request<{ icon_url: string }>(
      `/api/v1/servers/${serverId}/icon`,
      {
        method: "POST",
        body: formData,
      },
      token,
    );
  },

  leaveServer(
    token: string,
    serverId: string,
  ): Promise<{ left: boolean; server_id: string }> {
    return request<{ left: boolean; server_id: string }>(
      `/api/v1/servers/${serverId}/leave`,
      { method: "POST" },
      token,
    );
  },

  deleteServer(
    token: string,
    serverId: string,
    confirmName: string,
  ): Promise<{ deleted: boolean; server_id: string }> {
    return request<{ deleted: boolean; server_id: string }>(
      `/api/v1/servers/${serverId}`,
      {
        method: "DELETE",
        body: JSON.stringify({ confirm_name: confirmName }),
      },
      token,
    );
  },

  createChannel(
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

  updateChannel(
    token: string,
    channelId: string,
    payload: {
      name?: string;
      topic?: string | null;
      category_id?: string | null;
      slowmode_seconds?: number;
    },
  ): Promise<Channel> {
    return request<Channel>(
      `/api/v1/channels/${channelId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  deleteChannel(
    token: string,
    channelId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(
      `/api/v1/channels/${channelId}`,
      { method: "DELETE" },
      token,
    );
  },

  getCategories(
    token: string,
    serverId: string,
  ): Promise<ChannelCategory[]> {
    return request<ChannelCategory[]>(
      `/api/v1/servers/${serverId}/categories`,
      { method: "GET" },
      token,
    );
  },

  createCategory(
    token: string,
    serverId: string,
    name: string,
  ): Promise<ChannelCategory> {
    return request<ChannelCategory>(
      `/api/v1/servers/${serverId}/categories`,
      {
        method: "POST",
        body: JSON.stringify({ name }),
      },
      token,
    );
  },

  updateCategory(
    token: string,
    serverId: string,
    categoryId: string,
    name: string,
  ): Promise<ChannelCategory> {
    return request<ChannelCategory>(
      `/api/v1/servers/${serverId}/categories/${categoryId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name }),
      },
      token,
    );
  },

  deleteCategory(
    token: string,
    serverId: string,
    categoryId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(
      `/api/v1/servers/${serverId}/categories/${categoryId}`,
      { method: "DELETE" },
      token,
    );
  },

  reorderChannels(
    token: string,
    serverId: string,
    payload: {
      categories?: CategoryPositionItem[];
      channels?: ChannelReorderItem[];
    },
  ): Promise<{
    categories: CategoryPositionItem[];
    channels: ChannelReorderItem[];
  }> {
    return request<{
      categories: CategoryPositionItem[];
      channels: ChannelReorderItem[];
    }>(
      `/api/v1/servers/${serverId}/channels/reorder`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  getServerInvite(token: string, serverId: string): Promise<Invite> {
    return request<Invite>(
      `/api/v1/servers/${serverId}/invites`,
      {
        method: "POST",
        body: JSON.stringify({}),
      },
      token,
    );
  },

  createInvite(
    token: string,
    serverId: string,
    payload: {
      max_uses?: number | null;
      expires_in_hours?: number | null;
      force_new?: boolean;
    } = {},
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

  listServerInvites(
    token: string,
    serverId: string,
  ): Promise<ServerInviteDetail[]> {
    return request<ServerInviteDetail[]>(
      `/api/v1/servers/${serverId}/invites`,
      { method: "GET" },
      token,
    );
  },

  revokeServerInvite(
    token: string,
    serverId: string,
    code: string,
  ): Promise<{ deleted: boolean; code: string }> {
    return request<{ deleted: boolean; code: string }>(
      `/api/v1/servers/${serverId}/invites/${encodeURIComponent(code)}`,
      { method: "DELETE" },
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
    params?: MessagePaginationParams,
  ): Promise<Message[]> {
    const qs = buildMessagePaginationQuery(params);
    return request<Message[]>(
      `/api/v1/channels/${channelId}/messages?${qs}`,
      { method: "GET" },
      token,
    );
  },

  getChannelMessages(
    token: string,
    channelId: string,
    params?: MessagePaginationParams,
  ): Promise<Message[]> {
    return this.getMessages(token, channelId, params);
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
  listAuditLogs(
    token: string,
    serverId: string,
    options?: {
      category?: AuditLogCategory;
      before?: string | null;
      limit?: number;
    },
  ): Promise<AuditLogsResponse> {
    const params = new URLSearchParams();
    if (options?.category && options.category !== "all") {
      params.set("category", options.category);
    }
    if (options?.before) {
      params.set("before", options.before);
    }
    if (options?.limit) {
      params.set("limit", String(options.limit));
    }
    const qs = params.toString();
    return request<AuditLogsResponse>(
      `/api/v1/servers/${serverId}/audit-logs${qs ? `?${qs}` : ""}`,
      {},
      token,
    );
  },

  listMyEmojis(token: string): Promise<MyServerEmoji[]> {
    return request<MyServerEmoji[]>("/api/v1/emojis/mine", {}, token);
  },

  getMyEmojis(token: string): Promise<MyServerEmoji[]> {
    return this.listMyEmojis(token);
  },

  getServerEmojis(token: string, serverId: string): Promise<ServerEmoji[]> {
    return request<ServerEmoji[]>(
      `/api/v1/servers/${serverId}/emojis`,
      {},
      token,
    );
  },

  listServerEmojis(token: string, serverId: string): Promise<ServerEmoji[]> {
    return this.getServerEmojis(token, serverId);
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

  updateServerEmoji(
    token: string,
    serverId: string,
    emojiId: string,
    name: string,
  ): Promise<ServerEmoji> {
    return request<ServerEmoji>(
      `/api/v1/servers/${serverId}/emojis/${emojiId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim() }),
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

  createGroupDm(
    token: string,
    payload: { member_ids: string[]; name?: string | null },
  ): Promise<DmChannel> {
    return request<DmChannel>(
      "/api/v1/dms/groups",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  updateGroupDm(
    token: string,
    dmChannelId: string,
    payload: { name: string | null },
  ): Promise<DmChannel> {
    return request<DmChannel>(
      `/api/v1/dms/${dmChannelId}/group`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  addGroupDmMember(
    token: string,
    dmChannelId: string,
    userId: string,
  ): Promise<DmChannel> {
    return request<DmChannel>(
      `/api/v1/dms/${dmChannelId}/members`,
      {
        method: "POST",
        body: JSON.stringify({ user_id: userId }),
      },
      token,
    );
  },

  removeGroupDmMember(
    token: string,
    dmChannelId: string,
    targetId: string,
  ): Promise<RemoveGroupDmMemberResponse> {
    return request<RemoveGroupDmMemberResponse>(
      `/api/v1/dms/${dmChannelId}/members/${targetId}`,
      {
        method: "DELETE",
      },
      token,
    );
  },

  getDmMessages(
    token: string,
    dmChannelId: string,
    params?: MessagePaginationParams,
  ): Promise<DmMessage[]> {
    const qs = buildMessagePaginationQuery(params);
    return request<DmMessage[]>(
      `/api/v1/dms/${dmChannelId}/messages?${qs}`,
      { method: "GET" },
      token,
    );
  },

  getDmPins(token: string, dmChannelId: string): Promise<DmMessage[]> {
    return request<DmMessage[]>(
      `/api/v1/dms/${dmChannelId}/pins`,
      { method: "GET" },
      token,
    );
  },

  pinDmMessage(
    token: string,
    dmChannelId: string,
    messageId: string,
  ): Promise<DmMessage> {
    return request<DmMessage>(
      `/api/v1/dms/${dmChannelId}/pins/${messageId}`,
      { method: "POST" },
      token,
    );
  },

  unpinDmMessage(
    token: string,
    dmChannelId: string,
    messageId: string,
  ): Promise<DmMessage> {
    return request<DmMessage>(
      `/api/v1/dms/${dmChannelId}/pins/${messageId}`,
      { method: "DELETE" },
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
      date_from?: string;
      date_to?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<MessageSearchResponse<ServerMessageSearchItem>> {
    const query = new URLSearchParams();
    if (params.q?.trim()) query.set("q", params.q.trim());
    if (params.channel_id) query.set("channel_id", params.channel_id);
    if (params.author_id) query.set("author_id", params.author_id);
    if (params.has) query.set("has", params.has);
    if (params.date_from) query.set("date_from", params.date_from);
    if (params.date_to) query.set("date_to", params.date_to);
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
      date_from?: string;
      date_to?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<MessageSearchResponse<DmMessageSearchItem>> {
    const query = new URLSearchParams();
    if (params.q?.trim()) query.set("q", params.q.trim());
    if (params.author_id) query.set("author_id", params.author_id);
    if (params.has) query.set("has", params.has);
    if (params.date_from) query.set("date_from", params.date_from);
    if (params.date_to) query.set("date_to", params.date_to);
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

  createPoll(
    token: string,
    channelId: string,
    payload: {
      question: string;
      options: string[];
      allow_multiple: boolean;
      duration_hours: number | null;
    },
  ): Promise<Message> {
    return request<Message>(
      `/api/v1/channels/${channelId}/polls`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  votePoll(
    token: string,
    pollId: string,
    optionId: string,
  ): Promise<PollVoteResponse> {
    return request<PollVoteResponse>(
      `/api/v1/polls/${pollId}/votes`,
      {
        method: "POST",
        body: JSON.stringify({ option_id: optionId }),
      },
      token,
    );
  },

  closePoll(token: string, pollId: string): Promise<PollVoteResponse> {
    return request<PollVoteResponse>(
      `/api/v1/polls/${pollId}/close`,
      { method: "POST" },
      token,
    );
  },

  updateMemberNickname(
    token: string,
    serverId: string,
    targetId: string,
    nickname: string | null,
  ): Promise<{ server_id: string; user_id: string; nickname: string | null }> {
    return request<{
      server_id: string;
      user_id: string;
      nickname: string | null;
    }>(
      `/api/v1/servers/${serverId}/members/${targetId}/nickname`,
      {
        method: "PATCH",
        body: JSON.stringify({ nickname }),
      },
      token,
    );
  },

  transferServerOwnership(
    token: string,
    serverId: string,
    newOwnerId: string,
    password: string,
  ): Promise<{ server_id: string; old_owner_id: string; new_owner_id: string }> {
    return request<{
      server_id: string;
      old_owner_id: string;
      new_owner_id: string;
    }>(
      `/api/v1/servers/${serverId}/transfer-ownership`,
      {
        method: "POST",
        body: JSON.stringify({
          new_owner_id: newOwnerId,
          password,
        }),
      },
      token,
    );
  },

  createThread(
    token: string,
    channelId: string,
    payload: {
      parent_message_id: string;
      title: string;
      initial_message?: string;
    },
  ): Promise<ThreadResponse> {
    return request<ThreadResponse>(
      `/api/v1/channels/${channelId}/threads`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  listChannelThreads(
    token: string,
    channelId: string,
    params?: { status?: "active" | "archived" | "all"; limit?: number },
  ): Promise<ThreadResponse[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    const qs = query.toString();
    return request<ThreadResponse[]>(
      `/api/v1/channels/${channelId}/threads${qs ? `?${qs}` : ""}`,
      { method: "GET" },
      token,
    );
  },

  getThread(token: string, threadId: string): Promise<ThreadResponse> {
    return request<ThreadResponse>(
      `/api/v1/threads/${threadId}`,
      { method: "GET" },
      token,
    );
  },

  updateThread(
    token: string,
    threadId: string,
    payload: { title?: string; is_archived?: boolean; is_locked?: boolean },
  ): Promise<ThreadResponse> {
    return request<ThreadResponse>(
      `/api/v1/threads/${threadId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  deleteThread(
    token: string,
    threadId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(
      `/api/v1/threads/${threadId}`,
      { method: "DELETE" },
      token,
    );
  },

  listThreadMessages(
    token: string,
    threadId: string,
    params?: { before?: string; limit?: number },
  ): Promise<ThreadMessageResponse[]> {
    const query = new URLSearchParams();
    if (params?.before) query.set("before", params.before);
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    const qs = query.toString();
    return request<ThreadMessageResponse[]>(
      `/api/v1/threads/${threadId}/messages${qs ? `?${qs}` : ""}`,
      { method: "GET" },
      token,
    );
  },

  sendThreadMessage(
    token: string,
    threadId: string,
    content: string,
  ): Promise<ThreadMessageResponse> {
    return request<ThreadMessageResponse>(
      `/api/v1/threads/${threadId}/messages`,
      {
        method: "POST",
        body: JSON.stringify({ content }),
      },
      token,
    );
  },

  editThreadMessage(
    token: string,
    threadId: string,
    messageId: string,
    content: string,
  ): Promise<ThreadMessageResponse> {
    return request<ThreadMessageResponse>(
      `/api/v1/threads/${threadId}/messages/${messageId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ content }),
      },
      token,
    );
  },

  deleteThreadMessage(
    token: string,
    threadId: string,
    messageId: string,
  ): Promise<{
    deleted: boolean;
    id: string;
    thread_id: string;
    message_count: number;
  }> {
    return request<{
      deleted: boolean;
      id: string;
      thread_id: string;
      message_count: number;
    }>(
      `/api/v1/threads/${threadId}/messages/${messageId}`,
      { method: "DELETE" },
      token,
    );
  },

  listServerEvents(
    token: string,
    serverId: string,
    status?: "upcoming" | "past" | "all",
  ): Promise<ServerEventResponse[]> {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    return request<ServerEventResponse[]>(
      `/api/v1/servers/${serverId}/events${query}`,
      { method: "GET" },
      token,
    );
  },

  createServerEvent(
    token: string,
    serverId: string,
    payload: {
      title: string;
      description?: string | null;
      channel_id?: string | null;
      location?: string | null;
      starts_at: string;
      ends_at?: string | null;
    },
  ): Promise<ServerEventResponse> {
    return request<ServerEventResponse>(
      `/api/v1/servers/${serverId}/events`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  updateServerEvent(
    token: string,
    serverId: string,
    eventId: string,
    payload: {
      title?: string;
      description?: string | null;
      channel_id?: string | null;
      location?: string | null;
      starts_at?: string;
      ends_at?: string | null;
      status?: ServerEventStatus;
    },
  ): Promise<ServerEventResponse> {
    // Only send keys !== undefined so Option<Option<T>> distinguishes null (clear) from omitted (keep).
    const body: Record<string, unknown> = {};
    if (payload.title !== undefined) body.title = payload.title;
    if (payload.description !== undefined) body.description = payload.description;
    if (payload.channel_id !== undefined) body.channel_id = payload.channel_id;
    if (payload.location !== undefined) body.location = payload.location;
    if (payload.starts_at !== undefined) body.starts_at = payload.starts_at;
    if (payload.ends_at !== undefined) body.ends_at = payload.ends_at;
    if (payload.status !== undefined) body.status = payload.status;

    return request<ServerEventResponse>(
      `/api/v1/servers/${serverId}/events/${eventId}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
      token,
    );
  },

  deleteServerEvent(
    token: string,
    serverId: string,
    eventId: string,
  ): Promise<DeleteServerEventResponse> {
    return request<DeleteServerEventResponse>(
      `/api/v1/servers/${serverId}/events/${eventId}`,
      { method: "DELETE" },
      token,
    );
  },

  rsvpServerEvent(
    token: string,
    serverId: string,
    eventId: string,
  ): Promise<ServerEventRsvpStatusResponse> {
    return request<ServerEventRsvpStatusResponse>(
      `/api/v1/servers/${serverId}/events/${eventId}/rsvp`,
      { method: "PUT" },
      token,
    );
  },

  unrsvpServerEvent(
    token: string,
    serverId: string,
    eventId: string,
  ): Promise<ServerEventRsvpStatusResponse> {
    return request<ServerEventRsvpStatusResponse>(
      `/api/v1/servers/${serverId}/events/${eventId}/rsvp`,
      { method: "DELETE" },
      token,
    );
  },

  listServerEventRsvps(
    token: string,
    serverId: string,
    eventId: string,
    limit?: number,
  ): Promise<ServerEventRsvpUser[]> {
    const query =
      typeof limit === "number" ? `?limit=${encodeURIComponent(limit)}` : "";
    return request<ServerEventRsvpUser[]>(
      `/api/v1/servers/${serverId}/events/${eventId}/rsvps${query}`,
      { method: "GET" },
      token,
    );
  },

  listRoleMenus(
    token: string,
    serverId: string,
  ): Promise<RoleMenuResponse[]> {
    return request<RoleMenuResponse[]>(
      `/api/v1/servers/${serverId}/role-menus`,
      { method: "GET" },
      token,
    );
  },

  createRoleMenu(
    token: string,
    serverId: string,
    payload: {
      title: string;
      description?: string | null;
      selection_mode?: RoleMenuSelectionMode;
      position?: number;
      items: RoleMenuItemInput[];
    },
  ): Promise<RoleMenuResponse> {
    return request<RoleMenuResponse>(
      `/api/v1/servers/${serverId}/role-menus`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  updateRoleMenu(
    token: string,
    serverId: string,
    menuId: string,
    payload: {
      title?: string;
      description?: string | null;
      selection_mode?: RoleMenuSelectionMode;
      position?: number;
      items?: RoleMenuItemInput[];
    },
  ): Promise<RoleMenuResponse> {
    const body: Record<string, unknown> = {};
    if (payload.title !== undefined) body.title = payload.title;
    if (payload.description !== undefined) body.description = payload.description;
    if (payload.selection_mode !== undefined) {
      body.selection_mode = payload.selection_mode;
    }
    if (payload.position !== undefined) body.position = payload.position;
    if (payload.items !== undefined) body.items = payload.items;

    return request<RoleMenuResponse>(
      `/api/v1/servers/${serverId}/role-menus/${menuId}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
      token,
    );
  },

  deleteRoleMenu(
    token: string,
    serverId: string,
    menuId: string,
  ): Promise<DeleteRoleMenuResponse> {
    return request<DeleteRoleMenuResponse>(
      `/api/v1/servers/${serverId}/role-menus/${menuId}`,
      { method: "DELETE" },
      token,
    );
  },

  toggleSelfRole(
    token: string,
    serverId: string,
    menuId: string,
    roleId: string,
  ): Promise<ToggleSelfRoleResponse> {
    return request<ToggleSelfRoleResponse>(
      `/api/v1/servers/${serverId}/role-menus/${menuId}/toggle`,
      {
        method: "POST",
        body: JSON.stringify({ role_id: roleId }),
      },
      token,
    );
  },
};
