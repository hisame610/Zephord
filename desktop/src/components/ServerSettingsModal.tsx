import { DragEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Check,
  Eye,
  GripVertical,
  Loader2,
  Plus,
  Search,
  Shield,
  Smile,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  getHighestRolePosition,
  hasPermission,
  PERM,
  PERMISSION_GROUPS,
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
import { ServerEmojisPanel } from "./ServerEmojisPanel";
import { ZephordColorPicker } from "./ui/ZephordColorPicker";

interface ServerSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  server: ServerWithChannels;
  initialTab?: SettingsTab;
}

const DEFAULT_ROLE_COLOR = "#99AAB5";

const PRESET_COLORS = [
  "#99AAB5",
  "#b545f0",
  "#ec4899",
  "#1abc9c",
  "#2ecc71",
  "#3498db",
  "#9b59b6",
  "#f1c40f",
  "#e67e22",
  "#e74c3c",
];

type SettingsTab = "roles" | "emojis" | "bans";
type RoleSubTab = "permissions" | "members";

const EMPTY_ROLES: Role[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function computeHighestRoleColor(
  serverRoles: Role[],
  roleIds: string[],
): string | null {
  let bestPos = -1;
  let bestColor: string | null = null;
  for (const r of serverRoles) {
    if (!roleIds.includes(r.id)) continue;
    const trimmed = r.color?.trim();
    if (trimmed && r.position >= bestPos) {
      bestPos = r.position;
      bestColor = trimmed;
    }
  }
  return bestColor;
}

export function ServerSettingsModal({
  isOpen,
  onClose,
  server,
  initialTab,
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
  const setMembersForServer = useChatStore((s) => s.setMembersForServer);
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const loadServers = useChatStore((s) => s.loadServers);
  const startRolePreview = useChatStore((s) => s.startRolePreview);

  const isOwner = currentUser?.id === server.owner_id;
  const canManageRoles =
    isOwner || hasPermission(server.my_permissions, PERM.MANAGE_ROLES);
  const canManageEmojis =
    isOwner || hasPermission(server.my_permissions, PERM.MANAGE_SERVER);
  const canManageBans =
    isOwner || hasPermission(server.my_permissions, PERM.BAN_MEMBERS);

  const [activeTab, setActiveTab] = useState<SettingsTab>("roles");
  const [roleSubTab, setRoleSubTab] = useState<RoleSubTab>("permissions");
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const lastSyncedRoleIdRef = useRef<string | null>(null);

  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<string | null>(DEFAULT_ROLE_COLOR);
  const [editHoist, setEditHoist] = useState(false);
  const [editPermissions, setEditPermissions] = useState(0);
  const [permSearch, setPermSearch] = useState("");
  const [reorderingRoles, setReorderingRoles] = useState(false);
  const [draggingRoleId, setDraggingRoleId] = useState<string | null>(null);
  const [dragOverRoleId, setDragOverRoleId] = useState<string | null>(null);
  const [startingPreview, setStartingPreview] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [roleSaved, setRoleSaved] = useState(false);

  const [bans, setBans] = useState<ServerBan[]>([]);
  const [loadingBans, setLoadingBans] = useState(false);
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
    if (!isOpen || !token) {
      lastSyncedRoleIdRef.current = null;
      return;
    }
    setRoleError(null);
    setBansError(null);
    setRoleSaved(false);
    setPermSearch("");
    if (initialTab === "emojis" && canManageEmojis) {
      setActiveTab("emojis");
    } else if (initialTab === "bans" && canManageBans) {
      setActiveTab("bans");
    } else if (canManageRoles) {
      setActiveTab("roles");
      void loadServerRoles(token, server.id);
      void loadServerMembers(token, server.id);
    } else if (canManageBans) {
      setActiveTab("bans");
    } else {
      setActiveTab("emojis");
    }
  }, [
    isOpen,
    token,
    server.id,
    initialTab,
    canManageRoles,
    canManageEmojis,
    canManageBans,
    loadServerRoles,
    loadServerMembers,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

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
            formatVietnameseError(err, "Không thể tải danh sách bị cấm."),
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
    if (!selectedRole) {
      lastSyncedRoleIdRef.current = null;
      return;
    }
    if (lastSyncedRoleIdRef.current !== selectedRole.id) {
      lastSyncedRoleIdRef.current = selectedRole.id;
      setEditName(selectedRole.name);
      setEditColor(selectedRole.color);
      setEditHoist(Boolean(selectedRole.hoist));
      setEditPermissions(selectedRole.permissions);
      setRoleError(null);
      setRoleSaved(false);
    }
  }, [selectedRole]);

  const hasUnsavedChanges = useMemo(() => {
    if (!selectedRole) return false;
    if (selectedRole.is_default) {
      return editPermissions !== selectedRole.permissions;
    }
    return (
      (editName.trim() || selectedRole.name) !== selectedRole.name ||
      (editColor ?? null) !== (selectedRole.color ?? null) ||
      Boolean(editHoist) !== Boolean(selectedRole.hoist) ||
      editPermissions !== selectedRole.permissions
    );
  }, [selectedRole, editName, editColor, editHoist, editPermissions]);

  const filteredPermissionGroups = useMemo(() => {
    const q = normalizeSearchText(permSearch.trim());
    if (!q) return PERMISSION_GROUPS;
    return PERMISSION_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          normalizeSearchText(item.label).includes(q) ||
          normalizeSearchText(item.description).includes(q),
      ),
    })).filter((group) => group.items.length > 0);
  }, [permSearch]);

  if (!isOpen || (!canManageRoles && !canManageBans)) return null;

  const canEditRole = (role: Role) => {
    if (!canManageRoles) return false;
    if (isOwner) return true;
    return role.position < actorHighestPos;
  };

  const handleCreateRole = () => {
    if (!token) return;
    const prevRoles = roles;
    const customList = roles.filter((r) => !r.is_default);
    const maxPos = customList.reduce((acc, r) => Math.max(acc, r.position), 0);
    const nextPos = isOwner
      ? maxPos + 1
      : Math.max(1, Math.min(maxPos + 1, actorHighestPos - 1));
    const tempRoleId = `temp-role-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const optimisticRole: Role = {
      id: tempRoleId,
      server_id: server.id,
      name: "Vai trò mới",
      color: DEFAULT_ROLE_COLOR,
      permissions: 0,
      position: nextPos,
      is_default: false,
      hoist: false,
      created_at: new Date().toISOString(),
    };

    const nextRoles = [optimisticRole, ...customList, ...(roles.filter((r) => r.is_default))].sort((a, b) => {
      if (a.is_default !== b.is_default) return a.is_default ? 1 : -1;
      return b.position - a.position;
    });

    setRoleError(null);
    setRolesForServer(server.id, nextRoles);
    setSelectedRoleId(tempRoleId);
    setRoleSubTab("permissions");

    void api
      .createRole(token, server.id, {
        name: "Vai trò mới",
        color: DEFAULT_ROLE_COLOR,
        permissions: 0,
        position: nextPos,
        hoist: false,
      })
      .then((created) => {
        const latestRoles = useChatStore.getState().rolesByServer[server.id] ?? [];
        const hasReal = latestRoles.some((r) => r.id === created.id);
        const merged = hasReal
          ? latestRoles
              .filter((r) => r.id !== tempRoleId)
              .map((r) => (r.id === created.id ? created : r))
          : latestRoles.map((r) => (r.id === tempRoleId ? created : r));
        setRolesForServer(server.id, merged);
        lastSyncedRoleIdRef.current = created.id;
        setSelectedRoleId((curr) => (curr === tempRoleId ? created.id : curr));
      })
      .catch((err) => {
        setRolesForServer(server.id, prevRoles);
        setSelectedRoleId(prevRoles[0]?.id ?? null);
        setRoleError(formatVietnameseError(err, "Không thể tạo vai trò mới."));
      });
  };

  const handleSaveRole = () => {
    if (!token || !selectedRole) return;
    if (selectedRole.id.startsWith("temp-role-")) return;

    const targetRole = selectedRole;
    const prevRoles = roles;
    const prevMembers = members;
    const savedName = targetRole.is_default
      ? targetRole.name
      : editName.trim() || targetRole.name;
    const savedColor = targetRole.is_default ? null : editColor;
    const savedHoist = targetRole.is_default ? false : editHoist;
    const savedPerms = editPermissions;

    const optimisticRole: Role = {
      ...targetRole,
      name: savedName,
      color: savedColor,
      hoist: savedHoist,
      permissions: savedPerms,
    };

    const nextRoles = roles.map((r) =>
      r.id === targetRole.id ? optimisticRole : r,
    );
    const nextMembers = members.map((m) =>
      m.role_ids.includes(targetRole.id)
        ? { ...m, role_color: computeHighestRoleColor(nextRoles, m.role_ids) }
        : m,
    );

    // 0ms Optimistic UI update
    setRoleError(null);
    setRolesForServer(server.id, nextRoles);
    setMembersForServer(server.id, nextMembers);
    setRoleSaved(true);

    const payload = targetRole.is_default
      ? { permissions: savedPerms }
      : {
          name: savedName,
          ...(savedColor ? { color: savedColor } : { clear_color: true }),
          permissions: savedPerms,
          hoist: savedHoist,
        };

    void api
      .updateRole(token, server.id, targetRole.id, payload)
      .then((updated) => {
        const latestRoles = useChatStore.getState().rolesByServer[server.id] ?? [];
        setRolesForServer(
          server.id,
          latestRoles.map((r) => (r.id === updated.id ? updated : r)),
        );
        void loadServers(token);
      })
      .catch((err) => {
        setRolesForServer(server.id, prevRoles);
        setMembersForServer(server.id, prevMembers);
        setEditName(savedName);
        setEditColor(savedColor);
        setEditHoist(savedHoist);
        setEditPermissions(savedPerms);
        setRoleSaved(false);
        setRoleError(formatVietnameseError(err, "Không thể lưu vai trò."));
      });
  };

  const handleDeleteRole = (role: Role) => {
    if (!token || role.is_default) return;
    const prevRoles = roles;
    const prevMembers = members;
    const prevSelected = selectedRoleId;

    const nextRoles = roles.filter((r) => r.id !== role.id);
    const nextMembers = members.map((m) => {
      if (!m.role_ids.includes(role.id)) return m;
      const nextIds = m.role_ids.filter((id) => id !== role.id);
      return {
        ...m,
        role_ids: nextIds,
        role_color: computeHighestRoleColor(nextRoles, nextIds),
      };
    });

    setRoleError(null);
    setRolesForServer(server.id, nextRoles);
    setMembersForServer(server.id, nextMembers);
    if (prevSelected === role.id) {
      setSelectedRoleId(nextRoles[0]?.id ?? null);
    }

    if (role.id.startsWith("temp-role-")) return;

    void api
      .deleteRole(token, server.id, role.id)
      .then(() => {
        void loadServers(token);
      })
      .catch((err) => {
        setRolesForServer(server.id, prevRoles);
        setMembersForServer(server.id, prevMembers);
        setSelectedRoleId(prevSelected);
        setRoleError(formatVietnameseError(err, "Không thể xóa vai trò."));
      });
  };

  const handleRoleDragStart = (
    e: DragEvent<HTMLDivElement>,
    role: Role,
  ) => {
    if (role.is_default || !canEditRole(role) || reorderingRoles) {
      e.preventDefault();
      return;
    }
    setDraggingRoleId(role.id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", role.id);
  };

  const handleRoleDragOver = (
    e: DragEvent<HTMLDivElement>,
    targetRole: Role,
  ) => {
    if (
      !draggingRoleId ||
      draggingRoleId === targetRole.id ||
      targetRole.is_default ||
      !canEditRole(targetRole)
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverRoleId !== targetRole.id) {
      setDragOverRoleId(targetRole.id);
    }
  };

  const handleRoleDrop = async (
    e: DragEvent<HTMLDivElement>,
    targetRole: Role,
  ) => {
    e.preventDefault();
    const sourceId = draggingRoleId || e.dataTransfer.getData("text/plain");
    setDraggingRoleId(null);
    setDragOverRoleId(null);

    if (
      !token ||
      !sourceId ||
      sourceId === targetRole.id ||
      targetRole.is_default ||
      reorderingRoles
    ) {
      return;
    }

    const customRoles = roles.filter((r) => !r.is_default);
    const fromIdx = customRoles.findIndex((r) => r.id === sourceId);
    const toIdx = customRoles.findIndex((r) => r.id === targetRole.id);
    if (fromIdx === -1 || toIdx === -1) return;

    const sourceRole = customRoles[fromIdx];
    if (!canEditRole(sourceRole) || !canEditRole(targetRole)) return;

    const prevSnapshot = roles;
    const reorderedCustom = [...customRoles];
    const [moved] = reorderedCustom.splice(fromIdx, 1);
    reorderedCustom.splice(toIdx, 0, moved);

    const total = reorderedCustom.length;
    const optimisticCustom = reorderedCustom.map((r, idx) => ({
      ...r,
      position: total - idx,
    }));
    const everyone = roles.find((r) => r.is_default);
    const optimisticAll = everyone
      ? [...optimisticCustom, everyone]
      : optimisticCustom;

    // Optimistic UI update before single bulk API call
    setRolesForServer(server.id, optimisticAll);
    setReorderingRoles(true);
    setRoleError(null);

    try {
      const serverUpdated = await api.reorderRoles(
        token,
        server.id,
        reorderedCustom.map((r) => r.id),
      );
      setRolesForServer(server.id, serverUpdated);
      void loadServerMembers(token, server.id);
    } catch (err) {
      setRolesForServer(server.id, prevSnapshot);
      setRoleError(
        formatVietnameseError(err, "Không thể cập nhật thứ tự vai trò."),
      );
    } finally {
      setReorderingRoles(false);
    }
  };

  const handleToggleMemberRole = (
    memberUserId: string,
    currentlyHas: boolean,
  ) => {
    if (!token || !selectedRole || selectedRole.is_default) return;
    if (selectedRole.id.startsWith("temp-role-")) return;
    const member = members.find((m) => m.user_id === memberUserId);
    if (!member) return;

    const targetRoleId = selectedRole.id;
    const prevMembers = members;
    const nextRoleIds = currentlyHas
      ? member.role_ids.filter((id) => id !== targetRoleId)
      : [...member.role_ids, targetRoleId];
    const nextColor = computeHighestRoleColor(roles, nextRoleIds);

    const optimisticMembers = members.map((m) =>
      m.user_id === memberUserId
        ? { ...m, role_ids: nextRoleIds, role_color: nextColor }
        : m,
    );

    // 0ms Optimistic UI update
    setRoleError(null);
    setMembersForServer(server.id, optimisticMembers);

    void api
      .setMemberRoles(token, server.id, memberUserId, nextRoleIds)
      .then((updatedMember) => {
        const latestMembers =
          useChatStore.getState().membersByServer[server.id] ?? [];
        setMembersForServer(
          server.id,
          latestMembers.map((m) =>
            m.user_id === memberUserId ? updatedMember : m,
          ),
        );
        if (memberUserId === currentUser?.id) {
          void loadServers(token);
        }
      })
      .catch((err) => {
        setMembersForServer(server.id, prevMembers);
        setRoleError(formatVietnameseError(err, "Không thể gán vai trò."));
      });
  };

  const handlePreviewRole = async () => {
    if (!token || !selectedRole || startingPreview) return;
    setStartingPreview(true);
    setRoleError(null);
    try {
      await startRolePreview(token, server.id, selectedRole.id);
      onClose();
    } catch (err) {
      setRoleError(
        formatVietnameseError(err, "Không thể mở chế độ xem trước vai trò."),
      );
    } finally {
      setStartingPreview(false);
    }
  };

  const handleUnban = (userId: string) => {
    if (!token) return;
    const prevBans = bans;
    setBansError(null);
    setBans((prev) => prev.filter((b) => b.user_id !== userId));
    void api.unbanMember(token, server.id, userId).catch((err) => {
      setBans(prevBans);
      setBansError(
        formatVietnameseError(err, "Không thể gỡ cấm thành viên."),
      );
    });
  };

  const customRoles = roles.filter((r) => !r.is_default);
  const everyoneRole = roles.find((r) => r.is_default) ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f0b16]/95 p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="flex h-[92vh] w-[94vw] max-w-6xl overflow-hidden rounded-2xl border border-[#1e1f22] bg-[#313338] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation */}
        <div className="flex w-60 shrink-0 flex-col border-r border-[#1e1f22] bg-[#2b2d31] p-4">
          <div className="mb-4 px-2">
            <p className="truncate text-[11px] font-bold uppercase tracking-wider text-[#e879f9]">
              Cài đặt Máy chủ
            </p>
            <p className="mt-0.5 truncate text-sm font-bold text-white">
              {server.name}
            </p>
          </div>

          <div className="space-y-1.5">
            {canManageRoles && (
              <button
                type="button"
                onClick={() => setActiveTab("roles")}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${
                  activeTab === "roles"
                    ? "btn-accent-gradient text-white"
                    : "text-[#c4b5fd] hover:bg-[#35373c] hover:text-white"
                }`}
              >
                <Shield className="h-4 w-4" />
                Vai trò
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab("emojis")}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${
                activeTab === "emojis"
                  ? "btn-accent-gradient text-white"
                  : "text-[#c4b5fd] hover:bg-[#35373c] hover:text-white"
              }`}
            >
              <Smile className="h-4 w-4" />
              Biểu cảm (Emoji)
            </button>
            {canManageBans && (
              <button
                type="button"
                onClick={() => setActiveTab("bans")}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${
                  activeTab === "bans"
                    ? "btn-accent-gradient text-white"
                    : "text-[#c4b5fd] hover:bg-[#35373c] hover:text-white"
                }`}
              >
                <Ban className="h-4 w-4" />
                Danh sách cấm
              </button>
            )}
          </div>
        </div>

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-[#1e1f22] px-6 py-4">
            <h2 className="text-lg font-bold text-white">
              {activeTab === "roles"
                ? "Quản lý Vai trò"
                : activeTab === "emojis"
                  ? "Biểu cảm (Emoji)"
                  : "Danh sách bị cấm"}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1.5 rounded-lg border border-[#3f4147] bg-[#2b2d31] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#404249] hover:text-white"
            >
              <span>Đóng</span>
              <span className="rounded bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[10px] text-[#949ba4]">
                ESC
              </span>
              <X className="h-4 w-4" />
            </button>
          </div>

          {activeTab === "roles" ? (
            <div className="flex min-h-0 flex-1">
              {/* Role List Column (Drag & Drop) */}
              <div className="flex w-64 shrink-0 flex-col border-r border-[#1e1f22] bg-[#232428] p-3">
                <button
                  type="button"
                  onClick={handleCreateRole}
                  className="btn-accent-gradient mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white transition"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Tạo vai trò mới
                </button>

                <p className="mb-2 px-1 text-[11px] text-[#949ba4]">
                  Kéo thả ⋮⋮ để sắp xếp thứ bậc vai trò.
                </p>

                <div className="flex-1 space-y-1 overflow-y-auto pr-0.5">
                  {customRoles.map((role) => {
                    const editable = canEditRole(role);
                    const isDragging = draggingRoleId === role.id;
                    const isDropTarget = dragOverRoleId === role.id;
                    return (
                      <div
                        key={role.id}
                        draggable={editable && !reorderingRoles}
                        onDragStart={(e) => handleRoleDragStart(e, role)}
                        onDragOver={(e) => handleRoleDragOver(e, role)}
                        onDragLeave={() => {
                          if (dragOverRoleId === role.id) {
                            setDragOverRoleId(null);
                          }
                        }}
                        onDrop={(e) => void handleRoleDrop(e, role)}
                        onDragEnd={() => {
                          setDraggingRoleId(null);
                          setDragOverRoleId(null);
                        }}
                        className={`group flex items-center gap-1.5 rounded-lg px-2 py-2 text-sm transition ${
                          selectedRoleId === role.id
                            ? "bg-[#404249] text-white"
                            : "text-[#c4b5fd] hover:bg-[#35373c] hover:text-white"
                        } ${isDragging ? "opacity-45" : ""} ${
                          isDropTarget
                            ? "border-t-2 border-[#e879f9] bg-[#5865f2]/15"
                            : ""
                        }`}
                      >
                        <span
                          title={
                            editable
                              ? "Nắm kéo để đổi thứ tự"
                              : "Không thể kéo vai trò cao hơn"
                          }
                          className={`shrink-0 ${
                            editable
                              ? "cursor-grab text-[#949ba4] hover:text-white active:cursor-grabbing"
                              : "cursor-not-allowed text-[#6d6f78]/40"
                          }`}
                        >
                          <GripVertical className="h-4 w-4" />
                        </span>

                        <button
                          type="button"
                          onClick={() => setSelectedRoleId(role.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: role.color ?? DEFAULT_ROLE_COLOR,
                            }}
                          />
                          <span className="truncate font-medium">
                            {role.name}
                          </span>
                        </button>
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
                      className={`mt-2 flex w-full items-center gap-2 rounded-lg border-t border-[#3f4147] px-2.5 pt-2.5 pb-2 text-left text-sm transition ${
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
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e1f22] px-6 py-3">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setRoleSubTab("permissions")}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                            roleSubTab === "permissions"
                              ? "bg-[#404249] text-white"
                              : "text-[#c4b5fd] hover:text-white"
                          }`}
                        >
                          Hiển thị & Quyền
                        </button>
                        {!selectedRole.is_default && (
                          <button
                            type="button"
                            onClick={() => setRoleSubTab("members")}
                            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                              roleSubTab === "members"
                                ? "bg-[#404249] text-white"
                                : "text-[#c4b5fd] hover:text-white"
                            }`}
                          >
                            <Users className="h-3.5 w-3.5" />
                            Thành viên
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {isAdmin && (
                          <button
                            type="button"
                            disabled={startingPreview}
                            onClick={() => void handlePreviewRole()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#b545f0]/45 bg-[#b545f0]/15 px-3 py-1.5 text-xs font-semibold text-[#f0abfc] transition hover:bg-[#b545f0]/25 disabled:opacity-50"
                          >
                            {startingPreview ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                            Xem với vai trò này
                          </button>
                        )}

                        {!selectedRole.is_default &&
                          canEditRole(selectedRole) && (
                            <button
                              type="button"
                              onClick={() => handleDeleteRole(selectedRole)}
                              className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-rose-400 transition hover:bg-rose-500/15"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Xóa vai trò
                            </button>
                          )}
                      </div>
                    </div>

                    {roleError && (
                      <div className="mx-6 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                        {roleError}
                      </div>
                    )}

                    {roleSubTab === "permissions" ? (
                      <div className="flex-1 space-y-6 overflow-y-auto p-6">
                        {!selectedRole.is_default && (
                          <div className="space-y-4 rounded-xl border border-[#3f4147] bg-[#2b2d31] p-4">
                            <div className="grid gap-4 sm:grid-cols-2">
                              <div>
                                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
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
                                  className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-sm text-white outline-none focus:border-[#5865f2] disabled:opacity-60"
                                />
                              </div>

                              <div>
                                <div className="mb-1.5 flex items-center justify-between">
                                  <label className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                                    Màu vai trò
                                  </label>
                                  {editColor && canEditRole(selectedRole) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditColor(DEFAULT_ROLE_COLOR);
                                        setRoleSaved(false);
                                      }}
                                      className="text-[11px] text-[#949ba4] hover:text-white"
                                    >
                                      Đặt về mặc định
                                    </button>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <ZephordColorPicker
                                    value={editColor ?? DEFAULT_ROLE_COLOR}
                                    disabled={!canEditRole(selectedRole)}
                                    onChange={(hex) => {
                                      setEditColor(hex);
                                      setRoleSaved(false);
                                    }}
                                    label="Tự chọn"
                                    ariaLabel="Chọn màu vai trò"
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
                                        (editColor ?? "").toLowerCase() ===
                                        hex.toLowerCase()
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

                            <label
                              className={`flex items-center justify-between gap-3 rounded-lg border border-[#1e1f22] bg-[#232428] px-3.5 py-2.5 ${
                                canEditRole(selectedRole)
                                  ? "cursor-pointer hover:bg-[#35373c]"
                                  : "opacity-60"
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white">
                                  Hiển thị thành viên có vai trò này tách biệt với thành viên trực tuyến
                                </div>
                                <div className="text-[11px] text-[#949ba4]">
                                  Thành viên trực tuyến mang vai trò này sẽ được gom thành nhóm riêng ở cột thành viên bên phải.
                                </div>
                              </div>
                              <input
                                type="checkbox"
                                checked={editHoist}
                                disabled={!canEditRole(selectedRole)}
                                onChange={(e) => {
                                  setEditHoist(e.target.checked);
                                  setRoleSaved(false);
                                }}
                                className="h-4 w-4 shrink-0 accent-[#5865f2]"
                              />
                            </label>
                          </div>
                        )}

                        {!canEditRole(selectedRole) && (
                          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                            Vai trò này có thứ bậc bằng hoặc cao hơn vai trò cao nhất của bạn, chỉ có thể xem.
                          </div>
                        )}

                        {/* Search Bar for Permissions */}
                        <div className="space-y-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                              Bảng phân quyền chi tiết
                            </h3>
                            <div className="flex w-full items-center gap-2 rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-1.5 focus-within:border-[#5865f2] sm:w-72">
                              <Search className="h-3.5 w-3.5 shrink-0 text-[#949ba4]" />
                              <input
                                type="text"
                                value={permSearch}
                                onChange={(e) => setPermSearch(e.target.value)}
                                placeholder="Tìm kiếm quyền hạn..."
                                className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#6d6f78] outline-none"
                              />
                              {permSearch && (
                                <button
                                  type="button"
                                  onClick={() => setPermSearch("")}
                                  className="text-[#949ba4] hover:text-white"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {filteredPermissionGroups.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-[#3f4147] py-8 text-center text-xs text-[#949ba4]">
                              Không tìm thấy quyền hạn nào khớp với từ khóa.
                            </div>
                          ) : (
                            <div className="space-y-6">
                              {filteredPermissionGroups.map((group) => (
                                <div key={group.id} className="space-y-2.5">
                                  <div className="border-b border-[#1e1f22] pb-1.5 text-xs font-bold uppercase tracking-wider text-[#e879f9]">
                                    {group.title}
                                  </div>

                                  <div className="space-y-2">
                                    {group.items.map((item) => {
                                      const checked =
                                        (editPermissions & item.bit) !== 0;
                                      const actorHasBit =
                                        isAdmin ||
                                        hasPermission(
                                          server.my_permissions,
                                          item.bit,
                                        );
                                      const disabled =
                                        !canEditRole(selectedRole) ||
                                        !actorHasBit;

                                      return (
                                        <label
                                          key={item.bit}
                                          className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3 transition ${
                                            item.dangerous
                                              ? "border-amber-500/45 bg-amber-500/10"
                                              : "border-[#3f4147]/70 bg-[#2b2d31]/80"
                                          } ${
                                            disabled
                                              ? "opacity-60"
                                              : item.dangerous
                                                ? "cursor-pointer hover:bg-amber-500/15"
                                                : "cursor-pointer hover:bg-[#35373c]"
                                          }`}
                                        >
                                          <div className="min-w-0">
                                            <div className="flex items-center gap-1.5">
                                              {item.dangerous && (
                                                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                                              )}
                                              <p
                                                className={`text-sm font-semibold ${
                                                  item.dangerous
                                                    ? "text-amber-300"
                                                    : "text-white"
                                                }`}
                                              >
                                                {item.label}
                                              </p>
                                            </div>
                                            <p
                                              className={`mt-0.5 text-xs leading-relaxed ${
                                                item.dangerous
                                                  ? "text-amber-200/85"
                                                  : "text-[#949ba4]"
                                              }`}
                                            >
                                              {item.description}
                                            </p>
                                          </div>
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            disabled={disabled}
                                            onChange={() => {
                                              setEditPermissions((prev) =>
                                                checked
                                                  ? prev & ~item.bit
                                                  : prev | item.bit,
                                              );
                                              setRoleSaved(false);
                                            }}
                                            className={`h-4 w-4 shrink-0 ${
                                              item.dangerous
                                                ? "accent-amber-500"
                                                : "accent-[#5865f2]"
                                            }`}
                                          />
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="flex-1 space-y-2 overflow-y-auto p-6">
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
                              className="flex items-center justify-between rounded-xl border border-[#3f4147]/70 bg-[#2b2d31]/80 px-3.5 py-2.5"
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
                                      color: member.role_color ?? "#ede9fe",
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
                                disabled={!canAssignTarget}
                                onClick={() =>
                                  handleToggleMemberRole(
                                    member.user_id,
                                    hasRole,
                                  )
                                }
                                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40 ${
                                  hasRole
                                    ? "bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                                    : "btn-accent-gradient text-white"
                                }`}
                              >
                                {hasRole ? "Gỡ vai trò" : "Gán vai trò"}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {roleSubTab === "permissions" &&
                      canEditRole(selectedRole) && (
                        <div className="flex items-center justify-between gap-3 border-t border-[#1e1f22] bg-[#2b2d31] px-6 py-3.5">
                          <div>
                            {hasUnsavedChanges ? (
                              <span className="text-xs font-medium text-amber-300">
                                Bạn có thay đổi chưa lưu
                              </span>
                            ) : roleSaved ? (
                              <span className="flex items-center gap-1 text-xs font-medium text-[#23a55a]">
                                <Check className="h-3.5 w-3.5" />
                                Đã lưu thay đổi
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-2.5">
                            {hasUnsavedChanges && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditName(selectedRole.name);
                                  setEditColor(selectedRole.color);
                                  setEditHoist(Boolean(selectedRole.hoist));
                                  setEditPermissions(selectedRole.permissions);
                                  setRoleSaved(false);
                                }}
                                className="rounded-lg border border-[#3f4147] bg-[#232428] px-3.5 py-2 text-xs font-semibold text-[#ede9fe] transition hover:text-white"
                              >
                                Đặt lại
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleSaveRole}
                              className="btn-accent-gradient flex items-center gap-1.5 rounded-lg px-5 py-2 text-xs font-semibold text-white transition"
                            >
                              Lưu thay đổi
                            </button>
                          </div>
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
          ) : activeTab === "emojis" ? (
            <ServerEmojisPanel serverId={server.id} canManage={canManageEmojis} />
          ) : (
            <div className="flex-1 overflow-y-auto p-6">
              {bansError && (
                <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  {bansError}
                </div>
              )}

              {loadingBans ? (
                <div className="flex items-center justify-center py-12 text-sm text-[#949ba4]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Đang tải danh sách bị cấm...
                </div>
              ) : bans.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#3f4147] py-12 text-center text-sm text-[#949ba4]">
                  Chưa có thành viên nào bị cấm khỏi máy chủ này.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {bans.map((ban) => (
                    <div
                      key={ban.user_id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[#3f4147] bg-[#2b2d31] px-4 py-3"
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
                          <p className="truncate text-xs text-[#c4b5fd]">
                            Lý do: {ban.reason || "Không có lý do"}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleUnban(ban.user_id)}
                        className="shrink-0 rounded-lg bg-[#404249] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#5865f2]"
                      >
                        Gỡ cấm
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
