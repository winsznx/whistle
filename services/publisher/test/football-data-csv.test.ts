import { describe, expect, it } from "vitest";
import { findOddsRow, parseFootballDataDate, parseOddsCsv } from "../src/odds/football-data-csv.js";

const CSV = [
  "Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,FTR,PSH,PSD,PSA,PSCH,PSCD,PSCA",
  "E0,22/08/2015,West Ham,Bournemouth,3,4,A,2.6,3.5,2.9,2.64,3.51,2.81",
  "E0,23/08/2015,West Brom,Chelsea,2,3,A,7.0,4.1,1.6,7.25,4.12,1.56",
  "E0,24/08/2015,Arsenal,Liverpool,0,0,D,1.9,3.6,4.5,,,",
].join("\r\n");

describe("football-data.co.uk CSV", () => {
  it("prefers Pinnacle closing columns and skips rows without them", () => {
    const rows = parseOddsCsv(CSV);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      date: "2015-08-22",
      homeTeam: "West Ham",
      awayTeam: "Bournemouth",
      homeGoals: 3,
      awayGoals: 4,
      closing: { home: 2.64, draw: 3.51, away: 2.81, source: "PSCH/PSCD/PSCA" },
    });
  });

  it("joins a StatsBomb match through team aliases and checks the score", () => {
    const rows = parseOddsCsv(CSV);
    const aliases = { "West Ham United": "West Ham", "AFC Bournemouth": "Bournemouth" };
    const match = { date: "2015-08-22", home: "West Ham United", away: "AFC Bournemouth", homeGoals: 3, awayGoals: 4 };
    expect(findOddsRow(rows, match, aliases).closing.home).toBe(2.64);
    expect(() => findOddsRow(rows, { ...match, homeGoals: 2 }, aliases)).toThrow(/score mismatch/);
    expect(() => findOddsRow(rows, { ...match, home: "Chelsea" }, aliases)).toThrow(/no team alias/);
  });

  it("parses two- and four-digit years", () => {
    expect(parseFootballDataDate("08/08/15")).toBe("2015-08-08");
    expect(parseFootballDataDate("8/8/2015")).toBe("2015-08-08");
  });
});
