import { memo, useEffect, useState, type ReactNode } from "react";
import { Calendar, Gamepad2, Sparkles } from "lucide-react";
import type { UserActivity } from "../types/api";
import { Avatar } from "./Avatar";

export interface ProfileRoleBadge {
  id: string;
  name: string;
  color: string | null;
}

export interface UserProfileCardData {
  id: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
  banner_url?: string | null;
  banner_color?: string;
  bio?: string;
  pronouns?: string;
  status?: string;
  custom_status_text?: string;
  custom_status_emoji?: string;
  custom_status_expires_at?: string | null;
  profile_accent_color?: string;
  activity?: UserActivity | null;
  created_at?: string;
}

export function getEffectiveCustomStatus(
  text?: string | null,
  emoji?: string | null,
  expiresAt?: string | null,
): { text: string; emoji: string } | null {
  const cleanText = (text ?? "").trim();
  const cleanEmoji = (emoji ?? "").trim();
  if (!cleanText && !cleanEmoji) return null;
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && expMs < Date.now()) {
      return null;
    }
  }
  return { text: cleanText, emoji: cleanEmoji };
}

export function formatJoinDateVi(iso?: string | null): string {
  if (!iso) return "Không rõ";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Không rõ";
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function formatActivityElapsedVi(
  startedAt?: string | null,
  nowMs = Date.now(),
): string {
  if (!startedAt) return "vừa mới chơi";
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return "vừa mới chơi";
  const totalMinutes = Math.floor(Math.max(0, nowMs - startMs) / 60_000);
  if (totalMinutes < 1) return "vừa mới chơi";
  if (totalMinutes < 60) return `${totalMinutes} phút`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} giờ ${mins} phút` : `${hours} giờ`;
}

interface UserProfileCardProps {
  profile: UserProfileCardData;
  nickname?: string | null;
  roles?: ProfileRoleBadge[];
  roleColor?: string | null;
  isPreview?: boolean;
  footer?: ReactNode;
  className?: string;
}

export const UserProfileCard = memo(function UserProfileCard({
  profile,
  nickname,
  roles = [],
  roleColor,
  isPreview = false,
  footer,
  className = "",
}: UserProfileCardProps) {
  const trimmedNickname = (nickname ?? "").trim();
  const baseDisplayName = (profile.display_name || "").trim() || profile.username;
  const displayName = trimmedNickname || baseDisplayName;
  const hasNickname = Boolean(trimmedNickname);
  const bannerColor = profile.banner_color || "#2b1848";
  const accentColor = profile.profile_accent_color || "#c026d3";
  const customStatus = getEffectiveCustomStatus(
    profile.custom_status_text,
    profile.custom_status_emoji,
    profile.custom_status_expires_at,
  );
  const bioText = (profile.bio ?? "").trim();
  const pronounsText = (profile.pronouns ?? "").trim();
  const activeActivity =
    profile.status !== "offline" && profile.activity?.name
      ? profile.activity
      : null;
  const activityStartedAt = activeActivity?.started_at ?? null;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!activityStartedAt || typeof document === "undefined") return;
    let intervalId: number | null = null;
    const stop = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };
    const sync = () => {
      stop();
      if (!document.hidden) {
        setNowMs(Date.now());
        intervalId = window.setInterval(() => {
          if (!document.hidden) setNowMs(Date.now());
        }, 30_000);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [activityStartedAt]);

  const activityElapsed = activeActivity
    ? formatActivityElapsedVi(activeActivity.started_at, nowMs)
    : null;

  return (
    <div
      style={{
        borderColor: `${accentColor}55`,
      }}
      className={`w-[320px] overflow-hidden rounded-2xl border bg-[#140d23] text-[#ede9fe] shadow-2xl select-none ${className}`}
    >
      {/* Banner */}
      <div
        className="relative h-24 w-full overflow-hidden"
        style={{
          backgroundColor: bannerColor,
          backgroundImage: profile.banner_url
            ? undefined
            : `linear-gradient(135deg, ${bannerColor} 0%, #160c28 100%)`,
        }}
      >
        {profile.banner_url && (
          <img
            src={profile.banner_url}
            alt="Ảnh bìa hồ sơ"
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
          />
        )}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-8"
          style={{
            background:
              "linear-gradient(to top, rgba(20, 13, 35, 0.72), transparent)",
          }}
        />
        {isPreview && (
          <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full border border-white/15 bg-[#140d23]/85 px-2 py-0.5 text-[10px] font-bold tracking-wide text-[#f0abfc]">
            <Sparkles className="h-2.5 w-2.5" />
            XEM TRƯỚC
          </span>
        )}
      </div>

      {/* Avatar + Custom Status Bubble */}
      <div className="relative px-4 pb-4">
        <div className="-mt-9 flex items-end justify-between gap-2">
          <div
            className="rounded-full bg-[#140d23] p-1 ring-2"
            style={{
              ["--tw-ring-color" as string]: `${accentColor}66`,
            }}
          >
            <Avatar
              name={displayName}
              avatarUrl={profile.avatar_url}
              size="lg"
              status={profile.status || "online"}
              ringOffsetClass="ring-offset-[#140d23]"
            />
          </div>

          {customStatus && (
            <div
              title={
                [customStatus.emoji, customStatus.text]
                  .filter(Boolean)
                  .join(" ")
              }
              className="mb-1 flex max-w-[196px] items-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#1e1435] px-2.5 py-1.5 text-xs text-[#ede9fe] shadow"
            >
              {customStatus.emoji && (
                <span className="shrink-0 text-sm leading-none">
                  {customStatus.emoji}
                </span>
              )}
              {customStatus.text && (
                <span className="min-w-0 truncate text-[11px] font-medium text-[#e9d5ff]">
                  {customStatus.text}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Name + Username + Pronouns */}
        <div className="mt-2.5">
          <div
            className="truncate text-base font-extrabold leading-tight"
            style={{ color: roleColor || "#ffffff" }}
          >
            {displayName}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#b4a7d6]">
            {hasNickname && (profile.display_name || "").trim() && (
              <>
                <span className="truncate font-semibold text-[#e9d5ff]">
                  {(profile.display_name || "").trim()}
                </span>
                <span className="text-[#6f5f99]">•</span>
              </>
            )}
            <span className="truncate font-medium">@{profile.username}</span>
            {pronounsText && (
              <>
                <span className="text-[#6f5f99]">•</span>
                <span className="truncate text-[#d8b4fe]">{pronounsText}</span>
              </>
            )}
          </div>
        </div>

        {/* Accent Divider */}
        <div
          className="my-3 h-[1px] w-full"
          style={{
            background: `linear-gradient(90deg, ${accentColor}88 0%, rgba(168,85,247,0.16) 100%)`,
          }}
        />

        {/* Game Activity Block */}
        {activeActivity && (
          <div className="mb-3 rounded-xl border border-[#d946ef]/30 bg-gradient-to-br from-[#23143d] to-[#170e29] p-3">
            <div className="mb-1.5 text-[10px] font-bold tracking-wider text-[#f0abfc] uppercase">
              Đang chơi
            </div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#d946ef]/35 bg-[#140d23] text-[#2dd4bf]">
                <Gamepad2 className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div
                  title={activeActivity.name}
                  className="truncate text-xs font-extrabold text-white"
                >
                  {activeActivity.name}
                </div>
                <div className="mt-0.5 truncate text-[11px] font-medium text-[#c4b5fd]">
                  {activityElapsed === "vừa mới chơi"
                    ? "Vừa mới chơi"
                    : `Đã chơi ${activityElapsed}`}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Body Sections */}
        <div className="space-y-3 rounded-xl border border-purple-500/15 bg-[#1b1230] p-3">
          {bioText && (
            <div>
              <div className="mb-1 text-[10px] font-bold tracking-wider text-[#9a8ec2] uppercase">
                Giới thiệu
              </div>
              <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[#e9e3f5] select-text">
                {bioText}
              </p>
            </div>
          )}

          <div>
            <div className="mb-1 text-[10px] font-bold tracking-wider text-[#9a8ec2] uppercase">
              Thành viên Zephord từ
            </div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#ede9fe]">
              <Calendar
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: accentColor }}
              />
              <span>{formatJoinDateVi(profile.created_at)}</span>
            </div>
          </div>

          {roles.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10px] font-bold tracking-wider text-[#9a8ec2] uppercase">
                Vai trò
              </div>
              <div className="flex flex-wrap gap-1.5">
                {roles.map((role) => {
                  const dotColor = role.color || "#c4b5fd";
                  return (
                    <span
                      key={role.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-purple-500/20 bg-[#140d23] px-2 py-0.5 text-[11px] font-semibold text-[#ede9fe]"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                      <span className="max-w-[120px] truncate">{role.name}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {footer && <div className="mt-3">{footer}</div>}
      </div>
    </div>
  );
});
