const FAQ = [
  {
    q: "Is this real money?",
    a: "No. Everything runs on testnets with Circle test USDC, which has no value.",
  },
  {
    q: "What does the guided run do?",
    a: "It replays one real goal from StatsBomb data, condensed to under a minute. The feed posts, Reactive Network forwards, both markets react and the bots bet, all as real testnet transactions you can open.",
  },
  {
    q: "How does a courtsider lose?",
    a: "A queued bet is matched only by a heartbeat posted after its bet delay with the same play number. A goal changes the play number, so a bet placed before the feed posted it is voided.",
  },
  {
    q: "What if Reactive Network stops?",
    a: "Nothing is matched. Queued bets refund after a timeout, and new bets are refused while prices are stale.",
  },
  {
    q: "Where does it fall short?",
    a: "If the feed posts a goal later than the bet delay plus the clock allowance, a bet placed in between can match. Every such case is counted on the proof page.",
  },
] as const;

export function Faq() {
  return (
    <div className="divide-y divide-line border-y border-line">
      {FAQ.map((item) => (
        <details key={item.q} className="group py-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[1.125rem] font-medium [&::-webkit-details-marker]:hidden">
            {item.q}
            <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 text-muted transition-transform group-open:rotate-45">
              <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </summary>
          <p className="mt-3 max-w-[680px] text-[1rem] text-ink-2">{item.a}</p>
        </details>
      ))}
    </div>
  );
}
