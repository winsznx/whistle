import { getAddress, isAddress, type Address } from "viem";
import { CHAIN, type Deployments } from "@whistle/shared";

export type Role = "feed" | "reactive" | "relay" | "book" | "controlBook" | "exchange" | "proxy";

export interface WatchedContract {
  chainId: number;
  address: Address;
  role: Role;
}

function present(value: string | undefined): value is Address {
  return typeof value === "string" && value !== "" && isAddress(value);
}

/** Every contract the recorder reads logs from, taken from `deployments/testnet.json`. Empty addresses are skipped. */
export function watchedContracts(deployments: Deployments): WatchedContract[] {
  const out: WatchedContract[] = [];
  const add = (chainId: number, address: string | undefined, role: Role): void => {
    if (present(address)) out.push({ chainId, address: getAddress(address), role });
  };
  const uni = deployments.chains["1301"];
  const base = deployments.chains["84532"];
  const lasna = deployments.chains["5318007"];
  add(CHAIN.unichainSepolia, uni.feed, "feed");
  for (const [chainId, d] of [
    [CHAIN.unichainSepolia, uni],
    [CHAIN.baseSepolia, base],
  ] as const) {
    add(chainId, d.relay, "relay");
    add(chainId, d.book, "book");
    add(chainId, d.controlBook, "controlBook");
    add(chainId, d.exchange, "exchange");
    if (present(d.relay)) add(chainId, d.callbackProxy, "proxy");
  }
  add(CHAIN.lasna, lasna.reactive, "reactive");
  return out;
}

export function deployBlockFor(deployments: Deployments, chainId: number): number {
  if (chainId === CHAIN.unichainSepolia) return deployments.chains["1301"].deployBlock;
  if (chainId === CHAIN.baseSepolia) return deployments.chains["84532"].deployBlock;
  return deployments.chains["5318007"].deployBlock;
}
