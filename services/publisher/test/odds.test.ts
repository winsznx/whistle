import { describe, expect, it } from "vitest";
import {
  demargin,
  fairOdds,
  fitRates,
  inPlayProbabilities,
  outcomeProbabilities,
  preMatchModel,
  remainingMinutes,
  toScaledOdds,
  type InPlayState,
  type Triple,
} from "../src/odds/model.js";

const sum = (t: Triple): number => t[0] + t[1] + t[2];
const live = (over: Partial<InPlayState>): InPlayState => ({
  status: "LIVE",
  minute: 30,
  homeGoals: 0,
  awayGoals: 0,
  redCardsHome: 0,
  redCardsAway: 0,
  secondHalf: false,
  ...over,
});

describe("odds model (F-08)", () => {
  it("de-margins proportionally", () => {
    const p = demargin([2.0, 3.5, 4.0]);
    const total = 1 / 2 + 1 / 3.5 + 1 / 4;
    expect(p[0]).toBeCloseTo(0.5 / total, 12);
    expect(sum(p)).toBeCloseTo(1, 12);
  });

  it("recovers known goal rates by least squares", () => {
    const target = outcomeProbabilities(1.7, 1.1);
    const fit = fitRates(target);
    expect(fit.home).toBeCloseTo(1.7, 3);
    expect(fit.away).toBeCloseTo(1.1, 3);
    expect(fit.error).toBeLessThan(1e-12);
  });

  it("fits real closing odds closely (Norwich v Liverpool 2016-01-23, Pinnacle 4.28/3.52/1.99)", () => {
    const { rates, target } = preMatchModel([4.28, 3.52, 1.99]);
    expect(rates.away).toBeGreaterThan(rates.home);
    const model = outcomeProbabilities(rates.home, rates.away);
    for (let i = 0; i < 3; i += 1) expect(Math.abs(model[i]! - target[i]!)).toBeLessThan(0.01);
  });

  it("probabilities sum to 1 within 1e-9 across states (AC4)", () => {
    const rates = { home: 1.6, away: 1.2 };
    for (const status of ["SCHEDULED", "LIVE", "HALF_TIME", "FINISHED"] as const) {
      for (let minute = 0; minute <= 98; minute += 7) {
        for (const [h, a] of [[0, 0], [2, 1], [0, 3], [5, 5]] as const) {
          const p = inPlayProbabilities(rates, live({ status, minute, homeGoals: h, awayGoals: a, secondHalf: minute >= 45, redCardsAway: minute % 2 }));
          expect(Math.abs(sum(p) - 1)).toBeLessThan(1e-9);
        }
      }
    }
  });

  it("a home goal never lowers P(home) (AC4)", () => {
    const rates = { home: 1.3, away: 1.8 };
    for (let minute = 0; minute <= 95; minute += 1) {
      for (let h = 0; h <= 4; h += 1) {
        for (let a = 0; a <= 4; a += 1) {
          const state = live({ minute, homeGoals: h, awayGoals: a, secondHalf: minute >= 45 });
          const before = inPlayProbabilities(rates, state)[0];
          const after = inPlayProbabilities(rates, { ...state, homeGoals: h + 1 })[0];
          expect(after).toBeGreaterThanOrEqual(before - 1e-15);
        }
      }
    }
  });

  it("a red card moves probability toward the opponent", () => {
    const rates = { home: 1.5, away: 1.2 };
    const base = inPlayProbabilities(rates, live({ minute: 20 }));
    const homeRed = inPlayProbabilities(rates, live({ minute: 20, redCardsHome: 1 }));
    expect(homeRed[0]).toBeLessThan(base[0]);
    expect(homeRed[2]).toBeGreaterThan(base[2]);
    const awayRed = inPlayProbabilities(rates, live({ minute: 20, redCardsAway: 1 }));
    expect(awayRed[0]).toBeGreaterThan(base[0]);
  });

  it("uses t_rem = max(0, 90 + stoppage - minute) with 2 in the first half and 4 after", () => {
    expect(remainingMinutes(live({ status: "SCHEDULED", minute: 0 }))).toBe(90);
    expect(remainingMinutes(live({ minute: 10 }))).toBe(82);
    expect(remainingMinutes(live({ status: "HALF_TIME", minute: 47 }))).toBe(47);
    expect(remainingMinutes(live({ minute: 60, secondHalf: true }))).toBe(34);
    expect(remainingMinutes(live({ minute: 99, secondHalf: true }))).toBe(0);
    expect(remainingMinutes(live({ status: "FINISHED", minute: 94 }))).toBe(0);
  });

  it("settles to the result at full time and clamps odds to [1.01, 1000]", () => {
    const p = inPlayProbabilities({ home: 1.5, away: 1.2 }, live({ status: "FINISHED", homeGoals: 2, awayGoals: 1 }));
    expect(p).toEqual([1, 0, 0]);
    const odds = fairOdds(p);
    expect(odds).toEqual([1.01, 1000, 1000]);
    expect(toScaledOdds(odds)).toEqual([10_100, 10_000_000, 10_000_000]);
  });

  it("is deterministic", () => {
    expect(fitRates(demargin([2.64, 3.51, 2.81]))).toEqual(fitRates(demargin([2.64, 3.51, 2.81])));
  });
});
