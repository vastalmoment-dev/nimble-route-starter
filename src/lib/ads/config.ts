/**
 * Ad slot registry. Each slot defines dimensions and optional network keys.
 */
export type AdSlotId = "sidebar" | "leaderboard" | "rectangle" | "player-companion" | "native";

export interface AdSlotConfig {
  width: number;
  height: number;
  label: string;
  envKey: string;
}

export const BAUVAL_SIDEBAR_BANNER = {
  key: "2a31814008f1846b736fd03f471f4beb",
  format: "iframe" as const,
  width: 160,
  height: 300,
  params: {},
  scriptSrc: "https://bauval.org/22/2a31814008f1846b736fd03f471f4beb",
} as const;

export const BAUVAL_NATIVE_BANNER = {
  id: "2ee47ea27cf3ea2e4c24efd6cf7dacdd",
  containerId: "container-2ee47ea27cf3ea2e4c24efd6cf7dacdd",
  scriptSrc: "https://bauval.org/21/2ee47ea27cf3ea2e4c24efd6cf7dacdd",
} as const;

export const AD_SLOTS: Record<AdSlotId, AdSlotConfig> = {
  sidebar: {
    width: BAUVAL_SIDEBAR_BANNER.width,
    height: BAUVAL_SIDEBAR_BANNER.height,
    label: "Sidebar Banner",
    envKey: "VITE_ADSTERRA_SIDEBAR_KEY",
  },
  leaderboard: {
    width: 728,
    height: 90,
    label: "Leaderboard",
    envKey: "VITE_ADSTERRA_LEADERBOARD_KEY",
  },
  rectangle: { width: 300, height: 250, label: "Rectangle", envKey: "VITE_ADSTERRA_RECTANGLE_KEY" },
  "player-companion": {
    width: 300,
    height: 250,
    label: "Companion",
    envKey: "VITE_ADSTERRA_COMPANION_KEY",
  },
  native: {
    width: 728,
    height: 180,
    label: "Sponsored Partner Content",
    envKey: "VITE_ADSTERRA_NATIVE_KEY",
  },
};

export function getAdKey(slot: AdSlotId): string | null {
  const env = import.meta.env as Record<string, string | undefined>;
  if (slot === "sidebar") return env[AD_SLOTS[slot].envKey] || BAUVAL_SIDEBAR_BANNER.key;
  if (slot === "native") return env[AD_SLOTS[slot].envKey] || BAUVAL_NATIVE_BANNER.id;
  return env[AD_SLOTS[slot].envKey] || null;
}

export function getAdHost(): string {
  const env = import.meta.env as Record<string, string | undefined>;
  return env["VITE_ADSTERRA_HOST"] || "www.highperformanceformat.com";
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

/** Isolated, dark-styled iframe document for the Bauval native container widget. */
export function nativeBannerDocument(
  containerId: string = BAUVAL_NATIVE_BANNER.containerId,
  scriptSrc: string = BAUVAL_NATIVE_BANNER.scriptSrc,
) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank" rel="noopener noreferrer"><style>html,body{margin:0;padding:0;background:transparent;color-scheme:dark;font-family:system-ui,-apple-system,sans-serif;color:#e5e7eb;overflow-x:hidden;}#${containerId}{width:100%;}#${containerId} img{max-width:100%;height:auto;border-radius:10px;}#${containerId} a{color:inherit;text-decoration:none;}</style></head><body><div id="${containerId}"></div><script async fetchpriority="high" data-cfasync="false" src="${scriptSrc}"></script><script>(function(){var el=document.getElementById(${JSON.stringify(containerId)});if(!el||!window.parent)return;var last=0;var send=function(){var h=Math.ceil(document.body.scrollHeight||el.scrollHeight||0);if(h>0&&h!==last){last=h;window.parent.postMessage({type:"shadow-native-ad-resize",id:${JSON.stringify(containerId)},height:h},"*");}};if(typeof ResizeObserver!=="undefined"){new ResizeObserver(send).observe(document.body);}if(typeof MutationObserver!=="undefined"){new MutationObserver(send).observe(el,{childList:true,subtree:true});}window.addEventListener("load",send);setTimeout(send,400);setTimeout(send,1500);})();</script></body></html>`;
}
