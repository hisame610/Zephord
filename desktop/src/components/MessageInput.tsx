import {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  forwardRef,
  KeyboardEvent,
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BarChart2,
  Bold,
  Clock,
  Code,
  EyeOff,
  FileText,
  Italic,
  Loader2,
  Lock,
  Mic,
  Paperclip,
  Reply,
  Send,
  Smile,
  Strikethrough,
  Underline,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatSlowmodeDuration } from "../lib/dateFormat";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  hasPermission,
  PERM,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import {
  getMemberDisplayName,
  useChatStore,
  type TypingUser,
} from "../stores/chatStore";
import { useGamingModeStore } from "../stores/gamingModeStore";
import type {
  Attachment,
  ChannelKind,
  ChannelPermissionOverwrite,
  Message,
  Role,
  ServerMember,
} from "../types/api";
import { Avatar } from "./Avatar";
import { InlineEmojiText } from "./CustomEmoji";
import {
  EmojiAutocompletePopup,
  findActiveEmojiColonMatch,
  useEmojiAutocompleteOptions,
  type EmojiAutocompleteOption,
} from "./EmojiAutocompletePopup";
import type { EmojiGifTab } from "../lib/quickEmojis";

const EmojiGifPicker = lazy(() =>
  import("./EmojiPicker").then((m) => ({ default: m.EmojiGifPicker })),
);
const VoiceRecorderBar = lazy(() => import("./VoiceRecorderBar"));
const CreatePollModal = lazy(() => import("./CreatePollModal"));
import { formatMessagePreviewText } from "../lib/voiceMessage";
import { formatFileSize } from "./MessageAttachments";

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_FILES_PER_MESSAGE = 10;
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];
const EMPTY_TYPING: TypingUser[] = [];

interface PendingUploadFile {
  id: string;
  file: File;
  previewUrl: string | null;
}

interface MentionOption {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  status?: string;
}

export interface MessageInputHandle {
  focus: () => void;
  addFiles: (files: FileList | File[]) => void;
}

interface MessageInputProps {
  channelId: string;
  channelName: string;
  channelKind: ChannelKind;
  serverId: string | null;
  token: string | null;
  currentUserId: string | null;
  canSendMessages: boolean;
  canAttachFiles: boolean;
  timeoutUntil: string | null;
  replyTo: Message | null;
  onCancelReply: () => void;
  onUploadError: (message: string | null) => void;
}

function formatCountdown(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0
    ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
    : `${pad(mins)}:${pad(secs)}`;
}

function TypingIndicator({
  channelId,
  currentUserId,
}: {
  channelId: string;
  currentUserId: string | null;
}) {
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const typingRaw = useChatStore(
    (s) => s.typingByChannel[channelId] ?? EMPTY_TYPING,
  );
  const typingUsers = useMemo(
    () => (gamingMode ? EMPTY_TYPING : typingRaw.filter((t) => t.userId !== currentUserId)),
    [gamingMode, typingRaw, currentUserId],
  );

  if (gamingMode) {
    return <div className="mb-1 h-4 px-1" />;
  }

  return (
    <div className="mb-1 h-4 px-1 text-xs text-[#b5bac1]">
      {typingUsers.length > 0 && (
        <span>
          <strong className="font-semibold text-white">
            {typingUsers.map((t) => t.username).join(", ")}
          </strong>{" "}
          đang soạn tin nhắn...
        </span>
      )}
    </div>
  );
}

export const MessageInput = forwardRef<MessageInputHandle, MessageInputProps>(
  function MessageInput(
    {
      channelId,
      channelName,
      channelKind,
      serverId,
      token,
      currentUserId,
      canSendMessages,
      canAttachFiles,
      timeoutUntil,
      replyTo,
      onCancelReply,
      onUploadError,
    },
    ref,
  ) {
    const wsStatus = useChatStore((s) => s.wsStatus);
    const serverMembers = useChatStore((s) =>
      serverId ? (s.membersByServer[serverId] ?? EMPTY_MEMBERS) : EMPTY_MEMBERS,
    );
    const activeServer = useChatStore((s) =>
      serverId ? (s.servers.find((srv) => srv.id === serverId) ?? null) : null,
    );
    const activeChannel =
      activeServer?.channels.find((c) => c.id === channelId) ?? null;
    const activeRoles = useChatStore((s) =>
      serverId ? (s.rolesByServer[serverId] ?? EMPTY_ROLES) : EMPTY_ROLES,
    );
    const activeOverwrites = useChatStore((s) =>
      serverId
        ? (s.overwritesByServer[serverId] ?? EMPTY_OVERWRITES)
        : EMPTY_OVERWRITES,
    );
    const rolePreview = useChatStore((s) => s.rolePreview);
    const { basePerms } = resolveEffectiveServerPermissions(
      activeServer,
      currentUserId,
      activeRoles,
      rolePreview,
    );
    const { isEffectiveOwner, channelPerms } =
      resolveEffectiveChannelPermissions(
        activeServer,
        activeChannel,
        currentUserId,
        activeRoles,
        activeOverwrites,
        rolePreview,
      );
    const canMentionEveryone = Boolean(
      isEffectiveOwner ||
        hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
        hasPermission(channelPerms, PERM.MENTION_EVERYONE),
    );
    const slowmodeSeconds =
      channelKind === "text" ? (activeChannel?.slowmode_seconds ?? 0) : 0;
    const canBypassSlowmode = Boolean(
      isEffectiveOwner ||
        hasPermission(basePerms, PERM.MANAGE_CHANNELS) ||
        hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
        hasPermission(channelPerms, PERM.MANAGE_CHANNELS) ||
        hasPermission(channelPerms, PERM.MANAGE_MESSAGES),
    );
    const slowmodeUntil = useChatStore(
      (s) => s.slowmodeUntilByChannel[channelId] ?? 0,
    );
    const sendMessage = useChatStore((s) => s.sendMessage);
    const sendTyping = useChatStore((s) => s.sendTyping);
    const editingMessageId = useChatStore((s) => s.editingMessageId);

    const [draft, setDraft] = useState("");
    const [cursorPos, setCursorPos] = useState(0);
    const [selectionRange, setSelectionRange] = useState<{
      start: number;
      end: number;
    } | null>(null);
    const [mentionIndex, setMentionIndex] = useState(0);
    const [emojiIndex, setEmojiIndex] = useState(0);
    const [dismissedEmojiMatch, setDismissedEmojiMatch] = useState<string | null>(
      null,
    );
    const [composerPicker, setComposerPicker] = useState<{
      tab: EmojiGifTab;
      rect: DOMRect;
      element: HTMLElement;
    } | null>(null);
    const [pendingFiles, setPendingFiles] = useState<PendingUploadFile[]>([]);
    const [uploadingFiles, setUploadingFiles] = useState(false);
    const [isRecordingVoice, setIsRecordingVoice] = useState(false);
    const [showPollModal, setShowPollModal] = useState(false);
    const [timeoutRemainingSec, setTimeoutRemainingSec] = useState(0);
    const [slowmodeRemainingSec, setSlowmodeRemainingSec] = useState(0);

    useEffect(() => {
      if (
        canBypassSlowmode ||
        slowmodeSeconds <= 0 ||
        slowmodeUntil <= Date.now()
      ) {
        setSlowmodeRemainingSec(0);
        return;
      }
      const update = () => {
        const diff = Math.ceil((slowmodeUntil - Date.now()) / 1000);
        if (diff <= 0) {
          setSlowmodeRemainingSec(0);
          return false;
        }
        setSlowmodeRemainingSec(diff);
        return true;
      };
      if (!update()) return;
      const timer = window.setInterval(() => {
        if (!update()) {
          window.clearInterval(timer);
        }
      }, 1000);
      return () => window.clearInterval(timer);
    }, [channelId, slowmodeUntil, slowmodeSeconds, canBypassSlowmode]);

    useEffect(() => {
      if (!timeoutUntil) {
        setTimeoutRemainingSec(0);
        return;
      }
      const targetMs = Date.parse(timeoutUntil);
      if (!Number.isFinite(targetMs)) {
        setTimeoutRemainingSec(0);
        return;
      }
      const updateRemaining = () => {
        const diff = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
        setTimeoutRemainingSec(diff);
      };
      updateRemaining();
      if (targetMs <= Date.now()) return;
      const timer = window.setInterval(updateRemaining, 1000);
      return () => window.clearInterval(timer);
    }, [timeoutUntil]);

    const isTimedOutActive = timeoutRemainingSec > 0;

    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const pendingFilesRef = useRef<PendingUploadFile[]>([]);
    pendingFilesRef.current = pendingFiles;

    useEffect(() => {
      setComposerPicker(null);
      setSelectionRange(null);
      setIsRecordingVoice(false);
      setShowPollModal(false);
    }, [channelId]);

    useEffect(() => {
      if (isTimedOutActive || !canSendMessages || !canAttachFiles) {
        setIsRecordingVoice(false);
      }
    }, [isTimedOutActive, canSendMessages, canAttachFiles]);

    useEffect(() => {
      if (
        channelKind !== "text" ||
        !canSendMessages ||
        isTimedOutActive ||
        Boolean(editingMessageId) ||
        isRecordingVoice
      ) {
        setShowPollModal(false);
      }
    }, [
      channelKind,
      canSendMessages,
      isTimedOutActive,
      editingMessageId,
      isRecordingVoice,
    ]);

    useEffect(() => {
      return () => {
        for (const item of pendingFilesRef.current) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
      };
    }, []);

    const addPendingFiles = (rawFiles: FileList | File[]) => {
      if (!canAttachFiles || isTimedOutActive || !canSendMessages) {
        onUploadError("Bạn không có quyền đính kèm tệp trong kênh này.");
        return;
      }
      const incoming = Array.from(rawFiles);
      if (incoming.length === 0) return;

      onUploadError(null);
      const errors: string[] = [];
      const added: PendingUploadFile[] = [];

      for (const file of incoming) {
        if (file.size === 0) {
          errors.push(`"${file.name}" bị rỗng.`);
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          errors.push(`"${file.name}" vượt quá giới hạn 15MB.`);
          continue;
        }
        if (
          pendingFilesRef.current.length + added.length >=
          MAX_FILES_PER_MESSAGE
        ) {
          errors.push(`Tối đa ${MAX_FILES_PER_MESSAGE} tệp trong một tin nhắn.`);
          break;
        }
        added.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          file,
          previewUrl: file.type.startsWith("image/")
            ? URL.createObjectURL(file)
            : null,
        });
      }

      if (errors.length > 0) {
        onUploadError(errors.join(" "));
      }
      if (added.length > 0) {
        setPendingFiles((prev) => [...prev, ...added]);
      }
    };

    const addPendingFilesRef = useRef(addPendingFiles);
    addPendingFilesRef.current = addPendingFiles;

    useImperativeHandle(
      ref,
      () => ({
        focus: () => textareaRef.current?.focus(),
        addFiles: (files: FileList | File[]) => addPendingFilesRef.current(files),
      }),
      [],
    );

    const activeMentionMatch = useMemo(() => {
      const beforeCursor = draft.slice(0, cursorPos);
      const match = /(?:^|\s)@([^\s@]*)$/.exec(beforeCursor);
      if (!match) return null;
      const query = match[1].toLowerCase();
      const atIndex = beforeCursor.lastIndexOf("@");
      return { query, atIndex };
    }, [draft, cursorPos]);

    const mentionOptions = useMemo<MentionOption[]>(() => {
      if (!activeMentionMatch || !serverId) return [];
      const q = activeMentionMatch.query;
      const specialMentions: MentionOption[] = canMentionEveryone
        ? [
            {
              id: "everyone",
              username: "everyone",
              displayName: "everyone — Thông báo cả kênh",
            },
            {
              id: "here",
              username: "here",
              displayName: "here — Thông báo thành viên đang trực tuyến",
            },
          ]
        : [];
      const list: MentionOption[] = [
        ...specialMentions,
        ...serverMembers.map((m) => {
          const nick = m.nickname?.trim();
          const primaryName = getMemberDisplayName(m);
          const subLabel =
            nick && m.display_name && m.display_name !== nick
              ? `${m.display_name} • @${m.username}`
              : `@${m.username}`;
          return {
            id: m.user_id,
            username: m.username,
            displayName:
              nick || m.display_name
                ? `${primaryName} (${subLabel})`
                : `@${m.username}`,
            avatarUrl: m.avatar_url,
            status: m.status,
          };
        }),
      ];

      return list
        .filter(
          (opt) =>
            opt.username.toLowerCase().includes(q) ||
            opt.displayName.toLowerCase().includes(q),
        )
        .slice(0, 8);
    }, [activeMentionMatch, serverId, serverMembers, canMentionEveryone]);

    useEffect(() => {
      setMentionIndex(0);
    }, [activeMentionMatch?.query]);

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
      serverId,
    );

    useEffect(() => {
      setDismissedEmojiMatch(null);
    }, [draft, cursorPos]);

    useEffect(() => {
      setEmojiIndex(0);
    }, [activeEmojiMatch?.query]);

    const removePendingFile = (id: string) => {
      setPendingFiles((prev) => {
        const target = prev.find((f) => f.id === id);
        if (target?.previewUrl) {
          URL.revokeObjectURL(target.previewUrl);
        }
        return prev.filter((f) => f.id !== id);
      });
    };

    const clearPendingFiles = () => {
      setPendingFiles((prev) => {
        for (const item of prev) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
        return [];
      });
    };

    const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
      if (e.target.files) {
        addPendingFiles(e.target.files);
      }
      e.target.value = "";
    };

    const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
      if (!canAttachFiles || isTimedOutActive || !canSendMessages) return;
      const files: File[] = [];
      if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
        for (const f of Array.from(e.clipboardData.files)) {
          files.push(f);
        }
      } else if (e.clipboardData?.items) {
        for (const item of Array.from(e.clipboardData.items)) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }

      if (files.length > 0) {
        e.preventDefault();
        addPendingFiles(files);
      }
    };

    const insertMention = (username: string) => {
      if (!activeMentionMatch) return;
      const before = draft.slice(0, activeMentionMatch.atIndex);
      const after = draft.slice(cursorPos);
      const inserted = `@${username} `;
      const nextDraft = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;
      setDraft(nextDraft);
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
    };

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
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
    };

    const insertEmojiIntoDraft = (emoji: string) => {
      const start = textareaRef.current?.selectionStart ?? draft.length;
      const end = textareaRef.current?.selectionEnd ?? draft.length;
      const nextDraft = `${draft.slice(0, start)}${emoji}${draft.slice(end)}`;
      const nextCursor = start + emoji.length;
      setDraft(nextDraft);
      setCursorPos(nextCursor);
      setSelectionRange(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
    };

    const syncSelectionFromEl = (el: HTMLTextAreaElement) => {
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      setCursorPos(start);
      if (end > start) {
        setSelectionRange({ start, end });
      } else {
        setSelectionRange(null);
      }
    };

    const applyFormatMarker = (marker: string) => {
      const el = textareaRef.current;
      const range = selectionRange;
      if (!el || !range || range.end <= range.start) return;

      const { start, end } = range;
      const selected = draft.slice(start, end);
      const mLen = marker.length;

      let nextDraft: string;
      let nextStart: number;
      let nextEnd: number;

      const hasOuterMarkers =
        start >= mLen &&
        draft.slice(start - mLen, start) === marker &&
        draft.slice(end, end + mLen) === marker;

      const hasInnerMarkers =
        selected.length >= mLen * 2 &&
        selected.startsWith(marker) &&
        selected.endsWith(marker);

      if (hasOuterMarkers) {
        nextDraft =
          draft.slice(0, start - mLen) +
          selected +
          draft.slice(end + mLen);
        nextStart = start - mLen;
        nextEnd = end - mLen;
      } else if (hasInnerMarkers) {
        const unwrapped = selected.slice(mLen, selected.length - mLen);
        nextDraft = draft.slice(0, start) + unwrapped + draft.slice(end);
        nextStart = start;
        nextEnd = start + unwrapped.length;
      } else {
        nextDraft =
          draft.slice(0, start) +
          marker +
          selected +
          marker +
          draft.slice(end);
        nextStart = start + mLen;
        nextEnd = end + mLen;
      }

      setDraft(nextDraft);
      setCursorPos(nextEnd);
      setSelectionRange(nextEnd > nextStart ? { start: nextStart, end: nextEnd } : null);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(nextStart, nextEnd);
      });
    };

    const handleSendGif = (gifUrl: string) => {
      if (
        !token ||
        !canSendMessages ||
        isTimedOutActive ||
        slowmodeRemainingSec > 0
      ) {
        return;
      }
      const trimmed = gifUrl.trim();
      if (!trimmed) return;
      onUploadError(null);
      if (sendMessage(channelId, trimmed, replyTo, [])) {
        onCancelReply();
      }
    };

    const toggleComposerPicker = (
      tab: EmojiGifTab,
      buttonEl: HTMLElement,
    ) => {
      const rect = buttonEl.getBoundingClientRect();
      setComposerPicker((prev) =>
        prev && prev.tab === tab ? null : { tab, rect, element: buttonEl },
      );
    };

    const handleSend = async () => {
      if (!token || uploadingFiles || slowmodeRemainingSec > 0) return;
      const content = draft.trim();
      if (!content && pendingFiles.length === 0) return;

      onUploadError(null);
      let uploadedAttachments: Attachment[] = [];

      if (pendingFiles.length > 0) {
        setUploadingFiles(true);
        try {
          uploadedAttachments = await Promise.all(
            pendingFiles.map((item) => api.uploadFile(token, item.file)),
          );
        } catch (err) {
          onUploadError(
            `Tải tệp lên thất bại: ${formatVietnameseError(err, "Không thể tải tệp lên.")}`,
          );
          setUploadingFiles(false);
          return;
        }
        setUploadingFiles(false);
      }

      if (sendMessage(channelId, content, replyTo, uploadedAttachments)) {
        setDraft("");
        setCursorPos(0);
        setSelectionRange(null);
        onCancelReply();
        clearPendingFiles();
      }
    };

    const handleSendVoiceFile = async (file: File) => {
      if (!token) {
        throw new Error("Bạn chưa đăng nhập.");
      }
      if (!canSendMessages || !canAttachFiles || isTimedOutActive) {
        throw new Error("Bạn không có quyền gửi tin nhắn thoại trong kênh này.");
      }
      if (slowmodeRemainingSec > 0) {
        throw new Error(
          `Kênh đang bật chế độ chậm. Vui lòng đợi ${slowmodeRemainingSec} giây.`,
        );
      }
      onUploadError(null);
      const uploaded = await api.uploadFile(token, file);
      const sent = sendMessage(channelId, "", replyTo, [uploaded]);
      if (!sent) {
        throw new Error(
          "Không thể gửi tin nhắn thoại. Vui lòng kiểm tra kết nối.",
        );
      }
      onCancelReply();
      setIsRecordingVoice(false);
    };

    const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (mentionOptions.length > 0 && activeMentionMatch) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setMentionIndex((prev) => (prev + 1) % mentionOptions.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setMentionIndex(
            (prev) =>
              (prev - 1 + mentionOptions.length) % mentionOptions.length,
          );
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          const chosen = mentionOptions[mentionIndex] ?? mentionOptions[0];
          if (chosen) insertMention(chosen.username);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setCursorPos(0);
          return;
        }
      }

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

      if (e.key === "ArrowUp" && draft.length === 0 && currentUserId) {
        const channelMessages =
          useChatStore.getState().messagesByChannel[channelId] ?? [];
        for (let i = channelMessages.length - 1; i >= 0; i -= 1) {
          const candidate = channelMessages[i];
          if (
            candidate.author_id === currentUserId &&
            !candidate.optimistic &&
            !candidate.sendFailed &&
            !candidate.poll &&
            candidate.message_type !== "poll"
          ) {
            e.preventDefault();
            useChatStore.getState().setEditingMessageId(candidate.id);
            return;
          }
        }
      }

      if (e.key === "Escape" && replyTo) {
        e.preventDefault();
        onCancelReply();
        return;
      }

      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void handleSend();
      }
    };

    const handleSubmit = (e: FormEvent) => {
      e.preventDefault();
      void handleSend();
    };

    const canSend =
      canSendMessages &&
      !isTimedOutActive &&
      slowmodeRemainingSec <= 0 &&
      (draft.trim().length > 0 || pendingFiles.length > 0) &&
      wsStatus === "connected" &&
      !uploadingFiles;

    if (isTimedOutActive) {
      return (
        <div className="shrink-0 px-4 pb-4">
          <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2 font-medium">
              <Clock className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Bạn đang bị tạm khóa (Timeout) và không thể gửi tin nhắn.
              </span>
            </div>
            <span className="rounded bg-[#1e1f22] px-2.5 py-1 font-mono text-xs font-bold text-amber-300">
              {formatCountdown(timeoutRemainingSec)}
            </span>
          </div>
        </div>
      );
    }

    if (!canSendMessages) {
      return (
        <div className="shrink-0 px-4 pb-4">
          <div className="flex items-center gap-2 rounded-lg border border-[#26272b] bg-[#2b2d31] px-4 py-3 text-xs text-[#949ba4]">
            <Lock className="h-4 w-4 shrink-0" />
            <span>Bạn không có quyền gửi tin nhắn trong kênh này.</span>
          </div>
        </div>
      );
    }

    return (
      <div className="relative shrink-0 px-4 pb-4">
        <TypingIndicator channelId={channelId} currentUserId={currentUserId} />

        {selectionRange &&
          selectionRange.end > selectionRange.start &&
          !(mentionOptions.length > 0 && activeMentionMatch) && (
            <div className="mb-1.5 inline-flex items-center gap-0.5 rounded-lg border border-[#3f4147] bg-[#161122] p-1 shadow-xl">
              {(
                [
                  { marker: "**", label: "In đậm", icon: Bold },
                  { marker: "*", label: "In nghiêng", icon: Italic },
                  { marker: "__", label: "Gạch dưới", icon: Underline },
                  { marker: "~~", label: "Gạch ngang", icon: Strikethrough },
                  { marker: "`", label: "Mã lệnh", icon: Code },
                  { marker: "||", label: "Ẩn nội dung", icon: EyeOff },
                ] as const
              ).map((tool) => {
                const Icon = tool.icon;
                return (
                  <button
                    key={tool.marker}
                    type="button"
                    title={`${tool.label} (${tool.marker}...${tool.marker})`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyFormatMarker(tool.marker);
                    }}
                    className="rounded-md p-1.5 text-[#c4b5fd] transition hover:bg-[var(--zp-accent)] hover:text-white"
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                );
              })}
            </div>
          )}

        {emojiOptions.length > 0 &&
          isEmojiAutocompleteOpen &&
          !(mentionOptions.length > 0 && activeMentionMatch) && (
            <div className="absolute bottom-full left-4 right-4 z-30">
              <EmojiAutocompletePopup
                options={emojiOptions}
                activeIndex={emojiIndex}
                onSelect={insertAutocompleteEmoji}
                onHoverIndex={setEmojiIndex}
              />
            </div>
          )}

        {mentionOptions.length > 0 && activeMentionMatch && (
          <div className="absolute bottom-full left-4 right-4 z-30 mb-1 max-h-56 overflow-y-auto rounded-lg border border-[#1e1f22] bg-[#1e1f22] p-1.5 shadow-2xl">
            <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#949ba4]">
              Gợi ý nhắc tên
            </div>
            {mentionOptions.map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(opt.username);
                }}
                className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition ${
                  idx === mentionIndex
                    ? "bg-[var(--zp-accent)] text-white"
                    : "text-[#dbdee1] hover:bg-[#2b2d31]"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {opt.id !== "everyone" && opt.id !== "here" && (
                    <Avatar
                      name={opt.displayName}
                      avatarUrl={opt.avatarUrl}
                      size="xs"
                      status={opt.status}
                    />
                  )}
                  <span className="truncate font-medium">
                    {opt.displayName}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Pending File / Image Previews */}
        {pendingFiles.length > 0 && (
          <div className="flex flex-wrap gap-2.5 rounded-t-lg border-b border-[#2b2d31] bg-[#2b2d31] p-3">
            {pendingFiles.map((item) => (
              <div
                key={item.id}
                className="relative flex w-36 flex-col overflow-hidden rounded-lg border border-[#1e1f22] bg-[#1e1f22] p-1.5"
              >
                <button
                  type="button"
                  onClick={() => removePendingFile(item.id)}
                  title="Xóa tệp này"
                  className="absolute right-1 top-1 z-10 rounded-full bg-black/75 p-1 text-[#dbdee1] hover:text-rose-400"
                >
                  <X className="h-3 w-3" />
                </button>

                {item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.file.name}
                    loading="lazy"
                    decoding="async"
                    className="h-24 w-full rounded object-cover"
                  />
                ) : (
                  <div className="flex h-24 w-full items-center justify-center rounded bg-[#2b2d31] text-[var(--zp-accent)]">
                    <FileText className="h-9 w-9" />
                  </div>
                )}

                <div className="mt-1.5 truncate text-[11px] font-medium text-white">
                  {item.file.name}
                </div>
                <div className="text-[10px] text-[#949ba4]">
                  {formatFileSize(item.file.size)}
                </div>
              </div>
            ))}
          </div>
        )}

        {replyTo && (
          <div
            className={`flex items-center justify-between border-b border-[#2b2d31] bg-[#2b2d31] px-3 py-1.5 text-xs text-[#b5bac1] ${
              pendingFiles.length === 0 ? "rounded-t-lg" : ""
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <Reply className="h-3.5 w-3.5 shrink-0 text-[var(--zp-accent)]" />
              <span>Đang trả lời</span>
              <strong className="shrink-0 text-white">
                @{getMemberDisplayName(
                  serverMembers.find((m) => m.user_id === replyTo.author_id),
                  replyTo.author.display_name || replyTo.author.username,
                )}
              </strong>
              <span className="truncate text-[#949ba4]">
                —{" "}
                <InlineEmojiText
                  text={formatMessagePreviewText(
                    replyTo.content,
                    replyTo.attachments,
                    replyTo.poll,
                  )}
                />
              </span>
            </div>
            <button
              type="button"
              onClick={onCancelReply}
              className="ml-2 shrink-0 rounded p-0.5 text-[#949ba4] hover:text-white"
              title="Hủy trả lời"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {isRecordingVoice ? (
          <Suspense fallback={null}>
            <VoiceRecorderBar
              channelKey={channelId}
              onSendFile={handleSendVoiceFile}
              onCancel={() => setIsRecordingVoice(false)}
            />
          </Suspense>
        ) : (
        <form
          noValidate
          onSubmit={handleSubmit}
          className={`relative flex items-end gap-2 bg-[#383a40] px-3 py-2 ${
            replyTo || pendingFiles.length > 0 ? "rounded-b-lg" : "rounded-lg"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={handleFileInputChange}
            className="hidden"
          />

          <button
            type="button"
            disabled={uploadingFiles || !canAttachFiles}
            onClick={() => fileInputRef.current?.click()}
            title={
              canAttachFiles
                ? "Đính kèm ảnh, video hoặc tài liệu (tối đa 15MB)"
                : "Bạn không có quyền đính kèm tệp trong kênh này"
            }
            className="rounded-md p-2 text-[#b5bac1] transition hover:bg-[#4e5058] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Paperclip className="h-4 w-4" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              syncSelectionFromEl(e.target);
              if (e.target.value.trim()) {
                sendTyping(channelId);
              }
            }}
            onPaste={handlePaste}
            onSelect={(e) =>
              syncSelectionFromEl(e.target as HTMLTextAreaElement)
            }
            onClick={(e) =>
              syncSelectionFromEl(e.target as HTMLTextAreaElement)
            }
            onMouseUp={(e) =>
              syncSelectionFromEl(e.target as HTMLTextAreaElement)
            }
            onKeyUp={(e) =>
              syncSelectionFromEl(e.target as HTMLTextAreaElement)
            }
            onBlur={() => setSelectionRange(null)}
            onKeyDown={handleComposerKeyDown}
            placeholder={
              channelKind === "voice"
                ? `Nhắn tin vào phòng thoại ${channelName}...`
                : `Nhắn tin vào #${channelName} (bôi đen để định dạng, @nhắc tên, Ctrl+V dán ảnh)`
            }
            className="max-h-32 flex-1 resize-none bg-transparent py-1 text-sm text-white placeholder-[#80848e] outline-none"
          />

          <div className="relative flex shrink-0 items-center gap-1">
            <button
              type="button"
              title="Gửi GIF"
              onClick={(e) => toggleComposerPicker("gif", e.currentTarget)}
              className={`rounded-md px-2 py-1.5 text-[11px] font-bold tracking-wide transition ${
                composerPicker?.tab === "gif"
                  ? "bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white"
                  : "text-[#b5bac1] hover:bg-[#4e5058] hover:text-white"
              }`}
            >
              GIF
            </button>

            <button
              type="button"
              title="Chèn biểu cảm"
              onClick={(e) => toggleComposerPicker("emoji", e.currentTarget)}
              className={`rounded-md p-2 transition ${
                composerPicker?.tab === "emoji"
                  ? "bg-[#b545f0] text-white"
                  : "text-[#b5bac1] hover:bg-[#4e5058] hover:text-white"
              }`}
            >
              <Smile className="h-4 w-4" />
            </button>

            {composerPicker && (
              <Suspense fallback={null}>
                <EmojiGifPicker
                  initialTab={composerPicker.tab}
                  showGifTab
                  mode="composer"
                  serverId={serverId}
                  anchorRect={composerPicker.rect}
                  anchorElement={composerPicker.element}
                  align="right"
                  position="top"
                  onSelect={insertEmojiIntoDraft}
                  onSelectGif={handleSendGif}
                  onClose={() => setComposerPicker(null)}
                />
              </Suspense>
            )}

            {channelKind === "text" &&
              canSendMessages &&
              !isTimedOutActive &&
              !isRecordingVoice && (
                <button
                  type="button"
                  disabled={
                    uploadingFiles ||
                    Boolean(editingMessageId) ||
                    slowmodeRemainingSec > 0
                  }
                  title={
                    slowmodeRemainingSec > 0
                      ? `Đợi ${slowmodeRemainingSec} giây`
                      : "Tạo bình chọn"
                  }
                  onClick={() => {
                    setComposerPicker(null);
                    setShowPollModal(true);
                  }}
                  className="rounded-md p-2 text-[#b5bac1] transition hover:bg-[#4e5058] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <BarChart2 className="h-4 w-4" />
                </button>
              )}

            {canAttachFiles && (
              <button
                type="button"
                disabled={
                  uploadingFiles ||
                  Boolean(editingMessageId) ||
                  wsStatus !== "connected"
                }
                title="Ghi tin nhắn thoại"
                onClick={() => {
                  setComposerPicker(null);
                  setIsRecordingVoice(true);
                }}
                className="rounded-md p-2 text-[#b5bac1] transition hover:bg-[#4e5058] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Mic className="h-4 w-4" />
              </button>
            )}

            <button
              type="submit"
              disabled={!canSend}
              title={
                slowmodeRemainingSec > 0
                  ? `Chế độ chậm: đợi ${slowmodeRemainingSec} giây`
                  : "Gửi tin nhắn"
              }
              className="btn-accent-gradient rounded-md p-2 text-white transition disabled:cursor-not-allowed disabled:opacity-40"
            >
              {uploadingFiles ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          </div>
        </form>
        )}

        {slowmodeSeconds > 0 && (
          <div className="mt-1.5 flex items-center justify-between gap-2 px-1 text-[11px] text-[#949ba4]">
            <div className="flex items-center gap-1.5">
              <Clock className="h-3 w-3 shrink-0 text-[#e879f9]" />
              <span>
                Chế độ chậm: {formatSlowmodeDuration(slowmodeSeconds)}
                {canBypassSlowmode ? " (miễn trừ)" : ""}
              </span>
            </div>
            {slowmodeRemainingSec > 0 && (
              <span className="font-mono font-semibold text-amber-300">
                Đợi{" "}
                {slowmodeRemainingSec >= 60
                  ? formatCountdown(slowmodeRemainingSec)
                  : `${slowmodeRemainingSec} giây`}
              </span>
            )}
          </div>
        )}

        {showPollModal && (
          <Suspense fallback={null}>
            <CreatePollModal
              open={showPollModal}
              channelId={channelId}
              channelName={channelName}
              token={token}
              onClose={() => setShowPollModal(false)}
            />
          </Suspense>
        )}
      </div>
    );
  },
);
