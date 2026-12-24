import { useEffect, useState } from "react";

interface AvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: "xs" | "sm" | "md" | "lg";
  status?: string | null;
  speaking?: boolean;
  ringOffsetClass?: string;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps["size"]>, string> = {
  xs: "h-6 w-6 text-[10px]",
  sm: "h-8 w-8 text-xs",
  md: "h-9 w-9 text-xs",
  lg: "h-16 w-16 text-lg",
};

const STATUS_DOT_COLORS: Record<string, string> = {
  online: "bg-[#23a55a]",
  idle: "bg-[#f0b232]",
  dnd: "bg-rose-500",
  offline: "bg-[#80848e]",
};

export function Avatar({
  name,
  avatarUrl,
  size = "sm",
  status,
  speaking = false,
  ringOffsetClass = "ring-offset-[#2b2d31]",
}: AvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);
  const showImage = Boolean(avatarUrl) && !imgFailed;
  const initials = (name.trim() || "?").slice(0, 2).toUpperCase();
  const dotColor = status
    ? (STATUS_DOT_COLORS[status] ?? STATUS_DOT_COLORS.offline)
    : null;

  return (
    <div
      className={`relative flex shrink-0 items-center justify-center rounded-full bg-[var(--zp-accent)] font-bold text-white transition ${SIZE_CLASSES[size]} ${
        speaking
          ? `zp-speaking-ring ring-2 ring-[#23a55a] ring-offset-2 ${ringOffsetClass} shadow-[0_0_8px_#23a55a]`
          : ""
      }`}
    >
      {showImage ? (
        <img
          src={avatarUrl!}
          alt={name}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="h-full w-full rounded-full object-cover"
        />
      ) : (
        <span>{initials}</span>
      )}

      {dotColor && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-[#232428] ${
            size === "lg" ? "h-4 w-4" : "h-3 w-3"
          } ${dotColor}`}
        />
      )}
    </div>
  );
}
