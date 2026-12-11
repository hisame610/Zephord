import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  Loader2,
  Plus,
  Shield,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  ALL_PERMISSION_ITEMS,
  getHighestRolePosition,
  hasPermission,
  PERM,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type {
  Role,
  ServerBan,
  ServerMember,
  ServerWithChannels,
} from "../types/api";
import { Avatar } from "./Avatar";

interface ServerSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  server: ServerWithChannels;
}

const PRESET_COLORS = [
  "#99aab5",
  "#1abc9c",
  "#2ecc71",
  "#3498db",
  "#9b59b6",
  "#e91e63",
  "#f1c40f",
  "#e67e22",
  "#e74c3c",
];

type SettingsTab = "roles" | "bans";
type RoleSubTab = "permissions" | "members";

const EMPTY_ROLES: Role[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

export function ServerSettingsModal({
  isOpen,
  onClose,
  server,
}: ServerSettingsModalProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const roles = useChatStore(
    (s) => s.rolesByServer[server.id] ?? EMPTY_ROLES,
  );
  const members = useChatStore(
    (s) => s.membersByServer[server.id] ?? EMPTY_MEMBERS,
  );
  const setRolesForServer = useChatStore((s) => s.setRolesForServer);
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const loadServers = useChatStore((s) => s.loadServers);

  const isOwner = currentUser?.id === server.owner_id;
  const canManageRoles =
    isOwner || hasPermission(server.my_permissions, PERM.MANAGE_ROLES);
  const canManageBans =
    isOwner || hasPermission(server.my_permissions, PERM.BAN_MEMBERS);

  const [activeTab, setActiveTab] = useState<SettingsTab>("roles");
  const [roleSubTab, setRoleSubTab] = useState<RoleSubTab>("permissions");
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);

  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<string | null>(null);
  const [editPermissions, setEditPermissions] = useState(0);
  const [savingRole, setSavingRole] = useState(false);
  const [creatingRole, setCreatingRole] = useState(false);
  const [movingRoleId, setMovingRoleId] = useState<string | null>(null);
  const [togglingMemberId, setTogglingMemberId] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [roleSaved, setRoleSaved] = useState(false);

  const [bans, setBans] = useState<ServerBan[]>([]);
  const [loadingBans, setLoadingBans] = useState(false);
  const [unbanningUserId, setUnbanningUserId] = useState<string | null>(null);
  const [bansError, setBansError] = useState<string | null>(null);

  const myMember = useMemo(
    () => members.find((m) => m.user_id === currentUser?.id),
    [members, currentUser?.id],
  );
  const actorHighestPos = useMemo(
    () => getHighestRolePosition(myMember?.role_ids, roles),
    [myMember?.role_ids, roles],
  );
  const isAdmin =
    isOwner || hasPermission(server.my_permissions, PERM.ADMINISTRATOR);

  useEffect(() => {
    if (!isOpen || !token) return;
    setRoleError(null);
    setBansError(null);
    setRoleSaved(false);
    if (canManageRoles) {
      setActiveTab("roles");
      void loadServerRoles(token, server.id);
      void loadServerMembers(token, server.id);
    } else if (canManageBans) {
      setActiveTab("bans");
    }
  }, [
    isOpen,
    token,
    server.id,
    canManageRoles,
    canManageBans,
    loadServerRoles,
    loadServerMembers,
  ]);

  useEffect(() => {
    if (!isOpen || !token || activeTab !== "bans" || !canManageBans) return;
    let cancelled = false;
    setLoadingBans(true);
    setBansError(null);
    api
      .listBans(token, server.id)
      .then((list) => {
        if (!cancelled) setBans(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setBansError(
            err instanceof Error
              ? err.message
              : "Không thể tải danh sách bị cấm",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingBans(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, token, activeTab, server.id, canManageBans]);

  useEffect(() => {
    if (!roles.length) {
      setSelectedRoleId(null);
      return;
    }
    if (!selectedRoleId || !roles.some((r) => r.id === selectedRoleId)) {
      setSelectedRoleId(roles[0].id);
    }
  }, [roles, selectedRoleId]);

  const selectedRole = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) ?? null,
    [roles, selectedRoleId],
  );

  useEffect(() => {
    if (!selectedRole) return;
    setEditName(selectedRole.name);
    setEditColor(selectedRole.color);
    setEditPermissions(selectedRole.permissions);
    setRoleError(null);
    setRoleSaved(false);
  }, [selectedRole]);

  if (!isOpen || (!canManageRoles && !canManageBans)) return null;

  const canEditRole = (role: Role) => {
    if (!canManageRoles) return false;
    if (isOwner) return true;
    return role.position < actorHighestPos;
  };

  const handleCreateRole = async () => {
    if (!token || creatingRole) return;
    setCreatingRole(true);
    setRoleError(null);
    try {
      const customRoles = roles.filter((r) => !r.is_default);
      const maxPos = customRoles.reduce((acc, r) => Math.max(acc, r.position), 0);
      const nextPos = isOwner
        ? maxPos + 1
        : Math.max(1, Math.min(maxPos + 1, actorHighestPos - 1));
      const created = await api.createRole(token, server.id, {
        name: "Vai trò mới",
        color: "#3498db",
        permissions: 0,
        position: nextPos,
      });
      await loadServerRoles(token, server.id);
      setSelectedRoleId(created.id);
      setRoleSubTab("permissions");
    } catch (err) {
      setRoleError(
        err instanceof Error ? err.message : "Không thể tạo vai trò mới",
      );
    } finally {
      setCreatingRole(false);
    }
  };

  const handleSaveRole = async () => {
    if (!token || !selectedRole || savingRole) return;
    setSavingRole(true);
    setRoleError(null);
    setRoleSaved(false);
    try {
      const payload = selectedRole.is_default
        ? { permissions: editPermissions }
        : {
            name: editName.trim() || selectedRole.name,
            ...(editColor ? { color: editColor } : { clear_color: true }),
            permissions: editPermissions,
          };
      const updated = await api.updateRole(
        token,
        server.id,
        selectedRole.id,
        payload,
      );
      setRolesForServer(
        server.id,
        roles.map((r) => (r.id === updated.id ? updated : r)),
      );
      await loadServerMembers(token, server.id);
      await loadServers(token);
      setRoleSaved(true);
    } catch (err) {
      setRoleError(
        err instanceof Error ? err.message : "Không thể lưu vai trò",
      );
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async (role: Role) => {
    if (!token || role.is_default) return;
    setRoleError(null);
    try {
      await api.deleteRole(token, server.id, role.id);
      await loadServerRoles(token, server.id);
      await loadServerMembers(token, server.id);
      await loadServers(token);
    } catch (err) {
      setRoleError(
        err instanceof Error ? err.message : "Không thể xóa vai trò",
      );
    }
  };

  const handleMoveRole = async (index: number, direction: -1 | 1) => {
    if (!token || movingRoleId) return;
    const customRoles = roles.filter((r) => !r.is_default);
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= customRoles.length) return;

    const current = customRoles[index];
    const neighbor = customRoles[targetIdx];
    if (!canEditRole(current) || !canEditRole(neighbor)) return;

    setMovingRoleId(current.id);
    setRoleError(null);
    try {
      let currentNextPos = neighbor.position;
      let neighborNextPos = current.position;
      if (currentNextPos === neighborNextPos) {
        if (direction < 0) {
          currentNextPos = neighbor.position + 1;
          neighborNextPos = Math.max(1, neighbor.position);
        } else {
          currentNextPos = Math.max(1, neighbor.position - 1);
          neighborNextPos = currentNextPos + 1;
        }
      }
      await api.updateRole(token, server.id, current.id, {
        position: currentNextPos,
      });
      await api.updateRole(token, server.id, neighbor.id, {
        position: neighborNextPos,
      });
      await loadServerRoles(token, server.id);
    } catch (err) {
      setRoleError(
        err instanceof Error ? err.message : "Không thể đổi thứ tự vai trò",
      );
    } finally {
      setMovingRoleId(null);
    }
  };

  const handleToggleMemberRole = async (memberUserId: string, currentlyHas: boolean) => {
    if (!token || !selectedRole || selectedRole.is_default || togglingMemberId) {
      return;
    }
    const member = members.find((m) => m.user_id === memberUserId);
    if (!member) return;

    const nextRoleIds = currentlyHas
      ? member.role_ids.filter((id) => id !== selectedRole.id)
      : [...member.role_ids, selectedRole.id];

    setTogglingMemberId(memberUserId);
    setRoleError(null);
    try {
      await api.setMemberRoles(token, server.id, memberUserId, nextRoleIds);
      await loadServerMembers(token, server.id);
      if (memberUserId === currentUser?.id) {
        await loadServers(token);
      }
    } catch (err) {
      setRoleError(
        err instanceof Error ? err.message : "Không thể gán vai trò",
      );
    } finally {
      setTogglingMemberId(null);
    }
  };

  const handleUnban = async (userId: string) => {
    if (!token || unbanningUserId) return;
    setUnbanningUserId(userId);
    setBansError(null);
    try {
      await api.unbanMember(token, server.id, userId);
      setBans((prev) => prev.filter((b) => b.user_id !== userId));
    } catch (err) {
      setBansError(
        err instanceof Error ? err.message : "Không thể gỡ cấm thành viên",
      );
    } finally {
      setUnbanningUserId(null);
    }
  };

  const customRoles = roles.filter((r) => !r.is_default);
  const everyoneRole = roles.find((r) => r.is_default) ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        className="flex h-[82vh] w-full max-w-4xl overflow-hidden rounded-xl border border-[#3f4147] bg-[#313338] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation */}
        <div className="flex w-52 shrink-0 flex-col border-r border-[#1f2023] bg-[#2b2d31] p-3">
          <div className="mb-3 px-2">
            <p className="truncate text-xs font-bold uppercase tracking-wider text-[#949ba4]">
              Cài đặt Server
            </p>
            <p className="truncate text-sm font-semibold text-white">
              {server.name}
            </p>
          </div>

          <div className="space-y-1">
            {canManageRoles && (
              <button
                type="button"
                onClick={() => setActiveTab("roles")}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition ${
                  activeTab === "roles"
                    ? "bg-[#404249] text-white"
                    : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
                }`}
              >
                <Shield className="h-4 w-4" />
                Vai trò (Roles)
              </button>
            )}
            {canManageBans && (
              <button
                type="button"
                onClick={() => setActiveTab("bans")}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition ${
                  activeTab === "bans"
                    ? "bg-[#404249] text-white"
                    : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
                }`}
              >
                <Ban className="h-4 w-4" />
                Danh sách cấm (Bans)
              </button>
            )}
          </div>
        </div>

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-[#26272b] px-5 py-3.5">
            <h2 className="text-base font-bold text-white">
              {activeTab === "roles" ? "Quản lý Vai trò" : "Danh sách bị cấm"}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-[#949ba4] transition hover:bg-[#404249] hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {activeTab === "roles" ? (
            <div className="flex min-h-0 flex-1">
              {/* Role List Column */}
              <div className="flex w-60 shrink-0 flex-col border-r border-[#26272b] bg-[#2b2d31]/60 p-3">
                <button
                  type="button"
                  onClick={handleCreateRole}
                  disabled={creatingRole}
                  className="mb-3 flex w-full items-center justify-center gap-1.5 rounded-md bg-[#5865f2] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#4752c4] disabled:opacity-50"
                >
                  {creatingRole ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  Tạo vai trò mới
                </button>

                <div className="flex-1 space-y-1 overflow-y-auto pr-0.5">
                  {customRoles.map((role, idx) => {
                    const editable = canEditRole(role);
                    const prevEditable = idx > 0 && canEditRole(customRoles[idx - 1]);
                    const nextEditable =
                      idx < customRoles.length - 1 &&
                      canEditRole(customRoles[idx + 1]);
                    return (
                      <div
                        key={role.id}
                        className={`group flex items-center justify-between rounded-md px-2 py-1.5 text-sm transition ${
                          selectedRoleId === role.id
                            ? "bg-[#404249] text-white"
                            : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedRoleId(role.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: role.color ?? "#99aab5" }}
                          />
                          <span className="truncate font-medium">{role.name}</span>
                        </button>

                        {editable && (
                          <div className="ml-1 flex shrink-0 items-center gap-0.5 opacity-80">
                            <button
                              type="button"
                              disabled={!prevEditable || movingRoleId !== null}
                              onClick={() => handleMoveRole(idx, -1)}
                              title="Đẩy lên"
                              className="rounded p-0.5 hover:bg-[#4e5058] disabled:opacity-25"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={!nextEditable || movingRoleId !== null}
                              onClick={() => handleMoveRole(idx, 1)}
                              title="Đẩy xuống"
                              className="rounded p-0.5 hover:bg-[#4e5058] disabled:opacity-25"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {everyoneRole && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRoleId(everyoneRole.id);
                        setRoleSubTab("permissions");
                      }}
                      className={`mt-2 flex w-full items-center gap-2 rounded-md border-t border-[#3f4147] px-2 pt-2.5 pb-1.5 text-left text-sm transition ${
                        selectedRoleId === everyoneRole.id
                          ? "bg-[#404249] text-white"
                          : "text-[#949ba4] hover:bg-[#35373c] hover:text-white"
                      }`}
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#99aab5]" />
                      <span className="truncate font-medium">@everyone</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Role Editor Column */}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                {selectedRole ? (
                  <>
                    <div className="flex items-center justify-between border-b border-[#26272b] px-5 py-2.5">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setRoleSubTab("permissions")}
                          className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                            roleSubTab === "permissions"
                              ? "bg-[#404249] text-white"
                              : "text-[#949ba4] hover:text-white"
                          }`}
                        >
                          Hiển thị & Quyền
                        </button>
                        {!selectedRole.is_default && (
                          <button
                            type="button"
                            onClick={() => setRoleSubTab("members")}
                            className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition ${
                              roleSubTab === "members"
                                ? "bg-[#404249] text-white"
                                : "text-[#949ba4] hover:text-white"
                            }`}
                          >
                            <Users className="h-3.5 w-3.5" />
                            Thành viên
                          </button>
                        )}
                      </div>

                      {!selectedRole.is_default && canEditRole(selectedRole) && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRole(selectedRole)}
                          className="flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-rose-400 transition hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Xóa vai trò
                        </button>
                      )}
                    </div>

                    {roleError && (
                      <div className="mx-5 mt-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                        {roleError}
                      </div>
                    )}

                    {roleSubTab === "permissions" ? (
                      <div className="flex-1 space-y-5 overflow-y-auto p-5">
                        {!selectedRole.is_default && (
                          <div className="grid gap-4 rounded-lg border border-[#3f4147] bg-[#2b2d31] p-4 sm:grid-cols-2">
                            <div>
                              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-[#b5bac1]">
                                Tên vai trò
                              </label>
                              <input
                                type="text"
                                value={editName}
                                disabled={!canEditRole(selectedRole)}
                                onChange={(e) => {
                                  setEditName(e.target.value);
                                  setRoleSaved(false);
                                }}
                                maxLength={64}
                                className="w-full rounded-md border border-[#1f2023] bg-[#1e1f22] px-3 py-2 text-sm text-white outline-none focus:border-[#5865f2] disabled:opacity-60"
                              />
                            </div>

                            <div>
                              <div className="mb-1.5 flex items-center justify-between">
                                <label className="text-xs font-bold uppercase tracking-wider text-[#b5bac1]">
                                  Màu vai trò
                                </label>
                                {editColor && canEditRole(selectedRole) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditColor(null);
                                      setRoleSaved(false);
                                    }}
                                    className="text-[11px] text-[#949ba4] hover:text-white"
                                  >
                                    Xóa màu
                                  </button>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <input
                                  type="color"
                                  value={editColor ?? "#99aab5"}
                                  disabled={!canEditRole(selectedRole)}
                                  onChange={(e) => {
                                    setEditColor(e.target.value);
                                    setRoleSaved(false);
                                  }}
                                  className="h-7 w-9 cursor-pointer rounded border border-[#1f2023] bg-[#1e1f22] p-0.5 disabled:opacity-50"
                                />
                                {PRESET_COLORS.map((hex) => (
                                  <button
                                    key={hex}
                                    type="button"
                                    disabled={!canEditRole(selectedRole)}
                                    onClick={() => {
                                      setEditColor(hex);
                                      setRoleSaved(false);
                                    }}
                                    className={`h-6 w-6 rounded-full border transition ${
                                      editColor === hex
                                        ? "scale-110 border-white"
                                        : "border-transparent hover:scale-105"
                                    }`}
                                    style={{ backgroundColor: hex }}
                                    title={hex}
                                  />
                                ))}
                              </div>
                            </div>
                          </div>
                        )}

                        {!canEditRole(selectedRole) && (
                          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                            Vai trò này có thứ bậc bằng hoặc cao hơn vai trò cao nhất của bạn, chỉ có thể xem.
                          </div>
                        )}

                        <div className="space-y-2">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                            Quyền hạn (Bitmask)
                          </h3>
                          {ALL_PERMISSION_ITEMS.map((item) => {
                            const checked = (editPermissions & item.bit) !== 0;
                            const actorHasBit =
                              isAdmin ||
                              hasPermission(server.my_permissions, item.bit);
                            const disabled =
                              !canEditRole(selectedRole) || !actorHasBit;
                            return (
                              <label
                                key={item.bit}
                                className={`flex items-center justify-between gap-3 rounded-lg border border-[#3f4147]/70 bg-[#2b2d31]/70 px-3.5 py-2.5 ${
                                  disabled ? "opacity-60" : "cursor-pointer hover:bg-[#2b2d31]"
                                }`}
                              >
                                <div className="min-w-0">
                                  <p
                                    className={`text-sm font-medium ${
                                      item.dangerous
                                        ? "text-amber-300"
                                        : "text-white"
                                    }`}
                                  >
                                    {item.label}
                                  </p>
                                  <p className="text-xs text-[#949ba4]">
                                    {item.description}
                                  </p>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={disabled}
                                  onChange={() => {
                                    setEditPermissions((prev) =>
                                      checked ? prev & ~item.bit : prev | item.bit,
                                    );
                                    setRoleSaved(false);
                                  }}
                                  className="h-4 w-4 shrink-0 accent-[#5865f2]"
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="flex-1 space-y-2 overflow-y-auto p-5">
                        <p className="mb-2 text-xs text-[#949ba4]">
                          Chọn thành viên để gán hoặc gỡ vai trò{" "}
                          <span className="font-semibold text-white">
                            {selectedRole.name}
                          </span>
                          .
                        </p>
                        {members.map((member) => {
                          const hasRole = member.role_ids.includes(
                            selectedRole.id,
                          );
                          const targetIsOwner =
                            member.user_id === server.owner_id;
                          const targetHighest = getHighestRolePosition(
                            member.role_ids,
                            roles,
                          );
                          const canAssignTarget =
                            isOwner ||
                            (!targetIsOwner &&
                              actorHighestPos > targetHighest &&
                              canEditRole(selectedRole));

                          return (
                            <div
                              key={member.user_id}
                              className="flex items-center justify-between rounded-lg border border-[#3f4147]/70 bg-[#2b2d31]/70 px-3 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <Avatar
                                  name={member.display_name || member.username}
                                  avatarUrl={member.avatar_url}
                                  size="sm"
                                />
                                <div className="min-w-0">
                                  <p
                                    className="truncate text-sm font-medium"
                                    style={{
                                      color: member.role_color ?? "#f2f3f5",
                                    }}
                                  >
                                    {member.display_name || member.username}
                                  </p>
                                  <p className="truncate text-xs text-[#949ba4]">
                                    @{member.username}
                                  </p>
                                </div>
                              </div>

                              <button
                                type="button"
                                disabled={
                                  !canAssignTarget ||
                                  togglingMemberId === member.user_id
                                }
                                onClick={() =>
                                  handleToggleMemberRole(member.user_id, hasRole)
                                }
                                className={`rounded-md px-3 py-1 text-xs font-semibold transition disabled:opacity-40 ${
                                  hasRole
                                    ? "bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                                    : "bg-[#5865f2] text-white hover:bg-[#4752c4]"
                                }`}
                              >
                                {togglingMemberId === member.user_id
                                  ? "Đang cập nhật..."
                                  : hasRole
                                    ? "Gỡ vai trò"
                                    : "Gán vai trò"}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {roleSubTab === "permissions" && canEditRole(selectedRole) && (
                      <div className="flex items-center justify-end gap-3 border-t border-[#26272b] bg-[#2b2d31] px-5 py-3">
                        {roleSaved && (
                          <span className="flex items-center gap-1 text-xs font-medium text-[#23a55a]">
                            <Check className="h-3.5 w-3.5" />
                            Đã lưu thay đổi
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={handleSaveRole}
                          disabled={savingRole}
                          className="flex items-center gap-1.5 rounded-md bg-[#23a55a] px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-[#1a8a48] disabled:opacity-50"
                        >
                          {savingRole && (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          )}
                          Lưu thay đổi
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center text-sm text-[#949ba4]">
                    Chọn một vai trò để chỉnh sửa.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-5">
              {bansError && (
                <div className="mb-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {bansError}
                </div>
              )}

              {loadingBans ? (
                <div className="flex items-center justify-center py-12 text-sm text-[#949ba4]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Đang tải danh sách bị cấm...
                </div>
              ) : bans.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#3f4147] py-12 text-center text-sm text-[#949ba4]">
                  Chưa có thành viên nào bị cấm khỏi server này.
                </div>
              ) : (
                <div className="space-y-2">
                  {bans.map((ban) => (
                    <div
                      key={ban.user_id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-[#3f4147] bg-[#2b2d31] px-4 py-3"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar
                          name={ban.display_name || ban.username}
                          avatarUrl={ban.avatar_url}
                          size="md"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-white">
                            {ban.display_name || ban.username}{" "}
                            <span className="font-normal text-[#949ba4]">
                              (@{ban.username})
                            </span>
                          </p>
                          <p className="truncate text-xs text-[#b5bac1]">
                            Lý do: {ban.reason || "Không có lý do"}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={unbanningUserId === ban.user_id}
                        onClick={() => handleUnban(ban.user_id)}
                        className="shrink-0 rounded-md bg-[#404249] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#4e5058] disabled:opacity-50"
                      >
                        {unbanningUserId === ban.user_id
                          ? "Đang gỡ..."
                          : "Gỡ cấm (Unban)"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
