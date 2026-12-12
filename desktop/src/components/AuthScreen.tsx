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
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import type { QrStatus } from "../types/api";
import { Avatar } from "./Avatar";

interface AuthScreenProps {
  pendingQrNotice?: boolean;
}

interface AuthFieldErrors {
  identifier?: string;
  username?: string;
  email?: string;
  password?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function AuthScreen({ pendingQrNotice = false }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});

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
        formatVietnameseError(err, "Không thể tạo mã QR lúc này."),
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

  const validateForm = (): boolean => {
    const next: AuthFieldErrors = {};

    if (mode === "login") {
      if (!identifier.trim()) {
        next.identifier = "Vui lòng nhập email hoặc tên đăng nhập.";
      }
      if (!password || password.length < 6) {
        next.password = "Vui lòng nhập mật khẩu (tối thiểu 6 ký tự).";
      }
    } else {
      const trimmedUser = username.trim();
      if (
        trimmedUser.length < 3 ||
        trimmedUser.length > 24 ||
        /\s/.test(trimmedUser)
      ) {
        next.username =
          "Vui lòng nhập tên đăng nhập (từ 3–24 ký tự, không dấu cách).";
      }
      const trimmedEmail = email.trim();
      if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
        next.email = "Địa chỉ email không hợp lệ.";
      }
      if (!password || password.length < 6) {
        next.password = "Vui lòng nhập mật khẩu (tối thiểu 6 ký tự).";
      }
    }

    setFieldErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearError();
    if (!validateForm()) return;

    if (mode === "login") {
      await login(identifier.trim(), password);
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
    setFieldErrors({});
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
                <div className="absolute -inset-1.5 rounded-2xl bg-[#c044f0]/40 blur-md" />
                <img
                  src="/zephord-logo.png"
                  alt="Zephord Logo"
                  className="relative h-12 w-12 rounded-2xl border border-white/15 object-cover shadow-lg"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-extrabold tracking-[0.22em] text-[#e879f9]">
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
              <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-[#b545f0]/45 bg-[#b545f0]/15 px-3.5 py-2.5 text-xs text-[#dbdee1]">
                <QrCode className="h-4 w-4 shrink-0 text-[#e879f9]" />
                <span>
                  Đăng nhập để hoàn tất xác nhận mã QR trên máy tính.
                </span>
              </div>
            )}

            <div className="mb-5 grid grid-cols-2 rounded-xl border border-white/5 bg-[#0f1018]/85 p-1">
              <button
                type="button"
                onClick={() => switchMode("login")}
                className={`rounded-lg py-1.5 text-sm font-semibold transition ${
                  mode === "login"
                    ? "btn-accent-gradient text-white"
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
                    ? "btn-accent-gradient text-white"
                    : "text-[#949ba4] hover:text-white"
                }`}
              >
                Đăng ký
              </button>
            </div>

            {error && (
              <div className="mb-4 rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
              {mode === "login" ? (
                <div>
                  <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                    Email hoặc Tên đăng nhập
                  </label>
                  <input
                    type="text"
                    value={identifier}
                    onChange={(e) => {
                      setIdentifier(e.target.value);
                      if (fieldErrors.identifier) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          identifier: undefined,
                        }));
                      }
                    }}
                    placeholder="hisame hoặc hisame@example.com"
                    className={`w-full rounded-xl border bg-[#0e1017]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition ${
                      fieldErrors.identifier
                        ? "border-rose-500/80 focus:border-rose-500 focus:shadow-[0_0_0_3px_rgba(244,63,94,0.2)]"
                        : "border-white/10 focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                    }`}
                  />
                  {fieldErrors.identifier && (
                    <p className="mt-1 text-xs text-rose-400">
                      {fieldErrors.identifier}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                        Tên đăng nhập
                      </label>
                      <input
                        type="text"
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          if (fieldErrors.username) {
                            setFieldErrors((prev) => ({
                              ...prev,
                              username: undefined,
                            }));
                          }
                        }}
                        placeholder="ten_cua_ban"
                        className={`w-full rounded-xl border bg-[#0e1017]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition ${
                          fieldErrors.username
                            ? "border-rose-500/80 focus:border-rose-500 focus:shadow-[0_0_0_3px_rgba(244,63,94,0.2)]"
                            : "border-white/10 focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                        }`}
                      />
                      {fieldErrors.username && (
                        <p className="mt-1 text-xs text-rose-400">
                          {fieldErrors.username}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                        Tên hiển thị
                      </label>
                      <input
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Tên của bạn (Tùy chọn)"
                        className="w-full rounded-xl border border-white/10 bg-[#0e1017]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Email
                    </label>
                    <input
                      type="text"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (fieldErrors.email) {
                          setFieldErrors((prev) => ({
                            ...prev,
                            email: undefined,
                          }));
                        }
                      }}
                      placeholder="ban@example.com"
                      className={`w-full rounded-xl border bg-[#0e1017]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition ${
                        fieldErrors.email
                          ? "border-rose-500/80 focus:border-rose-500 focus:shadow-[0_0_0_3px_rgba(244,63,94,0.2)]"
                          : "border-white/10 focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                      }`}
                    />
                    {fieldErrors.email && (
                      <p className="mt-1 text-xs text-rose-400">
                        {fieldErrors.email}
                      </p>
                    )}
                  </div>
                </>
              )}

              <div>
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                  Mật khẩu
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          password: undefined,
                        }));
                      }
                    }}
                    placeholder="••••••••"
                    className={`w-full rounded-xl border bg-[#0e1017]/85 py-2.5 pr-10 pl-3.5 text-sm text-white placeholder-[#6d6f78] outline-none transition ${
                      fieldErrors.password
                        ? "border-rose-500/80 focus:border-rose-500 focus:shadow-[0_0_0_3px_rgba(244,63,94,0.2)]"
                        : "border-white/10 focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                    }`}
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
                {fieldErrors.password && (
                  <p className="mt-1 text-xs text-rose-400">
                    {fieldErrors.password}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="btn-accent-gradient mt-2 flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {mode === "login" ? "Đăng nhập" : "Tạo tài khoản"}
              </button>
            </form>

            {mode === "register" && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2 border-t border-white/10 pt-4 text-[11px] text-[#b5bac1]">
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1">
                  <Sparkles className="h-3 w-3 text-[#e879f9]" />
                  Stream 1080p 120fps
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1">
                  <Zap className="h-3 w-3 text-[#c95cf7]" />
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
                    <Loader2 className="h-6 w-6 animate-spin text-[#b545f0]" />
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
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#0f1018]/92 p-4 text-center">
                    <span className="text-xs font-semibold text-[#dbdee1]">
                      {qrStatus === "cancelled"
                        ? "Mã QR đã bị hủy"
                        : qrError || "Mã QR đã hết hạn"}
                    </span>
                    <button
                      type="button"
                      onClick={() => void initQrSession()}
                      className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Tạo mã QR mới
                    </button>
                  </div>
                )}

                {qrStatus === "approved" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0f1018]/92 p-4 text-center text-[#23a55a]">
                    <CheckCircle2 className="h-8 w-8" />
                    <span className="text-xs font-semibold text-white">
                      Đang đăng nhập...
                    </span>
                  </div>
                )}
              </div>

              {qrStatus === "scanned" && scannedUser ? (
                <div className="mt-4 flex w-full flex-col items-center gap-2 rounded-xl border border-[#b545f0]/45 bg-[#b545f0]/15 px-3 py-2.5">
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
                    <Smartphone className="h-4 w-4 text-[#e879f9]" />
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
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[#e879f9] transition hover:bg-white/10"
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
