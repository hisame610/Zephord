import { memo, useMemo } from "react";
import { Clock, Crown, HeadphoneOff, MicOff } from "lucide-react";
import { isTimedOut } from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { Role, ServerMember } from "../types/api";
import { Avatar } from "./Avatar";

const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];

interface MembersSidebarProps {
  serverId: string;
  ownerId: string;
}

export const MembersSidebar = memo(function MembersSidebar({
  serverId,
  ownerId,
}: MembersSidebarProps) {
  const currentUser = useAuthStore((s) => s.user);
  const serverMembers = useChatStore(
    (s) => s.membersByServer[serverId] ?? EMPTY_MEMBERS,
  );
  const serverRoles = useChatStore(
    (s) => s.rolesByServer[serverId] ?? EMPTY_ROLES,
  );
  const openMemberMenu = useChatStore((s) => s.openMemberMenu);

  const rolesMap = useMemo(() => {
    const map = new Map<string, Role>();
    for (const r of serverRoles) {
      map.set(r.id, r);
    }
    return map;
  }, [serverRoles]);

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-l border-[#1e1f22] bg-[#2b2d31] p-3">
      <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
        Thành viên ({serverMembers.length})
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto">
        {serverMembers.map((member) => {
          const isSelf = member.user_id === currentUser?.id;
          const name =
            (isSelf ? currentUser?.display_name : undefined) ||
            member.display_name ||
            member.username;
          const avatarUrl = isSelf
            ? currentUser?.avatar_url
            : member.avatar_url;
          const status = isSelf ? currentUser?.status : member.status;
          const isOwner = member.user_id === ownerId;
          const timedOut = isTimedOut(member.timeout_until);

          const memberRoles = (member.role_ids ?? [])
            .map((id) => rolesMap.get(id))
            .filter((r): r is Role => Boolean(r))
            .filter((r) => !r.is_default)
            .sort((a, b) => b.position - a.position);
          const topRole = memberRoles[0];

          return (
            <button
              key={member.user_id}
              type="button"
              onClick={() => openMemberMenu(member.user_id)}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition hover:bg-[#35373c]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Avatar
                  name={name}
                  avatarUrl={avatarUrl}
                  size="sm"
                  status={status}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span
                      className="truncate text-xs font-semibold"
                      style={{ color: member.role_color ?? "#dbdee1" }}
                    >
                      {name}
                    </span>
                    {isOwner && (
                      <Crown
                        className="h-3 w-3 shrink-0 text-amber-400"
                        aria-label="Chủ Server"
                      />
                    )}
                  </div>
                  <div className="flex items-center gap-1 truncate text-[10px] text-[#949ba4]">
                    {topRole ? (
                      <span
                        className="inline-flex items-center gap-1 rounded bg-[#1e1f22] px-1.5 py-0.2 font-medium text-[#b5bac1]"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            backgroundColor: topRole.color ?? "#99aab5",
                          }}
                        />
                        {topRole.name}
                        {memberRoles.length > 1
                          ? ` +${memberRoles.length - 1}`
                          : ""}
                      </span>
                    ) : (
                      <span>@{member.username}</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {timedOut && (
                  <span title="Đang bị Timeout">
                    <Clock className="h-3.5 w-3.5 text-amber-400" />
                  </span>
                )}
                {member.server_muted && (
                  <span title="Đang bị Server Mute">
                    <MicOff className="h-3.5 w-3.5 text-rose-400" />
                  </span>
                )}
                {member.server_deafened && (
                  <span title="Đang bị Server Deafen">
                    <HeadphoneOff className="h-3.5 w-3.5 text-rose-400" />
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
});
