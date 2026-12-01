import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoPlayer from "@/components/player/VideoPlayer";
import { parseMediaPlaylist } from "@/lib/download/hls";
import { downloads } from "@/lib/download/store";
import { siteLanguage } from "@/lib/i18n/language";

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

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Anime download failover, Web Worker origin resolution, and player Landscape controls", () => {
  beforeEach(() => {
    window.localStorage.clear();
    siteLanguage.set("en");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    downloads.clearFinished();
  });

  it("resolves proxy HLS playlist and segment URLs inside Web Worker context without falling back to 127.0.0.1:3000", () => {
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const origLocation = Object.getOwnPropertyDescriptor(globalThis, "location");

    try {
      Object.defineProperty(globalThis, "window", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "location", {
        value: { origin: "https://shadow.example" },
        configurable: true,
        writable: true,
      });

      const playlist = parseMediaPlaylist(
        [
          "#EXTM3U",
          "#EXT-X-TARGETDURATION:6",
          '#EXT-X-KEY:METHOD=AES-128,URI="/api/media/segment?token=key1"',
          "#EXTINF:5.0,",
          "/api/media/segment?token=seg1",
          "#EXTINF:5.0,",
          "/api/anilast/hls?url=https%3A%2F%2Fcdn.example%2Fpart2.ts",
          "#EXT-X-ENDLIST",
        ].join("\n"),
        "/api/anilast/hls?url=https%3A%2F%2Fcdn.example%2Findex.m3u8",
      );

      expect(playlist.key?.uri).toBe("https://shadow.example/api/media/segment?token=key1");
      expect(playlist.segments[0]).toBe("https://shadow.example/api/media/segment?token=seg1");
      expect(playlist.segments[1]).toBe(
        "https://shadow.example/api/anilast/hls?url=https%3A%2F%2Fcdn.example%2Fpart2.ts",
      );
      expect(playlist.segments[0]).not.toContain("127.0.0.1");
    } finally {
      if (origWindow) Object.defineProperty(globalThis, "window", origWindow);
      if (origLocation) Object.defineProperty(globalThis, "location", origLocation);
    }
  });

  it("fails over anime downloads from /api/anilast/hls to /api/proxy-download and backup MP4 sources", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);

      if (url.includes("/api/anilast/hls")) {
        return new Response(JSON.stringify({ ok: false, error: "Upstream blocked" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.includes("/api/proxy-download")) {
        return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }

      return new Response("Not Found", { status: 404 });
    });

    await downloads.start({
      source: "anilist",
      id: "21",
      episode: 1,
      title: "One Piece",
      audio: "sub",
      lang: "en",
      isAnime: true,
      preferredStream: {
        url: "/api/anilast/hls?url=https%3A%2F%2Fcdn.example.net%2Fmaster.m3u8&ref=https%3A%2F%2Fanilast.xyz%2F",
        type: "hls",
        provider: "SHADOW Core",
        isDemo: false,
        sources: [
          {
            url: "/api/anilast/hls?url=https%3A%2F%2Fcdn.example.net%2Fmaster.m3u8&ref=https%3A%2F%2Fanilast.xyz%2F",
            type: "hls",
            label: "Server 1",
            serverId: "server-1",
          },
          {
            url: "https://backup.cdn.example.net/ep1.mp4",
            type: "mp4",
            label: "Server 2 · MP4",
            serverId: "animepahe",
            downloadUrl: "https://backup.cdn.example.net/ep1.mp4",
            downloadType: "mp4",
          },
        ],
      },
    });

    const job = downloads.snapshot().find((j) => j.id.includes(":21:"));
    expect(job?.status).toBe("done");
    expect(requestedUrls.some((u) => u.includes("/api/proxy-download"))).toBe(true);
  });

  it("keeps anime DownloadButton enabled with backup stream when Server 1 is embed-only", async () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });

    try {
      const { RouterProvider, createMemoryHistory, createRouter } =
        await import("@tanstack/react-router");
      const { routeTree } = await import("@/routeTree.gen");

      mockGetAniLastAnimeStream.mockResolvedValue({
        ok: true,
        streamUrl: "/api/media/segment?token=pahe-mp4",
        type: "mp4",
        provider: "SHADOW Stream",
        subtitles: [],
        embedUrl: "https://megaplay.buzz/stream/s-2/12345/sub",
        embedFallbacks: [
          {
            label: "SHADOW Primary",
            url: "https://megaplay.buzz/stream/s-2/12345/sub",
            available: true,
          },
        ],
        sources: [
          {
            url: "/api/media/segment?token=pahe-mp4",
            type: "mp4",
            label: "Server 2 (Backup · Nova)",
            serverId: "animepahe",
            downloadUrl: "/api/media/segment?token=pahe-mp4",
            downloadType: "mp4",
          },
        ],
        servers: [
          {
            id: "server-1",
            label: "Server 1 (Default)",
            provider: "SHADOW Embed",
            kind: "embed",
            streamUrl: null,
            embedUrl: "https://megaplay.buzz/stream/s-2/12345/sub",
            embedFallbacks: [
              {
                label: "SHADOW Primary",
                url: "https://megaplay.buzz/stream/s-2/12345/sub",
                available: true,
              },
            ],
            downloadUrl: null,
            available: true,
          },
          {
            id: "animepahe",
            label: "Server 2 (Backup · Nova)",
            provider: "SHADOW Nova",
            kind: "stream",
            streamUrl: "/api/media/segment?token=pahe-mp4",
            streamType: "mp4",
            downloadUrl: "/api/media/segment?token=pahe-mp4",
            downloadType: "mp4",
            available: true,
          },
        ],
      });

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = requestUrl(input);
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
                  synonyms: [],
                  genres: ["Action"],
                  coverImage: { extraLarge: null, large: null, medium: null },
                  streamingEpisodes: [],
                  externalLinks: [],
                  relations: { edges: [] },
                  characters: { edges: [] },
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/presence")) {
          return new Response(JSON.stringify({ ok: true, count: 3 }), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createRouter({
        routeTree,
        context: { queryClient },
        history: createMemoryHistory({ initialEntries: ["/watch/anilist/97940?ep=1&audio=sub"] }),
      });
      await router.load();

      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      const serverSelect = (await screen.findByTestId("server-select")) as HTMLSelectElement;
      // Switch manually to embed-only Server 1
      fireEvent.change(serverSelect, { target: { value: "server-1" } });

      const embedContainer = await screen.findByTestId("embed-player-container");
      expect(embedContainer).toBeTruthy();

      // Embed player exposes dedicated Landscape toggle button + activates CSS landscape rotation cleanly
      const embedLandscapeBtn = screen.getByTestId("embed-landscape-toggle");
      expect(embedLandscapeBtn.textContent).toMatch(/Landscape/i);
      fireEvent.click(embedLandscapeBtn);
      await waitFor(() => {
        expect(embedContainer).toHaveAttribute("data-landscape", "true");
        expect(embedLandscapeBtn.textContent).toMatch(/Portrait/i);
      });

      // Even while Server 1 embed is active, DownloadButton falls back to Server 2 downloadable MP4
      const dlBtn = screen.getByTestId("watch-download-button");
      expect(dlBtn).not.toBeDisabled();
      expect(dlBtn.getAttribute("data-download-available")).toBe("true");
      expect(dlBtn.getAttribute("data-download-url")).toBe("/api/media/segment?token=pahe-mp4");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origH, configurable: true });
    }
  });

  it("renders visible Landscape toggle label in VideoPlayer control bar and Settings menu", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const lockMock = vi
      .fn()
      .mockRejectedValue(new DOMException("Unsupported", "NotSupportedError"));
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    Object.defineProperty(window.screen, "orientation", {
      value: { type: "portrait-primary", lock: lockMock, unlock: vi.fn() },
      configurable: true,
    });

    const { container } = render(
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
    );

    const stage = container.firstElementChild as HTMLDivElement;
    const rotateBtn = screen.getByTestId("player-rotate-toggle");
    expect(rotateBtn.textContent).toMatch(/Landscape/i);

    fireEvent.click(rotateBtn);
    await waitFor(() => {
      expect(stage).toHaveAttribute("data-landscape", "true");
      expect(rotateBtn.textContent).toMatch(/Portrait/i);
    });

    // Settings menu also exposes Landscape / Portrait option
    const settingsBtn = screen.getByRole("button", { name: "Settings" });
    fireEvent.click(settingsBtn);
    expect(screen.getByText(/Portrait mode/i)).toBeTruthy();

    // Clicking Portrait again exits CSS landscape and pseudoFullscreen cleanly
    fireEvent.click(rotateBtn);
    await waitFor(() => {
      expect(stage).toHaveAttribute("data-landscape", "false");
      expect(stage.className).not.toContain("rotate-90");
      expect(stage.className).not.toContain("fixed inset-0");
    });
  });

  it("supports Landscape mode on desktop wide screens, R shortcut, pinned right controls, hideTopBar reveal, and TrailerFrame", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const origW = window.innerWidth;
    const origH = window.innerHeight;
    const origOrient = window.screen.orientation;

    try {
      // Desktop wide viewport
      Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 720, configurable: true });
      Object.defineProperty(window.screen, "orientation", {
        value: {
          type: "landscape-primary",
          lock: vi.fn().mockRejectedValue(new Error("Desktop")),
          unlock: vi.fn(),
        },
        configurable: true,
      });

      const { container, unmount } = render(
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
          hideTopBar
          onBack={() => {}}
        />,
      );

      const stage = container.firstElementChild as HTMLDivElement;
      const rotateBtn = screen.getByTestId("player-rotate-toggle");
      // On desktop inline, button clearly starts as "Landscape" (not "Portrait")
      expect(rotateBtn.textContent).toMatch(/Landscape/i);
      expect(stage).toHaveAttribute("data-landscape", "false");

      // Landscape & Fullscreen sit in a shrink-0 pinned container so they never scroll off-screen
      expect(rotateBtn.parentElement?.className).toContain("shrink-0");
      // Back button is hidden while inline with hideTopBar
      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

      // Press R or click Landscape -> enters fullscreen landscape and reveals Back/title top bar
      fireEvent.keyDown(window, { key: "r" });
      await waitFor(() => {
        expect(stage).toHaveAttribute("data-landscape", "true");
        expect(rotateBtn.textContent).toMatch(/Portrait/i);
        expect(stage.className).toContain("fixed inset-0");
        expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
      });

      // Clicking Portrait exits fullscreen landscape cleanly
      fireEvent.click(rotateBtn);
      await waitFor(() => {
        expect(stage).toHaveAttribute("data-landscape", "false");
        expect(stage.className).not.toContain("fixed inset-0");
      });
      unmount();

      // TrailerFrame also supports Landscape mode on portrait mobile
      Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
      Object.defineProperty(window.screen, "orientation", {
        value: {
          type: "portrait-primary",
          lock: vi.fn().mockRejectedValue(new Error("iOS")),
          unlock: vi.fn(),
        },
        configurable: true,
      });

      const { TrailerFrame } = await import("@/components/player/TrailerFrame");
      render(
        <TrailerFrame youtubeId="abc123" title="Dandadan Trailer" registerStop={() => () => {}} />,
      );
      const trailerContainer = screen.getByTestId("trailer-player-container");
      const trailerLandscapeBtn = screen.getByTestId("trailer-landscape-toggle");
      expect(trailerLandscapeBtn.textContent).toMatch(/Landscape/i);

      fireEvent.click(trailerLandscapeBtn);
      await waitFor(() => {
        expect(trailerContainer).toHaveAttribute("data-landscape", "true");
        expect(trailerContainer.className).toContain("rotate-90");
        expect(trailerLandscapeBtn.textContent).toMatch(/Portrait/i);
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origH, configurable: true });
      Object.defineProperty(window.screen, "orientation", {
        value: origOrient,
        configurable: true,
      });
    }
  });
});
