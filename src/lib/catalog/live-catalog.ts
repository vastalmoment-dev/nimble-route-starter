import {
  fetchCinemetaCatalog,
  fetchCinemetaMeta,
  mapCinemetaItem,
  type CinemetaMeta,
} from "./cinemeta";
import { loadFallbackCatalog } from "./fallback";
import { buildShelves, dedupe, interleave, pickFeatured } from "./shelves";
import { fetchLiveAiringShows } from "./tvmaze";
import type { MediaItem, SectionCatalog, SectionId } from "./types";

export const NON_ANIME_SECTIONS = [
  "k-dramas",
  "hollywood",
  "bollywood",
  "tollywood",
  "nollywood",
  "cartoons",
] as const;
export type NonAnimeSection = (typeof NON_ANIME_SECTIONS)[number];
export type CatalogLang = "en" | "fr";

interface CuratedEntry {
  type: "movie" | "series";
  imdbId: string;
}

const PINNED_CARTOONS: CuratedEntry[] = [
  // Miraculous franchise (EN & FR)
  { type: "series", imdbId: "tt2580046" }, // Miraculous: Tales of Ladybug & Cat Noir
  { type: "movie", imdbId: "tt10364034" }, // Miraculous: Ladybug & Cat Noir, the Movie (2023)
  { type: "movie", imdbId: "tt29259099" }, // Miraculous World: Paris
  { type: "movie", imdbId: "tt13701202" }, // Miraculous World: London
  // The Bad Guys franchise
  { type: "movie", imdbId: "tt8115900" }, // The Bad Guys (2022)
  { type: "movie", imdbId: "tt30017619" }, // The Bad Guys 2 (2025)
  { type: "movie", imdbId: "tt33130902" }, // The Bad Guys: Haunted Heist (2024)
  { type: "movie", imdbId: "tt28863512" }, // The Bad Guys: A Very Bad Holiday (2023)
  // The Boss Baby franchise (movies + full episode series)
  { type: "movie", imdbId: "tt3874544" }, // The Boss Baby (2017)
  { type: "movie", imdbId: "tt6932874" }, // The Boss Baby: Family Business (2021)
  { type: "series", imdbId: "tt7741824" }, // The Boss Baby: Back in Business
  { type: "series", imdbId: "tt19361940" }, // The Boss Baby: Back in the Crib
  // Teenage Mutant Ninja Turtles franchise (series + movies)
  { type: "series", imdbId: "tt1877889" }, // TMNT (2012)
  { type: "series", imdbId: "tt0131613" }, // TMNT (1987)
  { type: "series", imdbId: "tt0318913" }, // TMNT (2003)
  { type: "series", imdbId: "tt28521741" }, // Tales of the TMNT (2024)
  { type: "series", imdbId: "tt6601082" }, // Rise of the TMNT (2018)
  { type: "movie", imdbId: "tt8589698" }, // TMNT: Mutant Mayhem (2023)
  { type: "movie", imdbId: "tt1291150" }, // TMNT (2014)
  { type: "movie", imdbId: "tt0100758" }, // TMNT (1990)
];

const EXTRA_CARTOONS: CuratedEntry[] = [
  { type: "movie", imdbId: "tt9362722" }, // Spider-Man: Across the Spider-Verse
  { type: "movie", imdbId: "tt4633694" }, // Spider-Man: Into the Spider-Verse
  { type: "movie", imdbId: "tt22022452" }, // Inside Out 2
  { type: "movie", imdbId: "tt29623480" }, // The Wild Robot
  { type: "movie", imdbId: "tt7510222" }, // Despicable Me 4
  { type: "movie", imdbId: "tt13622970" }, // Moana 2
  { type: "movie", imdbId: "tt21692408" }, // Kung Fu Panda 4
  { type: "movie", imdbId: "tt4729430" }, // Klaus
  { type: "movie", imdbId: "tt2096673" }, // Inside Out
  { type: "series", imdbId: "tt0417299" }, // Avatar: The Last Airbender
  { type: "series", imdbId: "tt11126994" }, // Arcane
  { type: "series", imdbId: "tt6741278" }, // Invincible
  { type: "series", imdbId: "tt1865718" }, // Gravity Falls
  { type: "series", imdbId: "tt7678620" }, // Bluey
  { type: "series", imdbId: "tt2861424" }, // Rick and Morty
  { type: "series", imdbId: "tt0206512" }, // SpongeBob SquarePants
];

const CURATED_HOLLYWOOD_ENGLISH: CuratedEntry[] = [
  { type: "movie", imdbId: "tt15239678" }, // Dune: Part Two
  { type: "movie", imdbId: "tt6263850" }, // Deadpool & Wolverine
  { type: "movie", imdbId: "tt15398776" }, // Oppenheimer
  { type: "movie", imdbId: "tt18412256" }, // Alien: Romulus
  { type: "movie", imdbId: "tt1684562" }, // The Fall Guy
  { type: "movie", imdbId: "tt9218128" }, // Gladiator II
  { type: "movie", imdbId: "tt0816692" }, // Interstellar
  { type: "movie", imdbId: "tt1375666" }, // Inception
  { type: "movie", imdbId: "tt0468569" }, // The Dark Knight
  { type: "movie", imdbId: "tt1745960" }, // Top Gun: Maverick
  { type: "series", imdbId: "tt0903747" }, // Breaking Bad
  { type: "series", imdbId: "tt3581920" }, // The Last of Us
  { type: "series", imdbId: "tt4574334" }, // Stranger Things
  { type: "series", imdbId: "tt11198330" }, // House of the Dragon
];

const CURATED_FRENCH_MOVIES: CuratedEntry[] = [
  { type: "movie", imdbId: "tt1675434" }, // Intouchables
  { type: "movie", imdbId: "tt30795948" }, // Un p'tit truc en plus
  { type: "movie", imdbId: "tt9115752" }, // Chasse gardée
  { type: "movie", imdbId: "tt26446278" }, // Le Comte de Monte-Cristo (2024)
  { type: "movie", imdbId: "tt17009710" }, // Anatomie d'une chute
  { type: "movie", imdbId: "tt13964390" }, // Sous la Seine (Under Paris)
  { type: "movie", imdbId: "tt27490099" }, // L'Amour ouf
  { type: "movie", imdbId: "tt0211915" }, // Amélie
  { type: "movie", imdbId: "tt8613070" }, // Portrait de la jeune fille en feu
  { type: "movie", imdbId: "tt10199590" }, // Les Misérables
  { type: "movie", imdbId: "tt12672536" }, // Les Trois Mousquetaires : D'Artagnan
  { type: "movie", imdbId: "tt12672620" }, // Les Trois Mousquetaires : Milady
  { type: "movie", imdbId: "tt0113247" }, // La Haine
  { type: "movie", imdbId: "tt2800240" }, // Qu'est-ce qu'on a fait au Bon Dieu ?
  { type: "movie", imdbId: "tt0250223" }, // Astérix & Obélix : Mission Cléopâtre
  { type: "movie", imdbId: "tt1064932" }, // Bienvenue chez les Ch'tis
  { type: "movie", imdbId: "tt1793931" }, // Les Tuche
  { type: "movie", imdbId: "tt16606592" }, // Le Règne animal
  { type: "movie", imdbId: "tt10404944" }, // BAC Nord
  { type: "movie", imdbId: "tt10456740" }, // Balle perdue
  { type: "movie", imdbId: "tt7458762" }, // Le Chant du Loup
  { type: "movie", imdbId: "tt0152930" }, // Taxi
  { type: "series", imdbId: "tt2531336" }, // Lupin
  { type: "series", imdbId: "tt4277922" }, // Dix pour cent (Call My Agent!)
];

const FRENCH_LOCALIZED_TITLES: Record<string, string> = {
  tt9115752: "Chasse gardée",
  tt30795948: "Un p'tit truc en plus",
  tt26446278: "Le Comte de Monte-Cristo",
  tt13964390: "Sous la Seine",
  tt17009710: "Anatomie d'une chute",
  tt27490099: "L'Amour ouf",
  tt12672536: "Les Trois Mousquetaires : D'Artagnan",
  tt12672620: "Les Trois Mousquetaires : Milady",
  tt0211915: "Le Fabuleux Destin d'Amélie Poulain",
  tt8613070: "Portrait de la jeune fille en feu",
  tt2800240: "Qu'est-ce qu'on a fait au Bon Dieu ?",
  tt0250223: "Astérix & Obélix : Mission Cléopâtre",
  tt1064932: "Bienvenue chez les Ch'tis",
  tt16606592: "Le Règne animal",
  tt10456740: "Balle perdue",
  tt7458762: "Le Chant du Loup",
  tt4277922: "Dix pour cent",
  tt22022452: "Vice-Versa 2",
  tt2096673: "Vice-Versa",
  tt13622970: "Vaiana 2",
  tt29623480: "Le Robot sauvage",
  tt7510222: "Moi, moche et méchant 4",
  tt2294629: "La Reine des Neiges",
  tt0110357: "Le Roi Lion",
  tt0266543: "Le Monde de Nemo",
  tt0317705: "Les Indestructibles",
  tt8115900: "Les Bad Guys",
  tt30017619: "Les Bad Guys 2",
  tt3874544: "Baby Boss",
  tt6932874: "Baby Boss 2 : Une affaire de famille",
  tt15239678: "Dune : Deuxième Partie",
};

function localizeFrenchMovieItem(item: MediaItem, lang: CatalogLang): MediaItem {
  const imdbId = item.imdbId;
  if (!imdbId) return item;
  const frTitle = FRENCH_LOCALIZED_TITLES[imdbId];
  if (!frTitle) return item;
  const mergedSynonyms = Array.from(
    new Set([frTitle, item.title, item.englishTitle, ...(item.synonyms ?? [])].filter(Boolean)),
  ) as string[];
  if (lang === "fr") {
    return {
      ...item,
      title: frTitle,
      englishTitle: item.englishTitle ?? item.title,
      synonyms: mergedSynonyms,
    };
  }
  return {
    ...item,
    synonyms: mergedSynonyms,
  };
}

const MIRACULOUS_EN_TITLES: Record<string, string> = {
  tt2580046: "Miraculous: Tales of Ladybug & Cat Noir",
  tt10364034: "Miraculous: Ladybug & Cat Noir, the Movie",
  tt29259099: "Miraculous World: Paris, Tales of Shadybug and Claw Noir",
  tt13701202: "Miraculous World: London, at the Edge of Time",
};

const MIRACULOUS_FR_TITLES: Record<string, string> = {
  tt2580046: "Miraculous : Les Aventures de Ladybug et Chat Noir",
  tt10364034: "Miraculous, le film",
  tt29259099: "Miraculous World : Paris, les aventures de Toxinelle et Griffe Noire",
  tt13701202: "Miraculous World : Londres, la course contre le temps",
};

const FRENCH_ONLY_CARTOON_IDS = new Set([
  "tt1807824", // Wakfu
  "tt0417311", // Code Lyoko
  "tt26915336", // Mars Express
  "tt1816518", // Ernest & Celestine
  "tt8001346", // Asterix: The Secret of the Magic Potion
  "tt1754656", // The Little Prince
]);

function normalizeMiraculousItem(item: MediaItem, lang: CatalogLang): MediaItem {
  const imdbId = item.imdbId;
  if (!imdbId || !(imdbId in MIRACULOUS_EN_TITLES)) return item;
  if (lang === "fr") {
    return {
      ...item,
      title: MIRACULOUS_FR_TITLES[imdbId] ?? item.title,
      language: "Français",
    };
  }
  return {
    ...item,
    title: MIRACULOUS_EN_TITLES[imdbId] ?? item.title,
    language: "English",
  };
}

const CURATED_FRENCH_CARTOONS: CuratedEntry[] = [
  { type: "series", imdbId: "tt2580046" }, // Miraculous : Les Aventures de Ladybug et Chat Noir (VF)
  { type: "movie", imdbId: "tt10364034" }, // Miraculous, le film (VF)
  { type: "movie", imdbId: "tt29259099" }, // Miraculous World : Paris (VF)
  { type: "movie", imdbId: "tt13701202" }, // Miraculous World : Londres (VF)
  { type: "series", imdbId: "tt11126994" }, // Arcane
  { type: "series", imdbId: "tt1807824" }, // Wakfu
  { type: "series", imdbId: "tt0417311" }, // Code Lyoko
  { type: "movie", imdbId: "tt26915336" }, // Mars Express
  { type: "movie", imdbId: "tt1816518" }, // Ernest & Celestine
  { type: "movie", imdbId: "tt8001346" }, // Asterix: The Secret of the Magic Potion
  { type: "movie", imdbId: "tt1754656" }, // The Little Prince
];

const CURATED_BOLLYWOOD: CuratedEntry[] = [
  { type: "movie", imdbId: "tt15354916" }, // Jawan
  { type: "movie", imdbId: "tt12844910" }, // Pathaan
  { type: "movie", imdbId: "tt13751694" }, // Animal
  { type: "movie", imdbId: "tt27510174" }, // Stree 2
  { type: "movie", imdbId: "tt27922706" }, // Chhaava
  { type: "movie", imdbId: "tt26233598" }, // Bhool Bhulaiyaa 3
  { type: "movie", imdbId: "tt1187043" }, // 3 Idiots
  { type: "movie", imdbId: "tt5074352" }, // Dangal
  { type: "movie", imdbId: "tt2338151" }, // PK
  { type: "movie", imdbId: "tt4430212" }, // Drishyam
  { type: "movie", imdbId: "tt3863552" }, // Bajrangi Bhaijaan
  { type: "movie", imdbId: "tt1562872" }, // Zindagi Na Milegi Dobara
  { type: "series", imdbId: "tt6077448" }, // Sacred Games
  { type: "series", imdbId: "tt6473300" }, // Mirzapur
  { type: "series", imdbId: "tt12004706" }, // Panchayat
  { type: "series", imdbId: "tt9544034" }, // The Family Man
  { type: "series", imdbId: "tt15477488" }, // Farzi
];

const CURATED_TOLLYWOOD: CuratedEntry[] = [
  { type: "movie", imdbId: "tt8178634" }, // RRR
  { type: "movie", imdbId: "tt16539454" }, // Pushpa 2: The Rule
  { type: "movie", imdbId: "tt9389998" }, // Pushpa: The Rise
  { type: "movie", imdbId: "tt12735488" }, // Kalki 2898 AD
  { type: "movie", imdbId: "tt13927994" }, // Salaar: Part 1
  { type: "movie", imdbId: "tt11821912" }, // Devara: Part 1
  { type: "movie", imdbId: "tt2631186" }, // Baahubali: The Beginning
  { type: "movie", imdbId: "tt4849438" }, // Baahubali 2: The Conclusion
  { type: "movie", imdbId: "tt15433956" }, // Hanu-Man
  { type: "movie", imdbId: "tt2258337" }, // Eega
  { type: "movie", imdbId: "tt1447500" }, // Magadheera
  { type: "movie", imdbId: "tt6792200" }, // Rangasthalam
  { type: "movie", imdbId: "tt10378506" }, // Ala Vaikunthapurramuloo
  { type: "movie", imdbId: "tt29439114" }, // Hi Nanna
  { type: "movie", imdbId: "tt20850406" }, // Sita Ramam
  { type: "movie", imdbId: "tt23865918" }, // Peddi
  { type: "series", imdbId: "tt19868374" }, // Dhootha
  { type: "series", imdbId: "tt15471900" }, // Rana Naidu
  { type: "series", imdbId: "tt27412343" }, // Saving the Tigers
];

const CURATED_NOLLYWOOD: CuratedEntry[] = [
  { type: "movie", imdbId: "tt34573436" }, // Everybody Loves Jenifa
  { type: "movie", imdbId: "tt33255000" }, // Lisabi: The Uprising
  { type: "movie", imdbId: "tt24083908" }, // The Black Book
  { type: "movie", imdbId: "tt28546464" }, // Jagun Jagun
  { type: "movie", imdbId: "tt21432050" }, // Anikulapo
  { type: "movie", imdbId: "tt19704612" }, // Gangs of Lagos
  { type: "movie", imdbId: "tt29769154" }, // A Tribe Called Judah
  { type: "movie", imdbId: "tt19704920" }, // Brotherhood
  { type: "movie", imdbId: "tt23635786" }, // Battle on Buka Street
  { type: "movie", imdbId: "tt21874950" }, // Adire
  { type: "movie", imdbId: "tt25830860" }, // A Sunday Affair
  { type: "movie", imdbId: "tt29193979" }, // Over the Bridge
  { type: "movie", imdbId: "tt29953830" }, // A Green Fever
  { type: "movie", imdbId: "tt8329618" }, // King of Boys
  { type: "movie", imdbId: "tt5978822" }, // The Wedding Party
  { type: "movie", imdbId: "tt11481312" }, // Citation
  { type: "movie", imdbId: "tt9725830" }, // Oloture
  { type: "movie", imdbId: "tt23728818" }, // Ijakumo
  { type: "movie", imdbId: "tt11005162" }, // Elevator Baby
  { type: "movie", imdbId: "tt12539758" }, // Living in Bondage: Breaking Free
  { type: "movie", imdbId: "tt10327136" }, // Mokalik
  { type: "movie", imdbId: "tt9652322" }, // Chief Daddy
  { type: "series", imdbId: "tt19398068" }, // Blood Sisters
  { type: "series", imdbId: "tt22099034" }, // Shanty Town
];

const CURATED_KDRAMAS: CuratedEntry[] = [
  { type: "series", imdbId: "tt10919420" }, // Squid Game
  { type: "series", imdbId: "tt14169960" }, // All of Us Are Dead
  { type: "series", imdbId: "tt6611916" }, // Kingdom
  { type: "series", imdbId: "tt11612120" }, // Sweet Home
  { type: "series", imdbId: "tt21344706" }, // The Glory
  { type: "series", imdbId: "tt27668559" }, // Queen of Tears
  { type: "series", imdbId: "tt10850932" }, // Crash Landing on You
  { type: "series", imdbId: "tt5994364" }, // Goblin
  { type: "series", imdbId: "tt13433812" }, // Vincenzo
  { type: "series", imdbId: "tt24640580" }, // Moving
  { type: "series", imdbId: "tt20234568" }, // Weak Hero Class 1
  { type: "series", imdbId: "tt12940504" }, // My Name
  { type: "series", imdbId: "tt14819828" }, // Business Proposal
  { type: "series", imdbId: "tt20869502" }, // Extraordinary Attorney Woo
  { type: "movie", imdbId: "tt5700672" }, // Train to Busan
];

const CACHE_FRESH_MS = 1000 * 60 * 2;
const CACHE_STALE_MS = 1000 * 60 * 10;
const HYDRATE_BATCH_SIZE = 6;
const sectionCache = new Map<string, { ts: number; catalog: SectionCatalog }>();
const inflight = new Map<string, Promise<SectionCatalog>>();

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function hydrateEntries(
  entries: CuratedEntry[],
  section: SectionId,
  limit = 24,
): Promise<MediaItem[]> {
  const unique: CuratedEntry[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.imdbId)) continue;
    seen.add(e.imdbId);
    unique.push(e);
    if (unique.length >= limit) break;
  }

  const items: MediaItem[] = [];
  for (let start = 0; start < unique.length; start += HYDRATE_BATCH_SIZE) {
    const batch = unique.slice(start, start + HYDRATE_BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map(async (e, offset) => {
        const meta = await fetchCinemetaMeta(e.type, e.imdbId);
        if (!meta) return null;
        const item = mapCinemetaItem(meta, section);
        if (!item) return null;
        return {
          ...item,
          popularity: item.popularity ?? 10_000 - (start + offset) * 50,
        };
      }),
    );
    for (const r of settled) {
      if (r.status === "fulfilled" && r.value) items.push(r.value);
    }
  }
  return items;
}

async function fetchWikidataImdbReleases(
  kind: "bollywood" | "tollywood" | "nollywood" | "k-dramas" | "french",
): Promise<CuratedEntry[]> {
  const currentYear = new Date().getFullYear();
  const minYear = currentYear - 2;
  const sparql =
    kind === "bollywood"
      ? `SELECT DISTINCT ?imdb ?date WHERE { ?item wdt:P31 wd:Q11424; wdt:P364 wd:Q1568; wdt:P345 ?imdb; wdt:P577 ?date. FILTER(YEAR(?date) >= ${minYear} && YEAR(?date) <= ${currentYear + 1}) } ORDER BY DESC(?date) LIMIT 18`
      : kind === "tollywood"
        ? `SELECT DISTINCT ?imdb ?date WHERE { ?item wdt:P31 wd:Q11424; wdt:P364 wd:Q8097; wdt:P345 ?imdb; wdt:P577 ?date. FILTER(YEAR(?date) >= ${minYear - 1} && YEAR(?date) <= ${currentYear + 1}) } ORDER BY DESC(?date) LIMIT 18`
        : kind === "nollywood"
          ? `SELECT DISTINCT ?imdb ?date WHERE { ?item wdt:P31 wd:Q11424; wdt:P495 wd:Q1033; wdt:P345 ?imdb; wdt:P577 ?date. FILTER(YEAR(?date) >= ${minYear - 2} && YEAR(?date) <= ${currentYear + 1}) } ORDER BY DESC(?date) LIMIT 24`
          : kind === "french"
            ? `SELECT DISTINCT ?imdb ?date WHERE { ?item wdt:P31 wd:Q11424; wdt:P364 wd:Q150; wdt:P345 ?imdb; wdt:P577 ?date. FILTER(YEAR(?date) >= ${minYear} && YEAR(?date) <= ${currentYear + 1}) } ORDER BY DESC(?date) LIMIT 18`
            : `SELECT DISTINCT ?imdb ?date WHERE { ?item wdt:P31 wd:Q5398426; wdt:P495 wd:Q884; wdt:P345 ?imdb; wdt:P580 ?date. FILTER(YEAR(?date) >= ${minYear} && YEAR(?date) <= ${currentYear + 1}) } ORDER BY DESC(?date) LIMIT 18`;

  try {
    const headers: Record<string, string> = {
      Accept: "application/sparql-results+json",
    };
    if (typeof window === "undefined") {
      headers["User-Agent"] = "ShadowStreamingCatalog/1.0 (https://shadow.app)";
    }
    const res = await fetchWithTimeout(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
      { headers },
      5000,
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      results?: { bindings?: { imdb?: { value?: string } }[] };
    };
    const type: "movie" | "series" = kind === "k-dramas" ? "series" : "movie";
    const out: CuratedEntry[] = [];
    for (const b of json.results?.bindings ?? []) {
      const imdb = b.imdb?.value;
      if (imdb && /^tt\d{5,10}$/.test(imdb)) out.push({ type, imdbId: imdb });
    }
    return out;
  } catch {
    return [];
  }
}

function mapMetas(
  metas: CinemetaMeta[],
  section: SectionId,
  opts?: { filter?: (m: CinemetaMeta) => boolean },
): MediaItem[] {
  const out: MediaItem[] = [];
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i]!;
    if (opts?.filter && !opts.filter(m)) continue;
    const item = mapCinemetaItem(m, section);
    if (item) {
      out.push({
        ...item,
        popularity: item.popularity ?? 5000 - i * 20,
      });
    }
  }
  return out;
}

function isJapaneseAnimeMeta(m: CinemetaMeta): boolean {
  const country = (m.country ?? "").toLowerCase();
  return (
    country === "japan" && !/ninja turtles|boss baby|bad guys|spider-man|transformers/i.test(m.name)
  );
}

function isAnimationMeta(m: CinemetaMeta): boolean {
  const genres = (m.genres ?? m.genre ?? []).map((g) => g.toLowerCase());
  return genres.includes("animation") && !isJapaneseAnimeMeta(m);
}

function isEnglishOrGlobalHollywood(m: CinemetaMeta): boolean {
  const genres = (m.genres ?? m.genre ?? []).map((g) => g.toLowerCase());
  if (genres.includes("animation") && isJapaneseAnimeMeta(m)) return false;
  const country = (m.country ?? "").toLowerCase();
  if (country === "south korea" || country === "india" || country === "japan") return false;
  return true;
}

export async function buildCartoonsCatalog(lang: CatalogLang): Promise<SectionCatalog> {
  const [
    pinnedRaw,
    extraRaw,
    frenchCartoonsRaw,
    animMovies,
    animSeries,
    yearMovies,
    yearSeries,
    airingBuckets,
    fallbackRaw,
  ] = await Promise.all([
    hydrateEntries(PINNED_CARTOONS, "cartoons", 24),
    hydrateEntries(EXTRA_CARTOONS, "cartoons", 18),
    lang === "fr"
      ? hydrateEntries(CURATED_FRENCH_CARTOONS, "cartoons", 12)
      : Promise.resolve([] as MediaItem[]),
    fetchCinemetaCatalog("movie", "top", { genre: "Animation" }).catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("series", "top", { genre: "Animation" }).catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("movie", "year").catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("series", "year").catch(() => [] as CinemetaMeta[]),
    fetchLiveAiringShows(lang).catch(() => null),
    loadFallbackCatalog()
      .then((c) => c.cartoons ?? [])
      .catch(() => [] as MediaItem[]),
  ]);

  const excludeFrenchOnly = (m: CinemetaMeta | MediaItem) => {
    if (lang === "fr") return true;
    const imdb = "source" in m ? m.imdbId : (m.imdb_id ?? m.id);
    return !imdb || !FRENCH_ONLY_CARTOON_IDS.has(imdb);
  };

  const normalize = (list: MediaItem[]) =>
    list.map((item) => localizeFrenchMovieItem(normalizeMiraculousItem(item, lang), lang));

  const pinned = normalize(pinnedRaw);
  const extra = normalize(extraRaw);
  const frenchCartoons = lang === "fr" ? normalize(frenchCartoonsRaw) : [];
  const fallback = normalize(fallbackRaw.filter(excludeFrenchOnly));
  const airingCartoons = normalize((airingBuckets?.cartoons ?? []).filter(excludeFrenchOnly));

  const newAnimMovies = normalize(
    mapMetas(yearMovies, "cartoons", { filter: (m) => isAnimationMeta(m) && excludeFrenchOnly(m) }),
  );
  const newAnimSeries = normalize(
    mapMetas(yearSeries, "cartoons", { filter: (m) => isAnimationMeta(m) && excludeFrenchOnly(m) }),
  );
  const topAnimMovies = normalize(
    mapMetas(animMovies, "cartoons", {
      filter: (m) => !isJapaneseAnimeMeta(m) && excludeFrenchOnly(m),
    }),
  );
  const topAnimSeries = normalize(
    mapMetas(animSeries, "cartoons", {
      filter: (m) => !isJapaneseAnimeMeta(m) && excludeFrenchOnly(m),
    }),
  );

  const livePool = dedupe([
    ...frenchCartoons,
    ...airingCartoons,
    ...pinned,
    ...extra,
    ...newAnimMovies,
    ...newAnimSeries,
    ...topAnimMovies,
    ...topAnimSeries,
  ]);
  const presentImdb = new Set(livePool.map((i) => i.imdbId).filter(Boolean));
  const extraFallback = fallback.filter((f) => !f.imdbId || !presentImdb.has(f.imdbId));

  const newReleases = interleave(
    airingCartoons,
    newAnimSeries,
    newAnimMovies,
    pinned.filter((i) => (i.year ?? 0) >= 2023),
  );
  const moviesAll = dedupe([
    ...pinned.filter((i) => i.mediaType === "movie"),
    ...extra.filter((i) => i.mediaType === "movie"),
    ...newAnimMovies,
    ...topAnimMovies,
    ...extraFallback.filter((i) => i.mediaType === "movie"),
  ]);
  const seriesAll = dedupe([
    ...airingCartoons,
    ...pinned.filter((i) => i.mediaType === "tv"),
    ...extra.filter((i) => i.mediaType === "tv"),
    ...newAnimSeries,
    ...topAnimSeries,
    ...extraFallback.filter((i) => i.mediaType === "tv"),
  ]);

  const items = dedupe([
    ...frenchCartoons,
    ...airingCartoons,
    ...pinned,
    ...newReleases,
    ...extra,
    ...topAnimMovies,
    ...topAnimSeries,
    ...extraFallback,
  ]);
  const genreShelves = buildShelves(
    items,
    lang === "fr" ? "Dessins Animés" : "Cartoons",
    lang,
  ).filter((s) => s.id !== "trending");

  const shelves = [
    ...(lang === "fr" && frenchCartoons.length
      ? [
          {
            id: "french-selection",
            title: "Animation en Français & VF",
            items: dedupe([...frenchCartoons, ...pinned]).slice(0, 24),
          },
        ]
      : []),
    {
      id: "featured-favorites",
      title:
        lang === "fr"
          ? "Miraculous (VF), Bad Guys, Boss Baby & Tortues Ninja"
          : "Miraculous (English), Bad Guys, Boss Baby & TMNT",
      items: dedupe([...pinned, ...frenchCartoons, ...extraFallback]).slice(0, 24),
    },
    ...(moviesAll.length
      ? [
          {
            id: "cartoon-movies",
            title: lang === "fr" ? "Films d'Animation (FR / VF)" : "English Animated Movies",
            items: moviesAll.slice(0, 24),
          },
        ]
      : []),
    ...(newReleases.length
      ? [
          {
            id: "new-releases",
            title: lang === "fr" ? "Nouvelles sorties animées" : "New Cartoon Releases",
            items: newReleases.slice(0, 24),
          },
        ]
      : []),
    {
      id: "trending",
      title: lang === "fr" ? "Dessins animés populaires" : "Popular Cartoons",
      items: interleave(extra, topAnimMovies, topAnimSeries, extraFallback).slice(0, 24),
    },
    ...(seriesAll.length
      ? [
          {
            id: "cartoon-series",
            title: lang === "fr" ? "Séries animées complètes" : "Full Cartoon Series",
            items: seriesAll.slice(0, 24),
          },
        ]
      : []),
    ...genreShelves,
  ].filter((s) => s.items.length >= 2);

  return {
    section: "cartoons",
    featured: pickFeatured(
      lang === "fr" && frenchCartoons.length
        ? [...frenchCartoons, ...pinned, ...items]
        : [...pinned, ...items],
      6,
    ),
    shelves,
    items,
    provider: "SHADOW Live Catalog",
  };
}

async function buildHollywoodCatalog(lang: CatalogLang): Promise<SectionCatalog> {
  const [
    curatedEnglish,
    frenchHits,
    frenchLiveEntries,
    newMoviesRaw,
    newSeriesRaw,
    topMoviesRaw,
    topSeriesRaw,
    ratedMoviesRaw,
    airingBuckets,
    fallback,
  ] = await Promise.all([
    hydrateEntries(CURATED_HOLLYWOOD_ENGLISH, "hollywood", 16),
    lang === "fr"
      ? hydrateEntries(CURATED_FRENCH_MOVIES, "hollywood", 24)
      : Promise.resolve([] as MediaItem[]),
    lang === "fr" ? fetchWikidataImdbReleases("french") : Promise.resolve([] as CuratedEntry[]),
    fetchCinemetaCatalog("movie", "year").catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("series", "year").catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("movie", "top").catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("series", "top").catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("movie", "imdbRating").catch(() => [] as CinemetaMeta[]),
    fetchLiveAiringShows(lang).catch(() => null),
    loadFallbackCatalog()
      .then((c) => c.hollywood ?? [])
      .catch(() => [] as MediaItem[]),
  ]);

  const frenchCuratedIds = new Set(CURATED_FRENCH_MOVIES.map((c) => c.imdbId));
  const frenchLive =
    lang === "fr" && frenchLiveEntries.length
      ? await hydrateEntries(
          frenchLiveEntries.filter((e) => !frenchCuratedIds.has(e.imdbId)),
          "hollywood",
          10,
        )
      : [];

  const airingHollywood = airingBuckets?.hollywood ?? [];
  const newMovies = mapMetas(newMoviesRaw, "hollywood", { filter: isEnglishOrGlobalHollywood });
  const newSeries = mapMetas(newSeriesRaw, "hollywood", { filter: isEnglishOrGlobalHollywood });
  const topMovies = mapMetas(topMoviesRaw, "hollywood", { filter: isEnglishOrGlobalHollywood });
  const topSeries = mapMetas(topSeriesRaw, "hollywood", { filter: isEnglishOrGlobalHollywood });
  const ratedMovies = mapMetas(ratedMoviesRaw, "hollywood", { filter: isEnglishOrGlobalHollywood });

  const localizeList = (list: MediaItem[]) =>
    list.map((item) => localizeFrenchMovieItem(item, lang));

  const frenchMerged = localizeList(dedupe([...frenchHits, ...frenchLive]));
  const curatedEnglishLoc = localizeList(curatedEnglish);
  const airingHollywoodLoc = localizeList(airingHollywood);
  const newMoviesLoc = localizeList(newMovies);
  const newSeriesLoc = localizeList(newSeries);
  const topMoviesLoc = localizeList(topMovies);
  const topSeriesLoc = localizeList(topSeries);
  const ratedMoviesLoc = localizeList(ratedMovies);

  const livePool = dedupe([
    ...frenchMerged,
    ...airingHollywoodLoc,
    ...curatedEnglishLoc,
    ...newMoviesLoc,
    ...newSeriesLoc,
    ...topMoviesLoc,
    ...topSeriesLoc,
    ...ratedMoviesLoc,
  ]);
  const presentImdb = new Set(livePool.map((i) => i.imdbId).filter(Boolean));
  const extraFallback = localizeList(
    fallback.filter((f) => !f.imdbId || !presentImdb.has(f.imdbId)),
  );

  const englishMoviesAll = dedupe([
    ...curatedEnglishLoc.filter((i) => i.mediaType === "movie"),
    ...newMoviesLoc,
    ...topMoviesLoc,
    ...ratedMoviesLoc,
    ...extraFallback.filter((i) => i.mediaType === "movie"),
  ]);
  const newReleases = interleave(airingHollywoodLoc, newSeriesLoc, newMoviesLoc);
  const trending = interleave(englishMoviesAll, topSeriesLoc, extraFallback);
  const items = dedupe([
    ...frenchMerged,
    ...airingHollywoodLoc,
    ...curatedEnglishLoc,
    ...newReleases,
    ...trending,
    ...extraFallback,
  ]);
  const genreShelves = buildShelves(items, "Hollywood", lang).filter((s) => s.id !== "trending");

  const shelves = [
    ...(lang === "fr" && frenchMerged.length
      ? [
          {
            id: "french-selection",
            title: "Cinéma Français & VF",
            items: frenchMerged.slice(0, 24),
          },
        ]
      : []),
    ...(englishMoviesAll.length
      ? [
          {
            id: "hollywood-movies",
            title: lang === "fr" ? "Films Populaires (FR / EN)" : "English Blockbuster Movies",
            items: englishMoviesAll.slice(0, 24),
          },
        ]
      : []),
    ...(newReleases.length
      ? [
          {
            id: "new-releases",
            title: lang === "fr" ? "Nouveaux films & séries" : "New Movies & Series Just Out",
            items: newReleases.slice(0, 24),
          },
        ]
      : []),
    {
      id: "trending",
      title: lang === "fr" ? "Tendances Hollywood" : "Trending in Hollywood",
      items: trending.slice(0, 24),
    },
    ...(topSeries.length || extraFallback.some((i) => i.mediaType === "tv")
      ? [
          {
            id: "hollywood-series",
            title: lang === "fr" ? "Séries Hollywood" : "Hollywood Series",
            items: dedupe([
              ...curatedEnglish.filter((i) => i.mediaType === "tv"),
              ...newSeries,
              ...topSeries,
              ...extraFallback.filter((i) => i.mediaType === "tv"),
            ]).slice(0, 24),
          },
        ]
      : []),
    ...genreShelves,
  ].filter((s) => s.items.length >= 2);

  return {
    section: "hollywood",
    featured: pickFeatured(
      lang === "fr" && frenchMerged.length
        ? [...frenchMerged, ...curatedEnglish, ...topMovies, ...items]
        : [...curatedEnglish, ...topMovies, ...newMovies, ...items],
      6,
    ),
    shelves,
    items,
    provider: "SHADOW Live Catalog",
  };
}

async function buildRegionalCatalog(
  section: "bollywood" | "tollywood" | "nollywood" | "k-dramas",
  lang: CatalogLang,
): Promise<SectionCatalog> {
  const curated =
    section === "bollywood"
      ? CURATED_BOLLYWOOD
      : section === "tollywood"
        ? CURATED_TOLLYWOOD
        : section === "nollywood"
          ? CURATED_NOLLYWOOD
          : CURATED_KDRAMAS;

  const [liveEntries, curatedItems, airingBuckets, fallback] = await Promise.all([
    fetchWikidataImdbReleases(section),
    hydrateEntries(curated, section, 24),
    fetchLiveAiringShows(lang).catch(() => null),
    loadFallbackCatalog()
      .then((c) => c[section] ?? [])
      .catch(() => [] as MediaItem[]),
  ]);

  const curatedIds = new Set(curated.map((c) => c.imdbId));
  const freshEntries = liveEntries.filter((e) => !curatedIds.has(e.imdbId));
  const freshItems = freshEntries.length ? await hydrateEntries(freshEntries, section, 16) : [];
  const airingSectionItems = airingBuckets?.[section] ?? [];

  // Deduplicate fallback entries by imdbId so curated Cinemeta items (with richer posters/episode lists) win.
  const presentImdb = new Set(
    [...airingSectionItems, ...freshItems, ...curatedItems].map((i) => i.imdbId).filter(Boolean),
  );
  const uniqueFallback = fallback.filter((f) => !f.imdbId || !presentImdb.has(f.imdbId));

  const items = dedupe([...airingSectionItems, ...freshItems, ...curatedItems, ...uniqueFallback]);
  const label =
    section === "bollywood"
      ? "Bollywood"
      : section === "tollywood"
        ? "Tollywood"
        : section === "nollywood"
          ? "Nollywood"
          : "K-Dramas";
  const movies = items.filter((i) => i.mediaType === "movie");
  const series = items.filter((i) => i.mediaType !== "movie");
  const newReleases = dedupe([
    ...airingSectionItems,
    ...freshItems,
    ...items.filter((i) => (i.year ?? 0) >= new Date().getFullYear() - 2),
  ]);

  const genreShelves = buildShelves(items, label, lang).filter((s) => s.id !== "trending");
  const shelves = [
    ...(newReleases.length >= 2
      ? [
          {
            id: "new-releases",
            title: lang === "fr" ? `Nouveautés ${label}` : `New in ${label}`,
            items: newReleases.slice(0, 24),
          },
        ]
      : []),
    {
      id: "trending",
      title: lang === "fr" ? `Tendances ${label} (FR / EN)` : `Trending in ${label}`,
      items: items.slice(0, 24),
    },
    ...(movies.length >= 2
      ? [
          {
            id: `${section}-movies`,
            title: lang === "fr" ? `Films ${label}` : `${label} Movies`,
            items: movies.slice(0, 24),
          },
        ]
      : []),
    ...(series.length >= 2
      ? [
          {
            id: `${section}-series`,
            title: lang === "fr" ? `Séries ${label}` : `${label} Series`,
            items: series.slice(0, 24),
          },
        ]
      : []),
    ...genreShelves,
  ].filter((s) => s.items.length >= 2);

  return {
    section,
    featured: pickFeatured([...curatedItems, ...freshItems, ...items], 6),
    shelves,
    items,
    provider: "SHADOW Live Catalog",
  };
}

function startLiveCatalogRefresh(
  cacheKey: string,
  section: NonAnimeSection,
  lang: CatalogLang,
): Promise<SectionCatalog> {
  const existingFlight = inflight.get(cacheKey);
  if (existingFlight) return existingFlight;

  const task = (async () => {
    switch (section) {
      case "cartoons":
        return buildCartoonsCatalog(lang);
      case "hollywood":
        return buildHollywoodCatalog(lang);
      case "bollywood":
      case "tollywood":
      case "nollywood":
      case "k-dramas":
        return buildRegionalCatalog(section, lang);
    }
  })()
    .then((catalog) => {
      if (catalog.items.length > 0) {
        sectionCache.set(cacheKey, { ts: Date.now(), catalog });
      }
      return catalog;
    })
    .finally(() => {
      inflight.delete(cacheKey);
    });

  inflight.set(cacheKey, task);
  return task;
}

export async function computeLiveSectionCatalog(
  section: NonAnimeSection,
  lang: CatalogLang,
  opts?: { forceRefresh?: boolean },
): Promise<SectionCatalog> {
  const cacheKey = `${section}:${lang}`;
  if (!opts?.forceRefresh) {
    const cached = sectionCache.get(cacheKey);
    if (cached && cached.catalog.items.length > 0) {
      const age = Date.now() - cached.ts;
      if (age < CACHE_FRESH_MS) {
        return cached.catalog;
      }
      if (age < CACHE_STALE_MS) {
        void startLiveCatalogRefresh(cacheKey, section, lang).catch(() => {
          /* keep stale catalog on transient refresh errors */
        });
        return cached.catalog;
      }
    }
  }
  return startLiveCatalogRefresh(cacheKey, section, lang);
}

async function searchImdbSuggestions(query: string): Promise<MediaItem[]> {
  try {
    const clean = query
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ");
    const firstChar = /^[a-z0-9]/.test(clean) ? clean[0]! : "x";
    const res = await fetchWithTimeout(
      `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(query.trim())}.json`,
      {},
      4500,
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      d?: {
        id?: string;
        l?: string;
        qid?: string;
        y?: number;
        i?: { imageUrl?: string };
      }[];
    };

    const out: MediaItem[] = [];
    for (const entry of json.d ?? []) {
      if (!entry.id || !/^tt\d{5,10}$/.test(entry.id) || !entry.l) continue;
      if (entry.qid !== "movie" && entry.qid !== "tvSeries" && entry.qid !== "tvMiniSeries") {
        continue;
      }
      const type: "movie" | "series" = entry.qid === "movie" ? "movie" : "series";
      const isCartoon =
        /bad guys|boss baby|ninja turtles|spider-man|inside out|moana|minions|kung fu/i.test(
          entry.l,
        );
      const poster =
        entry.i?.imageUrl ?? `https://images.metahub.space/poster/medium/${entry.id}/img`;
      out.push({
        key: `cinemeta:${type}-${entry.id}`,
        id: `${type}-${entry.id}`,
        source: "cinemeta",
        section: isCartoon ? "cartoons" : "hollywood",
        title: entry.l,
        poster,
        posterHd: entry.i?.imageUrl ?? `https://images.metahub.space/poster/large/${entry.id}/img`,
        backdrop: `https://images.metahub.space/background/medium/${entry.id}/img`,
        year: entry.y ?? null,
        genres: isCartoon ? ["Animation"] : [],
        description: "",
        mediaType: type === "movie" ? "movie" : "tv",
        imdbId: entry.id,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function searchWikidataFrenchMedia(query: string): Promise<MediaItem[]> {
  try {
    const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=fr&uselang=fr&type=item&limit=8&format=json&origin=*`;
    const searchRes = await fetchWithTimeout(
      searchUrl,
      { headers: { Accept: "application/json" } },
      3500,
    );
    if (!searchRes.ok) return [];
    const searchJson = (await searchRes.json()) as {
      search?: { id?: string }[];
    };
    const qids = (searchJson.search ?? [])
      .map((s) => s.id)
      .filter((id): id is string => Boolean(id && /^Q\d+$/.test(id)));
    if (!qids.length) return [];

    const entitiesUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qids.join("|"))}&props=claims|labels&languages=fr|en&format=json&origin=*`;
    const entRes = await fetchWithTimeout(
      entitiesUrl,
      { headers: { Accept: "application/json" } },
      3500,
    );
    if (!entRes.ok) return [];
    const entJson = (await entRes.json()) as {
      entities?: Record<
        string,
        {
          labels?: { fr?: { value?: string }; en?: { value?: string } };
          claims?: Record<
            string,
            {
              mainsnak?: {
                datavalue?: {
                  value?: string | { id?: string; time?: string };
                };
              };
            }[]
          >;
        }
      >;
    };

    const MOVIE_P31_IDS = new Set(["Q11424", "Q24869", "Q506240", "Q202866", "Q17517379"]);
    const SERIES_P31_IDS = new Set(["Q5398426", "Q581714", "Q63952888", "Q117467246"]);
    const ANIMATION_P31_IDS = new Set(["Q202866", "Q581714"]);

    const getClaimStrings = (
      claims: NonNullable<NonNullable<typeof entJson.entities>[string]>["claims"],
      prop: string,
    ): string[] => {
      const list = claims?.[prop] ?? [];
      const res: string[] = [];
      for (const c of list) {
        const val = c.mainsnak?.datavalue?.value;
        if (typeof val === "string") res.push(val);
        else if (val && typeof val === "object" && val.id) res.push(val.id);
        else if (val && typeof val === "object" && val.time) res.push(val.time);
      }
      return res;
    };

    const out: MediaItem[] = [];
    for (const qid of qids) {
      const ent = entJson.entities?.[qid];
      if (!ent?.claims) continue;
      const imdbId = getClaimStrings(ent.claims, "P345").find((v) => /^tt\d{5,10}$/.test(v));
      if (!imdbId) continue;

      const instanceIds = getClaimStrings(ent.claims, "P31");
      const isMovie = instanceIds.some((id) => MOVIE_P31_IDS.has(id));
      const isSeries = instanceIds.some((id) => SERIES_P31_IDS.has(id));
      if (!isMovie && !isSeries) continue;

      const tmdbMovie = getClaimStrings(ent.claims, "P4947").find((v) => /^\d+$/.test(v));
      const tmdbTv = getClaimStrings(ent.claims, "P4983").find((v) => /^\d+$/.test(v));
      const tmdbId = isMovie ? (tmdbMovie ?? tmdbTv) : (tmdbTv ?? tmdbMovie);

      const dateRaw =
        getClaimStrings(ent.claims, "P577")[0] ?? getClaimStrings(ent.claims, "P580")[0];
      const yearMatch = dateRaw ? /^\+?(\d{4})/.exec(dateRaw) : null;
      const year = yearMatch ? Number(yearMatch[1]) : null;

      const frLabel = ent.labels?.fr?.value?.trim() || "";
      const enLabel = ent.labels?.en?.value?.trim() || "";
      const displayTitle = frLabel || enLabel;
      if (!displayTitle) continue;

      const isAnimated = instanceIds.some((id) => ANIMATION_P31_IDS.has(id));
      const type: "movie" | "series" = isMovie ? "movie" : "series";

      out.push({
        key: `cinemeta:${type}-${imdbId}`,
        id: `${type}-${imdbId}`,
        source: "cinemeta",
        section: isAnimated ? "cartoons" : "hollywood",
        title: displayTitle,
        ...(enLabel ? { englishTitle: enLabel } : {}),
        synonyms: Array.from(new Set([frLabel, enLabel].filter(Boolean))),
        poster: `https://images.metahub.space/poster/medium/${imdbId}/img`,
        posterHd: `https://images.metahub.space/poster/large/${imdbId}/img`,
        backdrop: `https://images.metahub.space/background/medium/${imdbId}/img`,
        year,
        genres: isAnimated ? ["Animation"] : [],
        description: "",
        mediaType: type === "movie" ? "movie" : "tv",
        imdbId,
        ...(tmdbId ? { tmdbId } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function searchLiveMediaCatalog(
  query: string,
  lang: CatalogLang = "en",
): Promise<MediaItem[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  const [moviesRaw, seriesRaw, imdbHits, wikidataFrHits] = await Promise.all([
    fetchCinemetaCatalog("movie", "top", { search: q }).catch(() => [] as CinemetaMeta[]),
    fetchCinemetaCatalog("series", "top", { search: q }).catch(() => [] as CinemetaMeta[]),
    searchImdbSuggestions(q),
    lang === "fr" ? searchWikidataFrenchMedia(q) : Promise.resolve([] as MediaItem[]),
  ]);

  const localize = (item: MediaItem) => localizeFrenchMovieItem(item, lang);
  const cinemetaItems = [
    ...moviesRaw.map((m) => mapCinemetaItem(m)).filter((x): x is MediaItem => x !== null),
    ...seriesRaw.map((s) => mapCinemetaItem(s)).filter((x): x is MediaItem => x !== null),
  ].map(localize);

  // Also search cached section items immediately in case external catalogs miss a curated franchise.
  const qLower = q.toLowerCase();
  const cachedMatches: MediaItem[] = [];
  for (const cached of sectionCache.values()) {
    for (const item of cached.catalog.items) {
      if (
        item.title.toLowerCase().includes(qLower) ||
        item.englishTitle?.toLowerCase().includes(qLower) ||
        item.romajiTitle?.toLowerCase().includes(qLower) ||
        item.synonyms?.some((s) => s.toLowerCase().includes(qLower))
      ) {
        cachedMatches.push(localize(item));
      }
    }
  }

  const titleCached = cachedMatches.filter((m) => m.title.toLowerCase().includes(qLower));
  const synonymCached = cachedMatches.filter((m) => !m.title.toLowerCase().includes(qLower));

  return dedupe([
    ...titleCached,
    ...wikidataFrHits.map(localize),
    ...cinemetaItems,
    ...imdbHits.map(localize),
    ...synonymCached,
  ]).slice(0, 60);
}
