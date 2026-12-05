"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type GuidedRun, type GuidedStep } from "@/lib/api";
import type { GuidedEvent, LiveState } from "@/lib/live-store";
import { useLive } from "@/components/layout/live-provider";
import { useApiQuery } from "@/hooks/use-api-query";
import { useNow } from "@/hooks/use-now";

export type GuidedPhase = "idle" | "starting" | "queued" | "running" | "done" | "failed";

interface GuidedContextValue {
  run: GuidedRun | null;
  steps: readonly GuidedStep[];
  phase: GuidedPhase;
  active: boolean;
  cooldownSeconds: number | null;
  startError: string | null;
  apiDown: boolean;
  start: () => void;
}

const GuidedContext = createContext<GuidedContextValue | null>(null);

const selectGuided = (s: LiveState) => s.guided;

function mergeSteps(run: GuidedRun | null, live: readonly GuidedEvent[]): GuidedStep[] {
  if (!run) return [];
  const seen = new Map<string, GuidedStep>();
  for (const s of run.steps) seen.set(`${s.step}:${s.atMs}:${s.tx ?? ""}`, s);
  for (const e of live) {
    if (e.guidedId !== run.id) continue;
    seen.set(`${e.step}:${e.atMs}:${e.tx ?? ""}`, { step: e.step, atMs: e.atMs, chainId: e.chainId, tx: e.tx, detail: e.detail });
  }
  return [...seen.values()].sort((a, b) => a.atMs - b.atMs);
}

export function GuidedRunProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const current = useApiQuery({ queryKey: ["guided", "current"], queryFn: api.guidedCurrent, refetchIntervalMs: 4_000 });
  const liveGuided = useLive(selectGuided);
  const [starting, setStarting] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const now = useNow(1000, cooldownUntil !== null);

  const run = current.notFound ? null : (current.data ?? null);
  const steps = useMemo(() => mergeSteps(run, liveGuided), [run, liveGuided]);
  const finishedByStep = steps.some((s) => s.step === "done");
  const failedByStep = steps.some((s) => s.step === "failed");

  let phase: GuidedPhase = "idle";
  if (starting) phase = "starting";
  else if (run) {
    if (failedByStep || run.status === "failed") phase = "failed";
    else if (finishedByStep || run.status === "done") phase = "done";
    else if (run.status === "queued") phase = "queued";
    else phase = "running";
  }

  const cooldownSeconds = cooldownUntil !== null && now > 0 && cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : null;

  const start = () => {
    if (starting) return;
    setStarting(true);
    setStartError(null);
    api
      .guidedStart()
      .then((started) => {
        queryClient.setQueryData(["guided", "current"], started);
        setCooldownUntil(null);
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 429) {
          setCooldownUntil(Date.now() + (error.retryAfterMs ?? 90_000));
          return;
        }
        setStartError(error instanceof ApiError && error.status === 0 ? "Can't reach the Whistle data service. Try again in a moment." : "The guided run didn't start. Try again in a moment.");
      })
      .finally(() => setStarting(false));
  };

  const value: GuidedContextValue = {
    run,
    steps,
    phase,
    active: phase === "queued" || phase === "running" || phase === "starting",
    cooldownSeconds,
    startError,
    apiDown: current.status === "error" && !current.notFound,
    start,
  };

  return <GuidedContext.Provider value={value}>{children}</GuidedContext.Provider>;
}

export function useGuidedRun(): GuidedContextValue {
  const ctx = useContext(GuidedContext);
  if (!ctx) throw new Error("useGuidedRun must be used inside GuidedRunProvider");
  return ctx;
}

export function GuidedButton({ variant = "primary", className = "" }: { variant?: "primary" | "secondary"; className?: string }) {
  const { phase, cooldownSeconds, start } = useGuidedRun();
  const watching = phase === "queued" || phase === "running";
  const label =
    phase === "starting"
      ? "Starting…"
      : watching
        ? "Watch the guided run"
        : cooldownSeconds !== null
          ? `Next run in ${cooldownSeconds} s`
          : "Start the guided run";
  return (
    <button
      type="button"
      className={`btn ${variant === "primary" ? "btn-primary" : "btn-secondary"} h-12 px-7 text-base ${className}`}
      disabled={phase === "starting" || cooldownSeconds !== null}
      onClick={() => {
        if (watching) {
          document.getElementById("stage")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
          return;
        }
        start();
        document.getElementById("stage")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      }}
    >
      {label}
    </button>
  );
}
