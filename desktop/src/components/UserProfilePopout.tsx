import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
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
import {
  getHighestRolePosition,
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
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

const EditNicknameModal = lazy(() => import("./EditNicknameModal"));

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
  const dmChannels = useSocialStore((s) => s.dmChannels);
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
  const liveMember = useChatStore((s) => {
    const uid = s.profilePopout?.userId;
    if (!uid) return null;
    if (serverId) {
      const inActive = s.membersByServer[serverId]?.find(
        (m) => m.user_id === uid,
      );
      if (inActive) return inActive;
    }
    for (const list of Object.values(s.membersByServer)) {
      const found = list.find((m) => m.user_id === uid);
      if (found) return found;
    }
    return null;
  });
  const selfActivity = useChatStore((s) => s.selfActivity);
  const roles = useChatStore((s) =>
    serverId ? (s.rolesByServer[serverId] ?? EMPTY_ROLES) : EMPTY_ROLES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);

  const popoutRef = useRef<HTMLDivElement | null>(null);
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false);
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
    setNicknameModalOpen(false);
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
    if (!profilePopout || confirmAction || nicknameModalOpen) return;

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
  }, [profilePopout, confirmAction, nicknameModalOpen, closeProfilePopout]);

  const member = useMemo(() => {
    if (!targetUserId) return null;
    return members.find((m) => m.user_id === targetUserId) ?? null;
  }, [members, targetUserId]);

  const socialPeer = useMemo(() => {
    if (!targetUserId) return null;
    return (
      friends.find((f) => f.peer.id === targetUserId)?.peer ??
      dmChannels.find((c) => c.peer?.id === targetUserId)?.peer ??
      dmChannels
        .flatMap((c) => c.members ?? [])
        .find((m) => m.id === targetUserId) ??
      incomingRequests.find((r) => r.peer.id === targetUserId)?.peer ??
      outgoingRequests.find((r) => r.peer.id === targetUserId)?.peer ??
      null
    );
  }, [
    targetUserId,
    friends,
    dmChannels,
    incomingRequests,
    outgoingRequests,
  ]);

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
  const livePeer = liveMember ?? socialPeer;
  const liveStatus = isSelf
    ? (currentUser?.status ??
      liveMember?.status ??
      fetchedProfile?.status ??
      "online")
    : (livePeer?.status ?? fetchedProfile?.status ?? "offline");
  const liveActivity =
    liveStatus === "offline"
      ? null
      : isSelf
        ? selfActivity !== undefined
          ? selfActivity
          : liveMember?.activity !== undefined
            ? liveMember.activity
            : (fetchedProfile?.activity ?? null)
        : livePeer && livePeer.activity !== undefined
          ? livePeer.activity
          : (fetchedProfile?.activity ?? null);

  const baseProfile =
    fetchedProfile ??
    (liveMember ? { ...liveMember, id: liveMember.user_id } : null) ??
    socialPeer ??
    (isSelf ? currentUser : null);

  const cardProfile: UserProfileCardData | null = baseProfile
    ? { ...baseProfile, status: liveStatus, activity: liveActivity }
    : null;

  if (!cardProfile) return null;

  const cardWidth = 320;
  const approxCardHeight =
    cardProfile.status !== "offline" && cardProfile.activity?.name ? 535 : 470;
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

  const canEditNickname = (() => {
    if (!server || !member) return false;
    const myMember =
      members.find((m) => m.user_id === currentUser?.id) ?? null;
    const selfTimedOut = isTimedOut(myMember?.timeout_until);
    if (selfTimedOut) return false;
    if (isSelf) return true;
    const targetIsOwner = member.user_id === server.owner_id;
    if (targetIsOwner) return false;
    const { isEffectiveOwner, basePerms } = resolveEffectiveServerPermissions(
      server,
      currentUser?.id,
      roles,
      rolePreview,
    );
    const hasNickPerm =
      isEffectiveOwner ||
      hasPermission(basePerms, PERM.ADMINISTRATOR) ||
      hasPermission(basePerms, PERM.MANAGE_SERVER) ||
      hasPermission(basePerms, PERM.TIMEOUT_MEMBERS);
    if (!hasNickPerm) return false;
    const actorHighest =
      rolePreview && rolePreview.serverId === server.id
        ? getHighestRolePosition([rolePreview.roleId], roles)
        : getHighestRolePosition(myMember?.role_ids, roles);
    const targetHighest = getHighestRolePosition(member.role_ids, roles);
    return isEffectiveOwner || actorHighest > targetHighest;
  })();

  if (nicknameModalOpen && server && member) {
    return (
      <Suspense fallback={null}>
        <EditNicknameModal
          open={nicknameModalOpen}
          serverId={server.id}
          targetId={isSelf ? "@me" : member.user_id}
          targetOriginalName={targetDisplayName}
          currentNickname={member.nickname ?? null}
          onClose={() => {
            setNicknameModalOpen(false);
            closeProfilePopout();
          }}
        />
      </Suspense>
    );
  }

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
          nickname={member?.nickname ?? null}
          roles={memberRoleBadges}
          roleColor={member?.role_color ?? null}
          footer={
            isSelf ? (
              <div className="space-y-2">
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
                {canEditNickname && (
                  <button
                    type="button"
                    onClick={() => setNicknameModalOpen(true)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#1a1328] px-3 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#2a1f40] hover:text-white"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
                    <span>Đổi biệt danh</span>
                  </button>
                )}
              </div>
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

                {server && member && canEditNickname && (
                  <button
                    type="button"
                    onClick={() => setNicknameModalOpen(true)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#1a1328] px-3 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#2a1f40] hover:text-white"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
                    <span>Đổi biệt danh</span>
                  </button>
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
