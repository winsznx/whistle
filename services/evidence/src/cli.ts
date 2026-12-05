import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { loadDeployments, resolveFromAncestors, type Deployments } from "@whistle/shared";
import { openDb } from "@whistle/shared/db";
import { artifactPaths, writeArtifacts } from "./artifacts.js";
import { buildEvidence } from "./build.js";
import { endOutage, readOutages, startOutage } from "./outages.js";
import type { Outage } from "./types.js";

const USAGE = `Usage:
  evidence build --runs all|<id,id,...> [--db <path>] [--root <repo root>]
  evidence outage start --kind publisher_stopped|rc_debt|relay_debt [--chain <id>] [--notes <text>]
  evidence outage end`;

const OUTAGE_KINDS: readonly Outage["kind"][] = ["publisher_stopped", "rc_debt", "relay_debt"];

function repoRoot(): string {
  const marker = resolveFromAncestors("pnpm-workspace.yaml");
  return existsSync(marker) ? dirname(marker) : process.cwd();
}

function gitCommit(root: string): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

function deploymentsOrNull(): Deployments | null {
  try {
    return loadDeployments();
  } catch (err) {
    console.warn(`deployments manifest not loaded: ${String(err)}`);
    return null;
  }
}

function outagesPath(root: string): string {
  return join(root, "docs/evidence/outages.json");
}

function isOutageKind(value: string): value is Outage["kind"] {
  return (OUTAGE_KINDS as readonly string[]).includes(value);
}

function main(argv: string[]): void {
  const [command, sub, ...rest] = argv;
  const root = repoRoot();
  if (command === "build") {
    const { values } = parseArgs({
      args: [sub, ...rest].filter((v): v is string => v !== undefined),
      options: { runs: { type: "string", default: "all" }, db: { type: "string" }, root: { type: "string" } },
    });
    const outRoot = values.root ?? root;
    const runs = values.runs === "all" ? "all" : values.runs.split(",").map((s) => s.trim()).filter(Boolean);
    const dbPath = resolveFromAncestors(values.db ?? process.env.DATABASE_PATH ?? join(root, "whistle.sqlite"));
    const db = openDb(dbPath);
    const deployments = deploymentsOrNull();
    const evidence = buildEvidence(db, {
      runs,
      deployments,
      commit: process.env.GIT_COMMIT ?? gitCommit(root),
      outages: readOutages(outagesPath(outRoot)),
    });
    const written = writeArtifacts(db, evidence, artifactPaths(outRoot), { runs, deployments });
    db.close();
    console.log(
      evidence.empty
        ? "No runs recorded yet. Wrote empty evidence files."
        : `Evidence from ${evidence.totals.runs} runs, ${evidence.totals.playsForwarded} Plays and ${evidence.totals.heartbeatsForwarded} heartbeats forwarded, ${evidence.totals.bets} bets.`,
    );
    for (const path of written) console.log(`  ${relative(outRoot, path)}`);
    return;
  }
  if (command === "outage" && (sub === "start" || sub === "end")) {
    const path = outagesPath(root);
    if (sub === "end") {
      const ended = endOutage(path, Date.now());
      console.log(`ended ${ended.id} after ${((ended.toMs ?? 0) - ended.fromMs) / 1000} s`);
      return;
    }
    const { values } = parseArgs({
      args: rest,
      options: { kind: { type: "string" }, chain: { type: "string" }, notes: { type: "string" } },
    });
    if (!values.kind || !isOutageKind(values.kind)) throw new Error(`--kind must be one of ${OUTAGE_KINDS.join(", ")}`);
    const chainId = values.chain ? Number.parseInt(values.chain, 10) : null;
    const started = startOutage(path, values.kind, chainId, values.notes ?? null, Date.now());
    console.log(`started ${started.id}; run "pnpm evidence outage end" when the outage is over`);
    return;
  }
  console.error(USAGE);
  process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
