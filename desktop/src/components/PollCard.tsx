import { useEffect, useMemo, useRef, useState } from "react";
import { BarChart2, CheckCircle2, Clock } from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type { PollSummary } from "../types/api";

interface PollCardProps {
  poll: PollSummary;
  canClose: boolean;
  disabled?: boolean;
}

function formatRemainingTime(expiresAtMs: number, nowMs: number): string {
  const diffMs = expiresAtMs - nowMs;
  if (diffMs <= 0) return "Đã kết thúc";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Sắp kết thúc";
  if (mins < 60) return `Còn ${mins} phút`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Còn ${hours} giờ`;
  const days = Math.floor(hours / 24);
  return `Còn ${days} ngày`;
}

export default function PollCard({
  poll,
  canClose,
  disabled = false,
}: PollCardProps) {
  const token = useAuthStore((s) => s.token);
  const applyPollVoteResponse = useChatStore((s) => s.applyPollVoteResponse);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyOptionId, setBusyOptionId] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const expiresAtMs = useMemo(() => {
    if (!poll.expires_at) return null;
    const ms = new Date(poll.expires_at).getTime();
    return Number.isFinite(ms) ? ms : null;
  }, [poll.expires_at]);

  const isClosed =
    poll.is_closed ||
    Boolean(poll.closed_at) ||
    (expiresAtMs !== null && expiresAtMs <= nowMs);

  useEffect(() => {
    if (expiresAtMs === null || isClosed) {
      return;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    }, 60_000);
    return () => window.clearInterval(id);
  }, [expiresAtMs, isClosed]);

  useEffect(() => {
    if (isClosed) {
      setConfirmingClose(false);
    }
  }, [isClosed]);

  const sortedOptions = useMemo(
    () => [...poll.options].sort((a, b) => a.position - b.position),
    [poll.options],
  );

  const maxVoteCount = useMemo(() => {
    let max = 0;
    for (const opt of sortedOptions) {
      if (opt.vote_count > max) max = opt.vote_count;
    }
    return max;
  }, [sortedOptions]);

  const handleVote = async (optionId: string) => {
    if (disabled || isClosed || busyRef.current || !token) return;
    busyRef.current = true;
    setBusyOptionId(optionId);
    setError(null);
    try {
      const res = await api.votePoll(token, poll.id, optionId);
      applyPollVoteResponse(res);
    } catch (err) {
      setError(
        formatVietnameseError(err, "Không thể bỏ phiếu. Vui lòng thử lại."),
      );
    } finally {
      busyRef.current = false;
      setBusyOptionId(null);
    }
  };

  const handleConfirmClose = async () => {
    if (disabled || isClosed || busyRef.current || !token) return;
    busyRef.current = true;
    setClosing(true);
    setError(null);
    try {
      const res = await api.closePoll(token, poll.id);
      applyPollVoteResponse(res);
      setConfirmingClose(false);
    } catch (err) {
      setError(
        formatVietnameseError(
          err,
          "Không thể kết thúc bình chọn. Vui lòng thử lại.",
        ),
      );
    } finally {
      busyRef.current = false;
      setClosing(false);
    }
  };

  const statusText = isClosed
    ? "Đã kết thúc"
    : expiresAtMs !== null
      ? formatRemainingTime(expiresAtMs, nowMs)
      : "Không giới hạn";

  return (
    <div className="w-[min(100%,380px)] max-w-full rounded-2xl border border-purple-500/30 bg-[#130d1f] p-3.5 text-[#f3efff]">
      {/* Header */}
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-purple-500/30 bg-[#1d1430] px-2 py-0.5 text-[11px] font-semibold text-[#e879f9] [overflow-wrap:normal]">
          <BarChart2 className="h-3 w-3 shrink-0" />
          Bình chọn
        </span>
        <span className="shrink-0 whitespace-nowrap text-[11px] text-[#b4a7d6] [overflow-wrap:normal]">
          {poll.allow_multiple ? "Chọn nhiều đáp án" : "Chọn một đáp án"}
        </span>
      </div>

      <h3 className="mb-3 break-words text-sm font-bold leading-snug text-white [overflow-wrap:anywhere]">
        {poll.question}
      </h3>

      {/* Options */}
      <div className="space-y-1.5">
        {sortedOptions.map((opt) => {
          const isSelected = poll.my_option_ids.includes(opt.id);
          const isWinner =
            isClosed && maxVoteCount > 0 && opt.vote_count === maxVoteCount;
          const ratio =
            poll.total_votes > 0
              ? Math.min(1, Math.max(0, opt.vote_count / poll.total_votes))
              : 0;
          const pct =
            poll.total_votes > 0
              ? Math.round((opt.vote_count / poll.total_votes) * 100)
              : 0;
          const isOptionBusy = busyOptionId === opt.id;
          const isLocked = disabled || isClosed || busyOptionId !== null || closing;

          return (
            <button
              key={opt.id}
              type="button"
              disabled={isLocked}
              onClick={() => void handleVote(opt.id)}
              aria-pressed={isSelected}
              className={`group/opt relative flex w-full items-center justify-between gap-2.5 overflow-hidden rounded-xl border px-3 py-2 text-left transition-colors ${
                isSelected
                  ? "border-[#e879f9]/85 bg-[#22153a]"
                  : isWinner
                    ? "border-[#b545f0]/60 bg-[#1c1330]"
                    : "border-purple-500/20 bg-[#181028] hover:border-purple-400/50 hover:bg-[#1f1535]"
              } disabled:cursor-default`}
            >
              {/* Progress fill */}
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 origin-left transition-transform duration-200 ${
                  isSelected
                    ? "bg-gradient-to-r from-[#b545f0]/35 to-[#ec4899]/30"
                    : isWinner
                      ? "bg-[#b545f0]/22"
                      : "bg-purple-500/15"
                }`}
                style={{ transform: `scaleX(${ratio})` }}
              />

              <span className="relative z-10 flex min-w-0 flex-1 items-center gap-2">
                {isSelected && (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#f0abfc]" />
                )}
                <span
                  className={`min-w-0 break-words text-xs leading-snug [overflow-wrap:anywhere] ${
                    isSelected || isWinner
                      ? "font-semibold text-white"
                      : "font-medium text-[#ede9fe]"
                  }`}
                >
                  {opt.label}
                </span>
              </span>

              <span
                className={`relative z-10 shrink-0 whitespace-nowrap text-[11px] tabular-nums [overflow-wrap:normal] ${
                  isSelected
                    ? "font-semibold text-[#f5d0fe]"
                    : "text-[#c4b5fd]"
                }`}
              >
                {isOptionBusy ? "..." : `${opt.vote_count} phiếu · ${pct}%`}
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <p className="mt-2 break-words text-[11px] font-medium text-rose-300 [overflow-wrap:anywhere]">
          {error}
        </p>
      )}

      {/* Footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-purple-500/20 pt-2.5 text-[11px] text-[#b4a7d6]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="shrink-0 whitespace-nowrap [overflow-wrap:normal]">
            {poll.total_votes} lượt bình chọn
          </span>
          <span aria-hidden="true" className="text-purple-400/50">
            ·
          </span>
          <span
            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap [overflow-wrap:normal] ${
              isClosed ? "font-medium text-[#f0abfc]" : ""
            }`}
          >
            <Clock className="h-3 w-3 shrink-0" />
            {statusText}
          </span>
        </div>

        {canClose && !isClosed && !disabled && (
          confirmingClose ? (
            <div className="flex flex-wrap items-center gap-1.5 [overflow-wrap:normal]">
              <span className="text-[11px] font-medium text-[#f5d0fe]">
                Kết thúc bình chọn?
              </span>
              <button
                type="button"
                disabled={closing}
                onClick={() => void handleConfirmClose()}
                className="shrink-0 whitespace-nowrap rounded-md bg-rose-500/85 px-1.5 py-0.5 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {closing ? "..." : "Xác nhận"}
              </button>
              <button
                type="button"
                disabled={closing}
                onClick={() => setConfirmingClose(false)}
                className="shrink-0 whitespace-nowrap rounded-md bg-[#251c38] px-1.5 py-0.5 text-[11px] font-medium text-[#c4b5fd] transition hover:text-white disabled:opacity-50"
              >
                Hủy
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busyOptionId !== null || closing}
              onClick={() => setConfirmingClose(true)}
              className="shrink-0 whitespace-nowrap rounded-md border border-purple-500/30 bg-[#1d1430] px-2 py-0.5 text-[11px] font-medium text-[#e9d5ff] transition hover:border-[#e879f9]/60 hover:text-white disabled:opacity-50 [overflow-wrap:normal]"
            >
              Kết thúc
            </button>
          )
        )}
      </div>
    </div>
  );
}
