"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { fetchEvidenceWithFallback, type Evidence } from "@/lib/api";
import { count, dateShort, seconds } from "@/lib/format";
import { useApiQuery } from "@/hooks/use-api-query";

function Figure({ value, label, detail }: { value: string; label: string; detail: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-5">
      <p className="num text-[2.75rem] leading-none font-medium tracking-tight sm:text-[3.5rem]">{value}</p>
      <p className="text-[1rem] font-medium">{label}</p>
      <p className="text-[0.8125rem] text-muted">{detail}</p>
    </div>
  );
}

function Detail({ p95, n, missing }: { p95: number | null | undefined; n: number | undefined; missing: number | undefined }) {
  return (
    <>
      p95 <span className="num">{seconds(p95)}</span> · N = <span className="num">{count(n)}</span> · missing <span className="num">{count(missing)}</span>
    </>
  );
}

function figuresFrom(evidence: Evidence) {
  const rows = evidence.hopLatency.rows;
  const base = rows.find((r) => r.id === "feed_to_relay_base");
  const uni = rows.find((r) => r.id === "feed_to_relay_unichain");
  const snipes = evidence.snipes.rows;
  const whistle = snipes.filter((r) => !r.isControl);
  const control = snipes.filter((r) => r.isControl);
  const sum = (list: typeof snipes, key: "attempted" | "voided" | "matched") => list.reduce((a, r) => a + r[key], 0);
  return { base, uni, whistle: { attempted: sum(whistle, "attempted"), voided: sum(whistle, "voided"), matched: sum(whistle, "matched") }, control: { attempted: sum(control, "attempted"), matched: sum(control, "matched") } };
}

export function ProofFigures() {
  const query = useApiQuery({ queryKey: ["evidence"], queryFn: fetchEvidenceWithFallback, refetchIntervalMs: 120_000 });
  const evidence = query.data?.evidence;

  if (query.isPending) {
    return (
      <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-3 border-t border-line pt-5">
            <span aria-hidden className="skeleton block h-12 w-32" />
            <span aria-hidden className="skeleton block h-4 w-40" />
          </div>
        ))}
      </div>
    );
  }

  if (!evidence || evidence.empty || evidence.totals.runs === 0) {
    return (
      <div className="flex flex-col items-start gap-4 rounded-[24px] border border-dashed border-line-strong p-6 sm:p-8" data-testid="proof-empty">
        <p className="text-[1.0625rem]">{query.status === "error" ? "Can't reach the measured results right now." : "No runs recorded yet."} Figures appear here from the first measured run, misses included.</p>
        <Link href="/evidence" className="btn btn-secondary">
          Open the proof page
        </Link>
      </div>
    );
  }

  const f = figuresFrom(evidence);
  const range = evidence.conditions?.dateRange;
  return (
    <div className="flex flex-col gap-8" data-testid="proof-figures">
      <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
        <Figure value={seconds(f.base?.p50)} label="Feed to Base market, p50" detail={<Detail p95={f.base?.p95} n={f.base?.n} missing={f.base?.missing} />} />
        <Figure value={seconds(f.uni?.p50)} label="Feed to Unichain market, p50" detail={<Detail p95={f.uni?.p95} n={f.uni?.n} missing={f.uni?.missing} />} />
        <Figure value={`${count(f.whistle.voided)}/${count(f.whistle.attempted)}`} label="Courtside snipes voided by Whistle" detail={
            <>
              <span className="num">{count(f.whistle.matched)}</span> matched, every one listed
            </>
          } />
        <Figure value={`${count(f.control.matched)}/${count(f.control.attempted)}`} label="Same snipes matched on the control market" detail="Control, no bet delay" />
      </div>
      <p className="text-[0.875rem] text-muted">
        Testnet · <span className="num">{count(evidence.totals.runs)}</span> runs · <span className="num">{count(evidence.totals.playsForwarded)}</span> plays and{" "}
        <span className="num">{count(evidence.totals.heartbeatsForwarded)}</span> heartbeats forwarded
        {range ? ` · ${dateShort(range.fromMs)} to ${dateShort(range.toMs)}` : ""}
        {evidence.commit ? (
          <>
            {" "}
            · contracts at <span className="num">{evidence.commit.slice(0, 7)}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}
