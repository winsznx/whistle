import { CHAINS, CHAIN } from "@whistle/shared";
import { isChainId } from "./build.js";
import { conditionsLine, dateRange, ms, usdc, utc } from "./format.js";
import { EMPTY_MESSAGE, type EvidenceJson, type Table } from "./types.js";

function table(header: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const head = `| ${header.join(" | ")} |`;
  const rule = `|${header.map(() => "---").join("|")}|`;
  return [head, rule, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function chain(chainId: number | null): string {
  if (chainId === null) return "All";
  return isChainId(chainId) ? CHAINS[chainId].name : String(chainId);
}

function section<Row>(heading: string, t: Table<Row>, e: EvidenceJson, body: () => string): string {
  const parts = [`## ${heading}`, ""];
  if (e.empty) {
    parts.push(EMPTY_MESSAGE);
  } else if (t.rows.length === 0) {
    parts.push(t.note ?? EMPTY_MESSAGE);
  } else {
    parts.push(body());
    if (t.note) parts.push("", t.note);
  }
  parts.push("", `_${conditionsLine(t.n, e.conditions)}_`, "");
  return parts.join("\n");
}

function link(label: string, url: string | null): string {
  return url ? `[${label}](${url})` : label;
}

function short(hash: string): string {
  return `${hash.slice(0, 10)}...${hash.slice(-6)}`;
}

const PRECISION_NOTE =
  "Unichain Sepolia and Lasna block times are whole seconds (recorded as second x 1000, never refined to ms); Base Sepolia block times are ms. A whole-second start makes a value read up to 1 s high, a whole-second end up to 1 s low.";

/** `docs/EVIDENCE.md`: the same numbers as `evidence.json`, written for reviewers. */
export function evidenceMarkdown(e: EvidenceJson): string {
  const c = e.conditions;
  const intro = [
    "# Evidence",
    "",
    "Every number on this page comes from transactions you can open.",
    `Runs: ${e.totals.runs}. Plays forwarded: ${e.totals.playsForwarded}. Heartbeats forwarded: ${e.totals.heartbeatsForwarded}. Bets: ${e.totals.bets}.`,
    `Conditions: ${c.chains.join(", ")}, ${dateRange(c)}, contracts at ${c.commit}.`,
    "",
    `Generated ${utc(e.generatedMs)} by \`pnpm evidence build\` from the recorder database. Percentiles are nearest-rank on raw samples. Times are block times in ms: Base Sepolia blocks carry ms timestamps, Unichain Sepolia and Lasna blocks carry whole seconds. All networks are testnets.`,
    "",
  ].join("\n");

  const hop = section("1. From the feed to each market", e.hopLatency, e, () =>
    table(
      ["Hop", "Kind", "N", "p50", "p95", "p99", "max", "missing", "Precision"],
      e.hopLatency.rows.map((r) => [
        r.label,
        r.kind === "play" ? "Play" : "Heartbeat",
        String(r.n),
        ms(r.p50),
        ms(r.p95),
        ms(r.p99),
        ms(r.max),
        String(r.missing),
        r.precision,
      ]),
    ) + `\n\n${PRECISION_NOTE}`,
  );

  const stop = section("2. Bet stop latency", e.betStop, e, () =>
    table(
      ["Market chain", "N", "p50", "p95", "p99", "max", "Precision"],
      e.betStop.rows.map((r) => [chain(r.chainId), String(r.n), ms(r.p50), ms(r.p95), ms(r.p99), ms(r.max), r.precision]),
    ) +
      "\n\nTrue event time to the relay mirroring the closing Play (feed lag L plus the loop). The true event time is the publisher's ms clock; the end is the relay's block time. " +
      PRECISION_NOTE,
  );

  const wait = section("3. Honest bettor wait", e.honestWait, e, () =>
    table(
      ["Chain", "Bets", "Matched (N)", "p50", "p95", "p99", "max", "Voided", "Still queued"],
      e.honestWait.rows.map((r) => [
        chain(r.chainId),
        String(r.bets),
        String(r.n),
        ms(r.p50),
        ms(r.p95),
        ms(r.p99),
        ms(r.max),
        Object.entries(r.voided).map(([k, v]) => `${k} ${v}`).join(", ") || "0",
        String(r.pending),
      ]),
    ) +
      "\n\nQueued and matched times both come from the market's own clock: ms on Base Sepolia; on Unichain Sepolia the block second x 1000 + 999 at both ends, so the offset cancels and waits there have 1 s resolution.",
  );

  const snipes = section("4. Courtside bot vs Whistle and the control market", e.snipes, e, () =>
    table(
      ["Market", "Snipes", "Rejected", "Voided", "Matched", "Pending", "Bot PnL", "House PnL"],
      e.snipes.rows.map((r) => [r.label, String(r.attempted), String(r.rejected), String(r.voided), String(r.matched), String(r.pending), usdc(r.botPnl), usdc(r.housePnl)]),
    ) +
      "\n\nRejected: the transaction reverted, so no bet exists (for example the market was already closed). House PnL is the house vault for books and the maker for the exchange. PnL counts settled bets only.",
  );

  const fails = section("5. Fail-closed tests", e.failClosed, e, () =>
    table(
      ["Test", "Chain", "Window", "Queued during", "Matched during (must be 0)", "Timeout refunds", "Recovery"],
      e.failClosed.rows.map((r) => [
        r.label,
        chain(r.chainId),
        `${utc(r.fromMs)} to ${utc(r.toMs)}`,
        String(r.queuedDuringOutage),
        String(r.matchedDuringOutage),
        String(r.refundsAfterTimeout),
        ms(r.recoveryMs),
      ]),
    ),
  );

  const legacy = section("6. Legacy model (modelled, not measured)", e.legacyModel, e, () => {
    const m = e.legacyModel.rows[0];
    if (!m) return "";
    const lines = [
      m.honestWaitMeasuredMs !== null && m.honestWaitLegacyMs !== null
        ? `Same loop at legacy ~7 s Reactive blocks (modelled, not measured): honest bettor waits ${(m.honestWaitLegacyMs / 1000).toFixed(1)} s instead of ${(m.honestWaitMeasuredMs / 1000).toFixed(1)} s.`
        : "",
      "",
      table(
        ["Quantity (Base Sepolia, p50)", "Measured on Omni", "Modelled at legacy blocks"],
        [
          ["Full loop, feed to relay", ms(m.loopMeasuredMs), ms(m.loopLegacyMs)],
          ["Bet stop latency", ms(m.betStopMeasuredMs), ms(m.betStopLegacyMs)],
          ["Honest bettor wait", ms(m.honestWaitMeasuredMs), ms(m.honestWaitLegacyMs)],
        ],
      ),
      "",
      `Formula: ${m.formula}.`,
      "",
      ...m.assumptions.map((a) => `- ${a}`),
    ];
    return lines.join("\n");
  });

  const misses = section("7. What we got wrong", e.misses, e, () =>
    table(
      ["Kind", "Chain", "When", "Transaction", "Cause"],
      e.misses.rows.map((m) => [
        m.kind,
        chain(m.chainId),
        m.atMs === null ? "n/a" : utc(m.atMs),
        m.tx ? link(short(m.tx), m.txUrl) : m.originTx ? link(`origin ${short(m.originTx)}`, m.originUrl) : "n/a",
        m.cause.replace(/\|/g, "/"),
      ]),
    ),
  );

  const downloads = [
    "## Downloads",
    "",
    "Raw samples and every transaction: `docs/evidence/*.csv`. Transaction list: [TRANSACTIONS.md](TRANSACTIONS.md).",
    `Feed transactions are on ${CHAINS[CHAIN.unichainSepolia].name}, reactive transactions on ${CHAINS[CHAIN.lasna].name}, callbacks on ${CHAINS[CHAIN.baseSepolia].name} and ${CHAINS[CHAIN.unichainSepolia].name}.`,
    "",
  ].join("\n");

  return [intro, hop, stop, wait, snipes, fails, legacy, misses, downloads].join("\n");
}
