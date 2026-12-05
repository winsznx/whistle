"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { zeroAddress, type Address } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { CHAIN, ODDS_SCALE } from "@whistle/shared";
import { whistleBookAbi } from "@whistle/shared/abi";
import { api, type ApiBet } from "@/lib/api";
import { chainName, VENUES, type VenueId } from "@/lib/chains";
import { CONTRACTS } from "@/lib/deployments";
import { outcomeLabel, toBetState, toOutcome, toVoidReason, voidReasonLabel, type BetStateName, type OutcomeName, type VoidReasonName } from "@/lib/domain";
import { betKey } from "@/lib/live-store";
import { odds as fmtOdds, usdc } from "@/lib/format";
import { decodeRevertReason, isUserRejection } from "@/lib/tx-errors";
import { ApiErrorNotice, Notice, RpcErrorNotice } from "@/components/ui/notice";
import { TxLink } from "@/components/ui/tx-link";
import { ControlTag } from "@/components/ui/tags";
import { useToast } from "@/components/layout/toaster";
import { useBoard } from "@/components/board/live-board";
import { useApiQuery } from "@/hooks/use-api-query";
import { useSendTx } from "@/hooks/use-send-tx";
import { useWalletFor } from "@/hooks/use-wallet-for";

type Filter = "QUEUED" | "MATCHED" | "VOIDED" | "WON" | "LOST" | "ALL";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "QUEUED", label: "Queued" },
  { id: "MATCHED", label: "Matched" },
  { id: "VOIDED", label: "Voided" },
  { id: "WON", label: "Won" },
  { id: "LOST", label: "Lost" },
  { id: "ALL", label: "All" },
];

interface Row {
  key: string;
  chainId: VenueId;
  betId: bigint;
  kind: "book" | "exchange_take";
  matchId: number;
  outcome: OutcomeName;
  odds: number;
  stake: bigint;
  state: BetStateName;
  voidReason: VoidReasonName;
  queueTx: string | null;
  finalTx: string | null;
  isControl: boolean;
}

function useOnChainBets(chainId: VenueId, address: Address | null) {
  const book = CONTRACTS[chainId].book;
  const ids = useReadContracts({
    allowFailure: false,
    contracts: [{ chainId, address: book ?? zeroAddress, abi: whistleBookAbi, functionName: "betsOf", args: [address ?? zeroAddress] }],
    query: { enabled: Boolean(book && address), refetchInterval: 8_000 },
  });
  const list = ids.data?.[0] ?? [];
  const bets = useReadContracts({
    allowFailure: true,
    contracts: list.map((id) => ({ chainId, address: book ?? zeroAddress, abi: whistleBookAbi, functionName: "getBet", args: [id] }) as const),
    query: { enabled: Boolean(book) && list.length > 0, refetchInterval: 4_000 },
  });
  return useMemo(() => {
    const rows: Row[] = [];
    list.forEach((id, i) => {
      const r = bets.data?.[i];
      if (r?.status !== "success") return;
      const b = r.result;
      rows.push({
        key: `${chainId}:${(book ?? "").toLowerCase()}:${id}`,
        chainId,
        betId: id,
        kind: "book",
        matchId: b.matchId,
        outcome: toOutcome(b.outcome),
        odds: b.odds,
        stake: b.stake,
        state: toBetState(b.state),
        voidReason: toVoidReason(b.voidReason),
        queueTx: null,
        finalTx: null,
        isControl: false,
      });
    });
    return { rows, deployed: Boolean(book), loading: Boolean(book && address) && (ids.isPending || (list.length > 0 && bets.isPending)), error: ids.isError || bets.isError, lastOkMs: bets.dataUpdatedAt || ids.dataUpdatedAt || null, refetch: bets.refetch };
  }, [list, bets.data, bets.isPending, bets.isError, bets.dataUpdatedAt, bets.refetch, ids.isPending, ids.isError, ids.dataUpdatedAt, chainId, book, address]);
}

function payout(stake: bigint, odds: number): bigint {
  return (stake * BigInt(odds)) / BigInt(ODDS_SCALE);
}

const STATE_LABEL: Record<BetStateName, string> = { NONE: "Unknown", QUEUED: "Queued", MATCHED: "Matched", VOIDED: "Voided", WON: "Won", LOST: "Lost", CLAIMED: "Claimed" };

export function MyBets() {
  const { address, status } = useAccount();
  const connected = status === "connected" && Boolean(address);
  const owner = connected ? (address ?? null) : null;
  const toast = useToast();
  const sendTx = useSendTx();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [chainFilter, setChainFilter] = useState<VenueId | null>(null);
  const [claiming, setClaiming] = useState<string | null>(null);
  const baseWallet = useWalletFor(CHAIN.baseSepolia);
  const uniWallet = useWalletFor(CHAIN.unichainSepolia);

  const base = useOnChainBets(CHAIN.baseSepolia, owner);
  const uni = useOnChainBets(CHAIN.unichainSepolia, owner);
  const apiBets = useApiQuery({ queryKey: ["bets", "address", owner], queryFn: () => api.bets({ address: owner ?? "" }), enabled: owner !== null, refetchIntervalMs: 10_000 });
  const { query: matchesQuery } = useBoard();

  const names = useMemo(() => {
    const map = new Map<number, { home: string; away: string }>();
    for (const m of matchesQuery.data?.matches ?? []) map.set(m.id, { home: m.home, away: m.away });
    return map;
  }, [matchesQuery.data]);

  const rows = useMemo(() => {
    const byKey = new Map<string, Row>();
    const indexed = new Map<string, ApiBet>();
    for (const b of apiBets.data?.items ?? []) indexed.set(betKey(b), b);
    for (const r of [...base.rows, ...uni.rows]) {
      const meta = indexed.get(r.key);
      byKey.set(r.key, { ...r, queueTx: meta?.queueTx ?? null, finalTx: meta?.finalTx ?? null });
    }
    for (const b of apiBets.data?.items ?? []) {
      const key = betKey(b);
      if (byKey.has(key) || (b.chainId !== CHAIN.baseSepolia && b.chainId !== CHAIN.unichainSepolia)) continue;
      byKey.set(key, {
        key,
        chainId: b.chainId,
        betId: BigInt(b.betId),
        kind: b.kind,
        matchId: b.matchId,
        outcome: b.outcome,
        odds: b.odds,
        stake: b.stake,
        state: b.state,
        voidReason: b.voidReason,
        queueTx: b.queueTx,
        finalTx: b.finalTx,
        isControl: b.isControl,
      });
    }
    return [...byKey.values()].sort((a, b) => Number(b.betId - a.betId));
  }, [base.rows, uni.rows, apiBets.data]);

  const visible = rows.filter((r) => (filter === "ALL" || r.state === filter || (filter === "WON" && r.state === "CLAIMED")) && (chainFilter === null || r.chainId === chainFilter));
  const claimable = (chainId: VenueId) => rows.filter((r) => r.chainId === chainId && r.kind === "book" && r.state === "WON" && !r.isControl);

  const claim = async (chainId: VenueId, ids: bigint[], key: string) => {
    const wallet = chainId === CHAIN.baseSepolia ? baseWallet : uniWallet;
    const book = CONTRACTS[chainId].book;
    if (!book || ids.length === 0) return;
    if (wallet.readiness === "wrong-chain") return wallet.switchToChain();
    setClaiming(key);
    try {
      await sendTx((w) => w({ chainId, address: book, abi: whistleBookAbi, functionName: "claim", args: [ids] }), chainId);
      toast.push("matched", `Claimed on ${chainName(chainId)}.`);
      await (chainId === CHAIN.baseSepolia ? base.refetch() : uni.refetch());
    } catch (error) {
      toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `The claim didn't go through: ${decodeRevertReason(error)}. No USDC moved.`);
    } finally {
      setClaiming(null);
    }
  };

  if (!connected) {
    return (
      <div className="flex flex-col items-start gap-4 rounded-[24px] border border-dashed border-line-strong p-6 sm:p-8" data-testid="bets-disconnected">
        <p className="text-[1.0625rem]">Connect a wallet to see your bets.</p>
        <button type="button" className="btn btn-primary" onClick={baseWallet.connectWallet}>
          Connect wallet
        </button>
      </div>
    );
  }

  const loading = (base.loading || uni.loading || apiBets.isPending) && rows.length === 0;
  const rpcFailed = base.error ? CHAIN.baseSepolia : uni.error ? CHAIN.unichainSepolia : null;

  return (
    <div className="flex flex-col gap-6" data-testid="my-bets">
      {apiBets.status === "error" ? <ApiErrorNotice retryInSeconds={apiBets.retryInSeconds} onRetry={() => void apiBets.refetch()} /> : null}
      {rpcFailed ? <RpcErrorNotice chainId={rpcFailed} lastKnownMs={rpcFailed === CHAIN.baseSepolia ? base.lastOkMs : uni.lastOkMs} /> : null}
      {!base.deployed && !uni.deployed ? <Notice>Contracts not deployed yet. Bets indexed by the data service are shown below.</Notice> : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="segmented flex-wrap" role="group" aria-label="Filter by state">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="Filter by chain">
          <button type="button" aria-pressed={chainFilter === null} onClick={() => setChainFilter(null)}>
            All chains
          </button>
          {VENUES.map((id) => (
            <button key={id} type="button" aria-pressed={chainFilter === id} onClick={() => setChainFilter(id)}>
              {chainName(id)}
            </button>
          ))}
        </div>
      </div>

      {VENUES.map((id) => {
        const list = claimable(id);
        if (list.length === 0) return null;
        const total = list.reduce((a, r) => a + payout(r.stake, r.odds), 0n);
        return (
          <div key={id} className="panel flex flex-wrap items-center justify-between gap-3 p-4" data-testid="claim-all">
            <p className="text-[0.9375rem]">
              <span className="num">{list.length}</span> winning {list.length === 1 ? "bet" : "bets"} to claim on {chainName(id)}
            </p>
            <button type="button" className="btn btn-primary btn-sm" disabled={claiming !== null} onClick={() => claim(id, list.map((r) => r.betId), `all-${id}`)}>
              {claiming === `all-${id}` ? "Claiming…" : `Claim all · ${usdc(total)} USDC`}
            </button>
          </div>
        );
      })}

      {loading ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} aria-hidden className="skeleton block h-16" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-start gap-4 rounded-[24px] border border-dashed border-line-strong p-6 sm:p-8" data-testid="bets-empty">
          <p className="text-[1.0625rem]">No bets yet. Open a live match to place one.</p>
          <Link href="/" className="btn btn-secondary">
            Go to the live board
          </Link>
        </div>
      ) : visible.length === 0 ? (
        <p className="text-[0.9375rem] text-muted">No bets match this filter.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-[16px] border border-line">
          {visible.map((r) => {
            const n = names.get(r.matchId);
            const matchName = n ? `${n.home} v ${n.away}` : `Match ${r.matchId}`;
            const who = n ? outcomeLabel(r.outcome, n.home, n.away) : r.outcome === "HOME" ? "Home" : r.outcome === "AWAY" ? "Away" : "Draw";
            const status = r.state === "VOIDED" ? `Voided (${voidReasonLabel(r.voidReason)})` : STATE_LABEL[r.state];
            return (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5" data-testid="bet-row" data-state={r.state}>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-x-2 text-[0.9375rem]">
                    <Link href={`/match/${r.matchId}`} className="font-medium hover:underline">
                      {matchName}
                    </Link>
                    <span className="text-muted">·</span>
                    <span>
                      {who} <span className="num">@ {fmtOdds(r.odds)}</span>
                    </span>
                    <span className="text-muted">·</span>
                    <span>
                      <span className="num">{usdc(r.stake)}</span> USDC
                    </span>
                    {r.kind === "exchange_take" ? <span className="text-[0.8125rem] text-muted">exchange</span> : null}
                    {r.isControl ? <ControlTag /> : null}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted">
                    <span className="font-medium text-ink">{status}</span>
                    <span>·</span>
                    <span>{chainName(r.chainId)}</span>
                    <TxLink chainId={r.chainId} hash={r.queueTx} />
                    {r.finalTx && r.finalTx !== r.queueTx ? <TxLink chainId={r.chainId} hash={r.finalTx} /> : null}
                  </p>
                </div>
                {r.state === "WON" && r.kind === "book" ? (
                  <button type="button" className="btn btn-primary btn-sm" disabled={claiming !== null} onClick={() => claim(r.chainId, [r.betId], r.key)}>
                    {claiming === r.key ? "Claiming…" : `Claim ${usdc(payout(r.stake, r.odds))} USDC`}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
