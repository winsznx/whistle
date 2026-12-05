import { baseSepolia, reactiveTestnet, unichainSepolia } from "viem/chains";
import { CHAIN, CHAINS, addressUrl, txUrl, type ChainId, type MarketChainId } from "@whistle/shared";
import { RPC_URL } from "./env";

export const lasna = {
  ...reactiveTestnet,
  name: "Reactive Lasna",
  rpcUrls: { default: { http: [RPC_URL.lasna] } },
} as const;

export const WAGMI_CHAINS = [
  { ...baseSepolia, rpcUrls: { default: { http: [RPC_URL.baseSepolia] } } },
  { ...unichainSepolia, rpcUrls: { default: { http: [RPC_URL.unichainSepolia] } } },
  lasna,
] as const;

export type VenueId = MarketChainId;

export const VENUES: readonly VenueId[] = [CHAIN.baseSepolia, CHAIN.unichainSepolia];

export function chainName(chainId: number): string {
  return CHAINS[chainId as ChainId]?.name ?? `Chain ${chainId}`;
}

export function chainShort(chainId: number): string {
  return CHAINS[chainId as ChainId]?.short ?? `Chain ${chainId}`;
}

function isKnownChain(chainId: number): chainId is ChainId {
  return Object.hasOwn(CHAINS, chainId);
}

export function explorerTx(chainId: number, hash: string): string | null {
  return isKnownChain(chainId) ? txUrl(chainId, hash) : null;
}

export function explorerAddress(chainId: number, address: string): string | null {
  return isKnownChain(chainId) ? addressUrl(chainId, address) : null;
}
