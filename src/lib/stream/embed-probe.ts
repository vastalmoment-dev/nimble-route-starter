export interface ProbeableEmbed {
  label: string;
  url: string;
  available?: boolean;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function blocksFraming(res: Response): boolean {
  const xfo = (res.headers.get("x-frame-options") ?? "").toUpperCase();
  if (xfo.includes("DENY") || xfo.includes("SAMEORIGIN")) return true;
  const csp = (res.headers.get("content-security-policy") ?? "").toLowerCase();
  const fa = /frame-ancestors\s+([^;]+)/.exec(csp)?.[1];
  if (fa && (fa.includes("'none'") || fa.includes("'self'")) && !fa.includes("*")) {
    return true;
  }
  return false;
}

function looksLikeEdgeChallengeHtml(text: string): boolean {
  const lower = text.slice(0, 16000).toLowerCase();
  return (
    lower.includes("just a moment") ||
    lower.includes("cf-browser-verification") ||
    lower.includes("attention required")
  );
}

function looksPermanentlyUnavailableHtml(text: string): boolean {
  const lower = text.slice(0, 16000).toLowerCase();
  if (
    lower.includes("sandbox not allowed") ||
    lower.includes("sandbox is not allowed") ||
    lower.includes("remove sandbox from") ||
    lower.includes("remove the sandbox attribute") ||
    lower.includes("/assets/sbx.js")
  ) {
    return true;
  }
  if (
    lower.includes("video is restricted") ||
    lower.includes("this video is restricted") ||
    lower.includes("restricted for this domain") ||
    lower.includes("video embed restricted") ||
    lower.includes("embed restricted") ||
    lower.includes("domaine non autoris") ||
    lower.includes("file is no longer available") ||
    lower.includes("expired or has been deleted") ||
    lower.includes("cette vidéo a été supprimée") ||
    lower.includes("cette video a ete supprimee") ||
    lower.includes("cette vidéo n'est plus disponible") ||
    lower.includes("vidéo supprimée") ||
    lower.includes("vidéo indisponible") ||
    lower.includes("vidéo introuvable") ||
    lower.includes("video introuvable") ||
    lower.includes("ce fichier n'existe plus") ||
    lower.includes("cette ressource n'est plus disponible") ||
    lower.includes("fichier supprimé") ||
    lower.includes("fichier supprime") ||
    lower.includes("télécharger l'extension de lecture") ||
    lower.includes("telecharger l'extension de lecture") ||
    lower.includes("removed due to a copyright violation") ||
    lower.includes("removed due to copyright") ||
    lower.includes("file was deleted") ||
    lower.includes("deleted by the owner") ||
    lower.includes("domain not allowed") ||
    lower.includes("embedding has been disabled") ||
    lower.includes("video has been removed") ||
    lower.includes("this video has been deleted") ||
    lower.includes("error code: <span>404") ||
    lower.includes("error code: 404") ||
    lower.includes("error code: <span>410") ||
    lower.includes("error code: 410")
  ) {
    return true;
  }
  // Frembed legacy domains (frembed.one / frembed.com / frembed.pics) serve HTTP 200 migration notices pointing to frembed.rest.
  if (
    lower.includes("frembed.rest") &&
    (lower.includes("changé d'adresse") ||
      lower.includes("change d'adresse") ||
      lower.includes("nouvelle adresse") ||
      lower.includes("new domain") ||
      lower.includes("moved to"))
  ) {
    return true;
  }
  const titleMatch = /<title[^>]*>([^<]{0,200})<\/title>/i.exec(lower)?.[1] ?? "";
  if (
    /\b(404|410|not found|page introuvable|media unavailable|video unavailable|file not found)\b/i.test(
      titleMatch,
    ) ||
    /^error\s*[-–|]/i.test(titleMatch.trim())
  ) {
    return true;
  }
  return false;
}

function looksLikeUnavailableHtml(text: string): boolean {
  return looksLikeEdgeChallengeHtml(text) || looksPermanentlyUnavailableHtml(text);
}

function getProbeReferer(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (/uqload\./i.test(parsed.hostname)) {
      return undefined;
    }
    if (/(^|\.)megaplay\.buzz$/i.test(parsed.hostname)) {
      return "https://anilast.xyz/";
    }
    return `${parsed.origin}/`;
  } catch {
    return undefined;
  }
}

export type EmbedProbeStatus = "ok" | "cf_reachable" | "blocked_or_timeout" | "unavailable";

function hasCloudflareHeaders(res: Response): boolean {
  const server = (res.headers.get("server") ?? "").toLowerCase();
  return server.includes("cloudflare") || Boolean(res.headers.get("cf-ray"));
}

export async function classifyEmbedProbe(url: string, timeoutMs = 2600): Promise<EmbedProbeStatus> {
  try {
    const referer = getProbeReferer(url);
    const res = await fetch(url, {
      headers: {
        "User-Agent": BROWSER_UA,
        ...(referer ? { Referer: referer } : {}),
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,fr;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404 || res.status === 410) return "unavailable";
    if (blocksFraming(res)) return "unavailable";
    const text = await res.text().catch(() => "");
    if (looksPermanentlyUnavailableHtml(text)) return "unavailable";
    if (!res.ok) {
      if (
        (res.status === 403 || res.status === 503) &&
        (hasCloudflareHeaders(res) || looksLikeEdgeChallengeHtml(text))
      ) {
        return "cf_reachable";
      }
      return "blocked_or_timeout";
    }
    if (looksLikeEdgeChallengeHtml(text)) return "cf_reachable";
    if (text.length < 120) return "blocked_or_timeout";
    return "ok";
  } catch {
    return "blocked_or_timeout";
  }
}

export async function probeSingleEmbed(url: string, timeoutMs = 2600): Promise<boolean> {
  try {
    const referer = getProbeReferer(url);
    const res = await fetch(url, {
      headers: {
        "User-Agent": BROWSER_UA,
        ...(referer ? { Referer: referer } : {}),
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,fr;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    if (blocksFraming(res)) return false;
    const text = await res.text();
    if (text.length < 120) return false;
    if (looksLikeUnavailableHtml(text)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Probes candidate embed servers in parallel and removes unavailable ones.
 * If every probe fails (e.g. strict edge bot protection), falls back to the
 * original non-empty list marked `available: false` so client auto-failover can try them.
 */
export async function filterAvailableEmbeds<T extends ProbeableEmbed>(
  embeds: T[],
  maxProbe = 10,
): Promise<(T & { available: boolean })[]> {
  if (embeds.length === 0) return [];
  const head = embeds.slice(0, maxProbe);
  const tail = embeds.slice(maxProbe).map((e) => ({ ...e, available: false }));

  const results = await Promise.all(
    head.map(async (item) => ({
      ...item,
      available: await probeSingleEmbed(item.url),
    })),
  );

  const working = results.filter((r) => r.available);
  if (working.length > 0) {
    return working;
  }
  return [...results, ...tail];
}

/**
 * Probes candidate embed servers in parallel, dropping ONLY confirmed unavailable targets
 * (404/410, X-Frame-Options/CSP blocks, sandbox blockers, deleted/restricted notices).
 * Servers returning 403/429/5xx, Cloudflare JS challenges, or datacenter timeouts are kept in their
 * original priority order (`available: false`) so client iframes still load preferred players like bingeapi.st / frembed.
 */
export async function filterAndRankEmbeds<T extends ProbeableEmbed>(
  embeds: T[],
  maxProbe = 10,
): Promise<(T & { available: boolean })[]> {
  if (embeds.length === 0) return [];
  const head = embeds.slice(0, maxProbe);
  const tail = embeds.slice(maxProbe).map((e) => ({ ...e, available: false }));

  const probed = await Promise.all(
    head.map(async (item) => {
      const status = await classifyEmbedProbe(item.url);
      return { item, status };
    }),
  );

  const survivingHead = probed
    .filter((p) => p.status !== "unavailable")
    .map((p) => ({
      ...p.item,
      available: p.status === "ok" || p.status === "cf_reachable",
    }));

  if (survivingHead.length > 0 || tail.length > 0) {
    return [...survivingHead, ...tail];
  }
  return embeds.map((e) => ({ ...e, available: false }));
}
