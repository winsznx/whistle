"use client";

import { zeroAddress } from "viem";
import { useReadContracts } from "wagmi";
import { whistleBookAbi, whistleRelayAbi } from "@whistle/shared/abi";
import { CHAIN } from "@whistle/shared";
import { CONTRACTS } from "@/lib/deployments";
import type { VenueId } from "@/lib/chains";

/** Bet delay and clock allowance as set on a chain's Whistle book. Null until deployed and read. */
export function useBookTiming(chainId: VenueId = CHAIN.baseSepolia) {
  const book = CONTRACTS[chainId].book;
  const reads = useReadContracts({
    allowFailure: false,
    contracts: [
      { chainId, address: book ?? zeroAddress, abi: whistleBookAbi, functionName: "betDelayMs" },
      { chainId, address: book ?? zeroAddress, abi: whistleBookAbi, functionName: "skewMs" },
    ],
    query: { enabled: Boolean(book), staleTime: 300_000 },
  });
  return {
    betDelayMs: reads.data ? Number(reads.data[0]) : null,
    skewMs: reads.data ? Number(reads.data[1]) : null,
  };
}

/** Last heartbeat mirrored by each relay. Used to detect an unreadable RPC and to show relay liveness. */
export function useRelayPulse() {
  const base = CONTRACTS[CHAIN.baseSepolia].relay;
  const uni = CONTRACTS[CHAIN.unichainSepolia].relay;
  const reads = useReadContracts({
    allowFailure: true,
    contracts: [
      { chainId: CHAIN.baseSepolia, address: base ?? zeroAddress, abi: whistleRelayAbi, functionName: "lastAnyTickLocalMs" },
      { chainId: CHAIN.unichainSepolia, address: uni ?? zeroAddress, abi: whistleRelayAbi, functionName: "lastAnyTickLocalMs" },
    ],
    query: { enabled: Boolean(base || uni), refetchInterval: 5_000 },
  });
  const failedChain =
    reads.isError || reads.data?.[0]?.status === "failure"
      ? CHAIN.baseSepolia
      : reads.data?.[1]?.status === "failure"
        ? CHAIN.unichainSepolia
        : null;
  return { failedChain: base || uni ? failedChain : null, lastOkMs: reads.dataUpdatedAt || null };
}
