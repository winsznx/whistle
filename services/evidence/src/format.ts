import { USDC_DECIMALS } from "@whistle/shared";
import type { Conditions } from "./types.js";

export function ms(value: number | null): string {
  return value === null ? "n/a" : `${Math.round(value).toLocaleString("en-US")} ms`;
}

export function usdc(baseUnits: string): string {
  const v = BigInt(baseUnits);
  const sign = v < 0n ? "-" : "";
  const abs = v < 0n ? -v : v;
  const scale = 10n ** BigInt(USDC_DECIMALS);
  const cents = (abs * 100n) / scale;
  return `${sign}${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, "0")} USDC`;
}

export function utc(msValue: number): string {
  return new Date(msValue).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
}

function values(list: readonly number[]): string {
  return list.length === 0 ? "not recorded" : list.map((v) => `${v.toLocaleString("en-US")} ms`).join(", ");
}

export function dateRange(c: Conditions): string {
  return c.dateRange ? `${utc(c.dateRange.fromMs)} to ${utc(c.dateRange.toMs)}` : "no data";
}

/** One line stating N, date range, chains, commit and parameters, written under every table. */
export function conditionsLine(n: number, c: Conditions): string {
  return [
    `N = ${n.toLocaleString("en-US")}`,
    dateRange(c),
    `chains: ${c.chains.join(", ")}`,
    `contracts at ${c.commit}`,
    `W = ${values(c.params.betDelayMs)}`,
    `S = ${values(c.params.skewMs)}`,
    `L = ${values(c.params.feedLagMs)}`,
    `tick interval = ${values(c.params.tickIntervalMs)}`,
  ].join(" · ");
}
