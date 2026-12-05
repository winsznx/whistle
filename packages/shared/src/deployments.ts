import type { Address } from "viem";

export interface MarketChainDeployment {
  name: string;
  usdc: Address;
  callbackProxy: Address;
  feed?: Address;
  clock: Address;
  relay: Address;
  vault: Address;
  book: Address;
  exchange: Address;
  controlVault: Address;
  controlBook: Address;
  deployBlock: number;
}

export interface LasnaDeployment {
  name: string;
  system: Address;
  reactive: Address;
  deployBlock: number;
}

export interface Deployments {
  network: "testnet" | "local";
  commit: string;
  deployedAt: string;
  chains: {
    "1301": MarketChainDeployment & { feed: Address };
    "84532": MarketChainDeployment;
    "5318007": LasnaDeployment;
  };
}

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export class DeploymentsError extends Error {
  override name = "DeploymentsError";
}

function checkAddressField(where: string, key: string, value: unknown): void {
  if (value === undefined || value === "") return;
  if (typeof value !== "string" || !HEX_ADDRESS.test(value)) {
    throw new DeploymentsError(`${where}.${key} is not an address: ${String(value)}`);
  }
}

const ADDRESS_KEYS = [
  "usdc",
  "callbackProxy",
  "feed",
  "clock",
  "relay",
  "vault",
  "book",
  "exchange",
  "controlVault",
  "controlBook",
  "system",
  "reactive",
] as const;

/** Validates the shape of a parsed `deployments/*.json`. Undeployed contracts are empty strings. */
export function parseDeployments(raw: unknown): Deployments {
  if (typeof raw !== "object" || raw === null) throw new DeploymentsError("deployments is not an object");
  const doc = raw as Record<string, unknown>;
  const chains = doc.chains as Record<string, Record<string, unknown>> | undefined;
  if (!chains || typeof chains !== "object") throw new DeploymentsError("deployments.chains missing");
  for (const id of ["1301", "84532", "5318007"]) {
    const entry = chains[id];
    if (!entry || typeof entry !== "object") throw new DeploymentsError(`deployments.chains.${id} missing`);
    for (const key of ADDRESS_KEYS) checkAddressField(`chains.${id}`, key, entry[key]);
  }
  return raw as Deployments;
}

/**
 * Reads and validates a deployments file. Node only: uses `process.getBuiltinModule` so that bundlers for the web app
 * never see a static `node:fs` import from this package root.
 */
export function loadDeployments(path?: string): Deployments {
  const fs = process.getBuiltinModule("node:fs");
  const file = resolveFromAncestors(path ?? process.env.DEPLOYMENTS_PATH ?? "deployments/testnet.json");
  return parseDeployments(JSON.parse(fs.readFileSync(file, "utf8")));
}

/**
 * Resolves a relative path against the working directory or, failing that, its nearest ancestor that contains it, so
 * `pnpm --filter` scripts that run inside a package directory still find repo-root files.
 */
export function resolveFromAncestors(relative: string): string {
  const fs = process.getBuiltinModule("node:fs");
  const nodePath = process.getBuiltinModule("node:path");
  if (nodePath.isAbsolute(relative)) return relative;
  let dir = process.cwd();
  for (;;) {
    const candidate = nodePath.join(dir, relative);
    if (fs.existsSync(candidate)) return candidate;
    const parent = nodePath.dirname(dir);
    if (parent === dir) return nodePath.resolve(relative);
    dir = parent;
  }
}

/** Returns a deployed address or throws with the field name, for services that cannot run without it. */
export function requireAddress(value: string | undefined, label: string): Address {
  if (!value || !HEX_ADDRESS.test(value)) throw new DeploymentsError(`${label} is not deployed`);
  return value as Address;
}
