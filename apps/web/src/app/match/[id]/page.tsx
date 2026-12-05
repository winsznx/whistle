import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MatchCentre } from "@/components/market/match-centre";

export const metadata: Metadata = { title: "Match centre" };

export default async function MatchPage({ params }: PageProps<"/match/[id]">) {
  const { id } = await params;
  const matchId = Number(id);
  if (!Number.isInteger(matchId) || matchId <= 0 || matchId > 0xffffffff) notFound();
  return <MatchCentre matchId={matchId} />;
}
