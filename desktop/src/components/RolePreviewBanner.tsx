import { Eye, X } from "lucide-react";
import { useMemo } from "react";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { Role } from "../types/api";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";

const EMPTY_ROLES: Role[] = [];

export function RolePreviewBanner() {
  const token = useAuthStore((s) => s.token);
  const rolePreview = useChatStore((s) => s.rolePreview);
  const startRolePreview = useChatStore((s) => s.startRolePreview);
  const stopRolePreview = useChatStore((s) => s.stopRolePreview);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const roles = useChatStore((s) =>
    rolePreview
      ? s.rolesByServer[rolePreview.serverId] ?? EMPTY_ROLES
      : EMPTY_ROLES,
  );

  const sortedRoles = useMemo(
    () =>
      [...roles].sort((a, b) => {
        if (a.is_default !== b.is_default) return a.is_default ? 1 : -1;
        return b.position - a.position;
      }),
    [roles],
  );

  const roleOptions = useMemo<ZephordSelectOption[]>(
    () =>
      sortedRoles.map((role) => ({
        value: role.id,
        label: role.name,
        icon: (
          <span
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: role.color || "#99AAB5" }}
          />
        ),
      })),
    [sortedRoles],
  );

  if (!rolePreview || rolePreview.serverId !== activeServerId) {
    return null;
  }

  const activeRole = sortedRoles.find((r) => r.id === rolePreview.roleId);
  const roleColor = activeRole?.color || "#99AAB5";

  return (
    <div className="relative z-40 flex flex-wrap items-center justify-between gap-3 border-b border-fuchsia-400/30 bg-gradient-to-r from-[#2D1446] via-[#401862] to-[#2D1446] px-4 py-2 text-xs text-white shadow-md">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-fuchsia-500/20 px-2.5 py-0.5 font-semibold text-fuchsia-200 ring-1 ring-fuchsia-400/40">
          <Eye className="h-3.5 w-3.5" />
          Đang xem máy chủ với tư cách vai trò
        </span>
        <span
          className="inline-flex items-center gap-1.5 rounded-md bg-black/30 px-2.5 py-1 font-semibold"
          style={{ color: roleColor }}
        >
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: roleColor }}
          />
          {activeRole?.name ?? "Vai trò"}
        </span>
        <span className="hidden text-fuchsia-100/75 sm:inline">
          Mọi kênh, quyền nhắn tin và phòng thoại đang hiển thị đúng theo quyền hạn của vai trò này.
        </span>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1.5 text-fuchsia-100/80">
          <span className="hidden md:inline">Đổi vai trò:</span>
          <ZephordSelect
            size="sm"
            value={rolePreview.roleId}
            options={roleOptions}
            onChange={(nextRoleId) => {
              if (!token) return;
              void startRolePreview(token, rolePreview.serverId, nextRoleId);
            }}
            ariaLabel="Đổi vai trò xem trước"
            className="min-w-[150px]"
          />
        </div>

        <button
          type="button"
          onClick={stopRolePreview}
          className="inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1 text-xs font-semibold text-[#231136] transition hover:bg-fuchsia-100"
        >
          <X className="h-3.5 w-3.5" />
          Thoát chế độ xem
        </button>
      </div>
    </div>
  );
}
