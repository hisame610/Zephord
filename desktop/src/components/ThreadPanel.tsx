import {
  Archive,
  ArchiveRestore,
  Check,
  Loader2,
  Lock,
  MessageSquareText,
  Pencil,
  SendHorizontal,
  Smile,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useResizablePanel } from "../hooks/useResizablePanels";
import { api } from "../lib/api";
import { formatMessageTimestamp } from "../lib/dateFormat";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import { useThreadStore } from "../stores/threadStore";
import type {
  ChannelPermissionOverwrite,
  Role,
  ServerMember,
  ThreadMessageResponse,
} from "../types/api";
import { Avatar } from "./Avatar";
import {
  EmojiAutocompletePopup,
  findActiveEmojiColonMatch,
  useEmojiAutocompleteOptions,
  type EmojiAutocompleteOption,
} from "./EmojiAutocompletePopup";
import { MessageContent } from "./MessageContent";
import { ResizeHandle } from "./ResizeHandle";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const EmojiGifPicker = lazy(() =>
  import("./EmojiPicker").then((m) => ({ default: m.EmojiGifPicker })),
);

const MAX_TITLE_CHARS = 100;
const MAX_MSG_CHARS = 2000;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

const EMPTY_MESSAGES: ThreadMessageResponse[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

interface ThreadPanelProps {
  threadId: string;
}

export default function ThreadPanel({ threadId }: ThreadPanelProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentUsername = useAuthStore((s) => s.user?.username ?? null);

  const thread = useThreadStore((s) => s.threadsById[threadId] ?? null);
  const messages = useThreadStore(
    (s) => s.messagesByThread[threadId] ?? EMPTY_MESSAGES,
  );
  const hasMore = useThreadStore((s) => Boolean(s.hasMoreByThread[threadId]));
  const closeThread = useThreadStore((s) => s.closeThread);
  const upsertThread = useThreadStore((s) => s.upsertThread);
  const removeThread = useThreadStore((s) => s.removeThread);
  const fetchThreadMessages = useThreadStore((s) => s.fetchThreadMessages);
  const onThreadMessageCreated = useThreadStore(
    (s) => s.onThreadMessageCreated,
  );
  const onThreadMessageUpdated = useThreadStore(
    (s) => s.onThreadMessageUpdated,
  );
  const onThreadMessageDeleted = useThreadStore(
    (s) => s.onThreadMessageDeleted,
  );

  const servers = useChatStore((s) => s.servers);
  const rolePreview = useChatStore((s) => s.rolePreview);
  const rolesByServer = useChatStore((s) => s.rolesByServer);
  const overwritesByServer = useChatStore((s) => s.overwritesByServer);
  const membersByServer = useChatStore((s) => s.membersByServer);
  const channelMessages = useChatStore((s) =>
    thread ? s.messagesByChannel[thread.channel_id] : undefined,
  );

  const { width, setWidth, resetWidth } = useResizablePanel("threadPanel");

  const [loadingThread, setLoadingThread] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Header management states
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const actionLockRef = useRef(false);
  const [confirmDeleteThread, setConfirmDeleteThread] = useState(false);

  // Message edit & delete states
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const editLockRef = useRef(false);
  const [deleteTargetMsg, setDeleteTargetMsg] =
    useState<ThreadMessageResponse | null>(null);
  const [deletingMsg, setDeletingMsg] = useState(false);

  // Composer states
  const [draft, setDraft] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [sending, setSending] = useState(false);
  const sendLockRef = useRef(false);
  const [emojiIndex, setEmojiIndex] = useState(0);
  const [dismissedEmojiMatch, setDismissedEmojiMatch] = useState<string | null>(
    null,
  );
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const shouldScrollInitialRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  const mountedRef = useRef(true);
  const justPrependedRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const emojiBtnRef = useRef<HTMLButtonElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = listRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  // Reset transient UI state & fetch thread + messages on threadId change
  useEffect(() => {
    setIsRenaming(false);
    setRenameDraft("");
    setActionError(null);
    setMessagesError(null);
    setThreadError(null);
    setConfirmDeleteThread(false);
    setEditingMsgId(null);
    setEditDraft("");
    setDeleteTargetMsg(null);
    setShowEmojiPicker(false);
    setDismissedEmojiMatch(null);
    shouldScrollInitialRef.current = true;
    isNearBottomRef.current = true;
    prevMsgCountRef.current = 0;

    if (!token) return;
    let cancelled = false;

    const load = async () => {
      if (!useThreadStore.getState().threadsById[threadId]) {
        setLoadingThread(true);
        try {
          const fetched = await api.getThread(token, threadId);
          if (!cancelled) upsertThread(fetched);
        } catch (err) {
          if (!cancelled) {
            setThreadError(
              formatVietnameseError(
                err,
                "Không thể tải thông tin luồng thảo luận.",
              ),
            );
          }
          return;
        } finally {
          if (!cancelled) setLoadingThread(false);
        }
      }

      setLoadingMessages(true);
      try {
        await fetchThreadMessages(threadId, token);
      } catch (err) {
        if (!cancelled) {
          setMessagesError(
            formatVietnameseError(err, "Không thể tải tin nhắn trong luồng."),
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingMessages(false);
          requestAnimationFrame(() => {
            if (cancelled) return;
            if (shouldScrollInitialRef.current) {
              shouldScrollInitialRef.current = false;
              scrollToBottom(false);
            }
          });
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [threadId, token, upsertThread, fetchThreadMessages, scrollToBottom]);

  // Smooth scroll when new messages arrive while user is near bottom
  useEffect(() => {
    const prevCount = prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;
    if (shouldScrollInitialRef.current) return;
    if (justPrependedRef.current) return;
    if (messages.length > prevCount && isNearBottomRef.current && !loadingOlder) {
      requestAnimationFrame(() => scrollToBottom(true));
    }
  }, [messages.length, loadingOlder, scrollToBottom]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [draft]);

  // Focus rename input when opened
  useEffect(() => {
    if (isRenaming) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [isRenaming]);

  const [timeoutTick, setTimeoutTick] = useState(0);

  // Permissions calculation matching Backend 14A RBAC
  const {
    canManageThread,
    canLockThread,
    canDeleteAnyMessage,
    canSendMessages,
    isUserTimedOut,
    selfTimeoutUntil,
    serverMembers,
  } = useMemo(() => {
    if (!thread) {
      return {
        canManageThread: false,
        canLockThread: false,
        canDeleteAnyMessage: false,
        canSendMessages: false,
        isUserTimedOut: false,
        selfTimeoutUntil: null as string | null,
        serverMembers: EMPTY_MEMBERS,
      };
    }
    const server = servers.find((s) => s.id === thread.server_id) ?? null;
    const channel =
      server?.channels.find((c) => c.id === thread.channel_id) ?? null;
    const roles = rolesByServer[thread.server_id] ?? EMPTY_ROLES;
    const overwrites = overwritesByServer[thread.server_id] ?? EMPTY_OVERWRITES;
    const members = membersByServer[thread.server_id] ?? EMPTY_MEMBERS;

    const { basePerms } = resolveEffectiveServerPermissions(
      server,
      currentUserId,
      roles,
      rolePreview,
    );
    const { isEffectiveOwner, channelPerms } = resolveEffectiveChannelPermissions(
      server,
      channel,
      currentUserId,
      roles,
      overwrites,
      rolePreview,
    );

    const hasModPerms =
      isEffectiveOwner ||
      hasPermission(basePerms, PERM.ADMINISTRATOR) ||
      hasPermission(basePerms, PERM.MANAGE_CHANNELS) ||
      hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
      hasPermission(channelPerms, PERM.MANAGE_CHANNELS) ||
      hasPermission(channelPerms, PERM.MANAGE_MESSAGES);

    const canManage = Boolean(
      (currentUserId && thread.creator_id === currentUserId) || hasModPerms,
    );
    const canDelMsg =
      isEffectiveOwner ||
      hasPermission(basePerms, PERM.ADMINISTRATOR) ||
      hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
      hasPermission(channelPerms, PERM.MANAGE_MESSAGES);
    const canSend =
      isEffectiveOwner || hasPermission(channelPerms, PERM.SEND_MESSAGES);

    const selfMember = currentUserId
      ? members.find((m) => m.user_id === currentUserId)
      : undefined;
    const timeoutUntil = selfMember?.timeout_until ?? null;
    const timedOut = !isEffectiveOwner && isTimedOut(timeoutUntil);

    return {
      canManageThread: canManage && !timedOut,
      canLockThread: hasModPerms && !timedOut,
      canDeleteAnyMessage: canDelMsg,
      canSendMessages: canSend,
      isUserTimedOut: timedOut,
      selfTimeoutUntil: timeoutUntil,
      serverMembers: members,
    };
  }, [
    thread,
    servers,
    rolesByServer,
    overwritesByServer,
    membersByServer,
    currentUserId,
    rolePreview,
    timeoutTick,
  ]);

  useEffect(() => {
    if (!selfTimeoutUntil) return;
    const targetMs = Date.parse(selfTimeoutUntil);
    if (!Number.isFinite(targetMs)) return;
    const remainingMs = targetMs - Date.now();
    if (remainingMs <= 0) return;
    const timer = window.setTimeout(
      () => setTimeoutTick((n) => n + 1),
      Math.min(remainingMs + 50, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [selfTimeoutUntil]);

  const parentMessage = useMemo(() => {
    if (!thread || !channelMessages) return null;
    return (
      channelMessages.find((m) => m.id === thread.parent_message_id) ?? null
    );
  }, [thread, channelMessages]);

  const parentAuthorName = useMemo(() => {
    if (!parentMessage) return null;
    const member = serverMembers.find(
      (m) => m.user_id === parentMessage.author_id,
    );
    return getMemberDisplayName(
      member,
      parentMessage.author.display_name || parentMessage.author.username,
    );
  }, [parentMessage, serverMembers]);

  // Emoji autocomplete in composer
  const activeEmojiMatch = useMemo(
    () => findActiveEmojiColonMatch(draft, cursorPos),
    [draft, cursorPos],
  );
  const emojiMatchKey = activeEmojiMatch
    ? `${activeEmojiMatch.colonIndex}:${activeEmojiMatch.query}`
    : null;
  const isEmojiAutocompleteOpen = Boolean(
    activeEmojiMatch && emojiMatchKey !== dismissedEmojiMatch,
  );
  const emojiOptions = useEmojiAutocompleteOptions(
    isEmojiAutocompleteOpen && activeEmojiMatch
      ? activeEmojiMatch.query
      : null,
    thread?.server_id ?? null,
  );

  useEffect(() => {
    setDismissedEmojiMatch(null);
  }, [draft, cursorPos]);

  useEffect(() => {
    setEmojiIndex(0);
  }, [activeEmojiMatch?.query]);

  const insertAutocompleteEmoji = (option: EmojiAutocompleteOption) => {
    if (!activeEmojiMatch) return;
    const before = draft.slice(0, activeEmojiMatch.colonIndex);
    const after = draft.slice(cursorPos);
    const inserted = `${option.token} `;
    const nextDraft = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;
    setDraft(nextDraft);
    setCursorPos(nextCursor);
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const insertEmojiIntoDraft = (emoji: string) => {
    const start = composerRef.current?.selectionStart ?? draft.length;
    const end = composerRef.current?.selectionEnd ?? draft.length;
    const nextDraft = `${draft.slice(0, start)}${emoji}${draft.slice(end)}`;
    const nextCursor = start + emoji.length;
    setDraft(nextDraft);
    setCursorPos(nextCursor);
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  // Handlers
  const handleLoadOlder = async () => {
    if (!token || !thread || loadingOlder || messages.length === 0) return;
    const targetThreadId = thread.id;
    const oldest = messages[0];
    const el = listRef.current;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;

    setLoadingOlder(true);
    setMessagesError(null);
    try {
      justPrependedRef.current = true;
      await fetchThreadMessages(targetThreadId, token, oldest.id);
      if (!mountedRef.current || targetThreadId !== threadId) {
        justPrependedRef.current = false;
        return;
      }
      requestAnimationFrame(() => {
        justPrependedRef.current = false;
        if (!mountedRef.current || !listRef.current) return;
        const delta = listRef.current.scrollHeight - prevScrollHeight;
        listRef.current.scrollTop = prevScrollTop + delta;
      });
    } catch (err) {
      justPrependedRef.current = false;
      if (mountedRef.current && targetThreadId === threadId) {
        setMessagesError(
          formatVietnameseError(err, "Không thể tải thêm tin nhắn cũ."),
        );
      }
    } finally {
      if (mountedRef.current && targetThreadId === threadId) {
        setLoadingOlder(false);
      }
    }
  };

  const handleSaveRename = async () => {
    if (!token || !thread || actionLockRef.current) return;
    const trimmed = renameDraft.trim();
    const charLen = Array.from(trimmed).length;
    if (charLen < 1 || charLen > MAX_TITLE_CHARS) {
      setActionError(
        `Tiêu đề luồng phải từ 1 đến ${MAX_TITLE_CHARS} ký tự.`,
      );
      return;
    }
    if (CONTROL_CHAR_RE.test(trimmed)) {
      setActionError("Tiêu đề luồng chứa ký tự điều khiển không hợp lệ.");
      return;
    }
    if (trimmed === thread.title) {
      setIsRenaming(false);
      return;
    }

    actionLockRef.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = await api.updateThread(token, thread.id, {
        title: trimmed,
      });
      upsertThread(updated);
      setIsRenaming(false);
    } catch (err) {
      setActionError(formatVietnameseError(err, "Không thể đổi tên luồng."));
    } finally {
      actionLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!token || !thread || actionLockRef.current) return;
    actionLockRef.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = await api.updateThread(token, thread.id, {
        is_archived: !thread.is_archived,
      });
      upsertThread(updated);
    } catch (err) {
      setActionError(
        formatVietnameseError(err, "Không thể cập nhật trạng thái lưu trữ."),
      );
    } finally {
      actionLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleToggleLock = async () => {
    if (!token || !thread || actionLockRef.current) return;
    actionLockRef.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = await api.updateThread(token, thread.id, {
        is_locked: !thread.is_locked,
      });
      upsertThread(updated);
    } catch (err) {
      setActionError(
        formatVietnameseError(err, "Không thể cập nhật trạng thái khóa luồng."),
      );
    } finally {
      actionLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleConfirmDeleteThread = async () => {
    if (!token || !thread || actionLockRef.current) return;
    actionLockRef.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      await api.deleteThread(token, thread.id);
      removeThread(thread.id);
      closeThread();
      setConfirmDeleteThread(false);
    } catch (err) {
      setActionError(formatVietnameseError(err, "Không thể xóa luồng."));
      setConfirmDeleteThread(false);
    } finally {
      actionLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleSaveEditMessage = async () => {
    if (!token || !thread || !editingMsgId || editLockRef.current) return;
    const trimmed = editDraft.trim();
    const charLen = Array.from(trimmed).length;
    if (charLen < 1 || charLen > MAX_MSG_CHARS) {
      setActionError(
        `Nội dung tin nhắn phải từ 1 đến ${MAX_MSG_CHARS} ký tự.`,
      );
      return;
    }

    editLockRef.current = true;
    setSavingEdit(true);
    setActionError(null);
    try {
      const updated = await api.editThreadMessage(
        token,
        thread.id,
        editingMsgId,
        trimmed,
      );
      onThreadMessageUpdated(thread.id, updated);
      setEditingMsgId(null);
      setEditDraft("");
    } catch (err) {
      setActionError(
        formatVietnameseError(err, "Không thể chỉnh sửa tin nhắn."),
      );
    } finally {
      editLockRef.current = false;
      setSavingEdit(false);
    }
  };

  const handleConfirmDeleteMessage = async () => {
    if (!token || !thread || !deleteTargetMsg || actionLockRef.current) return;
    actionLockRef.current = true;
    setDeletingMsg(true);
    setActionError(null);
    try {
      const res = await api.deleteThreadMessage(
        token,
        thread.id,
        deleteTargetMsg.id,
      );
      onThreadMessageDeleted(res.thread_id, res.id, res.message_count);
      setDeleteTargetMsg(null);
    } catch (err) {
      setActionError(formatVietnameseError(err, "Không thể xóa tin nhắn."));
      setDeleteTargetMsg(null);
    } finally {
      actionLockRef.current = false;
      setDeletingMsg(false);
    }
  };

  const handleSend = async () => {
    if (!token || !thread || sendLockRef.current) return;
    const trimmed = draft.trim();
    const charLen = Array.from(trimmed).length;
    if (charLen < 1 || charLen > MAX_MSG_CHARS) return;

    sendLockRef.current = true;
    setSending(true);
    setActionError(null);
    try {
      const created = await api.sendThreadMessage(token, thread.id, trimmed);
      const latestCount =
        useThreadStore.getState().threadsById[thread.id]?.message_count ??
        thread.message_count ??
        0;
      onThreadMessageCreated(
        thread.id,
        created,
        latestCount,
        created.created_at,
      );
      setDraft("");
      setCursorPos(0);
      setDismissedEmojiMatch(null);
      isNearBottomRef.current = true;
      requestAnimationFrame(() => {
        scrollToBottom(true);
        composerRef.current?.focus();
      });
    } catch (err) {
      setActionError(formatVietnameseError(err, "Không thể gửi tin nhắn."));
    } finally {
      sendLockRef.current = false;
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (emojiOptions.length > 0 && isEmojiAutocompleteOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setEmojiIndex((prev) => (prev + 1) % emojiOptions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setEmojiIndex(
          (prev) => (prev - 1 + emojiOptions.length) % emojiOptions.length,
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = emojiOptions[emojiIndex] ?? emojiOptions[0];
        if (chosen) insertAutocompleteEmoji(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedEmojiMatch(emojiMatchKey);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const draftTrimmedLen = Array.from(draft.trim()).length;
  const draftTotalLen = Array.from(draft).length;
  const canSubmitComposer =
    !sending && draftTrimmedLen >= 1 && draftTrimmedLen <= MAX_MSG_CHARS;

  const composerBlockReason = useMemo(() => {
    if (!thread) return null;
    if (thread.is_locked) return "Luồng này đã bị khóa";
    if (thread.is_archived) return "Luồng này đã được lưu trữ";
    if (isUserTimedOut) return "Bạn đang bị hạn chế nhắn tin";
    if (!canSendMessages) return "Bạn không có quyền gửi tin nhắn trong kênh này";
    return null;
  }, [thread, isUserTimedOut, canSendMessages]);

  return (
    <aside
      style={{ width }}
      className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-purple-500/20 bg-[#140d24]"
    >
      <ResizeHandle
        edge="left"
        width={width}
        onResize={setWidth}
        onReset={resetWidth}
      />

      {/* Header */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-purple-500/20 bg-[#160f26] px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#b545f0]/20 text-[#e879f9]">
              <MessageSquareText className="h-4 w-4" />
            </span>

            {isRenaming && thread ? (
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <input
                  ref={renameInputRef}
                  type="text"
                  value={renameDraft}
                  disabled={actionBusy}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setIsRenaming(false);
                      setActionError(null);
                    }
                  }}
                  maxLength={MAX_TITLE_CHARS + 20}
                  placeholder="Tên luồng..."
                  className="min-w-0 flex-1 rounded-lg border border-purple-500/40 bg-[#100a1c] px-2 py-1 text-xs font-medium text-white outline-none focus:border-[#e879f9]"
                />
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleSaveRename()}
                  title="Lưu tên mới"
                  className="rounded-lg bg-[#b545f0]/30 p-1 text-[#f0abfc] transition hover:bg-[#b545f0]/50 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    setIsRenaming(false);
                    setActionError(null);
                  }}
                  title="Hủy đổi tên"
                  className="rounded-lg p-1 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <h2
                  title={thread?.title ?? "Luồng thảo luận"}
                  className="truncate text-sm font-bold text-white"
                >
                  {thread?.title ?? "Luồng thảo luận"}
                </h2>
                {thread && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#a79bc9]">
                    <span>{thread.message_count} trả lời</span>
                    {thread.is_locked && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                        <Lock className="h-2.5 w-2.5" />
                        Đã khóa
                      </span>
                    )}
                    {thread.is_archived && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        <Archive className="h-2.5 w-2.5" />
                        Đã lưu trữ
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {thread && !isRenaming && canManageThread && (
              <>
                <button
                  type="button"
                  disabled={actionBusy}
                  title="Đổi tên luồng"
                  onClick={() => {
                    setRenameDraft(thread.title);
                    setIsRenaming(true);
                    setActionError(null);
                  }}
                  className="rounded-lg p-1.5 text-[#b4a7d6] transition hover:bg-[#251c38] hover:text-white disabled:opacity-50"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  title={
                    thread.is_archived ? "Mở lại lưu trữ" : "Lưu trữ luồng"
                  }
                  onClick={() => void handleToggleArchive()}
                  className={`rounded-lg p-1.5 transition hover:bg-[#251c38] disabled:opacity-50 ${
                    thread.is_archived
                      ? "text-amber-300 hover:text-amber-200"
                      : "text-[#b4a7d6] hover:text-white"
                  }`}
                >
                  {thread.is_archived ? (
                    <ArchiveRestore className="h-3.5 w-3.5" />
                  ) : (
                    <Archive className="h-3.5 w-3.5" />
                  )}
                </button>
              </>
            )}

            {thread && !isRenaming && canLockThread && (
              <button
                type="button"
                disabled={actionBusy}
                title={thread.is_locked ? "Mở khóa luồng" : "Khóa luồng"}
                onClick={() => void handleToggleLock()}
                className={`rounded-lg p-1.5 transition hover:bg-[#251c38] disabled:opacity-50 ${
                  thread.is_locked
                    ? "text-rose-300 hover:text-rose-200"
                    : "text-[#b4a7d6] hover:text-white"
                }`}
              >
                {thread.is_locked ? (
                  <Unlock className="h-3.5 w-3.5" />
                ) : (
                  <Lock className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            {thread && !isRenaming && canManageThread && (
              <button
                type="button"
                disabled={actionBusy}
                title="Xóa luồng"
                onClick={() => setConfirmDeleteThread(true)}
                className="rounded-lg p-1.5 text-[#b4a7d6] transition hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              title="Đóng luồng"
              aria-label="Đóng luồng"
              onClick={closeThread}
              className="rounded-lg p-1.5 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {actionError && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/15 px-2.5 py-1.5 text-xs text-rose-200">
            <span className="min-w-0 flex-1 break-words">{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="shrink-0 text-[11px] font-semibold text-rose-300 hover:text-white"
            >
              Đóng
            </button>
          </div>
        )}
      </div>

      {/* Body */}
      {loadingThread && !thread ? (
        <div className="flex flex-1 items-center justify-center text-xs text-[#a79bc9]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e879f9]" />
          Đang tải luồng thảo luận...
        </div>
      ) : threadError && !thread ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-xs text-rose-300">{threadError}</p>
          <button
            type="button"
            onClick={closeThread}
            className="rounded-xl border border-purple-500/30 bg-[#1c152b] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] hover:bg-[#251c38]"
          >
            Đóng bảng luồng
          </button>
        </div>
      ) : thread ? (
        <>
          <div
            ref={listRef}
            onScroll={() => {
              const el = listRef.current;
              if (!el) return;
              isNearBottomRef.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3"
          >
            {/* Parent message quote */}
            <div className="rounded-xl border border-purple-500/20 bg-[#1b1230]/80 px-3 py-2.5">
              <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold text-[#c084fc]">
                <span>Tin nhắn gốc</span>
                {parentAuthorName && (
                  <span className="truncate text-[#e9d5ff]">
                    {parentAuthorName}
                  </span>
                )}
              </div>
              {parentMessage ? (
                <div className="max-h-24 overflow-y-auto text-xs text-[#dfd6f6]">
                  {parentMessage.content.trim() ? (
                    <MessageContent
                      content={parentMessage.content}
                      currentUsername={currentUsername}
                      serverId={thread.server_id}
                    />
                  ) : (
                    <span className="italic text-[#a79bc9]">
                      [Tệp đính kèm]
                    </span>
                  )}
                </div>
              ) : (
                <p className="text-xs italic text-[#9a8ec2]">
                  Tin nhắn gốc trong kênh chưa được tải trong bộ nhớ.
                </p>
              )}
            </div>

            {/* Load older button */}
            {hasMore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingOlder}
                  onClick={() => void handleLoadOlder()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/30 bg-[#1c152b] px-3 py-1 text-xs font-medium text-[#d8b4fe] transition hover:border-[#e879f9]/50 hover:bg-[#251c38] hover:text-white disabled:opacity-50"
                >
                  {loadingOlder && <Loader2 className="h-3 w-3 animate-spin" />}
                  {loadingOlder ? "Đang tải..." : "Tải tin nhắn cũ hơn"}
                </button>
              </div>
            )}

            {messagesError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                {messagesError}
              </div>
            )}

            {loadingMessages && messages.length === 0 ? (
              <div className="flex items-center justify-center py-8 text-xs text-[#a79bc9]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e879f9]" />
                Đang tải tin nhắn...
              </div>
            ) : messages.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#9a8ec2]">
                Chưa có tin nhắn nào trong luồng này. Hãy bắt đầu cuộc trò chuyện!
              </div>
            ) : (
              messages.map((msg) => {
                const authorName =
                  msg.author_nickname ||
                  msg.author_display_name ||
                  msg.author_username ||
                  "Người dùng đã xóa";
                const isSelf = Boolean(
                  currentUserId && msg.author_id === currentUserId,
                );
                const canEdit =
                  isSelf &&
                  !thread.is_archived &&
                  !thread.is_locked &&
                  !isUserTimedOut;
                const canDelete =
                  (isSelf || canDeleteAnyMessage) && !isUserTimedOut;
                const isEditing = editingMsgId === msg.id;

                return (
                  <div
                    key={msg.id}
                    className="group relative flex items-start gap-2.5 rounded-xl px-2 py-1.5 transition hover:bg-[#1c142e]/80"
                  >
                    <Avatar
                      name={authorName}
                      avatarUrl={msg.author_avatar_url}
                      size="sm"
                      ringOffsetClass="ring-offset-[#140d24]"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-1.5">
                        <span className="truncate text-xs font-semibold text-[#f3e8ff]">
                          {authorName}
                        </span>
                        <span className="shrink-0 text-[10px] text-[#8d7fb3]">
                          {formatMessageTimestamp(msg.created_at)}
                        </span>
                        {msg.edited_at && (
                          <span className="shrink-0 text-[10px] text-[#8d7fb3]">
                            (đã chỉnh sửa)
                          </span>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="mt-1 space-y-1.5">
                          <textarea
                            value={editDraft}
                            disabled={savingEdit}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleSaveEditMessage();
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setEditingMsgId(null);
                                setEditDraft("");
                              }
                            }}
                            rows={2}
                            autoFocus
                            className="w-full resize-none rounded-lg border border-purple-500/40 bg-[#100a1c] px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#e879f9]"
                          />
                          <div className="flex items-center justify-between text-[11px] text-[#9a8ec2]">
                            <span>Enter lưu · Esc hủy</span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => {
                                  setEditingMsgId(null);
                                  setEditDraft("");
                                }}
                                className="rounded-md px-2 py-0.5 text-[#b4a7d6] hover:bg-[#251c38] hover:text-white"
                              >
                                Hủy
                              </button>
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => void handleSaveEditMessage()}
                                className="rounded-md bg-[#b545f0] px-2.5 py-0.5 font-semibold text-white hover:bg-[#c026d3] disabled:opacity-50"
                              >
                                {savingEdit ? "Đang lưu..." : "Lưu"}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-0.5 break-words text-xs leading-relaxed text-[#e9e3f5]">
                          <MessageContent
                            content={msg.content}
                            currentUsername={currentUsername}
                            isSelf={isSelf}
                            serverId={thread.server_id}
                          />
                        </div>
                      )}
                    </div>

                    {!isEditing && (canEdit || canDelete) && (
                      <div className="absolute -top-2 right-1.5 hidden items-center gap-0.5 rounded-lg border border-purple-500/30 bg-[#1a112c] p-0.5 shadow-md group-hover:flex">
                        {canEdit && (
                          <button
                            type="button"
                            title="Sửa tin nhắn"
                            onClick={() => {
                              setEditingMsgId(msg.id);
                              setEditDraft(msg.content);
                              setActionError(null);
                            }}
                            className="rounded p-1 text-[#b4a7d6] transition hover:bg-[#251c38] hover:text-white"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            title="Xóa tin nhắn"
                            onClick={() => setDeleteTargetMsg(msg)}
                            className="rounded p-1 text-[#b4a7d6] transition hover:bg-rose-500/20 hover:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Composer or Blocked Notice */}
          <div className="relative shrink-0 border-t border-purple-500/20 bg-[#160f26] px-3 py-2.5">
            {composerBlockReason ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-purple-500/20 bg-[#1c142e] px-3 py-2 text-xs text-[#b4a7d6]">
                <span>{composerBlockReason}</span>
                {thread.is_archived && !thread.is_locked && canManageThread && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleToggleArchive()}
                    className="shrink-0 rounded-lg bg-[#b545f0]/25 px-2.5 py-1 text-[11px] font-semibold text-[#f0abfc] transition hover:bg-[#b545f0]/40 disabled:opacity-50"
                  >
                    Mở lại lưu trữ
                  </button>
                )}
              </div>
            ) : (
              <>
                {emojiOptions.length > 0 && isEmojiAutocompleteOpen && (
                  <div className="absolute right-3 bottom-full left-3 z-30 mb-1">
                    <EmojiAutocompletePopup
                      options={emojiOptions}
                      activeIndex={emojiIndex}
                      onSelect={insertAutocompleteEmoji}
                      onHoverIndex={setEmojiIndex}
                    />
                  </div>
                )}

                <div className="flex items-end gap-2 rounded-xl border border-purple-500/25 bg-[#100a1c] px-2.5 py-2 focus-within:border-[#e879f9]/60">
                  <textarea
                    ref={composerRef}
                    value={draft}
                    disabled={sending}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setCursorPos(e.target.selectionStart ?? e.target.value.length);
                    }}
                    onClick={(e) => {
                      setCursorPos(e.currentTarget.selectionStart ?? 0);
                    }}
                    onKeyUp={(e) => {
                      setCursorPos(e.currentTarget.selectionStart ?? 0);
                    }}
                    onKeyDown={handleComposerKeyDown}
                    rows={1}
                    placeholder="Nhắn tin trong luồng..."
                    className="max-h-[136px] min-w-0 flex-1 resize-none bg-transparent text-xs leading-relaxed text-white placeholder-[#7e72a3] outline-none"
                  />

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      ref={emojiBtnRef}
                      type="button"
                      title="Chọn biểu tượng cảm xúc"
                      onClick={() => setShowEmojiPicker((prev) => !prev)}
                      className={`rounded-lg p-1.5 transition ${
                        showEmojiPicker
                          ? "bg-[#b545f0]/25 text-[#f0abfc]"
                          : "text-[#9a8ec2] hover:bg-[#251c38] hover:text-white"
                      }`}
                    >
                      <Smile className="h-4 w-4" />
                    </button>

                    <button
                      type="button"
                      disabled={!canSubmitComposer}
                      title="Gửi tin nhắn (Enter)"
                      onClick={() => void handleSend()}
                      className="rounded-lg bg-[#b545f0] p-1.5 text-white transition hover:bg-[#c026d3] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {sending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <SendHorizontal className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                {draftTotalLen >= 1800 && (
                  <div
                    className={`mt-1 text-right text-[10px] ${
                      draftTrimmedLen > MAX_MSG_CHARS
                        ? "font-semibold text-rose-400"
                        : "text-[#9a8ec2]"
                    }`}
                  >
                    {draftTotalLen}/{MAX_MSG_CHARS}
                  </div>
                )}

                {showEmojiPicker && (
                  <Suspense fallback={null}>
                    <EmojiGifPicker
                      mode="composer"
                      showGifTab={false}
                      serverId={thread.server_id}
                      anchorElement={emojiBtnRef.current}
                      align="right"
                      position="top"
                      onSelect={insertEmojiIntoDraft}
                      onClose={() => setShowEmojiPicker(false)}
                    />
                  </Suspense>
                )}
              </>
            )}
          </div>
        </>
      ) : null}

      <ZephordConfirmModal
        open={confirmDeleteThread}
        title="Xóa luồng thảo luận"
        description="Xóa vĩnh viễn luồng và toàn bộ tin nhắn bên trong?"
        confirmLabel="Xóa luồng"
        variant="danger"
        loading={actionBusy}
        onConfirm={() => void handleConfirmDeleteThread()}
        onCancel={() => {
          if (!actionBusy) setConfirmDeleteThread(false);
        }}
      />

      <ZephordConfirmModal
        open={Boolean(deleteTargetMsg)}
        title="Xóa tin nhắn"
        description="Bạn có chắc chắn muốn xóa tin nhắn này khỏi luồng?"
        confirmLabel="Xóa tin nhắn"
        variant="danger"
        loading={deletingMsg}
        onConfirm={() => void handleConfirmDeleteMessage()}
        onCancel={() => {
          if (!deletingMsg) setDeleteTargetMsg(null);
        }}
      />
    </aside>
  );
}
