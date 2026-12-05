"use client";

import { useId } from "react";
import { OUTCOMES, outcomeLabel, type OutcomeName } from "@/lib/domain";
import { odds as fmtOdds } from "@/lib/format";
import type { QuoteView } from "@/hooks/use-market-reads";

interface PricesProps {
  home: string;
  away: string;
  quotes: readonly (QuoteView | null)[];
  feedFairOdds: readonly number[] | null;
  selected: OutcomeName;
  onSelect: (o: OutcomeName) => void;
  showFair: boolean;
  onToggleFair: (v: boolean) => void;
  closed: boolean;
  loading: boolean;
}

export function Prices({ home, away, quotes, feedFairOdds, selected, onSelect, showFair, onToggleFair, closed, loading }: PricesProps) {
  const groupId = useId();
  const hasBook = quotes.some((q) => q !== null);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <p id={groupId} className="text-[0.875rem] font-medium text-ink-2">
          Match Odds
        </p>
        <label className="inline-flex cursor-pointer items-center gap-2 text-[0.8125rem] text-muted">
          <input type="checkbox" className="size-4 accent-black" checked={showFair || !hasBook} disabled={!hasBook} onChange={(e) => onToggleFair(e.target.checked)} />
          Show fair odds
        </label>
      </div>
      <div role="radiogroup" aria-labelledby={groupId} className="grid grid-cols-3 gap-2">
        {OUTCOMES.map((o, i) => {
          const q = quotes[i] ?? null;
          const fair = q?.fairOdds ?? feedFairOdds?.[i] ?? null;
          const active = selected === o;
          const name = o === "HOME" ? "Home" : o === "AWAY" ? "Away" : "Draw";
          return (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onSelect(o)}
              className={`flex min-h-[84px] flex-col items-start justify-between rounded-[12px] border px-3 py-2.5 text-left transition-colors ${
                active ? "border-ink bg-raised shadow-[inset_0_0_0_1px_var(--ink)]" : "border-line bg-raised hover:border-line-strong"
              }`}
            >
              <span className="w-full truncate text-[0.8125rem] text-muted" title={outcomeLabel(o, home, away)}>
                {name}
                <span className="sr-only"> ({outcomeLabel(o, home, away)})</span>
              </span>
              {loading ? (
                <span aria-hidden className="skeleton block h-7 w-14" />
              ) : (
                <span className={`num text-[1.625rem] leading-none font-medium ${closed ? "text-muted line-through decoration-1" : "text-ink"}`}>
                  {q ? fmtOdds(q.bookOdds) : fair ? fmtOdds(fair) : "–"}
                </span>
              )}
              <span className="num min-h-4 text-[0.75rem] text-muted">{(showFair || !hasBook) && fair ? `fair ${fmtOdds(fair)}` : ""}</span>
            </button>
          );
        })}
      </div>
      {!hasBook && feedFairOdds ? <p className="text-[0.8125rem] text-muted">Feed fair odds. Book prices appear once the markets are deployed.</p> : null}
      <p className="text-[0.75rem] text-faint">Odds model: published assumptions</p>
    </div>
  );
}
