import { useSyncExternalStore } from "react";
import type { SectionId, Source } from "@/lib/catalog/types";
import type { SiteLanguage } from "@/lib/i18n/language";
import type { AudioOption, SubtitleTrack } from "@/lib/stream/resolver";

const DB_NAME = "shadow-offline-library";
const DB_VERSION = 3;
const STORE_NAME = "episodes";
const CHUNKS_STORE = "chunks";
const QUEUE_STORE = "queue";

export interface OfflineMediaEntry {
  id: string;
  source: Source;
  itemId: string;
  season: number;
  episode: number;
  audio: AudioOption;
  lang: SiteLanguage;
  includeSubtitles?: boolean | undefined;
  needsSubtitleMux?: boolean | undefined;
  title: string;
  poster?: string | null;
  mediaType?: "tv" | "movie" | undefined;
  section?: SectionId | undefined;
  category?: string | undefined;
  subtitles?: SubtitleTrack[] | undefined;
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
  kind?: "file" | "hls:v" | "hls:a";
  index: number;
  data: Blob;
}

export interface DownloadJobCheckpointMeta {
  kind: "file" | "hls";
  totalExpected?: number;
  videoCount?: number;
  audioCount?: number;
  isFmp4?: boolean;
  variantUri?: string;
  subtitleVtt?: string | null;
  updatedAt: number;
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
    ...(typeof entry.includeSubtitles === "boolean"
      ? { includeSubtitles: entry.includeSubtitles }
      : typeof entry.subtitleVtt === "string" && entry.subtitleVtt.trim().length > 0
        ? { includeSubtitles: true }
        : {}),
    ...(entry.needsSubtitleMux ? { needsSubtitleMux: entry.needsSubtitleMux } : {}),
    title: entry.title,
    poster: entry.poster ?? null,
    mediaType: entry.mediaType,
    ...(entry.section ? { section: entry.section } : {}),
    ...(entry.category ? { category: entry.category } : {}),
    ...(entry.subtitles?.length ? { subtitles: entry.subtitles } : {}),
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
        if (!db.objectStoreNames.contains(QUEUE_STORE)) {
          db.createObjectStore(QUEUE_STORE, { keyPath: "key" });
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

export const queueStorage = {
  async put<T>(key: string, value: T): Promise<boolean> {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(QUEUE_STORE, "readwrite");
        tx.objectStore(QUEUE_STORE).put({ key, value });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  },

  async get<T>(key: string): Promise<T | null> {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(QUEUE_STORE, "readonly");
        const req = tx.objectStore(QUEUE_STORE).get(key);
        req.onsuccess = () => {
          const row = req.result as { key: string; value: T } | undefined;
          resolve(row ? row.value : null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  async remove(key: string): Promise<void> {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(QUEUE_STORE, "readwrite");
        tx.objectStore(QUEUE_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  },
};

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
          kind: "file",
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

  async inspectJobChunks(jobId: string): Promise<{ count: number; totalBytes: number }> {
    const db = await openDb();
    if (!db) return { count: 0, totalBytes: 0 };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CHUNKS_STORE, "readonly");
        const index = tx.objectStore(CHUNKS_STORE).index("by_job");
        const req = index.getAll(jobId);
        req.onsuccess = () => {
          const rows = (
            Array.isArray(req.result) ? (req.result as StoredChunkRecord[]) : []
          ).filter((r) => !r.kind || r.kind === "file");
          rows.sort((a, b) => a.index - b.index);
          let count = 0;
          let totalBytes = 0;
          for (const row of rows) {
            if (row.index !== count) break;
            count++;
            totalBytes += row.data.size;
          }
          resolve({ count, totalBytes });
        };
        req.onerror = () => resolve({ count: 0, totalBytes: 0 });
      } catch {
        resolve({ count: 0, totalBytes: 0 });
      }
    });
  },

  async putHlsSegment(
    jobId: string,
    trackKind: "v" | "a",
    index: number,
    data: Blob,
  ): Promise<boolean> {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const kind = trackKind === "a" ? "hls:a" : "hls:v";
        const tx = db.transaction(CHUNKS_STORE, "readwrite");
        const rec: StoredChunkRecord = {
          id: `${jobId}#${kind}#${String(index).padStart(8, "0")}`,
          jobId,
          kind,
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

  async getHlsSegments(jobId: string, trackKind: "v" | "a"): Promise<Map<number, Blob>> {
    const out = new Map<number, Blob>();
    const db = await openDb();
    if (!db) return out;
    const expectedKind = trackKind === "a" ? "hls:a" : "hls:v";
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CHUNKS_STORE, "readonly");
        const index = tx.objectStore(CHUNKS_STORE).index("by_job");
        const req = index.getAll(jobId);
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as StoredChunkRecord[]) : [];
          for (const row of rows) {
            if (row.kind === expectedKind) {
              out.set(row.index, row.data);
            }
          }
          resolve(out);
        };
        req.onerror = () => resolve(out);
      } catch {
        resolve(out);
      }
    });
  },

  async putJobMeta(jobId: string, meta: DownloadJobCheckpointMeta): Promise<boolean> {
    return queueStorage.put(`meta:${jobId}`, meta);
  },

  async getJobMeta(jobId: string): Promise<DownloadJobCheckpointMeta | null> {
    return queueStorage.get<DownloadJobCheckpointMeta>(`meta:${jobId}`);
  },

  async clearJobMeta(jobId: string): Promise<void> {
    await queueStorage.remove(`meta:${jobId}`);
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
          const rows = (
            Array.isArray(req.result) ? (req.result as StoredChunkRecord[]) : []
          ).filter((r) => !r.kind || r.kind === "file");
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
    await chunkStorage.clearJobMeta(jobId);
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
    includeSubtitles?: boolean | undefined;
  }): string {
    const base = `${params.source}:${params.id}:s${params.season}:e${params.episode}:${params.audio}:${params.lang}`;
    if (typeof params.includeSubtitles === "boolean") {
      return `${base}:${params.includeSubtitles ? "subs" : "nosubs"}`;
    }
    return base;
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

  async refresh(): Promise<void> {
    await refreshList();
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
    let exportBlob = entry.videoBlob;
    if (entry.needsSubtitleMux && entry.subtitleVtt && entry.ext === "mp4") {
      try {
        const { embedSubtitlesInMp4 } = await import("./mp4-subs");
        const buf = new Uint8Array(await entry.videoBlob.arrayBuffer());
        const muxed = embedSubtitlesInMp4(buf, entry.subtitleVtt, entry.lang);
        exportBlob = new Blob([muxed as BlobPart], { type: entry.mimeType });
      } catch {
        /* fallback cleanly to saved blob */
      }
    }
    await saveDeviceDownload(exportBlob, `${entry.filename}.${entry.ext}`);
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
