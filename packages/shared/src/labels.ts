function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

/** PRD 9.2 replay label for a match replayed at real speed. */
export function replayLabel(feedLagMs: number): string {
  return `Replay of a real match · StatsBomb data · real event timing · feed lag modelled at ${seconds(feedLagMs)} s`;
}

/** Label for windows-mode and guided replays, where gaps between events are skipped. */
export function condensedReplayLabel(feedLagMs: number): string {
  return `Condensed replay of a real match · StatsBomb data · real event timing · feed lag modelled at ${seconds(feedLagMs)} s`;
}

export const HALF_TIME_SHORTENED_NOTE = "half-time shortened to 60 s";
export const BOT_LABEL = "bot";
export const ODDS_MODEL_LABEL = "Odds model: published assumptions";
