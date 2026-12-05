import { isAddress, type Address } from "viem";
import { CHAIN, type MarketChainId } from "@whistle/shared";
import type { Deployments, MarketChainDeployment } from "@whistle/shared";

const raw: unknown = JSON.parse(process.env.NEXT_PUBLIC_DEPLOYMENTS ?? "{}");

export const DEPLOYMENTS = raw as Partial<Deployments>;

function asAddress(value: unknown): Address | null {
  return typeof value === "string" && isAddress(value) ? value : null;
}

export interface MarketContracts {
  chainId: MarketChainId;
  usdc: Address | null;
  callbackProxy: Address | null;
  relay: Address | null;
  vault: Address | null;
  book: Address | null;
  exchange: Address | null;
  controlVault: Address | null;
  controlBook: Address | null;
  feed: Address | null;
}

function marketContracts(chainId: MarketChainId): MarketContracts {
  const entry = DEPLOYMENTS.chains?.[String(chainId) as "84532" | "1301"] as Partial<MarketChainDeployment> | undefined;
  return {
    chainId,
    usdc: asAddress(entry?.usdc),
    callbackProxy: asAddress(entry?.callbackProxy),
    relay: asAddress(entry?.relay),
    vault: asAddress(entry?.vault),
    book: asAddress(entry?.book),
    exchange: asAddress(entry?.exchange),
    controlVault: asAddress(entry?.controlVault),
    controlBook: asAddress(entry?.controlBook),
    feed: asAddress(entry?.feed),
  };
}

export const CONTRACTS: Record<MarketChainId, MarketContracts> = {
  [CHAIN.baseSepolia]: marketContracts(CHAIN.baseSepolia),
  [CHAIN.unichainSepolia]: marketContracts(CHAIN.unichainSepolia),
};

export const LASNA = {
  system: asAddress(DEPLOYMENTS.chains?.["5318007"]?.system),
  reactive: asAddress(DEPLOYMENTS.chains?.["5318007"]?.reactive),
};

export const DEPLOY_COMMIT = DEPLOYMENTS.commit ?? "";
