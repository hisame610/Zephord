import { useState } from "react";
import {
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
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";
import {
  AudioQuickMenu,
  type AudioQuickMenuMode,
} from "./AudioQuickMenu";
import { Avatar } from "./Avatar";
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
  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const toggleGamingMode = useSettingsStore((s) => s.toggleGamingMode);

  const effectiveMuted =
    isDeafened || isMuted || serverMuted || serverDeafened || !canSpeak;
  const effectiveDeafened = isDeafened || serverDeafened;
  const micLockedByServer = serverMuted || serverDeafened || !canSpeak;
  const displayName = user?.display_name || user?.username || "Zephord";

  const [quickMenu, setQuickMenu] = useState<{
    mode: AudioQuickMenuMode;
    anchorRect: DOMRect;
  } | null>(null);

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
      {/* Top: Brand Logo */}
      <div className="flex flex-col items-center gap-2">
        <div
          title="Zephord"
          className="group relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-2xl border border-[#b545f0]/30 bg-[#161122] transition hover:border-[#d946ef]/70 hover:shadow-[0_0_16px_rgba(192,68,240,0.4)] select-none"
        >
          <img
            src="/zephord-logo.png"
            alt="Zephord"
            className="h-full w-full object-cover"
          />
        </div>

        <div className="h-[2px] w-8 rounded-full bg-[#b545f0]/20" />
      </div>

      {/* Middle: Servers List + Add Server */}
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-2">
        {servers.map((server) => {
          const isActive = server.id === activeServerId;
          return (
            <div key={server.id} className="group relative flex items-center">
              <span
                className={`absolute -left-3 w-1 rounded-r-full bg-[#e879f9] transition-all ${
                  isActive ? "h-10" : "h-0 group-hover:h-5"
                }`}
              />
              <button
                type="button"
                title={server.name}
                onClick={() => {
                  if (token) void selectServer(token, server.id);
                }}
                className={`flex h-12 w-12 items-center justify-center overflow-hidden text-sm font-semibold transition-all ${
                  isActive
                    ? "btn-accent-gradient rounded-2xl text-white"
                    : "rounded-3xl bg-[#251c38] text-[#ede9fe] hover:rounded-2xl hover:bg-[#5865f2] hover:text-white"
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
          title={
            gamingMode
              ? "Tắt Chế độ Gaming"
              : "Bật Chế độ Gaming (Siêu nhẹ RAM/GPU)"
          }
          onClick={toggleGamingMode}
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
            gamingMode
              ? "btn-accent-gradient text-white ring-1 ring-[#f0abfc]/60"
              : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
          }`}
        >
          <Gamepad2 className="h-[18px] w-[18px]" />
        </button>

        {user && (
          <button
            type="button"
            title="Cài đặt tài khoản"
            onClick={() => onOpenUserSettings("account")}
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
    </aside>
  );
}
