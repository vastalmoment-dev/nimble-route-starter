import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoPlayer from "@/components/player/VideoPlayer";
import {
  clearSkipTimesCacheForTests,
  fetchAniSkipSegments,
  mergeSkipSegments,
  parseAniSkipResponse,
} from "@/lib/stream/skip-times";

describe("AniSkip parser & skip segment normalization", () => {
  beforeEach(() => {
    clearSkipTimesCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts op and ed intervals while ignoring bogus early mixed-ed noise", () => {
    const parsed = parseAniSkipResponse({
      found: true,
      results: [
        {
          skipType: "op",
          interval: { startTime: 54.711, endTime: 145.111 },
          episodeLength: 1435.122,
        },
        {
          skipType: "ed",
          interval: { startTime: 1338.255, endTime: 1428.255 },
          episodeLength: 1435.028,
        },
        {
          skipType: "mixed-ed",
          interval: { startTime: 6.724, endTime: 96.724 },
          episodeLength: 1447,
        },
      ],
    });

    expect(parsed).toEqual({
      intro: { start: 54.71, end: 145.11 },
      outro: { start: 1338.26, end: 1428.26 },
    });
  });

  it("rejects early mixed-ed when no true ed exists", () => {
    const parsed = parseAniSkipResponse({
      found: true,
      results: [
        {
          skipType: "op",
          interval: { startTime: 2.65, endTime: 92.65 },
          episodeLength: 1446,
        },
        {
          skipType: "mixed-ed",
          interval: { startTime: 20.0, endTime: 110.0 },
          episodeLength: 1446,
        },
      ],
    });

    expect(parsed).toEqual({
      intro: { start: 2.65, end: 92.65 },
      outro: null,
    });
  });

  it("picks the AniSkip cut closest to targetDuration and merges extractor fallback", () => {
    const parsed = parseAniSkipResponse(
      {
        found: true,
        results: [
          {
            skipType: "op",
            interval: { startTime: 10, endTime: 100 },
            episodeLength: 1420,
          },
          {
            skipType: "op",
            interval: { startTime: 22, endTime: 112 },
            episodeLength: 1475,
          },
        ],
      },
      1474,
    );

    const merged = mergeSkipSegments(parsed, {
      intro: { start: 0, end: 85 },
      outro: { start: 1350, end: 1440 },
    });

    expect(merged).toEqual({
      intro: { start: 22, end: 112 },
      outro: { start: 1350, end: 1440 },
    });
  });

  it("caches AniSkip lookups per MAL ID, episode, and rounded duration", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        found: true,
        results: [
          {
            skipType: "op",
            interval: { startTime: 12, endTime: 102 },
            episodeLength: 1440,
          },
          {
            skipType: "ed",
            interval: { startTime: 1320, endTime: 1410 },
            episodeLength: 1440,
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = await fetchAniSkipSegments(57334, 1, 1440);
    const second = await fetchAniSkipSegments(57334, 1, 1442);

    expect(first).toEqual({
      intro: { start: 12, end: 102 },
      outro: { start: 1320, end: 1410 },
    });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("VideoPlayer Accurate Skip Intro & Skip Outro", () => {
  beforeEach(() => {
    clearSkipTimesCacheForTests();
    window.localStorage.clear();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows Skip Intro strictly inside [intro.start, intro.end), hides if watched past intro.end, and seeks to exact intro.end", () => {
    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://example.com/jujutsu-ep1.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
          skipSegments: {
            intro: { start: 55, end: 145 },
            outro: { start: 1330, end: 1420 },
          },
        }}
        title="Jujutsu Kaisen"
        subtitle="Episode 1 · SUB"
        onBack={() => {}}
        skipIntroSeconds={85}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1450 });
    fireEvent(video, new Event("canplay"));

    // During cold open (0..54s), Skip Intro must stay hidden
    video.currentTime = 20;
    fireEvent(video, new Event("timeupdate"));
    expect(screen.queryByTestId("skip-intro-button")).toBeNull();

    // Enter real intro window [55, 145)
    video.currentTime = 60;
    fireEvent(video, new Event("timeupdate"));
    const btn = screen.getByTestId("skip-intro-button");
    expect(btn).toBeTruthy();
    expect(btn.className).toContain("text-[11px]");

    // Watch straight past intro.end without clicking -> button disappears cleanly
    video.currentTime = 146;
    fireEvent(video, new Event("timeupdate"));
    expect(screen.queryByTestId("skip-intro-button")).toBeNull();

    // Seek back inside intro -> button appears again and clicking jumps to exact intro.end (145, NOT 80+85=165)
    video.currentTime = 80;
    fireEvent(video, new Event("seeked"));
    fireEvent(video, new Event("timeupdate"));
    fireEvent.click(screen.getByTestId("skip-intro-button"));
    expect(video.currentTime).toBe(145);
    expect(screen.queryByTestId("skip-intro-button")).toBeNull();
  });

  it("hides fallback Skip Intro once playback passes skipIntroSeconds instead of lingering to 240s", () => {
    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://example.com/no-markers.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title="Original Film"
        onBack={() => {}}
        skipIntroSeconds={85}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1400 });
    fireEvent(video, new Event("canplay"));

    video.currentTime = 95;
    fireEvent(video, new Event("timeupdate"));
    expect(screen.queryByTestId("skip-intro-button")).toBeNull();
  });

  it("shows Skip Outro strictly during [outro.start, outro.end) and skips to post-credits or advances to next episode", () => {
    const onNext = vi.fn();
    const { container, rerender } = render(
      <VideoPlayer
        stream={{
          url: "https://example.com/ep-with-preview.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
          skipSegments: {
            intro: { start: 0, end: 90 },
            outro: { start: 1320, end: 1410 },
          },
        }}
        title="Dandadan"
        subtitle="Episode 1 · SUB"
        onBack={() => {}}
        onNext={onNext}
        skipIntroSeconds={85}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1450 });
    fireEvent(video, new Event("canplay"));

    // Mid-episode: neither Skip Intro nor Skip Outro shows
    video.currentTime = 600;
    fireEvent(video, new Event("timeupdate"));
    expect(screen.queryByTestId("skip-intro-button")).toBeNull();
    expect(screen.queryByTestId("skip-outro-button")).toBeNull();

    // Inside outro with post-credits preview remaining (1320..1410 out of 1450): jumps to 1410
    video.currentTime = 1330;
    fireEvent(video, new Event("timeupdate"));
    fireEvent.click(screen.getByTestId("skip-outro-button"));
    expect(video.currentTime).toBe(1410);
    expect(onNext).not.toHaveBeenCalled();
    expect(screen.queryByTestId("skip-outro-button")).toBeNull();

    // Outro running to the end of episode triggers onNext directly
    rerender(
      <VideoPlayer
        stream={{
          url: "https://example.com/ep-end-outro.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
          skipSegments: {
            intro: { start: 0, end: 90 },
            outro: { start: 1350, end: 1448 },
          },
        }}
        title="Dandadan"
        subtitle="Episode 2 · SUB"
        onBack={() => {}}
        onNext={onNext}
        skipIntroSeconds={85}
      />,
    );

    const v2 = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(v2, "duration", { configurable: true, value: 1450 });
    fireEvent(v2, new Event("canplay"));
    v2.currentTime = 1360;
    fireEvent(v2, new Event("timeupdate"));
    fireEvent.click(screen.getByTestId("skip-outro-button"));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("fetches AniSkip live via skipLookup when stream has no preloaded skipSegments", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        found: true,
        results: [
          { skipType: "op", interval: { startTime: 30, endTime: 120 }, episodeLength: 1420 },
          { skipType: "ed", interval: { startTime: 1310, endTime: 1400 }, episodeLength: 1420 },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://example.com/live-lookup.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title="One Piece"
        onBack={() => {}}
        skipIntroSeconds={85}
        skipLookup={{ malId: 21, episode: 1100 }}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1420 });
    fireEvent(video, new Event("canplay"));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    video.currentTime = 45;
    fireEvent(video, new Event("timeupdate"));
    fireEvent.click(await screen.findByTestId("skip-intro-button"));
    expect(video.currentTime).toBe(120);

    video.currentTime = 1325;
    fireEvent(video, new Event("timeupdate"));
    fireEvent.click(await screen.findByTestId("skip-outro-button"));
    expect(video.currentTime).toBe(1400);
  });
});
