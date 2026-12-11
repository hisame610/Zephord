import type { Role } from "../types/api";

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
  SEND_MESSAGES: 1 << 9,
  ATTACH_FILES: 1 << 10,
  CONNECT_VOICE: 1 << 11,
  SPEAK_VOICE: 1 << 12,
  MUTE_MEMBERS: 1 << 13,
  MOVE_MEMBERS: 1 << 14,
} as const;

export const DEFAULT_EVERYONE_PERMS =
  PERM.VIEW_CHANNEL |
  PERM.SEND_MESSAGES |
  PERM.ATTACH_FILES |
  PERM.CONNECT_VOICE |
  PERM.SPEAK_VOICE;

export interface PermissionMeta {
  bit: number;
  label: string;
  description: string;
  dangerous?: boolean;
}

export const ALL_PERMISSION_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.ADMINISTRATOR,
    label: "Quản trị viên (Administrator)",
    description: "Có toàn bộ quyền và bỏ qua phân quyền riêng từng kênh.",
    dangerous: true,
  },
  {
    bit: PERM.MANAGE_SERVER,
    label: "Quản lý Server",
    description: "Cho phép chỉnh sửa thông tin và cài đặt chung của server.",
  },
  {
    bit: PERM.MANAGE_ROLES,
    label: "Quản lý Vai trò (Roles)",
    description: "Tạo, sửa, xóa và gán các vai trò thấp hơn vị trí của mình.",
  },
  {
    bit: PERM.MANAGE_CHANNELS,
    label: "Quản lý Kênh",
    description: "Tạo kênh mới và chỉnh sửa phân quyền riêng cho từng kênh.",
  },
  {
    bit: PERM.KICK_MEMBERS,
    label: "Kick Thành viên",
    description: "Đuổi thành viên có vai trò thấp hơn ra khỏi server.",
  },
  {
    bit: PERM.BAN_MEMBERS,
    label: "Ban Thành viên",
    description: "Cấm vĩnh viễn và gỡ cấm thành viên khỏi server.",
  },
  {
    bit: PERM.TIMEOUT_MEMBERS,
    label: "Cấm tạm thời (Timeout)",
    description: "Khóa chat và voice của thành viên trong khoảng thời gian nhất định.",
  },
  {
    bit: PERM.MANAGE_MESSAGES,
    label: "Quản lý Tin nhắn",
    description: "Ghim, bỏ ghim hoặc xóa tin nhắn của thành viên khác.",
  },
  {
    bit: PERM.VIEW_CHANNEL,
    label: "Xem kênh",
    description: "Cho phép nhìn thấy và truy cập nội dung kênh.",
  },
  {
    bit: PERM.SEND_MESSAGES,
    label: "Gửi tin nhắn",
    description: "Cho phép nhắn tin, trả lời và thả reaction trong kênh chat.",
  },
  {
    bit: PERM.ATTACH_FILES,
    label: "Đính kèm file",
    description: "Cho phép tải lên hình ảnh, video và tài liệu trong kênh chat.",
  },
  {
    bit: PERM.CONNECT_VOICE,
    label: "Vào phòng Voice",
    description: "Cho phép kết nối vào các kênh thoại.",
  },
  {
    bit: PERM.SPEAK_VOICE,
    label: "Nói trong Voice",
    description: "Cho phép bật mic nói chuyện trong các kênh thoại.",
  },
  {
    bit: PERM.MUTE_MEMBERS,
    label: "Tắt mic / loa thành viên",
    description: "Bật tắt Server Mute và Server Deafen với thành viên.",
  },
  {
    bit: PERM.MOVE_MEMBERS,
    label: "Di chuyển thành viên Voice",
    description: "Kéo thành viên đang ở phòng voice sang phòng voice khác.",
  },
];

export const CHANNEL_OVERWRITE_ITEMS: PermissionMeta[] = [
  {
    bit: PERM.VIEW_CHANNEL,
    label: "Xem kênh",
    description: "Hiển thị kênh này với vai trò được chọn.",
  },
  {
    bit: PERM.SEND_MESSAGES,
    label: "Gửi tin nhắn",
    description: "Cho phép nhắn tin trong kênh text này.",
  },
  {
    bit: PERM.ATTACH_FILES,
    label: "Đính kèm file",
    description: "Cho phép gửi ảnh, video hoặc tệp trong kênh này.",
  },
  {
    bit: PERM.CONNECT_VOICE,
    label: "Vào phòng Voice",
    description: "Cho phép kết nối vào kênh thoại này.",
  },
  {
    bit: PERM.SPEAK_VOICE,
    label: "Nói trong Voice",
    description: "Cho phép phát âm thanh micro trong kênh thoại này.",
  },
];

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
