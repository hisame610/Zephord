import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Calendar,
  ClipboardList,
  Crown,
  Folder,
  Hash,
  Link2,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Settings,
  Shield,
  Smile,
  UserCheck,
  UserMinus,
  Volume2,
} from "lucide-react";
import { api } from "../lib/api";
import { formatSlowmodeDuration } from "../lib/dateFormat";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import type { AuditLogCategory, AuditLogItem, ServerMember } from "../types/api";
import { Avatar } from "./Avatar";

interface AuditLogPanelProps {
  serverId: string;
}

const FILTER_OPTIONS: { id: AuditLogCategory; label: string }[] = [
  { id: "all", label: "Tất cả" },
  { id: "server", label: "Máy chủ" },
  { id: "channel", label: "Kênh" },
  { id: "thread", label: "Luồng" },
  { id: "role", label: "Vai trò" },
  { id: "member", label: "Thành viên" },
  { id: "resource", label: "Emoji & Âm thanh" },
  { id: "invite", label: "Lời mời" },
  { id: "event", label: "Sự kiện" },
];

function formatAuditTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Không rõ thời gian";
  return date.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDurationVietnamese(seconds: number): string {
  if (seconds < 60) return `${seconds} giây`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} phút`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} giờ`;
  const days = Math.round(hours / 24);
  return `${days} ngày`;
}

function getActionBadge(actionType: string) {
  if (actionType.startsWith("server.emoji_") || actionType.startsWith("emoji.")) {
    return {
      icon: Smile,
      className: "border-pink-500/35 bg-pink-500/15 text-pink-300",
    };
  }
  if (actionType === "server.ownership_transfer") {
    return {
      icon: Crown,
      className: "border-amber-500/45 bg-amber-500/15 text-amber-300",
    };
  }
  if (actionType.startsWith("server.")) {
    return {
      icon: Settings,
      className: "border-violet-500/35 bg-violet-500/15 text-violet-300",
    };
  }
  if (actionType.startsWith("channel.")) {
    return {
      icon: Hash,
      className: "border-sky-500/35 bg-sky-500/15 text-sky-300",
    };
  }
  if (actionType.startsWith("thread.")) {
    return {
      icon: MessageSquareText,
      className: "border-purple-500/35 bg-purple-500/15 text-[#e879f9]",
    };
  }
  if (actionType.startsWith("category.")) {
    return {
      icon: Folder,
      className: "border-fuchsia-500/35 bg-fuchsia-500/15 text-fuchsia-300",
    };
  }
  if (actionType.startsWith("role.") || actionType.startsWith("role_menu.")) {
    return {
      icon: Shield,
      className: "border-indigo-500/35 bg-indigo-500/15 text-indigo-300",
    };
  }
  if (actionType === "member.ban") {
    return {
      icon: Ban,
      className: "border-rose-500/35 bg-rose-500/15 text-rose-300",
    };
  }
  if (actionType === "member.kick" || actionType === "member.timeout") {
    return {
      icon: UserMinus,
      className: "border-amber-500/35 bg-amber-500/15 text-amber-300",
    };
  }
  if (actionType.startsWith("member.")) {
    return {
      icon: UserCheck,
      className: "border-emerald-500/35 bg-emerald-500/15 text-emerald-300",
    };
  }
  if (actionType.startsWith("sound.")) {
    return {
      icon: Volume2,
      className: "border-fuchsia-500/35 bg-fuchsia-500/15 text-fuchsia-300",
    };
  }
  if (actionType.startsWith("event.")) {
    return {
      icon: Calendar,
      className: "border-pink-500/35 bg-pink-500/15 text-[#e879f9]",
    };
  }
  return {
    icon: Link2,
    className: "border-cyan-500/35 bg-cyan-500/15 text-cyan-300",
  };
}

function renderActionDescription(log: AuditLogItem) {
  const target = log.target_name?.trim() || "không xác định";

  switch (log.action_type) {
    case "server.update":
      return (
        <>
          đã cập nhật cài đặt máy chủ{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "server.ownership_transfer":
      return (
        <>
          đã chuyển quyền chủ sở hữu máy chủ cho{" "}
          <span className="font-semibold text-amber-300">@{target}</span>
        </>
      );
    case "channel.create":
      return (
        <>
          đã tạo kênh{" "}
          <span className="font-semibold text-white">#{target}</span>
        </>
      );
    case "channel.update":
      return (
        <>
          đã chỉnh sửa kênh{" "}
          <span className="font-semibold text-white">#{target}</span>
        </>
      );
    case "channel.delete":
      return (
        <>
          đã xóa kênh{" "}
          <span className="font-semibold text-rose-300">#{target}</span>
        </>
      );
    case "channel.overwrite_update":
      return (
        <>
          đã cập nhật quyền truy cập kênh{" "}
          <span className="font-semibold text-white">#{target}</span>
        </>
      );
    case "thread.create": {
      const title =
        typeof log.metadata?.title === "string" && log.metadata.title.trim()
          ? log.metadata.title.trim()
          : target;
      return (
        <>
          đã tạo luồng thảo luận{" "}
          <span className="font-semibold text-white">{title}</span>
        </>
      );
    }
    case "thread.update":
      return (
        <>
          đã cập nhật luồng thảo luận{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "thread.delete": {
      const title =
        typeof log.metadata?.title === "string" && log.metadata.title.trim()
          ? log.metadata.title.trim()
          : target;
      return (
        <>
          đã xóa luồng thảo luận{" "}
          <span className="font-semibold text-rose-300">{title}</span>
        </>
      );
    }
    case "category.create":
      return (
        <>
          đã tạo danh mục{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "category.update":
      return (
        <>
          đã cập nhật danh mục{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "category.delete":
      return (
        <>
          đã xóa danh mục{" "}
          <span className="font-semibold text-rose-300">{target}</span>
        </>
      );
    case "role.create":
      return (
        <>
          đã tạo vai trò{" "}
          <span className="font-semibold text-white">@{target}</span>
        </>
      );
    case "role.update":
      return (
        <>
          đã cập nhật vai trò{" "}
          <span className="font-semibold text-white">@{target}</span>
        </>
      );
    case "role.delete":
      return (
        <>
          đã xóa vai trò{" "}
          <span className="font-semibold text-rose-300">@{target}</span>
        </>
      );
    case "role_menu.create":
      return (
        <>
          đã tạo bảng vai trò tự chọn{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "role_menu.update":
      return (
        <>
          đã cập nhật bảng vai trò tự chọn{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "role_menu.delete":
      return (
        <>
          đã xóa bảng vai trò tự chọn{" "}
          <span className="font-semibold text-rose-300">{target}</span>
        </>
      );
    case "member.role_update":
      return (
        <>
          đã thay đổi vai trò của{" "}
          <span className="font-semibold text-white">@{target}</span>
        </>
      );
    case "member.nickname_update": {
      const hasAfter =
        typeof log.metadata?.after === "string" &&
        log.metadata.after.trim().length > 0;
      return hasAfter ? (
        <>
          đã đổi biệt danh thành viên{" "}
          <span className="font-semibold text-white">@{target}</span>
        </>
      ) : (
        <>
          đã xóa biệt danh thành viên{" "}
          <span className="font-semibold text-white">@{target}</span>
        </>
      );
    }
    case "member.kick":
      return (
        <>
          đã trục xuất{" "}
          <span className="font-semibold text-amber-300">@{target}</span> khỏi
          máy chủ
        </>
      );
    case "member.ban":
      return (
        <>
          đã cấm{" "}
          <span className="font-semibold text-rose-300">@{target}</span>
        </>
      );
    case "member.unban":
      return (
        <>
          đã gỡ lệnh cấm cho{" "}
          <span className="font-semibold text-emerald-300">@{target}</span>
        </>
      );
    case "member.timeout": {
      const cleared = log.metadata?.cleared === true;
      return cleared ? (
        <>
          đã gỡ tạm khóa (timeout) cho{" "}
          <span className="font-semibold text-emerald-300">@{target}</span>
        </>
      ) : (
        <>
          đã tạm khóa (timeout){" "}
          <span className="font-semibold text-amber-300">@{target}</span>
        </>
      );
    }
    case "member.voice_moderation":
      return (
        <>
          đã điều chỉnh trạng thái thoại của{" "}
          <span className="font-semibold text-white">@{target}</span>
        </>
      );
    case "server.emoji_create":
    case "emoji.create": {
      const isAnim =
        log.metadata?.animated === true || log.metadata?.is_animated === true;
      return (
        <>
          đã tải lên emoji{" "}
          <span className="font-semibold text-white">:{target}:</span>
          {isAnim ? (
            <span className="ml-1 text-xs text-[#f0abfc]">(động)</span>
          ) : null}
        </>
      );
    }
    case "server.emoji_update":
    case "emoji.update":
      return (
        <>
          đã đổi tên emoji{" "}
          <span className="font-semibold text-white">:{target}:</span>
        </>
      );
    case "server.emoji_delete":
    case "emoji.delete":
      return (
        <>
          đã xóa emoji{" "}
          <span className="font-semibold text-rose-300">:{target}:</span>
        </>
      );
    case "sound.create":
      return (
        <>
          đã thêm âm thanh{" "}
          <span className="font-semibold text-white">{target}</span>
        </>
      );
    case "sound.delete":
      return (
        <>
          đã xóa âm thanh{" "}
          <span className="font-semibold text-rose-300">{target}</span>
        </>
      );
    case "invite.revoke":
      return (
        <>
          đã thu hồi mã mời{" "}
          <span className="rounded bg-[#1e1f22] px-1.5 py-0.5 font-mono text-xs font-semibold text-violet-300">
            {target}
          </span>
        </>
      );
    case "event.create": {
      const title =
        typeof log.metadata?.title === "string" && log.metadata.title.trim()
          ? log.metadata.title.trim()
          : target;
      return (
        <>
          đã tạo sự kiện{" "}
          <span className="font-semibold text-white">{title}</span>
        </>
      );
    }
    case "event.update": {
      const title =
        typeof log.metadata?.title === "string" && log.metadata.title.trim()
          ? log.metadata.title.trim()
          : target;
      return (
        <>
          đã cập nhật sự kiện{" "}
          <span className="font-semibold text-white">{title}</span>
        </>
      );
    }
    case "event.delete": {
      const title =
        typeof log.metadata?.title === "string" && log.metadata.title.trim()
          ? log.metadata.title.trim()
          : target;
      return (
        <>
          đã xóa sự kiện{" "}
          <span className="font-semibold text-rose-300">{title}</span>
        </>
      );
    }
    default:
      return (
        <>
          đã thực hiện{" "}
          <span className="font-mono text-xs text-violet-300">
            {log.action_type}
          </span>{" "}
          trên <span className="font-semibold text-white">{target}</span>
        </>
      );
  }
}

function buildMetadataDetails(
  log: AuditLogItem,
  members: ServerMember[],
): string[] {
  const m = log.metadata;
  if (!m || typeof m !== "object") return [];
  const details: string[] = [];

  if (log.action_type === "server.update") {
    const oldName = typeof m.old_name === "string" ? m.old_name : null;
    const newName = typeof m.new_name === "string" ? m.new_name : null;
    if (oldName && newName && oldName !== newName) {
      details.push(`Tên máy chủ: "${oldName}" -> "${newName}"`);
    }
    if (m.icon_changed === true) {
      details.push("Đã thay đổi ảnh đại diện máy chủ");
    }
  } else if (log.action_type === "server.ownership_transfer") {
    const newOwnerId =
      typeof m.new_owner_id === "string" ? m.new_owner_id : log.target_id;
    const matchedMember = newOwnerId
      ? members.find((mem) => mem.user_id === newOwnerId)
      : undefined;
    const newOwnerLabel = matchedMember
      ? `${getMemberDisplayName(matchedMember)} (@${matchedMember.username})`
      : log.target_name?.trim() || newOwnerId || "không xác định";
    details.push(`Chủ sở hữu mới: ${newOwnerLabel}`);
    if (typeof m.server_name === "string" && m.server_name.trim()) {
      details.push(`Máy chủ: ${m.server_name.trim()}`);
    }
  } else if (log.action_type === "channel.create") {
    const kindLabel = m.kind === "voice" ? "Kênh thoại" : "Kênh văn bản";
    details.push(kindLabel);
    if (m.is_private === true) {
      details.push("Kênh riêng tư");
    }
  } else if (log.action_type === "channel.update") {
    const oldName = typeof m.old_name === "string" ? m.old_name : null;
    const newName = typeof m.new_name === "string" ? m.new_name : null;
    if (oldName && newName && oldName !== newName) {
      details.push(`Đổi tên: #${oldName} -> #${newName}`);
    }
    const oldTopic = typeof m.old_topic === "string" ? m.old_topic : "";
    const newTopic = typeof m.new_topic === "string" ? m.new_topic : "";
    if (oldTopic !== newTopic) {
      details.push(
        newTopic
          ? `Chủ đề mới: "${newTopic}"`
          : "Đã xóa chủ đề kênh",
      );
    }
    const oldSlowmode =
      typeof m.old_slowmode_seconds === "number"
        ? m.old_slowmode_seconds
        : null;
    const newSlowmode =
      typeof m.new_slowmode_seconds === "number"
        ? m.new_slowmode_seconds
        : typeof m.slowmode_seconds === "number"
          ? m.slowmode_seconds
          : null;
    if (
      oldSlowmode !== null &&
      newSlowmode !== null &&
      oldSlowmode !== newSlowmode
    ) {
      details.push(
        `Chế độ chậm: ${formatSlowmodeDuration(oldSlowmode)} → ${formatSlowmodeDuration(newSlowmode)}`,
      );
    } else if (oldSlowmode === null && newSlowmode !== null) {
      details.push(`Chế độ chậm: ${formatSlowmodeDuration(newSlowmode)}`);
    }
  } else if (log.action_type === "category.update") {
    const oldName = typeof m.old_name === "string" ? m.old_name : null;
    const newName = typeof m.new_name === "string" ? m.new_name : null;
    if (oldName && newName && oldName !== newName) {
      details.push(`Đổi tên: "${oldName}" -> "${newName}"`);
    }
  } else if (log.action_type === "channel.overwrite_update") {
    if (typeof m.role_name === "string" && m.role_name.trim()) {
      details.push(`Vai trò áp dụng: @${m.role_name}`);
    }
  } else if (log.action_type === "role.update") {
    const oldName = typeof m.old_name === "string" ? m.old_name : null;
    const newName = typeof m.new_name === "string" ? m.new_name : null;
    if (oldName && newName && oldName !== newName) {
      details.push(`Đổi tên: @${oldName} -> @${newName}`);
    }
    if (m.permissions_changed === true) {
      details.push("Đã cập nhật quyền hạn");
    }
    if (m.color_changed === true) {
      details.push("Đã thay đổi màu sắc");
    }
  } else if (log.action_type === "role_menu.create") {
    if (typeof m.title === "string" && m.title.trim()) {
      details.push(`Tiêu đề: ${m.title.trim()}`);
    }
    if (m.selection_mode === "single") {
      details.push("Chế độ: Chọn 1");
    } else if (m.selection_mode === "multiple") {
      details.push("Chế độ: Chọn nhiều");
    }
    if (typeof m.item_count === "number") {
      details.push(`Số mục: ${m.item_count}`);
    }
  } else if (log.action_type === "role_menu.update") {
    const oldTitle = typeof m.old_title === "string" ? m.old_title.trim() : null;
    const newTitle = typeof m.title === "string" ? m.title.trim() : null;
    if (oldTitle && newTitle && oldTitle !== newTitle) {
      details.push(`${oldTitle} → ${newTitle}`);
    }
    if (m.selection_mode === "single") {
      details.push("Chế độ: Chọn 1");
    } else if (m.selection_mode === "multiple") {
      details.push("Chế độ: Chọn nhiều");
    }
    if (typeof m.item_count === "number") {
      details.push(`Số mục: ${m.item_count}`);
    }
  } else if (log.action_type === "role_menu.delete") {
    if (typeof m.title === "string" && m.title.trim()) {
      details.push(`Tiêu đề: ${m.title.trim()}`);
    }
  } else if (log.action_type === "member.role_update") {
    const added = Array.isArray(m.added_roles)
      ? m.added_roles.filter((v): v is string => typeof v === "string")
      : [];
    const removed = Array.isArray(m.removed_roles)
      ? m.removed_roles.filter((v): v is string => typeof v === "string")
      : [];
    if (added.length > 0) {
      details.push(`Thêm vai trò: ${added.map((r) => `@${r}`).join(", ")}`);
    }
    if (removed.length > 0) {
      details.push(`Gỡ vai trò: ${removed.map((r) => `@${r}`).join(", ")}`);
    }
  } else if (log.action_type === "member.nickname_update") {
    const before =
      typeof m.before === "string" && m.before.trim() ? m.before.trim() : null;
    const after =
      typeof m.after === "string" && m.after.trim() ? m.after.trim() : null;
    if (before && after) {
      details.push(`Từ «${before}» thành «${after}»`);
    } else if (!before && after) {
      details.push(`Đặt biệt danh «${after}»`);
    } else if (before && !after) {
      details.push(`Đặt lại tên gốc (trước đó: «${before}»)`);
    } else {
      details.push("Đặt lại tên gốc");
    }
  } else if (log.action_type === "member.timeout") {
    if (typeof m.duration_seconds === "number" && m.duration_seconds > 0) {
      details.push(`Thời lượng: ${formatDurationVietnamese(m.duration_seconds)}`);
    }
  } else if (log.action_type === "member.voice_moderation") {
    if (
      typeof m.new_server_muted === "boolean" &&
      (typeof m.old_server_muted !== "boolean" ||
        m.old_server_muted !== m.new_server_muted)
    ) {
      details.push(m.new_server_muted ? "Tắt mic máy chủ" : "Mở mic máy chủ");
    }
    if (
      typeof m.new_server_deafened === "boolean" &&
      (typeof m.old_server_deafened !== "boolean" ||
        m.old_server_deafened !== m.new_server_deafened)
    ) {
      details.push(
        m.new_server_deafened ? "Tắt loa máy chủ" : "Mở loa máy chủ",
      );
    }
    if (
      typeof m.move_to_channel_id === "string" &&
      m.move_to_channel_id.trim()
    ) {
      details.push("Chuyển phòng thoại");
    }
  } else if (
    log.action_type === "server.emoji_create" ||
    log.action_type === "emoji.create"
  ) {
    if (m.animated === true || m.is_animated === true) {
      details.push("Emoji động (GIF)");
    }
  } else if (
    log.action_type === "server.emoji_update" ||
    log.action_type === "emoji.update"
  ) {
    const oldName =
      typeof m.old_name === "string" && m.old_name.trim()
        ? m.old_name.trim()
        : null;
    const newName =
      typeof m.new_name === "string" && m.new_name.trim()
        ? m.new_name.trim()
        : null;
    if (oldName && newName) {
      details.push(`:${oldName}: → :${newName}:`);
    }
  } else if (log.action_type === "sound.create") {
    if (typeof m.emoji === "string" && m.emoji.trim()) {
      details.push(`Biểu tượng: ${m.emoji}`);
    }
  } else if (log.action_type === "thread.update") {
    const oldTitle = typeof m.old_title === "string" ? m.old_title : null;
    const newTitle = typeof m.title === "string" ? m.title : null;
    if (oldTitle && newTitle && oldTitle !== newTitle) {
      details.push(`Đổi tên: "${oldTitle}" → "${newTitle}"`);
    }
    if (typeof m.is_archived === "boolean") {
      details.push(
        m.is_archived
          ? "Đã lưu trữ luồng"
          : "Đã mở lại luồng từ lưu trữ",
      );
    }
    if (typeof m.is_locked === "boolean") {
      details.push(m.is_locked ? "Đã khóa luồng" : "Đã mở khóa luồng");
    }
  } else if (log.action_type === "event.create") {
    if (typeof m.starts_at === "string") {
      details.push(`Bắt đầu: ${formatAuditTimestamp(m.starts_at)}`);
    }
    if (typeof m.location === "string" && m.location.trim()) {
      details.push(`Địa điểm: ${m.location.trim()}`);
    }
  } else if (log.action_type === "event.update") {
    const oldTitle = typeof m.old_title === "string" ? m.old_title : null;
    const newTitle = typeof m.title === "string" ? m.title : null;
    if (oldTitle && newTitle && oldTitle !== newTitle) {
      details.push(`${oldTitle} → ${newTitle}`);
    }
    const formatEventStatus = (s: string) => {
      switch (s) {
        case "scheduled":
          return "Đã lên lịch";
        case "active":
          return "Đang diễn ra";
        case "completed":
          return "Đã kết thúc";
        case "cancelled":
          return "Đã hủy";
        default:
          return s;
      }
    };
    if (typeof m.old_status === "string" && typeof m.status === "string") {
      details.push(
        `Trạng thái: ${formatEventStatus(m.old_status)} → ${formatEventStatus(m.status)}`,
      );
    }
    if (typeof m.starts_at === "string") {
      details.push(`Thời gian mới: ${formatAuditTimestamp(m.starts_at)}`);
    }
    if (m.location === null) {
      details.push("Đã xóa địa điểm");
    } else if (typeof m.location === "string" && m.location.trim()) {
      details.push(`Địa điểm: ${m.location.trim()}`);
    }
  }

  return details;
}

const EMPTY_MEMBERS: ServerMember[] = [];

export function AuditLogPanel({ serverId }: AuditLogPanelProps) {
  const token = useAuthStore((s) => s.token);
  const members = useChatStore(
    (s) => s.membersByServer[serverId] ?? EMPTY_MEMBERS,
  );
  const [category, setCategory] = useState<AuditLogCategory>("all");
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchLogs = useCallback(
    async (selectedCategory: AuditLogCategory, cursor?: string | null) => {
      if (!token) return;
      const isLoadMore = Boolean(cursor);
      if (isLoadMore) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await api.listAuditLogs(token, serverId, {
          category: selectedCategory,
          before: cursor ?? undefined,
          limit: 30,
        });
        setLogs((prev) => (isLoadMore ? [...prev, ...res.logs] : res.logs));
        setHasMore(res.has_more);
        setNextBefore(res.next_before);
      } catch (err) {
        setError(formatVietnameseError(err, "Không thể tải nhật ký kiểm tra."));
      } finally {
        if (isLoadMore) {
          setLoadingMore(false);
        } else {
          setLoading(false);
        }
      }
    },
    [token, serverId],
  );

  useEffect(() => {
    void fetchLogs(category, null);
  }, [fetchLogs, category]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Filter Bar */}
      <div className="border-b border-[#1e1f22] bg-[#2b2d31]/60 px-6 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_OPTIONS.map((opt) => {
              const active = category === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCategory(opt.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-[#9333ea] text-white shadow-sm shadow-purple-900/40"
                      : "border border-[#3f4147] bg-[#1e1f22]/70 text-[#c4b5fd] hover:bg-[#35373c] hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchLogs(category, null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#3f4147] bg-[#2b2d31] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#35373c] hover:text-white disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            <span>Làm mới</span>
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {error && (
          <div className="mb-4 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        {loading && logs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-xs text-[#949ba4]">
            <Loader2 className="h-6 w-6 animate-spin text-purple-400" />
            <span>Đang tải nhật ký kiểm tra...</span>
          </div>
        ) : logs.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#3f4147] bg-[#2b2d31]/40 px-6 py-14 text-center">
            <ClipboardList className="mb-2.5 h-8 w-8 text-[#949ba4]" />
            <p className="text-sm font-semibold text-[#ede9fe]">
              Chưa có hoạt động nào được ghi nhận
            </p>
            <p className="mt-1 text-xs text-[#949ba4]">
              Các thao tác quản trị trong máy chủ này sẽ tự động xuất hiện tại đây.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {logs.map((log) => {
              const badge = getActionBadge(log.action_type);
              const BadgeIcon = badge.icon;
              const details = buildMetadataDetails(log, members);
              const isDeletedActor = !log.actor_id;

              return (
                <div
                  key={log.id}
                  className="flex items-start gap-3.5 rounded-xl border border-[#3f4147]/80 bg-[#2b2d31]/85 px-4 py-3 transition hover:border-purple-500/40 hover:bg-[#2b2d31]"
                >
                  <Avatar
                    name={log.actor_display_name}
                    avatarUrl={log.actor_avatar_url}
                    size="sm"
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm leading-snug text-[#dbdee1]">
                        <span
                          className={`font-semibold ${
                            isDeletedActor ? "italic text-[#949ba4]" : "text-[#ede9fe]"
                          }`}
                        >
                          {log.actor_display_name}
                        </span>{" "}
                        {renderActionDescription(log)}
                      </p>

                      <span className="shrink-0 text-[11px] font-medium text-[#949ba4]">
                        {formatAuditTimestamp(log.created_at)}
                      </span>
                    </div>

                    {log.reason && (
                      <p className="mt-1.5 rounded-lg border border-[#3f4147]/70 bg-[#1e1f22]/70 px-2.5 py-1 text-xs text-[#c4b5fd]">
                        <span className="font-semibold text-[#ede9fe]">Lý do:</span>{" "}
                        {log.reason}
                      </p>
                    )}

                    {details.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {details.map((detail, idx) => (
                          <span
                            key={`${log.id}-detail-${idx}`}
                            className="rounded-md border border-[#3f4147] bg-[#1e1f22]/80 px-2 py-0.5 text-[11px] text-[#b5bac1]"
                          >
                            {detail}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${badge.className}`}
                    title={log.action_type}
                  >
                    <BadgeIcon className="h-3.5 w-3.5" />
                  </div>
                </div>
              );
            })}

            {hasMore && (
              <div className="flex justify-center pt-3">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void fetchLogs(category, nextBefore)}
                  className="inline-flex items-center gap-2 rounded-xl border border-purple-500/35 bg-[#2b2d31] px-4 py-2 text-xs font-semibold text-[#ede9fe] transition hover:border-purple-400/60 hover:bg-[#35373c] disabled:opacity-50"
                >
                  {loadingMore ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Đang tải thêm...</span>
                    </>
                  ) : (
                    <span>Tải thêm nhật ký cũ hơn</span>
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
