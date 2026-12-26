import { lazy, Suspense, useState } from "react";
import {
  Download,
  FileAudio,
  FileText,
  Film,
  Image as ImageIcon,
} from "lucide-react";
import { useGamingModeStore } from "../stores/gamingModeStore";
import type { Attachment } from "../types/api";
import type { LightboxImage } from "./ImageLightbox";

const ImageLightbox = lazy(() =>
  import("./ImageLightbox").then((m) => ({ default: m.ImageLightbox })),
);

interface MessageAttachmentsProps {
  attachments: Attachment[];
  onImageClick?: (attachment: Attachment) => void;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function MessageAttachments({
  attachments,
  onImageClick,
}: MessageAttachmentsProps) {
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const isWindowBackgrounded = useGamingModeStore(
    (s) => s.isWindowBackgrounded,
  );
  const suspendBackgroundImages = gamingMode && isWindowBackgrounded;
  const [fallbackLightboxIndex, setFallbackLightboxIndex] = useState<number | null>(
    null,
  );
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  if (!attachments || attachments.length === 0) return null;

  const localImages: LightboxImage[] = attachments
    .filter((a) => a.content_type.toLowerCase().startsWith("image/"))
    .map((a) => ({
      url: a.url,
      name: a.filename,
      createdAt: a.created_at,
    }));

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
                    Chế độ Chơi game: Bấm để phát GIF ({att.filename})
                  </span>
                </button>
              );
            }

            return (
              <button
                key={att.id}
                type="button"
                onClick={() => {
                  if (onImageClick) {
                    onImageClick(att);
                  } else {
                    const idx = localImages.findIndex((img) => img.url === att.url);
                    setFallbackLightboxIndex(idx >= 0 ? idx : 0);
                  }
                }}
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

      {fallbackLightboxIndex !== null && localImages.length > 0 && (
        <Suspense fallback={null}>
          <ImageLightbox
            images={localImages}
            initialIndex={fallbackLightboxIndex}
            onClose={() => setFallbackLightboxIndex(null)}
          />
        </Suspense>
      )}
    </>
  );
}
