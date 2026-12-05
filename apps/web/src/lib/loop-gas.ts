import { encodeFunctionData, parseAbi, type Address } from "viem";
import { getPublicClient } from "wagmi/actions";
import type { VenueId } from "./chains";
import { wagmiConfig } from "./wagmi";

/**
 * WhistleBook and WhistleExchange stop their queue, settle and sweep loops once gasleft() drops under
 * ITEM_GAS_RESERVE (90,000). eth_estimateGas therefore finds the cheapest call that succeeds, which is one
 * that processes nothing. Every write that runs one of those loops sends at least this much gas.
 */
export const LOOP_GAS_FLOOR = 3_000_000n;

/** The gas-guarded loops share one signature on both contracts, so one fragment encodes either. */
const LOOP_ABI = parseAbi([
  "function processQueue(uint32 matchId, uint16 maxItems)",
  "function settleMatched(uint32 matchId, uint16 maxItems)",
  "function settle(uint32 matchId, uint16 maxItems)",
  "function sweepLapsed(uint32 matchId, uint16 maxItems)",
]);

export interface LoopCall {
  address: Address;
  functionName: "processQueue" | "settleMatched" | "settle" | "sweepLapsed";
  args: readonly [number, number];
}

export function loopGasLimit(estimate: bigint): bigint {
  const padded = (estimate * 13n) / 10n;
  return padded > LOOP_GAS_FLOOR ? padded : LOOP_GAS_FLOOR;
}

export async function estimateLoopGas(chainId: VenueId, account: Address, call: LoopCall): Promise<bigint> {
  const data = encodeFunctionData({ abi: LOOP_ABI, functionName: call.functionName, args: call.args });
  const estimate = await getPublicClient(wagmiConfig, { chainId }).estimateGas({ account, to: call.address, data });
  return loopGasLimit(estimate);
}
