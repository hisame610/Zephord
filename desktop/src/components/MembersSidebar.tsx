import { memo, useEffect, useMemo } from "react";
import { Clock, Crown, Gamepad2, HeadphoneOff, MicOff } from "lucide-react";
import { useResizablePanel } from "../hooks/useResizablePanels";
import { isTimedOut } from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import type { Role, ServerMember } from "../types/api";
import { Avatar } from "./Avatar";
import { ResizeHandle } from "./ResizeHandle";
import { getEffectiveCustomStatus } from "./UserProfileCard";

const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];

interface MembersSidebarProps {
  serverId: string;
  ownerId: string;
}

interface MemberSection {
  key: string;
  title: string;
  color: string | null;
  members: ServerMember[];
}

interface MemberRowProps {
  member: ServerMember;
  isSelf: boolean;
  isOwner: boolean;
  rolesMap: Map<string, Role>;
  onSelect: (userId: string, anchorRect: DOMRect) => void;
}

const MemberRow = memo(function MemberRow({
  member,
  isSelf,
  isOwner,
  rolesMap,
  onSelect,
}: MemberRowProps) {
  const displayName = getMemberDisplayName(member);
  const originalName = member.display_name || member.username;
  const hasNickname = Boolean(member.nickname?.trim());
  const timedOut = isTimedOut(member.timeout_until);
  const isOffline = member.status === "offline";
  const activeGameName =
    !isOffline && member.activity?.name ? member.activity.name : null;
  const customStatus = getEffectiveCustomStatus(
    member.custom_status_text,
    member.custom_status_emoji,
    member.custom_status_expires_at,
  );
  const memberRoleNames = useMemo(
    () =>
      (member.role_ids ?? [])
        .map((rid) => rolesMap.get(rid))
        .filter((r): r is Role => Boolean(r && !r.is_default))
        .sort((a, b) => b.position - a.position)
        .map((r) => r.name),
    [member.role_ids, rolesMap],
  );

  return (
    <button
      type="button"
      onClick={(e) => onSelect(member.user_id, e.currentTarget.getBoundingClientRect())}
      className={`group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-[#251C38] ${
        isOffline ? "opacity-55 hover:opacity-90" : ""
      }`}
    >
      <Avatar
        name={displayName}
        avatarUrl={member.avatar_url}
        size="sm"
        status={member.status}
        ringOffsetClass="ring-offset-[#161122]"
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span
            title={hasNickname ? `Tên gốc: ${originalName}` : undefined}
            className="truncate text-sm font-medium group-hover:brightness-110"
            style={{
              color: member.role_color || "#E9E3F5",
            }}
          >
            {displayName}
          </span>
          {isSelf && (
            <span className="shrink-0 text-[10px] text-[#9A8EC2]">(bạn)</span>
          )}
          {isOwner && (
            <span title="Chủ máy chủ" className="shrink-0">
              <Crown className="h-3.5 w-3.5 text-amber-400" />
            </span>
          )}
        </div>

        {activeGameName ? (
          <div
            title={`Đang chơi ${activeGameName}`}
            className="flex items-center gap-1 truncate text-[10px] font-medium text-[#e879f9]"
          >
            <Gamepad2 className="h-3 w-3 shrink-0 text-[#2dd4bf]" />
            <span className="truncate">Đang chơi {activeGameName}</span>
          </div>
        ) : customStatus ? (
          <div
            title={[customStatus.emoji, customStatus.text]
              .filter(Boolean)
              .join(" ")}
            className="flex items-center gap-1 truncate text-[10px] text-[#c4b5fd]"
          >
            {customStatus.emoji && (
              <span className="shrink-0">{customStatus.emoji}</span>
            )}
            {customStatus.text && (
              <span className="truncate">{customStatus.text}</span>
            )}
          </div>
        ) : memberRoleNames.length > 0 ? (
          <div className="truncate text-[10px] text-[#9A8EC2]">
            {memberRoleNames.slice(0, 2).join(" • ")}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {timedOut && (
          <span title="Đang bị tạm khóa">
            <Clock className="h-3.5 w-3.5 text-amber-400" />
          </span>
        )}
        {member.server_muted && (
          <span title="Bị tắt mic bởi quản trị viên">
            <MicOff className="h-3.5 w-3.5 text-rose-400" />
          </span>
        )}
        {member.server_deafened && (
          <span title="Bị tắt tiếng bởi quản trị viên">
            <HeadphoneOff className="h-3.5 w-3.5 text-rose-400" />
          </span>
        )}
      </div>
    </button>
  );
});

export const MembersSidebar = memo(function MembersSidebar({
  serverId,
  ownerId,
}: MembersSidebarProps) {
  const { width, setWidth, resetWidth } = useResizablePanel("memberList");
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const serverMembers = useChatStore(
    (s) => s.membersByServer[serverId] ?? EMPTY_MEMBERS,
  );
  const hasLoadedRoles = useChatStore((s) => Boolean(s.rolesByServer[serverId]));
  const serverRoles = useChatStore(
    (s) => s.rolesByServer[serverId] ?? EMPTY_ROLES,
  );
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);

  useEffect(() => {
    if (!token || !serverId || hasLoadedRoles) return;
    void loadServerRoles(token, serverId);
  }, [token, serverId, hasLoadedRoles, loadServerRoles]);

  const rolesMap = useMemo(() => {
    const map = new Map<string, Role>();
    for (const role of serverRoles) {
      map.set(role.id, role);
    }
    return map;
  }, [serverRoles]);

  const sections = useMemo<MemberSection[]>(() => {
    const hoistedRoles = serverRoles
      .filter((role) => role.hoist && !role.is_default)
      .sort((a, b) => b.position - a.position);

    const hoistBuckets = new Map<string, ServerMember[]>();
    for (const role of hoistedRoles) {
      hoistBuckets.set(role.id, []);
    }

    const onlineOthers: ServerMember[] = [];
    const offlineMembers: ServerMember[] = [];

    for (const member of serverMembers) {
      if (member.status === "offline") {
        offlineMembers.push(member);
        continue;
      }

      const memberRoleSet = new Set(member.role_ids ?? []);
      const highestHoistRole = hoistedRoles.find((role) =>
        memberRoleSet.has(role.id),
      );
      if (highestHoistRole) {
        hoistBuckets.get(highestHoistRole.id)?.push(member);
      } else {
        onlineOthers.push(member);
      }
    }

    const byName = (a: ServerMember, b: ServerMember) =>
      getMemberDisplayName(a).localeCompare(getMemberDisplayName(b), "vi");

    const result: MemberSection[] = [];
    for (const role of hoistedRoles) {
      const bucket = hoistBuckets.get(role.id);
      if (bucket && bucket.length > 0) {
        bucket.sort(byName);
        result.push({
          key: `role-${role.id}`,
          title: role.name,
          color: role.color,
          members: bucket,
        });
      }
    }

    if (onlineOthers.length > 0) {
      onlineOthers.sort(byName);
      result.push({
        key: "online",
        title: "Trực tuyến",
        color: null,
        members: onlineOthers,
      });
    }

    if (offlineMembers.length > 0) {
      offlineMembers.sort(byName);
      result.push({
        key: "offline",
        title: "Ngoại tuyến",
        color: null,
        members: offlineMembers,
      });
    }

    return result;
  }, [serverMembers, serverRoles]);

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-l border-purple-500/15 bg-[#161122] select-none"
    >
      <ResizeHandle
        edge="left"
        width={width}
        onResize={setWidth}
        onReset={resetWidth}
      />
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-purple-500/15 px-4">
        <span className="text-xs font-semibold tracking-wide text-[#B4A7D6] uppercase">
          Thành viên — {serverMembers.length}
        </span>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {serverMembers.length === 0 ? (
          <div className="px-2 py-8 text-center text-xs text-[#9A8EC2]">
            {hasLoadedRoles
              ? "Chưa có thành viên nào trong máy chủ này."
              : "Đang tải danh sách thành viên..."}
          </div>
        ) : (
          sections.map((section) => (
            <div key={section.key} className="space-y-0.5">
              <div className="flex items-center gap-1.5 px-2 pb-1 text-[11px] font-semibold tracking-wide text-[#9A8EC2] uppercase">
                {section.color && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: section.color }}
                  />
                )}
                <span className="truncate">
                  {section.title} — {section.members.length}
                </span>
              </div>

              {section.members.map((member) => (
                <MemberRow
                  key={member.user_id}
                  member={member}
                  isSelf={currentUser?.id === member.user_id}
                  isOwner={member.user_id === ownerId}
                  rolesMap={rolesMap}
                  onSelect={openProfilePopout}
                />
              ))}
            </div>
          ))
        )}
      </div>
    </aside>
  );
});
