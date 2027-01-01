import { DragEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Hash, Inbox, Loader2, MessageSquareText, Pin, Search, Tv, Upload, Users, Volume2 } from "lucide-react";
import {
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import { useGamingModeStore } from "../stores/gamingModeStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useThreadStore } from "../stores/threadStore";
import { useVoiceStore } from "../stores/voiceStore";
import type {
  Attachment,
  ChannelPermissionOverwrite,
  Message,
  Role,
  ServerMember,
} from "../types/api";
import type { LightboxImage } from "./ImageLightbox";
import { formatDateDivider, isSameLocalDay } from "../lib/dateFormat";
import {
  JumpToPresentPill,
  LoadOlderPill,
  useMessageScrollAnchor,
} from "./JumpToPresentPill";
import { MembersSidebar } from "./MembersSidebar";
import { MessageInput, type MessageInputHandle } from "./MessageInput";
import { MessageItem } from "./MessageItem";

const ImageLightbox = lazy(() =>
  import("./ImageLightbox").then((m) => ({ default: m.ImageLightbox })),
);
const MessageSearchPanel = lazy(() =>
  import("./MessageSearchPanel").then((m) => ({ default: m.MessageSearchPanel })),
);
const CreateThreadModal = lazy(() => import("./CreateThreadModal"));
const ThreadsListPopover = lazy(() => import("./ThreadsListPopover"));
const ThreadPanel = lazy(() => import("./ThreadPanel"));
const VoiceStage = lazy(() =>
  import("./VoiceStage").then((m) => ({ default: m.VoiceStage })),
);
const PinnedMessagesPopover = lazy(() =>
  import("./PinnedMessagesPopover").then((m) => ({
    default: m.PinnedMessagesPopover,
  })),
);
const InboxPopover = lazy(() =>
  import("./InboxPopover").then((m) => ({ default: m.InboxPopover })),
);

const EMPTY_MESSAGES: Message[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_ROLES: Role[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

export function ChatArea() {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentUsername = useAuthStore((s) => s.user?.username ?? null);
  const currentDisplayName = useAuthStore(
    (s) => s.user?.display_name ?? null,
  );
  const currentAvatarUrl = useAuthStore((s) => s.user?.avatar_url ?? null);

  const activeServerId = useChatStore((s) => s.activeServerId);
  const activeChannelId = useChatStore((s) => s.activeChannelId);
  const activeServer = useChatStore((s) =>
    s.activeServerId
      ? (s.servers.find((srv) => srv.id === s.activeServerId) ?? null)
      : null,
  );
  const activeChannel =
    activeServer?.channels.find((c) => c.id === activeChannelId) ?? null;

  const messages = useChatStore((s) =>
    s.activeChannelId
      ? (s.messagesByChannel[s.activeChannelId] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES,
  );
  const hasMore = useChatStore((s) =>
    s.activeChannelId ? Boolean(s.hasMoreByChannel[s.activeChannelId]) : false,
  );
  const hasNewer = useChatStore((s) =>
    s.activeChannelId ? Boolean(s.hasNewerByChannel[s.activeChannelId]) : false,
  );
  const isLoadingNewer = useChatStore((s) =>
    s.activeChannelId
      ? Boolean(s.loadingNewerByChannel[s.activeChannelId])
      : false,
  );
  const detachedNewCount = useChatStore((s) =>
    s.activeChannelId
      ? (s.detachedNewCountByChannel[s.activeChannelId] ?? 0)
      : 0,
  );
  const isLoadingMessages = useChatStore(
    (s) =>
      Boolean(s.activeChannelId) &&
      s.loadingMessagesChannelId === s.activeChannelId,
  );
  const wsError = useChatStore((s) => s.wsError);
  const jumpNotice = useChatStore((s) => s.jumpNotice);
  const scrollTarget = useChatStore((s) => s.scrollTarget);
  const presentScrollTarget = useChatStore((s) => s.presentScrollTarget);

  const loadOlderMessages = useChatStore((s) => s.loadOlderMessages);
  const loadNewerMessages = useChatStore((s) => s.loadNewerMessages);
  const jumpToMessage = useChatStore((s) => s.jumpToMessage);
  const jumpToPresent = useChatStore((s) => s.jumpToPresent);
  const loadServerMembers = useChatStore((s) => s.loadServerMembers);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const clearWsError = useChatStore((s) => s.clearWsError);
  const clearJumpNotice = useChatStore((s) => s.clearJumpNotice);
  const clearScrollTarget = useChatStore((s) => s.clearScrollTarget);
  const clearPresentScrollTarget = useChatStore(
    (s) => s.clearPresentScrollTarget,
  );
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const isWindowBackgrounded = useGamingModeStore(
    (s) => s.isWindowBackgrounded,
  );
  const suspendBackgroundUi = gamingMode && isWindowBackgrounded;
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const voiceActiveChannelId = useVoiceStore((s) => s.activeChannelId);
  const showVoiceStage = useVoiceStore((s) => s.showVoiceStage);
  const voiceVideoTracks = useVoiceStore((s) => s.videoTracks);
  const watchedStreamKeys = useVoiceStore((s) => s.watchedStreamKeys);
  const voiceVideoCount = voiceVideoTracks.length;
  const setShowVoiceStage = useVoiceStore((s) => s.setShowVoiceStage);

  const [stageLayout, setStageLayout] = useState<"side" | "full">("side");
  const activeMembers = useChatStore((s) =>
    s.activeServerId
      ? (s.membersByServer[s.activeServerId] ?? EMPTY_MEMBERS)
      : EMPTY_MEMBERS,
  );
  const activeRoles = useChatStore((s) =>
    s.activeServerId
      ? (s.rolesByServer[s.activeServerId] ?? EMPTY_ROLES)
      : EMPTY_ROLES,
  );
  const activeOverwrites = useChatStore((s) =>
    s.activeServerId
      ? (s.overwritesByServer[s.activeServerId] ?? EMPTY_OVERWRITES)
      : EMPTY_OVERWRITES,
  );
  const rolePreview = useChatStore((s) => s.rolePreview);

  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [showPins, setShowPins] = useState(false);
  const [showThreads, setShowThreads] = useState(false);
  const [createThreadParent, setCreateThreadParent] = useState<Message | null>(
    null,
  );
  const [showInbox, setShowInbox] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const [highlightedMessageId, setHighlightedMessageId] = useState<
    string | null
  >(null);

  const activeThreadId = useThreadStore((s) => s.activeThreadId);
  const closeThread = useThreadStore((s) => s.closeThread);

  const inboxItems = useNotificationStore((s) => s.inboxItems);
  const pendingJumpMessage = useNotificationStore((s) => s.pendingJumpMessage);
  const setPendingJumpMessage = useNotificationStore(
    (s) => s.setPendingJumpMessage,
  );
  const unreadInboxCount = useMemo(
    () => inboxItems.filter((item) => !item.is_read).length,
    [inboxItems],
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isJumpingToPresent, setIsJumpingToPresent] = useState(false);

  const messageInputRef = useRef<MessageInputHandle | null>(null);
  const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);

  const lastMessage = messages[messages.length - 1] ?? null;
  const hasActiveJumpTarget = Boolean(
    (scrollTarget && scrollTarget.channelId === activeChannelId) ||
      (pendingJumpMessage && pendingJumpMessage.channelId === activeChannelId),
  );
  const handleLoadNewer = useCallback(() => {
    if (activeChannelId) {
      void loadNewerMessages(activeChannelId, token);
    }
  }, [activeChannelId, loadNewerMessages, token]);

  const {
    isScrolledUp,
    scrolledNewCount,
    scrollContainerRef,
    scrollContentRef,
    messagesEndRef,
    scrollToBottom,
    cancelProgrammaticScroll,
    capturePrependAnchor,
    handleScroll: handleMessageListScroll,
    handleWheel: handleMessageListWheel,
  } = useMessageScrollAnchor({
    channelId: activeChannelId,
    hasActiveChannel: Boolean(activeChannel),
    messages,
    isOwnLastMessage: Boolean(
      currentUserId && lastMessage?.author_id === currentUserId,
    ),
    hasNewer,
    isLoadingNewer,
    hasActiveJumpTarget,
    gamingMode,
    layoutKey: rolePreview,
    onLoadNewer: handleLoadNewer,
  });

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setReplyTo(null);
    setShowPins(false);
    setShowThreads(false);
    setCreateThreadParent(null);
    setUploadError(null);
    clearJumpNotice();
    setLightboxIndex(null);
    setIsJumpingToPresent(false);
  }, [activeChannelId, clearJumpNotice]);

  useEffect(() => {
    setShowSearch(false);
    clearJumpNotice();
  }, [activeServerId, clearJumpNotice]);

  const handleJumpToPresent = useCallback(async () => {
    if (hasNewer && activeChannelId) {
      if (isJumpingToPresent) return;
      setIsJumpingToPresent(true);
      try {
        await jumpToPresent(activeChannelId, token);
        if (!useChatStore.getState().hasNewerByChannel[activeChannelId]) {
          window.requestAnimationFrame(() => {
            scrollToBottom(!gamingMode);
          });
        }
      } finally {
        setIsJumpingToPresent(false);
      }
      return;
    }
    scrollToBottom(!gamingMode);
  }, [
    hasNewer,
    activeChannelId,
    isJumpingToPresent,
    jumpToPresent,
    token,
    gamingMode,
    scrollToBottom,
  ]);

  const handleLoadOlderMessages = useCallback(async () => {
    if (!token || !activeChannelId) return;
    capturePrependAnchor();
    await loadOlderMessages(token, activeChannelId);
  }, [token, activeChannelId, capturePrependAnchor, loadOlderMessages]);

  const channelImages = useMemo<Array<LightboxImage & { id: string }>>(() => {
    const result: Array<LightboxImage & { id: string }> = [];
    for (const msg of messages) {
      if (!msg.attachments || msg.attachments.length === 0) continue;
      const isSelfMsg = currentUserId === msg.author_id;
      const authorMember = activeMembers.find(
        (m) => m.user_id === msg.author_id,
      );
      const senderName =
        authorMember?.nickname?.trim() ||
        (isSelfMsg ? currentDisplayName : undefined) ||
        getMemberDisplayName(
          authorMember,
          msg.author.display_name || msg.author.username,
        );
      for (const att of msg.attachments) {
        if (att.content_type.toLowerCase().startsWith("image/")) {
          result.push({
            id: att.id,
            url: att.url,
            name: att.filename,
            senderName,
            createdAt: att.created_at || msg.created_at,
          });
        }
      }
    }
    return result;
  }, [messages, currentUserId, currentDisplayName, activeMembers]);

  const handleOpenImage = useCallback(
    (att: Attachment) => {
      const idx = channelImages.findIndex(
        (img) => img.id === att.id || img.url === att.url,
      );
      setLightboxIndex(idx >= 0 ? idx : 0);
    },
    [channelImages],
  );

  const registerRef = useCallback(
    (id: string, el: HTMLDivElement | null) => {
      if (el) {
        messageRefs.current.set(id, el);
      } else {
        messageRefs.current.delete(id);
      }
    },
    [],
  );

  const scrollToMessage = useCallback(
    (messageId: string) => {
      cancelProgrammaticScroll();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    let attempts = 0;
    const tryScroll = () => {
      scrollRafRef.current = null;
      const el = messageRefs.current.get(messageId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightedMessageId(messageId);
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current);
        }
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlightedMessageId((prev) =>
            prev === messageId ? null : prev,
          );
        }, 2300);
        return;
      }
      if (attempts < 10) {
        attempts += 1;
        scrollRafRef.current = window.requestAnimationFrame(tryScroll);
      }
    };
    scrollRafRef.current = window.requestAnimationFrame(tryScroll);
  }, [cancelProgrammaticScroll]);

  useEffect(() => {
    if (!scrollTarget || scrollTarget.channelId !== activeChannelId) return;
    scrollToMessage(scrollTarget.messageId);
    clearScrollTarget();
  }, [scrollTarget, activeChannelId, scrollToMessage, clearScrollTarget]);

  useEffect(() => {
    if (
      !presentScrollTarget ||
      presentScrollTarget.channelId !== activeChannelId
    ) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      scrollToBottom(!gamingMode);
    });
    clearPresentScrollTarget();
    return () => window.cancelAnimationFrame(frame);
  }, [
    presentScrollTarget,
    activeChannelId,
    gamingMode,
    scrollToBottom,
    clearPresentScrollTarget,
  ]);

  useEffect(() => {
    if (!pendingJumpMessage || activeChannelId !== pendingJumpMessage.channelId) {
      return;
    }
    const target = pendingJumpMessage;
    setPendingJumpMessage(null);
    void jumpToMessage(target.channelId, target.messageId, token);
  }, [
    pendingJumpMessage,
    activeChannelId,
    jumpToMessage,
    token,
    setPendingJumpMessage,
  ]);

  const handleJumpToChannelMessage = useCallback(
    async (messageId: string) => {
      if (!activeChannelId) return;
      await jumpToMessage(activeChannelId, messageId, token);
    },
    [activeChannelId, jumpToMessage, token],
  );

  const openSearch = useCallback(() => {
    setShowSearch(true);
    setShowMembers(false);
    setShowPins(false);
    setShowInbox(false);
    setShowThreads(false);
    closeThread();
    setSearchFocusSignal((n) => n + 1);
    if (token && activeServerId && activeMembers.length === 0) {
      void loadServerMembers(token, activeServerId);
    }
  }, [token, activeServerId, activeMembers.length, loadServerMembers, closeThread]);

  useEffect(() => {
    if (activeThreadId !== null) {
      setShowSearch(false);
      setShowMembers(false);
    }
  }, [activeThreadId]);

  useEffect(() => {
    if (!activeChannel || suspendBackgroundUi) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "f"
      ) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeChannel, suspendBackgroundUi, openSearch]);


  const handleReply = useCallback((msg: Message) => {
    setReplyTo(msg);
    requestAnimationFrame(() => messageInputRef.current?.focus());
  }, []);

  const handleCancelReply = useCallback(() => {
    setReplyTo(null);
  }, []);

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (activeChannelId && e.dataTransfer.files.length > 0) {
      messageInputRef.current?.addFiles(e.dataTransfer.files);
    }
  };

  const handleOpenVoiceChat = useCallback(() => {
    if (token && voiceActiveChannelId) {
      void selectChannel(token, voiceActiveChannelId);
    }
    setStageLayout("side");
  }, [token, voiceActiveChannelId, selectChannel]);

  const { isEffectiveOwner, channelPerms } =
    resolveEffectiveChannelPermissions(
      activeServer,
      activeChannel,
      currentUserId,
      activeRoles,
      activeOverwrites,
      rolePreview,
    );
  const canViewChannel = Boolean(
    activeChannel &&
      (isEffectiveOwner || hasPermission(channelPerms, PERM.VIEW_CHANNEL)),
  );
  const canReadHistory = Boolean(
    activeChannel &&
      (isEffectiveOwner ||
        hasPermission(channelPerms, PERM.READ_MESSAGE_HISTORY)),
  );
  const canManageMessages = Boolean(
    activeChannel &&
      (isEffectiveOwner || hasPermission(channelPerms, PERM.MANAGE_MESSAGES)),
  );
  const canSendMessages = Boolean(
    activeChannel &&
      (isEffectiveOwner || hasPermission(channelPerms, PERM.SEND_MESSAGES)),
  );
  const canAttachFiles = Boolean(
    activeChannel &&
      (isEffectiveOwner || hasPermission(channelPerms, PERM.ATTACH_FILES)),
  );
  const canAddReactions = Boolean(
    activeChannel &&
      (isEffectiveOwner || hasPermission(channelPerms, PERM.ADD_REACTIONS)),
  );
  const myMember = currentUserId
    ? activeMembers.find((m) => m.user_id === currentUserId)
    : undefined;
  const [, setTimeoutTick] = useState(0);
  useEffect(() => {
    const until = myMember?.timeout_until;
    if (!until) return;
    const targetMs = Date.parse(until);
    if (!Number.isFinite(targetMs)) return;
    const remainingMs = targetMs - Date.now();
    if (remainingMs <= 0) return;
    const timer = window.setTimeout(
      () => setTimeoutTick((n) => n + 1),
      Math.min(remainingMs + 50, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [myMember?.timeout_until]);
  const selfTimedOut = isTimedOut(myMember?.timeout_until);

  return (
    <main
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex h-full min-w-0 flex-1 flex-col bg-[#313338]"
    >
      {/* Drag & Drop Overlay (solid translucent surface, no backdrop-blur) */}
      {isDragging && activeChannel && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-[#1e1f22]/85">
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-[var(--zp-accent)] bg-[#2b2d31] px-8 py-6 text-center shadow-2xl">
            <Upload className="h-8 w-8 text-[var(--zp-accent)]" />
            <div className="text-sm font-bold text-white">
              Thả tệp để đính kèm vào{" "}
              {activeChannel.kind === "voice"
                ? `phòng thoại ${activeChannel.name}`
                : `#${activeChannel.name}`}
            </div>
            <div className="text-xs text-[#949ba4]">
              Hỗ trợ ảnh, video, âm thanh và tài liệu (tối đa 15MB/tệp)
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[#1e1f22] px-3 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {activeChannel?.kind === "voice" ? (
            <Volume2 className="h-5 w-5 shrink-0 text-[#23a55a]" />
          ) : (
            <Hash className="h-5 w-5 shrink-0 text-[#80848e]" />
          )}
          <h2 className="min-w-0 truncate text-sm font-bold text-white">
            {activeChannel ? activeChannel.name : "Chọn một kênh chat"}
          </h2>
          {activeChannel?.kind === "text" && activeChannel.topic && (
            <>
              <span className="hidden h-4 w-[1px] shrink-0 bg-[#3f4147] sm:inline-block" />
              <span
                title={activeChannel.topic}
                className="hidden min-w-0 truncate text-xs text-[#949ba4] sm:inline-block"
              >
                {activeChannel.topic}
              </span>
            </>
          )}
          {activeChannel?.kind === "voice" && (
            <span className="hidden shrink-0 whitespace-nowrap rounded bg-[#23a55a]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#23a55a] lg:inline-block">
              Chat phòng thoại
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          {voiceConnectionState === "connected" && (
            <button
              type="button"
              title={
                showVoiceStage ? "Ẩn Sân khấu phát" : "Xem Sân khấu phát"
              }
              onClick={() => setShowVoiceStage(!showVoiceStage)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 font-semibold transition ${
                showVoiceStage
                  ? "bg-[var(--zp-accent)] text-white"
                  : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#383a40]"
              }`}
            >
              <Tv className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Sân khấu</span>
              <span className="hidden xl:inline"> phát</span>
              {voiceVideoCount > 0 && (
                <span className="shrink-0 rounded bg-rose-600 px-1 py-0.5 text-[9px] font-bold text-white">
                  TRỰC TIẾP {voiceVideoCount}
                </span>
              )}
            </button>
          )}

          {activeChannel && (
            <>
              {activeChannel.kind === "text" && (
                <button
                  type="button"
                  data-threads-toggle="true"
                  title="Luồng thảo luận"
                  onClick={() => {
                    setShowThreads((prev) => !prev);
                    setShowPins(false);
                    setShowInbox(false);
                  }}
                  className={`shrink-0 rounded p-1.5 transition hover:bg-[#383a40] ${
                    showThreads ? "bg-[#383a40] text-white" : "text-[#b5bac1]"
                  }`}
                >
                  <MessageSquareText className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                data-pin-toggle="true"
                title="Tin nhắn đã ghim"
                onClick={() => {
                  setShowPins((prev) => !prev);
                  setShowThreads(false);
                }}
                className={`shrink-0 rounded p-1.5 transition hover:bg-[#383a40] ${
                  showPins ? "bg-[#383a40] text-white" : "text-[#b5bac1]"
                }`}
              >
                <Pin className="h-4 w-4" />
              </button>

              <button
                type="button"
                title="Danh sách thành viên"
                onClick={() => {
                  const next = !showMembers;
                  setShowMembers(next);
                  if (next) {
                    setShowSearch(false);
                    closeThread();
                  }
                  if (next && token && activeServerId) {
                    void loadServerMembers(token, activeServerId);
                  }
                }}
                className={`shrink-0 rounded p-1.5 transition hover:bg-[#383a40] ${
                  showMembers ? "bg-[#383a40] text-white" : "text-[#b5bac1]"
                }`}
              >
                <Users className="h-4 w-4" />
              </button>

              <button
                type="button"
                title="Tìm kiếm tin nhắn (Ctrl+F)"
                onClick={() => {
                  if (showSearch) {
                    setShowSearch(false);
                  } else {
                    openSearch();
                  }
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition ${
                  showSearch
                    ? "border-[#e879f9]/60 bg-[#b545f0]/25 text-white"
                    : "border-purple-500/20 bg-[#1b1230] text-[#b5bac1] hover:border-purple-400/40 hover:text-white"
                }`}
              >
                <Search className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Tìm kiếm</span>
                <kbd className="hidden rounded bg-[#251c38] px-1 py-0.5 text-[10px] font-medium text-[#9a8ec2] md:inline">
                  Ctrl+F
                </kbd>
              </button>
            </>
          )}

          <button
            type="button"
            title="Hộp thư thông báo"
            onClick={() => {
              setShowThreads(false);
              setShowInbox((prev) => !prev);
            }}
            className={`relative shrink-0 rounded p-1.5 transition hover:bg-[#383a40] ${
              showInbox ? "bg-[#383a40] text-white" : "text-[#b5bac1]"
            }`}
          >
            <Inbox className="h-4 w-4" />
            {unreadInboxCount > 0 && (
              <span className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white">
                {unreadInboxCount > 99 ? "99+" : unreadInboxCount}
              </span>
            )}
          </button>
        </div>
      </header>

      {showInbox && !suspendBackgroundUi && (
        <Suspense fallback={null}>
          <InboxPopover onClose={() => setShowInbox(false)} />
        </Suspense>
      )}

      {showPins && activeChannelId && !suspendBackgroundUi && (
        <Suspense fallback={null}>
          <PinnedMessagesPopover
            channelId={activeChannelId}
            onClose={() => setShowPins(false)}
          />
        </Suspense>
      )}

      {showThreads && activeChannelId && !suspendBackgroundUi && (
        <Suspense fallback={null}>
          <ThreadsListPopover
            channelId={activeChannelId}
            onClose={() => setShowThreads(false)}
          />
        </Suspense>
      )}

      {(wsError || uploadError) && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-500/15 px-4 py-2 text-xs text-rose-300">
          <span>{uploadError ?? wsError}</span>
          <button
            type="button"
            onClick={() => {
              setUploadError(null);
              clearWsError();
            }}
            className="font-semibold hover:text-white"
          >
            Đóng
          </button>
        </div>
      )}

      {jumpNotice && (
        <div className="flex items-center justify-between border-b border-purple-500/25 bg-[#23163b] px-4 py-1.5 text-xs text-[#e9d5ff]">
          <span>{jumpNotice}</span>
          <button
            type="button"
            onClick={clearJumpNotice}
            className="font-semibold text-[#f0abfc] hover:text-white"
          >
            Đóng
          </button>
        </div>
      )}

      {(() => {
        const chatPane = !activeChannel ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[#949ba4]">
            <span>
              Hãy chọn hoặc tạo một Máy chủ và kênh văn bản / phòng thoại để bắt đầu trò chuyện.
            </span>
            {voiceConnectionState === "connected" &&
              voiceActiveChannelId &&
              token && (
                <button
                  type="button"
                  onClick={handleOpenVoiceChat}
                  className="btn-accent-gradient rounded-md px-3 py-1.5 text-xs font-semibold text-white transition"
                >
                  Mở Chat phòng thoại
                </button>
              )}
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Message List */}
            <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={scrollContainerRef}
              onScroll={handleMessageListScroll}
              onWheel={handleMessageListWheel}
              className="@container flex-1 overflow-y-auto px-4 py-4"
            >
              {hasMore && (
                <div className="mb-4 flex justify-center">
                  <LoadOlderPill
                    loading={isLoadingMessages}
                    isGamingMode={gamingMode}
                    onClick={() => {
                      void handleLoadOlderMessages();
                    }}
                  />
                </div>
              )}

              {!canViewChannel ? (
                <div className="flex h-full items-center justify-center text-center text-sm text-[#9A8EC2]">
                  Vai trò đang xem trước không có quyền xem kênh này.
                </div>
              ) : !canReadHistory ? (
                <div className="flex h-full items-center justify-center text-center text-sm text-[#9A8EC2]">
                  Bạn không có quyền đọc lịch sử tin nhắn trong kênh này.
                </div>
              ) : isLoadingMessages && messages.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[#949ba4]">
                  <Loader2 className="h-6 w-6 animate-spin" />
                </div>
              ) : messages.length === 0 ? (
                <div className="py-10 text-center text-sm text-[#949ba4]">
                  Chưa có tin nhắn nào trong{" "}
                  <span className="font-semibold text-white">
                    {activeChannel.kind === "voice"
                      ? `phòng thoại ${activeChannel.name}`
                      : `#${activeChannel.name}`}
                  </span>
                  . Hãy gửi lời chào đầu tiên!
                </div>
              ) : (
                <div ref={scrollContentRef} className="space-y-1">
                  {messages.map((msg, idx) => {
                    const prev = idx > 0 ? messages[idx - 1] : null;
                    const next =
                      idx + 1 < messages.length ? messages[idx + 1] : null;
                    const msgTime = Date.parse(msg.created_at);
                    const prevTime = prev ? Date.parse(prev.created_at) : NaN;
                    const nextTime = next ? Date.parse(next.created_at) : NaN;

                    const isSameDayPrev = prev
                      ? isSameLocalDay(prev.created_at, msg.created_at)
                      : false;
                    const isSameDayNext = next
                      ? isSameLocalDay(msg.created_at, next.created_at)
                      : false;
                    const dateDividerLabel = !isSameDayPrev
                      ? formatDateDivider(msg.created_at)
                      : "";

                    const isGroupedWithPrev = Boolean(
                      prev &&
                        isSameDayPrev &&
                        prev.author_id === msg.author_id &&
                        !msg.reply_to &&
                        Number.isFinite(msgTime) &&
                        Number.isFinite(prevTime) &&
                        msgTime - prevTime < 3 * 60 * 1000,
                    );

                    const isGroupedWithNext = Boolean(
                      next &&
                        isSameDayNext &&
                        next.author_id === msg.author_id &&
                        !next.reply_to &&
                        Number.isFinite(msgTime) &&
                        Number.isFinite(nextTime) &&
                        nextTime - msgTime < 3 * 60 * 1000,
                    );

                    return (
                      <div key={msg.id}>
                        {dateDividerLabel && (
                          <div className="my-3 flex select-none items-center gap-3 px-2">
                            <div className="h-px flex-1 bg-purple-500/20" />
                            <span className="shrink-0 text-[11px] font-semibold text-[#9a8ec2]">
                              {dateDividerLabel}
                            </span>
                            <div className="h-px flex-1 bg-purple-500/20" />
                          </div>
                        )}
                        <MessageItem
                          message={msg}
                          channelId={activeChannel.id}
                        token={token}
                        currentUserId={currentUserId}
                        currentUsername={currentUsername}
                        currentDisplayName={currentDisplayName}
                        currentAvatarUrl={currentAvatarUrl}
                        currentRoleColor={myMember?.role_color ?? null}
                        canManageMessages={canManageMessages}
                        canSendMessages={canSendMessages}
                        canAddReactions={canAddReactions && !selfTimedOut}
                        isSelfTimedOut={selfTimedOut}
                        isHighlighted={highlightedMessageId === msg.id}
                        isGroupedWithPrev={isGroupedWithPrev}
                        isGroupedWithNext={isGroupedWithNext}
                        onReply={handleReply}
                        onCreateThread={setCreateThreadParent}
                        onJumpToMessage={handleJumpToChannelMessage}
                          onOpenImage={handleOpenImage}
                          registerRef={registerRef}
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {isLoadingNewer && (
                <div className="mt-3 flex items-center justify-center gap-1.5 py-1 text-xs text-[#c4b5fd]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e879f9]" />
                  <span>Đang tải tin nhắn mới hơn...</span>
                </div>
              )}

              <div
                ref={messagesEndRef}
                className="h-px w-full shrink-0"
                aria-hidden="true"
              />
            </div>

            <JumpToPresentPill
              visible={hasNewer || isScrolledUp}
              isDetached={hasNewer}
              newCount={hasNewer ? detachedNewCount : scrolledNewCount}
              loading={isJumpingToPresent}
              isGamingMode={gamingMode}
              onClick={() => void handleJumpToPresent()}
            />
            </div>

            <MessageInput
              ref={messageInputRef}
              channelId={activeChannel.id}
              channelName={activeChannel.name}
              channelKind={activeChannel.kind}
              serverId={activeServerId}
              token={token}
              currentUserId={currentUserId}
              canSendMessages={canSendMessages}
              canAttachFiles={canAttachFiles}
              timeoutUntil={myMember?.timeout_until ?? null}
              replyTo={replyTo}
              onCancelReply={handleCancelReply}
              onUploadError={setUploadError}
            />
          </div>
        );

        const hasWatchedStream = voiceVideoTracks.some((t) =>
          Boolean(watchedStreamKeys[t.key]),
        );
        const stageMounted =
          voiceConnectionState === "connected" &&
          (showVoiceStage || hasWatchedStream);
        const stageActive =
          voiceConnectionState === "connected" && showVoiceStage;
        const isFullStage = stageActive && stageLayout === "full";
        const isSideStage = stageActive && stageLayout === "side";

        return (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {stageMounted && (
              <Suspense fallback={<div className="flex-1 bg-[#0f0a1a]" />}>
                <VoiceStage
                  layoutMode={stageLayout}
                  minimized={!showVoiceStage}
                  onToggleLayout={() =>
                    setStageLayout((prev) => (prev === "side" ? "full" : "side"))
                  }
                  onOpenVoiceChat={handleOpenVoiceChat}
                  isVoiceChatActive={
                    Boolean(voiceActiveChannelId) &&
                    activeChannelId === voiceActiveChannelId
                  }
                  onHideStage={() => setShowVoiceStage(false)}
                  onExpandStage={() => setShowVoiceStage(true)}
                />
              </Suspense>
            )}

            <div
              className={
                isFullStage
                  ? "hidden"
                  : isSideStage
                    ? "flex min-h-0 w-[360px] shrink-0 flex-col border-l border-[#1e1f22] bg-[#313338] lg:w-[400px]"
                    : "flex min-h-0 min-w-0 flex-1 flex-col"
              }
            >
              {chatPane}
            </div>

            {!stageActive &&
              activeChannel &&
              showMembers &&
              !showSearch &&
              activeThreadId === null &&
              !suspendBackgroundUi &&
              activeServerId &&
              activeServer && (
                <MembersSidebar
                  serverId={activeServerId}
                  ownerId={activeServer.owner_id}
                />
              )}

            {!stageActive &&
              activeChannel &&
              showSearch &&
              activeThreadId === null &&
              !suspendBackgroundUi &&
              activeServerId &&
              activeServer && (
                <Suspense fallback={null}>
                  <MessageSearchPanel
                    mode="server"
                    serverId={activeServerId}
                    activeChannelId={activeChannelId}
                    channels={activeServer.channels}
                    members={activeMembers}
                    focusSignal={searchFocusSignal}
                    onClose={() => setShowSearch(false)}
                  />
                </Suspense>
              )}

            {!stageActive &&
              activeChannel &&
              activeThreadId !== null &&
              !suspendBackgroundUi && (
                <Suspense fallback={null}>
                  <ThreadPanel key={activeThreadId} threadId={activeThreadId} />
                </Suspense>
              )}
          </div>
        );
      })()}

      {lightboxIndex !== null && channelImages.length > 0 && (
        <Suspense fallback={null}>
          <ImageLightbox
            images={channelImages}
            initialIndex={lightboxIndex}
            onClose={() => setLightboxIndex(null)}
          />
        </Suspense>
      )}

      {createThreadParent && activeChannelId && (
        <Suspense fallback={null}>
          <CreateThreadModal
            channelId={activeChannelId}
            parentMessage={createThreadParent}
            onClose={() => setCreateThreadParent(null)}
          />
        </Suspense>
      )}
    </main>
  );
}
