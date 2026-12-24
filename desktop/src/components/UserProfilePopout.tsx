import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Ban,
  Check,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Phone,
  Shield,
  ShieldOff,
  UserCheck,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSocialStore } from "../stores/useSocialStore";
import type {
  PublicUserProfile,
  Role,
  ServerMember,
  ServerWithChannels,
} from "../types/api";
import {
  UserProfileCard,
  type ProfileRoleBadge,
  type UserProfileCardData,
} from "./UserProfileCard";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

interface UserProfilePopoutProps {
  server: ServerWithChannels | null;
  onOpenProfileSettings: () => void;
}

const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];

export function UserProfilePopout({
  server,
  onOpenProfileSettings,
}: UserProfilePopoutProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const profilePopout = useChatStore((s) => s.profilePopout);
  const closeProfilePopout = useChatStore((s) => s.closeProfilePopout);
  const openMemberMenu = useChatStore((s) => s.openMemberMenu);

  const friends = useSocialStore((s) => s.friends);
  const incomingRequests = useSocialStore((s) => s.incomingRequests);
  const outgoingRequests = useSocialStore((s) => s.outgoingRequests);
  const blockedUsers = useSocialStore((s) => s.blockedUsers);
  const sendFriendRequest = useSocialStore((s) => s.sendFriendRequest);
  const acceptFriendRequest = useSocialStore((s) => s.acceptFriendRequest);
  const removeFriend = useSocialStore((s) => s.removeFriend);
  const blockUser = useSocialStore((s) => s.blockUser);
  const unblockUser = useSocialStore((s) => s.unblockUser);
  const openDmWithUser = useSocialStore((s) => s.openDmWithUser);
  const startQuickDmCall = useSocialStore((s) => s.startQuickDmCall);

  const serverId = server?.id ?? null;
  const members = useChatStore((s) =>
    serverId ? (s.membersByServer[serverId] ?? EMPTY_MEMBERS) : EMPTY_MEMBERS,
  );
  const roles = useChatStore((s) =>
    serverId ? (s.rolesByServer[serverId] ?? EMPTY_ROLES) : EMPTY_ROLES,
  );

  const popoutRef = useRef<HTMLDivElement | null>(null);
  const [fetchedProfile, setFetchedProfile] = useState<PublicUserProfile | null>(
    null,
  );
  const [socialBusy, setSocialBusy] = useState(false);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{
    kind: "unfriend" | "block";
    userId: string;
    name: string;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const targetUserId = profilePopout?.userId ?? null;

  useEffect(() => {
    setFetchedProfile(null);
    setSocialError(null);
    setShowMoreMenu(false);
    setConfirmAction(null);
    if (!token || !targetUserId) return;
    let active = true;
    void api
      .getUserProfile(token, targetUserId)
      .then((res) => {
        if (active) setFetchedProfile(res);
      })
      .catch(() => {
        // Fallback smoothly to cached member/user data
      });
    return () => {
      active = false;
    };
  }, [token, targetUserId]);

  useEffect(() => {
    if (!profilePopout || confirmAction) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (
        popoutRef.current &&
        e.target instanceof Node &&
        popoutRef.current.contains(e.target)
      ) {
        return;
      }
      closeProfilePopout();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeProfilePopout();
      }
    };

    const handleResize = () => closeProfilePopout();

    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [profilePopout, confirmAction, closeProfilePopout]);

  const member = useMemo(() => {
    if (!targetUserId) return null;
    return members.find((m) => m.user_id === targetUserId) ?? null;
  }, [members, targetUserId]);

  const memberRoleBadges = useMemo<ProfileRoleBadge[]>(() => {
    if (!member || roles.length === 0) return [];
    const roleMap = new Map<string, Role>();
    for (const r of roles) roleMap.set(r.id, r);
    return (member.role_ids ?? [])
      .map((rid) => roleMap.get(rid))
      .filter((r): r is Role => Boolean(r && !r.is_default))
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color }));
  }, [member, roles]);

  if (!profilePopout || typeof document === "undefined") return null;

  const isSelf = currentUser?.id === profilePopout.userId;

  const cardProfile: UserProfileCardData | null = fetchedProfile
    ? {
        id: fetchedProfile.id,
        username: fetchedProfile.username,
        display_name: fetchedProfile.display_name,
        avatar_url: fetchedProfile.avatar_url,
        banner_url: fetchedProfile.banner_url,
        banner_color: fetchedProfile.banner_color,
        bio: fetchedProfile.bio,
        pronouns: fetchedProfile.pronouns,
        status: member?.status ?? fetchedProfile.status,
        custom_status_text: fetchedProfile.custom_status_text,
        custom_status_emoji: fetchedProfile.custom_status_emoji,
        custom_status_expires_at: fetchedProfile.custom_status_expires_at,
        profile_accent_color: fetchedProfile.profile_accent_color,
        created_at: fetchedProfile.created_at,
      }
    : member
      ? {
          id: member.user_id,
          username: member.username,
          display_name: member.display_name,
          avatar_url: member.avatar_url,
          banner_url: member.banner_url,
          banner_color: member.banner_color,
          bio: member.bio,
          pronouns: member.pronouns,
          status: member.status,
          custom_status_text: member.custom_status_text,
          custom_status_emoji: member.custom_status_emoji,
          custom_status_expires_at: member.custom_status_expires_at,
          profile_accent_color: member.profile_accent_color,
          created_at: member.created_at,
        }
      : isSelf && currentUser
        ? {
            id: currentUser.id,
            username: currentUser.username,
            display_name: currentUser.display_name,
            avatar_url: currentUser.avatar_url,
            banner_url: currentUser.banner_url,
            banner_color: currentUser.banner_color,
            bio: currentUser.bio,
            pronouns: currentUser.pronouns,
            status: currentUser.status,
            custom_status_text: currentUser.custom_status_text,
            custom_status_emoji: currentUser.custom_status_emoji,
            custom_status_expires_at: currentUser.custom_status_expires_at,
            profile_accent_color: currentUser.profile_accent_color,
            created_at: currentUser.created_at,
          }
        : null;

  if (!cardProfile) return null;

  const cardWidth = 320;
  const approxCardHeight = 470;
  const rect = profilePopout.anchorRect;
  const openOnLeft = rect.right + 12 + cardWidth > window.innerWidth - 12;
  const rawLeft = openOnLeft ? rect.left - cardWidth - 12 : rect.right + 12;
  const left = Math.max(
    12,
    Math.min(rawLeft, window.innerWidth - cardWidth - 12),
  );
  const top = Math.max(
    12,
    Math.min(rect.top - 12, window.innerHeight - approxCardHeight - 12),
  );

  const targetDisplayName =
    (cardProfile.display_name || "").trim() || cardProfile.username;
  const isFriend = friends.some((f) => f.peer.id === cardProfile.id);
  const incomingReq =
    incomingRequests.find((r) => r.peer.id === cardProfile.id) ?? null;
  const outgoingReq =
    outgoingRequests.find((r) => r.peer.id === cardProfile.id) ?? null;
  const isBlockedByMe = blockedUsers.some((b) => b.user.id === cardProfile.id);

  return createPortal(
    <>
      <div
        ref={popoutRef}
        data-zephord-contextmenu="true"
        style={{ left: `${left}px`, top: `${top}px` }}
        className="fixed z-[9990] max-h-[calc(100vh-24px)] overflow-y-auto"
      >
        <UserProfileCard
          profile={cardProfile}
          roles={memberRoleBadges}
          roleColor={member?.role_color ?? null}
          footer={
            isSelf ? (
              <button
                type="button"
                onClick={() => {
                  closeProfilePopout();
                  onOpenProfileSettings();
                }}
                className="btn-accent-gradient flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white transition hover:brightness-110"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>Chỉnh sửa hồ sơ</span>
              </button>
            ) : (
              <div className="relative space-y-2">
                {socialError && (
                  <div className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-300">
                    {socialError}
                  </div>
                )}

                {isBlockedByMe ? (
                  <button
                    type="button"
                    disabled={socialBusy}
                    onClick={async () => {
                      if (!token) return;
                      setSocialBusy(true);
                      setSocialError(null);
                      try {
                        await unblockUser(token, cardProfile.id);
                      } catch (err) {
                        setSocialError(
                          formatVietnameseError(err, "Không thể gỡ chặn."),
                        );
                      } finally {
                        setSocialBusy(false);
                      }
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#251c38] px-3 py-2 text-xs font-semibold text-white transition hover:border-[#d946ef] disabled:opacity-50"
                  >
                    <ShieldOff className="h-3.5 w-3.5 text-[#e879f9]" />
                    <span>Gỡ chặn</span>
                  </button>
                ) : isFriend ? (
                  <div className="relative flex items-center gap-2">
                    <button
                      type="button"
                      disabled={socialBusy}
                      onClick={async () => {
                        if (!token) return;
                        setSocialBusy(true);
                        setSocialError(null);
                        try {
                          await openDmWithUser(token, cardProfile.id);
                          closeProfilePopout();
                        } catch (err) {
                          setSocialError(
                            formatVietnameseError(err, "Không thể mở tin nhắn."),
                          );
                        } finally {
                          setSocialBusy(false);
                        }
                      }}
                      className="btn-accent-gradient flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-50"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      <span>Nhắn tin</span>
                    </button>

                    <button
                      type="button"
                      disabled={socialBusy}
                      title="Gọi thoại 1-1"
                      onClick={async () => {
                        if (!token) return;
                        setSocialBusy(true);
                        setSocialError(null);
                        try {
                          await startQuickDmCall(token, cardProfile.id);
                          closeProfilePopout();
                        } catch (err) {
                          setSocialError(
                            formatVietnameseError(err, "Không thể bắt đầu cuộc gọi."),
                          );
                        } finally {
                          setSocialBusy(false);
                        }
                      }}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-purple-500/25 bg-[#251c38] text-[#c4b5fd] transition hover:bg-[#23a55a] hover:text-white disabled:opacity-50"
                    >
                      <Phone className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      title="Tùy chọn bạn bè"
                      onClick={() => setShowMoreMenu((prev) => !prev)}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-purple-500/25 bg-[#251c38] text-[#c4b5fd] transition hover:border-[#d946ef] hover:text-white"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>

                    {showMoreMenu && (
                      <div className="absolute right-0 bottom-11 z-20 w-44 space-y-0.5 rounded-xl border border-purple-500/30 bg-[#160f26] p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.8)]">
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setConfirmAction({
                              kind: "unfriend",
                              userId: cardProfile.id,
                              name: targetDisplayName,
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-rose-300 transition hover:bg-rose-500/15"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                          <span>Hủy kết bạn</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setConfirmAction({
                              kind: "block",
                              userId: cardProfile.id,
                              name: targetDisplayName,
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-rose-400 transition hover:bg-rose-500/20"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          <span>Chặn</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : incomingReq ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={socialBusy}
                        onClick={async () => {
                          if (!token) return;
                          setSocialBusy(true);
                          setSocialError(null);
                          try {
                            await acceptFriendRequest(token, incomingReq.id);
                          } catch (err) {
                            setSocialError(
                              formatVietnameseError(
                                err,
                                "Không thể chấp nhận lời mời.",
                              ),
                            );
                          } finally {
                            setSocialBusy(false);
                          }
                        }}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#23a55a] px-3 py-2 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Chấp nhận kết bạn</span>
                      </button>
                      <button
                        type="button"
                        disabled={socialBusy}
                        title="Từ chối lời mời"
                        onClick={async () => {
                          if (!token) return;
                          setSocialBusy(true);
                          setSocialError(null);
                          try {
                            await removeFriend(token, cardProfile.id);
                          } catch (err) {
                            setSocialError(
                              formatVietnameseError(
                                err,
                                "Không thể từ chối lời mời kết bạn.",
                              ),
                            );
                          } finally {
                            setSocialBusy(false);
                          }
                        }}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-purple-500/25 bg-[#251c38] text-[#c4b5fd] transition hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    {outgoingReq ? (
                      <button
                        type="button"
                        disabled={socialBusy}
                        title="Bấm để thu hồi lời mời"
                        onClick={async () => {
                          if (!token) return;
                          setSocialBusy(true);
                          setSocialError(null);
                          try {
                            await removeFriend(token, cardProfile.id);
                          } catch (err) {
                            setSocialError(
                              formatVietnameseError(
                                err,
                                "Không thể thu hồi lời mời.",
                              ),
                            );
                          } finally {
                            setSocialBusy(false);
                          }
                        }}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#251c38]/75 px-3 py-2 text-xs font-semibold text-[#b4a7d6] transition hover:border-rose-500/40 hover:text-rose-200 disabled:opacity-50"
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        <span>Đã gửi lời mời</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={socialBusy}
                        onClick={async () => {
                          if (!token) return;
                          setSocialBusy(true);
                          setSocialError(null);
                          try {
                            await sendFriendRequest(token, {
                              target_user_id: cardProfile.id,
                            });
                          } catch (err) {
                            setSocialError(
                              formatVietnameseError(
                                err,
                                "Không thể gửi lời mời kết bạn.",
                              ),
                            );
                          } finally {
                            setSocialBusy(false);
                          }
                        }}
                        className="btn-accent-gradient flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-50"
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        <span>Kết bạn</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={socialBusy}
                      onClick={async () => {
                        if (!token) return;
                        setSocialBusy(true);
                        setSocialError(null);
                        try {
                          await openDmWithUser(token, cardProfile.id);
                          closeProfilePopout();
                        } catch (err) {
                          setSocialError(
                            formatVietnameseError(err, "Không thể mở tin nhắn."),
                          );
                        } finally {
                          setSocialBusy(false);
                        }
                      }}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#251c38] px-3 py-2 text-xs font-semibold text-[#ede9fe] transition hover:border-[#d946ef] hover:text-white disabled:opacity-50"
                    >
                      <MessageCircle className="h-3.5 w-3.5 text-[#e879f9]" />
                      <span>Nhắn tin</span>
                    </button>
                  </div>
                )}

                {server && member && (
                  <button
                    type="button"
                    onClick={() => openMemberMenu(member.user_id)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#1a1328] px-3 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#2a1f40] hover:text-white"
                  >
                    <Shield className="h-3.5 w-3.5 text-[#e879f9]" />
                    <span>Quản lý &amp; Kiểm duyệt</span>
                  </button>
                )}
              </div>
            )
          }
        />
      </div>

      <ZephordConfirmModal
        open={confirmAction !== null}
        variant="danger"
        loading={confirmBusy}
        title={
          confirmAction?.kind === "block"
            ? `Chặn ${confirmAction.name}?`
            : `Hủy kết bạn với ${confirmAction?.name ?? ""}?`
        }
        description={
          confirmAction?.kind === "block"
            ? "Người này sẽ bị xóa khỏi danh sách bạn bè và không thể nhắn tin hoặc gọi thoại cho bạn nữa."
            : "Hai bạn sẽ không còn nằm trong danh sách bạn bè của nhau nữa."
        }
        confirmLabel={
          confirmAction?.kind === "block" ? "Chặn ngay" : "Hủy kết bạn"
        }
        onCancel={() => setConfirmAction(null)}
        onConfirm={async () => {
          if (!token || !confirmAction || confirmBusy) return;
          setConfirmBusy(true);
          try {
            if (confirmAction.kind === "unfriend") {
              await removeFriend(token, confirmAction.userId);
            } else {
              await blockUser(token, confirmAction.userId);
            }
            setConfirmAction(null);
            closeProfilePopout();
          } catch (err) {
            setSocialError(
              formatVietnameseError(err, "Không thể thực hiện thao tác."),
            );
            setConfirmAction(null);
          } finally {
            setConfirmBusy(false);
          }
        }}
      />
    </>,
    document.body,
  );
}
