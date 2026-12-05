import type { Metadata } from "next";
import { HouseView } from "@/components/house/house-view";

export const metadata: Metadata = { title: "House" };

export default function HousePage() {
  return (
    <div className="container-site flex flex-col gap-10 pt-14 pb-8 sm:pt-20">
      <header className="flex max-w-[780px] flex-col gap-5">
        <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">Be the other side of every book bet</h1>
        <p className="text-[1.1875rem] text-ink-2">
          Deposit test USDC into the house vault on Base Sepolia or Unichain Sepolia. The house earns the margin on matched bets. Bet delay and bet stop stop it from paying out on bets placed after a goal.
        </p>
      </header>
      <HouseView />
    </div>
  );
}
