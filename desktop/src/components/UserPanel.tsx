import { useState } from "react";
import {
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Settings,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import { useAuthStore } from "../stores/authStore";
import { useVoiceStore } from "../stores/voiceStore";
import { Avatar } from "./Avatar";
import { SettingsModal } from "./SettingsModal";

export function UserPanel() {
  const user = useAuthStore((s) => s.user);

  const connectionState = useVoiceStore((s) => s.connectionState);
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const serverMuted = useVoiceStore((s) => s.serverMuted);
  const serverDeafened = useVoiceStore((s) => s.serverDeafened);
  const canSpeak = useVoiceStore((s) => s.canSpeak);
  const micMode = useVoiceStore((s) => s.micMode);
  const pttKey = useVoiceStore((s) => s.pttKey);
  const isPttActive = useVoiceStore((s) => s.isPttActive);
  const voiceError = useVoiceStore((s) => s.error);

  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const disconnect = useVoiceStore((s) => s.disconnect);
  const clearError = useVoiceStore((s) => s.clearError);

  const [showSettings, setShowSettings] = useState(false);

  if (!user) return null;

  const displayName = user.display_name || user.username;
  const effectiveMuted =
    isDeafened || isMuted || serverMuted || serverDeafened || !canSpeak;
  const effectiveDeafened = isDeafened || serverDeafened;
  const micLockedByServer = serverMuted || serverDeafened || !canSpeak;

  return (
    <div className="relative border-t border-[#1e1f22] bg-[#232428]">
      {voiceError && (
        <div className="flex max-h-32 items-start justify-between gap-2 overflow-y-auto border-b border-rose-500/30 bg-rose-500/15 px-3 py-2 text-xs text-rose-300">
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-snug">
            {voiceError}
          </span>
          <button
            type="button"
            onClick={clearError}
            className="shrink-0 font-semibold hover:text-white"
          >
            Đóng
          </button>
        </div>
      )}

      {connectionState !== "disconnected" && (
        <div className="flex items-center justify-between border-b border-[#1e1f22] px-3 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#23a55a]">
              <Radio className="h-3.5 w-3.5 shrink-0" />
              <span>
                {connectionState === "connecting"
                  ? "Đang kết nối Voice..."
                  : "Đã kết nối Voice"}
              </span>
            </div>
            <div className="truncate text-xs text-[#949ba4]">
              {activeChannelName}
              {micMode === "push_to_talk" && (
                <span className="ml-1 text-[11px] text-[#b5bac1]">
                  ({isPttActive ? "Đang nói" : `Giữ ${formatKeyCode(pttKey)}`})
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            title="Ngắt kết nối Voice"
            onClick={() => void disconnect()}
            className="rounded p-1.5 text-[#b5bac1] transition hover:bg-[#35373c] hover:text-rose-400"
          >
            <PhoneOff className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Avatar
            name={displayName}
            avatarUrl={user.avatar_url}
            size="sm"
            status={user.status}
          />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-white">
              {displayName}
            </div>
            <div className="truncate text-[11px] text-[#949ba4]">
              @{user.username}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title={
              serverMuted || serverDeafened
                ? "Bị quản trị viên tắt mic (Server Mute)"
                : !canSpeak
                  ? "Bạn không có quyền nói trong phòng Voice này"
                  : micMode === "push_to_talk"
                    ? `Push-to-Talk (${formatKeyCode(pttKey)})`
                    : effectiveMuted
                      ? "Bật Mic"
                      : "Tắt Mic"
            }
            onClick={() => void toggleMute()}
            className={`rounded p-1.5 transition hover:bg-[#35373c] ${
              micLockedByServer
                ? "cursor-not-allowed bg-rose-500/20 text-rose-400"
                : effectiveMuted
                  ? "text-rose-400"
                  : isPttActive
                    ? "text-[#23a55a]"
                    : "text-[#b5bac1] hover:text-white"
            }`}
          >
            {effectiveMuted ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            title={
              serverDeafened
                ? "Bị quản trị viên tắt loa (Server Deafen)"
                : effectiveDeafened
                  ? "Bật lại âm thanh"
                  : "Deafen (Tắt toàn bộ âm)"
            }
            onClick={() => void toggleDeafen()}
            className={`rounded p-1.5 transition hover:bg-[#35373c] ${
              serverDeafened
                ? "cursor-not-allowed bg-rose-500/20 text-rose-400"
                : effectiveDeafened
                  ? "text-rose-400"
                  : "text-[#b5bac1] hover:text-white"
            }`}
          >
            {effectiveDeafened ? (
              <HeadphoneOff className="h-4 w-4" />
            ) : (
              <Headphones className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            title="Cài đặt Hồ sơ & Micro"
            onClick={() => setShowSettings(true)}
            className={`rounded p-1.5 transition hover:bg-[#35373c] ${
              showSettings
                ? "bg-[#35373c] text-white"
                : "text-[#b5bac1] hover:text-white"
            }`}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showSettings && (
        <SettingsModal
          isOpen
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
