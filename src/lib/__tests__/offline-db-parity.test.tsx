import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadButton } from "@/components/media/DownloadButton";
import { offlineLibrary, type OfflineMediaEntry } from "@/lib/download/offline-db";
import { downloads } from "@/lib/download/store";
import { siteLanguage } from "@/lib/i18n/language";
import { fetchMangaChaptersList } from "@/lib/manga/mangadex";

const { mockGetAnimeHeavenDownloadStream } = vi.hoisted(() => ({
  mockGetAnimeHeavenDownloadStream: vi.fn(),
}));

vi.mock("@/lib/stream/animeheaven.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/animeheaven.functions")>();
  return {
    ...actual,
    getAnimeHeavenDownloadStream: vi.fn(
      (opts: {
        data: Parameters<
          typeof import("@/lib/stream/animeheaven.server").resolveAnimeHeavenStream
        >[0];
      }) => mockGetAnimeHeavenDownloadStream(opts),
    ),
  };
});

vi.mock("@/lib/stream/media.functions", () => ({
  getMediaStream: vi.fn().mockResolvedValue({
    ok: false,
    streamUrl: null,
    type: "hls",
    provider: "SHADOW Stream",
    subtitles: [],
    sources: [],
    embedFallbacks: [],
  }),
}));

/** Minimal synchronous-async IndexedDB shim so offline-db reads/writes run end-to-end in JSDOM/Vitest. */
function installInMemoryIndexedDb(): () => void {
  const stores = new Map<string, Map<string, unknown>>();
  const keyPaths = new Map<string, string>();
  const storeIndexes = new Map<string, Map<string, string>>();
  const originalIndexedDb = globalThis.indexedDB;

  const ensureStore = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };

  const makeRequest = <T,>(executor: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === "function") {
          (req.onsuccess as (ev: Event) => void)(new Event("success"));
        }
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === "function") {
          (req.onerror as (ev: Event) => void)(new Event("error"));
        }
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const fakeDb = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      ensureStore(name);
      keyPaths.set(name, opts?.keyPath ?? "id");
      if (!storeIndexes.has(name)) storeIndexes.set(name, new Map());
      return {
        createIndex: (idxName: string, idxKeyPath: string) => {
          storeIndexes.get(name)!.set(idxName, idxKeyPath);
        },
      };
    },
    transaction: (storeNames: string | string[]) => {
      void storeNames;
      const tx: Record<string, unknown> = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (name: string) => {
          const map = ensureStore(name);
          const kp = keyPaths.get(name) ?? "id";
          return {
            put: (value: Record<string, unknown>) =>
              makeRequest(() => {
                const k = String(value[kp]);
                map.set(k, value);
                return k;
              }),
            get: (key: string) => makeRequest(() => map.get(String(key))),
            getAll: () => makeRequest(() => Array.from(map.values())),
            getAllKeys: () => makeRequest(() => Array.from(map.keys())),
            delete: (key: string) =>
              makeRequest(() => {
                map.delete(String(key));
                return undefined;
              }),
            clear: () =>
              makeRequest(() => {
                map.clear();
                return undefined;
              }),
            index: (idxName: string) => {
              const field = storeIndexes.get(name)?.get(idxName) ?? idxName;
              return {
                getAll: (filterVal: unknown) =>
                  makeRequest(() =>
                    Array.from(map.values()).filter(
                      (row) => (row as Record<string, unknown>)[field] === filterVal,
                    ),
                  ),
                getAllKeys: (filterVal: unknown) =>
                  makeRequest(() =>
                    Array.from(map.entries())
                      .filter(([, row]) => (row as Record<string, unknown>)[field] === filterVal)
                      .map(([k]) => k),
                  ),
              };
            },
          };
        },
      };
      queueMicrotask(() => {
        if (typeof tx.oncomplete === "function") {
          (tx.oncomplete as (ev: Event) => void)(new Event("complete"));
        }
      });
      return tx;
    },
  };

  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        const req: Record<string, unknown> = {
          result: fakeDb,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => {
          if (typeof req.onupgradeneeded === "function") {
            (req.onupgradeneeded as (ev: Event) => void)(new Event("upgradeneeded"));
          }
          if (typeof req.onsuccess === "function") {
            (req.onsuccess as (ev: Event) => void)(new Event("success"));
          }
        });
        return req;
      },
    },
  });

  return () => {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: originalIndexedDb,
    });
  };
}

function createMinimalValidMp4Bytes(): Uint8Array<ArrayBuffer> {
  const mkBox = (type: string, body: Uint8Array): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concat = (...parts: Uint8Array[]) => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const mvhdBody = new Uint8Array(100);
  new DataView(mvhdBody.buffer).setUint32(12, 1000);
  new DataView(mvhdBody.buffer).setUint32(16, 5000);
  const moov = mkBox("moov", mkBox("mvhd", mvhdBody));
  const ftyp = mkBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));
  const mdat = mkBox("mdat", new Uint8Array([0, 0, 0, 1]));
  return concat(ftyp, moov, mdat);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("offline-db parity across movies, K-dramas, anime, and manga without regressions", () => {
  let restoreIndexedDb: (() => void) | null = null;

  beforeEach(async () => {
    window.localStorage.clear();
    siteLanguage.set("en");
    downloads.resetForTest();
    mockGetAnimeHeavenDownloadStream.mockReset();
    restoreIndexedDb = installInMemoryIndexedDb();
    await offlineLibrary.clear();
  });

  afterEach(async () => {
    cleanup();
    await offlineLibrary.clear();
    vi.restoreAllMocks();
    downloads.resetForTest();
    restoreIndexedDb?.();
    restoreIndexedDb = null;
  });

  it("saves and lists Hollywood movies, multi-episode K-Dramas, and legacy Anime entries side-by-side with full backward compatibility", async () => {
    const movieId = offlineLibrary.buildId({
      source: "tmdb",
      id: "693134",
      season: 1,
      episode: 1,
      audio: "sub",
      lang: "en",
      includeSubtitles: true,
    });
    const movieEntry: OfflineMediaEntry = {
      id: movieId,
      source: "tmdb",
      itemId: "693134",
      season: 1,
      episode: 1,
      audio: "sub",
      lang: "en",
      includeSubtitles: true,
      title: "Dune: Part Two",
      poster: "https://image.tmdb.org/t/p/w500/dune2.jpg",
      mediaType: "movie",
      section: "hollywood",
      category: "movie",
      subtitles: [{ url: "/api/media/sub?ref=en1", lang: "en", label: "English" }],
      filename: "dune-part-two-en",
      ext: "mp4",
      mimeType: "video/mp4",
      byteSize: 2048,
      savedAt: 1700000003000,
      videoBlob: new Blob(["movie-bytes"], { type: "video/mp4" }),
      subtitleVtt: "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nArrakis\n",
    };

    const kdramaS1E3Id = offlineLibrary.buildId({
      source: "tmdb",
      id: "999001",
      season: 1,
      episode: 3,
      audio: "sub",
      lang: "en",
      includeSubtitles: true,
    });
    const kdramaS2E1Id = offlineLibrary.buildId({
      source: "tmdb",
      id: "999001",
      season: 2,
      episode: 1,
      audio: "sub",
      lang: "en",
      includeSubtitles: false,
    });
    const kdramaEntry1: OfflineMediaEntry = {
      id: kdramaS1E3Id,
      source: "tmdb",
      itemId: "999001",
      season: 1,
      episode: 3,
      audio: "sub",
      lang: "en",
      includeSubtitles: true,
      title: "Signal",
      poster: null,
      mediaType: "tv",
      section: "k-dramas",
      category: "kdrama",
      subtitles: [{ url: "/api/media/sub?ref=ko-en", lang: "en", label: "English" }],
      filename: "signal-s1e3",
      ext: "mp4",
      mimeType: "video/mp4",
      byteSize: 1024,
      savedAt: 1700000002000,
      videoBlob: new Blob(["kdrama-s1e3"], { type: "video/mp4" }),
      subtitleVtt: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSignal\n",
    };
    const kdramaEntry2: OfflineMediaEntry = {
      ...kdramaEntry1,
      id: kdramaS2E1Id,
      season: 2,
      episode: 1,
      includeSubtitles: false,
      subtitles: undefined,
      subtitleVtt: null,
      filename: "signal-s2e1",
      savedAt: 1700000002500,
    };

    // Legacy anime entry stored without section, category, or subtitles fields
    const legacyAnimeId = offlineLibrary.buildId({
      source: "anilist",
      id: "171018",
      season: 1,
      episode: 1,
      audio: "sub",
      lang: "en",
    });
    const legacyAnimeEntry: OfflineMediaEntry = {
      id: legacyAnimeId,
      source: "anilist",
      itemId: "171018",
      season: 1,
      episode: 1,
      audio: "sub",
      lang: "en",
      title: "Dandadan",
      poster: null,
      mediaType: "tv",
      filename: "dandadan-ep1",
      ext: "mp4",
      mimeType: "video/mp4",
      byteSize: 512,
      savedAt: 1700000001000,
      videoBlob: new Blob(["anime-ep1"], { type: "video/mp4" }),
    };

    expect(await offlineLibrary.save(legacyAnimeEntry)).toBe(true);
    expect(await offlineLibrary.save(kdramaEntry1)).toBe(true);
    expect(await offlineLibrary.save(kdramaEntry2)).toBe(true);
    expect(await offlineLibrary.save(movieEntry)).toBe(true);

    const list = await offlineLibrary.list();
    expect(list.map((row) => row.id)).toEqual([movieId, kdramaS2E1Id, kdramaS1E3Id, legacyAnimeId]);

    // Hollywood movie summary carries category/section/subtitles
    expect(list[0]).toMatchObject({
      section: "hollywood",
      category: "movie",
      mediaType: "movie",
      includeSubtitles: true,
      subtitles: [{ url: "/api/media/sub?ref=en1", lang: "en", label: "English" }],
    });

    // K-Drama episodes preserve distinct season/episode metadata
    expect(list[1]).toMatchObject({
      section: "k-dramas",
      category: "kdrama",
      season: 2,
      episode: 1,
    });
    expect(list[2]).toMatchObject({
      section: "k-dramas",
      category: "kdrama",
      season: 1,
      episode: 3,
    });

    // Legacy anime entry loads cleanly with optional fields omitted
    expect(list[3]).toMatchObject({ source: "anilist", itemId: "171018", title: "Dandadan" });
    expect(list[3].section).toBeUndefined();
    expect(list[3].category).toBeUndefined();

    const fetched = await offlineLibrary.get(kdramaS1E3Id);
    expect(fetched?.subtitleVtt).toContain("Signal");
    await offlineLibrary.remove(kdramaS2E1Id);
    expect((await offlineLibrary.list()).map((r) => r.id)).not.toContain(kdramaS2E1Id);

    // Manga API module stays intact
    expect(typeof fetchMangaChaptersList).toBe("function");
  });

  it("disables DownloadButton cleanly with the embed-unavailable tooltip when a non-anime title has only embed servers", () => {
    render(
      <DownloadButton
        item={{
          source: "tmdb",
          id: "777001",
          title: "Obscure Nollywood Film",
          mediaType: "movie",
          section: "nollywood",
        }}
        preferredStream={null}
        streamAvailable={false}
        serverId="embed-0"
        serverLabel="Server 1 · EN"
      />,
    );

    const btn = screen.getByTestId("watch-download-button");
    expect(btn).toBeDisabled();
    expect(btn.getAttribute("data-download-available")).toBe("false");
    expect(btn.getAttribute("title")).toBe(
      "Offline download unavailable for this server — try another server",
    );
    expect(btn.getAttribute("aria-label")).toMatch(/Download unavailable for this source/i);
  });

  it("downloads non-anime K-Drama episodes With Subtitles without invoking AnimeHeaven and saves section + category", async () => {
    const mp4Bytes = createMinimalValidMp4Bytes();
    const vttText = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nKorean Drama Sub\n";
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);
      if (url.includes("kdrama-ep2.vtt")) {
        return new Response(vttText, {
          status: 200,
          headers: { "content-type": "text/vtt" },
        });
      }
      if (url.includes("/api/proxy-download")) {
        return new Response(mp4Bytes, {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const saveSpy = vi.spyOn(offlineLibrary, "save");

    render(
      <DownloadButton
        item={{
          source: "tmdb",
          id: "999001",
          title: "Signal",
          mediaType: "tv",
          section: "k-dramas",
        }}
        season={1}
        episode={2}
        audio="sub"
        streamAvailable={true}
        preferredStream={{
          url: "https://cdn.example.net/kdrama/signal-s1e2.mp4",
          type: "mp4",
          provider: "SHADOW Direct",
          isDemo: false,
          subtitles: [
            {
              url: "https://subs.example.net/kdrama-ep2.vtt",
              lang: "en",
              label: "English",
            },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("watch-download-button"));
    expect(screen.getByTestId("download-options-menu")).toBeInTheDocument();
    expect(screen.getByTestId("download-option-sub-subs").textContent).toContain("With Subtitles");

    fireEvent.click(screen.getByTestId("download-option-sub-subs"));

    await waitFor(() => expect(saveSpy).toHaveBeenCalled());
    const savedArg = saveSpy.mock.calls[0]?.[0];
    expect(savedArg).toMatchObject({
      source: "tmdb",
      itemId: "999001",
      season: 1,
      episode: 2,
      section: "k-dramas",
      category: "kdrama",
      includeSubtitles: true,
    });
    expect(savedArg?.subtitleVtt).toContain("Korean Drama Sub");
    expect(mockGetAnimeHeavenDownloadStream).not.toHaveBeenCalled();
    expect(requestedUrls.some((u) => u.includes("/api/proxy-download"))).toBe(true);
  });
});
