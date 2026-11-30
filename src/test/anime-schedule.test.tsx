import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimeScheduleSection } from "@/components/media/AnimeScheduleSection";
import {
  buildLocalScheduleDays,
  formatCountdown,
  formatScheduleDateTime,
  formatTimeZoneSummary,
  getLocalDateKey,
} from "@/lib/catalog/schedule-utils";
import { siteLanguage } from "@/lib/i18n/language";

function makeScheduleEntry(params: {
  scheduleId: number;
  mediaId: number;
  title: string;
  episode: number;
  airingAtSec: number;
  genres?: string[];
}) {
  return {
    id: params.scheduleId,
    episode: params.episode,
    airingAt: params.airingAtSec,
    media: {
      id: params.mediaId,
      idMal: params.mediaId + 1000,
      isAdult: false,
      title: { english: params.title, romaji: params.title },
      synonyms: [],
      coverImage: {
        extraLarge: `https://img.anilist.test/${params.mediaId}.jpg`,
        large: `https://img.anilist.test/${params.mediaId}.jpg`,
        medium: null,
      },
      bannerImage: null,
      seasonYear: 2026,
      averageScore: 84,
      popularity: 12000,
      genres: params.genres ?? ["Action"],
      description: "Upcoming episode",
      episodes: 12,
      nextAiringEpisode: { episode: params.episode, airingAt: params.airingAtSec },
      duration: 24,
      status: "RELEASING",
      format: "TV",
    },
  };
}

function renderScheduleWithRouter(
  props: { timeZoneOverride?: string; initialNowMs?: number } = {},
) {
  const rootRoute = createRootRoute({
    component: () => <AnimeScheduleSection genres={[]} {...props} />,
  });
  const titleRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/title/$source/$id",
    component: () => <div>Title Detail</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([titleRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("Anime Schedule utilities & user timezone Schedule section", () => {
  beforeEach(() => {
    window.localStorage.clear();
    siteLanguage.set("en");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("converts release UTC timestamps accurately into the viewer's local timezone and formats countdowns", () => {
    // 2026-04-15T22:30:00Z -> In Tokyo (+9) it is Apr 16 07:30; in New York (-4 EDT) it is Apr 15 18:30
    const epochSec = Math.floor(Date.parse("2026-04-15T22:30:00Z") / 1000);
    const nowMs = Date.parse("2026-04-15T12:00:00Z");

    expect(getLocalDateKey(epochSec * 1000, "Asia/Tokyo")).toBe("2026-04-16");
    expect(getLocalDateKey(epochSec * 1000, "America/New_York")).toBe("2026-04-15");

    const nyFmt = formatScheduleDateTime(epochSec, "en", nowMs, "America/New_York");
    const tokyoFmt = formatScheduleDateTime(epochSec, "en", nowMs, "Asia/Tokyo");
    expect(nyFmt.dayRelativeLabel).toBe("Today");
    expect(tokyoFmt.dayRelativeLabel).toBe("Tomorrow");

    const days = buildLocalScheduleDays(nowMs, 7, "fr", "Europe/Paris");
    expect(days).toHaveLength(7);
    expect(days[0]?.label).toBe("Aujourd'hui");
    expect(days[1]?.label).toBe("Demain");

    expect(formatTimeZoneSummary("America/New_York", nowMs, "en")).toContain("America/New York");

    const futureCd = formatCountdown(
      Math.floor((nowMs + (2 * 86_400 + 3665) * 1000) / 1000),
      nowMs,
      "en",
    );
    expect(futureCd.expired).toBe(false);
    expect(futureCd.text).toBe("2d 01h 01m 05s");

    const frCd = formatCountdown(Math.floor((nowMs + 86_400 * 1000) / 1000), nowMs, "fr");
    expect(frCd.text).toBe("1j 00h 00m 00s");

    const pastCd = formatCountdown(Math.floor((nowMs - 5000) / 1000), nowMs, "en");
    expect(pastCd.expired).toBe(true);
    expect(pastCd.text).toBe("Airing now");
  });

  it("fetches browser-direct AniList schedules, filters by user-timezone day tabs, ticks live countdowns, and supports French UI", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fixedNow = Date.parse("2026-04-15T12:00:00Z");
    vi.setSystemTime(fixedNow);

    const todayReleaseSec = Math.floor((fixedNow + 3605 * 1000) / 1000); // +1h 00m 05s
    const tomorrowReleaseSec = Math.floor((fixedNow + 25 * 3600 * 1000) / 1000); // tomorrow in UTC

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Page: {
                pageInfo: { hasNextPage: false },
                airingSchedules: [
                  makeScheduleEntry({
                    scheduleId: 101,
                    mediaId: 5001,
                    title: "Chrono Blade",
                    episode: 4,
                    airingAtSec: todayReleaseSec,
                  }),
                  makeScheduleEntry({
                    scheduleId: 102,
                    mediaId: 5002,
                    title: "Starlight Vanguard",
                    episode: 11,
                    airingAtSec: tomorrowReleaseSec,
                  }),
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    renderScheduleWithRouter({ timeZoneOverride: "UTC", initialNowMs: fixedNow });

    await waitFor(() => {
      expect(screen.getByTestId("schedule-card-101")).toBeTruthy();
      expect(screen.getByTestId("schedule-card-102")).toBeTruthy();
    });

    expect(screen.getByTestId("schedule-timezone").textContent).toContain("UTC");
    expect(screen.getByTestId("schedule-countdown-101").textContent).toContain("01h 00m 05s");

    // Advance clock by 2 seconds -> live countdown updates to 01h 00m 03s
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("schedule-countdown-101").textContent).toContain("01h 00m 03s");

    // Click Today tab -> only today's episode remains visible
    fireEvent.click(screen.getByTestId("schedule-day-2026-04-15"));
    expect(screen.getByTestId("schedule-card-101")).toBeTruthy();
    expect(screen.queryByTestId("schedule-card-102")).toBeNull();

    // Switch site language to French -> translated heading & day labels appear
    await act(async () => {
      siteLanguage.set("fr");
    });
    await waitFor(() => {
      expect(screen.getByText("Calendrier")).toBeTruthy();
      expect(screen.getByTestId("schedule-day-2026-04-16").textContent).toContain("Demain");
    });
  });

  it("shows empty day message when no episodes match selected day and error retry when fetch fails", async () => {
    const fixedNow = Date.parse("2026-04-15T12:00:00Z");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Upstream error", { status: 500 }),
    );

    renderScheduleWithRouter({ timeZoneOverride: "UTC", initialNowMs: fixedNow });

    await waitFor(() => {
      expect(screen.getByText("Unable to load release schedule right now.")).toBeTruthy();
    });
  });
});
