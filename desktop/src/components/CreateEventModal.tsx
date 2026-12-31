import {
  Calendar,
  Clock,
  Hash,
  Loader2,
  MapPin,
  Plus,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  PERM,
  hasPermission,
  resolveEffectiveChannelPermissions,
} from "../lib/permissions";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useEventStore } from "../stores/eventStore";
import type { ServerEventResponse } from "../types/api";
import { ZephordDatePicker } from "./ZephordDatePicker";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";

interface CreateEventModalProps {
  open: boolean;
  serverId: string;
  editingEvent?: ServerEventResponse | null;
  onClose: () => void;
}

type LocationMode = "channel" | "location";

const MAX_TITLE_CHARS = 100;
const MAX_LOCATION_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 1000;
const SINGLE_LINE_CTRL_RE = /[\x00-\x1F\x7F]/;
const MULTI_LINE_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

const HOUR_OPTIONS: ZephordSelectOption[] = Array.from({ length: 24 }, (_, i) => {
  const val = String(i).padStart(2, "0");
  return { value: val, label: `${val} giờ` };
});

const MINUTE_OPTIONS: ZephordSelectOption[] = Array.from(
  { length: 60 },
  (_, i) => {
    const val = String(i).padStart(2, "0");
    return { value: val, label: `${val} phút` };
  },
);

function utf8Length(text: string): number {
  return Array.from(text).length;
}

function toLocalDateParts(date: Date): {
  dateStr: string;
  hour: string;
  minute: string;
} {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return {
    dateStr: `${y}-${m}-${d}`,
    hour: String(date.getHours()).padStart(2, "0"),
    minute: String(date.getMinutes()).padStart(2, "0"),
  };
}

function defaultStartDate(): Date {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  if (d.getTime() <= Date.now() + 15 * 60 * 1000) {
    d.setHours(d.getHours() + 1);
  }
  return d;
}

function parseLocalDateTime(
  dateStr: string,
  hour: string,
  minute: string,
): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const h = Number(hour);
  const min = Number(minute);
  if (
    !Number.isInteger(h) ||
    !Number.isInteger(min) ||
    h < 0 ||
    h > 23 ||
    min < 0 ||
    min > 59
  ) {
    return null;
  }
  const dt = new Date(year, monthIndex, day, h, min, 0, 0);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== monthIndex ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

export default function CreateEventModal({
  open,
  serverId,
  editingEvent = null,
  onClose,
}: CreateEventModalProps) {
  const isEditing = Boolean(editingEvent);
  const token = useAuthStore((s) => s.token);
  const servers = useChatStore((s) => s.servers);
  const currentUser = useChatStore((s) => s.currentUser);
  const rolesByServer = useChatStore((s) => s.rolesByServer);
  const overwritesByServer = useChatStore((s) => s.overwritesByServer);
  const rolePreview = useChatStore((s) => s.rolePreview);

  const server = useMemo(
    () => servers.find((s) => s.id === serverId) ?? null,
    [servers, serverId],
  );

  const visibleChannels = useMemo(() => {
    if (!server) return [];
    const roles = rolesByServer[serverId] ?? [];
    const overwrites = overwritesByServer[serverId] ?? [];
    return server.channels
      .filter((ch) => {
        if (ch.kind !== "voice" && ch.kind !== "text") return false;
        const { isEffectiveOwner, channelPerms } =
          resolveEffectiveChannelPermissions(
            server,
            ch,
            currentUser?.id,
            roles,
            overwrites,
            rolePreview,
          );
        return isEffectiveOwner || hasPermission(channelPerms, PERM.VIEW_CHANNEL);
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "voice" ? -1 : 1;
        return a.position - b.position;
      });
  }, [server, rolesByServer, overwritesByServer, serverId, currentUser?.id, rolePreview]);

  const channelOptions = useMemo<ZephordSelectOption[]>(
    () =>
      visibleChannels.map((ch) => ({
        value: ch.id,
        label: ch.name,
        description: ch.kind === "voice" ? "Kênh thoại" : "Kênh văn bản",
        icon:
          ch.kind === "voice" ? (
            <Volume2 className="h-3.5 w-3.5 text-[#e879f9]" />
          ) : (
            <Hash className="h-3.5 w-3.5 text-[#e879f9]" />
          ),
      })),
    [visibleChannels],
  );

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [locationMode, setLocationMode] = useState<LocationMode>("channel");
  const [channelId, setChannelId] = useState("");
  const [locationText, setLocationText] = useState("");
  const [startDate, setStartDate] = useState("");
  const [startHour, setStartHour] = useState("19");
  const [startMinute, setStartMinute] = useState("00");
  const [hasEndTime, setHasEndTime] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [endHour, setEndHour] = useState("20");
  const [endMinute, setEndMinute] = useState("00");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingEvent) {
      setTitle(editingEvent.title);
      setDescription(editingEvent.description ?? "");
      const hasValidChannel = Boolean(
        editingEvent.channel_id &&
          visibleChannels.some((c) => c.id === editingEvent.channel_id),
      );
      if (hasValidChannel && editingEvent.channel_id) {
        setLocationMode("channel");
        setChannelId(editingEvent.channel_id);
        setLocationText("");
      } else if (editingEvent.location?.trim()) {
        setLocationMode("location");
        setChannelId("");
        setLocationText(editingEvent.location);
      } else {
        setLocationMode(visibleChannels.length > 0 ? "channel" : "location");
        setChannelId("");
        setLocationText("");
      }
      const sDt = new Date(editingEvent.starts_at);
      const sParts = toLocalDateParts(
        Number.isNaN(sDt.getTime()) ? defaultStartDate() : sDt,
      );
      setStartDate(sParts.dateStr);
      setStartHour(sParts.hour);
      setStartMinute(sParts.minute);

      if (editingEvent.ends_at) {
        const eDt = new Date(editingEvent.ends_at);
        if (!Number.isNaN(eDt.getTime())) {
          const eParts = toLocalDateParts(eDt);
          setHasEndTime(true);
          setEndDate(eParts.dateStr);
          setEndHour(eParts.hour);
          setEndMinute(eParts.minute);
        } else {
          setHasEndTime(false);
        }
      } else {
        setHasEndTime(false);
        setEndDate(sParts.dateStr);
      }
      return;
    }

    setTitle("");
    setDescription("");
    setLocationMode(visibleChannels.length > 0 ? "channel" : "location");
    setChannelId(visibleChannels[0]?.id ?? "");
    setLocationText("");
    const sParts = toLocalDateParts(defaultStartDate());
    setStartDate(sParts.dateStr);
    setStartHour(sParts.hour);
    setStartMinute(sParts.minute);
    setHasEndTime(false);
    setEndDate(sParts.dateStr);
    setEndHour("20");
    setEndMinute("00");
  }, [open, editingEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!submitLockRef.current) onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleEnableEndTime = () => {
    const startDt = parseLocalDateTime(startDate, startHour, startMinute);
    const base = startDt
      ? new Date(startDt.getTime() + 60 * 60 * 1000)
      : new Date(defaultStartDate().getTime() + 60 * 60 * 1000);
    const parts = toLocalDateParts(base);
    setEndDate(parts.dateStr);
    setEndHour(parts.hour);
    setEndMinute(parts.minute);
    setHasEndTime(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || submitLockRef.current) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Vui lòng nhập tên sự kiện.");
      return;
    }
    if (SINGLE_LINE_CTRL_RE.test(trimmedTitle)) {
      setError("Tên sự kiện không được chứa ký tự điều khiển.");
      return;
    }
    if (utf8Length(trimmedTitle) > MAX_TITLE_CHARS) {
      setError(`Tên sự kiện tối đa ${MAX_TITLE_CHARS} ký tự.`);
      return;
    }

    const trimmedDescription = description.trim();
    if (trimmedDescription && MULTI_LINE_CTRL_RE.test(trimmedDescription)) {
      setError("Mô tả không được chứa ký tự điều khiển.");
      return;
    }
    if (utf8Length(trimmedDescription) > MAX_DESCRIPTION_CHARS) {
      setError(`Mô tả tối đa ${MAX_DESCRIPTION_CHARS} ký tự.`);
      return;
    }

    const trimmedLocation = locationText.trim();
    if (locationMode === "channel") {
      if (!channelId || !visibleChannels.some((c) => c.id === channelId)) {
        setError("Vui lòng chọn một kênh máy chủ.");
        return;
      }
    } else {
      if (!trimmedLocation) {
        setError("Vui lòng nhập địa điểm tổ chức.");
        return;
      }
      if (SINGLE_LINE_CTRL_RE.test(trimmedLocation)) {
        setError("Địa điểm không được chứa ký tự điều khiển.");
        return;
      }
      if (utf8Length(trimmedLocation) > MAX_LOCATION_CHARS) {
        setError(`Địa điểm tối đa ${MAX_LOCATION_CHARS} ký tự.`);
        return;
      }
    }

    const startDt = parseLocalDateTime(startDate, startHour, startMinute);
    if (!startDt) {
      setError("Thời gian bắt đầu không hợp lệ.");
      return;
    }
    if (!isEditing && startDt.getTime() < Date.now() - 5 * 60 * 1000) {
      setError("Thời gian bắt đầu không được nằm trong quá khứ.");
      return;
    }

    let endDt: Date | null = null;
    if (hasEndTime) {
      endDt = parseLocalDateTime(endDate, endHour, endMinute);
      if (!endDt) {
        setError("Thời gian kết thúc không hợp lệ.");
        return;
      }
      if (endDt.getTime() <= startDt.getTime()) {
        setError("Thời gian kết thúc phải sau thời gian bắt đầu.");
        return;
      }
    }

    submitLockRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      if (isEditing && editingEvent) {
        const patch: Parameters<typeof api.updateServerEvent>[3] = {};
        if (trimmedTitle !== editingEvent.title) {
          patch.title = trimmedTitle;
        }
        const nextDesc = trimmedDescription || null;
        if (nextDesc !== (editingEvent.description ?? null)) {
          patch.description = nextDesc;
        }

        if (locationMode === "channel") {
          if (channelId !== (editingEvent.channel_id ?? "")) {
            patch.channel_id = channelId;
          }
          if (editingEvent.location !== null) {
            patch.location = null;
          }
        } else {
          if (trimmedLocation !== (editingEvent.location ?? "")) {
            patch.location = trimmedLocation;
          }
          if (editingEvent.channel_id !== null) {
            patch.channel_id = null;
          }
        }

        const prevStartMs = Date.parse(editingEvent.starts_at);
        if (startDt.getTime() !== prevStartMs) {
          patch.starts_at = startDt.toISOString();
        }
        const prevEndMs = editingEvent.ends_at
          ? Date.parse(editingEvent.ends_at)
          : null;
        const nextEndMs = endDt ? endDt.getTime() : null;
        if (nextEndMs !== prevEndMs) {
          patch.ends_at = endDt ? endDt.toISOString() : null;
        }

        if (Object.keys(patch).length === 0) {
          onClose();
          return;
        }

        const updated = await api.updateServerEvent(
          token,
          serverId,
          editingEvent.id,
          patch,
        );
        useEventStore.getState().onEventUpdated(serverId, updated);
      } else {
        const created = await api.createServerEvent(token, serverId, {
          title: trimmedTitle,
          description: trimmedDescription || null,
          channel_id: locationMode === "channel" ? channelId : null,
          location: locationMode === "location" ? trimmedLocation : null,
          starts_at: startDt.toISOString(),
          ends_at: endDt ? endDt.toISOString() : null,
        });
        useEventStore.getState().onEventCreated(serverId, created);
      }
      onClose();
    } catch (err) {
      setError(
        formatVietnameseError(
          err,
          isEditing
            ? "Không thể cập nhật sự kiện."
            : "Không thể tạo sự kiện mới.",
        ),
      );
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const titleCount = utf8Length(title.trim());
  const locationCount = utf8Length(locationText.trim());
  const descriptionCount = utf8Length(description.trim());

  return createPortal(
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? "Chỉnh sửa sự kiện" : "Tạo sự kiện mới"}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#130d1f] text-white shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-purple-500/20 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#b545f0]/40 bg-[#b545f0]/15 text-[#e879f9]">
              <Calendar className="h-4 w-4" />
            </div>
            <h2 className="text-base font-bold text-white">
              {isEditing ? "Chỉnh sửa sự kiện" : "Tạo sự kiện mới"}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-lg p-1.5 text-[#b4a7d6] transition hover:bg-[#2a1d44] hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-1 flex-col overflow-y-auto px-5 py-4"
        >
          <div className="space-y-4">
            {error && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}

            {/* Địa điểm */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#e9d5ff]">
                Địa điểm tổ chức
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setLocationMode("channel")}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    locationMode === "channel"
                      ? "border-[#e879f9]/60 bg-gradient-to-r from-[#b545f0]/30 to-[#ec4899]/25 text-white"
                      : "border-purple-500/20 bg-[#1a112a] text-[#b4a7d6] hover:border-purple-400/40 hover:text-white"
                  }`}
                >
                  <Volume2 className="h-3.5 w-3.5 text-[#e879f9]" />
                  <span>Kênh máy chủ</span>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setLocationMode("location")}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    locationMode === "location"
                      ? "border-[#e879f9]/60 bg-gradient-to-r from-[#b545f0]/30 to-[#ec4899]/25 text-white"
                      : "border-purple-500/20 bg-[#1a112a] text-[#b4a7d6] hover:border-purple-400/40 hover:text-white"
                  }`}
                >
                  <MapPin className="h-3.5 w-3.5 text-[#e879f9]" />
                  <span>Địa điểm khác</span>
                </button>
              </div>

              <div className="mt-2.5">
                {locationMode === "channel" ? (
                  channelOptions.length > 0 ? (
                    <ZephordSelect
                      value={channelId}
                      options={channelOptions}
                      onChange={setChannelId}
                      placeholder="Chọn kênh tổ chức..."
                      disabled={submitting}
                      ariaLabel="Chọn kênh máy chủ"
                    />
                  ) : (
                    <p className="rounded-xl border border-purple-500/20 bg-[#1a112a] px-3 py-2 text-xs text-[#9a8ec2]">
                      Không có kênh phù hợp mà bạn có quyền xem. Hãy chọn tab
                      &ldquo;Địa điểm khác&rdquo;.
                    </p>
                  )
                ) : (
                  <div>
                    <input
                      type="text"
                      value={locationText}
                      onChange={(e) => setLocationText(e.target.value)}
                      disabled={submitting}
                      placeholder="Ví dụ: Phòng họp Meet, Quán cà phê, Discord..."
                      className="w-full rounded-xl border border-purple-500/25 bg-[#1a112a] px-3 py-2 text-xs text-white placeholder-[#7c6f9f] outline-none transition focus:border-[#e879f9]/60"
                    />
                    <div className="mt-1 flex justify-end text-[11px] text-[#9a8ec2]">
                      <span
                        className={
                          locationCount > MAX_LOCATION_CHARS
                            ? "text-rose-400"
                            : ""
                        }
                      >
                        {locationCount} / {MAX_LOCATION_CHARS}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Tên sự kiện */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="event-title-input"
                  className="text-xs font-semibold text-[#e9d5ff]"
                >
                  Tên sự kiện <span className="text-rose-400">*</span>
                </label>
                <span
                  className={`text-[11px] ${
                    titleCount > MAX_TITLE_CHARS
                      ? "text-rose-400"
                      : "text-[#9a8ec2]"
                  }`}
                >
                  {titleCount} / {MAX_TITLE_CHARS}
                </span>
              </div>
              <input
                id="event-title-input"
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={submitting}
                placeholder="Nhập tên sự kiện..."
                className="w-full rounded-xl border border-purple-500/25 bg-[#1a112a] px-3 py-2 text-sm text-white placeholder-[#7c6f9f] outline-none transition focus:border-[#e879f9]/60"
              />
            </div>

            {/* Thời gian bắt đầu */}
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#e9d5ff]">
                <Clock className="h-3.5 w-3.5 text-[#e879f9]" />
                <span>
                  Thời gian bắt đầu <span className="text-rose-400">*</span>
                </span>
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_104px_104px]">
                <ZephordDatePicker
                  value={startDate}
                  onChange={setStartDate}
                  disabled={submitting}
                  ariaLabel="Ngày bắt đầu"
                  placeholder="Chọn ngày..."
                />
                <ZephordSelect
                  value={startHour}
                  options={HOUR_OPTIONS}
                  onChange={setStartHour}
                  disabled={submitting}
                  size="sm"
                  ariaLabel="Giờ bắt đầu"
                />
                <ZephordSelect
                  value={startMinute}
                  options={MINUTE_OPTIONS}
                  onChange={setStartMinute}
                  disabled={submitting}
                  size="sm"
                  ariaLabel="Phút bắt đầu"
                />
              </div>
            </div>

            {/* Thời gian kết thúc */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-semibold text-[#e9d5ff]">
                  Thời gian kết thúc (tùy chọn)
                </label>
                {hasEndTime ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setHasEndTime(false)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-300 transition hover:text-rose-200 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Xóa giờ kết thúc</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleEnableEndTime}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#e879f9] transition hover:text-[#f5d0fe] disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Thêm giờ kết thúc</span>
                  </button>
                )}
              </div>

              {hasEndTime && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_104px_104px]">
                  <ZephordDatePicker
                    value={endDate}
                    onChange={setEndDate}
                    disabled={submitting}
                    ariaLabel="Ngày kết thúc"
                    placeholder="Chọn ngày..."
                  />
                  <ZephordSelect
                    value={endHour}
                    options={HOUR_OPTIONS}
                    onChange={setEndHour}
                    disabled={submitting}
                    size="sm"
                    ariaLabel="Giờ kết thúc"
                  />
                  <ZephordSelect
                    value={endMinute}
                    options={MINUTE_OPTIONS}
                    onChange={setEndMinute}
                    disabled={submitting}
                    size="sm"
                    ariaLabel="Phút kết thúc"
                  />
                </div>
              )}
            </div>

            {/* Mô tả */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="event-desc-input"
                  className="text-xs font-semibold text-[#e9d5ff]"
                >
                  Mô tả (tùy chọn)
                </label>
                <span
                  className={`text-[11px] ${
                    descriptionCount > MAX_DESCRIPTION_CHARS
                      ? "text-rose-400"
                      : "text-[#9a8ec2]"
                  }`}
                >
                  {descriptionCount} / {MAX_DESCRIPTION_CHARS}
                </span>
              </div>
              <textarea
                id="event-desc-input"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={submitting}
                placeholder="Thông tin chi tiết, nội dung hoặc lưu ý cho người tham gia..."
                className="w-full resize-none rounded-xl border border-purple-500/25 bg-[#1a112a] px-3 py-2 text-xs leading-relaxed text-white placeholder-[#7c6f9f] outline-none transition focus:border-[#e879f9]/60"
              />
            </div>
          </div>

          <div className="mt-5 flex items-center justify-end gap-2.5 border-t border-purple-500/15 pt-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl border border-purple-500/20 bg-[#1a112a] px-4 py-2 text-xs font-semibold text-[#ede9fe] transition hover:bg-[#251c38] disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#b545f0] to-[#ec4899] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {submitting
                  ? isEditing
                    ? "Đang lưu..."
                    : "Đang tạo..."
                  : isEditing
                    ? "Lưu thay đổi"
                    : "Tạo sự kiện"}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
