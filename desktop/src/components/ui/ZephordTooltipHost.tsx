import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface ActiveTooltip {
  target: HTMLElement;
  text: string;
}

interface TooltipCoords {
  top: number;
  left: number;
  placement: "top" | "bottom";
  arrowLeft: number;
}

const TOOLTIP_SELECTOR = "[title], [data-zp-tooltip]";
const HOVER_DELAY_MS = 220;
const WARM_DELAY_MS = 40;
const WARM_WINDOW_MS = 350;
const VIEWPORT_MARGIN = 10;
const TARGET_GAP = 8;

function syncTargetTooltipText(el: HTMLElement): string {
  const rawTitle = el.getAttribute("title");
  if (rawTitle !== null) {
    const trimmed = rawTitle.trim();
    el.removeAttribute("title");
    if (trimmed.length > 0) {
      el.setAttribute("data-zp-tooltip", trimmed);
      if (!el.hasAttribute("aria-label")) {
        el.setAttribute("aria-label", trimmed);
      }
      return trimmed;
    }
    el.removeAttribute("data-zp-tooltip");
    return "";
  }
  return el.getAttribute("data-zp-tooltip")?.trim() ?? "";
}

function resolveTooltipTarget(raw: EventTarget | null): HTMLElement | null {
  if (!(raw instanceof Element)) return null;
  if (raw.tagName === "IFRAME") return null;
  const match = raw.closest(TOOLTIP_SELECTOR);
  if (!(match instanceof HTMLElement)) return null;
  if (match.tagName === "IFRAME") return null;
  if (match.closest('[data-zp-tooltip-ignore="true"]')) return null;
  return match;
}

export function ZephordTooltipHost() {
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const pendingTargetRef = useRef<HTMLElement | null>(null);
  const activeTargetRef = useRef<HTMLElement | null>(null);
  const lastClosedAtRef = useRef<number>(0);

  useEffect(() => {
    activeTargetRef.current = active?.target ?? null;
  }, [active]);

  useEffect(() => {
    const clearPendingTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pendingTargetRef.current = null;
    };

    const hideTooltip = () => {
      clearPendingTimer();
      setActive((prev) => {
        if (prev !== null) {
          lastClosedAtRef.current = Date.now();
        }
        return null;
      });
      setCoords(null);
    };

    const scheduleShow = (target: HTMLElement) => {
      const text = syncTargetTooltipText(target);
      if (!text) {
        if (activeTargetRef.current === target) {
          hideTooltip();
        }
        return;
      }

      if (activeTargetRef.current === target) {
        setActive((prev) => (prev && prev.text === text ? prev : { target, text }));
        return;
      }

      if (pendingTargetRef.current === target && timerRef.current !== null) {
        return;
      }

      clearPendingTimer();
      pendingTargetRef.current = target;

      const isWarm =
        activeTargetRef.current !== null ||
        Date.now() - lastClosedAtRef.current <= WARM_WINDOW_MS;
      const delay = isWarm ? WARM_DELAY_MS : HOVER_DELAY_MS;

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        pendingTargetRef.current = null;
        if (!target.isConnected) {
          hideTooltip();
          return;
        }
        const latestText = syncTargetTooltipText(target);
        if (!latestText) {
          hideTooltip();
          return;
        }
        setCoords(null);
        setActive({ target, text: latestText });
      }, delay);
    };

    const isTargetInvalid = (el: HTMLElement) =>
      !el.isConnected ||
      (el as HTMLButtonElement).disabled === true ||
      el.getAttribute("aria-disabled") === "true";

    const handlePointerOver = (e: PointerEvent) => {
      const target = resolveTooltipTarget(e.target);
      if (!target || isTargetInvalid(target)) return;
      scheduleShow(target);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const current = pendingTargetRef.current ?? activeTargetRef.current;
      if (!current) return;
      if (
        isTargetInvalid(current) ||
        !(e.target instanceof Node && current.contains(e.target))
      ) {
        hideTooltip();
      }
    };

    const handlePointerOut = (e: PointerEvent) => {
      const current = pendingTargetRef.current ?? activeTargetRef.current;
      if (!current) return;
      const related = e.relatedTarget;
      if (related instanceof Node && current.contains(related)) {
        const deeperTarget = resolveTooltipTarget(related);
        if (!deeperTarget || deeperTarget === current) {
          return;
        }
      }
      hideTooltip();
    };

    const handleFocusIn = (e: FocusEvent) => {
      const target = resolveTooltipTarget(e.target);
      if (!target) return;
      scheduleShow(target);
    };

    const handleFocusOut = (e: FocusEvent) => {
      const current = pendingTargetRef.current ?? activeTargetRef.current;
      if (!current) return;
      const related = e.relatedTarget;
      if (related instanceof Node && current.contains(related)) {
        return;
      }
      hideTooltip();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        hideTooltip();
      }
    };

    document.addEventListener("pointerover", handlePointerOver, true);
    document.addEventListener("pointermove", handlePointerMove, true);
    document.addEventListener("pointerout", handlePointerOut, true);
    document.addEventListener("pointerdown", hideTooltip, true);
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("focusout", handleFocusOut, true);
    document.addEventListener("scroll", hideTooltip, true);
    document.addEventListener("wheel", hideTooltip, { passive: true, capture: true });
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", hideTooltip);

    return () => {
      clearPendingTimer();
      document.removeEventListener("pointerover", handlePointerOver, true);
      document.removeEventListener("pointermove", handlePointerMove, true);
      document.removeEventListener("pointerout", handlePointerOut, true);
      document.removeEventListener("pointerdown", hideTooltip, true);
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("focusout", handleFocusOut, true);
      document.removeEventListener("scroll", hideTooltip, true);
      document.removeEventListener("wheel", hideTooltip, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", hideTooltip);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const target = active.target;
    const checkTarget = () => {
      if (
        !target.isConnected ||
        (target as HTMLButtonElement).disabled === true ||
        target.getAttribute("aria-disabled") === "true"
      ) {
        setActive(null);
        setCoords(null);
      }
    };
    checkTarget();
    const observer = new MutationObserver(checkTarget);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-disabled"],
    });
    return () => observer.disconnect();
  }, [active]);

  useLayoutEffect(() => {
    if (!active) return;
    if (!active.target.isConnected) {
      setActive(null);
      setCoords(null);
      return;
    }

    const tipEl = tooltipRef.current;
    if (!tipEl) return;

    const targetRect = active.target.getBoundingClientRect();
    if (targetRect.width === 0 && targetRect.height === 0) {
      setActive(null);
      setCoords(null);
      return;
    }

    const tipRect = tipEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceAbove = targetRect.top - VIEWPORT_MARGIN;
    const spaceBelow = vh - targetRect.bottom - VIEWPORT_MARGIN;

    const fitsAbove = spaceAbove >= Math.max(48, tipRect.height + TARGET_GAP);
    const fitsBelow = spaceBelow >= Math.max(48, tipRect.height + TARGET_GAP);

    let placement: "top" | "bottom" = "top";
    if (!fitsAbove && (fitsBelow || spaceBelow > spaceAbove)) {
      placement = "bottom";
    }

    const rawTop =
      placement === "top"
        ? targetRect.top - TARGET_GAP - tipRect.height
        : targetRect.bottom + TARGET_GAP;

    const top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rawTop, vh - tipRect.height - VIEWPORT_MARGIN),
    );

    const targetCenterX = targetRect.left + targetRect.width / 2;
    const rawLeft = targetCenterX - tipRect.width / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rawLeft, vw - tipRect.width - VIEWPORT_MARGIN),
    );

    const arrowLeft = Math.max(
      12,
      Math.min(targetCenterX - left, tipRect.width - 12),
    );

    setCoords({ top, left, placement, arrowLeft });
  }, [active]);

  if (!active || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      ref={tooltipRef}
      role="tooltip"
      style={
        coords
          ? { top: coords.top, left: coords.left }
          : { top: -9999, left: -9999, visibility: "hidden" }
      }
      className="pointer-events-none fixed z-[10100] max-w-[260px] rounded-lg border border-purple-400/35 bg-[#160f26] px-2.5 py-1.5 text-[12px] leading-snug font-medium text-[#f5eeff] shadow-lg shadow-black/60"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-2 top-0 h-[1.5px] rounded-full bg-gradient-to-r from-purple-500 to-pink-500"
      />
      {coords && (
        <div
          aria-hidden="true"
          style={{ left: coords.arrowLeft - 4 }}
          className={
            coords.placement === "top"
              ? "absolute -bottom-[5px] h-2 w-2 rotate-45 border-r border-b border-purple-400/35 bg-[#160f26]"
              : "absolute -top-[5px] h-2 w-2 rotate-45 border-t border-l border-purple-400/35 bg-[#160f26]"
          }
        />
      )}
      <div className="flex items-start gap-1.5">
        <svg
          width="14"
          height="14"
          viewBox="0 0 64 64"
          aria-hidden="true"
          className="mt-[1px] h-[14px] w-[14px] shrink-0 rounded-[3.5px] ring-1 ring-purple-300/40"
        >
          <defs>
            <linearGradient id="zpTooltipBadge" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#8b3dff" />
              <stop offset="100%" stopColor="#d946ef" />
            </linearGradient>
          </defs>
          <rect width="64" height="64" rx="14" fill="url(#zpTooltipBadge)" />
          <text
            x="50%"
            y="55%"
            dominantBaseline="middle"
            textAnchor="middle"
            fill="#ffffff"
            fontFamily="Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
            fontSize="28"
            fontWeight="800"
            letterSpacing="1"
          >
            ZP
          </text>
        </svg>
        <span className="break-words">{active.text}</span>
      </div>
    </div>,
    document.body,
  );
}
