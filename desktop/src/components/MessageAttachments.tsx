import { useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  FileAudio,
  FileText,
  Film,
  Image as ImageIcon,
  X,
} from "lucide-react";
import { useGamingModeStore } from "../stores/gamingModeStore";
import type { Attachment } from "../types/api";

interface MessageAttachmentsProps {
  attachments: Attachment[];
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function MessageAttachments({ attachments }: MessageAttachmentsProps) {
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const isWindowBackgrounded = useGamingModeStore(
    (s) => s.isWindowBackgrounded,
  );
  const suspendBackgroundImages = gamingMode && isWindowBackgrounded;
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightbox(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightbox]);

  if (!attachments || attachments.length === 0) return null;

  return (
    <>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {attachments.map((att) => {
          const mime = att.content_type.toLowerCase();

          if (mime.startsWith("image/")) {
            if (suspendBackgroundImages) {
              return (
                <div
                  key={att.id}
                  className="flex h-20 w-52 items-center gap-2 rounded-lg border border-[#1e1f22] bg-[#1e1f22] px-3 text-xs text-[#9a8ec2]"
                >
                  <ImageIcon className="h-4 w-4 shrink-0 text-[#5865f2]" />
                  <span className="truncate">{att.filename}</span>
                </div>
              );
            }
            const isAnimatedGif = mime === "image/gif";
            if (gamingMode && isAnimatedGif && !revealedIds[att.id]) {
              return (
                <button
                  key={att.id}
                  type="button"
                  onClick={() =>
                    setRevealedIds((prev) => ({ ...prev, [att.id]: true }))
                  }
                  className="flex items-center gap-2 rounded-lg border border-[#1e1f22] bg-[#2b2d31] px-3 py-2 text-xs text-[#dbdee1] hover:bg-[#35373c]"
                >
                  <ImageIcon className="h-4 w-4 text-[#5865f2]" />
                  <span>
                    Gaming Mode: Bấm để phát GIF ({att.filename})
                  </span>
                </button>
              );
            }

            return (
              <button
                key={att.id}
                type="button"
                onClick={() => setLightbox(att)}
                className="group/img relative overflow-hidden rounded-lg border border-[#1e1f22] bg-[#1e1f22] text-left focus:outline-none"
                title={`Phóng to ${att.filename}`}
              >
                <img
                  src={att.url}
                  alt={att.filename}
                  loading="lazy"
                  decoding="async"
                  className="max-h-72 max-w-xs object-contain transition group-hover/img:brightness-95 sm:max-w-sm"
                />
              </button>
            );
          }

          if (mime.startsWith("video/")) {
            if (suspendBackgroundImages || (gamingMode && !revealedIds[att.id])) {
              return (
                <button
                  key={att.id}
                  type="button"
                  onClick={() =>
                    setRevealedIds((prev) => ({ ...prev, [att.id]: true }))
                  }
                  className="flex items-center gap-2 rounded-lg border border-[#1e1f22] bg-[#2b2d31] px-3 py-2 text-xs text-[#dbdee1] hover:bg-[#35373c]"
                >
                  <Film className="h-4 w-4 text-[#5865f2]" />
                  <span>
                    Gaming Mode: Bấm để tải Video ({att.filename},{" "}
                    {formatFileSize(att.size_bytes)})
                  </span>
                </button>
              );
            }

            return (
              <div
                key={att.id}
                className="overflow-hidden rounded-lg border border-[#1e1f22] bg-[#1e1f22]"
              >
                <video
                  src={att.url}
                  controls
                  preload="metadata"
                  className="max-h-72 max-w-xs sm:max-w-md"
                />
              </div>
            );
          }

          if (mime.startsWith("audio/")) {
            return (
              <div
                key={att.id}
                className="flex w-full max-w-sm flex-col gap-1.5 rounded-lg border border-[#1e1f22] bg-[#2b2d31] p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileAudio className="h-4 w-4 shrink-0 text-[#5865f2]" />
                    <span className="truncate text-xs font-medium text-white">
                      {att.filename}
                    </span>
                  </div>
                  <span className="shrink-0 text-[11px] text-[#949ba4]">
                    {formatFileSize(att.size_bytes)}
                  </span>
                </div>
                <audio
                  src={att.url}
                  controls
                  preload="metadata"
                  className="h-8 w-full"
                />
              </div>
            );
          }

          return (
            <div
              key={att.id}
              className="flex w-full max-w-sm items-center justify-between gap-3 rounded-lg border border-[#1e1f22] bg-[#2b2d31] px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1e1f22] text-[#5865f2]">
                  <FileText className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <a
                    href={att.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="block truncate text-xs font-semibold text-[#00a8fc] hover:underline"
                    title={att.filename}
                  >
                    {att.filename}
                  </a>
                  <div className="text-[11px] text-[#949ba4]">
                    {formatFileSize(att.size_bytes)}
                  </div>
                </div>
              </div>

              <a
                href={att.url}
                download={att.filename}
                target="_blank"
                rel="noreferrer noopener"
                title="Tải xuống"
                className="shrink-0 rounded p-1.5 text-[#b5bac1] transition hover:bg-[#383a40] hover:text-white"
              >
                <Download className="h-4 w-4" />
              </a>
            </div>
          );
        })}
      </div>

      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] max-w-[90vw] flex-col items-center gap-3"
          >
            <img
              src={lightbox.url}
              alt={lightbox.filename}
              decoding="async"
              className="max-h-[80vh] max-w-full rounded-lg object-contain shadow-2xl"
            />

            <div className="flex items-center gap-4 rounded-lg border border-[#2b2d31] bg-[#1e1f22] px-4 py-2 text-xs text-[#dbdee1]">
              <span className="max-w-xs truncate font-medium text-white">
                {lightbox.filename}
              </span>
              <span className="text-[#949ba4]">
                {formatFileSize(lightbox.size_bytes)}
              </span>
              <a
                href={lightbox.url}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 font-medium text-[#00a8fc] hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Mở ảnh gốc
              </a>
              <a
                href={lightbox.url}
                download={lightbox.filename}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 font-medium text-[#23a55a] hover:underline"
              >
                <Download className="h-3.5 w-3.5" />
                Tải xuống
              </a>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="rounded p-1 text-[#949ba4] hover:bg-[#2b2d31] hover:text-white"
                title="Đóng (Esc)"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
