// Verifies one guided run end to end against the local stack, through the public API and the SSE capture.
// Called by scripts/local-e2e.sh; exits 1 when any step of the loop is missing.
//
//   node --experimental-strip-types scripts/local-e2e-check.ts --api http://127.0.0.1:8080/v1 --id <guidedId> \
//     --stream <sse capture file> [--timeout-s 240]
//
// No dependencies, so it runs with plain Node.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

interface Step {
  atMs: number;
  step: string;
  chainId: number | null;
  tx: string | null;
  detail: string | null;
}

interface GuidedRun {
  id: string;
  matchId: number;
  status: string;
  startedMs: number;
  endedMs: number | null;
  detail: string | null;
  steps: Step[];
}

interface Bet {
  chainId: number;
  kind: string;
  isControl: boolean;
  botTag: string | null;
  state: string;
  voidReason: string | null;
  matchedMs: number | null;
}

interface Hop {
  tx: string;
  blockMs: number | null;
  deltaMs: number | null;
}

interface TimelineEntry {
  seq: number;
  kind: string;
  hops: Record<string, Hop | null>;
}

const BASE = 84532;
const UNICHAIN = 1301;
const CHAINS = [BASE, UNICHAIN] as const;
const HOPS = ["reactive", "relay_base", "relay_unichain"] as const;
const SSE_TYPES = ["play", "tick", "mirrored", "bet", "offer", "guided"] as const;
const STEPS_WITHOUT_TX = new Set(["goal_true", "done"]);

const { values } = parseArgs({
  options: {
    api: { type: "string", default: "http://127.0.0.1:8080/v1" },
    id: { type: "string" },
    stream: { type: "string" },
    "timeout-s": { type: "string", default: "240" },
  },
});

const failures: string[] = [];

function check(ok: boolean, what: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${values.api}${path}`);
  if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function waitForRun(id: string, timeoutMs: number): Promise<GuidedRun> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await get<GuidedRun>(`/guided-run/${id}`);
    if (run.status !== "running" && run.status !== "queued") return run;
    if (Date.now() > deadline) return run;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

function sseEvents(file: string): Map<string, unknown[]> {
  const byType = new Map<string, unknown[]>();
  let event = "";
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:") && event) {
      try {
        byType.set(event, [...(byType.get(event) ?? []), JSON.parse(line.slice(5))]);
      } catch {
        byType.set(event, [...(byType.get(event) ?? []), null]);
      }
    } else if (line === "") event = "";
  }
  return byType;
}

function count(steps: readonly Step[], name: string, chainId?: number): number {
  return steps.filter((s) => s.step === name && (chainId === undefined || s.chainId === chainId)).length;
}

async function main(): Promise<void> {
  if (!values.id || !values.stream) throw new Error("--id and --stream are required");
  const timeoutMs = Number(values["timeout-s"]) * 1000;
  const run = await waitForRun(values.id, timeoutMs);
  const steps = run.steps;
  const at = (name: string): number | null => steps.find((s) => s.step === name)?.atMs ?? null;

  check(run.status === "done", `guided run ${run.id} finished with status done (got ${run.status}${run.detail ? `: ${run.detail}` : ""})`);
  for (const name of ["listed", "kickoff", "goal_true", "goal_posted", "bet_start", "full_time"]) {
    check(count(steps, name) === 1, `step ${name}`);
  }
  for (const chainId of CHAINS) {
    check(count(steps, "honest_bet_queued", chainId) === 1, `guided bet queued on ${chainId}`);
    check(count(steps, "settled", chainId) >= 2, `books settled on ${chainId}`);
    check(count(steps, "claimed", chainId) === 1, `guided wallet claimed on ${chainId}`);
  }
  check(count(steps, "offer_posted", BASE) === 2, "maker posted a LAPSE and a KEEP offer on Base");
  check(count(steps, "snipe_sent") === 5, "courtside snipes sent to all five markets");
  check(steps.at(-1)?.step === "done", "done is the last step");
  const withoutTx = steps.filter((s) => !STEPS_WITHOUT_TX.has(s.step) && !s.tx).map((s) => `${s.step}: ${s.detail ?? ""}`);
  check(withoutTx.length === 0, `every on-chain step has a tx hash${withoutTx.length ? ` (missing: ${withoutTx.join("; ")})` : ""}`);
  const reverted = steps.filter((s) => s.detail?.includes("reverted") || s.detail?.includes("not sent") || s.detail?.includes("not placed"));
  check(reverted.length === 0, `no step reverted or was refused${reverted.length ? ` (${reverted.map((s) => s.detail).join("; ")})` : ""}`);

  const bets = (await get<{ items: Bet[] }>(`/bets?match=${run.matchId}&limit=200`)).items;
  const find = (pred: (b: Bet) => boolean): Bet[] => bets.filter(pred);
  for (const chainId of CHAINS) {
    const guided = find((b) => b.botTag === "guided" && b.chainId === chainId);
    check(guided.length === 1 && guided[0]!.matchedMs !== null && guided[0]!.state === "CLAIMED", `guided bet on ${chainId} matched, won and claimed`);
    const snipe = find((b) => b.botTag === "courtside" && b.chainId === chainId && b.kind === "book" && !b.isControl);
    check(
      snipe.length === 1 && snipe[0]!.state === "VOIDED" && snipe[0]!.voidReason === "PLAY_CHANGED",
      `Whistle book snipe on ${chainId} voided PLAY_CHANGED (got ${snipe.map((b) => `${b.state}/${b.voidReason}`).join(",") || "none"})`,
    );
    const control = find((b) => b.botTag === "courtside" && b.chainId === chainId && b.isControl);
    check(control.length === 1 && control[0]!.matchedMs !== null, `control book snipe on ${chainId} matched (got ${control.map((b) => b.state).join(",") || "none"})`);
  }
  const take = find((b) => b.botTag === "courtside" && b.kind === "exchange_take");
  check(take.length === 1 && take[0]!.state === "VOIDED", `Whistle exchange take voided (got ${take.map((b) => `${b.state}/${b.voidReason}`).join(",") || "none"})`);

  const timeline = await get<TimelineEntry[]>(`/matches/${run.matchId}/timeline`);
  for (const entry of timeline) {
    const missing = HOPS.filter((h) => !entry.hops[h]?.tx);
    check(missing.length === 0, `Play ${entry.seq} ${entry.kind} has reactive, relay_base and relay_unichain hops${missing.length ? ` (missing ${missing.join(", ")})` : ""}`);
  }

  const events = sseEvents(values.stream);
  for (const type of SSE_TYPES) check((events.get(type)?.length ?? 0) > 0, `SSE emitted ${type} events (${events.get(type)?.length ?? 0})`);
  const offers = (events.get("offer") ?? []) as Array<{ matchId?: number; persistence?: string; state?: string } | null>;
  check(
    offers.some((o) => o?.matchId === run.matchId && o.persistence === "LAPSE" && o.state === "LAPSED"),
    "LAPSE offer lapsed on the goal",
  );

  const kickoff = at("kickoff");
  const fmt = (ms: number | null): string => (ms === null || kickoff === null ? "n/a" : `${((ms - kickoff) / 1000).toFixed(1)} s`);
  console.log(
    `timings from kick-off: goal true ${fmt(at("goal_true"))}, goal posted ${fmt(at("goal_posted"))}, ` +
      `full time ${fmt(at("full_time"))}, done ${fmt(at("done"))}; whole run ${run.endedMs ? ((run.endedMs - run.startedMs) / 1000).toFixed(1) : "n/a"} s`,
  );
  if (failures.length > 0) {
    console.error(`local e2e: ${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("local e2e: guided run verified end to end");
}

main().catch((err: unknown) => {
  console.error(`local e2e: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
