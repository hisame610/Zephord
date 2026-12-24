import { useEffect, useRef } from "react";
import { Loader2, Pin, PinOff, X } from "lucide-react";
import {
  hasPermission,
  isTimedOut,
  PERM,
  resolveEffectiveChannelPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import type {
  ChannelPermissionOverwrite,
  Message,
  Role,
  ServerMember,
} from "../types/api";
import { Avatar } from "./Avatar";
import { MessageAttachments } from "./MessageAttachments";
import { MessageContent } from "./MessageContent";

interface PinnedMessagesPopoverProps {
  channelId: string;
  onClose: () => void;
  onJumpToMessage: (messageId: string) => void;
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
  onClose,
  onJumpToMessage,
}: PinnedMessagesPopoverProps) {
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentUsername = useAuthStore((s) => s.user?.username ?? null);

  const activeServer = useChatStore((s) =>
    s.activeServerId
      ? (s.servers.find((srv) => srv.id === s.activeServerId) ?? null)
      : null,
  );
  const activeChannel =
    activeServer?.channels.find((c) => c.id === channelId) ?? null;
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
  const canManageMessages = Boolean(
    !selfTimedOut &&
      (isEffectiveOwner ||
        hasPermission(channelPerms, PERM.ADMINISTRATOR) ||
        hasPermission(channelPerms, PERM.MANAGE_MESSAGES)),
  );

  const pins = useChatStore((s) => s.pinsByChannel[channelId]);
  const loadingPinsChannelId = useChatStore((s) => s.loadingPinsChannelId);
  const loadPins = useChatStore((s) => s.loadPins);
  const togglePinMessage = useChatStore((s) => s.togglePinMessage);

  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (token) {
      void loadPins(token, channelId);
    }
  }, [token, channelId, loadPins]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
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

  const isLoading = loadingPinsChannelId === channelId && !pins;

  const handleUnpin = (msg: Message) => {
    if (!token) return;
    void togglePinMessage(token, channelId, msg);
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
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-[#949ba4]">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : !pins || pins.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#949ba4]">
            Chưa có tin nhắn nào được ghim trong kênh này.
          </div>
        ) : (
          pins.map((msg) => {
            const authorName = msg.author.display_name || msg.author.username;
            return (
              <div
                key={msg.id}
                className="rounded-lg border border-[#1e1f22] bg-[#313338] p-3"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Avatar
                      name={authorName}
                      avatarUrl={msg.author.avatar_url}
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
                        onJumpToMessage(msg.id);
                        onClose();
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

                {msg.content.trim().length > 0 && (
                  <MessageContent
                    content={msg.content}
                    currentUsername={currentUsername}
                  />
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
