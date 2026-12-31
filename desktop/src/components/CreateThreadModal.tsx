import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, MessageSquarePlus, X } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  formatMessagePreviewText,
  formatPollPreviewText,
} from "../lib/voiceMessage";
import { useAuthStore } from "../stores/authStore";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import { useThreadStore } from "../stores/threadStore";
import type { Message } from "../types/api";
import { InlineEmojiText } from "./CustomEmoji";

interface CreateThreadModalProps {
  channelId: string;
  parentMessage: Message;
  onClose: () => void;
}

const MAX_TITLE_CHARS = 100;
const MAX_INITIAL_MSG_CHARS = 2000;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

export function CreateThreadModal({
  channelId,
  parentMessage,
  onClose,
}: CreateThreadModalProps) {
  const token = useAuthStore((s) => s.token);
  const serverMembers = useChatStore((s) =>
    s.activeServerId ? s.membersByServer[s.activeServerId] : undefined,
  );
  const setMessageThreadSummary = useChatStore(
    (s) => s.setMessageThreadSummary,
  );
  const upsertThread = useThreadStore((s) => s.upsertThread);
  const openThread = useThreadStore((s) => s.openThread);

  const [title, setTitle] = useState("");
  const [initialMessage, setInitialMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitLockRef.current) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const trimmedTitle = title.trim();
  const titleCharCount = Array.from(trimmedTitle).length;
  const trimmedInitial = initialMessage.trim();
  const initialCharCount = Array.from(trimmedInitial).length;

  const authorMember = serverMembers?.find(
    (m) => m.user_id === parentMessage.author_id,
  );
  const parentAuthorName = getMemberDisplayName(
    authorMember,
    parentMessage.author.display_name || parentMessage.author.username,
  );
  const parentSnippet =
    parentMessage.poll || parentMessage.message_type === "poll"
      ? formatPollPreviewText(
          parentMessage.poll?.question ?? parentMessage.content,
        )
      : parentMessage.content.trim()
        ? parentMessage.content
        : formatMessagePreviewText(
            parentMessage.content,
            parentMessage.attachments,
          );

  const handleSubmit = async () => {
    if (submitLockRef.current) return;
    if (!token) {
      setError("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.");
      return;
    }
    if (titleCharCount === 0) {
      setError("Vui lòng nhập tên luồng thảo luận.");
      return;
    }
    if (titleCharCount > MAX_TITLE_CHARS) {
      setError(`Tên luồng tối đa ${MAX_TITLE_CHARS} ký tự.`);
      return;
    }
    if (CONTROL_CHAR_RE.test(trimmedTitle)) {
      setError("Tên luồng không được chứa ký tự điều khiển.");
      return;
    }
    if (initialCharCount > MAX_INITIAL_MSG_CHARS) {
      setError(`Tin nhắn mở đầu tối đa ${MAX_INITIAL_MSG_CHARS} ký tự.`);
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const created = await api.createThread(token, channelId, {
        parent_message_id: parentMessage.id,
        title: trimmedTitle,
        ...(trimmedInitial ? { initial_message: trimmedInitial } : {}),
      });

      upsertThread(created);
      setMessageThreadSummary(channelId, parentMessage.id, {
        id: created.id,
        title: created.title,
        message_count: created.message_count,
        is_archived: created.is_archived,
        is_locked: created.is_locked,
        last_message_at: created.last_message_at,
      });
      void openThread(created.id, token);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError("Tin nhắn gốc này đã có luồng thảo luận rồi.");
      } else {
        setError(
          formatVietnameseError(err, "Không thể tạo luồng thảo luận."),
        );
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      onClick={() => {
        if (!submitLockRef.current) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Tạo luồng thảo luận"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-purple-500/30 bg-[#130d1f] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-base font-bold text-white">
            <MessageSquarePlus className="h-4.5 w-4.5 text-[#e879f9]" />
            <span>Tạo luồng thảo luận</span>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 rounded-xl border border-purple-500/20 bg-[#1b1230] px-3 py-2.5">
          <div className="mb-1 text-[11px] font-semibold text-[#c084fc]">
            Tin nhắn gốc từ {parentAuthorName}
          </div>
          <div className="line-clamp-2 text-xs text-[#e9d5ff]">
            <InlineEmojiText text={parentSnippet} />
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
          className="space-y-3.5"
        >
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="thread-title-input"
                className="text-xs font-semibold text-[#ddd6fe]"
              >
                Tên luồng <span className="text-rose-400">*</span>
              </label>
              <span
                className={`text-[11px] ${
                  titleCharCount > MAX_TITLE_CHARS
                    ? "font-semibold text-rose-400"
                    : "text-[#9a8ec2]"
                }`}
              >
                {titleCharCount}/{MAX_TITLE_CHARS}
              </span>
            </div>
            <input
              id="thread-title-input"
              type="text"
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Ví dụ: Thảo luận kế hoạch cuối tuần"
              disabled={submitting}
              className="w-full rounded-xl border border-purple-500/30 bg-[#1a112a] px-3 py-2 text-sm text-white placeholder-[#7c6f9c] outline-none transition focus:border-[#d946ef] disabled:opacity-60"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="thread-initial-msg-input"
                className="text-xs font-semibold text-[#ddd6fe]"
              >
                Tin nhắn mở đầu (tùy chọn)
              </label>
              <span
                className={`text-[11px] ${
                  initialCharCount > MAX_INITIAL_MSG_CHARS
                    ? "font-semibold text-rose-400"
                    : "text-[#9a8ec2]"
                }`}
              >
                {initialCharCount}/{MAX_INITIAL_MSG_CHARS}
              </span>
            </div>
            <textarea
              id="thread-initial-msg-input"
              rows={3}
              value={initialMessage}
              onChange={(e) => {
                setInitialMessage(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="Gửi lời mở đầu cho luồng (Ctrl+Enter để tạo nhanh)..."
              disabled={submitting}
              className="w-full resize-none rounded-xl border border-purple-500/30 bg-[#1a112a] px-3 py-2 text-sm text-white placeholder-[#7c6f9c] outline-none transition focus:border-[#d946ef] disabled:opacity-60"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl border border-purple-500/25 bg-[#1e1532] px-3.5 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:bg-[#2a1d44] hover:text-white disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting || titleCharCount === 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#9333ea] to-[#d946ef] px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-purple-900/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{submitting ? "Đang tạo..." : "Tạo luồng"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

export default CreateThreadModal;
