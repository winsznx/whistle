import type { Evidence } from "./api";

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "bigint" ? v.toString() : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function section(title: string, header: string[], rows: unknown[][]): string {
  return [title, header.join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n");
}

/** One CSV with every evidence table, in ms and USDC base units, as published. */
export function evidenceCsv(e: Evidence): string {
  return [
    section("hop_latency", ["id", "label", "n", "p50_ms", "p95_ms", "p99_ms", "max_ms", "missing"], e.hopLatency.rows.map((r) => [r.id, r.label, r.n, r.p50, r.p95, r.p99, r.max, r.missing])),
    section("bet_stop", ["chain_id", "label", "n", "p50_ms", "p95_ms", "p99_ms", "max_ms"], e.betStop.rows.map((r) => [r.chainId, r.label, r.n, r.p50, r.p95, r.p99, r.max])),
    section("honest_wait", ["chain_id", "label", "bets", "n", "p50_ms", "p95_ms", "p99_ms", "max_ms", "pending"], e.honestWait.rows.map((r) => [r.chainId, r.label, r.bets, r.n, r.p50, r.p95, r.p99, r.max, r.pending])),
    section("snipes", ["market", "label", "chain_id", "is_control", "attempted", "rejected", "voided", "matched", "pending", "bot_pnl_units", "house_pnl_units"], e.snipes.rows.map((r) => [r.market, r.label, r.chainId, r.isControl, r.attempted, r.rejected, r.voided, r.matched, r.pending, r.botPnl, r.housePnl])),
    section("fail_closed", ["id", "kind", "label", "chain_id", "from_ms", "to_ms", "queued", "matched", "refunds", "recovery_ms"], e.failClosed.rows.map((r) => [r.id, r.kind, r.label, r.chainId, r.fromMs, r.toMs, r.queuedDuringOutage, r.matchedDuringOutage, r.refundsAfterTimeout, r.recoveryMs])),
    section("misses", ["kind", "chain_id", "at_ms", "origin_tx", "tx", "cause"], e.misses.rows.map((r) => [r.kind, r.chainId, r.atMs, r.originTx, r.tx, r.cause])),
  ].join("\n\n");
}
