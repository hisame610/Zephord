import { useState, useEffect, useRef } from "react";
import { Loader2, Pin, PinOff, X } from "lucide-react";
import {
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { jumpToDmMessage, useSocialStore } from "../stores/useSocialStore";
import { formatPollPreviewText } from "../lib/voiceMessage";
import type {
  ChannelPermissionOverwrite,
  DmMessage,
  Message,
  Role,
  ServerMember,
} from "../types/api";
import { Avatar } from "./Avatar";
import { MessageAttachments } from "./MessageAttachments";
import { MessageContent } from "./MessageContent";

interface PinnedMessagesPopoverProps {
  channelId?: string;
  dmChannelId?: string;
  isBlocked?: boolean;
  peerDisplayName?: string;
  peerAvatarUrl?: string | null;
  resolveSender?: (senderId: string) => {
    name: string;
    avatarUrl: string | null;
  };
  onClose: () => void;
  onJumpToMessage?: (messageId: string) => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const EMPTY_ROLES: Role[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];
const EMPTY_OVERWRITES: ChannelPermissionOverwrite[] = [];

export function PinnedMessagesPopover({
  channelId,
  dmChannelId,
  isBlocked = false,
  peerDisplayName = "Người dùng",
  peerAvatarUrl = null,
  resolveSender,
  onClose,
  onJumpToMessage,
}: PinnedMessagesPopoverProps) {
  const isDmMode = Boolean(dmChannelId);
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentUsername = useAuthStore((s) => s.user?.username ?? null);
  const currentDisplayName = useAuthStore(
    (s) => s.user?.display_name || s.user?.username || "Bạn",
  );
  const currentAvatarUrl = useAuthStore((s) => s.user?.avatar_url ?? null);

  const activeServerId = useChatStore((s) => s.activeServerId);
  const activeServer = useChatStore((s) =>
    s.activeServerId
      ? (s.servers.find((srv) => srv.id === s.activeServerId) ?? null)
      : null,
  );
  const activeChannel = channelId
    ? (activeServer?.channels.find((c) => c.id === channelId) ?? null)
    : null;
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
  const activeMembers = useChatStore((s) =>
    s.activeServerId
      ? (s.membersByServer[s.activeServerId] ?? EMPTY_MEMBERS)
      : EMPTY_MEMBERS,
  );
  const myMember = currentUserId
    ? activeMembers.find((m) => m.user_id === currentUserId)
    : undefined;
  const selfTimedOut = isTimedOut(myMember?.timeout_until);
  const rolePreview = useChatStore((s) => s.rolePreview);
  const { isEffectiveOwner, channelPerms } =
    resolveEffectiveChannelPermissions(
      activeServer,
      activeChannel,
      currentUserId,
      activeRoles,
      activeOverwrites,
      rolePreview,
    );
  const canManageMessages = isDmMode
    ? !isBlocked
    : Boolean(
        !selfTimedOut &&
          (isEffectiveOwner ||
            hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
            hasPermission(channelPerms, PERM.MANAGE_MESSAGES)),
      );

  const channelPins = useChatStore((s) =>
    channelId ? s.pinsByChannel[channelId] : undefined,
  );
  const loadingPinsChannelId = useChatStore((s) => s.loadingPinsChannelId);
  const loadPins = useChatStore((s) => s.loadPins);
  const togglePinMessage = useChatStore((s) => s.togglePinMessage);
  const jumpToMessage = useChatStore((s) => s.jumpToMessage);

  const dmPins = useSocialStore((s) =>
    dmChannelId ? s.dmPinsByChannel[dmChannelId] : undefined,
  );
  const loadingDmPins = useSocialStore((s) =>
    dmChannelId ? Boolean(s.loadingDmPinsByChannel[dmChannelId]) : false,
  );
  const dmPinsError = useSocialStore((s) =>
    dmChannelId ? (s.dmPinsErrorByChannel[dmChannelId] ?? null) : null,
  );
  const loadDmPins = useSocialStore((s) => s.loadDmPins);
  const unpinDmMessage = useSocialStore((s) => s.unpinDmMessage);

  const [actionError, setActionError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!token) return;
    if (dmChannelId) {
      void loadDmPins(token, dmChannelId);
    } else if (channelId) {
      void loadPins(token, channelId);
    }
  }, [token, channelId, dmChannelId, loadPins, loadDmPins]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.("[data-pin-toggle='true']")) {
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

  const pins = isDmMode ? dmPins : channelPins;
  const isLoading = isDmMode
    ? loadingDmPins && !dmPins
    : Boolean(channelId && loadingPinsChannelId === channelId && !channelPins);
  const displayError = actionError ?? (isDmMode ? dmPinsError : null);

  const handleUnpin = (msg: Message | DmMessage) => {
    if (!token) return;
    setActionError(null);
    if (dmChannelId) {
      void unpinDmMessage(token, dmChannelId, msg.id).catch((err) => {
        setActionError(
          err instanceof Error ? err.message : "Không thể bỏ ghim tin nhắn.",
        );
      });
    } else if (channelId) {
      void togglePinMessage(token, channelId, msg as Message);
    }
  };

  return (
    <div
      ref={containerRef}
      className="absolute right-4 top-12 z-40 flex max-h-[70vh] w-[420px] max-w-[90vw] flex-col rounded-lg border border-[#1e1f22] bg-[#2b2d31] shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-[#1e1f22] bg-[#1e1f22]/70 px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Pin className="h-4 w-4 text-[#f0b232]" />
          <span>Tin nhắn đã ghim</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Đóng"
          aria-label="Đóng"
          className="rounded p-1 text-[#949ba4] hover:bg-[#35373c] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {displayError && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {displayError}
          </div>
        )}
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-[#949ba4]">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : !pins || pins.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#949ba4]">
            {isDmMode
              ? "Chưa có tin nhắn nào được ghim trong cuộc trò chuyện này."
              : "Chưa có tin nhắn nào được ghim trong kênh này."}
          </div>
        ) : (
          pins.map((msg) => {
            const isDmMsg = isDmMode;
            const resolvedDmSender =
              isDmMsg && resolveSender
                ? resolveSender((msg as DmMessage).sender_id)
                : null;
            const authorName = isDmMsg
              ? resolvedDmSender
                ? resolvedDmSender.name
                : (msg as DmMessage).sender_id === currentUserId
                  ? currentDisplayName
                  : peerDisplayName
              : (msg as Message).author.display_name ||
                (msg as Message).author.username;
            const authorAvatar = isDmMsg
              ? resolvedDmSender
                ? resolvedDmSender.avatarUrl
                : (msg as DmMessage).sender_id === currentUserId
                  ? currentAvatarUrl
                  : peerAvatarUrl
              : (msg as Message).author.avatar_url;
            return (
              <div
                key={msg.id}
                className="rounded-lg border border-[#1e1f22] bg-[#313338] p-3"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Avatar
                      name={authorName}
                      avatarUrl={authorAvatar}
                      size="xs"
                    />
                    <span className="truncate text-xs font-semibold text-white">
                      {authorName}
                    </span>
                    <span className="shrink-0 text-[10px] text-[#949ba4]">
                      {formatDateTime(msg.created_at)}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        if (onJumpToMessage) {
                          onJumpToMessage(msg.id);
                        } else if (dmChannelId) {
                          void jumpToDmMessage(dmChannelId, msg.id, token);
                        } else if (channelId) {
                          void jumpToMessage(channelId, msg.id, token);
                        }
                      }}
                      className="rounded bg-[#2b2d31] px-2 py-0.5 text-[11px] font-medium text-[#dbdee1] hover:bg-[#404249] hover:text-white"
                    >
                      Đi tới
                    </button>
                    {canManageMessages && (
                      <button
                        type="button"
                        title="Bỏ ghim"
                        onClick={() => handleUnpin(msg)}
                        className="rounded p-1 text-[#949ba4] hover:bg-[#404249] hover:text-rose-400"
                      >
                        <PinOff className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {!isDmMsg && (msg as Message).poll ? (
                  <p className="truncate text-xs font-medium text-[#e9d5ff]">
                    {formatPollPreviewText((msg as Message).poll!.question)}
                  </p>
                ) : (
                  msg.content.trim().length > 0 && (
                    <MessageContent
                      content={msg.content}
                      currentUsername={currentUsername}
                      serverId={isDmMode ? null : activeServerId}
                    />
                  )
                )}
                <MessageAttachments attachments={msg.attachments ?? []} />
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
