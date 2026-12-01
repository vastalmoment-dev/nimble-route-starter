import type { MediaDetail, MediaFuzzyDate, MediaItem } from "./types";

export type ReleaseCountdownPrecision = "exact" | "month" | "year" | "tba";

export interface ReleaseCountdownInfo {
  isUnreleased: boolean;
  precision: ReleaseCountdownPrecision;
  targetMs: number | null;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  formattedDate: string | null;
  episodeNumber: number | null;
}

export interface ReleaseCountdownOptions {
  episode?: number | null;
  season?: number | null;
  lang?: "en" | "fr";
  nowMs?: number;
}

const NOT_RELEASED_STATUS_RE =
  /not\s+yet\s+released|à\s+venir|upcoming|in\s+production|announced|planned/i;

function splitRemainingMs(diffMs: number): {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
} {
  const safeSeconds = Math.max(0, Math.floor(diffMs / 1000));
  const days = Math.floor(safeSeconds / 86_400);
  const hours = Math.floor((safeSeconds % 86_400) / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  return { days, hours, minutes, seconds };
}

function formatExactDateTime(
  ms: number,
  lang: "en" | "fr",
  includeTime: boolean,
  timeZone?: string,
): string {
  const locale = lang === "fr" ? "fr-FR" : "en-US";
  try {
    if (includeTime) {
      return new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        ...(timeZone ? { timeZone } : {}),
      }).format(new Date(ms));
    }
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "long",
      day: "numeric",
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function formatMonthYear(year: number, month: number, lang: "en" | "fr"): string {
  const locale = lang === "fr" ? "fr-FR" : "en-US";
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(year, month - 1, 15)));
  } catch {
    return `${year}-${String(month).padStart(2, "0")}`;
  }
}

interface ParsedReleaseTarget {
  precision: ReleaseCountdownPrecision;
  targetMs: number | null;
  formattedDate: string | null;
  isFuture: boolean;
}

function parseFuzzyDateTarget(
  date: MediaFuzzyDate | null | undefined,
  isAnime: boolean,
  lang: "en" | "fr",
  nowMs: number,
  explicitUnreleased: boolean,
): ParsedReleaseTarget | null {
  if (!date?.year || date.year < 1900) return null;
  const year = date.year;
  const month = date.month ?? null;
  const day = date.day ?? null;

  if (month && month >= 1 && month <= 12 && day && day >= 1 && day <= 31) {
    // Anime air dates from AniList follow Japan Standard Time (UTC+9).
    const offsetMs = isAnime ? 9 * 3600_000 : 0;
    const targetMs = Date.UTC(year, month - 1, day, 0, 0, 0) - offsetMs;
    const formattedDate = formatExactDateTime(
      targetMs,
      lang,
      false,
      isAnime ? "Asia/Tokyo" : "UTC",
    );
    return {
      precision: "exact",
      targetMs,
      formattedDate,
      isFuture: targetMs > nowMs,
    };
  }

  const nowDate = new Date(nowMs + (isAnime ? 9 * 3600_000 : 0));
  const curYear = nowDate.getUTCFullYear();
  const curMonth = nowDate.getUTCMonth() + 1;

  if (month && month >= 1 && month <= 12) {
    const isFuture =
      year > curYear ||
      (year === curYear && (month > curMonth || (explicitUnreleased && month === curMonth)));
    return {
      precision: "month",
      targetMs: null,
      formattedDate: formatMonthYear(year, month, lang),
      isFuture,
    };
  }

  const isFuture = year > curYear || (explicitUnreleased && year >= curYear);
  return {
    precision: "year",
    targetMs: null,
    formattedDate: String(year),
    isFuture,
  };
}

function parseReleaseDateString(
  raw: string | null | undefined,
  lang: "en" | "fr",
  nowMs: number,
  explicitUnreleased: boolean,
): ParsedReleaseTarget | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const yearOnly = /^(\d{4})$/.exec(trimmed);
  if (yearOnly) {
    return parseFuzzyDateTarget(
      { year: Number(yearOnly[1]) },
      false,
      lang,
      nowMs,
      explicitUnreleased,
    );
  }

  const yearMonth = /^(\d{4})-(\d{1,2})$/.exec(trimmed);
  if (yearMonth) {
    return parseFuzzyDateTarget(
      { year: Number(yearMonth[1]), month: Number(yearMonth[2]) },
      false,
      lang,
      nowMs,
      explicitUnreleased,
    );
  }

  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (ymd) {
    return parseFuzzyDateTarget(
      { year: Number(ymd[1]), month: Number(ymd[2]), day: Number(ymd[3]) },
      false,
      lang,
      nowMs,
      explicitUnreleased,
    );
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    const hasTime = /T\d{2}:\d{2}|\d{2}:\d{2}/.test(trimmed);
    return {
      precision: "exact",
      targetMs: parsedMs,
      formattedDate: formatExactDateTime(parsedMs, lang, hasTime),
      isFuture: parsedMs > nowMs,
    };
  }

  return null;
}

const RELEASED_NONE: ReleaseCountdownInfo = {
  isUnreleased: false,
  precision: "tba",
  targetMs: null,
  days: 0,
  hours: 0,
  minutes: 0,
  seconds: 0,
  formattedDate: null,
  episodeNumber: null,
};

export function getReleaseCountdownInfo(
  item: MediaItem | Partial<MediaDetail> | null | undefined,
  opts: ReleaseCountdownOptions = {},
): ReleaseCountdownInfo {
  if (!item) return RELEASED_NONE;

  const nowMs = opts.nowMs ?? Date.now();
  const lang = opts.lang ?? "en";
  const isAnime = item.section === "anime" || item.source === "anilist";
  const explicitUnreleased =
    item.rawStatus === "NOT_YET_RELEASED" || NOT_RELEASED_STATUS_RE.test(item.status ?? "");

  const episodes = Array.isArray((item as Partial<MediaDetail>).episodes)
    ? ((item as Partial<MediaDetail>).episodes ?? [])
    : [];

  // 1. Episode-specific check when a specific episode number is targeted
  if (opts.episode != null && opts.episode > 0) {
    const matchingEp =
      episodes.find(
        (e) =>
          e.number === opts.episode &&
          (opts.season == null || e.season == null || e.season === opts.season),
      ) ?? episodes.find((e) => e.number === opts.episode);

    if (matchingEp?.airingAt != null && matchingEp.airingAt > 0) {
      const targetMs = matchingEp.airingAt * 1000;
      if (targetMs > nowMs) {
        const parts = splitRemainingMs(targetMs - nowMs);
        return {
          isUnreleased: true,
          precision: "exact",
          targetMs,
          ...parts,
          formattedDate: formatExactDateTime(targetMs, lang, true),
          episodeNumber: matchingEp.number,
        };
      }
      return RELEASED_NONE;
    }

    if (matchingEp?.releaseDate) {
      const parsedEp = parseReleaseDateString(
        matchingEp.releaseDate,
        lang,
        nowMs,
        explicitUnreleased,
      );
      if (parsedEp) {
        if (parsedEp.isFuture) {
          const parts =
            parsedEp.precision === "exact" && parsedEp.targetMs != null
              ? splitRemainingMs(parsedEp.targetMs - nowMs)
              : { days: 0, hours: 0, minutes: 0, seconds: 0 };
          return {
            isUnreleased: true,
            precision: parsedEp.precision,
            targetMs: parsedEp.targetMs,
            ...parts,
            formattedDate: parsedEp.formattedDate,
            episodeNumber: matchingEp.number,
          };
        }
        return RELEASED_NONE;
      }
    }

    const nextAiring = item.nextAiringEpisode;
    if (nextAiring && nextAiring.airingAt > 0) {
      const targetMs = nextAiring.airingAt * 1000;
      if (targetMs > nowMs) {
        if (opts.episode === nextAiring.episode) {
          const parts = splitRemainingMs(targetMs - nowMs);
          return {
            isUnreleased: true,
            precision: "exact",
            targetMs,
            ...parts,
            formattedDate: formatExactDateTime(targetMs, lang, true),
            episodeNumber: nextAiring.episode,
          };
        }
        if (opts.episode > nextAiring.episode) {
          return {
            isUnreleased: true,
            precision: "tba",
            targetMs: null,
            days: 0,
            hours: 0,
            minutes: 0,
            seconds: 0,
            formattedDate: null,
            episodeNumber: opts.episode,
          };
        }
        // Requested episode is earlier than nextAiringEpisode on an already airing series.
        if (!explicitUnreleased) {
          return RELEASED_NONE;
        }
      }
    }
  }

  // 2. Title-level nextAiringEpisode (valid for NOT_YET_RELEASED or overview without episode arg)
  const nextAiring = item.nextAiringEpisode;
  if (
    nextAiring &&
    nextAiring.airingAt > 0 &&
    nextAiring.airingAt * 1000 > nowMs &&
    (explicitUnreleased || opts.episode == null)
  ) {
    // On an already releasing series overview without explicit NOT_YET_RELEASED, don't block the whole show
    // unless episode matches or rawStatus is NOT_YET_RELEASED.
    if (explicitUnreleased) {
      const targetMs = nextAiring.airingAt * 1000;
      const parts = splitRemainingMs(targetMs - nowMs);
      return {
        isUnreleased: true,
        precision: "exact",
        targetMs,
        ...parts,
        formattedDate: formatExactDateTime(targetMs, lang, true),
        episodeNumber: nextAiring.episode,
      };
    }
  }

  // 3. Title-level startDate / releaseDate / future year
  const fuzzyTarget = parseFuzzyDateTarget(
    item.startDate,
    isAnime,
    lang,
    nowMs,
    explicitUnreleased,
  );
  if (fuzzyTarget && (fuzzyTarget.isFuture || explicitUnreleased)) {
    if (fuzzyTarget.precision === "exact" && fuzzyTarget.targetMs != null) {
      if (fuzzyTarget.targetMs > nowMs) {
        const parts = splitRemainingMs(fuzzyTarget.targetMs - nowMs);
        return {
          isUnreleased: true,
          precision: "exact",
          targetMs: fuzzyTarget.targetMs,
          ...parts,
          formattedDate: fuzzyTarget.formattedDate,
          episodeNumber: opts.episode ?? null,
        };
      }
      // Same-day or unverified NOT_YET_RELEASED whose midnight passed: display calendar date cleanly without negative clock
      return {
        isUnreleased: true,
        precision: "tba",
        targetMs: null,
        days: 0,
        hours: 0,
        minutes: 0,
        seconds: 0,
        formattedDate: fuzzyTarget.formattedDate,
        episodeNumber: opts.episode ?? null,
      };
    }
    return {
      isUnreleased: true,
      precision: fuzzyTarget.precision,
      targetMs: null,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      formattedDate: fuzzyTarget.formattedDate,
      episodeNumber: opts.episode ?? null,
    };
  }

  const stringTarget = parseReleaseDateString(item.releaseDate, lang, nowMs, explicitUnreleased);
  if (stringTarget && (stringTarget.isFuture || explicitUnreleased)) {
    if (stringTarget.precision === "exact" && stringTarget.targetMs != null) {
      if (stringTarget.targetMs > nowMs) {
        const parts = splitRemainingMs(stringTarget.targetMs - nowMs);
        return {
          isUnreleased: true,
          precision: "exact",
          targetMs: stringTarget.targetMs,
          ...parts,
          formattedDate: stringTarget.formattedDate,
          episodeNumber: opts.episode ?? null,
        };
      }
      return {
        isUnreleased: true,
        precision: "tba",
        targetMs: null,
        days: 0,
        hours: 0,
        minutes: 0,
        seconds: 0,
        formattedDate: stringTarget.formattedDate,
        episodeNumber: opts.episode ?? null,
      };
    }
    return {
      isUnreleased: true,
      precision: stringTarget.precision,
      targetMs: null,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      formattedDate: stringTarget.formattedDate,
      episodeNumber: opts.episode ?? null,
    };
  }

  const currentYear = new Date(nowMs).getUTCFullYear();
  if (typeof item.year === "number" && item.year > currentYear) {
    return {
      isUnreleased: true,
      precision: "year",
      targetMs: null,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      formattedDate: String(item.year),
      episodeNumber: opts.episode ?? null,
    };
  }

  if (explicitUnreleased) {
    return {
      isUnreleased: true,
      precision: "tba",
      targetMs: null,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      formattedDate: null,
      episodeNumber: opts.episode ?? null,
    };
  }

  return RELEASED_NONE;
}
