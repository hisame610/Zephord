import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Loader2, Lock, MessageSquareText, X } from "lucide-react";
import { formatMessageTimestamp } from "../lib/dateFormat";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useThreadStore } from "../stores/threadStore";

interface ThreadsListPopoverProps {
  channelId: string;
  onClose: () => void;
}

type ThreadTab = "active" | "archived";

const EMPTY_IDS: string[] = [];

export function ThreadsListPopover({
  channelId,
  onClose,
}: ThreadsListPopoverProps) {
  const token = useAuthStore((s) => s.token);
  const threadsById = useThreadStore((s) => s.threadsById);
  const channelThreadIds = useThreadStore(
    (s) => s.threadIdsByChannel[channelId] ?? EMPTY_IDS,
  );
  const fetchChannelThreads = useThreadStore((s) => s.fetchChannelThreads);
  const openThread = useThreadStore((s) => s.openThread);

  const [tab, setTab] = useState<ThreadTab>("active");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadThreads = useCallback(
    async (status: ThreadTab) => {
      if (!token) return;
      setLoading(true);
      setError(null);
      try {
        await fetchChannelThreads(channelId, status, token);
      } catch (err) {
        setError(
          formatVietnameseError(err, "Không thể tải danh sách luồng."),
        );
      } finally {
        setLoading(false);
      }
    },
    [channelId, fetchChannelThreads, token],
  );

  useEffect(() => {
    void loadThreads(tab);
  }, [loadThreads, tab]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (
        (e.target as Element | null)?.closest?.("[data-threads-toggle='true']")
      ) {
        return;
      }
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const visibleThreads = useMemo(() => {
    const wantArchived = tab === "archived";
    return channelThreadIds
      .map((id) => threadsById[id])
      .filter((t) => Boolean(t) && t.is_archived === wantArchived);
  }, [channelThreadIds, threadsById, tab]);

  return (
    <div
      ref={containerRef}
      className="absolute right-4 top-12 z-40 flex max-h-[70vh] w-[390px] max-w-[90vw] flex-col rounded-xl border border-purple-500/30 bg-[#160f24] shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-purple-500/20 bg-[#120b1e] px-4 py-3 rounded-t-xl">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <MessageSquareText className="h-4 w-4 text-[#e879f9]" />
          <span>Luồng thảo luận</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Đóng"
          aria-label="Đóng"
          className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex gap-1.5 border-b border-purple-500/20 px-3 py-2">
        <button
          type="button"
          onClick={() => setTab("active")}
          className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            tab === "active"
              ? "bg-gradient-to-r from-[#9333ea] to-[#d946ef] text-white"
              : "bg-[#211735] text-[#c4b5fd] hover:bg-[#2a1d44] hover:text-white"
          }`}
        >
          Đang hoạt động
        </button>
        <button
          type="button"
          onClick={() => setTab("archived")}
          className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            tab === "archived"
              ? "bg-gradient-to-r from-[#9333ea] to-[#d946ef] text-white"
              : "bg-[#211735] text-[#c4b5fd] hover:bg-[#2a1d44] hover:text-white"
          }`}
        >
          Đã lưu trữ
        </button>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {loading && visibleThreads.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-[#a78bfa]">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : visibleThreads.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#9a8ec2]">
            {tab === "active"
              ? "Chưa có luồng thảo luận nào đang hoạt động trong kênh này."
              : "Chưa có luồng thảo luận nào đã lưu trữ."}
          </div>
        ) : (
          visibleThreads.map((thread) => (
            <button
              key={thread.id}
              type="button"
              onClick={() => {
                void openThread(thread.id, token);
                onClose();
              }}
              className="w-full rounded-xl border border-purple-500/20 bg-[#1e1532] p-3 text-left transition hover:border-[#d946ef]/55 hover:bg-[#271b40]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-white">
                  {thread.title}
                </span>
                <span className="shrink-0 text-[10px] text-[#9a8ec2]">
                  {formatMessageTimestamp(thread.last_message_at)}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#c4b5fd]">
                <span>
                  {thread.message_count > 0
                    ? `${thread.message_count} trả lời`
                    : "Chưa có trả lời"}
                </span>
                {thread.is_locked && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    <Lock className="h-2.5 w-2.5" />
                    Đã khóa
                  </span>
                )}
                {thread.is_archived && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-[#ddd6fe]">
                    <Archive className="h-2.5 w-2.5" />
                    Đã lưu trữ
                  </span>
                )}
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

export default ThreadsListPopover;
