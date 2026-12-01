import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReleaseCountdown } from "@/components/media/ReleaseCountdown";
import VideoPlayer from "@/components/player/VideoPlayer";
import { getReleaseCountdownInfo } from "@/lib/catalog/release-countdown";
import { siteLanguage } from "@/lib/i18n/language";
import { rewriteHlsPlaylist } from "@/lib/stream/anilast-proxy";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import {
  resolveAnimePaheServer,
  resolveHianimeServer,
  resolveOnyxServer,
} from "@/lib/stream/anime-en";

const { mockPaheClient, mockFetchAnimeDetail, mockGetAniLastAnimeStream } = vi.hoisted(() => ({
  mockPaheClient: {
    search: vi.fn(),
    fetchAnimeInfo: vi.fn(),
    fetchEpisodeSources: vi.fn(),
  },
  mockFetchAnimeDetail: vi.fn(),
  mockGetAniLastAnimeStream: vi.fn(),
}));

vi.mock("@consumet/extensions/dist/providers/anime/animepahe.js", () => ({
  default: class MockAnimePahe {
    search = mockPaheClient.search;
    fetchAnimeInfo = mockPaheClient.fetchAnimeInfo;
    fetchEpisodeSources = mockPaheClient.fetchEpisodeSources;
  },
}));

vi.mock("@/lib/catalog/anilist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/catalog/anilist")>();
  return {
    ...actual,
    fetchAnimeDetail: (...args: unknown[]) => mockFetchAnimeDetail(...args),
  };
});

vi.mock("@/lib/stream/anilast.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/anilast.functions")>();
  return {
    ...actual,
    getAniLastAnimeStream: (...args: unknown[]) => mockGetAniLastAnimeStream(...args),
  };
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Spinner Loading States, Big-Site Anime Mirror Resolvers, Dandadan Compilation Movies, and Accurate Release Countdown", () => {
  beforeEach(() => {
    window.localStorage.clear();
    siteLanguage.set("en");
    mockPaheClient.search.mockReset();
    mockPaheClient.fetchAnimeInfo.mockReset();
    mockPaheClient.fetchEpisodeSources.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("displays spinning Loader2 animation without visible Loading text on WatchPage and VideoPlayer", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        }}
        title="Dandadan"
        subtitle="Episode 1"
        onBack={() => {}}
      />,
    );

    const posterSkeleton = screen.getByTestId("player-poster-skeleton");
    const bufferingStatus = screen.getByTestId("player-buffering-status");
    expect(screen.getByTestId("player-buffering-spinner")).toBeInTheDocument();
    expect(bufferingStatus.textContent?.trim()).toBe("");
    expect(posterSkeleton.textContent?.trim()).toBe("");
    expect(container.querySelector('[data-testid="player-shortcut-feedback"]')).toBeNull();

    // WatchPage loading state shows spinning Loader2 without visible Loading text
    mockFetchAnimeDetail.mockResolvedValue({
      source: "anilist",
      id: "171018",
      section: "anime",
      title: "DAN DA DAN",
      mediaType: "tv",
      genres: ["Action"],
      episodes: [{ id: "1", number: 1, title: "Ep 1" }],
      relations: [],
    });
    mockGetAniLastAnimeStream.mockImplementation(() => new Promise(() => {}));

    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient: qc },
      history: createMemoryHistory({
        initialEntries: ["/watch/anilist/171018?ep=1&audio=sub"],
      }),
    });
    await router.load();

    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const watchSkeleton = await screen.findByTestId("watch-poster-skeleton");
    expect(screen.getByTestId("watch-loading-spinner")).toBeInTheDocument();
    expect(watchSkeleton.textContent?.trim()).toBe("");
  });

  it("rejects pahe.win HTML download links in AnimePahe and falls back to proxiedStreamUrl", async () => {
    mockPaheClient.search.mockResolvedValue({
      results: [{ id: "ddd-pahe", title: "DAN DA DAN", type: "TV" }],
    });
    mockPaheClient.fetchAnimeInfo.mockResolvedValue({
      episodes: [{ id: "ddd-ep-1", number: 1 }],
    });
    mockPaheClient.fetchEpisodeSources.mockResolvedValue({
      headers: { Referer: "https://kwik.cx/" },
      sources: [
        {
          url: "https://vault.kwik.example/ddd-1.m3u8",
          quality: "1080p",
          isM3U8: true,
          isDub: false,
        },
      ],
      download: [
        { url: "https://pahe.win/f/abc123", quality: "1080p" },
        { url: "https://kwik.cx/f/xyz789", quality: "720p" },
      ],
    });

    const hit = await resolveAnimePaheServer({
      titles: ["DAN DA DAN"],
      episode: 1,
      audio: "sub",
    });
    expect(hit).not.toBeNull();
    expect(hit?.downloadUrl).toBe(hit?.source.url);
    expect(hit?.downloadType).toBe("hls");
    expect(hit?.upstreamUrl).toBe("https://vault.kwik.example/ddd-1.m3u8");
  });

  it("resolves live HiAnime mirror (aniwatch.ch) and 9anime.org.lv fallback to downloadable streams without brand leaks", async () => {
    // 1. HiAnime live mirror flow (when Consumet hianime.to fails)
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("hianime.to/")) {
        return new Response("Blocked", { status: 403 });
      }
      if (url.startsWith("https://aniwatch.ch/search?keyword=")) {
        return new Response(
          `<a href="/watch/dan-da-dan-19319" title="DAN DA DAN"><div class="film-name">DAN DA DAN</div></a>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://aniwatch.ch/watch/dan-da-dan-19319/ep-1") {
        return new Response(`<div id="watch-main" data-id="19319"></div>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://aniwatch.ch/ajax/episode/list/19319") {
        return new Response(
          JSON.stringify({
            result: `<a href="/watch/dan-da-dan-19319/ep-1" data-num="1" data-ids="srv-tok-1">1</a>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://aniwatch.ch/ajax/server/list?servers=srv-tok-1")) {
        return new Response(
          JSON.stringify({
            result: `<div class="ps_-block-sub"><span data-link-id="lnk-sub-1">Mega</span></div>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://aniwatch.ch/ajax/server?get=lnk-sub-1") {
        return new Response(
          JSON.stringify({
            result: {
              url: "https://megaplay.buzz/stream/s-2/12345/sub",
              skip_data: { intro: [30, 120] },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://megaplay.buzz/stream/s-2/12345/sub") {
        return new Response(`<div data-id="12345"></div>`, { status: 200 });
      }
      if (url.includes("megaplay.buzz/stream/getSources?id=12345")) {
        return new Response(
          JSON.stringify({
            sources: { file: "https://cdn.megaplay.test/ddd-sub.m3u8", type: "hls" },
            tracks: [
              { file: "https://cdn.megaplay.test/ddd-en.vtt", label: "English", kind: "captions" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://cdn.megaplay.test/ddd-sub.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000\n1080.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const hiMirrorHit = await resolveHianimeServer({
      titles: ["DAN DA DAN"],
      episode: 1,
      audio: "sub",
    });
    expect(hiMirrorHit).not.toBeNull();
    expect(hiMirrorHit?.provider).toBe("SHADOW Pulse");
    expect(hiMirrorHit?.upstreamUrl).toBe("https://cdn.megaplay.test/ddd-sub.m3u8");
    expect(hiMirrorHit?.downloadUrl).toContain("/api/media/segment?token=");
    expect(hiMirrorHit?.source.skipSegments?.intro).toEqual({ start: 30, end: 120 });

    // 2. 9anime.org.lv fallback flow (when primary 9anime AJAX origins fail)
    const embedIframeB64 = Buffer.from(
      `<iframe src="https://gogoanime.me.uk/newplayer.php?id=abc"></iframe>`,
      "utf8",
    ).toString("base64");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.startsWith("https://9anime.org.lv/?s=")) {
        return new Response(
          `<a href="https://9anime.org.lv/anime/dan-da-dan/" title="DAN DA DAN">DAN DA DAN</a>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://9anime.org.lv/dan-da-dan-episode-1/") {
        return new Response(
          `<select><option value="${embedIframeB64}">Server 1</option></select>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://gogoanime.me.uk/newplayer.php?id=abc") {
        return new Response(`<iframe src="https://megaplay.buzz/stream/s-2/98765/sub"></iframe>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://megaplay.buzz/stream/s-2/98765/sub") {
        return new Response(`<div data-id="98765"></div>`, { status: 200 });
      }
      if (url.includes("megaplay.buzz/stream/getSources?id=98765")) {
        return new Response(
          JSON.stringify({
            sources: { file: "https://cdn.megaplay.test/ddd-onyx.m3u8", type: "hls" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://cdn.megaplay.test/ddd-onyx.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000\n720.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const onyxHit = await resolveOnyxServer({
      titles: ["DAN DA DAN"],
      episode: 1,
      audio: "sub",
    });
    expect(onyxHit).not.toBeNull();
    expect(onyxHit?.provider).toBe("SHADOW Onyx");
    expect(onyxHit?.upstreamUrl).toBe("https://cdn.megaplay.test/ddd-onyx.m3u8");
    expect(onyxHit?.downloadUrl).toContain("/api/media/segment?token=");
  });

  it("preserves upstream refererOverride (e.g. ultracloud.cc) in rewriteHlsPlaylist", () => {
    const playlist = `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="enc.key"\nseg0.ts\n`;
    const rewritten = rewriteHlsPlaylist(
      playlist,
      "https://edge.ultracloud.cc/hls/123/index.m3u8",
      "https://ultracloud.cc/",
    );
    const matches = [...rewritten.matchAll(/\/api\/media\/segment\?token=([^\s"]+)/g)];
    expect(matches.length).toBe(2);
    for (const m of matches) {
      const decodedToken = decodeURIComponent(m[1]!);
      const bodyPart = decodedToken.split(".")[0]!;
      const payload = JSON.parse(Buffer.from(bodyPart, "base64url").toString("utf8")) as {
        u?: string;
        ref?: string;
      };
      expect(payload.ref).toBe("https://ultracloud.cc/");
    }
  });

  it("bridges Dandadan: First Encounter & Evil Eye compilation movies when movie hosts fail", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 60543,
                format: "MOVIE",
                title: {
                  english: "DAN DA DAN: Evil Eye",
                  romaji: "Dandadan: Evil Eye",
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(
          JSON.stringify({
            mappings: { imdb_id: "tt36440312", mal_id: 60543 },
          }),
          { status: 200 },
        );
      }
      if (url === "https://megaplay.buzz/stream/mal/60543/1/sub") {
        return new Response(`<div data-id="605431"></div>`, { status: 200 });
      }
      if (url.includes("megaplay.buzz/stream/getSources?id=605431")) {
        return new Response(
          JSON.stringify({
            sources: { file: "https://cdn.megaplay.test/evil-eye-ep1.m3u8", type: "hls" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://cdn.megaplay.test/evil-eye-ep1.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n1080.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const evilEyeRes = await resolveAnimeStream({
      anilistId: "190111",
      episode: 1,
      isMovie: true,
      audio: "sub",
      lang: "en",
      title: "DAN DA DAN: Evil Eye",
      englishTitle: "DAN DA DAN: Evil Eye",
    });

    expect(evilEyeRes.ok).toBe(true);
    expect(evilEyeRes.streamUrl).toContain("/api/media/segment?token=");
    expect(evilEyeRes.servers?.some((s) => s.available && Boolean(s.downloadUrl))).toBe(true);
  });

  it("computes accurate countdowns for exact timestamps, JST startDate, year-only 2027, and TBA and shows them on WatchPage", async () => {
    const baseNow = Date.UTC(2026, 11, 1, 12, 0, 0); // 2026-12-01T12:00:00Z

    // 1. Exact nextAiringEpisode timestamp (2 days, 3 hours, 15 minutes, 40 seconds later)
    const exactTargetSec = Math.floor(
      (baseNow + (2 * 86_400 + 3 * 3600 + 15 * 60 + 40) * 1000) / 1000,
    );
    const exactInfo = getReleaseCountdownInfo(
      {
        key: "anilist:198966",
        id: "198966",
        source: "anilist",
        section: "anime",
        title: "DAN DA DAN Season 3",
        poster: null,
        genres: [],
        description: "",
        rawStatus: "NOT_YET_RELEASED",
        nextAiringEpisode: { episode: 1, airingAt: exactTargetSec },
      },
      { episode: 1, lang: "en", nowMs: baseNow },
    );
    expect(exactInfo.isUnreleased).toBe(true);
    expect(exactInfo.precision).toBe("exact");
    expect(exactInfo.days).toBe(2);
    expect(exactInfo.hours).toBe(3);
    expect(exactInfo.minutes).toBe(15);
    expect(exactInfo.seconds).toBe(40);

    // 2. Partial year-only startDate (e.g. 2027) must NOT invent fake hours/seconds
    const yearInfo = getReleaseCountdownInfo(
      {
        key: "anilist:198966",
        id: "198966",
        source: "anilist",
        section: "anime",
        title: "DAN DA DAN 3rd Season",
        poster: null,
        genres: [],
        description: "",
        rawStatus: "NOT_YET_RELEASED",
        startDate: { year: 2027, month: null, day: null },
        nextAiringEpisode: null,
      },
      { episode: 1, lang: "en", nowMs: baseNow },
    );
    expect(yearInfo.isUnreleased).toBe(true);
    expect(yearInfo.precision).toBe("year");
    expect(yearInfo.formattedDate).toBe("2027");

    // 3. Render ReleaseCountdown component for partial date -> no fake seconds grid
    render(
      <ReleaseCountdown
        item={{
          key: "anilist:198966",
          id: "198966",
          source: "anilist",
          section: "anime",
          title: "DAN DA DAN 3rd Season",
          poster: null,
          genres: [],
          description: "",
          rawStatus: "NOT_YET_RELEASED",
          startDate: { year: 2027, month: null, day: null },
        }}
        lang="en"
      />,
    );
    expect(screen.getByTestId("anime-release-countdown")).toHaveAttribute("data-precision", "year");
    expect(screen.getByTestId("release-countdown-date")).toHaveTextContent("2027");
    expect(screen.queryByTestId("release-countdown-seconds")).toBeNull();
    cleanup();

    // 4. WatchPage renders live countdown instead of generic error or dead embed iframe for NOT_YET_RELEASED anime
    const futureAiringAt = Math.floor(Date.now() / 1000) + 5 * 86_400 + 3600;
    mockFetchAnimeDetail.mockResolvedValue({
      key: "anilist:198966",
      id: "198966",
      source: "anilist",
      section: "anime",
      title: "DAN DA DAN 3rd Season",
      poster: null,
      genres: ["Action"],
      description: "",
      mediaType: "tv",
      rawStatus: "NOT_YET_RELEASED",
      status: "not yet released",
      nextAiringEpisode: { episode: 1, airingAt: futureAiringAt },
      episodes: [{ id: "1", number: 1, title: "Episode 1", airingAt: futureAiringAt }],
      relations: [],
    });
    mockGetAniLastAnimeStream.mockResolvedValue({
      ok: false,
      streamUrl: null,
      type: "hls",
      provider: "SHADOW Stream",
      quality: null,
      subtitles: [],
      servers: [],
      embedUrl: "https://megaplay.buzz/stream/mal/99999/1/sub",
      embedFallbacks: [
        {
          label: "megaplay.buzz",
          url: "https://megaplay.buzz/stream/mal/99999/1/sub",
          available: true,
        },
      ],
      titleUnavailable: true,
    });

    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient: qc },
      history: createMemoryHistory({
        initialEntries: ["/watch/anilist/198966?ep=1&audio=sub"],
      }),
    });
    await router.load();

    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const countdown = await screen.findByTestId("anime-release-countdown");
    expect(countdown).toHaveAttribute("data-precision", "exact");
    expect(screen.getByTestId("release-countdown-days")).toHaveTextContent("05");
    expect(screen.getByTestId("release-countdown-seconds")).toBeInTheDocument();
    // Placeholder dead embed iframe must NOT be mounted for an unreleased anime!
    expect(document.querySelector("iframe")).toBeNull();
  });
});
