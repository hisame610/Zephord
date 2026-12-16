import { memo } from "react";
import { Gamepad2 } from "lucide-react";
import { useGamingModeStore } from "../stores/gamingModeStore";

interface GamingModePillProps {
  onOpenGamingSettings: () => void;
}

export const GamingModePill = memo(function GamingModePill({
  onOpenGamingSettings,
}: GamingModePillProps) {
  const isActive = useGamingModeStore((s) => s.isActive);
  const detectedGameName = useGamingModeStore((s) => s.detectedGameName);
  const ramMb = useGamingModeStore((s) => s.ramMb);

  if (!isActive) return null;

  const label = detectedGameName
    ? `Gaming · ${detectedGameName}`
    : "Gaming";
  const tooltipText =
    "Chế độ Chơi game đang bật — Đã tạm dừng hiệu ứng & giải phóng RAM";

  return (
    <div className="group relative shrink-0 border-t border-[#1e1f22] bg-[#161122] px-2.5 py-1.5">
      <button
        type="button"
        title={tooltipText}
        onClick={onOpenGamingSettings}
        className="flex w-full items-center justify-between gap-2 rounded-full border border-[#d946ef]/35 bg-[#1f1633] px-2.5 py-1 text-left transition hover:border-[#e879f9]/70 hover:bg-[#2a1d44]"
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-[#2dd4bf]" />
          <span className="truncate text-[11px] font-bold text-[#f5d0fe]">
            {label}
          </span>
        </span>

        {ramMb !== null && ramMb > 0 && (
          <span className="shrink-0 rounded-full border border-purple-500/25 bg-[#120d1d] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[#2dd4bf]">
            {ramMb} MB
          </span>
        )}
      </button>

      {/* Instant solid tooltip on hover (no backdrop-filter blur) */}
      <div
        role="tooltip"
        className="pointer-events-none absolute right-2 bottom-full left-2 z-50 mb-1.5 hidden rounded-xl border border-[#d946ef]/35 bg-[#140d23] px-2.5 py-1.5 text-[11px] leading-snug font-medium text-[#ede9fe] group-hover:block"
      >
        {tooltipText}
      </div>
    </div>
  );
});
