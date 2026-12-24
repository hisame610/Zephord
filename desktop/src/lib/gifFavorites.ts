import { create } from "zustand";
import type { GifItem } from "../types/api";

const LEGACY_FAVORITE_GIFS_KEY = "zephord_favorite_gifs_v1";
const FAVORITE_GIFS_KEY_PREFIX = "zephord_favorite_gifs_v1:";
const MAX_FAVORITE_GIFS = 80;

export interface FavoriteGif {
  id: string;
  title: string;
  preview_url: string;
  url: string;
  width: number;
  height: number;
  savedAt: number;
}

function getScopedFavoriteGifsKey(userId: string): string {
  return `${FAVORITE_GIFS_KEY_PREFIX}${userId}`;
}

function parseFavoriteGifArray(raw: string | null): FavoriteGif[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is FavoriteGif =>
          Boolean(item) &&
          typeof item.url === "string" &&
          item.url.trim().length > 0,
      )
      .slice(0, MAX_FAVORITE_GIFS);
  } catch {
    return [];
  }
}

function readFavoriteGifsForUser(userId: string | null): FavoriteGif[] {
  if (!userId || typeof window === "undefined") return [];
  const scopedKey = getScopedFavoriteGifsKey(userId);
  try {
    const scopedRaw = localStorage.getItem(scopedKey);
    if (scopedRaw !== null) {
      return parseFavoriteGifArray(scopedRaw);
    }
    const legacyRaw = localStorage.getItem(LEGACY_FAVORITE_GIFS_KEY);
    if (legacyRaw !== null) {
      const migrated = parseFavoriteGifArray(legacyRaw);
      if (migrated.length > 0) {
        localStorage.setItem(scopedKey, JSON.stringify(migrated));
      }
      localStorage.removeItem(LEGACY_FAVORITE_GIFS_KEY);
      return migrated;
    }
    return [];
  } catch {
    return [];
  }
}

function writeFavoriteGifsForUser(
  userId: string | null,
  items: FavoriteGif[],
): void {
  if (!userId || typeof window === "undefined") return;
  try {
    localStorage.setItem(
      getScopedFavoriteGifsKey(userId),
      JSON.stringify(items),
    );
    localStorage.removeItem(LEGACY_FAVORITE_GIFS_KEY);
  } catch {
    // Ignore localStorage quota errors
  }
}

interface GifFavoritesState {
  activeUserId: string | null;
  favorites: FavoriteGif[];
  setActiveUser: (userId: string | null) => void;
  clearUserStorage: (userId: string) => void;
  reset: () => void;
  isFavorite: (url: string) => boolean;
  toggleFavorite: (gif: {
    id?: string;
    title?: string;
    preview_url?: string;
    url: string;
    width?: number;
    height?: number;
  }) => boolean;
}

export const useGifFavoritesStore = create<GifFavoritesState>((set, get) => ({
  activeUserId: null,
  favorites: [],

  setActiveUser: (userId) => {
    if (!userId) {
      set({ activeUserId: null, favorites: [] });
      return;
    }
    set({
      activeUserId: userId,
      favorites: readFavoriteGifsForUser(userId),
    });
  },

  clearUserStorage: (userId) => {
    if (typeof window === "undefined" || !userId) return;
    try {
      localStorage.removeItem(getScopedFavoriteGifsKey(userId));
      localStorage.removeItem(LEGACY_FAVORITE_GIFS_KEY);
    } catch {
      // Ignore storage errors
    }
  },

  reset: () => {
    set({ activeUserId: null, favorites: [] });
  },

  isFavorite: (url: string) => {
    const normalized = url.trim();
    if (!normalized) return false;
    return get().favorites.some(
      (item) => item.url === normalized || item.preview_url === normalized,
    );
  },

  toggleFavorite: (gif) => {
    const normalizedUrl = gif.url.trim();
    if (!normalizedUrl) return false;
    const current = get().favorites;
    const exists = current.some(
      (item) =>
        item.url === normalizedUrl ||
        (gif.preview_url && item.preview_url === gif.preview_url),
    );

    let next: FavoriteGif[];
    let added: boolean;
    if (exists) {
      next = current.filter(
        (item) =>
          item.url !== normalizedUrl &&
          (!gif.preview_url || item.preview_url !== gif.preview_url),
      );
      added = false;
    } else {
      const entry: FavoriteGif = {
        id: gif.id || normalizedUrl,
        title: gif.title?.trim() || "GIF",
        preview_url: (gif.preview_url || normalizedUrl).trim(),
        url: normalizedUrl,
        width: gif.width || 0,
        height: gif.height || 0,
        savedAt: Date.now(),
      };
      next = [entry, ...current].slice(0, MAX_FAVORITE_GIFS);
      added = true;
    }

    writeFavoriteGifsForUser(get().activeUserId, next);
    set({ favorites: next });
    return added;
  },
}));

/**
 * Kiểm tra xem một tin nhắn có chỉ chứa duy nhất 1 URL ảnh GIF hợp lệ
 * (từ KLIPY/GIPHY hoặc có đuôi .gif) hay không.
 */
export function extractStandaloneGifUrl(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (pathname.endsWith(".gif")) {
    return trimmed;
  }

  const isKlipy = host === "klipy.com" || host.endsWith(".klipy.com");
  const isGiphy = host === "giphy.com" || host.endsWith(".giphy.com");

  if (isKlipy && !pathname.startsWith("/gifs/")) {
    return trimmed;
  }

  if (
    isGiphy &&
    (host.startsWith("media") || host === "i.giphy.com") &&
    (pathname.endsWith(".gif") ||
      pathname.endsWith(".webp") ||
      pathname.includes("/media/"))
  ) {
    return trimmed;
  }

  return null;
}

export function toGifItem(fav: FavoriteGif): GifItem {
  return {
    id: fav.id,
    title: fav.title,
    preview_url: fav.preview_url,
    url: fav.url,
    width: fav.width,
    height: fav.height,
  };
}
