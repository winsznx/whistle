import { explorerTx } from "@/lib/chains";
import { shortHash } from "@/lib/format";

/** `href` overrides the explorer link built from `chainId`; pass only URLs that are already validated. */
export function TxLink({ chainId, hash, label, href: hrefOverride }: { chainId: number; hash: string | null | undefined; label?: string; href?: string | null }) {
  if (!hash) return null;
  const href = hrefOverride === undefined ? explorerTx(chainId, hash) : hrefOverride;
  const text = label ?? shortHash(hash);
  if (!href) return <span className="num text-[0.8125rem] text-muted">{text}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="num inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[0.8125rem] text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:decoration-current"
      title={hash}
    >
      {text}
      <span className="sr-only"> (opens explorer)</span>
      <svg aria-hidden viewBox="0 0 12 12" className="size-2.5 opacity-60">
        <path d="M4 2h6v6M10 2L3.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    </a>
  );
}
