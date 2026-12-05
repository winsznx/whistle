"use client";

import { seconds } from "@/lib/format";
import { useBookTiming } from "@/hooks/use-chain-meta";

export function LimitsBox() {
  const { betDelayMs, skewMs } = useBookTiming();
  const bound = betDelayMs !== null && skewMs !== null ? betDelayMs + skewMs : null;
  return (
    <aside aria-labelledby="limits-title" className="rounded-[24px] border border-dashed border-ink-2 p-6 sm:p-8" data-testid="limits">
      <h2 id="limits-title" className="text-[1.25rem] font-semibold">
        Limits
      </h2>
      <p className="mt-3 max-w-[720px] text-[1.0625rem] text-ink-2">
        Whistle is as safe as the feed is fast: if the feed posts a goal more than{" "}
        {bound !== null ? <span className="num text-ink">{seconds(bound)}</span> : "the bet delay plus the clock allowance"} after it happens, a bet placed in between can be matched. The feed
        publisher is trusted for scores, as every sportsbook&apos;s data provider is.
      </p>
      <p className="mt-3 text-[0.8125rem] text-muted">
        {bound !== null ? "Bet delay plus clock allowance, read from the Base Sepolia book." : "The exact figure is read from the Base Sepolia book once the contracts are deployed."}
      </p>
    </aside>
  );
}
