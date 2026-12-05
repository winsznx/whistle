import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const STATSBOMB_EVENTS = "https://raw.githubusercontent.com/statsbomb/open-data/master/data/events";
/** StatsBomb's licence forbids redistributing its data, so the golden-test inputs are fetched from the source at test time. */
const GOLDEN_MATCHES = [3754071, 3754131] as const;

export default async function setup(): Promise<void> {
  const dir = new URL("../fixtures/statsbomb/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  for (const id of GOLDEN_MATCHES) {
    const target = new URL(`events-${id}.json`, dir);
    if (existsSync(target)) continue;
    const res = await fetch(`${STATSBOMB_EVENTS}/${id}.json`);
    if (!res.ok) throw new Error(`StatsBomb events ${id}: HTTP ${res.status}`);
    writeFileSync(target, await res.text());
  }
}
