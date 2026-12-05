// Fills the generated blocks in the public docs from measured data.
//
//   node --experimental-strip-types scripts/fill-docs.ts           rewrite the blocks in place
//   node --experimental-strip-types scripts/fill-docs.ts --check   exit 1 if any block is out of date
//
// A block is `<!-- evidence:NAME -->...<!-- /evidence:NAME -->`. Its content is replaced, the markers stay.
// Sources, all optional (a missing source renders the honest empty state):
//   apps/web/public/evidence.json     written by `pnpm evidence build`
//   docs/evidence/hop_latency.csv     written by `pnpm evidence build`, used for the hop-by-hop example
//   deployments/testnet.json          written by the forge deploy scripts
//   WHISTLE_LIVE_URL, WHISTLE_VIDEO_URL   environment variables, set once the site and video are public
// No dependencies, so it runs before `pnpm i`.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const TARGETS = [
  "README.md",
  "JUDGES.md",
  "docs/ARCHITECTURE.md",
  "docs/INTEGRATE.md",
  "docs/SECURITY.md",
  "docs/OPERATIONS.md",
  "docs/OMNI_NOTES.md",
];

const NOT_MEASURED =
  "Not measured yet. Filled from the recorded testnet runs by `pnpm evidence build` and `node --experimental-strip-types scripts/fill-docs.ts`.";

const CHAIN_META: Record<string, { name: string; explorer: string }> = {
  "1301": { name: "Unichain Sepolia", explorer: "https://sepolia.uniscan.xyz" },
  "84532": { name: "Base Sepolia", explorer: "https://sepolia.basescan.org" },
  "5318007": { name: "Reactive Lasna", explorer: "https://lasna.reactscan.net" },
};

interface LatencyRow {
  id: string;
  kind: "play" | "tick";
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  missing: number;
}

interface StatsRow {
  chainId: number | null;
  label: string;
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
}

interface HonestWaitRow extends StatsRow {
  bets: number;
  voided: Record<string, number>;
  pending: number;
}

interface SnipeRow {
  label: string;
  attempted: number;
  rejected: number;
  voided: number;
  matched: number;
  pending: number;
  botPnl: string;
  housePnl: string;
}

interface LegacyModel {
  formula: string;
  honestWaitMeasuredMs: number | null;
  honestWaitLegacyMs: number | null;
  betStopMeasuredMs: number | null;
  betStopLegacyMs: number | null;
  loopMeasuredMs: number | null;
  loopLegacyMs: number | null;
}

interface MissEntry {
  kind: string;
}

interface Table<Row> {
  n: number;
  rows: Row[];
  note: string | null;
}

interface Evidence {
  generatedMs: number;
  commit: string;
  empty: boolean;
  conditions: {
    dateRange: { fromMs: number; toMs: number } | null;
    params: { betDelayMs: number[]; skewMs: number[]; feedLagMs: number[]; tickIntervalMs: number[] };
  };
  totals: { runs: number; playsForwarded: number; heartbeatsForwarded: number; bets: number };
  hopLatency: Table<LatencyRow>;
  betStop: Table<StatsRow>;
  honestWait: Table<HonestWaitRow>;
  snipes: Table<SnipeRow>;
  failClosed: Table<unknown>;
  legacyModel: Table<LegacyModel>;
  misses: Table<MissEntry>;
}

interface Deployments {
  chains: Record<string, Record<string, string | number>>;
}

interface Sources {
  evidence: Evidence | null;
  deployments: Deployments | null;
  hopCsv: Array<Record<string, string>>;
  liveUrl: string | null;
  videoUrl: string | null;
}

function readJson<T>(path: string): T | null {
  const full = join(ROOT, path);
  if (!existsSync(full)) return null;
  try {
    return JSON.parse(readFileSync(full, "utf8")) as T;
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += ch;
    }
  }
  cells.push(cell);
  return cells;
}

function readCsv(path: string): Array<Record<string, string>> {
  const full = join(ROOT, path);
  if (!existsSync(full)) return [];
  const [header, ...lines] = readFileSync(full, "utf8").split("\n").filter((l) => l.length > 0);
  if (!header) return [];
  const keys = parseCsvLine(header);
  return lines.map((line) => {
    const cells = parseCsvLine(line);
    return Object.fromEntries(keys.map((k, i) => [k, cells[i] ?? ""]));
  });
}

function nonEmpty(value: string | undefined): string | null {
  return value && value.trim().length > 0 ? value.trim() : null;
}

function loadSources(): Sources {
  return {
    evidence: readJson<Evidence>("apps/web/public/evidence.json"),
    deployments: readJson<Deployments>("deployments/testnet.json"),
    hopCsv: readCsv("docs/evidence/hop_latency.csv"),
    liveUrl: nonEmpty(process.env.WHISTLE_LIVE_URL),
    videoUrl: nonEmpty(process.env.WHISTLE_VIDEO_URL),
  };
}

function ms(value: number | null): string {
  return value === null ? "n/a" : Math.round(value).toLocaleString("en-US");
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

function utc(msValue: number): string {
  return new Date(msValue).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
}

function utcMs(msValue: number): string {
  return new Date(msValue).toISOString().replace("T", " ").replace("Z", " UTC");
}

function usdc(baseUnits: string): string {
  const v = BigInt(baseUnits);
  const sign = v < 0n ? "-" : v > 0n ? "+" : "";
  const abs = v < 0n ? -v : v;
  const cents = (abs * 100n) / 1_000_000n;
  return `${sign}${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, "0")}`;
}

function txLink(chainId: string, hash: string): string {
  const meta = CHAIN_META[chainId];
  const short = `${hash.slice(0, 10)}…${hash.slice(-6)}`;
  return meta ? `[\`${short}\`](${meta.explorer}/tx/${hash})` : `\`${hash}\``;
}

function addressLink(chainId: string, address: string): string {
  const meta = CHAIN_META[chainId];
  return meta ? `[\`${address}\`](${meta.explorer}/address/${address})` : `\`${address}\``;
}

function measured(e: Evidence | null): e is Evidence {
  return e !== null && !e.empty;
}

function paramList(values: number[]): string {
  return values.length === 0 ? "not recorded" : values.map((v) => `${count(v)} ms`).join(", ");
}

function conditionsLine(e: Evidence): string {
  const range = e.conditions.dateRange
    ? `${utc(e.conditions.dateRange.fromMs)} to ${utc(e.conditions.dateRange.toMs)}`
    : "no date range";
  const p = e.conditions.params;
  return `Testnet, ${range}, contracts at \`${e.commit || "unknown"}\`. Bet delay W = ${paramList(p.betDelayMs)}, clock allowance S = ${paramList(p.skewMs)}, modelled feed lag L = ${paramList(p.feedLagMs)}, heartbeat every ${paramList(p.tickIntervalMs)}.`;
}

function liveLinks(s: Sources): string {
  const live = s.liveUrl ? `[${new URL(s.liveUrl).host}](${s.liveUrl})` : "link added after the web deploy";
  const video = s.videoUrl ? `[YouTube](${s.videoUrl})` : "link added after upload";
  return `Live app: ${live} · Video (2 min): ${video} · Every transaction: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md)`;
}

function liveUrl(s: Sources): string {
  return s.liveUrl ? `[${s.liveUrl}](${s.liveUrl})` : "The live link is added here once the web app is deployed.";
}

function latency(s: Sources): string {
  const e = s.evidence;
  if (!measured(e)) return NOT_MEASURED;
  const want = [
    { id: "feed_to_relay_base", label: "Unichain feed → Base Sepolia market" },
    { id: "feed_to_relay_unichain", label: "Unichain feed → Unichain Sepolia market" },
  ];
  const lines = [
    `N = ${count(e.totals.playsForwarded)} Plays and ${count(e.totals.heartbeatsForwarded)} heartbeats forwarded. ${conditionsLine(e)}`,
    "",
    "| From the feed to the market (block time to block time, ms) | Event | N | p50 | p95 | p99 | max | missing |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const w of want) {
    for (const kind of ["play", "tick"] as const) {
      const r = e.hopLatency.rows.find((row) => row.id === w.id && row.kind === kind);
      if (!r) continue;
      lines.push(
        `| ${w.label} | ${kind === "play" ? "Play" : "Heartbeat"} | ${count(r.n)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p99)} | ${ms(r.max)} | ${count(r.missing)} |`,
      );
    }
  }
  return lines.join("\n");
}

function snipes(s: Sources): string {
  const e = s.evidence;
  if (!measured(e)) return NOT_MEASURED;
  const rows = e.snipes.rows.filter((r) => r.attempted > 0);
  if (rows.length === 0) return "No courtside snipes recorded yet.";
  const lines = [
    `N = ${count(e.snipes.n)} snipe attempts, settled bets only in PnL (USDC).`,
    "",
    "| Courtside bot, same matches | snipes | voided | matched | pending | bot PnL | house or maker PnL |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.label} | ${count(r.attempted)} | ${count(r.voided)} | ${count(r.matched)} | ${count(r.pending)} | ${usdc(r.botPnl)} | ${usdc(r.housePnl)} |`,
    );
  }
  return lines.join("\n");
}

function statsTable(title: string, rows: StatsRow[]): string[] {
  const lines = [`| ${title} | N | p50 | p95 | p99 | max |`, "|---|---|---|---|---|---|"];
  for (const r of rows) lines.push(`| ${r.label} | ${count(r.n)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p99)} | ${ms(r.max)} |`);
  return lines;
}

function omni(s: Sources): string {
  const e = s.evidence;
  if (!measured(e)) return NOT_MEASURED;
  const lines = [conditionsLine(e), ""];
  lines.push(...statsTable("Honest bettor wait, queued to matched (ms)", e.honestWait.rows), "");
  lines.push(...statsTable("Bet stop, true event to market closed (ms)", e.betStop.rows), "");
  const legacy = e.legacyModel.rows[0];
  if (legacy) {
    lines.push(
      "| Same loop at ~7 s Reactive blocks (modelled, not measured) | Omni, measured p50 | Legacy, modelled |",
      "|---|---|---|",
      `| Feed → Base Sepolia relay | ${ms(legacy.loopMeasuredMs)} | ${ms(legacy.loopLegacyMs)} |`,
      `| Honest bettor wait (Base Sepolia) | ${ms(legacy.honestWaitMeasuredMs)} | ${ms(legacy.honestWaitLegacyMs)} |`,
      `| Bet stop (Base Sepolia) | ${ms(legacy.betStopMeasuredMs)} | ${ms(legacy.betStopLegacyMs)} |`,
      "",
      `Model: ${legacy.formula}.`,
    );
  } else {
    lines.push(e.legacyModel.note ?? "Legacy model needs measured latency.");
  }
  return lines.join("\n");
}

const CONTRACT_ROWS: Array<{ chain: string; key: string; label: string }> = [
  { chain: "1301", key: "feed", label: "WhistleFeed" },
  { chain: "5318007", key: "reactive", label: "WhistleReactive" },
  { chain: "84532", key: "relay", label: "WhistleRelay" },
  { chain: "84532", key: "clock", label: "BaseClock" },
  { chain: "84532", key: "book", label: "WhistleBook" },
  { chain: "84532", key: "vault", label: "LiquidityVault (house)" },
  { chain: "84532", key: "exchange", label: "WhistleExchange" },
  { chain: "84532", key: "controlBook", label: "Control book, no bet delay" },
  { chain: "84532", key: "controlVault", label: "Control vault" },
  { chain: "1301", key: "relay", label: "WhistleRelay" },
  { chain: "1301", key: "clock", label: "BlockClock" },
  { chain: "1301", key: "book", label: "WhistleBook" },
  { chain: "1301", key: "vault", label: "LiquidityVault (house)" },
  { chain: "1301", key: "exchange", label: "WhistleExchange" },
  { chain: "1301", key: "controlBook", label: "Control book, no bet delay" },
  { chain: "1301", key: "controlVault", label: "Control vault" },
];

const EXTERNAL_ROWS: Array<{ chain: string; key: string; label: string }> = [
  { chain: "5318007", key: "system", label: "Reactive system contract" },
  { chain: "84532", key: "callbackProxy", label: "Reactive callback proxy" },
  { chain: "1301", key: "callbackProxy", label: "Reactive callback proxy" },
  { chain: "84532", key: "usdc", label: "Circle testnet USDC" },
  { chain: "1301", key: "usdc", label: "Circle testnet USDC" },
];

function contracts(s: Sources): string {
  const d = s.deployments;
  if (!d) return "`deployments/testnet.json` not found.";
  const lookup = (chain: string, key: string): string | null => {
    const v = d.chains[chain]?.[key];
    return typeof v === "string" && v.length > 0 ? v : null;
  };
  const row = (r: { chain: string; key: string; label: string }): string | null => {
    const address = lookup(r.chain, r.key);
    return address ? `| ${CHAIN_META[r.chain]?.name ?? r.chain} | ${r.label} | ${addressLink(r.chain, address)} |` : null;
  };
  const ours = CONTRACT_ROWS.map(row).filter((r): r is string => r !== null);
  const external = EXTERNAL_ROWS.map(row).filter((r): r is string => r !== null);
  const lines: string[] = [];
  if (ours.length === 0) {
    lines.push("Whistle contracts: not deployed yet. The forge scripts record every address in `deployments/testnet.json`.", "");
  }
  lines.push("| Chain | Contract | Address |", "|---|---|---|", ...ours, ...external);
  return lines.join("\n");
}

function fullLoop(s: Sources): string {
  const row = s.hopCsv.find(
    (r) => r.kind === "play" && r.origin_tx && r.reactive_tx && r.relay_base_tx && r.relay_unichain_tx && r.feed_block_ms,
  );
  if (!row) return "Not recorded yet. Picked from `docs/evidence/hop_latency.csv` once a Play has gone through every hop.";
  const feedMs = Number(row.feed_block_ms);
  const hop = (label: string, chain: string, tx: string, blockMs: string): string => {
    const at = Number(blockMs);
    const delta = Number.isFinite(at) && blockMs !== "" ? `+${count(at - feedMs)}` : "n/a";
    const time = Number.isFinite(at) && blockMs !== "" ? utcMs(at) : "n/a";
    return `| ${label} | ${CHAIN_META[chain]?.name ?? chain} | ${txLink(chain, tx)} | ${time} | ${delta} |`;
  };
  return [
    "| Hop | Chain | Transaction | Block time | ms after the feed block |",
    "|---|---|---|---|---|",
    hop("Feed posts the Play", "1301", row.origin_tx, row.feed_block_ms),
    hop("Reactive contract forwards it", "5318007", row.reactive_tx, row.reactive_block_ms),
    hop("Relay mirrors it, markets react", "84532", row.relay_base_tx, row.relay_base_block_ms),
    hop("Relay mirrors it, markets react", "1301", row.relay_unichain_tx, row.relay_unichain_block_ms),
  ].join("\n");
}

function proof(s: Sources): string {
  const e = s.evidence;
  if (!measured(e)) return NOT_MEASURED;
  const byKind = new Map<string, number>();
  for (const m of e.misses.rows) byKind.set(m.kind, (byKind.get(m.kind) ?? 0) + 1);
  const misses =
    byKind.size === 0
      ? "No misses recorded in these runs."
      : `${count(e.misses.n)} misses: ${[...byKind].map(([k, n]) => `${count(n)} ${k}`).join(", ")}. Each one is listed with its transaction and cause in [docs/EVIDENCE.md](docs/EVIDENCE.md).`;
  return [
    `Generated ${utc(e.generatedMs)} from ${count(e.totals.runs)} ${e.totals.runs === 1 ? "run" : "runs"}: ${count(e.totals.playsForwarded)} Plays and ${count(e.totals.heartbeatsForwarded)} heartbeats forwarded, ${count(e.totals.bets)} bets and takes, ${count(e.failClosed.n)} fail-closed tests.`,
    "",
    misses,
  ].join("\n");
}

const RENDERERS: Record<string, (s: Sources) => string> = {
  "live-links": liveLinks,
  "live-url": liveUrl,
  latency,
  snipes,
  omni,
  contracts,
  "full-loop": fullLoop,
  proof,
};

const BLOCK = /<!-- evidence:([a-z0-9-]+) -->[\s\S]*?<!-- \/evidence:\1 -->/g;

function fill(text: string, sources: Sources, file: string): string {
  return text.replace(BLOCK, (whole, name: string) => {
    const render = RENDERERS[name];
    if (!render) {
      console.warn(`${file}: unknown block "${name}", left as is`);
      return whole;
    }
    return `<!-- evidence:${name} -->\n${render(sources)}\n<!-- /evidence:${name} -->`;
  });
}

function main(): void {
  const check = process.argv.includes("--check");
  const sources = loadSources();
  const stale: string[] = [];
  for (const file of TARGETS) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue;
    const before = readFileSync(path, "utf8");
    const after = fill(before, sources, file);
    if (after === before) continue;
    stale.push(file);
    if (!check) writeFileSync(path, after);
  }
  const state = measured(sources.evidence) ? "measured evidence" : "no measured evidence yet";
  if (check) {
    if (stale.length > 0) {
      console.error(`Out of date (${state}): ${stale.join(", ")}. Run node --experimental-strip-types scripts/fill-docs.ts`);
      process.exitCode = 1;
    } else {
      console.log(`All generated blocks are up to date (${state}).`);
    }
    return;
  }
  console.log(stale.length > 0 ? `Updated (${state}): ${stale.join(", ")}` : `Nothing to update (${state}).`);
}

main();
