import { memo, useCallback, useRef, useState } from "react";
import {
  Check,
  CornerUpLeft,
  Pencil,
  Pin,
  PinOff,
  Reply,
  SmilePlus,
  Trash2,
  X,
} from "lucide-react";
import { hasMentionForUser } from "../lib/mentions";
import { useChatStore } from "../stores/chatStore";
import type { Attachment, Message } from "../types/api";
import { Avatar } from "./Avatar";
import { ReactionEmoji } from "./CustomEmoji";
import { EmojiGifPicker, QUICK_EMOJIS } from "./EmojiPicker";
import { extractStandaloneGifUrl } from "../lib/gifFavorites";
import { LinkPreviewList } from "./LinkPreviewList";
import { MessageAttachments } from "./MessageAttachments";
import { MessageContent } from "./MessageContent";
import { StandaloneGifMessage } from "./StandaloneGifMessage";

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
  canAddReactions?: boolean;
  isHighlighted: boolean;
  isGroupedWithPrev?: boolean;
  isGroupedWithNext?: boolean;
  onReply: (message: Message) => void;
  onJumpToMessage: (messageId: string) => void;
  onOpenImage?: (attachment: Attachment) => void;
  registerRef: (id: string, el: HTMLDivElement | null) => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
  });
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
  canAddReactions = true,
  isHighlighted,
  isGroupedWithPrev = false,
  isGroupedWithNext = false,
  onReply,
  onJumpToMessage,
  onOpenImage,
  registerRef,
}: MessageItemProps) {
  const editMessage = useChatStore((s) => s.editMessage);
  const deleteMessage = useChatStore((s) => s.deleteMessage);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const togglePinMessage = useChatStore((s) => s.togglePinMessage);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);
  const retryMessage = useChatStore((s) => s.retryMessage);
  const dismissFailedMessage = useChatStore((s) => s.dismissFailedMessage);
  const activeServerId = useChatStore((s) => s.activeServerId);

  const [isEditing, setIsEditing] = useState(false);
  const [editingText, setEditingText] = useState("");
  const [pinToolbarInside, setPinToolbarInside] = useState(false);
  const [emojiPickerAnchor, setEmojiPickerAnchor] = useState<{
    rect: DOMRect;
    element: HTMLElement;
  } | null>(null);

  const rowRef = useRef<HTMLDivElement | null>(null);

  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      rowRef.current = el;
      registerRef(msg.id, el);
    },
    [msg.id, registerRef],
  );

  const handleRowMouseEnter = useCallback(() => {
    const rowEl = rowRef.current;
    if (!rowEl) return;
    const scrollEl = rowEl.closest(
      "[data-chat-scroll-container='true']",
    ) as HTMLElement | null;
    if (!scrollEl) {
      setPinToolbarInside((prev) => (prev ? false : prev));
      return;
    }
    const rowRect = rowEl.getBoundingClientRect();
    const scrollRect = scrollEl.getBoundingClientRect();
    const shouldPinInside = rowRect.top - scrollRect.top < 40;
    setPinToolbarInside((prev) =>
      prev === shouldPinInside ? prev : shouldPinInside,
    );
  }, []);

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
  const authorName =
    (isSelf ? currentDisplayName : undefined) ||
    msg.author.display_name ||
    msg.author.username;
  const authorAvatarUrl = isSelf ? currentAvatarUrl : msg.author.avatar_url;
  const authorRoleColor =
    (isSelf
      ? (currentRoleColor ?? msg.author.role_color)
      : msg.author.role_color) ?? "#ede9fe";
  const canEdit = isSelf && !msg.optimistic && !msg.sendFailed;
  const canDelete = (isSelf || canManageMessages) && !msg.optimistic && !msg.sendFailed;
  const canPin = canManageMessages && !msg.optimistic && !msg.sendFailed;
  const isMentioned = !isSelf && hasMentionForUser(msg.content, currentUsername);

  const startEdit = () => {
    setIsEditing(true);
    setEditingText(msg.content);
  };

  const submitEdit = () => {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    if (editMessage(msg.id, trimmed)) {
      setIsEditing(false);
      setEditingText("");
    }
  };

  const hasText = msg.content.trim().length > 0;
  const hasAttachments = (msg.attachments?.length ?? 0) > 0;
  const standaloneGifUrl = !hasAttachments
    ? extractStandaloneGifUrl(msg.content)
    : null;
  const showTextBubble = hasText && !standaloneGifUrl;
  const timeText = msg.sendFailed
    ? "Gửi thất bại"
    : msg.optimistic
      ? "Đang gửi..."
      : formatTimestamp(msg.created_at);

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
      onMouseEnter={handleRowMouseEnter}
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
          className={`relative flex max-w-[74%] flex-col overflow-visible ${
            isSelf ? "items-end" : "items-start"
          }`}
        >
          {/* Floating Hover Action Bar */}
          {!isEditing && !msg.optimistic && !msg.sendFailed && (
            <div
              className={`absolute z-30 w-max ${
                emojiPickerAnchor
                  ? "flex"
                  : "hidden group-hover:flex group-focus-within:flex"
              } ${
                pinToolbarInside ? "top-1" : "-top-4 pb-1.5"
              } ${isSelf ? "right-0" : "left-0"}`}
            >
              <div className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xl border border-purple-500/30 bg-[#161122] p-1 shadow-[0_8px_24px_rgba(0,0,0,0.68)]">
                {canAddReactions &&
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

                {canAddReactions && (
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
                    title="Xóa tin nhắn"
                    onClick={() => deleteMessage(msg.id)}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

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
                @{msg.reply_to.author_display_name}
              </span>
              <span className="truncate opacity-80">
                {msg.reply_to.content || "[Tệp đính kèm]"}
              </span>
            </button>
          )}

          {/* Message Bubble / Editor */}
          {isEditing ? (
            <div className="flex w-full min-w-[260px] items-center gap-2 rounded-2xl border border-[#5865f2] bg-[#161122] px-3 py-2">
              <input
                type="text"
                autoFocus
                value={editingText}
                onChange={(e) => setEditingText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitEdit();
                  } else if (e.key === "Escape") {
                    setIsEditing(false);
                    setEditingText("");
                  }
                }}
                className="flex-1 bg-transparent text-sm text-white outline-none"
              />
              <button
                type="button"
                onClick={submitEdit}
                className="rounded-md bg-[#23a55a] p-1.5 text-white hover:opacity-90"
                title="Lưu"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsEditing(false);
                  setEditingText("");
                }}
                className="rounded-md bg-[#2e2246] p-1.5 text-[#ede9fe] hover:text-white"
                title="Hủy"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div
              className={`max-w-full ${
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
              {standaloneGifUrl ? (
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
          )}

          {!isEditing && showTextBubble && (
            <LinkPreviewList
              content={msg.content}
              token={token}
              excludeUrls={msg.attachments?.map((a) => a.url)}
              isSelf={isSelf}
            />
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
                  disabled={!canAddReactions}
                  onClick={() => {
                    if (canAddReactions) {
                      toggleReaction(channelId, msg.id, reaction.emoji);
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                    reaction.me_reacted
                      ? "border-[#5865f2] bg-[#5865f2]/25 text-white"
                      : "border-[#1e1f22] bg-[#251c38] text-[#c4b5fd] hover:border-[#5865f2]/60 hover:text-white"
                  } disabled:cursor-default disabled:opacity-80`}
                >
                  <ReactionEmoji emoji={reaction.emoji} />
                  <span className="text-[11px] font-medium">
                    {reaction.count}
                  </span>
                </button>
              ))}

              {canAddReactions && (
                <button
                  type="button"
                  title="Thêm cảm xúc"
                  onClick={(e) => toggleEmojiPickerFromButton(e.currentTarget)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#1e1f22] bg-[#251c38] text-[#949ba4] hover:border-[#5865f2]/60 hover:text-white"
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
                <span>{timeText}</span>
                {msg.edited_at && <span>(đã sửa)</span>}
              </div>
            )
          )}

          {emojiPickerAnchor && (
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
    </div>
  );
});
