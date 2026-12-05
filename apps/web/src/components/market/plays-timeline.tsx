"use client";

import { useState } from "react";
import { CHAIN } from "@whistle/shared";
import { isBetStopKind, playLabel, teamName } from "@/lib/domain";
import { clockTimeMs, signedSeconds } from "@/lib/format";
import { TxLink } from "@/components/ui/tx-link";
import { HOP_CHAIN, HOP_LABEL, type MergedPlay } from "@/hooks/use-match-data";

function reopenText(play: MergedPlay, all: readonly MergedPlay[]): string | null {
  if (!isBetStopKind(play.kind)) return null;
  const reopen = [...all].reverse().find((p) => p.seq > play.seq && p.kind === "BET_START");
  if (!reopen) return "bet stop";
  const delta = reopen.postedMs && play.postedMs ? reopen.postedMs - play.postedMs : null;
  return `bet stop → bet start at ${reopen.minute}'${delta !== null ? ` (${signedSeconds(delta)})` : ""}`;
}

export function PlaysTimeline({ plays, home, away, loading }: { plays: readonly MergedPlay[]; home: string; away: string; loading: boolean }) {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const visible = plays.filter((p) => p.kind !== "BET_START" && p.kind !== "LISTED");

  const toggle = (seq: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });

  return (
    <section aria-labelledby="plays-title" className="flex flex-col gap-3" data-testid="plays-timeline">
      <h3 id="plays-title" className="text-base font-semibold">
        Plays
      </h3>
      {loading && plays.length === 0 ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <span key={i} aria-hidden className="skeleton block h-12" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line-strong px-4 py-5 text-[0.9375rem] text-muted">No plays yet. The timeline fills from kick-off.</p>
      ) : (
        <ol className="flex flex-col divide-y divide-line rounded-[16px] border border-line">
          {visible.map((p) => {
            const team = teamName(p.team, home, away);
            const isOpen = expanded.has(p.seq);
            const stop = isBetStopKind(p.kind);
            const reopen = reopenText(p, plays);
            const panelId = `play-${p.seq}`;
            return (
              <li key={p.key}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => toggle(p.seq)}
                  className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-wash"
                >
                  <span className="num w-9 shrink-0 pt-px text-[0.9375rem] text-muted">{p.minute}&apos;</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-x-1.5 text-[0.9375rem]">
                      {stop ? <span aria-hidden className="inline-block h-3 w-2 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line" /> : null}
                      <span className="font-semibold">{playLabel(p.kind)}</span>
                      {team ? <span className="text-ink-2">· {team}</span> : null}
                      <span className="num text-ink-2">
                        · {p.homeGoals}–{p.awayGoals}
                      </span>
                    </span>
                    {reopen ? <span className="text-[0.8125rem] text-muted">{reopen}</span> : null}
                  </span>
                  <svg aria-hidden viewBox="0 0 12 12" className={`mt-1.5 size-3 shrink-0 text-muted transition-transform ${isOpen ? "rotate-180" : ""}`}>
                    <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                <div id={panelId} hidden={!isOpen} className="px-4 pb-4 pl-16">
                  <dl className="grid gap-2 text-[0.8125rem] sm:grid-cols-2">
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-muted">Posted on Unichain</dt>
                      <dd className="flex flex-wrap items-center gap-2">
                        <span className="num">{clockTimeMs(p.postedMs)}</span>
                        <TxLink chainId={CHAIN.unichainSepolia} hash={p.feedTx} />
                      </dd>
                    </div>
                    {(["reactive", "relay_base", "relay_unichain"] as const).map((hop) => {
                      const h = p.hops[hop];
                      return (
                        <div key={hop} className="flex flex-col gap-0.5">
                          <dt className="text-muted">{HOP_LABEL[hop]}</dt>
                          <dd className="flex flex-wrap items-center gap-2">
                            <span className="num">{h?.deltaMs !== null && h?.deltaMs !== undefined ? signedSeconds(h.deltaMs) : "waiting"}</span>
                            <TxLink chainId={h?.chainId ?? HOP_CHAIN[hop]} hash={h?.tx} />
                          </dd>
                        </div>
                      );
                    })}
                    {p.trueMs && p.postedMs ? (
                      <div className="flex flex-col gap-0.5 sm:col-span-2">
                        <dt className="text-muted">Real event to feed post (modelled feed lag)</dt>
                        <dd className="num">{signedSeconds(p.postedMs - p.trueMs)}</dd>
                      </div>
                    ) : null}
                  </dl>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
