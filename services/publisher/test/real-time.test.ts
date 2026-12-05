import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { systemClock } from "../src/clock.js";
import { RealTimeScheduler } from "../src/replay/real-time.js";

describe("real-time scheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires each action within 20 ms of its offset over a full match", async () => {
    const offsets = [0, 1_500, 1_500, 5_500, 61_234, 2_823_915, 2_883_915, 5_769_321];
    const anchor = systemClock.monoMs();
    const fired: Array<{ target: number; at: number; order: number }> = [];
    const scheduler = new RealTimeScheduler(systemClock);
    const done = scheduler.run(
      anchor,
      offsets.map((atMs, order) => ({ atMs, run: () => fired.push({ target: atMs, at: systemClock.monoMs() - anchor, order }) })),
    );
    await vi.advanceTimersByTimeAsync(5_800_000);
    await done;
    expect(fired.map((f) => f.order)).toEqual(offsets.map((_, i) => i));
    for (const f of fired) expect(Math.abs(f.at - f.target)).toBeLessThanOrEqual(20);
  });

  it("recomputes each wait from the monotonic clock, so a slow handler does not delay later actions", async () => {
    let handlerCost = 0;
    const clock = { nowMs: () => Date.now(), monoMs: () => performance.now() + handlerCost };
    const anchor = clock.monoMs();
    const fired: number[] = [];
    const scheduler = new RealTimeScheduler(clock);
    const done = scheduler.run(anchor, [
      { atMs: 1_000, run: () => { fired.push(clock.monoMs() - anchor); handlerCost += 15; } },
      { atMs: 2_000, run: () => fired.push(clock.monoMs() - anchor) },
      { atMs: 3_000, run: () => fired.push(clock.monoMs() - anchor) },
    ]);
    await vi.advanceTimersByTimeAsync(3_100);
    await done;
    expect(fired).toEqual([1_000, 2_000, 3_000]);
  });

  it("stops on cancel", async () => {
    const fired: number[] = [];
    const scheduler = new RealTimeScheduler(systemClock);
    const done = scheduler.run(systemClock.monoMs(), [
      { atMs: 100, run: () => fired.push(1) },
      { atMs: 10_000, run: () => fired.push(2) },
    ]);
    await vi.advanceTimersByTimeAsync(200);
    scheduler.cancel();
    await done;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fired).toEqual([1]);
  });
});
