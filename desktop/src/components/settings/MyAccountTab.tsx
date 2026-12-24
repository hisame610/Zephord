import { FormEvent, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Pencil,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { formatVietnameseError } from "../../lib/errorMessages";
import { useAuthStore } from "../../stores/authStore";
import { Avatar } from "../Avatar";
import { formatJoinDateVi } from "../UserProfileCard";

interface MyAccountTabProps {
  onSwitchToProfile: () => void;
  onCloseSettings?: () => void;
}

function maskEmail(email: string): string {
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return email;
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex);
  const visibleCount = Math.min(3, Math.max(1, Math.floor(local.length / 2)));
  const visible = local.slice(0, visibleCount);
  const hiddenLen = Math.max(4, Math.min(8, local.length - visibleCount + 3));
  return `${visible}${"•".repeat(hiddenLen)}${domain}`;
}

function evaluatePasswordStrength(pw: string): {
  label: "Yếu" | "Trung bình" | "Mạnh";
  percent: number;
  barClass: string;
  textClass: string;
} {
  if (!pw) {
    return {
      label: "Yếu",
      percent: 0,
      barClass: "bg-rose-500",
      textClass: "text-rose-400",
    };
  }
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;

  if (pw.length < 8 || score <= 2) {
    return {
      label: "Yếu",
      percent: 33,
      barClass: "bg-rose-500",
      textClass: "text-rose-400",
    };
  }
  if (score <= 3) {
    return {
      label: "Trung bình",
      percent: 66,
      barClass: "bg-amber-400",
      textClass: "text-amber-300",
    };
  }
  return {
    label: "Mạnh",
    percent: 100,
    barClass: "bg-[#23a55a]",
    textClass: "text-[#23a55a]",
  };
}

export function MyAccountTab({
  onSwitchToProfile,
  onCloseSettings,
}: MyAccountTabProps) {
  const user = useAuthStore((s) => s.user);
  const changePassword = useAuthStore((s) => s.changePassword);
  const changeUsername = useAuthStore((s) => s.changeUsername);
  const deleteAccount = useAuthStore((s) => s.deleteAccount);

  const [showEmail, setShowEmail] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  // Sub-modals
  const [usernameModalOpen, setUsernameModalOpen] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  const [usernamePassword, setUsernamePassword] = useState("");
  const [showUsernamePassword, setShowUsernamePassword] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [savingUsername, setSavingUsername] = useState(false);

  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteUsernameInput, setDeleteUsernameInput] = useState("");
  const [deletePasswordInput, setDeletePasswordInput] = useState("");
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const anySubModalOpen =
    usernameModalOpen || passwordModalOpen || deleteModalOpen;

  useEffect(() => {
    if (!anySubModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setUsernameModalOpen(false);
        setPasswordModalOpen(false);
        setDeleteModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [anySubModalOpen]);

  if (!user) return null;

  const displayName = (user.display_name || "").trim() || user.username;
  const bannerColor = user.banner_color || "#2b1848";
  const passwordStrength = evaluatePasswordStrength(newPassword);

  const flashSuccess = (msg: string) => {
    setSuccessNotice(msg);
    window.setTimeout(() => {
      setSuccessNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(user.id);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const openUsernameModal = () => {
    setNewUsername(user.username);
    setUsernamePassword("");
    setUsernameError(null);
    setUsernameModalOpen(true);
  };

  const handleSubmitUsername = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newUsername.trim();
    if (!/^[a-z0-9_.]{3,24}$/.test(cleaned)) {
      setUsernameError(
        "Tên đăng nhập phải từ 3–24 ký tự gồm chữ thường (a-z), số (0-9), _ hoặc dấu chấm (.).",
      );
      return;
    }
    if (!usernamePassword) {
      setUsernameError("Vui lòng nhập mật khẩu hiện tại để xác nhận.");
      return;
    }

    setSavingUsername(true);
    setUsernameError(null);
    try {
      await changeUsername({
        new_username: cleaned,
        current_password: usernamePassword,
      });
      setUsernameModalOpen(false);
      flashSuccess("Đã cập nhật tên đăng nhập thành công.");
    } catch (err) {
      setUsernameError(
        formatVietnameseError(err, "Không thể đổi tên đăng nhập."),
      );
    } finally {
      setSavingUsername(false);
    }
  };

  const openPasswordModal = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setShowCurrentPassword(false);
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setPasswordError(null);
    setPasswordModalOpen(true);
  };

  const handleSubmitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      setPasswordError("Vui lòng nhập mật khẩu hiện tại.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("Mật khẩu mới phải có ít nhất 8 ký tự.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Xác nhận mật khẩu mới không khớp.");
      return;
    }

    setSavingPassword(true);
    setPasswordError(null);
    try {
      const msg = await changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setPasswordModalOpen(false);
      flashSuccess(msg || "Đã đổi mật khẩu thành công.");
    } catch (err) {
      setPasswordError(formatVietnameseError(err, "Đổi mật khẩu thất bại."));
    } finally {
      setSavingPassword(false);
    }
  };

  const openDeleteModal = () => {
    setDeleteUsernameInput("");
    setDeletePasswordInput("");
    setDeleteError(null);
    setDeleteModalOpen(true);
  };

  const canConfirmDelete =
    deleteUsernameInput.trim() === user.username &&
    deletePasswordInput.length > 0 &&
    !deletingAccount;

  const handleSubmitDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (!canConfirmDelete) {
      setDeleteError(
        "Vui lòng nhập chính xác tên đăng nhập và mật khẩu hiện tại.",
      );
      return;
    }

    setDeletingAccount(true);
    setDeleteError(null);
    try {
      await deleteAccount({
        current_password: deletePasswordInput,
        confirm_username: deleteUsernameInput.trim(),
      });
      setDeleteModalOpen(false);
      setUsernameModalOpen(false);
      setPasswordModalOpen(false);
      onCloseSettings?.();
    } catch (err) {
      setDeleteError(
        formatVietnameseError(
          err,
          "Không thể xóa tài khoản lúc này. Vui lòng kiểm tra lại.",
        ),
      );
      setDeletingAccount(false);
    }
  };

  return (
    <div className="space-y-6">
      {successNotice && (
        <div className="flex items-center gap-2 rounded-xl border border-[#23a55a]/40 bg-[#23a55a]/15 px-4 py-2.5 text-xs font-medium text-[#4ade80]">
          <Check className="h-4 w-4 shrink-0" />
          <span>{successNotice}</span>
        </div>
      )}

      {/* Account Overview Card */}
      <section className="overflow-hidden rounded-2xl border border-purple-500/20 bg-[#1c152b]">
        <div
          className="h-24 w-full"
          style={{
            backgroundColor: bannerColor,
            backgroundImage: user.banner_url
              ? `url("${user.banner_url}")`
              : `linear-gradient(135deg, ${bannerColor} 0%, #160c28 100%)`,
            backgroundSize: "cover",
            backgroundPosition: "center",
          }}
        />

        <div className="px-5 pb-5">
          <div className="-mt-8 flex flex-wrap items-end justify-between gap-4">
            <div className="flex items-end gap-3.5">
              <div className="rounded-full bg-[#1c152b] p-1">
                <Avatar
                  name={displayName}
                  avatarUrl={user.avatar_url}
                  size="lg"
                  status={user.status}
                  ringOffsetClass="ring-offset-[#1c152b]"
                />
              </div>
              <div className="pb-1">
                <div className="text-lg font-extrabold text-white">
                  {displayName}
                </div>
                <div className="text-xs font-medium text-[#b4a7d6]">
                  @{user.username}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onSwitchToProfile}
              className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white transition hover:brightness-110"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Chỉnh sửa hồ sơ</span>
            </button>
          </div>

          {/* Identity Info Block */}
          <div className="mt-5 divide-y divide-purple-500/15 rounded-xl border border-purple-500/15 bg-[#161122] px-4">
            {/* Display Name */}
            <div className="flex items-center justify-between gap-4 py-3.5">
              <div className="min-w-0">
                <div className="text-[11px] font-bold tracking-wider text-[#9a8ec2] uppercase">
                  Tên hiển thị
                </div>
                <div className="mt-0.5 truncate text-sm font-semibold text-white">
                  {user.display_name?.trim() || "Chưa đặt (đang dùng tên đăng nhập)"}
                </div>
              </div>
              <button
                type="button"
                onClick={onSwitchToProfile}
                className="shrink-0 rounded-lg bg-[#251c38] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#342750] hover:text-white"
              >
                Chỉnh sửa
              </button>
            </div>

            {/* Username */}
            <div className="flex items-center justify-between gap-4 py-3.5">
              <div className="min-w-0">
                <div className="text-[11px] font-bold tracking-wider text-[#9a8ec2] uppercase">
                  Tên đăng nhập
                </div>
                <div className="mt-0.5 truncate font-mono text-sm font-semibold text-white">
                  @{user.username}
                </div>
              </div>
              <button
                type="button"
                onClick={openUsernameModal}
                className="shrink-0 rounded-lg bg-[#251c38] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#342750] hover:text-white"
              >
                Chỉnh sửa
              </button>
            </div>

            {/* Email (masked by default) */}
            <div className="flex items-center justify-between gap-4 py-3.5">
              <div className="min-w-0">
                <div className="text-[11px] font-bold tracking-wider text-[#9a8ec2] uppercase">
                  Email
                </div>
                <div className="mt-0.5 truncate text-sm font-medium text-[#ede9fe]">
                  {showEmail ? user.email : maskEmail(user.email)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowEmail((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#251c38] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#342750] hover:text-white"
              >
                {showEmail ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5" />
                    <span>Ẩn</span>
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" />
                    <span>Hiện</span>
                  </>
                )}
              </button>
            </div>

            {/* User ID & Join Date */}
            <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
              <div className="min-w-0">
                <div className="text-[11px] font-bold tracking-wider text-[#9a8ec2] uppercase">
                  ID người dùng &amp; Ngày tham gia
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#d8ccf0]">
                  <span>
                    Tham gia ngày{" "}
                    <strong className="text-white">
                      {formatJoinDateVi(user.created_at)}
                    </strong>
                  </span>
                  <span className="text-[#6f5f99]">•</span>
                  <span className="truncate font-mono text-[11px] text-[#9a8ec2]">
                    {user.id}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyId()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#251c38] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#342750] hover:text-white"
              >
                {copiedId ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#23a55a]" />
                    <span className="text-[#23a55a]">Đã sao chép</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Sao chép ID</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Password & Security */}
      <section className="rounded-2xl border border-purple-500/20 bg-[#1c152b] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-[#251c38] p-2.5 text-[#e879f9]">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">
                Mật khẩu &amp; Bảo mật
              </h3>
              <p className="mt-0.5 text-xs text-[#b4a7d6]">
                Thay đổi mật khẩu định kỳ để giữ an toàn cho tài khoản Zephord của bạn.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={openPasswordModal}
            className="btn-accent-gradient rounded-xl px-4 py-2 text-xs font-bold text-white transition hover:brightness-110"
          >
            Đổi mật khẩu
          </button>
        </div>
      </section>

      {/* Danger Zone */}
      <section className="rounded-2xl border border-rose-500/35 bg-rose-950/20 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-rose-500/15 p-2.5 text-rose-400">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div className="max-w-lg">
              <h3 className="text-sm font-bold text-rose-300">
                Vùng nguy hiểm — Xóa tài khoản
              </h3>
              <p className="mt-0.5 text-xs leading-relaxed text-rose-200/80">
                Thao tác này sẽ xóa vĩnh viễn tài khoản, tin nhắn và toàn bộ dữ liệu cá nhân của bạn khỏi Zephord và không thể khôi phục.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={openDeleteModal}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/60 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-300 transition hover:bg-rose-600 hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Xóa tài khoản</span>
          </button>
        </div>
      </section>

      {/* Change Username Modal */}
      {usernameModalOpen && (
        <div
          onClick={() => setUsernameModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4"
        >
          <form
            noValidate
            onSubmit={(e) => void handleSubmitUsername(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-purple-500/30 bg-[#161122] p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-white">
                Đổi tên đăng nhập
              </h4>
              <button
                type="button"
                onClick={() => setUsernameModalOpen(false)}
                className="rounded-lg p-1 text-[#9a8ec2] hover:bg-[#251c38] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {usernameError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {usernameError}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Tên đăng nhập mới
              </label>
              <input
                type="text"
                maxLength={24}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value.toLowerCase())}
                placeholder="ten_moi"
                className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#d946ef]"
              />
              <p className="mt-1 text-[11px] text-[#9a8ec2]">
                3–24 ký tự gồm chữ thường (a-z), số (0-9), dấu gạch dưới (_) và dấu chấm (.).
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Mật khẩu hiện tại
              </label>
              <div className="relative">
                <input
                  type={showUsernamePassword ? "text" : "password"}
                  value={usernamePassword}
                  onChange={(e) => setUsernamePassword(e.target.value)}
                  placeholder="Nhập mật khẩu để xác nhận"
                  className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] py-2.5 pr-10 pl-3.5 text-sm text-white outline-none focus:border-[#d946ef]"
                />
                <button
                  type="button"
                  onClick={() => setShowUsernamePassword((prev) => !prev)}
                  aria-label={
                    showUsernamePassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-[#9a8ec2] transition hover:text-white"
                >
                  {showUsernamePassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setUsernameModalOpen(false)}
                className="rounded-xl bg-[#251c38] px-4 py-2 text-xs font-semibold text-[#d8ccf0] hover:text-white"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={savingUsername}
                className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                {savingUsername && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Lưu tên đăng nhập</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Change Password Modal */}
      {passwordModalOpen && (
        <div
          onClick={() => setPasswordModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4"
        >
          <form
            noValidate
            onSubmit={(e) => void handleSubmitPassword(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-purple-500/30 bg-[#161122] p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-white">Đổi mật khẩu</h4>
              <button
                type="button"
                onClick={() => setPasswordModalOpen(false)}
                className="rounded-lg p-1 text-[#9a8ec2] hover:bg-[#251c38] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {passwordError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {passwordError}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Mật khẩu hiện tại
              </label>
              <div className="relative">
                <input
                  type={showCurrentPassword ? "text" : "password"}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Nhập mật khẩu hiện tại"
                  className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] py-2.5 pr-10 pl-3.5 text-sm text-white outline-none focus:border-[#d946ef]"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowCurrentPassword((prev) => !prev)}
                  title={showCurrentPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[#9a8ec2] transition hover:text-white"
                >
                  {showCurrentPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Mật khẩu mới
              </label>
              <div className="relative">
                <input
                  type={showNewPassword ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Tối thiểu 8 ký tự"
                  className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] py-2.5 pr-10 pl-3.5 text-sm text-white outline-none focus:border-[#d946ef]"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowNewPassword((prev) => !prev)}
                  title={showNewPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[#9a8ec2] transition hover:text-white"
                >
                  {showNewPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {newPassword.length > 0 && (
                <div className="mt-2 space-y-1">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#251c38]">
                    <div
                      className={`h-full transition-all ${passwordStrength.barClass}`}
                      style={{ width: `${passwordStrength.percent}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#9a8ec2]">Độ mạnh mật khẩu:</span>
                    <span className={`font-bold ${passwordStrength.textClass}`}>
                      {passwordStrength.label}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Xác nhận mật khẩu mới
              </label>
              <div className="relative">
                <input
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Nhập lại mật khẩu mới"
                  className="w-full rounded-xl border border-purple-500/20 bg-[#120d1d] py-2.5 pr-10 pl-3.5 text-sm text-white outline-none focus:border-[#d946ef]"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  title={showConfirmPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[#9a8ec2] transition hover:text-white"
                >
                  {showConfirmPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPasswordModalOpen(false)}
                className="rounded-xl bg-[#251c38] px-4 py-2 text-xs font-semibold text-[#d8ccf0] hover:text-white"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={savingPassword}
                className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                {savingPassword && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Xác nhận đổi mật khẩu</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Account Modal */}
      {deleteModalOpen && (
        <div
          onClick={() => setDeleteModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
        >
          <form
            noValidate
            onSubmit={(e) => void handleSubmitDelete(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-rose-500/40 bg-[#161122] p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
                <h4 className="text-base font-bold text-white">
                  Xác nhận xóa tài khoản
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                className="rounded-lg p-1 text-[#9a8ec2] hover:bg-[#251c38] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-rose-200/90">
              Sau khi xóa, bạn không thể khôi phục tài khoản{" "}
              <strong className="text-white">@{user.username}</strong>. Nếu bạn đang sở hữu máy chủ nào, hãy xóa hoặc chuyển quyền sở hữu máy chủ đó trước.
            </p>

            {deleteError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {deleteError}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Nhập tên đăng nhập ({user.username})
              </label>
              <input
                type="text"
                value={deleteUsernameInput}
                onChange={(e) => setDeleteUsernameInput(e.target.value)}
                placeholder={user.username}
                className="w-full rounded-xl border border-rose-500/30 bg-[#120d1d] px-3.5 py-2.5 text-sm text-white outline-none focus:border-rose-500"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold tracking-wider text-[#c4b5fd] uppercase">
                Mật khẩu hiện tại
              </label>
              <div className="relative">
                <input
                  type={showDeletePassword ? "text" : "password"}
                  value={deletePasswordInput}
                  onChange={(e) => setDeletePasswordInput(e.target.value)}
                  placeholder="Nhập mật khẩu để xác nhận xóa"
                  className="w-full rounded-xl border border-rose-500/30 bg-[#120d1d] py-2.5 pr-10 pl-3.5 text-sm text-white outline-none focus:border-rose-500"
                />
                <button
                  type="button"
                  onClick={() => setShowDeletePassword((prev) => !prev)}
                  aria-label={
                    showDeletePassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-[#9a8ec2] transition hover:text-white"
                >
                  {showDeletePassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                className="rounded-xl bg-[#251c38] px-4 py-2 text-xs font-semibold text-[#d8ccf0] hover:text-white"
              >
                Hủy bỏ
              </button>
              <button
                type="submit"
                disabled={!canConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {deletingAccount && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>Xóa vĩnh viễn</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
