import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Bell,
  Gamepad2,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  LogOut,
  Mic,
  Monitor,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sliders,
  UserCircle2,
  Volume2,
  X,
} from "lucide-react";
import {
  formatKeyCode,
  keyboardEventToShortcut,
} from "../hooks/usePushToTalk";
import {
  create48kAudioContext,
  createMicDspChain,
  type MicDspChain,
} from "../lib/audioPipeline";
import { formatVietnameseError } from "../lib/errorMessages";
import { isTauriRuntime, updateGlobalShortcuts } from "../lib/tauriBridge";
import { ACCENT_PRESETS, type AccentColorKey } from "../lib/theme";
import {
  deleteWallpaperBlob,
  loadWallpaperRecord,
  MAX_WALLPAPER_BYTES,
  MAX_WALLPAPER_VIDEO_BYTES,
  optimizeWallpaperBlob,
  prepareVideoWallpaper,
  saveWallpaperRecord,
  type WallpaperKind,
} from "../lib/wallpaperDb";
import { useAuthStore } from "../stores/authStore";
import { useGamingModeStore } from "../stores/gamingModeStore";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";
import { useSettingsStore } from "../stores/settingsStore";
import { useUpdaterStore } from "../stores/updaterStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { CameraQuality } from "../types/api";
import { GamingModeTab } from "./settings/GamingModeTab";
import { MyAccountTab } from "./settings/MyAccountTab";
import { NotificationsTab } from "./settings/NotificationsTab";
import { UserProfileTab } from "./settings/UserProfileTab";
import { WindowsAppTab } from "./settings/WindowsAppTab";
import { ZephordColorPicker } from "./ui/ZephordColorPicker";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";
import { ZephordSlider } from "./ui/ZephordSlider";
import { ZephordToggle } from "./ui/ZephordToggle";

const CAMERA_QUALITY_OPTIONS: ZephordSelectOption[] = [
  { value: "720p30", label: "720p • 30fps" },
  { value: "1080p30", label: "1080p • 30fps" },
];

function buildDeviceOptions(
  devices: MediaDeviceInfo[],
  fallbackPrefix: string,
): ZephordSelectOption[] {
  const seen = new Set<string>();
  const opts: ZephordSelectOption[] = [
    { value: "", label: "Mặc định hệ thống" },
  ];
  devices.forEach((d, idx) => {
    if (!d.deviceId || seen.has(d.deviceId)) return;
    seen.add(d.deviceId);
    opts.push({
      value: d.deviceId,
      label: d.label || `${fallbackPrefix} #${idx + 1}`,
    });
  });
  return opts;
}

export type UserSettingsTab =
  | "account"
  | "profile"
  | "theme"
  | "voice"
  | "notifications"
  | "gaming"
  | "windows";

interface SettingsModalProps {
  isOpen: boolean;
  initialTab?: UserSettingsTab;
  onClose: () => void;
}

type ShortcutTarget = "ptt" | "mute" | "deafen" | null;

export function SettingsModal({
  isOpen,
  initialTab = "account",
  onClose,
}: SettingsModalProps) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  const audioInputId = useSettingsStore((s) => s.audioInputId);
  const audioOutputId = useSettingsStore((s) => s.audioOutputId);
  const videoInputId = useSettingsStore((s) => s.videoInputId);
  const cameraQuality = useSettingsStore((s) => s.cameraQuality);
  const aiNoiseSuppression = useSettingsStore((s) => s.aiNoiseSuppression);
  const micGain = useSettingsStore((s) => s.micGain);
  const masterOutputVolume = useSettingsStore((s) => s.masterOutputVolume);
  const soundboardVolume = useSettingsStore((s) => s.soundboardVolume);
  const micLimiterEnabled = useSettingsStore((s) => s.micLimiterEnabled);
  const voiceAttenuationEnabled = useSettingsStore(
    (s) => s.voiceAttenuationEnabled,
  );
  const voiceSoundsEnabled = useSettingsStore((s) => s.voiceSoundsEnabled);
  const inputMode = useSettingsStore((s) => s.inputMode);
  const voiceThresholdDb = useSettingsStore((s) => s.voiceThresholdDb);
  const pttKey = useSettingsStore((s) => s.pttKey);
  const pttSoundEnabled = useSettingsStore((s) => s.pttSoundEnabled);
  const muteKey = useSettingsStore((s) => s.muteKey);
  const deafenKey = useSettingsStore((s) => s.deafenKey);
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const setGamingSettingsOpen = useGamingModeStore((s) => s.setSettingsOpen);
  const accentColor = useSettingsStore((s) => s.accentColor);
  const customAccentHex = useSettingsStore((s) => s.customAccentHex);
  const customBackgroundUrl = useSettingsStore((s) => s.customBackgroundUrl);
  const hasLocalWallpaper = useSettingsStore((s) => s.hasLocalWallpaper);
  const localWallpaperKind = useSettingsStore((s) => s.localWallpaperKind);
  const localWallpaperTrimEndSec = useSettingsStore(
    (s) => s.localWallpaperTrimEndSec,
  );
  const wallpaperVersion = useSettingsStore((s) => s.wallpaperVersion);
  const backgroundDimming = useSettingsStore((s) => s.backgroundDimming);
  const backgroundBlur = useSettingsStore((s) => s.backgroundBlur);
  const customCursorEnabled = useSettingsStore((s) => s.customCursorEnabled);

  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const setSoundboardVolume = useSettingsStore((s) => s.setSoundboardVolume);
  const bumpWallpaperVersion = useSettingsStore((s) => s.bumpWallpaperVersion);
  const setCustomCursorEnabled = useSettingsStore(
    (s) => s.setCustomCursorEnabled,
  );

  const setMicMode = useVoiceStore((s) => s.setMicMode);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const dmCallStatus = useDmCallStore((s) => s.status);
  const applyAudioDeviceChanges = useVoiceStore(
    (s) => s.applyAudioDeviceChanges,
  );
  const applyVideoDeviceChange = useVoiceStore(
    (s) => s.applyVideoDeviceChange,
  );
  const applyMicProcessingSettings = useVoiceStore(
    (s) => s.applyMicProcessingSettings,
  );
  const applyMicGainLive = useVoiceStore((s) => s.applyMicGainLive);
  const applyMasterOutputVolumeLive = useVoiceStore(
    (s) => s.applyMasterOutputVolumeLive,
  );

  const currentVersion = useUpdaterStore((s) => s.currentVersion);

  const [activeTab, setActiveTab] = useState<UserSettingsTab>(initialTab);
  const [profileDirty, setProfileDirty] = useState(false);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<
    { type: "close" } | { type: "tab"; tab: UserSettingsTab } | null
  >(null);
  const [themeBgError, setThemeBgError] = useState<string | null>(null);
  const [themeBgNotice, setThemeBgNotice] = useState<string | null>(null);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [localPreviewKind, setLocalPreviewKind] =
    useState<WallpaperKind>("image");
  const [localPreviewTrimEndSec, setLocalPreviewTrimEndSec] = useState<
    number | null
  >(null);

  const [capturingTarget, setCapturingTarget] = useState<ShortcutTarget>(null);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);

  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [refreshingDevices, setRefreshingDevices] = useState(false);

  const inputDeviceOptions = useMemo(
    () => buildDeviceOptions(inputDevices, "Micro"),
    [inputDevices],
  );
  const outputDeviceOptions = useMemo(
    () => buildDeviceOptions(outputDevices, "Thiết bị phát"),
    [outputDevices],
  );
  const videoDeviceOptions = useMemo(
    () => buildDeviceOptions(videoDevices, "Camera"),
    [videoDevices],
  );

  const [isMicTesting, setIsMicTesting] = useState(false);
  const [micTestRnnoiseActive, setMicTestRnnoiseActive] = useState<
    boolean | null
  >(null);
  const [micTestError, setMicTestError] = useState<string | null>(null);

  const wallpaperInputRef = useRef<HTMLInputElement | null>(null);
  const micMeterBarRef = useRef<HTMLDivElement | null>(null);
  const micMeterDbTextRef = useRef<HTMLElement | null>(null);
  const micTestCleanupRef = useRef<(() => void) | null>(null);
  const micTestChainRef = useRef<MicDspChain | null>(null);
  const micTestSeqRef = useRef(0);

  const stopMicTest = useCallback(() => {
    micTestSeqRef.current += 1;
    if (micTestCleanupRef.current) {
      micTestCleanupRef.current();
      micTestCleanupRef.current = null;
    }
    micTestChainRef.current = null;
    setIsMicTesting(false);
    setMicTestRnnoiseActive(null);
    if (micMeterBarRef.current) {
      micMeterBarRef.current.style.transform = "scaleX(0)";
      micMeterBarRef.current.style.backgroundColor = "#2e2246";
    }
    if (micMeterDbTextRef.current) {
      micMeterDbTextRef.current.textContent = "--";
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    setRefreshingDevices(true);
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setInputDevices(devices.filter((d) => d.kind === "audioinput"));
      setOutputDevices(devices.filter((d) => d.kind === "audiooutput"));
      setVideoDevices(devices.filter((d) => d.kind === "videoinput"));
    } catch (err) {
      console.warn("Failed to enumerate audio devices:", err);
    } finally {
      setRefreshingDevices(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) {
      setGamingSettingsOpen(false);
      return;
    }
    setGamingSettingsOpen(true);
    return () => {
      setGamingSettingsOpen(false);
    };
  }, [isOpen, setGamingSettingsOpen]);

  useEffect(() => {
    if (isOpen && user) {
      setHotkeyError(null);
      setMicTestError(null);
    } else if (!isOpen) {
      stopMicTest();
      setCapturingTarget(null);
    }
  }, [isOpen, user, stopMicTest]);

  useEffect(() => {
    if (!isOpen || activeTab !== "voice") {
      stopMicTest();
      return;
    }
    void refreshDevices();
    if (!navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => void refreshDevices();
    navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener(
        "devicechange",
        onDeviceChange,
      );
    };
  }, [isOpen, activeTab, refreshDevices, stopMicTest]);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    if (!isOpen || activeTab !== "theme" || !hasLocalWallpaper) {
      setLocalPreviewUrl(null);
      setLocalPreviewKind("image");
      setLocalPreviewTrimEndSec(null);
      return;
    }
    void loadWallpaperRecord()
      .then((record) => {
        if (!active || !record) return;
        setLocalPreviewKind(record.kind);
        setLocalPreviewTrimEndSec(record.trimEndSec ?? null);
        const previewBlob =
          record.kind === "video" ? record.posterBlob : record.blob;
        if (previewBlob) {
          objUrl = URL.createObjectURL(previewBlob);
          setLocalPreviewUrl(objUrl);
        } else {
          setLocalPreviewUrl(null);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [isOpen, activeTab, hasLocalWallpaper, wallpaperVersion]);

  useEffect(() => {
    return () => {
      stopMicTest();
    };
  }, [stopMicTest]);

  useEffect(() => {
    if (voiceConnectionState !== "disconnected" || dmCallStatus !== "idle") {
      stopMicTest();
    }
  }, [voiceConnectionState, dmCallStatus, stopMicTest]);

  useEffect(() => {
    micTestChainRef.current?.updateConfig({
      micGainPercent: micGain,
      limiterEnabled: micLimiterEnabled,
      voiceThresholdDb,
      noiseGateEnabled: inputMode === "voice_activity",
    });
  }, [micGain, micLimiterEnabled, voiceThresholdDb, inputMode]);

  const applyHotkeyUpdate = useCallback(
    async (next: { pttKey: string; muteKey: string; deafenKey: string }) => {
      setHotkeyError(null);
      if (!isTauriRuntime()) {
        updateSettings(next);
        return;
      }
      try {
        await updateGlobalShortcuts({
          pttKey:
            useSettingsStore.getState().inputMode === "push_to_talk"
              ? next.pttKey
              : null,
          muteKey: next.muteKey || null,
          deafenKey: next.deafenKey || null,
        });
        updateSettings(next);
      } catch (err) {
        setHotkeyError(
          formatVietnameseError(err, "Không thể đăng ký phím tắt này."),
        );
      }
    },
    [updateSettings],
  );

  useEffect(() => {
    if (!capturingTarget) return;
    const handleKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        setCapturingTarget(null);
        return;
      }
      const shortcut = keyboardEventToShortcut(e);
      if (!shortcut) return;

      const current = useSettingsStore.getState();
      const next = {
        pttKey: capturingTarget === "ptt" ? shortcut : current.pttKey,
        muteKey: capturingTarget === "mute" ? shortcut : current.muteKey,
        deafenKey: capturingTarget === "deafen" ? shortcut : current.deafenKey,
      };
      setCapturingTarget(null);
      void applyHotkeyUpdate(next);
    };
    window.addEventListener("keydown", handleKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleKey, { capture: true });
  }, [capturingTarget, applyHotkeyUpdate]);

  const requestClose = useCallback(() => {
    if (activeTab === "profile" && profileDirty) {
      setPendingDiscardAction({ type: "close" });
      return;
    }
    onClose();
  }, [activeTab, profileDirty, onClose]);

  const requestTabSwitch = useCallback(
    (tab: UserSettingsTab) => {
      if (tab === activeTab) return;
      if (activeTab === "profile" && profileDirty) {
        setPendingDiscardAction({ type: "tab", tab });
        return;
      }
      setActiveTab(tab);
    },
    [activeTab, profileDirty],
  );

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !capturingTarget && !pendingDiscardAction) {
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, capturingTarget, pendingDiscardAction, requestClose]);

  const startMicTest = useCallback(
    async (overrideAiNs?: boolean) => {
      const useAiNs = overrideAiNs ?? aiNoiseSuppression;
      const sessionSeq = ++micTestSeqRef.current;
      setMicTestError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicTestError(
          "Trình duyệt hiện tại không hỗ trợ truy cập Micro.",
        );
        return;
      }

      let stream: MediaStream | null = null;
      let ctx: AudioContext | null = null;

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(audioInputId ? { deviceId: { exact: audioInputId } } : {}),
            noiseSuppression: !useAiNs,
            echoCancellation: true,
            autoGainControl: false,
            channelCount: 1,
            sampleRate: 48_000,
          },
        });
        if (micTestSeqRef.current !== sessionSeq) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        void refreshDevices();

        const rawTrack = stream.getAudioTracks()[0];
        if (!rawTrack) {
          throw new Error("Không tìm thấy luồng âm thanh Micro.");
        }

        ctx = create48kAudioContext();

        const sinkCtx = ctx as AudioContext & {
          setSinkId?: (id: string) => Promise<void>;
        };
        if (audioOutputId && typeof sinkCtx.setSinkId === "function") {
          void sinkCtx.setSinkId(audioOutputId).catch(() => {});
        }

        const chain = await createMicDspChain(
          ctx,
          rawTrack,
          {
            aiNoiseSuppression: useAiNs,
            highPassFilter: true,
            noiseGateEnabled: inputMode === "voice_activity",
            voiceThresholdDb,
            micGainPercent: micGain,
            limiterEnabled: micLimiterEnabled,
            onLevelDb: (db, gateOpen) => {
              if (micTestSeqRef.current !== sessionSeq) return;
              const meterPercent = Math.max(
                0,
                Math.min(100, ((db + 90) / 90) * 100),
              );
              if (micMeterBarRef.current) {
                micMeterBarRef.current.style.transform = `scaleX(${meterPercent / 100})`;
                micMeterBarRef.current.style.backgroundColor = gateOpen
                  ? "#23a55a"
                  : "rgba(245, 158, 11, 0.75)";
              }
              if (micMeterDbTextRef.current) {
                micMeterDbTextRef.current.textContent = `${Math.round(db)} dB`;
              }
            },
          },
          ctx.destination,
        );

        if (micTestSeqRef.current !== sessionSeq) {
          await chain.destroy();
          for (const track of stream.getTracks()) track.stop();
          if (ctx.state !== "closed") {
            void ctx.close().catch(() => {});
          }
          return;
        }

        micTestChainRef.current = chain;
        setMicTestRnnoiseActive(chain.rnnoiseActive);

        const capturedStream = stream;
        const capturedCtx = ctx;
        micTestCleanupRef.current = () => {
          void chain.destroy();
          for (const track of capturedStream.getTracks()) {
            track.stop();
          }
          if (capturedCtx.state !== "closed") {
            void capturedCtx.close().catch(() => {});
          }
        };

        setIsMicTesting(true);
      } catch (err) {
        if (stream) {
          for (const track of stream.getTracks()) track.stop();
        }
        if (ctx && ctx.state !== "closed") {
          void ctx.close().catch(() => {});
        }
        setMicTestError(
          formatVietnameseError(err, "Không thể mở Micro để kiểm tra."),
        );
      }
    },
    [
      aiNoiseSuppression,
      audioInputId,
      audioOutputId,
      inputMode,
      micGain,
      micLimiterEnabled,
      refreshDevices,
      voiceThresholdDb,
    ],
  );

  const toggleMicTest = () => {
    if (isMicTesting) {
      stopMicTest();
      return;
    }
    void startMicTest();
  };

  const handleToggleAiNoiseSuppression = () => {
    const next = !aiNoiseSuppression;
    updateSettings({ aiNoiseSuppression: next });
    void applyMicProcessingSettings();
    if (isMicTesting) {
      stopMicTest();
      void startMicTest(next);
    }
  };

  if (!isOpen || !user) return null;

  const thresholdPercent = Math.max(
    0,
    Math.min(100, Math.round(((voiceThresholdDb + 90) / 90) * 100)),
  );

  const isVideoWallpaper =
    hasLocalWallpaper &&
    (localWallpaperKind === "video" || localPreviewKind === "video");
  const previewWallpaperSrc = hasLocalWallpaper
    ? localPreviewUrl
    : customBackgroundUrl.trim() || null;

  const navGroups: {
    title: string;
    items: {
      id: UserSettingsTab;
      label: string;
      icon: typeof UserCircle2;
    }[];
  }[] = [
    {
      title: "CÀI ĐẶT NGƯỜI DÙNG",
      items: [
        { id: "account", label: "Tài khoản của tôi", icon: ShieldCheck },
        { id: "profile", label: "Hồ sơ cá nhân", icon: UserCircle2 },
      ],
    },
    {
      title: "CÀI ĐẶT ỨNG DỤNG",
      items: [
        { id: "theme", label: "Giao diện", icon: Palette },
        { id: "voice", label: "Giọng nói & Âm thanh", icon: Mic },
        { id: "notifications", label: "Thông báo & Âm thanh", icon: Bell },
        { id: "gaming", label: "Chế độ Chơi game", icon: Gamepad2 },
        ...(isTauriRuntime()
          ? [{ id: "windows" as const, label: "Ứng dụng Windows", icon: Monitor }]
          : []),
      ],
    },
  ];

  const activeHeading =
    navGroups
      .flatMap((group) => group.items)
      .find((item) => item.id === activeTab)?.label ?? "Cài đặt";

  return (
    <div
      onClick={requestClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f0b16]/95 p-3 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[92vh] w-[94vw] max-w-6xl overflow-hidden rounded-2xl border border-[#1e1f22] bg-[#313338] shadow-2xl"
      >
        {/* Left Navigation Sidebar */}
        <aside className="flex w-64 shrink-0 flex-col justify-between border-r border-[#1e1f22] bg-[#2b2d31] p-4">
          <div className="space-y-4 overflow-y-auto pr-0.5">
            <div className="flex items-center gap-2.5 px-2 pb-1">
              <img
                src="/zephord-logo.webp"
                alt="Zephord"
                className="h-7 w-7 rounded-lg object-cover"
              />
              <span className="text-xs font-extrabold uppercase tracking-widest text-[#e879f9]">
                Cài đặt Zephord
              </span>
            </div>

            {navGroups.map((group) => (
              <div key={group.title} className="space-y-1">
                <div className="px-2.5 pb-1 text-[10px] font-extrabold tracking-wider text-[#9a8ec2] uppercase">
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => requestTabSwitch(item.id)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold transition ${
                        isActive
                          ? "btn-accent-gradient text-white"
                          : "text-[#c4b5fd] hover:bg-[#35373c] hover:text-white"
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="space-y-2 border-t border-[#1e1f22] pt-3">
            <div className="px-2 text-[11px] font-medium text-[#949ba4]">
              Zephord{" "}
              <span className="font-mono text-[#ede9fe]">v{currentVersion}</span>
            </div>

            <button
              type="button"
              onClick={() => setShowLogoutConfirm(true)}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-rose-400 transition hover:bg-rose-500/15 hover:text-rose-300"
            >
              <LogOut className="h-4 w-4" />
              <span>Đăng xuất</span>
            </button>

            <ZephordConfirmModal
              open={showLogoutConfirm}
              variant="danger"
              title="Đăng xuất khỏi Zephord?"
              description="Bạn sẽ cần đăng nhập lại để tiếp tục trò chuyện và tham gia phòng thoại."
              confirmLabel="Đăng xuất"
              onCancel={() => setShowLogoutConfirm(false)}
              onConfirm={() => {
                setShowLogoutConfirm(false);
                onClose();
                void logout();
              }}
            />
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 items-center justify-between border-b border-[#1e1f22] px-6 py-4 sm:px-8">
            <h2 className="text-lg font-bold text-white">{activeHeading}</h2>
            <button
              type="button"
              onClick={requestClose}
              className="flex items-center gap-1.5 rounded-lg border border-[#3f4147] bg-[#2b2d31] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#404249] hover:text-white"
            >
              <span>Đóng</span>
              <span className="rounded bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[10px] text-[#949ba4]">
                ESC
              </span>
              <X className="h-4 w-4" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-10">
            <div
              className={`mx-auto w-full ${
                activeTab === "profile" ? "max-w-[960px]" : "max-w-[820px]"
              }`}
            >
              {activeTab === "account" ? (
                <MyAccountTab
                  onSwitchToProfile={() => requestTabSwitch("profile")}
                  onCloseSettings={requestClose}
                />
              ) : activeTab === "profile" ? (
                <UserProfileTab onDirtyChange={setProfileDirty} />
              ) : activeTab === "notifications" ? (
                <NotificationsTab />
              ) : activeTab === "voice" ? (
                <div className="space-y-6">
                  {/* Audio & Camera Devices */}
                  <section className="space-y-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                        Thiết bị thu & phát
                      </h3>
                      <button
                        type="button"
                        onClick={() => void refreshDevices()}
                        disabled={refreshingDevices}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-[#c4b5fd] hover:bg-[#404249] hover:text-white"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${refreshingDevices ? "animate-spin" : ""}`}
                        />
                        Làm mới
                      </button>
                    </div>

                    <div className="grid gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Thiết bị thu (Micro)
                        </label>
                        <ZephordSelect
                          value={audioInputId}
                          options={inputDeviceOptions}
                          onChange={(val) => {
                            updateSettings({ audioInputId: val });
                            void applyAudioDeviceChanges();
                          }}
                          placeholder="Mặc định hệ thống"
                          ariaLabel="Thiết bị thu Micro"
                          className="w-full"
                        />
                      </div>

                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Thiết bị phát (Loa / Tai nghe)
                        </label>
                        <ZephordSelect
                          value={audioOutputId}
                          options={outputDeviceOptions}
                          onChange={(val) => {
                            updateSettings({ audioOutputId: val });
                            void applyAudioDeviceChanges();
                          }}
                          placeholder="Mặc định hệ thống"
                          ariaLabel="Thiết bị phát Loa hoặc Tai nghe"
                          className="w-full"
                        />
                      </div>

                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Thiết bị ghi hình (Camera)
                        </label>
                        <ZephordSelect
                          value={videoInputId}
                          options={videoDeviceOptions}
                          onChange={(val) => {
                            updateSettings({ videoInputId: val });
                            void applyVideoDeviceChange();
                          }}
                          placeholder="Mặc định hệ thống"
                          ariaLabel="Thiết bị ghi hình Camera"
                          className="w-full"
                        />
                      </div>

                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Độ phân giải Camera
                        </label>
                        <ZephordSelect
                          value={cameraQuality}
                          options={CAMERA_QUALITY_OPTIONS}
                          onChange={(val) =>
                            updateSettings({
                              cameraQuality: val as CameraQuality,
                            })
                          }
                          ariaLabel="Độ phân giải Camera"
                          className="w-full"
                        />
                      </div>
                    </div>
                  </section>

                  {/* Mic Gain, Master Output & Soundboard Volumes */}
                  <section className="space-y-4 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      <Sliders className="h-4 w-4 text-[var(--zp-accent)]" />
                      <span>Khuếch đại & Âm lượng</span>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-3">
                      <div className="space-y-1.5 rounded-lg bg-[#232428] p-3">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[#ede9fe]">
                            Khuếch đại Micro
                          </span>
                          <strong className="font-mono text-[#e879f9]">
                            {micGain}%
                          </strong>
                        </div>
                        <ZephordSlider
                          min={50}
                          max={200}
                          step={5}
                          value={micGain}
                          onChange={(val) => {
                            updateSettings({ micGain: val });
                            applyMicGainLive();
                          }}
                          ariaLabel="Khuếch đại Micro"
                        />
                        <p className="text-[11px] text-[#949ba4]">
                          50% – 200% độ nhạy đầu vào.
                        </p>
                      </div>

                      <div className="space-y-1.5 rounded-lg bg-[#232428] p-3">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[#ede9fe]">
                            Âm lượng đầu ra tổng
                          </span>
                          <strong className="font-mono text-[#e879f9]">
                            {masterOutputVolume}%
                          </strong>
                        </div>
                        <ZephordSlider
                          min={0}
                          max={200}
                          step={5}
                          value={masterOutputVolume}
                          onChange={(val) => {
                            updateSettings({
                              masterOutputVolume: val,
                            });
                            applyMasterOutputVolumeLive();
                          }}
                          ariaLabel="Âm lượng đầu ra tổng"
                        />
                        <p className="text-[11px] text-[#949ba4]">
                          Điều chỉnh tổng giọng nói & stream.
                        </p>
                      </div>

                      <div className="space-y-1.5 rounded-lg bg-[#232428] p-3">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[#ede9fe]">
                            Âm lượng Soundboard
                          </span>
                          <strong className="font-mono text-[#e879f9]">
                            {soundboardVolume}%
                          </strong>
                        </div>
                        <ZephordSlider
                          min={0}
                          max={100}
                          step={5}
                          value={soundboardVolume}
                          onChange={setSoundboardVolume}
                          ariaLabel="Âm lượng Soundboard"
                        />
                        <p className="text-[11px] text-[#949ba4]">
                          Mức âm lượng mặc định khi nghe hiệu ứng.
                        </p>
                      </div>
                    </div>
                  </section>

                  {/* Mic Test & Noise Gate */}
                  <section className="space-y-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                          <Volume2 className="h-4 w-4 text-[var(--zp-accent)]" />
                          <span>Kiểm tra Micro & Ngưỡng lọc tiếng ồn</span>
                          {isMicTesting && micTestRnnoiseActive !== null && (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                micTestRnnoiseActive
                                  ? "bg-[#23a55a]/20 text-[#23a55a]"
                                  : "bg-amber-500/20 text-amber-300"
                              }`}
                            >
                              {micTestRnnoiseActive
                                ? "AI RNNoise"
                                : "Bộ lọc chuẩn"}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#949ba4]">
                          Phát trực tiếp âm thanh Micro sau lọc (RNNoise + Noise Gate + Limiter) ra thiết bị loa đang chọn.
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={toggleMicTest}
                        className={`shrink-0 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                          isMicTesting
                            ? "bg-rose-600 text-white hover:bg-rose-700"
                            : "btn-accent-gradient text-white"
                        }`}
                      >
                        {isMicTesting ? "Dừng kiểm tra" : "Kiểm tra Micro"}
                      </button>
                    </div>

                    {micTestError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                        {micTestError}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="relative h-3 w-full overflow-hidden rounded-full bg-[#1e1f22]">
                        <div
                          ref={micMeterBarRef}
                          className="h-full w-full origin-left bg-[#404249]"
                          style={{ transform: "scaleX(0)" }}
                        />
                        <div
                          className="absolute top-0 bottom-0 w-1 -translate-x-1/2 rounded-full bg-[#e879f9] shadow-[0_0_6px_rgba(232,121,249,0.9)]"
                          style={{ left: `${thresholdPercent}%` }}
                          title={`Vạch ngưỡng cắt Noise Gate: ${voiceThresholdDb} dB`}
                        />
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-[#949ba4]">
                        <span>
                          Mức hiện tại:{" "}
                          <strong ref={micMeterDbTextRef} className="text-white">
                            --
                          </strong>
                        </span>
                        <span>
                          Vạch ngưỡng cắt Noise Gate:{" "}
                          <strong className="text-[#e879f9]">
                            {voiceThresholdDb} dB
                          </strong>
                        </span>
                      </div>

                      <ZephordSlider
                        min={-90}
                        max={0}
                        step={1}
                        value={voiceThresholdDb}
                        onChange={(val) => {
                          updateSettings({
                            voiceThresholdDb: val,
                          });
                          void applyMicProcessingSettings();
                        }}
                        ariaLabel="Ngưỡng nhận giọng Noise Gate"
                      />
                    </div>
                  </section>

                  {/* Gamer Audio Tools */}
                  <section className="space-y-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Trợ cụ âm thanh cho game thủ
                    </h3>

                    <div className="flex items-center justify-between gap-4 rounded-xl border border-[#b545f0]/25 bg-[#251c38] px-4 py-3.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs font-bold text-white">
                          <span>Lọc tạp âm thông minh (AI)</span>
                          <span className="rounded-full bg-[#b545f0]/20 px-2 py-0.5 text-[10px] font-semibold text-[#e879f9]">
                            RNNoise 48kHz
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#c4b5fd]">
                          Loại bỏ tiếng quạt, gõ phím và tạp âm xung quanh ngay cả khi bạn đang nói.
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={aiNoiseSuppression}
                        aria-label="Lọc tạp âm thông minh (AI)"
                        onClick={handleToggleAiNoiseSuppression}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition ${
                          aiNoiseSuppression
                            ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF]"
                            : "bg-[#383a40]"
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                            aiNoiseSuppression ? "translate-x-5" : "translate-x-0"
                          }`}
                        />
                      </button>
                    </div>

                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3 hover:bg-[#35373c]">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Chống vỡ tiếng khi nói to hoặc hét
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Tự động nén đỉnh âm lượng đột ngột để không làm chói tai đồng đội.
                        </div>
                      </div>
                      <ZephordToggle
                        variant="switch"
                        checked={micLimiterEnabled}
                        ariaLabel="Chống vỡ tiếng khi nói to hoặc hét"
                        onChange={(next) => {
                          updateSettings({
                            micLimiterEnabled: next,
                          });
                          void applyMicProcessingSettings();
                        }}
                      />
                    </label>

                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3 hover:bg-[#35373c]">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Giảm âm lượng phòng khi mình nói
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Tự động hạ nhẹ tiếng người khác trong phòng thoại khi bạn phát biểu.
                        </div>
                      </div>
                      <ZephordToggle
                        variant="switch"
                        checked={voiceAttenuationEnabled}
                        ariaLabel="Giảm âm lượng phòng khi mình nói"
                        onChange={(next) =>
                          updateSettings({
                            voiceAttenuationEnabled: next,
                          })
                        }
                      />
                    </label>

                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3 hover:bg-[#35373c]">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Âm báo phòng thoại
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Phát tiếng bíp nhẹ khi vào phòng, rời phòng hoặc bật tắt Micro.
                        </div>
                      </div>
                      <ZephordToggle
                        variant="switch"
                        checked={voiceSoundsEnabled}
                        ariaLabel="Âm báo phòng thoại"
                        onChange={(next) =>
                          updateSettings({
                            voiceSoundsEnabled: next,
                          })
                        }
                      />
                    </label>

                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3 hover:bg-[#35373c]">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Âm báo bật / tắt Push-to-Talk
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Phát tín hiệu nhẹ khi nhấn và nhả phím nói.
                        </div>
                      </div>
                      <ZephordToggle
                        variant="switch"
                        checked={pttSoundEnabled}
                        ariaLabel="Âm báo bật / tắt Push-to-Talk"
                        onChange={(next) =>
                          updateSettings({
                            pttSoundEnabled: next,
                          })
                        }
                      />
                    </label>
                  </section>

                  {/* Mic Mode + PTT Key */}
                  <section className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Chế độ thu âm Micro
                    </h3>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => void setMicMode("voice_activity")}
                        className={`rounded-lg px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                          inputMode === "voice_activity"
                            ? "btn-accent-gradient text-white"
                            : "bg-[#2b2d31] text-[#ede9fe] hover:bg-[#35373c]"
                        }`}
                      >
                        Tự động nhận giọng
                      </button>

                      <button
                        type="button"
                        onClick={() => void setMicMode("push_to_talk")}
                        className={`rounded-lg px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                          inputMode === "push_to_talk"
                            ? "btn-accent-gradient text-white"
                            : "bg-[#2b2d31] text-[#ede9fe] hover:bg-[#35373c]"
                        }`}
                      >
                        Nhấn để nói (Push-to-Talk)
                      </button>
                    </div>

                    {hotkeyError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                        {hotkeyError}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4">
                      <span className="flex items-center gap-2 text-xs font-medium text-[#ede9fe]">
                        <Keyboard className="h-4 w-4 text-[#949ba4]" />
                        Phím nhấn để nói (Push-to-Talk)
                      </span>
                      <button
                        type="button"
                        onClick={() => setCapturingTarget("ptt")}
                        className={`min-w-[150px] rounded-lg border px-3 py-1.5 text-center font-mono text-xs transition ${
                          capturingTarget === "ptt"
                            ? "border-[var(--zp-accent)] bg-[var(--zp-accent)]/20 text-white"
                            : "border-[#1e1f22] bg-[#1e1f22] text-[#ede9fe] hover:border-[var(--zp-accent)]"
                        }`}
                      >
                        {capturingTarget === "ptt"
                          ? "Nhấn phím (ESC hủy)..."
                          : formatKeyCode(pttKey)}
                      </button>
                    </div>
                  </section>
                </div>
              ) : activeTab === "gaming" ? (
                <div className="space-y-6">
                  <GamingModeTab />

                  {/* Global Shortcuts */}
                  <section className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Phím tắt toàn hệ thống
                    </h3>

                    {hotkeyError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                        {hotkeyError}
                      </div>
                    )}

                    <div className="space-y-2.5 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4">
                      {(
                        [
                          {
                            id: "mute" as const,
                            label: "Phím Tắt / Mở Micro",
                            value: muteKey,
                          },
                          {
                            id: "deafen" as const,
                            label: "Phím Tắt / Mở Loa",
                            value: deafenKey,
                          },
                        ] as const
                      ).map((hk) => {
                        const isRecording = capturingTarget === hk.id;
                        return (
                          <div
                            key={hk.id}
                            className="flex items-center justify-between gap-3"
                          >
                            <span className="flex items-center gap-2 text-xs font-medium text-[#ede9fe]">
                              <Keyboard className="h-4 w-4 text-[#949ba4]" />
                              {hk.label}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setCapturingTarget(hk.id)}
                                className={`min-w-[150px] rounded-lg border px-3 py-1.5 text-center font-mono text-xs transition ${
                                  isRecording
                                    ? "border-[var(--zp-accent)] bg-[var(--zp-accent)]/20 text-white"
                                    : "border-[#1e1f22] bg-[#1e1f22] text-[#ede9fe] hover:border-[var(--zp-accent)]"
                                }`}
                              >
                                {isRecording
                                  ? "Nhấn phím (ESC hủy)..."
                                  : hk.value
                                    ? formatKeyCode(hk.value)
                                    : "Chưa gán"}
                              </button>
                              {hk.value && (
                                <button
                                  type="button"
                                  title="Xóa phím tắt"
                                  onClick={() => {
                                    const current = useSettingsStore.getState();
                                    void applyHotkeyUpdate({
                                      pttKey: current.pttKey,
                                      muteKey:
                                        hk.id === "mute" ? "" : current.muteKey,
                                      deafenKey:
                                        hk.id === "deafen"
                                          ? ""
                                          : current.deafenKey,
                                    });
                                  }}
                                  className="rounded-md p-1.5 text-[#949ba4] hover:bg-[#383a40] hover:text-rose-400"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </div>
              ) : activeTab === "windows" && isTauriRuntime() ? (
                <WindowsAppTab />
              ) : (
                <div className="space-y-6">
                  {/* Accent Color Presets + Custom Picker */}
                  <section className="space-y-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                        Màu nhấn giao diện
                      </h3>
                      <p className="mt-0.5 text-[11px] text-[#949ba4]">
                        Áp dụng tức thì cho nút bấm, bong bóng tin nhắn của bạn, trạng thái chọn và thanh cuộn.
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                      {ACCENT_PRESETS.map((acc) => {
                        const active = accentColor === acc.id;
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            onClick={() =>
                              updateSettings({
                                accentColor: acc.id as AccentColorKey,
                              })
                            }
                            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition ${
                              active
                                ? "border-white bg-[#404249] text-white"
                                : "border-[#1e1f22] bg-[#232428] text-[#ede9fe] hover:bg-[#35373c]"
                            }`}
                          >
                            <span
                              className="h-4 w-4 shrink-0 rounded-full border border-white/25"
                              style={{ background: acc.gradient }}
                            />
                            <span className="truncate">{acc.name}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1e1f22] bg-[#232428] px-3.5 py-2.5">
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Chọn màu tùy ý
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Tự pha màu nhấn theo sở thích của bạn.
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5">
                        <ZephordColorPicker
                          value={customAccentHex}
                          showHex
                          onChange={(hex) =>
                            updateSettings({
                              accentColor: "custom",
                              customAccentHex: hex,
                            })
                          }
                          ariaLabel="Chọn màu nhấn tùy ý"
                        />
                      </div>
                    </div>
                  </section>

                  {/* Custom Cursor Toggle */}
                  <section className="space-y-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                          CON TRỎ CHUỘT ZEPHORD
                        </h3>
                        <p className="mt-1 text-[11px] leading-relaxed text-[#949ba4]">
                          Sử dụng con trỏ chuột riêng của Zephord. Tắt để quay về con trỏ mặc định trên máy của bạn.
                        </p>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={customCursorEnabled}
                        aria-label="Bật tắt Con trỏ chuột Zephord"
                        onClick={() =>
                          setCustomCursorEnabled(!customCursorEnabled)
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                          customCursorEnabled
                            ? "border-[#d946ef] bg-gradient-to-r from-[#8b3dff] to-[#d946ef]"
                            : "border-purple-500/25 bg-[#120d1d]"
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                            customCursorEnabled
                              ? "translate-x-5"
                              : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>

                    <div
                      className={`grid grid-cols-2 gap-2.5 pt-1 transition-opacity ${
                        customCursorEnabled ? "opacity-100" : "opacity-50"
                      }`}
                    >
                      <div className="flex items-center gap-3 rounded-xl border border-purple-500/20 bg-[#160f26] px-3 py-2.5">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-purple-500/20 bg-[#120d1d] p-1">
                          <img
                            src="/cursors/zp-mascot-default-preview.png"
                            alt="Con trỏ mặc định Zephord"
                            className="h-9 w-9 object-contain"
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white">
                            Mặc định
                          </div>
                          <div className="text-[10px] text-[#9a8ec2]">
                            Di chuyển thông thường
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 rounded-xl border border-purple-500/20 bg-[#160f26] px-3 py-2.5">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-purple-500/20 bg-[#120d1d] p-1">
                          <img
                            src="/cursors/zp-mascot-pointer-preview.png"
                            alt="Con trỏ tương tác Zephord"
                            className="h-9 w-9 object-contain"
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white">
                            Tương tác
                          </div>
                          <div className="text-[10px] text-[#9a8ec2]">
                            Rê vào nút bấm, liên kết
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Custom Wallpaper */}
                  <section className="space-y-4 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                          <ImageIcon className="h-4 w-4 text-[var(--zp-accent)]" />
                          Ảnh nền tùy chỉnh
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#949ba4]">
                          Hỗ trợ ảnh tĩnh, GIF động hoặc video MP4/WebM (tối đa 20 MB, Full HD; video dài hơn 12 giây sẽ tự cắt còn 12 giây đầu).
                        </p>
                      </div>

                      {(hasLocalWallpaper || customBackgroundUrl.trim()) && (
                        <button
                          type="button"
                          onClick={() => {
                            setThemeBgError(null);
                            setThemeBgNotice(null);
                            void deleteWallpaperBlob().catch(() => {});
                            updateSettings({
                              hasLocalWallpaper: false,
                              localWallpaperKind: "image",
                              localWallpaperTrimEndSec: null,
                              customBackgroundUrl: "",
                            });
                            bumpWallpaperVersion();
                          }}
                          className="rounded-lg bg-[#383a40] px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                        >
                          Xóa ảnh nền
                        </button>
                      )}
                    </div>

                    {gamingMode &&
                      (hasLocalWallpaper || customBackgroundUrl.trim()) && (
                        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                          Chế độ Chơi game đang bật nên ảnh nền và độ mờ được tạm ẩn để tối ưu GPU.
                        </div>
                      )}

                    {(previewWallpaperSrc || isVideoWallpaper) && (
                      <div className="relative h-32 w-full overflow-hidden rounded-xl border border-[#1e1f22] bg-[#1e1f22]">
                        {previewWallpaperSrc ? (
                          <img
                            src={previewWallpaperSrc}
                            alt="Xem trước ảnh nền"
                            className="h-full w-full object-cover"
                            style={
                              isVideoWallpaper
                                ? undefined
                                : {
                                    filter:
                                      backgroundBlur > 0
                                        ? `blur(${backgroundBlur}px)`
                                        : undefined,
                                    transform:
                                      backgroundBlur > 0
                                        ? "scale(1.04)"
                                        : undefined,
                                  }
                            }
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[#18191c] text-xs text-[#949ba4]">
                            Hình nền video đang hoạt động
                          </div>
                        )}
                        <div
                          className="absolute inset-0 bg-[#1c152b]"
                          style={{ opacity: backgroundDimming / 100 }}
                        />
                        {isVideoWallpaper && (
                          <div className="absolute top-2 left-2.5 rounded bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white">
                            {(localPreviewTrimEndSec ?? localWallpaperTrimEndSec)
                              ? `Video · ${localPreviewTrimEndSec ?? localWallpaperTrimEndSec}s`
                              : "Video"}
                          </div>
                        )}
                        <div className="absolute right-3 bottom-2 rounded bg-black/60 px-2 py-0.5 text-[10px] text-[#ede9fe]">
                          {isVideoWallpaper
                            ? `Xem trước lớp phủ ${backgroundDimming}%`
                            : `Xem trước lớp phủ ${backgroundDimming}% • Làm mờ ${backgroundBlur}px`}
                        </div>
                      </div>
                    )}

                    {themeBgNotice && (
                      <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                        {themeBgNotice}
                      </div>
                    )}

                    {themeBgError && (
                      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                        {themeBgError}
                      </div>
                    )}

                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={
                          customBackgroundUrl.startsWith("data:")
                            ? ""
                            : customBackgroundUrl
                        }
                        onChange={(e) => {
                          setThemeBgError(null);
                          setThemeBgNotice(null);
                          const val = e.target.value;
                          if (val.trim()) {
                            void deleteWallpaperBlob().catch(() => {});
                            updateSettings({
                              customBackgroundUrl: val,
                              hasLocalWallpaper: false,
                              localWallpaperKind: "image",
                              localWallpaperTrimEndSec: null,
                            });
                          } else {
                            updateSettings({ customBackgroundUrl: val });
                          }
                        }}
                        placeholder="https://example.com/anh-nen.jpg"
                        className="min-w-0 flex-1 rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-xs text-white placeholder-[#6d6f78] outline-none focus:border-[var(--zp-accent)]"
                      />

                      <input
                        ref={wallpaperInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif,image/*,video/mp4,video/webm"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          setThemeBgError(null);
                          setThemeBgNotice(null);
                          const isVideo =
                            file.type === "video/mp4" ||
                            file.type === "video/webm";
                          if (!isVideo && !file.type.startsWith("image/")) {
                            setThemeBgError(
                              "Vui lòng chọn tệp ảnh (PNG, JPG, WebP, GIF) hoặc video (MP4, WebM).",
                            );
                            return;
                          }
                          if (isVideo && file.size > MAX_WALLPAPER_VIDEO_BYTES) {
                            setThemeBgError("Video hình nền tối đa 20 MB.");
                            return;
                          }
                          if (!isVideo && file.size > MAX_WALLPAPER_BYTES) {
                            setThemeBgError(
                              "Ảnh nền cục bộ không được vượt quá 20MB.",
                            );
                            return;
                          }
                          setWallpaperBusy(true);
                          try {
                            if (isVideo) {
                              const { record, trimNotice } =
                                await prepareVideoWallpaper(file);
                              await saveWallpaperRecord(record);
                              setThemeBgNotice(trimNotice);
                              updateSettings({
                                hasLocalWallpaper: true,
                                localWallpaperKind: "video",
                                localWallpaperTrimEndSec:
                                  record.trimEndSec ?? null,
                                customBackgroundUrl: "",
                              });
                            } else {
                              const optimized =
                                await optimizeWallpaperBlob(file);
                              const kind: WallpaperKind =
                                file.type === "image/gif" ? "gif" : "image";
                              await saveWallpaperRecord({
                                kind,
                                blob: optimized,
                              });
                              setThemeBgNotice(null);
                              updateSettings({
                                hasLocalWallpaper: true,
                                localWallpaperKind: kind,
                                localWallpaperTrimEndSec: null,
                                customBackgroundUrl: "",
                              });
                            }
                            bumpWallpaperVersion();
                          } catch (err) {
                            setThemeBgError(
                              formatVietnameseError(
                                err,
                                "Không thể lưu ảnh nền vào bộ nhớ cục bộ.",
                              ),
                            );
                          } finally {
                            setWallpaperBusy(false);
                          }
                        }}
                        className="hidden"
                      />

                      <button
                        type="button"
                        disabled={wallpaperBusy}
                        onClick={() => wallpaperInputRef.current?.click()}
                        className="btn-accent-gradient inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
                      >
                        {wallpaperBusy && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        Chọn ảnh / video
                      </button>
                    </div>

                    <div className="grid gap-4 pt-1 sm:grid-cols-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[#c4b5fd]">
                          <span>Độ tối lớp phủ</span>
                          <strong className="text-white">
                            {backgroundDimming}%
                          </strong>
                        </div>
                        <ZephordSlider
                          min={20}
                          max={95}
                          step={1}
                          value={backgroundDimming}
                          onChange={(val) =>
                            updateSettings({
                              backgroundDimming: val,
                            })
                          }
                          ariaLabel="Độ tối lớp phủ"
                        />
                      </div>

                      <div
                        className={`space-y-1 ${isVideoWallpaper ? "opacity-60" : ""}`}
                      >
                        <div className="flex items-center justify-between text-[11px] text-[#c4b5fd]">
                          <span>Độ mờ ảnh nền</span>
                          <strong className="text-white">
                            {isVideoWallpaper ? "Tắt" : `${backgroundBlur}px`}
                          </strong>
                        </div>
                        <ZephordSlider
                          min={0}
                          max={20}
                          step={1}
                          value={backgroundBlur}
                          disabled={isVideoWallpaper}
                          onChange={(val) =>
                            updateSettings({
                              backgroundBlur: val,
                            })
                          }
                          ariaLabel="Độ mờ ảnh nền"
                        />
                        {isVideoWallpaper && (
                          <p className="text-[10px] text-[#949ba4]">
                            Tự tắt với hình nền video để tối ưu GPU
                          </p>
                        )}
                      </div>
                    </div>
                  </section>
                </div>
              )}
            </div>
          </div>
        </div>
        <ZephordConfirmModal
          open={pendingDiscardAction !== null}
          variant="danger"
          title="Thay đổi chưa lưu"
          description="Bạn có thay đổi chưa lưu, bỏ qua và thoát?"
          confirmLabel="Bỏ qua và tiếp tục"
          cancelLabel="Ở lại chỉnh sửa"
          onCancel={() => setPendingDiscardAction(null)}
          onConfirm={() => {
            const action = pendingDiscardAction;
            setPendingDiscardAction(null);
            setProfileDirty(false);
            if (!action) return;
            if (action.type === "close") {
              onClose();
            } else if (action.type === "tab") {
              setActiveTab(action.tab);
            }
          }}
        />
      </div>
    </div>
  );
}
