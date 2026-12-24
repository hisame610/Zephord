const DB_NAME = "zephord_media_db";
const DB_VERSION = 1;
const STORE_NAME = "wallpapers";
const WALLPAPER_KEY = "custom_wallpaper";

export type WallpaperKind = "image" | "gif" | "video";

export interface StoredWallpaperRecord {
  kind: WallpaperKind;
  blob: Blob;
  posterBlob?: Blob | null;
  trimEndSec?: number;
}

export const MAX_WALLPAPER_BYTES = 20 * 1024 * 1024;
export const MAX_WALLPAPER_VIDEO_SEC = 12;
export const MAX_WALLPAPER_VIDEO_BYTES = 20 * 1024 * 1024;
const MAX_WALLPAPER_DIMENSION = 2560;
const OPTIMIZE_SIZE_THRESHOLD = 3 * 1024 * 1024;
const MAX_VIDEO_WIDTH = 1920;
const MAX_VIDEO_HEIGHT = 1080;
const VIDEO_POSTER_MAX_WIDTH = 640;

export interface PreparedVideoWallpaper {
  record: StoredWallpaperRecord;
  trimNotice: string | null;
}

export async function optimizeWallpaperBlob(file: File): Promise<Blob> {
  if (file.size > MAX_WALLPAPER_BYTES) {
    throw new Error("Ảnh nền vượt quá giới hạn tối đa 20MB.");
  }

  // Keep GIFs untouched so animation frames are preserved
  if (file.type === "image/gif") {
    return file;
  }

  if (typeof document === "undefined") {
    return file;
  }

  try {
    let sourceWidth = 0;
    let sourceHeight = 0;
    let drawSource: CanvasImageSource | null = null;
    let bitmap: ImageBitmap | null = null;
    let objectUrl: string | null = null;

    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(file);
      sourceWidth = bitmap.width;
      sourceHeight = bitmap.height;
      drawSource = bitmap;
    } else {
      const img = new Image();
      objectUrl = URL.createObjectURL(file);
      try {
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("Không thể đọc dữ liệu ảnh."));
          img.src = objectUrl!;
        });
      } finally {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      sourceWidth = img.naturalWidth;
      sourceHeight = img.naturalHeight;
      drawSource = img;
    }

    const maxEdge = Math.max(sourceWidth, sourceHeight);
    const needsResize = maxEdge > MAX_WALLPAPER_DIMENSION;
    const needsReencode = needsResize || file.size > OPTIMIZE_SIZE_THRESHOLD;

    if (!needsReencode || !drawSource || sourceWidth <= 0 || sourceHeight <= 0) {
      bitmap?.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      return file;
    }

    const scale = needsResize ? MAX_WALLPAPER_DIMENSION / maxEdge : 1;
    const targetW = Math.max(1, Math.round(sourceWidth * scale));
    const targetH = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap?.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      return file;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(drawSource, 0, 0, targetW, targetH);

    bitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);

    const encoded = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), "image/webp", 0.88);
    });

    if (encoded && encoded.size > 0 && encoded.size < file.size) {
      return encoded;
    }
    return file;
  } catch {
    return file;
  }
}

export async function prepareVideoWallpaper(
  file: File,
): Promise<PreparedVideoWallpaper> {
  if (file.type !== "video/mp4" && file.type !== "video/webm") {
    throw new Error("Chỉ hỗ trợ video định dạng MP4 hoặc WebM.");
  }
  if (file.size > MAX_WALLPAPER_VIDEO_BYTES) {
    throw new Error("Video hình nền tối đa 20 MB.");
  }
  if (typeof document === "undefined") {
    return {
      record: { kind: "video", blob: file, posterBlob: null },
      trimNotice: null,
    };
  }

  const video = document.createElement("video");
  video.preload = "metadata";
  video.muted = true;
  video.playsInline = true;

  const objectUrl = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () =>
        reject(
          new Error(
            "Video này dùng codec chưa được hỗ trợ. Vui lòng chọn MP4 (H.264) hoặc WebM (VP8/VP9).",
          ),
        );
      video.src = objectUrl;
    });

    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("Không thể đọc thời lượng video. Vui lòng chọn tệp khác.");
    }
    if (
      video.videoWidth > MAX_VIDEO_WIDTH ||
      video.videoHeight > MAX_VIDEO_HEIGHT
    ) {
      throw new Error(
        "Độ phân giải tối đa 1920×1080 (Full HD) để đảm bảo mượt máy.",
      );
    }

    const isTrimmed = duration > MAX_WALLPAPER_VIDEO_SEC;
    const trimEndSec = isTrimmed ? MAX_WALLPAPER_VIDEO_SEC : undefined;
    const displaySec =
      duration < MAX_WALLPAPER_VIDEO_SEC + 0.5
        ? duration.toFixed(1)
        : String(Math.round(duration));
    const trimNotice = isTrimmed
      ? `Video gốc dài ${displaySec} giây — Zephord đã tự động cắt phát lặp ${MAX_WALLPAPER_VIDEO_SEC} giây đầu để tối ưu.`
      : null;

    let posterBlob: Blob | null = null;
    try {
      const targetTime = Math.min(0.1, duration / 2);
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => resolve(), 2500);
        const done = () => {
          window.clearTimeout(timer);
          resolve();
        };
        video.onseeked = done;
        video.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error("seek_error"));
        };
        video.currentTime = targetTime;
      });

      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const targetW = Math.min(VIDEO_POSTER_MAX_WIDTH, video.videoWidth);
        const scale = targetW / video.videoWidth;
        const targetH = Math.max(1, Math.round(video.videoHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, targetW, targetH);
          posterBlob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob((blob) => resolve(blob), "image/webp", 0.8);
          });
        }
      }
    } catch {
      posterBlob = null;
    }

    return {
      record: { kind: "video", blob: file, posterBlob, trimEndSec },
      trimNotice,
    };
  } finally {
    video.onloadedmetadata = null;
    video.onseeked = null;
    video.onerror = null;
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

function openWallpaperDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("Không thể mở IndexedDB cho ảnh nền."));
  });
}

export async function saveWallpaperRecord(
  record: StoredWallpaperRecord,
): Promise<void> {
  const maxBytes =
    record.kind === "video" ? MAX_WALLPAPER_VIDEO_BYTES : MAX_WALLPAPER_BYTES;
  if (record.blob.size > maxBytes) {
    throw new Error(
      record.kind === "video"
        ? "Video hình nền tối đa 20 MB."
        : "Ảnh nền vượt quá giới hạn tối đa 20MB.",
    );
  }
  const db = await openWallpaperDb();
  if (!db) {
    throw new Error("Trình duyệt không hỗ trợ IndexedDB để lưu ảnh nền.");
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(record, WALLPAPER_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error("Không thể lưu ảnh nền vào IndexedDB."));
      tx.onabort = () =>
        reject(tx.error ?? new Error("Lưu ảnh nền vào IndexedDB bị hủy."));
    });
  } finally {
    db.close();
  }
}

export async function saveWallpaperBlob(blob: Blob): Promise<void> {
  await saveWallpaperRecord({
    kind: blob.type === "image/gif" ? "gif" : "image",
    blob,
  });
}

export async function loadWallpaperRecord(): Promise<StoredWallpaperRecord | null> {
  const db = await openWallpaperDb();
  if (!db) return null;
  try {
    return await new Promise<StoredWallpaperRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(WALLPAPER_KEY);
      req.onsuccess = () => {
        const result = req.result as unknown;
        if (result instanceof Blob) {
          resolve({ kind: "image", blob: result });
          return;
        }
        if (
          result &&
          typeof result === "object" &&
          "blob" in result &&
          (result as StoredWallpaperRecord).blob instanceof Blob
        ) {
          const rec = result as Partial<StoredWallpaperRecord>;
          const kind: WallpaperKind =
            rec.kind === "video" || rec.kind === "gif" || rec.kind === "image"
              ? rec.kind
              : "image";
          const trimEndSec =
            typeof rec.trimEndSec === "number" &&
            Number.isFinite(rec.trimEndSec) &&
            rec.trimEndSec > 0
              ? rec.trimEndSec
              : undefined;
          resolve({
            kind,
            blob: rec.blob!,
            posterBlob:
              rec.posterBlob instanceof Blob ? rec.posterBlob : null,
            trimEndSec,
          });
          return;
        }
        resolve(null);
      };
      req.onerror = () =>
        reject(req.error ?? new Error("Không thể đọc ảnh nền từ IndexedDB."));
    });
  } finally {
    db.close();
  }
}

export async function loadWallpaperBlob(): Promise<Blob | null> {
  const rec = await loadWallpaperRecord();
  return rec ? rec.blob : null;
}

export async function deleteWallpaperBlob(): Promise<void> {
  const db = await openWallpaperDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(WALLPAPER_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error("Không thể xóa ảnh nền khỏi IndexedDB."));
    });
  } finally {
    db.close();
  }
}
