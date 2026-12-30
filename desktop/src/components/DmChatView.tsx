import {
  Ban,
  Check,
  CornerUpLeft,
  FileText,
  Film,
  ImagePlus,
  Loader2,
  Mic,
  MonitorPlay,
  Music,
  PanelRight,
  Pencil,
  Phone,
  PhoneMissed,
  PhoneOff,
  Pin,
  PinOff,
  Plus,
  Reply,
  Search,
  Send,
  ShieldOff,
  Smile,
  SmilePlus,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useGamingModeStore } from "../stores/gamingModeStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import {
  getDmChannelTitle,
  toFullPublicProfile,
  useSocialStore,
  type DmTypingIndicator,
} from "../stores/useSocialStore";
import { useVoiceStore } from "../stores/voiceStore";
import type {
  Attachment,
  DmChannel,
  DmMessage,
  SearchAuthorSummary,
} from "../types/api";
import { Avatar } from "./Avatar";
import { InlineEmojiText, ReactionEmoji } from "./CustomEmoji";
import {
  EmojiAutocompletePopup,
  findActiveEmojiColonMatch,
  useEmojiAutocompleteOptions,
  type EmojiAutocompleteOption,
} from "./EmojiAutocompletePopup";
import { QUICK_EMOJIS, type EmojiGifTab } from "../lib/quickEmojis";
import { extractStandaloneGifUrl } from "../lib/gifFavorites";
import type { LightboxImage } from "./ImageLightbox";
import {
  formatDateDivider,
  formatFullDateTime,
  formatMessageTimestamp,
  isSameLocalDay,
} from "../lib/dateFormat";
import {
  JumpToPresentPill,
  LoadOlderPill,
  useMessageScrollAnchor,
} from "./JumpToPresentPill";
import { LinkPreviewList } from "./LinkPreviewList";
import { StandaloneGifMessage } from "./StandaloneGifMessage";
import { formatMessagePreviewText } from "../lib/voiceMessage";
import { MessageAttachments, formatFileSize } from "./MessageAttachments";
import { MessageContent } from "./MessageContent";
import type { DmSearchParticipant } from "./MessageSearchPanel";

const EmojiGifPicker = lazy(() =>
  import("./EmojiPicker").then((m) => ({ default: m.EmojiGifPicker })),
);
const ImageLightbox = lazy(() =>
  import("./ImageLightbox").then((m) => ({ default: m.ImageLightbox })),
);
const MessageSearchPanel = lazy(() =>
  import("./MessageSearchPanel").then((m) => ({ default: m.MessageSearchPanel })),
);
const VoiceRecorderBar = lazy(() => import("./VoiceRecorderBar"));
const GroupDmMembersPanel = lazy(() => import("./GroupDmMembersPanel"));
const DmCallStage = lazy(() =>
  import("./DmCallStage").then((m) => ({ default: m.DmCallStage })),
);
import { useResizablePanel } from "../hooks/useResizablePanels";
import { PinnedMessagesPopover } from "./PinnedMessagesPopover";
import { ResizeHandle } from "./ResizeHandle";
import { UserProfileCard } from "./UserProfileCard";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const EMPTY_DM_MESSAGES: DmMessage[] = [];
const EMPTY_TYPING_USERS: DmTypingIndicator[] = [];
const GROUP_PANE_KEY = "zephord_group_dm_members_width";
const clampGroupPaneWidth = (v: number) =>
  Math.round(Math.min(420, Math.max(200, v)));
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_FILES_PER_MESSAGE = 10;

interface PendingUploadItem {
  localId: string;
  file: File;
  previewUrl: string | null;
}

function formatCallCardDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "";
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h} giờ ${m} phút` : `${h} giờ`;
  if (m > 0) return s > 0 ? `${m} phút ${s} giây` : `${m} phút`;
  return `${s} giây`;
}

interface DmMessageItemProps {
  message: DmMessage;
  dmChannelId: string;
  token: string | null;
  currentUserId: string | null;
  currentUsername: string | null;
  currentDisplayName: string;
  peerDisplayName: string;
  senderDisplayName: string;
  senderAvatarUrl: string | null;
  resolveUserName?: (userId: string) => string;
  isHighlighted: boolean;
  isGroupedWithPrev: boolean;
  isGroupedWithNext: boolean;
  isBlocked: boolean;
  isExternalEditing?: boolean;
  onStartEdit?: (messageId: string) => void;
  onCancelEdit?: () => void;
  onReply: (msg: DmMessage) => void;
  onJumpToMessage: (messageId: string) => void;
  onOpenProfile: (userId: string, rect: DOMRect) => void;
  onOpenImage?: (attachment: Attachment) => void;
  registerRef: (id: string, el: HTMLDivElement | null) => void;
}

const DmMessageItem = memo(function DmMessageItem({
  message: msg,
  dmChannelId,
  token,
  currentUserId,
  currentUsername,
  currentDisplayName,
  peerDisplayName,
  senderDisplayName,
  senderAvatarUrl,
  resolveUserName,
  isHighlighted,
  isGroupedWithPrev,
  isGroupedWithNext,
  isBlocked,
  isExternalEditing = false,
  onStartEdit,
  onCancelEdit,
  onReply,
  onJumpToMessage,
  onOpenProfile,
  onOpenImage,
  registerRef,
}: DmMessageItemProps) {
  const editDmMessage = useSocialStore((s) => s.editDmMessage);
  const deleteDmMessage = useSocialStore((s) => s.deleteDmMessage);
  const toggleDmReaction = useSocialStore((s) => s.toggleDmReaction);
  const pinDmMessage = useSocialStore((s) => s.pinDmMessage);
  const unpinDmMessage = useSocialStore((s) => s.unpinDmMessage);
  const setDmJumpNotice = useSocialStore((s) => s.setDmJumpNotice);
  const replyPreviewText = useSocialStore((s) => {
    if (!msg.reply_to) return "";
    if (msg.reply_to.content.trim()) return msg.reply_to.content;
    const original = s.dmMessagesByChannel[dmChannelId]?.find(
      (m) => m.id === msg.reply_to!.id,
    );
    return formatMessagePreviewText(msg.reply_to.content, original?.attachments);
  });

  const [isEditing, setIsEditing] = useState(false);
  const [editingText, setEditingText] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [emojiPickerAnchor, setEmojiPickerAnchor] = useState<{
    rect: DOMRect;
    element: HTMLElement;
  } | null>(null);

  const rowRef = useRef<HTMLDivElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isExternalEditing && !isEditing) {
      setIsEditing(true);
      setEditingText(msg.content);
    }
  }, [isExternalEditing, isEditing, msg.content]);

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

  const isSelf = currentUserId === msg.sender_id;
  const timeText = formatMessageTimestamp(msg.created_at);
  const fullTimeTooltip = formatFullDateTime(msg.created_at);

  if (msg.message_type === "call") {
    const meta = msg.call_metadata ?? {
      status: "ended" as const,
      duration_secs: 0,
      caller_id: msg.sender_id,
    };
    const callerIsSelf = currentUserId === meta.caller_id;
    const callerLabel = callerIsSelf ? "Bạn" : peerDisplayName;
    const durationText = formatCallCardDuration(meta.duration_secs);

    let iconNode = <Phone className="h-4 w-4 text-[#23a55a]" />;
    let titleNode = (
      <span>
        <strong className="font-semibold text-white">{callerLabel}</strong>{" "}
        đã bắt đầu một cuộc gọi thoại
        {durationText ? (
          <span className="ml-1.5 text-xs text-[#9a8ec2]">
            · {durationText}
          </span>
        ) : null}
      </span>
    );
    let accentBorder = "border-purple-500/20 bg-[#1a132b]/85";

    if (meta.status === "missed") {
      iconNode = <PhoneMissed className="h-4 w-4 text-rose-400" />;
      accentBorder = "border-rose-500/25 bg-rose-950/20";
      titleNode = callerIsSelf ? (
        <span>
          <strong className="font-semibold text-rose-300">Cuộc gọi nhỡ</strong>{" "}
          · {peerDisplayName} không bắt máy
        </span>
      ) : (
        <span>
          <strong className="font-semibold text-rose-300">Cuộc gọi nhỡ</strong>{" "}
          từ <strong className="font-semibold text-white">{peerDisplayName}</strong>
        </span>
      );
    } else if (meta.status === "declined") {
      iconNode = <PhoneOff className="h-4 w-4 text-[#9a8ec2]" />;
      accentBorder = "border-purple-500/20 bg-[#171124]/85";
      titleNode = callerIsSelf ? (
        <span>
          Cuộc gọi đã bị từ chối bởi{" "}
          <strong className="font-semibold text-white">{peerDisplayName}</strong>
        </span>
      ) : (
        <span>Cuộc gọi đã bị từ chối</span>
      );
    }

    return (
      <div
        ref={setRowRef}
        className={`zp-msg-row my-1.5 flex justify-center px-2 ${
          isHighlighted
            ? "rounded-xl bg-[#d946ef]/15 ring-1 ring-[#e879f9]/70 transition-all duration-300"
            : ""
        }`}
      >
        <div
          className={`flex max-w-md items-center gap-2.5 rounded-xl border px-3.5 py-2 text-xs text-[#d8ccf0] ${accentBorder}`}
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#120d1d] ring-1 ring-white/10">
            {iconNode}
          </span>
          <div className="min-w-0 flex-1 leading-snug">{titleNode}</div>
          <span
            title={fullTimeTooltip}
            className="shrink-0 text-[10px] text-[#9a8ec2]"
          >
            {timeText}
          </span>
        </div>
      </div>
    );
  }

  const isPinned = Boolean(msg.pinned_at);

  const displayAttachments = useMemo<Attachment[]>(() => {
    if (msg.attachments && msg.attachments.length > 0) {
      return msg.attachments;
    }
    if (msg.attachment_url) {
      return [
        {
          id: `${msg.id}-legacy`,
          message_id: null,
          uploader_id: msg.sender_id,
          filename: msg.attachment_name || "tệp_đính_kèm",
          content_type: msg.attachment_type || "application/octet-stream",
          size_bytes: 0,
          url: msg.attachment_url,
          created_at: msg.created_at,
        },
      ];
    }
    return [];
  }, [
    msg.attachments,
    msg.attachment_url,
    msg.attachment_name,
    msg.attachment_type,
    msg.id,
    msg.sender_id,
    msg.created_at,
  ]);

  const hasText = msg.content.trim().length > 0;
  const hasAttachments = displayAttachments.length > 0;
  const standaloneGifUrl = !hasAttachments
    ? extractStandaloneGifUrl(msg.content)
    : null;
  const showTextBubble = hasText && !standaloneGifUrl;

  const bubbleRadiusClass = isSelf
    ? `rounded-2xl ${isGroupedWithPrev ? "rounded-tr-md" : ""} ${
        isGroupedWithNext ? "rounded-br-md" : ""
      }`
    : `rounded-2xl ${isGroupedWithPrev ? "rounded-tl-md" : ""} ${
        isGroupedWithNext ? "rounded-bl-md" : ""
      }`;

  const cancelEdit = () => {
    if (savingEdit) return;
    setIsEditing(false);
    setEditingText("");
    setEditError(null);
    onCancelEdit?.();
  };

  const submitEdit = async () => {
    const trimmed = editingText.trim();
    if (!trimmed || !token || savingEdit) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      await editDmMessage(token, dmChannelId, msg.id, trimmed);
      setIsEditing(false);
      setEditingText("");
      onCancelEdit?.();
    } catch (err) {
      setEditError(
        formatVietnameseError(err, "Không thể lưu chỉnh sửa tin nhắn."),
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const formatReactionTooltip = (userIds: string[] | undefined): string | undefined => {
    if (!userIds || userIds.length === 0) return undefined;
    const maxNames = 8;
    const resolveName = (uid: string) => {
      if (uid === currentUserId) return currentDisplayName;
      if (resolveUserName) return resolveUserName(uid);
      return peerDisplayName;
    };
    const names = userIds.slice(0, maxNames).map(resolveName);
    const remaining = userIds.length - maxNames;
    if (remaining > 0) {
      return `${names.join(", ")} và ${remaining} người khác`;
    }
    return names.join(", ");
  };

  return (
    <div
      ref={setRowRef}
      className={`zp-msg-row group relative flex flex-col overflow-visible px-2 transition-colors hover:z-20 focus-within:z-20 ${
        emojiPickerAnchor ? "z-30" : ""
      } ${isGroupedWithPrev ? "pt-0.5" : "pt-2.5"} ${
        isGroupedWithNext ? "pb-0.5" : "pb-1"
      } ${isHighlighted ? "rounded-xl bg-[#d946ef]/15 ring-1 ring-[#e879f9]/70 transition-all duration-300" : ""}`}
    >
      <div
        className={`flex items-start gap-2.5 ${
          isSelf ? "justify-end" : "justify-start"
        }`}
      >
        {!isSelf &&
          (isGroupedWithPrev ? (
            <div className="w-9 shrink-0" />
          ) : (
            <button
              type="button"
              onClick={(e) =>
                onOpenProfile(
                  msg.sender_id,
                  e.currentTarget.getBoundingClientRect(),
                )
              }
              className="mt-0.5 shrink-0 cursor-pointer rounded-full focus:outline-none"
            >
              <Avatar
                name={senderDisplayName}
                avatarUrl={senderAvatarUrl}
                size="md"
              />
            </button>
          ))}

        <div
          className={`relative flex min-w-0 max-w-[min(50%,540px)] flex-col overflow-visible ${
            isSelf ? "items-end" : "items-start"
          }`}
        >

          {!isGroupedWithPrev && (
            <div
              className={`mb-1 flex items-center gap-2 px-1 ${
                isSelf ? "justify-end" : "justify-start"
              }`}
            >
              <button
                type="button"
                onClick={(e) =>
                  onOpenProfile(
                    msg.sender_id,
                    e.currentTarget.getBoundingClientRect(),
                  )
                }
                className="cursor-pointer text-xs font-semibold text-[#ede9fe] hover:underline"
              >
                {senderDisplayName}
              </button>
            </div>
          )}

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
                @{msg.reply_to.sender_display_name}
              </span>
              <span className="truncate opacity-80">
                <InlineEmojiText text={replyPreviewText} />
              </span>
            </button>
          )}

          {isEditing ? (
            <div className="flex w-full min-w-0 max-w-full flex-col gap-1">
              <div className="flex w-full min-w-0 max-w-full items-end gap-2 rounded-2xl border border-[#d946ef] bg-[#161122] px-3 py-2">
                <textarea
                  ref={editTextareaRef}
                  autoFocus
                  rows={1}
                  disabled={savingEdit}
                  value={editingText}
                  onChange={(e) => setEditingText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void submitEdit();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelEdit();
                    }
                  }}
                  className="max-h-40 flex-1 resize-none bg-transparent text-sm leading-relaxed text-white outline-none disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={savingEdit || !editingText.trim()}
                  onClick={() => void submitEdit()}
                  className="rounded-md bg-[#23a55a] p-1.5 text-white hover:opacity-90 disabled:opacity-50"
                  title="Lưu (Enter)"
                >
                  {savingEdit ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={cancelEdit}
                  className="rounded-md bg-[#2e2246] p-1.5 text-[#ede9fe] hover:text-white disabled:opacity-50"
                  title="Hủy (Esc)"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {editError && (
                <p className="px-1 text-[11px] text-rose-300">{editError}</p>
              )}
            </div>
          ) : (
            <div className="relative flex max-w-full items-center">
              {/* Side Hover Action Bar */}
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
                  {!isBlocked &&
                    QUICK_EMOJIS.slice(0, 3).map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        title={`Thả cảm xúc ${emoji}`}
                        onClick={() => {
                          if (token) {
                            void toggleDmReaction(
                              token,
                              dmChannelId,
                              msg.id,
                              emoji,
                            );
                          }
                        }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm transition hover:bg-[#251c38]"
                      >
                        {emoji}
                      </button>
                    ))}

                  {!isBlocked && (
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

                  {!isBlocked && (
                    <button
                      type="button"
                      disabled={pinBusy}
                      title={isPinned ? "Bỏ ghim tin nhắn" : "Ghim tin nhắn"}
                      onClick={() => {
                        if (!token || pinBusy) return;
                        setPinBusy(true);
                        const action = isPinned
                          ? unpinDmMessage(token, dmChannelId, msg.id)
                          : pinDmMessage(token, dmChannelId, msg.id);
                        void action
                          .catch((err) => {
                            setDmJumpNotice(
                              err instanceof Error && err.message
                                ? err.message
                                : isPinned
                                  ? "Không thể bỏ ghim tin nhắn."
                                  : "Không thể ghim tin nhắn.",
                            );
                          })
                          .finally(() => setPinBusy(false));
                      }}
                      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition hover:bg-[#251c38] disabled:opacity-50 ${
                        isPinned
                          ? "text-[#f0b232] hover:text-rose-400"
                          : "text-[#c4b5fd] hover:text-white"
                      }`}
                    >
                      {isPinned ? (
                        <PinOff className="h-3.5 w-3.5" />
                      ) : (
                        <Pin className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}

                  {isSelf && (
                    <button
                      type="button"
                      title="Sửa tin nhắn"
                      onClick={() => {
                        setIsEditing(true);
                        setEditingText(msg.content);
                        onStartEdit?.(msg.id);
                      }}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}

                  {isSelf && (
                    <button
                      type="button"
                      title="Xóa tin nhắn (Giữ Shift để xóa nhanh)"
                      onClick={(e) => {
                        if (e.shiftKey) {
                          if (token) {
                            void deleteDmMessage(token, dmChannelId, msg.id);
                          }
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

              <div
                className={`min-w-0 max-w-full break-words [overflow-wrap:anywhere] ${
                  showTextBubble
                    ? `${bubbleRadiusClass} px-3.5 py-2 ${
                        isSelf
                          ? "zp-self-bubble text-white"
                          : "zp-other-bubble text-[#ede9fe]"
                      }`
                    : ""
                }`}
              >
                {standaloneGifUrl ? (
                  <StandaloneGifMessage
                    gifUrl={standaloneGifUrl}
                    senderName={senderDisplayName}
                    createdAt={msg.created_at}
                  />
                ) : (
                  hasText && (
                    <MessageContent
                      content={msg.content}
                      currentUsername={currentUsername}
                      isSelf={isSelf}
                    />
                  )
                )}
                {hasAttachments && (
                  <div className={showTextBubble ? "mt-2" : ""}>
                    <MessageAttachments
                      attachments={displayAttachments}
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
              excludeUrls={[
                msg.attachment_url,
                ...(msg.attachments?.map((a) => a.url) ?? []),
              ]}
              isSelf={isSelf}
            />
          )}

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
                  disabled={isBlocked}
                  title={formatReactionTooltip(reaction.user_ids)}
                  onClick={() => {
                    if (!isBlocked && token) {
                      void toggleDmReaction(
                        token,
                        dmChannelId,
                        msg.id,
                        reaction.emoji,
                      );
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                    reaction.me_reacted
                      ? "border-[#d946ef] bg-[#d946ef]/25 text-white"
                      : "border-[#1e1f22] bg-[#251c38] text-[#c4b5fd] hover:border-[#d946ef]/60 hover:text-white"
                  }`}
                >
                  <ReactionEmoji emoji={reaction.emoji} />
                  <span className="text-[11px] font-medium">
                    {reaction.count}
                  </span>
                </button>
              ))}

              {!isBlocked && (
                <button
                  type="button"
                  title="Thêm cảm xúc"
                  onClick={(e) => toggleEmojiPickerFromButton(e.currentTarget)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#1e1f22] bg-[#251c38] text-[#949ba4] hover:border-[#d946ef]/60 hover:text-white"
                >
                  <SmilePlus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {(!isGroupedWithNext || msg.edited_at || isPinned) && (
            <div
              className={`mt-0.5 flex items-center gap-1.5 px-1 text-[10px] text-[#949ba4] ${
                isSelf ? "justify-end" : "justify-start"
              }`}
            >
              <span title={fullTimeTooltip}>{timeText}</span>
              {msg.edited_at && <span>(đã sửa)</span>}
              {isPinned && (
                <span className="inline-flex items-center gap-0.5 rounded bg-[#f0b232]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#f0b232]">
                  <Pin className="h-2.5 w-2.5" />
                  Đã ghim
                </span>
              )}
            </div>
          )}

          {emojiPickerAnchor && (
            <Suspense fallback={null}>
              <EmojiGifPicker
                showGifTab={false}
                mode="reaction"
                serverId={null}
                anchorRect={emojiPickerAnchor.rect}
                anchorElement={emojiPickerAnchor.element}
                align={isSelf ? "right" : "left"}
                position="bottom"
                onSelect={(emoji) => {
                  if (token) {
                    void toggleDmReaction(token, dmChannelId, msg.id, emoji);
                  }
                }}
                onClose={() => setEmojiPickerAnchor(null)}
              />
            </Suspense>
          )}
        </div>

        {isSelf &&
          (isGroupedWithPrev ? (
            <div className="w-9 shrink-0" />
          ) : (
            <button
              type="button"
              onClick={(e) =>
                onOpenProfile(
                  msg.sender_id,
                  e.currentTarget.getBoundingClientRect(),
                )
              }
              className="mt-0.5 shrink-0 cursor-pointer rounded-full focus:outline-none"
            >
              <Avatar
                name={senderDisplayName}
                avatarUrl={senderAvatarUrl}
                size="md"
              />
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
          if (token) {
            void deleteDmMessage(token, dmChannelId, msg.id);
          }
        }}
      />
    </div>
  );
});

export function DmChatView() {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);

  const dmChannels = useSocialStore((s) => s.dmChannels);
  const activeDmChannelId = useSocialStore((s) => s.activeDmChannelId);
  const dmMessagesByChannel = useSocialStore((s) => s.dmMessagesByChannel);
  const dmHasMoreByChannel = useSocialStore((s) => s.dmHasMoreByChannel);
  const hasNewerByChannel = useSocialStore((s) => s.hasNewerByChannel);
  const loadingNewerByChannel = useSocialStore((s) => s.loadingNewerByChannel);
  const detachedNewCountByChannel = useSocialStore(
    (s) => s.detachedNewCountByChannel,
  );
  const dmJumpNotice = useSocialStore((s) => s.dmJumpNotice);
  const dmScrollTarget = useSocialStore((s) => s.dmScrollTarget);
  const dmPresentScrollTarget = useSocialStore((s) => s.dmPresentScrollTarget);
  const loadingDmMessagesChannelId = useSocialStore(
    (s) => s.loadingDmMessagesChannelId,
  );
  const dmTypingByChannel = useSocialStore((s) => s.dmTypingByChannel);
  const friends = useSocialStore((s) => s.friends);
  const incomingRequests = useSocialStore((s) => s.incomingRequests);
  const outgoingRequests = useSocialStore((s) => s.outgoingRequests);
  const blockedUsers = useSocialStore((s) => s.blockedUsers);
  const setActiveHomeMode = useSocialStore((s) => s.setActiveHomeMode);
  const loadOlderDmMessages = useSocialStore((s) => s.loadOlderDmMessages);
  const loadNewerDmMessages = useSocialStore((s) => s.loadNewerDmMessages);
  const jumpToDmMessage = useSocialStore((s) => s.jumpToDmMessage);
  const jumpDmToPresent = useSocialStore((s) => s.jumpDmToPresent);
  const clearDmJumpNotice = useSocialStore((s) => s.clearDmJumpNotice);
  const clearDmScrollTarget = useSocialStore((s) => s.clearDmScrollTarget);
  const clearDmPresentScrollTarget = useSocialStore(
    (s) => s.clearDmPresentScrollTarget,
  );
  const sendDmMessage = useSocialStore((s) => s.sendDmMessage);
  const sendDmTyping = useSocialStore((s) => s.sendDmTyping);
  const startQuickDmCall = useSocialStore((s) => s.startQuickDmCall);
  const sendFriendRequest = useSocialStore((s) => s.sendFriendRequest);
  const acceptFriendRequest = useSocialStore((s) => s.acceptFriendRequest);
  const removeFriend = useSocialStore((s) => s.removeFriend);
  const blockUser = useSocialStore((s) => s.blockUser);
  const unblockUser = useSocialStore((s) => s.unblockUser);

  const dmCallStatus = useDmCallStore((s) => s.status);
  const dmCallChannelId = useDmCallStore((s) => s.dmChannelId);
  const dmCallId = useDmCallStore((s) => s.callId);
  const dmCallPeerUser = useDmCallStore((s) => s.peerUser);
  const dmCallStartedAt = useDmCallStore((s) => s.startedAt);
  const dmCallAcceptedAt = useDmCallStore((s) => s.acceptedAt);
  const dmCallStageCollapsed = useDmCallStore((s) => s.stageCollapsed);
  const dmCallStageSplit = useDmCallStore((s) => s.stageTheater);
  const joinGroupCall = useDmCallStore((s) => s.joinGroupCall);
  const hasVoiceVideoTracks = useVoiceStore((s) => s.videoTracks.length > 0);
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const isWindowBackgrounded = useGamingModeStore(
    (s) => s.isWindowBackgrounded,
  );
  const suspendBackgroundUi = gamingMode && isWindowBackgrounded;

  const activeChannel: DmChannel | null = useMemo(() => {
    const existing = dmChannels.find((c) => c.id === activeDmChannelId);
    if (existing) return existing;
    if (
      activeDmChannelId &&
      dmCallChannelId === activeDmChannelId &&
      dmCallPeerUser
    ) {
      const nowIso = dmCallStartedAt ?? new Date().toISOString();
      return {
        id: activeDmChannelId,
        is_group: false,
        name: null,
        owner_id: null,
        icon_url: null,
        peer: toFullPublicProfile(dmCallPeerUser),
        members: [],
        last_message_at: nowIso,
        last_message_preview: null,
        unread_count: 0,
        is_blocked_by_me: false,
        is_blocked_by_peer: false,
        active_call:
          dmCallId && currentUser
            ? {
                call_id: dmCallId,
                dm_channel_id: activeDmChannelId,
                caller_id: dmCallPeerUser.id,
                callee_id: currentUser.id,
                status: dmCallStatus === "active" ? "active" : "ringing",
                started_at: nowIso,
                accepted_at: dmCallAcceptedAt,
              }
            : null,
        created_at: nowIso,
      };
    }
    return null;
  }, [
    dmChannels,
    activeDmChannelId,
    dmCallChannelId,
    dmCallPeerUser,
    dmCallId,
    dmCallStatus,
    dmCallStartedAt,
    dmCallAcceptedAt,
    currentUser,
  ]);

  const messages = activeDmChannelId
    ? (dmMessagesByChannel[activeDmChannelId] ?? EMPTY_DM_MESSAGES)
    : EMPTY_DM_MESSAGES;
  const hasMore = activeDmChannelId
    ? Boolean(dmHasMoreByChannel[activeDmChannelId])
    : false;
  const hasNewer = activeDmChannelId
    ? Boolean(hasNewerByChannel[activeDmChannelId])
    : false;
  const isLoadingNewer = activeDmChannelId
    ? Boolean(loadingNewerByChannel[activeDmChannelId])
    : false;
  const detachedNewCount = activeDmChannelId
    ? (detachedNewCountByChannel[activeDmChannelId] ?? 0)
    : 0;
  const isLoadingMessages =
    activeDmChannelId !== null &&
    loadingDmMessagesChannelId === activeDmChannelId;
  const typingUsers = activeDmChannelId
    ? (dmTypingByChannel[activeDmChannelId] ?? EMPTY_TYPING_USERS)
    : EMPTY_TYPING_USERS;
  const dmPins = useSocialStore((s) =>
    activeDmChannelId ? s.dmPinsByChannel[activeDmChannelId] : undefined,
  );
  const loadDmPins = useSocialStore((s) => s.loadDmPins);

  const [showProfilePane, setShowProfilePane] = useState(true);
  const [groupPaneWidth, setGroupPaneWidthState] = useState(() => {
    try {
      const raw = Number(window.localStorage.getItem(GROUP_PANE_KEY));
      return raw > 0 ? clampGroupPaneWidth(raw) : 260;
    } catch {
      return 260;
    }
  });
  const [renameGroupSignal, setRenameGroupSignal] = useState(0);
  const [showPinnedPopover, setShowPinnedPopover] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const [draft, setDraft] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [emojiIndex, setEmojiIndex] = useState(0);
  const [dismissedEmojiMatch, setDismissedEmojiMatch] = useState<string | null>(
    null,
  );
  const [replyTo, setReplyTo] = useState<DmMessage | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingUploadItem[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerPicker, setComposerPicker] = useState<{
    tab: EmojiGifTab;
    rect: DOMRect;
    element: HTMLElement;
  } | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    kind: "unfriend" | "block";
    userId: string;
    name: string;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [socialBusy, setSocialBusy] = useState(false);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isLgViewport, setIsLgViewport] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setIsLgViewport(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const profilePaneVisible =
    showProfilePane && !showSearch && !suspendBackgroundUi && isLgViewport;
  const {
    width: profilePaneWidth,
    setWidth: setProfilePaneWidth,
    resetWidth: resetProfilePaneWidth,
  } = useResizablePanel(
    "dmProfilePane",
    profilePaneVisible && !activeChannel?.is_group,
  );

  const handleResizeGroupPane = useCallback(
    (nextWidth: number, persist: boolean) => {
      const clamped = clampGroupPaneWidth(nextWidth);
      setGroupPaneWidthState(clamped);
      if (persist) {
        try {
          window.localStorage.setItem(GROUP_PANE_KEY, String(clamped));
        } catch {
          // Ignore
        }
      }
    },
    [],
  );

  const resetGroupPaneWidth = useCallback(
    () => handleResizeGroupPane(260, true),
    [handleResizeGroupPane],
  );

  const senderDirectory = useMemo(() => {
    const map = new Map<
      string,
      { displayName: string; avatarUrl: string | null }
    >();
    const put = (
      u:
        | {
            id?: string | null;
            display_name?: string | null;
            username?: string | null;
            avatar_url?: string | null;
          }
        | null
        | undefined,
      overwrite = true,
    ) => {
      if (!u?.id) return;
      const name = (u.display_name || "").trim() || (u.username || "").trim();
      if (!name) return;
      const prev = map.get(u.id);
      if (prev && !overwrite) return;
      map.set(u.id, {
        displayName: name,
        avatarUrl: u.avatar_url ?? prev?.avatarUrl ?? null,
      });
    };

    const byMsgId = new Map<string, DmMessage>();
    for (const m of messages) {
      byMsgId.set(m.id, m);
      put((m as DmMessage & { author?: SearchAuthorSummary | null }).author, false);
    }
    for (const m of messages) {
      const rName = m.reply_to?.sender_display_name;
      const orig = rName ? byMsgId.get(m.reply_to!.id) : undefined;
      if (orig && rName) put({ id: orig.sender_id, display_name: rName }, false);
    }
    for (const ch of dmChannels) {
      put(ch.peer, false);
      for (const mem of ch.members ?? []) put(mem, false);
    }
    for (const b of blockedUsers) put(b.user, false);
    for (const r of outgoingRequests) put(r.peer, false);
    for (const r of incomingRequests) put(r.peer, false);
    for (const f of friends) put(f.peer, true);
    put(activeChannel?.peer, true);
    for (const mem of activeChannel?.members ?? []) put(mem, true);
    put(currentUser, true);
    return map;
  }, [
    messages,
    dmChannels,
    blockedUsers,
    outgoingRequests,
    incomingRequests,
    friends,
    activeChannel,
    currentUser,
  ]);

  const resolveDmSender = useCallback(
    (userId: string) =>
      senderDirectory.get(userId) ??
      (!activeChannel?.is_group && activeChannel?.peer
        ? {
            displayName:
              (activeChannel.peer.display_name || "").trim() ||
              activeChannel.peer.username ||
              "Người dùng",
            avatarUrl: activeChannel.peer.avatar_url ?? null,
          }
        : { displayName: "Thành viên cũ", avatarUrl: null }),
    [senderDirectory, activeChannel],
  );

  const dmImages = useMemo<Array<LightboxImage & { id: string }>>(() => {
    const result: Array<LightboxImage & { id: string }> = [];
    for (const msg of messages) {
      const senderName = resolveDmSender(msg.sender_id).displayName;
      if (msg.attachments && msg.attachments.length > 0) {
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
      } else if (
        msg.attachment_url &&
        msg.attachment_type?.toLowerCase().startsWith("image/")
      ) {
        result.push({
          id: `${msg.id}-legacy`,
          url: msg.attachment_url,
          name: msg.attachment_name || "tệp_đính_kèm",
          senderName,
          createdAt: msg.created_at,
        });
      }
    }
    return result;
  }, [messages, resolveDmSender]);

  const handleOpenImage = useCallback(
    (att: Attachment) => {
      const idx = dmImages.findIndex(
        (img) => img.id === att.id || img.url === att.url,
      );
      setLightboxIndex(idx >= 0 ? idx : 0);
    },
    [dmImages],
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const highlightTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const lastTypingAtRef = useRef(0);
  const dragCounterRef = useRef(0);

  const pendingFilesRef = useRef(pendingFiles);
  pendingFilesRef.current = pendingFiles;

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
    setIsRecordingVoice(false);
    setComposerError(null);
    setSocialError(null);
    setEditingMessageId(null);
    setComposerPicker(null);
    setShowSearch(false);
    setShowPinnedPopover(false);
    setRenameGroupSignal(0);
    clearDmJumpNotice();
    if (token && activeDmChannelId) {
      void loadDmPins(token, activeDmChannelId);
    }
  }, [activeDmChannelId, clearDmJumpNotice, loadDmPins, token]);

  useEffect(() => {
    if (!token || !activeDmChannelId) return;
    const syncRead = () => {
      useSocialStore
        .getState()
        .markDmReadIfNeeded(token, activeDmChannelId);
    };
    window.addEventListener("focus", syncRead);
    document.addEventListener("visibilitychange", syncRead);
    return () => {
      window.removeEventListener("focus", syncRead);
      document.removeEventListener("visibilitychange", syncRead);
    };
  }, [token, activeDmChannelId]);

  useEffect(() => {
    return () => {
      for (const item of pendingFilesRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const [isJumpingToPresent, setIsJumpingToPresent] = useState(false);

  const lastDmMessage = messages[messages.length - 1] ?? null;
  const hasActiveDmJumpTarget = Boolean(
    dmScrollTarget && dmScrollTarget.dmChannelId === activeDmChannelId,
  );
  const handleLoadNewerDm = useCallback(() => {
    if (activeChannel) {
      void loadNewerDmMessages(activeChannel.id, token);
    }
  }, [activeChannel, loadNewerDmMessages, token]);

  const {
    isScrolledUp,
    scrolledNewCount,
    scrollContainerRef,
    scrollContentRef,
    messagesEndRef,
    scrollToBottom,
    cancelProgrammaticScroll,
    capturePrependAnchor,
    handleScroll: handleDmListScroll,
    handleWheel: handleDmListWheel,
  } = useMessageScrollAnchor({
    channelId: activeDmChannelId,
    hasActiveChannel: Boolean(activeChannel),
    messages,
    isOwnLastMessage: Boolean(
      currentUser?.id && lastDmMessage?.sender_id === currentUser.id,
    ),
    hasNewer,
    isLoadingNewer,
    hasActiveJumpTarget: hasActiveDmJumpTarget,
    gamingMode,
    onLoadNewer: handleLoadNewerDm,
  });

  useEffect(() => {
    setIsJumpingToPresent(false);
  }, [activeDmChannelId]);

  const handleJumpToPresent = useCallback(async () => {
    if (!activeChannel) return;
    if (hasNewer) {
      if (isJumpingToPresent) return;
      setIsJumpingToPresent(true);
      try {
        await jumpDmToPresent(activeChannel.id, token);
        if (!useSocialStore.getState().hasNewerByChannel[activeChannel.id]) {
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
    activeChannel,
    hasNewer,
    isJumpingToPresent,
    jumpDmToPresent,
    token,
    gamingMode,
    scrollToBottom,
  ]);

  const handleLoadOlderDmMessages = useCallback(async () => {
    if (!token || !activeChannel) return;
    capturePrependAnchor();
    await loadOlderDmMessages(token, activeChannel.id);
  }, [token, activeChannel, capturePrependAnchor, loadOlderDmMessages]);

  const registerRef = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) {
      messageRefs.current[id] = el;
    } else {
      delete messageRefs.current[id];
    }
  }, []);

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
      const el = messageRefs.current[messageId];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightedMsgId(messageId);
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current);
        }
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlightedMsgId((prev) => (prev === messageId ? null : prev));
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
    if (!dmScrollTarget || dmScrollTarget.dmChannelId !== activeDmChannelId) {
      return;
    }
    scrollToMessage(dmScrollTarget.messageId);
    clearDmScrollTarget();
  }, [
    dmScrollTarget,
    activeDmChannelId,
    scrollToMessage,
    clearDmScrollTarget,
  ]);

  useEffect(() => {
    if (
      !dmPresentScrollTarget ||
      dmPresentScrollTarget.dmChannelId !== activeDmChannelId
    ) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      scrollToBottom(!gamingMode);
    });
    clearDmPresentScrollTarget();
    return () => window.cancelAnimationFrame(frame);
  }, [
    dmPresentScrollTarget,
    activeDmChannelId,
    gamingMode,
    scrollToBottom,
    clearDmPresentScrollTarget,
  ]);

  const handleJumpToDmMessage = useCallback(
    async (messageId: string) => {
      if (!activeChannel) return;
      await jumpToDmMessage(activeChannel.id, messageId, token);
    },
    [activeChannel, jumpToDmMessage, token],
  );

  const openSearch = useCallback(() => {
    setShowSearch(true);
    setSearchFocusSignal((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!activeChannel || suspendBackgroundUi) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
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


  const dmParticipants: DmSearchParticipant[] = useMemo(() => {
    if (!activeChannel) return [];
    const list: DmSearchParticipant[] = [];
    if (currentUser) {
      list.push({
        id: currentUser.id,
        username: currentUser.username,
        display_name: currentUser.display_name,
        avatar_url: currentUser.avatar_url,
      });
    }
    if (activeChannel.is_group) {
      for (const m of activeChannel.members ?? []) {
        if (m.id !== currentUser?.id) {
          list.push({
            id: m.id,
            username: m.username,
            display_name: m.display_name,
            avatar_url: m.avatar_url,
          });
        }
      }
    } else if (activeChannel.peer && activeChannel.peer.id !== currentUser?.id) {
      list.push({
        id: activeChannel.peer.id,
        username: activeChannel.peer.username,
        display_name: activeChannel.peer.display_name,
        avatar_url: activeChannel.peer.avatar_url,
      });
    }
    return list;
  }, [activeChannel, currentUser]);

  const addFiles = useCallback((fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setPendingFiles((prev) => {
      const next = [...prev];
      for (const file of incoming) {
        if (next.length >= MAX_FILES_PER_MESSAGE) {
          setComposerError(
            `Mỗi tin nhắn chỉ đính kèm tối đa ${MAX_FILES_PER_MESSAGE} tệp.`,
          );
          break;
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          setComposerError(
            `Tệp "${file.name}" vượt quá giới hạn 15MB (${formatFileSize(file.size)}).`,
          );
          continue;
        }
        const previewUrl = file.type.startsWith("image/")
          ? URL.createObjectURL(file)
          : null;
        next.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          previewUrl,
        });
      }
      return next;
    });
  }, []);

  const removePendingFile = (localId: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((f) => f.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.localId !== localId);
    });
  };

  const handleSendGif = async (gifUrl: string) => {
    if (!token || !activeChannel) return;
    if (activeChannel.is_blocked_by_me || activeChannel.is_blocked_by_peer) {
      return;
    }
    const trimmed = gifUrl.trim();
    if (!trimmed) return;
    setComposerError(null);
    setSocialError(null);
    setEditingMessageId(null);
    try {
      await sendDmMessage(token, activeChannel.id, {
        content: trimmed,
        reply_to_id: replyTo?.id ?? null,
      });
      setReplyTo(null);
    } catch (err) {
      setComposerError(
        formatVietnameseError(err, "Không thể gửi GIF."),
      );
    }
  };

  const toggleComposerPicker = (tab: EmojiGifTab, buttonEl: HTMLElement) => {
    const rect = buttonEl.getBoundingClientRect();
    setComposerPicker((prev) =>
      prev && prev.tab === tab ? null : { tab, rect, element: buttonEl },
    );
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!token || !activeChannel || uploadingFiles) return;
    if (activeChannel.is_blocked_by_me || activeChannel.is_blocked_by_peer) {
      return;
    }

    const trimmed = draft.trim();
    if (!trimmed && pendingFiles.length === 0) return;

    setComposerError(null);
    setSocialError(null);
    setEditingMessageId(null);
    setUploadingFiles(true);
    try {
      const attachmentIds: string[] = [];
      for (const item of pendingFiles) {
        const uploaded = await api.uploadFile(token, item.file);
        attachmentIds.push(uploaded.id);
      }

      await sendDmMessage(token, activeChannel.id, {
        content: trimmed,
        reply_to_id: replyTo?.id ?? null,
        attachment_ids: attachmentIds.length > 0 ? attachmentIds : undefined,
      });

      setDraft("");
      setReplyTo(null);
      for (const item of pendingFiles) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      setPendingFiles([]);
      textareaRef.current?.focus();
    } catch (err) {
      setComposerError(
        formatVietnameseError(err, "Không thể gửi tin nhắn riêng."),
      );
    } finally {
      setUploadingFiles(false);
    }
  };

  const handleSendVoiceFile = async (file: File) => {
    if (!token || !activeChannel) {
      throw new Error("Không thể gửi tin nhắn thoại.");
    }
    if (activeChannel.is_blocked_by_me || activeChannel.is_blocked_by_peer) {
      throw new Error("Không thể gửi tin nhắn cho người dùng này.");
    }
    setComposerError(null);
    setSocialError(null);
    setEditingMessageId(null);
    const uploaded = await api.uploadFile(token, file);
    await sendDmMessage(token, activeChannel.id, {
      content: "",
      reply_to_id: replyTo?.id ?? null,
      attachment_ids: [uploaded.id],
    });
    setReplyTo(null);
    setIsRecordingVoice(false);
  };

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
    const next = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;
    setDraft(next);
    setCursorPos(nextCursor);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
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

    if (e.key === "ArrowUp" && draft.length === 0 && currentUser?.id) {
      const dmMessages = activeDmChannelId
        ? (dmMessagesByChannel[activeDmChannelId] ?? EMPTY_DM_MESSAGES)
        : EMPTY_DM_MESSAGES;
      for (let i = dmMessages.length - 1; i >= 0; i -= 1) {
        const candidate = dmMessages[i];
        if (
          candidate.sender_id === currentUser.id &&
          candidate.message_type !== "call"
        ) {
          e.preventDefault();
          setEditingMessageId(candidate.id);
          return;
        }
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      addFiles(files);
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFiles(false);
    addFiles(e.dataTransfer.files);
  };

  if (!activeChannel) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3 bg-[#313338] p-6 text-center">
        <Users className="h-10 w-10 text-[#9a8ec2]" />
        <div className="text-sm font-bold text-white">
          Chưa chọn cuộc trò chuyện riêng tư nào
        </div>
        <button
          type="button"
          onClick={() => setActiveHomeMode("friends")}
          className="btn-accent-gradient rounded-xl px-4 py-2 text-xs font-bold text-white"
        >
          Về danh sách Bạn bè
        </button>
      </main>
    );
  }

  const peer = activeChannel.is_group ? null : activeChannel.peer;
  const channelTitle = getDmChannelTitle(activeChannel, currentUser?.id);
  const peerName = peer
    ? (peer.display_name || "").trim() || peer.username
    : channelTitle;
  const myName =
    (currentUser?.display_name || "").trim() ||
    currentUser?.username ||
    "Bạn";
  const isBlocked =
    !activeChannel.is_group &&
    (activeChannel.is_blocked_by_me || activeChannel.is_blocked_by_peer);

  useEffect(() => {
    if (isBlocked) {
      setIsRecordingVoice(false);
    }
  }, [isBlocked]);
  const isInThisDmCall =
    dmCallChannelId === activeChannel.id &&
    (dmCallStatus === "outgoing_ringing" || dmCallStatus === "active");
  const isSplitStage =
    isInThisDmCall &&
    dmCallStatus === "active" &&
    !dmCallStageCollapsed &&
    dmCallStageSplit &&
    hasVoiceVideoTracks;

  const friendRecord = peer
    ? (friends.find((f) => f.peer.id === peer.id) ?? null)
    : null;
  const incomingReq = peer
    ? (incomingRequests.find((r) => r.peer.id === peer.id) ?? null)
    : null;
  const outgoingReq = peer
    ? (outgoingRequests.find((r) => r.peer.id === peer.id) ?? null)
    : null;

  const insertEmojiIntoDraft = (emoji: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDraft((prev) => `${prev}${emoji}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const next = `${draft.slice(0, start)}${emoji}${draft.slice(end)}`;
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  };

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-[#313338]">
      {/* DM Header */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#1e1f22] px-4">
        {peer ? (
          <button
            type="button"
            onClick={(e) =>
              openProfilePopout(peer.id, e.currentTarget.getBoundingClientRect())
            }
            className="flex min-w-0 items-center gap-2.5 text-left"
          >
            <Avatar
              name={peerName}
              avatarUrl={peer.avatar_url}
              size="sm"
              status={peer.status}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-bold text-white">
                  {peerName}
                </span>
                <span className="hidden truncate text-xs text-[#9a8ec2] sm:inline">
                  @{peer.username}
                </span>
              </div>
            </div>
          </button>
        ) : (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white shadow-sm">
              <Users className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-bold text-white">
                  {channelTitle}
                </span>
                <button
                  type="button"
                  title="Đổi tên nhóm"
                  aria-label="Đổi tên nhóm"
                  onClick={() => setRenameGroupSignal((n) => n + 1)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-[#e879f9]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="truncate text-[11px] text-[#9a8ec2]">
                {activeChannel.members?.length ?? 0} thành viên
              </div>
            </div>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {peer ? (
            <>
              <button
                type="button"
                disabled={isBlocked}
                title={
                  isBlocked
                    ? "Không thể gọi khi đang có trạng thái chặn"
                    : isInThisDmCall
                      ? "Đang trong cuộc gọi 1-1"
                      : "Gọi thoại 1-1"
                }
                onClick={() => {
                  if (!token) return;
                  if (isInThisDmCall) {
                    if (dmCallStageCollapsed) {
                      useDmCallStore.setState({ stageCollapsed: false });
                    }
                    return;
                  }
                  void startQuickDmCall(token, peer.id);
                }}
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  isInThisDmCall
                    ? "bg-[#23a55a] text-white"
                    : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#23a55a] hover:text-white"
                }`}
              >
                <Phone className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={isBlocked}
                title={
                  isBlocked
                    ? "Không thể chia sẻ màn hình khi đang có trạng thái chặn"
                    : isInThisDmCall
                      ? "Chia sẻ màn hình trong cuộc gọi"
                      : "Gọi & Chia sẻ màn hình"
                }
                onClick={() => {
                  if (!token) return;
                  if (isInThisDmCall && dmCallStageCollapsed) {
                    useDmCallStore.setState({ stageCollapsed: false });
                  }
                  void startQuickDmCall(token, peer.id, {
                    withScreenShare: true,
                  });
                }}
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#251c38] text-[#c4b5fd] transition hover:bg-[#b545f0] hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
              >
                <MonitorPlay className="h-4 w-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              title={
                isInThisDmCall
                  ? "Đang trong phòng thoại nhóm"
                  : "Gọi thoại nhóm"
              }
              onClick={() => {
                if (!token) return;
                if (isInThisDmCall) {
                  if (dmCallStageCollapsed) {
                    useDmCallStore.setState({ stageCollapsed: false });
                  }
                  return;
                }
                void joinGroupCall(token, activeChannel, currentUser?.id);
              }}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
                isInThisDmCall
                  ? "bg-[#23a55a] text-white"
                  : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#23a55a] hover:text-white"
              }`}
            >
              <Phone className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            data-pin-toggle="true"
            title="Tin nhắn đã ghim"
            onClick={() => setShowPinnedPopover((prev) => !prev)}
            className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition ${
              showPinnedPopover
                ? "bg-[#b545f0] text-white"
                : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
            }`}
          >
            <Pin className="h-4 w-4" />
            {dmPins && dmPins.length > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#f0b232] px-1 text-[10px] font-bold leading-none text-[#120d1d]">
                {dmPins.length > 99 ? "99+" : dmPins.length}
              </span>
            )}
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
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs transition ${
              showSearch
                ? "border-[#e879f9]/60 bg-[#b545f0]/25 text-white"
                : "border-purple-500/20 bg-[#251c38] text-[#c4b5fd] hover:border-purple-400/40 hover:text-white"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Tìm kiếm</span>
            <kbd className="hidden rounded bg-[#160f26] px-1 py-0.5 text-[10px] font-medium text-[#9a8ec2] md:inline">
              Ctrl+F
            </kbd>
          </button>

          <button
            type="button"
            title={
              activeChannel.is_group
                ? showProfilePane && !showSearch
                  ? "Ẩn danh sách thành viên"
                  : "Hiện danh sách thành viên"
                : showProfilePane && !showSearch
                  ? "Ẩn cột hồ sơ bạn bè"
                  : "Hiện cột hồ sơ bạn bè"
            }
            onClick={() => {
              if (showSearch) {
                setShowSearch(false);
                setShowProfilePane(true);
              } else {
                setShowProfilePane((prev) => !prev);
              }
            }}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              showProfilePane && !showSearch
                ? "bg-[#b545f0] text-white"
                : "bg-[#251c38] text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
            }`}
          >
            {activeChannel.is_group ? (
              <Users className="h-4 w-4" />
            ) : (
              <PanelRight className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      {showPinnedPopover && (
        <PinnedMessagesPopover
          dmChannelId={activeChannel.id}
          isBlocked={isBlocked}
          peerDisplayName={peerName}
          peerAvatarUrl={peer?.avatar_url ?? null}
          resolveSender={
            activeChannel.is_group
              ? (senderId) => {
                  const resolved = resolveDmSender(senderId);
                  return {
                    name: resolved.displayName,
                    avatarUrl: resolved.avatarUrl,
                  };
                }
              : undefined
          }
          onClose={() => setShowPinnedPopover(false)}
        />
      )}

      {/* Body Split: Call Stage + Chat + Right Profile Card */}
      {dmJumpNotice && (
        <div className="flex items-center justify-between border-b border-purple-500/25 bg-[#23163b] px-4 py-1.5 text-xs text-[#e9d5ff]">
          <span>{dmJumpNotice}</span>
          <button
            type="button"
            onClick={clearDmJumpNotice}
            className="font-semibold text-[#f0abfc] hover:text-white"
          >
            Đóng
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`flex min-h-0 min-w-0 flex-1 ${
            isSplitStage ? "flex-col lg:flex-row" : "flex-col"
          }`}
        >
          {isInThisDmCall && (
            <div
              className={
                isSplitStage
                  ? "flex min-h-0 flex-col lg:w-[58%] lg:border-r lg:border-purple-500/20"
                  : "shrink-0"
              }
            >
              <Suspense fallback={null}>
                <DmCallStage
                  dmChannel={activeChannel}
                  layoutMode={isSplitStage ? "side" : "full"}
                />
              </Suspense>
            </div>
          )}

          <div
            onDragEnter={handleDragEnter}
            onDragLeave={handleDragLeave}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          >
          {isDraggingFiles && !isBlocked && (
            <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#d946ef] bg-[#160f26]/90 text-center">
              <ImagePlus className="h-9 w-9 text-[#e879f9]" />
              <div className="text-sm font-bold text-white">
                {activeChannel.is_group
                  ? `Thả ảnh hoặc tệp để gửi vào ${channelTitle}`
                  : `Thả ảnh hoặc tệp để gửi cho ${peerName}`}
              </div>
              <div className="text-xs text-[#c4b5fd]">
                Tối đa 15MB/tệp · Tối đa 10 tệp cùng lúc
              </div>
            </div>
          )}

          {/* Messages Scroll Container */}
          <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollContainerRef}
            onScroll={handleDmListScroll}
            onWheel={handleDmListWheel}
            className="@container flex-1 overflow-y-auto px-4 py-4"
          >
            {hasMore && (
              <div className="mb-4 flex justify-center">
                <LoadOlderPill
                  loading={isLoadingMessages}
                  isGamingMode={gamingMode}
                  onClick={() => {
                    void handleLoadOlderDmMessages();
                  }}
                />
              </div>
            )}

            {isLoadingMessages && messages.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[#9a8ec2]">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
            ) : messages.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-12 text-center">
                {peer ? (
                  <>
                    <Avatar
                      name={peerName}
                      avatarUrl={peer.avatar_url}
                      size="lg"
                      status={peer.status}
                    />
                    <div className="text-base font-extrabold text-white">
                      {peerName}
                    </div>
                    <p className="max-w-sm text-xs text-[#9a8ec2]">
                      Đây là khởi đầu cuộc trò chuyện riêng tư giữa bạn và{" "}
                      <strong className="text-[#ede9fe]">
                        @{peer.username}
                      </strong>
                      .
                    </p>
                  </>
                ) : (
                  <>
                    <div className="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white">
                      <Users className="h-7 w-7" />
                    </div>
                    <div className="text-base font-extrabold text-white">
                      {channelTitle}
                    </div>
                    <p className="max-w-sm text-xs text-[#9a8ec2]">
                      Đây là khởi đầu cuộc trò chuyện nhóm với{" "}
                      <strong className="text-[#ede9fe]">
                        {activeChannel.members?.length ?? 0} thành viên
                      </strong>
                      .
                    </p>
                  </>
                )}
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
                      prev.message_type !== "call" &&
                      msg.message_type !== "call" &&
                      prev.sender_id === msg.sender_id &&
                      !msg.reply_to &&
                      Number.isFinite(msgTime) &&
                      Number.isFinite(prevTime) &&
                      msgTime - prevTime < 3 * 60 * 1000,
                  );

                  const isGroupedWithNext = Boolean(
                    next &&
                      isSameDayNext &&
                      next.message_type !== "call" &&
                      msg.message_type !== "call" &&
                      next.sender_id === msg.sender_id &&
                      !next.reply_to &&
                      Number.isFinite(msgTime) &&
                      Number.isFinite(nextTime) &&
                      nextTime - msgTime < 3 * 60 * 1000,
                  );

                  const isSelfMsg = msg.sender_id === currentUser?.id;

                  const resolvedSender = isSelfMsg
                    ? {
                        displayName: myName,
                        avatarUrl: currentUser?.avatar_url ?? null,
                      }
                    : resolveDmSender(msg.sender_id);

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
                      <DmMessageItem
                        message={msg}
                        dmChannelId={activeChannel.id}
                        token={token}
                        currentUserId={currentUser?.id ?? null}
                        currentUsername={currentUser?.username ?? null}
                        currentDisplayName={myName}
                        peerDisplayName={peerName}
                        senderDisplayName={resolvedSender.displayName}
                        senderAvatarUrl={resolvedSender.avatarUrl}
                        resolveUserName={(uid) =>
                          resolveDmSender(uid).displayName
                        }
                      isHighlighted={highlightedMsgId === msg.id}
                      isGroupedWithPrev={isGroupedWithPrev}
                      isGroupedWithNext={isGroupedWithNext}
                      isBlocked={isBlocked}
                      isExternalEditing={editingMessageId === msg.id}
                      onStartEdit={(id) => setEditingMessageId(id)}
                      onCancelEdit={() => setEditingMessageId(null)}
                      onReply={(targetMsg) => {
                        setReplyTo(targetMsg);
                        textareaRef.current?.focus();
                      }}
                      onJumpToMessage={handleJumpToDmMessage}
                      onOpenProfile={openProfilePopout}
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

          {/* Typing Indicator */}
          {typingUsers.length > 0 && (
            <div className="truncate px-5 pb-1 text-xs font-medium text-[#d8b4fe]">
              {(() => {
                const names = typingUsers.map(
                  (u) =>
                    (u.display_name || "").trim() ||
                    senderDirectory.get(u.user_id)?.displayName ||
                    u.username,
                );
                if (!activeChannel.is_group || names.length === 1) {
                  return activeChannel.is_group
                    ? `${names[0]} đang nhập...`
                    : `${names[0]} đang nhập tin nhắn...`;
                }
                if (names.length <= 3) {
                  return `${names.join(", ")} đang nhập...`;
                }
                return `${names[0]}, ${names[1]} và ${names.length - 2} người khác đang nhập...`;
              })()}
            </div>
          )}

          {socialError && (
            <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              <span className="min-w-0 flex-1">{socialError}</span>
              <button
                type="button"
                onClick={() => setSocialError(null)}
                aria-label="Đóng thông báo lỗi"
                className="rounded p-0.5 text-rose-300 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Composer or Block Banner */}
          {isBlocked ? (
            <div className="border-t border-[#1e1f22] bg-[#161122] px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/25 bg-[#1c152b] px-4 py-2.5 text-xs">
                <span className="flex items-center gap-2 text-rose-200">
                  <Ban className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>
                    {activeChannel.is_blocked_by_me
                      ? "Bạn đã chặn người dùng này."
                      : "Không thể gửi tin nhắn cho người dùng này."}
                  </span>
                </span>
                {peer && activeChannel.is_blocked_by_me && (
                  <button
                    type="button"
                    disabled={socialBusy}
                    onClick={async () => {
                      if (!token) return;
                      setSocialBusy(true);
                      setSocialError(null);
                      try {
                        await unblockUser(token, peer.id);
                      } catch (err) {
                        setSocialError(
                          formatVietnameseError(
                            err,
                            "Không thể gỡ chặn người dùng.",
                          ),
                        );
                      } finally {
                        setSocialBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/30 bg-[#251c38] px-3 py-1.5 text-xs font-semibold text-white transition hover:border-[#d946ef]"
                  >
                    <ShieldOff className="h-3.5 w-3.5 text-[#e879f9]" />
                    <span>Gỡ chặn</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="px-4 pb-4">
              {composerError && (
                <div className="mb-2 flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
                  <span>{composerError}</span>
                  <button
                    type="button"
                    onClick={() => setComposerError(null)}
                    className="text-rose-200 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {replyTo && (
                <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-purple-500/20 bg-[#161122] px-3 py-1.5 text-xs">
                  <span className="min-w-0 truncate text-[#c4b5fd]">
                    Đang trả lời{" "}
                    <strong className="text-white">
                      {replyTo.sender_id === currentUser?.id
                        ? myName
                        : resolveDmSender(replyTo.sender_id).displayName}
                    </strong>
                    : <InlineEmojiText
                        text={formatMessagePreviewText(
                          replyTo.content,
                          replyTo.attachments,
                        )}
                      />
                  </span>
                  <button
                    type="button"
                    onClick={() => setReplyTo(null)}
                    className="shrink-0 text-[#9a8ec2] hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {pendingFiles.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2 rounded-xl border border-purple-500/20 bg-[#161122] p-2.5">
                  {pendingFiles.map((item) => {
                    const isAudio = item.file.type.startsWith("audio/");
                    const isVideo = item.file.type.startsWith("video/");
                    return (
                      <div
                        key={item.localId}
                        className="relative flex w-36 items-center gap-2 rounded-lg border border-purple-500/25 bg-[#251c38] p-1.5"
                      >
                        {item.previewUrl ? (
                          <img
                            src={item.previewUrl}
                            alt={item.file.name}
                            className="h-10 w-10 shrink-0 rounded object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-[#161122] text-[#e879f9]">
                            {isVideo ? (
                              <Film className="h-4 w-4" />
                            ) : isAudio ? (
                              <Music className="h-4 w-4" />
                            ) : (
                              <FileText className="h-4 w-4" />
                            )}
                          </div>
                        )}
                        <div className="min-w-0 flex-1 pr-3">
                          <div className="truncate text-[11px] font-medium text-white">
                            {item.file.name}
                          </div>
                          <div className="text-[10px] text-[#9a8ec2]">
                            {formatFileSize(item.file.size)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removePendingFile(item.localId)}
                          className="absolute top-1 right-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-rose-500"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="relative">
                {emojiOptions.length > 0 && isEmojiAutocompleteOpen && (
                  <div className="absolute bottom-full left-0 right-0 z-30">
                    <EmojiAutocompletePopup
                      options={emojiOptions}
                      activeIndex={emojiIndex}
                      onSelect={insertAutocompleteEmoji}
                      onHoverIndex={setEmojiIndex}
                    />
                  </div>
                )}

                {isRecordingVoice ? (
                  <Suspense fallback={null}>
                    <VoiceRecorderBar
                      channelKey={activeChannel.id}
                      onSendFile={handleSendVoiceFile}
                      onCancel={() => setIsRecordingVoice(false)}
                    />
                  </Suspense>
                ) : (
                <form
                  noValidate
                  onSubmit={(e) => void handleSubmit(e)}
                  className="flex items-end gap-2 rounded-2xl border border-purple-500/25 bg-[#251c38] px-3 py-2 focus-within:border-[#d946ef]"
                >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = "";
                  }}
                />

                <button
                  type="button"
                  title="Đính kèm ảnh hoặc tệp"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[#c4b5fd] transition hover:bg-[#2e2246] hover:text-white"
                >
                  <Plus className="h-4 w-4" />
                </button>

                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setCursorPos(e.target.selectionStart ?? e.target.value.length);
                    if (token && Date.now() - lastTypingAtRef.current > 2500) {
                      lastTypingAtRef.current = Date.now();
                      void sendDmTyping(token, activeChannel.id).catch(
                        () => {},
                      );
                    }
                  }}
                  onClick={(e) =>
                    setCursorPos(e.currentTarget.selectionStart ?? draft.length)
                  }
                  onKeyUp={(e) =>
                    setCursorPos(e.currentTarget.selectionStart ?? draft.length)
                  }
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  placeholder={
                    activeChannel.is_group
                      ? `Nhắn tin trong ${channelTitle}...`
                      : `Nhắn tin cho ${peerName}...`
                  }
                  className="max-h-32 flex-1 resize-none bg-transparent py-1.5 text-sm text-white placeholder-[#8e82b5] outline-none"
                />

                <div className="relative flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    title="Gửi GIF"
                    onClick={(e) => toggleComposerPicker("gif", e.currentTarget)}
                    className={`rounded-lg px-2 py-1 text-[11px] font-bold tracking-wide transition ${
                      composerPicker?.tab === "gif"
                        ? "bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white"
                        : "text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
                    }`}
                  >
                    GIF
                  </button>

                  <button
                    type="button"
                    title="Chèn biểu cảm"
                    onClick={(e) => toggleComposerPicker("emoji", e.currentTarget)}
                    className={`rounded-lg p-1.5 transition ${
                      composerPicker?.tab === "emoji"
                        ? "bg-[#b545f0] text-white"
                        : "text-[#c4b5fd] hover:bg-[#2e2246] hover:text-white"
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
                        serverId={null}
                        anchorRect={composerPicker.rect}
                        anchorElement={composerPicker.element}
                        align="right"
                        position="top"
                        onSelect={insertEmojiIntoDraft}
                        onSelectGif={(url) => void handleSendGif(url)}
                        onClose={() => setComposerPicker(null)}
                      />
                    </Suspense>
                  )}

                  <button
                    type="button"
                    disabled={uploadingFiles || Boolean(editingMessageId)}
                    title="Ghi tin nhắn thoại"
                    onClick={() => {
                      setComposerPicker(null);
                      setIsRecordingVoice(true);
                    }}
                    className="rounded-lg p-1.5 text-[#c4b5fd] transition hover:bg-[#2e2246] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Mic className="h-4 w-4" />
                  </button>

                  <button
                    type="submit"
                    disabled={
                      uploadingFiles ||
                      (!draft.trim() && pendingFiles.length === 0)
                    }
                    title="Gửi tin nhắn"
                    className="btn-accent-gradient rounded-lg p-2 text-white transition disabled:cursor-not-allowed disabled:opacity-40"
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
              </div>
            </div>
          )}
          </div>
        </div>

        {/* Right Group Members Column (Lazy-loaded) */}
        {activeChannel.is_group && !suspendBackgroundUi && (
          <Suspense fallback={null}>
            <GroupDmMembersPanel
              channel={activeChannel}
              panelVisible={profilePaneVisible}
              width={groupPaneWidth}
              onResize={handleResizeGroupPane}
              onResetWidth={resetGroupPaneWidth}
              renameSignal={renameGroupSignal}
            />
          </Suspense>
        )}

        {/* Right Friend Profile Sidebar */}
        {!activeChannel.is_group && profilePaneVisible && peer && (
          <aside
            style={{ width: profilePaneWidth }}
            className="relative hidden shrink-0 border-l border-[#1e1f22] bg-[#161122] lg:flex lg:flex-col"
          >
            <ResizeHandle
              edge="left"
              width={profilePaneWidth}
              onResize={setProfilePaneWidth}
              onReset={resetProfilePaneWidth}
            />
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <UserProfileCard
              profile={peer}
              className="w-full"
              footer={
                <div className="space-y-2">
                  {activeChannel.is_blocked_by_me ? (
                    <button
                      type="button"
                      disabled={socialBusy}
                      onClick={async () => {
                        if (!token) return;
                        setSocialBusy(true);
                        setSocialError(null);
                        try {
                          await unblockUser(token, peer.id);
                        } catch (err) {
                          setSocialError(
                            formatVietnameseError(
                              err,
                              "Không thể gỡ chặn người dùng.",
                            ),
                          );
                        } finally {
                          setSocialBusy(false);
                        }
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#251c38] px-3 py-2 text-xs font-semibold text-white transition hover:border-[#d946ef]"
                    >
                      <ShieldOff className="h-3.5 w-3.5 text-[#e879f9]" />
                      <span>Gỡ chặn</span>
                    </button>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      {friendRecord ? (
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmState({
                              kind: "unfriend",
                              userId: peer.id,
                              name: peerName,
                            })
                          }
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#251c38] px-2.5 py-2 text-xs font-semibold text-[#ede9fe] transition hover:bg-rose-500/20 hover:text-rose-200"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                          <span>Hủy kết bạn</span>
                        </button>
                      ) : incomingReq ? (
                        <button
                          type="button"
                          disabled={socialBusy}
                          onClick={async () => {
                            if (!token) return;
                            setSocialBusy(true);
                            setSocialError(null);
                            try {
                              await acceptFriendRequest(token, incomingReq.id);
                            } catch (err) {
                              setSocialError(
                                formatVietnameseError(
                                  err,
                                  "Không thể chấp nhận lời mời kết bạn.",
                                ),
                              );
                            } finally {
                              setSocialBusy(false);
                            }
                          }}
                          className="flex items-center justify-center gap-1.5 rounded-xl bg-[#23a55a] px-2.5 py-2 text-xs font-bold text-white transition hover:brightness-110"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Chấp nhận</span>
                        </button>
                      ) : outgoingReq ? (
                        <button
                          type="button"
                          disabled={socialBusy}
                          onClick={async () => {
                            if (!token) return;
                            setSocialBusy(true);
                            setSocialError(null);
                            try {
                              await removeFriend(token, peer.id);
                            } catch (err) {
                              setSocialError(
                                formatVietnameseError(
                                  err,
                                  "Không thể hủy lời mời kết bạn.",
                                ),
                              );
                            } finally {
                              setSocialBusy(false);
                            }
                          }}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#251c38] px-2.5 py-2 text-xs font-medium text-[#b4a7d6] transition hover:text-white"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Đã gửi lời mời</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={socialBusy || activeChannel.is_blocked_by_peer}
                          onClick={async () => {
                            if (!token) return;
                            setSocialBusy(true);
                            setSocialError(null);
                            try {
                              await sendFriendRequest(token, {
                                target_user_id: peer.id,
                              });
                            } catch (err) {
                              setSocialError(
                                formatVietnameseError(
                                  err,
                                  "Không thể gửi lời mời kết bạn.",
                                ),
                              );
                            } finally {
                              setSocialBusy(false);
                            }
                          }}
                          className="btn-accent-gradient flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold text-white disabled:opacity-50"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>Kết bạn</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            kind: "block",
                            userId: peer.id,
                            name: peerName,
                          })
                        }
                        className="flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/25 bg-[#251c38] px-2.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-200"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        <span>Chặn</span>
                      </button>
                    </div>
                  )}
                  {socialError && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-200">
                      <span className="min-w-0 flex-1">{socialError}</span>
                      <button
                        type="button"
                        onClick={() => setSocialError(null)}
                        className="shrink-0 text-rose-200 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              }
            />
            </div>
          </aside>
        )}

        {showSearch && !suspendBackgroundUi && (
          <Suspense fallback={null}>
            <MessageSearchPanel
              mode="dm"
              dmChannelId={activeChannel.id}
              participants={dmParticipants}
              focusSignal={searchFocusSignal}
              onClose={() => setShowSearch(false)}
            />
          </Suspense>
        )}
      </div>

      <ZephordConfirmModal
        open={confirmState !== null}
        variant="danger"
        loading={confirmBusy}
        title={
          confirmState?.kind === "block"
            ? `Chặn ${confirmState.name}?`
            : `Hủy kết bạn với ${confirmState?.name ?? ""}?`
        }
        description={
          confirmState?.kind === "block"
            ? "Người này sẽ bị xóa khỏi danh sách bạn bè và không thể nhắn tin hoặc gọi thoại cho bạn nữa."
            : "Hai bạn sẽ không còn là bạn bè của nhau nữa."
        }
        confirmLabel={
          confirmState?.kind === "block" ? "Chặn người dùng" : "Hủy kết bạn"
        }
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (!token || !confirmState || confirmBusy) return;
          setConfirmBusy(true);
          setSocialError(null);
          try {
            if (confirmState.kind === "unfriend") {
              await removeFriend(token, confirmState.userId);
            } else {
              await blockUser(token, confirmState.userId);
            }
            setConfirmState(null);
          } catch (err) {
            setSocialError(
              formatVietnameseError(
                err,
                confirmState.kind === "block"
                  ? "Không thể chặn người dùng."
                  : "Không thể hủy kết bạn.",
              ),
            );
            setConfirmState(null);
          } finally {
            setConfirmBusy(false);
          }
        }}
      />

      {lightboxIndex !== null && dmImages.length > 0 && (
        <Suspense fallback={null}>
          <ImageLightbox
            images={dmImages}
            initialIndex={lightboxIndex}
            onClose={() => setLightboxIndex(null)}
          />
        </Suspense>
      )}
    </main>
  );
}
