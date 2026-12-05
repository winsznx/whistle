"use client";

import { useMemo } from "react";
import { CHAIN } from "@whistle/shared";
import { api, type ApiBet, type GuidedStep } from "@/lib/api";
import { chainName, chainShort } from "@/lib/chains";
import { betKey } from "@/lib/live-store";
import { voidReasonLabel } from "@/lib/domain";
import { signedSeconds } from "@/lib/format";
import { ProgressBar } from "@/components/ui/progress";
import { TxLink } from "@/components/ui/tx-link";
import { BotTag, ControlTag } from "@/components/ui/tags";
import { useLive } from "@/components/layout/live-provider";
import { useApiQuery } from "@/hooks/use-api-query";
import { useNow } from "@/hooks/use-now";
import { GuidedButton, useGuidedRun } from "./guided-run-provider";

const RUN_LENGTH_MS = 55_000;

function stepText(step: GuidedStep): string {
  const chain = step.chainId ? chainName(step.chainId) : null;
  switch (step.step) {
    case "listed":
      return "Match listed on the Unichain feed";
    case "kickoff":
      return "Kick-off. Markets open";
    case "offer_posted":
      return "Maker bot posts a lapse and a keep offer";
    case "honest_bet_queued":
      return chain ? `Guided bet queued on ${chain}` : "Guided bet queued";
    case "goal_true":
      return "Goal in the real match";
    case "snipe_sent":
      return chain ? `Courtside bot bets before the feed knows, ${chainShort(step.chainId ?? 0)}` : "Courtside bot bets before the feed knows";
    case "goal_posted":
      return "Feed posts the goal. Bet stop";
    case "bet_start":
      return "Bet start. Markets reopen";
    case "full_time":
      return "Full-time with the real score";
    case "settled":
      return chain ? `Bets settled on ${chain}` : "Bets settled";
    case "claimed":
      return chain ? `Guided bet claimed on ${chain}` : "Guided bet claimed";
    case "done":
      return "Run complete";
    case "failed":
      return step.detail ? `Run stopped: ${step.detail}` : "Run stopped";
    default:
      return step.step.replace(/_/g, " ");
  }
}

function SnipeOutcomes({ matchId }: { matchId: number }) {
  const history = useApiQuery({ queryKey: ["bets", "match", matchId, "all"], queryFn: () => api.bets({ match: matchId }), refetchIntervalMs: 5_000 });
  const live = useLive((s) => s.bets);
  const snipes = useMemo(() => {
    const map = new Map<string, ApiBet>();
    for (const b of history.data?.items ?? []) if (b.matchId === matchId && b.botTag === "courtside") map.set(betKey(b), b);
    for (const b of live) if (b.matchId === matchId && b.botTag === "courtside") map.set(betKey(b), b);
    return [...map.values()].sort((a, b) => Number(b.isControl) - Number(a.isControl) || a.chainId - b.chainId);
  }, [history.data, live, matchId]);

  if (snipes.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4" data-testid="snipe-outcomes">
      <p className="flex items-center gap-2 text-[0.875rem] font-semibold">
        Courtside bot <BotTag />
      </p>
      <ul className="flex flex-col gap-1.5">
        {snipes.map((b) => {
          const market = `${b.kind === "exchange_take" ? "Whistle exchange" : b.isControl ? "Control book" : "Whistle book"}, ${chainShort(b.chainId)}`;
          const result = b.state === "VOIDED" ? `Voided (${voidReasonLabel(b.voidReason)})` : b.state === "QUEUED" ? "Queued" : b.state === "LOST" ? "Lost" : "Matched";
          return (
            <li key={betKey(b)} className="flex flex-wrap items-center justify-between gap-2 text-[0.875rem]">
              <span className="flex items-center gap-1.5">
                {market}
                {b.isControl ? <ControlTag /> : null}
              </span>
              <span className="flex items-center gap-2">
                <span className={`font-medium ${b.state === "VOIDED" ? "" : b.isControl && b.state !== "QUEUED" ? "underline decoration-stop-line decoration-2 underline-offset-4" : ""}`}>{result}</span>
                <TxLink chainId={b.chainId} hash={b.finalTx ?? b.queueTx} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function GuidedPanel() {
  const { run, steps, phase, cooldownSeconds, startError, apiDown } = useGuidedRun();
  const now = useNow(250, phase === "running" || phase === "queued");
  const startedMs = run?.startedMs ?? steps[0]?.atMs ?? null;
  const elapsed = startedMs && now > 0 ? now - startedMs : 0;
  const pct = phase === "done" ? 100 : (elapsed / RUN_LENGTH_MS) * 100;

  if (!run) {
    return (
      <div className="flex flex-col gap-4" data-testid="guided-idle">
        <p className="text-[1.0625rem] font-semibold">Guided run</p>
        <p className="text-[0.9375rem] text-ink-2">
          One button plays a real goal through the real loop: the Unichain feed, Reactive Network, markets on Base and Unichain, and a bot that bets before the feed knows.
        </p>
        <p className="text-[0.8125rem] text-muted">Condensed replay · StatsBomb data · about 55 s · no wallet needed</p>
        {startError ? <p className="text-[0.875rem] text-danger">{startError}</p> : null}
        {apiDown ? <p className="text-[0.875rem] text-muted">Can&apos;t reach the Whistle data service right now.</p> : null}
        {cooldownSeconds !== null ? (
          <p className="num text-[0.875rem] text-muted">The last run just ended. Next run in {cooldownSeconds} s.</p>
        ) : null}
        <GuidedButton className="self-start" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="guided-panel" data-phase={phase}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[1.0625rem] font-semibold">Guided run</p>
        <span className="text-[0.8125rem] text-muted">{phase === "done" ? "Finished" : phase === "failed" ? "Stopped" : phase === "queued" ? "Queued" : "Running"}</span>
      </div>
      <p className="text-[0.8125rem] text-muted">Condensed replay. Every step below is a real testnet transaction.</p>
      <ProgressBar value={pct} label="Guided run progress" valueText={phase === "done" ? "Finished" : `${Math.round(elapsed / 1000)} of about 55 seconds`} />
      <ol className="grid gap-x-8 gap-y-2 md:grid-cols-2" aria-label="Guided run steps">
        {steps.length === 0 ? <li className="text-[0.875rem] text-muted">Waiting for the publisher to list the match…</li> : null}
        {steps.map((s, i) => (
          <li key={`${s.step}-${s.atMs}-${i}`} className="animate-float-in grid grid-cols-[64px_1fr] items-start gap-2 text-[0.875rem]">
            <span className="num whitespace-nowrap text-muted">{startedMs ? signedSeconds(s.atMs - startedMs) : ""}</span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className={s.step === "goal_posted" || s.step === "goal_true" ? "font-semibold" : ""}>{stepText(s)}</span>
              {s.tx ? <TxLink chainId={s.chainId ?? CHAIN.unichainSepolia} hash={s.tx} /> : null}
            </span>
          </li>
        ))}
      </ol>
      <SnipeOutcomes matchId={run.matchId} />
      {phase === "done" || phase === "failed" ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <GuidedButton variant="secondary" />
          {cooldownSeconds !== null ? <span className="num text-[0.8125rem] text-muted">Next run in {cooldownSeconds} s</span> : null}
        </div>
      ) : null}
    </div>
  );
}
