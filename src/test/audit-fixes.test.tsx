import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenreChips } from "@/components/media/GenreChips";
import { HeroCarousel } from "@/components/media/HeroCarousel";
import { MediaModalProvider } from "@/components/media/MediaModalContext";
import VideoPlayer from "@/components/player/VideoPlayer";
import { WatchNavigationProvider } from "@/components/player/WatchNavigation";
import { filterByGenres, GENRE_CHIPS, matchesGenre } from "@/lib/catalog/genres";
import type { MediaItem } from "@/lib/catalog/types";
import { LanguageProvider } from "@/lib/i18n";
import { siteLanguage } from "@/lib/i18n/language";
import { userSettings } from "@/lib/settings/store";
import { resolveAllAnimeServer } from "@/lib/stream/anime-en";
import { listCandidatePanels } from "@/lib/stream/anime-fr";
import enDict from "@/locales/en.json";
import frDict from "@/locales/fr.json";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: unknown }) => (
    <a href={typeof to === "string" ? to : "#"} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({
    state: { location: { pathname: "/", href: "/" } },
    navigate: vi.fn(),
    subscribe: () => () => {},
  }),
  useRouterState: () => "/",
}));

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    key: "anilist:1",
    id: "1",
    source: "anilist",
    section: "anime",
    title: "Test Title",
    poster: null,
    genres: ["Action & Adventure"],
    description: "An epic test title.",
    mediaType: "tv",
    ...overrides,
  };
}

describe("Audit Fixes: Unmute, Hero Swipe, Expanded Genres, Anime Fallbacks, Auto-Skip & EN/FR Parity", () => {
  beforeEach(() => {
    window.localStorage.clear();
    userSettings.reset();
    siteLanguage.set("en");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
    userSettings.reset();
    siteLanguage.set("en");
  });

  it("restores audible volume when unmuting after volume slider or ArrowDown hits zero", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const { container } = render(
      <LanguageProvider>
        <VideoPlayer
          stream={{
            url: "https://example.com/audio-test.mp4",
            type: "mp4",
            provider: "SHADOW Stream",
            isDemo: false,
          }}
          title="Audio Test"
          onBack={() => {}}
        />
      </LanguageProvider>,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video).toBeTruthy();
    video.volume = 0.65;
    video.muted = false;
    fireEvent(video, new Event("volumechange"));

    const slider = screen.getByLabelText("Volume") as HTMLInputElement;
    // Drop slider to 0 -> mutes and remembers 0.65
    fireEvent.change(slider, { target: { value: "0" } });
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);

    const muteBtn = screen.getByTestId("player-mute-toggle");
    expect(muteBtn.getAttribute("aria-pressed")).toBe("true");
    expect(muteBtn.getAttribute("aria-label")).toBe("Unmute");

    // Click Unmute -> must restore prior audible volume (0.65), NOT stay stuck at 0!
    fireEvent.click(muteBtn);
    expect(video.muted).toBe(false);
    expect(video.volume).toBeCloseTo(0.65, 2);
    expect(muteBtn.getAttribute("aria-pressed")).toBe("false");
    expect(muteBtn.getAttribute("aria-label")).toBe("Mute");

    // ArrowDown to 0 then press M -> restores non-zero volume
    for (let i = 0; i < 8; i++) {
      fireEvent.keyDown(window, { key: "ArrowDown" });
    }
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);

    fireEvent.keyDown(window, { key: "m" });
    expect(video.muted).toBe(false);
    expect(video.volume).toBeGreaterThan(0.05);
  });

  it("supports immediate manual swipe, button navigation, and keyboard arrows in HeroCarousel", () => {
    const slides = [
      makeMedia({ key: "anilist:10", id: "10", title: "First Hero" }),
      makeMedia({ key: "anilist:20", id: "20", title: "Second Hero" }),
      makeMedia({ key: "anilist:30", id: "30", title: "Third Hero" }),
    ];

    render(
      <LanguageProvider>
        <WatchNavigationProvider>
          <MediaModalProvider>
            <HeroCarousel items={slides} />
          </MediaModalProvider>
        </WatchNavigationProvider>
      </LanguageProvider>,
    );

    const getSlideContainer = (title: string) =>
      screen.getByRole("heading", { name: title, hidden: true }).parentElement!.parentElement!;

    expect(getSlideContainer("First Hero").getAttribute("aria-hidden")).toBe("false");
    expect(getSlideContainer("Second Hero").getAttribute("aria-hidden")).toBe("true");

    // Next button advances immediately
    fireEvent.click(screen.getByTestId("hero-next-button"));
    expect(getSlideContainer("Second Hero").getAttribute("aria-hidden")).toBe("false");

    // Touch swipe left advances to Third Hero
    const section = screen.getByRole("heading", { name: "Second Hero" }).closest("section")!;
    fireEvent.touchStart(section, { touches: [{ clientX: 300, clientY: 120 }] });
    fireEvent.touchEnd(section, { changedTouches: [{ clientX: 180, clientY: 125 }] });
    expect(getSlideContainer("Third Hero").getAttribute("aria-hidden")).toBe("false");

    // Keyboard ArrowLeft steps back to Second Hero
    fireEvent.keyDown(section, { key: "ArrowLeft" });
    expect(getSlideContainer("Second Hero").getAttribute("aria-hidden")).toBe("false");
  });

  it("exposes 12 balanced GenreChips and matches compound genre tags cleanly", () => {
    expect(GENRE_CHIPS.length).toBeGreaterThanOrEqual(12);

    const adventureShow = makeMedia({ genres: ["Action & Adventure", "Fantasy"] });
    expect(matchesGenre(adventureShow, "action")).toBe(true);
    expect(matchesGenre(adventureShow, "adventure")).toBe(true);
    expect(matchesGenre(adventureShow, "fantasy")).toBe(true);
    expect(filterByGenres([adventureShow], ["romance"])).toHaveLength(0);

    const onChange = vi.fn();
    render(
      <LanguageProvider>
        <GenreChips value={[]} onChange={onChange} />
      </LanguageProvider>,
    );

    expect(screen.getByRole("button", { name: "Mystery" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Romance" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Family" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fantasy" }));
    expect(onChange).toHaveBeenCalledWith(["fantasy"]);
  });

  it("smoothly auto-skips intro while playing once per segment and respects disabling", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const { container } = render(
      <LanguageProvider>
        <VideoPlayer
          stream={{
            url: "https://example.com/autoskip.mp4",
            type: "mp4",
            provider: "SHADOW Stream",
            isDemo: false,
            skipSegments: {
              intro: { start: 10, end: 95 },
              outro: null,
            },
          }}
          title="AutoSkip Anime"
          subtitle="Episode 1"
          onBack={() => {}}
          skipIntroSeconds={85}
        />
      </LanguageProvider>,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1400 });
    Object.defineProperty(video, "paused", { configurable: true, writable: true, value: false });

    fireEvent(video, new Event("canplay"));
    fireEvent(video, new Event("play"));
    video.currentTime = 12;
    fireEvent(video, new Event("timeupdate"));

    // Grace delay keeps controls responsive before smooth skip at 650ms
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(video.currentTime).toBe(95);

    // Seeking manually back into the already-skipped intro does NOT re-auto-skip the user
    video.currentTime = 25;
    fireEvent(video, new Event("seeked"));
    fireEvent(video, new Event("timeupdate"));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(video.currentTime).toBe(25);
  });

  it("handles AllAnime +1 simulcast episode lag, padded episodes, and French cour/range panels", async () => {
    const panels = listCandidatePanels(
      `
      panneauAnime("Saison 1 [Episode 1 - 12]", "saison1/vostfr");
      panneauAnime("Cour 2", "saison2/vostfr");
      `,
      2,
      3,
      "vostfr",
      false,
    );
    expect(panels[0]?.path).toBe("saison2/vostfr");
    expect(panels[0]?.localEpisode).toBe(3);

    const clockPath = "/apivone/clock?id=99";
    const encoded =
      "--" +
      Array.from(clockPath)
        .map((c) => (c.charCodeAt(0) ^ 0x38).toString(16).padStart(2, "0"))
        .join("");

    let epAttempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url === "https://api.allanime.day/api") {
        const body = String(init?.body ?? "");
        if (body.includes("shows(")) {
          return new Response(
            JSON.stringify({
              data: {
                shows: {
                  edges: [
                    {
                      _id: "sim-show",
                      name: "Simulcast Show",
                      // Lagging count 4 when user requests episode 5
                      availableEpisodes: { sub: 4, dub: 0 },
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          );
        }
        epAttempt += 1;
        // First query ("5") returns empty; second query ("05") succeeds!
        return new Response(
          JSON.stringify({
            data: {
              episode: {
                sourceUrls:
                  epAttempt === 1
                    ? []
                    : [{ sourceUrl: encoded, sourceName: "Default", priority: 5 }],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("clock.json")) {
        return new Response(
          JSON.stringify({
            links: [{ link: "https://cdn.example/ep05.m3u8", hls: true }],
          }),
          { status: 200 },
        );
      }
      return new Response("", { status: 404 });
    });

    const resolved = await resolveAllAnimeServer({
      titles: ["Simulcast Show"],
      episode: 5,
      audio: "sub",
    });
    expect(resolved).not.toBeNull();
    expect(resolved?.upstreamUrl).toBe("https://cdn.example/ep05.m3u8");
    expect(epAttempt).toBe(2);
  });

  it("keeps EN and FR translation dictionaries 100% key-synchronized and non-empty", () => {
    const enKeys = Object.keys(enDict).sort();
    const frKeys = Object.keys(frDict).sort();
    expect(frKeys).toEqual(enKeys);
    for (const k of enKeys) {
      expect((enDict as Record<string, string>)[k]?.trim().length).toBeGreaterThan(0);
      expect((frDict as Record<string, string>)[k]?.trim().length).toBeGreaterThan(0);
    }
    expect(enDict["watch.tabFrVostfr"]).toBe("French (VOSTFR)");
    expect(enDict["watch.tabFrVf"]).toBe("French (VF)");
    expect(frDict["watch.tabFrVostfr"]).toBe("French (VOSTFR)");
    expect(frDict["watch.tabFrVf"]).toBe("French (VF)");
  });
});
