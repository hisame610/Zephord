import type {
  Channel,
  ChannelPermissionOverwrite,
  Role,
  ServerWithChannels,
} from "../types/api";

export const PERM = {
  ADMINISTRATOR: 1 << 0,
  MANAGE_SERVER: 1 << 1,
  MANAGE_ROLES: 1 << 2,
  MANAGE_CHANNELS: 1 << 3,
  KICK_MEMBERS: 1 << 4,
  BAN_MEMBERS: 1 << 5,
  TIMEOUT_MEMBERS: 1 << 6,
  MANAGE_MESSAGES: 1 << 7,
  VIEW_CHANNEL: 1 << 8,
  VIEW_CHANNELS: 1 << 8,
  SEND_MESSAGES: 1 << 9,
  ATTACH_FILES: 1 << 10,
  CONNECT_VOICE: 1 << 11,
  SPEAK_VOICE: 1 << 12,
  MUTE_MEMBERS: 1 << 13,
  MOVE_MEMBERS: 1 << 14,
  CREATE_INVITE: 1 << 15,
  MANAGE_SOUNDBOARD: 1 << 16,
  ADD_REACTIONS: 1 << 17,
  READ_MESSAGE_HISTORY: 1 << 18,
  MENTION_EVERYONE: 1 << 19,
  STREAM_VIDEO: 1 << 20,
  USE_SOUNDBOARD: 1 << 21,
  DEAFEN_MEMBERS: 1 << 22,
} as const;

export const ALL_PERMS = (1 << 23) - 1;

export const DEFAULT_EVERYONE_PERMS =
  PERM.VIEW_CHANNEL |
  PERM.CREATE_INVITE |
  PERM.SEND_MESSAGES |
  PERM.ATTACH_FILES |
  PERM.ADD_REACTIONS |
  PERM.READ_MESSAGE_HISTORY |
  PERM.MENTION_EVERYONE |
  PERM.CONNECT_VOICE |
  PERM.SPEAK_VOICE |
  PERM.STREAM_VIDEO |
  PERM.USE_SOUNDBOARD;

export interface PermissionMeta {
  bit: number;
  label: string;
  description: string;
  group: "server" | "member" | "text" | "voice" | "advanced";
  dangerous?: boolean;
}

export interface PermissionGroupMeta {
  id: PermissionMeta["group"];
  title: string;
  subtitle?: string;
  items: PermissionMeta[];
}

export const SERVER_PERMISSION_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.VIEW_CHANNEL,
    label: "Xem kênh",
    description: "Cho phép nhìn thấy và truy cập các kênh trong máy chủ.",
    group: "server",
  },
  {
    bit: PERM.MANAGE_CHANNELS,
    label: "Quản lý kênh",
    description: "Tạo kênh mới và chỉnh sửa phân quyền riêng cho từng kênh.",
    group: "server",
  },
  {
    bit: PERM.MANAGE_ROLES,
    label: "Quản lý vai trò",
    description: "Tạo, sửa, xóa và sắp xếp các vai trò thấp hơn vị trí của mình.",
    group: "server",
  },
  {
    bit: PERM.MANAGE_SERVER,
    label: "Quản lý máy chủ",
    description: "Cho phép chỉnh sửa thông tin và cài đặt chung của máy chủ.",
    group: "server",
  },
  {
    bit: PERM.CREATE_INVITE,
    label: "Tạo mã mời",
    description: "Cho phép lấy và chia sẻ mã mời tham gia máy chủ.",
    group: "server",
  },
  {
    bit: PERM.MANAGE_SOUNDBOARD,
    label: "Quản lý Soundboard",
    description: "Thêm hoặc xóa các âm thanh trong Soundboard của máy chủ.",
    group: "server",
  },
];

export const MEMBER_PERMISSION_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.KICK_MEMBERS,
    label: "Đuổi thành viên",
    description: "Đuổi thành viên có vai trò thấp hơn ra khỏi máy chủ.",
    group: "member",
  },
  {
    bit: PERM.BAN_MEMBERS,
    label: "Cấm thành viên",
    description: "Cấm vĩnh viễn và gỡ cấm thành viên khỏi máy chủ.",
    group: "member",
  },
  {
    bit: PERM.TIMEOUT_MEMBERS,
    label: "Tạm khóa thành viên",
    description: "Khóa chat và thoại của thành viên trong khoảng thời gian nhất định.",
    group: "member",
  },
];

export const TEXT_CHANNEL_PERMISSION_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.SEND_MESSAGES,
    label: "Gửi tin nhắn",
    description: "Cho phép nhắn tin và trả lời trong các kênh văn bản.",
    group: "text",
  },
  {
    bit: PERM.ATTACH_FILES,
    label: "Đính kèm tệp & ảnh",
    description: "Cho phép tải lên hình ảnh, video và tài liệu trong kênh chat.",
    group: "text",
  },
  {
    bit: PERM.ADD_REACTIONS,
    label: "Thêm biểu cảm",
    description: "Cho phép thả biểu tượng cảm xúc vào tin nhắn.",
    group: "text",
  },
  {
    bit: PERM.READ_MESSAGE_HISTORY,
    label: "Đọc lịch sử tin nhắn",
    description: "Cho phép đọc các tin nhắn cũ và tin nhắn đã ghim trong kênh.",
    group: "text",
  },
  {
    bit: PERM.MANAGE_MESSAGES,
    label: "Quản lý tin nhắn",
    description: "Ghim, bỏ ghim hoặc xóa tin nhắn của thành viên khác.",
    group: "text",
  },
  {
    bit: PERM.MENTION_EVERYONE,
    label: "Nhắc đến @everyone",
    description: "Cho phép gắn thẻ @everyone hoặc @here để thông báo cho cả kênh.",
    group: "text",
  },
];

export const VOICE_CHANNEL_PERMISSION_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.CONNECT_VOICE,
    label: "Kết nối phòng thoại",
    description: "Cho phép tham gia vào các phòng thoại.",
    group: "voice",
  },
  {
    bit: PERM.SPEAK_VOICE,
    label: "Nói chuyện",
    description: "Cho phép bật Micro nói chuyện trong phòng thoại.",
    group: "voice",
  },
  {
    bit: PERM.STREAM_VIDEO,
    label: "Bật Camera & Chia sẻ màn hình",
    description: "Cho phép phát webcam hoặc chia sẻ màn hình trong phòng thoại.",
    group: "voice",
  },
  {
    bit: PERM.USE_SOUNDBOARD,
    label: "Dùng Soundboard",
    description: "Cho phép phát hiệu ứng âm thanh Soundboard trong phòng thoại.",
    group: "voice",
  },
  {
    bit: PERM.MUTE_MEMBERS,
    label: "Tắt mic thành viên",
    description: "Bật hoặc tắt mic máy chủ đối với thành viên khác.",
    group: "voice",
  },
  {
    bit: PERM.DEAFEN_MEMBERS,
    label: "Tắt tiếng thành viên",
    description: "Bật hoặc tắt loa máy chủ đối với thành viên khác.",
    group: "voice",
  },
  {
    bit: PERM.MOVE_MEMBERS,
    label: "Di chuyển thành viên",
    description: "Kéo thành viên đang ở phòng thoại sang phòng thoại khác.",
    group: "voice",
  },
];

export const ADVANCED_PERMISSION_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.ADMINISTRATOR,
    label: "Quản trị viên",
    description:
      "Thành viên có quyền này sẽ sở hữu toàn bộ quyền hạn trong máy chủ và bỏ qua mọi phân quyền ghi đè từng kênh. Hãy chỉ cấp cho người thực sự tin cậy.",
    group: "advanced",
    dangerous: true,
  },
];

export const PERMISSION_GROUPS: PermissionGroupMeta[] = [
  {
    id: "server",
    title: "Quyền chung của Máy chủ",
    items: SERVER_PERMISSION_ITEMS,
  },
  {
    id: "member",
    title: "Quản lý thành viên",
    items: MEMBER_PERMISSION_ITEMS,
  },
  {
    id: "text",
    title: "Quyền Kênh văn bản",
    items: TEXT_CHANNEL_PERMISSION_ITEMS,
  },
  {
    id: "voice",
    title: "Quyền Kênh thoại",
    items: VOICE_CHANNEL_PERMISSION_ITEMS,
  },
  {
    id: "advanced",
    title: "Quyền cao cấp (Cẩn trọng)",
    items: ADVANCED_PERMISSION_ITEMS,
  },
];

export const ALL_PERMISSION_ITEMS: PermissionMeta[] = [
  ...SERVER_PERMISSION_ITEMS,
  ...MEMBER_PERMISSION_ITEMS,
  ...TEXT_CHANNEL_PERMISSION_ITEMS,
  ...VOICE_CHANNEL_PERMISSION_ITEMS,
  ...ADVANCED_PERMISSION_ITEMS,
];

export const TEXT_CHANNEL_OVERWRITE_ITEMS: PermissionMeta[] = [
  SERVER_PERMISSION_ITEMS[0], // VIEW_CHANNEL
  ...TEXT_CHANNEL_PERMISSION_ITEMS,
];

export const VOICE_CHANNEL_OVERWRITE_ITEMS: PermissionMeta[] = [
  SERVER_PERMISSION_ITEMS[0], // VIEW_CHANNEL
  VOICE_CHANNEL_PERMISSION_ITEMS[0], // CONNECT_VOICE
  VOICE_CHANNEL_PERMISSION_ITEMS[1], // SPEAK_VOICE
  VOICE_CHANNEL_PERMISSION_ITEMS[2], // STREAM_VIDEO
  VOICE_CHANNEL_PERMISSION_ITEMS[3], // USE_SOUNDBOARD
  {
    ...TEXT_CHANNEL_PERMISSION_ITEMS[0],
    label: "Gửi tin nhắn trong phòng",
    description: "Cho phép nhắn tin trong khung chat riêng của phòng thoại này.",
  },
  {
    ...TEXT_CHANNEL_PERMISSION_ITEMS[1],
    label: "Đính kèm tệp",
    description: "Cho phép gửi ảnh, video hoặc tài liệu vào chat của phòng thoại.",
  },
  VOICE_CHANNEL_PERMISSION_ITEMS[4], // MUTE_MEMBERS
  VOICE_CHANNEL_PERMISSION_ITEMS[5], // DEAFEN_MEMBERS
  VOICE_CHANNEL_PERMISSION_ITEMS[6], // MOVE_MEMBERS
];

export const CHANNEL_OVERWRITE_ITEMS: PermissionMeta[] = TEXT_CHANNEL_OVERWRITE_ITEMS;

export interface RolePreviewState {
  serverId: string;
  roleId: string;
}

export function hasPermission(perms: number | undefined | null, bit: number): boolean {
  if (typeof perms !== "number") return false;
  if ((perms & PERM.ADMINISTRATOR) !== 0) return true;
  return (perms & bit) !== 0;
}

export function getHighestRolePosition(
  roleIds: string[] | undefined,
  roles: Role[] | undefined,
): number {
  if (!roleIds?.length || !roles?.length) return 0;
  let highest = 0;
  for (const role of roles) {
    if (roleIds.includes(role.id) && role.position > highest) {
      highest = role.position;
    }
  }
  return highest;
}

export function isTimedOut(timeoutUntil: string | null | undefined): boolean {
  if (!timeoutUntil) return false;
  const ts = Date.parse(timeoutUntil);
  return Number.isFinite(ts) && ts > Date.now();
}

export function computeRolePreviewBasePermissions(
  roles: Role[],
  previewRoleId: string,
): number {
  const everyoneRole = roles.find((r) => r.is_default);
  const previewRole = roles.find((r) => r.id === previewRoleId);
  let perms = everyoneRole ? everyoneRole.permissions : DEFAULT_EVERYONE_PERMS;
  if (previewRole && !previewRole.is_default) {
    perms |= previewRole.permissions;
  }
  if ((perms & PERM.ADMINISTRATOR) !== 0) {
    return ALL_PERMS;
  }
  return perms;
}

export function computeRolePreviewChannelPermissions(
  roles: Role[],
  overwrites: ChannelPermissionOverwrite[],
  previewRoleId: string,
  channelId: string,
): number {
  const basePerms = computeRolePreviewBasePermissions(roles, previewRoleId);
  if ((basePerms & PERM.ADMINISTRATOR) !== 0) {
    return ALL_PERMS;
  }

  const everyoneRole = roles.find((r) => r.is_default);
  const channelOws = overwrites.filter((ow) => ow.channel_id === channelId);
  let perms = basePerms;

  if (everyoneRole) {
    const everyoneOw = channelOws.find((o) => o.role_id === everyoneRole.id);
    if (everyoneOw) {
      perms = (perms & ~everyoneOw.deny_bits) | everyoneOw.allow_bits;
    }
  }

  if (everyoneRole?.id !== previewRoleId) {
    const roleOw = channelOws.find((o) => o.role_id === previewRoleId);
    if (roleOw) {
      perms = (perms & ~roleOw.deny_bits) | roleOw.allow_bits;
    }
  }

  return perms;
}

export function resolveEffectiveServerPermissions(
  server: ServerWithChannels | null | undefined,
  currentUserId: string | null | undefined,
  roles: Role[],
  rolePreview: RolePreviewState | null,
): { isEffectiveOwner: boolean; basePerms: number } {
  if (!server) {
    return { isEffectiveOwner: false, basePerms: 0 };
  }
  if (rolePreview && rolePreview.serverId === server.id) {
    return {
      isEffectiveOwner: false,
      basePerms: computeRolePreviewBasePermissions(roles, rolePreview.roleId),
    };
  }
  const isOwner = Boolean(currentUserId && server.owner_id === currentUserId);
  return {
    isEffectiveOwner: isOwner,
    basePerms: isOwner ? ALL_PERMS : server.my_permissions,
  };
}

export function resolveEffectiveChannelPermissions(
  server: ServerWithChannels | null | undefined,
  channel: Channel | null | undefined,
  currentUserId: string | null | undefined,
  roles: Role[],
  overwrites: ChannelPermissionOverwrite[],
  rolePreview: RolePreviewState | null,
): { isEffectiveOwner: boolean; channelPerms: number } {
  if (!server || !channel) {
    return { isEffectiveOwner: false, channelPerms: 0 };
  }
  if (rolePreview && rolePreview.serverId === server.id) {
    return {
      isEffectiveOwner: false,
      channelPerms: computeRolePreviewChannelPermissions(
        roles,
        overwrites,
        rolePreview.roleId,
        channel.id,
      ),
    };
  }
  const isOwner = Boolean(currentUserId && server.owner_id === currentUserId);
  return {
    isEffectiveOwner: isOwner,
    channelPerms: isOwner ? ALL_PERMS : channel.my_permissions,
  };
}
