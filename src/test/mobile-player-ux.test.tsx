import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoPlayer from "@/components/player/VideoPlayer";
import { siteLanguage } from "@/lib/i18n/language";

function mockMediaPlayback(initialPaused = false) {
  let isPaused = initialPaused;
  let currentTimeVal = 15;

  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => isPaused);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockImplementation(() => 600);
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => 4);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(
    () => currentTimeVal,
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation((val: number) => {
    currentTimeVal = val;
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (initialPaused) {
      return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
    }
    isPaused = false;
    this.dispatchEvent(new Event("play"));
    this.dispatchEvent(new Event("playing"));
    return Promise.resolve();
  });
  const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    isPaused = true;
    this.dispatchEvent(new Event("pause"));
  });

  return {
    getPaused: () => isPaused,
    getTime: () => currentTimeVal,
    playSpy,
    pauseSpy,
  };
}

describe("Mobile Player Tap-to-Reveal, Timeline Guard, Non-Overlapping Center Button, and Landscape Fill", () => {
  const origWidth = window.innerWidth;
  const origHeight = window.innerHeight;
  const origOrient = window.screen.orientation;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    siteLanguage.set("en");
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
    Object.defineProperty(window.screen, "orientation", { value: origOrient, configurable: true });
  });

  it("reveals controls & current Pause button on screen tap without pausing, and allows pausing via the Pause button", async () => {
    vi.useFakeTimers();
    const { pauseSpy } = mockMediaPlayback(false);

    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/dandadan-ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        }}
        title="Dandadan"
        subtitle="Episode 1"
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video")!;
    // Advance past the 3000ms auto-hide timeout while playing
    await act(async () => {
      vi.advanceTimersByTime(3200);
    });

    const bottomControls = screen.getByTestId("player-bottom-controls");
    expect(bottomControls.className).toContain("opacity-0");
    expect(screen.queryByTestId("center-pause-button")).not.toBeInTheDocument();

    // Touch-tap the video screen while controls are hidden -> must NOT pause, must reveal controls & center Pause button
    await act(async () => {
      fireEvent.touchStart(video);
      fireEvent.touchEnd(video, {
        changedTouches: [{ clientX: 180, clientY: 120 }],
      });
      fireEvent.click(video);
      vi.advanceTimersByTime(50);
    });

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(bottomControls.className).toContain("opacity-100");
    const centerPause = screen.getByTestId("center-pause-button");
    expect(centerPause).toBeInTheDocument();

    // Tapping the revealed video screen again on mobile still does NOT pause playback
    await act(async () => {
      fireEvent.touchStart(video);
      fireEvent.touchEnd(video, {
        changedTouches: [{ clientX: 100, clientY: 100 }],
      });
      fireEvent.click(video);
      vi.advanceTimersByTime(50);
    });
    expect(pauseSpy).not.toHaveBeenCalled();

    // Reveal controls again, let reveal guard settle, then tap center Pause button -> pauses
    await act(async () => {
      fireEvent.touchStart(video);
      fireEvent.touchEnd(video, {
        changedTouches: [{ clientX: 100, clientY: 100 }],
      });
      fireEvent.click(video);
      vi.advanceTimersByTime(250);
    });
    const visiblePause = screen.getByTestId("center-pause-button");
    await act(async () => {
      fireEvent.click(visiblePause);
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("center-play-button")).toBeInTheDocument();
  });

  it("ignores timeline seeks when timeline is hidden, revealing controls first so a subsequent tap can seek", async () => {
    vi.useFakeTimers();
    const { getTime } = mockMediaPlayback(false);

    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/dandadan-ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        }}
        title="Dandadan"
        subtitle="Episode 1"
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video")!;
    await act(async () => {
      fireEvent(video, new Event("durationchange"));
    });

    const seekSlider = screen.getByRole("slider", { name: "Seek" }) as HTMLInputElement;
    const bottomControls = screen.getByTestId("player-bottom-controls");

    await act(async () => {
      vi.advanceTimersByTime(3200);
    });
    expect(bottomControls.className).toContain("opacity-0");
    expect(bottomControls.className).toContain("pointer-events-none");

    // Tap directly over the hidden timeline area -> reveals timeline, keeps pointer-events blocked for that tap, and must NOT seek
    await act(async () => {
      fireEvent.touchStart(seekSlider);
      fireEvent.change(seekSlider, { target: { value: "90" } });
      fireEvent.touchEnd(seekSlider, {
        changedTouches: [{ clientX: 220, clientY: 185 }],
      });
    });

    expect(getTime()).toBe(15);
    expect(bottomControls.className).toContain("opacity-100");
    expect(bottomControls.className).toContain("pointer-events-none");

    // Wait for reveal guard to lift -> now timeline is interactive and a second tap/seek advances currentTime
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(bottomControls.className).not.toContain("pointer-events-none");

    await act(async () => {
      fireEvent.change(seekSlider, { target: { value: "120" } });
    });
    expect(getTime()).toBe(120);
  });

  it("prevents small-screen center Play button from overlapping the bottom timeline controls", async () => {
    mockMediaPlayback(true);
    Object.defineProperty(window, "innerWidth", { value: 360, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 640, configurable: true });

    // Simulate a 344x193 inline 16:9 mobile portrait stage via clientWidth/Height & offsetHeight
    const clientW = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.hasAttribute("data-landscape") ? 344 : 0;
      });
    const clientH = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.hasAttribute("data-landscape") ? 193 : 0;
      });
    const offsetH = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset["testid"] === "player-bottom-controls" ? 64 : 0;
      });

    render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/dandadan-ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
        }}
        title="Dandadan"
        subtitle="Episode 1"
        hideTopBar
        onBack={() => {}}
      />,
    );

    const centerPlay = await screen.findByTestId("center-play-button");
    // Compact button (size-11 = 44px) positioned at (193 - 64)/2 = 64px top (span 42..86px), strictly above timeline (>= 129px)
    expect(centerPlay.className).toContain("size-11");
    await waitFor(() => {
      expect(centerPlay.style.top).toBe("65px");
    });

    clientW.mockRestore();
    clientH.mockRestore();
    offsetH.mockRestore();
  });

  it("expands video frame edge-to-edge with object-cover in mobile landscape mode", async () => {
    mockMediaPlayback(false);
    Object.defineProperty(window, "innerWidth", { value: 844, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 390, configurable: true });
    Object.defineProperty(window.screen, "orientation", {
      value: { type: "landscape-primary", lock: vi.fn(), unlock: vi.fn() },
      configurable: true,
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
        subtitle="Episode 1"
        hideTopBar
        onBack={() => {}}
      />,
    );

    const stage = container.firstElementChild as HTMLDivElement;
    const videoFrame = screen.getByTestId("video-frame");
    const video = container.querySelector("video")!;

    expect(stage).toHaveAttribute("data-landscape", "true");
    expect(stage).toHaveAttribute("data-fill-landscape", "true");
    expect(stage.className).toContain("fixed inset-0");
    expect(videoFrame.style.width).toBe("100%");
    expect(videoFrame.style.height).toBe("100%");
    expect(video.className).toContain("object-cover");
  });
});
