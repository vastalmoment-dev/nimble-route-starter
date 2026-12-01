import { cachedAsync } from "@/lib/cache/client-cache";
import type { SiteLanguage } from "@/lib/i18n/language";
import { itemKey, stripHtml, type MediaDetail, type MediaItem } from "./types";

const ENDPOINT = "https://graphql.anilist.co";

const MEDIA_FIELDS = `
  id
  idMal
  isAdult
  title { english romaji }
  synonyms
  coverImage { extraLarge large medium }
  bannerImage
  seasonYear
  startDate { year month day }
  averageScore
  popularity
  genres
  description(asHtml: false)
  episodes
  nextAiringEpisode { episode airingAt }
  duration
  status
  format
`;

interface AniMedia {
  id: number;
  idMal: number | null;
  isAdult?: boolean | null;
  title: { english: string | null; romaji: string | null };
  synonyms?: string[] | null;
  coverImage: { extraLarge: string | null; large: string | null; medium?: string | null };
  bannerImage: string | null;
  seasonYear: number | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  averageScore: number | null;
  popularity: number | null;
  genres: string[];
  description: string | null;
  episodes: number | null;
  nextAiringEpisode?: { episode: number; airingAt: number } | null;
  duration: number | null;
  status: string | null;
  format: string | null;
}

const ANILIST_GENRES_FR: Record<string, string> = {
  Action: "Action",
  Adventure: "Aventure",
  Comedy: "Comédie",
  Drama: "Drame",
  Ecchi: "Ecchi",
  Fantasy: "Fantaisie",
  Horror: "Horreur",
  "Mahou Shoujo": "Magical Girl",
  Mecha: "Mécha",
  Music: "Musique",
  Mystery: "Mystère",
  Psychological: "Psychologique",
  Romance: "Romance",
  "Sci-Fi": "Science-Fiction",
  "Slice of Life": "Tranche de vie",
  Sports: "Sports",
  Supernatural: "Surnaturel",
  Thriller: "Thriller",
};

function localizeAniGenre(g: string, lang: SiteLanguage): string {
  return lang === "fr" ? (ANILIST_GENRES_FR[g] ?? g) : g;
}

function localizeAniStatus(raw: string | null, lang: SiteLanguage): string | null {
  if (!raw) return null;
  const clean = raw.replace(/_/g, " ").toLowerCase();
  if (lang !== "fr") return clean;
  switch (clean) {
    case "finished":
      return "terminé";
    case "releasing":
      return "en cours";
    case "not yet released":
      return "à venir";
    case "cancelled":
      return "annulé";
    case "hiatus":
      return "en pause";
    default:
      return clean;
  }
}

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if ((res.status === 429 || res.status >= 500) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      if (!res.ok) throw new Error(`AniList request failed (${res.status})`);
      const json = (await res.json()) as { data: T; errors?: { message: string }[] };
      if (json.errors?.length) throw new Error(json.errors[0]?.message ?? "AniList error");
      return json.data;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastError ?? new Error("AniList request failed");
}

function pickAniTitle(title: { english: string | null; romaji: string | null }): string {
  return title.english || title.romaji || "Untitled";
}

function airedCountFromNext(
  next: { episode?: number | null; airingAt?: number | null } | null | undefined,
  fallback?: number | null,
): number | null {
  if (!next?.episode) return fallback ?? null;
  const alreadyAired = typeof next.airingAt === "number" && next.airingAt * 1000 <= Date.now();
  return alreadyAired ? next.episode : Math.max(1, next.episode - 1);
}

export function mapAniMedia(
  m: AniMedia,
  overrideLatestEp?: number,
  lang: SiteLanguage = "en",
): MediaItem {
  const poster = m.coverImage.large ?? m.coverImage.extraLarge ?? m.coverImage.medium ?? null;
  const posterHd = m.coverImage.extraLarge ?? m.coverImage.large ?? m.coverImage.medium ?? null;
  const airedEpisodes = airedCountFromNext(m.nextAiringEpisode, m.episodes);
  return {
    key: itemKey("anilist", String(m.id)),
    id: String(m.id),
    source: "anilist",
    section: "anime",
    title: pickAniTitle(m.title),
    malId: m.idMal,
    englishTitle: m.title.english,
    romajiTitle: m.title.romaji,
    synonyms: Array.isArray(m.synonyms) ? m.synonyms.filter(Boolean) : null,
    poster,
    posterHd,
    backdrop: m.bannerImage,
    year: m.seasonYear ?? m.startDate?.year ?? null,
    rating: m.averageScore != null ? m.averageScore / 10 : null,
    genres: (m.genres ?? []).map((g) => localizeAniGenre(g, lang)),
    description: stripHtml(m.description),
    language: lang === "fr" ? "Japonais" : "Japanese",
    status: localizeAniStatus(m.status, lang),
    rawStatus: m.status ?? null,
    startDate: m.startDate ?? null,
    nextAiringEpisode: m.nextAiringEpisode ?? null,
    runtime: m.duration,
    episodesCount: airedEpisodes ?? m.episodes,
    latestEpisode: overrideLatestEp ?? airedEpisodes ?? null,
    popularity: m.popularity,
    mediaType: m.format === "MOVIE" ? "movie" : "tv",
  };
}

const shelfQuery = (alias: string, args: string) =>
  `${alias}: Page(perPage: 25) { media(type: ANIME, isAdult: false, ${args}) { ${MEDIA_FIELDS} } }`;

/** One round-trip for live releasing episodes + every anime shelf. */
export async function fetchAnimeShelves(lang: SiteLanguage = "en") {
  return cachedAsync(
    `anilist:shelves:${lang}`,
    1000 * 60 * 30,
    async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const query = `query {
      latest: Page(perPage: 40) {
        airingSchedules(airingAt_lesser: ${nowSec}, sort: TIME_DESC) {
          episode
          airingAt
          media { ${MEDIA_FIELDS} }
        }
      }
      ${shelfQuery("airing", "status: RELEASING, sort: START_DATE_DESC")}
      ${shelfQuery("trending", "sort: TRENDING_DESC")}
      ${shelfQuery("popular", "sort: POPULARITY_DESC")}
      ${shelfQuery("action", 'sort: POPULARITY_DESC, genre: "Action"')}
      ${shelfQuery("horror", 'sort: POPULARITY_DESC, genre: "Horror"')}
      ${shelfQuery("scifi", 'sort: POPULARITY_DESC, genre: "Sci-Fi"')}
      ${shelfQuery("drama", 'sort: POPULARITY_DESC, genre: "Drama"')}
      ${shelfQuery("comedy", 'sort: POPULARITY_DESC, genre: "Comedy"')}
      ${shelfQuery("top", "sort: SCORE_DESC")}
    }`;
      type R = {
        latest: {
          airingSchedules: {
            episode: number;
            airingAt: number;
            media: AniMedia | null;
          }[];
        };
      } & Record<
        | "airing"
        | "trending"
        | "popular"
        | "action"
        | "horror"
        | "scifi"
        | "drama"
        | "comedy"
        | "top",
        { media: AniMedia[] }
      >;

      const data = await gql<R>(query);
      const map = (k: Exclude<keyof R, "latest">) =>
        data[k].media.map((m) => mapAniMedia(m, undefined, lang));

      const seenLatest = new Set<number>();
      const latest: MediaItem[] = [];
      for (const entry of data.latest.airingSchedules) {
        const m = entry.media;
        if (!m || m.isAdult || seenLatest.has(m.id)) continue;
        seenLatest.add(m.id);
        latest.push(mapAniMedia(m, entry.episode, lang));
      }

      return {
        latest,
        airing: map("airing"),
        trending: map("trending"),
        popular: map("popular"),
        action: map("action"),
        horror: map("horror"),
        scifi: map("scifi"),
        drama: map("drama"),
        comedy: map("comedy"),
        top: map("top"),
      };
    },
    { persist: "local", swrMs: 1000 * 60 * 15 },
  );
}

export interface AnimeScheduleEntry {
  scheduleId: number;
  episode: number;
  airingAt: number;
  media: MediaItem;
}

/** Browser-direct AniList airing schedule for the upcoming 7–8 days (zero server calls). */
export async function fetchAnimeSchedule(lang: SiteLanguage = "en"): Promise<AnimeScheduleEntry[]> {
  return cachedAsync(
    `anilist:schedule:${lang}`,
    1000 * 60 * 10,
    async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const endSec = nowSec + 8 * 24 * 60 * 60;
      const scheduleQuery = `query ($page: Int, $perPage: Int, $start: Int, $end: Int) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, notYetAired: true, sort: TIME) {
            id
            episode
            airingAt
            media {
              ${MEDIA_FIELDS}
            }
          }
        }
      }`;

      type SchedulePageRes = {
        Page: {
          pageInfo: { hasNextPage: boolean };
          airingSchedules: {
            id: number;
            episode: number;
            airingAt: number;
            media: (AniMedia & { type?: string | null }) | null;
          }[];
        };
      };

      const collect: AnimeScheduleEntry[] = [];
      const seenIds = new Set<number>();

      const pushPage = (res: SchedulePageRes | null | undefined) => {
        for (const row of res?.Page?.airingSchedules ?? []) {
          const m = row.media;
          if (!m || m.isAdult || (m.type && m.type !== "ANIME")) continue;
          if (seenIds.has(row.id)) continue;
          seenIds.add(row.id);
          collect.push({
            scheduleId: row.id,
            episode: row.episode,
            airingAt: row.airingAt,
            media: mapAniMedia(m, row.episode > 1 ? row.episode - 1 : 0, lang),
          });
        }
      };

      const page1 = await gql<SchedulePageRes>(scheduleQuery, {
        page: 1,
        perPage: 50,
        start: nowSec - 60,
        end: endSec,
      });
      pushPage(page1);

      if (page1.Page.pageInfo.hasNextPage) {
        const [p2, p3] = await Promise.allSettled([
          gql<SchedulePageRes>(scheduleQuery, {
            page: 2,
            perPage: 50,
            start: nowSec - 60,
            end: endSec,
          }),
          gql<SchedulePageRes>(scheduleQuery, {
            page: 3,
            perPage: 50,
            start: nowSec - 60,
            end: endSec,
          }),
        ]);
        if (p2.status === "fulfilled") pushPage(p2.value);
        if (p3.status === "fulfilled") pushPage(p3.value);
      }

      collect.sort((a, b) => a.airingAt - b.airingAt || a.scheduleId - b.scheduleId);
      return collect;
    },
    { persist: "local", swrMs: 1000 * 60 * 5 },
  );
}

export type AnimeBrowseSort =
  "POPULARITY_DESC" | "TRENDING_DESC" | "START_DATE_DESC" | "SCORE_DESC" | "TITLE_ROMAJI";

export interface AnimeBrowsePage {
  items: MediaItem[];
  hasNextPage: boolean;
  currentPage: number;
  total: number;
}

export async function fetchAllAnimePage({
  page = 1,
  perPage = 36,
  sort = "POPULARITY_DESC",
  search,
  lang = "en",
}: {
  page?: number;
  perPage?: number;
  sort?: AnimeBrowseSort;
  search?: string;
  lang?: SiteLanguage;
}): Promise<AnimeBrowsePage> {
  const q = search?.trim() ?? "";
  return cachedAsync(
    `anilist:page:${lang}:${sort}:${page}:${perPage}:${q.toLowerCase()}`,
    1000 * 60 * 30,
    async () => {
      const data = await gql<{
        Page: {
          pageInfo: { hasNextPage: boolean; currentPage: number; total: number };
          media: AniMedia[];
        };
      }>(
        `query ($page: Int, $perPage: Int, $sort: [MediaSort], $search: String) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage currentPage total }
            media(type: ANIME, isAdult: false, sort: $sort, search: $search) {
              ${MEDIA_FIELDS}
            }
          }
        }`,
        {
          page,
          perPage,
          sort: q ? ["SEARCH_MATCH", sort] : [sort],
          ...(q ? { search: q } : {}),
        },
      );
      return {
        items: data.Page.media.map((m) => mapAniMedia(m, undefined, lang)),
        hasNextPage: data.Page.pageInfo.hasNextPage,
        currentPage: data.Page.pageInfo.currentPage,
        total: data.Page.pageInfo.total,
      };
    },
    { persist: "local", swrMs: 1000 * 60 * 15 },
  );
}

export async function searchAnime(search: string, lang: SiteLanguage = "en"): Promise<MediaItem[]> {
  return cachedAsync(
    `anilist:search:${lang}:${search.trim().toLowerCase()}`,
    1000 * 60 * 30,
    async () => {
      const data = await gql<{ Page: { media: AniMedia[] } }>(
        `query ($search: String) { Page(perPage: 36) { media(type: ANIME, isAdult: false, search: $search, sort: SEARCH_MATCH) { ${MEDIA_FIELDS} } } }`,
        { search },
      );
      return data.Page.media.map((m) => mapAniMedia(m, undefined, lang));
    },
    { persist: "local", swrMs: 1000 * 60 * 15 },
  );
}

interface AniRelationNode {
  id: number;
  idMal: number | null;
  isAdult?: boolean | null;
  type: string;
  title: { english: string | null; romaji: string | null };
  format: string | null;
  episodes: number | null;
  nextAiringEpisode?: { episode: number; airingAt: number } | null;
  status: string | null;
  seasonYear: number | null;
  coverImage: { large: string | null; medium?: string | null };
}

interface AniRelationEdge {
  relationType: string;
  node: AniRelationNode | null;
}

const SEASON_FORMATS = new Set(["TV", "TV_SHORT", "ONA", "OVA", "MOVIE", "SPECIAL"]);
const SEASON_RELATIONS = new Set([
  "PREQUEL",
  "SEQUEL",
  "PARENT",
  "SIDE_STORY",
  "ALTERNATIVE",
  "SPIN_OFF",
]);

function relationLabel(
  raw: string,
  format: string | null,
  status: string | null,
  lang: SiteLanguage = "en",
): string {
  if (status === "NOT_YET_RELEASED") {
    if (lang === "fr") return format === "MOVIE" ? "Film à venir" : "Saison à venir";
    return format === "MOVIE" ? "Upcoming Movie" : "Upcoming Season";
  }
  if (format === "MOVIE") return lang === "fr" ? "Film" : "Movie";
  if (format === "OVA" || format === "SPECIAL") return format;
  const clean = raw.replace(/_/g, " ").toLowerCase();
  if (lang !== "fr") return clean;
  switch (clean) {
    case "sequel":
      return "suite";
    case "prequel":
      return "préquelle";
    case "side story":
      return "histoire parallèle";
    case "spin off":
      return "dérivé";
    case "alternative":
      return "alternatif";
    default:
      return clean;
  }
}

async function collectSeasonRelations(
  rootId: number,
  initialEdges: AniRelationEdge[],
  lang: SiteLanguage = "en",
): Promise<MediaDetail["relations"]> {
  const seen = new Map<number, { node: AniRelationNode; relationType: string }>();
  const frontier: number[] = [];

  const recordEdge = (edge: AniRelationEdge) => {
    const node = edge.node;
    if (!node || node.type !== "ANIME" || node.isAdult) return;
    if (node.format && !SEASON_FORMATS.has(node.format)) return;
    if (!SEASON_RELATIONS.has(edge.relationType)) return;
    if (!seen.has(node.id)) {
      seen.set(node.id, { node, relationType: edge.relationType });
      if ((edge.relationType === "PREQUEL" || edge.relationType === "SEQUEL") && seen.size < 18) {
        frontier.push(node.id);
      }
    }
  };

  for (const edge of initialEdges) recordEdge(edge);

  // Follow up to 4 hops along prequel/sequel chain in parallel batches so multi-season franchises appear completely.
  const visited = new Set<number>([rootId]);
  for (let hop = 0; hop < 4 && frontier.length > 0 && seen.size < 18; hop++) {
    const batch = frontier.splice(0, 4).filter((nid) => !visited.has(nid));
    if (!batch.length) break;
    batch.forEach((nid) => visited.add(nid));
    try {
      const data = await gql<{
        Page: {
          media: {
            id: number;
            relations: { edges: AniRelationEdge[] };
          }[];
        };
      }>(
        `query ($ids: [Int]) {
          Page(perPage: 10) {
            media(id_in: $ids, type: ANIME) {
              id
              relations {
                edges {
                  relationType(version: 2)
                  node {
                    id idMal isAdult type
                    title { english romaji }
                    format episodes
                    nextAiringEpisode { episode airingAt }
                    status seasonYear
                    coverImage { large medium }
                  }
                }
              }
            }
          }
        }`,
        { ids: batch },
      );
      for (const item of data.Page.media) {
        for (const edge of item.relations.edges) recordEdge(edge);
      }
    } catch {
      break;
    }
  }

  return [...seen.values()]
    .filter(({ node }) => node.id !== rootId)
    .sort(
      (a, b) => (a.node.seasonYear ?? 9999) - (b.node.seasonYear ?? 9999) || a.node.id - b.node.id,
    )
    .map(({ node, relationType }) => {
      const epCount = airedCountFromNext(node.nextAiringEpisode, node.episodes);
      return {
        id: String(node.id),
        source: "anilist" as const,
        section: "anime" as const,
        mediaType: node.format === "MOVIE" ? ("movie" as const) : ("tv" as const),
        title: pickAniTitle(node.title),
        relationType: relationLabel(relationType, node.format, node.status, lang),
        status: node.status ? node.status.replace(/_/g, " ").toLowerCase() : null,
        format: node.format,
        year: node.seasonYear,
        episodesCount: epCount,
        poster: node.coverImage.large ?? node.coverImage.medium ?? null,
      };
    });
}

export async function fetchAnimeDetail(
  id: string,
  lang: SiteLanguage = "en",
): Promise<MediaDetail> {
  let nextAiringTtlCap: number | undefined;
  return cachedAsync(
    `anilist:detail:${lang}:${id}`,
    1000 * 60 * 30,
    async () => {
      type R = {
        Media: AniMedia & {
          airingSchedule?: { nodes?: { episode: number; airingAt: number }[] | null } | null;
          upcomingSchedule?: { nodes?: { episode: number; airingAt: number }[] | null } | null;
          streamingEpisodes: { title: string | null; thumbnail: string | null }[];
          externalLinks: { site: string; url: string; type: string | null }[] | null;
          relations: { edges: AniRelationEdge[] };
          characters: {
            edges: {
              role: string;
              node: { name: { full: string }; image: { medium: string | null } };
            }[];
          };
        };
      };
      const data = await gql<R>(
        `query ($id: Int) { Media(id: $id, type: ANIME) {
        ${MEDIA_FIELDS}
        airingSchedule(notYetAired: false, perPage: 50) { nodes { episode airingAt } }
        upcomingSchedule: airingSchedule(notYetAired: true, perPage: 25) { nodes { episode airingAt } }
        streamingEpisodes { title thumbnail }
        externalLinks { site url type }
        relations {
          edges {
            relationType(version: 2)
            node {
              id idMal isAdult type
              title { english romaji }
              format episodes
              nextAiringEpisode { episode airingAt }
              status seasonYear
              coverImage { large medium }
            }
          }
        }
        characters(perPage: 12, sort: [ROLE, RELEVANCE]) { edges { role node { name { full } image { medium } } } }
      } }`,
        { id: Number(id) },
      );
      const m = data.Media;
      const nowMs = Date.now();
      if (typeof m.nextAiringEpisode?.airingAt === "number") {
        const untilAiringMs = m.nextAiringEpisode.airingAt * 1000 - nowMs + 5000;
        if (untilAiringMs > 0) {
          nextAiringTtlCap = Math.max(15_000, Math.min(90_000, untilAiringMs));
        }
      }

      const base = mapAniMedia(m, undefined, lang);
      const streaming = m.streamingEpisodes ?? [];
      const airedFromNext = airedCountFromNext(m.nextAiringEpisode, 0) ?? 0;
      const scheduleMax = (m.airingSchedule?.nodes ?? []).reduce((max, n) => {
        if (typeof n?.airingAt === "number" && n.airingAt * 1000 <= nowMs && n.episode > max) {
          return n.episode;
        }
        return max;
      }, 0);
      const upcomingByEpisode = new Map<number, number>();
      for (const node of m.upcomingSchedule?.nodes ?? []) {
        if (node && typeof node.episode === "number" && typeof node.airingAt === "number") {
          upcomingByEpisode.set(node.episode, node.airingAt);
        }
      }
      if (m.nextAiringEpisode?.episode && m.nextAiringEpisode.airingAt) {
        upcomingByEpisode.set(m.nextAiringEpisode.episode, m.nextAiringEpisode.airingAt);
      }

      const total =
        Math.max(
          m.episodes ?? 0,
          airedFromNext,
          scheduleMax,
          streaming.length,
          base.mediaType === "movie" ? 1 : 0,
        ) || 12;

      const epWord = lang === "fr" ? "Épisode" : "Episode";
      const episodes = Array.from({ length: Math.min(total, 5000) }, (_, i) => {
        const epNum = i + 1;
        const se = streaming.find(
          (s) => s.title && new RegExp(`^Episode ${epNum}\\b`, "i").test(s.title),
        );
        const title = se?.title?.replace(/^Episode \d+\s*-\s*/i, "") || `${epWord} ${epNum}`;
        const upcomingAiringAt = upcomingByEpisode.get(epNum) ?? null;
        return {
          id: `${id}-${epNum}`,
          number: epNum,
          season: 1,
          title,
          thumbnail: se?.thumbnail ?? null,
          runtime: m.duration,
          ...(upcomingAiringAt ? { airingAt: upcomingAiringAt } : {}),
        };
      });

      const relations = await collectSeasonRelations(m.id, m.relations?.edges ?? [], lang);

      return {
        ...base,
        episodesCount: episodes.length,
        latestEpisode: Math.max(base.latestEpisode ?? 0, airedFromNext, scheduleMax) || null,
        episodes,
        ...(relations?.length ? { relations } : {}),
        watchLinks: (m.externalLinks ?? [])
          .filter((l) => l.type === "STREAMING")
          .map((l) => ({ site: l.site, url: l.url })),
        cast: m.characters.edges.map((e) => ({
          name: e.node.name.full,
          role: e.role.toLowerCase(),
          image: e.node.image.medium,
        })),
      };
    },
    {
      persist: "local",
      swrMs: 1000 * 60 * 15,
      dynamicTtlMs: (detail) => {
        const isReleasing =
          detail.status === "releasing" ||
          detail.status === "en cours" ||
          (detail.relations?.some((r) => r.status === "releasing") ?? false);
        if (isReleasing) {
          return nextAiringTtlCap ?? 1000 * 60 * 5;
        }
        return undefined;
      },
    },
  );
}
