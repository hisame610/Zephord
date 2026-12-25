import { ChevronsDown, History, Loader2 } from "lucide-react";

export interface JumpToPresentPillProps {
  visible: boolean;
  isDetached: boolean;
  newCount: number;
  loading?: boolean;
  isGamingMode: boolean;
  onClick: () => void;
}

export function JumpToPresentPill({
  visible,
  isDetached,
  newCount,
  loading = false,
  isGamingMode,
  onClick,
}: JumpToPresentPillProps) {
  if (isGamingMode && !visible) {
    return null;
  }

  const formattedCount = newCount > 99 ? "99+" : String(newCount);

  const surfaceClass = isDetached
    ? isGamingMode
      ? "border-fuchsia-400/60 bg-[#1b1130] text-[#f5f3ff]"
      : "border-fuchsia-400/55 bg-[#1b1130]/90 text-[#f5f3ff] backdrop-blur-md shadow-[0_8px_24px_rgba(168,85,247,0.28)] hover:border-fuchsia-300/80 hover:bg-[#23163d]/95"
    : isGamingMode
      ? "border-purple-400/40 bg-[#160f26] text-[#ede9fe] hover:border-fuchsia-400/65 hover:bg-[#1f1636]"
      : "border-purple-400/35 bg-[#160f26]/85 text-[#ede9fe] backdrop-blur-md shadow-[0_8px_20px_rgba(15,10,28,0.55)] hover:border-fuchsia-400/65 hover:bg-[#211738]/90 hover:text-white";

  const motionClass = isGamingMode
    ? ""
    : visible
      ? "transition-all duration-200 ease-out opacity-100 translate-y-0"
      : "transition-all duration-200 ease-out opacity-0 translate-y-2 pointer-events-none";

  return (
    <button
      type="button"
      disabled={loading || !visible}
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      onClick={onClick}
      className={`absolute bottom-4 right-5 z-20 inline-flex items-center gap-2 rounded-full border text-xs font-medium disabled:cursor-wait disabled:opacity-80 ${
        isDetached ? "py-1.5 pl-3 pr-1.5" : "px-3.5 py-1.5"
      } ${surfaceClass} ${motionClass}`}
    >
      {isDetached ? (
        <>
          <History className="h-3.5 w-3.5 shrink-0 text-fuchsia-300" />
          <span className="font-medium text-[#e9d5ff]">Đang xem tin cũ</span>
          {newCount > 0 && (
            <span
              className={`rounded-full border border-pink-400/45 bg-pink-500/25 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-pink-100 ${
                isGamingMode ? "" : "shadow-[0_0_10px_rgba(236,72,153,0.35)]"
              }`}
            >
              +{formattedCount}
            </span>
          )}
          <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-purple-500/40 to-fuchsia-500/40 px-2.5 py-0.5 font-semibold text-white">
            <span>Về hiện tại</span>
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-fuchsia-200" />
            ) : (
              <ChevronsDown className="h-3.5 w-3.5 text-fuchsia-200" />
            )}
          </span>
        </>
      ) : (
        <>
          <ChevronsDown className="h-3.5 w-3.5 shrink-0 text-purple-300" />
          <span className="font-semibold">Mới nhất</span>
          {newCount > 0 && (
            <span
              className={`rounded-full border border-pink-400/45 bg-pink-500/25 px-2 py-0.5 text-[11px] font-semibold leading-none text-pink-100 ${
                isGamingMode ? "" : "shadow-[0_0_12px_rgba(236,72,153,0.4)]"
              }`}
            >
              +{formattedCount} tin mới
            </span>
          )}
        </>
      )}
    </button>
  );
}
