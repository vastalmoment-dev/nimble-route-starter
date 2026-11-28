import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoPlayer, {
  PRIMARY_SERVER_TIMEOUT_MS,
  pickPreferredAudioTrack,
} from "@/components/player/VideoPlayer";
import { activeCueText, parseVtt } from "@/lib/player/subtitles";
import { handleAniLastProxyRequest } from "@/lib/stream/anilast-proxy";
import {
  buildMediaEmbedFallbacks,
  detectExplicitServerLanguage,
  extractDirectMediaFromEmbeds,
  extractHlsAudioLanguages,
  filterServersByLanguage,
  prioritizeEmbedsForLanguage,
} from "@/lib/stream/media.functions";
import { convertSubtitleToVtt } from "@/lib/stream/media-proxy";

describe("Anime player premature server cycling prevention", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does NOT switch servers after 16s when browser autoplay is blocked (play() rejects)", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() =>
      Promise.reject(new DOMException("NotAllowedError", "NotAllowedError")),
    );

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://primary.example.com/ep1.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
          sources: [
            { url: "https://primary.example.com/ep1.mp4", type: "mp4", label: "Server 1" },
            { url: "https://backup.example.com/ep1.mp4", type: "mp4", label: "Server 2" },
          ],
        }}
        title="Solo Leveling"
        onBack={() => {}}
      />,
    );

    // Flush play() rejection microtask
    await act(async () => {
      await Promise.resolve();
    });

    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video.src).toContain("primary.example.com");

    act(() => {
      vi.advanceTimersByTime(PRIMARY_SERVER_TIMEOUT_MS + 5_000);
    });

    // Must remain on primary server instead of prematurely cycling while awaiting user play click
    expect(video.src).toContain("primary.example.com");
  });

  it("does NOT reload or reset subtitle track/offset when parent re-renders identical stream props", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const vttBody = ["WEBVTT", "", "00:00:08.000 --> 00:00:12.000", "Target shifted cue", ""].join(
      "\n",
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(vttBody, { status: 200 }));

    const makeStream = () => ({
      url: "https://primary.example.com/ep1.mp4",
      type: "mp4" as const,
      provider: "SHADOW Stream",
      isDemo: false,
      sources: [
        {
          url: "https://primary.example.com/ep1.mp4",
          type: "mp4" as const,
          label: "Server 1",
          subtitles: [{ url: "https://subs.example.com/ep1-en.vtt", lang: "en", label: "English" }],
        },
        {
          url: "https://backup.example.com/ep1.mp4",
          type: "mp4" as const,
          label: "Server 2",
        },
      ],
    });

    const { rerender } = render(
      <VideoPlayer stream={makeStream()} title="Frieren" onBack={() => {}} />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Open Settings and shift subtitle sync by -0.25s
    fireEvent.click(screen.getByRole("button", { name: /settings/i }));
    fireEvent.click(screen.getByRole("button", { name: "-0.25s" }));
    expect(screen.getAllByRole("button", { name: "-0.25s" })).toHaveLength(2);

    const callsBefore = fetchSpy.mock.calls.length;
    rerender(<VideoPlayer stream={makeStream()} title="Frieren" onBack={() => {}} />);

    await act(async () => {
      await Promise.resolve();
    });

    // Subtitle fetch must not re-run and -0.25s offset must still be active (shown in settings)
    expect(fetchSpy.mock.calls.length).toBe(callsBefore);
    expect(screen.getAllByRole("button", { name: "-0.25s" })).toHaveLength(2);
  });
});

describe("Subtitle parsing, proxy ASS/SRT conversion, and seek synchronization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses cues right after WEBVTT, avoids boundary overlap, and sorts/dedups ASS conversion", async () => {
    const cues = parseVtt(
      "WEBVTT\n00:00:01.000 --> 00:00:02.000\nFirst\n\n00:00:02.000 --> 00:00:04.000\nSecond\n",
    );
    expect(cues).toHaveLength(2);
    expect(activeCueText(cues, 1.5)).toBe("First");
    // Half-open [start, end) prevents both cues from flashing simultaneously at boundary 2.0
    expect(activeCueText(cues, 2.0)).toBe("Second");

    const assRaw = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:05.00,0:00:08.00,Default,,0,0,0,,Second cue",
      "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8}First cue",
      "Dialogue: 1,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8}First cue",
    ].join("\n");
    const vtt = convertSubtitleToVtt(assRaw);
    expect(vtt.indexOf("First cue")).toBeLessThan(vtt.indexOf("Second cue"));
    expect(vtt.match(/First cue/g)).toHaveLength(1);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(assRaw, { status: 200 }));
    const res = await handleAniLastProxyRequest(
      new Request(
        "http://localhost:3000/api/anilast/subtitle?url=https%3A%2F%2Fcdn.example.com%2Fep1.ass",
      ),
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toContain("text/vtt");
    const served = await res?.text();
    expect(served).toMatch(/^WEBVTT\n\n/);
    expect(served).toContain("00:00:01.000 --> 00:00:03.000\nFirst cue");
  });

  it("synchronizes subtitle display immediately when seeking while paused and clears stale cues on server switch", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const sub1 = [
      "WEBVTT",
      "",
      "00:00:01.000 --> 00:00:04.000",
      "Opening line",
      "",
      "00:01:00.000 --> 00:01:05.000",
      "Climax line",
      "",
    ].join("\n");
    const sub2 = ["WEBVTT", "", "00:00:01.000 --> 00:00:04.000", "Backup server line", ""].join(
      "\n",
    );

    let resolveSub2!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("srv1-en.vtt")) {
        return Promise.resolve(new Response(sub1, { status: 200 }));
      }
      if (url.includes("srv2-en.vtt")) {
        return new Promise<Response>((resolve) => {
          resolveSub2 = resolve;
        });
      }
      return Promise.resolve(new Response("", { status: 404 }));
    });

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://srv1.example.com/ep1.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
          sources: [
            {
              url: "https://srv1.example.com/ep1.mp4",
              type: "mp4",
              label: "Server 1",
              subtitles: [
                { url: "https://subs.example.com/srv1-en.vtt", lang: "en", label: "English" },
              ],
            },
            {
              url: "https://srv2.example.com/ep1.mp4",
              type: "mp4",
              label: "Server 2",
              subtitles: [
                { url: "https://subs.example.com/srv2-en.vtt", lang: "en", label: "English" },
              ],
            },
          ],
        }}
        title="Jujutsu Kaisen"
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 300 });
    fireEvent(video, new Event("durationchange"));
    fireEvent(video, new Event("canplay"));

    // Scrub slider while paused to 62s -> subtitle must update immediately to Climax line
    const slider = screen.getByRole("slider", { name: /seek/i });
    fireEvent.change(slider, { target: { value: "62" } });

    await waitFor(() => {
      expect(screen.getByTestId("video-subtitles").textContent).toBe("Climax line");
    });

    // Switch to Server 2 -> stale cue from Server 1 must clear immediately before Server 2 VTT arrives
    fireEvent.click(screen.getByRole("button", { name: /switch server/i }));
    fireEvent.click(screen.getByRole("button", { name: "Server 2" }));
    expect(screen.queryByTestId("video-subtitles")).toBeNull();

    // Once Server 2 subtitle arrives and time is 2s, Server 2 cue displays
    fireEvent.change(slider, { target: { value: "2" } });
    await act(async () => {
      resolveSub2(new Response(sub2, { status: 200 }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId("video-subtitles").textContent).toBe("Backup server line");
    });
  });
});

describe("Movie sections EN vs FR language enforcement", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prioritizes lang field over server mirror name and extracts HLS #EXT-X-MEDIA audio languages", () => {
    expect(detectExplicitServerLanguage("US-Mirror-1", "Spanish")).toBe("es");
    expect(detectExplicitServerLanguage("VRS2", "Español (Latam)")).toBe("es");
    expect(detectExplicitServerLanguage("VRH1", "Multi-Subs")).toBeNull();
    expect(
      pickPreferredAudioTrack(
        [
          { id: 0, name: "Track 1", lang: "fr_FR" },
          { id: 1, name: "Track 2", lang: "en_US" },
        ],
        "en",
      ),
    ).toBe(1);
    expect(
      pickPreferredAudioTrack(
        [
          { id: 0, name: "Track 1", lang: "fr_FR" },
          { id: 1, name: "Track 2", lang: "en_US" },
        ],
        "fr",
      ),
    ).toBe(0);

    const hlsHindiOnly = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES',
      '#EXT-X-STREAM-INF:BANDWIDTH=1800000,AUDIO="aud"',
      "1080p.m3u8",
    ].join("\n");
    expect(extractHlsAudioLanguages(hlsHindiOnly)).toEqual(["hi"]);

    const servers = [
      { ref: "1", name: "US-1", lang: "Español" },
      { ref: "2", name: "VRS1", lang: "French" },
      { ref: "3", name: "VRS2", lang: "English" },
    ];
    expect(filterServersByLanguage(servers, "en", "hollywood").map((s) => s.ref)).toEqual(["3"]);
    expect(filterServersByLanguage(servers, "fr", "hollywood").map((s) => s.ref)).toEqual([
      "2",
      "3",
    ]);
  });

  it("puts ALL French VF hosts ahead of English embeds in FR mode and rejects foreign-only HLS in EN mode", async () => {
    const rawFr = buildMediaEmbedFallbacks({
      mediaType: "movie",
      imdbId: "tt15239678",
      tmdbId: "693134",
      season: 1,
      episode: 1,
      lang: "fr",
    });
    const prioritizedFr = prioritizeEmbedsForLanguage(rawFr, "fr");
    const firstNonFrIdx = prioritizedFr.findIndex((e) => e.label === "bingeapi.st");
    const vfIndices = prioritizedFr
      .map((e, i) => (e.label.includes("VF") ? i : -1))
      .filter((i) => i >= 0);
    expect(vfIndices.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...vfIndices)).toBeLessThan(firstNonFrIdx);

    // Mock embed extraction where foreign-only HLS exists on host 1 in EN mode, and FR VF + EN embeds exist in FR mode
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://bingeapi.st/embed/movie/693134") {
        return new Response('<script>var file="https://cdn.example.com/es-stream.m3u8";</script>', {
          status: 200,
        });
      }
      if (url === "https://cdn.example.com/es-stream.m3u8") {
        return new Response(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Latino",LANGUAGE="es"\n720.m3u8\n',
          { status: 200 },
        );
      }
      if (url === "https://vidcore.io/embed/movie/693134") {
        return new Response('<script>var file="https://cdn.example.com/en-stream.m3u8";</script>', {
          status: 200,
        });
      }
      if (url === "https://cdn.example.com/en-stream.m3u8") {
        return new Response(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en"\n1080.m3u8\n',
          { status: 200 },
        );
      }
      if (url === "https://frembed.one/api/film.php?id=693134") {
        return new Response('<script>var file="https://cdn.example.com/fr-stream.m3u8";</script>', {
          status: 200,
        });
      }
      if (url === "https://cdn.example.com/fr-stream.m3u8") {
        return new Response(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="TrueFrench",LANGUAGE="fr"\n1080.m3u8\n',
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const enSources = await extractDirectMediaFromEmbeds(
      prioritizeEmbedsForLanguage(rawFr, "en"),
      "en",
      "hollywood",
    );
    expect(enSources).toHaveLength(1);
    expect(enSources[0]?.label).toContain("vidcore.io");
    expect(enSources[0]?.lang).toBe("en");

    const frSources = await extractDirectMediaFromEmbeds(prioritizedFr, "fr", "hollywood");
    expect(frSources[0]?.label).toContain("frembed.one");
    expect(frSources[0]?.lang).toBe("fr");
  });
});

describe("Mobile-friendly embed players and mobile settings drawer", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("places Expand landscape outside the iframe so bottom-right embed settings stay uncovered and supports CSS fallback fullscreen on mobile", async () => {
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("cinemeta")) {
        return new Response(
          JSON.stringify({
            meta: {
              id: "tt15239678",
              type: "movie",
              name: "Dune: Part Two",
              genres: ["Sci-Fi"],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/presence")) {
        return new Response(JSON.stringify({ ok: true, count: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false, streamUrl: null }), { status: 200 });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({
        initialEntries: ["/watch/cinemeta/movie-tt15239678"],
      }),
    });

    await router.load();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const embedContainer = await screen.findByTestId("embed-player-container");
    const iframe = embedContainer.querySelector("iframe")!;
    const expandBtn = screen.getByRole("button", { name: /Expand landscape/i });

    // Button lives in a dedicated toolbar outside the iframe's wrapper so iframe bottom-right settings are never covered
    expect(iframe.parentElement).not.toBe(embedContainer);
    expect(iframe.parentElement?.contains(expandBtn)).toBe(false);

    // Outer WatchPage supports scrolling on short/landscape mobile screens without crushing the iframe
    const pageShell = container.firstElementChild as HTMLElement;
    expect(pageShell.className).toContain("overflow-y-auto");

    // Simulate iOS Safari where container.requestFullscreen is undefined -> CSS pseudo-fullscreen activates cleanly
    (embedContainer as { requestFullscreen?: unknown }).requestFullscreen = undefined;
    await act(async () => {
      fireEvent.click(expandBtn);
    });
    expect(embedContainer.className).toContain("fixed");
    expect(embedContainer.className).toContain("h-[100dvh]");
    const exitBtn = screen.getByRole("button", { name: /Exit full screen/i });
    expect(exitBtn).toBeTruthy();

    await act(async () => {
      fireEvent.click(exitBtn);
    });
    expect(screen.getByRole("button", { name: /Expand landscape/i })).toBeTruthy();
  });

  it("keeps VideoPlayer Settings mobile-clamped and does not auto-close Settings while video is playing", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://primary.example.com/show.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title="Breaking Bad"
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent(video, new Event("play"));
    fireEvent(video, new Event("playing"));

    fireEvent.click(screen.getByRole("button", { name: /settings/i }));
    const speedHeading = screen.getByText(/speed/i);
    const settingsSheet = speedHeading.closest("div[class*='inset-x-3']") as HTMLElement | null;
    expect(settingsSheet).toBeTruthy();
    expect(settingsSheet?.className).toContain("inset-x-3");
    expect(settingsSheet?.className).toContain("max-h-[min(65dvh,22rem)]");

    // Advance past 3s auto-hide timer while playing: Settings must stay open on mobile!
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(screen.getByText(/speed/i)).toBeTruthy();

    // Mobile close button closes the Settings sheet cleanly
    fireEvent.click(screen.getByRole("button", { name: /^Close$/i }));
    expect(screen.queryByText(/speed/i)).toBeNull();
  });
});
