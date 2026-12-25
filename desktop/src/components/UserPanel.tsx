import { memo, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronUp,
  Copy,
  Loader2,
  MessageSquare,
  Monitor,
  MonitorOff,
  Music,
  Pencil,
  Phone,
  PhoneOff,
  Radio,
  RefreshCw,
  Tv,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import { formatCallDuration } from "../lib/callSound";
import { formatVietnameseError } from "../lib/errorMessages";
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
import type {
  ChannelPermissionOverwrite,
  Role,
  UserStatus,
} from "../types/api";
import { Avatar } from "./Avatar";
import { GoLiveModal } from "./GoLiveModal";
import { SoundboardPopover } from "./SoundboardPopover";
import { getEffectiveCustomStatus } from "./UserProfileCard";

const STATUS_OPTIONS: {
  value: UserStatus;
  label: string;
  dotClass: string;
}[] = [
  { value: "online", label: "Trực tuyến", dotClass: "bg-[#23a55a]" },
  { value: "idle", label: "Vắng mặt", dotClass: "bg-[#f0b232]" },
  { value: "dnd", label: "Không làm phiền", dotClass: "bg-rose-500" },
  { value: "offline", label: "Ẩn", dotClass: "bg-[#80848e]" },
];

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
  const updateProfile = useAuthStore((s) => s.updateProfile);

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
  const dmCallChannelId = useDmCallStore((s) => s.dmChannelId);
  const dmCallPeerUser = useDmCallStore((s) => s.peerUser);
  const dmCallStartedAt = useDmCallStore((s) => s.startedAt);
  const dmCallAcceptedAt = useDmCallStore((s) => s.acceptedAt);
  const endDmCall = useDmCallStore((s) => s.endCall);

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
  const [showStatusPopout, setShowStatusPopout] = useState(false);
  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [customStatusInput, setCustomStatusInput] = useState("");
  const [copiedUsername, setCopiedUsername] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const popoutRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const isDmCallRunning =
    dmCallStatus === "outgoing_ringing" || dmCallStatus === "active";

  useEffect(() => {
    if (dmCallStatus !== "active") return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [dmCallStatus]);

  useEffect(() => {
    if (!showStatusPopout) return;
    setCustomStatusInput(user?.custom_status_text ?? "");
    setStatusError(null);

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoutRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setShowStatusPopout(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowStatusPopout(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showStatusPopout, user?.custom_status_text]);

  if (!user) return null;

  const selfDisplayName = (user.display_name || "").trim() || user.username;
  const effectiveCustomStatus = getEffectiveCustomStatus(
    user.custom_status_text,
    user.custom_status_emoji,
    user.custom_status_expires_at,
  );
  const customStatusPreview = effectiveCustomStatus
    ? [effectiveCustomStatus.emoji, effectiveCustomStatus.text]
        .filter(Boolean)
        .join(" ")
    : "";

  const handleSelectStatus = async (nextStatus: UserStatus) => {
    if (savingStatus || user.status === nextStatus) return;
    setSavingStatus(true);
    setStatusError(null);
    try {
      await updateProfile({ status: nextStatus });
    } catch (err) {
      setStatusError(
        formatVietnameseError(err, "Không thể cập nhật trạng thái."),
      );
    } finally {
      setSavingStatus(false);
    }
  };

  const handleSaveCustomStatus = async (nextTextRaw: string) => {
    if (savingStatus) return;
    const trimmed = nextTextRaw.trim();
    if (trimmed.length > 128) {
      setStatusError("Trạng thái tùy chỉnh không được vượt quá 128 ký tự.");
      return;
    }
    setSavingStatus(true);
    setStatusError(null);
    try {
      await updateProfile({
        custom_status_text: trimmed,
        ...(trimmed.length === 0
          ? { custom_status_emoji: "", custom_status_expires_at: null }
          : {}),
      });
    } catch (err) {
      setStatusError(
        formatVietnameseError(err, "Không thể lưu trạng thái tùy chỉnh."),
      );
    } finally {
      setSavingStatus(false);
    }
  };

  const handleCopyUsername = () => {
    const handleText = `@${user.username}`;
    void navigator.clipboard?.writeText(handleText).then(() => {
      setCopiedUsername(true);
      window.setTimeout(() => setCopiedUsername(false), 1800);
    });
  };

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
                  ? "Đang trong cuộc gọi 1-1"
                  : "Bấm để quay lại cuộc gọi"}
              </div>
            </button>

            <button
              type="button"
              title="Kết thúc cuộc gọi"
              onClick={() => void endDmCall(token)}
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
                className={`flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                <span>Camera</span>
              </button>

              {isScreenSharing && (
                <button
                  type="button"
                  onClick={() => {
                    setShowSoundboard(false);
                    setShowGoLiveModal(true);
                  }}
                  title="Đổi nguồn phát trực tiếp"
                  className="flex flex-col items-center justify-center gap-0.5 rounded-md bg-[#2b2d31] px-1 py-1.5 text-[10px] font-semibold leading-tight text-[#dbdee1] transition hover:bg-[#35373c] hover:text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span className="truncate">Đổi nguồn</span>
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
                className={`flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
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
                <span>{isScreenSharing ? "Dừng" : "Chia sẻ"}</span>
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
                className={`flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  showSoundboard
                    ? "btn-accent-gradient text-white"
                    : "bg-[#1c152b] text-[#ede9fe] hover:bg-[#251c38]"
                }`}
              >
                <Music className="h-3.5 w-3.5" />
                <span className="truncate">Âm thanh</span>
              </button>

              <button
                type="button"
                onClick={() => setShowVoiceStage(!showVoiceStage)}
                title={
                  showVoiceStage ? "Ẩn Sân khấu phát" : "Mở Sân khấu phát"
                }
                className={`flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-semibold leading-tight transition ${
                  showVoiceStage
                    ? "btn-accent-gradient text-white"
                    : "bg-[#1c152b] text-[#ede9fe] hover:bg-[#251c38]"
                }`}
              >
                <Tv className="h-3.5 w-3.5" />
                <span>Sân khấu</span>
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
          <SoundboardPopover
            serverId={voiceServerId}
            channelId={voiceChannelId}
            onClose={() => setShowSoundboard(false)}
          />
        )}

      {showGoLiveModal && (
        <GoLiveModal
          isOpen
          onClose={() => setShowGoLiveModal(false)}
        />
      )}

      {/* Bottom User Status Bar */}
      <div className="flex items-center justify-between gap-2 border-t border-[#1e1f22] bg-[#1e1b29] px-2.5 py-2">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setShowStatusPopout((prev) => !prev)}
          title="Đổi nhanh trạng thái"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left transition hover:bg-[#2b2540]"
        >
          <Avatar
            name={selfDisplayName}
            avatarUrl={user.avatar_url}
            size="sm"
            status={user.status}
            ringOffsetClass="ring-offset-[#1e1b29]"
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-bold leading-tight text-white">
              {selfDisplayName}
            </div>
            <div className="truncate text-[11px] leading-tight text-[#9a8ec2]">
              {customStatusPreview || `@${user.username}`}
            </div>
          </div>
          <ChevronUp
            className={`h-3.5 w-3.5 shrink-0 text-[#9a8ec2] transition-transform ${
              showStatusPopout ? "rotate-180 text-white" : ""
            }`}
          />
        </button>
      </div>

      {/* Status Quick-Switcher Popout */}
      {showStatusPopout && (
        <div
          ref={popoutRef}
          className="absolute bottom-full left-2 z-[9990] mb-2 w-[264px] rounded-2xl border border-purple-500/30 bg-[#160f26] p-3 shadow-[0_18px_48px_rgba(0,0,0,0.82)]"
        >
          <div className="flex items-center gap-2.5 border-b border-purple-500/20 pb-2.5">
            <Avatar
              name={selfDisplayName}
              avatarUrl={user.avatar_url}
              size="md"
              status={user.status}
              ringOffsetClass="ring-offset-[#160f26]"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-bold text-white">
                {selfDisplayName}
              </div>
              <button
                type="button"
                onClick={handleCopyUsername}
                title="Sao chép tên người dùng"
                className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-[#b4a7d6] transition hover:text-white"
              >
                <span className="truncate">@{user.username}</span>
                {copiedUsername ? (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[#4ade80]">
                    <Check className="h-3 w-3" />
                    Đã sao chép
                  </span>
                ) : (
                  <Copy className="h-3 w-3 shrink-0 opacity-70" />
                )}
              </button>
            </div>
          </div>

          {statusError && (
            <div className="mt-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
              {statusError}
            </div>
          )}

          <div className="mt-2.5 space-y-0.5">
            {STATUS_OPTIONS.map((opt) => {
              const active = user.status === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={savingStatus}
                  onClick={() => void handleSelectStatus(opt.value)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    active
                      ? "bg-[#2e2246] text-white"
                      : "text-[#c4b5fd] hover:bg-[#251c38] hover:text-white"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${opt.dotClass}`}
                    />
                    <span>{opt.label}</span>
                  </span>
                  {active && <Check className="h-3.5 w-3.5 text-[#e879f9]" />}
                </button>
              );
            })}
          </div>

          <div className="mt-2.5 border-t border-purple-500/20 pt-2.5">
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-[#9a8ec2]">
              Trạng thái tùy chỉnh
            </label>
            <div className="flex items-center gap-1">
              <input
                type="text"
                maxLength={128}
                disabled={savingStatus}
                value={customStatusInput}
                onChange={(e) => setCustomStatusInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveCustomStatus(customStatusInput);
                  }
                }}
                placeholder="Đang làm gì đó..."
                className="min-w-0 flex-1 rounded-lg border border-purple-500/25 bg-[#120d1d] px-2.5 py-1.5 text-xs text-white placeholder-[#7c6ea8] outline-none focus:border-[#d946ef] disabled:opacity-60"
              />
              {(customStatusInput.trim().length > 0 ||
                Boolean(user.custom_status_text)) && (
                <button
                  type="button"
                  disabled={savingStatus}
                  title="Xóa trạng thái tùy chỉnh"
                  onClick={() => {
                    setCustomStatusInput("");
                    void handleSaveCustomStatus("");
                  }}
                  className="rounded-lg bg-[#251c38] p-1.5 text-[#9a8ec2] transition hover:bg-[#352850] hover:text-rose-300 disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                disabled={savingStatus}
                title="Lưu trạng thái tùy chỉnh"
                onClick={() => void handleSaveCustomStatus(customStatusInput)}
                className="rounded-lg bg-[#b545f0] p-1.5 text-white transition hover:bg-[#c026d3] disabled:opacity-50"
              >
                {savingStatus ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="mt-2.5 border-t border-purple-500/20 pt-2">
            <button
              type="button"
              onClick={() => {
                setShowStatusPopout(false);
                window.dispatchEvent(
                  new CustomEvent("zephord:open-user-settings", {
                    detail: "profile",
                  }),
                );
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
            >
              <Pencil className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Chỉnh sửa hồ sơ</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
