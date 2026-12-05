import { z } from "zod";
import { apiBetSchema, apiOfferSchema, guidedStepSchema, healthSchema, matchStatusSchema, type ApiBet, type ApiOffer, type Health } from "./api";
import { toPlayKind } from "./domain";

const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)]).transform(Number);
const optNum = num.nullish().transform((v) => (v === undefined || v === null ? null : v));
const optStr = z.string().nullish().transform((v) => v ?? null);
const bool = z.union([z.boolean(), z.number()]).transform(Boolean);

export const playEventSchema = z.object({
  matchId: num,
  seq: num,
  kind: z.union([z.string(), z.number()]).transform(toPlayKind),
  team: num.nullish().transform((v) => v ?? 0),
  homeGoals: num.nullish().transform((v) => v ?? 0),
  awayGoals: num.nullish().transform((v) => v ?? 0),
  minute: num.nullish().transform((v) => v ?? 0),
  open: bool,
  status: matchStatusSchema,
  trueMs: optNum,
  postedMs: optNum,
  feedTx: optStr,
});
export type PlayEvent = z.infer<typeof playEventSchema>;

export const tickEventSchema = z.object({
  publisherMs: num,
  feedTx: optStr,
  matches: z.array(
    z.object({
      matchId: num,
      seq: num,
      open: bool,
      fairOdds: z.array(num).length(3),
    }),
  ),
});

export const mirroredEventSchema = z.object({
  originTx: z.string(),
  kind: z.enum(["play", "tick"]),
  hop: z.enum(["reactive", "relay_base", "relay_unichain"]),
  chainId: num,
  tx: z.string(),
  blockMs: optNum,
  deltaMs: optNum,
  matchId: optNum,
  seq: optNum,
});
export type MirroredEvent = z.infer<typeof mirroredEventSchema>;

export const runEventSchema = z.object({
  runId: z.union([z.string(), z.number()]).transform(String),
  mode: optStr,
  startedMs: optNum,
  endedMs: optNum,
});

export const guidedEventSchema = guidedStepSchema.extend({
  guidedId: z.union([z.string(), z.number()]).transform(String),
  matchId: num,
});
export type GuidedEvent = z.infer<typeof guidedEventSchema>;

export interface TickState {
  seq: number;
  open: boolean;
  fairOdds: [number, number, number];
  publisherMs: number;
  receivedMs: number;
}

export type StreamStatus = "connecting" | "open" | "reconnecting";

export type FeedItem =
  | { id: string; type: "play"; atMs: number; play: PlayEvent }
  | { id: string; type: "mirrored"; atMs: number; mirrored: MirroredEvent }
  | { id: string; type: "bet"; atMs: number; bet: ApiBet }
  | { id: string; type: "offer"; atMs: number; offer: ApiOffer };

export interface LiveState {
  status: StreamStatus;
  lastEventMs: number | null;
  ticks: Readonly<Record<number, TickState>>;
  plays: Readonly<Record<number, readonly PlayEvent[]>>;
  mirrored: readonly MirroredEvent[];
  bets: readonly ApiBet[];
  offers: Readonly<Record<string, ApiOffer>>;
  health: Health | null;
  guided: readonly GuidedEvent[];
  feed: readonly FeedItem[];
  runVersion: number;
}

const MAX_PLAYS_PER_MATCH = 60;
const MAX_MIRRORED = 400;
const MAX_BETS = 400;
const MAX_GUIDED = 200;
const MAX_FEED = 40;

export const INITIAL_LIVE_STATE: LiveState = {
  status: "connecting",
  lastEventMs: null,
  ticks: {},
  plays: {},
  mirrored: [],
  bets: [],
  offers: {},
  health: null,
  guided: [],
  feed: [],
  runVersion: 0,
};

function capped<T>(list: readonly T[], item: T, max: number): T[] {
  const next = [...list, item];
  return next.length > max ? next.slice(next.length - max) : next;
}

export function betKey(b: Pick<ApiBet, "chainId" | "market" | "betId">): string {
  return `${b.chainId}:${b.market.toLowerCase()}:${b.betId}`;
}

export function offerKey(o: Pick<ApiOffer, "chainId" | "offerId">): string {
  return `${o.chainId}:${o.offerId}`;
}

export type LiveEventType = "play" | "tick" | "mirrored" | "bet" | "offer" | "health" | "run" | "guided";

export const LIVE_EVENT_TYPES: readonly LiveEventType[] = ["play", "tick", "mirrored", "bet", "offer", "health", "run", "guided"];

export function reduceLiveEvent(state: LiveState, type: LiveEventType, data: unknown, nowMs: number): LiveState {
  switch (type) {
    case "play": {
      const parsed = playEventSchema.safeParse(data);
      if (!parsed.success) return state;
      const play = parsed.data;
      const existing = state.plays[play.matchId] ?? [];
      if (existing.some((p) => p.seq === play.seq)) return state;
      return {
        ...state,
        lastEventMs: nowMs,
        plays: { ...state.plays, [play.matchId]: capped(existing, play, MAX_PLAYS_PER_MATCH) },
        feed: capped(state.feed, { id: `play:${play.matchId}:${play.seq}`, type: "play", atMs: nowMs, play }, MAX_FEED),
      };
    }
    case "tick": {
      const parsed = tickEventSchema.safeParse(data);
      if (!parsed.success) return state;
      const ticks: Record<number, TickState> = { ...state.ticks };
      for (const m of parsed.data.matches) {
        const [h, d, a] = m.fairOdds;
        ticks[m.matchId] = {
          seq: m.seq,
          open: m.open,
          fairOdds: [h ?? 0, d ?? 0, a ?? 0],
          publisherMs: parsed.data.publisherMs,
          receivedMs: nowMs,
        };
      }
      return { ...state, lastEventMs: nowMs, ticks };
    }
    case "mirrored": {
      const parsed = mirroredEventSchema.safeParse(data);
      if (!parsed.success) return state;
      const m = parsed.data;
      const next = { ...state, lastEventMs: nowMs, mirrored: capped(state.mirrored, m, MAX_MIRRORED) };
      if (m.kind !== "play") return next;
      return { ...next, feed: capped(state.feed, { id: `mirrored:${m.originTx}:${m.hop}`, type: "mirrored", atMs: nowMs, mirrored: m }, MAX_FEED) };
    }
    case "bet": {
      const parsed = apiBetSchema.safeParse(data);
      if (!parsed.success) return state;
      const bet = parsed.data;
      const key = betKey(bet);
      const bets = [...state.bets.filter((b) => betKey(b) !== key), bet];
      return {
        ...state,
        lastEventMs: nowMs,
        bets: bets.length > MAX_BETS ? bets.slice(bets.length - MAX_BETS) : bets,
        feed: capped(state.feed, { id: `bet:${key}:${bet.state}`, type: "bet", atMs: nowMs, bet }, MAX_FEED),
      };
    }
    case "offer": {
      const parsed = apiOfferSchema.safeParse(data);
      if (!parsed.success) return state;
      const offer = parsed.data;
      return {
        ...state,
        lastEventMs: nowMs,
        offers: { ...state.offers, [offerKey(offer)]: offer },
        feed: capped(state.feed, { id: `offer:${offerKey(offer)}:${offer.state}`, type: "offer", atMs: nowMs, offer }, MAX_FEED),
      };
    }
    case "health": {
      const parsed = healthSchema.safeParse(data);
      return parsed.success ? { ...state, lastEventMs: nowMs, health: parsed.data } : state;
    }
    case "run": {
      const parsed = runEventSchema.safeParse(data);
      return parsed.success ? { ...state, lastEventMs: nowMs, runVersion: state.runVersion + 1 } : state;
    }
    case "guided": {
      const parsed = guidedEventSchema.safeParse(data);
      if (!parsed.success) return state;
      const g = parsed.data;
      if (state.guided.some((x) => x.guidedId === g.guidedId && x.step === g.step && x.atMs === g.atMs && x.tx === g.tx)) return state;
      return { ...state, lastEventMs: nowMs, guided: capped(state.guided, g, MAX_GUIDED) };
    }
  }
}

type Listener = () => void;

export class LiveStore {
  private state: LiveState = INITIAL_LIVE_STATE;
  private readonly listeners = new Set<Listener>();
  private readonly eventListeners = new Set<(type: LiveEventType, state: LiveState) => void>();

  getSnapshot = (): LiveState => this.state;

  getServerSnapshot = (): LiveState => INITIAL_LIVE_STATE;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  onEvent(listener: (type: LiveEventType, state: LiveState) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  setStatus(status: StreamStatus): void {
    if (this.state.status === status) return;
    this.state = { ...this.state, status };
    this.emit();
  }

  dispatch(type: LiveEventType, data: unknown): void {
    const next = reduceLiveEvent(this.state, type, data, Date.now());
    if (next === this.state) return;
    this.state = next;
    for (const l of this.eventListeners) l(type, next);
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
