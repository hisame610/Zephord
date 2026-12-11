const DB_NAME = "zephord_media_db";
const DB_VERSION = 1;
const STORE_NAME = "wallpapers";
const WALLPAPER_KEY = "custom_wallpaper";

export const MAX_WALLPAPER_BYTES = 20 * 1024 * 1024;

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
