"use client";

import { useMemo, type CSSProperties } from "react";
import { CHAIN } from "@whistle/shared";
import { chainShort } from "@/lib/chains";
import { isBetStopKind, playLabel, voidReasonLabel } from "@/lib/domain";
import type { FeedItem } from "@/lib/live-store";
import { signedSeconds } from "@/lib/format";
import { TxLink } from "@/components/ui/tx-link";
import { BotTag, ControlTag, GuidedTag } from "@/components/ui/tags";
import { useLive } from "@/components/layout/live-provider";

const HOP_TITLE = { reactive: "Reactive Network", relay_base: "Base market", relay_unichain: "Unichain market" } as const;

function Card({ item }: { item: FeedItem }) {
  switch (item.type) {
    case "play": {
      const p = item.play;
      const stop = isBetStopKind(p.kind);
      return (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[0.9375rem] font-semibold">
              {stop ? <span aria-hidden className="inline-block h-3.5 w-2.5 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line" /> : <span aria-hidden className="inline-block size-2 rounded-full bg-ink" />}
              {playLabel(p.kind)} <span className="num font-medium">{p.minute}&apos;</span>
            </span>
            <span className="num text-[0.875rem]">
              {p.homeGoals}–{p.awayGoals}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 text-[0.8125rem] text-muted">
            <span>{stop ? "Posted on the Unichain feed. Bet stop" : p.open ? "Posted on the Unichain feed. Open" : "Posted on the Unichain feed"}</span>
            <TxLink chainId={CHAIN.unichainSepolia} hash={p.feedTx} />
          </div>
        </>
      );
    }
    case "mirrored": {
      const m = item.mirrored;
      return (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[0.9375rem] font-semibold">{HOP_TITLE[m.hop]}</span>
            <span className="num text-[0.9375rem] font-medium">{m.deltaMs !== null ? signedSeconds(m.deltaMs) : ""}</span>
          </div>
          <div className="flex items-center justify-between gap-3 text-[0.8125rem] text-muted">
            <span>{m.hop === "reactive" ? "Reactive transaction on Lasna" : "Play mirrored from the feed"}</span>
            <TxLink chainId={m.chainId} hash={m.tx} />
          </div>
        </>
      );
    }
    case "bet": {
      const b = item.bet;
      const title = b.state === "VOIDED" ? `Voided (${voidReasonLabel(b.voidReason)})` : b.state === "QUEUED" ? (b.kind === "exchange_take" ? "Take queued" : "Bet queued") : b.state === "MATCHED" ? "Matched" : b.state.charAt(0) + b.state.slice(1).toLowerCase();
      return (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[0.9375rem] font-semibold">
              {title}
              {b.botTag === "guided" ? <GuidedTag /> : b.botTag ? <BotTag /> : null}
            </span>
            <span className="text-[0.8125rem] text-muted">{chainShort(b.chainId)}</span>
          </div>
          <div className="flex items-center justify-between gap-3 text-[0.8125rem] text-muted">
            <span className="flex items-center gap-1.5">
              {b.botTag === "courtside" ? "Courtside bot" : b.botTag === "maker" ? "Maker bot" : b.botTag === "honest" ? "Honest bettor" : b.botTag === "guided" ? "Demo wallet" : "Bettor"}
              {b.isControl ? <ControlTag /> : null}
            </span>
            <TxLink chainId={b.chainId} hash={b.finalTx ?? b.queueTx} />
          </div>
        </>
      );
    }
    case "offer": {
      const o = item.offer;
      return (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[0.9375rem] font-semibold">
              {o.state === "LAPSED" ? "Offer lapsed" : o.state === "LIVE" ? "Offer posted" : `Offer ${o.state.toLowerCase()}`}
              {o.botTag ? <BotTag /> : null}
            </span>
            <span className="text-[0.8125rem] text-muted">{chainShort(o.chainId)}</span>
          </div>
          <div className="flex items-center justify-between gap-3 text-[0.8125rem] text-muted">
            <span>{o.persistence === "LAPSE" ? "Lapse on bet stop" : "Keep"}</span>
            <TxLink chainId={o.chainId} hash={o.postTx} />
          </div>
        </>
      );
    }
  }
}

function matchOf(item: FeedItem): number | null {
  switch (item.type) {
    case "play":
      return item.play.matchId;
    case "mirrored":
      return item.mirrored.matchId;
    case "bet":
      return item.bet.matchId;
    case "offer":
      return item.offer.matchId;
  }
}

const SLOTS = [
  { top: 0, left: -28, rot: -1.2 },
  { top: 138, left: 8, rot: 0.8 },
  { top: 276, left: -16, rot: -0.4 },
  { top: 414, left: 0, rot: 1.1 },
] as const;

export function EventCards({ matchId, max = 4 }: { matchId: number | null; max?: number }) {
  const feed = useLive((s) => s.feed);
  const items = useMemo(() => {
    const relevant = feed.filter((f) => f.type !== "offer" || f.offer.state === "LAPSED").filter((f) => matchId === null || matchOf(f) === null || matchOf(f) === matchId);
    return relevant.slice(-max).reverse();
  }, [feed, matchId, max]);

  return (
    <div className="relative min-h-[236px] lg:min-h-[540px]" aria-label="Live events" role="log" aria-live="off" data-testid="event-cards">
      {items.length === 0 ? (
        <div className="flex min-h-[112px] flex-col justify-center gap-1 rounded-[16px] border border-dashed border-line-strong bg-raised px-4 py-4 text-[0.9375rem] text-muted lg:absolute lg:top-0 lg:left-0 lg:w-[300px]">
          <span className="font-medium text-ink-2">Waiting for the next play</span>
          <span className="text-[0.875rem]">Plays, bets and voids appear here with their transactions as the feed posts them.</span>
        </div>
      ) : (
        <ol className="flex flex-col gap-3 lg:block">
          {items.map((item, i) => {
            const slot = SLOTS[i % SLOTS.length] ?? SLOTS[0];
            return (
              <li
                key={item.id}
                className={`animate-float-in flex min-h-[112px] flex-col justify-center gap-1.5 rounded-[16px] border border-line bg-raised px-4 py-3 shadow-[var(--shadow-float)] lg:absolute lg:top-[var(--slot-top)] lg:left-[var(--slot-left)] lg:w-[300px] lg:rotate-[var(--slot-rot)] ${i > 1 ? "hidden lg:flex" : ""}`}
                style={{ "--slot-top": `${slot.top}px`, "--slot-left": `${slot.left}px`, "--slot-rot": `${slot.rot}deg`, zIndex: SLOTS.length - i } as CSSProperties}
              >
                <Card item={item} />
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
