import type { ReactNode } from "react";
import { chainName } from "@/lib/chains";
import { clockTime } from "@/lib/format";

export function Notice({ tone = "neutral", children, action }: { tone?: "neutral" | "error" | "stop"; children: ReactNode; action?: ReactNode }) {
  const toneClass =
    tone === "error"
      ? "border-danger/30 bg-danger-wash text-ink"
      : tone === "stop"
        ? "border-stop-line/50 bg-stop-wash text-ink"
        : "border-line bg-wash text-ink-2";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex flex-wrap items-center justify-between gap-3 rounded-[12px] border px-4 py-3 text-[0.9375rem] ${toneClass}`}>
      <div className="flex min-w-0 items-start gap-2.5">
        {tone === "error" ? (
          <svg aria-hidden viewBox="0 0 16 16" className="mt-[3px] size-4 shrink-0 text-danger">
            <path d="M8 1.5l6.5 12h-13zM8 6v3.5M8 11.5v.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : null}
        <div className="min-w-0">{children}</div>
      </div>
      {action}
    </div>
  );
}

export function ApiErrorNotice({ retryInSeconds, onRetry }: { retryInSeconds: number | null; onRetry: () => void }) {
  return (
    <Notice
      tone="error"
      action={
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          Retry now
        </button>
      }
    >
      Can&apos;t reach the Whistle data service. Markets on-chain are unaffected.{" "}
      <span className="num">{retryInSeconds === null ? "Retrying shortly." : `Retrying in ${retryInSeconds} s.`}</span>
    </Notice>
  );
}

export function RpcErrorNotice({ chainId, lastKnownMs }: { chainId: number; lastKnownMs: number | null }) {
  return (
    <Notice tone="error">
      Can&apos;t read {chainName(chainId)}.{" "}
      {lastKnownMs ? (
        <>
          Showing the last known state from <span className="num">{clockTime(lastKnownMs)}</span>.
        </>
      ) : (
        "No state read yet."
      )}
    </Notice>
  );
}
