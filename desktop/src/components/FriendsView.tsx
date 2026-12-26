import {
  Ban,
  Check,
  Gamepad2,
  Loader2,
  MessageCircle,
  MoreVertical,
  Phone,
  Search,
  ShieldOff,
  UserCircle2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSocialStore, type FriendsTab } from "../stores/useSocialStore";
import type { FriendshipItem } from "../types/api";
import { Avatar } from "./Avatar";
import { getEffectiveCustomStatus } from "./UserProfileCard";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const STATUS_LABEL: Record<string, string> = {
  online: "Trực tuyến",
  idle: "Tạm vắng",
  dnd: "Không làm phiền",
  offline: "Ngoại tuyến",
};

interface FriendMoreMenuState {
  friend: FriendshipItem;
  x: number;
  y: number;
}

interface PendingConfirmState {
  kind: "unfriend" | "block";
  userId: string;
  displayName: string;
}

export function FriendsView() {
  const token = useAuthStore((s) => s.token);
  const openProfilePopout = useChatStore((s) => s.openProfilePopout);

  const activeFriendsTab = useSocialStore((s) => s.activeFriendsTab);
  const setActiveFriendsTab = useSocialStore((s) => s.setActiveFriendsTab);
  const friends = useSocialStore((s) => s.friends);
  const incomingRequests = useSocialStore((s) => s.incomingRequests);
  const outgoingRequests = useSocialStore((s) => s.outgoingRequests);
  const blockedUsers = useSocialStore((s) => s.blockedUsers);
  const loadingFriends = useSocialStore((s) => s.loadingFriends);

  const sendFriendRequest = useSocialStore((s) => s.sendFriendRequest);
  const acceptFriendRequest = useSocialStore((s) => s.acceptFriendRequest);
  const removeFriend = useSocialStore((s) => s.removeFriend);
  const blockUser = useSocialStore((s) => s.blockUser);
  const unblockUser = useSocialStore((s) => s.unblockUser);
  const openDmWithUser = useSocialStore((s) => s.openDmWithUser);
  const startQuickDmCall = useSocialStore((s) => s.startQuickDmCall);

  const [filterText, setFilterText] = useState("");
  const [addUsername, setAddUsername] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addSuccess, setAddSuccess] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [moreMenu, setMoreMenu] = useState<FriendMoreMenuState | null>(null);
  const [moreCoords, setMoreCoords] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [confirmAction, setConfirmAction] =
    useState<PendingConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const onlineFriends = useMemo(
    () => friends.filter((f) => f.peer.status !== "offline"),
    [friends],
  );

  const displayedFriends = useMemo(() => {
    const base = activeFriendsTab === "online" ? onlineFriends : friends;
    const q = filterText.trim().toLowerCase();
    if (!q) return base;
    return base.filter((f) => {
      const name = (f.peer.display_name || "").toLowerCase();
      const uname = f.peer.username.toLowerCase();
      return name.includes(q) || uname.includes(q);
    });
  }, [activeFriendsTab, filterText, friends, onlineFriends]);

  const pendingTotal = incomingRequests.length + outgoingRequests.length;

  useLayoutEffect(() => {
    if (!moreMenu) {
      setMoreCoords(null);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = 188;
    const height = moreMenuRef.current?.offsetHeight || 128;
    const left = Math.max(8, Math.min(moreMenu.x - width, vw - width - 8));
    const top = Math.max(8, Math.min(moreMenu.y, vh - height - 8));
    setMoreCoords({ top, left });
  }, [moreMenu]);

  useEffect(() => {
    if (!moreMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && moreMenuRef.current?.contains(target)) return;
      setMoreMenu(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMoreMenu(null);
      }
    };
    const close = () => setMoreMenu(null);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("resize", close);
    };
  }, [moreMenu]);

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAddError(null);
    setAddSuccess(null);

    const clean = addUsername.trim().replace(/^@+/, "");
    if (!clean) {
      setAddError("Vui lòng nhập tên đăng nhập (@username) cần kết bạn.");
      return;
    }
    if (!token || addBusy) return;

    setAddBusy(true);
    try {
      const item = await sendFriendRequest(token, { username: clean });
      const targetName =
        (item.peer.display_name || "").trim() || `@${item.peer.username}`;
      if (item.status === "accepted") {
        setAddSuccess(
          `Tuyệt vời! Bạn và ${targetName} đã trở thành bạn bè.`,
        );
      } else {
        setAddSuccess(
          `Đã gửi lời mời kết bạn tới @${item.peer.username} thành công!`,
        );
      }
      setAddUsername("");
    } catch (err) {
      setAddError(
        formatVietnameseError(err, "Không thể gửi lời mời kết bạn."),
      );
    } finally {
      setAddBusy(false);
    }
  };

  const handleConfirmSubmit = async () => {
    if (!token || !confirmAction || confirmBusy) return;
    setConfirmBusy(true);
    setActionError(null);
    try {
      if (confirmAction.kind === "unfriend") {
        await removeFriend(token, confirmAction.userId);
      } else {
        await blockUser(token, confirmAction.userId);
      }
      setConfirmAction(null);
    } catch (err) {
      setActionError(
        formatVietnameseError(
          err,
          confirmAction.kind === "block"
            ? "Không thể chặn người dùng."
            : "Không thể hủy kết bạn.",
        ),
      );
      setConfirmAction(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const tabs: { id: FriendsTab; label: string; count?: number }[] = [
    { id: "online", label: "Trực tuyến" },
    { id: "all", label: "Tất cả" },
    { id: "pending", label: "Đang chờ", count: pendingTotal },
    { id: "blocked", label: "Đã chặn" },
  ];

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-[#313338]">
      {/* Top Header Bar with 5 Tabs */}
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[#1e1f22] px-4 py-1.5">
        <div className="flex items-center gap-2 pr-2 font-bold text-white">
          <Users className="h-4 w-4 text-[#e879f9]" />
          <span className="text-sm">Bạn bè</span>
        </div>

        <div className="h-5 w-[1px] bg-purple-500/25" />

        <nav className="flex flex-1 flex-wrap items-center gap-1.5">
          {tabs.map((tab) => {
            const active = activeFriendsTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFriendsTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  active
                    ? "bg-[#2e2246] text-white"
                    : "text-[#c4b5fd] hover:bg-[#251c38] hover:text-white"
                }`}
              >
                <span>{tab.label}</span>
                {typeof tab.count === "number" && tab.count > 0 && (
                  <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white">
                    {tab.count > 99 ? "99+" : tab.count}
                  </span>
                )}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setAddError(null);
              setAddSuccess(null);
              setActiveFriendsTab("add");
            }}
            className={`ml-1 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-bold transition ${
              activeFriendsTab === "add"
                ? "bg-[#23a55a] text-white"
                : "btn-accent-gradient text-white hover:brightness-110"
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>Thêm bạn</span>
          </button>
        </nav>
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-5">
        {actionError && (
          <div className="mx-auto mb-4 flex max-w-3xl items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/15 px-3.5 py-2 text-xs text-rose-200">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="shrink-0 font-semibold text-rose-200 hover:text-white"
            >
              Đóng
            </button>
          </div>
        )}
        {activeFriendsTab === "add" ? (
          <div className="mx-auto max-w-2xl space-y-5">
            <div className="rounded-2xl border border-purple-500/20 bg-[#1c152b] p-6">
              <h2 className="text-base font-extrabold text-white">
                Thêm bạn bè trên Zephord
              </h2>
              <p className="mt-1 text-xs text-[#b4a7d6]">
                Bạn có thể gửi lời mời kết bạn bằng tên đăng nhập (@username) của họ.
              </p>

              <form
                noValidate
                onSubmit={(e) => void handleAddSubmit(e)}
                className="mt-4 flex items-center gap-2 rounded-xl border border-purple-500/30 bg-[#120d1d] p-1.5 pl-3.5 transition focus-within:border-[#d946ef] focus-within:ring-2 focus-within:ring-[#d946ef]/25"
              >
                <span className="text-sm font-bold text-[#9a8ec2]">@</span>
                <input
                  type="text"
                  autoFocus
                  value={addUsername}
                  onChange={(e) => {
                    setAddUsername(e.target.value);
                    if (addError) setAddError(null);
                    if (addSuccess) setAddSuccess(null);
                  }}
                  placeholder="Nhập tên đăng nhập (ví dụ: ten_cua_ban)..."
                  className="min-w-0 flex-1 bg-transparent text-sm text-white placeholder-[#7c6ea8] outline-none"
                />
                <button
                  type="submit"
                  disabled={addBusy}
                  className="btn-accent-gradient inline-flex shrink-0 items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold text-white transition disabled:opacity-60"
                >
                  {addBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Gửi lời mời kết bạn</span>
                </button>
              </form>

              {addSuccess && (
                <p className="mt-2.5 text-xs font-medium text-emerald-300">
                  {addSuccess}
                </p>
              )}
              {addError && (
                <p className="mt-2.5 text-xs font-medium text-rose-300">
                  {addError}
                </p>
              )}
            </div>
          </div>
        ) : activeFriendsTab === "pending" ? (
          <div className="mx-auto max-w-3xl space-y-6">
            {pendingTotal === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                <img
                  src="/cursors/zp-mascot-default-preview.png"
                  alt="Zephord"
                  className="h-20 w-20 object-contain opacity-90"
                />
                <div className="text-sm font-bold text-white">
                  Không có lời mời kết bạn nào đang chờ
                </div>
                <p className="text-xs text-[#9a8ec2]">
                  Lời mời đến và đã gửi sẽ hiển thị tại đây theo thời gian thực.
                </p>
              </div>
            ) : (
              <>
                {incomingRequests.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="px-2 text-[11px] font-bold uppercase tracking-wider text-[#c4b5fd]">
                      Lời mời đến — {incomingRequests.length}
                    </h3>
                    <div className="space-y-1">
                      {incomingRequests.map((req) => {
                        const name =
                          (req.peer.display_name || "").trim() ||
                          req.peer.username;
                        const busy = actionBusyId === req.id;
                        return (
                          <div
                            key={req.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-purple-500/15 bg-[#1c152b] px-3.5 py-2.5 transition hover:border-purple-500/35 hover:bg-[#251c38]"
                          >
                            <button
                              type="button"
                              onClick={(e) =>
                                openProfilePopout(
                                  req.peer.id,
                                  e.currentTarget.getBoundingClientRect(),
                                )
                              }
                              className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <Avatar
                                name={name}
                                avatarUrl={req.peer.avatar_url}
                                size="md"
                                status={req.peer.status}
                              />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-bold text-white">
                                  {name}
                                </div>
                                <div className="truncate text-xs text-[#9a8ec2]">
                                  @{req.peer.username} · Muốn kết bạn với bạn
                                </div>
                              </div>
                            </button>

                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                title="Chấp nhận lời mời"
                                onClick={async () => {
                                  if (!token) return;
                                  setActionBusyId(req.id);
                                  setActionError(null);
                                  try {
                                    await acceptFriendRequest(token, req.id);
                                  } catch (err) {
                                    setActionError(
                                      formatVietnameseError(
                                        err,
                                        "Không thể chấp nhận lời mời kết bạn.",
                                      ),
                                    );
                                  } finally {
                                    setActionBusyId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#23a55a] px-3 py-1.5 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-50"
                              >
                                {busy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                                <span>Chấp nhận</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                title="Từ chối lời mời"
                                onClick={async () => {
                                  if (!token) return;
                                  setActionBusyId(req.id);
                                  setActionError(null);
                                  try {
                                    await removeFriend(token, req.peer.id);
                                  } catch (err) {
                                    setActionError(
                                      formatVietnameseError(
                                        err,
                                        "Không thể từ chối lời mời kết bạn.",
                                      ),
                                    );
                                  } finally {
                                    setActionBusyId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-purple-500/20 bg-[#161122] px-3 py-1.5 text-xs font-semibold text-[#c4b5fd] transition hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-50"
                              >
                                {busy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <X className="h-3.5 w-3.5" />
                                )}
                                <span>Từ chối</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {outgoingRequests.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="px-2 text-[11px] font-bold uppercase tracking-wider text-[#9a8ec2]">
                      Lời mời đã gửi — {outgoingRequests.length}
                    </h3>
                    <div className="space-y-1">
                      {outgoingRequests.map((req) => {
                        const name =
                          (req.peer.display_name || "").trim() ||
                          req.peer.username;
                        const busy = actionBusyId === req.id;
                        return (
                          <div
                            key={req.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-purple-500/15 bg-[#1c152b] px-3.5 py-2.5 transition hover:border-purple-500/35 hover:bg-[#251c38]"
                          >
                            <button
                              type="button"
                              onClick={(e) =>
                                openProfilePopout(
                                  req.peer.id,
                                  e.currentTarget.getBoundingClientRect(),
                                )
                              }
                              className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <Avatar
                                name={name}
                                avatarUrl={req.peer.avatar_url}
                                size="md"
                                status={req.peer.status}
                              />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-bold text-white">
                                  {name}
                                </div>
                                <div className="truncate text-xs text-[#9a8ec2]">
                                  @{req.peer.username} · Đang chờ phản hồi
                                </div>
                              </div>
                            </button>

                            <button
                              type="button"
                              disabled={busy}
                              title="Thu hồi lời mời đã gửi"
                              onClick={async () => {
                                if (!token) return;
                                setActionBusyId(req.id);
                                setActionError(null);
                                try {
                                  await removeFriend(token, req.peer.id);
                                } catch (err) {
                                  setActionError(
                                    formatVietnameseError(
                                      err,
                                      "Không thể thu hồi lời mời kết bạn.",
                                    ),
                                  );
                                } finally {
                                  setActionBusyId(null);
                                }
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-purple-500/20 bg-[#161122] px-3 py-1.5 text-xs font-semibold text-[#c4b5fd] transition hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <X className="h-3.5 w-3.5" />
                              )}
                              <span>Thu hồi</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        ) : activeFriendsTab === "blocked" ? (
          <div className="mx-auto max-w-3xl space-y-3">
            <h3 className="px-2 text-[11px] font-bold uppercase tracking-wider text-[#9a8ec2]">
              Danh sách đã chặn — {blockedUsers.length}
            </h3>
            {blockedUsers.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                <Ban className="h-10 w-10 text-[#6f5f99]" />
                <div className="text-sm font-bold text-white">
                  Bạn chưa chặn người dùng nào
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                {blockedUsers.map((item) => {
                  const name =
                    (item.user.display_name || "").trim() || item.user.username;
                  const busy = actionBusyId === item.user.id;
                  return (
                    <div
                      key={item.user.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-purple-500/15 bg-[#1c152b] px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar
                          name={name}
                          avatarUrl={item.user.avatar_url}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-white">
                            {name}
                          </div>
                          <div className="truncate text-xs text-[#9a8ec2]">
                            @{item.user.username}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (!token) return;
                          setActionBusyId(item.user.id);
                          setActionError(null);
                          try {
                            await unblockUser(token, item.user.id);
                          } catch (err) {
                            setActionError(
                              formatVietnameseError(
                                err,
                                "Không thể gỡ chặn người dùng.",
                              ),
                            );
                          } finally {
                            setActionBusyId(null);
                          }
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-purple-500/25 bg-[#251c38] px-3 py-1.5 text-xs font-semibold text-[#ede9fe] transition hover:border-[#d946ef] hover:text-white disabled:opacity-50"
                      >
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e879f9]" />
                        ) : (
                          <ShieldOff className="h-3.5 w-3.5 text-[#e879f9]" />
                        )}
                        <span>Gỡ chặn</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {/* Search Box */}
            <div className="flex items-center gap-2 rounded-xl border border-purple-500/20 bg-[#120d1d] px-3 py-2 focus-within:border-[#d946ef]">
              <Search className="h-4 w-4 shrink-0 text-[#9a8ec2]" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Tìm bạn bè theo tên hoặc @username..."
                className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#7c6ea8] outline-none"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText("")}
                  title="Xóa tìm kiếm"
                  aria-label="Xóa tìm kiếm"
                  className="text-[#9a8ec2] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="px-2 text-[11px] font-bold uppercase tracking-wider text-[#9a8ec2]">
              {activeFriendsTab === "online"
                ? `Trực tuyến — ${displayedFriends.length}`
                : `Tất cả bạn bè — ${displayedFriends.length}`}
            </div>

            {loadingFriends && friends.length === 0 ? (
              <div className="flex justify-center py-14 text-[#9a8ec2]">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
            ) : displayedFriends.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
                <img
                  src="/cursors/zp-mascot-default-preview.png"
                  alt="Zephord"
                  className="h-20 w-20 object-contain opacity-95"
                />
                <div className="text-sm font-bold text-white">
                  {friends.length === 0
                    ? "Bạn chưa có bạn bè nào trên Zephord"
                    : activeFriendsTab === "online"
                      ? "Hiện chưa có ai trực tuyến"
                      : "Không tìm thấy bạn bè khớp từ khóa"}
                </div>
                <p className="max-w-sm text-xs text-[#9a8ec2]">
                  {friends.length === 0
                    ? "Kết bạn bằng @username để nhắn tin riêng, gọi thoại 1-1 và chia sẻ màn hình siêu mượt."
                    : "Thử chuyển sang tab Tất cả hoặc thêm bạn bè mới."}
                </p>
                {friends.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveFriendsTab("add")}
                    className="btn-accent-gradient mt-1 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>Thêm bạn ngay</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                {displayedFriends.map((f) => {
                  const name =
                    (f.peer.display_name || "").trim() || f.peer.username;
                  const activeGameName =
                    f.peer.status !== "offline" && f.peer.activity?.name
                      ? f.peer.activity.name
                      : null;
                  const customStatus = getEffectiveCustomStatus(
                    f.peer.custom_status_text,
                    f.peer.custom_status_emoji,
                    f.peer.custom_status_expires_at,
                  );
                  const statusDesc = customStatus
                    ? [customStatus.emoji, customStatus.text]
                        .filter(Boolean)
                        .join(" ")
                    : (STATUS_LABEL[f.peer.status] ?? "Ngoại tuyến");

                  return (
                    <div
                      key={f.id}
                      className="group flex items-center justify-between gap-3 rounded-xl border border-transparent px-3 py-2.5 transition hover:border-purple-500/20 hover:bg-[#251c38]"
                    >
                      <button
                        type="button"
                        onClick={(e) =>
                          openProfilePopout(
                            f.peer.id,
                            e.currentTarget.getBoundingClientRect(),
                          )
                        }
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <Avatar
                          name={name}
                          avatarUrl={f.peer.avatar_url}
                          size="md"
                          status={f.peer.status}
                          ringOffsetClass="ring-offset-[#1c152b]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-bold text-white">
                              {name}
                            </span>
                            <span className="truncate text-xs text-[#9a8ec2]">
                              @{f.peer.username}
                            </span>
                          </div>
                          {activeGameName ? (
                            <div
                              title={`Đang chơi ${activeGameName}`}
                              className="flex items-center gap-1.5 truncate text-xs font-medium text-[#e879f9]"
                            >
                              <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-[#2dd4bf]" />
                              <span className="truncate">
                                Đang chơi {activeGameName}
                              </span>
                            </div>
                          ) : (
                            <div className="truncate text-xs text-[#b4a7d6]">
                              {statusDesc}
                            </div>
                          )}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          title="Nhắn tin riêng"
                          onClick={() => {
                            if (token) void openDmWithUser(token, f.peer.id);
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#161122] text-[#c4b5fd] transition hover:bg-[#b545f0] hover:text-white"
                        >
                          <MessageCircle className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          title="Gọi thoại 1-1"
                          onClick={() => {
                            if (token) void startQuickDmCall(token, f.peer.id);
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#161122] text-[#c4b5fd] transition hover:bg-[#23a55a] hover:text-white"
                        >
                          <Phone className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          title="Thêm tùy chọn"
                          onClick={(e) => {
                            const rect =
                              e.currentTarget.getBoundingClientRect();
                            setMoreMenu({
                              friend: f,
                              x: rect.right,
                              y: rect.bottom + 6,
                            });
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#161122] text-[#c4b5fd] transition hover:bg-[#2e2246] hover:text-white"
                        >
                          <MoreVertical className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* More Actions Portal */}
      {moreMenu &&
        createPortal(
          <div
            ref={moreMenuRef}
            style={{
              position: "fixed",
              top: moreCoords ? moreCoords.top : -9999,
              left: moreCoords ? moreCoords.left : -9999,
              width: 188,
              visibility: moreCoords ? "visible" : "hidden",
            }}
            className="z-[9999] space-y-0.5 rounded-xl border border-purple-500/30 bg-[#160f26] p-1.5 text-xs shadow-[0_18px_48px_rgba(0,0,0,0.78)]"
          >
            <button
              type="button"
              onClick={() => {
                const peerId = moreMenu.friend.peer.id;
                const anchor = {
                  top: moreMenu.y,
                  left: moreMenu.x - 188,
                  right: moreMenu.x,
                  bottom: moreMenu.y + 1,
                  width: 1,
                  height: 1,
                };
                setMoreMenu(null);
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
                const friend = moreMenu.friend;
                setMoreMenu(null);
                setConfirmAction({
                  kind: "unfriend",
                  userId: friend.peer.id,
                  displayName:
                    (friend.peer.display_name || "").trim() ||
                    friend.peer.username,
                });
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-rose-300 transition hover:bg-rose-500/15 hover:text-rose-200"
            >
              <UserMinus className="h-3.5 w-3.5" />
              <span>Hủy kết bạn</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const friend = moreMenu.friend;
                setMoreMenu(null);
                setConfirmAction({
                  kind: "block",
                  userId: friend.peer.id,
                  displayName:
                    (friend.peer.display_name || "").trim() ||
                    friend.peer.username,
                });
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-rose-400 transition hover:bg-rose-500/20 hover:text-rose-200"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>Chặn người dùng</span>
            </button>
          </div>,
          document.body,
        )}

      <ZephordConfirmModal
        open={confirmAction !== null}
        variant="danger"
        loading={confirmBusy}
        title={
          confirmAction?.kind === "block"
            ? `Chặn ${confirmAction.displayName}?`
            : `Hủy kết bạn với ${confirmAction?.displayName ?? ""}?`
        }
        description={
          confirmAction?.kind === "block"
            ? "Người này sẽ bị xóa khỏi danh sách bạn bè và không thể nhắn tin hoặc gọi thoại cho bạn nữa."
            : "Hai bạn sẽ không còn nằm trong danh sách bạn bè của nhau nữa."
        }
        confirmLabel={
          confirmAction?.kind === "block" ? "Chặn ngay" : "Hủy kết bạn"
        }
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => void handleConfirmSubmit()}
      />
    </main>
  );
}
