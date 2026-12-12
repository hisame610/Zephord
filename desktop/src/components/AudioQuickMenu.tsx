import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Headphones, Mic, Settings, Volume2 } from "lucide-react";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";

export type AudioQuickMenuMode = "input" | "output";

interface AudioQuickMenuProps {
  mode: AudioQuickMenuMode;
  anchorRect: DOMRect;
  onClose: () => void;
  onOpenVoiceSettings: () => void;
}

function formatDeviceLabel(rawLabel: string, fallback: string): string {
  const cleaned = rawLabel
    .replace(/\s*\([0-9a-fA-F]{4}:[0-9a-fA-F]{4}\)\s*$/g, "")
    .trim();
  return cleaned || fallback;
}

export function AudioQuickMenu({
  mode,
  anchorRect,
  onClose,
  onOpenVoiceSettings,
}: AudioQuickMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  const audioInputId = useSettingsStore((s) => s.audioInputId);
  const audioOutputId = useSettingsStore((s) => s.audioOutputId);
  const micGain = useSettingsStore((s) => s.micGain);
  const masterOutputVolume = useSettingsStore((s) => s.masterOutputVolume);
  const inputMode = useSettingsStore((s) => s.inputMode);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const setMicMode = useVoiceStore((s) => s.setMicMode);
  const applyAudioDeviceChanges = useVoiceStore(
    (s) => s.applyAudioDeviceChanges,
  );
  const applyMicGainLive = useVoiceStore((s) => s.applyMicGainLive);
  const applyMasterOutputVolumeLive = useVoiceStore(
    (s) => s.applyMasterOutputVolumeLive,
  );

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);

  const refreshDevices = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    ) {
      setDevices([]);
      setLoadingDevices(false);
      return;
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const targetKind = mode === "input" ? "audioinput" : "audiooutput";
      const filtered = list.filter(
        (d) =>
          d.kind === targetKind &&
          Boolean(d.deviceId) &&
          d.deviceId !== "default",
      );
      setDevices(filtered);
    } catch {
      setDevices([]);
    } finally {
      setLoadingDevices(false);
    }
  }, [mode]);

  useEffect(() => {
    setLoadingDevices(true);
    void refreshDevices();

    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void refreshDevices();
    };
    mediaDevices.addEventListener("devicechange", onDeviceChange);
    return () => {
      mediaDevices.removeEventListener("devicechange", onDeviceChange);
    };
  }, [refreshDevices]);

  useEffect(() => {
    const isInsideMenuOrAudioButton = (target: EventTarget | null) => {
      if (!(target instanceof Node)) return false;
      if (menuRef.current?.contains(target)) return true;
      if (
        target instanceof HTMLElement &&
        target.closest('[data-zephord-context="audio-control"]')
      ) {
        return true;
      }
      if (
        target.parentElement?.closest('[data-zephord-context="audio-control"]')
      ) {
        return true;
      }
      return false;
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (isInsideMenuOrAudioButton(e.target)) return;
      onClose();
    };

    const handleContextMenu = (e: MouseEvent) => {
      if (isInsideMenuOrAudioButton(e.target)) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };

    const handleResize = () => {
      onClose();
    };

    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("contextmenu", handleContextMenu, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("contextmenu", handleContextMenu, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const menuWidth = 272;
  const left = Math.max(
    8,
    Math.min(anchorRect.right + 10, window.innerWidth - menuWidth - 12),
  );
  const bottom = Math.max(
    10,
    Math.min(window.innerHeight - anchorRect.bottom, window.innerHeight - 120),
  );

  const selectedDeviceId = mode === "input" ? audioInputId : audioOutputId;

  const handleSelectDevice = (deviceId: string) => {
    if (mode === "input") {
      updateSettings({ audioInputId: deviceId });
    } else {
      updateSettings({ audioOutputId: deviceId });
    }
    void applyAudioDeviceChanges();
  };

  return createPortal(
    <div
      ref={menuRef}
      data-zephord-context="audio-menu"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{
        left: `${left}px`,
        bottom: `${bottom}px`,
        width: `${menuWidth}px`,
      }}
      className="fixed z-50 flex max-h-[calc(100vh-20px)] flex-col overflow-hidden rounded-xl border border-purple-500/25 bg-[#160f26] text-xs text-[#ede9fe] shadow-2xl select-none"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {/* Device List */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 px-1.5 text-[10px] font-bold tracking-wider text-[#9A8EC2] uppercase">
            {mode === "input" ? (
              <Mic className="h-3 w-3 text-[#e879f9]" />
            ) : (
              <Headphones className="h-3 w-3 text-[#e879f9]" />
            )}
            <span>
              {mode === "input" ? "Thiết bị đầu vào" : "Thiết bị đầu ra"}
            </span>
          </div>

          <div className="max-h-48 space-y-0.5 overflow-y-auto pr-0.5">
            <button
              type="button"
              title="Mặc định hệ thống"
              onClick={() => handleSelectDevice("")}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                selectedDeviceId === ""
                  ? "bg-[#2e2246] font-semibold text-white"
                  : "text-[#d8ccf0] hover:bg-[#251c38] hover:text-white"
              }`}
            >
              <span className="min-w-0 flex-1 truncate">
                Mặc định hệ thống
              </span>
              {selectedDeviceId === "" && (
                <Check className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
              )}
            </button>

            {devices.map((device, idx) => {
              const rawLabel =
                device.label ||
                (mode === "input"
                  ? `Micro #${idx + 1}`
                  : `Thiết bị phát #${idx + 1}`);
              const displayLabel = formatDeviceLabel(rawLabel, rawLabel);
              const isSelected = selectedDeviceId === device.deviceId;
              return (
                <button
                  key={device.deviceId}
                  type="button"
                  title={rawLabel}
                  onClick={() => handleSelectDevice(device.deviceId)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                    isSelected
                      ? "bg-[#2e2246] font-semibold text-white"
                      : "text-[#d8ccf0] hover:bg-[#251c38] hover:text-white"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {displayLabel}
                  </span>
                  {isSelected && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
                  )}
                </button>
              );
            })}

            {loadingDevices && devices.length === 0 && (
              <div className="px-2 py-1.5 text-[11px] text-[#9A8EC2]">
                Đang quét thiết bị...
              </div>
            )}
          </div>
        </div>

        <div className="my-2.5 h-[1px] bg-purple-500/15" />

        {/* Volume Slider */}
        <div className="px-1.5">
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5 font-semibold text-[#c4b5fd]">
              <Volume2 className="h-3.5 w-3.5 text-[#e879f9]" />
              {mode === "input" ? "Âm lượng đầu vào" : "Âm lượng đầu ra"}
            </span>
            <span className="font-mono text-[11px] font-bold text-[#e879f9]">
              {mode === "input" ? micGain : masterOutputVolume}%
            </span>
          </div>

          {mode === "input" ? (
            <input
              type="range"
              min={50}
              max={200}
              step={5}
              value={micGain}
              onChange={(e) => {
                updateSettings({ micGain: Number(e.target.value) });
                applyMicGainLive();
              }}
              className="h-1.5 w-full cursor-pointer accent-[#d946ef]"
            />
          ) : (
            <input
              type="range"
              min={0}
              max={200}
              step={5}
              value={masterOutputVolume}
              onChange={(e) => {
                updateSettings({
                  masterOutputVolume: Number(e.target.value),
                });
                applyMasterOutputVolumeLive();
              }}
              className="h-1.5 w-full cursor-pointer accent-[#d946ef]"
            />
          )}
        </div>

        {/* Input Mode Radio (Mic menu only) */}
        {mode === "input" && (
          <>
            <div className="my-2.5 h-[1px] bg-purple-500/15" />

            <div>
              <div className="mb-1 px-1.5 text-[10px] font-bold tracking-wider text-[#9A8EC2] uppercase">
                Chế độ Micro
              </div>

              <div className="space-y-0.5">
                <button
                  type="button"
                  role="radio"
                  aria-checked={inputMode === "voice_activity"}
                  onClick={() => void setMicMode("voice_activity")}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                    inputMode === "voice_activity"
                      ? "bg-[#2e2246] font-semibold text-white"
                      : "text-[#d8ccf0] hover:bg-[#251c38] hover:text-white"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border ${
                        inputMode === "voice_activity"
                          ? "border-[#e879f9]"
                          : "border-[#7c6ea3]"
                      }`}
                    >
                      {inputMode === "voice_activity" && (
                        <span className="h-2 w-2 rounded-full bg-[#e879f9]" />
                      )}
                    </span>
                    <span>Hoạt động giọng nói</span>
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={inputMode === "push_to_talk"}
                  onClick={() => void setMicMode("push_to_talk")}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                    inputMode === "push_to_talk"
                      ? "bg-[#2e2246] font-semibold text-white"
                      : "text-[#d8ccf0] hover:bg-[#251c38] hover:text-white"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border ${
                        inputMode === "push_to_talk"
                          ? "border-[#e879f9]"
                          : "border-[#7c6ea3]"
                      }`}
                    >
                      {inputMode === "push_to_talk" && (
                        <span className="h-2 w-2 rounded-full bg-[#e879f9]" />
                      )}
                    </span>
                    <span>Nhấn để nói</span>
                  </span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Footer: Direct link to Voice & Audio Settings */}
      <div className="border-t border-purple-500/15 bg-[#120b20] p-1.5">
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenVoiceSettings();
          }}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-[#e9e3f5] transition hover:bg-[#b545f0] hover:text-white"
        >
          <span>Cài đặt Giọng nói &amp; Âm thanh</span>
          <Settings className="h-3.5 w-3.5 shrink-0" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
