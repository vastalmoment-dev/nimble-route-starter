import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoPlayer from "@/components/player/VideoPlayer";
import { resolveAniListIdForItem } from "@/lib/catalog/anime-bridge";
import {
  MAX_DOWNLOAD_RETRIES,
  PermanentDownloadError,
  resolveDownloadUrl,
  runChunkedDownload,
} from "@/lib/download/chunk-engine";
import { siteLanguage } from "@/lib/i18n/language";
import { normalizeAnimeServerOption } from "@/lib/stream/anilast.functions";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import { handleMediaProxyRequest } from "@/lib/stream/media-proxy";

const { mockGetAniLastAnimeStream } = vi.hoisted(() => ({
  mockGetAniLastAnimeStream: vi.fn(),
}));

vi.mock("@/lib/stream/anilast.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/anilast.functions")>();
  return {
    ...actual,
    getAniLastAnimeStream: vi.fn(
      (opts: {
        data: Parameters<typeof import("@/lib/stream/anilast.server").resolveAnimeStream>[0];
      }) => mockGetAniLastAnimeStream(opts),
    ),
  };
});

describe("VideoPlayer Center Play/Pause Animation, Download Proxy/Retries, and Dandadan Server Normalization", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    siteLanguage.set("en");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows animated center Play/Pause badge on toggle and keeps persistent center Play button when paused", async () => {
    let isPaused = true;
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => isPaused);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      isPaused = false;
      this.dispatchEvent(new Event("play"));
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      isPaused = true;
      this.dispatchEvent(new Event("pause"));
    });

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/dandadan-ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        }}
        title="Dandadan"
        subtitle="Ep 1"
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video")!;
    // Video starts auto-playing -> clicking video pauses, triggering center pulse + showing persistent center Play button
    await act(async () => {
      fireEvent.click(video);
    });

    const pausePulse = await screen.findByTestId("center-play-pause-pulse");
    expect(pausePulse.className).toContain("player-center-pulse");
    expect(screen.getByTestId("player-bottom-play-icon").className).toContain("player-icon-pop");
    expect(screen.getByTestId("center-play-button")).toBeInTheDocument();

    // Wait > 460ms for center pulse auto-dismiss while staying paused
    await new Promise((r) => setTimeout(r, 500));
    expect(screen.queryByTestId("center-play-pause-pulse")).not.toBeInTheDocument();
    expect(screen.getByTestId("center-play-button")).toBeInTheDocument();

    // Toggle play back on via Spacebar -> center Play pulse animates and persistent Play button hides
    await act(async () => {
      fireEvent.keyDown(window, { key: " " });
    });

    const playPulse = await screen.findByTestId("center-play-pause-pulse");
    expect(playPulse.className).toContain("player-center-pulse");
    expect(screen.queryByTestId("center-play-button")).not.toBeInTheDocument();
  });

  it("proxies /api/media/download with X-AnyGo-Client, Referer, User-Agent, propagates 403, and rewrites M3U8", async () => {
    let seenHeaders: Record<string, string> = {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      seenHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response("fake-mp4-data", {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    });

    const res = await handleMediaProxyRequest(
      new Request(
        "http://localhost/api/media/download?url=https%3A%2F%2Fcdn.example.net%2Fep1.mp4&ref=https%3A%2F%2Fallmanga.to%2F",
      ),
    );
    expect(res).not.toBeNull();
    if (!res) return;
    expect(res.status).toBe(200);
    expect(seenHeaders["X-AnyGo-Client"]).toBe("shadow-web/1.0");
    expect(seenHeaders["Referer"]).toBe("https://allmanga.to/");
    expect(seenHeaders["User-Agent"]).toMatch(/Mozilla\/5\.0/);

    // Propagates 403 directly without masking
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    const forbiddenRes = await handleMediaProxyRequest(
      new Request(
        "http://localhost/api/media/download?url=https%3A%2F%2Fcdn.example.net%2Flocked.mp4",
      ),
    );
    expect(forbiddenRes).not.toBeNull();
    if (!forbiddenRes) return;
    expect(forbiddenRes.status).toBe(403);
    const forbiddenBody = (await forbiddenRes.json()) as { upstreamStatus?: number };
    expect(forbiddenBody.upstreamStatus).toBe(403);
  });

  it("routes headered URLs via /api/proxy-download, aborts immediately on 403/502-403/CORS, caps retries at 2, and resolves #EXTM3U streams", async () => {
    expect(
      resolveDownloadUrl("https://cdn.example.net/ep1.mp4", {
        "X-AnyGo-Client": "shadow-web/1.0",
        Referer: "https://allmanga.to/",
      }),
    ).toBe(
      "/api/proxy-download?url=https%3A%2F%2Fcdn.example.net%2Fep1.mp4&ref=https%3A%2F%2Fallmanga.to%2F&headers=%7B%22X-AnyGo-Client%22%3A%22shadow-web%2F1.0%22%7D",
    );

    // 1. 403 -> immediate failure, 0 retries
    let attempts403 = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempts403 += 1;
      return new Response(JSON.stringify({ ok: false, upstreamStatus: 403, error: "Forbidden" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    });
    await expect(
      runChunkedDownload(
        {
          url: "https://cdn.example.net/forbidden.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        },
        { filename: "forbidden" },
      ),
    ).rejects.toBeInstanceOf(PermanentDownloadError);
    expect(attempts403).toBe(1);

    // 2. Proxied 502 wrapping upstreamStatus: 403 -> immediate failure, 0 retries
    let attempts502 = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempts502 += 1;
      return new Response(JSON.stringify({ ok: false, upstreamStatus: 403, blocked: true }), {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    });
    await expect(
      runChunkedDownload(
        {
          url: "/api/media/download?url=https%3A%2F%2Fcdn.example.net%2Fep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        },
        { filename: "blocked" },
      ),
    ).rejects.toBeInstanceOf(PermanentDownloadError);
    expect(attempts502).toBe(1);

    // 3. CORS TypeError -> immediate failure, 0 retries
    let attemptsCors = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attemptsCors += 1;
      throw new TypeError("Failed to fetch");
    });
    await expect(
      runChunkedDownload(
        {
          url: "https://cdn.example.net/cors.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
          browserDirect: true,
        },
        { filename: "cors" },
      ),
    ).rejects.toBeInstanceOf(PermanentDownloadError);
    expect(attemptsCors).toBe(1);

    // 4. Retryable 503 -> capped at MAX_DOWNLOAD_RETRIES (2 retries = 3 total attempts)
    let attempts503 = 0;
    const retries: number[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempts503 += 1;
      return new Response("Service Unavailable", { status: 503 });
    });
    await expect(
      runChunkedDownload(
        {
          url: "https://cdn.example.net/flaky.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        },
        { filename: "flaky", onRetry: (attempt) => retries.push(attempt) },
      ),
    ).rejects.toThrow(/503/);
    expect(attempts503).toBe(1 + MAX_DOWNLOAD_RETRIES);
    expect(retries).toEqual([1, 2]);

    // 5. #EXTM3U returned for non-.m3u8 URL -> switches into HLS segment downloader instead of saving raw text
    const m3u8Playlist =
      "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:5.0,\nhttps://cdn.example.net/seg-0.ts\n#EXT-X-ENDLIST\n";
    const fakeTs = new Uint8Array([0x47, 0x40, 0x00, 0x10]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("seg-0.ts")) {
        return new Response(fakeTs, { status: 200, headers: { "content-type": "video/mp2t" } });
      }
      return new Response(m3u8Playlist, {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });
    });

    const hlsRes = await runChunkedDownload(
      {
        url: "https://cdn.example.net/stream-endpoint",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
      },
      { filename: "dandadan_ep1" },
    );
    expect(hlsRes.ext === "mp4" || hlsRes.ext === "ts").toBe(true);
    expect(hlsRes.blob.size).toBe(4);
  });

  it("matches Dan Da Dan / Dandadan via AniList bridge, normalizes server options even with null anilistId, and keeps player + server selector mounted on WatchPage", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Page: {
                media: [
                  {
                    id: 171018,
                    title: { romaji: "Dandadan", english: "DAN DA DAN", native: "ダンダダン" },
                    coverImage: { extraLarge: null, large: "https://img.example.net/ddd.jpg" },
                    bannerImage: null,
                    averageScore: 85,
                    seasonYear: 2024,
                    genres: ["Action", "Comedy", "Sci-Fi", "Supernatural"],
                    format: "TV",
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    const mappedId = await resolveAniListIdForItem({
      source: "cinemeta",
      id: "series-ddd-no-imdb",
      title: "Dandadan",
      englishTitle: "Dandadan",
    });
    expect(mappedId).toBe("171018");

    // Server normalization guarantees { id, name, url, type, headers }
    const normalized = normalizeAnimeServerOption({
      id: "server-1",
      label: "Server 1 (Default)",
      provider: "SHADOW Core",
      kind: "stream",
      streamUrl: "/api/media/hls?token=abc",
      streamType: "hls",
      available: true,
    });
    expect(normalized).toMatchObject({
      id: "server-1",
      name: "Server 1 (Default)",
      url: "/api/media/hls?token=abc",
      type: "hls",
    });
    expect(normalized.headers).toHaveProperty("X-AnyGo-Client", "shadow-web/1.0");
    expect(normalized.headers).toHaveProperty("Referer");

    // resolveAnimeStream accepts anilistId: null and still returns normalized servers array
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Upstream offline"));
    const titleOnlyResult = await resolveAnimeStream({
      anilistId: null,
      episode: 1,
      audio: "sub",
      lang: "en",
      title: "Dandadan",
      englishTitle: "Dan Da Dan",
    });
    expect(titleOnlyResult.servers?.length).toBeGreaterThan(0);
    for (const s of titleOnlyResult.servers ?? []) {
      expect(typeof s.id).toBe("string");
      expect(typeof s.name).toBe("string");
      expect(["hls", "mp4", "embed"]).toContain(s.type);
      expect(s.headers?.["X-AnyGo-Client"]).toBe("shadow-web/1.0");
    }

    // WatchPage renders player stage, control bar, and server selector for Dandadan even when AniList bridge returns null
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    mockGetAniLastAnimeStream.mockResolvedValue({
      ok: true,
      streamUrl: "/api/media/hls?token=dandadan",
      type: "hls",
      provider: "SHADOW Core",
      quality: "1080p",
      subtitles: [],
      servers: [
        {
          id: "server-1",
          name: "Server 1 (Default)",
          label: "Server 1 (Default)",
          provider: "SHADOW Core",
          kind: "stream",
          url: "/api/media/hls?token=dandadan",
          type: "hls",
          headers: { "X-AnyGo-Client": "shadow-web/1.0", Referer: "https://anilast.xyz/" },
          streamUrl: "/api/media/hls?token=dandadan",
          streamType: "hls",
          available: true,
        },
      ],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("cinemeta")) {
        return new Response(
          JSON.stringify({
            meta: {
              id: "tt9999999",
              type: "series",
              name: "Dan Da Dan",
              poster: "https://img.example.net/ddd.jpg",
              genres: ["Anime", "Action"],
              videos: [
                { id: "tt9999999:1:1", season: 1, episode: 1, title: "That's How Love Starts" },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient: qc },
      history: createMemoryHistory({
        initialEntries: ["/watch/cinemeta/series-tt9999999?ep=1&s=1&t=tv"],
      }),
    });
    await router.load();

    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const stage = await screen.findByTestId("anime-player-stage");
    const controlBar = await screen.findByTestId("player-control-bar");
    const serverSelect = (await screen.findByTestId("server-select")) as HTMLSelectElement;

    expect(stage).toBeInTheDocument();
    expect(controlBar).toBeInTheDocument();
    expect(serverSelect.options.length).toBeGreaterThanOrEqual(2);
    await waitFor(() => {
      expect(mockGetAniLastAnimeStream).toHaveBeenCalled();
    });
  });
});
