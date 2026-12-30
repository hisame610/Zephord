import { lazy, memo, Suspense, useEffect, useState } from "react";
import {
  MessageSquare,
  Monitor,
  MonitorOff,
  Music,
  Phone,
  PhoneOff,
  Radio,
  RefreshCw,
  Tv,
  Video,
  VideoOff,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import { formatCallDuration } from "../lib/callSound";
import {
  hasPermission,
  PERM,
  resolveEffectiveChannelPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import { useSocialStore } from "../stores/useSocialStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { ChannelPermissionOverwrite, Role } from "../types/api";
const GoLiveModal = lazy(() =>
  import("./GoLiveModal").then((m) => ({ default: m.GoLiveModal })),
);
const SoundboardPopover = lazy(() =>
  import("./SoundboardPopover").then((m) => ({ default: m.SoundboardPopover })),
);

const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

const VoicePingBadge = memo(function VoicePingBadge() {
  const connectionState = useVoiceStore((s) => s.connectionState);
  const voicePingMs = useVoiceStore((s) => s.voicePingMs);
  const voiceRegion = useVoiceStore((s) => s.voiceRegion);
  const voiceTransportType = useVoiceStore((s) => s.voiceTransportType);

  if (connectionState !== "connected" || voicePingMs === null) {
    return null;
  }

  const pingColorClass =
    voicePingMs < 80
      ? "text-[#23a55a]"
      : voicePingMs <= 150
        ? "text-[#f0b232]"
        : "text-rose-400";

  const pingTooltip = `Độ trễ thoại WebRTC: ${voicePingMs} ms · Máy chủ: ${voiceRegion ?? "Đang xác định"}${voiceTransportType ? ` (${voiceTransportType})` : ""}`;

  return (
    <span
      title={pingTooltip}
      className={`shrink-0 cursor-help font-mono text-[10px] font-bold ${pingColorClass}`}
    >
      {voicePingMs} ms
    </span>
  );
});

export function UserPanel() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);

  const connectionState = useVoiceStore((s) => s.connectionState);
  const activeCallMode = useVoiceStore((s) => s.activeCallMode);
  const voiceServerId = useVoiceStore((s) => s.activeServerId);
  const voiceChannelId = useVoiceStore((s) => s.activeChannelId);
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const isPttActive = useVoiceStore((s) => s.isPttActive);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const isCameraOn = useVoiceStore((s) => s.isCameraOn);
  const showVoiceStage = useVoiceStore((s) => s.showVoiceStage);
  const voiceError = useVoiceStore((s) => s.error);

  const dmCallStatus = useDmCallStore((s) => s.status);
  const isGroupCall = useDmCallStore((s) => s.isGroupCall);
  const dmCallChannelId = useDmCallStore((s) => s.dmChannelId);
  const dmCallPeerUser = useDmCallStore((s) => s.peerUser);
  const dmCallStartedAt = useDmCallStore((s) => s.startedAt);
  const dmCallAcceptedAt = useDmCallStore((s) => s.acceptedAt);
  const endDmCall = useDmCallStore((s) => s.endCall);
  const leaveGroupCall = useDmCallStore((s) => s.leaveGroupCall);

  const isHomeActive = useSocialStore((s) => s.isHomeActive);
  const activeHomeMode = useSocialStore((s) => s.activeHomeMode);
  const activeDmChannelId = useSocialStore((s) => s.activeDmChannelId);
  const selectDmChannel = useSocialStore((s) => s.selectDmChannel);

  const disconnect = useVoiceStore((s) => s.disconnect);
  const stopScreenShare = useVoiceStore((s) => s.stopScreenShare);
  const toggleCamera = useVoiceStore((s) => s.toggleCamera);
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

  const [showGoLiveModal, setShowGoLiveModal] = useState(false);
  const [showSoundboard, setShowSoundboard] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isDmCallRunning =
    dmCallStatus === "outgoing_ringing" || dmCallStatus === "active";

  useEffect(() => {
    if (dmCallStatus !== "active") return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [dmCallStatus]);

  if (!user) return null;

  const dmPeerName =
    (dmCallPeerUser?.display_name || "").trim() ||
    dmCallPeerUser?.username ||
    activeChannelName ||
    "Bạn bè";
  const isViewingThisDm =
    isHomeActive &&
    activeHomeMode === "dm" &&
    activeDmChannelId === dmCallChannelId;
  const dmDurationText = formatCallDuration(
    dmCallAcceptedAt ?? dmCallStartedAt,
    nowMs,
  );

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

      {isDmCallRunning && dmCallChannelId ? (
        <div className="border-t border-purple-500/25 bg-[#19122b] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                if (token && dmCallChannelId) {
                  useChatStore.setState({ activeServerId: null });
                  useSocialStore
                    .getState()
                    .ensureDmChannel(dmCallChannelId, dmCallPeerUser, { token });
                  void selectDmChannel(token, dmCallChannelId, dmCallPeerUser);
                }
              }}
              className="min-w-0 flex-1 text-left transition hover:opacity-90"
              title="Quay lại khung chat cuộc gọi 1-1"
            >
              <div className="flex items-center justify-between gap-1.5 text-xs font-semibold">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Phone
                    className={`h-3.5 w-3.5 shrink-0 ${
                      dmCallStatus === "active"
                        ? "text-[#23a55a]"
                        : "text-[#e879f9]"
                    }`}
                  />
                  <span
                    className={`truncate ${
                      dmCallStatus === "active"
                        ? "text-[#23a55a]"
                        : "text-[#e879f9]"
                    }`}
                  >
                    {dmCallStatus === "active"
                      ? `Đang gọi với ${dmPeerName} · ${dmDurationText}`
                      : `Đang đổ chuông tới ${dmPeerName}...`}
                  </span>
                </span>
                <VoicePingBadge />
              </div>
              <div className="truncate text-[11px] text-[#b4a7d6]">
                {isViewingThisDm
                  ? isGroupCall
                    ? "Đang trong phòng thoại nhóm"
                    : "Đang trong cuộc gọi 1-1"
                  : "Bấm để quay lại cuộc gọi"}
              </div>
            </button>

            <button
              type="button"
              title={isGroupCall ? "Rời cuộc gọi nhóm" : "Kết thúc cuộc gọi"}
              onClick={() =>
                isGroupCall ? void leaveGroupCall() : void endDmCall(token)
              }
              className="shrink-0 rounded-lg bg-rose-600/90 p-1.5 text-white transition hover:bg-rose-500"
            >
              <PhoneOff className="h-3.5 w-3.5" />
            </button>
          </div>

          {connectionState === "connected" && activeCallMode === "dm" && (
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => void toggleCamera()}
                title={isCameraOn ? "Tắt Camera" : "Bật Camera"}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
                  isCameraOn
                    ? "bg-[#23a55a] text-white"
                    : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
                }`}
              >
                {isCameraOn ? (
                  <Video className="h-3.5 w-3.5" />
                ) : (
                  <VideoOff className="h-3.5 w-3.5" />
                )}
                <span>Camera</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (isScreenSharing) {
                    setShowGoLiveModal(false);
                    void stopScreenShare();
                  } else {
                    setShowSoundboard(false);
                    setShowGoLiveModal(true);
                  }
                }}
                title={
                  isScreenSharing
                    ? "Dừng chia sẻ màn hình"
                    : "Phát trực tiếp Zephord"
                }
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
                  isScreenSharing
                    ? "bg-rose-600 text-white hover:bg-rose-500"
                    : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
                }`}
              >
                {isScreenSharing ? (
                  <MonitorOff className="h-3.5 w-3.5" />
                ) : (
                  <Monitor className="h-3.5 w-3.5" />
                )}
                <span>{isScreenSharing ? "Dừng phát" : "Chia sẻ"}</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        connectionState !== "disconnected" && (
        <div className="px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[#23a55a]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Radio className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {connectionState === "connecting"
                      ? "Đang kết nối..."
                      : "Đã kết nối"}
                  </span>
                </span>
                <VoicePingBadge />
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
                    useSocialStore.getState().exitHome();
                    void selectChannel(token, voiceChannelId);
                  }}
                  className={`rounded p-1.5 transition hover:bg-[#35373c] ${
                    activeChannelId === voiceChannelId
                      ? "bg-[#b545f0]/20 text-[#e879f9]"
                      : "text-[#b5bac1] hover:text-white"
                  }`}
                >
                  <MessageSquare className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                title="Ngắt kết nối phòng thoại"
                onClick={() => {
                  if (activeCallMode === "dm") {
                    void endDmCall(token);
                  } else {
                    void disconnect();
                  }
                }}
                className="shrink-0 rounded p-1.5 text-[#b5bac1] transition hover:bg-[#35373c] hover:text-rose-400"
              >
                <PhoneOff className="h-4 w-4" />
              </button>
            </div>
          </div>

          {activeSoundToast && (
            <div className="mt-1.5 flex items-center gap-1.5 rounded bg-[#b545f0]/20 px-2 py-1 text-[11px] text-[#ede9fe]">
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
            <div
              className={`relative mt-2 grid gap-1 ${
                isScreenSharing ? "grid-cols-5" : "grid-cols-4"
              }`}
            >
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
                className={`flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                <span className="w-full truncate text-center">Camera</span>
              </button>

              {isScreenSharing && (
                <button
                  type="button"
                  onClick={() => {
                    setShowSoundboard(false);
                    setShowGoLiveModal(true);
                  }}
                  title="Đổi nguồn phát trực tiếp"
                  className="flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md bg-[#2b2d31] px-1 py-1.5 text-[10px] font-semibold leading-tight text-[#dbdee1] transition hover:bg-[#35373c] hover:text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span className="w-full truncate text-center">Đổi nguồn</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canStreamVideo && !isScreenSharing}
                onClick={() => {
                  if (isScreenSharing) {
                    setShowGoLiveModal(false);
                    void stopScreenShare();
                  } else {
                    setShowSoundboard(false);
                    setShowGoLiveModal(true);
                  }
                }}
                title={
                  !canStreamVideo && !isScreenSharing
                    ? "Không có quyền chia sẻ màn hình trong kênh này"
                    : isScreenSharing
                      ? "Dừng chia sẻ màn hình"
                      : "Phát trực tiếp Zephord (1080p 60fps H.264)"
                }
                className={`flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                <span className="w-full truncate text-center">
                  {isScreenSharing ? "Dừng" : "Chia sẻ"}
                </span>
              </button>

              <button
                type="button"
                disabled={!canUseSoundboard}
                onClick={() => {
                  setShowGoLiveModal(false);
                  setShowSoundboard((prev) => !prev);
                }}
                title={
                  !canUseSoundboard
                    ? "Không có quyền dùng Soundboard trong kênh này"
                    : "Soundboard phòng thoại"
                }
                className={`flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  showSoundboard
                    ? "btn-accent-gradient text-white"
                    : "bg-[#1c152b] text-[#ede9fe] hover:bg-[#251c38]"
                }`}
              >
                <Music className="h-3.5 w-3.5" />
                <span className="w-full truncate text-center">Âm thanh</span>
              </button>

              <button
                type="button"
                onClick={() => setShowVoiceStage(!showVoiceStage)}
                title={
                  showVoiceStage ? "Ẩn Sân khấu phát" : "Mở Sân khấu phát"
                }
                className={`flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition ${
                  showVoiceStage
                    ? "btn-accent-gradient text-white"
                    : "bg-[#1c152b] text-[#ede9fe] hover:bg-[#251c38]"
                }`}
              >
                <Tv className="h-3.5 w-3.5" />
                <span className="w-full truncate text-center">Sân khấu</span>
              </button>
            </div>
          )}
        </div>
        )
      )}

      {showSoundboard &&
        connectionState === "connected" &&
        voiceServerId &&
        voiceChannelId && (
          <Suspense fallback={null}>
            <SoundboardPopover
              serverId={voiceServerId}
              channelId={voiceChannelId}
              onClose={() => setShowSoundboard(false)}
            />
          </Suspense>
        )}

      {showGoLiveModal && (
        <Suspense fallback={null}>
          <GoLiveModal
            isOpen
            onClose={() => setShowGoLiveModal(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
