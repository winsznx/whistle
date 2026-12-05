"use client";

import { useState } from "react";
import type { GuidedStep } from "@/lib/api";
import { useGuidedRun } from "@/components/guided/guided-run-provider";

export const HOW_STEPS = [
  "The feed posts every change in play on Unichain, and a heartbeat every second.",
  "A reactive contract on Reactive Network sees both and calls the Whistle relay on Base and Unichain.",
  "Your bet waits out the bet delay.",
  "It is matched only if a heartbeat proves play didn't change. Otherwise it is voided and your stake comes back.",
  "If heartbeats stop, nothing is matched. Whistle fails closed.",
] as const;

function stepFromGuided(steps: readonly GuidedStep[]): number | null {
  const last = steps.at(-1)?.step;
  switch (last) {
    case "listed":
    case "kickoff":
    case "goal_true":
      return 0;
    case "goal_posted":
      return 1;
    case "offer_posted":
    case "honest_bet_queued":
    case "snipe_sent":
      return 2;
    case "bet_start":
    case "full_time":
    case "settled":
    case "claimed":
    case "done":
      return 3;
    default:
      return null;
  }
}

export function Stepper() {
  const { steps, active } = useGuidedRun();
  const [picked, setPicked] = useState(0);
  const fromRun = active ? stepFromGuided(steps) : null;
  const current = fromRun ?? picked;

  return (
    <ol className="flex flex-col gap-2" data-testid="stepper">
      {HOW_STEPS.map((text, i) => {
        const on = i === current;
        return (
          <li key={i}>
            <button
              type="button"
              aria-current={on ? "step" : undefined}
              onClick={() => setPicked(i)}
              className={`grid w-full grid-cols-[48px_1fr] items-baseline gap-3 rounded-[16px] px-5 py-5 text-left transition-colors sm:grid-cols-[64px_1fr] sm:px-7 sm:py-6 ${
                on ? "bg-solid text-on-solid" : "bg-transparent text-ink hover:bg-wash"
              }`}
            >
              <span className={`num text-[1.25rem] ${on ? "text-on-solid/70" : "text-faint"}`}>{String(i + 1).padStart(2, "0")}</span>
              <span className={`text-[1.125rem] leading-snug sm:text-[1.375rem] ${on ? "font-medium" : ""}`}>{text}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
