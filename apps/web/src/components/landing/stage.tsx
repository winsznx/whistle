"use client";

import { LiveMarket } from "@/components/market/live-market";
import { useBoard } from "@/components/board/live-board";
import { GuidedButton, useGuidedRun } from "@/components/guided/guided-run-provider";
import { GuidedPanel } from "@/components/guided/guided-panel";
import { EventCards } from "./event-cards";

const GUIDED_LABEL = "Condensed replay of a real match · StatsBomb data · real event timing";

export function Stage() {
  const { run, phase } = useGuidedRun();
  const { views } = useBoard();
  const guidedMatchId = run && phase !== "idle" ? run.matchId : null;
  const liveMatchId = views?.find((v) => v.view.status === "LIVE" || v.view.status === "HALF_TIME")?.match.id ?? null;
  const matchId = guidedMatchId ?? liveMatchId;
  const guidedLabel = guidedMatchId !== null ? (views?.find((v) => v.match.id === guidedMatchId)?.match.replayLabel ?? GUIDED_LABEL) : undefined;

  return (
    <section id="stage" aria-label="Live market" className="stage scroll-mt-24 p-3 sm:p-6 lg:p-10" data-testid="stage">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-10">
        <div className="panel-object relative z-0 min-h-[360px] p-5 sm:p-6 lg:min-h-[560px]">
          {matchId !== null ? (
            <LiveMarket key={matchId} matchId={matchId} variant="stage" labelOverride={guidedLabel} />
          ) : (
            <div className="flex h-full min-h-[310px] flex-col justify-between gap-6 lg:min-h-[500px]" data-testid="stage-empty">
              <div className="flex flex-col gap-3">
                <p className="text-[1.375rem] leading-tight font-semibold tracking-tight">No match is live right now.</p>
                <p className="max-w-[440px] text-[0.9375rem] text-ink-2">
                  Start the guided run and this panel becomes the real market: prices, the bet stop on a goal, and every bet with its transaction.
                </p>
              </div>
              <GuidedButton className="self-start" />
            </div>
          )}
        </div>
        <div className="relative z-10">
          <EventCards matchId={matchId} />
        </div>
      </div>
      <div className="panel-object mt-5 p-5 sm:p-6 lg:mt-10">
        <GuidedPanel />
      </div>
    </section>
  );
}
