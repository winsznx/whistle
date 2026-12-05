import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config.js";
import { findOddsRow, FOOTBALL_DATA_CSV_BASE } from "../odds/football-data-csv.js";
import { loadOddsRows } from "../odds/odds-source.js";
import { loadTeamAliases, replaySetSchema, type ReplayMatch, type ReplaySet } from "../replay/replay-set.js";
import { mapEvents, type MappedPlay } from "../statsbomb/mapper.js";
import { StatsBombSource } from "../statsbomb/source.js";

/**
 * Picks the replay set: Premier League 2015/16 (StatsBomb open data has every event; football-data.co.uk has Pinnacle
 * closing odds for every match). Rule: matches with at least 3 goals or a red card, ranked by the number of in-play
 * Plays that close the market (goals, penalties, red cards), ties by date, at most two matches per team so the set
 * shows ten different pairings. Events are fetched for the 40 highest-scoring candidates only; red-card matches with
 * fewer goals would need every events file (about 1 GB) and are not considered.
 */
const COMPETITION = { id: 2, seasonId: 27, name: "Premier League", season: "2015/2016" };
const CSV_URL = `${FOOTBALL_DATA_CSV_BASE}/1516/E0.csv`;
const CANDIDATE_POOL = 40;
const SET_SIZE = 10;
const MAX_PER_TEAM = 2;

const CLOSING_KINDS = new Set<MappedPlay["kind"]>(["GOAL", "OWN_GOAL", "PENALTY_SCORED", "PENALTY_MISSED", "PENALTY_AWARDED", "RED_CARD"]);
const GOAL_KINDS = new Set<MappedPlay["kind"]>(["GOAL", "OWN_GOAL", "PENALTY_SCORED"]);

async function main(): Promise<void> {
  const config = loadConfig();
  const rawDir = join(config.DATA_DIR, "raw");
  const source = new StatsBombSource(rawDir);
  const aliases = loadTeamAliases(config.DATA_DIR);
  const odds = await loadOddsRows(rawDir, CSV_URL);

  const matches = await source.matches(COMPETITION.id, COMPETITION.seasonId);
  const pool = matches
    .filter((m) => m.home_score + m.away_score >= 3)
    .sort((a, b) => b.home_score + b.away_score - (a.home_score + a.away_score) || a.match_date.localeCompare(b.match_date))
    .slice(0, CANDIDATE_POOL);

  const scored: Array<{ match: ReplayMatch; closing: number }> = [];
  for (const m of pool) {
    const home = m.home_team.home_team_name;
    const away = m.away_team.away_team_name;
    const row = findOddsRow(odds, { date: m.match_date, home, away, homeGoals: m.home_score, awayGoals: m.away_score }, aliases);
    const mapped = mapEvents(await source.events(m.match_id), home, away);
    if (mapped.finalScore.home !== m.home_score || mapped.finalScore.away !== m.away_score) {
      throw new Error(`mapped score ${mapped.finalScore.home}-${mapped.finalScore.away} differs from ${m.home_score}-${m.away_score} for ${m.match_id}`);
    }
    const count = (kinds: Set<MappedPlay["kind"]>): number => mapped.plays.filter((p) => kinds.has(p.kind)).length;
    const goals = mapped.plays.filter((p) => GOAL_KINDS.has(p.kind));
    const lastIndex = mapped.plays.findLastIndex((p) => GOAL_KINDS.has(p.kind));
    const last = mapped.plays[lastIndex];
    const before = mapped.plays[lastIndex - 1];
    if (!last || last.team === 0 || !before) continue;
    const counts = {
      goals: goals.length,
      penalties: count(new Set(["PENALTY_SCORED", "PENALTY_MISSED"])),
      redCards: count(new Set(["RED_CARD"])),
      ownGoals: count(new Set(["OWN_GOAL"])),
    };
    const closing = count(CLOSING_KINDS);
    const notes = [`${counts.goals} goals`];
    if (counts.penalties) notes.push(`${counts.penalties} penalt${counts.penalties === 1 ? "y" : "ies"}`);
    if (counts.redCards) notes.push(`${counts.redCards} red card${counts.redCards === 1 ? "" : "s"}`);
    if (counts.ownGoals) notes.push(`${counts.ownGoals} own goal${counts.ownGoals === 1 ? "" : "s"}`);
    scored.push({
      closing,
      match: {
        statsbombId: m.match_id,
        date: m.match_date,
        home,
        away,
        homeGoals: m.home_score,
        awayGoals: m.away_score,
        closingOdds: [row.closing.home, row.closing.draw, row.closing.away],
        counts,
        lastGoal: {
          kind: last.kind as ReplayMatch["lastGoal"]["kind"],
          team: last.team,
          minute: last.minute,
          second: last.second,
          period: last.period,
          sourceId: last.sourceId,
          homeGoalsBefore: last.homeGoals - (last.team === 1 ? 1 : 0),
          awayGoalsBefore: last.awayGoals - (last.team === 2 ? 1 : 0),
        },
        why: `${notes.join(", ")}; ${closing} bet stops in play`,
      },
    });
    console.log(`${m.match_id} ${home} ${m.home_score}-${m.away_score} ${away}: ${closing} bet stops`);
  }

  scored.sort((a, b) => b.closing - a.closing || a.match.date.localeCompare(b.match.date));
  const perTeam = new Map<string, number>();
  const chosen: ReplayMatch[] = [];
  for (const { match } of scored) {
    if ((perTeam.get(match.home) ?? 0) >= MAX_PER_TEAM || (perTeam.get(match.away) ?? 0) >= MAX_PER_TEAM) continue;
    chosen.push(match);
    perTeam.set(match.home, (perTeam.get(match.home) ?? 0) + 1);
    perTeam.set(match.away, (perTeam.get(match.away) ?? 0) + 1);
    if (chosen.length === SET_SIZE) break;
  }

  const set: ReplaySet = replaySetSchema.parse({
    competition: COMPETITION,
    odds: { csv: CSV_URL, columns: "PSCH/PSCD/PSCA (Pinnacle closing)", notes: "https://www.football-data.co.uk/notes.txt" },
    rule:
      "Premier League 2015/16 matches with at least 3 goals; from the 40 highest-scoring, ranked by in-play bet stops (goals, penalties awarded, scored and missed, red cards), ties by date, at most two matches per team.",
    matches: chosen.sort((a, b) => a.date.localeCompare(b.date)),
  });
  writeFileSync(join(config.DATA_DIR, "replay-set.json"), `${JSON.stringify(set, null, 2)}\n`);
  console.log(`wrote ${set.matches.length} matches to data/replay-set.json`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
