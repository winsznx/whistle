import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config.js";
import { MAPPED_EVENT_TYPES } from "../statsbomb/types.js";

/**
 * Writes a trimmed copy of one StatsBomb events file for the mapper golden tests: only the event types the mapper
 * reads, and only the fields it reads. Usage: tsx src/data/trim-fixture.ts <statsbombId> <outFile>.
 */
function trim(event: Record<string, unknown>): Record<string, unknown> {
  const pick = (value: unknown, keys: string[]): unknown => {
    if (typeof value !== "object" || value === null) return undefined;
    const out: Record<string, unknown> = {};
    for (const k of keys) if (k in value) out[k] = (value as Record<string, unknown>)[k];
    return out;
  };
  const shot = event.shot as Record<string, unknown> | undefined;
  return {
    id: event.id,
    index: event.index,
    period: event.period,
    timestamp: event.timestamp,
    minute: event.minute,
    second: event.second,
    type: pick(event.type, ["name"]),
    team: pick(event.team, ["id", "name"]),
    ...(shot ? { shot: { type: pick(shot.type, ["name"]), outcome: pick(shot.outcome, ["name"]) } } : {}),
    ...(event.foul_committed ? { foul_committed: pick(event.foul_committed, ["penalty", "card"]) } : {}),
    ...(event.bad_behaviour ? { bad_behaviour: pick(event.bad_behaviour, ["card"]) } : {}),
  };
}

const [id, outFile] = process.argv.slice(2);
if (!id || !outFile) throw new Error("usage: trim-fixture <statsbombId> <outFile>");
const config = loadConfig();
const raw = JSON.parse(readFileSync(join(config.DATA_DIR, "raw", "events", `${id}.json`), "utf8")) as Array<Record<string, unknown>>;
const kept = raw
  .filter((e) => MAPPED_EVENT_TYPES.has(((e.type as { name?: string } | undefined)?.name) ?? ""))
  .filter((e) => (e.type as { name: string }).name !== "Shot" || ((e.shot as { outcome?: { name?: string }; type?: { name?: string } }).outcome?.name === "Goal" || (e.shot as { type?: { name?: string } }).type?.name === "Penalty"))
  .filter((e) => (e.type as { name: string }).name !== "Foul Committed" || (e.foul_committed as { penalty?: boolean; card?: unknown } | undefined)?.penalty === true || (e.foul_committed as { card?: unknown } | undefined)?.card !== undefined)
  .filter((e) => (e.type as { name: string }).name !== "Bad Behaviour" || (e.bad_behaviour as { card?: unknown } | undefined)?.card !== undefined)
  .map(trim);
writeFileSync(outFile, `${JSON.stringify(kept, null, 1)}\n`);
console.log(`${kept.length} of ${raw.length} events -> ${outFile}`);
