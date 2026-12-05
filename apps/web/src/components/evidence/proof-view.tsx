"use client";

import { useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CHAIN } from "@whistle/shared";
import { api, fetchEvidenceWithFallback, type Evidence } from "@/lib/api";
import { chainName, explorerTx } from "@/lib/chains";
import { evidenceCsv } from "@/lib/csv";
import { clockTime, count, dateShort, seconds, shortHash, signedUsdc } from "@/lib/format";
import { ApiErrorNotice, Notice } from "@/components/ui/notice";
import { TxLink } from "@/components/ui/tx-link";
import { useApiQuery } from "@/hooks/use-api-query";

function Table({ caption, head, children, testId }: { caption: string; head: string[]; children: ReactNode; testId?: string }) {
  return (
    <div className="overflow-x-auto rounded-[16px] border border-line" data-testid={testId} tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full min-w-[640px] border-collapse text-left text-[0.9375rem]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line bg-wash">
            {head.map((h, i) => (
              <th key={h} scope="col" className={`px-4 py-3 text-[0.8125rem] font-medium text-muted ${i > 0 ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

function Td({ children, first = false }: { children: ReactNode; first?: boolean }) {
  return first ? <th scope="row" className="px-4 py-3 font-normal">{children}</th> : <td className="num px-4 py-3 text-right">{children}</td>;
}

function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-[1.5rem] font-semibold tracking-tight sm:text-[1.75rem]">
      {children}
    </h2>
  );
}

function downloadCsv(e: Evidence) {
  const blob = new Blob([evidenceCsv(e)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `whistle-evidence-${e.commit ?? "latest"}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const TX_KINDS = [
  { id: "", label: "All" },
  { id: "play", label: "Plays" },
  { id: "tick", label: "Heartbeats" },
  { id: "bet", label: "Bets" },
] as const;

const TX_CHAINS = [null, CHAIN.unichainSepolia, CHAIN.lasna, CHAIN.baseSepolia] as const;

function Transactions() {
  const [kind, setKind] = useState<string>("");
  const [chain, setChain] = useState<number | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["transactions", kind, chain],
    queryFn: ({ pageParam }) => api.transactions({ kind, chain, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section aria-labelledby="tx-title" className="flex flex-col gap-5" data-testid="transactions">
      <SectionTitle id="tx-title">Every transaction</SectionTitle>
      <div className="flex flex-wrap items-center gap-3">
        <div className="segmented" role="group" aria-label="Kind">
          {TX_KINDS.map((k) => (
            <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
        <div className="segmented flex-wrap" role="group" aria-label="Chain">
          {TX_CHAINS.map((c) => (
            <button key={c ?? "all"} type="button" aria-pressed={chain === c} onClick={() => setChain(c)}>
              {c === null ? "All chains" : chainName(c)}
            </button>
          ))}
        </div>
      </div>
      {query.isPending ? (
        <span aria-hidden className="skeleton block h-40" />
      ) : query.isError ? (
        <Notice tone="error">Can&apos;t load transactions from the Whistle data service.</Notice>
      ) : items.length === 0 ? (
        <p className="text-[0.9375rem] text-muted">No transactions recorded yet.</p>
      ) : (
        <Table caption="Transactions" head={["Kind", "Chain", "Block time", "Origin feed tx", "Transaction"]}>
          {items.map((t) => (
            <tr key={`${t.chainId}:${t.tx}`}>
              <Td first>{t.kind.replace(/_/g, " ")}</Td>
              <td className="px-4 py-3 text-right">{chainName(t.chainId)}</td>
              <Td>{clockTime(t.blockMs)}</Td>
              <td className="px-4 py-3 text-right">{t.originTx ? <TxLink chainId={CHAIN.unichainSepolia} hash={t.originTx} /> : "–"}</td>
              <td className="px-4 py-3 text-right">
                <a href={t.explorerUrl ?? explorerTx(t.chainId, t.tx) ?? "#"} target="_blank" rel="noreferrer noopener" className="num text-[0.8125rem] underline decoration-line-strong underline-offset-[3px]">
                  {shortHash(t.tx)}
                  <span className="sr-only"> (opens explorer)</span>
                </a>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {query.hasNextPage ? (
        <button type="button" className="btn btn-secondary self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      ) : null}
    </section>
  );
}

export function ProofView() {
  const query = useApiQuery({ queryKey: ["evidence"], queryFn: fetchEvidenceWithFallback, refetchIntervalMs: 120_000 });
  const e = query.data?.evidence;

  const header = (
    <header className="flex flex-col gap-4">
      <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">Proof: every loop, every miss</h1>
      {e && !e.empty ? (
        <p className="max-w-[760px] text-[1.0625rem] text-ink-2" data-testid="proof-intro">
          Every number on this page comes from transactions you can open. Runs: <span className="num">{count(e.totals.runs)}</span>. Plays forwarded:{" "}
          <span className="num">{count(e.totals.playsForwarded)}</span>. Heartbeats forwarded: <span className="num">{count(e.totals.heartbeatsForwarded)}</span>. Bets:{" "}
          <span className="num">{count(e.totals.bets)}</span>. Conditions: Reactive Lasna, Base Sepolia, Unichain Sepolia
          {e.conditions?.dateRange ? `, ${dateShort(e.conditions.dateRange.fromMs)} to ${dateShort(e.conditions.dateRange.toMs)}` : ""}
          {e.commit ? (
            <>
              , contracts at <span className="num">{e.commit.slice(0, 7)}</span>
            </>
          ) : null}
          .
        </p>
      ) : null}
    </header>
  );

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-10" aria-busy="true">
        {header}
        <span aria-hidden className="skeleton block h-64" />
        <span aria-hidden className="skeleton block h-48" />
      </div>
    );
  }

  if (!e) {
    return (
      <div className="flex flex-col gap-10">
        {header}
        <ApiErrorNotice retryInSeconds={query.retryInSeconds} onRetry={() => void query.refetch()} />
        <Transactions />
      </div>
    );
  }

  if (e.empty || e.totals.runs === 0) {
    return (
      <div className="flex flex-col gap-10">
        {header}
        <p className="rounded-[24px] border border-dashed border-line-strong p-6 text-[1.0625rem] sm:p-8" data-testid="proof-empty">
          No runs recorded yet.
        </p>
        <Transactions />
      </div>
    );
  }

  const legacy = e.legacyModel.rows[0];
  const params = e.conditions?.params;

  return (
    <div className="flex flex-col gap-14" data-testid="proof-full">
      {header}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" onClick={() => downloadCsv(e)}>
          Download CSV
        </button>
        {query.data?.source === "static" ? <span className="text-[0.875rem] text-muted">Showing the published evidence file. The live data service is unreachable.</span> : null}
        {params ? (
          <span className="num text-[0.8125rem] text-muted">
            W {params.betDelayMs.map((v) => seconds(v)).join(", ")} · S {params.skewMs.map((v) => seconds(v)).join(", ")} · L {params.feedLagMs.map((v) => seconds(v)).join(", ")} · tick {params.tickIntervalMs.map((v) => seconds(v)).join(", ")}
          </span>
        ) : null}
      </div>

      <section aria-labelledby="lat-title" className="flex flex-col gap-5">
        <SectionTitle id="lat-title">From the feed to each market</SectionTitle>
        <Table caption="Hop latency" head={["Hop", "N", "p50", "p95", "p99", "max", "missing"]} testId="latency-table">
          {e.hopLatency.rows.map((r) => (
            <tr key={r.id}>
              <Td first>{r.label}</Td>
              <Td>{count(r.n)}</Td>
              <Td>{seconds(r.p50)}</Td>
              <Td>{seconds(r.p95)}</Td>
              <Td>{seconds(r.p99)}</Td>
              <Td>{seconds(r.max)}</Td>
              <Td>{count(r.missing)}</Td>
            </tr>
          ))}
        </Table>
        {e.hopLatency.note ? <p className="text-[0.875rem] text-muted">{e.hopLatency.note}</p> : null}
      </section>

      {e.betStop.rows.length > 0 || e.honestWait.rows.length > 0 ? (
        <section aria-labelledby="wait-title" className="flex flex-col gap-5">
          <SectionTitle id="wait-title">Bet stop and the honest bettor&apos;s wait</SectionTitle>
          <Table caption="Bet stop and honest wait" head={["Measure", "N", "p50", "p95", "p99", "max"]}>
            {e.betStop.rows.map((r) => (
              <tr key={`stop-${r.label}`}>
                <Td first>{r.label}</Td>
                <Td>{count(r.n)}</Td>
                <Td>{seconds(r.p50)}</Td>
                <Td>{seconds(r.p95)}</Td>
                <Td>{seconds(r.p99)}</Td>
                <Td>{seconds(r.max)}</Td>
              </tr>
            ))}
            {e.honestWait.rows.map((r) => (
              <tr key={`wait-${r.label}`}>
                <Td first>Queued to matched, {r.label}</Td>
                <Td>{count(r.n)}</Td>
                <Td>{seconds(r.p50)}</Td>
                <Td>{seconds(r.p95)}</Td>
                <Td>{seconds(r.p99)}</Td>
                <Td>{seconds(r.max)}</Td>
              </tr>
            ))}
          </Table>
        </section>
      ) : null}

      <section aria-labelledby="snipe-title" className="flex flex-col gap-5">
        <SectionTitle id="snipe-title">Courtside bot vs Whistle and the control market</SectionTitle>
        <Table caption="Snipes" head={["Market", "Snipes", "Voided", "Matched", "Bot PnL", "House PnL"]} testId="snipe-table">
          {e.snipes.rows.map((r) => (
            <tr key={r.market} className={r.isControl ? "bg-wash" : undefined}>
              <Td first>{r.label}</Td>
              <Td>{count(r.attempted)}</Td>
              <Td>{count(r.voided)}</Td>
              <Td>{count(r.matched)}</Td>
              <Td>{r.botPnl !== null ? `${signedUsdc(r.botPnl)} USDC` : "–"}</Td>
              <Td>{r.housePnl !== null ? `${signedUsdc(r.housePnl)} USDC` : "–"}</Td>
            </tr>
          ))}
        </Table>
      </section>

      {e.failClosed.rows.length > 0 ? (
        <section aria-labelledby="fail-title" className="flex flex-col gap-5">
          <SectionTitle id="fail-title">Forced outages</SectionTitle>
          <Table caption="Fail closed" head={["Outage", "Queued", "Matched during", "Refunded", "Recovery"]}>
            {e.failClosed.rows.map((r) => (
              <tr key={r.id}>
                <Td first>{r.label}</Td>
                <Td>{count(r.queuedDuringOutage)}</Td>
                <Td>{count(r.matchedDuringOutage)}</Td>
                <Td>{count(r.refundsAfterTimeout)}</Td>
                <Td>{seconds(r.recoveryMs)}</Td>
              </tr>
            ))}
          </Table>
        </section>
      ) : null}

      {legacy ? (
        <section aria-labelledby="legacy-title" className="rounded-[24px] border border-dashed border-line-strong p-6 sm:p-8" data-testid="legacy-card">
          <h2 id="legacy-title" className="text-[1.25rem] font-semibold">
            Same loop at legacy ~7 s Reactive blocks
          </h2>
          <p className="mt-1 text-[0.875rem] text-muted">Modelled, not measured.</p>
          <p className="mt-4 text-[1.0625rem]">
            The honest bettor waits <span className="num font-medium">{seconds(legacy.honestWaitLegacyMs)}</span> instead of <span className="num font-medium">{seconds(legacy.honestWaitMeasuredMs)}</span>.
          </p>
          <p className="num mt-3 text-[0.8125rem] text-muted">{legacy.formula}</p>
        </section>
      ) : null}

      <section aria-labelledby="miss-title" className="flex flex-col gap-5" data-testid="misses">
        <SectionTitle id="miss-title">What we got wrong</SectionTitle>
        {e.misses.rows.length === 0 ? (
          <p className="text-[0.9375rem] text-muted">No misses recorded in these runs.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-[16px] border border-line">
            {e.misses.rows.map((m, i) => (
              <li key={`${m.kind}-${m.originTx ?? i}`} className="flex flex-col gap-1.5 px-4 py-4 sm:px-5">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem]">
                  <span className="font-semibold">{m.kind.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())}</span>
                  {m.chainId ? <span className="text-muted">{chainName(m.chainId)}</span> : null}
                  {m.atMs ? <span className="num text-[0.8125rem] text-muted">{dateShort(m.atMs)} {clockTime(m.atMs)}</span> : null}
                </p>
                {m.cause ? <p className="text-[0.9375rem] text-ink-2">{m.cause}</p> : null}
                <p className="flex flex-wrap gap-3 text-[0.8125rem]">
                  {m.originTx ? (
                    <span className="flex items-center gap-1.5">
                      Feed <TxLink chainId={CHAIN.unichainSepolia} hash={m.originTx} />
                    </span>
                  ) : null}
                  {m.tx && m.chainId ? (
                    <span className="flex items-center gap-1.5">
                      Market <TxLink chainId={m.chainId} hash={m.tx} />
                    </span>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Transactions />
    </div>
  );
}
