"use client";

import { useMemo } from "react";
import { zeroAddress } from "viem";
import { useReadContracts } from "wagmi";
import { liquidityVaultAbi, whistleBookAbi, whistleRelayAbi } from "@whistle/shared/abi";
import { CONTRACTS } from "@/lib/deployments";
import { toMatchStatus, type MatchStatusName } from "@/lib/domain";
import type { VenueId } from "@/lib/chains";

const NEVER = 2n ** 64n - 1n;

export interface MirrorView {
  seq: number;
  open: boolean;
  status: MatchStatusName;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  fairOdds: [number, number, number];
  lastTickPublisherMs: number;
  lastTickLocalMs: number;
}

export interface QuoteView {
  bookOdds: number;
  fairOdds: number;
  priceAgeMs: number;
  open: boolean;
}

export interface BookParams {
  minStake: bigint;
  maxStake: bigint;
  maxExposurePerOutcome: bigint;
  maxPriceAgeMs: number;
  betDelayMs: number;
  skewMs: number;
  maxWaitMs: number;
  maxQueuedPerAccount: number;
}

export function useMarketReads(chainId: VenueId, matchId: number, enabled = true) {
  const c = CONTRACTS[chainId];
  const deployed = Boolean(c.relay && c.book && c.vault);
  const relay = c.relay ?? zeroAddress;
  const book = c.book ?? zeroAddress;
  const vault = c.vault ?? zeroAddress;
  const on = deployed && enabled;

  const live = useReadContracts({
    allowFailure: true,
    contracts: [
      { chainId, address: relay, abi: whistleRelayAbi, functionName: "mirror", args: [matchId] },
      { chainId, address: relay, abi: whistleRelayAbi, functionName: "heartbeatAgeMs", args: [matchId] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "quote", args: [matchId, 0] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "quote", args: [matchId, 1] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "quote", args: [matchId, 2] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "exposure", args: [matchId, 0] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "exposure", args: [matchId, 1] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "exposure", args: [matchId, 2] },
      { chainId, address: vault, abi: liquidityVaultAbi, functionName: "freeAssets" },
    ],
    query: { enabled: on, refetchInterval: 1_000 },
  });

  const params = useReadContracts({
    allowFailure: false,
    contracts: [
      { chainId, address: book, abi: whistleBookAbi, functionName: "minStake" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "maxStake" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "maxExposurePerOutcome" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "maxPriceAgeMs" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "betDelayMs" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "skewMs" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "maxWaitMs" },
      { chainId, address: book, abi: whistleBookAbi, functionName: "maxQueuedPerAccount" },
    ],
    query: { enabled: on, staleTime: 60_000, refetchInterval: 60_000 },
  });

  return useMemo(() => {
    const d = live.data;
    const mirrorRaw = d?.[0]?.status === "success" ? d[0].result : null;
    const mirror: MirrorView | null =
      mirrorRaw && mirrorRaw.seq > 0
        ? {
            seq: mirrorRaw.seq,
            open: mirrorRaw.open,
            status: toMatchStatus(mirrorRaw.status),
            homeGoals: mirrorRaw.homeGoals,
            awayGoals: mirrorRaw.awayGoals,
            minute: mirrorRaw.minute,
            fairOdds: [mirrorRaw.fairOdds[0] ?? 0, mirrorRaw.fairOdds[1] ?? 0, mirrorRaw.fairOdds[2] ?? 0],
            lastTickPublisherMs: Number(mirrorRaw.lastTickPublisherMs),
            lastTickLocalMs: Number(mirrorRaw.lastTickLocalMs),
          }
        : null;
    const ageRaw = d?.[1]?.status === "success" ? d[1].result : null;
    const heartbeatAgeMs = ageRaw === null || ageRaw >= NEVER ? null : Number(ageRaw);
    const quotes = [2, 3, 4].map((i): QuoteView | null => {
      const r = d?.[i];
      if (r?.status !== "success") return null;
      const [bookOdds, fairOdds, priceAgeMs, open] = r.result as readonly [number, number, bigint, boolean];
      return { bookOdds, fairOdds, priceAgeMs: Number(priceAgeMs), open };
    }) as [QuoteView | null, QuoteView | null, QuoteView | null];
    const exposure = [5, 6, 7].map((i) => {
      const r = d?.[i];
      return r?.status === "success" ? (r.result as bigint) : null;
    }) as [bigint | null, bigint | null, bigint | null];
    const freeAssets = d?.[8]?.status === "success" ? (d[8].result as bigint) : null;
    const anyFailure = live.isError || Boolean(d?.some((r) => r.status === "failure"));
    const p = params.data;
    const bookParams: BookParams | null = p
      ? {
          minStake: p[0],
          maxStake: p[1],
          maxExposurePerOutcome: p[2],
          maxPriceAgeMs: Number(p[3]),
          betDelayMs: Number(p[4]),
          skewMs: Number(p[5]),
          maxWaitMs: Number(p[6]),
          maxQueuedPerAccount: Number(p[7]),
        }
      : null;
    return {
      deployed,
      loading: on && live.isPending,
      rpcError: on && (anyFailure || params.isError),
      lastOkMs: live.dataUpdatedAt || null,
      mirror,
      heartbeatAgeMs,
      quotes,
      exposure,
      freeAssets,
      params: bookParams,
      refetch: live.refetch,
    };
  }, [live.data, live.isError, live.isPending, live.dataUpdatedAt, live.refetch, params.data, params.isError, deployed, on]);
}

export type MarketReads = ReturnType<typeof useMarketReads>;
