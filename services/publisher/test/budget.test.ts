import { openDb } from "@whistle/shared/db";
import { describe, expect, it } from "vitest";
import { BudgetTracker, DAY_MS, lreactToWei, PRIOR_WEI_PER_TX } from "../src/scheduler/budget.js";

const E18 = 10n ** 18n;

describe("daily lREACT budget", () => {
  it("counts reserve decreases over 24 h and ignores top-ups", () => {
    const b = new BudgetTracker(lreactToWei(150));
    b.record(0, 100n * E18);
    b.record(1_000, 90n * E18);
    b.record(2_000, 140n * E18);
    b.record(3_000, 120n * E18);
    expect(b.spentWei(4_000)).toBe(30n * E18);
    expect(b.spentWei(DAY_MS + 1_500)).toBe(20n * E18);
  });

  it("defers a run whose estimate would cross the budget", () => {
    const b = new BudgetTracker(lreactToWei(150));
    b.record(0, 200n * E18);
    b.record(1_000, 60n * E18);
    const check = b.check(2_000, 2_000, 4_000);
    expect(check.spentWei).toBe(140n * E18);
    expect(check.estimateWei).toBe((140n * E18 * 2_000n) / 4_000n);
    expect(check.ok).toBe(false);
    expect(b.check(2_000, 10, 4_000).ok).toBe(true);
  });

  it("falls back to the documented prior cost per transaction without reserve samples", () => {
    const b = new BudgetTracker(lreactToWei(150));
    const check = b.check(0, 1_000, 0);
    expect(check.estimateWei).toBe(PRIOR_WEI_PER_TX * 1_000n);
    expect(check.ok).toBe(true);
    expect(b.check(0, 5_000, 0).ok).toBe(false);
  });

  it("seeds samples from the recorder's Lasna health rows", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO health (at_ms, target, chain_id, reserves) VALUES (?, 'reactive', 5318007, ?)").run(1_000, (50n * E18).toString());
    db.prepare("INSERT INTO health (at_ms, target, chain_id, reserves) VALUES (?, 'reactive', 5318007, ?)").run(2_000, (45n * E18).toString());
    db.prepare("INSERT INTO health (at_ms, target, chain_id, reserves) VALUES (?, 'relay', 84532, ?)").run(2_500, "1");
    const b = new BudgetTracker(lreactToWei(150));
    b.seedFromHealth(db, 3_000);
    expect(b.spentWei(3_000)).toBe(5n * E18);
  });
});
