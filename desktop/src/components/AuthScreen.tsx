import { FormEvent, useState } from "react";
import { Headphones, Loader2, MessageSquare } from "lucide-react";
import { useAuthStore } from "../stores/authStore";

export function AuthScreen() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const isSubmitting = useAuthStore((s) => s.isSubmitting);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);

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

  return (
    <div className="flex h-full w-full items-center justify-center bg-[#1e1f22] p-4">
      <div className="w-full max-w-md rounded-xl border border-[#2b2d31] bg-[#313338] p-7 shadow-2xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#5865f2] text-white shadow-lg">
            <div className="flex items-center gap-0.5">
              <MessageSquare className="h-5 w-5" />
              <Headphones className="h-4 w-4" />
            </div>
          </div>
          <h1 className="text-xl font-bold text-white">
            {mode === "login" ? "Chào mừng trở lại!" : "Tạo tài khoản mới"}
          </h1>
          <p className="mt-1 text-sm text-[#b5bac1]">
            {mode === "login"
              ? "Đăng nhập vào Zephord để trò chuyện và tham gia kênh thoại."
              : "Tham gia Zephord nhẹ nhàng và nhanh chóng."}
          </p>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-lg bg-[#1e1f22] p-1">
          <button
            type="button"
            onClick={() => switchMode("login")}
            className={`rounded-md py-1.5 text-sm font-medium transition ${
              mode === "login"
                ? "bg-[#404249] text-white shadow"
                : "text-[#949ba4] hover:text-[#dbdee1]"
            }`}
          >
            Đăng nhập
          </button>
          <button
            type="button"
            onClick={() => switchMode("register")}
            className={`rounded-md py-1.5 text-sm font-medium transition ${
              mode === "register"
                ? "bg-[#404249] text-white shadow"
                : "text-[#949ba4] hover:text-[#dbdee1]"
            }`}
          >
            Đăng ký
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "register" && (
            <>
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                  Tên đăng nhập (Username)
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={32}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="alice"
                  className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
                  Tên hiển thị (Tùy chọn)
                </label>
                <input
                  type="text"
                  maxLength={64}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alice"
                  className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
                />
              </div>
            </>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alice@example.com"
              className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#b5bac1]">
              Mật khẩu
            </label>
            <input
              type="password"
              required
              minLength={mode === "register" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-md bg-[#1e1f22] px-3 py-2 text-sm text-white placeholder-[#6d6f78] outline-none ring-1 ring-transparent focus:ring-[#5865f2]"
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-md bg-[#5865f2] py-2.5 text-sm font-semibold text-white transition hover:bg-[#4752c4] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {mode === "login" ? "Đăng nhập" : "Tạo tài khoản"}
          </button>
        </form>
      </div>
    </div>
  );
}
