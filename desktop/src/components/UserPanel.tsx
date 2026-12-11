import { useEffect, useState } from "react";
import {
  ChevronDown,
  Gamepad2,
  HeadphoneOff,
  Headphones,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Music,
  PhoneOff,
  PictureInPicture2,
  Radio,
  Settings,
  Tv,
  Video,
  VideoOff,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import {
  isTauriRuntime,
  isVoiceOverlayOpen,
  listenTauri,
  TAURI_EVENTS,
  toggleVoiceOverlay,
} from "../lib/tauriBridge";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { ScreenShareQuality } from "../types/api";
import { Avatar } from "./Avatar";
import { SettingsModal } from "./SettingsModal";
import { SoundboardPopover } from "./SoundboardPopover";

const QUALITY_LABELS: {
  value: ScreenShareQuality;
  label: string;
  badge?: string;
}[] = [
  { value: "720p30", label: "720p • 30fps (Tiết kiệm 2.5 Mbps)" },
  { value: "1080p30", label: "1080p • 30fps (Sắc nét 4 Mbps)" },
  { value: "1080p60", label: "1080p • 60fps (Mượt Game 6 Mbps)" },
  {
    value: "1080p120",
    label: "1080p • 120fps (Ultra FPS 10 Mbps)",
    badge: "Máy mạnh",
  },
  { value: "1440p60", label: "1440p • 60fps (Siêu nét 2K 10 Mbps)" },
];

export function UserPanel() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);

  const connectionState = useVoiceStore((s) => s.connectionState);
  const voiceServerId = useVoiceStore((s) => s.activeServerId);
  const voiceChannelId = useVoiceStore((s) => s.activeChannelId);
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const serverMuted = useVoiceStore((s) => s.serverMuted);
  const serverDeafened = useVoiceStore((s) => s.serverDeafened);
  const canSpeak = useVoiceStore((s) => s.canSpeak);
  const isPttActive = useVoiceStore((s) => s.isPttActive);
  const voicePingMs = useVoiceStore((s) => s.voicePingMs);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const isCameraOn = useVoiceStore((s) => s.isCameraOn);
  const screenShareQuality = useVoiceStore((s) => s.screenShareQuality);
  const screenShareAudio = useVoiceStore((s) => s.screenShareAudio);
  const showVoiceStage = useVoiceStore((s) => s.showVoiceStage);
  const voiceError = useVoiceStore((s) => s.error);

  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const disconnect = useVoiceStore((s) => s.disconnect);
  const startScreenShare = useVoiceStore((s) => s.startScreenShare);
  const stopScreenShare = useVoiceStore((s) => s.stopScreenShare);
  const toggleCamera = useVoiceStore((s) => s.toggleCamera);
  const setScreenShareQuality = useVoiceStore((s) => s.setScreenShareQuality);
  const setScreenShareAudio = useVoiceStore((s) => s.setScreenShareAudio);
  const setShowVoiceStage = useVoiceStore((s) => s.setShowVoiceStage);
  const clearError = useVoiceStore((s) => s.clearError);

  const inputMode = useSettingsStore((s) => s.inputMode);
  const pttKey = useSettingsStore((s) => s.pttKey);
  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const toggleGamingMode = useSettingsStore((s) => s.toggleGamingMode);
  const activeChannelId = useChatStore((s) => s.activeChannelId);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const activeSoundToast = useChatStore((s) => s.activeSoundToast);

  const [showSettings, setShowSettings] = useState(false);
  const [showSharePicker, setShowSharePicker] = useState(false);
  const [showSoundboard, setShowSoundboard] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);

  const inTauri = isTauriRuntime();

  useEffect(() => {
    if (!inTauri) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    void isVoiceOverlayOpen().then((open) => {
      if (active) setOverlayOpen(open);
    });
    void listenTauri(TAURI_EVENTS.VOICE_OVERLAY_CLOSED, () => {
      if (active) setOverlayOpen(false);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [inTauri]);

  if (!user) return null;

  const displayName = user.display_name || user.username;
  const effectiveMuted =
    isDeafened || isMuted || serverMuted || serverDeafened || !canSpeak;
  const effectiveDeafened = isDeafened || serverDeafened;
  const micLockedByServer = serverMuted || serverDeafened || !canSpeak;

  const pingColorClass =
    voicePingMs === null
      ? "text-[#949ba4]"
      : voicePingMs < 80
        ? "text-[#23a55a]"
        : voicePingMs <= 150
          ? "text-[#f0b232]"
          : "text-rose-400";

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
        <div className="border-b border-[#1e1f22] px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[#23a55a]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Radio className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {connectionState === "connecting"
                      ? "Đang kết nối Voice..."
                      : "Đã kết nối Voice"}
                  </span>
                </span>
                {connectionState === "connected" && voicePingMs !== null && (
                  <span
                    title="Độ trễ kết nối Voice"
                    className={`shrink-0 font-mono text-[10px] font-bold ${pingColorClass}`}
                  >
                    {voicePingMs} ms
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-[#949ba4]">
                {activeChannelName}
                {inputMode === "push_to_talk" && (
                  <span className="ml-1 text-[11px] text-[#b5bac1]">
                    ({isPttActive ? "Đang nói" : `Giữ ${formatKeyCode(pttKey)}`})
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {voiceChannelId && token && (
                <button
                  type="button"
                  title="Mở Chat phòng thoại"
                  onClick={() => {
                    void selectChannel(token, voiceChannelId);
                  }}
                  className={`rounded p-1.5 transition hover:bg-[#35373c] ${
                    activeChannelId === voiceChannelId
                      ? "bg-[#5865f2]/20 text-[#5865f2]"
                      : "text-[#b5bac1] hover:text-white"
                  }`}
                >
                  <MessageSquare className="h-4 w-4" />
                </button>
              )}

              {inTauri && connectionState === "connected" && (
                <button
                  type="button"
                  title={
                    overlayOpen
                      ? "Đóng Mini Voice Overlay"
                      : "Mở Mini Voice Overlay nổi"
                  }
                  onClick={() => {
                    void toggleVoiceOverlay(!overlayOpen).then((next) =>
                      setOverlayOpen(next),
                    );
                  }}
                  className={`rounded p-1.5 transition hover:bg-[#35373c] ${
                    overlayOpen
                      ? "bg-[#5865f2]/20 text-[#5865f2]"
                      : "text-[#b5bac1] hover:text-white"
                  }`}
                >
                  <PictureInPicture2 className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                title="Ngắt kết nối Voice"
                onClick={() => void disconnect()}
                className="shrink-0 rounded p-1.5 text-[#b5bac1] transition hover:bg-[#35373c] hover:text-rose-400"
              >
                <PhoneOff className="h-4 w-4" />
              </button>
            </div>
          </div>

          {activeSoundToast && (
            <div className="mt-1.5 flex items-center gap-1.5 rounded bg-[#5865f2]/20 px-2 py-1 text-[11px] text-[#dbdee1]">
              <span>{activeSoundToast.emoji}</span>
              <span className="truncate">
                <strong className="text-white">
                  {activeSoundToast.triggeredByName}
                </strong>{" "}
                vừa phát <strong>{activeSoundToast.name}</strong>
              </span>
            </div>
          )}

          {connectionState === "connected" && (
            <div className="relative mt-2 grid grid-cols-4 gap-1">
              <button
                type="button"
                onClick={() => void toggleCamera()}
                title={isCameraOn ? "Tắt Camera" : "Bật Camera"}
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold transition ${
                  isCameraOn
                    ? "bg-[#23a55a] text-white"
                    : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                }`}
              >
                {isCameraOn ? (
                  <Video className="h-3.5 w-3.5" />
                ) : (
                  <VideoOff className="h-3.5 w-3.5" />
                )}
                <span>Cam</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (isScreenSharing) {
                    setShowSharePicker(false);
                    void stopScreenShare();
                  } else {
                    setShowSoundboard(false);
                    setShowSharePicker((prev) => !prev);
                  }
                }}
                title={
                  isScreenSharing
                    ? "Dừng chia sẻ màn hình"
                    : "Chia sẻ màn hình (1080p 60fps)"
                }
                className={`flex items-center justify-center gap-0.5 rounded px-1.5 py-1 text-[11px] font-semibold transition ${
                  isScreenSharing
                    ? "bg-rose-600 text-white hover:bg-rose-700"
                    : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                }`}
              >
                {isScreenSharing ? (
                  <MonitorOff className="h-3.5 w-3.5" />
                ) : (
                  <Monitor className="h-3.5 w-3.5" />
                )}
                <span>{isScreenSharing ? "Dừng" : "Share"}</span>
                {!isScreenSharing && <ChevronDown className="h-3 w-3" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowSharePicker(false);
                  setShowSoundboard((prev) => !prev);
                }}
                title="Soundboard phòng Voice"
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold transition ${
                  showSoundboard
                    ? "bg-[#5865f2] text-white"
                    : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                }`}
              >
                <Music className="h-3.5 w-3.5" />
                <span>Sound</span>
              </button>

              <button
                type="button"
                onClick={() => setShowVoiceStage(!showVoiceStage)}
                title={showVoiceStage ? "Ẩn Voice Stage" : "Mở Voice Stage"}
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold transition ${
                  showVoiceStage
                    ? "bg-[#5865f2] text-white"
                    : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                }`}
              >
                <Tv className="h-3.5 w-3.5" />
                <span>Stage</span>
              </button>

              {showSharePicker && !isScreenSharing && (
                <div className="absolute bottom-full left-0 right-0 z-40 mb-2 rounded-lg border border-[#3f4147] bg-[#1e1f22] p-3 shadow-2xl">
                  <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
                    Chất lượng chia sẻ màn hình
                  </div>
                  <div className="space-y-1">
                    {QUALITY_LABELS.map((q) => (
                      <button
                        key={q.value}
                        type="button"
                        onClick={() => setScreenShareQuality(q.value)}
                        className={`flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition ${
                          screenShareQuality === q.value
                            ? "bg-[#5865f2] font-semibold text-white"
                            : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                        }`}
                      >
                        <span className="truncate">{q.label}</span>
                        {q.badge && (
                          <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
                            {q.badge}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>

                  <label className="mt-2.5 flex cursor-pointer items-center justify-between rounded bg-[#2b2d31] px-2.5 py-1.5 text-xs text-[#dbdee1]">
                    <span>Chia sẻ âm thanh hệ thống</span>
                    <input
                      type="checkbox"
                      checked={screenShareAudio}
                      onChange={(e) => setScreenShareAudio(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#5865f2]"
                    />
                  </label>

                  <div className="mt-2.5 flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowSharePicker(false)}
                      className="flex-1 rounded bg-[#2b2d31] py-1.5 text-xs font-medium text-[#b5bac1] hover:text-white"
                    >
                      Hủy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSharePicker(false);
                        void startScreenShare({
                          quality: screenShareQuality,
                          audio: screenShareAudio,
                        });
                      }}
                      className="flex-1 rounded bg-[#23a55a] py-1.5 text-xs font-semibold text-white hover:opacity-90"
                    >
                      Bắt đầu Share
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-1.5 px-2 py-2">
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
                  : inputMode === "push_to_talk"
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
            title={
              gamingMode
                ? "Tắt Gaming Mode"
                : "Bật Gaming Mode (Siêu nhẹ RAM/GPU)"
            }
            onClick={toggleGamingMode}
            className={`rounded p-1.5 transition hover:bg-[#35373c] ${
              gamingMode
                ? "bg-[#23a55a]/20 text-[#23a55a]"
                : "text-[#b5bac1] hover:text-white"
            }`}
          >
            <Gamepad2 className="h-4 w-4" />
          </button>

          <button
            type="button"
            title="Cài đặt Hồ sơ, Âm thanh & Gaming"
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

      {showSoundboard &&
        connectionState === "connected" &&
        voiceServerId &&
        voiceChannelId && (
          <SoundboardPopover
            serverId={voiceServerId}
            channelId={voiceChannelId}
            onClose={() => setShowSoundboard(false)}
          />
        )}
    </div>
  );
}
