import {
  AlertTriangle,
  Crown,
  Loader2,
  LogOut,
  Pencil,
  RotateCcw,
  Search,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import {
  getDmChannelTitle,
  useSocialStore,
} from "../stores/useSocialStore";
import type { DmChannel, PublicUserProfile } from "../types/api";
import { Avatar } from "./Avatar";
import { ResizeHandle } from "./ResizeHandle";

export interface GroupDmMembersPanelProps {
  channel: DmChannel;
  panelVisible: boolean;
  width: number;
  onResize: (nextWidth: number, persist: boolean) => void;
  onResetWidth: () => void;
  renameSignal: number;
}

const MAX_GROUP_MEMBERS = 10;
const MAX_GROUP_NAME_CHARS = 64;
const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/g;

type ActiveModal =
  | { kind: "rename" }
  | { kind: "add" }
  | { kind: "kick"; member: PublicUserProfile }
  | { kind: "leave" }
  | null;

function getMemberDisplayName(member: PublicUserProfile): string {
  return (member.display_name || "").trim() || member.username || "Thành viên";
}

export function GroupDmMembersPanel({
  channel,
  panelVisible,
  width,
  onResize,
  onResetWidth,
  renameSignal,
}: GroupDmMembersPanelProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);

  const friends = useSocialStore((s) => s.friends);
  const blockedUsers = useSocialStore((s) => s.blockedUsers);
  const applyGroupDmUpdate = useSocialStore((s) => s.applyGroupDmUpdate);
  const applyGroupDmMemberRemoved = useSocialStore(
    (s) => s.applyGroupDmMemberRemoved,
  );
  const enterHome = useSocialStore((s) => s.enterHome);

  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [friendSearch, setFriendSearch] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [addingUserId, setAddingUserId] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const actionLockRef = useRef(false);
  const lastRenameSignalRef = useRef(renameSignal);

  const members = channel.members ?? [];
  const memberCount = members.length;
  const isFull = memberCount >= MAX_GROUP_MEMBERS;
  const isOwner = Boolean(
    currentUser?.id && channel.owner_id === currentUser.id,
  );
  const channelTitle = getDmChannelTitle(channel, currentUser?.id);

  const openRenameModal = useCallback(() => {
    if (actionLockRef.current) return;
    setRenameDraft(channel.name ?? "");
    setModalError(null);
    setActiveModal({ kind: "rename" });
  }, [channel.name]);

  const openAddModal = useCallback(() => {
    if (actionLockRef.current || isFull) return;
    setFriendSearch("");
    setModalError(null);
    setActiveModal({ kind: "add" });
  }, [isFull]);

  const openKickModal = useCallback((member: PublicUserProfile) => {
    if (actionLockRef.current) return;
    setModalError(null);
    setActiveModal({ kind: "kick", member });
  }, []);

  const openLeaveModal = useCallback(() => {
    if (actionLockRef.current) return;
    setModalError(null);
    setActiveModal({ kind: "leave" });
  }, []);

  const closeModal = useCallback(() => {
    if (actionLockRef.current || submitting || addingUserId !== null) return;
    setActiveModal(null);
    setModalError(null);
  }, [submitting, addingUserId]);

  useEffect(() => {
    setActiveModal(null);
    setModalError(null);
    setSubmitting(false);
    setAddingUserId(null);
    actionLockRef.current = false;
    lastRenameSignalRef.current = renameSignal;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id]);

  useEffect(() => {
    if (renameSignal !== lastRenameSignalRef.current) {
      lastRenameSignalRef.current = renameSignal;
      if (renameSignal > 0) {
        openRenameModal();
      }
    }
  }, [renameSignal, openRenameModal]);

  useEffect(() => {
    if (!activeModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!actionLockRef.current) {
          setActiveModal(null);
          setModalError(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeModal]);

  const handleRenameInput = (raw: string) => {
    const cleaned = raw.replace(CONTROL_CHAR_REGEX, "");
    const chars = Array.from(cleaned);
    setRenameDraft(
      chars.length <= MAX_GROUP_NAME_CHARS
        ? cleaned
        : chars.slice(0, MAX_GROUP_NAME_CHARS).join(""),
    );
  };

  const trimmedRename = renameDraft.trim();
  const renameCharCount = Array.from(trimmedRename).length;

  const submitRename = async (nextName: string | null) => {
    if (actionLockRef.current || submitting) return;
    if (!token) {
      setModalError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      return;
    }
    if (nextName !== null && Array.from(nextName).length > MAX_GROUP_NAME_CHARS) {
      setModalError(`Tên nhóm không được vượt quá ${MAX_GROUP_NAME_CHARS} ký tự.`);
      return;
    }

    actionLockRef.current = true;
    setSubmitting(true);
    setModalError(null);
    try {
      const updated = await api.updateGroupDm(token, channel.id, {
        name: nextName,
      });
      applyGroupDmUpdate(updated);
      setActiveModal(null);
    } catch (err) {
      setModalError(
        formatVietnameseError(err, "Không thể đổi tên nhóm. Vui lòng thử lại."),
      );
    } finally {
      actionLockRef.current = false;
      setSubmitting(false);
    }
  };

  const addableFriends = useMemo(() => {
    const memberIdSet = new Set(members.map((m) => m.id));
    const blockedIdSet = new Set(blockedUsers.map((b) => b.user.id));
    return friends.filter(
      (f) =>
        (!f.status || f.status === "accepted") &&
        !memberIdSet.has(f.peer.id) &&
        !blockedIdSet.has(f.peer.id),
    );
  }, [friends, members, blockedUsers]);

  const filteredAddableFriends = useMemo(() => {
    const q = friendSearch.trim().toLowerCase();
    if (!q) return addableFriends;
    return addableFriends.filter((f) => {
      const dName = (f.peer.display_name || "").toLowerCase();
      const uName = f.peer.username.toLowerCase();
      return dName.includes(q) || uName.includes(q);
    });
  }, [addableFriends, friendSearch]);

  const handleAddFriend = async (userId: string) => {
    if (actionLockRef.current || addingUserId !== null || isFull) return;
    if (!token) {
      setModalError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      return;
    }

    actionLockRef.current = true;
    setAddingUserId(userId);
    setModalError(null);
    try {
      const updated = await api.addGroupDmMember(token, channel.id, userId);
      applyGroupDmUpdate(updated);
    } catch (err) {
      setModalError(
        formatVietnameseError(
          err,
          "Không thể thêm thành viên vào nhóm. Vui lòng thử lại.",
        ),
      );
    } finally {
      actionLockRef.current = false;
      setAddingUserId(null);
    }
  };

  const handleKickMember = async (target: PublicUserProfile) => {
    if (actionLockRef.current || submitting) return;
    if (!token) {
      setModalError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      return;
    }

    actionLockRef.current = true;
    setSubmitting(true);
    setModalError(null);
    try {
      const res = await api.removeGroupDmMember(token, channel.id, target.id);
      applyGroupDmMemberRemoved(
        channel.id,
        target.id,
        currentUser?.id ?? null,
        res.new_owner_id,
      );
      setActiveModal(null);
    } catch (err) {
      setModalError(
        formatVietnameseError(
          err,
          "Không thể mời thành viên ra khỏi nhóm. Vui lòng thử lại.",
        ),
      );
    } finally {
      actionLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleLeaveGroup = async () => {
    if (actionLockRef.current || submitting) return;
    if (!token || !currentUser) {
      setModalError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      return;
    }

    actionLockRef.current = true;
    setSubmitting(true);
    setModalError(null);
    try {
      await api.removeGroupDmMember(token, channel.id, "@me");
      const dmCall = useDmCallStore.getState();
      if (dmCall.isGroupCall && dmCall.dmChannelId === channel.id) {
        await dmCall.leaveGroupCall({ silent: true });
      }
      applyGroupDmMemberRemoved(
        channel.id,
        currentUser.id,
        currentUser.id,
        null,
      );
      enterHome("friends");
      setActiveModal(null);
    } catch (err) {
      setModalError(
        formatVietnameseError(err, "Không thể rời khỏi nhóm. Vui lòng thử lại."),
      );
    } finally {
      actionLockRef.current = false;
      setSubmitting(false);
    }
  };

  const leaveWarningText =
    memberCount <= 1
      ? "Bạn là thành viên cuối cùng trong nhóm. Nếu rời đi, nhóm chat này và toàn bộ lịch sử tin nhắn sẽ bị xóa vĩnh viễn và không thể khôi phục."
      : isOwner
        ? "Bạn đang là Trưởng nhóm. Sau khi bạn rời đi, quyền Trưởng nhóm sẽ tự động chuyển cho thành viên vào nhóm sớm nhất tiếp theo."
        : "Bạn sẽ không còn xem được tin nhắn hay tham gia phòng thoại của nhóm này nữa cho đến khi được bạn bè thêm lại.";

  const modalPortal =
    activeModal !== null
      ? createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
            onClick={closeModal}
          >
            {activeModal.kind === "rename" && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="group-dm-rename-title"
                onClick={(e) => e.stopPropagation()}
                className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 px-5 py-4">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white">
                      <Pencil className="h-4 w-4" />
                    </span>
                    <div>
                      <h2
                        id="group-dm-rename-title"
                        className="text-base font-extrabold text-white"
                      >
                        Đổi tên nhóm
                      </h2>
                      <p className="text-xs text-[#9a8ec2]">
                        Mọi thành viên trong nhóm đều có thể đổi tên nhóm
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={closeModal}
                    title="Đóng"
                    className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRename(trimmedRename ? trimmedRename : null);
                  }}
                  className="flex flex-col gap-3.5 px-5 py-4"
                >
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <label
                        htmlFor="rename-group-dm-input"
                        className="font-semibold text-[#c4b5fd]"
                      >
                        Tên nhóm
                      </label>
                      <span
                        className={`text-[11px] tabular-nums ${
                          renameCharCount >= MAX_GROUP_NAME_CHARS
                            ? "font-semibold text-[#f472b6]"
                            : "text-[#7c6ea8]"
                        }`}
                      >
                        {renameCharCount} / {MAX_GROUP_NAME_CHARS}
                      </span>
                    </div>
                    <input
                      id="rename-group-dm-input"
                      type="text"
                      autoFocus
                      disabled={submitting}
                      value={renameDraft}
                      onChange={(e) => handleRenameInput(e.target.value)}
                      placeholder="Để trống để dùng tên các thành viên..."
                      className="w-full rounded-xl border border-purple-500/25 bg-[#1b132b] px-3.5 py-2.5 text-xs text-white placeholder-[#7c6ea8] outline-none transition focus:border-[#d946ef]"
                    />
                  </div>

                  {modalError && (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                      {modalError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-purple-500/15 pt-3.5">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void submitRename(null)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#1b132b] px-3 py-2 text-xs font-semibold text-[#d8b4fe] transition hover:border-[#d946ef]/60 hover:bg-[#251a3a] hover:text-white disabled:opacity-45"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Đặt lại tên mặc định</span>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={closeModal}
                        className="rounded-xl border border-purple-500/25 bg-[#1e1530] px-4 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#291d42] hover:text-white disabled:opacity-45"
                      >
                        Hủy
                      </button>
                      <button
                        type="submit"
                        disabled={submitting}
                        className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white transition disabled:opacity-45"
                      >
                        {submitting && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        <span>Lưu</span>
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            )}

            {activeModal.kind === "add" && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="group-dm-add-title"
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-[calc(100vh-32px)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 px-5 py-4">
                  <div className="min-w-0">
                    <h2
                      id="group-dm-add-title"
                      className="flex items-center gap-2 text-base font-extrabold text-white"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white">
                        <UserPlus className="h-4 w-4" />
                      </span>
                      <span className="truncate">Thêm bạn vào nhóm</span>
                    </h2>
                    <p className="mt-1 text-xs text-[#9a8ec2]">
                      Hiện có{" "}
                      <span className="font-bold text-[#e879f9]">
                        {memberCount}/{MAX_GROUP_MEMBERS}
                      </span>{" "}
                      thành viên
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={addingUserId !== null}
                    onClick={closeModal}
                    title="Đóng"
                    className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
                  <div className="flex items-center gap-2 rounded-xl border border-purple-500/25 bg-[#1b132b] px-3 py-2 focus-within:border-[#d946ef]">
                    <Search className="h-3.5 w-3.5 shrink-0 text-[#9a8ec2]" />
                    <input
                      type="text"
                      autoFocus
                      value={friendSearch}
                      onChange={(e) => setFriendSearch(e.target.value)}
                      placeholder="Tìm bạn bè theo tên hoặc @username..."
                      className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#7c6ea8] outline-none"
                    />
                    {friendSearch && (
                      <button
                        type="button"
                        onClick={() => setFriendSearch("")}
                        title="Xóa tìm kiếm"
                        className="text-[#9a8ec2] hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {isFull && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      Nhóm đã đạt giới hạn tối đa 10/10 thành viên.
                    </div>
                  )}

                  <div className="min-h-[180px] flex-1 space-y-1 overflow-y-auto pr-1">
                    {addableFriends.length === 0 ? (
                      <div className="flex h-40 flex-col items-center justify-center gap-1.5 text-center text-xs text-[#9a8ec2]">
                        <Users className="h-6 w-6 text-[#7c6ea8]" />
                        <span>
                          Không còn bạn bè nào khả dụng để thêm vào nhóm này.
                        </span>
                      </div>
                    ) : filteredAddableFriends.length === 0 ? (
                      <div className="flex h-40 items-center justify-center text-center text-xs text-[#9a8ec2]">
                        Không tìm thấy bạn bè phù hợp.
                      </div>
                    ) : (
                      filteredAddableFriends.map((f) => {
                        const fName = getMemberDisplayName(f.peer);
                        const isAddingThis = addingUserId === f.peer.id;
                        const rowDisabled = isFull || addingUserId !== null;
                        return (
                          <div
                            key={f.peer.id}
                            className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 transition hover:bg-[#1e1530]"
                          >
                            <Avatar
                              name={fName}
                              avatarUrl={f.peer.avatar_url}
                              size="sm"
                              status={f.peer.status || "offline"}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-semibold text-white">
                                {fName}
                              </div>
                              <div className="truncate text-[11px] text-[#9a8ec2]">
                                @{f.peer.username}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={rowDisabled}
                              onClick={() => void handleAddFriend(f.peer.id)}
                              className="btn-accent-gradient inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-white transition disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {isAddingThis && (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              )}
                              <span>{isAddingThis ? "Đang thêm..." : "Thêm"}</span>
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {modalError && (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                      {modalError}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end border-t border-purple-500/15 px-5 py-3.5">
                  <button
                    type="button"
                    disabled={addingUserId !== null}
                    onClick={closeModal}
                    className="rounded-xl border border-purple-500/25 bg-[#1e1530] px-4 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#291d42] hover:text-white disabled:opacity-45"
                  >
                    Đóng
                  </button>
                </div>
              </div>
            )}

            {activeModal.kind === "kick" && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="group-dm-kick-title"
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 px-5 py-4">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
                      <UserMinus className="h-4 w-4" />
                    </span>
                    <h2
                      id="group-dm-kick-title"
                      className="truncate text-base font-extrabold text-white"
                    >
                      Mời {getMemberDisplayName(activeModal.member)} ra khỏi nhóm?
                    </h2>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={closeModal}
                    title="Đóng"
                    className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="space-y-3 px-5 py-4 text-xs leading-relaxed text-[#c4b5fd]">
                  <p>
                    <strong className="text-white">
                      {getMemberDisplayName(activeModal.member)}
                    </strong>{" "}
                    sẽ bị mời ra khỏi nhóm trò chuyện này và không thể xem thêm
                    tin nhắn mới cho đến khi được thêm lại.
                  </p>
                  {modalError && (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                      {modalError}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-purple-500/15 px-5 py-3.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={closeModal}
                    className="rounded-xl border border-purple-500/25 bg-[#1e1530] px-4 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#291d42] hover:text-white disabled:opacity-45"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleKickMember(activeModal.member)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-500 disabled:opacity-50"
                  >
                    {submitting && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Mời ra khỏi nhóm</span>
                  </button>
                </div>
              </div>
            )}

            {activeModal.kind === "leave" && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="group-dm-leave-title"
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 px-5 py-4">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
                      <AlertTriangle className="h-4 w-4" />
                    </span>
                    <h2
                      id="group-dm-leave-title"
                      className="truncate text-base font-extrabold text-white"
                    >
                      Rời khỏi &ldquo;{channelTitle}&rdquo;?
                    </h2>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={closeModal}
                    title="Đóng"
                    className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="space-y-3 px-5 py-4 text-xs leading-relaxed text-[#c4b5fd]">
                  <p>{leaveWarningText}</p>
                  {modalError && (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                      {modalError}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-purple-500/15 px-5 py-3.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={closeModal}
                    className="rounded-xl border border-purple-500/25 bg-[#1e1530] px-4 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#291d42] hover:text-white disabled:opacity-45"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleLeaveGroup()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-500 disabled:opacity-50"
                  >
                    {submitting && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Rời nhóm</span>
                  </button>
                </div>
              </div>
            )}
          </div>,
          document.body,
        )
      : null;

  if (!panelVisible) {
    return modalPortal;
  }

  return (
    <>
      <aside
        style={{ width }}
        className="relative hidden shrink-0 border-l border-[#1e1f22] bg-[#161122] lg:flex lg:flex-col"
      >
        <ResizeHandle
          edge="left"
          width={width}
          onResize={onResize}
          onReset={onResetWidth}
        />

        {/* Panel Header */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-purple-500/15 px-3 py-2.5">
          <span className="text-[11px] font-extrabold tracking-wider text-[#b4a7d6]">
            THÀNH VIÊN — {memberCount}/{MAX_GROUP_MEMBERS}
          </span>

          <button
            type="button"
            disabled={isFull}
            onClick={openAddModal}
            title={
              isFull
                ? "Nhóm đã đạt tối đa 10 thành viên"
                : "Thêm bạn bè vào nhóm"
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#d946ef]/35 bg-[#26183d] px-2 py-1 text-[11px] font-bold text-[#f5d0fe] transition hover:border-[#e879f9] hover:bg-[#332052] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span>+ Thêm bạn</span>
          </button>
        </div>

        {/* Member List */}
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
          {members.map((member) => {
            const memberName = getMemberDisplayName(member);
            const isMemberOwner = member.id === channel.owner_id;
            const isMe = member.id === currentUser?.id;
            const canKickThisMember = isOwner && !isMe;

            return (
              <div
                key={member.id}
                className="group flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 transition hover:bg-[#231936]"
              >
                <button
                  type="button"
                  onClick={(e) =>
                    openProfilePopout(
                      member.id,
                      e.currentTarget.getBoundingClientRect(),
                    )
                  }
                  className="flex min-w-0 flex-1 items-center gap-2 text-left focus:outline-none"
                >
                  <Avatar
                    name={memberName}
                    avatarUrl={member.avatar_url}
                    size="sm"
                    status={member.status || "offline"}
                  />
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <span className="min-w-0 truncate text-xs font-semibold text-[#ede9fe] group-hover:text-white">
                      {memberName}
                    </span>
                    {isMemberOwner && (
                      <span
                        title="Trưởng nhóm"
                        className="shrink-0 text-amber-400"
                      >
                        <Crown className="h-3.5 w-3.5 fill-amber-400/20" />
                      </span>
                    )}
                    {isMe && (
                      <span className="shrink-0 text-[10px] font-medium text-[#9a8ec2]">
                        (Bạn)
                      </span>
                    )}
                  </div>
                </button>

                {canKickThisMember && (
                  <button
                    type="button"
                    title="Mời ra khỏi nhóm"
                    aria-label="Mời ra khỏi nhóm"
                    onClick={() => openKickModal(member)}
                    className="shrink-0 rounded-lg p-1.5 text-[#9a8ec2] opacity-75 transition hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100"
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Bottom Group Actions */}
        <div className="shrink-0 space-y-1.5 border-t border-purple-500/15 bg-[#120d1d] p-2.5">
          <button
            type="button"
            onClick={openRenameModal}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#221836] px-3 py-2 text-xs font-semibold text-[#ede9fe] transition hover:border-[#d946ef]/60 hover:bg-[#2c1f46] hover:text-white"
          >
            <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
            <span className="truncate">Đổi tên nhóm</span>
          </button>

          <button
            type="button"
            onClick={openLeaveModal}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 transition hover:border-rose-400/50 hover:bg-rose-500/20 hover:text-rose-200"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="truncate">Rời nhóm</span>
          </button>
        </div>
      </aside>

      {modalPortal}
    </>
  );
}

export default GroupDmMembersPanel;
