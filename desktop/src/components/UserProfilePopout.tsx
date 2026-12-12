import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Pencil, Shield } from "lucide-react";
import { api } from "../lib/api";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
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

  const targetUserId = profilePopout?.userId ?? null;

  useEffect(() => {
    setFetchedProfile(null);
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
    if (!profilePopout) return;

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
  }, [profilePopout, closeProfilePopout]);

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
  const approxCardHeight = 420;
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

  return createPortal(
    <div
      ref={popoutRef}
      data-zephord-contextmenu="true"
      style={{ left: `${left}px`, top: `${top}px` }}
      className="fixed z-50"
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
          ) : server && member ? (
            <button
              type="button"
              onClick={() => openMemberMenu(member.user_id)}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#251c38] px-3 py-2 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#342750] hover:text-white"
            >
              <Shield className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Quản lý &amp; Kiểm duyệt</span>
            </button>
          ) : null
        }
      />
    </div>,
    document.body,
  );
}
