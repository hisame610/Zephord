import { ChangeEvent, FormEvent, useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  Loader2,
  LogOut,
  Mic,
  Trash2,
  User as UserIcon,
  X,
} from "lucide-react";
import { formatKeyCode } from "../hooks/usePushToTalk";
import { api } from "../lib/api";
import { useAuthStore } from "../stores/authStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { UserStatus } from "../types/api";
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

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const logout = useAuthStore((s) => s.logout);

  const micMode = useVoiceStore((s) => s.micMode);
  const pttKey = useVoiceStore((s) => s.pttKey);
  const setMicMode = useVoiceStore((s) => s.setMicMode);
  const setPttKey = useVoiceStore((s) => s.setPttKey);

  const [activeTab, setActiveTab] = useState<"profile" | "voice">("profile");
  const [displayName, setDisplayName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<UserStatus>("online");
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);
  const [capturingKey, setCapturingKey] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen && user) {
      setDisplayName(user.display_name ?? "");
      setAvatarUrl(user.avatar_url ?? null);
      setStatus(user.status ?? "online");
      setProfileError(null);
      setProfileSaved(false);
    }
  }, [isOpen, user]);

  useEffect(() => {
    if (!capturingKey) return;
    const handleKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        setCapturingKey(false);
        return;
      }
      setPttKey(e.code);
      setCapturingKey(false);
    };
    window.addEventListener("keydown", handleKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleKey, { capture: true });
  }, [capturingKey, setPttKey]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !capturingKey) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, capturingKey, onClose]);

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
        err instanceof Error ? err.message : "Tải ảnh đại diện thất bại",
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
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
      setProfileError(
        err instanceof Error ? err.message : "Lưu hồ sơ thất bại",
      );
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[520px] max-h-[90vh] w-full max-w-2xl overflow-hidden rounded-xl border border-[#1e1f22] bg-[#313338] shadow-2xl"
      >
        {/* Left Navigation */}
        <aside className="flex w-48 shrink-0 flex-col justify-between border-r border-[#1e1f22] bg-[#2b2d31] p-3">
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
              <span>Âm thanh & Micro</span>
            </button>
          </div>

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
        </aside>

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-[#1e1f22] px-6 py-4">
            <h2 className="text-base font-bold text-white">
              {activeTab === "profile"
                ? "Hồ sơ cá nhân"
                : "Cài đặt Âm thanh & Micro"}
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
              <form onSubmit={handleSaveProfile} className="space-y-5">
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
                        {uploadingAvatar ? "Đang tải lên..." : "Đổi ảnh đại diện"}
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
            ) : (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                    Chế độ Microphone
                  </div>
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => void setMicMode("voice_activity")}
                      className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-xs font-medium transition ${
                        micMode === "voice_activity"
                          ? "bg-[#5865f2] text-white"
                          : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                      }`}
                    >
                      <span>Voice Activity (Tự động thu âm khi nói)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void setMicMode("push_to_talk")}
                      className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-xs font-medium transition ${
                        micMode === "push_to_talk"
                          ? "bg-[#5865f2] text-white"
                          : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#35373c]"
                      }`}
                    >
                      <span>Push-to-Talk (Nhấn giữ phím để nói)</span>
                    </button>
                  </div>
                </div>

                {micMode === "push_to_talk" && (
                  <div className="rounded-lg border border-[#1e1f22] bg-[#2b2d31] p-4">
                    <div className="mb-1.5 text-xs font-semibold text-[#b5bac1]">
                      Phím Push-to-Talk:
                    </div>
                    <button
                      type="button"
                      onClick={() => setCapturingKey(true)}
                      className={`w-full rounded border px-3 py-2 text-xs font-mono transition ${
                        capturingKey
                          ? "border-[#5865f2] bg-[#5865f2]/20 text-white"
                          : "border-[#1e1f22] bg-[#1e1f22] text-[#dbdee1] hover:border-[#4e5058]"
                      }`}
                    >
                      {capturingKey
                        ? "Nhấn phím bất kỳ (Esc để hủy)..."
                        : formatKeyCode(pttKey)}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
