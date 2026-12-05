"use client";

import { useCallback } from "react";
import type { Hash } from "viem";
import { useWriteContract } from "wagmi";
import { waitForTransactionReceipt } from "wagmi/actions";
import { wagmiConfig } from "@/lib/wagmi";
import { TxRevertedError } from "@/lib/tx-errors";

type ConfigChainId = (typeof wagmiConfig)["chains"][number]["id"];

/** Wraps wagmi's writeContractAsync: `send(write => write({...}), chainId, onSent)` resolves with a successful receipt or throws. */
export function useSendTx() {
  const { writeContractAsync } = useWriteContract();
  return useCallback(
    async (write: (w: typeof writeContractAsync) => Promise<Hash>, chainId: ConfigChainId, onSent?: (hash: Hash) => void) => {
      const hash = await write(writeContractAsync);
      onSent?.(hash);
      const receipt = await waitForTransactionReceipt(wagmiConfig, { hash, chainId });
      if (receipt.status !== "success") throw new TxRevertedError();
      return receipt;
    },
    [writeContractAsync],
  );
}
