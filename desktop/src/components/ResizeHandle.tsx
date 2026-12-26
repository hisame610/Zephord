import { useEffect, useRef, useState } from "react";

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
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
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
      document.body.style.cursor = prevCursor;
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
      className={`group absolute top-0 bottom-0 z-30 w-1.5 cursor-col-resize touch-none ${
        edge === "right" ? "-right-[3px]" : "-left-[3px]"
      }`}
    >
      <div
        className={`mx-auto h-full w-[2px] transition-colors duration-150 ${
          isDragging
            ? "bg-[#e879f9] shadow-[0_0_8px_rgba(232,121,249,0.75)]"
            : "bg-transparent group-hover:bg-[#d946ef]/80"
        }`}
      />
    </div>
  );
}
