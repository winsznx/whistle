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
