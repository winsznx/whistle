// Writes a copy of an env file with the bots' and the demo wallet's public addresses added, so containers that only
// tag addresses (the recorder) get BOT_ADDRESSES and DEMO_ADDRESS instead of BOTS_MNEMONIC or DEMO_PRIVATE_KEY.
//
//   node scripts/derive-public-env.ts <env-in> <env-out>
//
// Addresses come from packages/shared/src/accounts.ts, the same derivation the services use. Only the number of
// derived addresses is printed; keys, the mnemonic and the output file's contents are never written to stdout.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DERIVED_KEYS = ["BOT_ADDRESSES", "DEMO_ADDRESS"];

interface Account {
  address: string;
}

interface AccountsModule {
  botAccounts(mnemonic: string): { honest: Account; courtside: Account; maker: Account };
}

interface ViemAccountsModule {
  privateKeyToAccount(key: `0x${string}`): Account;
}

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/derive-public-env.ts <env-in> <env-out>");
  process.exit(64);
}

const source = readFileSync(input, "utf8");
const env = parseEnv(source);
const accountsUrl = pathToFileURL(join(ROOT, "packages/shared/src/accounts.ts")).href;
const { botAccounts } = (await import(accountsUrl)) as AccountsModule;
const fromShared = createRequire(join(ROOT, "packages/shared/package.json"));
const { privateKeyToAccount } = (await import(pathToFileURL(fromShared.resolve("viem/accounts")).href)) as ViemAccountsModule;

const derived: string[] = [];
const mnemonic = env.BOTS_MNEMONIC?.trim();
if (mnemonic) {
  const bots = botAccounts(mnemonic);
  derived.push(`BOT_ADDRESSES=honest:${bots.honest.address},courtside:${bots.courtside.address},maker:${bots.maker.address}`);
}
const demoKey = env.DEMO_PRIVATE_KEY?.trim();
if (demoKey) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(demoKey)) {
    console.error("derive-public-env: DEMO_PRIVATE_KEY is not a 0x-prefixed 32-byte hex key");
    process.exit(65);
  }
  derived.push(`DEMO_ADDRESS=${privateKeyToAccount(demoKey as `0x${string}`).address}`);
}

const kept = source
  .split("\n")
  .filter((line) => !DERIVED_KEYS.some((key) => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(line)))
  .join("\n")
  .replace(/\n*$/, "\n");
writeFileSync(output, `${kept}\n# Derived by scripts/derive-public-env.ts\n${derived.join("\n")}\n`, { mode: 0o600 });
console.log(`derive-public-env: wrote ${derived.length} derived public value(s)`);
