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
  ArrowDown,
  ArrowUp,
  Loader2,
  Plus,
  SmilePlus,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  getHighestRolePosition,
  PERM,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useRoleMenuStore } from "../stores/roleMenuStore";
import type {
  Role,
  RoleMenuItemInput,
  RoleMenuResponse,
  RoleMenuSelectionMode,
  ServerMember,
} from "../types/api";
import { ReactionEmoji } from "./CustomEmoji";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";

const EmojiGifPicker = lazy(() =>
  import("./EmojiPicker").then((m) => ({ default: m.EmojiGifPicker })),
);

interface RoleMenuEditorModalProps {
  open: boolean;
  serverId: string;
  menu: RoleMenuResponse | null;
  onClose: () => void;
}

interface DraftItem {
  role_id: string;
  role_name: string;
  role_color: string | null;
  emoji: string;
  label: string;
  description: string;
}

const MAX_ITEMS = 25;
const MAX_TITLE_CHARS = 80;
const MAX_DESC_CHARS = 300;
const MAX_ITEM_LABEL_CHARS = 60;
const MAX_ITEM_DESC_CHARS = 120;

const FORBIDDEN_SELF_ASSIGN_PERMS =
  PERM.ADMINISTRATOR |
  PERM.MANAGE_SERVER |
  PERM.MANAGE_ROLES |
  PERM.MANAGE_CHANNELS |
  PERM.KICK_MEMBERS |
  PERM.BAN_MEMBERS |
  PERM.TIMEOUT_MEMBERS |
  PERM.MANAGE_MESSAGES |
  PERM.MUTE_MEMBERS |
  PERM.MOVE_MEMBERS |
  PERM.MANAGE_SOUNDBOARD |
  PERM.DEAFEN_MEMBERS;

const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;
const DESC_CONTROL_CHAR_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

const EMPTY_ROLES: Role[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

function utf8Length(value: string): number {
  return Array.from(value).length;
}

export default function RoleMenuEditorModal({
  open,
  serverId,
  menu,
  onClose,
}: RoleMenuEditorModalProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);

  const server = useChatStore(
    (s) => s.servers.find((srv) => srv.id === serverId) ?? null,
  );
  const rawServerRoles = useChatStore((s) => s.rolesByServer[serverId]);
  const rawMembers = useChatStore((s) => s.membersByServer[serverId]);
  const isRolesLoaded = rawServerRoles !== undefined;
  const serverRoles = rawServerRoles ?? EMPTY_ROLES;
  const members = rawMembers ?? EMPTY_MEMBERS;
  const rolePreview = useChatStore((s) => s.rolePreview);

  const { isEffectiveOwner } = useMemo(
    () =>
      resolveEffectiveServerPermissions(
        server,
        currentUserId,
        serverRoles,
        rolePreview,
      ),
    [server, currentUserId, serverRoles, rolePreview],
  );

  const selfMember = useMemo(
    () =>
      currentUserId
        ? (members.find((m) => m.user_id === currentUserId) ?? null)
        : null,
    [members, currentUserId],
  );

  const actorHighestPosition = useMemo(
    () => getHighestRolePosition(selfMember?.role_ids, serverRoles),
    [selfMember?.role_ids, serverRoles],
  );

  const safeRoles = useMemo(() => {
    return [...serverRoles]
      .filter(
        (role) =>
          !role.is_default &&
          (role.permissions & FORBIDDEN_SELF_ASSIGN_PERMS) === 0 &&
          (isEffectiveOwner || actorHighestPosition > role.position),
      )
      .sort((a, b) => b.position - a.position);
  }, [serverRoles, isEffectiveOwner, actorHighestPosition]);

  const roleMap = useMemo(
    () => new Map(serverRoles.map((r) => [r.id, r])),
    [serverRoles],
  );

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [selectionMode, setSelectionMode] =
    useState<RoleMenuSelectionMode>("multiple");
  const [items, setItems] = useState<DraftItem[]>([]);
  const [selectedAddRoleId, setSelectedAddRoleId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [emojiPickerState, setEmojiPickerState] = useState<{
    index: number;
    rect: DOMRect;
    element: HTMLElement;
  } | null>(null);

  const isEditMode = menu !== null;

  useEffect(() => {
    if (!open || !token || !serverId) return;
    const chatState = useChatStore.getState();
    if (chatState.rolesByServer[serverId] === undefined) {
      void chatState.loadServerRoles(token, serverId);
    }
    if (chatState.membersByServer[serverId] === undefined) {
      void chatState.loadServerMembers(token, serverId);
    }
  }, [open, token, serverId]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setEmojiPickerState(null);
    setSelectedAddRoleId("");
    submitLockRef.current = false;
    setSubmitting(false);

    if (!menu) {
      setTitle("");
      setDescription("");
      setSelectionMode("multiple");
      setItems([]);
      return;
    }

    setTitle(menu.title);
    setDescription(menu.description ?? "");
    setSelectionMode(menu.selection_mode);

    const sortedItems = [...menu.items].sort((a, b) => a.position - b.position);
    setItems(
      sortedItems.map((item) => ({
        role_id: item.role_id,
        role_name: item.role_name,
        role_color: item.role_color,
        emoji: item.emoji ?? "",
        label: item.label ?? "",
        description: item.description ?? "",
      })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khởi tạo lại bản nháp khi mở modal hoặc đổi menu.id
  }, [open, menu?.id]);

  const resolvedItems = useMemo(() => {
    return items.map((item) => {
      if (!isRolesLoaded) {
        return {
          ...item,
          invalidReason: null as string | null,
        };
      }
      const liveRole = roleMap.get(item.role_id);
      let invalidReason: string | null = null;
      if (!liveRole) {
        invalidReason =
          "Vai trò này đã bị xóa khỏi máy chủ — hãy gỡ khỏi bảng trước khi lưu.";
      } else if (
        liveRole.is_default ||
        (liveRole.permissions & FORBIDDEN_SELF_ASSIGN_PERMS) !== 0
      ) {
        invalidReason =
          "Vai trò này đang có quyền quản trị/điều hành — không thể tự chọn, hãy gỡ khỏi bảng.";
      } else if (
        !isEffectiveOwner &&
        actorHighestPosition <= liveRole.position
      ) {
        invalidReason =
          "Vai trò này đang ngang hoặc cao hơn vai trò cao nhất của bạn — hãy gỡ khỏi bảng.";
      }
      return {
        ...item,
        role_name: liveRole?.name ?? item.role_name,
        role_color: liveRole?.color ?? item.role_color,
        invalidReason,
      };
    });
  }, [items, isRolesLoaded, roleMap, isEffectiveOwner, actorHighestPosition]);

  // Bubble-phase Escape so ZephordSelect / EmojiGifPicker (capture phase + stopPropagation) close first
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitLockRef.current) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const availableRoleOptions: ZephordSelectOption[] = useMemo(() => {
    const usedIds = new Set(items.map((it) => it.role_id));
    return safeRoles
      .filter((r) => !usedIds.has(r.id))
      .map((r) => ({
        value: r.id,
        label: r.name,
        icon: (
          <span
            className="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-white/20"
            style={{ backgroundColor: r.color || "#a855f7" }}
          />
        ),
      }));
  }, [safeRoles, items]);

  if (!open) return null;

  const handleAddRole = (roleId: string) => {
    setSelectedAddRoleId("");
    if (!roleId || items.length >= MAX_ITEMS) return;
    if (items.some((it) => it.role_id === roleId)) return;
    const role = roleMap.get(roleId);
    if (!role) return;

    setErrorMsg(null);
    setItems((prev) => [
      ...prev,
      {
        role_id: role.id,
        role_name: role.name,
        role_color: role.color,
        emoji: "",
        label: "",
        description: "",
      },
    ]);
  };

  const handleRemoveItem = (index: number) => {
    setEmojiPickerState((prev) => (prev?.index === index ? null : prev));
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleMoveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    setEmojiPickerState(null);
    setItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const updateItemField = (
    index: number,
    patch: Partial<Pick<DraftItem, "emoji" | "label" | "description">>,
  ) => {
    setItems((prev) =>
      prev.map((it, idx) => (idx === index ? { ...it, ...patch } : it)),
    );
  };

  const validateAndSubmit = async () => {
    if (!token || submitLockRef.current || !isRolesLoaded) return;

    const trimmedTitle = title.trim();
    const titleLen = utf8Length(trimmedTitle);
    if (titleLen === 0 || titleLen > MAX_TITLE_CHARS) {
      setErrorMsg("Tiêu đề bảng vai trò phải từ 1 đến 80 ký tự.");
      return;
    }
    if (CONTROL_CHAR_REGEX.test(trimmedTitle)) {
      setErrorMsg("Tiêu đề bảng vai trò không được chứa ký tự điều khiển.");
      return;
    }

    const trimmedDesc = description.trim();
    if (utf8Length(trimmedDesc) > MAX_DESC_CHARS) {
      setErrorMsg("Mô tả bảng vai trò không được vượt quá 300 ký tự.");
      return;
    }
    if (trimmedDesc && DESC_CONTROL_CHAR_REGEX.test(trimmedDesc)) {
      setErrorMsg("Mô tả bảng vai trò chứa ký tự điều khiển không hợp lệ.");
      return;
    }

    if (resolvedItems.length === 0 || resolvedItems.length > MAX_ITEMS) {
      setErrorMsg("Bảng vai trò tự chọn phải có từ 1 đến 25 mục.");
      return;
    }

    if (resolvedItems.some((it) => it.invalidReason !== null)) {
      setErrorMsg(
        "Vui lòng gỡ các vai trò không hợp lệ (đã bị xóa hoặc có quyền quản trị) trước khi lưu.",
      );
      return;
    }

    const seenRoles = new Set<string>();
    const payloadItems: RoleMenuItemInput[] = [];

    for (let i = 0; i < resolvedItems.length; i++) {
      const it = resolvedItems[i];
      if (seenRoles.has(it.role_id)) {
        setErrorMsg("Danh sách mục vai trò chứa vai trò bị trùng lặp.");
        return;
      }
      seenRoles.add(it.role_id);

      const trimmedLabel = it.label.trim();
      if (utf8Length(trimmedLabel) > MAX_ITEM_LABEL_CHARS) {
        setErrorMsg(
          `Nhãn hiển thị của "${it.role_name}" không được vượt quá 60 ký tự.`,
        );
        return;
      }
      if (trimmedLabel && CONTROL_CHAR_REGEX.test(trimmedLabel)) {
        setErrorMsg(
          `Nhãn hiển thị của "${it.role_name}" không được chứa ký tự điều khiển.`,
        );
        return;
      }

      const trimmedItemDesc = it.description.trim();
      if (utf8Length(trimmedItemDesc) > MAX_ITEM_DESC_CHARS) {
        setErrorMsg(
          `Mô tả ngắn của "${it.role_name}" không được vượt quá 120 ký tự.`,
        );
        return;
      }
      if (trimmedItemDesc && CONTROL_CHAR_REGEX.test(trimmedItemDesc)) {
        setErrorMsg(
          `Mô tả ngắn của "${it.role_name}" không được chứa ký tự điều khiển.`,
        );
        return;
      }

      const trimmedEmoji = it.emoji.trim();
      if (utf8Length(trimmedEmoji) > 64) {
        setErrorMsg("Biểu tượng cảm xúc không được vượt quá 64 ký tự.");
        return;
      }

      payloadItems.push({
        role_id: it.role_id,
        label: trimmedLabel || null,
        emoji: trimmedEmoji || null,
        description: trimmedItemDesc || null,
        position: i,
      });
    }

    submitLockRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const saved = isEditMode
        ? await api.updateRoleMenu(token, serverId, menu.id, {
            title: trimmedTitle,
            description: trimmedDesc || null,
            selection_mode: selectionMode,
            items: payloadItems,
          })
        : await api.createRoleMenu(token, serverId, {
            title: trimmedTitle,
            description: trimmedDesc || null,
            selection_mode: selectionMode,
            items: payloadItems,
          });

      useRoleMenuStore.getState().upsertMenu(serverId, saved);
      onClose();
    } catch (err) {
      setErrorMsg(
        formatVietnameseError(
          err,
          isEditMode
            ? "Không thể lưu thay đổi bảng vai trò."
            : "Không thể tạo bảng vai trò mới.",
        ),
      );
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4"
        onClick={(e) => {
          e.stopPropagation();
          if (!submitLockRef.current) onClose();
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="role-menu-editor-title"
      >
      <div
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#1a112b] px-5 py-4">
          <div className="min-w-0">
            <h2
              id="role-menu-editor-title"
              className="truncate text-base font-bold text-white"
            >
              {isEditMode
                ? "Chỉnh sửa bảng vai trò tự chọn"
                : "Tạo bảng vai trò tự chọn"}
            </h2>
            <p className="truncate text-xs text-[#b5bac1]">
              Chỉ cho phép thêm các vai trò trang trí an toàn (không có quyền quản trị)
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Đóng trình chỉnh sửa bảng vai trò"
            className="rounded-lg p-1.5 text-[#b5bac1] transition hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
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

          {/* Tiêu đề & Mô tả */}
          <div className="grid grid-cols-1 gap-3">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="role-menu-title-input"
                  className="text-xs font-semibold text-[#e2dff0]"
                >
                  Tiêu đề bảng <span className="text-pink-400">*</span>
                </label>
                <span className="text-[11px] text-[#949ba4]">
                  {utf8Length(title.trim())}/{MAX_TITLE_CHARS}
                </span>
              </div>
              <input
                id="role-menu-title-input"
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ví dụ: Màu tên, Sở thích, Thông báo..."
                className="w-full rounded-xl border border-purple-500/25 bg-[#1a112b] px-3 py-2 text-xs text-white placeholder-[#7c7394] outline-none transition focus:border-[#d946ef] focus:ring-1 focus:ring-[#d946ef]/40"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="role-menu-desc-input"
                  className="text-xs font-semibold text-[#e2dff0]"
                >
                  Mô tả (tùy chọn)
                </label>
                <span className="text-[11px] text-[#949ba4]">
                  {utf8Length(description.trim())}/{MAX_DESC_CHARS}
                </span>
              </div>
              <textarea
                id="role-menu-desc-input"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Hướng dẫn ngắn cho thành viên khi chọn vai trò..."
                className="w-full resize-none rounded-xl border border-purple-500/25 bg-[#1a112b] px-3 py-2 text-xs text-white placeholder-[#7c7394] outline-none transition focus:border-[#d946ef] focus:ring-1 focus:ring-[#d946ef]/40"
              />
            </div>

            {/* Chế độ chọn */}
            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[#e2dff0]">
                Chế độ chọn
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setSelectionMode("multiple")}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    selectionMode === "multiple"
                      ? "border-[#e879f9]/60 bg-gradient-to-r from-purple-600/25 to-pink-500/20 font-semibold text-white"
                      : "border-purple-500/20 bg-[#1a112b] text-[#b5bac1] hover:border-purple-400/40 hover:text-white"
                  }`}
                >
                  <div>Chọn nhiều</div>
                  <div className="mt-0.5 text-[10px] font-normal text-[#949ba4]">
                    Thành viên có thể nhận nhiều vai trò cùng lúc
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectionMode("single")}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    selectionMode === "single"
                      ? "border-pink-400/60 bg-gradient-to-r from-purple-600/25 to-pink-500/20 font-semibold text-white"
                      : "border-purple-500/20 bg-[#1a112b] text-[#b5bac1] hover:border-purple-400/40 hover:text-white"
                  }`}
                >
                  <div>Chọn tối đa 1</div>
                  <div className="mt-0.5 text-[10px] font-normal text-[#949ba4]">
                    Chọn vai trò mới sẽ tự gỡ vai trò cũ trong bảng
                  </div>
                </button>
              </div>
            </div>
          </div>

          {/* Danh sách vai trò trong bảng */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#e2dff0]">
                Vai trò trong bảng ({items.length}/{MAX_ITEMS})
              </span>
              {isRolesLoaded && safeRoles.length > 0 && (
                <div className="w-64">
                  <ZephordSelect
                    size="sm"
                    value={selectedAddRoleId}
                    options={availableRoleOptions}
                    onChange={handleAddRole}
                    disabled={items.length >= MAX_ITEMS || availableRoleOptions.length === 0}
                    placeholder={
                      items.length >= MAX_ITEMS
                        ? "Đã đạt tối đa 25 vai trò"
                        : availableRoleOptions.length === 0
                          ? "Đã thêm hết vai trò khả dụng"
                          : "+ Thêm vai trò vào bảng..."
                    }
                    ariaLabel="Thêm vai trò vào bảng"
                  />
                </div>
              )}
            </div>

            {!isRolesLoaded && items.length === 0 ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-purple-500/20 bg-[#1a112b]/70 px-4 py-6 text-xs text-[#b5bac1]">
                <Loader2 className="h-4 w-4 animate-spin text-[#e879f9]" />
                <span>Đang tải danh sách vai trò...</span>
              </div>
            ) : isRolesLoaded && safeRoles.length === 0 && items.length === 0 ? (
              <div className="rounded-xl border border-purple-500/20 bg-[#1a112b]/70 px-4 py-5 text-center text-xs text-[#b5bac1]">
                Máy chủ chưa có vai trò trang trí an toàn nào khả dụng. Hãy tạo
                vai trò thường (không bật quyền quản trị/điều hành) trong{" "}
                <span className="font-semibold text-[#e879f9]">
                  Cài đặt Máy chủ → Vai trò
                </span>
                .
              </div>
            ) : items.length === 0 ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-purple-500/25 bg-[#1a112b]/40 px-4 py-6 text-xs text-[#949ba4]">
                <Plus className="h-4 w-4 text-purple-400" />
                <span>Chọn ít nhất 1 vai trò ở danh sách phía trên để thêm vào bảng.</span>
              </div>
            ) : (
              <div className="space-y-2">
                {!isRolesLoaded && (
                  <div className="flex items-center gap-2 rounded-xl border border-purple-500/20 bg-[#1a112b]/70 px-3 py-2 text-xs text-[#b5bac1]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e879f9]" />
                    <span>Đang tải danh sách vai trò...</span>
                  </div>
                )}
                {resolvedItems.map((item, idx) => (
                  <div
                    key={item.role_id}
                    className={`rounded-xl border p-3 ${
                      item.invalidReason
                        ? "border-amber-500/45 bg-amber-500/10"
                        : "border-purple-500/20 bg-[#19102a]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-3 w-3 shrink-0 rounded-full ring-2 ring-white/10"
                          style={{
                            backgroundColor: item.role_color || "#a855f7",
                          }}
                        />
                        <span className="truncate text-xs font-bold text-white">
                          {item.role_name}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveItem(idx, -1)}
                          title="Di chuyển lên"
                          aria-label={`Di chuyển ${item.role_name} lên`}
                          className="rounded-lg p-1 text-[#b5bac1] transition hover:bg-white/10 hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === items.length - 1}
                          onClick={() => handleMoveItem(idx, 1)}
                          title="Di chuyển xuống"
                          aria-label={`Di chuyển ${item.role_name} xuống`}
                          className="rounded-lg p-1 text-[#b5bac1] transition hover:bg-white/10 hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(idx)}
                          title="Gỡ vai trò này"
                          aria-label={`Gỡ ${item.role_name}`}
                          className="rounded-lg p-1 text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-200"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {item.invalidReason && (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-200">
                        <span className="flex items-center gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                          <span>{item.invalidReason}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(idx)}
                          className="shrink-0 rounded-md bg-amber-500/25 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-amber-500/40"
                        >
                          Gỡ nhanh
                        </button>
                      </div>
                    )}

                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-[auto_1fr_1fr]">
                      {/* Emoji */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setEmojiPickerState({
                              index: idx,
                              rect,
                              element: e.currentTarget,
                            });
                          }}
                          title="Chọn biểu tượng cảm xúc"
                          className="flex h-8 items-center gap-1.5 rounded-lg border border-purple-500/25 bg-[#130d1f] px-2.5 text-xs text-[#e2dff0] transition hover:border-[#d946ef]"
                        >
                          {item.emoji ? (
                            <span className="inline-flex items-center text-sm leading-none">
                              <ReactionEmoji emoji={item.emoji} />
                            </span>
                          ) : (
                            <SmilePlus className="h-3.5 w-3.5 text-[#b5bac1]" />
                          )}
                          <span className="text-[11px] text-[#b5bac1]">
                            {item.emoji ? "Đổi" : "Emoji"}
                          </span>
                        </button>
                        {item.emoji && (
                          <button
                            type="button"
                            onClick={() =>
                              updateItemField(idx, { emoji: "" })
                            }
                            title="Xóa emoji"
                            aria-label="Xóa emoji"
                            className="rounded-lg p-1.5 text-[#949ba4] transition hover:bg-white/10 hover:text-white"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      {/* Nhãn hiển thị */}
                      <input
                        type="text"
                        value={item.label}
                        onChange={(e) =>
                          updateItemField(idx, { label: e.target.value })
                        }
                        placeholder={`Nhãn hiển thị (mặc định: ${item.role_name})`}
                        className="h-8 rounded-lg border border-purple-500/20 bg-[#130d1f] px-2.5 text-xs text-white placeholder-[#7c7394] outline-none transition focus:border-[#d946ef]"
                      />

                      {/* Mô tả ngắn */}
                      <input
                        type="text"
                        value={item.description}
                        onChange={(e) =>
                          updateItemField(idx, { description: e.target.value })
                        }
                        placeholder="Mô tả ngắn (tùy chọn)"
                        className="h-8 rounded-lg border border-purple-500/20 bg-[#130d1f] px-2.5 text-xs text-white placeholder-[#7c7394] outline-none transition focus:border-[#d946ef]"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-white/10 bg-[#1a112b] px-5 py-3.5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-xl border border-purple-500/25 bg-[#130d1f] px-4 py-2 text-xs font-semibold text-[#e2dff0] transition hover:bg-white/10 disabled:opacity-50"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={submitting || !isRolesLoaded}
            onClick={() => void validateAndSubmit()}
            className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>
              {submitting
                ? isEditMode
                  ? "Đang lưu..."
                  : "Đang tạo..."
                : isEditMode
                  ? "Lưu thay đổi"
                  : "Tạo bảng"}
            </span>
          </button>
        </div>
      </div>
      </div>

      {emojiPickerState && (
        <Suspense fallback={null}>
          <EmojiGifPicker
            showGifTab={false}
            mode="reaction"
            serverId={serverId}
            anchorRect={emojiPickerState.rect}
            anchorElement={emojiPickerState.element}
            align="left"
            position="bottom"
            onSelect={(emoji) => {
              updateItemField(emojiPickerState.index, { emoji });
              setEmojiPickerState(null);
            }}
            onClose={() => setEmojiPickerState(null)}
          />
        </Suspense>
      )}
    </>,
    document.body,
  );
}
