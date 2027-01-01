import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Folder, Hash, Lock, Volume2, X } from "lucide-react";
import { hasPermission, PERM } from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type {
  ChannelCategory,
  ChannelKind,
  Role,
  ServerMember,
} from "../types/api";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";
import { ZephordToggle } from "./ui/ZephordToggle";

interface CreateChannelModalProps {
  serverId: string | null;
  defaultKind?: ChannelKind;
  initialCategoryId?: string | null;
  onClose: () => void;
}

const EMPTY_ROLES: Role[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_CATEGORIES: ChannelCategory[] = [];

export function CreateChannelModal({
  serverId,
  defaultKind = "text",
  initialCategoryId = null,
  onClose,
}: CreateChannelModalProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ChannelKind>(defaultKind);
  const [topic, setTopic] = useState("");
  const [categoryId, setCategoryId] = useState<string>(initialCategoryId ?? "");
  const [isPrivate, setIsPrivate] = useState(false);
  const [allowedRoleIds, setAllowedRoleIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const userTouchedRolesRef = useRef(false);

  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const server = useChatStore((s) =>
    serverId ? (s.servers.find((sv) => sv.id === serverId) ?? null) : null,
  );
  const categories = useChatStore((s) =>
    serverId
      ? (s.categoriesByServer[serverId] ?? EMPTY_CATEGORIES)
      : EMPTY_CATEGORIES,
  );
  const roles = useChatStore((s) =>
    serverId ? (s.rolesByServer[serverId] ?? EMPTY_ROLES) : EMPTY_ROLES,
  );
  const members = useChatStore((s) =>
    serverId ? (s.membersByServer[serverId] ?? EMPTY_MEMBERS) : EMPTY_MEMBERS,
  );
  const loadServerRoles = useChatStore((s) => s.loadServerRoles);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const createChannel = useChatStore((s) => s.createChannel);

  useEffect(() => {
    if (!serverId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [serverId, onClose]);

  useEffect(() => {
    if (!token || !serverId) return;
    if (roles.length === 0) {
      void loadServerRoles(token, serverId);
    }
    if (members.length === 0) {
      void loadServerMembers(token, serverId);
    }
  }, [
    token,
    serverId,
    roles.length,
    members.length,
    loadServerRoles,
    loadServerMembers,
  ]);

  const customRoles = useMemo(
    () =>
      roles
        .filter((r) => !r.is_default)
        .sort((a, b) => b.position - a.position),
    [roles],
  );

  const isOwnerOrAdmin = useMemo(() => {
    if (!server || !currentUser) return false;
    return (
      server.owner_id === currentUser.id ||
      hasPermission(server.my_permissions, PERM.ADMINISTRATOR)
    );
  }, [server, currentUser]);

  const myCustomRoles = useMemo(() => {
    if (!currentUser) return [];
    const myMember = members.find((m) => m.user_id === currentUser.id);
    if (!myMember) return [];
    return customRoles.filter((r) => myMember.role_ids.includes(r.id));
  }, [currentUser, members, customRoles]);

  const myPreferredRoleIds = useMemo(() => {
    if (myCustomRoles.length === 0) return [];
    const managingRoles = myCustomRoles.filter((r) =>
      hasPermission(r.permissions, PERM.MANAGE_CHANNELS),
    );
    if (managingRoles.length > 0) {
      return managingRoles.map((r) => r.id);
    }
    return [myCustomRoles[0].id];
  }, [myCustomRoles]);

  useEffect(() => {
    if (
      isPrivate &&
      !isOwnerOrAdmin &&
      !userTouchedRolesRef.current &&
      allowedRoleIds.length === 0 &&
      myPreferredRoleIds.length > 0
    ) {
      setAllowedRoleIds(myPreferredRoleIds);
    }
  }, [isPrivate, isOwnerOrAdmin, allowedRoleIds.length, myPreferredRoleIds]);

  useEffect(() => {
    setCategoryId(initialCategoryId ?? "");
  }, [initialCategoryId, serverId]);

  const categoryOptions = useMemo<ZephordSelectOption[]>(
    () => [
      { value: "", label: "Không thuộc danh mục" },
      ...categories.map((cat) => ({
        value: cat.id,
        label: cat.name,
        icon: <Folder className="h-3.5 w-3.5 text-[#949ba4]" />,
      })),
    ],
    [categories],
  );

  if (!serverId) return null;

  const willLockSelfOut =
    isPrivate &&
    !isOwnerOrAdmin &&
    !myCustomRoles.some((r) => allowedRoleIds.includes(r.id));

  const handleTogglePrivate = () => {
    setIsPrivate((prev) => {
      const next = !prev;
      if (next && !isOwnerOrAdmin) {
        userTouchedRolesRef.current = false;
        setAllowedRoleIds((curr) => {
          if (myCustomRoles.some((r) => curr.includes(r.id))) {
            return curr;
          }
          return Array.from(new Set([...curr, ...myPreferredRoleIds]));
        });
      }
      return next;
    });
  };

  const toggleAllowedRole = (roleId: string) => {
    userTouchedRolesRef.current = true;
    setAllowedRoleIds((prev) =>
      prev.includes(roleId)
        ? prev.filter((id) => id !== roleId)
        : [...prev, roleId],
    );
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!token || !serverId) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Vui lòng nhập tên kênh.");
      return;
    }
    if (trimmed.length > 100) {
      setError("Tên kênh không được vượt quá 100 ký tự.");
      return;
    }

    const trimmedTopic = topic.trim();
    if (kind === "text" && trimmedTopic.length > 500) {
      setError("Chủ đề kênh không được vượt quá 500 ký tự.");
      return;
    }

    setError(null);
    setName("");
    setTopic("");
    onClose();

    void createChannel(token, serverId, {
      name: trimmed,
      kind,
      ...(kind === "text" && trimmedTopic ? { topic: trimmedTopic } : {}),
      category_id: categoryId || null,
      is_private: isPrivate,
      ...(isPrivate ? { allowed_role_ids: allowedRoleIds } : {}),
    }).catch(() => {
      // chatStore rolls back optimistic channel and shows wsError
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-[#1e1f22] bg-[#313338] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-white">Tạo Kênh mới</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Loại kênh
            </label>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setKind("text")}
                className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                  kind === "text"
                    ? "border-[var(--zp-accent)] bg-[#404249] text-white"
                    : "border-[#2b2d31] bg-[#2b2d31] text-[#b5bac1] hover:bg-[#383a40]"
                }`}
              >
                <Hash className="h-5 w-5 text-[#949ba4]" />
                <div>
                  <div className="text-sm font-medium">Kênh văn bản</div>
                  <div className="text-xs text-[#949ba4]">
                    Gửi tin nhắn, hình ảnh và trò chuyện trực tiếp
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setKind("voice")}
                className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                  kind === "voice"
                    ? "border-[var(--zp-accent)] bg-[#404249] text-white"
                    : "border-[#2b2d31] bg-[#2b2d31] text-[#b5bac1] hover:bg-[#383a40]"
                }`}
              >
                <Volume2 className="h-5 w-5 text-[#949ba4]" />
                <div>
                  <div className="text-sm font-medium">Kênh thoại</div>
                  <div className="text-xs text-[#949ba4]">
                    Trò chuyện bằng giọng nói, camera và chia sẻ màn hình
                  </div>
                </div>
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Tên kênh
            </label>
            <input
              type="text"
              maxLength={100}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              placeholder={kind === "text" ? "kênh-mới" : "Phòng họp"}
              className={`w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ${
                error
                  ? "ring-rose-500/80 focus:ring-rose-500"
                  : "ring-transparent focus:ring-[var(--zp-accent)]"
              }`}
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Danh mục
            </label>
            <ZephordSelect
              value={categoryId}
              options={categoryOptions}
              onChange={setCategoryId}
              ariaLabel="Chọn danh mục kênh"
              className="w-full"
            />
          </div>

          {kind === "text" && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                  Chủ đề kênh (tùy chọn)
                </label>
                <span className="font-mono text-[11px] text-[#949ba4]">
                  {topic.length}/500
                </span>
              </div>
              <input
                type="text"
                maxLength={500}
                value={topic}
                onChange={(e) => {
                  setTopic(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Mô tả ngắn gọn nội dung kênh..."
                className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[var(--zp-accent)]"
              />
            </div>
          )}

          {/* Private Channel Toggle */}
          <div className="space-y-3 rounded-xl border border-[#3f4147]/80 bg-[#2b2d31] p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <Lock className="h-4 w-4 shrink-0 text-[#e879f9]" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">
                    Kênh riêng tư
                  </div>
                  <div className="text-xs text-[#949ba4]">
                    Chỉ các vai trò được chọn và quản trị viên mới có thể xem kênh này.
                  </div>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={isPrivate}
                onClick={handleTogglePrivate}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition ${
                  isPrivate ? "bg-[#b545f0]" : "bg-[#4e5058]"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                    isPrivate ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            {isPrivate && (
              <div className="border-t border-[#3f4147]/70 pt-3">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                  Ai có thể truy cập kênh này?
                </div>
                {customRoles.length === 0 ? (
                  <p className="rounded-lg bg-[#1e1f22] px-3 py-2 text-xs text-[#949ba4]">
                    Máy chủ chưa có vai trò tùy chỉnh nào. Chỉ Chủ máy chủ và Quản trị viên sẽ thấy kênh này.
                  </p>
                ) : (
                  <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                    {customRoles.map((role) => {
                      const checked = allowedRoleIds.includes(role.id);
                      return (
                        <label
                          key={role.id}
                          className="flex cursor-pointer items-center justify-between gap-2.5 rounded-lg bg-[#1e1f22] px-3 py-2 text-sm transition hover:bg-[#232428]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{
                                backgroundColor: role.color ?? "#99AAB5",
                              }}
                            />
                            <span className="truncate font-medium text-[#ede9fe]">
                              {role.name}
                            </span>
                          </div>
                          <ZephordToggle
                            variant="switch"
                            checked={checked}
                            onChange={() => toggleAllowedRole(role.id)}
                            ariaLabel={role.name}
                          />
                        </label>
                      );
                    })}
                  </div>
                )}

                {willLockSelfOut && (
                  <div className="mt-2.5 flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/12 px-3 py-2.5 text-xs text-amber-200">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <span>
                        {myCustomRoles.length > 0
                          ? "Bạn không phải Chủ máy chủ/Quản trị viên và đã bỏ chọn toàn bộ vai trò mình đang giữ. Nếu tạo kênh lúc này, chính bạn sẽ không thể nhìn thấy kênh vừa tạo."
                          : "Bạn không phải Chủ máy chủ/Quản trị viên và chưa giữ vai trò tùy chỉnh nào, nên sẽ không thể truy cập kênh riêng tư sau khi tạo."}
                      </span>
                    </div>
                    {myPreferredRoleIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          userTouchedRolesRef.current = false;
                          setAllowedRoleIds((curr) =>
                            Array.from(
                              new Set([...curr, ...myPreferredRoleIds]),
                            ),
                          );
                        }}
                        className="self-start rounded-md bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition hover:bg-amber-500/35"
                      >
                        Chọn lại vai trò của tôi
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-4 py-2 text-sm font-medium text-[#dbdee1] hover:underline"
            >
              Hủy
            </button>
            <button
              type="submit"
              className="btn-accent-gradient flex items-center gap-2 rounded-md px-4 py-2 text-sm font-semibold text-white transition"
            >
              Tạo Kênh
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
