import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { Outage } from "./types.js";

const outageSchema = z.object({
  id: z.string(),
  kind: z.enum(["publisher_stopped", "rc_debt", "relay_debt"]),
  label: z.string(),
  chainId: z.number().int().nullable(),
  fromMs: z.number().int(),
  toMs: z.number().int().nullable(),
  notes: z.string().nullable(),
});

const fileSchema = z.array(outageSchema);

export const OUTAGE_LABELS: Record<Outage["kind"], string> = {
  publisher_stopped: "Publisher stopped",
  rc_debt: "Reactive contract drained to debt, then topped up",
  relay_debt: "Relay drained at the callback proxy",
};

/**
 * Forced outages for the fail-closed tests (PRD 23.4 table 5) are logged by the operator with
 * `pnpm evidence outage start|end`. Only the windows are stored; every figure is computed from the database.
 */
export function readOutages(path: string): Outage[] {
  if (!existsSync(path)) return [];
  return fileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

function save(path: string, outages: readonly Outage[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(outages, null, 2)}\n`);
}

export function startOutage(path: string, kind: Outage["kind"], chainId: number | null, notes: string | null, now: number): Outage {
  const outages = readOutages(path);
  const open = outages.find((o) => o.toMs === null);
  if (open) throw new Error(`outage ${open.id} is still open; end it first`);
  const outage: Outage = {
    id: `${kind}-${now}`,
    kind,
    label: OUTAGE_LABELS[kind],
    chainId,
    fromMs: now,
    toMs: null,
    notes,
  };
  save(path, [...outages, outage]);
  return outage;
}

export function endOutage(path: string, now: number): Outage {
  const outages = readOutages(path);
  const open = outages.find((o) => o.toMs === null);
  if (!open) throw new Error("no open outage");
  const ended = { ...open, toMs: now };
  save(path, outages.map((o) => (o.id === open.id ? ended : o)));
  return ended;
}
