import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, CheckCheck, Hash, Inbox, Loader2, Volume2 } from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useSocialStore } from "../stores/useSocialStore";
import type {
  ChannelKind,
  InboxNotification,
  NotificationKind,
} from "../types/api";
import { Avatar } from "./Avatar";

interface InboxPopoverProps {
  onClose: () => void;
}

function formatRelativeTime(isoString: string): string {
  const ts = new Date(isoString).getTime();
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Vừa xong";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} giờ trước`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} ngày trước`;
  return new Date(ts).toLocaleDateString("vi-VN");
}

function kindLabel(kind: NotificationKind): string {
  switch (kind) {
    case "everyone":
      return "đã nhắc @everyone";
    case "reply":
      return "đã trả lời bạn";
    default:
      return "đã nhắc đến bạn";
  }
}

export function InboxPopover({ onClose }: InboxPopoverProps) {
  const [activeTab, setActiveTab] = useState<"mentions" | "unread">("mentions");
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const token = useAuthStore((s) => s.token);
  const servers = useChatStore((s) => s.servers);
  const selectServer = useChatStore((s) => s.selectServer);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const jumpToMessage = useChatStore((s) => s.jumpToMessage);
  const exitHome = useSocialStore((s) => s.exitHome);

  const inboxItems = useNotificationStore((s) => s.inboxItems);
  const unreadByChannel = useNotificationStore((s) => s.unreadByChannel);
  const mutedChannelIds = useNotificationStore((s) => s.mutedChannelIds);
  const mutedServerIds = useNotificationStore((s) => s.mutedServerIds);
  const markInboxItemRead = useNotificationStore((s) => s.markInboxItemRead);
  const markAllInboxRead = useNotificationStore((s) => s.markAllInboxRead);
  const markChannelRead = useNotificationStore((s) => s.markChannelRead);
  const fetchInbox = useNotificationStore((s) => s.fetchInbox);

  useEffect(() => {
    if (!token) return;
    let active = true;
    setLoadingInbox(true);
    setInboxError(null);
    void Promise.resolve(fetchInbox(token))
      .catch((err) => {
        if (active) {
          setInboxError(
            formatVietnameseError(err, "Không thể tải hộp thư thông báo."),
          );
        }
      })
      .finally(() => {
        if (active) setLoadingInbox(false);
      });
    return () => {
      active = false;
    };
  }, [token, fetchInbox]);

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

  const unreadChannels = useMemo(() => {
    const list: Array<{
      channelId: string;
      channelName: string;
      channelKind: ChannelKind;
      serverId: string;
      serverName: string;
    }> = [];
    for (const server of servers) {
      if (mutedServerIds.includes(server.id)) continue;
      for (const ch of server.channels) {
        if (ch.kind !== "text" && ch.kind !== "voice") continue;
        if (ch.muted || mutedChannelIds.includes(ch.id)) continue;
        if (unreadByChannel[ch.id] || ch.unread_count > 0) {
          list.push({
            channelId: ch.id,
            channelName: ch.name,
            channelKind: ch.kind,
            serverId: server.id,
            serverName: server.name,
          });
        }
      }
    }
    return list;
  }, [servers, unreadByChannel, mutedChannelIds, mutedServerIds]);

  const handleJumpToNotification = async (item: InboxNotification) => {
    onClose();
    exitHome();
    if (!item.is_read) {
      void markInboxItemRead(item.id, token);
    }
    if (!token) return;
    const currentServerId = useChatStore.getState().activeServerId;
    if (currentServerId !== item.server_id) {
      await selectServer(token, item.server_id);
      if (useChatStore.getState().activeServerId !== item.server_id) return;
    }
    if (useChatStore.getState().activeChannelId !== item.channel_id) {
      await selectChannel(token, item.channel_id);
      if (useChatStore.getState().activeChannelId !== item.channel_id) return;
    }
    await jumpToMessage(item.channel_id, item.message_id, token);
  };

  const handleOpenUnreadChannel = async (
    serverId: string,
    channelId: string,
  ) => {
    onClose();
    exitHome();
    if (token) {
      const currentServerId = useChatStore.getState().activeServerId;
      if (currentServerId !== serverId) {
        await selectServer(token, serverId);
      }
      await selectChannel(token, channelId);
    }
  };

  return (
    <div
      ref={containerRef}
      className="absolute top-12 right-4 z-50 flex max-h-[480px] w-[380px] flex-col overflow-hidden rounded-xl border border-[#b545f0]/35 bg-[#160f26] shadow-2xl"
    >
      {/* Header Tabs + Read All */}
      <div className="flex items-center justify-between border-b border-[#b545f0]/20 px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab("mentions")}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
              activeTab === "mentions"
                ? "bg-[#2e1e4e] text-white"
                : "text-[#9A8EC2] hover:bg-[#22173a] hover:text-white"
            }`}
          >
            <AtSign className="h-3.5 w-3.5 text-[#e879f9]" />
            <span>Nhắc đến (@)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("unread")}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
              activeTab === "unread"
                ? "bg-[#2e1e4e] text-white"
                : "text-[#9A8EC2] hover:bg-[#22173a] hover:text-white"
            }`}
          >
            <Hash className="h-3.5 w-3.5 text-[#e879f9]" />
            <span>Chưa đọc</span>
            {unreadChannels.length > 0 && (
              <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                {unreadChannels.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            if (activeTab === "mentions") {
              void markAllInboxRead(token);
            } else {
              for (const ch of unreadChannels) {
                void markChannelRead(ch.channelId, token);
              }
            }
          }}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#e879f9] transition hover:bg-[#2a1d44] hover:text-white"
        >
          <CheckCheck className="h-3.5 w-3.5" />
          <span>Đọc tất cả</span>
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-2">
        {activeTab === "mentions" ? (
          loadingInbox && inboxItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#9A8EC2]">
              <Loader2 className="h-4 w-4 animate-spin text-[#e879f9]" />
              <span>Đang tải thông báo...</span>
            </div>
          ) : inboxError && inboxItems.length === 0 ? (
            <div className="mx-2 my-6 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-center text-xs text-rose-200">
              {inboxError}
            </div>
          ) : inboxItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <Inbox className="h-8 w-8 text-[#6f6396]" />
              <p className="text-xs font-medium text-[#9A8EC2]">
                Hộp thư của bạn đang trống.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {inboxItems.map((item) => {
                const actorName =
                  item.actor.display_name || item.actor.username;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void handleJumpToNotification(item)}
                    className={`flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition ${
                      item.is_read
                        ? "border-transparent bg-[#1d1433]/60 hover:border-[#b545f0]/25 hover:bg-[#24193f]"
                        : "border-[#d946ef]/35 bg-[#261942] hover:border-[#e879f9]/60 hover:bg-[#2f2050]"
                    }`}
                  >
                    <Avatar
                      name={actorName}
                      avatarUrl={item.actor.avatar_url}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-xs text-[#ede9fe]">
                          <span className="font-semibold text-white">
                            {actorName}
                          </span>{" "}
                          <span className="text-[#c4b5fd]">
                            {kindLabel(item.kind)}
                          </span>
                        </p>
                        {!item.is_read && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-[#9A8EC2]">
                        #{item.channel_name} · {item.server_name} ·{" "}
                        {formatRelativeTime(item.created_at)}
                      </p>
                      <p className="mt-1 line-clamp-2 text-xs text-[#dbdee1]">
                        {item.content_preview}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )
        ) : unreadChannels.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <CheckCheck className="h-8 w-8 text-[#6f6396]" />
            <p className="text-xs font-medium text-[#9A8EC2]">
              Bạn đã đọc hết tất cả các kênh.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {unreadChannels.map((ch) => (
              <div
                key={ch.channelId}
                className="flex items-center justify-between gap-2 rounded-lg border border-[#b545f0]/20 bg-[#1d1433] px-2.5 py-2"
              >
                <button
                  type="button"
                  onClick={() =>
                    void handleOpenUnreadChannel(ch.serverId, ch.channelId)
                  }
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    {ch.channelKind === "voice" ? (
                      <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#23a55a]" />
                    ) : (
                      <Hash className="h-3.5 w-3.5 shrink-0 text-[#e879f9]" />
                    )}
                    <span className="truncate">{ch.channelName}</span>
                  </div>
                  <p className="truncate pl-5 text-[11px] text-[#9A8EC2]">
                    {ch.serverName}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => void markChannelRead(ch.channelId, token)}
                  className="shrink-0 rounded-md border border-[#b545f0]/30 bg-[#271b42] px-2 py-1 text-[11px] font-medium text-[#ede9fe] transition hover:bg-[#342459] hover:text-white"
                >
                  Đánh dấu đã đọc
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
