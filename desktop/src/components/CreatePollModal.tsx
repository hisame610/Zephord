import {
  BarChart2,
  Loader2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  hasPermission,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useChatStore } from "../stores/chatStore";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";

const MAX_QUESTION_CHARS = 200;
const MAX_OPTION_CHARS = 80;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;

const DURATION_OPTIONS: ZephordSelectOption[] = [
  { value: "1", label: "1 giờ" },
  { value: "4", label: "4 giờ" },
  { value: "8", label: "8 giờ" },
  { value: "24", label: "24 giờ" },
  { value: "72", label: "3 ngày" },
  { value: "168", label: "7 ngày" },
  { value: "720", label: "30 ngày" },
  { value: "unlimited", label: "Không giới hạn" },
];

function utf8Length(value: string): number {
  return Array.from(value).length;
}

interface CreatePollModalProps {
  open: boolean;
  channelId: string;
  channelName: string;
  token: string | null;
  onClose: () => void;
}

export default function CreatePollModal({
  open,
  channelId,
  channelName,
  token,
  onClose,
}: CreatePollModalProps) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [durationKey, setDurationKey] = useState("24");
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submittingRef = useRef(false);
  const questionInputRef = useRef<HTMLInputElement | null>(null);
  const optionInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const timer = window.setTimeout(() => {
      questionInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (pendingFocusIndexRef.current === null) return;
    const idx = pendingFocusIndexRef.current;
    pendingFocusIndexRef.current = null;
    optionInputRefs.current[idx]?.focus();
  }, [options.length]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !submittingRef.current) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const questionLen = utf8Length(question.trim());

  const resetForm = () => {
    setQuestion("");
    setOptions(["", ""]);
    setDurationKey("24");
    setAllowMultiple(false);
    setError(null);
  };

  const handleOptionChange = (index: number, value: string) => {
    setOptions((prev) => prev.map((item, i) => (i === index ? value : item)));
    if (error) setError(null);
  };

  const handleAddOption = () => {
    if (options.length >= MAX_OPTIONS || submitting) return;
    pendingFocusIndexRef.current = options.length;
    setOptions((prev) => [...prev, ""]);
  };

  const handleRemoveOption = (index: number) => {
    if (options.length <= MIN_OPTIONS || submitting) return;
    setOptions((prev) => prev.filter((_, i) => i !== index));
    if (error) setError(null);
  };

  const handleOptionKeyDown = (
    index: number,
    e: KeyboardEvent<HTMLInputElement>,
  ) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const isLast = index === options.length - 1;
    if (isLast) {
      if (options.length < MAX_OPTIONS && options[index].trim().length > 0) {
        handleAddOption();
      }
      return;
    }
    optionInputRefs.current[index + 1]?.focus();
  };

  const validateAndBuildPayload = (): {
    question: string;
    options: string[];
    allow_multiple: boolean;
    duration_hours: number | null;
  } | null => {
    const trimmedQuestion = question.trim();
    if (!trimmedQuestion) {
      setError("Vui lòng nhập câu hỏi bình chọn.");
      questionInputRef.current?.focus();
      return null;
    }
    if (utf8Length(trimmedQuestion) > MAX_QUESTION_CHARS) {
      setError(`Câu hỏi bình chọn tối đa ${MAX_QUESTION_CHARS} ký tự.`);
      questionInputRef.current?.focus();
      return null;
    }

    const cleanedOptions: string[] = [];
    const seenLower = new Set<string>();

    for (let i = 0; i < options.length; i++) {
      const trimmed = options[i].trim();
      if (!trimmed) continue;
      if (utf8Length(trimmed) > MAX_OPTION_CHARS) {
        setError(`Mỗi lựa chọn tối đa ${MAX_OPTION_CHARS} ký tự.`);
        optionInputRefs.current[i]?.focus();
        return null;
      }
      const normalized = trimmed.toLowerCase();
      if (seenLower.has(normalized)) {
        setError(
          `Các lựa chọn không được trùng nhau ("${trimmed}").`,
        );
        optionInputRefs.current[i]?.focus();
        return null;
      }
      seenLower.add(normalized);
      cleanedOptions.push(trimmed);
    }

    if (cleanedOptions.length < MIN_OPTIONS) {
      setError(`Cần ít nhất ${MIN_OPTIONS} lựa chọn không rỗng.`);
      return null;
    }

    const durationHours =
      durationKey === "unlimited" ? null : Number(durationKey);

    return {
      question: trimmedQuestion,
      options: cleanedOptions,
      allow_multiple: allowMultiple,
      duration_hours: Number.isFinite(durationHours) ? durationHours : 24,
    };
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;

    if (!token) {
      setError("Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại.");
      return;
    }

    const payload = validateAndBuildPayload();
    if (!payload) return;

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      await api.createPoll(token, channelId, payload);
      const chatState = useChatStore.getState();
      const server = chatState.servers.find((srv) =>
        srv.channels.some((c) => c.id === channelId),
      );
      const channel = server?.channels.find((c) => c.id === channelId);
      const slowmodeSecs = channel?.slowmode_seconds ?? 0;
      if (
        server &&
        channel &&
        channel.kind === "text" &&
        slowmodeSecs > 0 &&
        chatState.currentUser
      ) {
        const roles = chatState.rolesByServer[server.id] ?? [];
        const overwrites = chatState.overwritesByServer[server.id] ?? [];
        const { isEffectiveOwner, basePerms } =
          resolveEffectiveServerPermissions(
            server,
            chatState.currentUser.id,
            roles,
            chatState.rolePreview,
          );
        const { channelPerms } = resolveEffectiveChannelPermissions(
          server,
          channel,
          chatState.currentUser.id,
          roles,
          overwrites,
          chatState.rolePreview,
        );
        const canBypassSlowmode =
          isEffectiveOwner ||
          hasPermission(basePerms, PERM.MANAGE_CHANNELS) ||
          hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
          hasPermission(channelPerms, PERM.MANAGE_CHANNELS) ||
          hasPermission(channelPerms, PERM.MANAGE_MESSAGES);
        if (!canBypassSlowmode) {
          chatState.setChannelSlowmodeUntil(
            channelId,
            Date.now() + slowmodeSecs * 1000,
          );
        }
      }
      resetForm();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        let retrySecs = err.retryAfterSecs ?? 0;
        if (retrySecs <= 0) {
          const match = /(\d+)\s*giây/i.exec(err.message);
          if (match) {
            retrySecs = Number.parseInt(match[1], 10);
          }
        }
        if (retrySecs > 0) {
          useChatStore
            .getState()
            .setChannelSlowmodeUntil(channelId, Date.now() + retrySecs * 1000);
        }
      }
      setError(
        formatVietnameseError(
          err,
          "Không thể tạo bình chọn. Vui lòng thử lại.",
        ),
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submittingRef.current) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-poll-title"
        className="flex max-h-[calc(100vh-32px)] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] text-[#f3efff] shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-purple-500/20 bg-[#1b122b] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#b545f0] to-[#ec4899] text-white shadow-sm">
              <BarChart2 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="create-poll-title"
                className="truncate text-sm font-bold text-white"
              >
                Tạo bình chọn
              </h2>
              <p className="truncate text-[11px] text-[#b4a7d6]">
                Đăng vào #{channelName}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-[#b4a7d6] transition hover:bg-purple-500/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          noValidate
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                {error}
              </div>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="poll-question-input"
                  className="text-xs font-semibold uppercase tracking-wide text-[#c4b5fd]"
                >
                  Câu hỏi bình chọn
                </label>
                <span
                  className={`text-[11px] font-medium ${
                    questionLen > MAX_QUESTION_CHARS
                      ? "text-rose-400"
                      : "text-[#9a8ec2]"
                  }`}
                >
                  {questionLen}/{MAX_QUESTION_CHARS}
                </span>
              </div>
              <input
                ref={questionInputRef}
                id="poll-question-input"
                type="text"
                value={question}
                disabled={submitting}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Bạn muốn hỏi mọi người điều gì?"
                className="w-full rounded-xl border border-purple-500/30 bg-[#1b122b] px-3.5 py-2.5 text-sm text-white placeholder-[#7c6fa3] outline-none transition focus:border-[#d946ef] focus:ring-1 focus:ring-[#d946ef]/40 disabled:opacity-60"
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#c4b5fd]">
                  Các lựa chọn ({options.length}/{MAX_OPTIONS})
                </span>
                <span className="text-[11px] text-[#9a8ec2]">
                  Tối đa {MAX_OPTION_CHARS} ký tự/mục
                </span>
              </div>

              <div className="space-y-2">
                {options.map((opt, idx) => {
                  const optLen = utf8Length(opt.trim());
                  const canDelete = options.length > MIN_OPTIONS;
                  return (
                    <div key={idx} className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          ref={(el) => {
                            optionInputRefs.current[idx] = el;
                          }}
                          type="text"
                          value={opt}
                          disabled={submitting}
                          onChange={(e) =>
                            handleOptionChange(idx, e.target.value)
                          }
                          onKeyDown={(e) => handleOptionKeyDown(idx, e)}
                          placeholder={`Lựa chọn ${idx + 1}`}
                          className="w-full rounded-xl border border-purple-500/25 bg-[#1b122b] py-2 pl-3.5 pr-12 text-sm text-white placeholder-[#7c6fa3] outline-none transition focus:border-[#d946ef] focus:ring-1 focus:ring-[#d946ef]/40 disabled:opacity-60"
                        />
                        <span
                          className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-medium ${
                            optLen > MAX_OPTION_CHARS
                              ? "text-rose-400"
                              : "text-[#8e82b8]"
                          }`}
                        >
                          {optLen}/{MAX_OPTION_CHARS}
                        </span>
                      </div>

                      {canDelete && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleRemoveOption(idx)}
                          title="Xóa lựa chọn"
                          aria-label={`Xóa lựa chọn ${idx + 1}`}
                          className="shrink-0 rounded-xl border border-purple-500/20 bg-[#1b122b] p-2 text-[#b4a7d6] transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {options.length < MAX_OPTIONS && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleAddOption}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-dashed border-purple-500/40 bg-purple-500/10 px-3 py-1.5 text-xs font-semibold text-[#e9d5ff] transition hover:border-[#d946ef]/60 hover:bg-purple-500/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Thêm lựa chọn
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 rounded-xl border border-purple-500/20 bg-[#1b122b]/80 p-3.5 sm:grid-cols-2 sm:items-center">
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-[#dcd3f8]">
                  Thời hạn bình chọn
                </span>
                <ZephordSelect
                  value={durationKey}
                  options={DURATION_OPTIONS}
                  onChange={setDurationKey}
                  disabled={submitting}
                  ariaLabel="Thời hạn bình chọn"
                  className="w-full"
                />
              </div>

              <div className="flex items-center justify-between gap-3 sm:justify-end">
                <div className="min-w-0">
                  <span className="block text-xs font-semibold text-[#dcd3f8]">
                    Chọn nhiều đáp án
                  </span>
                  <span className="block text-[11px] text-[#9a8ec2]">
                    Thành viên có thể chọn hơn 1 mục
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowMultiple}
                  aria-label="Cho phép chọn nhiều đáp án"
                  disabled={submitting}
                  onClick={() => setAllowMultiple((prev) => !prev)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                    allowMultiple
                      ? "border-[#ec4899]/60 bg-gradient-to-r from-[#b545f0] to-[#ec4899]"
                      : "border-purple-500/30 bg-[#130d1f]"
                  } ${submitting ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      allowMultiple ? "translate-x-6" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-purple-500/20 bg-[#1b122b] px-5 py-3.5">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl border border-purple-500/25 bg-transparent px-4 py-2 text-xs font-semibold text-[#dcd3f8] transition hover:bg-purple-500/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#b545f0] to-[#ec4899] px-4 py-2 text-xs font-bold text-white shadow-md transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {submitting ? "Đang tạo..." : "Đăng bình chọn"}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
