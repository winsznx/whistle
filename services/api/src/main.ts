import { existsSync, readFileSync } from "node:fs";
import { loadDeployments, resolveFromAncestors, type Deployments } from "@whistle/shared";
import { openDb } from "@whistle/shared/db";
import { buildApp, outagesReader } from "./app.js";
import { loadConfig } from "./config.js";
import { OnChainParamsReader } from "./params-reader.js";
import { HttpPublisherClient } from "./publisher-client.js";

const DEPLOYMENTS_RECHECK_MS = 30_000;

function tryLoad(path: string | undefined): Deployments | null {
  try {
    return loadDeployments(path);
  } catch {
    return null;
  }
}

function fileText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const dbPath = resolveFromAncestors(config.DATABASE_PATH);
  // The API only reads. The writers create the schema; on a first boot before them, create it once.
  if (!existsSync(dbPath)) openDb(dbPath).close();
  const db = openDb(dbPath, { readonly: true });
  const outagesPath = resolveFromAncestors(config.OUTAGES_PATH);
  const manifestPath = resolveFromAncestors(config.DEPLOYMENTS_PATH ?? "deployments/testnet.json");
  let deployments = tryLoad(config.DEPLOYMENTS_PATH);
  let manifest = fileText(manifestPath);
  const recheck = setInterval(() => {
    const next = fileText(manifestPath);
    if (next === manifest) return;
    manifest = next;
    deployments = tryLoad(config.DEPLOYMENTS_PATH) ?? deployments;
  }, DEPLOYMENTS_RECHECK_MS);
  recheck.unref();

  const app = await buildApp({
    db,
    config,
    deployments: () => deployments,
    publisher: new HttpPublisherClient(config.PUBLISHER_INTERNAL_URL, config.INTERNAL_TOKEN),
    params: new OnChainParamsReader(() => deployments, { base: config.BASE_SEPOLIA_RPC, unichain: config.UNICHAIN_SEPOLIA_RPC }),
    outages: outagesReader(outagesPath, (detail, message) => app.log.warn(detail, message)),
  });
  if (!existsSync(outagesPath)) app.log.warn({ path: outagesPath }, "outages file missing; evidence lists no forced outages");
  if (!deployments?.chains["5318007"].reactive) app.log.info("deployments manifest has no contract addresses yet; serving what the database holds");
  if (!config.INTERNAL_TOKEN) app.log.warn("INTERNAL_TOKEN is empty; guided-run requests to the publisher will be rejected");

  const shutdown = (signal: string): void => {
    app.log.info({ signal }, "api stopping");
    app
      .close()
      .then(() => {
        db.close();
        process.exit(0);
      })
      .catch(() => process.exit(1));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  await app.listen({ port: config.API_PORT, host: config.API_HOST });
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
