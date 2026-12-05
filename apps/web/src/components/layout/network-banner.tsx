export function NetworkBanner() {
  return (
    <div className="border-b border-line bg-wash">
      <p className="container-site flex min-h-9 items-center justify-center gap-2 py-1.5 text-center text-[0.8125rem] text-ink-2">
        <span aria-hidden className="inline-block size-1.5 shrink-0 rounded-full bg-ink-2" />
        Testnet only. Lasna · Base Sepolia · Unichain Sepolia. Test USDC has no value.
      </p>
    </div>
  );
}
