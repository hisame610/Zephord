import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  Loader2,
  Lock,
  Pencil,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useRoleMenuStore } from "../stores/roleMenuStore";
import type { Role, RoleMenuResponse, ServerMember } from "../types/api";
import { ReactionEmoji } from "./CustomEmoji";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const RoleMenuEditorModal = lazy(() => import("./RoleMenuEditorModal"));

interface SelfRolesModalProps {
  open: boolean;
  serverId: string;
  serverName: string;
  onClose: () => void;
}

const EMPTY_MENUS: RoleMenuResponse[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];
const MAX_ROLE_MENUS_PER_SERVER = 20;

export default function SelfRolesModal({
  open,
  serverId,
  serverName,
  onClose,
}: SelfRolesModalProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);

  const menus = useRoleMenuStore(
    (s) => s.menusByServer[serverId] ?? EMPTY_MENUS,
  );
  const hasLoaded = useRoleMenuStore((s) => Boolean(s.loadedByServer[serverId]));

  const server = useChatStore(
    (s) => s.servers.find((srv) => srv.id === serverId) ?? null,
  );
  const members = useChatStore(
    (s) => s.membersByServer[serverId] ?? EMPTY_MEMBERS,
  );
  const roles = useChatStore(
    (s) => s.rolesByServer[serverId] ?? EMPTY_ROLES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Record<string, boolean>>({});
  const pendingLockRef = useRef<Set<string>>(new Set());
  const [timeoutTick, setTimeoutTick] = useState(0);
  const [editorModalOpen, setEditorModalOpen] = useState(false);
  const [editingMenu, setEditingMenu] = useState<RoleMenuResponse | null>(null);
  const [confirmDeleteMenu, setConfirmDeleteMenu] =
    useState<RoleMenuResponse | null>(null);
  const [deletingMenuId, setDeletingMenuId] = useState<string | null>(null);
  const deleteLockRef = useRef<Set<string>>(new Set());

  const selfMember = useMemo(
    () =>
      currentUserId
        ? (members.find((m) => m.user_id === currentUserId) ?? null)
        : null,
    [members, currentUserId],
  );

  const isOwner = Boolean(
    server && currentUserId && server.owner_id === currentUserId,
  );

  const selfTimedOut = useMemo(() => {
    void timeoutTick;
    if (isOwner) return false;
    return isTimedOut(selfMember?.timeout_until);
  }, [isOwner, selfMember?.timeout_until, timeoutTick]);

  const { isEffectiveOwner, basePerms } = useMemo(
    () =>
      resolveEffectiveServerPermissions(
        server,
        currentUserId,
        roles,
        rolePreview,
      ),
    [server, currentUserId, roles, rolePreview],
  );

  const canManageRoleMenus =
    isEffectiveOwner ||
    (!selfTimedOut &&
      (hasPermission(basePerms, PERM.ADMINISTRATOR) ||
        hasPermission(basePerms, PERM.MANAGE_ROLES)));

  const isAtMenuLimit = menus.length >= MAX_ROLE_MENUS_PER_SERVER;

  // Tự mở khóa lại ngay khi hết hạn timeout_until
  useEffect(() => {
    if (!open || isOwner || !selfMember?.timeout_until) return;
    const expiryMs = Date.parse(selfMember.timeout_until);
    if (Number.isNaN(expiryMs)) return;
    const delay = expiryMs - Date.now();
    if (delay <= 0) return;

    const timer = window.setTimeout(() => {
      setTimeoutTick((t) => t + 1);
    }, Math.min(delay + 150, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [open, isOwner, selfMember?.timeout_until]);

  // Nạp lại danh sách bảng vai trò khi mở modal hoặc khi role_updated đánh dấu invalid
  useEffect(() => {
    if (!open || !token || !serverId || hasLoaded) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);

    void useRoleMenuStore
      .getState()
      .fetchRoleMenus(serverId, token)
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(
            formatVietnameseError(
              err,
              "Không thể tải danh sách bảng vai trò tự chọn.",
            ),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, token, serverId, hasLoaded]);

  useEffect(() => {
    if (!open || editorModalOpen || confirmDeleteMenu !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, editorModalOpen, confirmDeleteMenu, onClose]);

  const selfRoleIdSet = useMemo(
    () => (selfMember ? new Set(selfMember.role_ids) : null),
    [selfMember],
  );

  if (!open) return null;

  const handleToggleRole = async (
    menu: RoleMenuResponse,
    roleId: string,
    isAssignable: boolean,
  ) => {
    if (!token || !isAssignable || selfTimedOut) return;

    const lockKey =
      menu.selection_mode === "single" ? menu.id : `${menu.id}:${roleId}`;
    const itemKey = `${menu.id}:${roleId}`;
    if (pendingLockRef.current.has(lockKey)) return;

    pendingLockRef.current.add(lockKey);
    setPendingKeys((prev) => ({ ...prev, [itemKey]: true }));
    setErrorMsg(null);

    try {
      const res = await api.toggleSelfRole(token, serverId, menu.id, roleId);

      // Cập nhật tức thì role_ids cục bộ cho chính mình (WS member_roles_updated sẽ đồng bộ tiếp role_color)
      if (currentUserId) {
        useChatStore.setState((state) => {
          const existing = state.membersByServer[serverId];
          if (!existing) return state;
          let changed = false;
          const nextMembers = existing.map((m) => {
            if (m.user_id !== currentUserId) return m;
            changed = true;
            return { ...m, role_ids: res.member_role_ids };
          });
          if (!changed) return state;
          return {
            membersByServer: {
              ...state.membersByServer,
              [serverId]: nextMembers,
            },
          };
        });
      }
    } catch (err) {
      setErrorMsg(
        formatVietnameseError(
          err,
          "Không thể cập nhật vai trò. Vui lòng thử lại.",
        ),
      );
      // Đồng bộ lại trạng thái bảng nếu quyền vai trò vừa thay đổi trên máy chủ
      useRoleMenuStore.getState().invalidateServerRoleMenus(serverId);
    } finally {
      pendingLockRef.current.delete(lockKey);
      setPendingKeys((prev) => {
        const next = { ...prev };
        delete next[itemKey];
        return next;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!token || !confirmDeleteMenu) return;
    const targetId = confirmDeleteMenu.id;
    if (deleteLockRef.current.has(targetId)) return;

    deleteLockRef.current.add(targetId);
    setDeletingMenuId(targetId);
    setErrorMsg(null);

    try {
      await api.deleteRoleMenu(token, serverId, targetId);
      useRoleMenuStore.getState().removeMenu(serverId, targetId);
      setConfirmDeleteMenu(null);
    } catch (err) {
      setErrorMsg(
        formatVietnameseError(
          err,
          "Không thể xóa bảng vai trò. Vui lòng thử lại.",
        ),
      );
      setConfirmDeleteMenu(null);
    } finally {
      deleteLockRef.current.delete(targetId);
      setDeletingMenuId((prev) => (prev === targetId ? null : prev));
    }
  };

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-labelledby="self-roles-modal-title"
      >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#1a112b] px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-purple-400/30 bg-gradient-to-br from-purple-500/25 to-pink-500/25 text-[#e879f9]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="self-roles-modal-title"
                className="truncate text-base font-bold text-white"
              >
                Vai trò tự chọn
              </h2>
              <p className="truncate text-xs text-[#b5bac1]">
                {serverName} • Chọn vai trò phù hợp với bạn
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {canManageRoleMenus && (
              <button
                type="button"
                disabled={isAtMenuLimit}
                title={
                  isAtMenuLimit
                    ? "Máy chủ đã đạt giới hạn 20 bảng vai trò tự chọn"
                    : "Tạo bảng vai trò tự chọn mới"
                }
                onClick={() => {
                  if (isAtMenuLimit) return;
                  setEditingMenu(null);
                  setEditorModalOpen(true);
                }}
                className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Tạo bảng vai trò</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng cửa sổ vai trò tự chọn"
              className="rounded-lg p-1.5 text-[#b5bac1] transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {selfTimedOut && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span>
                Bạn đang bị tạm khóa (Timeout) trong máy chủ này nên tạm thời
                không thể tự nhận hoặc bỏ vai trò.
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="shrink-0 rounded p-0.5 text-rose-300 hover:bg-rose-500/20 hover:text-white"
                aria-label="Ẩn thông báo lỗi"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {loading && menus.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-sm text-[#b5bac1]">
              <Loader2 className="h-6 w-6 animate-spin text-[#e879f9]" />
              <span>Đang tải bảng vai trò...</span>
            </div>
          ) : menus.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#1a112b]/60 px-6 py-10 text-center">
              <ShieldCheck className="h-9 w-9 text-purple-400/70" />
              <p className="text-sm font-semibold text-white">
                Chưa có bảng vai trò tự chọn nào
              </p>
              <p className="max-w-sm text-xs text-[#949ba4]">
                Quản trị viên có thể tạo các bảng vai trò để thành viên tự chọn
                màu tên, sở thích hoặc thông báo.
              </p>
            </div>
          ) : (
            menus.map((menu) => {
              const isSingle = menu.selection_mode === "single";
              const isMenuLocked =
                isSingle &&
                Object.keys(pendingKeys).some((k) =>
                  k.startsWith(`${menu.id}:`),
                );

              return (
                <section
                  key={menu.id}
                  className="rounded-2xl border border-purple-500/20 bg-[#19102a] p-4"
                >
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-bold text-white">
                          {menu.title}
                        </h3>
                        <span
                          className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            isSingle
                              ? "border-pink-400/35 bg-pink-500/15 text-pink-200"
                              : "border-purple-400/35 bg-purple-500/15 text-[#e879f9]"
                          }`}
                        >
                          {isSingle ? "Chọn tối đa 1" : "Chọn nhiều"}
                        </span>
                      </div>
                      {menu.description && (
                        <p className="mt-1 text-xs leading-relaxed text-[#b5bac1]">
                          {menu.description}
                        </p>
                      )}
                    </div>

                    {canManageRoleMenus && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMenu(menu);
                            setEditorModalOpen(true);
                          }}
                          title="Chỉnh sửa bảng vai trò"
                          className="inline-flex items-center gap-1 rounded-lg border border-purple-500/25 bg-[#130d1f] px-2 py-1 text-[11px] font-medium text-[#dcd3f8] transition hover:border-purple-400/50 hover:bg-[#23173a] hover:text-white"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Sửa</span>
                        </button>
                        <button
                          type="button"
                          disabled={deletingMenuId === menu.id}
                          onClick={() => setConfirmDeleteMenu(menu)}
                          title="Xóa bảng vai trò"
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-200 transition hover:border-rose-400/50 hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Xóa</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {menu.items.length === 0 ? (
                    <p className="rounded-xl border border-white/5 bg-[#130d1f]/60 px-3 py-2 text-xs text-[#949ba4]">
                      Bảng này chưa có vai trò khả dụng.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {menu.items.map((item) => {
                        const isAssigned = selfRoleIdSet
                          ? selfRoleIdSet.has(item.role_id)
                          : item.assigned;
                        const isItemPending = Boolean(
                          pendingKeys[`${menu.id}:${item.role_id}`],
                        );
                        const disabled =
                          !item.is_assignable ||
                          selfTimedOut ||
                          isMenuLocked ||
                          isItemPending;
                        const displayName = item.label || item.role_name;
                        const dotColor = item.role_color || "#a855f7";

                        return (
                          <button
                            key={item.role_id}
                            type="button"
                            disabled={disabled}
                            onClick={() =>
                              void handleToggleRole(
                                menu,
                                item.role_id,
                                item.is_assignable,
                              )
                            }
                            className={`group flex w-full items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                              !item.is_assignable
                                ? "cursor-not-allowed border-white/10 bg-[#130d1f]/50 opacity-60"
                                : isAssigned
                                  ? "border-pink-400/60 bg-gradient-to-r from-purple-600/25 to-pink-500/20 text-white shadow-sm"
                                  : "border-white/10 bg-[#130d1f]/80 text-[#e2dff0] hover:border-purple-400/45 hover:bg-[#23173a]"
                            } ${
                              disabled && item.is_assignable
                                ? "cursor-wait opacity-75"
                                : ""
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                className="h-3 w-3 shrink-0 rounded-full ring-2 ring-white/10"
                                style={{ backgroundColor: dotColor }}
                              />
                              {item.emoji && (
                                <span className="inline-flex shrink-0 items-center text-base leading-none">
                                  <ReactionEmoji emoji={item.emoji} />
                                </span>
                              )}
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-white">
                                  {displayName}
                                </div>
                                {!item.is_assignable ? (
                                  <div className="mt-0.5 flex items-center gap-1 text-[10px] text-amber-300/90">
                                    <Lock className="h-2.5 w-2.5 shrink-0" />
                                    <span className="truncate">
                                      Vai trò quản trị — không thể tự nhận
                                    </span>
                                  </div>
                                ) : item.description ? (
                                  <div className="mt-0.5 truncate text-[11px] text-[#949ba4]">
                                    {item.description}
                                  </div>
                                ) : null}
                              </div>
                            </div>

                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                                isAssigned
                                  ? "border-pink-400 bg-gradient-to-br from-purple-500 to-pink-500 text-white"
                                  : "border-white/20 bg-white/5 text-transparent"
                              }`}
                            >
                              {isItemPending ? (
                                <Loader2 className="h-3 w-3 animate-spin text-white" />
                              ) : (
                                <Check className="h-3 w-3 stroke-[3]" />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </div>
      </div>

      <ZephordConfirmModal
        open={confirmDeleteMenu !== null}
        title="Xóa bảng vai trò tự chọn"
        description={
          confirmDeleteMenu
            ? `Bạn có chắc chắn muốn xóa bảng "${confirmDeleteMenu.title}"? Các thành viên đã nhận vai trò từ bảng này sẽ không bị mất vai trò hiện có, nhưng bảng sẽ biến mất vĩnh viễn.`
            : ""
        }
        confirmLabel="Xóa bảng"
        cancelLabel="Hủy"
        variant="danger"
        loading={
          confirmDeleteMenu !== null && deletingMenuId === confirmDeleteMenu.id
        }
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (deletingMenuId === null) setConfirmDeleteMenu(null);
        }}
      />

      <Suspense fallback={null}>
        {editorModalOpen && (
          <RoleMenuEditorModal
            open={editorModalOpen}
            serverId={serverId}
            menu={editingMenu}
            onClose={() => {
              setEditorModalOpen(false);
              setEditingMenu(null);
            }}
          />
        )}
      </Suspense>
    </>,
    document.body,
  );
}
