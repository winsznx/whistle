import { PhaseIcon, type MarketPhase } from "@/components/ui/status-pill";
import { seconds } from "@/lib/format";

interface StatusStripProps {
  phase: MarketPhase | null;
  betDelayMs: number | null;
  heartbeatAgeMs: number | null;
  stopReason: string | null;
  homeGoals: number;
  awayGoals: number;
}

const TONE: Record<MarketPhase, string> = {
  open: "bg-open-wash text-open-ink border-open/25",
  stop: "bg-stop text-stop-ink border-stop-line",
  stale: "bg-wash text-ink border-dashed border-line-strong",
  "half-time": "bg-wash text-ink border-line",
  "full-time": "bg-ink text-canvas border-ink",
  abandoned: "bg-wash text-ink border-line",
  scheduled: "bg-wash text-ink-2 border-line",
  unknown: "bg-wash text-muted border-line",
};

type Part = string | { label?: string; mono: string; suffix?: string };

function Parts({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={i} className="inline">
          {i > 0 ? <span className="opacity-60"> · </span> : null}
          {typeof p === "string" ? (
            p
          ) : (
            <>
              {p.label}
              <span className="num">{p.mono}</span>
              {p.suffix}
            </>
          )}
        </span>
      ))}
    </>
  );
}

function phaseAnnouncement(phase: MarketPhase): string {
  switch (phase) {
    case "open":
      return "Market open";
    case "stale":
      return "Waiting for the feed";
    case "half-time":
      return "Half-time, market closed";
    case "full-time":
      return "Full-time, winners can claim";
    case "abandoned":
      return "Match abandoned, all bets voided";
    case "scheduled":
      return "Not started";
    default:
      return "";
  }
}

export function StatusStrip({ phase, betDelayMs, heartbeatAgeMs, stopReason, homeGoals, awayGoals }: StatusStripProps) {
  if (phase === null) {
    return (
      <div className="flex h-12 items-center gap-2.5 rounded-[12px] border border-line bg-wash px-4 text-[0.9375rem] text-muted" role="status">
        <PhaseIcon phase="unknown" />
        Reading the market
      </div>
    );
  }
  let content: Part[];
  switch (phase) {
    case "open":
      content = [
        "Open",
        ...(betDelayMs !== null ? [{ label: "bet delay ", mono: seconds(betDelayMs) }] : []),
        ...(heartbeatAgeMs !== null ? [{ label: "heartbeat ", mono: seconds(heartbeatAgeMs), suffix: " ago" }] : []),
      ];
      break;
    case "stop":
      content = ["Bet stop", stopReason ?? "Play changed", "bets queued now will be voided"];
      break;
    case "stale":
      content = [
        "Waiting for the feed",
        heartbeatAgeMs === null ? "no heartbeat yet" : { label: "no heartbeat for ", mono: seconds(heartbeatAgeMs) },
        "bets placed now won't be matched until it returns",
      ];
      break;
    case "half-time":
      content = ["Half-time", "market closed"];
      break;
    case "full-time":
      content = ["Full-time", { mono: `${homeGoals}–${awayGoals}` }, "winners can claim"];
      break;
    case "abandoned":
      content = ["Abandoned", "all bets voided and refunded"];
      break;
    case "scheduled":
      content = ["Not started", "the market opens at kick-off"];
      break;
    default:
      content = ["Reading the market"];
  }
  return (
    <div className="relative">
      <span role="status" className="sr-only">
        {phase === "stop" ? `Bet stop, ${stopReason ?? "play changed"}` : phaseAnnouncement(phase)}
      </span>
      <div
        key={phase}
        data-phase={phase}
        data-testid="status-strip"
        className={`animate-card-flip flex min-h-12 items-center gap-2.5 rounded-[12px] border px-4 py-2.5 text-[0.9375rem] font-medium ${TONE[phase]}`}
      >
        <PhaseIcon phase={phase} className={phase === "stop" ? "bg-stop-ink! ring-stop-ink!" : phase === "full-time" ? "bg-canvas!" : ""} />
        <p className="min-w-0 leading-snug">
          <Parts parts={content} />
        </p>
      </div>
    </div>
  );
}
