const DB_NAME = "zephord_media_db";
const DB_VERSION = 1;
const STORE_NAME = "wallpapers";
const WALLPAPER_KEY = "custom_wallpaper";

export const MAX_WALLPAPER_BYTES = 20 * 1024 * 1024;
const MAX_WALLPAPER_DIMENSION = 2560;
const OPTIMIZE_SIZE_THRESHOLD = 3 * 1024 * 1024;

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
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Không thể đọc dữ liệu ảnh."));
        img.src = objectUrl!;
      });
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

export async function saveWallpaperBlob(blob: Blob): Promise<void> {
  if (blob.size > MAX_WALLPAPER_BYTES) {
    throw new Error("Ảnh nền vượt quá giới hạn tối đa 20MB.");
  }
  const db = await openWallpaperDb();
  if (!db) {
    throw new Error("Trình duyệt không hỗ trợ IndexedDB để lưu ảnh nền.");
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(blob, WALLPAPER_KEY);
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

export async function loadWallpaperBlob(): Promise<Blob | null> {
  const db = await openWallpaperDb();
  if (!db) return null;
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(WALLPAPER_KEY);
      req.onsuccess = () => {
        const result = req.result;
        resolve(result instanceof Blob ? result : null);
      };
      req.onerror = () =>
        reject(req.error ?? new Error("Không thể đọc ảnh nền từ IndexedDB."));
    });
  } finally {
    db.close();
  }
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
