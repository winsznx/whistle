"use client";

import { useId, useState } from "react";
import { erc20Abi, parseUnits, zeroAddress } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { CHAIN, USDC_DECIMALS } from "@whistle/shared";
import { liquidityVaultAbi } from "@whistle/shared/abi";
import { fetchEvidenceWithFallback, type SnipeRow } from "@/lib/api";
import { chainName, chainShort, VENUES, type VenueId } from "@/lib/chains";
import { CONTRACTS } from "@/lib/deployments";
import { count, percent, signedUsdc, usdc } from "@/lib/format";
import { decodeRevertReason, isUserRejection } from "@/lib/tx-errors";
import { Notice, RpcErrorNotice } from "@/components/ui/notice";
import { ControlTag } from "@/components/ui/tags";
import { useToast } from "@/components/layout/toaster";
import { useApiQuery } from "@/hooks/use-api-query";
import { useSendTx } from "@/hooks/use-send-tx";
import { useWalletFor } from "@/hooks/use-wallet-for";

function parseAmount(input: string): bigint | null {
  if (!/^\d+(\.\d{0,6})?$/.test(input.trim())) return null;
  try {
    const v = parseUnits(input.trim(), USDC_DECIMALS);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3.5">
      <dt className="text-[0.9375rem] text-ink-2">{label}</dt>
      <dd className="flex flex-col items-end">
        <span className="num text-[1.125rem] font-medium">{value}</span>
        {note ? <span className="text-[0.75rem] text-muted">{note}</span> : null}
      </dd>
    </div>
  );
}

function snipeRow(rows: readonly SnipeRow[], chainId: VenueId, control: boolean): SnipeRow | null {
  const id = `${control ? "control" : "whistle"}_book_${chainId === CHAIN.baseSepolia ? "base" : "unichain"}`;
  return rows.find((r) => r.market === id) ?? null;
}

export function HouseView() {
  const [venue, setVenue] = useState<VenueId>(CHAIN.baseSepolia);
  const c = CONTRACTS[venue];
  const vaultAddress = c.vault;
  const usdcAddress = c.usdc;
  const deployed = Boolean(vaultAddress && usdcAddress);
  const wallet = useWalletFor(venue);
  const owner = wallet.address ?? zeroAddress;
  const sendTx = useSendTx();
  const toast = useToast();
  const depositId = useId();
  const withdrawId = useId();
  const [depositInput, setDepositInput] = useState("10.00");
  const [withdrawInput, setWithdrawInput] = useState("");
  const [busy, setBusy] = useState<null | "approve" | "deposit" | "withdraw">(null);

  const vault = vaultAddress ?? zeroAddress;
  const reads = useReadContracts({
    allowFailure: false,
    contracts: [
      { chainId: venue, address: vault, abi: liquidityVaultAbi, functionName: "totalAssets" },
      { chainId: venue, address: vault, abi: liquidityVaultAbi, functionName: "reserved" },
      { chainId: venue, address: vault, abi: liquidityVaultAbi, functionName: "freeAssets" },
      { chainId: venue, address: vault, abi: liquidityVaultAbi, functionName: "totalSupply" },
      { chainId: venue, address: vault, abi: liquidityVaultAbi, functionName: "balanceOf", args: [owner] },
      { chainId: venue, address: vault, abi: liquidityVaultAbi, functionName: "maxWithdraw", args: [owner] },
      { chainId: venue, address: usdcAddress ?? zeroAddress, abi: erc20Abi, functionName: "allowance", args: [owner, vault] },
      { chainId: venue, address: usdcAddress ?? zeroAddress, abi: erc20Abi, functionName: "balanceOf", args: [owner] },
    ],
    query: { enabled: deployed, refetchInterval: 6_000 },
  });
  const evidence = useApiQuery({ queryKey: ["evidence"], queryFn: fetchEvidenceWithFallback, refetchIntervalMs: 120_000 });

  const d = reads.data;
  const totalAssets = d?.[0] ?? null;
  const reserved = d?.[1] ?? null;
  const free = d?.[2] ?? null;
  const supply = d?.[3] ?? null;
  const shares = d?.[4] ?? null;
  const maxWithdraw = d?.[5] ?? null;
  const allowance = d?.[6] ?? null;
  const balance = d?.[7] ?? null;
  const share = shares !== null && supply && supply > 0n ? (Number((shares * 1_000_000n) / supply) / 10_000) : null;
  const position = useReadContract({
    chainId: venue,
    address: vault,
    abi: liquidityVaultAbi,
    functionName: "convertToAssets",
    args: [shares ?? 0n],
    query: { enabled: deployed && wallet.address !== null && shares !== null, refetchInterval: 6_000 },
  });
  const positionAssets = wallet.address ? (position.data ?? null) : null;

  const snipes = evidence.data?.evidence.snipes.rows ?? [];
  const whistle = snipeRow(snipes, venue, false);
  const control = snipeRow(snipes, venue, true);

  const depositAmount = parseAmount(depositInput);
  const withdrawAmount = parseAmount(withdrawInput);
  const needsApproval = depositAmount !== null && allowance !== null && allowance < depositAmount;
  const aboveFree = withdrawAmount !== null && maxWithdraw !== null && withdrawAmount > maxWithdraw;

  const fail = (error: unknown, what: string) =>
    toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `${what} didn't go through: ${decodeRevertReason(error)}. No USDC moved.`);

  const deposit = async () => {
    if (wallet.readiness === "disconnected") return wallet.connectWallet();
    if (wallet.readiness === "wrong-chain") return wallet.switchToChain();
    if (!vaultAddress || !usdcAddress || depositAmount === null || !wallet.address) return;
    const receiver = wallet.address;
    if (needsApproval) {
      setBusy("approve");
      try {
        await sendTx((w) => w({ chainId: venue, address: usdcAddress, abi: erc20Abi, functionName: "approve", args: [vaultAddress, depositAmount] }), venue);
        await reads.refetch();
      } catch (error) {
        fail(error, "The approval");
      } finally {
        setBusy(null);
      }
      return;
    }
    setBusy("deposit");
    try {
      await sendTx((w) => w({ chainId: venue, address: vaultAddress, abi: liquidityVaultAbi, functionName: "deposit", args: [depositAmount, receiver] }), venue);
      toast.push("matched", `Deposited ${usdc(depositAmount)} USDC into the house on ${chainName(venue)}.`);
      await reads.refetch();
    } catch (error) {
      fail(error, "The deposit");
    } finally {
      setBusy(null);
    }
  };

  const withdraw = async () => {
    if (wallet.readiness === "disconnected") return wallet.connectWallet();
    if (wallet.readiness === "wrong-chain") return wallet.switchToChain();
    if (!vaultAddress || withdrawAmount === null || aboveFree || !wallet.address) return;
    const me = wallet.address;
    setBusy("withdraw");
    try {
      await sendTx((w) => w({ chainId: venue, address: vaultAddress, abi: liquidityVaultAbi, functionName: "withdraw", args: [withdrawAmount, me, me] }), venue);
      toast.push("matched", `Withdrew ${usdc(withdrawAmount)} USDC from the house on ${chainName(venue)}.`);
      setWithdrawInput("");
      await reads.refetch();
    } catch (error) {
      fail(error, "The withdrawal");
    } finally {
      setBusy(null);
    }
  };

  const depositLabel =
    wallet.readiness === "disconnected" ? "Connect wallet" : wallet.readiness === "wrong-chain" ? `Switch to ${chainName(venue)}` : busy === "approve" ? "Approving…" : busy === "deposit" ? "Depositing…" : needsApproval ? "Approve USDC" : "Deposit";
  const withdrawLabel =
    wallet.readiness === "disconnected" ? "Connect wallet" : wallet.readiness === "wrong-chain" ? `Switch to ${chainName(venue)}` : busy === "withdraw" ? "Withdrawing…" : "Withdraw";

  return (
    <div className="flex flex-col gap-8" data-testid="house">
      <div className="segmented self-start" role="group" aria-label="Venue">
        {VENUES.map((id) => (
          <button key={id} type="button" aria-pressed={venue === id} onClick={() => setVenue(id)}>
            {chainName(id)}
          </button>
        ))}
      </div>

      {!deployed ? <Notice>Contracts not deployed yet on {chainName(venue)}. The house vault appears here once it is.</Notice> : null}
      {reads.isError ? <RpcErrorNotice chainId={venue} lastKnownMs={reads.dataUpdatedAt || null} /> : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <section aria-labelledby="vault-title" className="panel p-5 sm:p-7">
          <h2 id="vault-title" className="text-[1.25rem] font-semibold tracking-tight">
            House vault, {chainShort(venue)}
          </h2>
          {deployed && reads.isPending ? (
            <div className="mt-4 flex flex-col gap-3" aria-busy="true">
              {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                <span key={i} aria-hidden className="skeleton block h-8" />
              ))}
            </div>
          ) : (
            <>
              {totalAssets === 0n ? (
                <p className="mt-4 rounded-[12px] border border-dashed border-line-strong px-4 py-3 text-[0.9375rem] text-muted" data-testid="house-empty">
                  No deposits yet. The house is seeded by the Whistle team for the demo.
                </p>
              ) : null}
              <dl className="mt-2 divide-y divide-line">
                <Stat label="Vault value" value={`${usdc(totalAssets)} USDC`} note="Includes settled results" />
                <Stat label="Reserved for open bets" value={`${usdc(reserved)} USDC`} />
                <Stat label="Free cash" value={`${usdc(free)} USDC`} note="Caps every withdrawal" />
                <Stat
                  label="Your position"
                  value={positionAssets !== null ? `${usdc(positionAssets)} USDC` : "–"}
                  note={wallet.address ? (share !== null ? `${percent(share, 2)} of the vault` : undefined) : "Connect a wallet"}
                />
                <Stat label="You can withdraw" value={wallet.address && maxWithdraw !== null ? `${usdc(maxWithdraw)} USDC` : "–"} note={wallet.address ? undefined : "Connect a wallet"} />
                <Stat label="Snipes voided on this vault" value={whistle ? count(whistle.voided) : "–"} note={whistle ? `of ${count(whistle.attempted)} courtside bets` : "No runs recorded yet"} />
                <Stat label="PnL since launch" value={whistle?.housePnl !== null && whistle?.housePnl !== undefined ? `${signedUsdc(whistle.housePnl)} USDC` : "–"} note="Settled bets in recorded runs" />
              </dl>
            </>
          )}
        </section>

        <div className="flex flex-col gap-6">
          <section aria-labelledby="move-title" className="panel flex flex-col gap-5 p-5 sm:p-7">
            <h2 id="move-title" className="text-[1.25rem] font-semibold tracking-tight">
              Deposit or withdraw
            </h2>
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void deposit();
              }}
            >
              <label htmlFor={depositId} className="text-[0.875rem] font-medium">
                Deposit (USDC)
              </label>
              <div className="flex gap-2">
                <input id={depositId} className="control num" inputMode="decimal" value={depositInput} onChange={(e) => setDepositInput(e.target.value.replace(",", "."))} aria-invalid={depositInput !== "" && depositAmount === null ? true : undefined} />
                <button type="submit" className="btn btn-primary shrink-0" disabled={!deployed || busy !== null || (wallet.readiness === "ready" && depositAmount === null)}>
                  {depositLabel}
                </button>
              </div>
              <p className="text-[0.8125rem] text-muted">
                {balance !== null && wallet.address ? (
                  <>
                    Wallet balance <span className="num">{usdc(balance)}</span> USDC
                  </>
                ) : (
                  "Test USDC from faucet.circle.com"
                )}
              </p>
            </form>
            <form
              className="flex flex-col gap-2 border-t border-line pt-5"
              onSubmit={(e) => {
                e.preventDefault();
                void withdraw();
              }}
            >
              <label htmlFor={withdrawId} className="text-[0.875rem] font-medium">
                Withdraw (USDC)
              </label>
              <div className="flex gap-2">
                <input id={withdrawId} className="control num" inputMode="decimal" value={withdrawInput} onChange={(e) => setWithdrawInput(e.target.value.replace(",", "."))} aria-invalid={aboveFree ? true : undefined} aria-describedby={`${withdrawId}-help`} />
                <button type="submit" className="btn btn-secondary shrink-0" disabled={!deployed || busy !== null || (wallet.readiness === "ready" && (withdrawAmount === null || aboveFree))}>
                  {withdrawLabel}
                </button>
              </div>
              <p id={`${withdrawId}-help`} className={`text-[0.8125rem] ${aboveFree ? "text-danger" : "text-muted"}`}>
                {aboveFree ? (
                  "Withdrawals above free balance wait until open bets settle."
                ) : maxWithdraw !== null && wallet.address ? (
                  <>
                    You can withdraw up to <span className="num">{usdc(maxWithdraw)}</span> USDC now.
                  </>
                ) : (
                  "Withdrawals above free balance wait until open bets settle."
                )}
              </p>
            </form>
          </section>

          <section aria-labelledby="control-title" className="rounded-[24px] border border-dashed border-ink-2 p-5 sm:p-7" data-testid="control-card">
            <h2 id="control-title" className="flex flex-wrap items-center gap-2 text-[1.0625rem] font-semibold">
              Control vault <ControlTag />
            </h2>
            <p className="mt-2 text-[0.9375rem] text-ink-2">
              Same bots, same matches, no bet delay:{" "}
              {control ? (
                <>
                  PnL <span className="num font-medium text-ink">{control.housePnl !== null ? signedUsdc(control.housePnl) : "–"}</span> USDC ·{" "}
                  <span className="num font-medium text-ink">{count(control.matched)}</span> snipes matched
                </>
              ) : (
                "no runs recorded yet."
              )}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
