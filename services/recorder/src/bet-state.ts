export type BetState = "QUEUED" | "MATCHED" | "WON" | "LOST" | "VOIDED" | "CLAIMED";

const RANK = new Map<string, number>([
  ["QUEUED", 1],
  ["MATCHED", 2],
  ["WON", 3],
  ["LOST", 3],
  ["VOIDED", 4],
  ["CLAIMED", 5],
]);

/**
 * Bet and take states only move forward (see PRD 13.5). Logs can be read twice after a reorg re-read
 * and the control book emits `BetQueued` and `BetMatched` in one transaction, so a transition is applied
 * only when it moves the bet further along.
 */
export function shouldTransition(current: string | null, next: BetState): boolean {
  if (current === null) return true;
  const currentRank = RANK.get(current);
  if (currentRank === undefined) return true;
  return (RANK.get(next) ?? 0) > currentRank;
}
