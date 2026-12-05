import type { MatchStatusName } from "@whistle/shared";

/** The in-play odds model of PRD F-08. Every default is documented in docs/ODDS_MODEL.md. */
export interface OddsModelParams {
  /** Remaining goals per team are truncated at this count and the joint distribution renormalised. */
  maxGoals: number;
  /** Stoppage minutes added to 90 while the first half is played. */
  stoppageFirstHalf: number;
  /** Stoppage minutes added to 90 from half-time on. */
  stoppageSecondHalf: number;
  /** Multiplier on the carded team's remaining rate, per red card. An assumption, not calibrated. */
  redCardOwnFactor: number;
  /** Multiplier on the opponent's remaining rate, per red card. An assumption, not calibrated. */
  redCardOppFactor: number;
  minOdds: number;
  maxOdds: number;
}

export const DEFAULT_ODDS_PARAMS: OddsModelParams = {
  maxGoals: 10,
  stoppageFirstHalf: 2,
  stoppageSecondHalf: 4,
  redCardOwnFactor: 0.67,
  redCardOppFactor: 1.25,
  minOdds: 1.01,
  maxOdds: 1000,
};

export type Triple = [number, number, number];

/** Proportional de-margining: p_i = (1/o_i) / sum_j (1/o_j). */
export function demargin(odds: Triple): Triple {
  const inv = odds.map((o) => {
    if (!(o > 1)) throw new RangeError(`decimal odds must exceed 1, got ${o}`);
    return 1 / o;
  });
  const total = inv[0]! + inv[1]! + inv[2]!;
  return [inv[0]! / total, inv[1]! / total, inv[2]! / total];
}

function poissonPmf(lambda: number, maxGoals: number): number[] {
  const pmf = new Array<number>(maxGoals + 1);
  pmf[0] = Math.exp(-lambda);
  for (let k = 1; k <= maxGoals; k += 1) pmf[k] = (pmf[k - 1]! * lambda) / k;
  return pmf;
}

/**
 * 1X2 probabilities from the current score and independent Poisson remaining goals, each truncated at `maxGoals` and
 * renormalised so the three probabilities sum to one.
 */
export function outcomeProbabilities(
  lambdaHome: number,
  lambdaAway: number,
  homeGoals = 0,
  awayGoals = 0,
  maxGoals = DEFAULT_ODDS_PARAMS.maxGoals,
): Triple {
  const ph = poissonPmf(Math.max(0, lambdaHome), maxGoals);
  const pa = poissonPmf(Math.max(0, lambdaAway), maxGoals);
  let home = 0;
  let draw = 0;
  let away = 0;
  for (let x = 0; x <= maxGoals; x += 1) {
    for (let y = 0; y <= maxGoals; y += 1) {
      const p = ph[x]! * pa[y]!;
      const diff = homeGoals + x - (awayGoals + y);
      if (diff > 0) home += p;
      else if (diff === 0) draw += p;
      else away += p;
    }
  }
  const total = home + draw + away;
  return [home / total, draw / total, away / total];
}

function squaredError(a: Triple, b: Triple): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

export interface FittedRates {
  home: number;
  away: number;
  /** Sum of squared differences between model and target probabilities at the optimum. */
  error: number;
}

const LAMBDA_MIN = 0.05;
const LAMBDA_MAX = 8;

/**
 * Solves (lambda_h, lambda_a) minimising the squared error between full-match model probabilities and `target`, by
 * Nelder-Mead in log space from a fixed start. Deterministic: same input, same output.
 */
export function fitRates(target: Triple, params: OddsModelParams = DEFAULT_ODDS_PARAMS): FittedRates {
  const clampLog = (v: number): number => Math.min(Math.log(LAMBDA_MAX), Math.max(Math.log(LAMBDA_MIN), v));
  const f = (p: readonly [number, number]): number =>
    squaredError(outcomeProbabilities(Math.exp(clampLog(p[0])), Math.exp(clampLog(p[1])), 0, 0, params.maxGoals), target);

  type Vertex = { x: [number, number]; v: number };
  const make = (x: [number, number]): Vertex => ({ x, v: f(x) });
  const start: [number, number] = [Math.log(1.4), Math.log(1.1)];
  let simplex: Vertex[] = [make(start), make([start[0] + 0.3, start[1]]), make([start[0], start[1] + 0.3])];

  for (let iter = 0; iter < 500; iter += 1) {
    simplex.sort((a, b) => a.v - b.v);
    const [best, mid, worst] = simplex as [Vertex, Vertex, Vertex];
    if (worst.v - best.v < 1e-18 && Math.abs(worst.x[0] - best.x[0]) + Math.abs(worst.x[1] - best.x[1]) < 1e-10) break;
    const centroid: [number, number] = [(best.x[0] + mid.x[0]) / 2, (best.x[1] + mid.x[1]) / 2];
    const along = (t: number): [number, number] => [
      centroid[0] + t * (worst.x[0] - centroid[0]),
      centroid[1] + t * (worst.x[1] - centroid[1]),
    ];
    const reflected = make(along(-1));
    if (reflected.v < best.v) {
      const expanded = make(along(-2));
      simplex = [best, mid, expanded.v < reflected.v ? expanded : reflected];
    } else if (reflected.v < mid.v) {
      simplex = [best, mid, reflected];
    } else {
      const contracted = make(reflected.v < worst.v ? along(-0.5) : along(0.5));
      if (contracted.v < Math.min(worst.v, reflected.v)) {
        simplex = [best, mid, contracted];
      } else {
        const shrink = (v: Vertex): Vertex =>
          make([best.x[0] + 0.5 * (v.x[0] - best.x[0]), best.x[1] + 0.5 * (v.x[1] - best.x[1])]);
        simplex = [best, shrink(mid), shrink(worst)];
      }
    }
  }
  simplex.sort((a, b) => a.v - b.v);
  const best = simplex[0]!;
  return { home: Math.exp(clampLog(best.x[0])), away: Math.exp(clampLog(best.x[1])), error: best.v };
}

export interface InPlayState {
  status: MatchStatusName;
  /** Match minute as posted (StatsBomb minute: 0-45+ in the first half, 45-90+ in the second). */
  minute: number;
  homeGoals: number;
  awayGoals: number;
  redCardsHome: number;
  redCardsAway: number;
  /** True once the first half has ended (half-time or later). */
  secondHalf: boolean;
}

/** Minutes of play left, t_rem = max(0, 90 + stoppage - minute); 90 before kick-off and 0 once the match is over. */
export function remainingMinutes(state: InPlayState, params: OddsModelParams = DEFAULT_ODDS_PARAMS): number {
  if (state.status === "NONE" || state.status === "SCHEDULED") return 90;
  if (state.status === "FINISHED" || state.status === "ABANDONED") return 0;
  const stoppage = state.secondHalf || state.status === "HALF_TIME" ? params.stoppageSecondHalf : params.stoppageFirstHalf;
  return Math.max(0, 90 + stoppage - state.minute);
}

export function remainingRates(
  rates: { home: number; away: number },
  state: InPlayState,
  params: OddsModelParams = DEFAULT_ODDS_PARAMS,
): { home: number; away: number } {
  const share = remainingMinutes(state, params) / 90;
  const homeFactor = params.redCardOwnFactor ** state.redCardsHome * params.redCardOppFactor ** state.redCardsAway;
  const awayFactor = params.redCardOwnFactor ** state.redCardsAway * params.redCardOppFactor ** state.redCardsHome;
  return { home: rates.home * share * homeFactor, away: rates.away * share * awayFactor };
}

export function inPlayProbabilities(
  rates: { home: number; away: number },
  state: InPlayState,
  params: OddsModelParams = DEFAULT_ODDS_PARAMS,
): Triple {
  const rem = remainingRates(rates, state, params);
  return outcomeProbabilities(rem.home, rem.away, state.homeGoals, state.awayGoals, params.maxGoals);
}

/** Fair decimal odds 1/p clamped to [minOdds, maxOdds]. */
export function fairOdds(probabilities: Triple, params: OddsModelParams = DEFAULT_ODDS_PARAMS): Triple {
  const one = (p: number): number => (p <= 0 ? params.maxOdds : Math.min(params.maxOdds, Math.max(params.minOdds, 1 / p)));
  return [one(probabilities[0]), one(probabilities[1]), one(probabilities[2])];
}

/** Decimal odds to the on-chain uint32 scale (odds x 10_000), rounded to the nearest unit. */
export function toScaledOdds(odds: Triple): Triple {
  return [Math.round(odds[0] * 10_000), Math.round(odds[1] * 10_000), Math.round(odds[2] * 10_000)];
}

/** Pre-match model: closing odds -> de-margined probabilities -> fitted rates. */
export function preMatchModel(closing: Triple, params: OddsModelParams = DEFAULT_ODDS_PARAMS): { rates: FittedRates; target: Triple } {
  const target = demargin(closing);
  return { rates: fitRates(target, params), target };
}
