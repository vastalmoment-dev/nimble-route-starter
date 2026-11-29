import { ExternalLink, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  AD_SLOTS,
  ARAPLHN_DIRECT_LINK,
  adsterraDocument,
  BAUVAL_COMPACT_BANNER,
  BAUVAL_LEADERBOARD_BANNER,
  BAUVAL_MOBILE_BANNER,
  BAUVAL_SIDEBAR_BANNER,
  BAUVAL_SKYSCRAPER_BANNER,
  type AdSlotId,
  type BauvalBannerSpec,
} from "@/lib/ads/config";
import { cn } from "@/lib/utils";

const AD_IFRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox";

type ViewportTier = "mobile" | "tablet" | "desktop";

function getViewportTier(): ViewportTier {
  if (typeof window === "undefined") return "desktop";
  const w = window.innerWidth;
  if (w < 640) return "mobile";
  if (w < 1024) return "tablet";
  return "desktop";
}

function useViewportTier(): ViewportTier {
  // Match SSR initial tier ("desktop") during hydration, then sync actual viewport width after mount.
  const [tier, setTier] = useState<ViewportTier>("desktop");

  useEffect(() => {
    const sync = () => setTier(getViewportTier());
    sync();
    window.addEventListener("resize", sync, { passive: true });
    return () => window.removeEventListener("resize", sync);
  }, []);

  return tier;
}

const FRAME_SIZE_CLASSES: Record<string, string> = {
  "160x300": "h-[300px] w-[160px]",
  "160x600": "h-[600px] w-[160px]",
  "320x50": "h-[50px] w-[320px] max-w-full",
  "468x60": "h-[60px] w-[468px] max-w-full",
  "728x90": "h-[90px] w-[728px] max-w-full",
};

function resolveBannerForSlot(slot: AdSlotId, tier: ViewportTier): BauvalBannerSpec | null {
  switch (slot) {
    case "sidebar":
      return BAUVAL_SIDEBAR_BANNER;
    case "skyscraper":
      return BAUVAL_SKYSCRAPER_BANNER;
    case "mobile-banner":
      return BAUVAL_MOBILE_BANNER;
    case "compact-banner":
      return tier === "mobile" ? BAUVAL_MOBILE_BANNER : BAUVAL_COMPACT_BANNER;
    case "leaderboard":
    case "native":
    case "rectangle":
    case "player-companion":
      if (tier === "mobile") return BAUVAL_MOBILE_BANNER;
      if (tier === "tablet") return BAUVAL_COMPACT_BANNER;
      return BAUVAL_LEADERBOARD_BANNER;
    default:
      return null;
  }
}

/**
 * Renders isolated, user-friendly display banners sized cleanly to the current breakpoint
 * (320x50 mobile, 468x60 compact/tablet, 728x90 desktop leaderboard, 160x300 sidebar,
 * 160x600 skyscraper) and an optional dismissible sponsored partner link card.
 */
export function AdSlot({
  slot,
  className,
  compact = false,
}: {
  slot: AdSlotId;
  className?: string;
  compact?: boolean;
}) {
  const cfg = AD_SLOTS[slot];
  const tier = useViewportTier();
  const [mounted, setMounted] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (dismissed) return null;

  if (slot === "direct-link") {
    return (
      <aside
        data-ad-slot={slot}
        aria-label="Sponsored partner link"
        className={cn(
          "overflow-hidden rounded-2xl border border-foreground/10 bg-surface/85 shadow-card backdrop-blur-sm",
          className,
        )}
      >
        <div
          className={cn(
            "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between",
            compact ? "px-4 py-3" : "px-5 py-4",
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-cerulean/30 bg-cerulean/10 text-cerulean">
              <Sparkles className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cerulean">
                Sponsored · Support SHADOW
              </p>
              <p className="mt-0.5 truncate text-sm font-semibold text-foreground">
                Keep streaming free — check out our featured partner offer
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={ARAPLHN_DIRECT_LINK.url}
              target="_blank"
              rel="sponsored noopener noreferrer"
              className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-xs font-semibold text-primary-foreground shadow-sm transition hover:brightness-110"
            >
              <span>Explore Partner</span>
              <ExternalLink className="size-3.5" />
            </a>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              aria-label="Hide advertisement"
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-foreground/10 text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
      </aside>
    );
  }

  const banner = resolveBannerForSlot(slot, tier);
  if (!banner) return null;
  const sizeKey = `${banner.width}x${banner.height}`;
  const frameClass = FRAME_SIZE_CLASSES[sizeKey] ?? "max-w-full";

  if (slot === "sidebar") {
    return (
      <aside
        data-ad-slot={slot}
        aria-label="Advertisement"
        className={cn(
          "shrink-0 overflow-hidden rounded-xl border border-foreground/10 bg-surface/60",
          frameClass,
          className,
        )}
      >
        {mounted && (
          <iframe
            title={cfg.label}
            srcDoc={adsterraDocument(banner.key, banner.width, banner.height, banner.scriptSrc)}
            width={banner.width}
            height={banner.height}
            scrolling="no"
            sandbox={AD_IFRAME_SANDBOX}
            className="block size-full border-0 bg-transparent"
          />
        )}
      </aside>
    );
  }

  if (slot === "skyscraper") {
    return (
      <aside
        data-ad-slot={slot}
        aria-label="Sponsored advertisement"
        className={cn(
          "flex w-[176px] shrink-0 flex-col items-center overflow-hidden rounded-2xl border border-foreground/10 bg-surface/80 p-2 shadow-card backdrop-blur-sm",
          className,
        )}
      >
        <div className="mb-1.5 flex w-full items-center justify-between gap-1 px-1">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Sponsored
          </span>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Hide advertisement"
            className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
        <div className={cn("overflow-hidden rounded-lg bg-background/40", frameClass)}>
          {mounted && (
            <iframe
              title={cfg.label}
              srcDoc={adsterraDocument(banner.key, banner.width, banner.height, banner.scriptSrc)}
              width={banner.width}
              height={banner.height}
              loading="lazy"
              scrolling="no"
              sandbox={AD_IFRAME_SANDBOX}
              className="block size-full border-0 bg-transparent"
            />
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside
      data-ad-slot={slot}
      aria-label="Sponsored advertisement"
      className={cn(
        "overflow-hidden rounded-2xl border border-foreground/10 bg-surface/80 shadow-card backdrop-blur-sm",
        className,
      )}
    >
      <div
        className={cn(
          "flex items-center justify-between gap-2 border-b border-foreground/10 bg-background/40",
          compact ? "px-3 py-1" : "px-4 py-1.5",
        )}
      >
        <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
          Sponsored
        </span>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Hide advertisement"
          className="inline-flex min-h-[28px] items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
        >
          <X className="size-3.5" />
          <span>Hide</span>
        </button>
      </div>
      <div className={cn("flex justify-center overflow-x-auto", compact ? "p-2" : "p-2.5 sm:p-3")}>
        <div className={cn("shrink-0 overflow-hidden rounded-lg", frameClass)}>
          {mounted && (
            <iframe
              key={banner.key}
              title={cfg.label}
              srcDoc={adsterraDocument(banner.key, banner.width, banner.height, banner.scriptSrc)}
              width={banner.width}
              height={banner.height}
              loading="lazy"
              scrolling="no"
              sandbox={AD_IFRAME_SANDBOX}
              className="block size-full border-0 bg-transparent"
            />
          )}
        </div>
      </div>
    </aside>
  );
}
