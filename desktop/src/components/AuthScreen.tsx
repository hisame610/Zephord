import {
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MailCheck,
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
const USERNAME_PATTERN = /^[a-z0-9_.]{3,24}$/;

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function AuthScreen({ pendingQrNotice = false }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [registerStep, setRegisterStep] = useState<"form" | "otp">("form");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [loginSuccessNotice, setLoginSuccessNotice] = useState<string | null>(
    null,
  );

  const [forgotStep, setForgotStep] = useState<"email" | "reset">("email");
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotOtp, setForgotOtp] = useState("");
  const [forgotNewPassword, setForgotNewPassword] = useState("");
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState("");
  const [showForgotNewPassword, setShowForgotNewPassword] = useState(false);
  const [showForgotConfirmPassword, setShowForgotConfirmPassword] =
    useState(false);
  const [forgotExpiresLeft, setForgotExpiresLeft] = useState(300);
  const [forgotResendLeft, setForgotResendLeft] = useState(45);
  const [forgotSubmitting, setForgotSubmitting] = useState(false);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [forgotNotice, setForgotNotice] = useState<string | null>(null);

  const [otpDigits, setOtpDigits] = useState<string[]>([
    "",
    "",
    "",
    "",
    "",
    "",
  ]);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpExpiresLeft, setOtpExpiresLeft] = useState(300);
  const [otpResendLeft, setOtpResendLeft] = useState(45);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  const [qrTicket, setQrTicket] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<QrStatus | "loading">("loading");
  const [qrSecondsLeft, setQrSecondsLeft] = useState(120);
  const [scannedUser, setScannedUser] = useState<{
    username: string;
    avatarUrl: string | null;
  } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  const login = useAuthStore((s) => s.login);
  const requestRegisterOtp = useAuthStore((s) => s.requestRegisterOtp);
  const verifyRegisterOtp = useAuthStore((s) => s.verifyRegisterOtp);
  const resendRegisterOtp = useAuthStore((s) => s.resendRegisterOtp);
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

  useEffect(() => {
    if (mode !== "register" || registerStep !== "otp") {
      return;
    }
    const timer = window.setInterval(() => {
      setOtpExpiresLeft((prev) => (prev > 0 ? prev - 1 : 0));
      setOtpResendLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mode, registerStep]);

  useEffect(() => {
    if (mode !== "forgot" || forgotStep !== "reset") {
      return;
    }
    const timer = window.setInterval(() => {
      setForgotExpiresLeft((prev) => (prev > 0 ? prev - 1 : 0));
      setForgotResendLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mode, forgotStep]);

  useEffect(() => {
    if (mode === "register" && registerStep === "otp") {
      requestAnimationFrame(() => {
        otpInputRefs.current[0]?.focus();
      });
    }
  }, [mode, registerStep]);

  const validateForm = (): boolean => {
    const next: AuthFieldErrors = {};

    if (mode === "login") {
      if (!identifier.trim()) {
        next.identifier = "Vui lòng nhập email hoặc tên đăng nhập.";
      }
      if (!password) {
        next.password = "Vui lòng nhập mật khẩu.";
      }
    } else if (mode === "register") {
      const normalizedUser = username.trim().toLowerCase();
      if (!USERNAME_PATTERN.test(normalizedUser)) {
        next.username =
          "Tên đăng nhập phải từ 3–24 ký tự, chỉ gồm chữ thường không dấu (a-z), số (0-9), dấu gạch dưới (_) và dấu chấm (.).";
      }
      const trimmedEmail = email.trim();
      if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
        next.email = "Địa chỉ email không hợp lệ.";
      }
      if (!password || password.length < 8) {
        next.password = "Mật khẩu phải có ít nhất 8 ký tự.";
      }
    }

    setFieldErrors(next);
    return Object.keys(next).length === 0;
  };

  const submitOtpCode = useCallback(
    async (code: string) => {
      clearError();
      setOtpError(null);
      if (otpExpiresLeft === 0) {
        setOtpError("Mã xác thực đã hết hạn. Vui lòng bấm \"Gửi lại mã\".");
        return;
      }
      if (code.length !== 6 || !/^\d{6}$/.test(code)) {
        setOtpError("Vui lòng nhập đủ 6 chữ số của mã xác thực.");
        return;
      }
      await verifyRegisterOtp({
        email: email.trim().toLowerCase(),
        code,
      });
    },
    [clearError, email, otpExpiresLeft, verifyRegisterOtp],
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearError();
    if (!validateForm()) return;

    if (mode === "login") {
      await login(identifier.trim(), password);
    } else {
      const res = await requestRegisterOtp({
        username: username.trim(),
        email: email.trim(),
        password,
        display_name: displayName.trim() || undefined,
      });
      if (res) {
        setOtpDigits(["", "", "", "", "", ""]);
        setOtpError(null);
        setOtpNotice(res.message);
        setOtpExpiresLeft(res.expires_in);
        setOtpResendLeft(res.resend_after);
        setRegisterStep("otp");
      }
    }
  };

  const handleOtpSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitOtpCode(otpDigits.join(""));
  };

  const handleOtpDigitChange = (index: number, rawValue: string) => {
    const digitsOnly = rawValue.replace(/\D/g, "");
    setOtpError(null);
    if (error) clearError();

    if (!digitsOnly) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }

    if (digitsOnly.length > 1) {
      const next = [...otpDigits];
      let cursor = index;
      for (const ch of digitsOnly) {
        if (cursor >= 6) break;
        next[cursor] = ch;
        cursor += 1;
      }
      setOtpDigits(next);
      const focusIdx = Math.min(cursor, 5);
      otpInputRefs.current[focusIdx]?.focus();
      const joined = next.join("");
      if (joined.length === 6) {
        void submitOtpCode(joined);
      }
      return;
    }

    const next = [...otpDigits];
    next[index] = digitsOnly;
    setOtpDigits(next);

    if (index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    } else {
      const joined = next.join("");
      if (joined.length === 6) {
        void submitOtpCode(joined);
      }
    }
  };

  const handleOtpKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      if (otpDigits[index]) {
        e.preventDefault();
        setOtpDigits((prev) => {
          const next = [...prev];
          next[index] = "";
          return next;
        });
      } else if (index > 0) {
        e.preventDefault();
        setOtpDigits((prev) => {
          const next = [...prev];
          next[index - 1] = "";
          return next;
        });
        otpInputRefs.current[index - 1]?.focus();
      }
      return;
    }

    if (e.key === "ArrowLeft" && index > 0) {
      e.preventDefault();
      otpInputRefs.current[index - 1]?.focus();
      return;
    }

    if (e.key === "ArrowRight" && index < 5) {
      e.preventDefault();
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;
    setOtpError(null);
    if (error) clearError();

    const next = ["", "", "", "", "", ""];
    for (let i = 0; i < pasted.length; i += 1) {
      next[i] = pasted[i];
    }
    setOtpDigits(next);
    const focusIdx = Math.min(pasted.length - 1, 5);
    otpInputRefs.current[focusIdx]?.focus();

    if (pasted.length === 6) {
      void submitOtpCode(pasted);
    }
  };

  const handleResendOtp = async () => {
    if (otpResendLeft > 0 || isSubmitting) return;
    clearError();
    setOtpError(null);
    const res = await resendRegisterOtp(email.trim());
    if (res) {
      setOtpDigits(["", "", "", "", "", ""]);
      setOtpNotice(res.message);
      setOtpExpiresLeft(res.expires_in);
      setOtpResendLeft(res.resend_after);
      otpInputRefs.current[0]?.focus();
    }
  };

  const switchMode = (nextMode: "login" | "register" | "forgot") => {
    clearError();
    setFieldErrors({});
    setOtpError(null);
    setOtpNotice(null);
    setForgotError(null);
    setForgotNotice(null);
    if (nextMode !== "login") {
      setLoginSuccessNotice(null);
    }
    setRegisterStep("form");
    if (nextMode === "forgot") {
      setForgotStep("email");
      setForgotOtp("");
      setForgotNewPassword("");
      setForgotConfirmPassword("");
      if (identifier.includes("@")) {
        setForgotEmail(identifier.trim());
      }
    }
    setMode(nextMode);
  };

  const handleForgotRequestOtp = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const cleanedEmail = forgotEmail.trim().toLowerCase();
    if (!cleanedEmail || !EMAIL_PATTERN.test(cleanedEmail)) {
      setForgotError("Địa chỉ email không hợp lệ.");
      return;
    }

    setForgotSubmitting(true);
    setForgotError(null);
    try {
      const res = await api.forgotPasswordRequestOtp({ email: cleanedEmail });
      setForgotNotice(res.message);
      setForgotExpiresLeft(res.expires_in);
      setForgotResendLeft(res.resend_after);
      setForgotOtp("");
      setForgotStep("reset");
    } catch (err) {
      setForgotError(
        formatVietnameseError(err, "Không thể gửi mã đặt lại mật khẩu."),
      );
    } finally {
      setForgotSubmitting(false);
    }
  };

  const handleForgotResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setForgotError(null);
    if (forgotExpiresLeft === 0) {
      setForgotError("Mã xác thực đã hết hạn. Vui lòng bấm \"Gửi lại mã\".");
      return;
    }
    const cleanedOtp = forgotOtp.trim();
    if (!/^\d{6}$/.test(cleanedOtp)) {
      setForgotError("Mã xác thực phải gồm đúng 6 chữ số.");
      return;
    }
    if (forgotNewPassword.length < 8) {
      setForgotError("Mật khẩu mới phải có ít nhất 8 ký tự.");
      return;
    }
    if (forgotNewPassword !== forgotConfirmPassword) {
      setForgotError("Xác nhận mật khẩu mới không khớp.");
      return;
    }

    setForgotSubmitting(true);
    try {
      const res = await api.forgotPasswordReset({
        email: forgotEmail.trim().toLowerCase(),
        otp: cleanedOtp,
        new_password: forgotNewPassword,
      });
      setIdentifier(forgotEmail.trim().toLowerCase());
      setPassword("");
      setLoginSuccessNotice(res.message);
      switchMode("login");
    } catch (err) {
      setForgotError(
        formatVietnameseError(err, "Không thể đặt lại mật khẩu."),
      );
    } finally {
      setForgotSubmitting(false);
    }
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
                  src="/zephord-logo.webp"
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
                    : mode === "register"
                      ? "Tạo tài khoản mới"
                      : "Quên mật khẩu"}
                </h1>
                <p className="text-xs text-[#b5bac1]">
                  {mode === "login"
                    ? "Trò chuyện & voice siêu nhẹ, stream mượt không giới hạn."
                    : mode === "register"
                      ? "Tham gia cùng bạn bè trên Zephord chỉ trong vài giây."
                      : "Nhận mã OTP qua email để đặt lại mật khẩu tài khoản."}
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

            {loginSuccessNotice && mode === "login" && (
              <div className="mb-4 rounded-xl border border-[#23a55a]/45 bg-[#23a55a]/15 px-3.5 py-2.5 text-xs text-emerald-200">
                {loginSuccessNotice}
              </div>
            )}

            {error && mode !== "forgot" && (
              <div className="mb-4 rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}

            {mode === "forgot" ? (
              forgotStep === "email" ? (
                <form
                  onSubmit={(e) => void handleForgotRequestOtp(e)}
                  noValidate
                  className="space-y-4"
                >
                  {forgotError && (
                    <div className="rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200">
                      {forgotError}
                    </div>
                  )}

                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Email tài khoản
                    </label>
                    <input
                      type="email"
                      value={forgotEmail}
                      onChange={(e) => {
                        setForgotEmail(e.target.value);
                        if (forgotError) setForgotError(null);
                      }}
                      placeholder="ban@example.com"
                      className="w-full rounded-xl border border-white/10 bg-[#0e1017]/85 px-3.5 py-2.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={forgotSubmitting}
                    className="btn-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {forgotSubmitting && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}
                    Gửi mã OTP
                  </button>

                  <button
                    type="button"
                    disabled={forgotSubmitting}
                    onClick={() => switchMode("login")}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 py-2 text-xs font-medium text-[#b5bac1] transition hover:bg-white/10 hover:text-white disabled:opacity-50"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Quay lại đăng nhập
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={(e) => void handleForgotResetSubmit(e)}
                  noValidate
                  className="space-y-3.5"
                >
                  {forgotNotice && (
                    <div className="rounded-xl border border-[#b545f0]/35 bg-[#b545f0]/12 px-3.5 py-2.5 text-xs leading-relaxed text-[#dbdee1]">
                      {forgotNotice}
                    </div>
                  )}

                  {forgotError && (
                    <div className="rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200">
                      {forgotError}
                    </div>
                  )}

                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Mã OTP (6 chữ số)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={forgotOtp}
                      onChange={(e) => {
                        setForgotOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                        if (forgotError) setForgotError(null);
                      }}
                      placeholder="••••••"
                      className="w-full rounded-xl border border-white/10 bg-[#0e1017]/85 px-3.5 py-2.5 text-center font-mono text-base font-bold tracking-[0.35em] text-white placeholder-[#6d6f78] outline-none transition focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                    />
                  </div>

                  <div className="flex items-center justify-between text-xs text-[#949ba4]">
                    <span>
                      {forgotExpiresLeft > 0 ? (
                        <>
                          Mã hết hạn sau:{" "}
                          <strong className="font-mono text-[#dbdee1]">
                            {formatCountdown(forgotExpiresLeft)}
                          </strong>
                        </>
                      ) : (
                        <span className="text-rose-300">
                          Mã đã hết hạn, vui lòng bấm "Gửi lại mã".
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleForgotRequestOtp()}
                      disabled={forgotResendLeft > 0 || forgotSubmitting}
                      className="font-semibold text-[#e879f9] transition hover:text-[#f0abfc] disabled:cursor-not-allowed disabled:text-[#6d6f78]"
                    >
                      {forgotResendLeft > 0
                        ? `Gửi lại mã (${forgotResendLeft}s)`
                        : "Gửi lại mã"}
                    </button>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Mật khẩu mới
                    </label>
                    <div className="relative">
                      <input
                        type={showForgotNewPassword ? "text" : "password"}
                        value={forgotNewPassword}
                        onChange={(e) => {
                          setForgotNewPassword(e.target.value);
                          if (forgotError) setForgotError(null);
                        }}
                        placeholder="Tối thiểu 8 ký tự"
                        className="w-full rounded-xl border border-white/10 bg-[#0e1017]/85 py-2.5 pr-10 pl-3.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                      />
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => setShowForgotNewPassword((prev) => !prev)}
                        title={
                          showForgotNewPassword
                            ? "Ẩn mật khẩu"
                            : "Hiện mật khẩu"
                        }
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[#949ba4] transition hover:text-white"
                      >
                        {showForgotNewPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                      Xác nhận mật khẩu mới
                    </label>
                    <div className="relative">
                      <input
                        type={showForgotConfirmPassword ? "text" : "password"}
                        value={forgotConfirmPassword}
                        onChange={(e) => {
                          setForgotConfirmPassword(e.target.value);
                          if (forgotError) setForgotError(null);
                        }}
                        placeholder="Nhập lại mật khẩu mới"
                        className="w-full rounded-xl border border-white/10 bg-[#0e1017]/85 py-2.5 pr-10 pl-3.5 text-sm text-white placeholder-[#6d6f78] outline-none transition focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.22)]"
                      />
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() =>
                          setShowForgotConfirmPassword((prev) => !prev)
                        }
                        title={
                          showForgotConfirmPassword
                            ? "Ẩn mật khẩu"
                            : "Hiện mật khẩu"
                        }
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-[#949ba4] transition hover:text-white"
                      >
                        {showForgotConfirmPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={
                      forgotSubmitting ||
                      forgotExpiresLeft === 0 ||
                      forgotOtp.length !== 6
                    }
                    className="btn-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {forgotSubmitting && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}
                    Đặt lại mật khẩu
                  </button>

                  <button
                    type="button"
                    disabled={forgotSubmitting}
                    onClick={() => switchMode("login")}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 py-2 text-xs font-medium text-[#b5bac1] transition hover:bg-white/10 hover:text-white disabled:opacity-50"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Quay lại đăng nhập
                  </button>
                </form>
              )
            ) : mode === "register" && registerStep === "otp" ? (
              <form
                onSubmit={handleOtpSubmit}
                noValidate
                className="space-y-4"
              >
                <div className="rounded-xl border border-[#b545f0]/35 bg-[#b545f0]/12 p-3.5">
                  <div className="flex items-start gap-2.5">
                    <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#e879f9]" />
                    <div className="min-w-0 text-xs leading-relaxed text-[#dbdee1]">
                      <div className="font-semibold text-white">
                        Xác thực email
                      </div>
                      <p className="mt-0.5 leading-relaxed">
                        Chúng tôi đã gửi mã 6 chữ số tới{" "}
                        <span className="inline-block max-w-full break-words">
                          <strong className="text-[#f0abfc]">
                            {email.trim().toLowerCase()}
                          </strong>
                          .
                        </span>
                      </p>
                      {otpNotice && (
                        <p className="mt-1 text-[11px] text-[#b5bac1]">
                          {otpNotice}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-center text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                    Nhập mã OTP (6 chữ số)
                  </label>
                  <div className="flex items-center justify-center gap-2">
                    {otpDigits.map((digit, index) => (
                      <input
                        key={index}
                        ref={(el) => {
                          otpInputRefs.current[index] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={1}
                        value={digit}
                        onChange={(e) =>
                          handleOtpDigitChange(index, e.target.value)
                        }
                        onKeyDown={(e) => handleOtpKeyDown(index, e)}
                        onPaste={handleOtpPaste}
                        disabled={isSubmitting}
                        aria-label={`Chữ số OTP thứ ${index + 1}`}
                        className={`h-12 w-11 rounded-xl border bg-[#0e1017]/90 text-center font-mono text-lg font-bold text-white outline-none transition ${
                          otpError || error
                            ? "border-rose-500/80 focus:border-rose-500 focus:shadow-[0_0_0_3px_rgba(244,63,94,0.2)]"
                            : "border-white/15 focus:border-[#c95cf7] focus:shadow-[0_0_0_3px_rgba(192,68,240,0.25)]"
                        }`}
                      />
                    ))}
                  </div>
                  {otpError && (
                    <p className="mt-2 text-center text-xs text-rose-400">
                      {otpError}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between text-xs text-[#949ba4]">
                  <span>
                    {otpExpiresLeft > 0 ? (
                      <>
                        Mã hết hạn sau:{" "}
                        <strong className="font-mono text-[#dbdee1]">
                          {formatCountdown(otpExpiresLeft)}
                        </strong>
                      </>
                    ) : (
                      <span className="text-rose-300">
                        Mã xác thực đã hết hạn. Vui lòng bấm "Gửi lại mã".
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleResendOtp()}
                    disabled={otpResendLeft > 0 || isSubmitting}
                    className="font-semibold text-[#e879f9] transition hover:text-[#f0abfc] disabled:cursor-not-allowed disabled:text-[#6d6f78]"
                  >
                    {otpResendLeft > 0
                      ? `Gửi lại mã (${otpResendLeft}s)`
                      : "Gửi lại mã"}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={
                    isSubmitting ||
                    otpExpiresLeft === 0 ||
                    otpDigits.join("").length !== 6
                  }
                  className="btn-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  Xác nhận đăng ký
                </button>

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    clearError();
                    setOtpError(null);
                    setRegisterStep("form");
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 py-2 text-xs font-medium text-[#b5bac1] transition hover:bg-white/10 hover:text-white disabled:opacity-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Quay lại sửa thông tin
                </button>
              </form>
            ) : (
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
                    placeholder="ten_cua_ban hoặc ban@example.com"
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
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#b5bac1]">
                    Mật khẩu
                  </label>
                  {mode === "login" && (
                    <button
                      type="button"
                      onClick={() => switchMode("forgot")}
                      className="text-[11px] font-semibold text-[#e879f9] transition hover:text-[#f0abfc]"
                    >
                      Quên mật khẩu?
                    </button>
                  )}
                </div>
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
                {mode === "login" ? "Đăng nhập" : "Đăng ký"}
              </button>
            </form>
            )}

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
                      src: "/zephord-logo.webp",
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
