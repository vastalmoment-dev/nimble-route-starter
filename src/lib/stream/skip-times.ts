export interface SkipInterval {
  start: number;
  end: number;
}

export interface SkipSegments {
  intro?: SkipInterval | null | undefined;
  outro?: SkipInterval | null | undefined;
}

interface AniSkipResultItem {
  interval?: {
    startTime?: number;
    endTime?: number;
  };
  skipType?: string;
  episodeLength?: number;
}

interface AniSkipApiPayload {
  found?: boolean;
  results?: AniSkipResultItem[];
}

const ANISKIP_ENDPOINT = "https://api.aniskip.com/v2/skip-times";
const ANISKIP_CACHE_TTL_MS = 1000 * 60 * 30;
const ANISKIP_NEGATIVE_TTL_MS = 1000 * 60 * 5;

const skipCache = new Map<string, { value: SkipSegments | null; expiresAt: number }>();
const skipInFlight = new Map<string, Promise<SkipSegments | null>>();

function roundSeconds(val: number): number {
  return Math.round(val * 100) / 100;
}

export function normalizeSkipInterval(
  raw?: { start?: number | null; end?: number | null } | null,
  opts?: { minDuration?: number; maxDuration?: number },
): SkipInterval | null {
  if (!raw || typeof raw.start !== "number" || typeof raw.end !== "number") return null;
  if (!Number.isFinite(raw.start) || !Number.isFinite(raw.end)) return null;
  const start = roundSeconds(Math.max(0, raw.start));
  const end = roundSeconds(raw.end);
  const span = end - start;
  const minDur = opts?.minDuration ?? 8;
  const maxDur = opts?.maxDuration ?? 260;
  if (end <= start || span < minDur || span > maxDur) return null;
  return { start, end };
}

export function mergeSkipSegments(
  primary?: SkipSegments | null,
  fallback?: SkipSegments | null,
): SkipSegments | null {
  const intro = normalizeSkipInterval(primary?.intro) ?? normalizeSkipInterval(fallback?.intro);
  const outro = normalizeSkipInterval(primary?.outro) ?? normalizeSkipInterval(fallback?.outro);
  if (!intro && !outro) return null;
  return {
    intro: intro ?? null,
    outro: outro ?? null,
  };
}

function intervalsOverlap(a: SkipInterval, b: SkipInterval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function parseAniSkipResponse(
  payload: unknown,
  targetDuration?: number | null,
): SkipSegments | null {
  const data = payload as AniSkipApiPayload | null | undefined;
  if (!data?.found || !Array.isArray(data.results) || data.results.length === 0) {
    return null;
  }

  const normalizedTarget =
    typeof targetDuration === "number" && Number.isFinite(targetDuration) && targetDuration > 0
      ? targetDuration
      : 0;

  interface Candidate {
    interval: SkipInterval;
    priority: number;
    episodeLength: number;
    type: string;
  }

  const introCandidates: Candidate[] = [];
  const outroCandidates: Candidate[] = [];

  for (const item of data.results) {
    const rawStart = item?.interval?.startTime;
    const rawEnd = item?.interval?.endTime;
    const normalized = normalizeSkipInterval(
      rawStart !== undefined && rawEnd !== undefined ? { start: rawStart, end: rawEnd } : null,
      { minDuration: 10, maxDuration: 240 },
    );
    if (!normalized) continue;

    const itemLength =
      typeof item.episodeLength === "number" &&
      Number.isFinite(item.episodeLength) &&
      item.episodeLength > 0
        ? item.episodeLength
        : 0;
    const effectiveLength = normalizedTarget > 0 ? normalizedTarget : itemLength;
    const skipType = (item.skipType ?? "").toLowerCase();

    if (skipType === "op" || skipType === "mixed-op") {
      if (effectiveLength > 120 && normalized.end > effectiveLength * 0.65) {
        continue;
      }
      introCandidates.push({
        interval: normalized,
        priority: skipType === "op" ? 2 : 1,
        episodeLength: itemLength,
        type: skipType,
      });
    } else if (skipType === "ed" || skipType === "mixed-ed") {
      // Guard against community noise where `mixed-ed` is submitted near the start of an episode.
      const minStartRatio = skipType === "ed" ? 0.5 : 0.65;
      if (effectiveLength > 0) {
        if (normalized.start < effectiveLength * minStartRatio) continue;
      } else if (normalized.start < 360) {
        continue;
      }
      outroCandidates.push({
        interval: normalized,
        priority: skipType === "ed" ? 2 : 1,
        episodeLength: itemLength,
        type: skipType,
      });
    }
  }

  const rankCandidates = (list: Candidate[]): Candidate | null => {
    if (list.length === 0) return null;
    const sorted = [...list].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (normalizedTarget > 0 && a.episodeLength > 0 && b.episodeLength > 0) {
        return (
          Math.abs(a.episodeLength - normalizedTarget) -
          Math.abs(b.episodeLength - normalizedTarget)
        );
      }
      return 0;
    });
    return sorted[0] ?? null;
  };

  const chosenIntro = rankCandidates(introCandidates)?.interval ?? null;
  const filteredOutros = outroCandidates.filter((c) => {
    if (chosenIntro && intervalsOverlap(chosenIntro, c.interval)) return false;
    return true;
  });
  const chosenOutro = rankCandidates(filteredOutros)?.interval ?? null;

  if (!chosenIntro && !chosenOutro) return null;
  return {
    intro: chosenIntro,
    outro: chosenOutro,
  };
}

function makeTimeoutSignal(ms: number): { signal: AbortSignal; cleanup: () => void } {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), cleanup: () => {} };
  }
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, cleanup: () => clearTimeout(id) };
}

export async function fetchAniSkipSegments(
  malId?: number | null,
  episode?: number | null,
  episodeLength?: number | null,
): Promise<SkipSegments | null> {
  if (!malId || malId <= 0 || !episode || episode <= 0 || typeof fetch !== "function") {
    return null;
  }

  const roundedLen =
    typeof episodeLength === "number" && Number.isFinite(episodeLength) && episodeLength > 30
      ? Math.round(episodeLength)
      : 0;
  // Bucket non-zero durations to nearest 15s so pre-fetch & metadata lookups share cache entries cleanly.
  const lenBucket = roundedLen > 0 ? Math.round(roundedLen / 15) * 15 : 0;
  const cacheKey = `${malId}:${episode}:${lenBucket}`;

  const cached = skipCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const existing = skipInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<SkipSegments | null> => {
    const { signal, cleanup } = makeTimeoutSignal(2600);
    try {
      const url = `${ANISKIP_ENDPOINT}/${malId}/${episode}?types=op&types=mixed-op&types=ed&types=mixed-ed&episodeLength=${roundedLen}`;
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal,
      });
      if (!res.ok) {
        skipCache.set(cacheKey, {
          value: null,
          expiresAt: Date.now() + ANISKIP_NEGATIVE_TTL_MS,
        });
        return null;
      }
      const payload = (await res.json()) as unknown;
      const parsed = parseAniSkipResponse(payload, roundedLen > 0 ? roundedLen : null);
      skipCache.set(cacheKey, {
        value: parsed,
        expiresAt: Date.now() + (parsed ? ANISKIP_CACHE_TTL_MS : ANISKIP_NEGATIVE_TTL_MS),
      });
      return parsed;
    } catch {
      return null;
    } finally {
      cleanup();
      skipInFlight.delete(cacheKey);
    }
  })();

  skipInFlight.set(cacheKey, task);
  return task;
}

export function clearSkipTimesCacheForTests(): void {
  skipCache.clear();
  skipInFlight.clear();
}
