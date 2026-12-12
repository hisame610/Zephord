import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Zap,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { api, WEB_BASE_URL } from "../lib/api";
import { useAuthStore } from "../stores/authStore";
import type { QrStatus } from "../types/api";
import { Avatar } from "./Avatar";

interface AuthScreenProps {
  pendingQrNotice?: boolean;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function AuthScreen({ pendingQrNotice = false }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [qrTicket, setQrTicket] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<QrStatus | "loading">("loading");
  const [qrSecondsLeft, setQrSecondsLeft] = useState(120);
  const [scannedUser, setScannedUser] = useState<{
    username: string;
    avatarUrl: string | null;
  } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const completeAuth = useAuthStore((s) => s.completeAuth);
  const isSubmitting = useAuthStore((s) => s.isSubmitting);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);

  const showQrColumn = mode === "login" && !pendingQrNotice;

  const initQrSession = useCallback(async () => {
    setQrStatus("loading");
    setQrError(null);
    setScannedUser(null);
    try {
      const res = await api.initQrLogin();
      setQrTicket(res.ticket);
      setQrSecondsLeft(res.expires_in);
      setQrStatus("pending");
    } catch (err) {
      setQrTicket(null);
      setQrStatus("expired");
      setQrError(
        err instanceof Error ? err.message : "Không thể tạo mã QR lúc này.",
      );
    }
  }, []);

  useEffect(() => {
    if (!showQrColumn) {
      return;
    }
    void initQrSession();
  }, [showQrColumn, initQrSession]);

  useEffect(() => {
    if (
      !showQrColumn ||
      !qrTicket ||
      (qrStatus !== "pending" && qrStatus !== "scanned")
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setQrSecondsLeft((prev) => {
        if (prev <= 1) {
          setQrStatus("expired");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [showQrColumn, qrTicket, qrStatus]);

  useEffect(() => {
    if (
      !showQrColumn ||
      !qrTicket ||
      (qrStatus !== "pending" && qrStatus !== "scanned")
    ) {
      return;
    }

    let active = true;
    const poll = async () => {
      try {
        const res = await api.getQrLoginStatus(qrTicket);
        if (!active) return;

        if (res.status === "expired" || res.status === "cancelled") {
          setQrStatus(res.status);
          return;
        }

        if (res.status === "scanned") {
          setQrStatus("scanned");
          setScannedUser({
            username: res.scanned_username || "Người dùng Zephord",
            avatarUrl: res.scanned_avatar_url ?? null,
          });
          return;
        }

        if (res.status === "approved") {
          setQrStatus("approved");
          if (res.auth) {
            completeAuth(res.auth);
          }
        }
      } catch {
        // Ignore transient network failures during QR status polling
      }
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [showQrColumn, qrTicket, qrStatus, completeAuth]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode === "login") {
      await login(email.trim(), password);
    } else {
      await register({
        username: username.trim(),
        email: email.trim(),
        password,
        display_name: displayName.trim() || undefined,
      });
    }
  };

  const switchMode = (nextMode: "login" | "register") => {
    clearError();
    setMode(nextMode);
  };

  const qrValue = qrTicket ? `${WEB_BASE_URL}/?qr=${qrTicket}` : "";
  const isQrExpired =
    qrStatus === "expired" || qrStatus === "cancelled" || qrSecondsLeft <= 0;

  return (
    <div className="auth-aurora-bg flex h-full w-full items-center justify-center overflow-y-auto p-4 sm:p-6">
      <div
        className={`auth-glass-card w-full rounded-2xl p-6 transition-all sm:p-8 ${
          showQrColumn ? "max-w-[780px]" : "max-w-[460px]"
        }`}
      >
        <div
          className={
            showQrColumn
              ? "grid grid-cols-1 gap-8 md:grid-cols-[1.15fr_0.85fr] md:items-center"
              : "flex flex-col"
          }
        >
          {/* Left Column: Brand + Login/Register Form */}
          <div className="min-w-0">
            <div className="mb-5 flex items-center gap-3.5">
              <div className="relative shrink-0">
                <div className="absolute -inset-1.5 rounded-2xl bg-[#5865f2]/35 blur-md" />
                <img
                  src="/zephord-logo.png"
                  alt="Zephord Logo"
                  className="relative h-12 w-12 rounded-2xl border border-white/15 object-cover shadow-lg"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-extrabold tracking-[0.22em] text-[#94a3ff]">
                  ZEPHORD
                </div>
                <h1 className="truncate text-xl font-bold text-white">
                  {mode === "login"
                    ? "Chào mừng trở lại!"
                    : "Tạo tài khoản mới"}
                </h1>
                <p className="text-xs text-[#b5bac1]">
                  {mode === "login"
                    ? "Trò chuyện & voice siêu nhẹ, stream mượt không giới hạn."
                    : "Tham gia cùng bạn bè trên Zephord chỉ trong vài giây."}
                </p>
              </div>
            </div>

            {pendingQrNotice && (
              <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-[#5865f2]/40 bg-[#5865f2]/15 px-3.5 py-2.5 text-xs text-[#dbdee1]">
                <QrCode className="h-4 w-4 shrink-0 text-[#94a3ff]" />
                <span>
                  Đăng nhập để hoàn tất xác nhận mã QR trên máy tính.
                </span>
              </div>
            )}

            <div className="mb-5 grid grid-cols-2 rounded-xl border border-white/5 bg-[#0f1117]/80 p-1">
              <button
                type="button"
                onClick={() => switchMode("login")}
                className={`rounded-lg py-1.5 text-sm font-semibold transition ${
                  mode === "login"
                    ? "bg-[#5865f2] text-white shadow-md"
                    : "text-[#949ba4] hover:text-white"
                }`}
              >
                Đăng nhập
              </button>
              <button
                type="button"
                onClick={() => switchMode("register")}
                className={`rounded-lg py-1.5 text-sm font-semibold transition ${
                  mode === "register"
                    ? "bg-[#5865f2] text-white shadow-md"
                    : "text-[#949ba4] hover:text-white"
                }`}
              >
                Đăng ký
              </button>
            </div>

            {error && (
              <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {mode === "register" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Tên đăng nhập
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      maxLength={32}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="alice"
                      className="w-full rounded-xl border border-white/10 bg-[#0e1016]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#5865f2] focus:shadow-[0_0_0_3px_rgba(88,101,242,0.22)]"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Tên hiển thị
                    </label>
                    <input
                      type="text"
                      maxLength={64}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Alice (Tùy chọn)"
                      className="w-full rounded-xl border border-white/10 bg-[#0e1016]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#5865f2] focus:shadow-[0_0_0_3px_rgba(88,101,242,0.22)]"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alice@example.com"
                  className="w-full rounded-xl border border-white/10 bg-[#0e1016]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#5865f2] focus:shadow-[0_0_0_3px_rgba(88,101,242,0.22)]"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                  Mật khẩu
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={mode === "register" ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-white/10 bg-[#0e1016]/85 py-2.5 pr-10 pl-3.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#5865f2] focus:shadow-[0_0_0_3px_rgba(88,101,242,0.22)]"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((prev) => !prev)}
                    title={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[#949ba4] transition hover:text-white"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-[#5865f2] py-2.5 text-sm font-semibold text-white shadow-lg shadow-[#5865f2]/25 transition hover:bg-[#4752c4] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {mode === "login" ? "Đăng nhập" : "Tạo tài khoản"}
              </button>
            </form>

            {mode === "register" && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2 border-t border-white/10 pt-4 text-[11px] text-[#b5bac1]">
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1">
                  <Sparkles className="h-3 w-3 text-[#94a3ff]" />
                  Stream 1080p 120fps
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1">
                  <Zap className="h-3 w-3 text-cyan-400" />
                  Soundboard & Gaming Mode
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1">
                  <ShieldCheck className="h-3 w-3 text-[#23a55a]" />
                  Siêu nhẹ RAM/CPU
                </span>
              </div>
            )}
          </div>

          {/* Right Column: QR Login */}
          {showQrColumn && (
            <div className="flex flex-col items-center border-t border-white/10 pt-6 text-center md:border-t-0 md:border-l md:pt-0 md:pl-8">
              <div className="relative flex h-[196px] w-[196px] items-center justify-center overflow-hidden rounded-2xl bg-white p-3.5 shadow-xl">
                {qrStatus === "loading" && !qrValue ? (
                  <div className="flex flex-col items-center gap-2 text-xs text-[#4e5058]">
                    <Loader2 className="h-6 w-6 animate-spin text-[#5865f2]" />
                    <span>Đang tạo mã QR...</span>
                  </div>
                ) : qrValue ? (
                  <QRCodeSVG
                    value={qrValue}
                    size={168}
                    level="M"
                    bgColor="#ffffff"
                    fgColor="#111216"
                    imageSettings={{
                      src: "/zephord-logo.png",
                      width: 34,
                      height: 34,
                      excavate: true,
                    }}
                  />
                ) : null}

                {isQrExpired && qrStatus !== "loading" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#0f1117]/90 p-4 text-center">
                    <span className="text-xs font-semibold text-[#dbdee1]">
                      {qrStatus === "cancelled"
                        ? "Mã QR đã bị hủy"
                        : qrError || "Mã QR đã hết hạn"}
                    </span>
                    <button
                      type="button"
                      onClick={() => void initQrSession()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-[#4752c4]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Tạo mã QR mới
                    </button>
                  </div>
                )}

                {qrStatus === "approved" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0f1117]/90 p-4 text-center text-[#23a55a]">
                    <CheckCircle2 className="h-8 w-8" />
                    <span className="text-xs font-semibold text-white">
                      Đang đăng nhập...
                    </span>
                  </div>
                )}
              </div>

              {qrStatus === "scanned" && scannedUser ? (
                <div className="mt-4 flex w-full flex-col items-center gap-2 rounded-xl border border-[#5865f2]/40 bg-[#5865f2]/15 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Avatar
                      name={scannedUser.username}
                      avatarUrl={scannedUser.avatarUrl}
                      size="sm"
                    />
                    <span className="max-w-[180px] truncate text-xs font-bold text-white">
                      @{scannedUser.username}
                    </span>
                  </div>
                  <p className="text-[11px] leading-snug text-[#dbdee1]">
                    Đã quét bởi <strong>@{scannedUser.username}</strong> — Hãy bấm{" "}
                    <strong className="text-white">Xác nhận</strong> trên điện thoại
                  </p>
                </div>
              ) : (
                <div className="mt-4 space-y-1.5">
                  <div className="flex items-center justify-center gap-1.5 text-sm font-bold text-white">
                    <Smartphone className="h-4 w-4 text-[#94a3ff]" />
                    <span>Đăng nhập bằng mã QR</span>
                  </div>
                  <p className="max-w-[240px] text-xs leading-relaxed text-[#b5bac1]">
                    Quét mã bằng điện thoại hoặc mở liên kết trên trình duyệt đã đăng nhập Zephord.
                  </p>
                </div>
              )}

              <div className="mt-3 flex items-center gap-2 text-[11px] text-[#949ba4]">
                <span>
                  Hiệu lực:{" "}
                  <strong className="font-mono text-[#dbdee1]">
                    {formatCountdown(qrSecondsLeft)}
                  </strong>
                </span>
                {!isQrExpired && (
                  <button
                    type="button"
                    onClick={() => void initQrSession()}
                    title="Làm mới mã QR"
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[#94a3ff] transition hover:bg-white/10"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Làm mới
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
