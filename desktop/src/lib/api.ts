import type {
  Attachment,
  AuthResponse,
  Channel,
  ChannelKind,
  ChannelPermissionOverwrite,
  ChannelReadStateResponse,
  Invite,
  Message,
  Role,
  ServerBan,
  ServerMember,
  ServerWithChannels,
  User,
  UserStatus,
  VoiceTokenResponse,
} from "../types/api";

export const API_BASE_URL = (
  import.meta.env.VITE_API_URL || "http://127.0.0.1:3000"
)
  .trim()
  .replace(/\/+$/, "");

export const WS_BASE_URL = (
  import.meta.env.VITE_WS_URL || "ws://127.0.0.1:3000/ws"
)
  .trim()
  .replace(/\/+$/, "");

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

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status}`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data?.error) {
        errorMessage = data.error;
      }
    } catch {
      // Fallback to status text if error body is not JSON
    }
    throw new ApiError(response.status, errorMessage);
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

  login(payload: { email: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  me(token: string): Promise<User> {
    return request<User>("/api/v1/auth/me", { method: "GET" }, token);
  },

  updateProfile(
    token: string,
    payload: {
      display_name?: string | null;
      avatar_url?: string | null;
      status?: UserStatus;
    },
  ): Promise<User> {
    return request<User>(
      "/api/v1/users/me",
      {
        method: "PATCH",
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
};
