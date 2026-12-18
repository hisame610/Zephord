import { useState } from "react";
import { Star } from "lucide-react";
import { useGifFavoritesStore } from "../lib/gifFavorites";
import { ImageLightbox } from "./ImageLightbox";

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
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const isFav = favorites.some(
    (item) => item.url === gifUrl || item.preview_url === gifUrl,
  );

  return (
    <>
      <div className="group/gif relative inline-block max-w-[320px] max-h-[260px] overflow-hidden rounded-xl border border-purple-500/25 bg-[#120d1d] shadow-[0_6px_20px_rgba(0,0,0,0.4)]">
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          className="block max-h-[260px] max-w-[320px] cursor-pointer focus:outline-none"
          title="Nhấn để xem phóng to GIF"
        >
          <img
            src={gifUrl}
            alt="GIF"
            loading="lazy"
            className="block max-h-[260px] max-w-[320px] object-contain"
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
        <ImageLightbox
          images={[{ url: gifUrl, name: "GIF", senderName, createdAt }]}
          initialIndex={0}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </>
  );
}
