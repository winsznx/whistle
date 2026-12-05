import { formatUnits } from "viem";
import { ODDS_SCALE, USDC_DECIMALS } from "@whistle/shared";

export function seconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  return `${(ms / 1000).toFixed(1)} s`;
}

export function signedSeconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  return `${ms >= 0 ? "+" : "−"}${(Math.abs(ms) / 1000).toFixed(1)} s`;
}

export function odds(scaled: number | bigint | null | undefined): string {
  if (scaled === null || scaled === undefined) return "–";
  const n = Number(scaled);
  if (!Number.isFinite(n) || n <= 0) return "–";
  return (n / ODDS_SCALE).toFixed(2);
}

export function usdc(units: bigint | null | undefined, digits = 2): string {
  if (units === null || units === undefined) return "–";
  const value = Number(formatUnits(units, USDC_DECIMALS));
  return value.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function signedUsdc(units: bigint | null | undefined): string {
  if (units === null || units === undefined) return "–";
  const abs = units < 0n ? -units : units;
  return `${units < 0n ? "−" : "+"}${usdc(abs)}`;
}

export function native(wei: bigint | null | undefined, digits = 3): string {
  if (wei === null || wei === undefined) return "–";
  return Number(formatUnits(wei, 18)).toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

export function clockTime(ms: number | null | undefined): string {
  if (!ms) return "–";
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function clockTimeMs(ms: number | null | undefined): string {
  if (!ms) return "–";
  const d = new Date(ms);
  return `${clockTime(ms)}.${pad(d.getMilliseconds(), 3)}`;
}

export function dateShort(ms: number | null | undefined): string {
  if (!ms) return "–";
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function shortHash(hash: string, lead = 6, tail = 4): string {
  if (hash.length <= lead + tail + 1) return hash;
  return `${hash.slice(0, lead)}…${hash.slice(-tail)}`;
}

export function shortAddress(address: string): string {
  return shortHash(address, 6, 4);
}

export function minute(m: number): string {
  return `${m}'`;
}

export function relativeStart(targetMs: number, nowMs: number): string {
  const diff = targetMs - nowMs;
  if (diff <= 0) return "now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return "in under a minute";
  if (minutes < 60) return `in ${minutes} min`;
  const d = new Date(targetMs);
  return `at ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function percent(value: number, digits = 1): string {
  return `${value.toFixed(digits)}%`;
}

export function count(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  return n.toLocaleString("en-GB");
}
