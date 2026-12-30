import { Check, Loader2, Search, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useSocialStore } from "../stores/useSocialStore";
import { Avatar } from "./Avatar";

interface CreateGroupDmModalProps {
  onClose: () => void;
}

const MAX_GROUP_FRIENDS = 9;
const MAX_GROUP_NAME_CHARS = 64;
const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/g;

export function CreateGroupDmModal({ onClose }: CreateGroupDmModalProps) {
  const token = useAuthStore((s) => s.token);
  const friends = useSocialStore((s) => s.friends);
  const blockedUsers = useSocialStore((s) => s.blockedUsers);
  const upsertGroupDmChannel = useSocialStore((s) => s.upsertGroupDmChannel);
  const selectDmChannel = useSocialStore((s) => s.selectDmChannel);

  const [groupName, setGroupName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitLockRef.current) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose]);

  const eligibleFriends = useMemo(() => {
    const blockedSet = new Set(blockedUsers.map((b) => b.user.id));
    return friends.filter((f) => !blockedSet.has(f.peer.id));
  }, [friends, blockedUsers]);

  const selectedFriends = useMemo(() => {
    const byId = new Map(eligibleFriends.map((f) => [f.peer.id, f]));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((f): f is NonNullable<typeof f> => Boolean(f));
  }, [eligibleFriends, selectedIds]);

  const filteredFriends = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return eligibleFriends;
    return eligibleFriends.filter((f) => {
      const displayName = (f.peer.display_name || "").toLowerCase();
      const username = f.peer.username.toLowerCase();
      return displayName.includes(q) || username.includes(q);
    });
  }, [eligibleFriends, searchQuery]);

  const trimmedName = groupName.trim();
  const nameCharCount = Array.from(trimmedName).length;
  const isAtLimit = selectedIds.length >= MAX_GROUP_FRIENDS;

  const toggleFriend = (userId: string) => {
    if (submitting) return;
    setError(null);
    setSelectedIds((prev) => {
      if (prev.includes(userId)) {
        return prev.filter((id) => id !== userId);
      }
      if (prev.length >= MAX_GROUP_FRIENDS) {
        return prev;
      }
      return [...prev, userId];
    });
  };

  const handleNameChange = (value: string) => {
    const sanitized = value.replace(CONTROL_CHAR_REGEX, "");
    const chars = Array.from(sanitized);
    if (chars.length <= MAX_GROUP_NAME_CHARS) {
      setGroupName(sanitized);
    } else {
      setGroupName(chars.slice(0, MAX_GROUP_NAME_CHARS).join(""));
    }
  };

  const handleSubmit = async () => {
    if (submitLockRef.current || submitting) return;
    if (!token) {
      setError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      return;
    }
    if (selectedIds.length === 0) {
      setError("Vui lòng chọn ít nhất 1 người bạn để tạo nhóm.");
      return;
    }
    if (nameCharCount > MAX_GROUP_NAME_CHARS) {
      setError(`Tên nhóm không được vượt quá ${MAX_GROUP_NAME_CHARS} ký tự.`);
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const channel = await api.createGroupDm(token, {
        member_ids: selectedIds,
        name: trimmedName ? trimmedName : null,
      });
      upsertGroupDmChannel(channel);
      void selectDmChannel(token, channel.id);
      onClose();
    } catch (err) {
      setError(
        formatVietnameseError(err, "Không thể tạo nhóm chat. Vui lòng thử lại."),
      );
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-group-dm-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[calc(100vh-32px)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-purple-500/15 px-5 py-4">
          <div className="min-w-0">
            <h2
              id="create-group-dm-title"
              className="flex items-center gap-2 text-base font-extrabold text-white"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white">
                <Users className="h-4 w-4" />
              </span>
              <span>Tạo nhóm chat mới</span>
            </h2>
            <p className="mt-1 text-xs text-[#9a8ec2]">
              Đã chọn{" "}
              <span className="font-bold text-[#e879f9]">
                {selectedIds.length}/{MAX_GROUP_FRIENDS}
              </span>{" "}
              bạn bè (tối đa 10 thành viên)
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            title="Đóng"
            className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
          {/* Group Name */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <label
                htmlFor="group-dm-name-input"
                className="font-semibold text-[#c4b5fd]"
              >
                Tên nhóm (tùy chọn)
              </label>
              <span
                className={`text-[11px] ${
                  nameCharCount >= MAX_GROUP_NAME_CHARS
                    ? "font-semibold text-[#f472b6]"
                    : "text-[#7c6ea8]"
                }`}
              >
                {nameCharCount} / {MAX_GROUP_NAME_CHARS}
              </span>
            </div>
            <input
              id="group-dm-name-input"
              type="text"
              value={groupName}
              disabled={submitting}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="Ví dụ: Hội cày rank tối nay..."
              className="w-full rounded-xl border border-purple-500/25 bg-[#1b132b] px-3 py-2 text-xs text-white placeholder-[#7c6ea8] outline-none transition focus:border-[#d946ef]"
            />
          </div>

          {/* Selected Chips */}
          {selectedFriends.length > 0 && (
            <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-purple-500/15 bg-[#191128] p-2">
              {selectedFriends.map((f) => {
                const name =
                  (f.peer.display_name || "").trim() || f.peer.username;
                return (
                  <span
                    key={f.peer.id}
                    className="inline-flex items-center gap-1 rounded-full border border-[#d946ef]/35 bg-[#2a1c42] px-2.5 py-0.5 text-[11px] font-semibold text-[#f5d0fe]"
                  >
                    <span className="max-w-[120px] truncate">{name}</span>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => toggleFriend(f.peer.id)}
                      title={`Bỏ chọn ${name}`}
                      className="rounded-full p-0.5 text-[#c4b5fd] transition hover:bg-[#3b275c] hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          {/* Friend Search */}
          <div className="flex items-center gap-2 rounded-xl border border-purple-500/25 bg-[#1b132b] px-3 py-2 focus-within:border-[#d946ef]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[#9a8ec2]" />
            <input
              type="text"
              autoFocus
              value={searchQuery}
              disabled={submitting}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm bạn bè theo tên hoặc @username..."
              className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#7c6ea8] outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                title="Xóa tìm kiếm"
                className="text-[#9a8ec2] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Friend List */}
          <div className="min-h-[160px] flex-1 space-y-1 overflow-y-auto pr-1">
            {eligibleFriends.length === 0 ? (
              <div className="flex h-36 flex-col items-center justify-center gap-1.5 text-center text-xs text-[#9a8ec2]">
                <Users className="h-6 w-6 text-[#7c6ea8]" />
                <span>Bạn chưa có bạn bè nào để thêm vào nhóm.</span>
              </div>
            ) : filteredFriends.length === 0 ? (
              <div className="flex h-36 items-center justify-center text-center text-xs text-[#9a8ec2]">
                Không tìm thấy bạn bè phù hợp.
              </div>
            ) : (
              filteredFriends.map((f) => {
                const isSelected = selectedIds.includes(f.peer.id);
                const disabled = submitting || (!isSelected && isAtLimit);
                const name =
                  (f.peer.display_name || "").trim() || f.peer.username;
                return (
                  <button
                    key={f.peer.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleFriend(f.peer.id)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                      isSelected
                        ? "bg-[#2a1c42] text-white ring-1 ring-[#d946ef]/40"
                        : disabled
                          ? "cursor-not-allowed opacity-45 text-[#9a8ec2]"
                          : "text-[#c4b5fd] hover:bg-[#221736] hover:text-white"
                    }`}
                  >
                    <Avatar
                      name={name}
                      avatarUrl={f.peer.avatar_url}
                      size="sm"
                      status={f.peer.status}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-white">
                        {name}
                      </div>
                      <div className="truncate text-[11px] text-[#9a8ec2]">
                        @{f.peer.username}
                      </div>
                    </div>
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                        isSelected
                          ? "border-[#d946ef] bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white"
                          : "border-purple-500/35 bg-[#120d1d]"
                      }`}
                    >
                      {isSelected && <Check className="h-3.5 w-3.5" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-purple-500/15 px-5 py-3.5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-xl border border-purple-500/25 bg-[#1e1530] px-4 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#291d42] hover:text-white disabled:opacity-40"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={selectedIds.length === 0 || submitting}
            onClick={() => void handleSubmit()}
            className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white transition disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{submitting ? "Đang tạo..." : "Tạo nhóm"}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default CreateGroupDmModal;
