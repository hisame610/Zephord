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
import {
  ACCENT_PRESETS,
  THEME_PRESETS,
  type AccentColorKey,
  type ThemePreset,
} from "../lib/theme";
import {
  deleteWallpaperBlob,
  MAX_WALLPAPER_BYTES,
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
  { value: "idle", label: "Chờ (Idle)", dotClass: "bg-[#f0b232]" },
  {
    value: "dnd",
    label: "Không làm phiền (DND)",
    dotClass: "bg-rose-500",
  },
  { value: "offline", label: "Ẩn (Offline)", dotClass: "bg-[#80848e]" },
];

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
  const noiseSuppression = useSettingsStore((s) => s.noiseSuppression);
  const echoCancellation = useSettingsStore((s) => s.echoCancellation);
  const autoGainControl = useSettingsStore((s) => s.autoGainControl);
  const highPassFilter = useSettingsStore((s) => s.highPassFilter);
  const inputMode = useSettingsStore((s) => s.inputMode);
  const voiceThresholdDb = useSettingsStore((s) => s.voiceThresholdDb);
  const pttKey = useSettingsStore((s) => s.pttKey);
  const pttSoundEnabled = useSettingsStore((s) => s.pttSoundEnabled);
  const muteKey = useSettingsStore((s) => s.muteKey);
  const deafenKey = useSettingsStore((s) => s.deafenKey);
  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const minimizeToTray = useSettingsStore((s) => s.minimizeToTray);
  const themePreset = useSettingsStore((s) => s.themePreset);
  const accentColor = useSettingsStore((s) => s.accentColor);
  const customBackgroundUrl = useSettingsStore((s) => s.customBackgroundUrl);
  const hasLocalWallpaper = useSettingsStore((s) => s.hasLocalWallpaper);
  const backgroundDimming = useSettingsStore((s) => s.backgroundDimming);

  const updateSettings = useSettingsStore((s) => s.updateSettings);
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

  const [activeTab, setActiveTab] = useState<"profile" | "voice" | "theme">(
    "profile",
  );
  const [themeBgError, setThemeBgError] = useState<string | null>(null);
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
  const micTestHighPassRef = useRef<BiquadFilterNode | null>(null);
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
    micTestHighPassRef.current = null;
    micTestAudioCtxRef.current = null;
    setIsMicTesting(false);
    if (micMeterBarRef.current) {
      micMeterBarRef.current.style.transform = "scaleX(0)";
      micMeterBarRef.current.style.backgroundColor = "#404249";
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
      navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
    };
  }, [isOpen, activeTab, refreshDevices, stopMicTest]);

  useEffect(() => {
    return () => {
      stopMicTest();
    };
  }, [stopMicTest]);

  useEffect(() => {
    if (micTestHighPassRef.current && micTestAudioCtxRef.current) {
      micTestHighPassRef.current.frequency.setValueAtTime(
        highPassFilter ? 85 : 10,
        micTestAudioCtxRef.current.currentTime,
      );
    }
  }, [highPassFilter]);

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
          typeof err === "string"
            ? err
            : err instanceof Error
              ? err.message
              : "Không thể đăng ký phím tắt này.",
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
      setMicTestError("Trình duyệt/WebView hiện tại không hỗ trợ truy cập Micro.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(audioInputId ? { deviceId: { exact: audioInputId } } : {}),
          noiseSuppression,
          echoCancellation,
          autoGainControl,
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
      highPass.frequency.value = highPassFilter ? 85 : 10;
      highPass.Q.value = 0.707;
      micTestHighPassRef.current = highPass;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;

      const gateGain = ctx.createGain();
      gateGain.gain.value = 1;

      source.connect(highPass);
      highPass.connect(analyser);
      analyser.connect(gateGain);
      gateGain.connect(ctx.destination);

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
            : "rgba(245, 158, 11, 0.7)";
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
          analyser.disconnect();
          gateGain.disconnect();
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

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[620px] max-h-[90vh] w-full max-w-3xl overflow-hidden rounded-xl border border-[#1e1f22] bg-[#313338] shadow-2xl"
      >
        {/* Left Navigation */}
        <aside className="flex w-52 shrink-0 flex-col justify-between border-r border-[#1e1f22] bg-[#2b2d31] p-3">
          <div className="space-y-1">
            <div className="px-2 pb-2 text-[11px] font-bold uppercase tracking-wider text-[#949ba4]">
              Cài đặt người dùng
            </div>

            <button
              type="button"
              onClick={() => setActiveTab("profile")}
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-semibold transition ${
                activeTab === "profile"
                  ? "bg-[#404249] text-white"
                  : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
              }`}
            >
              <UserIcon className="h-4 w-4" />
              <span>Hồ sơ cá nhân</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("voice")}
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-semibold transition ${
                activeTab === "voice"
                  ? "bg-[#404249] text-white"
                  : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
              }`}
            >
              <Mic className="h-4 w-4" />
              <span>Giọng nói & Gaming</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("theme")}
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-semibold transition ${
                activeTab === "theme"
                  ? "bg-[#404249] text-white"
                  : "text-[#b5bac1] hover:bg-[#35373c] hover:text-white"
              }`}
            >
              <Palette className="h-4 w-4" />
              <span>Giao diện</span>
            </button>
          </div>

          <div className="space-y-2 border-t border-[#1e1f22] pt-3">
            <div className="px-2 text-[11px] font-medium text-[#949ba4]">
              Zephord <span className="font-mono text-[#dbdee1]">v{currentVersion}</span>
            </div>

            {isTauriRuntime() && (
              <div className="space-y-1">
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
                  className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-semibold transition disabled:opacity-60 ${
                    updaterStatus === "available"
                      ? "bg-[#5865f2] text-white hover:bg-[#4752c4]"
                      : "bg-[#232428] text-[#dbdee1] hover:bg-[#35373c] hover:text-white"
                  }`}
                >
                  {updaterStatus === "checking" ||
                  updaterStatus === "downloading" ||
                  updaterStatus === "installing" ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate">
                    {updaterStatus === "checking"
                      ? "Đang kiểm tra..."
                      : updaterStatus === "available"
                        ? `Cập nhật v${availableVersion}`
                        : updaterStatus === "downloading"
                          ? `Đang tải ${downloadProgress ?? 0}%`
                          : updaterStatus === "installing"
                            ? "Đang cài đặt..."
                            : "Kiểm tra cập nhật"}
                  </span>
                </button>

                {updaterStatus === "up_to_date" && (
                  <div className="px-2 text-[11px] text-[#23a55a]">
                    Bạn đang dùng bản mới nhất.
                  </div>
                )}
                {updaterStatus === "error" && updaterError && (
                  <div className="px-2 text-[11px] leading-snug text-rose-400 break-words">
                    {updaterError}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                onClose();
                void logout();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-semibold text-rose-400 transition hover:bg-rose-500/15 hover:text-rose-300"
            >
              <LogOut className="h-4 w-4" />
              <span>Đăng xuất</span>
            </button>
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-[#1e1f22] px-6 py-4">
            <h2 className="text-base font-bold text-white">
              {activeTab === "profile"
                ? "Hồ sơ cá nhân"
                : activeTab === "voice"
                  ? "Giọng nói, Phím tắt & Gaming"
                  : "Giao diện & Chủ đề"}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-6">
            {activeTab === "profile" ? (
              <form noValidate onSubmit={handleSaveProfile} className="space-y-5">
                {profileError && (
                  <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {profileError}
                  </div>
                )}

                {profileSaved && (
                  <div className="flex items-center gap-1.5 rounded-md border border-[#23a55a]/40 bg-[#23a55a]/15 px-3 py-2 text-xs text-[#23a55a]">
                    <Check className="h-4 w-4" />
                    <span>Đã cập nhật hồ sơ cá nhân!</span>
                  </div>
                )}

                <div className="flex items-center gap-4 rounded-lg bg-[#2b2d31] p-4">
                  <Avatar
                    name={displayName || user.username}
                    avatarUrl={avatarUrl}
                    size="lg"
                    status={status}
                  />

                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-bold text-white">
                      {displayName.trim() || user.username}
                    </div>
                    <div className="truncate text-xs text-[#949ba4]">
                      @{user.username} • {user.email}
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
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
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#4752c4] disabled:opacity-60"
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
                          className="inline-flex items-center gap-1 rounded-md bg-[#383a40] px-2.5 py-1.5 text-xs font-medium text-[#dbdee1] hover:bg-rose-500/20 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Xóa ảnh
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                    Tên hiển thị
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={user.username}
                    className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
                  />
                </div>

                <div>
                  <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                    Trạng thái hiển thị
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {STATUS_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setStatus(opt.value)}
                        className={`flex items-center gap-2.5 rounded-md border px-3 py-2 text-xs font-medium transition ${
                          status === opt.value
                            ? "border-[#5865f2] bg-[#404249] text-white"
                            : "border-[#1e1f22] bg-[#2b2d31] text-[#b5bac1] hover:bg-[#383a40]"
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
                    className="flex items-center gap-2 rounded-md bg-[#23a55a] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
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
                {/* Audio Devices */}
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                      Thiết bị âm thanh
                    </h3>
                    <button
                      type="button"
                      onClick={() => void refreshDevices()}
                      disabled={refreshingDevices}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-[#b5bac1] hover:bg-[#404249] hover:text-white"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${refreshingDevices ? "animate-spin" : ""}`}
                      />
                      Làm mới
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[#b5bac1]">
                        Thiết bị thu (Microphone)
                      </label>
                      <select
                        value={audioInputId}
                        onChange={(e) => {
                          updateSettings({ audioInputId: e.target.value });
                          void applyAudioDeviceChanges();
                        }}
                        className="w-full rounded-md border border-[#1e1f22] bg-[#1e1f22] px-2.5 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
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
                      <label className="mb-1 block text-xs font-medium text-[#b5bac1]">
                        Thiết bị phát (Loa / Tai nghe)
                      </label>
                      <select
                        value={audioOutputId}
                        onChange={(e) => {
                          updateSettings({ audioOutputId: e.target.value });
                          void applyAudioDeviceChanges();
                        }}
                        className="w-full rounded-md border border-[#1e1f22] bg-[#1e1f22] px-2.5 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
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
                      <label className="mb-1 block text-xs font-medium text-[#b5bac1]">
                        Thiết bị ghi hình (Camera)
                      </label>
                      <select
                        value={videoInputId}
                        onChange={(e) => {
                          updateSettings({ videoInputId: e.target.value });
                          void applyVideoDeviceChange();
                        }}
                        className="w-full rounded-md border border-[#1e1f22] bg-[#1e1f22] px-2.5 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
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
                      <label className="mb-1 block text-xs font-medium text-[#b5bac1]">
                        Độ phân giải Camera
                      </label>
                      <select
                        value={cameraQuality}
                        onChange={(e) =>
                          updateSettings({
                            cameraQuality: e.target.value as CameraQuality,
                          })
                        }
                        className="w-full rounded-md border border-[#1e1f22] bg-[#1e1f22] px-2.5 py-2 text-xs text-white outline-none focus:border-[#5865f2]"
                      >
                        <option value="720p30">720p • 30fps</option>
                        <option value="1080p30">1080p • 30fps</option>
                      </select>
                    </div>
                  </div>
                </section>

                {/* Mic Test & Noise Gate */}
                <section className="space-y-3 rounded-lg border border-[#1e1f22] bg-[#2b2d31] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                        <Volume2 className="h-4 w-4 text-[#5865f2]" />
                        Kiểm tra Mic & Ngưỡng lọc tiếng (Noise Gate)
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#949ba4]">
                        Tự nghe lại giọng nói và chỉnh ngưỡng dB để chặn tiếng bàn phím / quạt.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => void toggleMicTest()}
                      className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                        isMicTesting
                          ? "bg-rose-600 text-white hover:bg-rose-700"
                          : "bg-[#5865f2] text-white hover:bg-[#4752c4]"
                      }`}
                    >
                      {isMicTesting ? "Dừng kiểm tra" : "Kiểm tra Mic"}
                    </button>
                  </div>

                  {micTestError && (
                    <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                      {micTestError}
                    </div>
                  )}

                  {/* Level meter + threshold marker */}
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
                        title={`Ngưỡng Noise Gate: ${voiceThresholdDb} dB`}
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
                        Ngưỡng Noise Gate:{" "}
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

                {/* DSP Toggles */}
                <section className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                    Xử lý âm thanh đầu vào
                  </h3>

                  {[
                    {
                      key: "noiseSuppression" as const,
                      checked: noiseSuppression,
                      label: "Lọc ồn (Noise Suppression)",
                      desc: "Giảm nhiễu nền và tiếng môi trường xung quanh.",
                    },
                    {
                      key: "echoCancellation" as const,
                      checked: echoCancellation,
                      label: "Khử vọng (Echo Cancellation)",
                      desc: "Ngăn tiếng loa lọt ngược lại vào micro.",
                    },
                    {
                      key: "autoGainControl" as const,
                      checked: autoGainControl,
                      label: "Tự động cân bằng âm lượng (AGC)",
                      desc: "Ổn định độ lớn giọng nói khi nói to hoặc nhỏ.",
                    },
                    {
                      key: "highPassFilter" as const,
                      checked: highPassFilter,
                      label: "Lọc tiếng quạt / ù trầm (High-pass 85Hz)",
                      desc: "Cắt tần số trầm dưới 85Hz từ quạt máy và rung bàn.",
                    },
                    {
                      key: "pttSoundEnabled" as const,
                      checked: pttSoundEnabled,
                      label: "Âm báo bật / tắt Push-to-Talk",
                      desc: "Phát tiếng bíp cực nhẹ khi nhấn và nhả phím nói.",
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[#1e1f22] bg-[#2b2d31] px-3.5 py-2.5 hover:bg-[#35373c]"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          {item.label}
                        </div>
                        <div className="text-[11px] text-[#949ba4]">
                          {item.desc}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={(e) => {
                          updateSettings({ [item.key]: e.target.checked });
                          void applyMicProcessingSettings();
                        }}
                        className="h-4 w-4 shrink-0 accent-[#5865f2]"
                      />
                    </label>
                  ))}
                </section>

                {/* Input Mode & Global Hotkeys */}
                <section className="space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                    Chế độ Mic & Phím tắt toàn hệ thống
                  </h3>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => void setMicMode("voice_activity")}
                      className={`rounded-md px-3 py-2.5 text-left text-xs font-medium transition ${
                        inputMode === "voice_activity"
                          ? "bg-[#5865f2] text-white"
                          : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                      }`}
                    >
                      Tự động nhận giọng (Voice Activity)
                    </button>

                    <button
                      type="button"
                      onClick={() => void setMicMode("push_to_talk")}
                      className={`rounded-md px-3 py-2.5 text-left text-xs font-medium transition ${
                        inputMode === "push_to_talk"
                          ? "bg-[#5865f2] text-white"
                          : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                      }`}
                    >
                      Nhấn để nói (Push-to-Talk)
                    </button>
                  </div>

                  {hotkeyError && (
                    <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                      {hotkeyError}
                    </div>
                  )}

                  <div className="space-y-2 rounded-lg border border-[#1e1f22] bg-[#2b2d31] p-3.5">
                    {(
                      [
                        {
                          id: "ptt" as const,
                          label: "Phím Push-to-Talk",
                          value: pttKey,
                          clearable: false,
                        },
                        {
                          id: "mute" as const,
                          label: "Phím Bật / Tắt Mic",
                          value: muteKey,
                          clearable: true,
                        },
                        {
                          id: "deafen" as const,
                          label: "Phím Tắt / Mở Loa",
                          value: deafenKey,
                          clearable: true,
                        },
                      ] as const
                    ).map((hk) => {
                      const isRecording = capturingTarget === hk.id;
                      return (
                        <div
                          key={hk.id}
                          className="flex items-center justify-between gap-3"
                        >
                          <span className="flex items-center gap-1.5 text-xs text-[#dbdee1]">
                            <Keyboard className="h-3.5 w-3.5 text-[#949ba4]" />
                            {hk.label}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setCapturingTarget(hk.id)}
                              className={`min-w-[140px] rounded border px-3 py-1.5 text-center font-mono text-xs transition ${
                                isRecording
                                  ? "border-[#5865f2] bg-[#5865f2]/20 text-white"
                                  : "border-[#1e1f22] bg-[#1e1f22] text-[#dbdee1] hover:border-[#4e5058]"
                              }`}
                            >
                              {isRecording
                                ? "Nhấn phím (Esc hủy)..."
                                : formatKeyCode(hk.value)}
                            </button>
                            {hk.clearable && hk.value && (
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
                                className="rounded p-1.5 text-[#949ba4] hover:bg-[#383a40] hover:text-rose-400"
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

                {/* Gaming Mode & System Tray */}
                <section className="space-y-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                    <Gamepad2 className="h-3.5 w-3.5" />
                    Hệ thống & Gaming Mode
                  </h3>

                  <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[#1e1f22] bg-[#2b2d31] px-3.5 py-2.5 hover:bg-[#35373c]">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white">
                        Chế độ Gaming Mode (Siêu nhẹ RAM/GPU)
                      </div>
                      <div className="text-[11px] text-[#949ba4]">
                        Tắt hiệu ứng chuyển động, ẩn cột thành viên, chặn tự tải GIF/Video và giữ cache LRU tối đa 15 kênh gần nhất.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={gamingMode}
                      onChange={(e) => setGamingMode(e.target.checked)}
                      className="h-4 w-4 shrink-0 accent-[#23a55a]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[#1e1f22] bg-[#2b2d31] px-3.5 py-2.5 hover:bg-[#35373c]">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white">
                        Thu nhỏ xuống khay hệ thống khi bấm nút X
                      </div>
                      <div className="text-[11px] text-[#949ba4]">
                        Giữ voice & phím tắt toàn hệ thống chạy ngầm nhẹ nhàng dưới khay Windows.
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
                </section>
              </div>
            ) : (
              <div className="space-y-6">
                {/* Theme Presets */}
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                    Chủ đề nền (Theme Preset)
                  </h3>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {THEME_PRESETS.map((preset) => {
                      const active = themePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            updateSettings({
                              themePreset: preset.id as ThemePreset,
                            })
                          }
                          className={`flex items-center gap-3 rounded-lg border p-3 text-left transition ${
                            active
                              ? "border-[#5865f2] bg-[#404249]/60 text-white"
                              : "border-[#1e1f22] bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                          }`}
                        >
                          <div className="flex h-10 w-12 shrink-0 overflow-hidden rounded border border-white/10">
                            <div
                              className="w-4"
                              style={{ backgroundColor: preset.bgRail }}
                            />
                            <div
                              className="w-4"
                              style={{ backgroundColor: preset.bgSidebar }}
                            />
                            <div
                              className="flex-1"
                              style={{ backgroundColor: preset.bgMain }}
                            />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white">
                              {preset.name}
                            </div>
                            <div className="text-[11px] text-[#949ba4]">
                              {preset.description}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Accent Color */}
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#949ba4]">
                    Màu nhấn (Accent Color)
                  </h3>
                  <div className="flex flex-wrap gap-2">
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
                          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                            active
                              ? "border-white bg-[#404249] text-white"
                              : "border-[#1e1f22] bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                          }`}
                        >
                          <span
                            className="h-4 w-4 rounded-full border border-white/20"
                            style={{ backgroundColor: acc.accent }}
                          />
                          <span>{acc.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Custom Wallpaper */}
                <section className="space-y-3 rounded-lg border border-[#1e1f22] bg-[#2b2d31] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                        <ImageIcon className="h-4 w-4 text-[#5865f2]" />
                        Ảnh nền tùy chỉnh (Miễn phí)
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#949ba4]">
                        Dán URL ảnh hoặc chọn ảnh từ máy (PNG/JPG/WebP/GIF, tối đa 20MB — lưu trong IndexedDB).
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
                        className="rounded bg-[#383a40] px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                      >
                        Xóa ảnh nền
                      </button>
                    )}
                  </div>

                  {gamingMode &&
                    (hasLocalWallpaper || customBackgroundUrl.trim()) && (
                      <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                        Gaming Mode đang bật nên ảnh nền và hiệu ứng mờ được tạm ẩn để tối ưu GPU.
                      </div>
                    )}

                  {hasLocalWallpaper && !gamingMode && (
                    <div className="rounded border border-[#5865f2]/40 bg-[#5865f2]/10 px-3 py-1.5 text-[11px] text-[#dbdee1]">
                      Đang sử dụng ảnh nền cục bộ lưu trong IndexedDB (không tốn bộ nhớ localStorage).
                    </div>
                  )}

                  {themeBgError && (
                    <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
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
                      placeholder="https://example.com/wallpaper.jpg"
                      className="min-w-0 flex-1 rounded-md border border-[#1e1f22] bg-[#1e1f22] px-3 py-1.5 text-xs text-white placeholder-[#6d6f78] outline-none focus:border-[#5865f2]"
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
                        try {
                          await saveWallpaperBlob(file);
                          updateSettings({
                            hasLocalWallpaper: true,
                            customBackgroundUrl: "",
                          });
                          bumpWallpaperVersion();
                        } catch (err) {
                          setThemeBgError(
                            err instanceof Error
                              ? err.message
                              : "Không thể lưu ảnh nền vào IndexedDB.",
                          );
                        }
                      }}
                      className="hidden"
                    />

                    <button
                      type="button"
                      onClick={() => wallpaperInputRef.current?.click()}
                      className="shrink-0 rounded-md bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4752c4]"
                    >
                      Chọn ảnh từ máy
                    </button>
                  </div>

                  <div className="space-y-1 pt-1">
                    <div className="flex items-center justify-between text-[11px] text-[#b5bac1]">
                      <span>Độ tối lớp phủ (Overlay Dimming)</span>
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
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
