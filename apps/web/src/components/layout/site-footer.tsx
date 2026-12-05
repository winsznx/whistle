import Image from "next/image";
import Link from "next/link";

export function SiteFooter() {
  return (
    <footer className="mt-32 border-t border-line">
      <div className="container-site flex flex-col gap-8 py-12 md:flex-row md:items-end md:justify-between">
        <div className="max-w-[560px] space-y-4">
          <p className="text-lg font-semibold tracking-tight">Whistle</p>
          <p className="text-[0.9375rem] text-muted">
            Whistle is open source (MIT). Match data: StatsBomb. Pre-match odds: football-data.co.uk. Settlement: Reactive Network.
          </p>
          <a href="https://github.com/statsbomb/open-data" target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-3 text-[0.8125rem] text-muted">
            <span>Match data from</span>
            <Image src="/statsbomb-logo.png" alt="StatsBomb" width={150} height={24} loading="eager" unoptimized className="h-5 w-auto" />
          </a>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-10 gap-y-2 text-[0.9375rem] sm:grid-cols-3">
          <Link className="text-muted hover:text-ink" href="/">Live board</Link>
          <Link className="text-muted hover:text-ink" href="/evidence">Proof</Link>
          <Link className="text-muted hover:text-ink" href="/health">Health</Link>
          <Link className="text-muted hover:text-ink" href="/integrate">Integrate</Link>
          <Link className="text-muted hover:text-ink" href="/how">How it works</Link>
          <Link className="text-muted hover:text-ink" href="/house">House</Link>
        </nav>
      </div>
    </footer>
  );
}
