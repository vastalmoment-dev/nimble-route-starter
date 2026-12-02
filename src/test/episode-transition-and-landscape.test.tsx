import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaybackProvider } from "@/components/player/PlaybackContext";
import VideoPlayer from "@/components/player/VideoPlayer";
import { siteLanguage } from "@/lib/i18n/language";
import { clearPersistedLandscape } from "@/lib/player/fullscreen";
import { playbackProgress } from "@/lib/player/progress";

const { mockGetAniLastAnimeStream, mockGetMediaStream } = vi.hoisted(() => ({
  mockGetAniLastAnimeStream: vi.fn(),
  mockGetMediaStream: vi.fn(),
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

vi.mock("@/lib/stream/media.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/media.functions")>();
  return {
    ...actual,
    getMediaStream: vi.fn(
      (opts: {
        data: Parameters<typeof import("@/lib/stream/media.functions").resolveMediaStream>[0];
      }) => mockGetMediaStream(opts),
    ),
  };
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Next episode 0:00 start, compact Auto Next button, persistent Landscape, and WatchPage resume/FR consistency", () => {
  const origInnerWidth = window.innerWidth;
  const origInnerHeight = window.innerHeight;
  const origOrientation = window.screen.orientation;

  beforeEach(() => {
    window.localStorage.clear();
    clearPersistedLandscape("watch");
    siteLanguage.set("en");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    clearPersistedLandscape("watch");
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", { value: origInnerWidth, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: origInnerHeight, configurable: true });
    Object.defineProperty(window.screen, "orientation", {
      value: origOrientation,
      configurable: true,
    });
  });

  it("renders a compact single-line Auto Next button and compact Up Next card without inflating control bar height", async () => {
    const onNext = vi.fn();
    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
          subtitles: [],
        }}
        title="Frieren"
        subtitle="Episode 1"
        nextLabel="Episode 2"
        onNext={onNext}
        onBack={() => {}}
      />,
    );

    const autoNextBtn = screen.getByRole("button", { name: /Auto Next:/i });
    expect(autoNextBtn.textContent).toMatch(/Auto Next: On/i);
    expect(autoNextBtn).toHaveAttribute("aria-pressed", "true");
    expect(autoNextBtn.className).toContain("h-7");
    expect(autoNextBtn.className).toContain("whitespace-nowrap");
    expect(autoNextBtn.className).toContain("text-[11px]");

    fireEvent.click(autoNextBtn);
    expect(autoNextBtn.textContent).toMatch(/Auto Next: Off/i);
    expect(autoNextBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(autoNextBtn);
    expect(autoNextBtn.textContent).toMatch(/Auto Next: On/i);
    expect(autoNextBtn).toHaveAttribute("aria-pressed", "true");

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1400 });
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      writable: true,
      value: 1400,
    });
    fireEvent(video, new Event("durationchange"));
    fireEvent(video, new Event("ended"));

    const playNextBtn = await screen.findByRole("button", { name: /Play Next/i });
    expect(playNextBtn.className).toContain("min-h-[36px]");
    const upNextCard = playNextBtn.closest("div.rounded-xl");
    expect(upNextCard?.className).toContain("w-56");
  });

  it("resets VideoPlayer playback to 0:00 when episode identity changes or initialTime resets to 0", async () => {
    const { container, rerender } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
          subtitles: [],
        }}
        title="Solo Leveling"
        subtitle="Episode 1"
        initialTime={1200}
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1400 });
    let cur = 1245;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => cur,
      set: (v: number) => {
        cur = v;
      },
    });
    fireEvent(video, new Event("durationchange"));
    fireEvent(video, new Event("timeupdate"));

    rerender(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/ep2.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
          subtitles: [],
        }}
        title="Solo Leveling"
        subtitle="Episode 2"
        initialTime={0}
        onBack={() => {}}
      />,
    );

    await waitFor(() => {
      expect(video.currentTime).toBe(0);
    });
  });

  it("starts Episode 2 at 0:00 and preserves Landscape mode when advancing to Next Episode on WatchPage", async () => {
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    const lockMock = vi
      .fn()
      .mockRejectedValue(new DOMException("Unsupported", "NotSupportedError"));
    const unlockMock = vi.fn();

    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    Object.defineProperty(window.screen, "orientation", {
      value: { type: "portrait-primary", lock: lockMock, unlock: unlockMock },
      configurable: true,
    });

    const animeItem = {
      key: "anilist:171018",
      id: "171018",
      source: "anilist" as const,
      section: "anime" as const,
      title: "Dandadan",
      poster: null,
      backdrop: null,
      year: 2024,
      rating: 8.5,
      genres: ["Action", "Animation"],
      description: "",
      language: "ja",
      mediaType: "tv" as const,
    };

    // Pre-seed Episode 1 near the end, AND seed stale end-of-episode progress on Episode 2
    // to verify advancing via Next Episode always forces Episode 2 back to 0:00.
    playbackProgress.save({
      source: "anilist",
      id: "171018",
      season: 1,
      episode: 1,
      currentTime: 1320,
      duration: 1400,
      audio: "sub",
      item: animeItem,
    });
    playbackProgress.save({
      source: "anilist",
      id: "171018",
      season: 1,
      episode: 2,
      currentTime: 1380,
      duration: 1400,
      audio: "sub",
      item: animeItem,
    });
    // Ensure lastWatched points to Ep 1 before starting
    playbackProgress.save({
      source: "anilist",
      id: "171018",
      season: 1,
      episode: 1,
      currentTime: 1320,
      duration: 1400,
      audio: "sub",
      item: animeItem,
    });

    let resolveEp2Stream!: (val: unknown) => void;
    mockGetAniLastAnimeStream.mockImplementation(async (opts?: { data?: { episode?: number } }) => {
      const epNum = opts?.data?.episode ?? 1;
      if (epNum === 2) {
        return new Promise((resolve) => {
          resolveEp2Stream = resolve;
        });
      }
      return {
        ok: true,
        streamUrl: `https://cdn.example.net/dandadan-ep${epNum}.mp4`,
        type: "mp4",
        provider: "SHADOW",
        quality: "1080p",
        subtitles: [],
        servers: [
          {
            id: "server-1",
            label: "Server 1",
            provider: "SHADOW",
            kind: "stream",
            streamUrl: `https://cdn.example.net/dandadan-ep${epNum}.mp4`,
            streamType: "mp4",
            available: true,
          },
        ],
      };
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 171018,
                idMal: 57334,
                format: "TV",
                episodes: 12,
                title: { english: "Dandadan", romaji: "Dandadan", native: "ダンダダン" },
                synonyms: [],
                genres: ["Action", "Animation"],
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
        return new Response(JSON.stringify({ ok: true, count: 1 }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: ["/watch/anilist/171018?ep=1&audio=sub"] }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <PlaybackProvider>
          <RouterProvider router={router} />
        </PlaybackProvider>
      </QueryClientProvider>,
    );

    const videoEp1 = await waitFor(
      () => {
        const el = document.querySelector("video") as HTMLVideoElement | null;
        if (!el) throw new Error("Ep 1 video not mounted");
        return el;
      },
      { timeout: 4000 },
    );
    expect(videoEp1.src).toContain("dandadan-ep1.mp4");

    // Toggle Landscape mode on Episode 1
    const rotateBtn = screen.getByTestId("player-rotate-toggle");
    fireEvent.click(rotateBtn);
    await waitFor(() => {
      const stage = rotateBtn.closest("[data-landscape]");
      expect(stage).toHaveAttribute("data-landscape", "true");
    });

    const unlockCallsBeforeNext = unlockMock.mock.calls.length;

    // Advance to Episode 2 via player Next Episode button
    const ep1Stage = screen.getByTestId("player-rotate-toggle").closest("[data-landscape]")!;
    const nextBtn = Array.from(ep1Stage.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label")?.toLowerCase() === "next episode",
    );
    if (!nextBtn) throw new Error("Next episode button not found inside player stage");
    fireEvent.click(nextBtn);

    // While Episode 2 stream is still loading, landscape mode remains active without calling unlock()
    await waitFor(() => {
      expect(typeof resolveEp2Stream).toBe("function");
    });
    expect(unlockMock.mock.calls.length).toBe(unlockCallsBeforeNext);

    // Resolve Episode 2 stream
    await act(async () => {
      resolveEp2Stream({
        ok: true,
        streamUrl: "https://cdn.example.net/dandadan-ep2.mp4",
        type: "mp4",
        provider: "SHADOW",
        quality: "1080p",
        subtitles: [],
        servers: [
          {
            id: "server-1",
            label: "Server 1",
            provider: "SHADOW",
            kind: "stream",
            streamUrl: "https://cdn.example.net/dandadan-ep2.mp4",
            streamType: "mp4",
            available: true,
          },
        ],
      });
    });

    const videoEp2 = await waitFor(() => {
      const el = document.querySelector("video") as HTMLVideoElement | null;
      if (!el || !el.src.includes("dandadan-ep2.mp4")) {
        throw new Error("Ep 2 video not mounted yet");
      }
      return el;
    });

    // Episode 2 must start at 0:00, not 1320s or stale 1380s
    expect(videoEp2.currentTime).toBe(0);
    expect(playbackProgress.get("anilist", "171018", 1, 2)?.currentTime ?? 0).toBe(0);
    expect(playbackProgress.getLastWatched("anilist", "171018")?.episode).toBe(2);

    // Landscape mode MUST still be preserved automatically on Episode 2
    const ep2Stage = screen.getByTestId("player-rotate-toggle").closest("[data-landscape]");
    expect(ep2Stage).toHaveAttribute("data-landscape", "true");
    expect(screen.getByTestId("player-rotate-toggle").textContent).toMatch(/Portrait/i);

    // Only when the user explicitly toggles Portrait should landscape exit
    fireEvent.click(screen.getByTestId("player-rotate-toggle"));
    await waitFor(() => {
      expect(ep2Stage).toHaveAttribute("data-landscape", "false");
    });
  });

  it("keeps 'Noble Reincarnation' in anime pipeline (never resolving a Hollywood movie) when resumed and switched to French", async () => {
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    const animeTmdbItem = {
      key: "tmdb:tv-257111",
      id: "tv-257111",
      source: "tmdb" as const,
      section: "cartoons" as const,
      title: "Noble Reincarnation",
      englishTitle: "Noble Reincarnation",
      romajiTitle: "Kizoku Tensei",
      poster: null,
      backdrop: null,
      year: 2026,
      rating: 7.9,
      genres: ["Animation", "Action & Adventure", "Sci-Fi & Fantasy"],
      description: "",
      language: "ja",
      mediaType: "tv" as const,
      tmdbId: "257111",
    };

    // Simulate user starting Episode 1 yesterday and returning today via Continue Watching
    playbackProgress.save({
      source: "tmdb",
      id: "tv-257111",
      season: 1,
      episode: 1,
      currentTime: 420,
      duration: 1420,
      audio: "sub",
      item: animeTmdbItem,
    });

    mockGetAniLastAnimeStream.mockImplementation(async (opts?: { data?: { lang?: string } }) => ({
      ok: true,
      streamUrl: `https://cdn.example.net/noble-${opts?.data?.lang ?? "en"}.mp4`,
      type: "mp4",
      provider: "SHADOW",
      quality: "1080p",
      subtitles:
        opts?.data?.lang === "fr"
          ? [{ url: "https://cdn.example.net/noble-fr.vtt", lang: "fr", label: "Français" }]
          : [],
      hasFrenchSubtitles: opts?.data?.lang === "fr",
      servers: [
        {
          id: "server-1",
          label: opts?.data?.lang === "fr" ? "Serveur 1" : "Server 1",
          provider: "SHADOW",
          kind: "stream",
          streamUrl: `https://cdn.example.net/noble-${opts?.data?.lang ?? "en"}.mp4`,
          streamType: "mp4",
          available: true,
        },
      ],
    }));

    mockGetMediaStream.mockResolvedValue({
      ok: true,
      url: "https://cdn.example.net/wrong-hollywood-movie.mp4",
      type: "mp4",
      provider: "Hollywood Movie",
      isDemo: false,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/api/presence")) {
        return new Response(JSON.stringify({ ok: true, count: 1 }), { status: 200 });
      }
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Page: {
                media: [
                  {
                    id: 180001,
                    idMal: 59001,
                    format: "TV",
                    seasonYear: 2026,
                    title: {
                      english: "Noble Reincarnation",
                      romaji: "Kizoku Tensei",
                      native: "貴族転生",
                    },
                    synonyms: [],
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({
        initialEntries: ["/watch/tmdb/tv-257111?season=1&ep=1&audio=sub"],
      }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <PlaybackProvider>
          <RouterProvider router={router} />
        </PlaybackProvider>
      </QueryClientProvider>,
    );

    // Wait for English stream to resolve via anime pipeline (never non-anime movie resolver)
    await waitFor(() => {
      expect(mockGetAniLastAnimeStream).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lang: "en",
            isMovie: false,
            title: expect.stringMatching(/Noble Reincarnation/i),
          }),
        }),
      );
    });
    expect(mockGetMediaStream).not.toHaveBeenCalled();

    // Switch site language to French before/while watching -> must stay in anime pipeline with isMovie: false
    act(() => {
      siteLanguage.set("fr");
    });

    await waitFor(() => {
      expect(mockGetAniLastAnimeStream).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lang: "fr",
            isMovie: false,
            title: expect.stringMatching(/Noble Reincarnation/i),
          }),
        }),
      );
    });
    expect(mockGetMediaStream).not.toHaveBeenCalled();
  });
});
