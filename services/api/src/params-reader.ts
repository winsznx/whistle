import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { CHAIN, type Deployments, type MarketChainId } from "@whistle/shared";
import { whistleBookAbi } from "@whistle/shared/abi";
import type { ChainParams, ParamsReader } from "./matches.js";

const TTL_MS = 60_000;

/** Reads `betDelayMs`, `skewMs` and `maxWaitMs` from the Whistle book on each chain, cached for a minute. */
export class OnChainParamsReader implements ParamsReader {
  private readonly cache = new Map<MarketChainId, { at: number; value: ChainParams | null }>();
  private readonly clients: Record<MarketChainId, PublicClient>;

  constructor(
    private readonly deployments: () => Deployments | null,
    rpc: { base: string; unichain: string },
  ) {
    this.clients = {
      [CHAIN.baseSepolia]: createPublicClient({ transport: http(rpc.base, { timeout: 4_000 }) }),
      [CHAIN.unichainSepolia]: createPublicClient({ transport: http(rpc.unichain, { timeout: 4_000 }) }),
    };
  }

  async get(chainId: MarketChainId): Promise<ChainParams | null> {
    const hit = this.cache.get(chainId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const book = this.deployments()?.chains[chainId === CHAIN.baseSepolia ? "84532" : "1301"].book;
    let value: ChainParams | null = null;
    if (book) {
      try {
        value = await this.read(chainId, book);
      } catch {
        value = null;
      }
    }
    this.cache.set(chainId, { at: Date.now(), value });
    return value;
  }

  private async read(chainId: MarketChainId, book: Address): Promise<ChainParams> {
    const client = this.clients[chainId];
    const [betDelayMs, skewMs, maxWaitMs] = await Promise.all([
      client.readContract({ address: book, abi: whistleBookAbi, functionName: "betDelayMs" }),
      client.readContract({ address: book, abi: whistleBookAbi, functionName: "skewMs" }),
      client.readContract({ address: book, abi: whistleBookAbi, functionName: "maxWaitMs" }),
    ]);
    return { betDelayMs: Number(betDelayMs), skewMs: Number(skewMs), maxWaitMs: Number(maxWaitMs) };
  }
}
