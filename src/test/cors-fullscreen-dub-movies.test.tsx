import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadButton } from "@/components/media/DownloadButton";
import VideoPlayer from "@/components/player/VideoPlayer";
import { runChunkedDownload, resolveDownloadUrl } from "@/lib/download/chunk-engine";
import { siteLanguage } from "@/lib/i18n/language";
import { handleMediaProxyRequest } from "@/lib/stream/media-proxy";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";

const mockGetAnimeDetail = vi.fn();
const mockGetAniLastAnimeStream = vi.fn();
const mockGetMediaStream = vi.fn();
const mockResolveAniListId = vi.fn();

vi.mock("@/lib/catalog/functions", () => ({
  getAnimeDetail: (...args: unknown[]) => mockGetAnimeDetail(...args),
  getCinemetaDetail: vi.fn(),
  getImdbDetail: vi.fn(),
  getNollywoodDetail: vi.fn(),
  getTmdbDetail: vi.fn(),
  getTvMazeDetail: vi.fn(),
  resolveAniListIdForItem: (...args: unknown[]) => mockResolveAniListId(...args),
}));

vi.mock("@/lib/stream/anilast.functions", async () => {
  const actual = await vi.importActual<typeof import("@/lib/stream/anilast.functions")>(
    "@/lib/stream/anilast.functions",
  );
  return {
    ...actual,
    getAniLastAnimeStream: (...args: unknown[]) => mockGetAniLastAnimeStream(...args),
  };
});

vi.mock("@/lib/stream/media.functions", async () => {
  const actual = await vi.importActual<typeof import("@/lib/stream/media.functions")>(
    "@/lib/stream/media.functions",
  );
  return {
    ...actual,
    getMediaStream: (...args: unknown[]) => mockGetMediaStream(...args),
  };
});

function withProviders(node: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  });
  return <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
}

describe("CORS download proxy, orientation/fullscreen toggle, Dub notice, and Dandadan Movie lookup", () => {
  beforeEach(() => {
    window.localStorage.clear();
    siteLanguage.set("en");
    delete (globalThis as Record<string, unknown>)["Capacitor"];
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>)["Capacitor"];
  });

  it("proxies GET and POST /api/proxy-download with CORS + Content-Disposition headers and SSRF guards", async () => {
    let seenHeaders: Record<string, string> = {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      seenHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response("video-bytes", {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    });

    const postRes = await handleMediaProxyRequest(
      new Request("http://localhost:3000/api/proxy-download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://cdn.example.net/streams/video.mp4",
          headers: { Referer: "https://provider.example/", Origin: "https://provider.example" },
          filename: "Dandadan Ep 1.mp4",
        }),
      }),
    );
    expect(postRes).not.toBeNull();
    expect(postRes?.status).toBe(200);
    expect(postRes?.headers.get("access-control-allow-origin")).toBe("*");
    expect(postRes?.headers.get("content-disposition")).toContain(
      'attachment; filename="Dandadan Ep 1.mp4"',
    );
    expect(seenHeaders["Referer"]).toBe("https://provider.example/");
    expect(seenHeaders["Origin"]).toBe("https://provider.example");

    const blockedSsrf = await handleMediaProxyRequest(
      new Request("http://localhost:3000/api/proxy-download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "http://127.0.0.1:8080/secret.mp4" }),
      }),
    );
    expect(blockedSsrf?.status).toBe(403);

    // Direct 3P HTTP(S) URLs always route via /api/proxy-download in browser downloads
    const proxied = resolveDownloadUrl(
      "https://third-party.example.net/ep2.mp4",
      undefined,
      "ep2.mp4",
    );
    expect(proxied).toBe(
      "/api/proxy-download?url=https%3A%2F%2Fthird-party.example.net%2Fep2.mp4&filename=ep2.mp4",
    );
  });

  it("uses Capacitor Filesystem.downloadFile directly when running on native Capacitor", async () => {
    const downloadFile = vi
      .fn()
      .mockResolvedValue({ path: "file:///storage/emulated/0/Download/dandadan.mp4" });
    (globalThis as Record<string, unknown>)["Capacitor"] = {
      isNativePlatform: () => true,
      Plugins: {
        Filesystem: {
          downloadFile,
        },
      },
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await runChunkedDownload(
      {
        url: "https://cdn.example.net/dandadan-ep1.mp4",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
        headers: { Referer: "https://provider.example/" },
      },
      { filename: "Dandadan_Ep1" },
    );

    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://cdn.example.net/dandadan-ep1.mp4",
        path: "Dandadan_Ep1.mp4",
        directory: "DOCUMENTS",
        headers: { Referer: "https://provider.example/" },
      }),
    );
    expect(result.nativeUri).toBe("file:///storage/emulated/0/Download/dandadan.mp4");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("disables DownloadButton with clear label when no direct .mp4 or .m3u8 stream URL exists", () => {
    render(
      withProviders(
        <DownloadButton
          item={{ source: "anilist", id: "171018", title: "Dandadan", mediaType: "tv" }}
          episode={1}
          streamAvailable={false}
          preferredStream={null}
        />,
      ),
    );
    const btn = screen.getByRole("button", { name: /Download unavailable for this source/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("data-download-available", "false");
  });

  it("supports bottom-right Fullscreen, double-tap/click, safe orientation lock/unlock, and manual Rotate toggle", async () => {
    const lockMock = vi.fn().mockResolvedValue(undefined);
    const unlockMock = vi.fn();
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window.screen, "orientation", {
      value: {
        type: "portrait-primary",
        lock: lockMock,
        unlock: unlockMock,
      },
      configurable: true,
    });

    const reqFs = vi.fn().mockResolvedValue(undefined);
    const exitFs = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
      value: reqFs,
      configurable: true,
    });
    Object.defineProperty(document, "exitFullscreen", {
      value: exitFs,
      configurable: true,
    });

    const { container } = render(
      withProviders(
        <VideoPlayer
          stream={{
            url: "https://cdn.example.net/ep1.mp4",
            type: "mp4",
            provider: "SHADOW",
            isDemo: false,
            subtitles: [],
          }}
          title="Dandadan"
          subtitle="Episode 1"
          onBack={() => {}}
        />,
      ),
    );

    const stage = container.firstElementChild as HTMLDivElement;
    const rotateBtn = screen.getByTestId("player-rotate-toggle");
    const fsBtn = screen.getByTestId("player-fullscreen-toggle");

    // Manual Rotate button toggles landscape orientation + CSS fallback cleanly
    fireEvent.click(rotateBtn);
    await waitFor(() => {
      expect(lockMock).toHaveBeenCalledWith("landscape");
      expect(stage).toHaveAttribute("data-landscape", "true");
    });

    // Clicking Rotate again returns to portrait
    fireEvent.click(rotateBtn);
    await waitFor(() => {
      expect(lockMock).toHaveBeenCalledWith("portrait");
    });

    // Bottom-right Fullscreen button locks landscape on mobile and safely handles throwing iOS Safari orientation lock
    lockMock.mockRejectedValueOnce(new DOMException("Not supported", "NotSupportedError"));
    const prevReqCalls = reqFs.mock.calls.length;
    fireEvent.click(fsBtn);
    await waitFor(() => {
      expect(reqFs.mock.calls.length).toBeGreaterThan(prevReqCalls);
    });

    // Clicking Fullscreen again exits and unlocks orientation
    Object.defineProperty(document, "fullscreenElement", { value: stage, configurable: true });
    fireEvent(document, new Event("fullscreenchange"));
    fireEvent.click(fsBtn);
    await waitFor(() => {
      expect(exitFs).toHaveBeenCalledTimes(1);
      expect(unlockMock).toHaveBeenCalled();
    });
    Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });

    // Double-click desktop trigger invokes fullscreen toggle
    fireEvent.doubleClick(container.querySelector("video")!);
    await waitFor(() => {
      expect(reqFs.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("shows 'Dub Version Not Out Yet' with one-tap Switch to Subbed and NO iframe fallback when Dub is missing", async () => {
    window.localStorage.setItem("shadow.lang", "en");
    mockResolveAniListId.mockResolvedValue("171018");
    mockGetAnimeDetail.mockResolvedValue({
      source: "anilist",
      id: "171018",
      section: "anime",
      title: "Dandadan",
      englishTitle: "DAN DA DAN",
      romajiTitle: "Dandadan",
      mediaType: "tv",
      anilistId: "171018",
      malId: 57334,
      episodes: [{ id: "1", number: 1, title: "Ep 1" }],
      relations: [],
    });
    mockGetAniLastAnimeStream.mockImplementation(async (opts: { data: { audio: string } }) => {
      if (opts.data.audio === "dub") {
        return {
          ok: false,
          streamUrl: null,
          type: "hls",
          provider: "SHADOW Stream",
          quality: null,
          subtitles: [],
          servers: [],
          embedUrl: null,
          embedFallbacks: [],
          dubNotAvailable: true,
          hasSubAvailable: true,
          error: "The English dub version for this episode is not out yet.",
        };
      }
      return {
        ok: true,
        streamUrl: "https://cdn.example.net/dandadan-sub.m3u8",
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
            streamUrl: "https://cdn.example.net/dandadan-sub.m3u8",
            streamType: "hls",
            available: true,
          },
        ],
      };
    });

    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    const router = createRouter({
      routeTree,
      context: { queryClient: qc },
      history: createMemoryHistory({
        initialEntries: ["/watch/anilist/171018?ep=1&audio=dub&lang=en"],
      }),
    });
    await router.load();
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("dub-not-available-state")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/The English dub version for this episode is not out yet\./i),
    ).toBeInTheDocument();
    // Critical: Zero silent external embed iframe
    expect(document.querySelector("iframe")).toBeNull();
    // Download button disabled when source has no direct stream
    const dlBtn = screen.getByTestId("dub-not-available-state")
      ? screen.getByRole("button", { name: /Download unavailable for this source/i })
      : null;
    expect(dlBtn).toBeDisabled();

    // One-tap switch to Subbed (Japanese Audio) switches audio cleanly
    fireEvent.click(screen.getByTestId("switch-to-sub-button"));
    await waitFor(() => {
      expect(mockGetAniLastAnimeStream).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ audio: "sub" }) }),
      );
    });
  });

  it("resolves Dandadan: First Encounter movie across movie providers and shows clear unavailable state when none exist", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 59078,
                format: "MOVIE",
                title: {
                  english: "DAN DA DAN: First Encounter",
                  romaji: "Dandadan: First Encounter",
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
            mappings: { imdb_id: "tt33128658", themoviedb_id: 1327819, mal_id: 59078 },
          }),
          { status: 200 },
        );
      }
      if (url.includes("bingeapi.st/embed/movie/1327819")) {
        return new Response(
          `<html><title>Dandadan Movie</title><body>${"m".repeat(250)}</body></html>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const movieResult = await resolveAnimeStream({
      anilistId: "180845",
      episode: 1,
      isMovie: true,
      audio: "sub",
      lang: "en",
      title: "Dandadan: First Encounter",
      englishTitle: "DAN DA DAN: First Encounter",
    });

    expect(movieResult.embedFallbacks?.some((fb) => fb.url.includes("/movie/"))).toBe(true);
    expect(movieResult.titleUnavailable).toBe(false);

    // Now test complete unavailability for WatchPage -> displays "This title/movie is not available to stream yet"
    mockResolveAniListId.mockResolvedValue("999999");
    mockGetAnimeDetail.mockResolvedValue({
      source: "anilist",
      id: "999999",
      section: "anime",
      title: "Unreleased Anime Movie",
      mediaType: "movie",
      anilistId: "999999",
      episodes: [{ id: "1", number: 1, title: "Full Movie" }],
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
      embedUrl: null,
      embedFallbacks: [],
      titleUnavailable: true,
      error: "This title/movie is not available to stream yet",
    });

    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    const router = createRouter({
      routeTree,
      context: { queryClient: qc },
      history: createMemoryHistory({
        initialEntries: ["/watch/anilist/999999?ep=1&audio=sub&lang=en"],
      }),
    });
    await router.load();
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("stream-unavailable-state")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/This title\/movie is not available to stream yet/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("retry-sources-button")).toHaveTextContent(
      /Retry \/ Check Other Sources/i,
    );
  });
});
