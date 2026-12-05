import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { parseEvents, statsBombCompetitionSchema, statsBombMatchSchema, type StatsBombEvent, type StatsBombMatch } from "./types.js";

export const STATSBOMB_RAW_BASE = "https://raw.githubusercontent.com/statsbomb/open-data/master/data";

/**
 * Local cache of StatsBomb open data under `data/raw/` (gitignored; the data is not redistributed). Files are fetched
 * from the StatsBomb GitHub repository on first use and kept with the same relative paths.
 */
export class StatsBombSource {
  constructor(
    private readonly rawDir: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async competitions(): Promise<z.infer<typeof statsBombCompetitionSchema>[]> {
    const raw = await this.file("competitions.json");
    return z.array(statsBombCompetitionSchema.loose()).parse(raw);
  }

  async matches(competitionId: number, seasonId: number): Promise<StatsBombMatch[]> {
    const raw = await this.file(`matches/${competitionId}/${seasonId}.json`);
    return z.array(statsBombMatchSchema.loose()).parse(raw);
  }

  async events(matchId: number): Promise<StatsBombEvent[]> {
    return parseEvents(await this.file(`events/${matchId}.json`));
  }

  hasEvents(matchId: number): boolean {
    return existsSync(join(this.rawDir, `events/${matchId}.json`));
  }

  private async file(relative: string): Promise<unknown> {
    const path = join(this.rawDir, relative);
    if (!existsSync(path)) await this.download(relative, path);
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  }

  private async download(relative: string, path: string): Promise<void> {
    const url = `${STATSBOMB_RAW_BASE}/${relative}`;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const res = await this.fetchImpl(url);
        if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
        const body = await res.text();
        JSON.parse(body);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(`${path}.part`, body);
        renameSync(`${path}.part`, path);
        return;
      } catch (err) {
        lastError = err;
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
    throw new Error(`could not download ${url}: ${String(lastError)}`);
  }
}
