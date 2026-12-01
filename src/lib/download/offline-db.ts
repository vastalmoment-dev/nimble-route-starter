import { useSyncExternalStore } from "react";
import type { Source } from "@/lib/catalog/types";
import type { SiteLanguage } from "@/lib/i18n/language";
import type { AudioOption } from "@/lib/stream/resolver";

const DB_NAME = "shadow-offline-library";
const DB_VERSION = 2;
const STORE_NAME = "episodes";
const CHUNKS_STORE = "chunks";

export interface OfflineMediaEntry {
  id: string;
  source: Source;
  itemId: string;
  season: number;
  episode: number;
  audio: AudioOption;
  lang: SiteLanguage;
  title: string;
  poster?: string | null;
  mediaType?: "tv" | "movie" | undefined;
  filename: string;
  ext: string;
  mimeType: string;
  byteSize: number;
  savedAt: number;
  videoBlob: Blob;
  subtitleVtt?: string | null;
}

export type OfflineMediaSummary = Omit<OfflineMediaEntry, "videoBlob" | "subtitleVtt">;

interface StoredChunkRecord {
  id: string;
  jobId: string;
  index: number;
  data: Blob;
}

function toSummary(entry: OfflineMediaEntry): OfflineMediaSummary {
  return {
    id: entry.id,
    source: entry.source,
    itemId: entry.itemId,
    season: entry.season,
    episode: entry.episode,
    audio: entry.audio,
    lang: entry.lang,
    title: entry.title,
    poster: entry.poster ?? null,
    mediaType: entry.mediaType,
    filename: entry.filename,
    ext: entry.ext,
    mimeType: entry.mimeType,
    byteSize: entry.byteSize,
    savedAt: entry.savedAt,
  };
}

export function hasIndexedDb(): boolean {
  return typeof globalThis !== "undefined" && typeof globalThis.indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          const chunkStore = db.createObjectStore(CHUNKS_STORE, { keyPath: "id" });
          chunkStore.createIndex("by_job", "jobId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let cachedList: OfflineMediaSummary[] = [];
let hydrated = false;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

async function refreshList() {
  const db = await openDb();
  if (!db) {
    hydrated = true;
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as OfflineMediaEntry[]) : [];
        cachedList = rows.map(toSummary).sort((a, b) => b.savedAt - a.savedAt);
        hydrated = true;
        emit();
        resolve();
      };
      req.onerror = () => {
        hydrated = true;
        resolve();
      };
    } catch {
      hydrated = true;
      resolve();
    }
  });
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

interface CapacitorFilesystemPlugin {
  writeFile?: (opts: { path: string; data: string; directory?: string }) => Promise<unknown>;
}

export async function saveDeviceDownload(blob: Blob, filename: string): Promise<void> {
  const cap = (
    globalThis as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: { Filesystem?: CapacitorFilesystemPlugin };
      };
    }
  )?.Capacitor;

  if (cap?.isNativePlatform?.() && cap.Plugins?.Filesystem?.writeFile) {
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? "");
          const comma = result.indexOf(",");
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(reader.error ?? new Error("Failed to encode file"));
        reader.readAsDataURL(blob);
      });
      await cap.Plugins.Filesystem.writeFile({
        path: filename,
        data: base64,
        directory: "DOCUMENTS",
      });
      return;
    } catch {
      /* fall through cleanly to browser download if native write fails */
    }
  }
  triggerBlobDownload(blob, filename);
}

export const chunkStorage = {
  async putChunk(jobId: string, index: number, data: Blob): Promise<boolean> {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CHUNKS_STORE, "readwrite");
        const rec: StoredChunkRecord = {
          id: `${jobId}#${String(index).padStart(8, "0")}`,
          jobId,
          index,
          data,
        };
        tx.objectStore(CHUNKS_STORE).put(rec);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  },

  async assembleJobBlob(jobId: string, mimeType: string): Promise<Blob | null> {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CHUNKS_STORE, "readonly");
        const index = tx.objectStore(CHUNKS_STORE).index("by_job");
        const req = index.getAll(jobId);
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as StoredChunkRecord[]) : [];
          if (!rows.length) {
            resolve(null);
            return;
          }
          rows.sort((a, b) => a.index - b.index);
          resolve(
            new Blob(
              rows.map((r) => r.data),
              { type: mimeType },
            ),
          );
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  async clearJobChunks(jobId: string): Promise<void> {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(CHUNKS_STORE, "readwrite");
        const store = tx.objectStore(CHUNKS_STORE);
        const index = store.index("by_job");
        const req = index.getAllKeys(jobId);
        req.onsuccess = () => {
          const keys = Array.isArray(req.result) ? req.result : [];
          for (const key of keys) {
            store.delete(key);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  },
};

export const offlineLibrary = {
  buildId(params: {
    source: Source;
    id: string;
    season: number;
    episode: number;
    audio: AudioOption;
    lang: SiteLanguage;
  }): string {
    return `${params.source}:${params.id}:s${params.season}:e${params.episode}:${params.audio}:${params.lang}`;
  },

  async save(entry: OfflineMediaEntry): Promise<boolean> {
    const db = await openDb();
    if (!db) return false;
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(entry);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (ok) await refreshList();
    return ok;
  },

  async get(id: string): Promise<OfflineMediaEntry | null> {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve((req.result as OfflineMediaEntry | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  async list(): Promise<OfflineMediaSummary[]> {
    if (!hydrated) await refreshList();
    return cachedList;
  },

  async remove(id: string): Promise<void> {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    await refreshList();
  },

  async clear(): Promise<void> {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    cachedList = [];
    emit();
  },

  async exportToDevice(id: string): Promise<boolean> {
    const entry = await offlineLibrary.get(id);
    if (!entry) return false;
    await saveDeviceDownload(entry.videoBlob, `${entry.filename}.${entry.ext}`);
    return true;
  },

  subscribe(fn: () => void) {
    listeners.add(fn);
    if (!hydrated && hasIndexedDb()) {
      void refreshList();
    }
    return () => listeners.delete(fn);
  },

  snapshot: () => cachedList,
};

const EMPTY_OFFLINE: OfflineMediaSummary[] = [];

export function useOfflineLibrary(): OfflineMediaSummary[] {
  return useSyncExternalStore(
    offlineLibrary.subscribe,
    offlineLibrary.snapshot,
    () => EMPTY_OFFLINE,
  );
}
