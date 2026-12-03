import { itemKey, type MediaItem } from "@/lib/catalog/types";
import { playbackProgress } from "@/lib/player/progress";
import { watchlist } from "./store";

export type ExternalSyncProvider = "anilist" | "mal";

export interface ExternalSyncProfile {
  provider: ExternalSyncProvider;
  username: string;
  accessToken?: string;
  lastSyncedAt?: number;
}

export interface ExternalSyncResult {
  provider: ExternalSyncProvider;
  added: number;
  updated: number;
  pushed: number;
  syncedAt: number;
}

const SYNC_PROFILE_KEY = "shadow:external-sync:v1";
const ANILIST_GQL_ENDPOINT = "https://graphql.anilist.co";
const MAL_API_BASE = "https://api.myanimelist.net/v2";

interface AniListMediaNode {
  id: number;
  idMal?: number | null;
  title?: { english?: string | null; romaji?: string | null } | null;
  coverImage?: { extraLarge?: string | null; large?: string | null } | null;
  bannerImage?: string | null;
  seasonYear?: number | null;
  averageScore?: number | null;
  genres?: string[] | null;
  episodes?: number | null;
  format?: string | null;
}

interface AniListCollectionEntry {
  status?: string | null;
  progress?: number | null;
  updatedAt?: number | null;
  media?: AniListMediaNode | null;
}

export function loadExternalSyncProfile(): ExternalSyncProfile | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SYNC_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ExternalSyncProfile> | null;
    if (!parsed || (parsed.provider !== "anilist" && parsed.provider !== "mal")) return null;
    return {
      provider: parsed.provider,
      username: typeof parsed.username === "string" ? parsed.username : "",
      ...(typeof parsed.accessToken === "string" && parsed.accessToken
        ? { accessToken: parsed.accessToken }
        : {}),
      ...(typeof parsed.lastSyncedAt === "number" ? { lastSyncedAt: parsed.lastSyncedAt } : {}),
    };
  } catch {
    return null;
  }
}

export function saveExternalSyncProfile(profile: ExternalSyncProfile | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!profile) {
      window.localStorage.removeItem(SYNC_PROFILE_KEY);
    } else {
      window.localStorage.setItem(SYNC_PROFILE_KEY, JSON.stringify(profile));
    }
  } catch {
    /* ignore storage write errors */
  }
}

function toShadowAnimeItem(media: AniListMediaNode): MediaItem {
  const id = String(media.id);
  const title = media.title?.english || media.title?.romaji || `Anime #${id}`;
  const poster = media.coverImage?.large || media.coverImage?.extraLarge || null;
  const posterHd = media.coverImage?.extraLarge || media.coverImage?.large || poster;
  return {
    key: itemKey("anilist", id),
    id,
    source: "anilist",
    section: "anime",
    title,
    poster,
    posterHd,
    backdrop: media.bannerImage || posterHd,
    year: media.seasonYear ?? null,
    rating: media.averageScore ? Number((media.averageScore / 10).toFixed(1)) : null,
    genres: Array.isArray(media.genres) ? media.genres : [],
    description: "",
    mediaType: media.format === "MOVIE" ? "movie" : "tv",
    language: "ja",
  };
}

function mergeImportedAnimeEntry(
  item: MediaItem,
  progressEp: number,
  remoteUpdatedAtSec?: number | null,
): { added: boolean; updated: boolean } {
  const alreadySaved = watchlist.has(item.key);
  if (!alreadySaved) {
    watchlist.add(item);
  }

  let updatedProgress = false;
  if (Number.isFinite(progressEp) && progressEp > 0) {
    const existingLast = playbackProgress.getLastWatched(item.source, item.id);
    const remoteMs = remoteUpdatedAtSec ? remoteUpdatedAtSec * 1000 : 0;
    const localIsAheadOrNewer =
      existingLast &&
      (existingLast.episode > progressEp ||
        (remoteMs > 0 && existingLast.updatedAt > remoteMs && existingLast.episode >= progressEp));
    if (!localIsAheadOrNewer && (!existingLast || existingLast.episode < progressEp)) {
      playbackProgress.save({
        source: item.source,
        id: item.id,
        season: 1,
        episode: Math.max(1, Math.floor(progressEp)),
        currentTime: 0,
        item,
      });
      updatedProgress = true;
    }
  }

  return { added: !alreadySaved, updated: updatedProgress };
}

async function anilistRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  accessToken?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (accessToken?.trim()) {
    headers["Authorization"] = `Bearer ${accessToken.trim()}`;
  }

  const res = await fetch(ANILIST_GQL_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`AniList sync failed (${res.status})`);
  }
  const payload = (await res.json()) as { data?: T; errors?: { message?: string }[] };
  if (payload.errors?.length) {
    throw new Error(payload.errors[0]?.message || "AniList GraphQL error");
  }
  if (!payload.data) {
    throw new Error("AniList returned an empty response");
  }
  return payload.data;
}

export async function importFromAniList(opts: {
  username?: string;
  accessToken?: string;
}): Promise<ExternalSyncResult> {
  const cleanUser = opts.username?.trim() || "";
  const token = opts.accessToken?.trim() || "";
  if (!cleanUser && !token) {
    throw new Error("Enter an AniList username or OAuth token.");
  }

  let resolvedUser = cleanUser;
  if (!resolvedUser && token) {
    const viewerData = await anilistRequest<{ Viewer?: { name?: string | null } | null }>(
      `query { Viewer { name } }`,
      {},
      token,
    );
    resolvedUser = viewerData.Viewer?.name?.trim() || "";
    if (!resolvedUser) {
      throw new Error("Unable to resolve AniList account from token.");
    }
  }

  const query = `
    query ($userName: String) {
      MediaListCollection(userName: $userName, type: ANIME) {
        lists {
          status
          entries {
            status
            progress
            updatedAt
            media {
              id
              idMal
              title { english romaji }
              coverImage { extraLarge large }
              bannerImage
              seasonYear
              averageScore
              genres
              episodes
              format
            }
          }
        }
      }
    }
  `;

  const data = await anilistRequest<{
    MediaListCollection?: {
      lists?: { status?: string; entries?: AniListCollectionEntry[] }[];
    } | null;
  }>(query, { userName: resolvedUser }, token || undefined);

  const lists = data.MediaListCollection?.lists ?? [];
  let added = 0;
  let updated = 0;

  for (const list of lists) {
    for (const entry of list.entries ?? []) {
      if (!entry.media?.id) continue;
      const item = toShadowAnimeItem(entry.media);
      const res = mergeImportedAnimeEntry(item, entry.progress ?? 0, entry.updatedAt);
      if (res.added) added += 1;
      if (res.updated) updated += 1;
    }
  }

  const syncedAt = Date.now();
  saveExternalSyncProfile({
    provider: "anilist",
    username: resolvedUser,
    ...(token ? { accessToken: token } : {}),
    lastSyncedAt: syncedAt,
  });

  return { provider: "anilist", added, updated, pushed: 0, syncedAt };
}

export async function pushProgressToAniList(opts: {
  username?: string;
  accessToken: string;
}): Promise<ExternalSyncResult> {
  const token = opts.accessToken.trim();
  if (!token) {
    throw new Error("An AniList OAuth token is required to push local progress.");
  }

  const savedAnime = watchlist
    .snapshot()
    .map((e) => e.item)
    .filter((item) => item.source === "anilist" && /^\d+$/.test(item.id));
  const lastMap = playbackProgress.getLastMapSnapshot();

  const mutation = `
    mutation ($mediaId: Int, $status: MediaListStatus, $progress: Int) {
      SaveMediaListEntry(mediaId: $mediaId, status: $status, progress: $progress) {
        id
        status
        progress
      }
    }
  `;

  let pushed = 0;
  for (const item of savedAnime.slice(0, 25)) {
    const mediaId = Number(item.id);
    const last = lastMap[`anilist:${item.id}`];
    const progress = last?.episode ? Math.max(0, Math.floor(last.episode)) : 0;
    const status = progress > 0 ? "CURRENT" : "PLANNING";
    await anilistRequest(mutation, { mediaId, status, progress }, token);
    pushed += 1;
  }

  const syncedAt = Date.now();
  const prev = loadExternalSyncProfile();
  saveExternalSyncProfile({
    provider: "anilist",
    username: opts.username?.trim() || prev?.username || "",
    accessToken: token,
    lastSyncedAt: syncedAt,
  });

  return { provider: "anilist", added: 0, updated: 0, pushed, syncedAt };
}

async function resolveAniListByMalIds(malIds: number[]): Promise<Map<number, AniListMediaNode>> {
  const unique = Array.from(new Set(malIds.filter((n) => Number.isFinite(n) && n > 0)));
  const map = new Map<number, AniListMediaNode>();
  if (unique.length === 0) return map;

  const query = `
    query ($ids: [Int]) {
      Page(page: 1, perPage: 50) {
        media(idMal_in: $ids, type: ANIME) {
          id
          idMal
          title { english romaji }
          coverImage { extraLarge large }
          bannerImage
          seasonYear
          averageScore
          genres
          episodes
          format
        }
      }
    }
  `;

  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const data = await anilistRequest<{
      Page?: { media?: AniListMediaNode[] };
    }>(query, { ids: chunk });
    for (const media of data.Page?.media ?? []) {
      if (media.idMal) map.set(media.idMal, media);
    }
  }
  return map;
}

export async function importFromMyAnimeList(opts: {
  username?: string;
  accessToken?: string;
}): Promise<ExternalSyncResult> {
  const cleanUser = opts.username?.trim() || "";
  const token = opts.accessToken?.trim() || "";
  if (!cleanUser && !token) {
    throw new Error("Enter a MyAnimeList username or OAuth token.");
  }

  const malItems: {
    malId: number;
    title: string;
    poster: string | null;
    progress: number;
    episodes: number | null;
    mediaType?: string | null;
  }[] = [];

  if (token) {
    const res = await fetch(
      `${MAL_API_BASE}/users/@me/animelist?fields=list_status,num_episodes,media_type&limit=100`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      },
    );
    if (!res.ok) throw new Error(`MyAnimeList request failed (${res.status})`);
    const json = (await res.json()) as {
      data?: {
        node?: {
          id?: number;
          title?: string;
          main_picture?: { large?: string; medium?: string };
          num_episodes?: number;
          media_type?: string;
        };
        list_status?: { num_episodes_watched?: number };
      }[];
    };
    for (const row of json.data ?? []) {
      if (!row.node?.id) continue;
      malItems.push({
        malId: row.node.id,
        title: row.node.title || `MAL #${row.node.id}`,
        poster: row.node.main_picture?.large || row.node.main_picture?.medium || null,
        progress: row.list_status?.num_episodes_watched ?? 0,
        episodes: row.node.num_episodes ?? null,
        mediaType: row.node.media_type ?? null,
      });
    }
  } else {
    const res = await fetch(
      `https://api.jikan.moe/v4/users/${encodeURIComponent(cleanUser)}/animelist`,
    );
    if (!res.ok) {
      throw new Error(
        `MyAnimeList lookup failed (${res.status}). Provide an OAuth token if list is private.`,
      );
    }
    const json = (await res.json()) as {
      data?: {
        anime?: {
          mal_id?: number;
          title?: string;
          images?: { jpg?: { large_image_url?: string; image_url?: string } };
          episodes?: number;
          type?: string;
        };
        episodes_watched?: number;
      }[];
    };
    for (const row of json.data ?? []) {
      if (!row.anime?.mal_id) continue;
      malItems.push({
        malId: row.anime.mal_id,
        title: row.anime.title || `MAL #${row.anime.mal_id}`,
        poster: row.anime.images?.jpg?.large_image_url || row.anime.images?.jpg?.image_url || null,
        progress: row.episodes_watched ?? 0,
        episodes: row.anime.episodes ?? null,
        mediaType: row.anime.type ?? null,
      });
    }
  }

  const resolvedMap = await resolveAniListByMalIds(malItems.map((m) => m.malId)).catch(
    () => new Map<number, AniListMediaNode>(),
  );

  let added = 0;
  let updated = 0;
  for (const entry of malItems) {
    const ani = resolvedMap.get(entry.malId);
    if (!ani?.id) continue;
    const item = toShadowAnimeItem(ani);
    const merged = mergeImportedAnimeEntry(item, entry.progress, null);
    if (merged.added) added += 1;
    if (merged.updated) updated += 1;
  }

  const syncedAt = Date.now();
  saveExternalSyncProfile({
    provider: "mal",
    username: cleanUser,
    ...(token ? { accessToken: token } : {}),
    lastSyncedAt: syncedAt,
  });

  return { provider: "mal", added, updated, pushed: 0, syncedAt };
}

export async function pushProgressToMyAnimeList(opts: {
  username?: string;
  accessToken: string;
}): Promise<ExternalSyncResult> {
  const token = opts.accessToken.trim();
  if (!token) {
    throw new Error("A MyAnimeList OAuth token is required to push local progress.");
  }

  const savedAnime = watchlist
    .snapshot()
    .map((e) => e.item)
    .filter((item) => item.source === "anilist" && /^\d+$/.test(item.id))
    .slice(0, 25);

  const ids = savedAnime.map((i) => Number(i.id));
  const idToMal = new Map<number, number>();
  if (ids.length > 0) {
    const data = await anilistRequest<{
      Page?: { media?: { id: number; idMal?: number | null }[] };
    }>(
      `query ($ids: [Int]) { Page(page: 1, perPage: 50) { media(id_in: $ids, type: ANIME) { id idMal } } }`,
      { ids },
    );
    for (const m of data.Page?.media ?? []) {
      if (m.idMal) idToMal.set(m.id, m.idMal);
    }
  }

  const lastMap = playbackProgress.getLastMapSnapshot();
  let pushed = 0;

  for (const item of savedAnime) {
    const malId = idToMal.get(Number(item.id));
    if (!malId) continue;
    const last = lastMap[`anilist:${item.id}`];
    const watched = last?.episode ? Math.max(0, Math.floor(last.episode)) : 0;
    const body = new URLSearchParams({
      status: watched > 0 ? "watching" : "plan_to_watch",
      num_watched_episodes: String(watched),
    });
    const res = await fetch(`${MAL_API_BASE}/anime/${malId}/my_list_status`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new Error(`MyAnimeList update failed (${res.status})`);
    }
    pushed += 1;
  }

  const syncedAt = Date.now();
  const prev = loadExternalSyncProfile();
  saveExternalSyncProfile({
    provider: "mal",
    username: opts.username?.trim() || prev?.username || "",
    accessToken: token,
    lastSyncedAt: syncedAt,
  });

  return { provider: "mal", added: 0, updated: 0, pushed, syncedAt };
}
