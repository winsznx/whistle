import Link from "next/link";
import { LiveBoard } from "@/components/board/live-board";
import { GuidedButton, GuidedRunProvider } from "@/components/guided/guided-run-provider";
import { AudienceCards } from "@/components/landing/audience-cards";
import { Faq } from "@/components/landing/faq";
import { ProofFigures } from "@/components/landing/proof-figures";
import { Stage } from "@/components/landing/stage";
import { Stepper } from "@/components/landing/stepper";

function SectionHeading({ id, title, body }: { id: string; title: string; body?: string }) {
  return (
    <div className="flex max-w-[720px] flex-col gap-3">
      <h2 id={id} className="text-[2rem] leading-[1.1] font-semibold tracking-tight sm:text-[2.75rem]">
        {title}
      </h2>
      {body ? <p className="text-[1.125rem] text-ink-2">{body}</p> : null}
    </div>
  );
}

export default function Home() {
  return (
    <GuidedRunProvider>
      <div className="container-site">
        <section className="flex flex-col items-center gap-7 pt-16 pb-12 text-center sm:pt-24 sm:pb-16" aria-labelledby="hero-title">
          <h1 id="hero-title" className="max-w-[920px] text-[2.75rem] leading-[1.02] font-semibold tracking-[-0.035em] sm:text-[4rem] lg:text-[4.75rem]">
            Goal at 67&apos;. Bets stop on every chain.
          </h1>
          <p className="max-w-[620px] text-[1.1875rem] leading-relaxed text-ink-2 sm:text-[1.3125rem]">
            Whistle gives on-chain in-play markets a bet delay and bet stop. If play changes while your bet waits, your stake comes back.
          </p>
          <div className="flex flex-col items-center gap-3 sm:flex-row">
            <GuidedButton />
            <Link href="/evidence" className="btn btn-secondary h-12 px-7 text-base">
              See every transaction
            </Link>
          </div>
          <Link href="/integrate" className="link text-[0.9375rem] text-ink-2">
            Add Whistle to your market
          </Link>
        </section>

        <Stage />

        <div className="pt-24 sm:pt-32">
          <LiveBoard />
        </div>

        <section className="grid gap-10 pt-24 sm:pt-36 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16" aria-labelledby="how-title">
          <SectionHeading id="how-title" title="How a stale bet gets voided" body="The bettor waits one bet delay plus one Reactive loop. On Omni's one-second blocks that fits inside the delays live venues already use." />
          <Stepper />
        </section>

        <section className="flex flex-col gap-10 pt-24 sm:pt-36" aria-labelledby="who-title">
          <SectionHeading id="who-title" title="Built for the other side of the bet" />
          <AudienceCards />
        </section>

        <section className="flex flex-col gap-10 pt-24 sm:pt-36" aria-labelledby="proof-title">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <SectionHeading id="proof-title" title="Measured on testnet, misses included" body="Every figure comes from transactions you can open on the proof page." />
            <Link href="/evidence" className="btn btn-secondary">
              Open the proof page
            </Link>
          </div>
          <ProofFigures />
        </section>

        <section className="grid gap-10 pt-24 sm:pt-36 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16" aria-labelledby="faq-title">
          <SectionHeading id="faq-title" title="Questions" />
          <Faq />
        </section>

        <section className="mt-24 flex flex-col items-center gap-6 rounded-[24px] bg-wash px-6 py-16 text-center sm:mt-36 sm:py-24" aria-labelledby="close-title">
          <h2 id="close-title" className="max-w-[640px] text-[2.25rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.25rem]">
            Watch a goal void a snipe.
          </h2>
          <p className="max-w-[520px] text-[1.125rem] text-ink-2">About a minute, no wallet needed. Every step links to its transaction.</p>
          <GuidedButton />
        </section>
      </div>
    </GuidedRunProvider>
  );
}
