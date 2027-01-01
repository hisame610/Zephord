import { lazy, Suspense, useState } from "react";
import { Image as ImageIcon, Star } from "lucide-react";
import { useGifFavoritesStore } from "../lib/gifFavorites";
import { useGamingModeStore } from "../stores/gamingModeStore";
const ImageLightbox = lazy(() =>
  import("./ImageLightbox").then((m) => ({ default: m.ImageLightbox })),
);

interface StandaloneGifMessageProps {
  gifUrl: string;
  senderName?: string;
  createdAt?: string;
}

export function StandaloneGifMessage({
  gifUrl,
  senderName,
  createdAt,
}: StandaloneGifMessageProps) {
  const favorites = useGifFavoritesStore((s) => s.favorites);
  const toggleFavorite = useGifFavoritesStore((s) => s.toggleFavorite);
  const gamingMode = useGamingModeStore((s) => s.isActive);
  const isWindowBackgrounded = useGamingModeStore(
    (s) => s.isWindowBackgrounded,
  );
  const suspendBackgroundImages = gamingMode && isWindowBackgrounded;
  const [revealed, setRevealed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const isFav = favorites.some(
    (item) => item.url === gifUrl || item.preview_url === gifUrl,
  );

  if (suspendBackgroundImages) {
    return (
      <div className="flex h-20 w-52 items-center gap-2 rounded-xl border border-purple-500/25 bg-[#120d1d] px-3 text-xs text-[#9a8ec2]">
        <ImageIcon className="h-4 w-4 shrink-0 text-[var(--zp-accent)]" />
        <span className="truncate">GIF (Đang tạm dừng ở nền)</span>
      </div>
    );
  }

  if (gamingMode && !revealed) {
    return (
      <button
        type="button"
        onClick={() => setRevealed(true)}
        className="flex items-center gap-2 rounded-xl border border-purple-500/25 bg-[#251c38] px-3 py-2 text-xs text-[#ede9fe] transition hover:bg-[#2e2246]"
      >
        <ImageIcon className="h-4 w-4 text-[#c084fc]" />
        <span>Chế độ Chơi game: Bấm để phát GIF</span>
      </button>
    );
  }

  return (
    <>
      <div className="group/gif relative inline-block max-w-[min(100%,320px)] max-h-[260px] overflow-hidden rounded-xl border border-purple-500/25 bg-[#120d1d] shadow-[0_6px_20px_rgba(0,0,0,0.4)]">
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          className="block max-h-[260px] max-w-full cursor-pointer focus:outline-none"
          title="Nhấn để xem phóng to GIF"
        >
          <img
            src={gifUrl}
            alt="GIF"
            loading="lazy"
            className="block max-h-[260px] max-w-full object-contain"
            draggable={false}
          />
        </button>

        <button
          type="button"
          title={isFav ? "Bỏ khỏi GIF Yêu thích" : "Lưu vào GIF Yêu thích"}
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite({
              id: gifUrl,
              title: "GIF",
              preview_url: gifUrl,
              url: gifUrl,
            });
          }}
          className={`absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-lg border border-purple-500/30 bg-[#161122]/90 opacity-0 transition group-hover/gif:opacity-100 hover:bg-[#251c38] ${
            isFav ? "text-amber-400" : "text-[#ede9fe] hover:text-amber-300"
          }`}
        >
          <Star className={`h-3.5 w-3.5 ${isFav ? "fill-amber-400" : ""}`} />
        </button>
      </div>

      {lightboxOpen && (
        <Suspense fallback={null}>
          <ImageLightbox
            images={[{ url: gifUrl, name: "GIF", senderName, createdAt }]}
            initialIndex={0}
            onClose={() => setLightboxOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
