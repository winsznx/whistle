import type { MarketPhase } from "@/components/ui/status-pill";
import { isBetStopKind, type MatchStatusName, type PlayKindName } from "./domain";

export const DEFAULT_MAX_PRICE_AGE_MS = 4_000;

export interface PhaseInput {
  status: MatchStatusName;
  open: boolean;
  heartbeatAgeMs: number | null;
  maxPriceAgeMs: number;
}

export function marketPhase({ status, open, heartbeatAgeMs, maxPriceAgeMs }: PhaseInput): MarketPhase {
  if (status === "ABANDONED") return "abandoned";
  if (status === "FINISHED") return "full-time";
  if (status === "HALF_TIME") return "half-time";
  if (status === "SCHEDULED" || status === "NONE") return open ? "open" : "scheduled";
  if (heartbeatAgeMs === null || heartbeatAgeMs > maxPriceAgeMs) return "stale";
  return open ? "open" : "stop";
}

export function stopReason(kind: PlayKindName): string {
  switch (kind) {
    case "GOAL":
    case "OWN_GOAL":
    case "PENALTY_SCORED":
      return "Goal";
    case "PENALTY_AWARDED":
      return "Penalty awarded";
    case "PENALTY_MISSED":
      return "Penalty missed";
    case "RED_CARD":
      return "Red card";
    case "VAR_CHECK":
    case "VAR_DECISION":
      return "VAR check";
    default:
      return "Play changed";
  }
}

export function latestStopKind(plays: readonly { kind: PlayKindName; open: boolean }[]): PlayKindName | null {
  for (const p of plays) {
    if (p.open) return null;
    if (isBetStopKind(p.kind)) return p.kind;
  }
  return null;
}
