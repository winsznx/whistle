"use client";

import { useState } from "react";
import { CHAIN } from "@whistle/shared";
import { chainName, VENUES, type VenueId } from "@/lib/chains";
import type { OutcomeName } from "@/lib/domain";
import { DEFAULT_MAX_PRICE_AGE_MS, latestStopKind, marketPhase, stopReason } from "@/lib/phase";
import { ApiErrorNotice, Notice, RpcErrorNotice } from "@/components/ui/notice";
import { StatusPill } from "@/components/ui/status-pill";
import { ReplayLabel } from "@/components/ui/tags";
import { useNow } from "@/hooks/use-now";
import { useMarketReads } from "@/hooks/use-market-reads";
import { useMatchData } from "@/hooks/use-match-data";
import { useWalletFor } from "@/hooks/use-wallet-for";
import { ActivityPanel } from "./activity-panel";
import { BetSlip } from "./bet-slip";
import { ExchangePanel } from "./exchange-panel";
import { PlaysTimeline } from "./plays-timeline";
import { Prices } from "./prices";
import { StatusStrip } from "./status-strip";

interface LiveMarketProps {
  matchId: number;
  variant: "full" | "stage";
  labelOverride?: string;
}

export function LiveMarket({ matchId, variant, labelOverride }: LiveMarketProps) {
  const [venue, setVenue] = useState<VenueId>(CHAIN.baseSepolia);
  const [tab, setTab] = useState<"book" | "exchange">("book");
  const [outcome, setOutcome] = useState<OutcomeName>("HOME");
  const [showFair, setShowFair] = useState(false);

  const { matchQuery, timelineQuery, plays, tick, view } = useMatchData(matchId);
  const reads = useMarketReads(venue, matchId, matchQuery.status !== "error" || Boolean(matchQuery.data));
  const wallet = useWalletFor(venue);
  const now = useNow(500);

  const match = matchQuery.data;
  const mirror = reads.mirror;
  const maxPriceAgeMs = reads.params?.maxPriceAgeMs ?? DEFAULT_MAX_PRICE_AGE_MS;
  const feedHeartbeatAge = tick && now > 0 ? Math.max(0, now - tick.receivedMs) : null;
  const heartbeatAgeMs = mirror ? reads.heartbeatAgeMs : feedHeartbeatAge;
  const status = mirror ? mirror.status : (view?.status ?? null);
  const open = mirror ? mirror.open : (view?.open ?? false);
  const phase =
    status === null || (now === 0 && status === "LIVE") ? null : marketPhase({ status, open, heartbeatAgeMs, maxPriceAgeMs });
  const stopKind = latestStopKind(plays);
  const homeGoals = mirror?.homeGoals ?? view?.homeGoals ?? 0;
  const awayGoals = mirror?.awayGoals ?? view?.awayGoals ?? 0;
  const minute = Math.max(mirror?.minute ?? 0, view?.minute ?? 0);
  const betDelayMs = reads.params?.betDelayMs ?? match?.params.betDelayMs ?? null;
  const label = labelOverride ?? match?.label ?? match?.replayLabel ?? null;
  const finished = status === "FINISHED" || status === "ABANDONED";

  if (matchQuery.notFound) return null;

  if (!match) {
    if (matchQuery.status === "error") {
      return <ApiErrorNotice retryInSeconds={matchQuery.retryInSeconds} onRetry={() => void matchQuery.refetch()} />;
    }
    return (
      <div className="flex flex-col gap-4" aria-busy="true" data-testid="market-loading">
        <span aria-hidden className="skeleton block h-9 w-2/3" />
        <span aria-hidden className="skeleton block h-12" />
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => (
            <span key={i} aria-hidden className="skeleton block h-[84px]" />
          ))}
        </div>
        <p className="text-[0.875rem] text-muted">Reading the feed on Unichain…</p>
      </div>
    );
  }

  const header =
    variant === "full" ? (
      <header className="flex flex-col gap-3">
        <h1 className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[2rem] leading-tight font-semibold tracking-tight sm:text-[2.75rem]">
          <span>{match.home}</span>
          <span className="num font-medium">
            {homeGoals}–{awayGoals}
          </span>
          <span>{match.away}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-3">
          <span className="num text-lg text-ink-2">{minute}&apos;</span>
          {phase ? <StatusPill phase={phase} /> : null}
        </div>
        {label ? <ReplayLabel text={label} /> : null}
      </header>
    ) : (
      <header className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <p className="flex flex-wrap items-baseline gap-x-2.5 text-[1.375rem] leading-tight font-semibold tracking-tight">
            <span>{match.home}</span>
            <span className="num font-medium">
              {homeGoals}–{awayGoals}
            </span>
            <span>{match.away}</span>
          </p>
          <span className="num pt-1 text-[0.9375rem] text-ink-2">{minute}&apos;</span>
        </div>
        {label ? <ReplayLabel text={label} /> : null}
      </header>
    );

  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="segmented" role="group" aria-label="Venue">
        {VENUES.map((id) => (
          <button key={id} type="button" aria-pressed={venue === id} onClick={() => setVenue(id)}>
            {chainName(id)}
          </button>
        ))}
      </div>
      <div className="segmented" role="tablist" aria-label="Market type">
        <button type="button" role="tab" aria-selected={tab === "book"} aria-controls={`panel-${matchId}`} onClick={() => setTab("book")}>
          Book
        </button>
        <button type="button" role="tab" aria-selected={tab === "exchange"} aria-controls={`panel-${matchId}`} onClick={() => setTab("exchange")}>
          Exchange
        </button>
      </div>
    </div>
  );

  const notices = (
    <>
      {matchQuery.status === "error" ? <ApiErrorNotice retryInSeconds={matchQuery.retryInSeconds} onRetry={() => void matchQuery.refetch()} /> : null}
      {reads.rpcError ? <RpcErrorNotice chainId={venue} lastKnownMs={reads.lastOkMs} /> : null}
      {wallet.readiness === "wrong-chain" && reads.deployed ? (
        <Notice
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={wallet.switchToChain}>
              Switch to {chainName(venue)}
            </button>
          }
        >
          Your wallet is on another network. This market is on {chainName(venue)}.
        </Notice>
      ) : null}
      {!reads.deployed ? <Notice>Contracts not deployed yet on {chainName(venue)}. Prices shown are the feed&apos;s fair odds.</Notice> : null}
    </>
  );

  const book = (
    <div className={variant === "full" ? "grid gap-6 md:grid-cols-[1fr_minmax(280px,360px)]" : "flex flex-col gap-5"}>
      <Prices
        home={match.home}
        away={match.away}
        quotes={reads.quotes}
        feedFairOdds={tick?.fairOdds ?? mirror?.fairOdds ?? null}
        selected={outcome}
        onSelect={setOutcome}
        showFair={showFair}
        onToggleFair={setShowFair}
        closed={phase !== null && phase !== "open"}
        loading={reads.loading}
      />
      <BetSlip chainId={venue} matchId={matchId} home={match.home} away={match.away} outcome={outcome} phase={phase} reads={reads} plays={plays} />
    </div>
  );

  const marketBody = (
    <div id={`panel-${matchId}`} role="tabpanel" aria-label={tab === "book" ? "Book" : "Exchange"}>
      {tab === "book" ? (
        book
      ) : (
        <ExchangePanel chainId={venue} matchId={matchId} home={match.home} away={match.away} outcome={outcome} onOutcome={setOutcome} phase={phase} plays={plays} matchFinished={finished} />
      )}
    </div>
  );

  const strip = (
    <StatusStrip
      phase={phase}
      betDelayMs={betDelayMs}
      heartbeatAgeMs={heartbeatAgeMs}
      stopReason={stopKind ? stopReason(stopKind) : null}
      homeGoals={homeGoals}
      awayGoals={awayGoals}
    />
  );

  if (variant === "stage") {
    return (
      <div className="flex flex-col gap-4" data-testid="live-market" data-match-id={matchId}>
        {header}
        {strip}
        {controls}
        {notices}
        {marketBody}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="live-market" data-match-id={matchId}>
      {header}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-5">
          {strip}
          {controls}
          {notices}
          <div className="panel p-5 sm:p-6">{marketBody}</div>
          <PlaysTimeline plays={plays} home={match.home} away={match.away} loading={timelineQuery.isPending} />
        </div>
        <aside className="flex flex-col gap-6 lg:sticky lg:top-24 lg:self-start">
          <ActivityPanel chainId={venue} matchId={matchId} home={match.home} away={match.away} />
        </aside>
      </div>
    </div>
  );
}
