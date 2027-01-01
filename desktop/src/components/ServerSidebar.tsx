import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  BellOff,
  CheckCheck,
  Gamepad2,
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  Plus,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useGamingModeStore } from "../stores/gamingModeStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useSocialStore } from "../stores/useSocialStore";
import { useVoiceStore } from "../stores/voiceStore";
import {
  AudioQuickMenu,
  type AudioQuickMenuMode,
} from "./AudioQuickMenu";
import { Avatar } from "./Avatar";
import { QuickStatusPopout } from "./QuickStatusPopout";
import type { UserSettingsTab } from "./SettingsModal";

interface ServerSidebarProps {
  onOpenServerModal: () => void;
  onOpenUserSettings: (initialTab?: UserSettingsTab) => void;
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function ServerSidebar({
  onOpenServerModal,
  onOpenUserSettings,
}: ServerSidebarProps) {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const servers = useChatStore((s) => s.servers);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const selectServer = useChatStore((s) => s.selectServer);

  const isHomeActive = useSocialStore((s) => s.isHomeActive);
  const enterHome = useSocialStore((s) => s.enterHome);
  const exitHome = useSocialStore((s) => s.exitHome);
  const incomingCount = useSocialStore((s) => s.incomingRequests.length);
  const dmChannels = useSocialStore((s) => s.dmChannels);

  const totalUnreadDms = useMemo(
    () => dmChannels.reduce((sum, ch) => sum + (ch.unread_count || 0), 0),
    [dmChannels],
  );
  const homeBadgeCount = incomingCount + totalUnreadDms;

  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const serverMuted = useVoiceStore((s) => s.serverMuted);
  const serverDeafened = useVoiceStore((s) => s.serverDeafened);
  const canSpeak = useVoiceStore((s) => s.canSpeak);
  const isPttActive = useVoiceStore((s) => s.isPttActive);
  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);

  const inputMode = useSettingsStore((s) => s.inputMode);
  const pttKey = useSettingsStore((s) => s.pttKey);
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const manualGamingEnabled = useGamingModeStore((s) => s.manualEnabled);
  const detectedGameName = useGamingModeStore((s) => s.detectedGameName);
  const toggleManualGamingMode = useGamingModeStore(
    (s) => s.toggleManualGamingMode,
  );

  const effectiveMuted =
    isDeafened || isMuted || serverMuted || serverDeafened || !canSpeak;
  const effectiveDeafened = isDeafened || serverDeafened;
  const micLockedByServer = serverMuted || serverDeafened || !canSpeak;
  const displayName = user?.display_name || user?.username || "Zephord";

  const [quickMenu, setQuickMenu] = useState<{
    mode: AudioQuickMenuMode;
    anchorRect: DOMRect;
  } | null>(null);
  const [statusPopoutRect, setStatusPopoutRect] = useState<DOMRect | null>(
    null,
  );

  const unreadByChannel = useNotificationStore((s) => s.unreadByChannel);
  const mentionsByChannel = useNotificationStore((s) => s.mentionsByChannel);
  const mutedChannelIds = useNotificationStore((s) => s.mutedChannelIds);
  const mutedServerIds = useNotificationStore((s) => s.mutedServerIds);
  const markServerRead = useNotificationStore((s) => s.markServerRead);
  const toggleMuteServer = useNotificationStore((s) => s.toggleMuteServer);

  const [serverContextMenu, setServerContextMenu] = useState<{
    serverId: string;
    serverName: string;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!serverContextMenu) return;
    const handleClose = () => setServerContextMenu(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setServerContextMenu(null);
    };
    window.addEventListener("click", handleClose);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleClose);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [serverContextMenu]);

  const micBaseTitle =
    serverMuted || serverDeafened
      ? "Bị quản trị viên tắt mic"
      : !canSpeak
        ? "Bạn không có quyền nói trong phòng thoại này"
        : inputMode === "push_to_talk"
          ? `Nhấn để nói (${formatKeyCode(pttKey)})`
          : effectiveMuted
            ? "Bật Micro"
            : "Tắt Micro";

  const headphoneBaseTitle = serverDeafened
    ? "Bị quản trị viên tắt loa"
    : effectiveDeafened
      ? "Bật lại âm thanh"
      : "Tắt toàn bộ âm thanh";

  return (
    <aside className="flex h-full w-[72px] shrink-0 flex-col items-center justify-between border-r border-[#1e1f22] bg-[#1e1f22] py-3">
      {/* Top: Brand Logo (Trang chủ Zephord) */}
      <div className="flex flex-col items-center gap-2">
        <div className="group relative flex items-center">
          <span
            className={`absolute -left-3 w-1 rounded-r-full bg-[#e879f9] transition-all ${
              isHomeActive ? "h-10" : "h-0 group-hover:h-5"
            }`}
          />
          <button
            type="button"
            title="Trang chủ Zephord · Bạn bè & Tin nhắn riêng"
            onClick={() => enterHome("friends")}
            className={`relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-2xl border bg-[#161122] transition select-none ${
              isHomeActive
                ? "border-[#d946ef] shadow-[0_0_18px_rgba(217,70,239,0.45)] ring-2 ring-[#d946ef]/40"
                : "border-[#b545f0]/30 hover:border-[#d946ef]/70 hover:shadow-[0_0_16px_rgba(192,68,240,0.4)]"
            }`}
          >
            <img
              src="/zephord-logo.webp"
              alt="Trang chủ Zephord"
              className="h-full w-full object-cover"
            />
          </button>

          {homeBadgeCount > 0 && (
            <span className="pointer-events-none absolute -right-1 -bottom-1 flex h-5 min-w-[20px] items-center justify-center rounded-full border-2 border-[#1e1f22] bg-rose-500 px-1 text-[10px] font-bold leading-none text-white shadow">
              {homeBadgeCount > 99 ? "99+" : homeBadgeCount}
            </span>
          )}
        </div>

        <div className="h-[2px] w-8 rounded-full bg-[#b545f0]/20" />
      </div>

      {/* Middle: Servers List + Add Server */}
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-2">
        {servers.map((server) => {
          const isActive = !isHomeActive && server.id === activeServerId;
          const isServerMuted = mutedServerIds.includes(server.id);
          let hasServerUnread = false;
          let serverMentionCount = 0;

          for (const ch of server.channels) {
            if (ch.kind !== "text") continue;
            const chMuted = ch.muted || mutedChannelIds.includes(ch.id);
            if (!isServerMuted && !chMuted && unreadByChannel[ch.id]) {
              hasServerUnread = true;
            }
            if (!isServerMuted && !chMuted) {
              serverMentionCount += mentionsByChannel[ch.id] ?? 0;
            }
          }

          return (
            <div key={server.id} className="group relative flex items-center">
              <span
                className={`absolute -left-3 w-1 rounded-r-full transition-all ${
                  isActive
                    ? "h-10 bg-[#e879f9]"
                    : hasServerUnread
                      ? "h-2.5 bg-white group-hover:h-5"
                      : "h-0 bg-[#e879f9] group-hover:h-5"
                }`}
              />
              <button
                type="button"
                data-zephord-contextmenu="server-item"
                title={server.name}
                onClick={() => {
                  exitHome();
                  if (token) void selectServer(token, server.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const x = Math.min(e.clientX, window.innerWidth - 210);
                  const y = Math.min(e.clientY, window.innerHeight - 110);
                  setServerContextMenu({
                    serverId: server.id,
                    serverName: server.name,
                    x,
                    y,
                  });
                }}
                className={`flex h-12 w-12 items-center justify-center overflow-hidden text-sm font-semibold transition-all ${
                  isActive
                    ? "btn-accent-gradient rounded-2xl text-white"
                    : "rounded-3xl bg-[#251c38] text-[#ede9fe] hover:rounded-2xl hover:bg-[var(--zp-accent)] hover:text-white"
                }`}
              >
                {server.icon_url ? (
                  <img
                    src={server.icon_url}
                    alt={server.name}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  getInitials(server.name)
                )}
              </button>

              {serverMentionCount > 0 && (
                <span className="pointer-events-none absolute -right-1 -bottom-1 flex h-5 min-w-[20px] items-center justify-center rounded-full border-2 border-[#1e1f22] bg-rose-500 px-1 text-[10px] font-bold leading-none text-white shadow">
                  {serverMentionCount > 99 ? "99+" : serverMentionCount}
                </span>
              )}
            </div>
          );
        })}

        <button
          type="button"
          title="Tạo Máy chủ mới hoặc Tham gia bằng Mã mời"
          onClick={onOpenServerModal}
          className="mt-1 flex h-12 w-12 shrink-0 items-center justify-center rounded-3xl bg-[#251c38] text-[#23a55a] transition-all hover:rounded-2xl hover:bg-[#23a55a] hover:text-white"
        >
          <Plus className="h-6 w-6" />
        </button>
      </div>

      {/* Bottom: Vertical Mic / Headphone / Gaming / User Avatar Controls */}
      <div className="flex flex-col items-center gap-2 pt-2">
        <div className="mb-0.5 h-[1px] w-8 bg-[#b545f0]/20" />

        <button
          type="button"
          data-zephord-context="audio-control"
          title={`${micBaseTitle} · Chuột phải để chỉnh thiết bị & âm lượng`}
          onClick={() => {
            if (quickMenu) setQuickMenu(null);
            void toggleMute();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            setQuickMenu((prev) =>
              prev?.mode === "input" ? null : { mode: "input", anchorRect: rect },
            );
          }}
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
            micLockedByServer
              ? "cursor-not-allowed bg-rose-500/20 text-rose-400"
              : effectiveMuted
                ? "bg-rose-500/15 text-rose-400 hover:bg-rose-500/25"
                : isPttActive
                  ? "bg-[#23a55a]/20 text-[#23a55a]"
                  : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
          }`}
        >
          {effectiveMuted ? (
            <MicOff className="h-[18px] w-[18px]" />
          ) : (
            <Mic className="h-[18px] w-[18px]" />
          )}
        </button>

        <button
          type="button"
          data-zephord-context="audio-control"
          title={`${headphoneBaseTitle} · Chuột phải để chỉnh thiết bị & âm lượng`}
          onClick={() => {
            if (quickMenu) setQuickMenu(null);
            void toggleDeafen();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            setQuickMenu((prev) =>
              prev?.mode === "output"
                ? null
                : { mode: "output", anchorRect: rect },
            );
          }}
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
            serverDeafened
              ? "cursor-not-allowed bg-rose-500/20 text-rose-400"
              : effectiveDeafened
                ? "bg-rose-500/15 text-rose-400 hover:bg-rose-500/25"
                : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
          }`}
        >
          {effectiveDeafened ? (
            <HeadphoneOff className="h-[18px] w-[18px]" />
          ) : (
            <Headphones className="h-[18px] w-[18px]" />
          )}
        </button>

        <button
          type="button"
          data-zephord-context="gaming-control"
          title={
            gamingMode && detectedGameName
              ? `Chế độ Chơi game đang bật (${detectedGameName}) · Bấm để mở cài đặt`
              : gamingMode
                ? "Tắt Chế độ Chơi game thủ công · Chuột phải mở cài đặt"
                : "Bật Chế độ Chơi game (Siêu nhẹ RAM/GPU) · Chuột phải mở cài đặt"
          }
          onClick={() => {
            if (gamingMode && !manualGamingEnabled) {
              onOpenUserSettings("gaming");
              return;
            }
            toggleManualGamingMode();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onOpenUserSettings("gaming");
          }}
          className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
            gamingMode
              ? "btn-accent-gradient text-white ring-1 ring-[#f0abfc]/60"
              : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
          }`}
        >
          <Gamepad2 className="h-[18px] w-[18px]" />
          {gamingMode && (
            <span className="pointer-events-none absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#1e1f22] bg-[#2dd4bf]" />
          )}
        </button>

        {user && (
          <button
            type="button"
            data-zephord-context="user-status-trigger"
            title="Cài đặt tài khoản · Chuột phải để đổi trạng thái"
            onClick={() => onOpenUserSettings("account")}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setStatusPopoutRect((prev) => (prev ? null : rect));
            }}
            className="mt-1 rounded-full p-0.5 ring-2 ring-[#b545f0]/30 transition hover:ring-[#e879f9]"
          >
            <Avatar
              name={displayName}
              avatarUrl={user.avatar_url}
              size="md"
              status={user.status}
            />
          </button>
        )}
      </div>

      {statusPopoutRect && (
        <QuickStatusPopout
          anchorRect={statusPopoutRect}
          onClose={() => setStatusPopoutRect(null)}
        />
      )}

      {quickMenu && (
        <AudioQuickMenu
          mode={quickMenu.mode}
          anchorRect={quickMenu.anchorRect}
          onClose={() => setQuickMenu(null)}
          onOpenVoiceSettings={() => {
            setQuickMenu(null);
            onOpenUserSettings("voice");
          }}
        />
      )}

      {serverContextMenu &&
        createPortal(
          <div
            data-zephord-contextmenu="server-popup"
            style={{
              left: serverContextMenu.x,
              top: serverContextMenu.y,
            }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-48 rounded-lg border border-[#b545f0]/30 bg-[#160f26] p-1.5 shadow-xl"
          >
            <div className="truncate px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#9A8EC2]">
              {serverContextMenu.serverName}
            </div>
            <button
              type="button"
              onClick={() => {
                void markServerRead(serverContextMenu.serverId, token);
                setServerContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
            >
              <CheckCheck className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Đánh dấu đã đọc</span>
            </button>
            <button
              type="button"
              onClick={() => {
                toggleMuteServer(serverContextMenu.serverId);
                setServerContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-[#ede9fe] transition hover:bg-[#2a1d44] hover:text-white"
            >
              {mutedServerIds.includes(serverContextMenu.serverId) ? (
                <>
                  <Bell className="h-3.5 w-3.5 text-[#e879f9]" />
                  <span>Bật thông báo</span>
                </>
              ) : (
                <>
                  <BellOff className="h-3.5 w-3.5 text-[#9A8EC2]" />
                  <span>Tắt thông báo</span>
                </>
              )}
            </button>
          </div>,
          document.body,
        )}
    </aside>
  );
}
