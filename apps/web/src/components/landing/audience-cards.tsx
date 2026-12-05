const CARDS = [
  {
    title: "House LPs",
    body: "Keep the margin. Bets placed after a goal are voided, not paid.",
    href: "/house",
    cta: "Open the house",
  },
  {
    title: "Exchange makers",
    body: "Offers lapse on the next goal, card, penalty or VAR check.",
    href: "#stage",
    cta: "Try the exchange",
  },
  {
    title: "Venues",
    body: "One interface and one relay call. No keeper, no server.",
    href: "/integrate",
    cta: "Read the interface",
  },
] as const;

function CardMark({ index }: { index: number }) {
  if (index === 0) {
    return (
      <svg aria-hidden viewBox="0 0 40 40" className="size-10">
        <rect x="6" y="14" width="28" height="18" rx="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M6 20h28" stroke="currentColor" strokeWidth="1.6" />
        <rect x="24" y="8" width="7" height="10" rx="1.5" transform="rotate(8 27 13)" fill="var(--stop)" stroke="var(--stop-line)" />
      </svg>
    );
  }
  if (index === 1) {
    return (
      <svg aria-hidden viewBox="0 0 40 40" className="size-10">
        <rect x="6" y="9" width="12" height="9" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <rect x="22" y="9" width="12" height="9" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <rect x="6" y="22" width="12" height="9" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.5 2.5" />
        <rect x="22" y="22" width="12" height="9" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    );
  }
  return (
    <svg aria-hidden viewBox="0 0 40 40" className="size-10">
      <circle cx="12" cy="20" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M17 20h7M28 13v14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="28" cy="13" r="2.5" fill="currentColor" />
      <circle cx="28" cy="27" r="2.5" fill="currentColor" />
    </svg>
  );
}

export function AudienceCards() {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {CARDS.map((c, i) => (
        <div key={c.title} className="card flex flex-col gap-6 p-7 sm:p-8">
          <CardMark index={i} />
          <div className="flex flex-col gap-2">
            <h3 className="text-[1.375rem] font-semibold tracking-tight">{c.title}</h3>
            <p className="text-[1.0625rem] text-ink-2">{c.body}</p>
          </div>
          <a href={c.href} className="link mt-auto self-start text-[0.9375rem] font-medium">
            {c.cta}
          </a>
        </div>
      ))}
    </div>
  );
}
