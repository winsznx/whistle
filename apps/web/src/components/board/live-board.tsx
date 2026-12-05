"use client";

import { useMemo, useState } from "react";
import { api, type MatchesResponse } from "@/lib/api";
import { isBetStopKind, playLabel } from "@/lib/domain";
import type { LiveState } from "@/lib/live-store";
import { relativeStart, seconds } from "@/lib/format";
import { ApiErrorNotice, RpcErrorNotice } from "@/components/ui/notice";
import { useLive, useLiveEvent } from "@/components/layout/live-provider";
import { useApiQuery } from "@/hooks/use-api-query";
import { useBookTiming, useRelayPulse } from "@/hooks/use-chain-meta";
import { mergePlays, overlayMatch } from "@/hooks/use-match-data";
import { useNow } from "@/hooks/use-now";
import { MatchCard, MatchCardSkeleton } from "./match-card";

const STATUS_ORDER: Record<string, number> = { LIVE: 0, HALF_TIME: 1, SCHEDULED: 2, NONE: 3, FINISHED: 4, ABANDONED: 5 };

const selectPlays = (s: LiveState) => s.plays;
const selectTicks = (s: LiveState) => s.ticks;
const selectMirrored = (s: LiveState) => s.mirrored;

export function useBoard() {
  const query = useApiQuery({ queryKey: ["matches"], queryFn: api.matches, refetchIntervalMs: 15_000 });
  const plays = useLive(selectPlays);
  const ticks = useLive(selectTicks);
  const views = useMemo(() => {
    const data: MatchesResponse | undefined = query.data;
    if (!data) return null;
    return data.matches
      .map((m) => {
        const live = plays[m.id];
        const latest = live && live.length > 0 ? live.reduce((a, b) => (b.seq > a.seq ? b : a)) : undefined;
        return { match: m, view: overlayMatch(m, latest, ticks[m.id]) };
      })
      .sort((a, b) => (STATUS_ORDER[a.view.status] ?? 9) - (STATUS_ORDER[b.view.status] ?? 9) || b.match.id - a.match.id);
  }, [query.data, plays, ticks]);
  const nextStartMs = useMemo(() => {
    if (!query.data) return null;
    const candidates = [query.data.nextStartMs, ...query.data.matches.map((m) => m.nextStartMs)].filter((v): v is number => typeof v === "number");
    return candidates.length ? Math.min(...candidates) : null;
  }, [query.data]);
  return { query, views, nextStartMs };
}

function NotifyButton() {
  const [state, setState] = useState<"idle" | "on" | "denied" | "unsupported">("idle");
  useLiveEvent(
    (type, live) => {
      if (type !== "play") return;
      const latest = Object.values(live.plays)
        .flat()
        .at(-1);
      if (latest?.kind === "KICK_OFF") new Notification("A Whistle replay is live", { body: "Open the live board to watch the market." });
    },
    state === "on",
  );
  if (state === "on") return <p className="text-[0.875rem] text-muted">We&apos;ll notify this tab at the next kick-off.</p>;
  if (state === "denied") return <p className="text-[0.875rem] text-muted">Notifications are blocked for this site.</p>;
  if (state === "unsupported") return <p className="text-[0.875rem] text-muted">This browser can&apos;t show notifications.</p>;
  return (
    <button
      type="button"
      className="btn btn-secondary"
      onClick={() => {
        if (typeof Notification === "undefined") return setState("unsupported");
        void Notification.requestPermission().then((p) => setState(p === "granted" ? "on" : "denied"));
      }}
    >
      Notify me here
    </button>
  );
}

export function LiveStrip({ fallbackMatchId }: { fallbackMatchId: number | null }) {
  const plays = useLive(selectPlays);
  const mirrored = useLive(selectMirrored);
  const timeline = useApiQuery({
    queryKey: ["timeline", fallbackMatchId ?? 0],
    queryFn: () => api.timeline(fallbackMatchId ?? 0),
    enabled: fallbackMatchId !== null,
    refetchIntervalMs: 20_000,
  });
  const stop = useMemo(() => {
    const live = Object.values(plays)
      .flat()
      .filter((p) => isBetStopKind(p.kind))
      .sort((a, b) => (a.postedMs ?? 0) - (b.postedMs ?? 0))
      .at(-1);
    if (live) return mergePlays(undefined, [live], mirrored)[0] ?? null;
    if (!timeline.data) return null;
    return mergePlays(timeline.data, [], mirrored).find((p) => isBetStopKind(p.kind)) ?? null;
  }, [plays, mirrored, timeline.data]);
  const base = stop?.hops.relay_base?.deltaMs ?? null;
  const uni = stop?.hops.relay_unichain?.deltaMs ?? null;
  return (
    <p className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-[22px] border border-line bg-raised px-5 py-2 text-[0.9375rem]" data-testid="live-strip">
      <span aria-hidden className="inline-block h-3.5 w-2.5 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line" />
      {stop ? (
        <>
          <span className="font-medium">
            Last bet stop: {playLabel(stop.kind)} <span className="num">{stop.minute}&apos;</span>
          </span>
          <span className="text-muted">
            · Unichain feed → Base market <span className="num text-ink">{base !== null ? `in ${seconds(base)}` : "pending"}</span> · Unichain market{" "}
            <span className="num text-ink">{uni !== null ? `in ${seconds(uni)}` : "pending"}</span>
          </span>
        </>
      ) : (
        <span className="text-muted">No bet stop yet in the live matches. Each one appears here with its delivery time.</span>
      )}
    </p>
  );
}

export function LiveBoard() {
  const { query, views, nextStartMs } = useBoard();
  const { betDelayMs } = useBookTiming();
  const pulse = useRelayPulse();
  const now = useNow(30_000);
  const upcoming = views?.filter((v) => v.view.status !== "FINISHED" && v.view.status !== "ABANDONED") ?? [];
  const recent = views?.filter((v) => v.view.status === "FINISHED" || v.view.status === "ABANDONED").slice(0, 3) ?? [];

  return (
    <section aria-labelledby="board-title" className="flex flex-col gap-6" data-testid="live-board">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 id="board-title" className="text-[2rem] leading-tight font-semibold tracking-tight sm:text-[2.5rem]">
          Live and upcoming
        </h2>
      </div>
      <LiveStrip fallbackMatchId={upcoming.find((v) => v.view.status === "LIVE")?.match.id ?? null} />
      {query.status === "error" ? <ApiErrorNotice retryInSeconds={query.retryInSeconds} onRetry={() => void query.refetch()} /> : null}
      {pulse.failedChain ? <RpcErrorNotice chainId={pulse.failedChain} lastKnownMs={pulse.lastOkMs} /> : null}
      {views === null ? (
        query.status === "error" ? null : (
          <div className="flex flex-col gap-4" aria-busy="true" data-testid="board-loading">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <MatchCardSkeleton />
              <MatchCardSkeleton />
              <MatchCardSkeleton />
            </div>
            <p className="text-[0.9375rem] text-muted">Reading the feed on Unichain…</p>
          </div>
        )
      ) : upcoming.length === 0 ? (
        <div className="flex flex-col items-start gap-4 rounded-[24px] border border-dashed border-line-strong p-6 sm:p-8" data-testid="board-empty">
          <p className="max-w-[640px] text-[1.0625rem]">
            No match is live right now.{" "}
            {nextStartMs ? (
              <>
                The next replay starts <span className="num">{now > 0 ? relativeStart(nextStartMs, now) : "soon"}</span>.{" "}
              </>
            ) : null}
            Replays use real match events at real speed.
          </p>
          <NotifyButton />
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {upcoming.map(({ match, view }) => (
            <MatchCard key={match.id} view={view} chains={match.chains} betDelayMs={betDelayMs} label={match.replayLabel ?? match.label} />
          ))}
        </div>
      )}
      {recent.length > 0 ? (
        <div className="flex flex-col gap-3">
          <h3 className="text-base font-semibold text-ink-2">Recently finished</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {recent.map(({ match, view }) => (
              <MatchCard key={match.id} view={view} chains={match.chains} betDelayMs={betDelayMs} label={match.replayLabel ?? match.label} />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
