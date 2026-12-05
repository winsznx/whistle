export function BotTag() {
  return (
    <span className="num inline-flex h-5 items-center rounded-[5px] border border-line-strong px-1.5 text-[0.6875rem] font-medium text-muted">
      bot
    </span>
  );
}

export function GuidedTag() {
  return (
    <span className="inline-flex h-5 items-center rounded-[5px] bg-ink px-1.5 text-[0.6875rem] font-semibold text-canvas">Guided bet</span>
  );
}

export function ControlTag() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-[5px] border border-dashed border-ink-2 px-1.5 text-[0.6875rem] font-semibold text-ink-2">
      Control, no bet delay
    </span>
  );
}

export function ReplayLabel({ text }: { text: string }) {
  return (
    <p className="inline-flex items-start gap-2 text-[0.8125rem] leading-snug text-muted">
      <svg aria-hidden viewBox="0 0 16 16" className="mt-[3px] size-3.5 shrink-0">
        <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.6h2.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>{text}</span>
    </p>
  );
}
