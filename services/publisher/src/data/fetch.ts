import { join } from "node:path";
import { loadConfig } from "../config.js";
import { loadOddsRows } from "../odds/odds-source.js";
import { loadReplaySet } from "../replay/replay-set.js";
import { StatsBombSource } from "../statsbomb/source.js";

/** `pnpm data:fetch`: downloads what the replay set needs into data/raw/ (gitignored, never redistributed). */
async function main(): Promise<void> {
  const config = loadConfig();
  const rawDir = join(config.DATA_DIR, "raw");
  const set = loadReplaySet(config.DATA_DIR);
  const source = new StatsBombSource(rawDir);
  await source.competitions();
  await source.matches(set.competition.id, set.competition.seasonId);
  for (const match of set.matches) {
    const events = await source.events(match.statsbombId);
    console.log(`events/${match.statsbombId}.json ${match.home} v ${match.away}: ${events.length} mapped-type events`);
  }
  const rows = await loadOddsRows(rawDir, set.odds.csv);
  console.log(`odds CSV: ${rows.length} rows`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
