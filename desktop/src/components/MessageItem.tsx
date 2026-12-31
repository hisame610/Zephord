import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Check,
  CornerUpLeft,
  Lock,
  MessageSquarePlus,
  MessageSquareText,
  Pencil,
  Pin,
  PinOff,
  Reply,
  SmilePlus,
  Trash2,
  X,
} from "lucide-react";
import {
  formatFullDateTime,
  formatMessageTimestamp,
} from "../lib/dateFormat";
import { hasMentionForUser } from "../lib/mentions";
import { getMemberDisplayName, useChatStore } from "../stores/chatStore";
import { useThreadStore } from "../stores/threadStore";
import type { Attachment, Message } from "../types/api";
import { Avatar } from "./Avatar";
import { InlineEmojiText, ReactionEmoji } from "./CustomEmoji";
import { QUICK_EMOJIS } from "../lib/quickEmojis";

const EmojiGifPicker = lazy(() =>
  import("./EmojiPicker").then((m) => ({ default: m.EmojiGifPicker })),
);
const PollCard = lazy(() => import("./PollCard"));
import { extractStandaloneGifUrl } from "../lib/gifFavorites";
import { LinkPreviewList } from "./LinkPreviewList";
import {
  formatMessagePreviewText,
  formatPollPreviewText,
} from "../lib/voiceMessage";
import { MessageAttachments } from "./MessageAttachments";
import { MessageContent } from "./MessageContent";
import { StandaloneGifMessage } from "./StandaloneGifMessage";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

interface MessageItemProps {
  message: Message;
  channelId: string;
  token: string | null;
  currentUserId: string | null;
  currentUsername: string | null;
  currentDisplayName: string | null;
  currentAvatarUrl: string | null;
  currentRoleColor?: string | null;
  canManageMessages: boolean;
  canSendMessages?: boolean;
  canAddReactions?: boolean;
  isSelfTimedOut?: boolean;
  isHighlighted: boolean;
  isGroupedWithPrev?: boolean;
  isGroupedWithNext?: boolean;
  onReply: (message: Message) => void;
  onCreateThread?: (message: Message) => void;
  onJumpToMessage: (messageId: string) => void;
  onOpenImage?: (attachment: Attachment) => void;
  registerRef: (id: string, el: HTMLDivElement | null) => void;
}

export const MessageItem = memo(function MessageItem({
  message: msg,
  channelId,
  token,
  currentUserId,
  currentUsername,
  currentDisplayName,
  currentAvatarUrl,
  currentRoleColor,
  canManageMessages,
  canSendMessages = true,
  canAddReactions = true,
  isSelfTimedOut = false,
  isHighlighted,
  isGroupedWithPrev = false,
  isGroupedWithNext = false,
  onReply,
  onCreateThread,
  onJumpToMessage,
  onOpenImage,
  registerRef,
}: MessageItemProps) {
  const editMessage = useChatStore((s) => s.editMessage);
  const deleteMessage = useChatStore((s) => s.deleteMessage);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const togglePinMessage = useChatStore((s) => s.togglePinMessage);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);
  const openThread = useThreadStore((s) => s.openThread);
  const retryMessage = useChatStore((s) => s.retryMessage);
  const dismissFailedMessage = useChatStore((s) => s.dismissFailedMessage);
  const activeServerId = useChatStore((s) => s.activeServerId);
  const serverMembers = useChatStore((s) =>
    s.activeServerId ? s.membersByServer[s.activeServerId] : undefined,
  );
  const isExternalEditing = useChatStore((s) => s.editingMessageId === msg.id);
  const setEditingMessageId = useChatStore((s) => s.setEditingMessageId);
  const replyAuthorId = useChatStore((s) => {
    if (!msg.reply_to) return null;
    if (msg.replyToOriginal?.author_id) return msg.replyToOriginal.author_id;
    return (
      s.messagesByChannel[msg.channel_id]?.find(
        (m) => m.id === msg.reply_to!.id,
      )?.author_id ?? null
    );
  });
  const replyPreviewText = useChatStore((s) => {
    if (!msg.reply_to) return "";
    const original =
      msg.replyToOriginal ??
      s.messagesByChannel[msg.channel_id]?.find(
        (m) => m.id === msg.reply_to!.id,
      );
    if (
      original?.poll ||
      original?.message_type === "poll" ||
      msg.reply_to.message_type === "poll"
    ) {
      return formatPollPreviewText(
        original?.poll?.question ?? msg.reply_to.content,
      );
    }
    if (msg.reply_to.content.trim()) return msg.reply_to.content;
    return formatMessagePreviewText(
      msg.reply_to.content,
      original?.attachments,
    );
  });

  const [isEditing, setIsEditing] = useState(false);
  const [editingText, setEditingText] = useState("");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [emojiPickerAnchor, setEmojiPickerAnchor] = useState<{
    rect: DOMRect;
    element: HTMLElement;
  } | null>(null);

  const rowRef = useRef<HTMLDivElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isPollMessage = Boolean(msg.poll) || msg.message_type === "poll";

  useEffect(() => {
    if (isSelfTimedOut) {
      if (isEditing) {
        setIsEditing(false);
        setEditingText("");
      }
      if (isExternalEditing) {
        setEditingMessageId(null);
      }
      setEmojiPickerAnchor(null);
      return;
    }
    if (isExternalEditing && isPollMessage) {
      setEditingMessageId(null);
      return;
    }
    if (
      isExternalEditing &&
      !isEditing &&
      !isPollMessage &&
      !msg.optimistic &&
      !msg.sendFailed
    ) {
      setIsEditing(true);
      setEditingText(msg.content);
    }
  }, [
    isExternalEditing,
    isEditing,
    isPollMessage,
    isSelfTimedOut,
    msg.content,
    msg.optimistic,
    msg.sendFailed,
    setEditingMessageId,
  ]);

  useEffect(() => {
    if (!isEditing) return;
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [isEditing, editingText]);

  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      rowRef.current = el;
      registerRef(msg.id, el);
    },
    [msg.id, registerRef],
  );

  const toggleEmojiPickerFromButton = useCallback(
    (buttonEl: HTMLButtonElement) => {
      const rect = buttonEl.getBoundingClientRect();
      setEmojiPickerAnchor((prev) =>
        prev && prev.element === buttonEl
          ? null
          : { rect, element: buttonEl },
      );
    },
    [],
  );

  const isSelf = currentUserId === msg.author_id;
  const authorMember = serverMembers?.find((m) => m.user_id === msg.author_id);
  const authorName =
    authorMember?.nickname?.trim() ||
    (isSelf ? currentDisplayName : undefined) ||
    getMemberDisplayName(
      authorMember,
      msg.author.display_name || msg.author.username,
    );
  const replyAuthorMember = replyAuthorId
    ? serverMembers?.find((m) => m.user_id === replyAuthorId)
    : undefined;
  const replyAuthorName = msg.reply_to
    ? getMemberDisplayName(replyAuthorMember, msg.reply_to.author_display_name)
    : "";
  const authorAvatarUrl = isSelf ? currentAvatarUrl : msg.author.avatar_url;
  const authorRoleColor =
    (isSelf
      ? (currentRoleColor ?? msg.author.role_color)
      : msg.author.role_color) ?? "#ede9fe";
  const effectiveCanReact = canAddReactions && !isSelfTimedOut;
  const canEdit =
    isSelf &&
    !isPollMessage &&
    !isSelfTimedOut &&
    !msg.optimistic &&
    !msg.sendFailed;
  const canClosePoll = Boolean(
    msg.poll &&
      ((currentUserId && msg.poll.creator_id === currentUserId) ||
        canManageMessages),
  );
  const canDelete = (isSelf || canManageMessages) && !msg.optimistic && !msg.sendFailed;
  const canPin =
    canManageMessages && !isSelfTimedOut && !msg.optimistic && !msg.sendFailed;
  const isMentioned = !isSelf && hasMentionForUser(msg.content, currentUsername);
  const isSystemMessage =
    msg.message_type === "system" || msg.message_type === "call";
  const canOpenOrCreateThread =
    !isSystemMessage &&
    !msg.optimistic &&
    !msg.sendFailed &&
    (Boolean(msg.thread_summary) ||
      (canSendMessages && !isSelfTimedOut && Boolean(onCreateThread)));

  const startEdit = () => {
    if (isSelfTimedOut) return;
    setIsEditing(true);
    setEditingText(msg.content);
    setEditingMessageId(msg.id);
  };

  const cancelEdit = () => {
    setIsEditing(false);
    setEditingText("");
    if (isExternalEditing) {
      setEditingMessageId(null);
    }
  };

  const submitEdit = () => {
    if (isSelfTimedOut) return;
    const trimmed = editingText.trim();
    if (!trimmed) return;
    if (editMessage(msg.id, trimmed)) {
      setIsEditing(false);
      setEditingText("");
      setEditingMessageId(null);
    }
  };

  const formatReactionTooltip = (userIds: string[] | undefined): string | undefined => {
    if (!userIds || userIds.length === 0) return undefined;
    const maxNames = 8;
    const resolveName = (uid: string) => {
      if (uid === currentUserId) {
        const selfMember = serverMembers?.find((m) => m.user_id === uid);
        if (selfMember) {
          return getMemberDisplayName(selfMember);
        }
        return currentDisplayName || currentUsername || "Bạn";
      }
      const member = serverMembers?.find((m) => m.user_id === uid);
      if (member) {
        return getMemberDisplayName(member);
      }
      return "Người dùng";
    };
    const names = userIds.slice(0, maxNames).map(resolveName);
    const remaining = userIds.length - maxNames;
    if (remaining > 0) {
      return `${names.join(", ")} và ${remaining} người khác`;
    }
    return names.join(", ");
  };

  const hasPoll = Boolean(msg.poll);
  const hasText = !hasPoll && msg.content.trim().length > 0;
  const hasAttachments = (msg.attachments?.length ?? 0) > 0;
  const standaloneGifUrl =
    !hasPoll && !hasAttachments ? extractStandaloneGifUrl(msg.content) : null;
  const showTextBubble = hasText && !standaloneGifUrl;
  const timeText = msg.sendFailed
    ? "Gửi thất bại"
    : msg.optimistic
      ? "Đang gửi..."
      : formatMessageTimestamp(msg.created_at);
  const fullTimeTooltip =
    msg.sendFailed || msg.optimistic
      ? undefined
      : formatFullDateTime(msg.created_at);

  const bubbleRadiusClass = isSelf
    ? `rounded-2xl ${isGroupedWithPrev ? "rounded-tr-md" : ""} ${
        isGroupedWithNext ? "rounded-br-md" : ""
      }`
    : `rounded-2xl ${isGroupedWithPrev ? "rounded-tl-md" : ""} ${
        isGroupedWithNext ? "rounded-bl-md" : ""
      }`;

  return (
    <div
      ref={setRowRef}
      className={`zp-msg-row group relative flex flex-col overflow-visible px-2 transition-colors hover:z-20 focus-within:z-20 ${
        emojiPickerAnchor ? "z-30" : ""
      } ${
        isGroupedWithPrev ? "pt-0.5" : "pt-2.5"
      } ${isGroupedWithNext ? "pb-0.5" : "pb-1"} ${
        msg.optimistic && !msg.sendFailed ? "opacity-[0.92]" : ""
      } ${
        isHighlighted
          ? "rounded-xl bg-[#d946ef]/15 ring-1 ring-[#e879f9]/70 transition-all duration-300"
          : isMentioned
            ? "rounded-xl bg-amber-500/10"
            : ""
      }`}
    >
      <div
        className={`flex items-start gap-2.5 ${
          isSelf ? "justify-end" : "justify-start"
        }`}
      >
        {/* Left Avatar for other users */}
        {!isSelf &&
          (isGroupedWithPrev ? (
            <div className="w-9 shrink-0" />
          ) : (
            <button
              type="button"
              onClick={(e) =>
                openProfilePopout(
                  msg.author_id,
                  e.currentTarget.getBoundingClientRect(),
                )
              }
              className="mt-0.5 shrink-0 cursor-pointer rounded-full focus:outline-none"
            >
              <Avatar name={authorName} avatarUrl={authorAvatarUrl} size="md" />
            </button>
          ))}

        {/* Message Stack */}
        <div
          className={`relative flex min-w-0 max-w-[min(50%,540px)] flex-col overflow-visible ${
            isSelf ? "items-end" : "items-start"
          }`}
        >

          {/* Author name header on first bubble of group */}
          {!isGroupedWithPrev ? (
            <div
              className={`mb-1 flex items-center gap-2 px-1 ${
                isSelf ? "justify-end" : "justify-start"
              }`}
            >
              {isSelf && msg.is_pinned && (
                <span className="inline-flex items-center gap-0.5 rounded bg-[#f0b232]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#f0b232]">
                  <Pin className="h-2.5 w-2.5" />
                  Đã ghim
                </span>
              )}
              <button
                type="button"
                onClick={(e) =>
                  openProfilePopout(
                    msg.author_id,
                    e.currentTarget.getBoundingClientRect(),
                  )
                }
                className="cursor-pointer text-xs font-semibold hover:underline"
                style={{ color: authorRoleColor }}
              >
                {authorName}
              </button>
              {!isSelf && msg.is_pinned && (
                <span className="inline-flex items-center gap-0.5 rounded bg-[#f0b232]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#f0b232]">
                  <Pin className="h-2.5 w-2.5" />
                  Đã ghim
                </span>
              )}
            </div>
          ) : (
            msg.is_pinned && (
              <div
                className={`mb-1 flex px-1 ${
                  isSelf ? "justify-end" : "justify-start"
                }`}
              >
                <span className="inline-flex items-center gap-0.5 rounded bg-[#f0b232]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#f0b232]">
                  <Pin className="h-2.5 w-2.5" />
                  Đã ghim
                </span>
              </div>
            )
          )}

          {/* Reply Reference Bar */}
          {msg.reply_to && (
            <button
              type="button"
              onClick={() => onJumpToMessage(msg.reply_to!.id)}
              className={`mb-1 flex max-w-full items-center gap-1.5 rounded-lg bg-[#251c38]/75 px-2.5 py-1 text-left text-[11px] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white ${
                isSelf ? "self-end" : "self-start"
              }`}
            >
              <CornerUpLeft className="h-3 w-3 shrink-0 text-[#949ba4]" />
              <span className="shrink-0 font-semibold text-white">
                @{replyAuthorName}
              </span>
              <span className="truncate opacity-80">
                <InlineEmojiText text={replyPreviewText} />
              </span>
            </button>
          )}

          {/* Message Bubble / Editor */}
          {isEditing ? (
            <div className="flex w-full min-w-0 max-w-full items-end gap-2 rounded-2xl border border-[#d946ef] bg-[#161122] px-3 py-2">
              <textarea
                ref={editTextareaRef}
                autoFocus
                rows={1}
                value={editingText}
                onChange={(e) => setEditingText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitEdit();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelEdit();
                  }
                }}
                className="max-h-40 flex-1 resize-none bg-transparent text-sm leading-relaxed text-white outline-none"
              />
              <button
                type="button"
                onClick={submitEdit}
                className="rounded-md bg-[#23a55a] p-1.5 text-white hover:opacity-90"
                title="Lưu (Enter)"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={cancelEdit}
                className="rounded-md bg-[#2e2246] p-1.5 text-[#ede9fe] hover:text-white"
                title="Hủy (Esc)"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="relative flex max-w-full items-center">
              {/* Side Hover Action Bar */}
              {!msg.optimistic && !msg.sendFailed && (
                <div
                  className={`absolute top-1/2 z-20 w-max -translate-y-1/2 @max-[620px]:top-auto @max-[620px]:bottom-full @max-[620px]:translate-y-0 @max-[620px]:pb-1 @max-[620px]:pr-0 @max-[620px]:pl-0 ${
                    emojiPickerAnchor
                      ? "flex"
                      : "hidden group-hover:flex group-focus-within:flex"
                  } ${
                    isSelf
                      ? "right-full pr-2 @max-[620px]:right-0 @max-[620px]:left-auto"
                      : "left-full pl-2 @max-[620px]:left-0 @max-[620px]:right-auto"
                  }`}
                >
                  <div className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xl border border-purple-500/30 bg-[#161122] p-1 shadow-[0_8px_24px_rgba(0,0,0,0.68)]">
                    {effectiveCanReact &&
                      QUICK_EMOJIS.slice(0, 3).map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          title={`Thả cảm xúc ${emoji}`}
                          onClick={() => toggleReaction(channelId, msg.id, emoji)}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm transition hover:bg-[#251c38]"
                        >
                          {emoji}
                        </button>
                      ))}

                    {effectiveCanReact && (
                      <button
                        type="button"
                        title="Chọn biểu cảm khác"
                        onClick={(e) => toggleEmojiPickerFromButton(e.currentTarget)}
                        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition hover:bg-[#251c38] ${
                          emojiPickerAnchor
                            ? "bg-[#2b1a44] text-[#e879f9]"
                            : "text-[#c4b5fd] hover:text-white"
                        }`}
                      >
                        <SmilePlus className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      title="Trả lời tin nhắn"
                      onClick={() => onReply(msg)}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
                    >
                      <Reply className="h-3.5 w-3.5" />
                    </button>

                    {canOpenOrCreateThread && (
                      <button
                        type="button"
                        title={
                          msg.thread_summary
                            ? "Mở luồng thảo luận"
                            : "Tạo luồng thảo luận"
                        }
                        onClick={() => {
                          if (msg.thread_summary) {
                            void openThread(msg.thread_summary.id, token);
                          } else if (onCreateThread) {
                            onCreateThread(msg);
                          }
                        }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-[#e879f9]"
                      >
                        {msg.thread_summary ? (
                          <MessageSquareText className="h-3.5 w-3.5" />
                        ) : (
                          <MessageSquarePlus className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}

                    {canEdit && (
                      <button
                        type="button"
                        title="Sửa tin nhắn"
                        onClick={startEdit}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {canPin && (
                      <button
                        type="button"
                        title={msg.is_pinned ? "Bỏ ghim tin nhắn" : "Ghim tin nhắn"}
                        onClick={() => {
                          if (token) {
                            void togglePinMessage(token, channelId, msg);
                          }
                        }}
                        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition hover:bg-[#251c38] ${
                          msg.is_pinned
                            ? "text-[#f0b232]"
                            : "text-[#c4b5fd] hover:text-white"
                        }`}
                      >
                        {msg.is_pinned ? (
                          <PinOff className="h-3.5 w-3.5" />
                        ) : (
                          <Pin className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}

                    {canDelete && (
                      <button
                        type="button"
                        title="Xóa tin nhắn (Giữ Shift để xóa nhanh)"
                        onClick={(e) => {
                          if (e.shiftKey) {
                            deleteMessage(msg.id);
                          } else {
                            setShowDeleteConfirm(true);
                          }
                        }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div
                className={`min-w-0 max-w-full break-words [overflow-wrap:anywhere] ${
                  showTextBubble
                    ? `${bubbleRadiusClass} px-3.5 py-2 ${
                        msg.sendFailed
                          ? "bg-rose-500/15 text-rose-100 ring-1 ring-rose-500/70"
                          : isSelf
                            ? "zp-self-bubble text-white"
                            : isMentioned
                              ? "zp-other-bubble border-amber-400/60 text-[#ede9fe]"
                              : "zp-other-bubble text-[#ede9fe]"
                      }`
                    : ""
                }`}
              >
                {msg.poll ? (
                  <Suspense fallback={null}>
                    <PollCard
                      poll={msg.poll}
                      canClose={canClosePoll}
                      disabled={
                        isSelfTimedOut ||
                        Boolean(msg.optimistic) ||
                        Boolean(msg.sendFailed)
                      }
                    />
                  </Suspense>
                ) : standaloneGifUrl ? (
                  <StandaloneGifMessage
                    gifUrl={standaloneGifUrl}
                    senderName={authorName}
                    createdAt={msg.created_at}
                  />
                ) : (
                  hasText && (
                    <MessageContent
                      content={msg.content}
                      currentUsername={currentUsername}
                      isSelf={isSelf}
                      serverId={activeServerId}
                    />
                  )
                )}
                {hasAttachments && (
                  <div className={showTextBubble ? "mt-2" : ""}>
                    <MessageAttachments
                      attachments={msg.attachments ?? []}
                      onImageClick={onOpenImage}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {!isEditing && showTextBubble && (
            <LinkPreviewList
              content={msg.content}
              token={token}
              excludeUrls={msg.attachments?.map((a) => a.url)}
              isSelf={isSelf}
            />
          )}

          {/* Thread Summary Card */}
          {msg.thread_summary && !msg.optimistic && (
            <div
              className={`mt-1.5 flex max-w-full ${
                isSelf ? "justify-end" : "justify-start"
              }`}
            >
              <button
                type="button"
                onClick={() => void openThread(msg.thread_summary!.id, token)}
                className="group/thread flex max-w-full min-w-0 items-center gap-2 rounded-xl border border-purple-500/25 bg-[#1a112a] px-2.5 py-1.5 text-left transition hover:border-[#d946ef]/55 hover:bg-[#23163b]"
              >
                <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
                <span className="max-w-[220px] truncate text-xs font-semibold text-[#f5d0fe] group-hover/thread:text-white">
                  {msg.thread_summary.title}
                </span>
                <span className="shrink-0 text-[11px] text-[#a78bfa]">
                  {msg.thread_summary.message_count > 0
                    ? `${msg.thread_summary.message_count} trả lời`
                    : "Chưa có trả lời"}
                </span>
                {msg.thread_summary.is_locked && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    <Lock className="h-2.5 w-2.5" />
                    Đã khóa
                  </span>
                )}
                {msg.thread_summary.is_archived && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-[#c4b5fd]">
                    <Archive className="h-2.5 w-2.5" />
                    Đã lưu trữ
                  </span>
                )}
              </button>
            </div>
          )}

          {/* Reactions Row */}
          {msg.reactions && msg.reactions.length > 0 && (
            <div
              className={`mt-1 flex flex-wrap items-center gap-1 ${
                isSelf ? "justify-end" : "justify-start"
              }`}
            >
              {msg.reactions.map((reaction) => (
                <button
                  key={reaction.emoji}
                  type="button"
                  disabled={!effectiveCanReact}
                  title={formatReactionTooltip(reaction.user_ids)}
                  onClick={() => {
                    if (effectiveCanReact) {
                      toggleReaction(channelId, msg.id, reaction.emoji);
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                    reaction.me_reacted
                      ? "border-[#d946ef] bg-[#b545f0]/25 text-white"
                      : "border-purple-500/20 bg-[#251c38] text-[#c4b5fd] hover:border-[#d946ef]/60 hover:text-white"
                  } disabled:cursor-default disabled:opacity-80`}
                >
                  <ReactionEmoji emoji={reaction.emoji} />
                  <span className="text-[11px] font-medium">
                    {reaction.count}
                  </span>
                </button>
              ))}

              {effectiveCanReact && (
                <button
                  type="button"
                  title="Thêm cảm xúc"
                  onClick={(e) => toggleEmojiPickerFromButton(e.currentTarget)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-purple-500/20 bg-[#251c38] text-[#9a8ec2] hover:border-[#d946ef]/60 hover:text-white"
                >
                  <SmilePlus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Timestamp / Edited / Failed Row */}
          {msg.sendFailed ? (
            <div
              className={`mt-1 flex flex-wrap items-center gap-2 px-1 text-[11px] text-rose-300 ${
                isSelf ? "justify-end" : "justify-start"
              }`}
            >
              <span>{msg.sendError || "Không thể gửi tin nhắn."}</span>
              <button
                type="button"
                onClick={() => retryMessage(channelId, msg.tempId ?? msg.id)}
                className="rounded bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-200 transition hover:bg-rose-500/35 hover:text-white"
              >
                Thử lại
              </button>
              <button
                type="button"
                onClick={() =>
                  dismissFailedMessage(channelId, msg.tempId ?? msg.id)
                }
                className="text-[#949ba4] transition hover:text-white"
              >
                Xóa
              </button>
            </div>
          ) : (
            (!isGroupedWithNext || msg.edited_at || msg.optimistic) && (
              <div
                className={`mt-0.5 flex items-center gap-1.5 px-1 text-[10px] text-[#949ba4] ${
                  isSelf ? "justify-end" : "justify-start"
                }`}
              >
                <span title={fullTimeTooltip}>{timeText}</span>
                {msg.edited_at && <span>(đã sửa)</span>}
              </div>
            )
          )}

          {emojiPickerAnchor && (
            <Suspense fallback={null}>
              <EmojiGifPicker
                showGifTab={false}
                mode="reaction"
                serverId={activeServerId}
                anchorRect={emojiPickerAnchor.rect}
                anchorElement={emojiPickerAnchor.element}
                align={isSelf ? "right" : "left"}
                position="bottom"
                onSelect={(emoji) => toggleReaction(channelId, msg.id, emoji)}
                onClose={() => setEmojiPickerAnchor(null)}
              />
            </Suspense>
          )}
        </div>

        {/* Right Avatar for current user */}
        {isSelf &&
          (isGroupedWithPrev ? (
            <div className="w-9 shrink-0" />
          ) : (
            <button
              type="button"
              onClick={(e) =>
                openProfilePopout(
                  msg.author_id,
                  e.currentTarget.getBoundingClientRect(),
                )
              }
              className="mt-0.5 shrink-0 cursor-pointer rounded-full focus:outline-none"
            >
              <Avatar name={authorName} avatarUrl={authorAvatarUrl} size="md" />
            </button>
          ))}
      </div>

      <ZephordConfirmModal
        open={showDeleteConfirm}
        variant="danger"
        title="Xóa tin nhắn?"
        description="Bạn có chắc chắn muốn xóa tin nhắn này không? Hành động này không thể hoàn tác."
        confirmLabel="Xóa tin nhắn"
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          deleteMessage(msg.id);
        }}
      />
    </div>
  );
});
