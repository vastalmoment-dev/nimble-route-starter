/**
 * Ad slot registry. Each slot defines dimensions and optional network keys.
 * All external banners run inside sandboxed iframes without popunders or adult feeds.
 */
export type AdSlotId =
  | "sidebar"
  | "mobile-banner"
  | "compact-banner"
  | "leaderboard"
  | "skyscraper"
  | "direct-link"
  | "rectangle"
  | "player-companion"
  | "native";

export interface AdSlotConfig {
  width: number;
  height: number;
  label: string;
  envKey: string;
}

export interface BauvalBannerSpec {
  key: string;
  format: "iframe";
  width: number;
  height: number;
  params: Record<string, never>;
  scriptSrc: string;
}

export const BAUVAL_SIDEBAR_BANNER: BauvalBannerSpec = {
  key: "2a31814008f1846b736fd03f471f4beb",
  format: "iframe",
  width: 160,
  height: 300,
  params: {},
  scriptSrc: "https://bauval.org/22/2a31814008f1846b736fd03f471f4beb",
};

export const BAUVAL_MOBILE_BANNER: BauvalBannerSpec = {
  key: "2ed0f20c5daced8ab567bced69c24d89",
  format: "iframe",
  width: 320,
  height: 50,
  params: {},
  scriptSrc: "https://bauval.org/22/2ed0f20c5daced8ab567bced69c24d89",
};

export const BAUVAL_COMPACT_BANNER: BauvalBannerSpec = {
  key: "e9e4ab90b8b36c24ada939f1dc5ca63f",
  format: "iframe",
  width: 468,
  height: 60,
  params: {},
  scriptSrc: "https://bauval.org/22/e9e4ab90b8b36c24ada939f1dc5ca63f",
};

export const BAUVAL_LEADERBOARD_BANNER: BauvalBannerSpec = {
  key: "f718630f2f2cb15c01a408438544fb0b",
  format: "iframe",
  width: 728,
  height: 90,
  params: {},
  scriptSrc: "https://bauval.org/22/f718630f2f2cb15c01a408438544fb0b",
};

export const BAUVAL_SKYSCRAPER_BANNER: BauvalBannerSpec = {
  key: "82d7ae71b2076ca5047ac20fe79bb89f",
  format: "iframe",
  width: 160,
  height: 600,
  params: {},
  scriptSrc: "https://bauval.org/22/82d7ae71b2076ca5047ac20fe79bb89f",
};

export const ARAPLHN_DIRECT_LINK = {
  url: "https://araplhn.org/4/c0a50b3a01303c9abdbac30503937aa6",
} as const;

export const AD_SLOTS: Record<AdSlotId, AdSlotConfig> = {
  sidebar: {
    width: BAUVAL_SIDEBAR_BANNER.width,
    height: BAUVAL_SIDEBAR_BANNER.height,
    label: "Sidebar Banner",
    envKey: "VITE_ADSTERRA_SIDEBAR_KEY",
  },
  "mobile-banner": {
    width: BAUVAL_MOBILE_BANNER.width,
    height: BAUVAL_MOBILE_BANNER.height,
    label: "Mobile Banner",
    envKey: "VITE_ADSTERRA_MOBILE_KEY",
  },
  "compact-banner": {
    width: BAUVAL_COMPACT_BANNER.width,
    height: BAUVAL_COMPACT_BANNER.height,
    label: "Compact Banner",
    envKey: "VITE_ADSTERRA_COMPACT_KEY",
  },
  leaderboard: {
    width: BAUVAL_LEADERBOARD_BANNER.width,
    height: BAUVAL_LEADERBOARD_BANNER.height,
    label: "Leaderboard Banner",
    envKey: "VITE_ADSTERRA_LEADERBOARD_KEY",
  },
  skyscraper: {
    width: BAUVAL_SKYSCRAPER_BANNER.width,
    height: BAUVAL_SKYSCRAPER_BANNER.height,
    label: "Skyscraper Banner",
    envKey: "VITE_ADSTERRA_SKYSCRAPER_KEY",
  },
  "direct-link": {
    width: 728,
    height: 88,
    label: "Sponsored Partner Link",
    envKey: "VITE_ADSTERRA_DIRECT_KEY",
  },
  rectangle: {
    width: 300,
    height: 250,
    label: "Rectangle",
    envKey: "VITE_ADSTERRA_RECTANGLE_KEY",
  },
  "player-companion": {
    width: 300,
    height: 250,
    label: "Companion",
    envKey: "VITE_ADSTERRA_COMPANION_KEY",
  },
  native: {
    width: BAUVAL_LEADERBOARD_BANNER.width,
    height: BAUVAL_LEADERBOARD_BANNER.height,
    label: "Sponsored Banner",
    envKey: "VITE_ADSTERRA_LEADERBOARD_KEY",
  },
};

export function getAdKey(slot: AdSlotId): string | null {
  const env = import.meta.env as Record<string, string | undefined>;
  if (slot === "sidebar") return env[AD_SLOTS[slot].envKey] || BAUVAL_SIDEBAR_BANNER.key;
  if (slot === "mobile-banner") return env[AD_SLOTS[slot].envKey] || BAUVAL_MOBILE_BANNER.key;
  if (slot === "compact-banner") return env[AD_SLOTS[slot].envKey] || BAUVAL_COMPACT_BANNER.key;
  if (slot === "leaderboard" || slot === "native") {
    return env[AD_SLOTS[slot].envKey] || BAUVAL_LEADERBOARD_BANNER.key;
  }
  if (slot === "skyscraper") return env[AD_SLOTS[slot].envKey] || BAUVAL_SKYSCRAPER_BANNER.key;
  return env[AD_SLOTS[slot].envKey] || null;
}

export function getAdHost(): string {
  const env = import.meta.env as Record<string, string | undefined>;
  return env["VITE_ADSTERRA_HOST"] || "bauval.org";
}

/** Isolated iframe document for an external banner script so atOptions stays scoped cleanly. */
export function adsterraDocument(
  key: string = BAUVAL_SIDEBAR_BANNER.key,
  width: number = BAUVAL_SIDEBAR_BANNER.width,
  height: number = BAUVAL_SIDEBAR_BANNER.height,
  scriptSrc: string = BAUVAL_SIDEBAR_BANNER.scriptSrc,
) {
  const opts = JSON.stringify({ key, format: "iframe", height, width, params: {} });
  return `<!doctype html><html><head><base target="_blank" rel="noopener noreferrer"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden;display:flex;align-items:center;justify-content:center;width:${width}px;height:${height}px;}</style></head><body><script>atOptions=${opts};</script><script data-cfasync="false" src="${scriptSrc}"></script></body></html>`;
}
