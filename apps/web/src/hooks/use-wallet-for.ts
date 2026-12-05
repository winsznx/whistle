"use client";

import { useAccount, useConnect, useSwitchChain } from "wagmi";
import { useToast } from "@/components/layout/toaster";

export type WalletReadiness = "disconnected" | "wrong-chain" | "ready";

export function useWalletFor(chainId: number) {
  const { address, chainId: walletChain, status } = useAccount();
  const { connectors, connect, isPending: connecting } = useConnect();
  const { switchChain, isPending: switching } = useSwitchChain();
  const toast = useToast();

  const readiness: WalletReadiness = status !== "connected" || !address ? "disconnected" : walletChain !== chainId ? "wrong-chain" : "ready";

  const connectWallet = () => {
    const connector = connectors[0];
    if (!connector) return;
    connect(
      { connector },
      { onError: () => toast.push("error", "No browser wallet answered. Install one or try WalletConnect.") },
    );
  };

  const switchToChain = () =>
    switchChain(
      { chainId: chainId as Parameters<typeof switchChain>[0]["chainId"] },
      { onError: () => toast.push("error", "The wallet didn't switch networks. Nothing was sent.") },
    );

  return { address: address ?? null, readiness, connectWallet, switchToChain, busy: connecting || switching };
}
