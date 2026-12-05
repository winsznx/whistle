import type { PlayKindName } from "@whistle/shared";

/** Outcome indices as on-chain: 0 HOME, 1 DRAW, 2 AWAY. */
export type OutcomeIndex = 0 | 1 | 2;
export type Rand = () => number;

export const ODDS_ONE = 10_000;
export const MIN_ODDS = 10_100;
export const USDC = 1_000_000n;
const CENT = 10_000n;

/** Exponential inter-arrival time of a Poisson process with the given mean (PRD 15.4: 1 bet / 20 s). */
export function poissonDelayMs(meanMs: number, rand: Rand): number {
  const u = Math.min(Math.max(rand(), Number.EPSILON), 1 - Number.EPSILON);
  return Math.round(-Math.log(u) * meanMs);
}

/** Picks an outcome with probability proportional to 1 / fair odds (the fair probability). */
export function pickOutcome(fairOdds: readonly [number, number, number], rand: Rand): OutcomeIndex {
  const weights = fairOdds.map((o) => (o > 0 ? 1 / o : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let r = rand() * total;
  for (const i of [0, 1, 2] as const) {
    r -= weights[i] ?? 0;
    if (r < 0) return i;
  }
  return 2;
}

/** Uniform stake in [min, max] base units, rounded down to a cent. */
export function randomStake(min: bigint, max: bigint, rand: Rand): bigint {
  const span = Number(max - min);
  const raw = min + BigInt(Math.floor(rand() * (span + 1)));
  const rounded = (raw / CENT) * CENT;
  return rounded < min ? min : rounded;
}

/** Honest bettor accepts up to 2% worse than the quote it saw (PRD 15.4). */
export function minOddsFor(bookOdds: number): number {
  return Math.max(MIN_ODDS, Math.floor((bookOdds * 98) / 100));
}

/**
 * Stake scaled to what the wallet holds (PRD 20: faucet limits run out, bots scale stakes down).
 * Keeps `reserveShare` of the balance back for other markets. Returns null when even the minimum cannot be paid.
 */
export function scaleStake(desired: bigint, balance: bigint, minStake: bigint, reserveShare = 0.5): bigint | null {
  const usable = (balance * BigInt(Math.round((1 - reserveShare) * 1000))) / 1000n;
  if (usable >= desired) return desired;
  const rounded = (usable / CENT) * CENT;
  return rounded >= minStake ? rounded : null;
}

/** A base-unit amount from a truth message, or null when it is absent or not positive. */
export function positiveAmount(value: string | undefined): bigint | null {
  if (value === undefined) return null;
  const amount = BigInt(value);
  return amount > 0n ? amount : null;
}

const FAVOURS_TEAM: ReadonlySet<PlayKindName> = new Set(["GOAL", "OWN_GOAL", "PENALTY_SCORED", "PENALTY_AWARDED"]);

/**
 * The outcome a spectator would back right after a real event (PRD 15.4): a goal or a penalty favours the team in the
 * `team` field (scoring or awarded team, PRD 14.1), a red card favours the opponent of the carded team.
 */
export function favourableOutcome(kind: PlayKindName, team: number): OutcomeIndex | null {
  if (team !== 1 && team !== 2) return null;
  if (FAVOURS_TEAM.has(kind)) return team === 1 ? 0 : 2;
  if (kind === "RED_CARD") return team === 1 ? 2 : 0;
  return null;
}

export type Side = 0 | 1;
export const SIDE = { BACK: 0, LAY: 1 } as const;
export const PERSISTENCE = { LAPSE: 0, KEEP: 1 } as const;
export type Persistence = (typeof PERSISTENCE)[keyof typeof PERSISTENCE];

export interface Quote {
  outcome: OutcomeIndex;
  side: Side;
  odds: number;
  persistence: Persistence;
}

/**
 * Two-sided maker quotes around fair odds (PRD 15.4): the maker lays at fair - 3% (takers back at a price below fair)
 * and backs at fair + 3% (takers lay above fair). Half the offers lapse on bet stop, half are kept.
 */
export function makerQuotes(fairOdds: readonly [number, number, number], spreadBps: number, maxOdds: number): Quote[] {
  const quotes: Quote[] = [];
  for (const outcome of [0, 1, 2] as const) {
    const fair = fairOdds[outcome];
    if (!fair || fair <= MIN_ODDS) continue;
    const lay = Math.max(MIN_ODDS, Math.floor((fair * (10_000 - spreadBps)) / 10_000));
    const back = Math.min(maxOdds, Math.ceil((fair * (10_000 + spreadBps)) / 10_000));
    const layKeeps = outcome % 2 === 1;
    quotes.push({ outcome, side: SIDE.LAY, odds: lay, persistence: layKeeps ? PERSISTENCE.KEEP : PERSISTENCE.LAPSE });
    if (back > lay) quotes.push({ outcome, side: SIDE.BACK, odds: back, persistence: layKeeps ? PERSISTENCE.LAPSE : PERSISTENCE.KEEP });
  }
  return quotes;
}

/** Maker escrow (PRD 14.8): a LAY escrows size x (odds - 1) rounded up, a BACK escrows the size. */
export function makerEscrow(side: Side, size: bigint, odds: number): bigint {
  if (side === SIDE.BACK) return size;
  return (size * BigInt(odds - ODDS_ONE) + BigInt(ODDS_ONE - 1)) / BigInt(ODDS_ONE);
}

/** Largest offer size up to `desired` whose escrow fits `budget`, rounded down to a cent; null below `minSize`. */
export function sizeForBudget(side: Side, odds: number, desired: bigint, budget: bigint, minSize: bigint): bigint | null {
  if (makerEscrow(side, desired, odds) <= budget) return desired;
  const fit = side === SIDE.BACK ? budget : (budget * BigInt(ODDS_ONE)) / BigInt(odds - ODDS_ONE);
  const rounded = (fit / CENT) * CENT;
  return rounded >= minSize && makerEscrow(side, rounded, odds) <= budget ? rounded : null;
}

export interface OfferView {
  offerId: bigint;
  maker: string;
  outcome: number;
  side: number;
  odds: number;
  sizeRemaining: bigint;
  live: boolean;
}

/** Best price a backer can take: the highest-odds live LAY offer on the outcome with size left. */
export function bestBackOffer(offers: readonly OfferView[], outcome: OutcomeIndex, excludeMaker?: string): OfferView | null {
  let best: OfferView | null = null;
  for (const o of offers) {
    if (!o.live || o.side !== SIDE.LAY || o.outcome !== outcome || o.sizeRemaining <= 0n) continue;
    if (excludeMaker && o.maker.toLowerCase() === excludeMaker.toLowerCase()) continue;
    if (!best || o.odds > best.odds) best = o;
  }
  return best;
}
