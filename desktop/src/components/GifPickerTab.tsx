import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Loader2, Search, Send, Sparkles, Star, X } from "lucide-react";
import { api } from "../lib/api";
import {
  extractStandaloneGifUrl,
  toGifItem,
  useGifFavoritesStore,
} from "../lib/gifFavorites";
import { useAuthStore } from "../stores/authStore";
import type { GifItem } from "../types/api";

interface GifPickerTabProps {
  onSelectGif: (gifUrl: string) => void;
  onClose: () => void;
}

type QuickChipId =
  | "favorites"
  | "trending"
  | "happy"
  | "game"
  | "surprised"
  | "clap"
  | "cat"
  | "funny";

interface QuickChip {
  id: QuickChipId;
  label: string;
  query?: string;
}

const QUICK_CHIPS: QuickChip[] = [
  { id: "favorites", label: "Yêu thích (★)" },
  { id: "trending", label: "Thịnh hành" },
  { id: "happy", label: "Vui vẻ", query: "vui vẻ" },
  { id: "game", label: "Game", query: "gaming" },
  { id: "surprised", label: "Bất ngờ", query: "bất ngờ" },
  { id: "clap", label: "Vỗ tay", query: "vỗ tay" },
  { id: "cat", label: "Mèo", query: "mèo" },
  { id: "funny", label: "Hài hước", query: "hài hước" },
];

export function GifPickerTab({ onSelectGif, onClose }: GifPickerTabProps) {
  const token = useAuthStore((s) => s.token);
  const favorites = useGifFavoritesStore((s) => s.favorites);
  const toggleFavorite = useGifFavoritesStore((s) => s.toggleFavorite);

  const [activeChip, setActiveChip] = useState<QuickChipId>("trending");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [items, setItems] = useState<GifItem[]>([]);
  const [configured, setConfigured] = useState(true);
  const [provider, setProvider] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [directGifInput, setDirectGifInput] = useState("");
  const [directGifError, setDirectGifError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 400);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (activeChip === "favorites") return;
    if (!token) return;

    let cancelled = false;
    setLoading(true);
    setErrorText(null);

    const requestPromise = debouncedQuery
      ? api.searchGifs(token, debouncedQuery)
      : api.trendingGifs(token);

    requestPromise
      .then((res) => {
        if (cancelled) return;
        setConfigured(res.configured);
        setProvider(res.provider ?? "");
        setItems(res.items ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorText(
          err instanceof Error ? err.message : "Không thể tải danh sách GIF.",
        );
        setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeChip, debouncedQuery, token]);

  const favoriteUrlSet = useMemo(() => {
    const set = new Set<string>();
    for (const fav of favorites) {
      set.add(fav.url);
      set.add(fav.preview_url);
    }
    return set;
  }, [favorites]);

  const displayedItems = useMemo(() => {
    if (activeChip === "favorites") {
      const q = searchQuery.trim().toLowerCase();
      const mapped = favorites.map(toGifItem);
      if (!q) return mapped;
      return mapped.filter((g) => g.title.toLowerCase().includes(q));
    }
    return items;
  }, [activeChip, favorites, items, searchQuery]);

  const handleChipClick = (chip: QuickChip) => {
    setActiveChip(chip.id);
    if (chip.id === "favorites") {
      return;
    }
    if (chip.id === "trending") {
      setSearchQuery("");
      setDebouncedQuery("");
      return;
    }
    const q = chip.query ?? chip.label;
    setSearchQuery(q);
    setDebouncedQuery(q);
  };

  const handlePickGif = (gif: GifItem) => {
    const targetUrl = (gif.url || gif.preview_url).trim();
    if (!targetUrl) return;
    onSelectGif(targetUrl);
    onClose();
  };

  const handleSendDirectUrl = (e: FormEvent) => {
    e.preventDefault();
    const raw = directGifInput.trim();
    if (!raw) return;

    const validGif = extractStandaloneGifUrl(raw);
    let isHttpUrl = false;
    if (!validGif) {
      try {
        const parsed = new URL(raw);
        isHttpUrl =
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          !/\s/.test(raw);
      } catch {
        isHttpUrl = false;
      }
    }

    if (!validGif && !isHttpUrl) {
      setDirectGifError("Vui lòng dán đường dẫn GIF hợp lệ (http/https).");
      return;
    }

    setDirectGifError(null);
    onSelectGif(raw);
    setDirectGifInput("");
    onClose();
  };

  return (
    <div className="flex flex-col">
      {/* Search Bar */}
      <div className="border-b border-[#1e1f22] p-2.5">
        <div className="flex items-center gap-2 rounded-lg border border-[#1e1f22] bg-[#0f0b16] px-2.5 py-1.5 focus-within:border-[#b545f0]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#949ba4]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              const val = e.target.value;
              setSearchQuery(val);
              if (activeChip === "favorites") return;
              if (!val.trim()) {
                setActiveChip("trending");
              }
            }}
            placeholder="Tìm GIF..."
            className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#6d6f78] outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setDebouncedQuery("");
                if (activeChip !== "favorites") {
                  setActiveChip("trending");
                }
                searchInputRef.current?.focus();
              }}
              className="text-[#949ba4] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Quick Chips */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#1e1f22] bg-[#120d1d] px-2 py-1.5">
        {QUICK_CHIPS.map((chip) => {
          const isActive =
            activeChip === chip.id &&
            (chip.id === "favorites" ||
              (chip.id === "trending" && !searchQuery.trim()) ||
              (chip.query &&
                searchQuery.trim().toLowerCase() === chip.query.toLowerCase()));
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => handleChipClick(chip)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                isActive
                  ? "bg-gradient-to-r from-[#b545f0] to-[#ec4899] text-white shadow-sm"
                  : "bg-[#1e1730] text-[#c4b5fd] hover:bg-[#2a2042] hover:text-white"
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Content Area */}
      <div className="max-h-64 min-h-[210px] overflow-y-auto p-2.5">
        {!configured && activeChip !== "favorites" ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-purple-500/30 bg-[#1e1630] p-3 text-xs text-[#e9d5ff]">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-[#f0abfc]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Chưa cấu hình kho GIF trên máy chủ</span>
              </div>
              <p className="text-[11px] leading-relaxed text-[#c4b5fd]">
                Bạn vẫn có thể dán trực tiếp link ảnh <code className="rounded bg-[#120d1d] px-1 py-0.5 text-[#f0abfc]">.gif</code> bên dưới hoặc chọn từ danh sách GIF Yêu thích đã lưu.
              </p>

              <form onSubmit={handleSendDirectUrl} className="mt-2.5 flex gap-1.5">
                <input
                  type="url"
                  value={directGifInput}
                  onChange={(e) => {
                    setDirectGifInput(e.target.value);
                    if (directGifError) setDirectGifError(null);
                  }}
                  placeholder="Dán link .gif trực tiếp..."
                  className="min-w-0 flex-1 rounded-lg border border-purple-500/30 bg-[#0f0b16] px-2.5 py-1.5 text-xs text-white placeholder-[#6d6f78] outline-none focus:border-[#e879f9]"
                />
                <button
                  type="submit"
                  disabled={!directGifInput.trim()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-gradient-to-r from-[#b545f0] to-[#ec4899] px-2.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Send className="h-3 w-3" />
                  Gửi
                </button>
              </form>
              {directGifError && (
                <p className="mt-1 text-[11px] text-rose-400">{directGifError}</p>
              )}
            </div>

            {favorites.length > 0 && (
              <div>
                <p className="mb-1.5 px-0.5 text-[10px] font-bold uppercase tracking-wider text-[#f0abfc]">
                  GIF Yêu thích ({favorites.length})
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {favorites.map((fav) => {
                    const gif = toGifItem(fav);
                    return (
                      <div
                        key={fav.url}
                        className="group relative aspect-[4/3] overflow-hidden rounded-lg border border-purple-500/20 bg-[#0f0b16]"
                      >
                        <button
                          type="button"
                          onClick={() => handlePickGif(gif)}
                          className="h-full w-full focus:outline-none"
                          title={gif.title || "Gửi GIF"}
                        >
                          <img
                            src={gif.preview_url || gif.url}
                            alt={gif.title || "GIF"}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                            draggable={false}
                          />
                        </button>
                        <button
                          type="button"
                          title="Bỏ khỏi Yêu thích"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavorite(gif);
                          }}
                          className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-[#161122]/90 text-amber-400 opacity-0 transition group-hover:opacity-100 hover:bg-[#251c38]"
                        >
                          <Star className="h-3.5 w-3.5 fill-amber-400" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : loading ? (
          <div className="flex h-44 flex-col items-center justify-center gap-2 text-xs text-[#c4b5fd]">
            <Loader2 className="h-5 w-5 animate-spin text-[#e879f9]" />
            <span>Đang tải GIF...</span>
          </div>
        ) : errorText ? (
          <div className="py-8 text-center text-xs text-rose-300">
            {errorText}
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#949ba4]">
            {activeChip === "favorites"
              ? "Bạn chưa lưu GIF yêu thích nào. Rê chuột vào GIF bất kỳ và bấm ★ để lưu nhé!"
              : "Không tìm thấy GIF phù hợp."}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {displayedItems.map((gif) => {
              const isFav =
                favoriteUrlSet.has(gif.url) ||
                favoriteUrlSet.has(gif.preview_url);
              return (
                <div
                  key={`${gif.id}-${gif.url}`}
                  className="group relative aspect-[4/3] overflow-hidden rounded-lg border border-purple-500/20 bg-[#0f0b16]"
                >
                  <button
                    type="button"
                    onClick={() => handlePickGif(gif)}
                    className="h-full w-full focus:outline-none"
                    title={gif.title || "Gửi GIF"}
                  >
                    <img
                      src={gif.preview_url || gif.url}
                      alt={gif.title || "GIF"}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                      draggable={false}
                    />
                  </button>
                  <button
                    type="button"
                    title={isFav ? "Bỏ khỏi Yêu thích" : "Lưu vào Yêu thích"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(gif);
                    }}
                    className={`absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-[#161122]/90 transition hover:bg-[#251c38] ${
                      isFav
                        ? "text-amber-400 opacity-100"
                        : "text-[#c4b5fd] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-amber-300"
                    }`}
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${isFav ? "fill-amber-400" : ""}`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Provider Attribution Footer */}
      {(provider === "klipy" || provider === "giphy") && (
        <div className="px-2.5 pb-1.5 pt-0.5 text-right text-[10px] leading-none text-white/40 select-none">
          {provider === "klipy" ? "Powered by KLIPY" : "Powered by GIPHY"}
        </div>
      )}
    </div>
  );
}
