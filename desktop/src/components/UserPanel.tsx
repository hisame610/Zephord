import { useState } from "react";
import {
  ChevronDown,
  MessageSquare,
  Monitor,
  MonitorOff,
  Music,
  PhoneOff,
  Radio,
  Tv,
  Video,
  VideoOff,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import {
  hasPermission,
  PERM,
  resolveEffectiveChannelPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";
import type {
  ChannelPermissionOverwrite,
  Role,
  ScreenShareQuality,
} from "../types/api";
import { SoundboardPopover } from "./SoundboardPopover";

const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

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
    label: "1080p • 120fps (Siêu mượt 10 Mbps)",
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
  const isPttActive = useVoiceStore((s) => s.isPttActive);
  const voicePingMs = useVoiceStore((s) => s.voicePingMs);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const isCameraOn = useVoiceStore((s) => s.isCameraOn);
  const screenShareQuality = useVoiceStore((s) => s.screenShareQuality);
  const screenShareAudio = useVoiceStore((s) => s.screenShareAudio);
  const showVoiceStage = useVoiceStore((s) => s.showVoiceStage);
  const voiceError = useVoiceStore((s) => s.error);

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
  const servers = useChatStore((s) => s.servers);
  const rolesByServer = useChatStore((s) => s.rolesByServer);
  const overwritesByServer = useChatStore((s) => s.overwritesByServer);
  const rolePreview = useChatStore((s) => s.rolePreview);
  const activeChannelId = useChatStore((s) => s.activeChannelId);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const activeSoundToast = useChatStore((s) => s.activeSoundToast);

  const [showSharePicker, setShowSharePicker] = useState(false);
  const [showSoundboard, setShowSoundboard] = useState(false);

  if (!user) return null;
  if (!voiceError && connectionState === "disconnected") return null;

  const voiceServer = voiceServerId
    ? (servers.find((s) => s.id === voiceServerId) ?? null)
    : null;
  const voiceChannel = voiceServer?.channels.find(
    (c) => c.id === voiceChannelId,
  );
  const voiceRoles = voiceServer
    ? (rolesByServer[voiceServer.id] ?? EMPTY_ROLES)
    : EMPTY_ROLES;
  const voiceOverwrites = voiceServer
    ? (overwritesByServer[voiceServer.id] ?? EMPTY_OVERWRITES)
    : EMPTY_OVERWRITES;
  const { isEffectiveOwner, channelPerms } =
    resolveEffectiveChannelPermissions(
      voiceServer,
      voiceChannel,
      user.id,
      voiceRoles,
      voiceOverwrites,
      rolePreview,
    );
  const canStreamVideo =
    !voiceChannel ||
    isEffectiveOwner ||
    hasPermission(channelPerms, PERM.STREAM_VIDEO);
  const canUseSoundboard =
    !voiceChannel ||
    isEffectiveOwner ||
    hasPermission(channelPerms, PERM.USE_SOUNDBOARD);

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
        <div className="px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[#23a55a]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Radio className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {connectionState === "connecting"
                      ? "Đang kết nối phòng thoại..."
                      : "Đã kết nối phòng thoại"}
                  </span>
                </span>
                {connectionState === "connected" && voicePingMs !== null && (
                  <span
                    title="Độ trễ kết nối phòng thoại"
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
                  title="Mở chat phòng thoại"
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

              <button
                type="button"
                title="Ngắt kết nối phòng thoại"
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
                disabled={!canStreamVideo && !isCameraOn}
                onClick={() => void toggleCamera()}
                title={
                  !canStreamVideo && !isCameraOn
                    ? "Không có quyền bật Camera trong kênh này"
                    : isCameraOn
                      ? "Tắt Camera"
                      : "Bật Camera"
                }
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                disabled={!canStreamVideo && !isScreenSharing}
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
                  !canStreamVideo && !isScreenSharing
                    ? "Không có quyền chia sẻ màn hình trong kênh này"
                    : isScreenSharing
                      ? "Dừng chia sẻ màn hình"
                      : "Chia sẻ màn hình (1080p 60fps)"
                }
                className={`flex items-center justify-center gap-0.5 rounded px-1.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                <span>{isScreenSharing ? "Dừng" : "Phát"}</span>
                {!isScreenSharing && <ChevronDown className="h-3 w-3" />}
              </button>

              <button
                type="button"
                disabled={!canUseSoundboard}
                onClick={() => {
                  setShowSharePicker(false);
                  setShowSoundboard((prev) => !prev);
                }}
                title={
                  !canUseSoundboard
                    ? "Không có quyền dùng Soundboard trong kênh này"
                    : "Soundboard phòng thoại"
                }
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                title={
                  showVoiceStage ? "Ẩn Sân khấu phát" : "Mở Sân khấu phát"
                }
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-semibold transition ${
                  showVoiceStage
                    ? "bg-[#5865f2] text-white"
                    : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                }`}
              >
                <Tv className="h-3.5 w-3.5" />
                <span>Phát</span>
              </button>

              {showSharePicker && !isScreenSharing && (
                <div className="absolute right-0 bottom-full left-0 z-40 mb-2 rounded-lg border border-[#3f4147] bg-[#1e1f22] p-3 shadow-2xl">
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
                      Bắt đầu chia sẻ
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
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
