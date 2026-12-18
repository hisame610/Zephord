import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export interface LightboxImage {
  url: string;
  name?: string;
  senderName?: string;
  createdAt?: string;
}

interface ImageLightboxProps {
  images: LightboxImage[];
  initialIndex: number;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

function formatLightboxTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

export function ImageLightbox({
  images,
  initialIndex,
  onClose,
}: ImageLightboxProps) {
  const safeInitial =
    images.length > 0
      ? Math.min(Math.max(0, initialIndex), images.length - 1)
      : 0;

  const [currentIndex, setCurrentIndex] = useState(safeInitial);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(
    null,
  );
  const didPanRef = useRef(false);

  useEffect(() => {
    setCurrentIndex(safeInitial);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [safeInitial]);

  const currentImage = images[currentIndex];
  const total = images.length;

  const resetTransform = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const goPrev = useCallback(() => {
    if (total <= 1) return;
    setCurrentIndex((prev) => (prev - 1 + total) % total);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [total]);

  const goNext = useCallback(() => {
    if (total <= 1) return;
    setCurrentIndex((prev) => (prev + 1) % total);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [total]);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) => clampZoom(prev + ZOOM_STEP));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => {
      const next = clampZoom(prev - ZOOM_STEP);
      if (next <= 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        resetTransform();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, goPrev, goNext, handleZoomIn, handleZoomOut, resetTransform]);

  useEffect(() => {
    if (!isDragging) return;

    const handleWindowMouseMove = (e: MouseEvent) => {
      if (!dragStartRef.current) return;
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        didPanRef.current = true;
      }
      setPan({
        x: dragStartRef.current.panX + dx,
        y: dragStartRef.current.panY + dy,
      });
    };

    const handleWindowMouseUp = () => {
      dragStartRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleWindowMouseMove);
      window.removeEventListener("mouseup", handleWindowMouseUp);
    };
  }, [isDragging]);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
    setZoom((prev) => {
      const next = clampZoom(prev + delta);
      if (next <= 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  }, []);

  const handleDoubleClick = useCallback((e: React.MouseEvent<HTMLImageElement>) => {
    e.stopPropagation();
    setZoom((prev) => {
      if (prev > 1) {
        setPan({ x: 0, y: 0 });
        return 1;
      }
      return 2;
    });
  }, []);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLImageElement>) => {
      if (e.button !== 0 || zoom <= 1) return;
      e.preventDefault();
      didPanRef.current = false;
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: pan.x,
        panY: pan.y,
      };
      setIsDragging(true);
    },
    [zoom, pan.x, pan.y],
  );

  const handleDownload = useCallback(async () => {
    if (!currentImage || isDownloading) return;
    setIsDownloading(true);
    const filename = currentImage.name || "zephord-image";
    try {
      const response = await fetch(currentImage.url, { mode: "cors" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    } catch {
      // Fallback: mở tab mới nếu CORS chặn tải blob
      window.open(currentImage.url, "_blank", "noopener,noreferrer");
    } finally {
      setIsDownloading(false);
    }
  }, [currentImage, isDownloading]);

  if (!currentImage || typeof document === "undefined") return null;

  const formattedTime = formatLightboxTime(currentImage.createdAt);

  return createPortal(
    <div
      className="bg-black/90 fixed inset-0 z-[100] flex flex-col select-none"
      onClick={() => {
        if (didPanRef.current) {
          didPanRef.current = false;
          return;
        }
        onClose();
      }}
    >
      {/* Thanh trên cùng */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#2e2246] bg-[#130c22] px-4 text-[#ede9fe]"
      >
        {/* Thông tin người gửi + thời gian + bộ đếm */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-white">
                {currentImage.senderName || "Ảnh đính kèm"}
              </span>
              {formattedTime && (
                <span className="shrink-0 text-xs text-[#a79bc8]">
                  {formattedTime}
                </span>
              )}
            </div>
            {currentImage.name && (
              <div className="truncate text-[11px] text-[#9a8ec2]">
                {currentImage.name}
              </div>
            )}
          </div>

          <span className="shrink-0 rounded-full border border-[#d946ef]/40 bg-[#d946ef]/15 px-2.5 py-0.5 text-xs font-semibold text-[#f5d0fe]">
            {currentIndex + 1} / {total}
          </span>
        </div>

        {/* Các nút điều khiển bên phải */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={zoom <= MIN_ZOOM}
            title="Thu nhỏ (-)"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2e2246] bg-[#1b1230] text-[#ede9fe] transition hover:border-[#d946ef]/60 hover:bg-[#2a1d47] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ZoomOut className="h-4 w-4" />
          </button>

          <span className="min-w-[48px] text-center text-xs font-semibold text-[#e9d5ff]">
            {Math.round(zoom * 100)}%
          </span>

          <button
            type="button"
            onClick={handleZoomIn}
            disabled={zoom >= MAX_ZOOM}
            title="Phóng to (+)"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2e2246] bg-[#1b1230] text-[#ede9fe] transition hover:border-[#d946ef]/60 hover:bg-[#2a1d47] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ZoomIn className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={resetTransform}
            disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
            title="Đặt lại (100%)"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2e2246] bg-[#1b1230] px-2.5 text-xs font-medium text-[#ede9fe] transition hover:border-[#d946ef]/60 hover:bg-[#2a1d47] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">100%</span>
          </button>

          <div className="mx-1 h-5 w-px bg-[#2e2246]" />

          <button
            type="button"
            onClick={() => void handleDownload()}
            disabled={isDownloading}
            title="Tải về"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#d946ef]/40 bg-[#d946ef]/20 px-2.5 text-xs font-semibold text-[#f5d0fe] transition hover:border-[#e879f9] hover:bg-[#d946ef]/35 hover:text-white disabled:opacity-60"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Tải về</span>
          </button>

          <a
            href={currentImage.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Mở ảnh gốc"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#2e2246] bg-[#1b1230] px-2.5 text-xs font-medium text-[#ede9fe] transition hover:border-[#a855f7]/70 hover:bg-[#2a1d47] hover:text-white"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Mở ảnh gốc</span>
          </a>

          <button
            type="button"
            onClick={onClose}
            title="Đóng (Esc)"
            className="ml-1 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2e2246] bg-[#1b1230] text-[#c4b5fd] transition hover:border-rose-500/60 hover:bg-rose-500/20 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Khu vực ảnh ở giữa */}
      <div
        onWheel={handleWheel}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 sm:p-8"
      >
        {total > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            title="Ảnh trước (←)"
            className="absolute left-3 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-[#a855f7]/40 bg-[#18102b]/90 text-[#ede9fe] shadow-lg transition hover:border-[#e879f9] hover:bg-[#2a1d47] hover:text-white sm:left-5"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        <img
          key={currentImage.url}
          src={currentImage.url}
          alt={currentImage.name || "Ảnh đính kèm"}
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={handleDoubleClick}
          onMouseDown={handleMouseDown}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transition: isDragging ? "none" : "transform 140ms ease-out",
            cursor: zoom > 1 ? (isDragging ? "grabbing" : "grab") : "zoom-in",
          }}
          className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
        />

        {total > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            title="Ảnh tiếp theo (→)"
            className="absolute right-3 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-[#a855f7]/40 bg-[#18102b]/90 text-[#ede9fe] shadow-lg transition hover:border-[#e879f9] hover:bg-[#2a1d47] hover:text-white sm:right-5"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
