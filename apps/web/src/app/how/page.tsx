import type { Metadata } from "next";
import { LimitsBox } from "@/components/how/limits-box";
import { SystemDiagram } from "@/components/how/system-diagram";

export const metadata: Metadata = { title: "How it works" };

const STEPS = [
  "The feed posts every change in play on Unichain, and a heartbeat every second.",
  "A reactive contract on Reactive Network sees both and calls the Whistle relay on Base and Unichain.",
  "Your bet waits out the bet delay.",
  "It is matched only if a heartbeat proves play didn't change. Otherwise it is voided and your stake comes back.",
  "If heartbeats stop, nothing is matched. Whistle fails closed.",
];

const TRUST = [
  "The feed publisher is trusted for scores and odds. Its key is isolated, the owner can rotate it and pause the feed, and the contracts reject clocks that drift.",
  "Reactive Network is trusted to deliver callbacks. Every callback is checked for the service provider and the reactive contract that sent it.",
  "Liveness is never trusted. No heartbeat, no match.",
];

export default function HowPage() {
  return (
    <div className="container-site flex flex-col gap-16 pt-14 pb-8 sm:pt-20">
      <header className="flex max-w-[760px] flex-col gap-5">
        <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">How Whistle works</h1>
        <p className="text-[1.1875rem] text-ink-2">A queued bet is matched only if a heartbeat posted after its bet delay carries the same play number. Every Play changes that number.</p>
      </header>
      <ol className="flex flex-col divide-y divide-line border-y border-line" data-testid="how-steps">
        {STEPS.map((s, i) => (
          <li key={s} className="grid grid-cols-[48px_1fr] items-baseline gap-3 py-6 sm:grid-cols-[72px_1fr]">
            <span className="num text-[1.25rem] text-faint">{i + 1}.</span>
            <span className="text-[1.25rem] leading-snug sm:text-[1.5rem]">{s}</span>
          </li>
        ))}
      </ol>
      <SystemDiagram />
      <LimitsBox />
      <section aria-labelledby="trust-title" className="flex flex-col gap-4">
        <h2 id="trust-title" className="text-[1.75rem] font-semibold tracking-tight">
          Who is trusted for what
        </h2>
        <ul className="flex max-w-[780px] flex-col gap-3 text-[1.0625rem] text-ink-2">
          {TRUST.map((t) => (
            <li key={t} className="flex gap-3">
              <span aria-hidden className="mt-2.5 inline-block size-1.5 shrink-0 rounded-full bg-ink" />
              {t}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
