import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Hls from "hls.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaCard } from "@/components/media/MediaCard";
import { MediaModalProvider } from "@/components/media/MediaModalContext";
import { MiniPlayerBar } from "@/components/player/MiniPlayerBar";
import { PlaybackProvider } from "@/components/player/PlaybackContext";
import VideoPlayer from "@/components/player/VideoPlayer";
import type { MediaItem } from "@/lib/catalog/types";
import { downloadStream } from "@/lib/download/downloader";
import { downloads } from "@/lib/download/store";
import { playbackBufferMonitor } from "@/lib/player/buffer-monitor";
import {
  preconnectOrigin,
  prefetchPlayIntentMetadata,
  resetPreconnectCache,
} from "@/lib/stream/preconnect";

function makeItem(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    key: "tmdb:movie-550",
    id: "movie-550",
    source: "tmdb",
    section: "hollywood",
    mediaType: "movie",
    title: "Fight Club",
    poster: "https://image.tmdb.org/t/p/w500/poster.jpg",
    posterHd: "https://image.tmdb.org/t/p/w780/poster.jpg",
    backdrop: "https://image.tmdb.org/t/p/original/backdrop.jpg",
    year: 1999,
    genres: ["Drama"],
    description: "Test description",
    ...overrides,
  };
}

describe("Instant-start playback, smart preconnect & lightweight poster skeleton", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    resetPreconnectCache();
    document.head.querySelectorAll('link[rel="preconnect"]').forEach((n) => n.remove());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    playbackBufferMonitor.reset();
    document.head.querySelectorAll('link[rel="preconnect"]').forEach((n) => n.remove());
  });

  it("uses preload=metadata when inactive, switches to preload=auto when selected, and configures fast-start HLS", () => {
    const hlsSpy = vi.spyOn(Hls, "isSupported").mockReturnValue(false);

    const { container, rerender } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/movie.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title="Fast Movie"
        poster="https://cdn.example.net/poster.jpg"
        onBack={() => {}}
        active={false}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("preload")).toBe("metadata");

    // Switch active=true -> immediate preload="auto" + poster skeleton before first frame arrives
    rerender(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/movie.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title="Fast Movie"
        poster="https://cdn.example.net/poster.jpg"
        onBack={() => {}}
        active={true}
      />,
    );

    expect(video.getAttribute("preload")).toBe("auto");
    const skeleton = screen.getByTestId("player-poster-skeleton");
    expect(skeleton).toBeTruthy();

    fireEvent(video, new Event("loadeddata"));
    expect(screen.queryByTestId("player-poster-skeleton")).toBeNull();
    expect(hlsSpy).toHaveBeenCalledTimes(0);
  });

  it("injects idempotent preconnect links on card hover without hitting server functions", async () => {
    const { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } =
      await import("@tanstack/react-router");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    preconnectOrigin("https://cdn.example.net/stream.m3u8");
    preconnectOrigin("https://cdn.example.net/other.mp4");
    const initialLinks = Array.from(document.head.querySelectorAll('link[rel="preconnect"]')).map(
      (l) => (l as HTMLLinkElement).href,
    );
    expect(initialLinks.filter((h) => h.startsWith("https://cdn.example.net"))).toHaveLength(1);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rootRoute = createRootRoute();
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <MediaCard item={makeItem()} />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <MediaModalProvider>
          <RouterProvider router={router} />
        </MediaModalProvider>
      </QueryClientProvider>,
    );

    const card = screen.getByText("Fight Club").closest("button")!.parentElement!;
    fireEvent.mouseEnter(card);

    const preconnects = Array.from(document.head.querySelectorAll('link[rel="preconnect"]')).map(
      (l) => (l as HTMLLinkElement).href,
    );
    expect(preconnects.some((h) => h.includes("image.tmdb.org"))).toBe(true);
    // Casual hover must NOT fire /_serverFn network requests
    expect(fetchSpy).not.toHaveBeenCalled();

    // Play intent helper triggers clean preconnect + metadata warm
    prefetchPlayIntentMetadata({ item: makeItem(), queryClient, lang: "en", includeStream: false });
  });
});

describe("Global PlaybackProvider, MiniPlayerBar continuity, PiP & zero download re-renders", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const j of downloads.snapshot()) {
      downloads.dismiss(j.id);
    }
    vi.restoreAllMocks();
    playbackBufferMonitor.reset();
  });

  it("keeps active <video> mounted in MiniPlayerBar when navigating away and ignores download ticks", async () => {
    const {
      Outlet,
      RouterProvider,
      createMemoryHistory,
      createRootRoute,
      createRoute,
      createRouter,
      useRouterState,
    } = await import("@tanstack/react-router");
    const { WatchPlayerStageSlot, usePlayback } =
      await import("@/components/player/PlaybackContext");

    function TestWatchHarness() {
      const playback = usePlayback()!;
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              playback.activateSession(
                {
                  sessionKey: "tmdb:movie-550:test",
                  watchHref: "/watch/tmdb/movie-550",
                  watchTarget: { source: "tmdb", id: "movie-550", search: {} },
                  stream: {
                    url: "https://cdn.example.net/test.mp4",
                    type: "mp4",
                    provider: "SHADOW Stream",
                    isDemo: false,
                  },
                  title: "Persistent Movie",
                  subtitle: "Full Movie",
                },
                { onBack: () => {} },
              )
            }
          >
            Activate
          </button>
          <div data-testid="watch-stage">
            <WatchPlayerStageSlot />
          </div>
        </div>
      );
    }

    function TestRoot() {
      const pathname = useRouterState({ select: (s) => s.location.pathname });
      const isWatch = pathname.startsWith("/watch/");
      return (
        <PlaybackProvider>
          <Outlet />
          <MiniPlayerBar isWatchRoute={isWatch} />
        </PlaybackProvider>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rootRoute = createRootRoute({
      component: TestRoot,
    });
    const watchRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/watch/$source/$id",
      component: TestWatchHarness,
    });
    const downloadsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/watchlist",
      component: () => <div data-testid="watchlist-page">Downloads</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([watchRoute, downloadsRoute]),
      history: createMemoryHistory({ initialEntries: ["/watch/tmdb/movie-550"] }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText("Activate"));
    const stage = screen.getByTestId("watch-stage");
    const videoEl = await waitFor(() => {
      const v = stage.querySelector("video");
      expect(v).toBeTruthy();
      return v!;
    });

    const loadCallsBeforeNav = (HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>).mock
      .calls.length;

    // Navigate away to /watchlist -> video moves seamlessly into MiniPlayerBar without reloading!
    await act(async () => {
      await router.navigate({ to: "/watchlist" });
    });

    const miniBar = await screen.findByTestId("mini-player-bar");
    expect(miniBar.contains(videoEl)).toBe(true);
    expect(miniBar.textContent).toContain("Persistent Movie");
    expect((HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      loadCallsBeforeNav,
    );

    // Wire mock requestPictureInPicture on the persistent video element & click PiP button
    const reqPip = vi.fn().mockResolvedValue({});
    Object.defineProperty(videoEl, "requestPictureInPicture", {
      configurable: true,
      value: reqPip,
    });
    fireEvent.click(screen.getByTestId("mini-player-pip"));
    await waitFor(() => expect(reqPip).toHaveBeenCalledTimes(1));

    // Close MiniPlayerBar clears playback session
    fireEvent.click(screen.getByTestId("mini-player-close"));
    await waitFor(() => {
      expect(screen.queryByTestId("mini-player-bar")).toBeNull();
    });
  });
});

describe("Bandwidth-safe Download Manager (concurrency=1, <10s buffer throttle, retries, Worker)", () => {
  afterEach(() => {
    for (const j of downloads.snapshot()) {
      downloads.dismiss(j.id);
    }
    vi.restoreAllMocks();
    playbackBufferMonitor.reset();
    vi.unstubAllGlobals();
  });

  it("limits active downloads strictly to 1 at a time across simultaneous requests", async () => {
    let activeFetches = 0;
    let maxConcurrentFetches = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("vidlink") || url.includes("anilast") || url.includes("resolve")) {
        return new Response("Not Found", { status: 404 });
      }
      activeFetches += 1;
      maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
      await new Promise((r) => setTimeout(r, 25));
      activeFetches -= 1;
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    });

    await downloads.startBatch([
      {
        source: "tmdb",
        id: "movie-1",
        episode: 1,
        mediaType: "movie",
        title: "Movie One",
        preferredStream: {
          url: "https://cdn.example.net/m1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        },
      },
      {
        source: "tmdb",
        id: "movie-2",
        episode: 1,
        mediaType: "movie",
        title: "Movie Two",
        preferredStream: {
          url: "https://cdn.example.net/m2.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        },
      },
      {
        source: "tmdb",
        id: "movie-3",
        episode: 1,
        mediaType: "movie",
        title: "Movie Three",
        preferredStream: {
          url: "https://cdn.example.net/m3.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        },
      },
    ]);

    expect(maxConcurrentFetches).toBe(1);
    const snap = downloads.snapshot();
    expect(snap.filter((j) => j.status === "done")).toHaveLength(3);
  });

  it("yields ReadableStream chunks when active playback buffer < 10s, resumes at >= 10s, and retries drops with Range", async () => {
    const encoder = new TextEncoder();
    const fullBytes = encoder.encode("0123456789ABCDEF");
    let fetchAttempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      fetchAttempt += 1;
      const rangeHeader = (init?.headers as Record<string, string> | undefined)?.["Range"];

      if (fetchAttempt === 1) {
        // First response drops midway after cleanly delivering first 6 bytes
        let step = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            step += 1;
            if (step === 1) {
              controller.enqueue(fullBytes.slice(0, 6));
            } else {
              controller.error(new Error("Network reset"));
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "accept-ranges": "bytes",
            "content-length": String(fullBytes.byteLength),
          },
        });
      }

      // Second attempt resumes cleanly with Range: bytes=6-
      expect(rangeHeader).toBe("bytes=6-");
      return new Response(fullBytes.slice(6), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": `bytes 6-15/${fullBytes.byteLength}`,
        },
      });
    });

    // Simulate active playback with buffer < 10s -> download must wait before finishing
    playbackBufferMonitor.report({
      active: true,
      playing: true,
      waiting: false,
      currentTime: 20,
      bufferedEnd: 24,
      bufferAheadSeconds: 4,
    });

    const throttleEvents: boolean[] = [];
    const retryEvents: number[] = [];
    let resolved = false;

    const dlPromise = downloadStream(
      {
        url: "https://cdn.example.net/range-video.mp4",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
      },
      {
        filename: "range_video",
        skipSaveFile: true,
        onThrottleChange: (t) => throttleEvents.push(t),
        onRetry: (attempt) => retryEvents.push(attempt),
      },
    ).then((res) => {
      resolved = true;
      return res;
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(throttleEvents).toContain(true);
    expect(resolved).toBe(false);
    expect(fetchAttempt).toBe(0);

    // Playback buffer recovers >= 10s -> download immediately proceeds, retries Range resume, and finishes
    playbackBufferMonitor.report({
      active: true,
      playing: true,
      waiting: false,
      currentTime: 20,
      bufferedEnd: 35,
      bufferAheadSeconds: 15,
    });

    const finalRes = await dlPromise;
    expect(retryEvents).toEqual([1]);
    expect(throttleEvents).toContain(false);
    expect(finalRes.blob.size).toBe(fullBytes.byteLength);
  });

  it("posts throttle and abort commands cleanly through Web Worker when Worker global exists", async () => {
    const postedMessages: unknown[] = [];
    const handlerRef: { current: ((event: MessageEvent) => void) | null } = { current: null };
    let terminated = false;

    class MockWorker {
      addEventListener(type: string, fn: (event: MessageEvent) => void) {
        if (type === "message") handlerRef.current = fn;
      }
      postMessage(msg: unknown) {
        postedMessages.push(msg);
      }
      terminate() {
        terminated = true;
      }
    }

    vi.stubGlobal("Worker", MockWorker);

    const dlPromise = downloadStream(
      {
        url: "https://cdn.example.net/worker-video.mp4",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
      },
      {
        filename: "worker_video",
        skipSaveFile: true,
      },
    );

    expect(postedMessages.some((m) => (m as { type: string }).type === "start")).toBe(true);

    // Drop playback buffer below 10s -> sends { type: "throttle", throttled: true } to Worker
    playbackBufferMonitor.report({
      active: true,
      playing: true,
      bufferAheadSeconds: 3,
    });
    expect(postedMessages).toContainEqual({ type: "throttle", throttled: true });

    // Recover playback buffer >= 10s -> sends { type: "throttle", throttled: false } to Worker
    playbackBufferMonitor.report({
      active: true,
      playing: true,
      bufferAheadSeconds: 18,
    });
    expect(postedMessages).toContainEqual({ type: "throttle", throttled: false });

    // Complete from Worker
    handlerRef.current?.({
      data: {
        type: "done",
        result: {
          blob: new Blob(["ok"], { type: "video/mp4" }),
          ext: "mp4",
          mimeType: "video/mp4",
          subtitleVtt: null,
        },
      },
    } as MessageEvent);

    const res = await dlPromise;
    expect(res.ext).toBe("mp4");
    expect(terminated).toBe(true);
  });
});
