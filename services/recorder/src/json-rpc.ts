import { z } from "zod";
import type { Hex } from "viem";
import type { RawBlockHeader, RawLog } from "./raw-log.js";

const hex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((v) => v as Hex);

const rawLogSchema = z.object({
  address: hex,
  topics: z.array(hex),
  data: hex,
  blockNumber: hex,
  blockHash: hex,
  transactionHash: hex,
  logIndex: hex,
  removed: z.boolean().optional(),
  blockTimestamp: hex.optional(),
  blockTimestampMs: hex.optional(),
});

const headerSchema = z.object({
  number: hex,
  timestamp: hex,
  timestampMs: hex.optional(),
});

const rpcResponse = z.object({
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/** Minimal chain access used by the pollers. Implemented over HTTP JSON-RPC and faked in tests. */
export interface ChainRpc {
  readonly chainId: number;
  blockNumber(): Promise<number>;
  getLogs(addresses: readonly Hex[], fromBlock: number, toBlock: number): Promise<RawLog[]>;
  getBlockHeader(blockNumber: number): Promise<RawBlockHeader | null>;
}

export class HttpChainRpc implements ChainRpc {
  private nextId = 1;

  constructor(
    readonly chainId: number,
    private readonly url: string,
    private readonly timeoutMs = 8_000,
  ) {}

  private async call(method: string, params: unknown[]): Promise<unknown> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) throw new RpcError(`${method} HTTP ${response.status}`, response.status);
    const body = rpcResponse.parse(await response.json());
    if (body.error) throw new RpcError(`${method}: ${body.error.message}`, body.error.code);
    return body.result;
  }

  async blockNumber(): Promise<number> {
    return Number.parseInt(hex.parse(await this.call("eth_blockNumber", [])), 16);
  }

  async getLogs(addresses: readonly Hex[], fromBlock: number, toBlock: number): Promise<RawLog[]> {
    const result = await this.call("eth_getLogs", [
      { address: addresses, fromBlock: `0x${fromBlock.toString(16)}`, toBlock: `0x${toBlock.toString(16)}` },
    ]);
    return z.array(rawLogSchema).parse(result);
  }

  async getBlockHeader(blockNumber: number): Promise<RawBlockHeader | null> {
    const result = await this.call("eth_getBlockByNumber", [`0x${blockNumber.toString(16)}`, false]);
    if (result === null) return null;
    return headerSchema.parse(result);
  }
}
