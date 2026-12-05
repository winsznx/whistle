"use client";

import { useId, useRef, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { CHAIN } from "@whistle/shared";
import { chainName } from "@/lib/chains";
import { shortHash } from "@/lib/format";
import { useToast } from "./toaster";

const SUPPORTED = new Set<number>([CHAIN.baseSepolia, CHAIN.unichainSepolia, CHAIN.lasna]);

function walletAddressLabel(address: string): string {
  return shortHash(address, 4, 4);
}

export function WalletButton() {
  const { address, chainId, status } = useAccount();
  const { connectors, connect, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  const connectWith = (connectorId: string) => {
    const connector = connectors.find((c) => c.id === connectorId) ?? connectors[0];
    setOpen(false);
    if (!connector) return;
    connect(
      { connector },
      {
        onError: (error) => {
          const rejected = /reject|denied|cancel/i.test(error.message);
          toast.push("error", rejected ? "You closed the wallet request. Nothing was connected." : "No browser wallet answered. Install one or try WalletConnect.");
        },
      },
    );
  };

  if (status !== "connected" || !address) {
    const multiple = connectors.length > 1;
    return (
      <div className="relative">
        <button
          ref={buttonRef}
          type="button"
          className="btn btn-primary btn-sm min-w-[148px]"
          aria-haspopup={multiple ? "menu" : undefined}
          aria-expanded={multiple ? open : undefined}
          aria-controls={multiple ? menuId : undefined}
          disabled={isPending || status === "reconnecting" || status === "connecting"}
          onClick={() => (multiple ? setOpen((o) => !o) : connectWith(connectors[0]?.id ?? ""))}
        >
          {isPending ? "Connecting…" : "Connect wallet"}
        </button>
        {multiple && open ? (
          <div id={menuId} role="menu" className="panel-object absolute right-0 z-40 mt-2 w-56 p-1.5">
            {connectors.map((c) => (
              <button key={c.uid} role="menuitem" type="button" className="w-full rounded-[8px] px-3 py-2 text-left text-[0.9375rem] hover:bg-wash" onClick={() => connectWith(c.id)}>
                {c.id === "injected" ? "Browser wallet" : c.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const supported = chainId !== undefined && SUPPORTED.has(chainId);

  return (
    <div className="relative">
      {supported ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm min-w-[148px]"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="num">{walletAddressLabel(address)}</span>
          <span aria-hidden className="text-faint max-sm:hidden">
            ·
          </span>
          <span className="max-sm:sr-only">{chainName(chainId)}</span>
        </button>
      ) : (
        <button type="button" className="btn btn-primary btn-sm min-w-[148px]" onClick={() => switchChain({ chainId: CHAIN.baseSepolia })}>
          <span className="sm:hidden">Switch network</span>
          <span className="max-sm:hidden">Switch to Base Sepolia</span>
        </button>
      )}
      {open ? (
        <div id={menuId} role="menu" className="panel-object absolute right-0 z-40 mt-2 w-60 p-1.5">
          {[CHAIN.baseSepolia, CHAIN.unichainSepolia]
            .filter((id) => id !== chainId)
            .map((id) => (
              <button
                key={id}
                role="menuitem"
                type="button"
                className="w-full rounded-[8px] px-3 py-2 text-left text-[0.9375rem] hover:bg-wash"
                onClick={() => {
                  setOpen(false);
                  switchChain({ chainId: id });
                }}
              >
                Switch to {chainName(id)}
              </button>
            ))}
          <button
            role="menuitem"
            type="button"
            className="w-full rounded-[8px] px-3 py-2 text-left text-[0.9375rem] hover:bg-wash"
            onClick={() => {
              setOpen(false);
              disconnect();
            }}
          >
            Disconnect
          </button>
        </div>
      ) : null}
    </div>
  );
}
