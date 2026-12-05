/**
 * football-data.co.uk season CSVs (https://www.football-data.co.uk/notes.txt, checked December 2026). Per notes.txt,
 * bookmaker columns without a "C" are pre-closing odds collected on Friday or Tuesday afternoon; the same columns with
 * a "C" after the bookmaker prefix are closing odds. The 2015/16 Premier League file (mmz4281/1516/E0.csv) carries
 * Pinnacle closing odds `PSCH`, `PSCD`, `PSCA` for all 380 matches; there are no `AvgC*` columns that season.
 */
export const FOOTBALL_DATA_CSV_BASE = "https://www.football-data.co.uk/mmz4281";

/** Closing 1X2 columns in order of preference. */
export const CLOSING_COLUMNS: ReadonlyArray<readonly [string, string, string]> = [
  ["PSCH", "PSCD", "PSCA"],
  ["AvgCH", "AvgCD", "AvgCA"],
  ["B365CH", "B365CD", "B365CA"],
];

export interface OddsRow {
  /** ISO date YYYY-MM-DD. */
  date: string;
  homeTeam: string;
  awayTeam: string;
  homeGoals: number;
  awayGoals: number;
  closing: { home: number; draw: number; away: number; source: string };
}

/** Minimal RFC 4180 line splitter: football-data files have no embedded newlines but may quote fields. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      out.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out;
}

/** "08/08/2015" or "08/08/15" (dd/mm/yy[yy]) to "2015-08-08". */
export function parseFootballDataDate(value: string): string {
  const [dd, mm, yy] = value.split("/");
  if (!dd || !mm || !yy) throw new Error(`bad date ${value}`);
  const year = yy.length === 2 ? `20${yy}` : yy;
  return `${year}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
}

export function parseOddsCsv(text: string): OddsRow[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  const header = splitCsvLine(lines[0] ?? "");
  const col = (name: string): number => header.indexOf(name);
  const required = ["Date", "HomeTeam", "AwayTeam", "FTHG", "FTAG"];
  for (const name of required) if (col(name) < 0) throw new Error(`odds CSV has no ${name} column`);
  const closingSet = CLOSING_COLUMNS.find((set) => set.every((name) => col(name) >= 0));
  if (!closingSet) throw new Error("odds CSV has no closing 1X2 columns");

  const rows: OddsRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const cell = (name: string): string => cells[col(name)] ?? "";
    const [h, d, a] = closingSet.map((name) => Number(cell(name)));
    if (!(h && d && a && h > 1 && d > 1 && a > 1)) continue;
    rows.push({
      date: parseFootballDataDate(cell("Date")),
      homeTeam: cell("HomeTeam"),
      awayTeam: cell("AwayTeam"),
      homeGoals: Number(cell("FTHG")),
      awayGoals: Number(cell("FTAG")),
      closing: { home: h, draw: d, away: a, source: closingSet.join("/") },
    });
  }
  return rows;
}

export type TeamAliases = Record<string, string>;

/** Finds the CSV row for a StatsBomb match by date and aliased team names; also checks the final score agrees. */
export function findOddsRow(
  rows: readonly OddsRow[],
  match: { date: string; home: string; away: string; homeGoals: number; awayGoals: number },
  aliases: TeamAliases,
): OddsRow {
  const home = aliases[match.home];
  const away = aliases[match.away];
  if (!home || !away) throw new Error(`no team alias for ${home ? match.away : match.home}`);
  const row = rows.find((r) => r.date === match.date && r.homeTeam === home && r.awayTeam === away);
  if (!row) throw new Error(`no odds row for ${match.date} ${home} v ${away}`);
  if (row.homeGoals !== match.homeGoals || row.awayGoals !== match.awayGoals) {
    throw new Error(`score mismatch for ${home} v ${away}: StatsBomb ${match.homeGoals}-${match.awayGoals}, CSV ${row.homeGoals}-${row.awayGoals}`);
  }
  return row;
}
