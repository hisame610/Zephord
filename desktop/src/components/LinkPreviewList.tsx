import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Play } from "lucide-react";
import { API_BASE_URL } from "../lib/api";

export interface LinkPreviewData {
  url?: string;
  title?: string | null;
  description?: string | null;
  image?: string | null;
  site_name?: string | null;
}

interface LinkPreviewListProps {
  content: string;
  token?: string | null;
  excludeUrls?: (string | null | undefined)[];
  isSelf?: boolean;
}

const URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const IMAGE_EXT_REGEX = /\.(png|jpe?g|webp|gif)(?:[?#].*)?$/i;
const MAX_LINK_PREVIEW_CACHE_SIZE = 200;

// Cache theo phiên ở phía client (giới hạn FIFO tối đa 200 phần tử)
const linkPreviewCache = new Map<string, LinkPreviewData | null>();
const inflightRequests = new Map<string, Promise<LinkPreviewData | null>>();

function setLinkPreviewCache(
  url: string,
  value: LinkPreviewData | null,
): void {
  if (linkPreviewCache.has(url)) {
    linkPreviewCache.delete(url);
  } else if (linkPreviewCache.size >= MAX_LINK_PREVIEW_CACHE_SIZE) {
    const oldestKey = linkPreviewCache.keys().next().value;
    if (oldestKey !== undefined) {
      linkPreviewCache.delete(oldestKey);
    }
  }
  linkPreviewCache.set(url, value);
}

export function clearLinkPreviewCache(): void {
  linkPreviewCache.clear();
  inflightRequests.clear();
}

if (typeof window !== "undefined") {
  window.removeEventListener(
    "zephord:gaming-flush-cache",
    clearLinkPreviewCache,
  );
  window.addEventListener("zephord:gaming-flush-cache", clearLinkPreviewCache);
}

function cleanExtractedUrl(raw: string): string {
  let cleaned = raw.trim();
  while (cleaned.length > 0 && /[),.;!?\]}>'"]$/.test(cleaned)) {
    // Giữ lại dấu ')' nếu URL có cặp ngoặc cân bằng (ví dụ Wikipedia)
    if (cleaned.endsWith(")")) {
      const openCount = (cleaned.match(/\(/g) || []).length;
      const closeCount = (cleaned.match(/\)/g) || []).length;
      if (closeCount <= openCount) break;
    }
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned;
}

function extractPreviewUrls(
  content: string,
  excludeUrls?: (string | null | undefined)[],
): string[] {
  if (!content || !content.includes("http")) return [];

  const excludedSet = new Set(
    (excludeUrls ?? [])
      .filter((u): u is string => Boolean(u && u.trim()))
      .map((u) => u.trim()),
  );

  const matches = content.match(URL_REGEX);
  if (!matches) return [];

  const unique: string[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const url = cleanExtractedUrl(raw);
    if (!url || seen.has(url) || excludedSet.has(url)) continue;
    if (IMAGE_EXT_REGEX.test(url)) continue;

    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      if (IMAGE_EXT_REGEX.test(parsed.pathname)) continue;
    } catch {
      continue;
    }

    seen.add(url);
    unique.push(url);
    if (unique.length >= 2) break;
  }

  return unique;
}

function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();

    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
    }

    if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
      if (parsed.pathname === "/watch") {
        const v = parsed.searchParams.get("v");
        return v && /^[a-zA-Z0-9_-]{6,20}$/.test(v) ? v : null;
      }
      if (parsed.pathname.startsWith("/shorts/")) {
        const id = parsed.pathname.split("/")[2];
        return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
      }
      if (parsed.pathname.startsWith("/embed/")) {
        const id = parsed.pathname.split("/")[2];
        return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchLinkPreview(
  url: string,
  token?: string | null,
): Promise<LinkPreviewData | null> {
  if (linkPreviewCache.has(url)) {
    return linkPreviewCache.get(url) ?? null;
  }

  const existing = inflightRequests.get(url);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<LinkPreviewData | null> => {
    try {
      const headers: HeadersInit = {};
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
      const res = await fetch(
        `${API_BASE_URL}/api/v1/link-preview?url=${encodeURIComponent(url)}`,
        { headers },
      );
      if (!res.ok) {
        setLinkPreviewCache(url, null);
        return null;
      }
      const data = (await res.json()) as LinkPreviewData;
      const hasUsefulMeta = Boolean(
        data && (data.title || data.description || data.image || data.site_name),
      );
      const normalized = hasUsefulMeta ? data : null;
      setLinkPreviewCache(url, normalized);
      return normalized;
    } catch {
      setLinkPreviewCache(url, null);
      return null;
    } finally {
      inflightRequests.delete(url);
    }
  })();

  inflightRequests.set(url, promise);
  return promise;
}

function getHostnameLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

function YouTubePreviewCard({
  url,
  videoId,
  token,
}: {
  url: string;
  videoId: string;
  token?: string | null;
}) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const [meta, setMeta] = useState<LinkPreviewData | null>(() =>
    linkPreviewCache.get(url) ?? null,
  );
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (linkPreviewCache.has(url)) {
      setMeta(linkPreviewCache.get(url) ?? null);
      return;
    }
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [url]);

  useEffect(() => {
    if (!isVisible || linkPreviewCache.has(url)) return;
    let cancelled = false;
    void fetchLinkPreview(url, token).then((data) => {
      if (!cancelled && data) {
        setMeta(data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isVisible, url, token]);

  const title = meta?.title?.trim() || "Video YouTube";

  return (
    <div
      ref={containerRef}
      className="w-full max-w-[420px] overflow-hidden rounded-xl border border-[#2e2246] border-l-[3px] border-l-[#e11d48] bg-[#18102b] shadow-md"
    >
      <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#f472b6]">
            YouTube
          </div>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="line-clamp-1 text-xs font-semibold text-white hover:text-[#f0abfc] hover:underline"
            title={title}
          >
            {title}
          </a>
        </div>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title="Mở trên YouTube"
          className="shrink-0 rounded-md p-1 text-[#a79bc8] transition hover:bg-[#2a1d47] hover:text-white"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>

      <div className="relative aspect-video w-full bg-[#0f0a1a]">
        {isPlaying ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            className="h-full w-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => setIsPlaying(true)}
            title="Phát video YouTube"
            className="group relative flex h-full w-full items-center justify-center focus:outline-none"
          >
            <img
              src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`}
              alt={title}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover transition duration-200 group-hover:brightness-90"
            />
            <span className="absolute flex h-12 w-12 items-center justify-center rounded-full border border-[#f472b6]/60 bg-[#18102b]/90 text-white shadow-xl transition group-hover:scale-110 group-hover:border-[#e879f9] group-hover:bg-[#d946ef]">
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

function WebsitePreviewCard({
  url,
  token,
}: {
  url: string;
  token?: string | null;
}) {
  const [isVisible, setIsVisible] = useState(() => linkPreviewCache.has(url));
  const [data, setData] = useState<LinkPreviewData | null>(() =>
    linkPreviewCache.has(url) ? (linkPreviewCache.get(url) ?? null) : null,
  );
  const [loaded, setLoaded] = useState(() => linkPreviewCache.has(url));
  const [imgHidden, setImgHidden] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (linkPreviewCache.has(url)) {
      setData(linkPreviewCache.get(url) ?? null);
      setLoaded(true);
      return;
    }
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [url]);

  useEffect(() => {
    if (!isVisible || loaded) return;
    let cancelled = false;
    void fetchLinkPreview(url, token).then((res) => {
      if (!cancelled) {
        setData(res);
        setLoaded(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isVisible, loaded, url, token]);

  if (!loaded) {
    return <div ref={cardRef} className="h-1 w-1 opacity-0" aria-hidden="true" />;
  }

  if (!data) {
    return null;
  }

  const siteName = data.site_name?.trim() || getHostnameLabel(url);
  const title = data.title?.trim() || url;
  const description = data.description?.trim();
  const imageUrl = !imgHidden && data.image ? data.image : null;

  return (
    <div
      ref={cardRef}
      className="flex w-full max-w-[440px] items-start justify-between gap-3 rounded-xl border border-[#2e2246] border-l-[3px] border-l-[#d946ef] bg-[#18102b] p-3 text-left shadow-md"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="truncate text-[11px] font-semibold text-[#c4b5fd]">
          {siteName}
        </div>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="line-clamp-2 block text-xs font-bold text-[#f5d0fe] hover:text-white hover:underline"
        >
          {title}
        </a>
        {description && (
          <p className="line-clamp-2 text-[11px] leading-relaxed text-[#a79bc8]">
            {description}
          </p>
        )}
      </div>

      {imageUrl && (
        <img
          src={imageUrl}
          alt={title}
          loading="lazy"
          decoding="async"
          onError={() => setImgHidden(true)}
          className="h-16 w-16 shrink-0 rounded-lg border border-[#2e2246] object-cover"
        />
      )}
    </div>
  );
}

export const LinkPreviewList = memo(function LinkPreviewList({
  content,
  token,
  excludeUrls,
  isSelf = false,
}: LinkPreviewListProps) {
  const urls = useMemo(
    () => extractPreviewUrls(content, excludeUrls),
    [content, excludeUrls],
  );

  if (urls.length === 0) return null;

  return (
    <div
      className={`mt-1.5 flex w-full flex-col gap-1.5 ${
        isSelf ? "items-end" : "items-start"
      }`}
    >
      {urls.map((url) => {
        const ytId = extractYouTubeVideoId(url);
        if (ytId) {
          return (
            <YouTubePreviewCard
              key={url}
              url={url}
              videoId={ytId}
              token={token}
            />
          );
        }
        return <WebsitePreviewCard key={url} url={url} token={token} />;
      })}
    </div>
  );
});
