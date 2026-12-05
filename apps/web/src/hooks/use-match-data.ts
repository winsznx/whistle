"use client";

import { useMemo } from "react";
import { api, type Hop, type MatchSummary, type TimelineEntry } from "@/lib/api";
import { CHAIN } from "@whistle/shared";
import type { MatchStatusName } from "@/lib/domain";
import type { LiveState, MirroredEvent, PlayEvent, TickState } from "@/lib/live-store";
import { useLive } from "@/components/layout/live-provider";
import { useApiQuery } from "./use-api-query";

const EMPTY_PLAYS: readonly PlayEvent[] = [];

export interface MergedPlay extends TimelineEntry {
  key: string;
}

type HopName = "reactive" | "relay_base" | "relay_unichain";

function hopsFromMirrored(feedTx: string | null, mirrored: readonly MirroredEvent[]): Partial<Record<HopName, Hop>> {
  if (!feedTx) return {};
  const target = feedTx.toLowerCase();
  const out: Partial<Record<HopName, Hop>> = {};
  for (const m of mirrored) {
    if (m.kind !== "play" || m.originTx.toLowerCase() !== target) continue;
    out[m.hop] = { tx: m.tx, blockMs: m.blockMs, deltaMs: m.deltaMs, chainId: m.chainId };
  }
  return out;
}

export function mergePlays(timeline: readonly TimelineEntry[] | undefined, live: readonly PlayEvent[], mirrored: readonly MirroredEvent[]): MergedPlay[] {
  const bySeq = new Map<number, TimelineEntry>();
  for (const t of timeline ?? []) bySeq.set(t.seq, t);
  for (const p of live) {
    const existing = bySeq.get(p.seq);
    bySeq.set(p.seq, {
      seq: p.seq,
      kind: p.kind,
      team: p.team,
      homeGoals: p.homeGoals,
      awayGoals: p.awayGoals,
      minute: p.minute,
      open: p.open,
      trueMs: existing?.trueMs ?? p.trueMs,
      postedMs: existing?.postedMs ?? p.postedMs,
      feedTx: existing?.feedTx ?? p.feedTx,
      hops: existing?.hops ?? { reactive: null, relay_base: null, relay_unichain: null },
    });
  }
  return [...bySeq.values()]
    .map((entry) => {
      const fromLive = hopsFromMirrored(entry.feedTx, mirrored);
      return {
        ...entry,
        key: `${entry.seq}`,
        hops: {
          reactive: entry.hops.reactive ?? fromLive.reactive ?? null,
          relay_base: entry.hops.relay_base ?? fromLive.relay_base ?? null,
          relay_unichain: entry.hops.relay_unichain ?? fromLive.relay_unichain ?? null,
        },
      };
    })
    .sort((a, b) => b.seq - a.seq);
}

export interface LiveMatchView {
  id: number;
  home: string;
  away: string;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  status: MatchStatusName;
  open: boolean;
  seq: number | null;
}

export function overlayMatch(match: MatchSummary, latest: MergedPlay | PlayEvent | undefined, tick: TickState | undefined): LiveMatchView {
  const useLatest = latest !== undefined;
  const latestStatus = latest && "status" in latest ? latest.status : null;
  return {
    id: match.id,
    home: match.home,
    away: match.away,
    homeGoals: useLatest ? latest.homeGoals : match.homeGoals,
    awayGoals: useLatest ? latest.awayGoals : match.awayGoals,
    minute: useLatest ? Math.max(latest.minute, match.minute) : match.minute,
    status: latestStatus ?? match.status,
    open: tick && (!latest || tick.seq >= latest.seq) ? tick.open : useLatest ? latest.open : match.open,
    seq: tick?.seq ?? (useLatest ? latest.seq : null),
  };
}

const selectPlays = (id: number) => (s: LiveState) => s.plays[id] ?? EMPTY_PLAYS;
const selectTick = (id: number) => (s: LiveState) => s.ticks[id];
const selectMirrored = (s: LiveState) => s.mirrored;

export function useMatchData(matchId: number) {
  const matchQuery = useApiQuery({ queryKey: ["match", matchId], queryFn: () => api.match(matchId), refetchIntervalMs: 15_000 });
  const timelineQuery = useApiQuery({ queryKey: ["timeline", matchId], queryFn: () => api.timeline(matchId), refetchIntervalMs: 20_000, enabled: !matchQuery.notFound });
  const livePlays = useLive(useMemo(() => selectPlays(matchId), [matchId]));
  const tick = useLive(useMemo(() => selectTick(matchId), [matchId]));
  const mirrored = useLive(selectMirrored);

  const plays = useMemo(() => mergePlays(timelineQuery.data, livePlays, mirrored), [timelineQuery.data, livePlays, mirrored]);
  const latest = plays[0];

  const derivedStatus = useMemo<MatchStatusName | null>(() => {
    for (const p of plays) {
      if (p.kind === "ABANDONED") return "ABANDONED";
      if (p.kind === "FULL_TIME") return "FINISHED";
      if (p.kind === "HALF_TIME") return "HALF_TIME";
      if (p.kind === "KICK_OFF" || p.kind === "SECOND_HALF") return "LIVE";
    }
    return null;
  }, [plays]);

  const view = useMemo(() => {
    if (!matchQuery.data) return null;
    const base = overlayMatch(matchQuery.data, latest, tick);
    return { ...base, status: derivedStatus ?? base.status };
  }, [matchQuery.data, latest, tick, derivedStatus]);

  return { matchQuery, timelineQuery, plays, tick, view };
}

export const HOP_LABEL: Record<HopName, string> = {
  reactive: "Reactive",
  relay_base: "Base",
  relay_unichain: "Unichain market",
};

export const HOP_CHAIN: Record<HopName, number> = {
  reactive: CHAIN.lasna,
  relay_base: CHAIN.baseSepolia,
  relay_unichain: CHAIN.unichainSepolia,
};
