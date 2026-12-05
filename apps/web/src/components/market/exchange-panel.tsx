"use client";

import { useId, useMemo, useState } from "react";
import { erc20Abi, parseUnits, zeroAddress, type Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { ODDS_SCALE, USDC_DECIMALS } from "@whistle/shared";
import { whistleExchangeAbi } from "@whistle/shared/abi";
import { chainName, type VenueId } from "@/lib/chains";
import { CONTRACTS } from "@/lib/deployments";
import { outcomeIndex, outcomeLabel, toOfferSide, toOfferState, toOutcome, toPersistence, type OfferSide, type OutcomeName, type Persistence } from "@/lib/domain";
import { offerKey } from "@/lib/live-store";
import { odds as fmtOdds, usdc } from "@/lib/format";
import { stopReason } from "@/lib/phase";
import { decodeRevertReason, isUserRejection } from "@/lib/tx-errors";
import type { MarketPhase } from "@/components/ui/status-pill";
import { BotTag } from "@/components/ui/tags";
import { useToast } from "@/components/layout/toaster";
import { useLive } from "@/components/layout/live-provider";
import { useSendTx } from "@/hooks/use-send-tx";
import { useWalletFor } from "@/hooks/use-wallet-for";
import type { MergedPlay } from "@/hooks/use-match-data";

interface ExchangePanelProps {
  chainId: VenueId;
  matchId: number;
  home: string;
  away: string;
  outcome: OutcomeName;
  onOutcome: (o: OutcomeName) => void;
  phase: MarketPhase | null;
  plays: readonly MergedPlay[];
  matchFinished: boolean;
}

interface OfferView {
  id: bigint;
  matchId: number;
  maker: Address;
  outcome: OutcomeName;
  side: OfferSide;
  persistence: Persistence;
  state: ReturnType<typeof toOfferState>;
  odds: number;
  seqPosted: number;
  sizeRemaining: bigint;
  sizeReserved: bigint;
  sizeMatched: bigint;
  live: boolean;
}

function scaleOdds(input: string): number | null {
  const n = Number(input);
  if (!Number.isFinite(n) || n < 1.01 || n > 1000) return null;
  return Math.round(n * ODDS_SCALE);
}

function parseAmount(input: string): bigint | null {
  if (!/^\d+(\.\d{0,6})?$/.test(input.trim())) return null;
  try {
    const v = parseUnits(input.trim(), USDC_DECIMALS);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

function layLiability(size: bigint, oddsScaled: number): bigint {
  return (size * BigInt(oddsScaled - ODDS_SCALE) + BigInt(ODDS_SCALE - 1)) / BigInt(ODDS_SCALE);
}

function useOffers(chainId: VenueId, ids: readonly bigint[] | undefined, enabled: boolean) {
  const exchange = CONTRACTS[chainId].exchange ?? zeroAddress;
  const list = ids ?? [];
  const reads = useReadContracts({
    allowFailure: true,
    contracts: list.flatMap((id) => [
      { chainId, address: exchange, abi: whistleExchangeAbi, functionName: "getOffer", args: [id] } as const,
      { chainId, address: exchange, abi: whistleExchangeAbi, functionName: "isOfferLive", args: [id] } as const,
    ]),
    query: { enabled: enabled && list.length > 0, refetchInterval: 2_000 },
  });
  return useMemo(() => {
    const out: OfferView[] = [];
    list.forEach((id, i) => {
      const o = reads.data?.[i * 2];
      const live = reads.data?.[i * 2 + 1];
      if (o?.status !== "success") return;
      const r = o.result as {
        maker: Address;
        matchId: number;
        outcome: number;
        side: number;
        persistence: number;
        state: number;
        odds: number;
        seqPosted: number;
        sizeRemaining: bigint;
        sizeReserved: bigint;
        sizeMatched: bigint;
      };
      out.push({
        id,
        matchId: r.matchId,
        maker: r.maker,
        outcome: toOutcome(r.outcome),
        side: toOfferSide(r.side),
        persistence: toPersistence(r.persistence),
        state: toOfferState(r.state),
        odds: r.odds,
        seqPosted: r.seqPosted,
        sizeRemaining: r.sizeRemaining,
        sizeReserved: r.sizeReserved,
        sizeMatched: r.sizeMatched,
        live: live?.status === "success" ? Boolean(live.result) : false,
      });
    });
    return { offers: out, loading: reads.isPending && enabled && list.length > 0, error: reads.isError };
  }, [reads.data, reads.isPending, reads.isError, list, enabled]);
}

export function ExchangePanel({ chainId, matchId, home, away, outcome, onOutcome, phase, plays, matchFinished }: ExchangePanelProps) {
  const contracts = CONTRACTS[chainId];
  const deployed = Boolean(contracts.exchange && contracts.usdc);
  const exchangeAddress = contracts.exchange;
  const usdcAddress = contracts.usdc;
  const exchange = exchangeAddress ?? zeroAddress;
  const wallet = useWalletFor(chainId);
  const sendTx = useSendTx();
  const toast = useToast();
  const formId = useId();
  const sseOffers = useLive((s) => s.offers);

  const liveIds = useReadContract({
    chainId,
    address: exchange,
    abi: whistleExchangeAbi,
    functionName: "liveOfferIds",
    args: [matchId],
    query: { enabled: deployed, refetchInterval: 2_000 },
  });
  const mine = useReadContracts({
    allowFailure: false,
    contracts: [
      { chainId, address: exchange, abi: whistleExchangeAbi, functionName: "offersOf", args: [wallet.address ?? zeroAddress] },
      { chainId, address: exchange, abi: whistleExchangeAbi, functionName: "reclaimable", args: [wallet.address ?? zeroAddress] },
      { chainId, address: contracts.usdc ?? zeroAddress, abi: erc20Abi, functionName: "allowance", args: [wallet.address ?? zeroAddress, exchange] },
      { chainId, address: exchange, abi: whistleExchangeAbi, functionName: "queuedBy", args: [matchId, wallet.address ?? zeroAddress] },
      { chainId, address: exchange, abi: whistleExchangeAbi, functionName: "maxQueuedPerAccount" },
    ],
    query: { enabled: deployed && wallet.address !== null, refetchInterval: 3_000 },
  });

  const ladderOffers = useOffers(chainId, liveIds.data, deployed);
  const myOffers = useOffers(chainId, mine.data?.[0], deployed && wallet.address !== null);
  const reclaimable = mine.data?.[1] ?? 0n;
  const allowance = mine.data?.[2] ?? null;
  const queuedByMe = mine.data?.[3] ?? null;
  const maxQueued = mine.data?.[4] ?? null;
  const queueFull = queuedByMe !== null && maxQueued !== null && queuedByMe >= BigInt(maxQueued);

  const [makerSide, setMakerSide] = useState<OfferSide>("LAY");
  const [oddsInput, setOddsInput] = useState("2.00");
  const [sizeInput, setSizeInput] = useState("5.00");
  const [persistence, setPersistence] = useState<Persistence>("LAPSE");
  const [busy, setBusy] = useState<null | "approve" | "post" | "take" | "cancel" | "reclaim">(null);
  const [selectedOffer, setSelectedOffer] = useState<bigint | null>(null);
  const [takeInput, setTakeInput] = useState("1.00");

  const idx = outcomeIndex(outcome);
  const forOutcome = ladderOffers.offers.filter((o) => o.outcome === outcome && o.live && o.state === "LIVE");
  const backLadder = forOutcome
    .filter((o) => o.side === "LAY")
    .sort((a, b) => b.odds - a.odds)
    .slice(0, 3);
  const layLadder = forOutcome
    .filter((o) => o.side === "BACK")
    .sort((a, b) => a.odds - b.odds)
    .slice(0, 3);
  const selected = forOutcome.find((o) => o.id === selectedOffer) ?? null;

  const oddsScaled = scaleOdds(oddsInput);
  const size = parseAmount(sizeInput);
  const escrow = oddsScaled !== null && size !== null ? (makerSide === "LAY" ? layLiability(size, oddsScaled) : size) : null;
  const takeSize = parseAmount(takeInput);
  const takePays = selected && takeSize !== null ? (selected.side === "LAY" ? takeSize : layLiability(takeSize, selected.odds)) : null;
  const open = phase === "open";

  const errorToast = (error: unknown, what: string) =>
    toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `${what} didn't go through: ${decodeRevertReason(error)}. No USDC moved.`);

  const ensureAllowance = async (amount: bigint): Promise<boolean> => {
    if (!usdcAddress || !exchangeAddress) return false;
    if (allowance !== null && allowance >= amount) return true;
    setBusy("approve");
    try {
      await sendTx((w) => w({ chainId, address: usdcAddress, abi: erc20Abi, functionName: "approve", args: [exchangeAddress, amount] }), chainId);
      await mine.refetch();
      return true;
    } catch (error) {
      errorToast(error, "The approval");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const walletGate = (): boolean => {
    if (wallet.readiness === "disconnected") {
      wallet.connectWallet();
      return false;
    }
    if (wallet.readiness === "wrong-chain") {
      wallet.switchToChain();
      return false;
    }
    return true;
  };

  const postOffer = async () => {
    if (!walletGate() || !exchangeAddress || oddsScaled === null || size === null || escrow === null) return;
    if (!(await ensureAllowance(escrow))) return;
    setBusy("post");
    try {
      await sendTx(
        (w) =>
          w({
            chainId,
            address: exchangeAddress,
            abi: whistleExchangeAbi,
            functionName: "postOffer",
            args: [matchId, idx, makerSide === "BACK" ? 0 : 1, oddsScaled, size, persistence === "LAPSE" ? 0 : 1],
          }),
        chainId,
      );
      toast.push("info", `Offer posted: ${makerSide === "LAY" ? "Lay" : "Back"} ${outcomeLabel(outcome, home, away)} at ${fmtOdds(oddsScaled)}.`);
      await Promise.all([mine.refetch(), liveIds.refetch()]);
    } catch (error) {
      errorToast(error, "The offer");
    } finally {
      setBusy(null);
    }
  };

  const takeOffer = async () => {
    if (!walletGate() || !exchangeAddress || !selected || takeSize === null || takePays === null) return;
    if (!(await ensureAllowance(takePays))) return;
    setBusy("take");
    try {
      await sendTx((w) => w({ chainId, address: exchangeAddress, abi: whistleExchangeAbi, functionName: "take", args: [selected.id, takeSize, selected.odds] }), chainId);
      toast.push("info", `Take queued at ${fmtOdds(selected.odds)}. It matches after the bet delay unless play changes.`);
      setSelectedOffer(null);
      void mine.refetch();
    } catch (error) {
      errorToast(error, "The take");
    } finally {
      setBusy(null);
    }
  };

  const cancelOffer = async (id: bigint) => {
    if (!walletGate() || !exchangeAddress) return;
    setBusy("cancel");
    try {
      await sendTx((w) => w({ chainId, address: exchangeAddress, abi: whistleExchangeAbi, functionName: "cancelOffer", args: [id] }), chainId);
      toast.push("info", "Offer cancelled. Unmatched funds are back in your wallet.");
      await mine.refetch();
    } catch (error) {
      errorToast(error, "The cancel");
    } finally {
      setBusy(null);
    }
  };

  const reclaim = async () => {
    if (!walletGate() || !exchangeAddress) return;
    setBusy("reclaim");
    try {
      await sendTx((w) => w({ chainId, address: exchangeAddress, abi: whistleExchangeAbi, functionName: "reclaim" }), chainId);
      toast.push("info", `${usdc(reclaimable)} USDC reclaimed.`);
      await mine.refetch();
    } catch (error) {
      errorToast(error, "The reclaim");
    } finally {
      setBusy(null);
    }
  };

  if (!deployed) {
    return <p className="panel p-4 text-[0.9375rem] text-muted">Contracts not deployed yet. The exchange opens on {chainName(chainId)} once they are.</p>;
  }

  const myRows = myOffers.offers.filter((o) => o.matchId === matchId);

  return (
    <div className="flex flex-col gap-6" data-testid="exchange-panel">
      <div className="segmented self-start" role="tablist" aria-label="Outcome">
        {(["HOME", "DRAW", "AWAY"] as const).map((o) => (
          <button key={o} type="button" role="tab" aria-selected={outcome === o} onClick={() => onOutcome(o)}>
            {outcomeLabel(o, home, away)}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3" aria-label={`Ladder for ${outcomeLabel(outcome, home, away)}`} role="group">
        {(
          [
            ["Back", backLadder],
            ["Lay", layLadder],
          ] as const
        ).map(([title, rows]) => (
          <div key={title} className="flex flex-col gap-2">
            <p className="text-[0.8125rem] font-medium text-muted">{title}</p>
            {ladderOffers.loading ? (
              <span aria-hidden className="skeleton block h-[52px]" />
            ) : rows.length === 0 ? (
              <p className="flex h-[52px] items-center rounded-[10px] border border-dashed border-line-strong px-3 text-[0.8125rem] text-muted">No offers</p>
            ) : (
              rows.map((o) => {
                const available = o.sizeRemaining > o.sizeReserved ? o.sizeRemaining - o.sizeReserved : 0n;
                const tag = sseOffers[offerKey({ chainId, offerId: Number(o.id) })]?.botTag;
                return (
                  <button
                    key={String(o.id)}
                    type="button"
                    aria-pressed={selectedOffer === o.id}
                    onClick={() => setSelectedOffer(selectedOffer === o.id ? null : o.id)}
                    className={`flex h-[52px] items-center justify-between rounded-[10px] border px-3 text-left ${
                      selectedOffer === o.id ? "border-ink shadow-[inset_0_0_0_1px_var(--ink)]" : title === "Back" ? "border-line bg-wash hover:border-line-strong" : "border-line hover:border-line-strong"
                    }`}
                  >
                    <span className="num text-lg font-medium">{fmtOdds(o.odds)}</span>
                    <span className="flex flex-col items-end gap-0.5">
                      <span className="num text-[0.8125rem] text-ink-2">{usdc(available)}</span>
                      {tag ? <BotTag /> : <span className="text-[0.6875rem] text-muted">{o.persistence === "LAPSE" ? "Lapse" : "Keep"}</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        ))}
      </div>
      {!ladderOffers.loading && backLadder.length === 0 && layLadder.length === 0 ? (
        <p className="text-[0.9375rem] text-muted">No offers yet on this outcome. Post the first one.</p>
      ) : null}

      {selected ? (
        <div className="panel flex flex-col gap-3 p-4" data-testid="take-form">
          <p className="text-[0.9375rem] font-medium">
            {selected.side === "LAY" ? "Back" : "Lay"} {outcomeLabel(outcome, home, away)} at <span className="num">{fmtOdds(selected.odds)}</span>
          </p>
          <label className="flex flex-col gap-1.5 text-[0.875rem] font-medium">
            Stake (USDC)
            <input className="control num" inputMode="decimal" value={takeInput} onChange={(e) => setTakeInput(e.target.value.replace(",", "."))} />
          </label>
          <p className="text-[0.8125rem] text-muted">
            {takePays !== null ? (
              <>
                You pay <span className="num">{usdc(takePays)}</span> USDC now. Queued for the bet delay.
              </>
            ) : (
              "Enter a stake."
            )}
          </p>
          <button type="button" className="btn btn-primary" disabled={busy !== null || !open || queueFull || takePays === null} onClick={takeOffer}>
            {busy === "approve"
              ? "Approving…"
              : busy === "take"
                ? "Taking…"
                : wallet.readiness === "wrong-chain"
                  ? `Switch to ${chainName(chainId)}`
                  : queueFull
                    ? "Queue limit reached"
                    : allowance !== null && takePays !== null && allowance < takePays
                      ? "Approve USDC"
                      : "Take"}
          </button>
          {!open ? (
            <p className="text-[0.8125rem] text-muted">Market closed (bet stop).</p>
          ) : queueFull ? (
            <p className="text-[0.8125rem] text-muted">You have {maxQueued} takes queued on this match. Wait for them to settle.</p>
          ) : null}
        </div>
      ) : null}

      <form
        aria-labelledby={`${formId}-title`}
        className="flex flex-col gap-4 border-t border-line pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          void postOffer();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={`${formId}-title`} className="text-base font-semibold">
            Offer to {makerSide === "LAY" ? "Lay" : "Back"} {outcomeLabel(outcome, home, away)}
          </h3>
          <div className="segmented" role="group" aria-label="Side">
            <button type="button" aria-pressed={makerSide === "LAY"} onClick={() => setMakerSide("LAY")}>
              Lay
            </button>
            <button type="button" aria-pressed={makerSide === "BACK"} onClick={() => setMakerSide("BACK")}>
              Back
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5 text-[0.875rem] font-medium">
            Odds
            <input className="control num" inputMode="decimal" value={oddsInput} aria-invalid={oddsScaled === null ? true : undefined} onChange={(e) => setOddsInput(e.target.value.replace(",", "."))} />
          </label>
          <label className="flex flex-col gap-1.5 text-[0.875rem] font-medium">
            Stake (USDC)
            <input className="control num" inputMode="decimal" value={sizeInput} aria-invalid={size === null ? true : undefined} onChange={(e) => setSizeInput(e.target.value.replace(",", "."))} />
          </label>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[0.875rem] font-medium">When play changes:</legend>
          <label className="flex items-start gap-2.5 text-[0.9375rem]">
            <input type="radio" name={`${formId}-persist`} className="mt-1 size-4 accent-black" checked={persistence === "LAPSE"} onChange={() => setPersistence("LAPSE")} />
            <span>
              Lapse on bet stop
              <span className="block text-[0.8125rem] text-muted">Your offer is withdrawn automatically on the next goal, card, penalty or VAR check.</span>
            </span>
          </label>
          <label className="flex items-center gap-2.5 text-[0.9375rem]">
            <input type="radio" name={`${formId}-persist`} className="size-4 accent-black" checked={persistence === "KEEP"} onChange={() => setPersistence("KEEP")} />
            Keep
          </label>
        </fieldset>
        <p className="text-[0.8125rem] text-muted">
          {escrow !== null ? (
            <>
              Escrow <span className="num">{usdc(escrow)}</span> USDC
            </>
          ) : (
            "Odds 1.01 to 1000, stake above 0."
          )}
        </p>
        <button type="submit" className="btn btn-primary" disabled={busy !== null || escrow === null || matchFinished}>
          {busy === "approve" ? "Approving…" : busy === "post" ? "Posting…" : wallet.readiness === "disconnected" ? "Connect wallet" : wallet.readiness === "wrong-chain" ? `Switch to ${chainName(chainId)}` : allowance !== null && escrow !== null && allowance < escrow ? "Approve USDC" : "Post offer"}
        </button>
      </form>

      {wallet.address ? (
        <div className="flex flex-col gap-3 border-t border-line pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold">Your offers</h3>
            {reclaimable > 0n ? (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={reclaim}>
                Reclaim {usdc(reclaimable)} USDC
              </button>
            ) : null}
          </div>
          {myRows.length === 0 ? (
            <p className="text-[0.9375rem] text-muted">No offers from this wallet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {myRows.map((o) => {
                const matched = o.sizeMatched;
                const original = o.sizeMatched + o.sizeRemaining + o.sizeReserved;
                let label: string;
                if (o.state === "CANCELLED") label = "Cancelled";
                else if (o.state === "FILLED") label = matchFinished ? "Settled" : "Filled";
                else if (!o.live && o.persistence === "LAPSE") {
                  const cause = plays.filter((p) => p.seq > o.seqPosted).at(-1);
                  label = cause ? `Lapsed at ${stopReason(cause.kind)} ${cause.minute}'` : "Lapsed";
                } else if (matched > 0n) label = `Partly matched ${usdc(matched)}/${usdc(original)}`;
                else label = matchFinished ? "Settled" : "Live";
                return (
                  <li key={String(o.id)} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="my-offer" data-state={label.split(" ")[0]}>
                    <div className="flex flex-col">
                      <span className="text-[0.9375rem]">
                        {o.side === "LAY" ? "Lay" : "Back"} {outcomeLabel(o.outcome, home, away)} <span className="num">@ {fmtOdds(o.odds)}</span>
                      </span>
                      <span className="text-[0.8125rem] text-muted">
                        <span className="num">{usdc(o.sizeRemaining)}</span> USDC left · {o.persistence === "LAPSE" ? "Lapse" : "Keep"}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[0.875rem] font-medium">{label}</span>
                      {o.state === "LIVE" && o.live ? (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => cancelOffer(o.id)}>
                          Cancel offer
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
