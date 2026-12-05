export interface SqlPart {
  sql: string;
  params: readonly unknown[];
}

/** SQL predicates that restrict each table to the selected runs. `"all"` selects every row. */
export interface RunScope {
  runs: SqlPart;
  matches: SqlPart;
  plays: (alias: string) => SqlPart;
  origins: (alias: string) => SqlPart;
  bets: (alias: string) => SqlPart;
  snipes: (alias: string) => SqlPart;
  misses: (alias: string) => SqlPart;
}

const ALL: SqlPart = { sql: "1 = 1", params: [] };

export function runScope(runs: "all" | readonly string[]): RunScope {
  if (runs === "all") {
    return {
      runs: ALL,
      matches: ALL,
      plays: () => ALL,
      origins: () => ALL,
      bets: () => ALL,
      snipes: () => ALL,
      misses: () => ALL,
    };
  }
  const ids = [...runs];
  const list = ids.length === 0 ? "NULL" : ids.map(() => "?").join(",");
  const originSet = `(SELECT feed_tx FROM plays WHERE run_id IN (${list}) AND feed_tx IS NOT NULL
    UNION SELECT feed_tx FROM ticks WHERE run_id IN (${list}))`;
  const matchSet = `(SELECT id FROM matches WHERE run_id IN (${list}) UNION SELECT match_id FROM plays WHERE run_id IN (${list}))`;
  return {
    runs: { sql: `id IN (${list})`, params: ids },
    matches: { sql: `run_id IN (${list})`, params: ids },
    plays: (a) => ({ sql: `${a}.run_id IN (${list})`, params: ids }),
    origins: (a) => ({ sql: `${a}.origin_tx IN ${originSet}`, params: [...ids, ...ids] }),
    bets: (a) => ({ sql: `${a}.match_id IN ${matchSet}`, params: [...ids, ...ids] }),
    snipes: (a) => ({ sql: `${a}.run_id IN (${list})`, params: ids }),
    misses: (a) => ({ sql: `${a}.origin_tx IN ${originSet}`, params: [...ids, ...ids] }),
  };
}
