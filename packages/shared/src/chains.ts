export const CHAIN = {
  unichainSepolia: 1301,
  baseSepolia: 84532,
  lasna: 5318007,
} as const;

export type ChainId = (typeof CHAIN)[keyof typeof CHAIN];
export type MarketChainId = typeof CHAIN.unichainSepolia | typeof CHAIN.baseSepolia;

export const MARKET_CHAINS: readonly MarketChainId[] = [CHAIN.baseSepolia, CHAIN.unichainSepolia];

interface ChainMeta {
  id: ChainId;
  name: string;
  short: string;
  nativeSymbol: string;
  defaultRpc: string;
  explorer: string;
  /** Block time used only for the legacy-vs-Omni model and polling cadence. */
  blockTimeMs: number;
}

export const CHAINS: Record<ChainId, ChainMeta> = {
  [CHAIN.unichainSepolia]: {
    id: CHAIN.unichainSepolia,
    name: "Unichain Sepolia",
    short: "Unichain",
    nativeSymbol: "ETH",
    defaultRpc: "https://sepolia.unichain.org",
    explorer: "https://sepolia.uniscan.xyz",
    blockTimeMs: 1000,
  },
  [CHAIN.baseSepolia]: {
    id: CHAIN.baseSepolia,
    name: "Base Sepolia",
    short: "Base",
    nativeSymbol: "ETH",
    defaultRpc: "https://sepolia.base.org",
    explorer: "https://sepolia.basescan.org",
    blockTimeMs: 200,
  },
  [CHAIN.lasna]: {
    id: CHAIN.lasna,
    name: "Reactive Lasna",
    short: "Lasna",
    nativeSymbol: "lREACT",
    defaultRpc: "https://lasna-rpc.rnk.dev/",
    explorer: "https://lasna.reactscan.net",
    blockTimeMs: 1000,
  },
};

export const SYSTEM_CONTRACT = "0x8888888888888888888888888888888888888888" as const;
export const BASE_TIME_PREDEPLOY = "0x4200000000000000000000000000000000000030" as const;

export function txUrl(chainId: ChainId, hash: string): string {
  return `${CHAINS[chainId].explorer}/tx/${hash}`;
}

export function addressUrl(chainId: ChainId, address: string): string {
  return `${CHAINS[chainId].explorer}/address/${address}`;
}
