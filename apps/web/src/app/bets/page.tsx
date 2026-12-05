import type { Metadata } from "next";
import { MyBets } from "@/components/bets/my-bets";

export const metadata: Metadata = { title: "My bets" };

export default function BetsPage() {
  return (
    <div className="container-site flex flex-col gap-10 pt-14 pb-8 sm:pt-20">
      <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">My bets</h1>
      <MyBets />
    </div>
  );
}
