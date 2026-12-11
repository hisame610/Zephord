import { memo, useState } from "react";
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
import type { Message } from "../types/api";
import { Avatar } from "./Avatar";
import { EmojiPicker, QUICK_EMOJIS } from "./EmojiPicker";
import { MessageAttachments } from "./MessageAttachments";
import { MessageContent } from "./MessageContent";

interface MessageItemProps {
  message: Message;
  channelId: string;
  token: string | null;
  currentUserId: string | null;
  currentUsername: string | null;
  currentDisplayName: string | null;
  currentAvatarUrl: string | null;
  canManageMessages: boolean;
  isHighlighted: boolean;
  onReply: (message: Message) => void;
  onJumpToMessage: (messageId: string) => void;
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
  canManageMessages,
  isHighlighted,
  onReply,
  onJumpToMessage,
  registerRef,
}: MessageItemProps) {
  const editMessage = useChatStore((s) => s.editMessage);
  const deleteMessage = useChatStore((s) => s.deleteMessage);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const togglePinMessage = useChatStore((s) => s.togglePinMessage);
  const openMemberMenu = useChatStore((s) => s.openMemberMenu);

  const [isEditing, setIsEditing] = useState(false);
  const [editingText, setEditingText] = useState("");
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);

  const isSelf = currentUserId === msg.author_id;
  const authorName =
    (isSelf ? currentDisplayName : undefined) ||
    msg.author.display_name ||
    msg.author.username;
  const authorAvatarUrl = isSelf ? currentAvatarUrl : msg.author.avatar_url;
  const canEdit = isSelf && !msg.optimistic;
  const canDelete = (isSelf || canManageMessages) && !msg.optimistic;
  const canPin = canManageMessages && !msg.optimistic;
  const isMentioned = hasMentionForUser(msg.content, currentUsername);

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

  return (
    <div
      ref={(el) => registerRef(msg.id, el)}
      className={`group relative rounded-md px-2 py-1.5 transition-colors ${
        msg.optimistic ? "opacity-65" : ""
      } ${
        isHighlighted
          ? "bg-[#5865f2]/25"
          : isMentioned
            ? "border-l-2 border-amber-400 bg-amber-500/10 hover:bg-amber-500/15"
            : "hover:bg-[#2e3035]"
      }`}
    >
      {/* Reply reference bar */}
      {msg.reply_to && (
        <button
          type="button"
          onClick={() => onJumpToMessage(msg.reply_to!.id)}
          className="mb-1 flex max-w-full items-center gap-1.5 pl-4 text-left text-xs text-[#949ba4] hover:text-[#dbdee1]"
        >
          <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-[#80848e]" />
          <span className="shrink-0 font-semibold text-[#b5bac1]">
            @{msg.reply_to.author_display_name}
          </span>
          <span className="truncate opacity-80">
            {msg.reply_to.content || "[Tệp đính kèm]"}
          </span>
        </button>
      )}

      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => openMemberMenu(msg.author_id)}
          className="mt-0.5 shrink-0 cursor-pointer rounded-full focus:outline-none"
        >
          <Avatar name={authorName} avatarUrl={authorAvatarUrl} size="md" />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openMemberMenu(msg.author_id)}
              className="cursor-pointer text-sm font-semibold hover:underline"
              style={{ color: msg.author.role_color ?? "#ffffff" }}
            >
              {authorName}
            </button>
            <span className="text-[11px] text-[#949ba4]">
              {msg.optimistic ? "Đang gửi..." : formatTimestamp(msg.created_at)}
            </span>
            {msg.edited_at && (
              <span className="text-[10px] text-[#80848e]">(đã sửa)</span>
            )}
            {msg.is_pinned && (
              <span className="inline-flex items-center gap-0.5 rounded bg-[#f0b232]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#f0b232]">
                <Pin className="h-2.5 w-2.5" />
                Đã ghim
              </span>
            )}
          </div>

          {isEditing ? (
            <div className="mt-1 flex items-center gap-2">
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
                className="flex-1 rounded bg-[#1e1f22] px-2.5 py-1.5 text-sm text-white outline-none ring-1 ring-[#5865f2]"
              />
              <button
                type="button"
                onClick={submitEdit}
                className="rounded bg-[#23a55a] p-1.5 text-white hover:opacity-90"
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
                className="rounded bg-[#404249] p-1.5 text-[#dbdee1] hover:text-white"
                title="Hủy"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            msg.content.trim().length > 0 && (
              <MessageContent
                content={msg.content}
                currentUsername={currentUsername}
              />
            )
          )}

          <MessageAttachments attachments={msg.attachments ?? []} />

          {/* Reactions row */}
          {msg.reactions && msg.reactions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {msg.reactions.map((reaction) => (
                <button
                  key={reaction.emoji}
                  type="button"
                  onClick={() => toggleReaction(channelId, msg.id, reaction.emoji)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs transition ${
                    reaction.me_reacted
                      ? "border-[#5865f2] bg-[#5865f2]/20 text-white"
                      : "border-[#1e1f22] bg-[#2b2d31] text-[#b5bac1] hover:border-[#4e5058] hover:text-white"
                  }`}
                >
                  <span>{reaction.emoji}</span>
                  <span className="text-[11px] font-medium">
                    {reaction.count}
                  </span>
                </button>
              ))}

              <button
                type="button"
                title="Thêm cảm xúc"
                onClick={() => setShowEmojiPicker((prev) => !prev)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#1e1f22] bg-[#2b2d31] text-[#949ba4] hover:border-[#4e5058] hover:text-white"
              >
                <SmilePlus className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Quick hover action bar */}
      {!isEditing && !msg.optimistic && (
        <div className="absolute -top-3 right-2 hidden items-center gap-0.5 rounded-md border border-[#1e1f22] bg-[#2b2d31] p-0.5 shadow-lg group-hover:flex">
          {QUICK_EMOJIS.slice(0, 3).map((emoji) => (
            <button
              key={emoji}
              type="button"
              title={`Thả ${emoji}`}
              onClick={() => toggleReaction(channelId, msg.id, emoji)}
              className="rounded px-1.5 py-0.5 text-xs hover:bg-[#383a40]"
            >
              {emoji}
            </button>
          ))}

          <button
            type="button"
            title="Chọn Emoji khác"
            onClick={() => setShowEmojiPicker((prev) => !prev)}
            className="rounded p-1 text-[#b5bac1] hover:bg-[#383a40] hover:text-white"
          >
            <SmilePlus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            title="Trả lời (Reply)"
            onClick={() => onReply(msg)}
            className="rounded p-1 text-[#b5bac1] hover:bg-[#383a40] hover:text-white"
          >
            <Reply className="h-3.5 w-3.5" />
          </button>

          {canPin && (
            <button
              type="button"
              title={msg.is_pinned ? "Bỏ ghim" : "Ghim tin nhắn"}
              onClick={() => {
                if (token) {
                  void togglePinMessage(token, channelId, msg);
                }
              }}
              className={`rounded p-1 hover:bg-[#383a40] ${
                msg.is_pinned
                  ? "text-[#f0b232]"
                  : "text-[#b5bac1] hover:text-white"
              }`}
            >
              {msg.is_pinned ? (
                <PinOff className="h-3.5 w-3.5" />
              ) : (
                <Pin className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          {canEdit && (
            <button
              type="button"
              title="Sửa tin nhắn"
              onClick={startEdit}
              className="rounded p-1 text-[#b5bac1] hover:bg-[#383a40] hover:text-white"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}

          {canDelete && (
            <button
              type="button"
              title="Xóa tin nhắn"
              onClick={() => deleteMessage(msg.id)}
              className="rounded p-1 text-[#b5bac1] hover:bg-[#383a40] hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {showEmojiPicker && (
        <div className="relative">
          <EmojiPicker
            align="right"
            position="bottom"
            onSelect={(emoji) => toggleReaction(channelId, msg.id, emoji)}
            onClose={() => setShowEmojiPicker(false)}
          />
        </div>
      )}
    </div>
  );
});
