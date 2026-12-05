"use client";

import Link from "next/link";
import { useMatchData } from "@/hooks/use-match-data";
import { LiveMarket } from "./live-market";

export function MatchCentre({ matchId }: { matchId: number }) {
  const { matchQuery } = useMatchData(matchId);

  if (matchQuery.notFound) {
    return <MatchNotFound />;
  }

  return (
    <div className="container-site pt-10 pb-8 sm:pt-14">
      <nav aria-label="Breadcrumb" className="mb-6 text-[0.875rem] text-muted">
        <Link href="/" className="link">
          Live board
        </Link>
        <span aria-hidden className="mx-2">/</span>
        <span className="num">Match {matchId}</span>
      </nav>
      <LiveMarket matchId={matchId} variant="full" />
    </div>
  );
}

export function MatchNotFound() {
  return (
    <div className="container-site flex min-h-[50vh] flex-col items-start justify-center gap-5 py-20">
      <h1 className="text-[2.5rem] leading-tight font-semibold tracking-tight">This match doesn&apos;t exist.</h1>
      <Link href="/" className="btn btn-primary">
        Back to the live board
      </Link>
    </div>
  );
}
