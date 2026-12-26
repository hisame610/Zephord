import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import { ChevronDown, ChevronUp, History, Loader2 } from "lucide-react";

export interface UseMessageScrollAnchorOptions {
  channelId: string | null;
  hasActiveChannel: boolean;
  messages: ReadonlyArray<{ id: string }>;
  isOwnLastMessage: boolean;
  hasNewer: boolean;
  isLoadingNewer: boolean;
  hasActiveJumpTarget: boolean;
  gamingMode: boolean;
  layoutKey?: unknown;
  onLoadNewer: () => void;
}

export function useMessageScrollAnchor({
  channelId,
  hasActiveChannel,
  messages,
  isOwnLastMessage,
  hasNewer,
  isLoadingNewer,
  hasActiveJumpTarget,
  gamingMode,
  layoutKey,
  onLoadNewer,
}: UseMessageScrollAnchorOptions) {
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [scrolledNewCount, setScrolledNewCount] = useState(0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollContentRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const isScrolledUpRef = useRef(false);
  const programmaticScrollUntilRef = useRef(0);
  const lastScrollMetricsRef = useRef({ top: 0, height: 0, clientHeight: 0 });
  const pendingScrollAdjustRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);
  const prevChannelIdRef = useRef<string | null>(channelId);
  const prevLastMessageIdRef = useRef<string | null>(null);
  const prevHasNewerRef = useRef(false);

  const markAtBottom = useCallback(() => {
    programmaticScrollUntilRef.current = 0;
    isNearBottomRef.current = true;
    isScrolledUpRef.current = false;
    setIsScrolledUp((prev) => (prev ? false : prev));
    setScrolledNewCount((prev) => (prev !== 0 ? 0 : prev));
  }, []);

  const cancelProgrammaticScroll = useCallback(() => {
    programmaticScrollUntilRef.current = 0;
  }, []);

  const scrollToBottom = useCallback((smooth: boolean) => {
    isNearBottomRef.current = true;
    isScrolledUpRef.current = false;
    setIsScrolledUp((prev) => (prev ? false : prev));
    setScrolledNewCount((prev) => (prev !== 0 ? 0 : prev));
    const el = scrollContainerRef.current;
    if (!el) return;
    if (smooth) {
      programmaticScrollUntilRef.current = performance.now() + 1200;
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      programmaticScrollUntilRef.current = 0;
      el.scrollTop = el.scrollHeight;
    }
    lastScrollMetricsRef.current = {
      top: el.scrollTop,
      height: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
  }, []);

  const capturePrependAnchor = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      pendingScrollAdjustRef.current = {
        prevScrollHeight: el.scrollHeight,
        prevScrollTop: el.scrollTop,
      };
    }
  }, []);

  useEffect(() => {
    programmaticScrollUntilRef.current = 0;
    isNearBottomRef.current = true;
    isScrolledUpRef.current = false;
    lastScrollMetricsRef.current = { top: 0, height: 0, clientHeight: 0 };
    pendingScrollAdjustRef.current = null;
    prevLastMessageIdRef.current = null;
    prevHasNewerRef.current = false;
    setIsScrolledUp(false);
    setScrolledNewCount(0);
  }, [channelId]);

  useLayoutEffect(() => {
    const pending = pendingScrollAdjustRef.current;
    const el = scrollContainerRef.current;
    if (!pending || !el) return;
    const diff = el.scrollHeight - pending.prevScrollHeight;
    if (diff > 0) {
      el.scrollTop = pending.prevScrollTop + diff;
    }
    pendingScrollAdjustRef.current = null;
  }, [messages]);

  useEffect(() => {
    const channelChanged = prevChannelIdRef.current !== channelId;
    if (channelChanged) {
      prevChannelIdRef.current = channelId;
      prevLastMessageIdRef.current = null;
      prevHasNewerRef.current = false;
      pendingScrollAdjustRef.current = null;
      markAtBottom();
    }

    const wasDetached = prevHasNewerRef.current;
    prevHasNewerRef.current = hasNewer;

    if (wasDetached && !hasNewer && !hasActiveJumpTarget) {
      const el = scrollContainerRef.current;
      if (el) {
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (dist <= 80) {
          markAtBottom();
        } else if (dist > 360) {
          isNearBottomRef.current = false;
          isScrolledUpRef.current = true;
          setIsScrolledUp((prev) => (prev ? prev : true));
        }
      }
    }

    const lastId = messages[messages.length - 1]?.id ?? null;
    if (lastId && lastId !== prevLastMessageIdRef.current) {
      if (!hasNewer && !wasDetached && !hasActiveJumpTarget) {
        const isInitialLoad = prevLastMessageIdRef.current === null;
        if (isInitialLoad || isNearBottomRef.current || isOwnLastMessage) {
          scrollToBottom(!isInitialLoad && !channelChanged && !gamingMode);
        } else if (isScrolledUpRef.current) {
          const prevIdx = messages.findIndex(
            (m) => m.id === prevLastMessageIdRef.current,
          );
          const addedCount = prevIdx >= 0 ? messages.length - 1 - prevIdx : 1;
          setScrolledNewCount((prev) => prev + Math.max(1, addedCount));
        }
      }
    }
    prevLastMessageIdRef.current = lastId;
  }, [
    channelId,
    messages,
    isOwnLastMessage,
    gamingMode,
    hasNewer,
    hasActiveJumpTarget,
    markAtBottom,
    scrollToBottom,
  ]);

  const pinToBottomIfAnchored = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el || !isNearBottomRef.current || hasNewer || hasActiveJumpTarget) {
      return;
    }
    if (performance.now() < programmaticScrollUntilRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastScrollMetricsRef.current = {
      top: el.scrollTop,
      height: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
    isScrolledUpRef.current = false;
    setIsScrolledUp((prev) => (prev ? false : prev));
    setScrolledNewCount((prev) => (prev !== 0 ? 0 : prev));
  }, [hasNewer, hasActiveJumpTarget]);

  useLayoutEffect(() => {
    programmaticScrollUntilRef.current = 0;
    pinToBottomIfAnchored();
    const raf = window.requestAnimationFrame(pinToBottomIfAnchored);
    return () => window.cancelAnimationFrame(raf);
  }, [gamingMode, channelId, hasActiveChannel, pinToBottomIfAnchored]);

  const hasMessages = messages.length > 0;
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      pinToBottomIfAnchored();
    });
    observer.observe(container);
    if (scrollContentRef.current) {
      observer.observe(scrollContentRef.current);
    }
    return () => observer.disconnect();
  }, [
    hasActiveChannel,
    channelId,
    hasMessages,
    layoutKey,
    pinToBottomIfAnchored,
  ]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    const sentinel = messagesEndRef.current;
    if (
      !container ||
      !sentinel ||
      hasNewer ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        const dist =
          container.scrollHeight -
          container.scrollTop -
          container.clientHeight;
        if (dist <= 96) {
          markAtBottom();
        }
      },
      { root: container, rootMargin: "0px 0px 64px 0px", threshold: 0 },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [hasActiveChannel, channelId, hasNewer, messages.length, markAtBottom]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const prev = lastScrollMetricsRef.current;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;

    if (
      programmaticScrollUntilRef.current > 0 &&
      el.scrollTop < prev.top - 2 &&
      el.scrollHeight === prev.height &&
      el.clientHeight === prev.clientHeight
    ) {
      programmaticScrollUntilRef.current = 0;
    }

    if (hasNewer) {
      lastScrollMetricsRef.current = {
        top: el.scrollTop,
        height: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
      isNearBottomRef.current = false;
      if (channelId && !isLoadingNewer && distFromBottom < 160) {
        onLoadNewer();
      }
      return;
    }

    if (distFromBottom <= 80) {
      lastScrollMetricsRef.current = {
        top: el.scrollTop,
        height: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
      markAtBottom();
      return;
    }

    const sizeChanged =
      el.scrollHeight !== prev.height || el.clientHeight !== prev.clientHeight;
    if (
      isNearBottomRef.current &&
      sizeChanged &&
      el.scrollTop >= prev.top - 2
    ) {
      if (performance.now() < programmaticScrollUntilRef.current) {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      } else {
        el.scrollTop = el.scrollHeight;
      }
      lastScrollMetricsRef.current = {
        top: el.scrollTop,
        height: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
      isScrolledUpRef.current = false;
      setIsScrolledUp((prevState) => (prevState ? false : prevState));
      setScrolledNewCount((prevCount) => (prevCount !== 0 ? 0 : prevCount));
      return;
    }

    lastScrollMetricsRef.current = {
      top: el.scrollTop,
      height: el.scrollHeight,
      clientHeight: el.clientHeight,
    };

    if (performance.now() < programmaticScrollUntilRef.current) {
      return;
    }

    isNearBottomRef.current = false;
    if (distFromBottom > 360) {
      isScrolledUpRef.current = true;
      setIsScrolledUp((prevState) => (prevState ? prevState : true));
    }
  }, [hasNewer, channelId, isLoadingNewer, onLoadNewer, markAtBottom]);

  const handleWheel = useCallback((e: WheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0) {
      programmaticScrollUntilRef.current = 0;
    }
  }, []);

  return {
    isScrolledUp,
    scrolledNewCount,
    scrollContainerRef,
    scrollContentRef,
    messagesEndRef,
    scrollToBottom,
    cancelProgrammaticScroll,
    capturePrependAnchor,
    handleScroll,
    handleWheel,
  };
}

export interface LoadOlderPillProps {
  loading?: boolean;
  isGamingMode: boolean;
  onClick: () => void;
}

export function LoadOlderPill({
  loading = false,
  isGamingMode,
  onClick,
}: LoadOlderPillProps) {
  const surfaceClass = isGamingMode
    ? "border-purple-400/40 bg-[#160f26] text-[#ede9fe] hover:border-fuchsia-400/65 hover:bg-[#1f1636]"
    : "border-purple-400/35 bg-[#160f26]/95 text-[#ede9fe] shadow-[0_8px_20px_rgba(15,10,28,0.55)] hover:border-fuchsia-400/65 hover:bg-[#211738]/95 hover:text-white transition-all duration-200 ease-out";

  return (
    <button
      type="button"
      disabled={loading}
      onClick={onClick}
      className={`mx-auto inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium disabled:cursor-wait disabled:opacity-80 ${surfaceClass}`}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-purple-300" />
      ) : (
        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-purple-300" />
      )}
      <span className="font-semibold">
        {loading ? "Đang tải..." : "Tải tin nhắn cũ hơn"}
      </span>
    </button>
  );
}

export interface JumpToPresentPillProps {
  visible: boolean;
  isDetached: boolean;
  newCount: number;
  loading?: boolean;
  isGamingMode: boolean;
  onClick: () => void;
}

export function JumpToPresentPill({
  visible,
  isDetached,
  newCount,
  loading = false,
  isGamingMode,
  onClick,
}: JumpToPresentPillProps) {
  if (!visible) {
    return null;
  }

  const formattedCount = newCount > 99 ? "99+" : String(newCount);

  const surfaceClass = isDetached
    ? isGamingMode
      ? "border-fuchsia-400/60 bg-[#1b1130] text-[#f5f3ff]"
      : "border-fuchsia-400/55 bg-[#1b1130]/95 text-[#f5f3ff] shadow-[0_8px_24px_rgba(168,85,247,0.28)] hover:border-fuchsia-300/80 hover:bg-[#23163d]/95"
    : isGamingMode
      ? "border-purple-400/40 bg-[#160f26] text-[#ede9fe] hover:border-fuchsia-400/65 hover:bg-[#1f1636]"
      : "border-purple-400/35 bg-[#160f26]/95 text-[#ede9fe] shadow-[0_8px_20px_rgba(15,10,28,0.55)] hover:border-fuchsia-400/65 hover:bg-[#211738]/95 hover:text-white";

  const motionClass = isGamingMode
    ? ""
    : "transition-colors duration-150 ease-out";

  return (
    <button
      type="button"
      disabled={loading}
      onClick={onClick}
      className={`absolute bottom-4 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-2 rounded-full border text-xs font-medium disabled:cursor-wait disabled:opacity-80 ${
        isDetached ? "py-1.5 pl-3 pr-1.5" : "px-3.5 py-1.5"
      } ${surfaceClass} ${motionClass}`}
    >
      {isDetached ? (
        <>
          <History className="h-3.5 w-3.5 shrink-0 text-fuchsia-300" />
          <span className="font-medium text-[#e9d5ff]">Đang xem tin cũ</span>
          {newCount > 0 && (
            <span
              className={`rounded-full border border-pink-400/45 bg-pink-500/25 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-pink-100 ${
                isGamingMode ? "" : "shadow-[0_0_10px_rgba(236,72,153,0.35)]"
              }`}
            >
              +{formattedCount}
            </span>
          )}
          <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-purple-500/40 to-fuchsia-500/40 px-2.5 py-0.5 font-semibold text-white">
            <span>Về hiện tại</span>
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-fuchsia-200" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-fuchsia-200" />
            )}
          </span>
        </>
      ) : (
        <>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-purple-300" />
          <span className="font-semibold">Mới nhất</span>
          {newCount > 0 && (
            <span
              className={`rounded-full border border-pink-400/45 bg-pink-500/25 px-2 py-0.5 text-[11px] font-semibold leading-none text-pink-100 ${
                isGamingMode ? "" : "shadow-[0_0_12px_rgba(236,72,153,0.4)]"
              }`}
            >
              +{formattedCount} tin mới
            </span>
          )}
        </>
      )}
    </button>
  );
}
