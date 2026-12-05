"use client";

import { useMemo } from "react";
import { api, type ApiBet, type ApiOffer } from "@/lib/api";
import { chainName, type VenueId } from "@/lib/chains";
import { outcomeLabel, voidReasonLabel } from "@/lib/domain";
import { betKey, offerKey } from "@/lib/live-store";
import { clockTime, odds as fmtOdds, usdc } from "@/lib/format";
import { BotTag, ControlTag, GuidedTag } from "@/components/ui/tags";
import { TxLink } from "@/components/ui/tx-link";
import { useLive } from "@/components/layout/live-provider";
import { useApiQuery } from "@/hooks/use-api-query";

interface Row {
  key: string;
  atMs: number;
  text: string;
  detail: { who: string; odds: number; stake: bigint; side?: string };
  botTag: string | null;
  isControl: boolean;
  tx: string | null;
  tone: "queued" | "matched" | "voided" | "offer";
}

function betRow(b: ApiBet, home: string, away: string): Row {
  const who = outcomeLabel(b.outcome, home, away);
  const base = { who, odds: b.odds, stake: b.stake };
  const kind = b.kind === "exchange_take" ? "Take" : "Bet";
  const atMs = b.matchedMs ?? b.queuedMs ?? 0;
  if (b.state === "VOIDED") {
    return { key: betKey(b), atMs, text: `Voided (${voidReasonLabel(b.voidReason)})`, detail: base, botTag: b.botTag, isControl: b.isControl, tx: b.finalTx ?? b.queueTx, tone: "voided" };
  }
  if (b.state === "QUEUED") {
    return { key: betKey(b), atMs, text: `${kind} queued`, detail: base, botTag: b.botTag, isControl: b.isControl, tx: b.queueTx, tone: "queued" };
  }
  return { key: betKey(b), atMs, text: b.state === "MATCHED" ? "Matched" : b.state.charAt(0) + b.state.slice(1).toLowerCase(), detail: base, botTag: b.botTag, isControl: b.isControl, tx: b.finalTx ?? b.queueTx, tone: "matched" };
}

function offerRow(o: ApiOffer, home: string, away: string): Row | null {
  const who = outcomeLabel(o.outcome, home, away);
  const detail = { who, odds: o.odds, stake: o.size, side: o.side === "LAY" ? "Lay" : "Back" };
  if (o.state === "LAPSED") return { key: `o:${offerKey(o)}`, atMs: 0, text: "Offer lapsed", detail, botTag: o.botTag, isControl: false, tx: o.postTx, tone: "offer" };
  if (o.state === "LIVE") return { key: `o:${offerKey(o)}`, atMs: 0, text: "Offer posted", detail, botTag: o.botTag, isControl: false, tx: o.postTx, tone: "offer" };
  return null;
}

function Marker({ tone }: { tone: Row["tone"] }) {
  if (tone === "matched") {
    return (
      <svg aria-hidden viewBox="0 0 16 16" className="mt-0.5 size-3.5 shrink-0 text-open">
        <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tone === "voided") return <span aria-hidden className="mt-0.5 inline-block h-3.5 w-2.5 shrink-0 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line" />;
  if (tone === "queued") return <span aria-hidden className="mt-1 inline-block size-2.5 shrink-0 rounded-full border-[1.5px] border-ink" />;
  return <span aria-hidden className="mt-1 inline-block size-2.5 shrink-0 rotate-45 border-[1.5px] border-muted" />;
}

export function ActivityPanel({ chainId, matchId, home, away, limit = 14 }: { chainId: VenueId; matchId: number; home: string; away: string; limit?: number }) {
  const history = useApiQuery({ queryKey: ["bets", "match", matchId, chainId], queryFn: () => api.bets({ match: matchId, chain: chainId }), refetchIntervalMs: 30_000 });
  const liveBets = useLive((s) => s.bets);
  const liveOffers = useLive((s) => s.offers);

  const rows = useMemo(() => {
    const bets = new Map<string, ApiBet>();
    for (const b of history.data?.items ?? []) if (b.matchId === matchId && b.chainId === chainId) bets.set(betKey(b), b);
    for (const b of liveBets) if (b.matchId === matchId && b.chainId === chainId) bets.set(betKey(b), b);
    const out: Row[] = [...bets.values()].map((b) => betRow(b, home, away));
    for (const o of Object.values(liveOffers)) {
      if (o.matchId !== matchId || o.chainId !== chainId) continue;
      const r = offerRow(o, home, away);
      if (r) out.push(r);
    }
    return out.sort((a, b) => b.atMs - a.atMs).slice(0, limit);
  }, [history.data, liveBets, liveOffers, matchId, chainId, home, away, limit]);

  return (
    <section aria-labelledby={`activity-${matchId}`} className="flex flex-col gap-3" data-testid="activity-panel">
      <h3 id={`activity-${matchId}`} className="flex items-center gap-2 text-base font-semibold">
        <span aria-hidden className="inline-block size-2 rounded-full bg-open" />
        Live on {chainName(chainId)}
      </h3>
      {history.isPending && rows.length === 0 ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <span key={i} aria-hidden className="skeleton block h-11" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line-strong px-4 py-5 text-[0.9375rem] text-muted">No bets yet on this match.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {rows.map((r) => (
            <li key={r.key} className="flex items-start gap-3 py-2.5" data-tone={r.tone}>
              <Marker tone={r.tone} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="flex flex-wrap items-center gap-1.5 text-[0.9375rem] font-medium">
                  {r.text}
                  {r.botTag === "guided" ? <GuidedTag /> : r.botTag ? <BotTag /> : null}
                  {r.isControl ? <ControlTag /> : null}
                </p>
                <p className="truncate text-[0.8125rem] text-muted">
                  {r.detail.side ? `${r.detail.side} ` : ""}
                  {r.detail.who} @ <span className="num">{fmtOdds(r.detail.odds)}</span> · <span className="num">{usdc(r.detail.stake)}</span> USDC
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                {r.atMs ? <span className="num text-[0.75rem] text-faint">{clockTime(r.atMs)}</span> : null}
                <TxLink chainId={chainId} hash={r.tx} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
