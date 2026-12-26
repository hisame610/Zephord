import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Laptop,
  Loader2,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import type { User } from "../types/api";
import { Avatar } from "./Avatar";

interface QrConfirmScreenProps {
  ticket: string;
  token: string;
  user: User;
  onDone: () => void;
}

export function QrConfirmScreen({
  ticket,
  token,
  user,
  onDone,
}: QrConfirmScreenProps) {
  const [phase, setPhase] = useState<
    | "scanning"
    | "ready"
    | "approving"
    | "cancelling"
    | "approved"
    | "cancelled"
    | "error"
  >("scanning");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setPhase("scanning");
    setErrorMessage(null);

    void api
      .scanQrLogin(token, ticket)
      .then(() => {
        if (active) setPhase("ready");
      })
      .catch((err) => {
        if (!active) return;
        setPhase("error");
        setErrorMessage(
          formatVietnameseError(err, "Mã QR đã hết hạn hoặc không hợp lệ."),
        );
      });

    return () => {
      active = false;
    };
  }, [token, ticket]);

  const handleApprove = async () => {
    if (phase !== "ready") return;
    setPhase("approving");
    setErrorMessage(null);
    try {
      await api.approveQrLogin(token, ticket);
      setPhase("approved");
    } catch (err) {
      setPhase("error");
      setErrorMessage(
        formatVietnameseError(err, "Không thể xác nhận đăng nhập QR."),
      );
    }
  };

  const handleCancel = async () => {
    if (phase !== "ready") return;
    setPhase("cancelling");
    try {
      await api.cancelQrLogin(token, ticket);
    } catch {
      // Ignore cancel errors if already expired
    }
    setPhase("cancelled");
  };

  const displayName = user.display_name || user.username;

  return (
    <div className="auth-aurora-bg flex h-full w-full items-center justify-center overflow-y-auto p-4">
      <div className="auth-glass-card w-full max-w-md rounded-2xl p-7 text-center">
        <div className="mx-auto mb-4 flex w-fit items-center gap-3">
          <div className="relative">
            <div className="absolute -inset-1.5 rounded-2xl bg-[#c044f0]/40 blur-md" />
            <img
              src="/zephord-logo.webp"
              alt="Zephord Logo"
              className="relative h-12 w-12 rounded-2xl border border-white/15 object-cover shadow-lg"
            />
          </div>
          <Laptop className="h-6 w-6 text-[#e879f9]" />
        </div>

        {phase === "scanning" && (
          <div className="space-y-3 py-6">
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#b545f0]" />
            <p className="text-sm text-[#dbdee1]">
              Đang xác thực mã QR với máy tính...
            </p>
          </div>
        )}

        {(phase === "ready" ||
          phase === "approving" ||
          phase === "cancelling") && (
          <div className="space-y-5">
            <div>
              <h1 className="text-lg font-bold text-white">
                Xác nhận đăng nhập Zephord
              </h1>
              <p className="mt-1.5 text-sm text-[#b5bac1]">
                Bạn có muốn đăng nhập Zephord trên máy tính bằng tài khoản này không?
              </p>
            </div>

            <div className="flex items-center justify-center gap-3 rounded-xl border border-white/10 bg-[#0e1016]/75 px-4 py-3">
              <Avatar
                name={displayName}
                avatarUrl={user.avatar_url}
                size="md"
                status={user.status}
              />
              <div className="min-w-0 text-left">
                <div className="truncate text-sm font-bold text-white">
                  {displayName}
                </div>
                <div className="truncate text-xs text-[#949ba4]">
                  @{user.username}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                disabled={phase !== "ready"}
                onClick={() => void handleCancel()}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 py-2.5 text-sm font-semibold text-[#dbdee1] transition hover:bg-white/10 disabled:opacity-50"
              >
                {phase === "cancelling" && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                Hủy bỏ
              </button>
              <button
                type="button"
                disabled={phase !== "ready"}
                onClick={() => void handleApprove()}
                className="btn-accent-gradient flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white transition disabled:opacity-60"
              >
                {phase === "approving" && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                Xác nhận đăng nhập
              </button>
            </div>
          </div>
        )}

        {phase === "approved" && (
          <div className="space-y-4 py-2">
            <CheckCircle2 className="mx-auto h-11 w-11 text-[#23a55a]" />
            <div>
              <h2 className="text-lg font-bold text-white">
                Đăng nhập thành công!
              </h2>
              <p className="mt-1 text-xs text-[#b5bac1]">
                Ứng dụng Zephord trên máy tính sẽ tự động đăng nhập trong giây lát. Bạn có thể đóng tab này hoặc tiếp tục sử dụng tại đây.
              </p>
            </div>
            <button
              type="button"
              onClick={onDone}
              className="w-full rounded-xl bg-[#23a55a] py-2.5 text-sm font-semibold text-white transition hover:opacity-90"
            >
              Mở Zephord
            </button>
          </div>
        )}

        {(phase === "cancelled" || phase === "error") && (
          <div className="space-y-4 py-2">
            <XCircle className="mx-auto h-11 w-11 text-rose-400" />
            <div>
              <h2 className="text-lg font-bold text-white">
                {phase === "cancelled"
                  ? "Đã hủy đăng nhập QR"
                  : "Không thể xác nhận mã QR"}
              </h2>
              <p className="mt-1 text-xs text-[#b5bac1]">
                {phase === "cancelled"
                  ? "Phiên đăng nhập bằng mã QR đã bị hủy."
                  : errorMessage || "Mã QR đã hết hạn hoặc không hợp lệ."}
              </p>
            </div>
            <button
              type="button"
              onClick={onDone}
              className="w-full rounded-xl bg-[#404249] py-2.5 text-sm font-semibold text-white transition hover:bg-[#4e5058]"
            >
              Quay lại Zephord
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
