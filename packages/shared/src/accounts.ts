import { isAddress, type Address } from "viem";
import { mnemonicToAccount, privateKeyToAccount, type HDAccount } from "viem/accounts";
import type { BotTag } from "./types.js";

/** HD indices under the default path m/44'/60'/0'/0/i. */
export const BOT_INDEX = { honest: 0, courtside: 1, maker: 2 } as const;

export interface BotAccounts {
  honest: HDAccount;
  courtside: HDAccount;
  maker: HDAccount;
}

const derived = new Map<string, BotAccounts>();

export function botAccounts(mnemonic: string): BotAccounts {
  const key = mnemonic.trim();
  const cached = derived.get(key);
  if (cached) return cached;
  const accounts: BotAccounts = {
    honest: mnemonicToAccount(key, { addressIndex: BOT_INDEX.honest }),
    courtside: mnemonicToAccount(key, { addressIndex: BOT_INDEX.courtside }),
    maker: mnemonicToAccount(key, { addressIndex: BOT_INDEX.maker }),
  };
  derived.set(key, accounts);
  return accounts;
}

export interface BotTagEnv {
  BOTS_MNEMONIC?: string | undefined;
  DEMO_PRIVATE_KEY?: string | undefined;
  /** Public alternative to `DEMO_PRIVATE_KEY` for read-only services. */
  DEMO_ADDRESS?: string | undefined;
  /** Comma-separated `tag:address` pairs for read-only services that hold no mnemonic. */
  BOT_ADDRESSES?: string | undefined;
}

const tagMaps = new Map<string, Map<string, BotTag>>();

function buildTagMap(env: BotTagEnv): Map<string, BotTag> {
  const map = new Map<string, BotTag>();
  if (env.BOTS_MNEMONIC?.trim()) {
    const bots = botAccounts(env.BOTS_MNEMONIC);
    map.set(bots.honest.address.toLowerCase(), "honest");
    map.set(bots.courtside.address.toLowerCase(), "courtside");
    map.set(bots.maker.address.toLowerCase(), "maker");
  }
  for (const pair of (env.BOT_ADDRESSES ?? "").split(",")) {
    const [tag, address] = pair.split(":").map((s) => s.trim());
    if (address && isAddress(address) && (tag === "honest" || tag === "courtside" || tag === "maker" || tag === "guided")) {
      map.set(address.toLowerCase(), tag);
    }
  }
  const demoKey = env.DEMO_PRIVATE_KEY?.trim();
  if (demoKey) {
    map.set(privateKeyToAccount(demoKey as `0x${string}`).address.toLowerCase(), "guided");
  } else if (env.DEMO_ADDRESS && isAddress(env.DEMO_ADDRESS)) {
    map.set(env.DEMO_ADDRESS.toLowerCase(), "guided");
  }
  return map;
}

/** Tag of a known bot or demo wallet, or null for anyone else. */
export function botTagFor(address: Address | string, env: BotTagEnv): BotTag | null {
  const cacheKey = [env.BOTS_MNEMONIC ?? "", env.DEMO_PRIVATE_KEY ?? "", env.DEMO_ADDRESS ?? "", env.BOT_ADDRESSES ?? ""].join("|");
  let map = tagMaps.get(cacheKey);
  if (!map) {
    map = buildTagMap(env);
    tagMaps.set(cacheKey, map);
  }
  return map.get(address.toLowerCase()) ?? null;
}
