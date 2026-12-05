import { describe, expect, it } from "vitest";
import { percentile, summarize } from "../src/percentile.js";

describe("percentile (nearest rank)", () => {
  it("returns null for no samples", () => {
    expect(percentile([], 50)).toBeNull();
  });

  it("matches the textbook nearest-rank example", () => {
    const samples = [15, 20, 35, 40, 50];
    expect(percentile(samples, 5)).toBe(15);
    expect(percentile(samples, 30)).toBe(20);
    expect(percentile(samples, 40)).toBe(20);
    expect(percentile(samples, 50)).toBe(35);
    expect(percentile(samples, 100)).toBe(50);
  });

  it("does not interpolate and ignores input order", () => {
    const samples = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3];
    expect(percentile(samples, 95)).toBe(9);
    expect(percentile(samples, 50)).toBe(3);
    expect(percentile(samples, 0)).toBe(1);
  });

  it("rejects out-of-range p", () => {
    expect(() => percentile([1], 101)).toThrow(RangeError);
    expect(() => percentile([1], -1)).toThrow(RangeError);
  });

  it("summarizes p50, p95, p99 and max", () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(summarize(samples)).toEqual({ n: 100, p50: 50, p95: 95, p99: 99, max: 100 });
  });
});
