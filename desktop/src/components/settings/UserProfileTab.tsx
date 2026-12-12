import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  ImagePlus,
  Loader2,
  Smile,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../../lib/api";
import { formatVietnameseError } from "../../lib/errorMessages";
import { useAuthStore } from "../../stores/authStore";
import type { UserStatus } from "../../types/api";
import { Avatar } from "../Avatar";
import {
  UserProfileCard,
  type ProfileRoleBadge,
} from "../UserProfileCard";

const STATUS_OPTIONS: {
  value: UserStatus;
  label: string;
  dotClass: string;
}[] = [
  { value: "online", label: "Trực tuyến", dotClass: "bg-[#23a55a]" },
  { value: "idle", label: "Tạm vắng", dotClass: "bg-[#f0b232]" },
  { value: "dnd", label: "Không làm phiền", dotClass: "bg-rose-500" },
  { value: "offline", label: "Ẩn trạng thái", dotClass: "bg-[#80848e]" },
];

const BANNER_COLOR_PRESETS: { hex: string; label: string }[] = [
  { hex: "#2b1848", label: "Tím Zephord" },
  { hex: "#4c1d95", label: "Tím Hoàng Gia" },
  { hex: "#831843", label: "Hồng Đêm" },
  { hex: "#1e1b4b", label: "Xanh Đêm" },
  { hex: "#0f3443", label: "Ngọc Lục" },
  { hex: "#1f2937", label: "Xám Than" },
  { hex: "#431407", label: "Hổ Phách Đậm" },
  { hex: "#090710", label: "AMOLED Tối" },
];

const ACCENT_COLOR_PRESETS: { hex: string; label: string }[] = [
  { hex: "#c026d3", label: "Tím Hồng Zephord" },
  { hex: "#8b5cf6", label: "Violet" },
  { hex: "#ec4899", label: "Hồng Neon" },
  { hex: "#06b6d4", label: "Xanh Cyan" },
  { hex: "#10b981", label: "Xanh Ngọc" },
  { hex: "#f59e0b", label: "Vàng Hổ Phách" },
];

const QUICK_STATUS_EMOJIS = [
  "🎮",
  "🎧",
  "🔥",
  "⚡",
  "💻",
  "☕",
  "🌙",
  "🚀",
  "🎵",
  "✨",
  "📚",
  "💤",
];

const SAMPLE_ROLE_BADGES: ProfileRoleBadge[] = [
  { id: "sample-1", name: "Chiến hữu Zephord", color: "#e879f9" },
  { id: "sample-2", name: "Game thủ", color: "#38bdf8" },
];

type ExpiryOption = "never" | "1h" | "4h" | "today";

function computeExpiryIso(option: ExpiryOption): string | null {
  if (option === "never") return null;
  const now = new Date();
  if (option === "1h") {
    return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  }
  if (option === "4h") {
    return new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString();
  }
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  return endOfDay.toISOString();
}

export function UserProfileTab() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const uploadBanner = useAuthStore((s) => s.uploadBanner);

  const [displayName, setDisplayName] = useState("");
  const [pronouns, setPronouns] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [bannerUrl, setBannerUrl] = useState<string | null>(null);
  const [bannerColor, setBannerColor] = useState("#2b1848");
  const [status, setStatus] = useState<UserStatus>("online");
  const [customStatusEmoji, setCustomStatusEmoji] = useState("");
  const [customStatusText, setCustomStatusText] = useState("");
  const [expiryOption, setExpiryOption] = useState<ExpiryOption>("never");
  const [bio, setBio] = useState("");
  const [profileAccentColor, setProfileAccentColor] = useState("#c026d3");

  const [showEmojiPopover, setShowEmojiPopover] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const bannerInputRef = useRef<HTMLInputElement | null>(null);

  const syncDraftFromUser = () => {
    if (!user) return;
    setDisplayName(user.display_name ?? "");
    setPronouns(user.pronouns ?? "");
    setAvatarUrl(user.avatar_url ?? null);
    setBannerUrl(user.banner_url ?? null);
    setBannerColor(user.banner_color || "#2b1848");
    setStatus(user.status ?? "online");
    setCustomStatusEmoji(user.custom_status_emoji ?? "");
    setCustomStatusText(user.custom_status_text ?? "");
    setExpiryOption("never");
    setBio(user.bio ?? "");
    setProfileAccentColor(user.profile_accent_color || "#c026d3");
    setError(null);
  };

  useEffect(() => {
    syncDraftFromUser();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const isDirty = useMemo(() => {
    if (!user) return false;
    return (
      displayName.trim() !== (user.display_name ?? "").trim() ||
      pronouns.trim() !== (user.pronouns ?? "").trim() ||
      (avatarUrl ?? null) !== (user.avatar_url ?? null) ||
      (bannerUrl ?? null) !== (user.banner_url ?? null) ||
      bannerColor.toLowerCase() !==
        (user.banner_color || "#2b1848").toLowerCase() ||
      status !== (user.status ?? "online") ||
      customStatusEmoji.trim() !== (user.custom_status_emoji ?? "").trim() ||
      customStatusText.trim() !== (user.custom_status_text ?? "").trim() ||
      expiryOption !== "never" ||
      bio.trim() !== (user.bio ?? "").trim() ||
      profileAccentColor.toLowerCase() !==
        (user.profile_accent_color || "#c026d3").toLowerCase()
    );
  }, [
    user,
    displayName,
    pronouns,
    avatarUrl,
    bannerUrl,
    bannerColor,
    status,
    customStatusEmoji,
    customStatusText,
    expiryOption,
    bio,
    profileAccentColor,
  ]);

  if (!user) return null;

  const handleAvatarSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !token) return;

    if (!file.type.startsWith("image/")) {
      setError("Vui lòng chọn tệp hình ảnh (PNG, JPG, WebP, GIF).");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError("Ảnh đại diện không được vượt quá 15MB.");
      return;
    }

    setUploadingAvatar(true);
    setError(null);
    try {
      const uploaded = await api.uploadFile(token, file);
      setAvatarUrl(uploaded.url);
    } catch (err) {
      setError(formatVietnameseError(err, "Tải ảnh đại diện thất bại."));
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleBannerSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !token) return;

    const allowedTypes = [
      "image/png",
      "image/jpeg",
      "image/jpg",
      "image/webp",
      "image/gif",
    ];
    if (!allowedTypes.includes(file.type.toLowerCase())) {
      setError("Ảnh bìa chỉ hỗ trợ định dạng PNG, JPG, WEBP hoặc GIF.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Ảnh bìa không được vượt quá 5MB.");
      return;
    }

    setUploadingBanner(true);
    setError(null);
    try {
      const updated = await uploadBanner(file);
      setBannerUrl(updated.banner_url ?? null);
    } catch (err) {
      setError(formatVietnameseError(err, "Tải ảnh bìa thất bại."));
    } finally {
      setUploadingBanner(false);
    }
  };

  const handleSave = async () => {
    const trimmedName = displayName.trim();
    if (trimmedName.length > 32) {
      setError("Tên hiển thị phải từ 1 đến 32 ký tự.");
      return;
    }
    if (pronouns.trim().length > 40) {
      setError("Danh xưng không được vượt quá 40 ký tự.");
      return;
    }
    if (bio.trim().length > 190) {
      setError("Giới thiệu bản thân không được vượt quá 190 ký tự.");
      return;
    }
    if (customStatusText.trim().length > 128) {
      setError("Trạng thái tùy chỉnh không được vượt quá 128 ký tự.");
      return;
    }

    const nextEmoji = customStatusEmoji.trim();
    const nextText = customStatusText.trim();
    const computedExpiry =
      !nextEmoji && !nextText
        ? null
        : expiryOption === "never"
          ? undefined
          : computeExpiryIso(expiryOption);

    setSaving(true);
    setError(null);
    try {
      await updateProfile({
        display_name: trimmedName || null,
        avatar_url: avatarUrl,
        banner_url: bannerUrl,
        banner_color: bannerColor,
        bio: bio.trim(),
        pronouns: pronouns.trim(),
        status,
        custom_status_text: nextText,
        custom_status_emoji: nextEmoji,
        ...(computedExpiry !== undefined
          ? { custom_status_expires_at: computedExpiry }
          : expiryOption === "never" && user.custom_status_expires_at
            ? { custom_status_expires_at: null }
            : {}),
        profile_accent_color: profileAccentColor,
      });
      setExpiryOption("never");
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 2500);
    } catch (err) {
      setError(formatVietnameseError(err, "Lưu hồ sơ thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const previewProfile = {
    id: user.id,
    username: user.username,
    display_name: displayName.trim() || null,
    avatar_url: avatarUrl,
    banner_url: bannerUrl,
    banner_color: bannerColor,
    bio,
    pronouns,
    status,
    custom_status_text: customStatusText,
    custom_status_emoji: customStatusEmoji,
    custom_status_expires_at:
      expiryOption === "never" ? null : computeExpiryIso(expiryOption),
    profile_accent_color: profileAccentColor,
    created_at: user.created_at,
  };

  return (
    <div className="relative pb-20">
      {error && (
        <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {savedToast && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-[#23a55a]/40 bg-[#23a55a]/15 px-4 py-2.5 text-xs font-medium text-[#4ade80]">
          <Check className="h-4 w-4 shrink-0" />
          <span>Đã cập nhật hồ sơ cá nhân!</span>
        </div>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* Left Editor Column */}
        <div className="min-w-0 space-y-5">
          {/* 1. Display Name & Pronouns */}
          <section className="space-y-3.5 rounded-2xl border border-purple-500/20 bg-[#1c152b] p-5">
            <h3 className="text-xs font-bold tracking-wider text-[#e879f9] uppercase">
              Tên hiển thị &amp; Danh xưng
            </h3>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#c4b5fd]">
                  Tên hiển thị
                </label>
                <input
                  type="text"
                  maxLength={32}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={user.username}
                  className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] px-3.5 py-2.5 text-sm text-white placeholder-[#6f5f99] outline-none focus:border-[#d946ef]"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#c4b5fd]">
                  Danh xưng / Biệt hiệu
                </label>
                <input
                  type="text"
                  maxLength={40}
                  value={pronouns}
                  onChange={(e) => setPronouns(e.target.value)}
                  placeholder="Streamer · FPS Player"
                  className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] px-3.5 py-2.5 text-sm text-white placeholder-[#6f5f99] outline-none focus:border-[#d946ef]"
                />
              </div>
            </div>
          </section>

          {/* 2. Avatar & Banner (Free) */}
          <section className="space-y-4 rounded-2xl border border-purple-500/20 bg-[#1c152b] p-5">
            <h3 className="text-xs font-bold tracking-wider text-[#e879f9] uppercase">
              Ảnh đại diện &amp; Ảnh bìa (Miễn phí)
            </h3>

            {/* Avatar controls */}
            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-purple-500/15 bg-[#161122] p-3.5">
              <Avatar
                name={displayName || user.username}
                avatarUrl={avatarUrl}
                size="lg"
                status={status}
                ringOffsetClass="ring-offset-[#161122]"
              />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="text-xs font-semibold text-white">
                  Ảnh đại diện
                </div>
                <div className="flex flex-wrap items-center gap-2">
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
                    className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition disabled:opacity-60"
                  >
                    {uploadingAvatar ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Camera className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {uploadingAvatar ? "Đang tải lên..." : "Đổi ảnh đại diện"}
                    </span>
                  </button>
                  {avatarUrl && (
                    <button
                      type="button"
                      onClick={() => setAvatarUrl(null)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#251c38] px-3 py-1.5 text-xs font-medium text-[#ede9fe] hover:bg-rose-500/20 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Xóa ảnh</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Banner upload + colors */}
            <div className="space-y-3 rounded-xl border border-purple-500/15 bg-[#161122] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-white">
                    Ảnh bìa (Banner)
                  </div>
                  <div className="text-[11px] text-[#9a8ec2]">
                    PNG, JPG, WEBP hoặc GIF (tối đa 5MB).
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={bannerInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={(e) => void handleBannerSelected(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploadingBanner}
                    onClick={() => bannerInputRef.current?.click()}
                    className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition disabled:opacity-60"
                  >
                    {uploadingBanner ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ImagePlus className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {uploadingBanner ? "Đang tải..." : "Tải ảnh bìa"}
                    </span>
                  </button>

                  {bannerUrl && (
                    <button
                      type="button"
                      onClick={() => setBannerUrl(null)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#251c38] px-3 py-1.5 text-xs font-medium text-[#ede9fe] hover:bg-rose-500/20 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Xóa ảnh bìa</span>
                    </button>
                  )}
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium text-[#c4b5fd]">
                  Màu nền bìa (dùng khi không đặt ảnh bìa)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {BANNER_COLOR_PRESETS.map((preset) => {
                    const selected =
                      bannerColor.toLowerCase() === preset.hex.toLowerCase();
                    return (
                      <button
                        key={preset.hex}
                        type="button"
                        title={preset.label}
                        onClick={() => setBannerColor(preset.hex)}
                        style={{ backgroundColor: preset.hex }}
                        className={`flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                          selected
                            ? "border-white ring-2 ring-[#e879f9]"
                            : "border-white/20 hover:scale-105"
                        }`}
                      >
                        {selected && <Check className="h-3.5 w-3.5 text-white" />}
                      </button>
                    );
                  })}

                  <label
                    title="Chọn màu bìa tùy ý"
                    className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-purple-500/30 bg-[#251c38] px-2 text-[11px] font-medium text-[#ede9fe] hover:border-[#d946ef]"
                  >
                    <input
                      type="color"
                      value={bannerColor}
                      onChange={(e) => setBannerColor(e.target.value)}
                      className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span>Tự chọn</span>
                  </label>
                </div>
              </div>
            </div>
          </section>

          {/* 3. Status & Custom Status */}
          <section className="space-y-4 rounded-2xl border border-purple-500/20 bg-[#1c152b] p-5">
            <h3 className="text-xs font-bold tracking-wider text-[#e879f9] uppercase">
              Trạng thái hoạt động &amp; Trạng thái tùy chỉnh
            </h3>

            <div className="grid grid-cols-2 gap-2.5">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatus(opt.value)}
                  className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition ${
                    status === opt.value
                      ? "border-[#d946ef] bg-[#2e2246] text-white"
                      : "border-purple-500/15 bg-[#161122] text-[#c4b5fd] hover:bg-[#251c38]"
                  }`}
                >
                  <span
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${opt.dotClass}`}
                  />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>

            {/* Custom status editor */}
            <div className="relative space-y-2.5 rounded-xl border border-purple-500/15 bg-[#161122] p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">
                  Trạng thái tùy chỉnh
                </span>
                {(customStatusEmoji || customStatusText) && (
                  <button
                    type="button"
                    title="Xóa nhanh trạng thái tùy chỉnh"
                    onClick={() => {
                      setCustomStatusEmoji("");
                      setCustomStatusText("");
                      setExpiryOption("never");
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[#9a8ec2] hover:bg-[#251c38] hover:text-rose-300"
                  >
                    <X className="h-3 w-3" />
                    <span>Xóa nhanh</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div className="relative">
                  <button
                    type="button"
                    title="Chọn biểu tượng cảm xúc"
                    onClick={() => setShowEmojiPopover((prev) => !prev)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-purple-500/25 bg-[#120d1d] text-base transition hover:border-[#d946ef]"
                  >
                    {customStatusEmoji ? (
                      <span>{customStatusEmoji}</span>
                    ) : (
                      <Smile className="h-4 w-4 text-[#b4a7d6]" />
                    )}
                  </button>

                  {showEmojiPopover && (
                    <div className="absolute top-12 left-0 z-20 grid w-52 grid-cols-6 gap-1 rounded-xl border border-purple-500/30 bg-[#140d23] p-2 shadow-2xl">
                      {QUICK_STATUS_EMOJIS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => {
                            setCustomStatusEmoji(em);
                            setShowEmojiPopover(false);
                          }}
                          className="rounded-lg p-1.5 text-base transition hover:bg-[#251c38]"
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <input
                  type="text"
                  maxLength={128}
                  value={customStatusText}
                  onChange={(e) => setCustomStatusText(e.target.value)}
                  placeholder="Bạn đang chơi gì hoặc làm gì?"
                  className="min-w-0 flex-1 rounded-xl border border-purple-500/20 bg-[#120d1d] px-3.5 py-2 text-sm text-white placeholder-[#6f5f99] outline-none focus:border-[#d946ef]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <label className="text-[11px] font-medium text-[#b4a7d6]">
                  Tự xóa sau:
                </label>
                <select
                  value={expiryOption}
                  onChange={(e) =>
                    setExpiryOption(e.target.value as ExpiryOption)
                  }
                  className="rounded-lg border border-purple-500/25 bg-[#120d1d] px-3 py-1.5 text-xs text-white outline-none focus:border-[#d946ef]"
                >
                  <option value="never">Không xóa</option>
                  <option value="1h">1 giờ</option>
                  <option value="4h">4 giờ</option>
                  <option value="today">Hết hôm nay</option>
                </select>
              </div>
            </div>
          </section>

          {/* 4. Bio */}
          <section className="space-y-2.5 rounded-2xl border border-purple-500/20 bg-[#1c152b] p-5">
            <h3 className="text-xs font-bold tracking-wider text-[#e879f9] uppercase">
              Giới thiệu bản thân (Bio)
            </h3>
            <div className="relative">
              <textarea
                rows={4}
                maxLength={190}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Giới thiệu đôi nét về bạn, tựa game yêu thích hoặc lịch stream..."
                className="w-full resize-none rounded-xl border border-purple-500/20 bg-[#120d1d] px-3.5 py-2.5 pb-6 text-sm text-white placeholder-[#6f5f99] outline-none focus:border-[#d946ef]"
              />
              <span
                className={`pointer-events-none absolute right-3 bottom-2 font-mono text-[11px] ${
                  bio.length >= 180 ? "text-amber-300" : "text-[#9a8ec2]"
                }`}
              >
                {bio.length}/190
              </span>
            </div>
          </section>

          {/* 5. Profile Accent Color */}
          <section className="space-y-3 rounded-2xl border border-purple-500/20 bg-[#1c152b] p-5">
            <h3 className="text-xs font-bold tracking-wider text-[#e879f9] uppercase">
              Màu nhấn thẻ hồ sơ
            </h3>
            <div className="flex flex-wrap items-center gap-2.5">
              {ACCENT_COLOR_PRESETS.map((preset) => {
                const selected =
                  profileAccentColor.toLowerCase() === preset.hex.toLowerCase();
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    title={preset.label}
                    onClick={() => setProfileAccentColor(preset.hex)}
                    style={{ backgroundColor: preset.hex }}
                    className={`flex h-8 w-8 items-center justify-center rounded-full border transition ${
                      selected
                        ? "border-white ring-2 ring-[#f0abfc]"
                        : "border-white/25 hover:scale-105"
                    }`}
                  >
                    {selected && <Check className="h-4 w-4 text-white" />}
                  </button>
                );
              })}

              <label
                title="Chọn màu nhấn tự do"
                className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-purple-500/30 bg-[#120d1d] px-3 text-xs font-medium text-[#ede9fe] hover:border-[#d946ef]"
              >
                <input
                  type="color"
                  value={profileAccentColor}
                  onChange={(e) => setProfileAccentColor(e.target.value)}
                  className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                />
                <span>Tự chọn</span>
              </label>
            </div>
          </section>
        </div>

        {/* Right Sticky Live Preview Column */}
        <div className="lg:sticky lg:top-0">
          <div className="mb-2 text-[11px] font-bold tracking-wider text-[#9a8ec2] uppercase">
            Xem trước trực tiếp
          </div>
          <UserProfileCard
            profile={previewProfile}
            roles={SAMPLE_ROLE_BADGES}
            isPreview
          />
        </div>
      </div>

      {/* Floating Unsaved Changes Bar */}
      {isDirty && (
        <div className="sticky bottom-3 z-30 mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#d946ef]/45 bg-[#140d23] px-4 py-3 shadow-2xl">
          <span className="text-xs font-semibold text-[#ede9fe]">
            Bạn có thay đổi chưa được lưu!
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={syncDraftFromUser}
              className="rounded-xl px-3.5 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
            >
              Đặt lại
            </button>
            <button
              type="button"
              disabled={saving || uploadingAvatar || uploadingBanner}
              onClick={() => void handleSave()}
              className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Lưu thay đổi</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
