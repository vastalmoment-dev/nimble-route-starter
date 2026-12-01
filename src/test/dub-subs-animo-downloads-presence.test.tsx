import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadsTray } from "@/components/media/DownloadsTray";
import { WatchlistPage } from "@/components/media/WatchlistPage";
import { downloadStream } from "@/lib/download/downloader";
import { embedSubtitlesInMp4 } from "@/lib/download/mp4-subs";
import { downloads } from "@/lib/download/store";
import {
  clearPresenceStore,
  getWatcherCount,
  leaveWatcher,
  touchWatcher,
} from "@/lib/presence/presence-store";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import { fetchAnimoTvSlashSources, resolveAnimoTvSlashOrgMirrors } from "@/lib/stream/animotvslash";
import { convertSubtitleToVtt } from "@/lib/stream/media-proxy";

vi.mock("@/lib/stream/anilast.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/anilast.functions")>();
  return {
    ...actual,
    getAniLastAnimeStream: async (opts: { data: Parameters<typeof resolveAnimeStream>[0] }) => {
      const server = await import("@/lib/stream/anilast.server");
      return server.resolveAnimeStream(opts.data);
    },
  };
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeIsoBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  let len = 8;
  for (const p of parts) len += p.byteLength;
  const out = new Uint8Array(len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let cursor = 8;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.byteLength;
  }
  return out;
}

function buildMinimalValidMp4(): Uint8Array {
  const ftyp = makeIsoBox("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isommp41"));

  const mvhdPayload = new Uint8Array(100);
  const mvhdView = new DataView(mvhdPayload.buffer);
  mvhdView.setUint32(16, 1000, false); // timescale
  mvhdView.setUint32(20, 10_000, false); // duration
  mvhdView.setUint32(96, 2, false); // next_track_id = 2
  const mvhd = makeIsoBox("mvhd", mvhdPayload);

  const tkhdPayload = new Uint8Array(84);
  const tkhdView = new DataView(tkhdPayload.buffer);
  tkhdView.setUint32(12, 1, false); // track_id = 1
  tkhdView.setUint32(20, 10_000, false);
  tkhdView.setUint32(76, 1920 << 16, false);
  tkhdView.setUint32(80, 1080 << 16, false);
  const tkhd = makeIsoBox("tkhd", tkhdPayload);

  const stcoPlaceholder = new Uint8Array(12);
  const stco = makeIsoBox("stco", stcoPlaceholder);
  const stbl = makeIsoBox("stbl", stco);
  const minf = makeIsoBox("minf", stbl);
  const mdia = makeIsoBox("mdia", minf);
  const videoTrak = makeIsoBox("trak", tkhd, mdia);

  const moov = makeIsoBox("moov", mvhd, videoTrak);
  const mdatPayload = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
  const mdat = makeIsoBox("mdat", mdatPayload);

  // Set original video stco chunk offset pointing to mdat payload right after ftyp + moov
  const origMdatDataOffset = ftyp.byteLength + moov.byteLength + 8;
  const patchedMoov = new Uint8Array(moov);
  const moovStr = new TextDecoder("latin1").decode(patchedMoov);
  const stcoIdx = moovStr.indexOf("stco");
  expect(stcoIdx).toBeGreaterThan(0);
  new DataView(patchedMoov.buffer).setUint32(stcoIdx + 12, origMdatDataOffset, false);

  const full = new Uint8Array(ftyp.byteLength + patchedMoov.byteLength + mdat.byteLength);
  full.set(ftyp, 0);
  full.set(patchedMoov, ftyp.byteLength);
  full.set(mdat, ftyp.byteLength + patchedMoov.byteLength);
  return full;
}

describe("AnimoTVSlash backup provider, subtitle conversion, and Dub subtitle parity", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("converts SRT and ASS subtitles (filtering vector drawings) to WEBVTT", () => {
    const srt = "1\n00:00:01,250 --> 00:00:03,500\nHello <b>world</b>!\n";
    const fromSrt = convertSubtitleToVtt(srt);
    expect(fromSrt).toContain("WEBVTT");
    expect(fromSrt).toContain("00:00:01.250 --> 00:00:03.500");
    expect(fromSrt).toContain("Hello <b>world</b>!");

    const ass = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:02.10,0:00:05.40,Default,,0,0,0,,{\\an8}Magic Knight\\NLine Two",
      "Dialogue: 0,0:00:06.00,0:00:07.00,Signs,,0,0,0,,{\\p1}m 0 0 l 100 0{\\p0}",
    ].join("\n");
    const fromAss = convertSubtitleToVtt(ass);
    expect(fromAss).toContain("00:00:02.100 --> 00:00:05.400");
    expect(fromAss).toContain("Magic Knight\nLine Two");
    expect(fromAss).not.toContain("m 0 0 l 100 0");
  });

  it("fetches AnimoTVSlash streams and attaches English subtitles on Dub when primary hosts fail", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("animotvslash.ru/api/stream/sources/animo-ss")) {
        expect(url).toContain("anilistId=97940");
        expect(url).toContain("lang=dub");
        return new Response(
          JSON.stringify({
            lang: "dub",
            sources: [
              { url: "https://cdn.animo-backup.example.net/ep1/dub.m3u8", quality: "1080p" },
            ],
            subtitles: [
              {
                url: "https://cdn.animo-backup.example.net/ep1/signs.ass",
                lang: "en",
                label: "English Signs / Songs",
              },
              {
                url: "https://cdn.animo-backup.example.net/ep1/full-en.ass",
                lang: "en",
                label: "English (Full)",
              },
              {
                url: "https://cdn.animo-backup.example.net/ep1/sprite.vtt",
                kind: "thumbnails",
                label: "Thumbnails",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://cdn.animo-backup.example.net/ep1/dub.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000\n1080.m3u8\n", {
          status: 200,
        });
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(JSON.stringify({ mappings: { imdb_id: "tt7441658", mal_id: 34572 } }), {
          status: 200,
        });
      }
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 34572,
                format: "TV",
                title: {
                  english: "Black Clover",
                  romaji: "Black Clover",
                  native: "ブラッククローバー",
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const directAnimo = await fetchAnimoTvSlashSources({
      anilistId: "97940",
      episode: 1,
      audio: "dub",
    });
    expect(directAnimo.sources).toHaveLength(1);
    // Full dialogue ordered before Signs / Songs, thumbnails excluded
    expect(directAnimo.subtitles.map((s) => s.label)).toEqual([
      "English (Full)",
      "English Signs / Songs",
    ]);

    const resolvedDub = await resolveAnimeStream({
      anilistId: "97940",
      malId: 34572,
      episode: 1,
      audio: "dub",
      lang: "en",
      title: "Black Clover",
    });
    expect(resolvedDub.ok).toBe(true);
    expect(resolvedDub.streamUrl).toContain("/api/media/segment?token=");
    expect(resolvedDub.subtitles.length).toBeGreaterThanOrEqual(2);
    expect(resolvedDub.subtitles[0]?.label).toBe("English (Full)");
  });

  it("extracts base64 episode mirrors from animotvslash.org when needed", async () => {
    const iframeEncoded = Buffer.from(
      '<iframe src="https://mirror.example.org/embed/ep-12"></iframe>',
      "utf8",
    ).toString("base64");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.startsWith("https://animotvslash.org/?s=")) {
        return new Response(
          `<a href="https://animotvslash.org/anime/frieren/" title="Frieren: Beyond Journey's End">Frieren</a>`,
          { status: 200 },
        );
      }
      if (url === "https://animotvslash.org/frieren-episode-12/") {
        return new Response(
          `<select><option value="${iframeEncoded}">Mirror Animo HD</option></select>`,
          { status: 200 },
        );
      }
      if (url === "https://mirror.example.org/embed/ep-12") {
        return new Response(`<html><title>Stream</title><body>${"a".repeat(200)}</body></html>`, {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const mirrors = await resolveAnimoTvSlashOrgMirrors({
      titles: ["Frieren"],
      episode: 12,
      audio: "sub",
    });
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0]?.url).toBe("https://mirror.example.org/embed/ep-12");
    expect(mirrors[0]?.label).toBe("Mirror Animo HD");
    expect(mirrors[0]?.available).toBe(true);
  });
});

describe("Embedded MP4 subtitles without separate VTT download", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("embeds a tx3g timed-text subtitle track directly inside a valid MP4 buffer", () => {
    const origMp4 = buildMinimalValidMp4();
    const vtt = ["WEBVTT", "", "00:00:00.500 --> 00:00:02.500", "Surpass your limits!", ""].join(
      "\n",
    );

    const embedded = embedSubtitlesInMp4(origMp4, vtt, "en");
    expect(embedded.byteLength).toBeGreaterThan(origMp4.byteLength);

    const ascii = new TextDecoder("latin1").decode(embedded);
    expect(ascii).toContain("tx3g");
    expect(ascii).toContain("sbtl");
    expect(ascii).toContain("SHADOW Subtitles");
    expect(ascii).toContain("Surpass your limits!");

    // Check next_track_id incremented from 2 -> 3 in mvhd
    const mvhdIdx = ascii.indexOf("mvhd");
    expect(mvhdIdx).toBeGreaterThan(0);
    expect(new DataView(embedded.buffer, embedded.byteOffset).getUint32(mvhdIdx + 100, false)).toBe(
      3,
    );
  });

  it("saves ONLY a single video file (never a separate .vtt download) when With Subtitles is selected", async () => {
    const origMp4 = buildMinimalValidMp4();
    const savedNames: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shadow-mock-1");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      const el = origCreate(tagName);
      if (tagName.toLowerCase() === "a") {
        vi.spyOn(el as HTMLAnchorElement, "click").mockImplementation(() => {
          savedNames.push((el as HTMLAnchorElement).download);
        });
      }
      return el;
    }) as typeof document.createElement);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      const decoded = decodeURIComponent(url);
      if (url.startsWith("/api/proxy-download") && decoded.includes("ep5.mp4")) {
        return new Response(new Uint8Array(origMp4), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url.startsWith("/api/proxy-download") && decoded.includes("ep5-en.vtt")) {
        return new Response("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nInside MP4!\n", {
          status: 200,
        });
      }
      return new Response("", { status: 404 });
    });

    const result = await downloadStream(
      {
        url: "https://cdn.example.net/ep5.mp4",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
        subtitles: [{ url: "https://cdn.example.net/ep5-en.vtt", lang: "en", label: "English" }],
      },
      {
        filename: "Black_Clover_E5_DUB",
        includeSubtitles: true,
        lang: "en",
      },
    );

    expect(savedNames).toEqual(["Black_Clover_E5_DUB.mp4"]);
    expect(savedNames.some((n) => n.endsWith(".vtt"))).toBe(false);
    const ab = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(result.blob);
    });
    const bytes = new Uint8Array(ab);
    const txt = new TextDecoder("latin1").decode(bytes);
    expect(txt).toContain("tx3g");
    expect(txt).toContain("Inside MP4!");
  });
});

describe("Minimizable Downloads corner tab + Dedicated /watchlist?tab=downloads view", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    for (const j of downloads.snapshot()) {
      downloads.dismiss(j.id);
    }
    vi.restoreAllMocks();
  });

  it("lets users minimize DownloadsTray into a corner pill and manage queue inside Watchlist Downloads tab", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } =
      await import("@tanstack/react-router");

    // Seed an active/error download job cleanly using start + immediate abort or spy
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("Not Found", { status: 404 }));
    await downloads.start({
      source: "anilist",
      id: "97940",
      episode: 7,
      season: 1,
      title: "Black Clover",
      audio: "dub",
      includeSubtitles: true,
      lang: "en",
      isAnime: true,
    });

    const rootRoute = createRootRoute();
    const watchlistRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/watchlist",
      component: () => (
        <>
          <WatchlistPage initialTab="downloads" />
          <DownloadsTray />
        </>
      ),
    });

    const router = createRouter({
      routeTree: rootRoute.addChildren([watchlistRoute]),
      history: createMemoryHistory({ initialEntries: ["/watchlist?tab=downloads"] }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("downloads-tab-list")).toBeTruthy();
    expect(screen.getByTestId("downloads-tray-expanded")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Minimize downloads tab/i }));
    await waitFor(() => {
      expect(screen.getByTestId("downloads-minimized-tab")).toBeTruthy();
    });
    expect(window.localStorage.getItem("shadow:downloads-minimized")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: /Expand downloads panel/i }));
    await waitFor(() => {
      expect(screen.getByTestId("downloads-tray-expanded")).toBeTruthy();
    });
  });
});

describe("Per-video accurate live viewers, monotonic seq anti-race, and Dub auto-subtitles in WatchPage", () => {
  beforeEach(() => {
    clearPresenceStore();
    window.localStorage.clear();
  });

  afterEach(() => {
    clearPresenceStore();
    vi.restoreAllMocks();
  });

  it("ignores stale leave beacons with lower monotonic seq after a newer mount heartbeat", () => {
    const t0 = 10_000;
    expect(touchWatcher("anilist:97940:ep1", "tab-a", t0, 30_000, 1)).toBe(1);
    expect(touchWatcher("anilist:97940:ep1", "tab-a", t0 + 10, 30_000, 2)).toBe(1);
    // Delayed leave from seq=1 must NOT drop seq=2 active viewer
    expect(leaveWatcher("anilist:97940:ep1", "tab-a", t0 + 20, 1)).toBe(1);
    expect(getWatcherCount("anilist:97940:ep1", t0 + 30)).toBe(1);
    // Genuine leave from seq=2 removes the session
    expect(leaveWatcher("anilist:97940:ep1", "tab-a", t0 + 40, 2)).toBe(0);
  });

  it("scopes live watcher heartbeats strictly to each anime episode and enables subtitles on Dub", async () => {
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    const presenceRoomsJoined: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/presence")) {
        const rawBody =
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "";
        if (rawBody) {
          const parsed = JSON.parse(rawBody) as { showKey?: string; action?: string };
          if (parsed.action === "heartbeat" && parsed.showKey) {
            presenceRoomsJoined.push(parsed.showKey);
          }
        }
        return new Response(JSON.stringify({ ok: true, count: 3 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 97940,
                idMal: 34572,
                format: "TV",
                episodes: 170,
                title: {
                  english: "Black Clover",
                  romaji: "Black Clover",
                  native: "ブラッククローバー",
                },
                genres: ["Action", "Fantasy"],
                coverImage: {
                  extraLarge: "https://s4.anilist.co/cover.jpg",
                  large: "https://s4.anilist.co/cover.jpg",
                },
                bannerImage: "https://s4.anilist.co/banner.jpg",
                description: "Asta strives to become the Wizard King.",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(JSON.stringify({ mappings: { imdb_id: "tt7441658", mal_id: 34572 } }), {
          status: 200,
        });
      }
      if (url.includes("animotvslash.ru/api/stream/sources/animo-ss")) {
        return new Response(
          JSON.stringify({
            lang: "dub",
            sources: [{ url: "https://cdn.example.net/bc-dub.mp4" }],
            subtitles: [{ url: "https://cdn.example.net/bc-en.vtt", lang: "en", label: "English" }],
          }),
          { status: 200 },
        );
      }
      if (url === "https://cdn.example.net/bc-dub.mp4") {
        return new Response("", { status: 200, headers: { "content-type": "video/mp4" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const history = createMemoryHistory({
      initialEntries: ["/watch/anilist/97940?ep=2&audio=dub"],
    });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history,
    });
    await router.load();

    render(<RouterProvider router={router} />);

    // Live presence room reflects the exact episode, never a whole-series bucket
    await waitFor(() => {
      expect(presenceRoomsJoined).toContain("anilist:97940:ep2");
    });
    expect(presenceRoomsJoined).not.toContain("anilist:97940");

    // Dub playback renders VideoPlayer with auto-subtitles enabled
    await waitFor(() => {
      const tracks = document.querySelectorAll("track");
      expect(tracks.length).toBeGreaterThanOrEqual(1);
    });
  });
});
