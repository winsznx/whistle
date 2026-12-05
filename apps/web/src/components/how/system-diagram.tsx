const BOX = "fill-[var(--raised)] stroke-[var(--line-strong)]";

function Node({ x, y, w, h, title, sub, accent = false }: { x: number; y: number; w: number; h: number; title: string; sub?: string; accent?: boolean }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={12} className={accent ? "fill-[var(--ink)]" : BOX} strokeWidth={1} />
      <text x={x + 16} y={y + (sub ? 26 : h / 2 + 5)} className={accent ? "fill-[var(--canvas)]" : "fill-[var(--ink)]"} fontSize={15} fontWeight={600}>
        {title}
      </text>
      {sub ? (
        <text x={x + 16} y={y + 46} className={accent ? "fill-[var(--canvas)]" : "fill-[var(--muted)]"} fontSize={12.5} fontFamily="var(--font-plex-mono)">
          {sub}
        </text>
      ) : null}
    </g>
  );
}

function Arrow({ d, label, lx, ly }: { d: string; label?: string; lx?: number; ly?: number }) {
  return (
    <g>
      <path d={d} fill="none" stroke="var(--ink-2)" strokeWidth={1.4} markerEnd="url(#arrow)" />
      {label ? (
        <text x={lx} y={ly} fontSize={12} className="fill-[var(--muted)]" fontFamily="var(--font-plex-mono)">
          {label}
        </text>
      ) : null}
    </g>
  );
}

function Lane({ x, w, title, chain }: { x: number; w: number; title: string; chain: string }) {
  return (
    <g>
      <rect x={x} y={10} width={w} height={400} rx={20} className="fill-[var(--wash)] stroke-[var(--line)]" />
      <text x={x + 20} y={40} fontSize={14} fontWeight={600} className="fill-[var(--ink)]">
        {title}
      </text>
      <text x={x + 20} y={60} fontSize={12} className="fill-[var(--muted)]" fontFamily="var(--font-plex-mono)">
        {chain}
      </text>
    </g>
  );
}

export function SystemDiagram() {
  return (
    <figure className="flex flex-col gap-3" data-testid="system-diagram">
      <div className="overflow-x-auto rounded-[24px]" tabIndex={0} aria-label="System diagram, scrolls sideways on small screens">
        <svg viewBox="0 0 1120 420" role="img" aria-labelledby="diagram-title diagram-desc" className="w-full min-w-[860px]">
          <title id="diagram-title">How a Play travels through Whistle</title>
          <desc id="diagram-desc">
            The publisher posts Plays and heartbeats to the WhistleFeed on Unichain Sepolia. The Reactive Network system contract on Lasna delivers the feed logs to WhistleReactive, which requests callbacks to
            the WhistleRelay on Base Sepolia and on Unichain Sepolia. Each relay calls the book and the exchange on its chain.
          </desc>
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill="var(--ink-2)" />
            </marker>
          </defs>
          <Lane x={10} w={340} title="Unichain Sepolia" chain="1301" />
          <Lane x={390} w={340} title="Reactive Lasna" chain="5318007" />
          <Lane x={770} w={340} title="Base Sepolia" chain="84532" />

          <Node x={40} y={90} w={280} h={60} title="Publisher" sub="replay · odds model" />
          <Node x={40} y={190} w={280} h={60} title="WhistleFeed" sub="Play · Tick every 1 s" accent />
          <Node x={40} y={310} w={280} h={70} title="WhistleRelay" sub="book · exchange · control" />

          <Node x={420} y={150} w={280} h={60} title="System contract" sub="0x8888…8888" />
          <Node x={420} y={270} w={280} h={60} title="WhistleReactive" sub="react() · fan-out" accent />

          <Node x={800} y={310} w={280} h={70} title="WhistleRelay" sub="book · exchange · control" />

          <Arrow d="M180 150 V186" label="postPlay · tick" lx={192} ly={174} />
          <Arrow d="M320 220 H 370 Q 392 220 400 196 L 414 186" label="logs" lx={330} ly={210} />
          <Arrow d="M560 210 V 266" />
          <Arrow d="M700 300 H 940 V 306" label="callback onPlay · onTick" lx={724} ly={290} />
          <Arrow d="M420 300 H 180 V 306" label="callback" lx={330} ly={292} />
        </svg>
      </div>
      <figcaption className="text-[0.8125rem] text-muted">Every arrow after the feed is a transaction you can open on the proof page.</figcaption>
    </figure>
  );
}
