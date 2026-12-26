import { useEffect, useRef, useState } from "react";

const ZEPHORD_COL_RESIZE_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 4v16M8 12H3m0 0 3-3m-3 3 3 3m10-3h5m0 0-3-3m3 3-3 3" fill="none" stroke="#120a1f" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 4v16" fill="none" stroke="#f0abfc" stroke-width="2" stroke-linecap="round"/><path d="M8 12H3m0 0 3-3m-3 3 3 3m10-3h5m0 0-3-3m3 3-3 3" fill="none" stroke="#c026d3" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M7.5 12H4m0 0 2-2m-2 2 2 2m10.5-2H20m0 0-2-2m2 2-2 2" fill="none" stroke="#f0abfc" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
);

const ZEPHORD_COL_RESIZE_CURSOR = `url("data:image/svg+xml,${ZEPHORD_COL_RESIZE_SVG}") 12 12, col-resize`;

interface ResizeHandleProps {
  /** Edge of the panel where the handle sits: "right" for left sidebars, "left" for right panels. */
  edge: "left" | "right";
  width: number;
  onResize: (nextWidth: number, persist: boolean) => void;
  onReset: () => void;
}

/**
 * Thin Discord-style column resize handle using Pointer Events (WebView2-safe).
 */
export function ResizeHandle({
  edge,
  width,
  onResize,
  onReset,
}: ResizeHandleProps) {
  const [isDragging, setIsDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    cleanupRef.current?.();

    const target = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Ignore if capture is unsupported
    }

    const startX = e.clientX;
    const startWidth = width;
    let latestWidth = startWidth;

    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    document.body.style.cursor = ZEPHORD_COL_RESIZE_CURSOR;
    setIsDragging(true);

    const computeWidth = (clientX: number) => {
      const delta = edge === "right" ? clientX - startX : startX - clientX;
      return startWidth + delta;
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      latestWidth = computeWidth(moveEvent.clientX);
      onResize(latestWidth, false);
    };

    const finishDrag = (commit: boolean, endEvent?: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      try {
        if (target.hasPointerCapture?.(pointerId)) {
          target.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore
      }
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = "";
      setIsDragging(false);
      cleanupRef.current = null;

      if (commit) {
        const finalWidth = endEvent
          ? computeWidth(endEvent.clientX)
          : latestWidth;
        onResize(finalWidth, true);
      }
    };

    const onPointerUp = (upEvent: PointerEvent) => finishDrag(true, upEvent);
    const onPointerCancel = () => finishDrag(true);

    cleanupRef.current = () => finishDrag(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Thay đổi kích thước khung"
      title="Kéo để thay đổi kích thước (nháy đúp để đặt lại)"
      onPointerDown={handlePointerDown}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onReset();
      }}
      style={{ cursor: ZEPHORD_COL_RESIZE_CURSOR }}
      className={`group absolute top-0 bottom-0 z-30 flex w-2 items-center justify-center touch-none ${
        edge === "right" ? "-right-1" : "-left-1"
      }`}
    >
      <div
        className={`h-full w-[2px] transition-colors duration-150 ${
          isDragging
            ? "bg-[#e879f9] shadow-[0_0_8px_rgba(232,121,249,0.75)]"
            : "bg-transparent group-hover:bg-[#d946ef]/80"
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute h-8 w-1 rounded-full transition-opacity duration-150 ${
          isDragging
            ? "bg-[#f0abfc] opacity-100 shadow-[0_0_8px_rgba(232,121,249,0.9)]"
            : "bg-[#e879f9]/90 opacity-0 group-hover:opacity-100"
        }`}
      />
    </div>
  );
}
