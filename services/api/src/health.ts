import { CHAIN, MARKET_CHAINS, healthResponseSchema, type Deployments, type HealthResponse, type MarketChainId } from "@whistle/shared";
import type { Db } from "@whistle/shared/db";

/** A relay heartbeat older than this means the chain has stopped matching bets (fail closed). */
const STALE_TICK_MS = 10_000;

interface HealthSample {
  at_ms: number;
  reserves: string | null;
  debt: string | null;
}

function latestSample(db: Db, target: string, chainId: number): HealthSample | null {
  const row = db
    .prepare("SELECT at_ms, reserves, debt FROM health WHERE target = ? AND chain_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(target, chainId) as HealthSample | undefined;
  return row ?? null;
}

function latestHopMs(db: Db, hop: string, kind: "play" | "tick"): number | null {
  const v = db
    .prepare("SELECT block_ms FROM hops WHERE hop = ? AND kind = ? ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(hop, kind);
  return typeof v === "number" ? v : null;
}

function addressOrNull(value: string | undefined): string | null {
  return value && /^0x[0-9a-fA-F]{40}$/.test(value) ? value : null;
}

const RELAY_HOP: Record<MarketChainId, string> = {
  [CHAIN.baseSepolia]: "relay_base",
  [CHAIN.unichainSepolia]: "relay_unichain",
};

/** `GET /v1/health` and the SSE `health` payload, from the recorder's samples and hops. */
export function healthSnapshot(db: Db, deployments: Deployments | null, now: number): HealthResponse {
  const reactiveAddress = addressOrNull(deployments?.chains["5318007"].reactive);
  const reactive = latestSample(db, "reactive", CHAIN.lasna);
  const reactiveStatus = reactive?.debt == null ? "unknown" : BigInt(reactive.debt) > 0n ? "inactive" : "active";
  const relays = MARKET_CHAINS.map((chainId) => {
    const key = chainId === CHAIN.baseSepolia ? "84532" : "1301";
    const sample = latestSample(db, "relay", chainId);
    return {
      chainId,
      address: addressOrNull(deployments?.chains[key].relay),
      reserves: sample?.reserves ?? null,
      debt: sample?.debt ?? null,
      lastTickLocalMs: latestHopMs(db, RELAY_HOP[chainId], "tick"),
    };
  });
  const deployedRelays = relays.filter((r) => r.address !== null);
  const relaysHealthy =
    deployedRelays.length > 0 &&
    deployedRelays.every(
      (r) => r.debt !== null && BigInt(r.debt) === 0n && r.lastTickLocalMs !== null && now - r.lastTickLocalMs <= STALE_TICK_MS,
    );
  const sampledAt = db.prepare("SELECT MAX(at_ms) FROM health").pluck().get();
  return healthResponseSchema.parse({
    ok: reactiveAddress !== null && reactiveStatus === "active" && relaysHealthy,
    feed: { lastPlayMs: latestHopMs(db, "feed", "play"), lastTickMs: latestHopMs(db, "feed", "tick") },
    reactive: { address: reactiveAddress, status: reactiveStatus, reserves: reactive?.reserves ?? null, debt: reactive?.debt ?? null },
    relays,
    updatedMs: typeof sampledAt === "number" ? sampledAt : now,
  });
}
