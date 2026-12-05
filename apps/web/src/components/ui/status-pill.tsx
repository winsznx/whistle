import type { ReactNode } from "react";

export type MarketPhase = "open" | "stop" | "stale" | "half-time" | "full-time" | "abandoned" | "scheduled" | "unknown";

const LABEL: Record<MarketPhase, string> = {
  open: "Open",
  stop: "Bet stop",
  stale: "Waiting for the feed",
  "half-time": "Half-time",
  "full-time": "Full-time",
  abandoned: "Abandoned",
  scheduled: "Not started",
  unknown: "Reading",
};

export function PhaseIcon({ phase, className = "" }: { phase: MarketPhase; className?: string }) {
  if (phase === "open") {
    return <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-full bg-open ${className}`} />;
  }
  if (phase === "stop") {
    return <span aria-hidden className={`inline-block h-3 w-2.5 shrink-0 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line ${className}`} />;
  }
  if (phase === "stale") {
    return <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-full border-[1.5px] border-dashed border-muted ${className}`} />;
  }
  if (phase === "abandoned") {
    return (
      <svg aria-hidden viewBox="0 0 10 10" className={`size-2.5 shrink-0 ${className}`}>
        <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (phase === "half-time" || phase === "full-time") {
    return <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-[2px] bg-ink ${className}`} />;
  }
  return <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-full border-[1.5px] border-faint ${className}`} />;
}

export function StatusPill({ phase, children }: { phase: MarketPhase; children?: ReactNode }) {
  const tone =
    phase === "open"
      ? "bg-open-wash text-open-ink"
      : phase === "stop"
        ? "bg-stop-wash text-stop-wash-ink ring-1 ring-inset ring-stop-line/40"
        : "bg-wash text-ink-2 ring-1 ring-inset ring-line";
  return (
    <span className={`inline-flex h-7 items-center gap-2 rounded-full px-3 text-[0.8125rem] font-semibold ${tone}`}>
      <PhaseIcon phase={phase} />
      {children ?? LABEL[phase]}
    </span>
  );
}
