import {
  CheckCheck,
  Gamepad2,
  MessageSquarePlus,
  Phone,
  Plus,
  Search,
  UserCircle2,
  Users,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import {
  getDmChannelTitle,
  useSocialStore,
} from "../stores/useSocialStore";
import type { DmChannel } from "../types/api";
import { useResizablePanel } from "../hooks/useResizablePanels";
import { Avatar } from "./Avatar";
import { GamingModePill } from "./GamingModePill";
import { ResizeHandle } from "./ResizeHandle";
import { UserPanel } from "./UserPanel";
import { getEffectiveCustomStatus } from "./UserProfileCard";

const CreateGroupDmModal = lazy(() => import("./CreateGroupDmModal"));

interface HomeSidebarProps {
  onOpenGamingSettings: () => void;
}

interface DmRowContextMenuState {
  channel: DmChannel;
  x: number;
  y: number;
}

export function HomeSidebar({ onOpenGamingSettings }: HomeSidebarProps) {
  const { width, setWidth, resetWidth } = useResizablePanel("leftSidebar");
  const token = useAuthStore((s) => s.token);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);

  const activeHomeMode = useSocialStore((s) => s.activeHomeMode);
  const setActiveHomeMode = useSocialStore((s) => s.setActiveHomeMode);
  const incomingCount = useSocialStore((s) => s.incomingRequests.length);
  const friends = useSocialStore((s) => s.friends);
  const dmChannels = useSocialStore((s) => s.dmChannels);
  const activeDmChannelId = useSocialStore((s) => s.activeDmChannelId);
  const selectDmChannel = useSocialStore((s) => s.selectDmChannel);
  const openDmWithUser = useSocialStore((s) => s.openDmWithUser);
  const markDmRead = useSocialStore((s) => s.markDmRead);
  const startQuickDmCall = useSocialStore((s) => s.startQuickDmCall);

  const [searchQuery, setSearchQuery] = useState("");
  const [showCreateGroupModal, setShowCreateGroupModal] = useState(false);
  const [newDmPopoverRect, setNewDmPopoverRect] = useState<DOMRect | null>(
    null,
  );
  const [newDmFilter, setNewDmFilter] = useState("");
  const [dmContextMenu, setDmContextMenu] =
    useState<DmRowContextMenuState | null>(null);
  const [contextCoords, setContextCoords] = useState<{
    top: number;
    left: number;
  } | null>(null);

  const newDmBtnRef = useRef<HTMLButtonElement | null>(null);
  const newDmPopoverRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredDms = useMemo(() => {
    if (!normalizedSearch) return dmChannels;
    return dmChannels.filter((ch) => {
      if (ch.is_group || !ch.peer) {
        const title = getDmChannelTitle(ch, currentUserId).toLowerCase();
        if (title.includes(normalizedSearch)) return true;
        return (ch.members ?? []).some(
          (m) =>
            (m.display_name || "").toLowerCase().includes(normalizedSearch) ||
            m.username.toLowerCase().includes(normalizedSearch),
        );
      }
      const name = (ch.peer.display_name || "").toLowerCase();
      const uname = ch.peer.username.toLowerCase();
      return name.includes(normalizedSearch) || uname.includes(normalizedSearch);
    });
  }, [dmChannels, normalizedSearch, currentUserId]);

  const matchingNewFriends = useMemo(() => {
    if (!normalizedSearch) return [];
    const dmPeerIds = new Set(
      dmChannels
        .filter((c) => !c.is_group && c.peer)
        .map((c) => c.peer!.id),
    );
    return friends.filter((f) => {
      if (dmPeerIds.has(f.peer.id)) return false;
      const name = (f.peer.display_name || "").toLowerCase();
      const uname = f.peer.username.toLowerCase();
      return name.includes(normalizedSearch) || uname.includes(normalizedSearch);
    });
  }, [dmChannels, friends, normalizedSearch]);

  const filteredPopoverFriends = useMemo(() => {
    const q = newDmFilter.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => {
      const name = (f.peer.display_name || "").toLowerCase();
      const uname = f.peer.username.toLowerCase();
      return name.includes(q) || uname.includes(q);
    });
  }, [friends, newDmFilter]);

  useEffect(() => {
    if (!newDmPopoverRect) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (newDmPopoverRef.current?.contains(target)) return;
      if (newDmBtnRef.current?.contains(target)) return;
      setNewDmPopoverRect(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setNewDmPopoverRect(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [newDmPopoverRect]);

  useLayoutEffect(() => {
    if (!dmContextMenu) {
      setContextCoords(null);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = 196;
    const height = contextMenuRef.current?.offsetHeight || 136;
    const left = Math.max(8, Math.min(dmContextMenu.x, vw - width - 8));
    const top = Math.max(8, Math.min(dmContextMenu.y, vh - height - 8));
    setContextCoords({ top, left });
  }, [dmContextMenu]);

  useEffect(() => {
    if (!dmContextMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && contextMenuRef.current?.contains(target)) return;
      setDmContextMenu(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDmContextMenu(null);
      }
    };
    const close = () => setDmContextMenu(null);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("resize", close);
    };
  }, [dmContextMenu]);

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-r border-purple-500/15 bg-[#1c152b]"
    >
      <ResizeHandle
        edge="right"
        width={width}
        onResize={setWidth}
        onReset={resetWidth}
      />
      {/* Quick Search Top Bar */}
      <div className="flex h-12 shrink-0 items-center border-b border-purple-500/15 px-3">
        <div className="flex w-full items-center gap-2 rounded-lg border border-purple-500/20 bg-[#120d1d] px-2.5 py-1.5 focus-within:border-[#d946ef]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#9a8ec2]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm cuộc trò chuyện..."
            className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#7c6ea8] outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title="Xóa tìm kiếm"
              className="text-[#9a8ec2] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Navigation & DM List */}
      <div className="flex-1 overflow-y-auto px-2 py-3">
        <button
          type="button"
          onClick={() => setActiveHomeMode("friends")}
          className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition ${
            activeHomeMode === "friends"
              ? "btn-accent-gradient text-white"
              : "text-[#c4b5fd] hover:bg-[#251c38] hover:text-white"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Users className="h-4 w-4 shrink-0" />
            <span>Bạn bè</span>
          </span>
          {incomingCount > 0 && (
            <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-rose-500 px-1.5 text-[10px] font-bold leading-none text-white">
              {incomingCount > 99 ? "99+" : incomingCount}
            </span>
          )}
        </button>

        {/* Direct Messages Section */}
        <div className="mt-5">
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#9a8ec2]">
              TIN NHẮN RIÊNG
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                title="Tạo nhóm chat mới"
                onClick={() => {
                  setNewDmPopoverRect(null);
                  setShowCreateGroupModal(true);
                }}
                className="rounded p-0.5 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white"
              >
                <Users className="h-3.5 w-3.5" />
              </button>
              <button
                ref={newDmBtnRef}
                type="button"
                title="Tạo tin nhắn riêng mới"
                onClick={() => {
                  setNewDmFilter("");
                  const rect =
                    newDmBtnRef.current?.getBoundingClientRect() ?? null;
                  setNewDmPopoverRect((prev) => (prev ? null : rect));
                }}
                className="rounded p-0.5 text-[#9a8ec2] transition hover:bg-[#251c38] hover:text-white"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          {filteredDms.length === 0 && matchingNewFriends.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-[#9a8ec2]">
              {normalizedSearch
                ? "Không tìm thấy kết quả phù hợp."
                : "Chưa có cuộc trò chuyện riêng tư nào."}
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredDms.map((ch) => {
                const isSelected =
                  activeHomeMode === "dm" && activeDmChannelId === ch.id;
                const isGroup = ch.is_group || !ch.peer;
                const peer = ch.peer;
                const rowTitle = isGroup
                  ? getDmChannelTitle(ch, currentUserId)
                  : (peer!.display_name || "").trim() || peer!.username;
                const activeGameName =
                  !isGroup &&
                  peer &&
                  peer.status !== "offline" &&
                  peer.activity?.name
                    ? peer.activity.name
                    : null;
                const customStatus =
                  !isGroup && peer
                    ? getEffectiveCustomStatus(
                        peer.custom_status_text,
                        peer.custom_status_emoji,
                        peer.custom_status_expires_at,
                      )
                    : null;
                const subText = isGroup
                  ? ch.last_message_preview ||
                    `${ch.members?.length ?? 0} thành viên`
                  : ch.last_message_preview
                    ? ch.last_message_preview
                    : customStatus
                      ? [customStatus.emoji, customStatus.text]
                          .filter(Boolean)
                          .join(" ")
                      : `@${peer!.username}`;

                return (
                  <button
                    key={ch.id}
                    type="button"
                    data-zephord-context="dm-row"
                    onClick={() => {
                      if (token) void selectDmChannel(token, ch.id);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDmContextMenu({
                        channel: ch,
                        x: e.clientX,
                        y: e.clientY,
                      });
                    }}
                    className={`group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition ${
                      isSelected
                        ? "bg-[#2e2246] text-white ring-1 ring-[#b545f0]/30"
                        : "text-[#c4b5fd] hover:bg-[#251c38] hover:text-white"
                    }`}
                  >
                    {isGroup ? (
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#8b3dff] to-[#d946ef] text-white ring-2 ring-[#161122]">
                        <Users className="h-4 w-4" />
                      </div>
                    ) : (
                      <Avatar
                        name={rowTitle}
                        avatarUrl={peer!.avatar_url}
                        size="sm"
                        status={peer!.status}
                        ringOffsetClass="ring-offset-[#161122]"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`truncate text-xs ${
                            ch.unread_count > 0 || isSelected
                              ? "font-bold text-white"
                              : "font-semibold"
                          }`}
                        >
                          {rowTitle}
                        </span>
                        {ch.active_call && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#23a55a]" />
                        )}
                      </div>
                      {activeGameName ? (
                        <div
                          title={`Đang chơi ${activeGameName}`}
                          className="flex items-center gap-1 truncate text-[11px] font-medium text-[#e879f9]"
                        >
                          <Gamepad2 className="h-3 w-3 shrink-0 text-[#2dd4bf]" />
                          <span className="truncate">
                            Đang chơi {activeGameName}
                          </span>
                        </div>
                      ) : (
                        <div className="truncate text-[11px] text-[#9a8ec2]">
                          {subText}
                        </div>
                      )}
                    </div>
                    {ch.unread_count > 0 && (
                      <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-[#8b3dff] to-[#d946ef] px-1.5 text-[10px] font-bold leading-none text-white">
                        {ch.unread_count > 99 ? "99+" : ch.unread_count}
                      </span>
                    )}
                  </button>
                );
              })}

              {matchingNewFriends.length > 0 && (
                <div className="pt-2">
                  <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#9a8ec2]">
                    Bạn bè phù hợp
                  </div>
                  {matchingNewFriends.map((f) => {
                    const name =
                      (f.peer.display_name || "").trim() || f.peer.username;
                    const activeGameName =
                      f.peer.status !== "offline" && f.peer.activity?.name
                        ? f.peer.activity.name
                        : null;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          if (token) void openDmWithUser(token, f.peer.id);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[#c4b5fd] transition hover:bg-[#251c38] hover:text-white"
                      >
                        <Avatar
                          name={name}
                          avatarUrl={f.peer.avatar_url}
                          size="sm"
                          status={f.peer.status}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-white">
                            {name}
                          </div>
                          {activeGameName ? (
                            <div
                              title={`Đang chơi ${activeGameName}`}
                              className="flex items-center gap-1 truncate text-[10px] font-medium text-[#e879f9]"
                            >
                              <Gamepad2 className="h-3 w-3 shrink-0 text-[#2dd4bf]" />
                              <span className="truncate">
                                Đang chơi {activeGameName}
                              </span>
                            </div>
                          ) : (
                            <div className="truncate text-[10px] text-[#9a8ec2]">
                              @{f.peer.username}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <GamingModePill onOpenGamingSettings={onOpenGamingSettings} />
      <UserPanel />

      {/* New DM Friend Picker Portal */}
      {newDmPopoverRect &&
        createPortal(
          <div
            ref={newDmPopoverRef}
            style={{
              position: "fixed",
              top: Math.max(
                8,
                Math.min(
                  newDmPopoverRect.bottom + 6,
                  window.innerHeight - 320,
                ),
              ),
              left: Math.max(
                8,
                Math.min(newDmPopoverRect.left, window.innerWidth - 268),
              ),
              width: 260,
            }}
            className="z-[9999] overflow-hidden rounded-2xl border border-purple-500/30 bg-[#160f26] p-3 shadow-[0_18px_48px_rgba(0,0,0,0.78)]"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-bold text-white">
                <MessageSquarePlus className="h-3.5 w-3.5 text-[#e879f9]" />
                Chọn bạn để nhắn tin
              </span>
              <button
                type="button"
                onClick={() => setNewDmPopoverRect(null)}
                className="rounded p-0.5 text-[#9a8ec2] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={newDmFilter}
              onChange={(e) => setNewDmFilter(e.target.value)}
              placeholder="Nhập tên hoặc @username..."
              className="mb-2 w-full rounded-lg border border-purple-500/25 bg-[#120d1d] px-2.5 py-1.5 text-xs text-white placeholder-[#7c6ea8] outline-none focus:border-[#d946ef]"
            />
            <div className="max-h-52 space-y-1 overflow-y-auto">
              {filteredPopoverFriends.length === 0 ? (
                <div className="py-4 text-center text-[11px] text-[#9a8ec2]">
                  {friends.length === 0
                    ? "Bạn chưa kết bạn với ai."
                    : "Không tìm thấy bạn bè phù hợp."}
                </div>
              ) : (
                filteredPopoverFriends.map((f) => {
                  const fname =
                    (f.peer.display_name || "").trim() || f.peer.username;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setNewDmPopoverRect(null);
                        if (token) void openDmWithUser(token, f.peer.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-[#251c38]"
                    >
                      <Avatar
                        name={fname}
                        avatarUrl={f.peer.avatar_url}
                        size="xs"
                        status={f.peer.status}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-white">
                          {fname}
                        </div>
                        <div className="truncate text-[10px] text-[#9a8ec2]">
                          @{f.peer.username}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )}

      {/* DM Row Context Menu Portal */}
      {dmContextMenu &&
        createPortal(
          <div
            ref={contextMenuRef}
            data-zephord-context="dm-row-menu"
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            style={{
              position: "fixed",
              top: contextCoords ? contextCoords.top : -9999,
              left: contextCoords ? contextCoords.left : -9999,
              width: 196,
              visibility: contextCoords ? "visible" : "hidden",
            }}
            className="z-[9999] space-y-0.5 rounded-xl border border-purple-500/30 bg-[#160f26] p-1.5 text-xs shadow-[0_18px_48px_rgba(0,0,0,0.78)]"
          >
            {!dmContextMenu.channel.is_group && dmContextMenu.channel.peer && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const peerId = dmContextMenu.channel.peer!.id;
                    const anchor = {
                      top: dmContextMenu.y,
                      left: dmContextMenu.x,
                      right: dmContextMenu.x + 1,
                      bottom: dmContextMenu.y + 1,
                      width: 1,
                      height: 1,
                    };
                    setDmContextMenu(null);
                    openProfilePopout(peerId, anchor);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
                >
                  <UserCircle2 className="h-3.5 w-3.5 text-[#c4b5fd]" />
                  <span>Xem hồ sơ</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const peerId = dmContextMenu.channel.peer!.id;
                    setDmContextMenu(null);
                    if (token) void startQuickDmCall(token, peerId);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
                >
                  <Phone className="h-3.5 w-3.5 text-[#23a55a]" />
                  <span>Gọi thoại nhanh</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                const chId = dmContextMenu.channel.id;
                setDmContextMenu(null);
                if (token) void markDmRead(token, chId);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-[#ede9fe] transition hover:bg-[#251c38] hover:text-white"
            >
              <CheckCheck className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Đánh dấu đã đọc</span>
            </button>
          </div>,
          document.body,
        )}

      {showCreateGroupModal && (
        <Suspense fallback={null}>
          <CreateGroupDmModal onClose={() => setShowCreateGroupModal(false)} />
        </Suspense>
      )}
    </aside>
  );
}
