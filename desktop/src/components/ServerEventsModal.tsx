import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Ban,
  Bell,
  BellRing,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Hash,
  Loader2,
  MapPin,
  Pencil,
  Play,
  Plus,
  Trash2,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  PERM,
  hasPermission,
  isTimedOut,
  resolveEffectiveChannelPermissions,
  resolveEffectiveServerPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useEventStore, type EventFetchStatus } from "../stores/eventStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { ServerEventResponse, ServerEventStatus } from "../types/api";
import { Avatar } from "./Avatar";
import { ZephordConfirmModal } from "./ui/ZephordConfirmModal";

const CreateEventModal = lazy(() => import("./CreateEventModal"));

interface ServerEventsModalProps {
  open: boolean;
  serverId: string;
  serverName: string;
  onClose: () => void;
  onSelectVoiceChannel?: (channelId: string) => void;
}

const EMPTY_EVENTS: ServerEventResponse[] = [];
const MAX_OPEN_EVENTS = 50;

type ConfirmActionState =
  | { kind: "cancel"; event: ServerEventResponse }
  | { kind: "delete"; event: ServerEventResponse }
  | null;

const STATUS_BADGE: Record<
  ServerEventStatus,
  { label: string; className: string }
> = {
  active: {
    label: "Đang diễn ra",
    className:
      "border-emerald-400/40 bg-emerald-500/15 text-emerald-300",
  },
  scheduled: {
    label: "Đã lên lịch",
    className:
      "border-purple-400/35 bg-purple-500/15 text-[#e879f9]",
  },
  completed: {
    label: "Đã kết thúc",
    className: "border-white/15 bg-white/5 text-[#b5bac1]",
  },
  cancelled: {
    label: "Đã hủy",
    className: "border-rose-500/35 bg-rose-500/15 text-rose-300",
  },
};

function formatEventDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Không rõ thời gian";
  return date.toLocaleString("vi-VN", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatEventTimeRange(
  startsAt: string,
  endsAt: string | null,
): string {
  const startText = formatEventDateTime(startsAt);
  if (!endsAt) return startText;
  const startDate = new Date(startsAt);
  const endDate = new Date(endsAt);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return startText;
  }
  const sameDay =
    startDate.getFullYear() === endDate.getFullYear() &&
    startDate.getMonth() === endDate.getMonth() &&
    startDate.getDate() === endDate.getDate();
  const endText = sameDay
    ? endDate.toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : formatEventDateTime(endsAt);
  return `${startText} – ${endText}`;
}

export default function ServerEventsModal({
  open,
  serverId,
  serverName,
  onClose,
  onSelectVoiceChannel,
}: ServerEventsModalProps) {
  const token = useAuthStore((s) => s.token);
  const selectChannel = useChatStore((s) => s.selectChannel);
  const servers = useChatStore((s) => s.servers);
  const currentUser = useChatStore((s) => s.currentUser);
  const rolesByServer = useChatStore((s) => s.rolesByServer);
  const overwritesByServer = useChatStore((s) => s.overwritesByServer);
  const membersByServer = useChatStore((s) => s.membersByServer);
  const rolePreview = useChatStore((s) => s.rolePreview);
  const events = useEventStore(
    (s) => s.eventsByServer[serverId] ?? EMPTY_EVENTS,
  );
  const rsvpsByEvent = useEventStore((s) => s.rsvpsByEvent);

  const [activeTab, setActiveTab] = useState<"upcoming" | "past">("upcoming");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingRsvpIds, setPendingRsvpIds] = useState<Record<string, boolean>>(
    {},
  );
  const [pendingActionIds, setPendingActionIds] = useState<
    Record<string, boolean>
  >({});
  const [expandedRsvpEventId, setExpandedRsvpEventId] = useState<string | null>(
    null,
  );
  const [loadingRsvpsFor, setLoadingRsvpsFor] = useState<string | null>(null);
  const [rsvpListError, setRsvpListError] = useState<string | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<ServerEventResponse | null>(
    null,
  );
  const [confirmState, setConfirmState] = useState<ConfirmActionState>(null);
  const [, setTimeoutTick] = useState(0);

  const rsvpLockRef = useRef<Set<string>>(new Set());
  const actionLockRef = useRef<Set<string>>(new Set());

  const server = useMemo(
    () => servers.find((s) => s.id === serverId) ?? null,
    [servers, serverId],
  );
  const selfMember = useMemo(() => {
    if (!currentUser?.id) return undefined;
    return (membersByServer[serverId] ?? []).find(
      (m) => m.user_id === currentUser.id,
    );
  }, [membersByServer, serverId, currentUser?.id]);

  useEffect(() => {
    const until = selfMember?.timeout_until;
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
  }, [selfMember?.timeout_until]);

  const selfTimedOut = isTimedOut(selfMember?.timeout_until);
  const canManageEvents = useMemo(() => {
    const roles = rolesByServer[serverId] ?? [];
    const { isEffectiveOwner, basePerms } = resolveEffectiveServerPermissions(
      server,
      currentUser?.id,
      roles,
      rolePreview,
    );
    if (isEffectiveOwner) return true;
    if (selfTimedOut) return false;
    return (
      hasPermission(basePerms, PERM.ADMINISTRATOR) ||
      hasPermission(basePerms, PERM.MANAGE_SERVER) ||
      hasPermission(basePerms, PERM.MANAGE_CHANNELS)
    );
  }, [server, serverId, currentUser?.id, rolesByServer, rolePreview, selfTimedOut]);

  const openEventsCount = useMemo(
    () =>
      events.filter(
        (ev) => ev.status === "scheduled" || ev.status === "active",
      ).length,
    [events],
  );
  const isAtEventLimit = openEventsCount >= MAX_OPEN_EVENTS;

  useEffect(() => {
    if (!open || createModalOpen || confirmState) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, createModalOpen, confirmState, onClose]);

  useEffect(() => {
    if (!open || !token) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    const status: EventFetchStatus = activeTab;
    void useEventStore
      .getState()
      .fetchServerEvents(serverId, status, token)
      .catch((err) => {
        if (!cancelled) {
          setError(formatVietnameseError(err, "Không thể tải danh sách sự kiện."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, serverId, activeTab, token]);

  const filteredEvents = useMemo(() => {
    if (activeTab === "upcoming") {
      return events.filter(
        (ev) => ev.status === "active" || ev.status === "scheduled",
      );
    }
    return events.filter(
      (ev) => ev.status === "completed" || ev.status === "cancelled",
    );
  }, [events, activeTab]);

  const handleToggleRsvp = async (ev: ServerEventResponse) => {
    if (!token) return;
    if (ev.status !== "scheduled" && ev.status !== "active") return;
    if (rsvpLockRef.current.has(ev.id)) return;

    rsvpLockRef.current.add(ev.id);
    setPendingRsvpIds((prev) => ({ ...prev, [ev.id]: true }));
    setError(null);

    try {
      const res = ev.user_rsvped
        ? await api.unrsvpServerEvent(token, serverId, ev.id)
        : await api.rsvpServerEvent(token, serverId, ev.id);
      useEventStore.getState().setEventRsvpStatus(serverId, ev.id, res);
    } catch (err) {
      setError(
        formatVietnameseError(err, "Không thể cập nhật trạng thái quan tâm."),
      );
    } finally {
      rsvpLockRef.current.delete(ev.id);
      setPendingRsvpIds((prev) => {
        const next = { ...prev };
        delete next[ev.id];
        return next;
      });
    }
  };

  const expandedEventRsvps = expandedRsvpEventId
    ? rsvpsByEvent[expandedRsvpEventId]
    : undefined;
  const isExpandedEventPresent = useMemo(
    () =>
      Boolean(
        expandedRsvpEventId &&
          events.some((ev) => ev.id === expandedRsvpEventId),
      ),
    [events, expandedRsvpEventId],
  );

  useEffect(() => {
    if (!open || !token || !expandedRsvpEventId) return;
    if (!isExpandedEventPresent) {
      setExpandedRsvpEventId(null);
      setRsvpListError(null);
      return;
    }
    if (expandedEventRsvps !== undefined) return;

    const targetEventId = expandedRsvpEventId;
    let cancelled = false;
    setLoadingRsvpsFor(targetEventId);
    setRsvpListError(null);

    void useEventStore
      .getState()
      .fetchEventRsvps(serverId, targetEventId, token)
      .catch((err) => {
        if (!cancelled) {
          setRsvpListError(
            formatVietnameseError(
              err,
              "Không thể tải danh sách người quan tâm.",
            ),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingRsvpsFor((prev) =>
            prev === targetEventId ? null : prev,
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    token,
    serverId,
    expandedRsvpEventId,
    expandedEventRsvps,
    isExpandedEventPresent,
  ]);

  const handleToggleRsvpList = (eventId: string) => {
    if (expandedRsvpEventId === eventId) {
      setExpandedRsvpEventId(null);
      setRsvpListError(null);
      return;
    }
    setRsvpListError(null);
    setExpandedRsvpEventId(eventId);
  };

  const handleOpenChannel = (ev: ServerEventResponse) => {
    if (!ev.channel_id || !token) return;
    const targetChannel = server?.channels.find((c) => c.id === ev.channel_id);
    if (!server || !targetChannel) {
      setError("Kênh gắn với sự kiện này không còn tồn tại.");
      return;
    }

    const roles = rolesByServer[serverId] ?? [];
    const overwrites = overwritesByServer[serverId] ?? [];
    const { isEffectiveOwner, channelPerms } =
      resolveEffectiveChannelPermissions(
        server,
        targetChannel,
        currentUser?.id,
        roles,
        overwrites,
        rolePreview,
      );

    if (!isEffectiveOwner && !hasPermission(channelPerms, PERM.VIEW_CHANNEL)) {
      setError("Bạn không có quyền xem kênh của sự kiện này.");
      return;
    }

    if (targetChannel.kind === "voice") {
      if (!isEffectiveOwner && selfTimedOut) {
        setError(
          "Bạn đang bị tạm khóa (Timeout) nên không thể tham gia phòng thoại.",
        );
        return;
      }
      if (
        !isEffectiveOwner &&
        !hasPermission(channelPerms, PERM.CONNECT_VOICE)
      ) {
        setError("Bạn không có quyền kết nối vào phòng thoại này.");
        return;
      }
      if (!onSelectVoiceChannel) {
        setError("Không thể kết nối vào phòng thoại lúc này.");
        return;
      }
      setError(null);
      onSelectVoiceChannel(targetChannel.id);
      onClose();
      return;
    }

    setError(null);
    useVoiceStore.getState().setShowVoiceStage(false);
    void selectChannel(token, targetChannel.id);
    onClose();
  };

  const runEventAction = async (
    eventId: string,
    fn: () => Promise<void>,
    fallbackMessage: string,
  ) => {
    if (!token || actionLockRef.current.has(eventId)) return;
    actionLockRef.current.add(eventId);
    setPendingActionIds((prev) => ({ ...prev, [eventId]: true }));
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(formatVietnameseError(err, fallbackMessage));
    } finally {
      actionLockRef.current.delete(eventId);
      setPendingActionIds((prev) => {
        const next = { ...prev };
        delete next[eventId];
        return next;
      });
    }
  };

  const handleUpdateStatus = (
    ev: ServerEventResponse,
    nextStatus: "active" | "completed" | "cancelled",
  ) => {
    if (!token) return;
    void runEventAction(
      ev.id,
      async () => {
        const updated = await api.updateServerEvent(token, serverId, ev.id, {
          status: nextStatus,
        });
        useEventStore.getState().onEventUpdated(serverId, updated);
      },
      "Không thể cập nhật trạng thái sự kiện.",
    );
  };

  const handleConfirmAction = async () => {
    if (!confirmState || !token) return;
    const { kind, event } = confirmState;
    await runEventAction(
      event.id,
      async () => {
        if (kind === "cancel") {
          const updated = await api.updateServerEvent(
            token,
            serverId,
            event.id,
            { status: "cancelled" },
          );
          useEventStore.getState().onEventUpdated(serverId, updated);
        } else {
          await api.deleteServerEvent(token, serverId, event.id);
          useEventStore.getState().removeEvent(serverId, event.id);
        }
        setConfirmState(null);
      },
      kind === "cancel"
        ? "Không thể hủy sự kiện."
        : "Không thể xóa sự kiện.",
    );
  };

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sự kiện máy chủ"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] text-white shadow-2xl"
      >
        {/* Header (reserved right-side slot for 15C Create Event action) */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-purple-500/20 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#b545f0]/40 bg-[#b545f0]/15 text-[#e879f9]">
              <Calendar className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-white">
                Sự kiện máy chủ
              </h2>
              <p className="truncate text-xs text-[#b4a7d6]">{serverName}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {canManageEvents && (
              <button
                type="button"
                disabled={isAtEventLimit}
                title={
                  isAtEventLimit
                    ? "Máy chủ đã đạt giới hạn 50 sự kiện đang mở"
                    : "Tạo sự kiện mới"
                }
                onClick={() => {
                  setEditingEvent(null);
                  setCreateModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#b545f0] to-[#ec4899] px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Tạo sự kiện</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="rounded-lg p-1.5 text-[#b4a7d6] transition hover:bg-[#2a1d44] hover:text-white"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 items-center gap-2 border-b border-purple-500/15 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setActiveTab("upcoming")}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "upcoming"
                ? "bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white shadow-sm"
                : "text-[#b4a7d6] hover:bg-[#221738] hover:text-white"
            }`}
          >
            Sắp diễn ra
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("past")}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "past"
                ? "bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white shadow-sm"
                : "text-[#b4a7d6] hover:bg-[#221738] hover:text-white"
            }`}
          >
            Đã kết thúc
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {canManageEvents && isAtEventLimit && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
              Máy chủ đã đạt giới hạn 50 sự kiện đang mở. Hãy kết thúc, hủy hoặc
              xóa bớt sự kiện trước khi tạo mới.
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {loading && filteredEvents.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#b4a7d6]">
              <Loader2 className="h-4 w-4 animate-spin text-[#e879f9]" />
              <span>Đang tải sự kiện...</span>
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-purple-500/15 bg-[#1a112b]/60 px-6 py-12 text-center">
              <Calendar className="mb-2.5 h-8 w-8 text-[#9a8ec2]" />
              <p className="text-sm font-semibold text-white">
                {activeTab === "upcoming"
                  ? "Chưa có sự kiện nào sắp diễn ra"
                  : "Chưa có sự kiện nào đã kết thúc"}
              </p>
              <p className="mt-1 text-xs text-[#9a8ec2]">
                {activeTab === "upcoming"
                  ? "Các sự kiện mới của máy chủ sẽ xuất hiện tại đây."
                  : "Lịch sử sự kiện đã hoàn thành hoặc đã hủy sẽ hiển thị tại đây."}
              </p>
            </div>
          ) : (
            filteredEvents.map((ev) => {
              const badge = STATUS_BADGE[ev.status] ?? STATUS_BADGE.scheduled;
              const creatorName =
                ev.creator_nickname ||
                ev.creator_display_name ||
                ev.creator_username ||
                "Thành viên";
              const canRsvp =
                ev.status === "scheduled" || ev.status === "active";
              const isRsvpPending = Boolean(pendingRsvpIds[ev.id]);
              const isActionPending = Boolean(pendingActionIds[ev.id]);
              const canJoinVoice =
                ev.status === "active" &&
                Boolean(ev.channel_id) &&
                ev.channel_kind === "voice";
              const isExpanded = expandedRsvpEventId === ev.id;
              const rsvpUsers = rsvpsByEvent[ev.id];

              return (
                <div
                  key={ev.id}
                  className="rounded-xl border border-purple-500/20 bg-[#1a112b] p-4 transition hover:border-purple-400/35"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-[#d8b4fe]">
                        <Clock className="h-3.5 w-3.5 text-[#e879f9]" />
                        {formatEventTimeRange(ev.starts_at, ev.ends_at)}
                      </span>
                    </div>

                    {canRsvp && (
                      <button
                        type="button"
                        disabled={isRsvpPending}
                        onClick={() => void handleToggleRsvp(ev)}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-60 ${
                          ev.user_rsvped
                            ? "border border-[#e879f9]/50 bg-[#b545f0]/25 text-[#f5d0fe] hover:bg-[#b545f0]/35"
                            : "bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white hover:brightness-110"
                        }`}
                      >
                        {isRsvpPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : ev.user_rsvped ? (
                          <BellRing className="h-3.5 w-3.5" />
                        ) : (
                          <Bell className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {ev.user_rsvped ? "Đã quan tâm" : "Quan tâm"}
                        </span>
                      </button>
                    )}
                  </div>

                  <h3 className="mt-2.5 text-base font-bold text-white">
                    {ev.title}
                  </h3>

                  {ev.description && (
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-[#d4cbe8]">
                      {ev.description}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#b4a7d6]">
                    {ev.channel_id && ev.channel_name ? (
                      <button
                        type="button"
                        onClick={() => handleOpenChannel(ev)}
                        className="inline-flex items-center gap-1 rounded-md border border-purple-500/25 bg-[#24183b] px-2 py-1 text-xs font-medium text-[#e9d5ff] transition hover:border-[#e879f9]/50 hover:text-white"
                      >
                        {ev.channel_kind === "voice" ? (
                          <Volume2 className="h-3.5 w-3.5 text-[#e879f9]" />
                        ) : (
                          <Hash className="h-3.5 w-3.5 text-[#e879f9]" />
                        )}
                        <span>{ev.channel_name}</span>
                      </button>
                    ) : ev.location ? (
                      <span className="inline-flex items-center gap-1 text-[#d4cbe8]">
                        <MapPin className="h-3.5 w-3.5 text-[#e879f9]" />
                        <span>{ev.location}</span>
                      </span>
                    ) : null}

                    <span>
                      Tạo bởi{" "}
                      <span className="font-medium text-white">
                        {creatorName}
                      </span>
                    </span>

                    <button
                      type="button"
                      onClick={() => handleToggleRsvpList(ev.id)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-[#d8b4fe] transition hover:bg-[#2a1d44] hover:text-white"
                    >
                      <Users className="h-3.5 w-3.5 text-[#e879f9]" />
                      <span>{ev.rsvp_count} người quan tâm</span>
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 border-t border-purple-500/15 pt-3">
                      {loadingRsvpsFor === ev.id ||
                      (!rsvpUsers && !rsvpListError) ? (
                        <div className="flex items-center gap-2 text-xs text-[#b4a7d6]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e879f9]" />
                          <span>Đang tải danh sách...</span>
                        </div>
                      ) : rsvpListError && !rsvpUsers ? (
                        <p className="text-xs text-rose-300">{rsvpListError}</p>
                      ) : !rsvpUsers || rsvpUsers.length === 0 ? (
                        <p className="text-xs text-[#9a8ec2]">
                          {ev.rsvp_count > 0
                            ? "Đang đồng bộ danh sách người quan tâm..."
                            : "Chưa có ai bấm quan tâm sự kiện này."}
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {rsvpUsers.map((u) => {
                            const display =
                              u.nickname || u.display_name || u.username;
                            return (
                              <div
                                key={u.user_id}
                                className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/20 bg-[#24183b] py-1 pr-2.5 pl-1 text-xs text-white"
                              >
                                <Avatar
                                  avatarUrl={u.avatar_url}
                                  name={display}
                                  size="xs"
                                />
                                <span className="max-w-[140px] truncate">
                                  {display}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {(canJoinVoice || canManageEvents) && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-purple-500/15 pt-3">
                      <div>
                        {canJoinVoice && (
                          <button
                            type="button"
                            onClick={() => handleOpenChannel(ev)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30 hover:text-white"
                          >
                            <Volume2 className="h-3.5 w-3.5" />
                            <span>Tham gia phòng thoại</span>
                          </button>
                        )}
                      </div>

                      {canManageEvents && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ev.status === "scheduled" && (
                            <button
                              type="button"
                              disabled={isActionPending}
                              onClick={() => handleUpdateStatus(ev, "active")}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                            >
                              {isActionPending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                              <span>Bắt đầu</span>
                            </button>
                          )}

                          {ev.status === "active" && (
                            <button
                              type="button"
                              disabled={isActionPending}
                              onClick={() =>
                                handleUpdateStatus(ev, "completed")
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-purple-400/35 bg-purple-500/15 px-2.5 py-1 text-xs font-semibold text-[#e9d5ff] transition hover:bg-purple-500/25 disabled:opacity-50"
                            >
                              {isActionPending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3" />
                              )}
                              <span>Kết thúc</span>
                            </button>
                          )}

                          {(ev.status === "scheduled" ||
                            ev.status === "active") && (
                            <>
                              <button
                                type="button"
                                disabled={isActionPending}
                                onClick={() => {
                                  setEditingEvent(ev);
                                  setCreateModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-purple-500/25 bg-[#24183b] px-2.5 py-1 text-xs font-medium text-[#e9d5ff] transition hover:border-purple-400/45 hover:text-white disabled:opacity-50"
                              >
                                <Pencil className="h-3 w-3" />
                                <span>Sửa</span>
                              </button>
                              <button
                                type="button"
                                disabled={isActionPending}
                                onClick={() =>
                                  setConfirmState({ kind: "cancel", event: ev })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                              >
                                <Ban className="h-3 w-3" />
                                <span>Hủy</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            disabled={isActionPending}
                            onClick={() =>
                              setConfirmState({ kind: "delete", event: ev })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Xóa</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {createModalOpen && (
        <Suspense fallback={null}>
          <CreateEventModal
            open={createModalOpen}
            serverId={serverId}
            editingEvent={editingEvent}
            onClose={() => {
              setCreateModalOpen(false);
              setEditingEvent(null);
            }}
          />
        </Suspense>
      )}

      <ZephordConfirmModal
        open={Boolean(confirmState)}
        title={
          confirmState?.kind === "cancel" ? "Hủy sự kiện" : "Xóa sự kiện"
        }
        description={
          confirmState?.kind === "cancel"
            ? `Bạn có chắc chắn muốn hủy sự kiện "${confirmState.event.title}" không? Sự kiện đã hủy không thể khôi phục.`
            : `Bạn có chắc chắn muốn xóa vĩnh viễn sự kiện "${
                confirmState?.event.title ?? ""
              }" không? Hành động này không thể hoàn tác.`
        }
        confirmLabel={
          confirmState?.kind === "cancel" ? "Hủy sự kiện" : "Xóa sự kiện"
        }
        cancelLabel="Đóng"
        variant="danger"
        loading={
          confirmState
            ? Boolean(pendingActionIds[confirmState.event.id])
            : false
        }
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => {
          if (
            confirmState &&
            pendingActionIds[confirmState.event.id]
          ) {
            return;
          }
          setConfirmState(null);
        }}
      />
    </div>,
    document.body,
  );
}
