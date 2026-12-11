import { useEffect, useRef, useState } from "react";
import {
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  X,
} from "lucide-react";
import {
  closeVoiceOverlay,
  emitTauri,
  listenTauri,
  TAURI_EVENTS,
  type OverlayActionType,
  type OverlaySyncPayload,
} from "../lib/tauriBridge";
import { applyThemeToDocument } from "../lib/theme";
import { useSettingsStore } from "../stores/settingsStore";

const DEFAULT_OVERLAY_STATE: OverlaySyncPayload = {
  connectionState: "disconnected",
  channelName: null,
  isMuted: false,
  isDeafened: false,
  serverMuted: false,
  serverDeafened: false,
  voicePingMs: null,
  participants: [],
};

export function VoiceOverlayWindow() {
  const themePreset = useSettingsStore((s) => s.themePreset);
  const accentColor = useSettingsStore((s) => s.accentColor);
  const gamingMode = useSettingsStore((s) => s.gamingMode);

  const [state, setState] = useState<OverlaySyncPayload>(DEFAULT_OVERLAY_STATE);
  const [hasSynced, setHasSynced] = useState(false);
  const receivedRef = useRef(false);

  useEffect(() => {
    document.documentElement.style.backgroundColor = "#121316";
    document.body.style.backgroundColor = "#121316";
    applyThemeToDocument({
      themePreset,
      accentColor,
      customBackgroundUrl: "",
      backgroundDimming: 80,
      gamingMode,
    });
    document.body.classList.toggle("gaming-mode", gamingMode);
  }, [themePreset, accentColor, gamingMode]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    let retryTimer1: number | null = null;
    let retryTimer2: number | null = null;

    const setup = async () => {
      unlisten = await listenTauri<OverlaySyncPayload>(
        TAURI_EVENTS.OVERLAY_SYNC_STATE,
        (payload) => {
          if (active && payload) {
            receivedRef.current = true;
            setHasSynced(true);
            setState(payload);
          }
        },
      );
      await emitTauri(TAURI_EVENTS.OVERLAY_READY);
      await emitTauri(TAURI_EVENTS.OVERLAY_REQUEST_STATE);

      retryTimer1 = window.setTimeout(() => {
        if (active && !receivedRef.current) {
          void emitTauri(TAURI_EVENTS.OVERLAY_READY);
          void emitTauri(TAURI_EVENTS.OVERLAY_REQUEST_STATE);
        }
      }, 300);

      retryTimer2 = window.setTimeout(() => {
        if (active && !receivedRef.current) {
          void emitTauri(TAURI_EVENTS.OVERLAY_READY);
          void emitTauri(TAURI_EVENTS.OVERLAY_REQUEST_STATE);
        }
      }, 900);
    };

    void setup();
    return () => {
      active = false;
      if (retryTimer1 !== null) window.clearTimeout(retryTimer1);
      if (retryTimer2 !== null) window.clearTimeout(retryTimer2);
      if (unlisten) unlisten();
    };
  }, []);

  const triggerAction = (action: OverlayActionType) => {
    void emitTauri(TAURI_EVENTS.OVERLAY_ACTION, action);
  };

  const effectiveMuted =
    state.isMuted ||
    state.isDeafened ||
    state.serverMuted ||
    state.serverDeafened;
  const effectiveDeafened = state.isDeafened || state.serverDeafened;

  const pingColorClass =
    state.voicePingMs === null
      ? "text-[#949ba4]"
      : state.voicePingMs < 80
        ? "text-[#23a55a]"
        : state.voicePingMs <= 150
          ? "text-[#f0b232]"
          : "text-rose-400";

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden border border-[#2f3136] bg-[#121316] text-[#dbdee1] select-none">
      {/* Draggable Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#23252b] bg-[#181a1f] px-2.5 py-1.5">
        <div
          data-tauri-drag-region
          className="flex min-w-0 flex-1 cursor-grab items-center gap-1.5 active:cursor-grabbing"
        >
          <Radio
            className={`h-3.5 w-3.5 shrink-0 ${
              state.connectionState === "connected"
                ? "text-[#23a55a]"
                : "text-[#949ba4]"
            }`}
          />
          <span
            data-tauri-drag-region
            className="truncate text-xs font-bold text-white"
          >
            {state.channelName || (hasSynced ? "Zephord Voice" : "Đang đồng bộ...")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {state.connectionState === "connected" &&
            state.voicePingMs !== null && (
              <span
                className={`font-mono text-[10px] font-bold ${pingColorClass}`}
              >
                {state.voicePingMs}ms
              </span>
            )}
          <button
            type="button"
            title="Đóng Mini Overlay"
            onClick={() => void closeVoiceOverlay()}
            className="rounded p-0.5 text-[#949ba4] hover:bg-[#35373c] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Participants */}
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-2">
        {!hasSynced ? (
          <div className="flex h-full items-center justify-center text-center text-[11px] text-[#949ba4]">
            Đang đồng bộ trạng thái phòng Voice...
          </div>
        ) : state.connectionState !== "connected" ||
          state.participants.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center text-[11px] text-[#949ba4]">
            Chưa kết nối phòng Voice nào.
          </div>
        ) : (
          state.participants.map((p) => (
            <div
              key={p.identity}
              className="flex items-center justify-between gap-2 rounded bg-[#2b2d31]/80 px-2 py-1"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                    p.isSpeaking
                      ? "bg-[#23a55a] ring-2 ring-[#23a55a]/50"
                      : "bg-[#6d6f78]"
                  }`}
                />
                <span
                  className={`truncate text-xs ${
                    p.isSpeaking
                      ? "font-semibold text-white"
                      : "text-[#dbdee1]"
                  }`}
                >
                  {p.name}
                  {p.isLocal ? " (Bạn)" : ""}
                </span>
              </div>

              {p.isMuted && (
                <MicOff className="h-3 w-3 shrink-0 text-rose-400" />
              )}
            </div>
          ))
        )}
      </div>

      {/* Quick Controls */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[#23252b] bg-[#181a1f] px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => triggerAction("toggle_mute")}
          disabled={state.connectionState !== "connected"}
          title={effectiveMuted ? "Bật Mic" : "Tắt Mic"}
          className={`flex flex-1 items-center justify-center gap-1 rounded py-1 text-[11px] font-semibold transition disabled:opacity-40 ${
            effectiveMuted
              ? "bg-rose-500/20 text-rose-300"
              : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
          }`}
        >
          {effectiveMuted ? (
            <MicOff className="h-3.5 w-3.5" />
          ) : (
            <Mic className="h-3.5 w-3.5" />
          )}
          <span>{effectiveMuted ? "Tắt mic" : "Mic"}</span>
        </button>

        <button
          type="button"
          onClick={() => triggerAction("toggle_deafen")}
          disabled={state.connectionState !== "connected"}
          title={effectiveDeafened ? "Bật lại loa" : "Tắt toàn bộ loa"}
          className={`flex flex-1 items-center justify-center gap-1 rounded py-1 text-[11px] font-semibold transition disabled:opacity-40 ${
            effectiveDeafened
              ? "bg-rose-500/20 text-rose-300"
              : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
          }`}
        >
          {effectiveDeafened ? (
            <HeadphoneOff className="h-3.5 w-3.5" />
          ) : (
            <Headphones className="h-3.5 w-3.5" />
          )}
          <span>Loa</span>
        </button>

        <button
          type="button"
          onClick={() => triggerAction("disconnect")}
          disabled={state.connectionState === "disconnected"}
          title="Rời phòng Voice"
          className="flex items-center justify-center rounded bg-rose-600/20 px-2.5 py-1 text-rose-300 transition hover:bg-rose-600 hover:text-white disabled:opacity-40"
        >
          <PhoneOff className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
