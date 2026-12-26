import {
  Calendar,
  FileText,
  Hash,
  Image as ImageIcon,
  Link2,
  Loader2,
  Paperclip,
  Search,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useResizablePanel } from "../hooks/useResizablePanels";
import { api } from "../lib/api";
import {
  formatFullDateTime,
  formatMessageTimestamp,
} from "../lib/dateFormat";
import { formatVietnameseError } from "../lib/errorMessages";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSocialStore } from "../stores/useSocialStore";
import type {
  Channel,
  DmMessageSearchItem,
  SearchHasFilter,
  ServerMember,
  ServerMessageSearchItem,
} from "../types/api";
import { Avatar } from "./Avatar";
import { ResizeHandle } from "./ResizeHandle";
import { ZephordSelect, type ZephordSelectOption } from "./ui/ZephordSelect";

const PAGE_SIZE = 25;
const DEBOUNCE_MS = 350;

export interface DmSearchParticipant {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
}

type MessageSearchPanelProps =
  | {
      mode: "server";
      serverId: string;
      activeChannelId: string | null;
      channels: Channel[];
      members: ServerMember[];
      focusSignal?: number;
      onJumpToMessage?: (
        channelId: string,
        messageId: string,
      ) => void | Promise<void>;
      onClose: () => void;
    }
  | {
      mode: "dm";
      dmChannelId: string;
      participants: DmSearchParticipant[];
      focusSignal?: number;
      onJumpToMessage?: (messageId: string) => void | Promise<void>;
      onClose: () => void;
    };

const HAS_FILTER_OPTIONS: Array<{
  value: SearchHasFilter;
  label: string;
  icon: typeof ImageIcon;
}> = [
  { value: "image", label: "Có ảnh", icon: ImageIcon },
  { value: "file", label: "Có tệp", icon: FileText },
  { value: "link", label: "Có liên kết", icon: Link2 },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toLocalYyyyMmDd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function localDateBoundaryIso(
  yyyyMmDd: string,
  boundary: "start" | "end",
): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd);
  if (!match) return undefined;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt =
    boundary === "start"
      ? new Date(y, m - 1, d, 0, 0, 0, 0)
      : new Date(y, m - 1, d, 23, 59, 59, 999);
  return Number.isNaN(dt.getTime()) ? undefined : dt.toISOString();
}

function buildSnippet(content: string, query: string): string {
  const normalized = content.trim();
  if (!normalized) return "";
  const maxLen = 180;
  if (normalized.length <= maxLen) return normalized;

  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    return `${normalized.slice(0, maxLen)}…`;
  }

  const idx = normalized.toLowerCase().indexOf(trimmedQuery.toLowerCase());
  if (idx === -1 || idx < 80) {
    return `${normalized.slice(0, maxLen)}…`;
  }

  const start = Math.max(0, idx - 55);
  const end = Math.min(normalized.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

function renderHighlightedText(content: string, query: string): ReactNode {
  const snippet = buildSnippet(content, query);
  const trimmedQuery = query.trim();
  if (!snippet || !trimmedQuery) return snippet;

  const regex = new RegExp(`(${escapeRegExp(trimmedQuery)})`, "gi");
  const parts = snippet.split(regex);
  if (parts.length <= 1) return snippet;

  const lowerQuery = trimmedQuery.toLowerCase();
  return parts.map((part, index) =>
    part.toLowerCase() === lowerQuery ? (
      <mark
        key={index}
        className="rounded bg-[#d946ef]/30 px-0.5 font-semibold text-[#fdf4ff]"
      >
        {part}
      </mark>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

export function MessageSearchPanel(props: MessageSearchPanelProps) {
  const { mode, focusSignal, onClose } = props;
  const token = useAuthStore((s) => s.token);
  const { width, setWidth, resetWidth } = useResizablePanel("searchPanel");

  const [query, setQuery] = useState("");
  const [hasFilter, setHasFilter] = useState<SearchHasFilter | null>(null);
  const [authorId, setAuthorId] = useState("");
  const [channelScopeId, setChannelScopeId] = useState("");
  const [isDateRange, setIsDateRange] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [serverItems, setServerItems] = useState<ServerMessageSearchItem[]>([]);
  const [dmItems, setDmItems] = useState<DmMessageSearchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeQueryForHighlight, setActiveQueryForHighlight] = useState("");
  const [jumpingMessageId, setJumpingMessageId] = useState<string | null>(null);

  const selectChannel = useChatStore((s) => s.selectChannel);
  const jumpToChannelMessage = useChatStore((s) => s.jumpToMessage);
  const jumpToDmMessage = useSocialStore((s) => s.jumpToDmMessage);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const didMountQueryRef = useRef(false);
  const didMountFiltersRef = useRef(false);

  const serverId = mode === "server" ? props.serverId : null;
  const dmChannelId = mode === "dm" ? props.dmChannelId : null;
  const activeChannelId = mode === "server" ? props.activeChannelId : null;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusSignal, serverId, dmChannelId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    requestIdRef.current += 1;
    setQuery("");
    setHasFilter(null);
    setActiveQueryForHighlight("");
    setServerItems([]);
    setDmItems([]);
    setTotal(0);
    setHasSearched(false);
    setError(null);
    setChannelScopeId("");
    setAuthorId("");
    setDateFrom("");
    setDateTo("");
    setIsDateRange(false);
  }, [serverId, dmChannelId]);

  const resolvedDateRange = useMemo(() => {
    const rawFrom = dateFrom.trim();
    const rawTo = isDateRange ? dateTo.trim() : rawFrom;
    if (!rawFrom && !rawTo) {
      return { date_from: undefined, date_to: undefined };
    }
    let fromKey = rawFrom;
    let toKey = rawTo;
    if (fromKey && toKey && fromKey > toKey) {
      [fromKey, toKey] = [toKey, fromKey];
    }
    return {
      date_from: fromKey ? localDateBoundaryIso(fromKey, "start") : undefined,
      date_to: toKey ? localDateBoundaryIso(toKey, "end") : undefined,
    };
  }, [dateFrom, dateTo, isDateRange]);

  const hasDateFilter = Boolean(
    resolvedDateRange.date_from || resolvedDateRange.date_to,
  );
  const hasAnyFilter = Boolean(
    hasFilter ||
      authorId ||
      (mode === "server" && channelScopeId) ||
      hasDateFilter,
  );
  const hasActiveCriteria = Boolean(query.trim() || hasAnyFilter);

  const runSearch = useCallback(
    async (opts?: { append?: boolean; offset?: number }) => {
      if (!token) return;
      const trimmed = query.trim();
      const hasCriteria = Boolean(
        trimmed ||
          hasFilter ||
          authorId ||
          (mode === "server" && channelScopeId) ||
          resolvedDateRange.date_from ||
          resolvedDateRange.date_to,
      );

      if (!hasCriteria) {
        requestIdRef.current += 1;
        setServerItems([]);
        setDmItems([]);
        setTotal(0);
        setHasSearched(false);
        setError(null);
        setIsSearching(false);
        setIsLoadingMore(false);
        setActiveQueryForHighlight("");
        return;
      }

      const append = Boolean(opts?.append);
      const offset = opts?.offset ?? 0;
      const reqId = ++requestIdRef.current;

      if (append) {
        setIsLoadingMore(true);
      } else {
        setIsSearching(true);
        setError(null);
      }

      try {
        if (props.mode === "server") {
          const res = await api.searchServerMessages(token, props.serverId, {
            q: trimmed || undefined,
            channel_id: channelScopeId || undefined,
            author_id: authorId || undefined,
            has: hasFilter ?? undefined,
            date_from: resolvedDateRange.date_from,
            date_to: resolvedDateRange.date_to,
            limit: PAGE_SIZE,
            offset,
          });
          if (reqId !== requestIdRef.current) return;
          setTotal(res.total);
          setActiveQueryForHighlight(trimmed);
          setHasSearched(true);
          setServerItems((prev) => {
            if (!append) return res.items;
            const seen = new Set(prev.map((m) => m.id));
            return [...prev, ...res.items.filter((m) => !seen.has(m.id))];
          });
        } else {
          const res = await api.searchDmMessages(token, props.dmChannelId, {
            q: trimmed || undefined,
            author_id: authorId || undefined,
            has: hasFilter ?? undefined,
            date_from: resolvedDateRange.date_from,
            date_to: resolvedDateRange.date_to,
            limit: PAGE_SIZE,
            offset,
          });
          if (reqId !== requestIdRef.current) return;
          setTotal(res.total);
          setActiveQueryForHighlight(trimmed);
          setHasSearched(true);
          setDmItems((prev) => {
            if (!append) return res.items;
            const seen = new Set(prev.map((m) => m.id));
            return [...prev, ...res.items.filter((m) => !seen.has(m.id))];
          });
        }
      } catch (err) {
        if (reqId !== requestIdRef.current) return;
        setError(formatVietnameseError(err, "Không thể tìm kiếm tin nhắn."));
      } finally {
        if (reqId === requestIdRef.current) {
          setIsSearching(false);
          setIsLoadingMore(false);
        }
      }
    },
    [
      token,
      query,
      hasFilter,
      authorId,
      mode,
      channelScopeId,
      resolvedDateRange,
      props,
    ],
  );

  const runSearchRef = useRef(runSearch);
  runSearchRef.current = runSearch;
  const hasActiveCriteriaRef = useRef(hasActiveCriteria);
  hasActiveCriteriaRef.current = hasActiveCriteria;

  // Debounce keyword typing (~350ms), skipping initial mount
  useEffect(() => {
    if (!didMountQueryRef.current) {
      didMountQueryRef.current = true;
      return;
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (!hasActiveCriteriaRef.current) {
      void runSearchRef.current({ append: false, offset: 0 });
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runSearchRef.current({ append: false, offset: 0 });
    }, DEBOUNCE_MS);
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [query]);

  // Immediate search when filters change, without triggering a duplicate debounce
  useEffect(() => {
    if (!didMountFiltersRef.current) {
      didMountFiltersRef.current = true;
      return;
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void runSearchRef.current({ append: false, offset: 0 });
  }, [hasFilter, authorId, channelScopeId, dateFrom, dateTo, isDateRange]);

  const applyQuickDate = (daysAgo: number) => {
    const target = new Date();
    target.setDate(target.getDate() - daysAgo);
    const key = toLocalYyyyMmDd(target);
    setIsDateRange(false);
    setDateFrom(key);
    setDateTo(key);
  };

  const clearDateFilter = () => {
    setDateFrom("");
    setDateTo("");
  };

  const clearAllFilters = () => {
    setHasFilter(null);
    setAuthorId("");
    setChannelScopeId("");
    setDateFrom("");
    setDateTo("");
    setIsDateRange(false);
  };

  const authorOptions: ZephordSelectOption[] = useMemo(() => {
    const base: ZephordSelectOption[] = [
      { value: "", label: "Tất cả người gửi" },
    ];
    if (props.mode === "server") {
      const sorted = [...props.members].sort((a, b) =>
        (a.display_name || a.username).localeCompare(
          b.display_name || b.username,
          "vi",
        ),
      );
      for (const m of sorted) {
        base.push({
          value: m.user_id,
          label: m.display_name || m.username,
          description: `@${m.username}`,
        });
      }
      return base;
    }

    for (const p of props.participants) {
      base.push({
        value: p.id,
        label: p.display_name || p.username,
        description: `@${p.username}`,
      });
    }
    return base;
  }, [props]);

  const channelOptions: ZephordSelectOption[] = useMemo(() => {
    if (props.mode !== "server") return [];
    const base: ZephordSelectOption[] = [{ value: "", label: "Tất cả kênh" }];
    const searchableChannels = props.channels;
    const active = searchableChannels.find((c) => c.id === activeChannelId);
    if (active) {
      base.push({
        value: active.id,
        label: `Kênh đang mở (#${active.name})`,
      });
    }
    for (const ch of searchableChannels) {
      if (ch.id === activeChannelId) continue;
      base.push({
        value: ch.id,
        label: `#${ch.name}`,
      });
    }
    return base;
  }, [props, activeChannelId]);

  const participantById = useMemo(() => {
    if (props.mode !== "dm") return new Map<string, DmSearchParticipant>();
    return new Map(props.participants.map((p) => [p.id, p]));
  }, [props]);

  const itemsCount = mode === "server" ? serverItems.length : dmItems.length;

  const handleServerItemJump = async (item: ServerMessageSearchItem) => {
    if (!token || props.mode !== "server" || jumpingMessageId === item.id) {
      return;
    }
    setJumpingMessageId(item.id);
    try {
      if (props.onJumpToMessage) {
        await props.onJumpToMessage(item.channel_id, item.id);
        return;
      }
      if (useChatStore.getState().activeChannelId !== item.channel_id) {
        await selectChannel(token, item.channel_id);
        if (useChatStore.getState().activeChannelId !== item.channel_id) return;
      }
      await jumpToChannelMessage(item.channel_id, item.id, token);
    } finally {
      setJumpingMessageId((prev) => (prev === item.id ? null : prev));
    }
  };

  const handleDmItemJump = async (item: DmMessageSearchItem) => {
    if (!token || props.mode !== "dm" || jumpingMessageId === item.id) {
      return;
    }
    setJumpingMessageId(item.id);
    try {
      if (props.onJumpToMessage) {
        await props.onJumpToMessage(item.id);
        return;
      }
      await jumpToDmMessage(props.dmChannelId, item.id, token);
    } finally {
      setJumpingMessageId((prev) => (prev === item.id ? null : prev));
    }
  };

  return (
    <aside
      style={{ width }}
      className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-purple-500/20 bg-[#140d24]"
    >
      <ResizeHandle
        edge="left"
        width={width}
        onResize={setWidth}
        onReset={resetWidth}
      />
      {/* Header + Search Input */}
      <div className="shrink-0 space-y-2.5 border-b border-purple-500/20 p-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-[#e879f9]" />
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#ede9fe]">
              Tìm kiếm tin nhắn
            </h3>
          </div>
          <button
            type="button"
            title="Đóng tìm kiếm (ESC)"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-md text-[#a79bc8] transition hover:bg-[#251c38] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (debounceTimerRef.current !== null) {
              window.clearTimeout(debounceTimerRef.current);
              debounceTimerRef.current = null;
            }
            void runSearch({ append: false, offset: 0 });
          }}
          className="relative flex items-center"
        >
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8e82b5]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm tin nhắn..."
            className="w-full rounded-lg border border-purple-500/25 bg-[#1b1230] py-1.5 pr-8 pl-8 text-xs text-white placeholder-[#8e82b5] outline-none transition focus:border-[#d946ef]"
          />
          {query.length > 0 && (
            <button
              type="button"
              title="Xóa từ khóa"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              className="absolute right-2 flex h-5 w-5 items-center justify-center rounded text-[#9a8ec2] transition hover:bg-[#2e2246] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </form>

        {/* Quick 1-tap filter chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          {HAS_FILTER_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = hasFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() =>
                  setHasFilter((prev) =>
                    prev === opt.value ? null : opt.value,
                  )
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? "border-[#e879f9]/70 bg-[#b545f0]/25 text-[#fdf4ff]"
                    : "border-purple-500/20 bg-[#1b1230] text-[#c4b5fd] hover:border-purple-400/40 hover:text-white"
                }`}
              >
                <Icon className="h-3 w-3" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* Sender & Channel quick dropdowns */}
        <div
          className={`grid gap-1.5 ${
            mode === "server" ? "grid-cols-2" : "grid-cols-1"
          }`}
        >
          <ZephordSelect
            size="sm"
            value={authorId}
            options={authorOptions}
            onChange={setAuthorId}
            placeholder="Người gửi"
            ariaLabel="Lọc theo người gửi"
            menuMinWidth={200}
          />
          {mode === "server" && (
            <ZephordSelect
              size="sm"
              value={channelScopeId}
              options={channelOptions}
              onChange={setChannelScopeId}
              placeholder="Kênh"
              ariaLabel="Lọc theo kênh"
              menuMinWidth={200}
            />
          )}
        </div>

        {/* Date filter */}
        <div className="space-y-1.5 rounded-lg border border-purple-500/15 bg-[#18102b] p-2">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#c4b5fd]">
              <Calendar className="h-3 w-3 text-[#e879f9]" />
              <span>{isDateRange ? "Khoảng ngày" : "Theo ngày"}</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => applyQuickDate(0)}
                className="rounded border border-purple-500/20 bg-[#22173a] px-1.5 py-0.5 text-[10px] font-medium text-[#d8b4fe] transition hover:border-[#d946ef]/50 hover:text-white"
              >
                Hôm nay
              </button>
              <button
                type="button"
                onClick={() => applyQuickDate(1)}
                className="rounded border border-purple-500/20 bg-[#22173a] px-1.5 py-0.5 text-[10px] font-medium text-[#d8b4fe] transition hover:border-[#d946ef]/50 hover:text-white"
              >
                Hôm qua
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsDateRange((prev) => {
                    const next = !prev;
                    if (!next && dateFrom) {
                      setDateTo(dateFrom);
                    } else if (next && dateFrom && !dateTo) {
                      setDateTo(dateFrom);
                    }
                    return next;
                  });
                }}
                title={
                  isDateRange
                    ? "Chuyển về chọn 1 ngày"
                    : "Mở rộng chọn khoảng Từ ngày – Đến ngày"
                }
                className={`rounded border px-1.5 py-0.5 text-[10px] font-medium transition ${
                  isDateRange
                    ? "border-[#e879f9]/60 bg-[#b545f0]/25 text-[#fdf4ff]"
                    : "border-purple-500/20 bg-[#22173a] text-[#a79bc8] hover:text-white"
                }`}
              >
                Từ–Đến
              </button>
              {hasDateFilter && (
                <button
                  type="button"
                  title="Xóa ngày đã chọn"
                  onClick={clearDateFilter}
                  className="rounded p-0.5 text-[#a79bc8] transition hover:bg-[#2e2246] hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {isDateRange ? (
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="date"
                aria-label="Từ ngày"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full min-w-0 rounded-md border border-purple-500/25 bg-[#120d1d] px-2 py-1 text-[11px] text-[#ede9fe] outline-none transition focus:border-[#d946ef] [color-scheme:dark]"
              />
              <input
                type="date"
                aria-label="Đến ngày"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full min-w-0 rounded-md border border-purple-500/25 bg-[#120d1d] px-2 py-1 text-[11px] text-[#ede9fe] outline-none transition focus:border-[#d946ef] [color-scheme:dark]"
              />
            </div>
          ) : (
            <input
              type="date"
              aria-label="Chọn ngày"
              value={dateFrom}
              onChange={(e) => {
                const val = e.target.value;
                setDateFrom(val);
                setDateTo(val);
              }}
              className="w-full rounded-md border border-purple-500/25 bg-[#120d1d] px-2 py-1 text-[11px] text-[#ede9fe] outline-none transition focus:border-[#d946ef] [color-scheme:dark]"
            />
          )}

          {hasAnyFilter && (
            <div className="flex justify-end pt-0.5">
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-[10px] font-medium text-[#e879f9] transition hover:text-white hover:underline"
              >
                Xóa bộ lọc
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Results Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2.5">
        {!hasActiveCriteria ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-purple-500/25 bg-[#1b1230] text-[#c4b5fd]">
              <Search className="h-4 w-4" />
            </div>
            <p className="text-xs font-medium text-[#ede9fe]">
              Tìm nhanh trong lịch sử trò chuyện
            </p>
            <p className="text-[11px] leading-relaxed text-[#8e82b5]">
              Nhập từ khóa hoặc chọn bộ lọc Ảnh, Tệp, Liên kết, Người gửi, Ngày ở trên.
            </p>
          </div>
        ) : isSearching ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[#c4b5fd]">
            <Loader2 className="h-5 w-5 animate-spin text-[#e879f9]" />
            <span>Đang tìm tin nhắn...</span>
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            {error}
          </div>
        ) : hasSearched && itemsCount === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="text-xs font-semibold text-[#ede9fe]">
              Không tìm thấy kết quả
            </p>
            <p className="text-[11px] text-[#8e82b5]">
              Thử đổi từ khóa hoặc bỏ bớt bộ lọc để tìm rộng hơn.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[#a79bc8]">
              <span>{total.toLocaleString("vi-VN")} kết quả</span>
              {itemsCount < total && (
                <span>
                  Đang hiện {itemsCount}/{total}
                </span>
              )}
            </div>

            {props.mode === "server" &&
              serverItems.map((item) => {
                const authorName =
                  item.author.display_name || item.author.username;
                const imageAttachments = item.attachments.filter((a) =>
                  a.content_type.startsWith("image/"),
                );
                const fileAttachments = item.attachments.filter(
                  (a) => !a.content_type.startsWith("image/"),
                );
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={jumpingMessageId === item.id}
                    onClick={() => void handleServerItemJump(item)}
                    className="group w-full rounded-xl border border-purple-500/15 bg-[#1b1230] p-2.5 text-left transition hover:border-[#d946ef]/50 hover:bg-[#22173a] disabled:opacity-70"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Avatar
                          name={authorName}
                          avatarUrl={item.author.avatar_url}
                          size="xs"
                        />
                        <span className="truncate text-xs font-semibold text-white">
                          {authorName}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[#2a1e47] px-1.5 py-0.5 text-[10px] font-medium text-[#d8b4fe]">
                          <Hash className="h-2.5 w-2.5" />
                          {item.channel_name}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded bg-[#b545f0]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#f0abfc] transition ${
                          jumpingMessageId === item.id
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        {jumpingMessageId === item.id ? "Đang mở..." : "Nhảy tới"}
                      </span>
                    </div>

                    <div
                      title={formatFullDateTime(item.created_at)}
                      className="mt-1 text-[10px] text-[#8e82b5]"
                    >
                      {formatMessageTimestamp(item.created_at)}
                    </div>

                    {item.content.trim() && (
                      <p className="mt-1.5 break-words text-xs leading-relaxed text-[#e2dcf5]">
                        {renderHighlightedText(
                          item.content,
                          activeQueryForHighlight,
                        )}
                      </p>
                    )}

                    {imageAttachments.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {imageAttachments.slice(0, 3).map((img) => (
                          <img
                            key={img.id}
                            src={img.url}
                            alt={img.filename}
                            loading="lazy"
                            className="h-12 w-12 rounded-lg border border-purple-500/25 object-cover"
                          />
                        ))}
                        {imageAttachments.length > 3 && (
                          <span className="flex h-12 w-12 items-center justify-center rounded-lg border border-purple-500/25 bg-[#140d24] text-[11px] font-semibold text-[#c4b5fd]">
                            +{imageAttachments.length - 3}
                          </span>
                        )}
                      </div>
                    )}

                    {fileAttachments.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {fileAttachments.slice(0, 2).map((file) => (
                          <span
                            key={file.id}
                            className="inline-flex max-w-full items-center gap-1 rounded-md border border-purple-500/20 bg-[#140d24] px-2 py-0.5 text-[10px] text-[#c4b5fd]"
                          >
                            <Paperclip className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{file.filename}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}

            {props.mode === "dm" &&
              dmItems.map((item) => {
                const fallbackAuthor = participantById.get(item.sender_id);
                const authorName =
                  item.author?.display_name ||
                  item.author?.username ||
                  fallbackAuthor?.display_name ||
                  fallbackAuthor?.username ||
                  "Người dùng";
                const authorAvatar =
                  item.author?.avatar_url ??
                  fallbackAuthor?.avatar_url ??
                  null;

                const imageAttachments = item.attachments.filter((a) =>
                  a.content_type.startsWith("image/"),
                );
                const legacyImageUrl =
                  imageAttachments.length === 0 &&
                  item.attachment_url &&
                  item.attachment_type?.startsWith("image/")
                    ? item.attachment_url
                    : null;
                const fileAttachments = item.attachments.filter(
                  (a) => !a.content_type.startsWith("image/"),
                );
                const legacyFileName =
                  fileAttachments.length === 0 &&
                  !legacyImageUrl &&
                  item.attachment_url
                    ? item.attachment_name || "Tệp đính kèm"
                    : null;

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={jumpingMessageId === item.id}
                    onClick={() => void handleDmItemJump(item)}
                    className="group w-full rounded-xl border border-purple-500/15 bg-[#1b1230] p-2.5 text-left transition hover:border-[#d946ef]/50 hover:bg-[#22173a] disabled:opacity-70"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Avatar
                          name={authorName}
                          avatarUrl={authorAvatar}
                          size="xs"
                        />
                        <span className="truncate text-xs font-semibold text-white">
                          {authorName}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded bg-[#b545f0]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#f0abfc] transition ${
                          jumpingMessageId === item.id
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        {jumpingMessageId === item.id ? "Đang mở..." : "Nhảy tới"}
                      </span>
                    </div>

                    <div
                      title={formatFullDateTime(item.created_at)}
                      className="mt-1 text-[10px] text-[#8e82b5]"
                    >
                      {formatMessageTimestamp(item.created_at)}
                    </div>

                    {item.content.trim() && (
                      <p className="mt-1.5 break-words text-xs leading-relaxed text-[#e2dcf5]">
                        {renderHighlightedText(
                          item.content,
                          activeQueryForHighlight,
                        )}
                      </p>
                    )}

                    {(imageAttachments.length > 0 || legacyImageUrl) && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {imageAttachments.slice(0, 3).map((img) => (
                          <img
                            key={img.id}
                            src={img.url}
                            alt={img.filename}
                            loading="lazy"
                            className="h-12 w-12 rounded-lg border border-purple-500/25 object-cover"
                          />
                        ))}
                        {legacyImageUrl && (
                          <img
                            src={legacyImageUrl}
                            alt={item.attachment_name ?? "Ảnh đính kèm"}
                            loading="lazy"
                            className="h-12 w-12 rounded-lg border border-purple-500/25 object-cover"
                          />
                        )}
                        {imageAttachments.length > 3 && (
                          <span className="flex h-12 w-12 items-center justify-center rounded-lg border border-purple-500/25 bg-[#140d24] text-[11px] font-semibold text-[#c4b5fd]">
                            +{imageAttachments.length - 3}
                          </span>
                        )}
                      </div>
                    )}

                    {(fileAttachments.length > 0 || legacyFileName) && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {fileAttachments.slice(0, 2).map((file) => (
                          <span
                            key={file.id}
                            className="inline-flex max-w-full items-center gap-1 rounded-md border border-purple-500/20 bg-[#140d24] px-2 py-0.5 text-[10px] text-[#c4b5fd]"
                          >
                            <Paperclip className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{file.filename}</span>
                          </span>
                        ))}
                        {legacyFileName && (
                          <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-purple-500/20 bg-[#140d24] px-2 py-0.5 text-[10px] text-[#c4b5fd]">
                            <Paperclip className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{legacyFileName}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}

            {itemsCount < total && (
              <button
                type="button"
                disabled={isLoadingMore}
                onClick={() =>
                  void runSearch({ append: true, offset: itemsCount })
                }
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#1b1230] py-2 text-xs font-semibold text-[#e9d5ff] transition hover:border-[#d946ef]/60 hover:bg-[#251940] disabled:opacity-50"
              >
                {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{isLoadingMore ? "Đang tải..." : "Tải thêm"}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
