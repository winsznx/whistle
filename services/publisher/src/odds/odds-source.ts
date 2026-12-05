import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseOddsCsv, type OddsRow } from "./football-data-csv.js";

/** Downloads a football-data.co.uk CSV into `data/raw/football-data/` once and parses it. */
export async function loadOddsRows(rawDir: string, csvUrl: string, fetchImpl: typeof fetch = fetch): Promise<OddsRow[]> {
  const name = csvUrl.split("/").slice(-2).join("-");
  const path = join(rawDir, "football-data", name);
  if (!existsSync(path)) {
    const res = await fetchImpl(csvUrl);
    if (!res.ok) throw new Error(`GET ${csvUrl} -> ${res.status}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  return parseOddsCsv(readFileSync(path, "latin1"));
}
