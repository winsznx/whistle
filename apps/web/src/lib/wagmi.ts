import { createConfig, http, injected } from "wagmi";
import { walletConnect } from "wagmi/connectors";
import { CHAIN } from "@whistle/shared";
import { WAGMI_CHAINS } from "./chains";
import { RPC_URL, WALLETCONNECT_PROJECT_ID } from "./env";

const connectors = WALLETCONNECT_PROJECT_ID
  ? [injected(), walletConnect({ projectId: WALLETCONNECT_PROJECT_ID, showQrModal: true })]
  : [injected()];

export const wagmiConfig = createConfig({
  chains: WAGMI_CHAINS,
  connectors,
  ssr: true,
  transports: {
    [CHAIN.baseSepolia]: http(RPC_URL.baseSepolia, { batch: false }),
    [CHAIN.unichainSepolia]: http(RPC_URL.unichainSepolia, { batch: false }),
    [CHAIN.lasna]: http(RPC_URL.lasna, { batch: false }),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
