import {
  ChangeEvent,
  FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Camera,
  Check,
  Download,
  Gamepad2,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  LogOut,
  Mic,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Trash2,
  User as UserIcon,
  Volume2,
  X,
} from "lucide-react";
import {
  formatKeyCode,
  keyboardEventToShortcut,
} from "../hooks/usePushToTalk";
import { api } from "../lib/api";
import { computeRmsDb } from "../lib/audioPipeline";
import { formatVietnameseError } from "../lib/errorMessages";
import { isTauriRuntime, updateGlobalShortcuts } from "../lib/tauriBridge";
import { ACCENT_PRESETS, type AccentColorKey } from "../lib/theme";
import {
  deleteWallpaperBlob,
  loadWallpaperBlob,
  MAX_WALLPAPER_BYTES,
  optimizeWallpaperBlob,
  saveWallpaperBlob,
} from "../lib/wallpaperDb";
import { useAuthStore } from "../stores/authStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useUpdaterStore } from "../stores/updaterStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { CameraQuality, UserStatus } from "../types/api";
import { Avatar } from "./Avatar";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const STATUS_OPTIONS: {
  value: UserStatus;
  label: string;
  dotClass: string;
}[] = [
  { value: "online", label: "Trực tuyến", dotClass: "bg-[#23a55a]" },
  { value: "idle", label: "Tạm vắng", dotClass: "bg-[#f0b232]" },
  {
    value: "dnd",
    label: "Không làm phiền",
    dotClass: "bg-rose-500",
  },
  { value: "offline", label: "Ẩn trạng thái", dotClass: "bg-[#80848e]" },
];

type SettingsTab = "profile" | "voice" | "gaming" | "theme";
type ShortcutTarget = "ptt" | "mute" | "deafen" | null;

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const logout = useAuthStore((s) => s.logout);

  const audioInputId = useSettingsStore((s) => s.audioInputId);
  const audioOutputId = useSettingsStore((s) => s.audioOutputId);
  const videoInputId = useSettingsStore((s) => s.videoInputId);
  const cameraQuality = useSettingsStore((s) => s.cameraQuality);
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
  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const minimizeToTray = useSettingsStore((s) => s.minimizeToTray);
  const accentColor = useSettingsStore((s) => s.accentColor);
  const customAccentHex = useSettingsStore((s) => s.customAccentHex);
  const customBackgroundUrl = useSettingsStore((s) => s.customBackgroundUrl);
  const hasLocalWallpaper = useSettingsStore((s) => s.hasLocalWallpaper);
  const wallpaperVersion = useSettingsStore((s) => s.wallpaperVersion);
  const backgroundDimming = useSettingsStore((s) => s.backgroundDimming);
  const backgroundBlur = useSettingsStore((s) => s.backgroundBlur);

  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const setSoundboardVolume = useSettingsStore((s) => s.setSoundboardVolume);
  const bumpWallpaperVersion = useSettingsStore((s) => s.bumpWallpaperVersion);
  const setGamingMode = useSettingsStore((s) => s.setGamingMode);
  const setMinimizeToTraySetting = useSettingsStore(
    (s) => s.setMinimizeToTraySetting,
  );

  const setMicMode = useVoiceStore((s) => s.setMicMode);
  const applyAudioDeviceChanges = useVoiceStore(
    (s) => s.applyAudioDeviceChanges,
  );
  const applyVideoDeviceChange = useVoiceStore(
    (s) => s.applyVideoDeviceChange,
  );
  const applyMicProcessingSettings = useVoiceStore(
    (s) => s.applyMicProcessingSettings,
  );

  const currentVersion = useUpdaterStore((s) => s.currentVersion);
  const updaterStatus = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const downloadProgress = useUpdaterStore((s) => s.downloadProgress);
  const updaterError = useUpdaterStore((s) => s.errorMessage);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);

  const [activeTab, setActiveTab] = useState<SettingsTab>("profile");
  const [themeBgError, setThemeBgError] = useState<string | null>(null);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<UserStatus>("online");
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);

  const [capturingTarget, setCapturingTarget] = useState<ShortcutTarget>(null);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);

  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [refreshingDevices, setRefreshingDevices] = useState(false);

  const [isMicTesting, setIsMicTesting] = useState(false);
  const [micTestError, setMicTestError] = useState<string | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const wallpaperInputRef = useRef<HTMLInputElement | null>(null);
  const micMeterBarRef = useRef<HTMLDivElement | null>(null);
  const micMeterDbTextRef = useRef<HTMLElement | null>(null);
  const micTestCleanupRef = useRef<(() => void) | null>(null);
  const micTestGainRef = useRef<GainNode | null>(null);
  const micTestLimiterRef = useRef<DynamicsCompressorNode | null>(null);
  const micTestThresholdRef = useRef(voiceThresholdDb);
  const micTestInputModeRef = useRef(inputMode);
  const micTestAudioCtxRef = useRef<AudioContext | null>(null);

  micTestThresholdRef.current = voiceThresholdDb;
  micTestInputModeRef.current = inputMode;

  const stopMicTest = useCallback(() => {
    if (micTestCleanupRef.current) {
      micTestCleanupRef.current();
      micTestCleanupRef.current = null;
    }
    micTestGainRef.current = null;
    micTestLimiterRef.current = null;
    micTestAudioCtxRef.current = null;
    setIsMicTesting(false);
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
    if (isOpen && user) {
      setDisplayName(user.display_name ?? "");
      setAvatarUrl(user.avatar_url ?? null);
      setStatus(user.status ?? "online");
      setProfileError(null);
      setProfileSaved(false);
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
      return;
    }
    void loadWallpaperBlob()
      .then((blob) => {
        if (!active || !blob) return;
        objUrl = URL.createObjectURL(blob);
        setLocalPreviewUrl(objUrl);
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
    const ctx = micTestAudioCtxRef.current;
    if (ctx && micTestGainRef.current) {
      micTestGainRef.current.gain.setTargetAtTime(
        micGain / 100,
        ctx.currentTime,
        0.015,
      );
    }
    if (ctx && micTestLimiterRef.current) {
      if (micLimiterEnabled) {
        micTestLimiterRef.current.threshold.setValueAtTime(-6, ctx.currentTime);
        micTestLimiterRef.current.ratio.setValueAtTime(12, ctx.currentTime);
      } else {
        micTestLimiterRef.current.threshold.setValueAtTime(0, ctx.currentTime);
        micTestLimiterRef.current.ratio.setValueAtTime(1, ctx.currentTime);
      }
    }
  }, [micGain, micLimiterEnabled]);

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

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !capturingTarget) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, capturingTarget, onClose]);

  const toggleMicTest = async () => {
    if (isMicTesting) {
      stopMicTest();
      return;
    }

    setMicTestError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicTestError(
        "Trình duyệt hiện tại không hỗ trợ truy cập Micro.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(audioInputId ? { deviceId: { exact: audioInputId } } : {}),
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true,
        },
      });
      void refreshDevices();

      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new Ctor();
      micTestAudioCtxRef.current = ctx;

      const sinkCtx = ctx as AudioContext & {
        setSinkId?: (id: string) => Promise<void>;
      };
      if (audioOutputId && typeof sinkCtx.setSinkId === "function") {
        void sinkCtx.setSinkId(audioOutputId).catch(() => {});
      }

      const source = ctx.createMediaStreamSource(stream);
      const highPass = ctx.createBiquadFilter();
      highPass.type = "highpass";
      highPass.frequency.value = 85;
      highPass.Q.value = 0.707;

      const micGainNode = ctx.createGain();
      micGainNode.gain.value = micGain / 100;
      micTestGainRef.current = micGainNode;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;

      const gateGain = ctx.createGain();
      gateGain.gain.value = 1;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = micLimiterEnabled ? -6 : 0;
      limiter.knee.value = 6;
      limiter.ratio.value = micLimiterEnabled ? 12 : 1;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;
      micTestLimiterRef.current = limiter;

      source.connect(highPass);
      highPass.connect(micGainNode);
      micGainNode.connect(analyser);
      analyser.connect(gateGain);
      gateGain.connect(limiter);
      limiter.connect(ctx.destination);

      const sampleBuffer = new Float32Array(
        new ArrayBuffer(analyser.fftSize * 4),
      );
      let lastOpenAt = performance.now();

      const meterTimer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(sampleBuffer);
        const db = computeRmsDb(sampleBuffer);
        const meterPercent = Math.max(0, Math.min(100, ((db + 90) / 90) * 100));
        const gateOpen =
          micTestInputModeRef.current === "push_to_talk" ||
          db >= micTestThresholdRef.current;

        if (micMeterBarRef.current) {
          micMeterBarRef.current.style.transform = `scaleX(${meterPercent / 100})`;
          micMeterBarRef.current.style.backgroundColor = gateOpen
            ? "#23a55a"
            : "rgba(245, 158, 11, 0.75)";
        }
        if (micMeterDbTextRef.current) {
          micMeterDbTextRef.current.textContent = `${Math.round(db)} dB`;
        }

        if (micTestInputModeRef.current === "push_to_talk") {
          gateGain.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
          return;
        }

        const now = performance.now();
        if (db >= micTestThresholdRef.current) {
          lastOpenAt = now;
          gateGain.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
        } else if (now - lastOpenAt > 200) {
          gateGain.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
        }
      }, 60);

      micTestCleanupRef.current = () => {
        window.clearInterval(meterTimer);
        try {
          source.disconnect();
          highPass.disconnect();
          micGainNode.disconnect();
          analyser.disconnect();
          gateGain.disconnect();
          limiter.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        for (const track of stream.getTracks()) {
          track.stop();
        }
        if (ctx.state !== "closed") {
          void ctx.close().catch(() => {});
        }
      };

      setIsMicTesting(true);
    } catch (err) {
      setMicTestError(
        formatVietnameseError(err, "Không thể mở Micro để kiểm tra."),
      );
    }
  };

  if (!isOpen || !user) return null;

  const handleAvatarSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !token) return;

    if (!file.type.startsWith("image/")) {
      setProfileError("Vui lòng chọn tệp hình ảnh (PNG, JPG, WebP, GIF).");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setProfileError("Ảnh đại diện không được vượt quá 15MB.");
      return;
    }

    setUploadingAvatar(true);
    setProfileError(null);
    setProfileSaved(false);
    try {
      const uploaded = await api.uploadFile(token, file);
      setAvatarUrl(uploaded.url);
    } catch (err) {
      setProfileError(
        formatVietnameseError(err, "Tải ảnh đại diện thất bại."),
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (displayName.trim().length > 64) {
      setProfileError("Tên hiển thị không được vượt quá 64 ký tự.");
      return;
    }
    setSavingProfile(true);
    setProfileError(null);
    setProfileSaved(false);
    try {
      await updateProfile({
        display_name: displayName.trim() || null,
        avatar_url: avatarUrl,
        status,
      });
      setProfileSaved(true);
      window.setTimeout(() => setProfileSaved(false), 2500);
    } catch (err) {
      setProfileError(formatVietnameseError(err, "Lưu hồ sơ thất bại."));
    } finally {
      setSavingProfile(false);
    }
  };

  const thresholdPercent = Math.max(
    0,
    Math.min(100, Math.round(((voiceThresholdDb + 90) / 90) * 100)),
  );

  const previewWallpaperSrc = hasLocalWallpaper
    ? localPreviewUrl
    : customBackgroundUrl.trim() || null;

  const navItems: {
    id: SettingsTab;
    label: string;
    icon: typeof UserIcon;
  }[] = [
    { id: "profile", label: "Hồ sơ cá nhân", icon: UserIcon },
    { id: "voice", label: "Giọng nói & Âm thanh", icon: Mic },
    { id: "gaming", label: "Chế độ Gaming & Hệ thống", icon: Gamepad2 },
    { id: "theme", label: "Giao diện", icon: Palette },
  ];

  const activeHeading =
    navItems.find((item) => item.id === activeTab)?.label ?? "Cài đặt";

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f0b16]/95 p-3 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[92vh] w-[94vw] max-w-6xl overflow-hidden rounded-2xl border border-[#1e1f22] bg-[#313338] shadow-2xl"
      >
        {/* Left Navigation Sidebar */}
        <aside className="flex w-64 shrink-0 flex-col justify-between border-r border-[#1e1f22] bg-[#2b2d31] p-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5 px-2 pb-3">
              <img
                src="/zephord-logo.png"
                alt="Zephord"
                className="h-7 w-7 rounded-lg object-cover"
              />
              <span className="text-xs font-extrabold uppercase tracking-widest text-[#e879f9]">
                Cài đặt Zephord
              </span>
            </div>

            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-xs font-semibold transition ${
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

          <div className="space-y-2 border-t border-[#1e1f22] pt-3">
            <div className="px-2 text-[11px] font-medium text-[#949ba4]">
              Zephord{" "}
              <span className="font-mono text-[#ede9fe]">v{currentVersion}</span>
            </div>

            <button
              type="button"
              onClick={() => {
                onClose();
                void logout();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-rose-400 transition hover:bg-rose-500/15 hover:text-rose-300"
            >
              <LogOut className="h-4 w-4" />
              <span>Đăng xuất</span>
            </button>
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 items-center justify-between border-b border-[#1e1f22] px-6 py-4 sm:px-8">
            <h2 className="text-lg font-bold text-white">{activeHeading}</h2>
            <button
              type="button"
              onClick={onClose}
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
            <div className="mx-auto w-full max-w-[820px]">
              {activeTab === "profile" ? (
                <form
                  noValidate
                  onSubmit={handleSaveProfile}
                  className="space-y-6"
                >
                  {profileError && (
                    <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
                      {profileError}
                    </div>
                  )}

                  {profileSaved && (
                    <div className="flex items-center gap-2 rounded-lg border border-[#23a55a]/40 bg-[#23a55a]/15 px-4 py-2.5 text-xs text-[#23a55a]">
                      <Check className="h-4 w-4" />
                      <span>Đã cập nhật hồ sơ cá nhân!</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-5 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <Avatar
                      name={displayName || user.username}
                      avatarUrl={avatarUrl}
                      size="lg"
                      status={status}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-base font-bold text-white">
                        {displayName.trim() || user.username}
                      </div>
                      <div className="truncate text-xs text-[#949ba4]">
                        @{user.username} • {user.email}
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <input
                          ref={avatarInputRef}
                          type="file"
                          accept="image/*"
                          onChange={(e) => void handleAvatarSelected(e)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          disabled={uploadingAvatar}
                          onClick={() => avatarInputRef.current?.click()}
                          className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
                        >
                          {uploadingAvatar ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Camera className="h-3.5 w-3.5" />
                          )}
                          {uploadingAvatar
                            ? "Đang tải lên..."
                            : "Đổi ảnh đại diện"}
                        </button>

                        {avatarUrl && (
                          <button
                            type="button"
                            onClick={() => setAvatarUrl(null)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#383a40] px-3 py-2 text-xs font-medium text-[#ede9fe] hover:bg-rose-500/20 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Xóa ảnh
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-[#c4b5fd]">
                      Tên hiển thị
                    </label>
                    <input
                      type="text"
                      maxLength={64}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={user.username}
                      className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none focus:border-[#5865f2]"
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-[#c4b5fd]">
                      Trạng thái hiển thị
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {STATUS_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setStatus(opt.value)}
                          className={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs font-semibold transition ${
                            status === opt.value
                              ? "border-[#5865f2] bg-[#404249] text-white"
                              : "border-[#1e1f22] bg-[#2b2d31] text-[#c4b5fd] hover:bg-[#383a40]"
                          }`}
                        >
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${opt.dotClass}`}
                          />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={savingProfile || uploadingAvatar}
                      className="btn-accent-gradient flex items-center gap-2 rounded-lg px-5 py-2.5 text-xs font-semibold text-white transition disabled:opacity-60"
                    >
                      {savingProfile && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Lưu thay đổi
                    </button>
                  </div>
                </form>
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
                        <select
                          value={audioInputId}
                          onChange={(e) => {
                            updateSettings({ audioInputId: e.target.value });
                            void applyAudioDeviceChanges();
                          }}
                          className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
                        >
                          <option value="">Mặc định hệ thống</option>
                          {inputDevices.map((d, idx) => (
                            <option key={d.deviceId || idx} value={d.deviceId}>
                              {d.label || `Micro #${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Thiết bị phát (Loa / Tai nghe)
                        </label>
                        <select
                          value={audioOutputId}
                          onChange={(e) => {
                            updateSettings({ audioOutputId: e.target.value });
                            void applyAudioDeviceChanges();
                          }}
                          className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
                        >
                          <option value="">Mặc định hệ thống</option>
                          {outputDevices.map((d, idx) => (
                            <option key={d.deviceId || idx} value={d.deviceId}>
                              {d.label || `Thiết bị phát #${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Thiết bị ghi hình (Camera)
                        </label>
                        <select
                          value={videoInputId}
                          onChange={(e) => {
                            updateSettings({ videoInputId: e.target.value });
                            void applyVideoDeviceChange();
                          }}
                          className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
                        >
                          <option value="">Mặc định hệ thống</option>
                          {videoDevices.map((d, idx) => (
                            <option key={d.deviceId || idx} value={d.deviceId}>
                              {d.label || `Camera #${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#c4b5fd]">
                          Độ phân giải Camera
                        </label>
                        <select
                          value={cameraQuality}
                          onChange={(e) =>
                            updateSettings({
                              cameraQuality: e.target.value as CameraQuality,
                            })
                          }
                          className="w-full rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
                        >
                          <option value="720p30">720p • 30fps</option>
                          <option value="1080p30">1080p • 30fps</option>
                        </select>
                      </div>
                    </div>
                  </section>

                  {/* Mic Gain, Master Output & Soundboard Volumes */}
                  <section className="space-y-4 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      <Sliders className="h-4 w-4 text-[#5865f2]" />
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
                        <input
                          type="range"
                          min={50}
                          max={200}
                          step={5}
                          value={micGain}
                          onChange={(e) => {
                            updateSettings({ micGain: Number(e.target.value) });
                            void applyMicProcessingSettings();
                          }}
                          className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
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
                            void applyMicProcessingSettings();
                          }}
                          className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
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
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={soundboardVolume}
                          onChange={(e) =>
                            setSoundboardVolume(Number(e.target.value))
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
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
                          <Volume2 className="h-4 w-4 text-[#5865f2]" />
                          Kiểm tra Micro & Ngưỡng lọc tiếng ồn
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#949ba4]">
                          Lọc ồn, khử vọng, cân bằng âm lượng và lọc tiếng quạt 85Hz luôn tự động chạy ngầm.
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => void toggleMicTest()}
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
                          className="absolute top-0 bottom-0 w-0.5 bg-white"
                          style={{ left: `${thresholdPercent}%` }}
                          title={`Ngưỡng nhận giọng: ${voiceThresholdDb} dB`}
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
                          Ngưỡng nhận giọng:{" "}
                          <strong className="text-white">
                            {voiceThresholdDb} dB
                          </strong>
                        </span>
                      </div>

                      <input
                        type="range"
                        min={-90}
                        max={0}
                        step={1}
                        value={voiceThresholdDb}
                        onChange={(e) => {
                          updateSettings({
                            voiceThresholdDb: Number(e.target.value),
                          });
                          void applyMicProcessingSettings();
                        }}
                        className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
                      />
                    </div>
                  </section>

                  {/* Gamer Audio Tools */}
                  <section className="space-y-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Trợ cụ âm thanh cho game thủ
                    </h3>

                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3 hover:bg-[#35373c]">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Chống vỡ tiếng khi nói to hoặc hét
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Tự động nén đỉnh âm lượng đột ngột để không làm chói tai đồng đội.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={micLimiterEnabled}
                        onChange={(e) => {
                          updateSettings({
                            micLimiterEnabled: e.target.checked,
                          });
                          void applyMicProcessingSettings();
                        }}
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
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
                      <input
                        type="checkbox"
                        checked={voiceAttenuationEnabled}
                        onChange={(e) =>
                          updateSettings({
                            voiceAttenuationEnabled: e.target.checked,
                          })
                        }
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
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
                      <input
                        type="checkbox"
                        checked={voiceSoundsEnabled}
                        onChange={(e) =>
                          updateSettings({
                            voiceSoundsEnabled: e.target.checked,
                          })
                        }
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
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
                      <input
                        type="checkbox"
                        checked={pttSoundEnabled}
                        onChange={(e) =>
                          updateSettings({
                            pttSoundEnabled: e.target.checked,
                          })
                        }
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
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
                            ? "border-[#5865f2] bg-[#5865f2]/20 text-white"
                            : "border-[#1e1f22] bg-[#1e1f22] text-[#ede9fe] hover:border-[#5865f2]"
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
                  {/* Gaming Mode */}
                  <section className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Tối ưu hiệu năng khi chơi game
                    </h3>

                    <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4 hover:bg-[#35373c]">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 text-sm font-bold text-white">
                          <Gamepad2 className="h-4 w-4 text-[#e879f9]" />
                          Chế độ Gaming siêu nhẹ (Gaming Mode)
                        </div>
                        <p className="text-xs leading-relaxed text-[#949ba4]">
                          Tắt toàn bộ hiệu ứng chuyển động CSS, ẩn cột danh sách thành viên, không tự giải mã video/ảnh nền và dọn bộ nhớ đệm các kênh không mở để nhường tối đa GPU/RAM cho game.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={gamingMode}
                        onChange={(e) => setGamingMode(e.target.checked)}
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
                      />
                    </label>
                  </section>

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
                                    ? "border-[#5865f2] bg-[#5865f2]/20 text-white"
                                    : "border-[#1e1f22] bg-[#1e1f22] text-[#ede9fe] hover:border-[#5865f2]"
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

                  {/* System Tray & Updates */}
                  <section className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Hệ thống & Cập nhật
                    </h3>

                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3 hover:bg-[#35373c]">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Thu nhỏ xuống khay hệ thống khi bấm nút X
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          Giữ kết nối phòng thoại và phím tắt toàn hệ thống chạy ngầm nhẹ nhàng.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={minimizeToTray}
                        onChange={(e) =>
                          setMinimizeToTraySetting(e.target.checked)
                        }
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
                      />
                    </label>

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-xs font-bold text-white">
                          <ShieldCheck className="h-4 w-4 text-[#e879f9]" />
                          Phiên bản ứng dụng: v{currentVersion}
                        </div>
                        {updaterStatus === "up_to_date" && (
                          <div className="text-[11px] text-[#23a55a]">
                            Bạn đang sử dụng phiên bản Zephord mới nhất.
                          </div>
                        )}
                        {updaterStatus === "error" && updaterError && (
                          <div className="text-[11px] text-rose-400">
                            {updaterError}
                          </div>
                        )}
                      </div>

                      {isTauriRuntime() ? (
                        <button
                          type="button"
                          disabled={
                            updaterStatus === "checking" ||
                            updaterStatus === "downloading" ||
                            updaterStatus === "installing"
                          }
                          onClick={() => {
                            if (updaterStatus === "available") {
                              void installUpdate();
                            } else {
                              void checkForUpdates({ silent: false });
                            }
                          }}
                          className="btn-accent-gradient inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
                        >
                          {updaterStatus === "checking" ||
                          updaterStatus === "downloading" ||
                          updaterStatus === "installing" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {updaterStatus === "checking"
                              ? "Đang kiểm tra..."
                              : updaterStatus === "available"
                                ? `Cài đặt bản v${availableVersion}`
                                : updaterStatus === "downloading"
                                  ? `Đang tải ${downloadProgress ?? 0}%`
                                  : updaterStatus === "installing"
                                    ? "Đang cài đặt..."
                                    : "Kiểm tra cập nhật"}
                          </span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#949ba4]">
                          Phiên bản trình duyệt luôn tự cập nhật.
                        </span>
                      )}
                    </div>
                  </section>
                </div>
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
                        <span className="font-mono text-xs uppercase text-[#c4b5fd]">
                          {customAccentHex}
                        </span>
                        <input
                          type="color"
                          value={customAccentHex}
                          onChange={(e) =>
                            updateSettings({
                              accentColor: "custom",
                              customAccentHex: e.target.value,
                            })
                          }
                          aria-label="Chọn màu nhấn tùy ý"
                          className="h-8 w-12 cursor-pointer rounded border border-white/20 bg-transparent p-0.5"
                        />
                      </div>
                    </div>
                  </section>

                  {/* Custom Wallpaper */}
                  <section className="space-y-4 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                          <ImageIcon className="h-4 w-4 text-[#5865f2]" />
                          Ảnh nền tùy chỉnh
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#949ba4]">
                          Dán liên kết ảnh hoặc chọn ảnh từ máy (tối đa 20MB, tự tối ưu kích thước mượt mà).
                        </p>
                      </div>

                      {(hasLocalWallpaper || customBackgroundUrl.trim()) && (
                        <button
                          type="button"
                          onClick={() => {
                            setThemeBgError(null);
                            void deleteWallpaperBlob().catch(() => {});
                            updateSettings({
                              hasLocalWallpaper: false,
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
                          Chế độ Gaming đang bật nên ảnh nền và độ mờ được tạm ẩn để tối ưu GPU.
                        </div>
                      )}

                    {previewWallpaperSrc && (
                      <div className="relative h-32 w-full overflow-hidden rounded-xl border border-[#1e1f22] bg-[#1e1f22]">
                        <img
                          src={previewWallpaperSrc}
                          alt="Xem trước ảnh nền"
                          className="h-full w-full object-cover"
                          style={{
                            filter:
                              backgroundBlur > 0
                                ? `blur(${backgroundBlur}px)`
                                : undefined,
                            transform:
                              backgroundBlur > 0 ? "scale(1.04)" : undefined,
                          }}
                        />
                        <div
                          className="absolute inset-0 bg-[#1c152b]"
                          style={{ opacity: backgroundDimming / 100 }}
                        />
                        <div className="absolute right-3 bottom-2 rounded bg-black/60 px-2 py-0.5 text-[10px] text-[#ede9fe]">
                          Xem trước lớp phủ {backgroundDimming}% • Làm mờ{" "}
                          {backgroundBlur}px
                        </div>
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
                          const val = e.target.value;
                          if (val.trim()) {
                            void deleteWallpaperBlob().catch(() => {});
                            updateSettings({
                              customBackgroundUrl: val,
                              hasLocalWallpaper: false,
                            });
                          } else {
                            updateSettings({ customBackgroundUrl: val });
                          }
                        }}
                        placeholder="https://example.com/anh-nen.jpg"
                        className="min-w-0 flex-1 rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 py-2 text-xs text-white placeholder-[#6d6f78] outline-none focus:border-[#5865f2]"
                      />

                      <input
                        ref={wallpaperInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif,image/*"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          setThemeBgError(null);
                          if (!file.type.startsWith("image/")) {
                            setThemeBgError(
                              "Vui lòng chọn tệp hình ảnh (PNG, JPG, WebP, GIF).",
                            );
                            return;
                          }
                          if (file.size > MAX_WALLPAPER_BYTES) {
                            setThemeBgError(
                              "Ảnh nền cục bộ không được vượt quá 20MB.",
                            );
                            return;
                          }
                          setWallpaperBusy(true);
                          try {
                            const optimized = await optimizeWallpaperBlob(file);
                            await saveWallpaperBlob(optimized);
                            updateSettings({
                              hasLocalWallpaper: true,
                              customBackgroundUrl: "",
                            });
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
                        Chọn ảnh từ máy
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
                        <input
                          type="range"
                          min={20}
                          max={95}
                          step={1}
                          value={backgroundDimming}
                          onChange={(e) =>
                            updateSettings({
                              backgroundDimming: Number(e.target.value),
                            })
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[#c4b5fd]">
                          <span>Độ mờ ảnh nền</span>
                          <strong className="text-white">
                            {backgroundBlur}px
                          </strong>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={20}
                          step={1}
                          value={backgroundBlur}
                          onChange={(e) =>
                            updateSettings({
                              backgroundBlur: Number(e.target.value),
                            })
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#5865f2]"
                        />
                      </div>
                    </div>
                  </section>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
