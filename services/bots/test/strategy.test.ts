import { describe, expect, it } from "vitest";
import {
  bestBackOffer,
  favourableOutcome,
  makerEscrow,
  makerQuotes,
  minOddsFor,
  PERSISTENCE,
  pickOutcome,
  poissonDelayMs,
  randomStake,
  scaleStake,
  SIDE,
  sizeForBudget,
  USDC,
} from "../src/strategy.js";

describe("honest bettor decisions", () => {
  it("draws Poisson arrivals with the configured mean", () => {
    // #given
    let seed = 42;
    const rand = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };

    // #when
    const samples = Array.from({ length: 20_000 }, () => poissonDelayMs(20_000, rand));
    const mean = samples.reduce((x, y) => x + y, 0) / samples.length;

    // #then
    expect(Math.abs(mean - 20_000) / 20_000).toBeLessThan(0.03);
  });

  it("weights outcomes by fair probability (1 / odds)", () => {
    // odds 2.0 / 4.0 / 4.0 -> probabilities 0.5 / 0.25 / 0.25
    const fair = [20_000, 40_000, 40_000] as const;
    expect([pickOutcome(fair, () => 0.49), pickOutcome(fair, () => 0.51), pickOutcome(fair, () => 0.76)]).toEqual([0, 1, 2]);
  });

  it("stakes uniformly between 0.5 and 2 USDC in whole cents", () => {
    const stakes = [0, 0.37, 0.999999].map((r) => randomStake(USDC / 2n, 2n * USDC, () => r));
    expect(stakes).toEqual([500_000n, 1_050_000n, 1_990_000n]);
  });

  it("accepts up to 2% below the quote, never below 1.01", () => {
    expect([minOddsFor(25_000), minOddsFor(10_200)]).toEqual([24_500, 10_100]);
  });

  it("scales the stake down when the wallet runs low and skips below the minimum", () => {
    expect([scaleStake(2n * USDC, 40n * USDC, USDC / 2n), scaleStake(2n * USDC, 3n * USDC, USDC / 2n), scaleStake(2n * USDC, 900_000n, USDC / 2n)]).toEqual([
      2n * USDC,
      1_500_000n,
      null,
    ]);
  });
});

describe("courtside decisions", () => {
  it("backs the scoring or awarded team and the opponent of a carded team", () => {
    expect([
      favourableOutcome("GOAL", 1),
      favourableOutcome("OWN_GOAL", 2),
      favourableOutcome("PENALTY_AWARDED", 2),
      favourableOutcome("RED_CARD", 1),
      favourableOutcome("HALF_TIME", 0),
      favourableOutcome("GOAL", 0),
    ]).toEqual([0, 2, 2, 2, null, null]);
  });

  it("takes the highest-odds live LAY offer on the outcome from someone else", () => {
    const offers = [
      { offerId: 1n, maker: "0xA", outcome: 0, side: SIDE.LAY, odds: 19_000, sizeRemaining: 1n, live: true },
      { offerId: 2n, maker: "0xB", outcome: 0, side: SIDE.LAY, odds: 21_000, sizeRemaining: 1n, live: false },
      { offerId: 3n, maker: "0xC", outcome: 0, side: SIDE.BACK, odds: 25_000, sizeRemaining: 1n, live: true },
      { offerId: 4n, maker: "0xD", outcome: 0, side: SIDE.LAY, odds: 20_000, sizeRemaining: 1n, live: true },
      { offerId: 5n, maker: "0xme", outcome: 0, side: SIDE.LAY, odds: 30_000, sizeRemaining: 1n, live: true },
    ];
    expect(bestBackOffer(offers, 0, "0xME")?.offerId).toBe(4n);
  });

  it("returns no offer when nothing can be taken", () => {
    expect(bestBackOffer([], 2)).toBeNull();
  });
});

describe("maker decisions", () => {
  it("quotes both sides of every outcome at fair -3% and +3%, half LAPSE and half KEEP", () => {
    // #when
    const quotes = makerQuotes([20_000, 35_000, 40_000], 300, 10_000_000);

    // #then
    expect({
      prices: quotes.map((q) => [q.outcome, q.side, q.odds]),
      lapse: quotes.filter((q) => q.persistence === PERSISTENCE.LAPSE).length,
      keep: quotes.filter((q) => q.persistence === PERSISTENCE.KEEP).length,
    }).toEqual({
      prices: [
        [0, SIDE.LAY, 19_400],
        [0, SIDE.BACK, 20_600],
        [1, SIDE.LAY, 33_950],
        [1, SIDE.BACK, 36_050],
        [2, SIDE.LAY, 38_800],
        [2, SIDE.BACK, 41_200],
      ],
      lapse: 3,
      keep: 3,
    });
  });

  it("computes maker escrow like the exchange (LAY rounds up)", () => {
    expect([makerEscrow(SIDE.LAY, 5n * USDC, 19_400), makerEscrow(SIDE.BACK, 5n * USDC, 19_400), makerEscrow(SIDE.LAY, 3n, 15_001)]).toEqual([
      4_700_000n,
      5_000_000n,
      2n,
    ]);
  });

  it("shrinks an offer to fit the escrow budget and skips when it would be below the minimum size", () => {
    expect([
      sizeForBudget(SIDE.LAY, 50_000, 5n * USDC, 100n * USDC, USDC / 2n),
      sizeForBudget(SIDE.LAY, 50_000, 5n * USDC, 8n * USDC, USDC / 2n),
      sizeForBudget(SIDE.BACK, 20_000, 5n * USDC, 300_000n, USDC / 2n),
    ]).toEqual([5n * USDC, 2n * USDC, null]);
  });

  it("skips outcomes without a usable fair price and caps the back price at max odds", () => {
    expect(makerQuotes([10_100, 0, 1_000_000], 300, 1_010_000).map((q) => [q.outcome, q.side, q.odds])).toEqual([
      [2, SIDE.LAY, 970_000],
      [2, SIDE.BACK, 1_010_000],
    ]);
  });
});
