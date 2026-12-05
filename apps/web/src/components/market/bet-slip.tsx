"use client";

import { useEffect, useId, useRef, useState } from "react";
import { erc20Abi, parseEventLogs, parseUnits, zeroAddress } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { ODDS_SCALE, USDC_DECIMALS } from "@whistle/shared";
import { whistleBookAbi } from "@whistle/shared/abi";
import { chainName, type VenueId } from "@/lib/chains";
import { CONTRACTS } from "@/lib/deployments";
import { outcomeIndex, outcomeLabel, toBetState, toVoidReason, type OutcomeName } from "@/lib/domain";
import { odds as fmtOdds, seconds, usdc } from "@/lib/format";
import { DEFAULT_MAX_PRICE_AGE_MS, stopReason } from "@/lib/phase";
import { estimateLoopGas } from "@/lib/loop-gas";
import { decodeRevertReason, isUserRejection } from "@/lib/tx-errors";
import type { MarketPhase } from "@/components/ui/status-pill";
import { ProgressBar } from "@/components/ui/progress";
import { TxLink } from "@/components/ui/tx-link";
import { useToast } from "@/components/layout/toaster";
import { useNow } from "@/hooks/use-now";
import { useSendTx } from "@/hooks/use-send-tx";
import { useWalletFor } from "@/hooks/use-wallet-for";
import type { MarketReads } from "@/hooks/use-market-reads";
import type { MergedPlay } from "@/hooks/use-match-data";

interface BetSlipProps {
  chainId: VenueId;
  matchId: number;
  home: string;
  away: string;
  outcome: OutcomeName;
  phase: MarketPhase | null;
  reads: MarketReads;
  plays: readonly MergedPlay[];
}

type Flow =
  | { kind: "idle" }
  | { kind: "approving"; hash: `0x${string}` | null }
  | { kind: "placing"; hash: `0x${string}` | null }
  | { kind: "queued"; betId: bigint; hash: `0x${string}`; seq: number; odds: number; stake: bigint; outcome: OutcomeName; localQueuedMs: number; delayMs: number; maxWaitMs: number }
  | { kind: "done"; result: "matched" | "voided"; betId: bigint; hash: `0x${string}`; odds: number; stake: bigint; outcome: OutcomeName; message: string };

const SLIPPAGE_STEPS = [0, 0.5, 1, 2, 3, 5, 10];

function parseStake(input: string): bigint | null {
  if (!/^\d+(\.\d{0,6})?$/.test(input.trim())) return null;
  try {
    return parseUnits(input.trim(), USDC_DECIMALS);
  } catch {
    return null;
  }
}

function returnsLine(stake: bigint, oddsScaled: number, outcome: OutcomeName, home: string, away: string): string {
  const payout = (stake * BigInt(oddsScaled)) / BigInt(ODDS_SCALE);
  const who = outcome === "DRAW" ? "it's a draw" : `${outcomeLabel(outcome, home, away)} wins`;
  return `Returns ${usdc(payout)} USDC if ${who}`;
}

export function BetSlip({ chainId, matchId, home, away, outcome, phase, reads, plays }: BetSlipProps) {
  const contracts = CONTRACTS[chainId];
  const wallet = useWalletFor(chainId);
  const sendTx = useSendTx();
  const toast = useToast();
  const stakeId = useId();
  const slipId = useId();
  const [stakeInput, setStakeInput] = useState("1.00");
  const [slippageIdx, setSlippageIdx] = useState(3);
  const [flow, setFlow] = useState<Flow>({ kind: "idle" });

  const bookAddress = contracts.book;
  const usdcAddress = contracts.usdc;
  const book = bookAddress ?? zeroAddress;
  const usdcToken = usdcAddress ?? zeroAddress;
  const owner = wallet.address ?? zeroAddress;
  const idx = outcomeIndex(outcome);
  const quote = reads.quotes[idx];
  const params = reads.params;
  const stake = parseStake(stakeInput);
  const slippage = SLIPPAGE_STEPS[slippageIdx] ?? 2;

  const balances = useReadContracts({
    allowFailure: false,
    contracts: [
      { chainId, address: usdcToken, abi: erc20Abi, functionName: "allowance", args: [owner, book] },
      { chainId, address: usdcToken, abi: erc20Abi, functionName: "balanceOf", args: [owner] },
      { chainId, address: book, abi: whistleBookAbi, functionName: "queuedBy", args: [matchId, owner] },
    ],
    query: { enabled: reads.deployed && wallet.address !== null, refetchInterval: 6_000 },
  });
  const allowance = balances.data?.[0] ?? null;
  const balance = balances.data?.[1] ?? null;
  const queuedByMe = balances.data?.[2] ?? null;

  const trackedBet = useReadContract({
    chainId,
    address: book,
    abi: whistleBookAbi,
    functionName: "getBet",
    args: [flow.kind === "queued" ? flow.betId : 0n],
    query: { enabled: flow.kind === "queued", refetchInterval: 500 },
  });

  const trackedState = flow.kind === "queued" && trackedBet.data ? toBetState(trackedBet.data.state) : null;
  const trackedReason = flow.kind === "queued" && trackedBet.data ? toVoidReason(trackedBet.data.voidReason) : null;
  const handled = useRef<string | null>(null);

  useEffect(() => {
    if (flow.kind !== "queued" || !trackedState || trackedState === "QUEUED" || trackedState === "NONE") return;
    const key = `${flow.betId}:${trackedState}`;
    if (handled.current === key) return;
    handled.current = key;
    const stakeText = usdc(flow.stake);
    if (trackedState === "VOIDED") {
      let message: string;
      if (trackedReason === "TIMEOUT") {
        message = `Voided. The feed went quiet, so nothing was matched. ${stakeText} USDC returned.`;
      } else if (trackedReason === "PLAY_CHANGED") {
        const cause = plays.filter((p) => p.seq > flow.seq).at(-1);
        message = cause
          ? `Voided. ${stopReason(cause.kind)} at ${cause.minute}' during your bet delay. ${stakeText} USDC returned.`
          : `Voided. Play changed during your bet delay. ${stakeText} USDC returned.`;
      } else {
        message = `Voided. ${stakeText} USDC returned.`;
      }
      toast.push("voided", message);
      setFlow({ kind: "done", result: "voided", betId: flow.betId, hash: flow.hash, odds: flow.odds, stake: flow.stake, outcome: flow.outcome, message });
      return;
    }
    const message = `Matched at ${fmtOdds(flow.odds)}. ${returnsLine(flow.stake, flow.odds, flow.outcome, home, away)}.`;
    toast.push("matched", message);
    setFlow({ kind: "done", result: "matched", betId: flow.betId, hash: flow.hash, odds: flow.odds, stake: flow.stake, outcome: flow.outcome, message });
  }, [flow, trackedState, trackedReason, plays, toast, home, away]);

  const now = useNow(100, flow.kind === "queued");

  const maxPriceAgeMs = params?.maxPriceAgeMs ?? DEFAULT_MAX_PRICE_AGE_MS;
  const exposure = reads.exposure[idx];
  const houseCover =
    reads.freeAssets !== null && params && exposure !== null
      ? (() => {
          const room = params.maxExposurePerOutcome > exposure ? params.maxExposurePerOutcome - exposure : 0n;
          return room < reads.freeAssets ? room : reads.freeAssets;
        })()
      : null;
  const liability = stake !== null && quote ? (stake * BigInt(Math.max(quote.bookOdds - ODDS_SCALE, 0)) + BigInt(ODDS_SCALE - 1)) / BigInt(ODDS_SCALE) : null;
  const minOdds = quote ? Math.max(10_100, Math.floor(quote.bookOdds * (1 - slippage / 100))) : null;
  const stakeOutOfRange = stake === null || (params !== null && (stake < params.minStake || stake > params.maxStake));
  const aboveHouse = liability !== null && houseCover !== null && liability > houseCover;
  const pricesStale = quote !== null && quote.priceAgeMs > maxPriceAgeMs;
  const mirrorFinal = reads.mirror?.status === "FINISHED" || reads.mirror?.status === "ABANDONED";
  const marketOpen = phase === "open" && !mirrorFinal && (quote?.open ?? false);
  const queueFull = params !== null && queuedByMe !== null && queuedByMe >= BigInt(params.maxQueuedPerAccount);
  const needsApproval = stake !== null && allowance !== null && allowance < stake;
  const insufficient = stake !== null && balance !== null && balance < stake;
  const busy = flow.kind === "approving" || flow.kind === "placing";

  let disabledReason: string | null = null;
  let buttonLabel = "Place bet";
  if (!reads.deployed) {
    disabledReason = "Contracts not deployed yet";
    buttonLabel = "Not deployed yet";
  } else if (wallet.readiness === "disconnected") {
    buttonLabel = "Connect wallet";
  } else if (wallet.readiness === "wrong-chain") {
    buttonLabel = `Switch to ${chainName(chainId)}`;
  } else if (flow.kind === "approving") {
    buttonLabel = "Approving…";
  } else if (flow.kind === "placing") {
    buttonLabel = "Placing…";
  } else if (flow.kind === "queued") {
    buttonLabel = "Queued";
    disabledReason = "Your bet is waiting out the bet delay.";
  } else if (!quote || !params) {
    buttonLabel = "Reading prices";
    disabledReason = "Reading the market on-chain.";
  } else if (phase === "stale" || pricesStale) {
    buttonLabel = "Prices updating";
    disabledReason = "Prices are updating. Try again in a moment.";
  } else if (!marketOpen) {
    buttonLabel = phase === "stop" ? "Market closed (bet stop)" : "Market closed";
    disabledReason = phase === "stop" ? "Market closed (bet stop)." : "The market isn't taking bets right now.";
  } else if (queueFull) {
    buttonLabel = "Queue limit reached";
    disabledReason = `You have ${params.maxQueuedPerAccount} bets queued on this match. Wait for them to settle.`;
  } else if (stakeOutOfRange) {
    buttonLabel = "Check the stake";
    disabledReason = `Enter a stake between ${usdc(params.minStake)} and ${usdc(params.maxStake)} USDC.`;
  } else if (aboveHouse) {
    buttonLabel = "Above house limit";
    disabledReason = "Stake above the house limit.";
  } else if (insufficient) {
    buttonLabel = "Not enough USDC";
    disabledReason = "Not enough test USDC in this wallet.";
  } else if (needsApproval) {
    buttonLabel = "Approve USDC";
  }

  const actionable =
    reads.deployed &&
    !busy &&
    flow.kind !== "queued" &&
    (wallet.readiness !== "ready" || (disabledReason === null && stake !== null && quote !== null && minOdds !== null));

  const onPrimary = async () => {
    if (wallet.readiness === "disconnected") return wallet.connectWallet();
    if (wallet.readiness === "wrong-chain") return wallet.switchToChain();
    if (stake === null || !quote || minOdds === null || !bookAddress || !usdcAddress) return;
    if (needsApproval) {
      setFlow({ kind: "approving", hash: null });
      try {
        await sendTx(
          (w) => w({ chainId, address: usdcAddress, abi: erc20Abi, functionName: "approve", args: [bookAddress, stake] }),
          chainId,
          (hash) => setFlow({ kind: "approving", hash }),
        );
        await balances.refetch();
        setFlow({ kind: "idle" });
      } catch (error) {
        setFlow({ kind: "idle" });
        toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `The approval didn't go through: ${decodeRevertReason(error)}. No USDC moved.`);
      }
      return;
    }
    setFlow({ kind: "placing", hash: null });
    try {
      const receipt = await sendTx(
        (w) => w({ chainId, address: bookAddress, abi: whistleBookAbi, functionName: "placeBet", args: [matchId, idx, stake, minOdds] }),
        chainId,
        (hash) => setFlow({ kind: "placing", hash }),
      );
      const [queued] = parseEventLogs({ abi: whistleBookAbi, logs: receipt.logs, eventName: "BetQueued" });
      if (!queued) throw new Error("the bet was sent but no BetQueued event was found");
      void balances.refetch();
      handled.current = null;
      setFlow({
        kind: "queued",
        betId: queued.args.betId,
        hash: receipt.transactionHash,
        seq: queued.args.seq,
        odds: queued.args.odds,
        stake: queued.args.stake,
        outcome,
        localQueuedMs: Date.now(),
        delayMs: Math.max(Number(queued.args.dueAtMs - queued.args.queuedAtMs), 1),
        maxWaitMs: params?.maxWaitMs ?? 15_000,
      });
    } catch (error) {
      setFlow({ kind: "idle" });
      toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `The bet didn't go through: ${decodeRevertReason(error)}. No USDC moved.`);
    }
  };

  const refundNow = async () => {
    const account = wallet.address;
    if (!bookAddress || !account) return;
    const call = { address: bookAddress, functionName: "processQueue", args: [matchId, 25] } as const;
    try {
      await sendTx(async (w) => w({ chainId, abi: whistleBookAbi, ...call, gas: await estimateLoopGas(chainId, account, call) }), chainId);
    } catch (error) {
      toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `The refund didn't go through: ${decodeRevertReason(error)}.`);
    }
  };

  const elapsed = flow.kind === "queued" && now > 0 ? now - flow.localQueuedMs : 0;
  const queuedPct = flow.kind === "queued" ? (elapsed / flow.delayMs) * 100 : 0;
  const remainingMs = flow.kind === "queued" ? Math.max(flow.delayMs - elapsed, 0) : 0;
  const timedOut = flow.kind === "queued" && elapsed > flow.delayMs + flow.maxWaitMs;

  return (
    <section aria-labelledby={slipId} className="flex flex-col gap-4" data-testid="bet-slip">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id={slipId} className="text-base font-semibold">
          Bet slip
        </h3>
        <p className="text-[0.875rem] text-muted">
          {outcomeLabel(outcome, home, away)} <span className="num text-ink">{quote ? fmtOdds(quote.bookOdds) : "–"}</span>
        </p>
      </div>

      {flow.kind === "queued" ? (
        <div className="panel flex flex-col gap-3 p-4" data-testid="queued-card">
          <p className="text-[0.9375rem] font-medium">
            {remainingMs > 0 ? (
              <>
                Queued · matched in <span className="num">{seconds(remainingMs)}</span> unless play changes
              </>
            ) : (
              "Queued · waiting for a heartbeat to clear it"
            )}
          </p>
          <ProgressBar value={queuedPct} label="Bet delay" valueText={`${seconds(remainingMs)} left`} />
          <div className="flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] text-muted">
            <span>
              <span className="num">{usdc(flow.stake)}</span> USDC @ <span className="num">{fmtOdds(flow.odds)}</span>
            </span>
            <TxLink chainId={chainId} hash={flow.hash} />
          </div>
          {timedOut ? (
            <button type="button" className="btn btn-secondary btn-sm self-start" onClick={refundNow}>
              Refund now
            </button>
          ) : null}
        </div>
      ) : null}

      {flow.kind === "done" ? (
        <div className="panel flex flex-col gap-2 p-4" data-testid="result-card" data-result={flow.result}>
          <p className="flex items-center gap-2 text-[0.9375rem] font-semibold">
            {flow.result === "matched" ? (
              <svg aria-hidden viewBox="0 0 16 16" className="size-4 text-open">
                <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <span aria-hidden className="inline-block h-3.5 w-2.5 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line" />
            )}
            {flow.result === "matched" ? "Matched" : "Voided"}
          </p>
          <p className="text-[0.9375rem] text-ink-2">{flow.message}</p>
          <div className="flex items-center justify-between gap-2">
            <TxLink chainId={chainId} hash={flow.hash} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setFlow({ kind: "idle" })}>
              New bet
            </button>
          </div>
        </div>
      ) : null}

      {flow.kind !== "queued" && flow.kind !== "done" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={stakeId} className="text-[0.875rem] font-medium">
              Stake (USDC)
            </label>
            <input
              id={stakeId}
              inputMode="decimal"
              autoComplete="off"
              className="control num text-lg"
              value={stakeInput}
              aria-invalid={reads.deployed && stakeOutOfRange ? true : undefined}
              aria-describedby={`${stakeId}-help`}
              onChange={(e) => setStakeInput(e.target.value.replace(",", "."))}
              disabled={busy}
            />
            <p id={`${stakeId}-help`} className="min-h-5 text-[0.8125rem] text-muted">
              {params ? (
                <>
                  Min <span className="num">{usdc(params.minStake)}</span> · Max <span className="num">{usdc(params.maxStake)}</span>
                  {houseCover !== null ? (
                    <>
                      {" "}
                      · House can cover <span className="num">{usdc(houseCover)}</span> USDC on this outcome
                    </>
                  ) : null}
                </>
              ) : reads.deployed ? (
                "Reading the stake limits on-chain."
              ) : null}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${stakeId}-slip`} className="flex items-baseline justify-between text-[0.875rem] font-medium">
              <span>Accept odds down to</span>
              <span className="num">{minOdds !== null ? fmtOdds(minOdds) : "–"}</span>
            </label>
            <input
              id={`${stakeId}-slip`}
              type="range"
              min={0}
              max={SLIPPAGE_STEPS.length - 1}
              step={1}
              value={slippageIdx}
              aria-valuetext={`${slippage}% below current odds`}
              onChange={(e) => setSlippageIdx(Number(e.target.value))}
              className="w-full accent-black"
              disabled={busy}
            />
          </div>

          <p className="min-h-6 text-[0.9375rem] text-ink-2">
            {stake !== null && quote ? returnsLine(stake, quote.bookOdds, outcome, home, away) : null}
          </p>

          <div className="flex flex-col gap-2">
            <button type="button" className="btn btn-primary btn-block h-12 text-base" disabled={!actionable} onClick={onPrimary} aria-describedby={`${stakeId}-reason`}>
              {buttonLabel}
            </button>
            <p id={`${stakeId}-reason`} className="min-h-5 text-[0.8125rem] text-muted">
              {busy && flow.hash ? (
                <span className="inline-flex items-center gap-2">
                  Sent <TxLink chainId={chainId} hash={flow.hash} />
                </span>
              ) : wallet.readiness === "disconnected" && reads.deployed ? (
                "Connect a wallet on Base Sepolia or Unichain Sepolia to bet with test USDC."
              ) : insufficient ? (
                <>
                  Not enough test USDC in this wallet.{" "}
                  <a className="link" href="https://faucet.circle.com" target="_blank" rel="noreferrer noopener">
                    Get test USDC
                  </a>
                </>
              ) : (
                disabledReason
              )}
            </p>
          </div>
        </>
      ) : null}
    </section>
  );
}
