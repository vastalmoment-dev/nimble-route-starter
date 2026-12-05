import type { MediaItem } from "./types";

export type GenreChipId =
  | "action"
  | "adventure"
  | "comedy"
  | "drama"
  | "fantasy"
  | "horror"
  | "mystery"
  | "romance"
  | "scifi"
  | "thriller"
  | "animation"
  | "family";

export const GENRE_CHIPS: { id: GenreChipId; label: string }[] = [
  { id: "action", label: "Action" },
  { id: "adventure", label: "Adventure" },
  { id: "comedy", label: "Comedy" },
  { id: "drama", label: "Drama" },
  { id: "fantasy", label: "Fantasy" },
  { id: "horror", label: "Horror / Zombie" },
  { id: "mystery", label: "Mystery" },
  { id: "romance", label: "Romance" },
  { id: "scifi", label: "Sci-Fi" },
  { id: "thriller", label: "Thriller" },
  { id: "animation", label: "Animation" },
  { id: "family", label: "Family" },
];

const GENRE_ALIASES: Record<GenreChipId, string[]> = {
  action: [
    "action",
    "martial arts",
    "arts martiaux",
    "war",
    "war & politics",
    "guerre",
    "action & adventure",
    "action & aventure",
    "espionage",
    "espionnage",
    "western",
  ],
  adventure: [
    "adventure",
    "aventure",
    "action & adventure",
    "action & aventure",
    "quest",
    "exploration",
  ],
  comedy: ["comedy", "comédie", "musical", "parody", "slice of life", "tranche de vie"],
  drama: [
    "drama",
    "drame",
    "legal",
    "medical",
    "history",
    "histoire",
    "biography",
    "biographie",
    "soap",
    "music",
    "musique",
    "sports",
  ],
  fantasy: [
    "fantasy",
    "fantaisie",
    "fantastique",
    "sci-fi & fantasy",
    "science-fiction & fantastique",
    "magic",
    "magie",
    "isekai",
    "mythology",
  ],
  horror: ["horror", "horreur", "zombie", "supernatural", "surnaturel", "supernatural thriller"],
  mystery: ["mystery", "mystère", "crime", "detective", "police", "psychological"],
  romance: ["romance", "romantic", "romantique", "love story"],
  scifi: [
    "sci-fi",
    "science-fiction",
    "science fiction",
    "sci-fi & fantasy",
    "science-fiction & fantastique",
    "mecha",
    "mécha",
    "cyberpunk",
    "space",
  ],
  thriller: [
    "thriller",
    "suspense",
    "crime",
    "mystery",
    "mystère",
    "espionage",
    "espionnage",
    "supernatural thriller",
    "psychological",
  ],
  animation: ["animation", "anime", "animés", "cartoon"],
  family: ["family", "familial", "famille", "kids", "enfants", "youth", "children"],
};

export function isGenreChipId(value: unknown): value is GenreChipId {
  return typeof value === "string" && GENRE_CHIPS.some((c) => c.id === value);
}

/** True when the item belongs to the chip's genre family. */
export function matchesGenre(item: MediaItem, chip: GenreChipId): boolean {
  const aliases = GENRE_ALIASES[chip];
  const rawGenres = (item.genres ?? []).map((g) => g.trim().toLowerCase()).filter(Boolean);
  for (const g of rawGenres) {
    if (aliases.includes(g)) return true;
    const parts = g
      .split(/[&/,]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.some((p) => aliases.includes(p))) return true;
  }
  if (chip === "animation") return item.source === "anilist" || item.section === "cartoons";
  if (chip === "horror")
    return /\bzombie|undead|the dead\b/i.test(`${item.title} ${item.description}`);
  return false;
}

export function filterByGenres(items: MediaItem[], chips: GenreChipId[]): MediaItem[] {
  if (chips.length === 0) return items;
  return items.filter((item) => chips.some((chip) => matchesGenre(item, chip)));
}
