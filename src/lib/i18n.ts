import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import enJson from "../locales/en.json";
import type { GenreChipId } from "./catalog/genres";
import type { SectionId } from "./catalog/types";
import {
  detectInitialLanguage,
  siteLanguage,
  useSiteLanguage,
  type SiteLanguage,
} from "./i18n/language";

export type { SiteLanguage };

const EN = enJson;
export type TranslationKey = keyof typeof EN;

type TranslationDict = Record<TranslationKey, string>;

const loadedDicts: Partial<Record<SiteLanguage, TranslationDict>> = {
  en: EN,
};
const inflightLoads: Partial<Record<SiteLanguage, Promise<TranslationDict>>> = {};
let localeVersion = 0;
const localeListeners = new Set<() => void>();

function notifyLocaleListeners() {
  localeVersion += 1;
  localeListeners.forEach((fn) => fn());
}

function subscribeLocaleLoaded(fn: () => void) {
  localeListeners.add(fn);
  return () => localeListeners.delete(fn);
}

function getLocaleVersionSnapshot() {
  return localeVersion;
}

export function isLocaleLoaded(lang: SiteLanguage): boolean {
  return Boolean(loadedDicts[lang]);
}

export function ensureLocaleLoaded(lang: SiteLanguage): Promise<TranslationDict> {
  const cached = loadedDicts[lang];
  if (cached) return Promise.resolve(cached);

  const existing = inflightLoads[lang];
  if (existing) return existing;

  const promise = import("../locales/fr.json")
    .then((mod) => {
      const dict = (mod.default ?? mod) as TranslationDict;
      loadedDicts[lang] = dict;
      delete inflightLoads[lang];
      notifyLocaleListeners();
      return dict;
    })
    .catch(() => {
      delete inflightLoads[lang];
      return EN;
    });

  inflightLoads[lang] = promise;
  return promise;
}

if (typeof window !== "undefined") {
  if (detectInitialLanguage() === "fr" || siteLanguage.get() === "fr") {
    void ensureLocaleLoaded("fr");
  }
  siteLanguage.subscribe(() => {
    const next = siteLanguage.get();
    if (next !== "en") {
      void ensureLocaleLoaded(next);
    }
  });
}

export interface LanguageContextValue {
  lang: SiteLanguage;
  setLang: (next: SiteLanguage) => void;
}

export const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<SiteLanguage>("en");

  useEffect(() => {
    let cancelled = false;
    const applyTarget = (target: SiteLanguage) => {
      if (isLocaleLoaded(target)) {
        if (!cancelled) setLangState(target);
        return;
      }
      void ensureLocaleLoaded(target).then(() => {
        if (!cancelled) setLangState(target);
      });
    };

    const initial = detectInitialLanguage();
    if (siteLanguage.get() !== initial) {
      siteLanguage.set(initial);
    }
    applyTarget(initial);

    const unsub = siteLanguage.subscribe(() => {
      applyTarget(siteLanguage.get());
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
  }, [lang]);

  const setLang = useCallback((next: SiteLanguage) => {
    siteLanguage.set(next);
    if (isLocaleLoaded(next)) {
      setLangState(next);
      return;
    }
    void ensureLocaleLoaded(next).then(() => {
      if (siteLanguage.get() === next) {
        setLangState(next);
      }
    });
  }, []);

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);

  return createElement(LanguageContext.Provider, { value }, children);
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  const storeLang = useSiteLanguage();
  const fallbackSet = useCallback((next: SiteLanguage) => {
    siteLanguage.set(next);
    if (next !== "en") void ensureLocaleLoaded(next);
  }, []);
  return ctx ?? { lang: storeLang, setLang: fallbackSet };
}

export function t(lang: SiteLanguage, key: TranslationKey): string {
  if (lang !== "en" && !loadedDicts[lang]) {
    void ensureLocaleLoaded(lang);
  }
  return loadedDicts[lang]?.[key] ?? EN[key];
}

export function useT() {
  const { lang, setLang } = useLanguage();
  const version = useSyncExternalStore(subscribeLocaleLoaded, getLocaleVersionSnapshot, () => 0);

  useEffect(() => {
    if (lang !== "en" && !loadedDicts[lang]) {
      void ensureLocaleLoaded(lang);
    }
  }, [lang]);

  const translate = useCallback(
    (key: TranslationKey) => {
      void version;
      return t(lang, key);
    },
    [lang, version],
  );
  return { lang, setLang, t: translate };
}

const SECTION_TRANSLATIONS_FR: Record<SectionId, { label: string; tagline: string }> = {
  anime: {
    label: "Animés",
    tagline: "Classiques shōnen, hits de la saison et pépites cultes.",
  },
  "k-dramas": {
    label: "K-Dramas",
    tagline: "Séoul la nuit — romance, vengeance et survie.",
  },
  hollywood: {
    label: "Hollywood",
    tagline: "Séries prestigieuses et grands blockbusters.",
  },
  bollywood: {
    label: "Bollywood",
    tagline: "Grand spectacle, sagas familiales et polars indiens.",
  },
  tollywood: {
    label: "Tollywood",
    tagline: "Blockbusters télougous, sagas d'action et fresques épiques.",
  },
  nollywood: {
    label: "Nollywood",
    tagline: "Succès nigérians, drames captivants et longs métrages.",
  },
  cartoons: {
    label: "Dessins Animés",
    tagline: "Des mondes animés pour tous les âges.",
  },
};

export function getSectionMeta(section: SectionId, lang: SiteLanguage) {
  if (lang === "fr") return SECTION_TRANSLATIONS_FR[section];
  return null;
}

export function translateGenreChip(id: GenreChipId, lang: SiteLanguage): string {
  return t(lang, `genre.${id}` as TranslationKey);
}

const MANGA_GENRE_FR: Record<string, string> = {
  All: "Tout",
  Action: "Action",
  Adventure: "Aventure",
  Comedy: "Comédie",
  Drama: "Drame",
  Fantasy: "Fantaisie",
  Horror: "Horreur",
  Mystery: "Mystère",
  Romance: "Romance",
  "Sci-Fi": "Science-Fiction",
  "Slice of Life": "Tranche de vie",
  Sports: "Sports",
  Thriller: "Thriller",
};

export function translateMangaGenre(genre: string, lang: SiteLanguage): string {
  if (lang === "fr") return MANGA_GENRE_FR[genre] ?? genre;
  return genre;
}
