export const EMPTY_MESSAGE = "No runs recorded yet.";
export const LEGACY_LABEL = "modelled, not measured";

export interface Conditions {
  runIds: string[];
  dateRange: { fromMs: number; toMs: number } | null;
  chains: string[];
  commit: string;
  /** Distinct parameter values across the selected runs (W, S, L, tick interval), in ms. */
  params: {
    betDelayMs: number[];
    skewMs: number[];
    feedLagMs: number[];
    tickIntervalMs: number[];
  };
}

export interface LatencyRow {
  id: string;
  label: string;
  kind: "play" | "tick";
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  missing: number;
  /** Timestamp resolution of the two ends and the direction of any rounding bias. */
  precision: string;
}

export interface BetStopRow {
  chainId: number;
  label: string;
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  /** Timestamp resolution of the two ends and the direction of any rounding bias. */
  precision: string;
}

export interface HonestWaitRow {
  chainId: number | null;
  label: string;
  bets: number;
  n: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  voided: Record<string, number>;
  pending: number;
}

export type SnipeMarketId =
  | "whistle_book_base"
  | "whistle_book_unichain"
  | "whistle_exchange_base"
  | "whistle_exchange_unichain"
  | "control_book_base"
  | "control_book_unichain";

export interface SnipeRow {
  market: SnipeMarketId;
  label: string;
  chainId: number;
  isControl: boolean;
  attempted: number;
  rejected: number;
  voided: number;
  matched: number;
  pending: number;
  /** Base units (USDC 6 dp) as decimal strings; settled bets only. */
  botPnl: string;
  housePnl: string;
}

export interface Outage {
  id: string;
  kind: "publisher_stopped" | "rc_debt" | "relay_debt";
  label: string;
  chainId: number | null;
  fromMs: number;
  toMs: number | null;
  notes: string | null;
}

export interface FailClosedRow {
  id: string;
  kind: Outage["kind"];
  label: string;
  chainId: number | null;
  fromMs: number;
  toMs: number;
  queuedDuringOutage: number;
  matchedDuringOutage: number;
  refundsAfterTimeout: number;
  recoveryMs: number | null;
}

export interface LegacyModel {
  label: typeof LEGACY_LABEL;
  formula: string;
  assumptions: string[];
  reactiveBlockMsOmni: number;
  reactiveBlockMsLegacy: number;
  honestWaitMeasuredMs: number | null;
  honestWaitLegacyMs: number | null;
  betStopMeasuredMs: number | null;
  betStopLegacyMs: number | null;
  loopMeasuredMs: number | null;
  loopLegacyMs: number | null;
}

export interface MissEntry {
  kind: string;
  chainId: number;
  atMs: number | null;
  originTx: string | null;
  originUrl: string | null;
  tx: string | null;
  txUrl: string | null;
  cause: string;
}

export interface Table<Row> {
  title: string;
  n: number;
  rows: Row[];
  note: string | null;
}

export interface EvidenceJson {
  generatedMs: number;
  commit: string;
  empty: boolean;
  emptyMessage: string | null;
  conditions: Conditions;
  totals: { runs: number; playsForwarded: number; heartbeatsForwarded: number; bets: number };
  hopLatency: Table<LatencyRow>;
  betStop: Table<BetStopRow>;
  honestWait: Table<HonestWaitRow>;
  snipes: Table<SnipeRow>;
  failClosed: Table<FailClosedRow>;
  legacyModel: Table<LegacyModel>;
  misses: Table<MissEntry>;
}
