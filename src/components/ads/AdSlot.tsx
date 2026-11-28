import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  AD_SLOTS,
  adsterraDocument,
  BAUVAL_NATIVE_BANNER,
  BAUVAL_SIDEBAR_BANNER,
  nativeBannerDocument,
  type AdSlotId,
} from "@/lib/ads/config";
import { PROMO_BANNERS } from "@/lib/promo/banners";
import { cn } from "@/lib/utils";

const AD_IFRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/**
 * Renders the isolated 160x300 Bauval banner script inside `sidebar` vertical slots,
 * the modern sandboxed native banner card for `native` slots,
 * and the partner promo card for wide leaderboard / rectangle slots.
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
  const promo = PROMO_BANNERS[0]!;
  const [copied, setCopied] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [nearViewport, setNearViewport] = useState(false);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [nativeHeight, setNativeHeight] = useState<number>(compact ? 140 : cfg.height);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nativeContainerRef = useRef<HTMLElement | null>(null);
  const nativeIframeRef = useRef<HTMLIFrameElement | null>(null);
  const wide = cfg.width > cfg.height * 2;

  useEffect(() => {
    setMounted(true);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (slot !== "native") return;
    if (typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const el = nativeContainerRef.current;
    if (!el) {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [slot, dismissed]);

  useEffect(() => {
    if (slot !== "native") return;
    const onMessage = (event: MessageEvent) => {
      if (
        nativeIframeRef.current?.contentWindow &&
        event.source &&
        event.source !== nativeIframeRef.current.contentWindow
      ) {
        return;
      }
      const data = event.data as { type?: string; id?: string; height?: number } | null;
      if (
        data?.type === "shadow-native-ad-resize" &&
        data.id === BAUVAL_NATIVE_BANNER.containerId &&
        typeof data.height === "number" &&
        Number.isFinite(data.height)
      ) {
        setNativeHeight(Math.max(110, Math.min(compact ? 260 : 360, Math.ceil(data.height))));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [slot, compact]);

  if (slot === "sidebar") {
    return (
      <aside
        data-ad-slot={slot}
        aria-label="Advertisement"
        className={cn(
          "shrink-0 overflow-hidden rounded-xl border border-foreground/10 bg-surface/60",
          className,
        )}
        style={{ width: cfg.width, height: cfg.height }}
      >
        {mounted && (
          <iframe
            title={cfg.label}
            srcDoc={adsterraDocument(
              BAUVAL_SIDEBAR_BANNER.key,
              cfg.width,
              cfg.height,
              BAUVAL_SIDEBAR_BANNER.scriptSrc,
            )}
            width={cfg.width}
            height={cfg.height}
            scrolling="no"
            sandbox={AD_IFRAME_SANDBOX}
            className="block size-full border-0 bg-transparent"
          />
        )}
      </aside>
    );
  }

  if (slot === "native") {
    if (dismissed) return null;
    const shouldRenderFrame = mounted && nearViewport;
    return (
      <aside
        ref={nativeContainerRef}
        data-ad-slot={slot}
        aria-label="Sponsored advertisement"
        className={cn(
          "overflow-hidden rounded-2xl border border-foreground/10 bg-surface/85 shadow-card backdrop-blur-sm",
          className,
        )}
      >
        <div
          className={cn(
            "flex items-center justify-between gap-2 border-b border-foreground/10 bg-background/40",
            compact ? "px-3 py-1.5" : "px-4 py-2",
          )}
        >
          <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
            Sponsored · 18+
          </span>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Hide advertisement"
            className="inline-flex min-h-[32px] items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
          >
            <X className="size-3.5" />
            <span>Hide</span>
          </button>
        </div>
        <div className={cn("relative", compact ? "p-2.5 sm:p-3" : "p-3 sm:p-4")}>
          {!iframeLoaded && (
            <div
              aria-hidden="true"
              style={{ height: nativeHeight }}
              className="w-full rounded-xl skeleton-shimmer"
            />
          )}
          {shouldRenderFrame && (
            <iframe
              ref={nativeIframeRef}
              title={cfg.label}
              srcDoc={nativeBannerDocument(
                BAUVAL_NATIVE_BANNER.containerId,
                BAUVAL_NATIVE_BANNER.scriptSrc,
              )}
              sandbox={AD_IFRAME_SANDBOX}
              loading="eager"
              referrerPolicy="no-referrer-when-downgrade"
              onLoad={() => setIframeLoaded(true)}
              style={{ height: nativeHeight }}
              className={cn(
                "block w-full border-0 bg-transparent transition-[height,opacity] duration-200",
                !iframeLoaded && "pointer-events-none absolute inset-0 opacity-0",
              )}
            />
          )}
        </div>
      </aside>
    );
  }

  const copy = async () => {
    if (!promo.code) return;
    try {
      await navigator.clipboard.writeText(promo.code);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  return (
    <aside
      data-ad-slot={slot}
      aria-label={`Sponsored: ${promo.partner}`}
      className={cn("shrink-0 rounded-xl bg-brand-gradient p-px", className)}
      style={{ width: cfg.width, maxWidth: "100%" }}
    >
      <div
        className={cn(
          "flex size-full gap-3 rounded-[calc(0.75rem-1px)] bg-card p-3",
          wide ? "flex-row items-center" : "flex-col",
        )}
      >
        {promo.image && (
          <a
            href={promo.href}
            target="_blank"
            rel="sponsored noopener noreferrer"
            className="shrink-0"
          >
            <img
              src={promo.image}
              alt={`${promo.partner} promotional banner`}
              loading="lazy"
              decoding="async"
              className={cn("aspect-square rounded-lg object-cover", wide ? "h-16 w-16" : "w-full")}
            />
          </a>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
            Sponsored · {promo.partner}
          </p>
          <p className="mt-1 text-sm font-semibold leading-snug text-foreground">
            {promo.headline}
          </p>
        </div>
        <div className={cn("flex gap-2", wide ? "shrink-0 items-center" : "flex-col")}>
          {promo.code && (
            <button
              type="button"
              onClick={copy}
              className="rounded-md border border-dashed border-cerulean/60 px-2 py-1 font-mono text-xs font-bold tracking-wider text-cerulean"
            >
              {copied ? "Copied!" : promo.code}
            </button>
          )}
          <a
            href={promo.href}
            target="_blank"
            rel="sponsored noopener noreferrer"
            className="rounded-md bg-brand-gradient px-3 py-1.5 text-center text-xs font-semibold text-primary-foreground"
          >
            {promo.ctaLabel}
          </a>
        </div>
        <p className="text-[9px] text-muted-foreground">18+ · T&Cs apply</p>
      </div>
    </aside>
  );
}
