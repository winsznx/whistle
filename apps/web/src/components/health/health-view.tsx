"use client";

import { useState, type ReactNode } from "react";
import { parseEther, zeroAddress } from "viem";
import { useReadContracts } from "wagmi";
import { CHAIN, SYSTEM_CONTRACT } from "@whistle/shared";
import { systemContractAbi, whistleRelayAbi } from "@whistle/shared/abi";
import { api, type Health } from "@/lib/api";
import { explorerAddress, VENUES, chainName } from "@/lib/chains";
import { CONTRACTS, LASNA } from "@/lib/deployments";
import { clockTime, native, seconds, shortAddress } from "@/lib/format";
import { decodeRevertReason, isUserRejection } from "@/lib/tx-errors";
import { ApiErrorNotice, Notice, RpcErrorNotice } from "@/components/ui/notice";
import { CopyButton } from "@/components/ui/copy-button";
import { PhaseIcon } from "@/components/ui/status-pill";
import { useLive } from "@/components/layout/live-provider";
import { useToast } from "@/components/layout/toaster";
import { useApiQuery } from "@/hooks/use-api-query";
import { useNow } from "@/hooks/use-now";
import { useSendTx } from "@/hooks/use-send-tx";
import { useWalletFor } from "@/hooks/use-wallet-for";

const FEED_QUIET_MS = 10_000;
const TOP_UP = parseEther("10");

function ago(ms: number | null, now: number): ReactNode {
  if (!ms) return "never";
  if (now === 0) return clockTime(ms);
  return (
    <>
      <span className="num">{seconds(Math.max(0, now - ms))}</span> ago <span className="num text-muted">({clockTime(ms)})</span>
    </>
  );
}

function StatusBadge({ ok, okText, badText }: { ok: boolean | null; okText: string; badText: string }) {
  if (ok === null) return <span className="inline-flex items-center gap-2 text-[0.875rem] text-muted"><PhaseIcon phase="unknown" />Unknown</span>;
  return (
    <span className={`inline-flex h-7 items-center gap-2 rounded-full px-3 text-[0.8125rem] font-semibold ${ok ? "bg-open-wash text-open-ink" : "bg-stop-wash text-stop-wash-ink ring-1 ring-inset ring-stop-line/40"}`}>
      <PhaseIcon phase={ok ? "open" : "stop"} />
      {ok ? okText : badText}
    </span>
  );
}

function Row({ title, address, chainId, status, children }: { title: string; address: string | null; chainId: number; status: ReactNode; children: ReactNode }) {
  const href = address ? explorerAddress(chainId, address) : null;
  return (
    <li className="grid gap-3 px-5 py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-6" data-testid="health-row">
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-[1.0625rem] font-semibold">{title}</span>
          {address && href ? (
            <a href={href} target="_blank" rel="noreferrer noopener" className="num text-[0.8125rem] text-muted underline decoration-line-strong underline-offset-[3px]">
              {shortAddress(address)}
            </a>
          ) : (
            <span className="text-[0.8125rem] text-muted">Not deployed yet</span>
          )}
        </p>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[0.9375rem] text-ink-2">{children}</p>
      </div>
      <div>{status}</div>
    </li>
  );
}

export function HealthView() {
  const query = useApiQuery({ queryKey: ["health"], queryFn: api.health, refetchIntervalMs: 10_000 });
  const liveHealth = useLive((s) => s.health);
  const health: Health | null = liveHealth ?? query.data ?? null;
  const now = useNow(1000);
  const toast = useToast();
  const sendTx = useSendTx();
  const wallet = useWalletFor(CHAIN.lasna);
  const [topping, setTopping] = useState(false);

  const reactive = LASNA.reactive;
  const baseRelay = CONTRACTS[CHAIN.baseSepolia].relay;
  const uniRelay = CONTRACTS[CHAIN.unichainSepolia].relay;
  const baseProxy = CONTRACTS[CHAIN.baseSepolia].callbackProxy;
  const uniProxy = CONTRACTS[CHAIN.unichainSepolia].callbackProxy;

  const lasnaReads = useReadContracts({
    allowFailure: false,
    contracts: [
      { chainId: CHAIN.lasna, address: SYSTEM_CONTRACT, abi: systemContractAbi, functionName: "debt", args: [reactive ?? zeroAddress] },
      { chainId: CHAIN.lasna, address: SYSTEM_CONTRACT, abi: systemContractAbi, functionName: "reserves", args: [reactive ?? zeroAddress] },
    ],
    query: { enabled: Boolean(reactive), refetchInterval: 10_000 },
  });
  const relayReads = useReadContracts({
    allowFailure: true,
    contracts: [
      { chainId: CHAIN.baseSepolia, address: baseProxy ?? zeroAddress, abi: systemContractAbi, functionName: "debt", args: [baseRelay ?? zeroAddress] },
      { chainId: CHAIN.baseSepolia, address: baseProxy ?? zeroAddress, abi: systemContractAbi, functionName: "reserves", args: [baseRelay ?? zeroAddress] },
      { chainId: CHAIN.baseSepolia, address: baseRelay ?? zeroAddress, abi: whistleRelayAbi, functionName: "lastAnyTickLocalMs" },
      { chainId: CHAIN.unichainSepolia, address: uniProxy ?? zeroAddress, abi: systemContractAbi, functionName: "debt", args: [uniRelay ?? zeroAddress] },
      { chainId: CHAIN.unichainSepolia, address: uniProxy ?? zeroAddress, abi: systemContractAbi, functionName: "reserves", args: [uniRelay ?? zeroAddress] },
      { chainId: CHAIN.unichainSepolia, address: uniRelay ?? zeroAddress, abi: whistleRelayAbi, functionName: "lastAnyTickLocalMs" },
    ],
    query: { enabled: Boolean(baseRelay || uniRelay), refetchInterval: 10_000 },
  });

  const rr = relayReads.data;
  const pick = (i: number): bigint | null => (rr?.[i]?.status === "success" ? (rr[i].result as bigint) : null);
  const reactiveDebt = lasnaReads.data?.[0] ?? health?.reactive?.debt ?? null;
  const reactiveReserves = lasnaReads.data?.[1] ?? health?.reactive?.reserves ?? null;
  const reactiveActive = reactiveDebt !== null ? reactiveDebt === 0n : health?.reactive?.status ? health.reactive.status === "active" : null;

  const relays = VENUES.map((chainId, idx) => {
    const fromApi = health?.relays.find((r) => r.chainId === chainId);
    const off = idx * 3;
    const debt = pick(off) ?? fromApi?.debt ?? null;
    const reserves = pick(off + 1) ?? fromApi?.reserves ?? null;
    const lastTick = pick(off + 2);
    return {
      chainId,
      address: (chainId === CHAIN.baseSepolia ? baseRelay : uniRelay) ?? fromApi?.address ?? null,
      debt,
      reserves,
      lastTickMs: lastTick !== null && lastTick > 0n ? Number(lastTick) : (fromApi?.lastTickLocalMs ?? null),
    };
  });

  const lastTickMs = health?.feed?.lastTickMs ?? null;
  const feedQuiet = lastTickMs !== null && now > 0 && now - lastTickMs > FEED_QUIET_MS;
  const rpcFailed = lasnaReads.isError ? CHAIN.lasna : relayReads.isError ? CHAIN.baseSepolia : null;

  const topUp = async () => {
    if (wallet.readiness === "disconnected") return wallet.connectWallet();
    if (wallet.readiness === "wrong-chain") return wallet.switchToChain();
    if (!reactive) return;
    setTopping(true);
    try {
      await sendTx((w) => w({ chainId: CHAIN.lasna, address: SYSTEM_CONTRACT, abi: systemContractAbi, functionName: "depositTo", args: [reactive], value: TOP_UP }), CHAIN.lasna);
      toast.push("matched", "Topped up 10 lREACT. Callbacks resume once the debt is cleared.");
      await lasnaReads.refetch();
    } catch (error) {
      toast.push("error", isUserRejection(error) ? "You rejected the transaction. Nothing was sent." : `The top-up didn't go through: ${decodeRevertReason(error)}.`);
    } finally {
      setTopping(false);
    }
  };

  const topUpLabel = topping ? "Topping up…" : wallet.readiness === "disconnected" ? "Connect wallet" : wallet.readiness === "wrong-chain" ? "Switch to Lasna" : "Top up 10 lREACT";

  return (
    <div className="flex flex-col gap-6" data-testid="health">
      {query.status === "error" && !liveHealth ? <ApiErrorNotice retryInSeconds={query.retryInSeconds} onRetry={() => void query.refetch()} /> : null}
      {rpcFailed ? <RpcErrorNotice chainId={rpcFailed} lastKnownMs={(rpcFailed === CHAIN.lasna ? lasnaReads.dataUpdatedAt : relayReads.dataUpdatedAt) || null} /> : null}

      {reactiveActive === false ? (
        <div role="alert" className="flex flex-col gap-4 rounded-[16px] border border-stop-line bg-stop-wash p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6" data-testid="inactive-banner">
          <p className="flex items-start gap-3 text-[1rem]">
            <PhaseIcon phase="stop" className="mt-1.5" />
            <span>
              The reactive contract is inactive (debt <span className="num">{native(reactiveDebt, 2)}</span> lREACT). Markets have stopped matching bets. This is fail-closed by design. Anyone can top it up.
            </span>
          </p>
          <button type="button" className="btn btn-primary shrink-0" disabled={topping || !reactive} onClick={topUp}>
            {topUpLabel}
          </button>
        </div>
      ) : null}
      {feedQuiet ? (
        <Notice tone="stop">
          The feed is quiet: no heartbeat for <span className="num">{seconds(now - (lastTickMs ?? now))}</span>. Markets are not matching bets until it returns.
        </Notice>
      ) : null}

      {query.isPending && !health ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} aria-hidden className="skeleton block h-20" />
          ))}
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-[16px] border border-line">
          <Row
            title="Feed (Unichain Sepolia)"
            address={CONTRACTS[CHAIN.unichainSepolia].feed}
            chainId={CHAIN.unichainSepolia}
            status={<StatusBadge ok={lastTickMs === null ? null : !feedQuiet} okText="Posting" badText="Quiet" />}
          >
            <span>last Play {ago(health?.feed?.lastPlayMs ?? null, now)}</span>
            <span>last heartbeat {ago(lastTickMs, now)}</span>
          </Row>
          <Row title="Reactive contract (Lasna)" address={reactive ?? health?.reactive?.address ?? null} chainId={CHAIN.lasna} status={<StatusBadge ok={reactiveActive} okText="Active" badText="Inactive" />}>
            <span>
              reserves <span className="num">{native(reactiveReserves, 2)}</span> lREACT
            </span>
            <span>
              debt <span className="num">{native(reactiveDebt, 2)}</span>
            </span>
          </Row>
          {relays.map((r) => (
            <Row key={r.chainId} title={`Relay (${chainName(r.chainId)})`} address={r.address} chainId={r.chainId} status={<StatusBadge ok={r.debt === null ? null : r.debt === 0n} okText="Active" badText="In debt" />}>
              <span>
                reserves <span className="num">{native(r.reserves, 4)}</span> ETH
              </span>
              <span>
                debt <span className="num">{native(r.debt, 4)}</span>
              </span>
              <span>last heartbeat {ago(r.lastTickMs, now)}</span>
            </Row>
          ))}
        </ul>
      )}

      {relays.some((r) => r.debt !== null && r.debt > 0n) ? (
        <Notice tone="stop">A relay is in debt at its callback proxy, so callbacks to that chain have stopped and its markets fail closed. The other chain keeps running.</Notice>
      ) : null}

      <section aria-labelledby="trouble-title" className="panel flex flex-col gap-3 p-5 sm:p-6">
        <h2 id="trouble-title" className="text-[1.0625rem] font-semibold">
          Troubleshooting
        </h2>
        <p className="text-[0.9375rem] text-ink-2">
          Ask your AI agent: &quot;Diagnose{" "}
          {reactive ? (
            <span className="num" title={reactive}>
              {shortAddress(reactive)}
            </span>
          ) : (
            "the reactive contract"
          )}{" "}
          on Lasna&quot; with Reactive MCP at <span className="num">https://mcp.rnk.dev/mcp</span>
        </p>
        {reactive ? <CopyButton value={`Diagnose ${reactive} on Lasna`} label="Copy prompt" copiedMessage="Prompt copied with the full address." /> : null}
      </section>
    </div>
  );
}
