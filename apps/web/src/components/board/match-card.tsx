import Link from "next/link";
import { StatusPill, type MarketPhase } from "@/components/ui/status-pill";
import { seconds } from "@/lib/format";
import { chainShort } from "@/lib/chains";
import type { LiveMatchView } from "@/hooks/use-match-data";

export function boardPhase(view: LiveMatchView): MarketPhase {
  switch (view.status) {
    case "ABANDONED":
      return "abandoned";
    case "FINISHED":
      return "full-time";
    case "HALF_TIME":
      return "half-time";
    case "LIVE":
      return view.open ? "open" : "stop";
    default:
      return "scheduled";
  }
}

export function MatchCard({ view, chains, betDelayMs, label }: { view: LiveMatchView; chains: readonly number[]; betDelayMs: number | null; label: string | null }) {
  const phase = boardPhase(view);
  return (
    <Link
      href={`/match/${view.id}`}
      className="group flex flex-col gap-4 rounded-[24px] border border-line bg-raised p-5 transition-colors hover:border-line-strong focus-visible:outline-offset-4 sm:p-6"
      data-testid="match-card"
    >
      <div className="flex items-start justify-between gap-3">
        <StatusPill phase={phase} />
        <span className="num text-[0.9375rem] text-ink-2">{view.minute}&apos;</span>
      </div>
      <p className="flex flex-wrap items-baseline gap-x-2.5 text-[1.375rem] leading-tight font-semibold tracking-tight">
        <span>{view.home}</span>
        <span className="num font-medium">
          {view.homeGoals}–{view.awayGoals}
        </span>
        <span>{view.away}</span>
      </p>
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted">
        {betDelayMs !== null ? (
          <span>
            Bet delay <span className="num">{seconds(betDelayMs)}</span>
          </span>
        ) : null}
        <span>{chains.map(chainShort).join(" · ")}</span>
        {label ? <span className="w-full truncate" title={label}>{label.split(" · ")[0]}</span> : null}
      </div>
    </Link>
  );
}

export function MatchCardSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4 rounded-[24px] border border-line p-5 sm:p-6">
      <div className="flex justify-between">
        <span className="skeleton block h-7 w-20 rounded-full" />
        <span className="skeleton block h-5 w-8" />
      </div>
      <span className="skeleton block h-7 w-4/5" />
      <span className="skeleton block h-4 w-1/2" />
    </div>
  );
}
